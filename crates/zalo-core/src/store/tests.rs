use super::*;
use crate::chat::ReactionActorSummary;

fn assert_split_v5_encrypted_on_disk(db_path: &Path, forbidden_plaintexts: &[&str]) {
    let (meta_path, hist_path) = split_db_paths_for(db_path);
    assert!(meta_path.exists(), "meta db must exist at {meta_path:?}");
    assert!(hist_path.exists(), "history db must exist at {hist_path:?}");

    for path in [&meta_path, &hist_path] {
        let bytes = std::fs::read(path).expect("read encrypted sqlite file");
        assert!(
            !bytes.starts_with(b"SQLite format 3\0"),
            "encrypted sqlite file {path:?} must not expose plaintext SQLite header"
        );
        let raw = Connection::open(path).expect("raw open handle");
        assert!(
            raw.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0))
                .is_err(),
            "unkeyed query on {path:?} must fail"
        );
    }

    let mut files = vec![meta_path.clone(), hist_path.clone()];
    for base in [&meta_path, &hist_path] {
        let mut wal = base.as_os_str().to_os_string();
        wal.push("-wal");
        let wal_path = PathBuf::from(wal);
        if wal_path.exists() {
            files.push(wal_path);
        }
    }

    for path in files {
        let bytes = std::fs::read(&path).expect("read encrypted db/wal bytes");
        for needle in forbidden_plaintexts {
            let nb = needle.as_bytes();
            assert!(
                !nb.is_empty() && !bytes.windows(nb.len()).any(|w| w == nb),
                "plaintext needle {:?} leaked into encrypted file {:?}",
                needle,
                path
            );
        }
    }
}

#[test]
fn fts5_finds_vietnamese_messages_without_accents() {
    let dir = std::env::temp_dir().join(format!("litechat-store-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("history.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m1".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "Nguyễn Văn An".into(),
            text: "Chiều nay họp tổng kết dự án nhé!".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_100,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();

    let hits = store.search_messages("tong ket du an", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].msg_id, "m1");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn stores_encrypted_rows_on_disk_and_rejects_wrong_key() {
    let dir = std::env::temp_dir().join(format!("litechat-store-enc-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("secret.db");
    {
        let mut store = MessageStore::open(&db_path).unwrap();
        store
            .upsert_thread(&ThreadDto {
                id: "t1".into(),
                title: "Nhóm Tài Chính Mật".into(),
                avatar: "https://s.zalo.me/ava.jpg".into(),
                kind: ThreadKind::Group,
                last_preview: "Chuyển khoản ngay".into(),
                last_ts: 1000,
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
            original_name: String::new(),
            alias: String::new(),
                birthday_sdob: String::new(),
            })
            .unwrap();
        store
            .upsert_message(&MessageDto {
                msg_id: "m1".into(),
                cli_msg_id: None,
                thread_id: "t1".into(),
                sender_id: "u1".into(),
                sender_name: "Lê Minh".into(),
                text: "Mật khẩu phòng họp là 987654".into(),
                msg_type: "chat.text".into(),
                ts: 1000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
    }

    assert_split_v5_encrypted_on_disk(
        &db_path,
        &[
            "987654",
            "Mật khẩu phòng họp",
            "Tài Chính",
            "Chuyển khoản ngay",
            "Lê Minh",
        ],
    );

    {
        let store = MessageStore::open(&db_path).unwrap();
        assert_eq!(store.fts_warmup_status(), FtsWarmupStatus::Ready);
        let has_fts: bool = store
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM hist.sqlite_master WHERE name = 'messages_fts')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(has_fts);
        let hits = store.search_messages("mat khau phong hop", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].text, "Mật khẩu phòng họp là 987654");
        let threads = store.list_threads(FolderFilter::All).unwrap();
        assert_eq!(threads[0].title, "Nhóm Tài Chính Mật");
    }

    let key_path = DbCipher::key_path_for_db(&db_path);
    let wrong_sealed = dpapi::protect_secret(&B64.encode([7u8; 32])).unwrap();
    data_dir::write_private_atomic(&key_path, wrong_sealed.as_bytes()).unwrap();
    assert!(MessageStore::open(&db_path).is_err());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn fts5_backfills_legacy_messages_on_migration() {
    let dir = std::env::temp_dir().join(format!("litechat-store-mig-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("legacy.db");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE messages (
                msg_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                sender_id TEXT NOT NULL,
                sender_name TEXT NOT NULL,
                text TEXT NOT NULL,
                text_norm TEXT NOT NULL,
                msg_type TEXT NOT NULL DEFAULT 'chat.text',
                ts INTEGER NOT NULL,
                is_outgoing INTEGER NOT NULL DEFAULT 0,
                is_recalled INTEGER NOT NULL DEFAULT 0,
                is_pinned INTEGER NOT NULL DEFAULT 0,
                quote_json TEXT,
                reactions_json TEXT NOT NULL DEFAULT '[]',
                attachment_url TEXT,
                attachment_name TEXT,
                PRIMARY KEY (thread_id, msg_id)
            );
            INSERT INTO messages (msg_id, thread_id, sender_id, sender_name, text, text_norm, ts)
            VALUES ('old1', 't1', 'u9', 'Trần Thị Bình', 'Báo cáo tài chính quý', 'bao cao tai chinh quy', 1000);
            "#,
        )
        .unwrap();
    }

    let store = MessageStore::open(&db_path).unwrap();
    let hits = store.search_messages("tai chinh", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].msg_id, "old1");

    let by_sender = store.search_messages("thi binh", 10).unwrap();
    assert_eq!(by_sender.len(), 1);
    assert_eq!(by_sender[0].msg_id, "old1");
    drop(store);

    assert_split_v5_encrypted_on_disk(&db_path, &["Báo cáo tài chính", "Trần Thị Bình"]);
    assert!(dir.join("legacy.db.v4.bak").exists());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn load_messages_paginates_and_loads_around_target() {
    let dir = std::env::temp_dir().join(format!("litechat-store-page-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("page.db");
    let mut store = MessageStore::open(&db_path).unwrap();
    for i in 1..=15_i64 {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("m{i}"),
                cli_msg_id: None,
                thread_id: "t1".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: format!("Msg {i}"),
                msg_type: "chat.text".into(),
                ts: i * 1000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
    }

    let latest = store.load_messages("t1", None, 5).unwrap();
    assert_eq!(latest.len(), 5);
    assert_eq!(latest[0].msg_id, "m11");
    assert_eq!(latest[4].msg_id, "m15");

    let older = store.load_messages("t1", Some(latest[0].ts), 5).unwrap();
    assert_eq!(older.len(), 5);
    assert_eq!(older[0].msg_id, "m6");
    assert_eq!(older[4].msg_id, "m10");

    let around = store.load_messages_around("t1", 3000, 2, 100).unwrap();
    assert_eq!(around[0].msg_id, "m1");
    assert!(around.iter().any(|m| m.msg_id == "m3"));
    assert_eq!(around.last().unwrap().msg_id, "m15");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reactions_toggle_switch_and_stay_idempotent_for_me() {
    let dir = std::env::temp_dir().join(format!("litechat-store-react-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("react.db");
    let mut store = MessageStore::open(&db_path).unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m1".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Hi".into(),
            msg_type: "chat.text".into(),
            ts: 1000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();

    let m = store
        .apply_reaction("t1", "m1", Some("👍"), false, false)
        .unwrap()
        .unwrap();
    assert_eq!(m.reactions.len(), 1);
    assert_eq!(m.reactions[0].count, 1);
    assert!(!m.reactions[0].me);

    let (m, removed) = store.toggle_reaction("t1", "m1", "👍").unwrap().unwrap();
    assert!(!removed);
    assert_eq!(m.reactions[0].count, 2);
    assert!(m.reactions[0].me);

    let m = store
        .apply_reaction("t1", "m1", Some("👍"), true, false)
        .unwrap()
        .unwrap();
    assert_eq!(m.reactions[0].count, 2);

    let (m, removed) = store.toggle_reaction("t1", "m1", "❤️").unwrap().unwrap();
    assert!(!removed);
    let like = m.reactions.iter().find(|r| r.emoji == "👍").unwrap();
    assert_eq!(like.count, 1);
    assert!(!like.me);
    let heart = m.reactions.iter().find(|r| r.emoji == "❤️").unwrap();
    assert_eq!(heart.count, 1);
    assert!(heart.me);

    let (m, removed) = store.toggle_reaction("t1", "m1", "❤️").unwrap().unwrap();
    assert!(removed);
    assert!(!m.reactions.iter().any(|r| r.emoji == "❤️"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn threads_sort_newest_message_first_and_auto_create_missing_preview() {
    let dir = std::env::temp_dir().join(format!("litechat-store-sort-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("sort.db");
    let store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "pinned-old".into(),
            title: "Pinned Old".into(),
            avatar: String::new(),
            kind: ThreadKind::Cloud,
            last_preview: "old".into(),
            last_ts: 1_700_000_010_000,
            unread_count: 0,
            is_pinned: true,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "direct-sec".into(),
            title: "Direct Sec".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "sec".into(),
            last_ts: 1_700_000_050,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .update_thread_preview("stranger-new", "Tin moi nhat", 1_700_000_080_000, true)
        .unwrap();

    let threads = store.list_threads(FolderFilter::All).unwrap();
    let ids: Vec<&str> = threads.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids, vec!["pinned-old", "stranger-new", "direct-sec"]);
    assert_eq!(threads[2].last_ts, 1_700_000_050_000);
    assert_eq!(threads[1].unread_count, 1);

    store
        .update_thread_preview("direct-sec", "Tin read moi hon", 1_700_000_085_000, false)
        .unwrap();
    let threads_after = store.list_threads(FolderFilter::All).unwrap();
    let ids_after: Vec<&str> = threads_after.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids_after, vec!["pinned-old", "direct-sec", "stranger-new"]);

    store.mark_thread_read("stranger-new").unwrap();
    store.set_thread_pinned("pinned-old", false).unwrap();
    let threads_unpinned = store.list_threads(FolderFilter::All).unwrap();
    let ids_unpinned: Vec<&str> = threads_unpinned.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids_unpinned, vec!["direct-sec", "stranger-new", "pinned-old"]);

    store.set_thread_unread("stranger-new", 2).unwrap();
    store
        .update_thread_preview_with_unread("stranger-new", "Bạn: Đã phản hồi", 1_700_000_090_000, false, true)
        .unwrap();
    let cleared = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(
        cleared.iter().find(|t| t.id == "stranger-new").unwrap().unread_count,
        0
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn message_pin_persists_in_store() {
    let dir = std::env::temp_dir().join(format!("litechat-store-pin-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("pin.db");
    let mut store = MessageStore::open(&db_path).unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "pm1".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Thong bao quan trong".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_010_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();

    let pinned = store.set_message_pinned("t1", "pm1", true).unwrap().unwrap();
    assert!(pinned.is_pinned);
    let reloaded = store.get_message("t1", "pm1").unwrap().unwrap();
    assert!(reloaded.is_pinned);

    let unpinned = store.set_message_pinned("t1", "pm1", false).unwrap().unwrap();
    assert!(!unpinned.is_pinned);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn update_thread_preview_returning_created_reports_true_only_on_first_insert() {
    let dir = std::env::temp_dir().join(format!("litechat-store-created-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("created.db");
    let store = MessageStore::open(&db_path).unwrap();

    let created_first = store
        .update_thread_preview_returning_created("t-new", "Xin chao", 1_700_000_001_000, true, false)
        .unwrap();
    assert!(created_first);

    let created_second = store
        .update_thread_preview_returning_created("t-new", "Tin tiep theo", 1_700_000_002_000, true, false)
        .unwrap();
    assert!(!created_second);

    let listed = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].unread_count, 2);
    assert_eq!(listed[0].last_preview, "Tin tiep theo");

    let created_clear = store
        .update_thread_preview_returning_created("t-new", "Bạn: Đã xem", 1_700_000_003_000, false, true)
        .unwrap();
    assert!(!created_clear);
    let after_clear = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(after_clear[0].unread_count, 0);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn recall_clears_attachment_and_resync_preserves_local_pin() {
    let dir = std::env::temp_dir().join(format!("litechat-store-recall-pin-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("recall_pin.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    let original = MessageDto {
        msg_id: "rm1".into(),
        cli_msg_id: None,
        thread_id: "t1".into(),
        sender_id: "u1".into(),
        sender_name: "An".into(),
        text: "Anh dinh kem".into(),
        msg_type: "chat.photo".into(),
        ts: 1_700_000_010_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: Some("https://f10-zpc.zdn.vn/pic.jpg".into()),
        attachment_name: Some("pic.jpg".into()),
        ..Default::default()
    };
    store.upsert_message(&original).unwrap();
    store.set_message_pinned("t1", "rm1", true).unwrap();

    store.upsert_message(&original).unwrap();
    let after_resync = store.get_message("t1", "rm1").unwrap().unwrap();
    assert!(after_resync.is_pinned);

    store.set_message_pinned("t1", "rm1", false).unwrap();
    assert!(!store.get_message("t1", "rm1").unwrap().unwrap().is_pinned);

    store.set_keep_recalled_messages(false).unwrap();
    let recalled = store.mark_recalled("t1", "rm1").unwrap().unwrap();
    assert!(recalled.is_recalled);
    assert!(recalled.attachment_url.is_none());
    assert!(recalled.attachment_name.is_none());
    let reloaded = store.get_message("t1", "rm1").unwrap().unwrap();
    assert!(reloaded.is_recalled);
    assert!(reloaded.attachment_url.is_none());
    assert!(reloaded.attachment_name.is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn keep_recalled_messages_default_preserves_original_content_media_and_fts() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-keep-recalled-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("keep_recalled.db");
    let mut store = MessageStore::open(&db_path).unwrap();
    assert!(store.get_keep_recalled_messages());

    let orig = MessageDto {
        msg_id: "kr1".into(),
        cli_msg_id: None,
        thread_id: "t1".into(),
        sender_id: "u2".into(),
        sender_name: "Bob".into(),
        text: "Số tài khoản 123456789".into(),
        msg_type: "chat.photo".into(),
        ts: 1_700_000_050_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: Some("https://f10-zpc.zdn.vn/receipt.jpg".into()),
        attachment_name: Some("receipt.jpg".into()),
        ..Default::default()
    };
    store.upsert_message(&orig).unwrap();
    let sha = "e".repeat(64);
    store
        .upsert_media_object(&MediaObjectRecord {
            sha256: sha.clone(),
            size_bytes: 1024,
            mime: "image/jpeg".into(),
            kind: "image".into(),
            thumb_sha256: None,
            width: None,
            height: None,
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some("blobs/ee/ee/receipt.enc".into()),
            is_encrypted: true,
            pin_count: 0,
            created_ts: 1_700_000_050_000,
            last_accessed_ts: 1_700_000_050_000,
            cloud_provider: None,
            cloud_file_id: None,
            cloud_encrypted: false,
            cloud_key_ver: 0,
            cloud_synced_ts: None,
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t1".into(),
            msg_id: "kr1".into(),
            variant: "primary".into(),
            url_hash: "uh_kr1".into(),
            sha256: Some(sha),
            original_name: Some("receipt.jpg".into()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1_700_000_050_000,
        })
        .unwrap();

    let recalled = store.mark_recalled("t1", "kr1").unwrap().unwrap();
    assert!(recalled.is_recalled);
    assert_eq!(recalled.text, "Số tài khoản 123456789");
    assert_eq!(
        recalled.attachment_url.as_deref(),
        Some("https://f10-zpc.zdn.vn/receipt.jpg")
    );
    assert_eq!(recalled.attachment_name.as_deref(), Some("receipt.jpg"));
    assert!(store
        .get_message_media_record("t1", "kr1", "primary")
        .unwrap()
        .is_some());
    assert!(!store.search_messages("123456789", 10).unwrap().is_empty());

    let server_tombstone = MessageDto {
        msg_id: "kr1".into(),
        cli_msg_id: None,
        thread_id: "t1".into(),
        sender_id: "u2".into(),
        sender_name: "Bob".into(),
        text: "[Tin nhắn đã thu hồi]".into(),
        msg_type: "chat.undo".into(),
        ts: 1_700_000_050_000,
        is_outgoing: false,
        is_recalled: true,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    };
    store.upsert_message(&server_tombstone).unwrap();
    let after_tombstone = store.get_message("t1", "kr1").unwrap().unwrap();
    assert!(after_tombstone.is_recalled);
    assert_eq!(after_tombstone.text, "Số tài khoản 123456789");
    assert_eq!(
        after_tombstone.attachment_url.as_deref(),
        Some("https://f10-zpc.zdn.vn/receipt.jpg")
    );
    assert!(!store.search_messages("123456789", 10).unwrap().is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn recall_updates_thread_last_preview_even_when_keep_recalled_enabled() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-keep-recalled-preview-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("keep_recalled_preview.db");
    let mut store = MessageStore::open(&db_path).unwrap();
    assert!(store.get_keep_recalled_messages());

    store
        .upsert_thread(&ThreadDto {
            id: "t-out".into(),
            title: "Phong".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Bạn: Bí mật".into(),
            last_ts: 1_700_000_060_000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m-out".into(),
            cli_msg_id: Some("cli-out".into()),
            thread_id: "t-out".into(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: "Bí mật".into(),
            msg_type: "webchat".into(),
            ts: 1_700_000_060_000,
            is_outgoing: true,
            ..Default::default()
        })
        .unwrap();
    let recalled_out = store.mark_recalled("t-out", "m-out").unwrap().unwrap();
    assert!(recalled_out.is_recalled);
    assert_eq!(recalled_out.text, "Bí mật");
    let t_out = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(
        t_out.iter().find(|t| t.id == "t-out").unwrap().last_preview,
        "Bạn: [Tin nhắn đã thu hồi]"
    );

    store
        .upsert_thread(&ThreadDto {
            id: "t-in".into(),
            title: "An".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Nội dung nhạy cảm".into(),
            last_ts: 1_700_000_070_000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m-in".into(),
            cli_msg_id: Some("cli-in".into()),
            thread_id: "t-in".into(),
            sender_id: "u-an".into(),
            sender_name: "An".into(),
            text: "Nội dung nhạy cảm".into(),
            msg_type: "webchat".into(),
            ts: 1_700_000_070_000,
            is_outgoing: false,
            ..Default::default()
        })
        .unwrap();
    let matched = store
        .mark_recalled_by_any_id("t-in", "cli-in", Some("cli-in"))
        .unwrap();
    assert_eq!(matched.as_deref(), Some("m-in"));
    let kept_in = store.get_message("t-in", "m-in").unwrap().unwrap();
    assert!(kept_in.is_recalled);
    assert_eq!(kept_in.text, "Nội dung nhạy cảm");
    let t_in = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(
        t_in.iter().find(|t| t.id == "t-in").unwrap().last_preview,
        "[Tin nhắn đã thu hồi]"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn upsert_thread_synced_updates_remote_unpin_while_preserves_on_non_synced() {
    let dir = std::env::temp_dir().join(format!("litechat-store-sync-pin-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("sync_pin.db");
    let store = MessageStore::open(&db_path).unwrap();

    let t = ThreadDto {
        id: "t1".into(),
        title: "Alice".into(),
        original_name: String::new(),
        alias: String::new(),
        avatar: String::new(),
        kind: ThreadKind::Direct,
        last_preview: "hi".into(),
        last_ts: 1_700_000_010_000,
        unread_count: 0,
        is_pinned: true,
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
    store.upsert_thread(&t).unwrap();
    assert!(store.list_threads(FolderFilter::All).unwrap()[0].is_pinned);

    let unpinned = ThreadDto { is_pinned: false, ..t.clone() };
    store.upsert_thread(&unpinned).unwrap();
    assert!(store.list_threads(FolderFilter::All).unwrap()[0].is_pinned);

    store.upsert_thread_synced(&unpinned).unwrap();
    assert!(!store.list_threads(FolderFilter::All).unwrap()[0].is_pinned);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn list_pinned_messages_returns_all_pinned_beyond_first_page() {
    let dir = std::env::temp_dir().join(format!("litechat-store-list-pins-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("list_pins.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    for i in 0..70i64 {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("m{i:03}"),
                cli_msg_id: None,
                thread_id: "t1".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: format!("Msg {i}"),
                msg_type: "chat.text".into(),
                ts: 1_700_000_000_000 + i * 1_000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: i == 5 || i == 65,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
    }
    let pins = store.list_pinned_messages("t1", 50).unwrap();
    let ids: Vec<&str> = pins.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(ids, vec!["m005", "m065"]);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn list_thread_media_collects_files_even_after_many_photos_and_excludes_stickers() {
    let dir = std::env::temp_dir().join(format!("litechat-store-media-files-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("media_files.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "file-old".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Tập tin] spec.pdf".into(),
            msg_type: "share.file".into(),
            ts: 1_700_000_001_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://f.zdn.vn/spec.pdf".into()),
            attachment_name: Some("spec.pdf".into()),
            ..Default::default()
        })
        .unwrap();

    for i in 1..=15i64 {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("pic-{i:02}"),
                cli_msg_id: None,
                thread_id: "t1".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: "[Hình ảnh]".into(),
                msg_type: "chat.photo".into(),
                ts: 1_700_000_010_000 + i * 1_000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: Some(format!("https://f.zdn.vn/pic-{i}.jpg")),
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
    }
    for i in 1..=5i64 {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("stk-{i}"),
                cli_msg_id: None,
                thread_id: "t1".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: "[Nhãn dán]".into(),
                msg_type: "chat.sticker".into(),
                ts: 1_700_000_050_000 + i * 1_000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: Some(format!("https://f.zdn.vn/stk-{i}.webp")),
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
    }

    let (media, files) = store.list_thread_media("t1", 10).unwrap();
    assert_eq!(media.len(), 10);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].msg_id, "file-old");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn load_messages_before_handles_same_timestamp_tie_breaker_and_oldest_server_msg_id() {
    let dir = std::env::temp_dir().join(format!("litechat-store-cursor-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("cursor.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    for (id, ts) in [
        ("local-opt-1", 1_700_000_000_500),
        ("m1", 1_700_000_001_000),
        ("m2", 1_700_000_001_000),
        ("m3", 1_700_000_002_000),
    ] {
        store
            .upsert_message(&MessageDto {
                msg_id: id.into(),
                cli_msg_id: None,
                thread_id: "t1".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: id.into(),
                msg_type: "chat.text".into(),
                ts,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
    }

    let page1 = store
        .load_messages_before("t1", Some(1_700_000_002_000), Some("m3"), 1)
        .unwrap();
    assert_eq!(page1.len(), 1);
    assert_eq!(page1[0].msg_id, "m2");

    let page2 = store
        .load_messages_before("t1", Some(1_700_000_001_000), Some("m2"), 1)
        .unwrap();
    assert_eq!(page2.len(), 1);
    assert_eq!(page2[0].msg_id, "m1");

    let oldest_srv = store.oldest_server_msg_id("t1").unwrap().unwrap();
    assert_eq!(oldest_srv, (1_700_000_001_000, "m1".to_string()));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn chat_folders_crud_and_ordering() {
    let dir = std::env::temp_dir().join(format!("teza-folders-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = MessageStore::open(&dir.join("folders.db")).unwrap();

    let f2 = ChatFolderDto {
        id: "f-work".into(),
        name: "Công việc".into(),
        icon: "briefcase".into(),
        color: "#CFA13A".into(),
        thread_ids: vec!["t1".into(), "t2".into()],
        excluded_thread_ids: Vec::new(),
        include_kinds: vec![ThreadKind::Group],
        only_unread: false,
        exclude_muted: true,
        position: 2,
        remote_label_id: None,
    };
    let f1 = ChatFolderDto {
        id: "f-vip".into(),
        name: "Khách hàng".into(),
        icon: "star".into(),
        color: String::new(),
        thread_ids: vec!["t9".into()],
        excluded_thread_ids: Vec::new(),
        include_kinds: Vec::new(),
        only_unread: true,
        exclude_muted: false,
        position: 1,
        remote_label_id: Some("lbl-1".into()),
    };

    store.save_chat_folder(&f2).unwrap();
    store.save_chat_folder(&f1).unwrap();
    let list = store.list_chat_folders().unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0], f1);
    assert_eq!(list[1], f2);

    let mut f1_updated = f1.clone();
    f1_updated.name = "Khách VIP".into();
    store.save_chat_folder(&f1_updated).unwrap();
    assert_eq!(store.list_chat_folders().unwrap()[0].name, "Khách VIP");

    assert!(store.delete_chat_folder("f-vip").unwrap());
    assert!(!store.delete_chat_folder("f-missing").unwrap());
    assert_eq!(store.list_chat_folders().unwrap().len(), 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn list_thread_links_extracts_http_and_https_messages() {
    let dir = std::env::temp_dir().join(format!("teza-links-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("links.db")).unwrap();

    for (id, text, ts, recalled) in [
        ("m1", "Khong co link", 1_700_000_001_000, false),
        ("m2", "Trang cu http://intranet.local/doc", 1_700_000_002_000, false),
        ("m3", "Da thu hoi https://secret.example", 1_700_000_003_000, true),
        ("m4", "Xem tai https://teza.app/release", 1_700_000_004_000, false),
    ] {
        store
            .upsert_message(&MessageDto {
                msg_id: id.into(),
                cli_msg_id: None,
                thread_id: "t1".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: text.into(),
                msg_type: "chat.text".into(),
                ts,
                is_outgoing: false,
                is_recalled: recalled,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
    }

    let links = store.list_thread_links("t1", 20).unwrap();
    let ids: Vec<&str> = links.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(ids, vec!["m4", "m2"]);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn thread_interaction_stats_and_recent_stickers_work() {
    let dir = std::env::temp_dir().join(format!("teza-stats-stk-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("stats.db")).unwrap();

    for (id, thread_id, msg_type, url, name, ts) in [
        ("m1", "u-1", "chat.text", None, None, 1_700_000_001_000),
        (
            "m2",
            "u-1",
            "chat.photo",
            Some("https://f.zdn.vn/pic.jpg"),
            Some("pic.jpg"),
            1_700_000_002_000,
        ),
        (
            "s1",
            "u-1",
            "chat.sticker",
            Some("https://api.zaloapp.com/api/emoticon/sticker/webpc?eid=2005&size=130"),
            Some("sticker_12_2005.png"),
            1_700_000_003_000,
        ),
        (
            "s2",
            "grp-2",
            "chat.sticker",
            Some("https://stc-chat.zdn.vn/images/stickers/default/thumb/7.png"),
            None,
            1_700_000_004_000,
        ),
    ] {
        store
            .upsert_message(&MessageDto {
                msg_id: id.into(),
                cli_msg_id: None,
                thread_id: thread_id.into(),
                sender_id: "u-1".into(),
                sender_name: "An".into(),
                text: id.into(),
                msg_type: msg_type.into(),
                ts,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: url.map(str::to_string),
                attachment_name: name.map(str::to_string),
                ..Default::default()
            })
            .unwrap();
    }

    let (total, media, last_ts) = store.thread_interaction_stats("u-1").unwrap();
    assert_eq!(total, 3);
    assert_eq!(media, 1);
    assert_eq!(last_ts, 1_700_000_003_000);

    let stickers = store.list_recent_stickers(10).unwrap();
    assert_eq!(stickers.len(), 2);
    assert_eq!(stickers[0].0, 7);
    assert_eq!(stickers[1].0, 2005);
    assert_eq!(stickers[1].1, 12);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn list_recent_gifs_deduplicates_and_excludes_recalled_and_static_photos() {
    let dir = std::env::temp_dir().join(format!("teza-recent-gifs-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("gifs.db")).unwrap();

    for (id, msg_type, url, name, ts, recalled) in [
        ("p1", "chat.photo", Some("https://f.zdn.vn/a.jpg"), Some("a.jpg"), 1000, false),
        ("g1", "chat.gif", Some("https://f.zdn.vn/funny.gif"), Some("funny.gif"), 2000, false),
        ("g2", "chat.photo", Some("https://f.zdn.vn/dance.gif?t=1"), Some("dance.gif"), 3000, false),
        ("g3", "chat.gif", Some("https://f.zdn.vn/funny.gif"), Some("funny2.gif"), 4000, false),
        ("g4", "chat.gif", Some("https://f.zdn.vn/recalled.gif"), Some("rec.gif"), 5000, true),
    ] {
        store
            .upsert_message(&MessageDto {
                msg_id: id.into(),
                cli_msg_id: None,
                thread_id: "t-gif".into(),
                sender_id: "me".into(),
                sender_name: "Bạn".into(),
                text: "[Ảnh GIF]".into(),
                msg_type: msg_type.into(),
                ts,
                is_outgoing: true,
                is_recalled: recalled,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: url.map(str::to_string),
                attachment_name: name.map(str::to_string),
                ..Default::default()
            })
            .unwrap();
    }

    let gifs = store.list_recent_gifs(10).unwrap();
    assert_eq!(gifs.len(), 2);
    assert_eq!(gifs[0].0, "g3");
    assert_eq!(gifs[0].1, "https://f.zdn.vn/funny.gif");
    assert_eq!(gifs[1].0, "g2");
    assert_eq!(gifs[1].1, "https://f.zdn.vn/dance.gif?t=1");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn read_watermarks_and_peer_seen_persist_correctly() {
    let dir = std::env::temp_dir().join(format!("teza-watermarks-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("watermarks.db")).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "dm-1".into(),
            title: "Minh".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Ping".into(),
            last_ts: 1_700_000_030_000,
            unread_count: 1,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 1_700_000_010_000,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m1".into(),
            cli_msg_id: None,
            thread_id: "dm-1".into(),
            sender_id: "dm-1".into(),
            sender_name: "Minh".into(),
            text: "Msg 1".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_010_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m2".into(),
            cli_msg_id: None,
            thread_id: "dm-1".into(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: "Msg 2".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_020_000,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m3".into(),
            cli_msg_id: None,
            thread_id: "dm-1".into(),
            sender_id: "dm-1".into(),
            sender_name: "Minh".into(),
            text: "Msg 3".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_030_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();

    let listed = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(listed[0].peer_read_ts, 1_700_000_030_000);
    assert_eq!(listed[0].last_read_in_ts, 1_700_000_010_000);

    let latest_in = store.get_latest_incoming_message("dm-1").unwrap().unwrap();
    assert_eq!(latest_in.0, "m3");
    assert_eq!(latest_in.1, "dm-1");
    assert_eq!(latest_in.2, 1_700_000_030_000);

    store.mark_thread_read("dm-1").unwrap();
    let after_read = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(after_read[0].unread_count, 0);
    assert_eq!(after_read[0].last_read_in_ts, 1_700_000_030_000);

    store.set_thread_unread("dm-1", 1).unwrap();
    let after_unread = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(after_unread[0].unread_count, 1);
    assert_eq!(after_unread[0].last_read_in_ts, 1_700_000_029_999);

    let p = store.update_peer_read_ts("dm-1", 1_700_000_050).unwrap();
    assert_eq!(p, 1_700_000_050_000);
    let kept = store.update_peer_read_ts("dm-1", 1_700_000_010_000).unwrap();
    assert_eq!(kept, 1_700_000_050_000);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn timed_mute_persists_and_expires_in_list_threads() {
    let dir = std::env::temp_dir().join(format!("teza-timed-mute-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = MessageStore::open(&dir.join("mute.db")).unwrap();

    let now = chrono::Utc::now().timestamp_millis();
    store
        .upsert_thread(&ThreadDto {
            id: "m-future".into(),
            title: "Muted Future".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "hi".into(),
            last_ts: now,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "m-expired".into(),
            title: "Muted Expired".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "hi".into(),
            last_ts: now - 1000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();

    store
        .set_thread_muted_until("m-future", true, now + 3_600_000)
        .unwrap();
    store
        .set_thread_muted_until("m-expired", true, now - 60_000)
        .unwrap();

    let list = store.list_threads(FolderFilter::All).unwrap();
    let future = list.iter().find(|t| t.id == "m-future").unwrap();
    assert!(future.is_muted);
    assert!(future.muted_until_ts > now);

    let expired = list.iter().find(|t| t.id == "m-expired").unwrap();
    assert!(!expired.is_muted);
    assert_eq!(expired.muted_until_ts, 0);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn archive_and_folder_reorder_and_excluded_ids_persist() {
    let dir = std::env::temp_dir().join(format!("teza-g3-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let store = MessageStore::open(&dir.join("g3.db")).unwrap();

    let now = chrono::Utc::now().timestamp_millis();
    store
        .upsert_thread(&ThreadDto {
            id: "arch-1".into(),
            title: "Archived Thread".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "old".into(),
            last_ts: now,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store.set_thread_archived("arch-1", true).unwrap();
    let list = store.list_threads(FolderFilter::All).unwrap();
    assert!(list.iter().find(|t| t.id == "arch-1").unwrap().is_archived);

    store
        .upsert_thread(&ThreadDto {
            id: "arch-1".into(),
            title: "Archived Thread".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "new preview".into(),
            last_ts: now + 1000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    let list = store.list_threads(FolderFilter::All).unwrap();
    assert!(list.iter().find(|t| t.id == "arch-1").unwrap().is_archived);

    store.set_thread_archived("arch-1", false).unwrap();
    let list = store.list_threads(FolderFilter::All).unwrap();
    assert!(!list.iter().find(|t| t.id == "arch-1").unwrap().is_archived);

    let f1 = ChatFolderDto {
        id: "f-a".into(),
        name: "Folder A".into(),
        icon: "folder".into(),
        color: String::new(),
        thread_ids: vec!["t1".into()],
        excluded_thread_ids: vec!["t2".into()],
        include_kinds: vec![ThreadKind::Direct],
        only_unread: false,
        exclude_muted: false,
        position: 1,
        remote_label_id: None,
    };
    let f2 = ChatFolderDto {
        id: "f-b".into(),
        name: "Folder B".into(),
        icon: "star".into(),
        color: String::new(),
        thread_ids: vec![],
        excluded_thread_ids: vec!["t3".into()],
        include_kinds: vec![ThreadKind::Group],
        only_unread: false,
        exclude_muted: false,
        position: 2,
        remote_label_id: None,
    };
    store.save_chat_folder(&f1).unwrap();
    store.save_chat_folder(&f2).unwrap();
    store
        .reorder_chat_folders(&["f-b".to_string(), "f-a".to_string()])
        .unwrap();
    let folders = store.list_chat_folders().unwrap();
    assert_eq!(folders.len(), 2);
    assert_eq!(folders[0].id, "f-b");
    assert_eq!(folders[0].position, 1);
    assert_eq!(folders[0].excluded_thread_ids, vec!["t3".to_string()]);
    assert_eq!(folders[1].id, "f-a");
    assert_eq!(folders[1].position, 2);
    assert_eq!(folders[1].excluded_thread_ids, vec!["t2".to_string()]);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn list_thread_media_skips_stale_external_urls_and_link_resync_clears_them() {
    let dir = std::env::temp_dir().join(format!("teza-media-filter-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("media_filter.db")).unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "stale-link".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Xem bài viết".into(),
            msg_type: "chat.link".into(),
            ts: 1_700_000_001_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://vnexpress.net/bai-viet.html".into()),
            attachment_name: Some("VnExpress".into()),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "stale-ext-img".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Hình ảnh]".into(),
            msg_type: "chat.photo".into(),
            ts: 1_700_000_002_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://untrusted.example/photo.jpg".into()),
            attachment_name: Some("photo.jpg".into()),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "stale-ecard".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Thiệp chúc]".into(),
            msg_type: "chat.ecard".into(),
            ts: 1_700_000_002_500,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://chat.zalo.me".into()),
            attachment_name: Some("Thiệp".into()),
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "stale-rec".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Danh thiếp]".into(),
            msg_type: "chat.recommended".into(),
            ts: 1_700_000_002_700,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://zalo.me/g/abc123".into()),
            attachment_name: Some("Nhóm".into()),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "legacy-http-file".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Tập tin] report.pdf".into(),
            msg_type: "chat.file".into(),
            ts: 1_700_000_003_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("http://files.zalo.cloud/report.pdf".into()),
            attachment_name: Some("report.pdf".into()),
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "dlfl-file".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Tập tin] Check.xlsx".into(),
            msg_type: "share.file".into(),
            ts: 1_700_000_004_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://file-stal-9.dlfl.vn/gr/test/Check.xlsx".into()),
            attachment_name: Some("Check.xlsx".into()),
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "dlmd-video".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Video]".into(),
            msg_type: "chat.video.msg".into(),
            ts: 1_700_000_005_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://video-stal-20.dlmd.me/v/clip.mp4".into()),
            attachment_name: Some("clip.mp4".into()),
            ..Default::default()
        })
        .unwrap();

    let (media, files) = store.list_thread_media("t1", 20).unwrap();
    assert_eq!(media.len(), 1);
    assert_eq!(media[0].msg_id, "dlmd-video");
    assert_eq!(
        media[0].attachment_url.as_deref(),
        Some("https://video-stal-20.dlmd.me/v/clip.mp4")
    );
    assert_eq!(files.len(), 2);
    assert_eq!(files[0].msg_id, "dlfl-file");
    assert_eq!(files[1].msg_id, "legacy-http-file");
    assert_eq!(
        files[1].attachment_url.as_deref(),
        Some("https://files.zalo.cloud/report.pdf")
    );

    store
        .upsert_message(&MessageDto {
            msg_id: "stale-link".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Xem bài viết\nhttps://vnexpress.net/bai-viet.html".into(),
            msg_type: "chat.link".into(),
            ts: 1_700_000_001_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    let reloaded = store.get_message("t1", "stale-link").unwrap().unwrap();
    assert!(reloaded.attachment_url.is_none());
    assert!(reloaded.attachment_name.is_none());

    store
        .upsert_message(&MessageDto {
            msg_id: "stale-ecard".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Thiệp chúc]".into(),
            msg_type: "chat.ecard".into(),
            ts: 1_700_000_002_500,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    let reloaded_ecard = store.get_message("t1", "stale-ecard").unwrap().unwrap();
    assert!(reloaded_ecard.attachment_url.is_none());
    assert!(reloaded_ecard.attachment_name.is_none());

    store
        .upsert_message(&MessageDto {
            msg_id: "stale-rec".into(),
            cli_msg_id: None,
            thread_id: "t1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Danh thiếp]".into(),
            msg_type: "chat.recommended".into(),
            ts: 1_700_000_002_700,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    let reloaded_rec = store.get_message("t1", "stale-rec").unwrap().unwrap();
    assert!(reloaded_rec.attachment_url.is_none());
    assert!(reloaded_rec.attachment_name.is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn mark_thread_read_and_clear_unread_upsert_advance_watermark_past_stale_messages() {
    let dir = std::env::temp_dir().join(format!("teza-watermark-sync-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("watermarks_sync.db")).unwrap();

    let yesterday = 1_700_000_000_000;
    let today = yesterday + 86_400_000;

    store
        .upsert_thread(&ThreadDto {
            id: "dm-stale".into(),
            title: "Lan".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Hôm qua".into(),
            last_ts: today,
            unread_count: 1,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: yesterday,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "old-in".into(),
            cli_msg_id: None,
            thread_id: "dm-stale".into(),
            sender_id: "dm-stale".into(),
            sender_name: "Lan".into(),
            text: "Tin cũ hôm qua".into(),
            msg_type: "chat.text".into(),
            ts: yesterday,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();

    store.mark_thread_read("dm-stale").unwrap();
    let after_read = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(after_read[0].unread_count, 0);
    assert_eq!(after_read[0].last_read_in_ts, today);

    let tomorrow = today + 86_400_000;
    let next_day = tomorrow + 86_400_000;
    store
        .upsert_thread(&ThreadDto {
            id: "dm-phone-insert".into(),
            title: "Lan 2".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Bạn: Ok nha".into(),
            last_ts: tomorrow,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "dm-phone".into(),
            title: "Hung".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Hôm qua".into(),
            last_ts: yesterday,
            unread_count: 1,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: yesterday,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "dm-phone".into(),
            title: "Hung".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Bạn: Ok nha".into(),
            last_ts: tomorrow,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    let listed = store.list_threads(FolderFilter::All).unwrap();
    let phone_insert = listed.iter().find(|t| t.id == "dm-phone-insert").unwrap();
    assert_eq!(phone_insert.last_read_in_ts, tomorrow);
    let phone = listed.iter().find(|t| t.id == "dm-phone").unwrap();
    assert_eq!(phone.unread_count, 0);
    assert_eq!(phone.last_read_in_ts, tomorrow);

    let later = next_day + 5_000;
    store.advance_last_read_in_ts("dm-phone", later).unwrap();
    store.advance_last_read_in_ts("dm-phone", yesterday).unwrap();
    let listed2 = store.list_threads(FolderFilter::All).unwrap();
    let phone2 = listed2.iter().find(|t| t.id == "dm-phone").unwrap();
    assert_eq!(phone2.last_read_in_ts, later);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cached_translations_encrypt_at_rest_invalidate_on_text_change_and_cleanup_on_delete() {
    let dir = std::env::temp_dir().join(format!("teza-tr-cache-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("tr_cache.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    let translated = TranslationResult {
        msg_id: "tr-1".into(),
        translated_text: "Cuộc họp bắt đầu lúc 9 giờ".into(),
        detected_source_lang: Some("EN".into()),
        skipped: false,
    };
    let skipped = TranslationResult {
        msg_id: "tr-2".into(),
        translated_text: "Xin chào mọi người".into(),
        detected_source_lang: Some("VI".into()),
        skipped: true,
    };
    let same_text_other_id = TranslationResult {
        msg_id: "tr-same".into(),
        translated_text: "Cuộc họp lúc 9h".into(),
        detected_source_lang: Some("EN".into()),
        skipped: false,
    };
    store
        .upsert_cached_translations(
            &[
                ("tr-1".into(), "The meeting starts at 9am".into(), translated),
                ("tr-2".into(), "Xin chào mọi người".into(), skipped),
                ("tr-same".into(), "The meeting starts at 9am".into(), same_text_other_id),
            ],
            "VI",
            "deepl",
        )
        .unwrap();

    let hash1: String = store
        .conn
        .query_row(
            "SELECT text_hash FROM hist.message_translations WHERE msg_id = 'tr-1' AND target_lang = 'VI'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let hash_same: String = store
        .conn
        .query_row(
            "SELECT text_hash FROM hist.message_translations WHERE msg_id = 'tr-same' AND target_lang = 'VI'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let mut raw_md5 = Md5::new();
    raw_md5.update(b"The meeting starts at 9am");
    let unkeyed_hex = raw_md5.finalize().iter().fold(String::with_capacity(32), |mut acc, b| {
        use std::fmt::Write;
        let _ = write!(acc, "{b:02x}");
        acc
    });
    assert_eq!(hash1.len(), 32);
    assert_ne!(hash1, unkeyed_hex);
    assert_ne!(hash1, hash_same);
    assert_split_v5_encrypted_on_disk(&db_path, &["Cuộc họp bắt đầu lúc 9 giờ"]);

    let hits = store
        .get_cached_translations(
            &[
                ("tr-1".into(), "The meeting starts at 9am".into()),
                ("tr-2".into(), "Xin chào mọi người".into()),
            ],
            "vi",
        )
        .unwrap();
    assert_eq!(hits.len(), 2);
    assert_eq!(hits["tr-1"].translated_text, "Cuộc họp bắt đầu lúc 9 giờ");
    assert!(!hits["tr-1"].skipped);
    assert!(hits["tr-2"].skipped);
    assert_eq!(hits["tr-2"].detected_source_lang.as_deref(), Some("VI"));

    let changed = store
        .get_cached_translations(
            &[("tr-1".into(), "The meeting starts at 10am".into())],
            "VI",
        )
        .unwrap();
    assert!(changed.is_empty());

    store
        .upsert_message(&MessageDto {
            msg_id: "tr-1".into(),
            cli_msg_id: None,
            thread_id: "t-cache".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "The meeting starts at 9am".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_000_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    assert!(store.delete_message("t-cache", "tr-1").unwrap());
    let after_del = store
        .get_cached_translations(&[("tr-1".into(), "The meeting starts at 9am".into())], "VI")
        .unwrap();
    assert!(after_del.is_empty());

    assert_eq!(store.clear_cached_translations(Some(&[]), None).unwrap(), 0);
    let still_there = store
        .get_cached_translations(&[("tr-2".into(), "Xin chào mọi người".into())], "VI")
        .unwrap();
    assert_eq!(still_there.len(), 1);

    store
        .upsert_message(&MessageDto {
            msg_id: "tr-2".into(),
            cli_msg_id: None,
            thread_id: "t-cache".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Xin chào mọi người".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_001_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    store.set_keep_recalled_messages(false).unwrap();
    assert!(store.mark_recalled("t-cache", "tr-2").unwrap().is_some());
    let after_recall = store
        .get_cached_translations(&[("tr-2".into(), "Xin chào mọi người".into())], "VI")
        .unwrap();
    assert!(after_recall.is_empty());

    let cleared = store.clear_cached_translations(None, None).unwrap();
    assert_eq!(cleared, 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn search_messages_skips_empty_quote_punctuation_tokens_and_clamps_limit() {
    let dir = std::env::temp_dir().join(format!("litechat-store-search-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("search.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    for idx in 0..205usize {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("sm-{idx}"),
                cli_msg_id: None,
                thread_id: "t-search".into(),
                sender_id: "u1".into(),
                sender_name: "Nguyễn Văn An".into(),
                text: format!("Báo cáo tổng kết quý {idx}"),
                msg_type: "chat.text".into(),
                ts: 1_700_000_000 + idx as i64,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
    }

    for empty_query in [
        "",
        "   ",
        "\"\"",
        "\"\"\"\" \"\"",
        "--- *** ??? () []",
        "\0\r\n\t",
        "\"---\" \"...\"",
    ] {
        let hits = store.search_messages(empty_query, 20).unwrap();
        assert!(
            hits.is_empty(),
            "expected empty result for sanitized query {empty_query:?}"
        );
    }

    let mixed = store
        .search_messages("\"\" \"tong\" ??? ket! \"\"", 10)
        .unwrap();
    assert_eq!(mixed.len(), 10);

    let min_clamped = store.search_messages("tong ket", 0).unwrap();
    assert_eq!(min_clamped.len(), 1);
    let max_clamped = store.search_messages("tong ket", 500).unwrap();
    assert_eq!(max_clamped.len(), 200);
    let huge_clamped = store.search_messages("tong ket", usize::MAX).unwrap();
    assert_eq!(huge_clamped.len(), 200);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn upsert_thread_synced_with_read_state_clears_offline_read_and_protects_newer_ws() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-sync-read-state-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("sync_read.db");
    let store = MessageStore::open(&db_path).unwrap();

    let initial = ThreadDto {
        id: "dm-1".into(),
        title: "Alice".into(),
        avatar: String::new(),
        kind: ThreadKind::Direct,
        last_preview: "Bạn có đó không?".into(),
        last_ts: 1_700_000_020_000,
        unread_count: 3,
        is_pinned: false,
        is_muted: false,
        last_read_in_ts: 1_700_000_010_000,
        peer_read_ts: 0,
        muted_until_ts: 0,
        is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
        birthday_sdob: String::new(),
    };
    store.upsert_thread(&initial).unwrap();

    let non_auth = ThreadDto {
        unread_count: 0,
        last_read_in_ts: 0,
        ..initial.clone()
    };
    store
        .upsert_thread_synced_with_read_state(&non_auth, true, false)
        .unwrap();
    let after_non_auth = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(after_non_auth[0].unread_count, 3);
    assert_eq!(after_non_auth[0].last_read_in_ts, 1_700_000_010_000);

    let stale_auth = ThreadDto {
        last_ts: 1_700_000_015_000,
        unread_count: 0,
        last_read_in_ts: 0,
        ..initial.clone()
    };
    store
        .upsert_thread_synced_with_read_state(&stale_auth, true, true)
        .unwrap();
    let after_stale = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(after_stale[0].unread_count, 3);
    assert_eq!(after_stale[0].last_ts, 1_700_000_020_000);
    assert_eq!(after_stale[0].last_read_in_ts, 1_700_000_010_000);

    let phone_read = ThreadDto {
        last_ts: 1_700_000_025_000,
        unread_count: 0,
        last_read_in_ts: 0,
        ..initial.clone()
    };
    store
        .upsert_thread_synced_with_read_state(&phone_read, true, true)
        .unwrap();
    let after_phone_read = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(after_phone_read[0].unread_count, 0);
    assert_eq!(after_phone_read[0].last_ts, 1_700_000_025_000);
    assert_eq!(after_phone_read[0].last_read_in_ts, 1_700_000_025_000);

    let phone_marked_unread = ThreadDto {
        last_ts: 1_700_000_025_000,
        unread_count: 1,
        last_read_in_ts: 0,
        ..initial
    };
    store
        .upsert_thread_synced_with_read_state(&phone_marked_unread, true, true)
        .unwrap();
    let after_mark_unread = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(after_mark_unread[0].unread_count, 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn get_latest_incoming_message_with_type_returns_actual_msg_type_and_skips_outgoing() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-latest-in-type-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("latest_in_type.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    assert!(store
        .get_latest_incoming_message_with_type("t-in")
        .unwrap()
        .is_none());

    store
        .upsert_message(&MessageDto {
            msg_id: "m-out-only".into(),
            cli_msg_id: None,
            thread_id: "t-out".into(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: "out".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_001_000,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    assert!(store
        .get_latest_incoming_message_with_type("t-out")
        .unwrap()
        .is_none());

    store
        .upsert_message(&MessageDto {
            msg_id: "m1".into(),
            cli_msg_id: None,
            thread_id: "t-in".into(),
            sender_id: "peer-1".into(),
            sender_name: "Alice".into(),
            text: "[Hình ảnh]".into(),
            msg_type: "chat.photo".into(),
            ts: 1_700_000_010_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m2".into(),
            cli_msg_id: None,
            thread_id: "t-in".into(),
            sender_id: "peer-2".into(),
            sender_name: "Bob".into(),
            text: "[Nhãn dán]".into(),
            msg_type: "chat.sticker".into(),
            ts: 1_700_000_020_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m3".into(),
            cli_msg_id: None,
            thread_id: "t-in".into(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: "reply".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_030_000,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();

    let latest = store
        .get_latest_incoming_message_with_type("t-in")
        .unwrap()
        .unwrap();
    assert_eq!(
        latest,
        (
            "m2".to_string(),
            "peer-2".to_string(),
            "chat.sticker".to_string()
        )
    );

    store
        .upsert_message(&MessageDto {
            msg_id: "m4".into(),
            cli_msg_id: None,
            thread_id: "t-in".into(),
            sender_id: "peer-3".into(),
            sender_name: "Carol".into(),
            text: "plain".into(),
            msg_type: "".into(),
            ts: 1_700_000_040_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    let latest2 = store
        .get_latest_incoming_message_with_type("t-in")
        .unwrap()
        .unwrap();
    assert_eq!(
        latest2,
        (
            "m4".to_string(),
            "peer-3".to_string(),
            "chat.text".to_string()
        )
    );

    store
        .upsert_message(&MessageDto {
            msg_id: "m5".into(),
            cli_msg_id: Some("1700000050123".into()),
            thread_id: "t-in".into(),
            sender_id: "peer-4".into(),
            sender_name: "Dave".into(),
            text: "with cli id".into(),
            msg_type: "chat.photo".into(),
            ts: 1_700_000_050_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    let seen_meta = store
        .get_latest_incoming_message_for_seen("t-in")
        .unwrap()
        .unwrap();
    assert_eq!(
        seen_meta,
        (
            "m5".to_string(),
            Some("1700000050123".to_string()),
            "peer-4".to_string(),
            "chat.photo".to_string(),
            1_700_000_050_000,
        )
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn media_vault_schema_has_no_blobs_encrypts_paths_and_handles_crud_orphans_and_recalls() {
    let dir = std::env::temp_dir().join(format!("teza-store-media-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("media_idx.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    for table in ["media_objects", "message_media"] {
        let mut stmt = store
            .conn
            .prepare(&format!("PRAGMA hist.table_info({table})"))
            .unwrap();
        let types: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(2))
            .unwrap()
            .map(|r| r.unwrap().to_ascii_uppercase())
            .collect();
        assert!(!types.is_empty(), "table {table} must exist");
        assert!(
            !types.iter().any(|t| t.contains("BLOB")),
            "table {table} must not have BLOB columns: {types:?}"
        );
    }

    let thumb_obj = MediaObjectRecord {
        sha256: "t".repeat(64),
        kind: "thumb".into(),
        mime: "image/webp".into(),
        size_bytes: 5_000,
        thumb_sha256: None,
        width: Some(320),
        height: Some(240),
        duration_ms: None,
        local_state: MEDIA_LOCAL_STATE_LOCAL,
        local_rel_path: Some(format!("thumbs/tt/tt/{}.enc", "t".repeat(64))),
        is_encrypted: true,
        pin_count: 0,
        created_ts: 1000,
        last_accessed_ts: 1000,
        cloud_provider: None,
        cloud_file_id: None,
        cloud_encrypted: true,
        cloud_key_ver: 1,
        cloud_synced_ts: None,
    };
    let main_obj = MediaObjectRecord {
        sha256: "a".repeat(64),
        kind: "video".into(),
        mime: "video/mp4".into(),
        size_bytes: 200_000,
        thumb_sha256: Some(thumb_obj.sha256.clone()),
        width: Some(1920),
        height: Some(1080),
        duration_ms: Some(15_000),
        local_state: MEDIA_LOCAL_STATE_LOCAL,
        local_rel_path: Some(format!("blobs/aa/aa/{}.enc", "a".repeat(64))),
        is_encrypted: true,
        pin_count: 0,
        created_ts: 1100,
        last_accessed_ts: 1100,
        cloud_provider: Some("gdrive".into()),
        cloud_file_id: Some("drv-file-1".into()),
        cloud_encrypted: true,
        cloud_key_ver: 1,
        cloud_synced_ts: Some(1200),
    };
    let voice_obj = MediaObjectRecord {
        sha256: "b".repeat(64),
        kind: "voice".into(),
        mime: "audio/aac".into(),
        size_bytes: 30_000,
        thumb_sha256: None,
        width: None,
        height: None,
        duration_ms: Some(4_500),
        local_state: MEDIA_LOCAL_STATE_LOCAL,
        local_rel_path: Some(format!("blobs/bb/bb/{}.enc", "b".repeat(64))),
        is_encrypted: true,
        pin_count: 0,
        created_ts: 1200,
        last_accessed_ts: 1200,
        cloud_provider: None,
        cloud_file_id: None,
        cloud_encrypted: true,
        cloud_key_ver: 1,
        cloud_synced_ts: None,
    };
    store.upsert_media_object(&thumb_obj).unwrap();
    store.upsert_media_object(&main_obj).unwrap();
    store.upsert_media_object(&voice_obj).unwrap();

    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t1".into(),
            msg_id: "m1".into(),
            variant: "primary".into(),
            url_hash: "u1".into(),
            sha256: Some(main_obj.sha256.clone()),
            original_name: Some("Báo cáo mật 2026.mp4".into()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1500,
        })
        .unwrap();
    store
        .set_message_saved_path("t1", "m1", "E:\\Exports\\BaoCaoMat.mp4")
        .unwrap();
    assert_eq!(
        store.get_message_saved_path("t1", "m1").unwrap().as_deref(),
        Some("E:\\Exports\\BaoCaoMat.mp4")
    );

    assert_split_v5_encrypted_on_disk(&db_path, &["Báo cáo mật 2026.mp4", "BaoCaoMat.mp4"]);

    assert_eq!(
        store.lookup_media_by_url_hash("u1").unwrap().unwrap().sha256,
        main_obj.sha256
    );
    assert_eq!(
        store.lookup_media_by_msg("t1", "m1", "primary").unwrap().unwrap().sha256,
        main_obj.sha256
    );

    assert!(store.set_media_pin(&voice_obj.sha256, true).unwrap());
    let candidates = store.select_lru_eviction_candidates(10).unwrap();
    assert_eq!(candidates.len(), 1);
    assert_eq!(candidates[0].sha256, main_obj.sha256);

    let stats = store.compute_media_stats().unwrap();
    assert_eq!(stats.object_count, 3);
    assert_eq!(stats.total_bytes, 235_000);
    assert_eq!(stats.pinned_count, 1);
    assert_eq!(stats.pinned_bytes, 30_000);
    assert_eq!(stats.video_bytes, 200_000);
    assert_eq!(stats.voice_bytes, 30_000);
    assert_eq!(stats.thumb_bytes, 5_000);
    assert_eq!(stats.cloud_synced_count, 1);
    assert_eq!(stats.cloud_total_bytes, 200_000);

    store
        .batch_touch_media_access(&[(main_obj.sha256.clone(), 9_999)])
        .unwrap();
    assert_eq!(
        store.get_media_object(&main_obj.sha256).unwrap().unwrap().last_accessed_ts,
        9_999
    );
    assert_eq!(store.mark_media_cdn_status("u1", MEDIA_CDN_STATUS_EXPIRED).unwrap(), 1);
    assert_eq!(
        store
            .get_message_media_record("t1", "m1", "primary")
            .unwrap()
            .unwrap()
            .cdn_status,
        MEDIA_CDN_STATUS_EXPIRED
    );

    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t1".into(),
            msg_id: "m2".into(),
            variant: "primary".into(),
            url_hash: "u2".into(),
            sha256: Some(main_obj.sha256.clone()),
            original_name: None,
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1600,
        })
        .unwrap();
    let orphan_1 = store.cleanup_orphaned_media_for_msg("t1", "m1").unwrap();
    assert!(orphan_1.is_empty(), "m2 still references main_obj");

    let orphan_2 = store.cleanup_orphaned_media_for_msg("t1", "m2").unwrap();
    assert_eq!(orphan_2.len(), 2, "both main_obj and its thumb become orphaned");
    assert_eq!(
        store.get_media_object(&main_obj.sha256).unwrap().unwrap().local_state,
        MEDIA_LOCAL_STATE_MISSING
    );
    assert!(store.get_media_object(&thumb_obj.sha256).unwrap().is_none());

    for mid in ["m_rec", "m_del"] {
        store
            .upsert_message(&MessageDto {
                msg_id: mid.into(),
                cli_msg_id: None,
                thread_id: "t2".into(),
                sender_id: "u1".into(),
                sender_name: "Alice".into(),
                text: "[Voice]".into(),
                msg_type: "chat.voice".into(),
                ts: 2000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: Some("https://f10-zpc.zdn.vn/v.aac".into()),
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
        store
            .link_message_media(&MessageMediaRecord {
                thread_id: "t2".into(),
                msg_id: mid.into(),
                variant: "primary".into(),
                url_hash: format!("uh_{mid}"),
                sha256: Some(voice_obj.sha256.clone()),
                original_name: None,
                saved_user_path: None,
                cdn_status: MEDIA_CDN_STATUS_OK,
                updated_ts: 2000,
            })
            .unwrap();
    }
    store.set_keep_recalled_messages(false).unwrap();
    store.mark_recalled("t2", "m_rec").unwrap();
    assert!(store.get_message_media_record("t2", "m_rec", "primary").unwrap().is_none());
    assert!(store.delete_message("t2", "m_del").unwrap());
    assert!(store.get_message_media_record("t2", "m_del", "primary").unwrap().is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cloud_storage_manager_queries_breakdown_thread_usage_exclusive_prune_and_clear_links() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-cloud-mgr-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("cloud_mgr.db");
    let store = MessageStore::open(&db_path).unwrap();

    for (id, title) in [("t1", "Nhóm Thiết Kế"), ("t2", "Khách Hàng VIP")] {
        store
            .upsert_thread(&ThreadDto {
                id: id.into(),
                title: title.into(),
                avatar: String::new(),
                kind: ThreadKind::Group,
                last_preview: "hi".into(),
                last_ts: 1_700_000_000_000,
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
            original_name: String::new(),
            alias: String::new(),
                birthday_sdob: String::new(),
            })
            .unwrap();
    }

    let sha_img = "1".repeat(64);
    let sha_vid = "2".repeat(64);
    let sha_shared = "3".repeat(64);
    let sha_pending = "4".repeat(64);
    let sha_thumb = "5".repeat(64);

    for (sha, kind, mime, size, local_state, rel, created_ts) in [
        (
            &sha_img,
            "image",
            "image/jpeg",
            100_000u64,
            MEDIA_LOCAL_STATE_LOCAL,
            Some(format!("blobs/11/11/{sha_img}.enc")),
            1_000i64,
        ),
        (
            &sha_vid,
            "video",
            "video/mp4",
            500_000u64,
            MEDIA_LOCAL_STATE_MISSING,
            None,
            2_000i64,
        ),
        (
            &sha_shared,
            "file",
            "application/pdf",
            250_000u64,
            MEDIA_LOCAL_STATE_LOCAL,
            Some(format!("blobs/33/33/{sha_shared}.enc")),
            3_000i64,
        ),
        (
            &sha_pending,
            "voice",
            "audio/aac",
            40_000u64,
            MEDIA_LOCAL_STATE_LOCAL,
            Some(format!("blobs/44/44/{sha_pending}.enc")),
            4_000i64,
        ),
        (
            &sha_thumb,
            "thumb",
            "image/webp",
            5_000u64,
            MEDIA_LOCAL_STATE_LOCAL,
            Some(format!("thumbs/55/55/{sha_thumb}.enc")),
            5_000i64,
        ),
    ] {
        store
            .upsert_media_object(&MediaObjectRecord {
                sha256: sha.clone(),
                kind: kind.into(),
                mime: mime.into(),
                size_bytes: size,
                thumb_sha256: None,
                width: None,
                height: None,
                duration_ms: None,
                local_state,
                local_rel_path: rel,
                is_encrypted: true,
                pin_count: 0,
                created_ts,
                last_accessed_ts: created_ts,
                cloud_provider: None,
                cloud_file_id: None,
                cloud_encrypted: true,
                cloud_key_ver: 1,
                cloud_synced_ts: None,
            })
            .unwrap();
    }

    let pending_before = store.list_pending_cloud_uploads(10).unwrap();
    let pending_shas: Vec<&str> = pending_before.iter().map(|o| o.sha256.as_str()).collect();
    assert_eq!(
        pending_shas,
        vec![sha_img.as_str(), sha_shared.as_str(), sha_pending.as_str()]
    );

    store
        .mark_media_cloud_synced(&sha_img, "gdrive", "drv-img", 1, 10_000)
        .unwrap();
    store
        .mark_media_cloud_synced(&sha_vid, "gdrive", "drv-vid", 1, 20_000)
        .unwrap();
    store
        .mark_media_cloud_synced(&sha_shared, "gdrive", "drv-shared", 1, 30_000)
        .unwrap();

    let pending_after = store.list_pending_cloud_uploads(10).unwrap();
    assert_eq!(pending_after.len(), 1);
    assert_eq!(pending_after[0].sha256, sha_pending);

    for (tid, mid, uh, sha, name) in [
        ("t1", "m1", "u1", &sha_img, Some("anh_du_an.jpg")),
        ("t1", "m1b", "u1b", &sha_img, Some("anh_du_an_dup.jpg")),
        ("t1", "m2", "u2", &sha_vid, Some("demo_4k.mp4")),
        ("t1", "m3", "u3", &sha_shared, Some("hop_dong.pdf")),
        ("t2", "m4", "u4", &sha_shared, Some("hop_dong.pdf")),
    ] {
        store
            .link_message_media(&MessageMediaRecord {
                thread_id: tid.into(),
                msg_id: mid.into(),
                variant: "primary".into(),
                url_hash: uh.into(),
                sha256: Some(sha.clone()),
                original_name: name.map(str::to_string),
                saved_user_path: None,
                cdn_status: MEDIA_CDN_STATUS_OK,
                updated_ts: 50_000,
            })
            .unwrap();
    }

    let bd = store.compute_cloud_media_breakdown().unwrap();
    assert_eq!(bd.total_bytes, 850_000);
    assert_eq!(bd.total_count, 3);
    assert_eq!(bd.images_bytes, 100_000);
    assert_eq!(bd.videos_bytes, 500_000);
    assert_eq!(bd.voice_bytes, 0);
    assert_eq!(bd.files_bytes, 250_000);
    assert_eq!(bd.pending_count, 1);
    assert_eq!(bd.pending_bytes, 40_000);

    let by_thread = store.list_cloud_usage_by_thread().unwrap();
    assert_eq!(by_thread.len(), 2);
    assert_eq!(by_thread[0].thread_id, "t1");
    assert_eq!(by_thread[0].thread_name, "Nhóm Thiết Kế");
    assert_eq!(by_thread[0].object_count, 3);
    assert_eq!(by_thread[0].total_bytes, 850_000);
    assert_eq!(by_thread[1].thread_id, "t2");
    assert_eq!(by_thread[1].thread_name, "Khách Hàng VIP");
    assert_eq!(by_thread[1].object_count, 1);
    assert_eq!(by_thread[1].total_bytes, 250_000);

    let largest = store.list_largest_cloud_items(2).unwrap();
    assert_eq!(largest.len(), 2);
    assert_eq!(largest[0].sha256, sha_vid);
    assert_eq!(largest[0].cloud_file_id, "drv-vid");
    assert_eq!(largest[0].original_name.as_deref(), Some("demo_4k.mp4"));
    assert_eq!(largest[0].thread_name.as_deref(), Some("Nhóm Thiết Kế"));
    assert_eq!(largest[0].local_state, 0);
    assert_eq!(largest[1].sha256, sha_shared);
    assert_eq!(largest[1].local_state, 1);

    let excl_t1 = store.list_cloud_items_exclusive_to_thread("t1").unwrap();
    assert_eq!(
        excl_t1,
        vec![
            (sha_vid.clone(), "drv-vid".to_string(), 500_000),
            (sha_img.clone(), "drv-img".to_string(), 100_000),
        ]
    );
    assert!(store.list_cloud_items_exclusive_to_thread("t2").unwrap().is_empty());

    let ts_img = store
        .get_media_object(&sha_img)
        .unwrap()
        .unwrap()
        .cloud_synced_ts
        .unwrap();
    let ts_vid = store
        .get_media_object(&sha_vid)
        .unwrap()
        .unwrap()
        .cloud_synced_ts
        .unwrap();
    let ts_shared = store
        .get_media_object(&sha_shared)
        .unwrap()
        .unwrap()
        .cloud_synced_ts
        .unwrap();
    assert!(ts_img < ts_vid && ts_vid < ts_shared);
    let older = store.list_cloud_items_older_than(ts_shared).unwrap();
    assert_eq!(
        older,
        vec![
            (sha_img.clone(), "drv-img".to_string(), 100_000),
            (sha_vid.clone(), "drv-vid".to_string(), 500_000),
        ]
    );

    let by_shas = store
        .list_cloud_items_by_sha256s(&[
            sha_img.clone(),
            sha_img.clone(),
            sha_pending.clone(),
        ])
        .unwrap();
    assert_eq!(by_shas, vec![(sha_img.clone(), "drv-img".to_string(), 100_000)]);

    let cleared = store
        .clear_media_cloud_links(std::slice::from_ref(&sha_img))
        .unwrap();
    assert_eq!(cleared, 1);
    let reloaded_img = store.get_media_object(&sha_img).unwrap().unwrap();
    assert!(reloaded_img.cloud_file_id.is_none());
    assert!(reloaded_img.cloud_provider.is_none());
    assert!(reloaded_img.cloud_synced_ts.is_none());
    assert_eq!(reloaded_img.local_state, MEDIA_LOCAL_STATE_LOCAL);
    assert!(reloaded_img.local_rel_path.is_some());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn history_delta_export_and_idempotent_import_preserve_state_and_avoid_regressions() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-delta-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut src = MessageStore::open(&dir.join("src.db")).unwrap();

    src.upsert_thread(&ThreadDto {
        id: "t1".into(),
        title: "Phòng Kỹ Thuật".into(),
        avatar: "https://s.zalo.me/t1.jpg".into(),
        kind: ThreadKind::Group,
        last_preview: "Đã xong bản build".into(),
        last_ts: 1_700_000_200_000,
        unread_count: 0,
        is_pinned: true,
        is_muted: false,
        last_read_in_ts: 1_700_000_200_000,
        peer_read_ts: 1_700_000_190_000,
        muted_until_ts: 0,
        is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
        birthday_sdob: String::new(),
    })
    .unwrap();

    src.save_chat_folder(&ChatFolderDto {
        id: "f-dev".into(),
        name: "Dev".into(),
        icon: "code".into(),
        color: "#3b82f6".into(),
        thread_ids: vec!["t1".into()],
        excluded_thread_ids: Vec::new(),
        include_kinds: vec![ThreadKind::Group],
        only_unread: false,
        exclude_muted: false,
        position: 1,
        remote_label_id: None,
    })
    .unwrap();

    src.upsert_message(&MessageDto {
        msg_id: "m1".into(),
        cli_msg_id: None,
        thread_id: "t1".into(),
        sender_id: "u1".into(),
        sender_name: "Minh".into(),
        text: "Deploy bản cập nhật nhé".into(),
        msg_type: "chat.text".into(),
        ts: 1_700_000_100_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: true,
        quote: None,
        reactions: vec![ReactionSummary {
            emoji: "👍".into(),
            count: 2,
            me: true,
        }],
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    })
    .unwrap();

    src.upsert_cached_translations(
        &[(
            "m1".into(),
            "Deploy bản cập nhật nhé".into(),
            TranslationResult {
                msg_id: "m1".into(),
                translated_text: "Let's deploy the update".into(),
                detected_source_lang: Some("VI".into()),
                skipped: false,
            },
        )],
        "EN",
        "deepl",
    )
    .unwrap();

    let batch = src
        .export_history_delta_since("uid-1", "dev-A", 0, 500)
        .unwrap();
    assert_eq!(batch.version, HistoryDeltaBatch::CURRENT_VERSION);
    assert_eq!(batch.threads.len(), 1);
    assert_eq!(batch.messages.len(), 1);
    assert_eq!(batch.folders.len(), 1);
    assert_eq!(batch.thread_folders, vec![("f-dev".into(), "t1".into())]);
    assert_eq!(batch.translations.len(), 1);

    let mut dst = MessageStore::open(&dir.join("dst.db")).unwrap();
    assert!(!dst.is_delta_applied("delta-file-1").unwrap());
    let first_applied = dst.import_history_delta_idempotent(&batch).unwrap();
    assert_eq!(first_applied, 1);
    dst.mark_delta_applied("delta-file-1", 1_700_000_300_000)
        .unwrap();
    assert!(dst.is_delta_applied("delta-file-1").unwrap());

    let dst_threads = dst.list_threads(FolderFilter::All).unwrap();
    assert_eq!(dst_threads.len(), 1);
    assert_eq!(dst_threads[0].title, "Phòng Kỹ Thuật");
    assert!(dst_threads[0].is_pinned);
    assert_eq!(dst_threads[0].last_read_in_ts, 1_700_000_200_000);

    let dst_folders = dst.list_chat_folders().unwrap();
    assert_eq!(dst_folders.len(), 1);
    assert_eq!(dst_folders[0].thread_ids, vec!["t1".to_string()]);

    let dst_msg = dst.get_message("t1", "m1").unwrap().unwrap();
    assert!(dst_msg.is_pinned);
    assert_eq!(dst_msg.reactions.len(), 1);
    assert_eq!(dst.search_messages("ban cap nhat", 10).unwrap().len(), 1);

    let dst_tr = dst
        .get_cached_translations(&[("m1".into(), "Deploy bản cập nhật nhé".into())], "EN")
        .unwrap();
    assert_eq!(dst_tr["m1"].translated_text, "Let's deploy the update");

    assert_eq!(dst.import_history_delta_idempotent(&batch).unwrap(), 0);

    dst.update_thread_preview("t1", "Tin mới nhất cục bộ", 1_700_000_999_000, false)
        .unwrap();
    dst.mark_thread_read("t1").unwrap();
    dst.mark_recalled("t1", "m1").unwrap();

    assert_eq!(dst.import_history_delta_idempotent(&batch).unwrap(), 0);
    let after_old = dst.list_threads(FolderFilter::All).unwrap();
    assert_eq!(after_old[0].last_ts, 1_700_000_999_000);
    assert_eq!(after_old[0].last_read_in_ts, 1_700_000_999_000);
    assert_eq!(after_old[0].last_preview, "Tin mới nhất cục bộ");
    assert!(dst.get_message("t1", "m1").unwrap().unwrap().is_recalled);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn mark_media_cloud_pruned_excludes_local_blob_from_pending_reupload() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-cloud-pruned-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let store = MessageStore::open(&dir.join("pruned.db")).unwrap();

    let sha_keep = "c".repeat(64);
    let sha_prune = "d".repeat(64);
    for (sha, size, ts) in [(&sha_keep, 10_000u64, 1_000i64), (&sha_prune, 80_000u64, 2_000i64)]
    {
        store
            .upsert_media_object(&MediaObjectRecord {
                sha256: sha.clone(),
                kind: "video".into(),
                mime: "video/mp4".into(),
                size_bytes: size,
                thumb_sha256: None,
                width: None,
                height: None,
                duration_ms: None,
                local_state: MEDIA_LOCAL_STATE_LOCAL,
                local_rel_path: Some(format!("blobs/cc/cc/{sha}.enc")),
                is_encrypted: true,
                pin_count: 0,
                created_ts: ts,
                last_accessed_ts: ts,
                cloud_provider: None,
                cloud_file_id: None,
                cloud_encrypted: true,
                cloud_key_ver: 1,
                cloud_synced_ts: None,
            })
            .unwrap();
    }
    store
        .mark_media_cloud_synced(&sha_prune, "gdrive", "drv-prune-1", 1, 5_000)
        .unwrap();

    let bd_before = store.compute_cloud_media_breakdown().unwrap();
    assert_eq!(bd_before.total_count, 1);
    assert_eq!(bd_before.pending_count, 1);
    assert_eq!(bd_before.pending_bytes, 10_000);

    let pruned = store
        .mark_media_cloud_pruned(std::slice::from_ref(&sha_prune))
        .unwrap();
    assert_eq!(pruned, 1);

    let rec = store.get_media_object(&sha_prune).unwrap().unwrap();
    assert_eq!(rec.local_state, MEDIA_LOCAL_STATE_LOCAL);
    assert!(rec.local_rel_path.is_some());
    assert!(rec.cloud_file_id.is_none());

    let pending = store.list_pending_cloud_uploads(10).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].sha256, sha_keep);

    let bd_after = store.compute_cloud_media_breakdown().unwrap();
    assert_eq!(bd_after.total_count, 0);
    assert_eq!(bd_after.pending_count, 1);
    assert_eq!(bd_after.pending_bytes, 10_000);

    store
        .mark_media_cloud_synced(&sha_prune, "gdrive", "drv-resync", 1, 9_000)
        .unwrap();
    store
        .clear_media_cloud_links(std::slice::from_ref(&sha_prune))
        .unwrap();
    let pending_re = store.list_pending_cloud_uploads(10).unwrap();
    assert_eq!(pending_re.len(), 2);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn export_history_delta_includes_boundary_ties_and_paginates_without_loss() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-delta-page-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut src = MessageStore::open(&dir.join("src_page.db")).unwrap();

    let items = [
        ("t1", "m01", 1_000i64),
        ("t1", "m02", 1_500),
        ("t1", "m03", 2_000),
        ("t1", "m04", 2_000),
        ("t2", "m04", 2_000),
        ("t2", "m05", 2_000),
        ("t1", "m06", 2_500),
        ("t1", "m07", 3_000),
        ("t1", "m08", 3_000),
        ("t1", "m09", 4_000),
    ];
    for (tid, mid, ts) in items {
        src.upsert_message(&MessageDto {
            msg_id: mid.into(),
            cli_msg_id: None,
            thread_id: tid.into(),
            sender_id: "u1".into(),
            sender_name: "Alice".into(),
            text: format!("msg {tid}/{mid}"),
            msg_type: "chat.text".into(),
            ts,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    }

    let dst = MessageStore::open(&dir.join("dst_page.db")).unwrap();
    let mut cursor = 0i64;
    let mut pages = 0usize;
    let mut total_imported = 0usize;
    loop {
        let batch = src
            .export_history_delta_since("u1", "dev-1", cursor, 3)
            .unwrap();
        pages += 1;
        if pages == 1 {
            assert_eq!(batch.messages.len(), 6);
            assert!(batch.messages_truncated);
            assert_eq!(batch.max_message_ts(), Some(2_000));
        }
        total_imported += dst.import_history_delta_idempotent(&batch).unwrap();
        if !batch.messages_truncated {
            break;
        }
        cursor = batch.max_message_ts().unwrap() + 1;
        assert!(pages < 10, "pagination must terminate");
    }
    assert!(pages >= 2);
    assert_eq!(total_imported, items.len());
    for (tid, mid, _) in items {
        assert!(
            dst.get_message(tid, mid).unwrap().is_some(),
            "missing {tid}/{mid}"
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn delete_thread_cleans_messages_fts_translations_folders_and_orphans_without_touching_others() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-delete-thread-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("delete_thread.db")).unwrap();

    let make_thread = |id: &str, title: &str| ThreadDto {
        id: id.into(),
        title: title.into(),
        avatar: String::new(),
        kind: ThreadKind::Group,
        last_preview: String::new(),
        last_ts: 1_700_000_000_000,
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
            original_name: String::new(),
            alias: String::new(),
        birthday_sdob: String::new(),
    };
    store.upsert_thread(&make_thread("grp-del", "Nhóm Rời")).unwrap();
    store.upsert_thread(&make_thread("grp-keep", "Nhóm Giữ")).unwrap();

    let make_msg = |tid: &str, mid: &str, text: &str, ts: i64| MessageDto {
        msg_id: mid.into(),
        cli_msg_id: None,
        thread_id: tid.into(),
        sender_id: "u1".into(),
        sender_name: "Alice".into(),
        text: text.into(),
        msg_type: "chat.text".into(),
        ts,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    };
    store.upsert_message(&make_msg("grp-del", "m-del-1", "Bí mật nhóm rời", 1_700_000_010_000)).unwrap();
    store.upsert_message(&make_msg("grp-del", "m-shared-id", "Tin trùng id", 1_700_000_015_000)).unwrap();
    store.upsert_message(&make_msg("grp-keep", "m-keep-1", "Thông tin nhóm giữ", 1_700_000_020_000)).unwrap();
    store.upsert_message(&make_msg("grp-keep", "m-shared-id", "Tin trùng id", 1_700_000_025_000)).unwrap();

    store
        .upsert_cached_translations(
            &[
                (
                    "m-del-1".into(),
                    "Bí mật nhóm rời".into(),
                    TranslationResult {
                        msg_id: "m-del-1".into(),
                        translated_text: "Secret deleted group".into(),
                        detected_source_lang: Some("VI".into()),
                        skipped: false,
                    },
                ),
                (
                    "m-keep-1".into(),
                    "Thông tin nhóm giữ".into(),
                    TranslationResult {
                        msg_id: "m-keep-1".into(),
                        translated_text: "Kept group info".into(),
                        detected_source_lang: Some("VI".into()),
                        skipped: false,
                    },
                ),
                (
                    "m-shared-id".into(),
                    "Tin trùng id".into(),
                    TranslationResult {
                        msg_id: "m-shared-id".into(),
                        translated_text: "Shared id msg".into(),
                        detected_source_lang: Some("VI".into()),
                        skipped: false,
                    },
                ),
            ],
            "EN",
            "deepl",
        )
        .unwrap();

    let sha_orphan = "1".repeat(64);
    let sha_thumb = "2".repeat(64);
    let sha_cloud = "3".repeat(64);
    let sha_shared = "4".repeat(64);

    let make_media_obj = |sha: &str, kind: &str, rel: &str, thumb: Option<String>, cloud_id: Option<String>| {
        MediaObjectRecord {
            sha256: sha.into(),
            kind: kind.into(),
            mime: "image/jpeg".into(),
            size_bytes: 1024,
            thumb_sha256: thumb,
            width: None,
            height: None,
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some(rel.into()),
            is_encrypted: true,
            pin_count: 0,
            created_ts: 1_000,
            last_accessed_ts: 1_000,
            cloud_provider: cloud_id.as_ref().map(|_| "gdrive".into()),
            cloud_file_id: cloud_id,
            cloud_encrypted: true,
            cloud_key_ver: 1,
            cloud_synced_ts: None,
        }
    };

    store.upsert_media_object(&make_media_obj(&sha_thumb, "thumb", "blobs/thumb.enc", None, None)).unwrap();
    store.upsert_media_object(&make_media_obj(&sha_orphan, "image", "blobs/orphan.enc", Some(sha_thumb.clone()), None)).unwrap();
    store.upsert_media_object(&make_media_obj(&sha_cloud, "image", "blobs/cloud.enc", None, Some("drv-99".into()))).unwrap();
    store.upsert_media_object(&make_media_obj(&sha_shared, "image", "blobs/shared.enc", None, None)).unwrap();

    let make_link = |tid: &str, mid: &str, variant: &str, sha: &str| MessageMediaRecord {
        thread_id: tid.into(),
        msg_id: mid.into(),
        variant: variant.into(),
        url_hash: format!("uh-{tid}-{mid}-{variant}"),
        sha256: Some(sha.into()),
        original_name: None,
        saved_user_path: None,
        cdn_status: MEDIA_CDN_STATUS_OK,
        updated_ts: 2_000,
    };
    store.link_message_media(&make_link("grp-del", "m-del-1", "primary", &sha_orphan)).unwrap();
    store.link_message_media(&make_link("grp-del", "m-del-1", "cloud", &sha_cloud)).unwrap();
    store.link_message_media(&make_link("grp-del", "m-shared-id", "primary", &sha_shared)).unwrap();
    store.link_message_media(&make_link("grp-keep", "m-keep-1", "primary", &sha_shared)).unwrap();

    store
        .save_chat_folder(&ChatFolderDto {
            id: "f-work".into(),
            name: "Công việc".into(),
            icon: "folder".into(),
            color: String::new(),
            thread_ids: vec!["grp-del".into(), "grp-keep".into()],
            excluded_thread_ids: vec!["grp-del".into()],
            include_kinds: Vec::new(),
            only_unread: false,
            exclude_muted: false,
            position: 1,
            remote_label_id: None,
        })
        .unwrap();

    let mut orphans = store.delete_thread("grp-del").unwrap();
    orphans.sort();
    assert_eq!(
        orphans,
        vec!["blobs/cloud.enc", "blobs/orphan.enc", "blobs/thumb.enc"]
    );

    let remaining_threads = store.list_threads(FolderFilter::All).unwrap();
    assert_eq!(remaining_threads.len(), 1);
    assert_eq!(remaining_threads[0].id, "grp-keep");
    assert!(store.load_messages("grp-del", None, 50).unwrap().is_empty());
    assert!(store.search_messages("bi mat nhom roi", 10).unwrap().is_empty());

    assert_eq!(store.load_messages("grp-keep", None, 50).unwrap().len(), 2);
    assert_eq!(store.search_messages("thong tin nhom giu", 10).unwrap().len(), 1);

    let trs = store
        .get_cached_translations(
            &[
                ("m-del-1".into(), "Bí mật nhóm rời".into()),
                ("m-keep-1".into(), "Thông tin nhóm giữ".into()),
                ("m-shared-id".into(), "Tin trùng id".into()),
            ],
            "EN",
        )
        .unwrap();
    assert!(!trs.contains_key("m-del-1"));
    assert_eq!(trs["m-keep-1"].translated_text, "Kept group info");
    assert_eq!(trs["m-shared-id"].translated_text, "Shared id msg");

    assert!(store.get_media_object(&sha_orphan).unwrap().is_none());
    assert!(store.get_media_object(&sha_thumb).unwrap().is_none());
    let cloud_after = store.get_media_object(&sha_cloud).unwrap().unwrap();
    assert_eq!(cloud_after.local_state, MEDIA_LOCAL_STATE_MISSING);
    assert!(cloud_after.local_rel_path.is_none());
    assert_eq!(cloud_after.cloud_file_id.as_deref(), Some("drv-99"));
    let shared_after = store.get_media_object(&sha_shared).unwrap().unwrap();
    assert_eq!(shared_after.local_state, MEDIA_LOCAL_STATE_LOCAL);
    assert_eq!(shared_after.local_rel_path.as_deref(), Some("blobs/shared.enc"));

    let folders = store.list_chat_folders().unwrap();
    assert_eq!(folders[0].thread_ids, vec!["grp-keep"]);
    assert!(folders[0].excluded_thread_ids.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reactions_persist_full_removal_cli_msg_id_lookup_and_peer_actor_tracking() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-react-sync-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("react_sync.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "7970889894523".into(),
            cli_msg_id: Some("1782286269667".into()),
            thread_id: "7560225984834507848".into(),
            sender_id: "211235336".into(),
            sender_name: "Bạn".into(),
            text: "Tin nhan tu dien thoai".into(),
            msg_type: "chat.text".into(),
            ts: 1_782_286_279_518,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "7970889894523".into(),
            cli_msg_id: None,
            thread_id: "7560225984834507848".into(),
            sender_id: "211235336".into(),
            sender_name: "Bạn".into(),
            text: "Tin nhan tu dien thoai".into(),
            msg_type: "chat.text".into(),
            ts: 1_782_286_279_518,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();

    let by_gid = store
        .get_message_by_ids("7560225984834507848", "7970889894523", None)
        .unwrap()
        .unwrap();
    assert_eq!(by_gid.cli_msg_id.as_deref(), Some("1782286269667"));
    let by_cid = store
        .get_message_by_ids("group_7560225984834507848", "0", Some("1782286269667"))
        .unwrap()
        .unwrap();
    assert_eq!(by_cid.msg_id, "7970889894523");

    let updated = store
        .apply_reaction_event(
            "7560225984834507848",
            "1782286269667",
            Some("1782286269667"),
            Some("u-alice"),
            Some("/-strong"),
            false,
            false,
        )
        .unwrap()
        .unwrap();
    assert_eq!(updated.msg_id, "7970889894523");
    assert_eq!(updated.reactions.len(), 1);
    assert_eq!(updated.reactions[0].emoji, "👍");
    assert_eq!(updated.reactions[0].count, 1);
    assert!(!updated.reactions[0].me);

    let replayed = store
        .apply_reaction_event(
            "7560225984834507848",
            "7970889894523",
            Some("1782286269667"),
            Some("u-alice"),
            Some("👍"),
            false,
            false,
        )
        .unwrap()
        .unwrap();
    assert_eq!(replayed.reactions[0].count, 1);

    let _ = store
        .apply_reaction_event(
            "7560225984834507848",
            "7970889894523",
            None,
            Some("u-bob"),
            Some("👍"),
            false,
            false,
        )
        .unwrap()
        .unwrap();
    let after_switch = store
        .apply_reaction_event(
            "7560225984834507848",
            "7970889894523",
            None,
            Some("u-alice"),
            Some("❤"),
            false,
            false,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        after_switch.reactions.iter().find(|r| r.emoji == "👍").unwrap().count,
        1
    );
    let heart = after_switch.reactions.iter().find(|r| r.emoji == "❤️").unwrap();
    assert_eq!(heart.count, 1);
    assert!(!heart.me);

    let after_self = store
        .apply_reaction_event(
            "7560225984834507848",
            "7970889894523",
            None,
            Some("211235336"),
            Some("❤️"),
            true,
            false,
        )
        .unwrap()
        .unwrap();
    let heart = after_self.reactions.iter().find(|r| r.emoji == "❤️").unwrap();
    assert_eq!(heart.count, 2);
    assert!(heart.me);

    let after_alice_remove = store
        .apply_reaction_event(
            "7560225984834507848",
            "7970889894523",
            None,
            Some("u-alice"),
            None,
            false,
            true,
        )
        .unwrap()
        .unwrap();
    let heart = after_alice_remove.reactions.iter().find(|r| r.emoji == "❤️").unwrap();
    assert_eq!(heart.count, 1);
    assert!(heart.me);

    let _ = store
        .apply_reaction_event(
            "7560225984834507848",
            "7970889894523",
            None,
            Some("211235336"),
            None,
            true,
            true,
        )
        .unwrap()
        .unwrap();
    let after_all_removed = store
        .apply_reaction_event(
            "7560225984834507848",
            "7970889894523",
            None,
            Some("u-bob"),
            None,
            false,
            true,
        )
        .unwrap()
        .unwrap();
    assert!(after_all_removed.reactions.is_empty());

    let reloaded = store
        .get_message("7560225984834507848", "7970889894523")
        .unwrap()
        .unwrap();
    assert!(reloaded.reactions.is_empty());

    store
        .upsert_message(&MessageDto {
            msg_id: "7970889899999".into(),
            cli_msg_id: None,
            thread_id: "dm-legacy".into(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: "Legacy".into(),
            msg_type: "chat.text".into(),
            ts: 1_782_286_999_111,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    let legacy_hit = store
        .get_message_by_ids("dm-legacy", "0", Some("1782286999111"))
        .unwrap()
        .unwrap();
    assert_eq!(legacy_hit.msg_id, "7970889899999");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn legacy_non_canonical_reactions_unreact_toggle_and_merge_cleanly() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-react-legacy-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("react_legacy.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m-legacy-1".into(),
            cli_msg_id: Some("1782287000001".into()),
            thread_id: "t-legacy".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Legacy emojis".into(),
            msg_type: "chat.text".into(),
            ts: 1_782_287_000_001,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: vec![
                ReactionSummary { emoji: "❤".into(), count: 1, me: true },
                ReactionSummary { emoji: "/-heart".into(), count: 1, me: false },
                ReactionSummary { emoji: "😡".into(), count: 1, me: false },
            ],
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();

    let after_unreact = store
        .apply_reaction_event("t-legacy", "m-legacy-1", None, None, Some("❤️"), true, true)
        .unwrap()
        .unwrap();
    let heart = after_unreact.reactions.iter().find(|r| r.emoji == "❤️").unwrap();
    assert_eq!(heart.count, 1);
    assert!(!heart.me);
    assert!(!after_unreact.reactions.iter().any(|r| r.emoji == "❤" || r.emoji == "/-heart"));
    let angry = after_unreact.reactions.iter().find(|r| r.emoji == "😠").unwrap();
    assert_eq!(angry.count, 1);
    assert!(!angry.me);

    let after_merge = store
        .apply_reaction_event("t-legacy", "m-legacy-1", None, None, Some("😠"), true, false)
        .unwrap()
        .unwrap();
    assert_eq!(
        after_merge.reactions.iter().filter(|r| r.emoji == "😠" || r.emoji == "😡").count(),
        1
    );
    let angry = after_merge.reactions.iter().find(|r| r.emoji == "😠").unwrap();
    assert_eq!(angry.count, 2);
    assert!(angry.me);

    store
        .upsert_message(&MessageDto {
            msg_id: "m-legacy-2".into(),
            cli_msg_id: None,
            thread_id: "t-legacy".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Legacy cry".into(),
            msg_type: "chat.text".into(),
            ts: 1_782_287_000_002,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: vec![ReactionSummary { emoji: "😭".into(), count: 1, me: true }],
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    let (toggled, removed) = store.toggle_reaction("t-legacy", "m-legacy-2", "😢").unwrap().unwrap();
    assert!(removed);
    assert!(toggled.reactions.is_empty());
    let reloaded = store.get_message("t-legacy", "m-legacy-2").unwrap().unwrap();
    assert!(reloaded.reactions.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ai_messages_encrypted_on_disk_chronological_and_clearable() {
    let dir = std::env::temp_dir().join(format!("teza-store-ai-msg-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("ai.db");
    let store = MessageStore::open(&db_path).unwrap();

    let entries = [
        AiStoredMessageDto {
            id: "ai-1".into(),
            session_id: "default".into(),
            role: "user".into(),
            content: "Bí mật dự án Alpha 2026".into(),
            model: "gemini-2.5-flash".into(),
            backend: "gemini_api".into(),
            ts: 1_700_000_001_000,
        },
        AiStoredMessageDto {
            id: "ai-2".into(),
            session_id: "default".into(),
            role: "assistant".into(),
            content: "Đã tóm tắt kế hoạch Alpha".into(),
            model: "gemini-2.5-flash".into(),
            backend: "gemini_api".into(),
            ts: 1_700_000_002_000,
        },
        AiStoredMessageDto {
            id: "ai-3".into(),
            session_id: "default".into(),
            role: "user".into(),
            content: "Dịch sang tiếng Anh".into(),
            model: "gemini-2.5-flash".into(),
            backend: "gemini_api".into(),
            ts: 1_700_000_003_000,
        },
        AiStoredMessageDto {
            id: "ai-other".into(),
            session_id: "session-2".into(),
            role: "user".into(),
            content: "Phiên khác".into(),
            model: String::new(),
            backend: "gemini_cli".into(),
            ts: 1_700_000_004_000,
        },
    ];
    for e in &entries {
        store.insert_ai_message(e).unwrap();
    }

    assert!(store
        .insert_ai_message(&AiStoredMessageDto {
            id: "ai-bad".into(),
            session_id: "default".into(),
            role: "system".into(),
            content: "nope".into(),
            model: String::new(),
            backend: String::new(),
            ts: 1_700_000_005_000,
        })
        .is_err());

    let latest2 = store.list_ai_messages("default", 2).unwrap();
    assert_eq!(latest2.len(), 2);
    assert_eq!(latest2[0].id, "ai-2");
    assert_eq!(latest2[0].role, "model");
    assert_eq!(latest2[0].content, "Đã tóm tắt kế hoạch Alpha");
    assert_eq!(latest2[1].id, "ai-3");
    assert_eq!(latest2[1].role, "user");
    assert!(store.list_ai_messages("default", 0).unwrap().is_empty());

    assert_split_v5_encrypted_on_disk(&db_path, &["Alpha", "Đã tóm tắt kế hoạch Alpha"]);

    assert_eq!(store.clear_ai_messages("default").unwrap(), 3);
    assert!(store.list_ai_messages("default", 10).unwrap().is_empty());
    assert_eq!(store.list_ai_messages("session-2", 10).unwrap().len(), 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ai_session_legacy_orphan_messages_backfill_on_list() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-ai-session-legacy-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("ai_legacy.db");
    let store = MessageStore::open(&db_path).unwrap();

    let long_first_prompt =
        "  Phân tích   chi tiết\nkế hoạch triển khai quý IV năm 2026 cho toàn bộ đội ngũ kỹ thuật  ";
    let long_last_reply = format!(
        "  Báo cáo\ttổng hợp\n{}",
        "Nội dung phản hồi dài để kiểm tra cắt ngắn preview sạch sẽ ".repeat(3)
    );
    for msg in [
        AiStoredMessageDto {
            id: "legacy-1".into(),
            session_id: "default".into(),
            role: "user".into(),
            content: long_first_prompt.into(),
            model: "gpt-4.1".into(),
            backend: "openai".into(),
            ts: 1_700_000_010_000,
        },
        AiStoredMessageDto {
            id: "legacy-2".into(),
            session_id: "default".into(),
            role: "assistant".into(),
            content: "Đã tiếp nhận yêu cầu.".into(),
            model: "gpt-4.1".into(),
            backend: "openai".into(),
            ts: 1_700_000_020_000,
        },
        AiStoredMessageDto {
            id: "legacy-3".into(),
            session_id: "default".into(),
            role: "model".into(),
            content: long_last_reply,
            model: "gpt-4.1".into(),
            backend: "openai".into(),
            ts: 1_700_000_030_000,
        },
        AiStoredMessageDto {
            id: "legacy-model-only-1".into(),
            session_id: "model-only".into(),
            role: "model".into(),
            content: "Xin chào! Tôi có thể giúp gì cho bạn?".into(),
            model: "gpt-4.1".into(),
            backend: "openai".into(),
            ts: 1_700_000_005_000,
        },
    ] {
        store.insert_ai_message(&msg).unwrap();
    }

    store.conn.execute("DELETE FROM ai_sessions", []).unwrap();

    let sessions = store.list_ai_sessions(10).unwrap();
    assert_eq!(sessions.len(), 2);

    let def = &sessions[0];
    assert_eq!(def.id, "default");
    assert_eq!(def.created_ts, 1_700_000_010_000);
    assert_eq!(def.updated_ts, 1_700_000_030_000);
    assert_eq!(def.message_count, 3);
    assert!(def.title.starts_with("Phân tích chi tiết kế hoạch"));
    assert!(def.title.ends_with('…'));
    assert!(def.title.chars().count() <= AI_SESSION_AUTO_TITLE_CHARS);
    assert!(!def.title.contains('\n'));
    assert!(def.last_preview.starts_with("Báo cáo tổng hợp Nội dung"));
    assert!(def.last_preview.ends_with('…'));
    assert!(def.last_preview.chars().count() <= AI_SESSION_PREVIEW_CHARS);
    assert!(!def.last_preview.contains('\n'));
    assert!(!def.last_preview.contains('\t'));

    let model_only = &sessions[1];
    assert_eq!(model_only.id, "model-only");
    assert_eq!(model_only.title, AI_SESSION_LEGACY_FALLBACK_TITLE);
    assert_eq!(model_only.created_ts, 1_700_000_005_000);
    assert_eq!(model_only.updated_ts, 1_700_000_005_000);
    assert_eq!(model_only.message_count, 1);
    assert_eq!(
        model_only.last_preview,
        "Xin chào! Tôi có thể giúp gì cho bạn?"
    );

    assert_split_v5_encrypted_on_disk(&db_path, &["Phân tích chi tiết", "Báo cáo tổng hợp"]);

    let sessions_again = store.list_ai_sessions(10).unwrap();
    assert_eq!(sessions_again, sessions);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ai_session_create_auto_title_rename_preview_and_delete() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-ai-session-crud-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("ai_sessions.db");
    let store = MessageStore::open(&db_path).unwrap();

    assert!(store
        .create_ai_session("   ", "Hợp lệ", 1_700_000_000_000)
        .is_err());
    let too_long_id = "s".repeat(AI_SESSION_MAX_ID_CHARS + 1);
    assert!(store
        .create_ai_session(&too_long_id, "Hợp lệ", 1_700_000_000_000)
        .is_err());

    let s1 = store
        .create_ai_session("sess-1", "   ", 1_700_000_001_000)
        .unwrap();
    assert_eq!(s1.id, "sess-1");
    assert_eq!(s1.title, AI_SESSION_DEFAULT_TITLE);
    assert_eq!(s1.created_ts, 1_700_000_001_000);
    assert_eq!(s1.updated_ts, 1_700_000_001_000);
    assert_eq!(s1.message_count, 0);
    assert_eq!(s1.last_preview, "");

    let long_custom_title = "Đ".repeat(AI_SESSION_MAX_TITLE_CHARS + 30);
    let s_long = store
        .create_ai_session("sess-long", &long_custom_title, 1_700_000_000_500)
        .unwrap();
    assert_eq!(s_long.title.chars().count(), AI_SESSION_MAX_TITLE_CHARS);

    let s_long_dup = store
        .create_ai_session("sess-long", "", 1_700_000_009_999)
        .unwrap();
    assert_eq!(s_long_dup.title, s_long.title);
    assert_eq!(s_long_dup.created_ts, 1_700_000_000_500);

    store
        .insert_ai_message(&AiStoredMessageDto {
            id: "m-1".into(),
            session_id: "sess-1".into(),
            role: "assistant".into(),
            content: "Chào bạn, hãy đặt câu hỏi!".into(),
            model: "m1".into(),
            backend: "b1".into(),
            ts: 1_700_000_002_000,
        })
        .unwrap();
    let after_model = store.list_ai_sessions(10).unwrap();
    let s1_after_model = after_model.iter().find(|s| s.id == "sess-1").unwrap();
    assert_eq!(s1_after_model.title, AI_SESSION_DEFAULT_TITLE);
    assert_eq!(s1_after_model.updated_ts, 1_700_000_002_000);
    assert_eq!(s1_after_model.message_count, 1);

    store
        .insert_ai_message(&AiStoredMessageDto {
            id: "m-2".into(),
            session_id: "sess-1".into(),
            role: "user".into(),
            content: "  Tóm tắt\nnhanh danh sách công việc ưu tiên trong tuần tới giúp mình nhé! "
                .into(),
            model: "m1".into(),
            backend: "b1".into(),
            ts: 1_700_000_003_000,
        })
        .unwrap();
    let after_first_user = store.list_ai_sessions(10).unwrap();
    let s1_upgraded = after_first_user.iter().find(|s| s.id == "sess-1").unwrap();
    assert!(s1_upgraded.title.starts_with("Tóm tắt nhanh danh sách"));
    assert!(s1_upgraded.title.ends_with('…'));
    assert!(s1_upgraded.title.chars().count() <= AI_SESSION_AUTO_TITLE_CHARS);
    assert!(!s1_upgraded.title.contains('\n'));
    assert_eq!(s1_upgraded.updated_ts, 1_700_000_003_000);
    let auto_title = s1_upgraded.title.clone();

    let long_followup = format!(
        "Câu hỏi tiếp theo:\n{}",
        "Chi tiết hạng mục số một cần kiểm tra kỹ lưỡng ".repeat(3)
    );
    store
        .insert_ai_message(&AiStoredMessageDto {
            id: "m-3".into(),
            session_id: "sess-1".into(),
            role: "user".into(),
            content: long_followup,
            model: "m1".into(),
            backend: "b1".into(),
            ts: 1_700_000_004_000,
        })
        .unwrap();
    let after_second_user = store.list_ai_sessions(10).unwrap();
    let s1_second = after_second_user.iter().find(|s| s.id == "sess-1").unwrap();
    assert_eq!(s1_second.title, auto_title);
    assert_eq!(s1_second.message_count, 3);
    assert_eq!(s1_second.updated_ts, 1_700_000_004_000);
    assert!(s1_second.last_preview.starts_with("Câu hỏi tiếp theo: Chi tiết"));
    assert!(s1_second.last_preview.ends_with('…'));
    assert!(s1_second.last_preview.chars().count() <= AI_SESSION_PREVIEW_CHARS);

    store
        .insert_ai_message(&AiStoredMessageDto {
            id: "m-s2-1".into(),
            session_id: "sess-2".into(),
            role: "user".into(),
            content: "Viết email cảm ơn khách hàng".into(),
            model: "m1".into(),
            backend: "b1".into(),
            ts: 1_700_000_010_000,
        })
        .unwrap();

    assert!(store.rename_ai_session("", "Hợp lệ").is_err());
    assert!(store.rename_ai_session("sess-1", "   ").is_err());
    assert!(store
        .rename_ai_session("sess-1", &"A".repeat(AI_SESSION_MAX_TITLE_CHARS + 1))
        .is_err());
    assert!(store.rename_ai_session("non-existent", "Hợp lệ").is_err());

    let renamed = store
        .rename_ai_session("sess-1", "  Bí mật Kế hoạch   Phát hành 2026  ")
        .unwrap();
    assert_eq!(renamed.id, "sess-1");
    assert_eq!(renamed.title, "Bí mật Kế hoạch Phát hành 2026");
    assert_eq!(renamed.created_ts, 1_700_000_001_000);
    assert_eq!(renamed.updated_ts, 1_700_000_004_000);
    assert_eq!(renamed.message_count, 3);
    assert_eq!(renamed.last_preview, s1_second.last_preview);

    assert_split_v5_encrypted_on_disk(&db_path, &["Bí mật Kế hoạch Phát hành 2026", "Phát hành"]);

    assert!(store.list_ai_sessions(0).unwrap().is_empty());
    let top1 = store.list_ai_sessions(1).unwrap();
    assert_eq!(top1.len(), 1);
    assert_eq!(top1[0].id, "sess-2");
    assert_eq!(top1[0].title, "Viết email cảm ơn khách hàng");

    let all = store.list_ai_sessions(10).unwrap();
    let ids: Vec<&str> = all.iter().map(|s| s.id.as_str()).collect();
    assert_eq!(ids, vec!["sess-2", "sess-1", "sess-long"]);

    assert_eq!(store.clear_ai_messages("sess-1").unwrap(), 3);
    let after_clear = store.list_ai_sessions(10).unwrap();
    let s1_cleared = after_clear.iter().find(|s| s.id == "sess-1").unwrap();
    assert_eq!(s1_cleared.title, "Bí mật Kế hoạch Phát hành 2026");
    assert_eq!(s1_cleared.message_count, 0);
    assert_eq!(s1_cleared.last_preview, "");

    assert_eq!(store.delete_ai_session("sess-2").unwrap(), 1);
    assert!(store.list_ai_messages("sess-2", 10).unwrap().is_empty());
    let remaining = store.list_ai_sessions(10).unwrap();
    let remaining_ids: Vec<&str> = remaining.iter().map(|s| s.id.as_str()).collect();
    assert_eq!(remaining_ids, vec!["sess-1", "sess-long"]);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn list_unread_messages_for_summary_respects_watermark_and_fallback() {
    let dir =
        std::env::temp_dir().join(format!("teza-store-unread-sum-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("unread_sum.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    let make_msg = |tid: &str, id: &str, ts: i64, outgoing: bool, recalled: bool| MessageDto {
        msg_id: id.into(),
        cli_msg_id: None,
        thread_id: tid.into(),
        sender_id: if outgoing { "me".into() } else { "peer".into() },
        sender_name: if outgoing { "Bạn".into() } else { "An".into() },
        text: format!("Nội dung {id}"),
        msg_type: "chat.text".into(),
        ts,
        is_outgoing: outgoing,
        is_recalled: recalled,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    };

    store
        .upsert_thread(&ThreadDto {
            id: "t-wm".into(),
            title: "Nhóm A".into(),
            avatar: String::new(),
            kind: ThreadKind::Group,
            last_preview: "hi".into(),
            last_ts: 1_700_000_050_000,
            unread_count: 3,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 1_700_000_020_000,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    for (id, ts, out, rec) in [
        ("m1", 1_700_000_010_000, false, false),
        ("m2", 1_700_000_020_000, false, false),
        ("m3", 1_700_000_030_000, false, false),
        ("m4", 1_700_000_035_000, true, false),
        ("m5", 1_700_000_040_000, false, true),
        ("m6", 1_700_000_050_000, false, false),
    ] {
        store
            .upsert_message(&make_msg("t-wm", id, ts, out, rec))
            .unwrap();
    }

    let unread = store.list_unread_messages_for_summary("t-wm", 20).unwrap();
    let ids: Vec<&str> = unread.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(ids, vec!["m3", "m4", "m6"]);

    let capped = store.list_unread_messages_for_summary("t-wm", 2).unwrap();
    let capped_ids: Vec<&str> = capped.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(capped_ids, vec!["m4", "m6"]);

    store
        .upsert_thread(&ThreadDto {
            id: "t-zero".into(),
            title: "Nhóm B".into(),
            original_name: String::new(),
            alias: String::new(),
            avatar: String::new(),
            kind: ThreadKind::Group,
            last_preview: "hi".into(),
            last_ts: 1_700_000_200_000,
            unread_count: 3,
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
    for i in 1..=15_i64 {
        store
            .upsert_message(&make_msg(
                "t-zero",
                &format!("in-{i:02}"),
                1_700_000_000_000 + i * 1_000,
                false,
                false,
            ))
            .unwrap();
    }
    store
        .upsert_message(&make_msg("t-zero", "out-1", 1_700_000_099_000, true, false))
        .unwrap();

    let fallback10 = store.list_unread_messages_for_summary("t-zero", 40).unwrap();
    assert_eq!(fallback10.len(), 10);
    assert_eq!(fallback10[0].msg_id, "in-06");
    assert_eq!(fallback10[9].msg_id, "in-15");
    assert!(fallback10.iter().all(|m| !m.is_outgoing));

    let fallback5 = store.list_unread_messages_for_summary("t-zero", 5).unwrap();
    assert_eq!(fallback5.len(), 5);
    assert_eq!(fallback5[0].msg_id, "in-11");
    assert_eq!(fallback5[4].msg_id, "in-15");

    store.mark_thread_read("t-wm").unwrap();
    assert!(store
        .list_unread_messages_for_summary("t-wm", 20)
        .unwrap()
        .is_empty());
    store
        .conn
        .execute(
            "UPDATE threads SET unread_count = 2 WHERE id = 't-wm'",
            [],
        )
        .unwrap();
    let marked_unread = store.list_unread_messages_for_summary("t-wm", 20).unwrap();
    assert!(!marked_unread.is_empty());
    assert!(marked_unread.iter().all(|m| !m.is_outgoing));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn compute_next_occurrence_ts_handles_once_daily_weekly_and_monthly_rollover() {
    let jan31_2026 = DateTime::parse_from_rfc3339("2026-01-31T09:30:00Z")
        .unwrap()
        .timestamp_millis();
    let feb28_2026 = DateTime::parse_from_rfc3339("2026-02-28T09:30:00Z")
        .unwrap()
        .timestamp_millis();
    let mar31_2026 = DateTime::parse_from_rfc3339("2026-03-31T09:30:00Z")
        .unwrap()
        .timestamp_millis();

    assert_eq!(
        compute_next_occurrence_in_tz(&Utc, jan31_2026, Some(31), "once", jan31_2026),
        None
    );
    assert_eq!(
        compute_next_occurrence_in_tz(&Utc, jan31_2026, Some(31), "daily", jan31_2026),
        Some(jan31_2026 + DAY_MS)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(
            &Utc,
            jan31_2026,
            Some(31),
            "daily",
            jan31_2026 + 3 * DAY_MS + 10_000
        ),
        Some(jan31_2026 + 4 * DAY_MS)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(&Utc, jan31_2026, Some(31), "weekly", jan31_2026),
        Some(jan31_2026 + WEEK_MS)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(
            &Utc,
            jan31_2026,
            Some(31),
            "monthly",
            jan31_2026 + 1_000
        ),
        Some(feb28_2026)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(
            &Utc,
            jan31_2026,
            Some(31),
            "monthly",
            feb28_2026 + 60_000
        ),
        Some(mar31_2026)
    );
    let jan31_2028 = DateTime::parse_from_rfc3339("2028-01-31T08:00:00Z")
        .unwrap()
        .timestamp_millis();
    let feb29_2028 = DateTime::parse_from_rfc3339("2028-02-29T08:00:00Z")
        .unwrap()
        .timestamp_millis();
    assert_eq!(
        compute_next_occurrence_in_tz(&Utc, jan31_2028, Some(31), "monthly", jan31_2028),
        Some(feb29_2028)
    );

    let local_jan31 = resolve_local_datetime_in_tz(
        &Local,
        NaiveDate::from_ymd_opt(2026, 1, 31)
            .unwrap()
            .and_hms_opt(9, 30, 0)
            .unwrap(),
    )
    .unwrap()
    .timestamp_millis();
    let local_feb28 = resolve_local_datetime_in_tz(
        &Local,
        NaiveDate::from_ymd_opt(2026, 2, 28)
            .unwrap()
            .and_hms_opt(9, 30, 0)
            .unwrap(),
    )
    .unwrap()
    .timestamp_millis();
    let local_mar31 = resolve_local_datetime_in_tz(
        &Local,
        NaiveDate::from_ymd_opt(2026, 3, 31)
            .unwrap()
            .and_hms_opt(9, 30, 0)
            .unwrap(),
    )
    .unwrap()
    .timestamp_millis();
    assert_eq!(compute_next_occurrence_ts(local_jan31, "once", local_jan31), None);
    assert_eq!(
        compute_next_occurrence_ts(local_jan31, "monthly", local_jan31 + 1_000),
        Some(local_feb28)
    );
    assert_eq!(
        compute_next_occurrence_ts_with_anchor(
            local_feb28,
            Some(31),
            "monthly",
            local_feb28 + 1_000
        ),
        Some(local_mar31)
    );
}

#[test]
fn scheduled_messages_encrypted_atomic_claim_recovery_recurrence_and_misfire() {
    let dir = std::env::temp_dir().join(format!("teza-store-sched-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("sched.db");
    let store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "grp-ops".into(),
            title: "Nhóm Vận Hành Mật".into(),
            avatar: String::new(),
            kind: ThreadKind::Group,
            last_preview: String::new(),
            last_ts: 1_700_000_000_000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();

    let base_ts = 1_750_000_000_000_i64;
    let s1 = store
        .create_scheduled_message(&NewScheduledMessageInput {
            thread_id: "grp-ops".into(),
            thread_title: String::new(),
            thread_kind: String::new(),
            text: "Báo cáo doanh thu mật 999".into(),
            attachment_path: r"J:\secret\report.pdf".into(),
            send_at_ts: base_ts,
            recurrence: "once".into(),
            misfire_policy: "ask".into(),
            misfire_grace_secs: 600,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(s1.thread_title, "Nhóm Vận Hành Mật");
    assert_eq!(s1.thread_kind, "group");
    assert_eq!(s1.status, "pending");

    let s2 = store
        .create_scheduled_message(&NewScheduledMessageInput {
            thread_id: "u-bob".into(),
            thread_title: "Bob".into(),
            thread_kind: "direct".into(),
            text: "Chào buổi sáng".into(),
            attachment_path: String::new(),
            send_at_ts: base_ts + 5_000,
            recurrence: "daily".into(),
            misfire_policy: "skip".into(),
            misfire_grace_secs: 300,
            ..Default::default()
        })
        .unwrap();

    let s3 = store
        .create_scheduled_message(&NewScheduledMessageInput {
            thread_id: "u-future".into(),
            thread_title: "Future".into(),
            thread_kind: "direct".into(),
            text: "Tương lai".into(),
            attachment_path: String::new(),
            send_at_ts: base_ts + 60_000,
            recurrence: "once".into(),
            misfire_policy: "send_on_resume".into(),
            misfire_grace_secs: 600,
            ..Default::default()
        })
        .unwrap();

    assert_split_v5_encrypted_on_disk(&db_path, &["Nhóm Vận Hành Mật", "doanh thu mật 999", "report.pdf"]);

    let updated = store
        .update_scheduled_message(
            &s1.id,
            &UpdateScheduledMessageInput {
                text: Some("Báo cáo đã cập nhật".into()),
                ..Default::default()
            },
        )
        .unwrap()
        .unwrap();
    assert_eq!(updated.text, "Báo cáo đã cập nhật");
    assert_eq!(store.next_pending_schedule_ts().unwrap(), Some(base_ts));

    let claimed = store
        .claim_due_scheduled_messages(base_ts + 10_000, 10)
        .unwrap();
    let claimed_ids: Vec<&str> = claimed.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(claimed_ids, vec![s1.id.as_str(), s2.id.as_str()]);
    assert!(claimed.iter().all(|c| c.status == "sending"));
    assert!(store
        .claim_due_scheduled_messages(base_ts + 10_000, 10)
        .unwrap()
        .is_empty());
    assert_eq!(
        store.next_pending_schedule_ts().unwrap(),
        Some(base_ts + 60_000)
    );

    store
        .conn
        .execute(
            "UPDATE scheduled_messages SET retry_count = 2 WHERE id = ?1",
            params![&s2.id],
        )
        .unwrap();
    let recovered = store
        .recover_stuck_sending_schedules(base_ts + 15_000)
        .unwrap();
    assert_eq!(recovered, 2);
    let s1_rec = store.get_scheduled_message(&s1.id).unwrap().unwrap();
    assert_eq!(s1_rec.status, "pending");
    assert_eq!(s1_rec.retry_count, 1);
    let s2_rec = store.get_scheduled_message(&s2.id).unwrap().unwrap();
    assert_eq!(s2_rec.status, "failed");
    assert_eq!(s2_rec.retry_count, 3);

    let s2_now = store
        .reschedule_now(&s2.id, base_ts + 20_000)
        .unwrap()
        .unwrap();
    assert_eq!(s2_now.status, "pending");
    assert_eq!(s2_now.send_at_ts, base_ts + 5_000);
    assert_eq!(s2_now.next_attempt_ts, Some(base_ts + 20_000));
    assert!(s2_now.bypass_misfire);
    assert_eq!(s2_now.retry_count, 0);
    assert!(s2_now.last_error.is_empty());

    let expected_s2_next1 =
        compute_next_occurrence_ts(base_ts + 5_000, "daily", base_ts + 20_000).unwrap();
    let s2_done = store
        .complete_scheduled_message(&s2.id, base_ts + 20_000)
        .unwrap()
        .unwrap();
    assert_eq!(s2_done.status, "pending");
    assert_eq!(s2_done.send_at_ts, expected_s2_next1);
    assert_eq!(s2_done.next_attempt_ts, None);
    assert!(!s2_done.bypass_misfire);
    assert_eq!(s2_done.sent_at_ts, base_ts + 20_000);

    let skip_now = expected_s2_next1 + 700_000;
    let expected_s2_next2 =
        compute_next_occurrence_ts(expected_s2_next1, "daily", skip_now).unwrap();
    let s2_skipped = store
        .mark_scheduled_message_missed(&s2.id, "Bỏ qua do tắt máy", skip_now)
        .unwrap()
        .unwrap();
    assert_eq!(s2_skipped.status, "pending");
    assert_eq!(s2_skipped.send_at_ts, expected_s2_next2);
    assert_eq!(s2_skipped.next_attempt_ts, None);
    assert!(!s2_skipped.bypass_misfire);

    let s1_retry = store
        .fail_or_retry_scheduled_message(
            &s1.id,
            "Lỗi mạng tạm thời",
            Some(base_ts + 50_000),
            base_ts + 20_000,
        )
        .unwrap()
        .unwrap();
    assert_eq!(s1_retry.status, "pending");
    assert_eq!(s1_retry.send_at_ts, base_ts);
    assert_eq!(s1_retry.next_attempt_ts, Some(base_ts + 50_000));
    assert_eq!(s1_retry.retry_count, 2);

    let s1_missed = store
        .mark_scheduled_message_missed(&s1.id, "Quá hạn chờ xác nhận", base_ts + 2_000_000)
        .unwrap()
        .unwrap();
    assert_eq!(s1_missed.status, "missed");

    let err_list = store
        .list_scheduled_messages(Some("failed,missed"), 50)
        .unwrap();
    assert_eq!(err_list.len(), 1);
    assert_eq!(err_list[0].id, s1.id);

    let _ = store.reschedule_now(&s1.id, base_ts + 2_001_000).unwrap();
    let s1_sent = store
        .complete_scheduled_message(&s1.id, base_ts + 2_002_000)
        .unwrap()
        .unwrap();
    assert_eq!(s1_sent.status, "sent");
    assert_eq!(s1_sent.sent_at_ts, base_ts + 2_002_000);

    assert!(store.cancel_scheduled_message(&s3.id).unwrap());
    assert_eq!(
        store.get_scheduled_message(&s3.id).unwrap().unwrap().status,
        "cancelled"
    );
    assert!(store.delete_scheduled_message(&s3.id).unwrap());
    assert!(store.get_scheduled_message(&s3.id).unwrap().is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn scheduled_attachment_path_reference_handles_plaintext_case_and_row_encrypted_rows() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-sched-attref-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("sched_attref.db");
    let store = MessageStore::open(&db_path).unwrap();

    let snap_path = r"J:\Teza\scheduled_snapshots\snap_001__ĐƠN XIN PHÉP.pdf";
    let base_ts = 1_800_000_000_000i64;
    let s1 = store
        .create_scheduled_message(&NewScheduledMessageInput {
            thread_id: "u1".into(),
            thread_title: "User 1".into(),
            thread_kind: "direct".into(),
            text: "Doc 1".into(),
            attachment_path: snap_path.into(),
            send_at_ts: base_ts,
            ..Default::default()
        })
        .unwrap();
    let s2 = store
        .create_scheduled_message(&NewScheduledMessageInput {
            thread_id: "u2".into(),
            thread_title: "User 2".into(),
            thread_kind: "direct".into(),
            text: "Doc 2".into(),
            attachment_path: snap_path.into(),
            send_at_ts: base_ts + 60_000,
            ..Default::default()
        })
        .unwrap();

    // Simulate a legacy v4 / row-level AEAD-encrypted attachment_path on s2.
    let enc_s2 = store
        .cipher
        .encrypt_row_v4(&sched_aad(&s2.id), snap_path)
        .unwrap();
    assert!(enc_s2.starts_with(ENC_PREFIX));
    store
        .conn
        .execute(
            "UPDATE scheduled_messages SET attachment_path = ?1 WHERE id = ?2",
            params![enc_s2, &s2.id],
        )
        .unwrap();

    // Exact match and Windows case-insensitive match both succeed while s1 exists.
    assert!(store.is_scheduled_attachment_path_referenced(snap_path).unwrap());
    if cfg!(windows) {
        assert!(store
            .is_scheduled_attachment_path_referenced(&snap_path.to_ascii_lowercase())
            .unwrap());
    }

    // Deleting s1 leaves only the row-encrypted s2; snapshot MUST remain referenced!
    assert!(store.delete_scheduled_message(&s1.id).unwrap());
    assert!(store.is_scheduled_attachment_path_referenced(snap_path).unwrap());
    if cfg!(windows) {
        assert!(store
            .is_scheduled_attachment_path_referenced(&snap_path.to_ascii_uppercase())
            .unwrap());
    }

    assert_eq!(
        store.is_scheduled_attachment_path_referenced(&snap_path.to_lowercase()).unwrap(),
        cfg!(windows)
    );
    assert_eq!(
        store.is_scheduled_attachment_path_referenced(&snap_path.replace('\\', "/")).unwrap(),
        cfg!(windows)
    );
    store.complete_scheduled_message(&s2.id, base_ts + 60_000).unwrap();
    assert!(!store.is_scheduled_attachment_path_referenced(snap_path).unwrap());

    // Removing the completed row should leave the path unreferenced.
    assert!(store.delete_scheduled_message(&s2.id).unwrap());
    assert!(!store.is_scheduled_attachment_path_referenced(snap_path).unwrap());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn api_clients_hash_only_verification_audit_cap_and_idempotency_ttl() {
    let dir = std::env::temp_dir().join(format!("teza-store-localapi-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("localapi.db");
    let store = MessageStore::open(&db_path).unwrap();

    let t1 = generate_api_token().unwrap();
    let t2 = generate_api_token().unwrap();
    assert!(t1.starts_with("teza_"));
    assert_eq!(t1.len(), 48);
    assert_ne!(t1, t2);
    let h1 = hash_api_token(&t1);
    assert_eq!(h1.len(), 64);
    assert!(h1.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));

    let created = store
        .create_api_client(
            "n8n Workflow",
            &["send".into(), "read_threads".into()],
            &["t-1".into(), "t-2".into(), "t-1".into()],
            30,
        )
        .unwrap();
    assert!(created.raw_token.starts_with("teza_"));
    assert_eq!(created.client.allowed_thread_ids, vec!["t-1", "t-2"]);
    assert_eq!(created.client.rate_limit_per_min, 30);
    assert!(!format!("{created:?}").contains(&created.raw_token));

    {
        let (stored_hash, stored_prefix): (String, String) = store
            .conn
            .query_row(
                "SELECT token_hash, token_prefix FROM api_clients WHERE id = ?1",
                params![&created.client.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(stored_hash, hash_api_token(&created.raw_token));
        assert_ne!(stored_hash, created.raw_token);
        assert!(stored_prefix.len() <= 12);
        assert_ne!(stored_prefix, created.raw_token);
        assert_split_v5_encrypted_on_disk(&db_path, &[&created.raw_token]);
    }

    let verified = store
        .verify_api_token(&created.raw_token, 1_750_000_010_000)
        .unwrap()
        .unwrap();
    assert_eq!(verified.id, created.client.id);
    assert_eq!(verified.last_used_at, 1_750_000_010_000);
    assert!(store
        .verify_api_token("teza_wrong_token", 1_750_000_020_000)
        .unwrap()
        .is_none());
    assert!(store
        .verify_api_token(&format!(" {} ", created.raw_token), 1_750_000_020_000)
        .unwrap()
        .is_none());

    let disabled = store
        .update_api_client(&created.client.id, Some(false), None, None, None)
        .unwrap()
        .unwrap();
    assert!(!disabled.enabled);
    assert!(store
        .verify_api_token(&created.raw_token, 1_750_000_030_000)
        .unwrap()
        .is_none());

    let reenabled = store
        .update_api_client(
            &created.client.id,
            Some(true),
            Some(&["schedule".into()]),
            Some(&[]),
            Some(45),
        )
        .unwrap()
        .unwrap();
    assert!(reenabled.enabled);
    assert_eq!(reenabled.scopes, vec!["schedule"]);
    assert!(reenabled.allowed_thread_ids.is_empty());
    assert_eq!(reenabled.rate_limit_per_min, 45);
    assert_eq!(store.list_api_clients().unwrap().len(), 1);

    let t0 = 1_750_000_000_000_i64;
    store
        .put_api_idempotency(
            &created.client.id,
            "idem-old",
            200,
            r#"{"ok":true,"secret":"payload-old"}"#,
            t0,
        )
        .unwrap();
    assert_split_v5_encrypted_on_disk(&db_path, &["payload-old"]);
    assert_eq!(
        store
            .get_api_idempotency(&created.client.id, "idem-old", 60_000, t0 + 30_000)
            .unwrap(),
        Some((200, r#"{"ok":true,"secret":"payload-old"}"#.to_string()))
    );
    assert_eq!(
        store
            .get_api_idempotency(&created.client.id, "idem-old", 60_000, t0 + 60_001)
            .unwrap(),
        None
    );

    store
        .put_api_idempotency(&created.client.id, "idem-stale", 200, r#"{"old":1}"#, t0)
        .unwrap();
    store
        .put_api_idempotency(
            &created.client.id,
            "idem-fresh",
            201,
            r#"{"fresh":1}"#,
            t0 + DAY_MS + 10_000,
        )
        .unwrap();
    assert!(store
        .get_api_idempotency(
            &created.client.id,
            "idem-stale",
            2 * DAY_MS,
            t0 + DAY_MS + 10_000
        )
        .unwrap()
        .is_none());
    assert_eq!(
        store
            .get_api_idempotency(
                &created.client.id,
                "idem-fresh",
                DAY_MS,
                t0 + DAY_MS + 20_000
            )
            .unwrap(),
        Some((201, r#"{"fresh":1}"#.to_string()))
    );

    for i in 1..=510_i64 {
        store
            .append_api_audit_log(
                &created.client.id,
                "n8n Workflow",
                "POST",
                "/v1/messages/send",
                "t-1",
                200,
                "ok",
                &format!("Chi tiết bí mật #{i}"),
                t0 + i * 1_000,
            )
            .unwrap();
    }
    let logs = store.list_api_audit_logs(600).unwrap();
    assert_eq!(logs.len(), 500);
    assert_eq!(logs[0].detail, "Chi tiết bí mật #510");
    assert_eq!(logs[499].detail, "Chi tiết bí mật #11");
    assert_split_v5_encrypted_on_disk(&db_path, &["Chi tiết bí mật #510", "bí mật"]);
    assert_eq!(store.clear_api_audit_logs().unwrap(), 500);
    assert!(store.list_api_audit_logs(10).unwrap().is_empty());

    assert!(store.delete_api_client(&created.client.id).unwrap());
    assert!(store
        .verify_api_token(&created.raw_token, t0 + DAY_MS + 30_000)
        .unwrap()
        .is_none());
    assert!(store
        .get_api_idempotency(&created.client.id, "idem-fresh", DAY_MS, t0 + DAY_MS + 30_000)
        .unwrap()
        .is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn find_media_original_name_by_hash_prefers_primary_and_skips_empty_names() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-media-name-hash-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("media_name_hash.db");
    let store = MessageStore::open(&db_path).unwrap();

    assert_eq!(store.find_media_original_name_by_hash("").unwrap(), None);
    assert_eq!(
        store.find_media_original_name_by_hash("missing-hash").unwrap(),
        None
    );

    let hash = "uh-photo-abc123";
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t-1".into(),
            msg_id: "m-1".into(),
            variant: "thumb".into(),
            url_hash: hash.into(),
            sha256: None,
            original_name: Some("fallback_thumb.webp".into()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 5_000,
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t-1".into(),
            msg_id: "m-2".into(),
            variant: "primary".into(),
            url_hash: hash.into(),
            sha256: None,
            original_name: Some("   ".into()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 6_000,
        })
        .unwrap();
    assert_eq!(
        store.find_media_original_name_by_hash(hash).unwrap(),
        Some("fallback_thumb.webp".to_string())
    );

    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t-2".into(),
            msg_id: "m-3".into(),
            variant: "primary".into(),
            url_hash: hash.into(),
            sha256: None,
            original_name: Some("bao_cao_2026.11.26.png".into()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 4_000,
        })
        .unwrap();
    assert_eq!(
        store.find_media_original_name_by_hash(hash).unwrap(),
        Some("bao_cao_2026.11.26.png".to_string())
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn search_messages_supports_korean_substrings_nfd_nfc_choseong_and_vietnamese() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-ko-search-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("ko_search.db");

    {
        let mut store = MessageStore::open(&db_path).unwrap();
        let msgs = [
            MessageDto {
                msg_id: "ko-1".into(),
                cli_msg_id: None,
                thread_id: "t-ko".into(),
                sender_id: "u-kim".into(),
                sender_name: "김민수".into(),
                text: "김부장님께 보고서 보냈습니다".into(),
                msg_type: "chat.text".into(),
                ts: 1_700_000_100_000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            },
            MessageDto {
                msg_id: "ko-2".into(),
                cli_msg_id: None,
                thread_id: "t-ko".into(),
                sender_id: "u-park".into(),
                sender_name: "박지영".into(),
                text: "회의실에서 만나요".into(),
                msg_type: "chat.text".into(),
                ts: 1_700_000_200_000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            },
            MessageDto {
                msg_id: "ko-3".into(),
                cli_msg_id: None,
                thread_id: "t-ko".into(),
                sender_id: "u-kim".into(),
                sender_name: "\u{1100}\u{1175}\u{11B7}\u{1106}\u{1175}\u{11AB}\u{1109}\u{116E}"
                    .into(),
                text: "\u{110B}\u{1169}\u{1102}\u{1173}\u{11AF}\u{1107}\u{1169}\u{1100}\u{1169}\u{1109}\u{1165} 확인 부탁드립니다"
                    .into(),
                msg_type: "chat.text".into(),
                ts: 1_700_000_300_000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            },
            MessageDto {
                msg_id: "vi-1".into(),
                cli_msg_id: None,
                thread_id: "t-vi".into(),
                sender_id: "u-minh".into(),
                sender_name: "Nguy\u{0065}\u{0302}\u{0303}n V\u{0061}\u{0306}n Minh".into(),
                text: "Đà Nẵng báo cáo tiến độ dự án".into(),
                msg_type: "chat.text".into(),
                ts: 1_700_000_400_000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            },
        ];
        for m in &msgs {
            store.upsert_message(m).unwrap();
        }

        let bujang = store.search_messages("부장", 20).unwrap();
        assert_eq!(
            bujang.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
            vec!["ko-1"]
        );

        let sil = store.search_messages("실", 20).unwrap();
        assert_eq!(
            sil.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
            vec!["ko-2"]
        );

        let bogoseo = store.search_messages("보고서", 20).unwrap();
        assert_eq!(
            bogoseo.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
            vec!["ko-3", "ko-1"]
        );

        let nfd_bujang = "\u{1107}\u{116E}\u{110C}\u{1161}\u{11BC}";
        let nfd_hits = store.search_messages(nfd_bujang, 20).unwrap();
        assert_eq!(
            nfd_hits.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
            vec!["ko-1"]
        );

        let nfc_hits = store.search_messages("오늘보고서", 20).unwrap();
        assert_eq!(
            nfc_hits.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
            vec!["ko-3"]
        );

        let cho_hy = store.search_messages("ㅎㅇ", 20).unwrap();
        assert_eq!(
            cho_hy
                .iter()
                .map(|m| m.msg_id.as_str())
                .collect::<Vec<_>>(),
            vec!["ko-3", "ko-2"]
        );

        let cho_meeting = store.search_messages("ㅎㅇㅅ", 20).unwrap();
        assert_eq!(
            cho_meeting
                .iter()
                .map(|m| m.msg_id.as_str())
                .collect::<Vec<_>>(),
            vec!["ko-2"]
        );

        let cho_sender = store.search_messages("ㄱㅁㅅ", 20).unwrap();
        assert_eq!(
            cho_sender
                .iter()
                .map(|m| m.msg_id.as_str())
                .collect::<Vec<_>>(),
            vec!["ko-3", "ko-1"]
        );

        let cho_mixed = store.search_messages("ㄱㅁㅅ 오늘", 20).unwrap();
        assert_eq!(
            cho_mixed
                .iter()
                .map(|m| m.msg_id.as_str())
                .collect::<Vec<_>>(),
            vec!["ko-3"]
        );

        let vi_ascii_sender = store.search_messages("nguyen van minh", 20).unwrap();
        assert_eq!(
            vi_ascii_sender
                .iter()
                .map(|m| m.msg_id.as_str())
                .collect::<Vec<_>>(),
            vec!["vi-1"]
        );
        let vi_ascii_text = store.search_messages("da nang bao cao", 20).unwrap();
        assert_eq!(
            vi_ascii_text
                .iter()
                .map(|m| m.msg_id.as_str())
                .collect::<Vec<_>>(),
            vec!["vi-1"]
        );
        let vi_scattered = store.search_messages("nguyen minh da nang", 20).unwrap();
        assert!(vi_scattered.is_empty());
        let vi_nfd = store
            .search_messages("Ba\u{0301}o ca\u{0301}o ti\u{0065}\u{0302}\u{0301}n", 20)
            .unwrap();
        assert_eq!(
            vi_nfd.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
            vec!["vi-1"]
        );
    }

    {
        let store = MessageStore::open(&db_path).unwrap();
        assert_eq!(
            store
                .search_messages("보고서", 20)
                .unwrap()
                .iter()
                .map(|m| m.msg_id.as_str())
                .collect::<Vec<_>>(),
            vec!["ko-3", "ko-1"]
        );
        assert_eq!(
            store
                .search_messages("ㅎㅇㅅ", 20)
                .unwrap()
                .iter()
                .map(|m| m.msg_id.as_str())
                .collect::<Vec<_>>(),
            vec!["ko-2"]
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn replace_optimistic_poll_message_removes_synthetic_rows_and_prevents_duplicates() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-poll-dedupe-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("poll_dedupe.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    let make_poll_msg = |msg_id: &str, poll_id: i64, text: &str, ts: i64| MessageDto {
        msg_id: msg_id.to_string(),
        cli_msg_id: None,
        thread_id: "grp-1".into(),
        sender_id: "me".into(),
        sender_name: "Bạn".into(),
        text: text.to_string(),
        msg_type: "chat.poll".into(),
        ts,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!(
            "teza-poll:{{\"poll_id\":{poll_id},\"question\":\"Lunch?\",\"options\":[]}}"
        )),
        ..Default::default()
    };

    store
        .upsert_message(&make_poll_msg("poll-99", 99, "Bình chọn tạm 99", 1_700_000_100_000))
        .unwrap();
    store
        .upsert_message(&make_poll_msg(
            "local-poll-99",
            99,
            "Bình chọn cục bộ 99",
            1_700_000_100_500,
        ))
        .unwrap();
    store
        .upsert_message(&make_poll_msg(
            "local-poll-1700000001234",
            99,
            "Bình chọn lạc quan 99",
            1_700_000_101_000,
        ))
        .unwrap();
    store
        .upsert_message(&make_poll_msg(
            "poll-100",
            100,
            "Bình chọn khác 100",
            1_700_000_102_000,
        ))
        .unwrap();

    let real_msg = make_poll_msg(
        "srv-msg-9901",
        99,
        "Bình chọn thật 99",
        1_700_000_105_000,
    );
    store
        .replace_optimistic_poll_message("grp-1", 99, &real_msg)
        .unwrap();

    assert!(store.get_message("grp-1", "poll-99").unwrap().is_none());
    assert!(store.get_message("grp-1", "local-poll-99").unwrap().is_none());
    assert!(store
        .get_message("grp-1", "local-poll-1700000001234")
        .unwrap()
        .is_none());
    assert!(store.search_messages("binh chon tam 99", 10).unwrap().is_empty());
    assert!(store
        .search_messages("binh chon cuc bo 99", 10)
        .unwrap()
        .is_empty());
    assert!(store
        .search_messages("binh chon lac quan 99", 10)
        .unwrap()
        .is_empty());

    assert_eq!(
        store
            .get_message("grp-1", "srv-msg-9901")
            .unwrap()
            .unwrap()
            .text,
        "Bình chọn thật 99"
    );
    assert_eq!(
        store
            .search_messages("binh chon that 99", 10)
            .unwrap()
            .len(),
        1
    );
    assert!(store.get_message("grp-1", "poll-100").unwrap().is_some());

    let updated_100 = make_poll_msg(
        "poll-100",
        100,
        "Bình chọn cập nhật 100",
        1_700_000_106_000,
    );
    store
        .replace_optimistic_poll_message("grp-1", 100, &updated_100)
        .unwrap();
    assert_eq!(
        store.get_message("grp-1", "poll-100").unwrap().unwrap().text,
        "Bình chọn cập nhật 100"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn upsert_or_merge_poll_message_merges_real_votes_in_place_and_preserves_flags() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-poll-upsert-merge-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("poll_upsert_merge.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    let make_poll = |msg_id: &str,
                     sender_id: &str,
                     sender_name: &str,
                     is_outgoing: bool,
                     ts: i64,
                     text: &str,
                     poll: &PollDto| {
        let poll_json = serde_json::to_string(poll).unwrap();
        MessageDto {
            msg_id: msg_id.to_string(),
            cli_msg_id: None,
            thread_id: "grp-poll".into(),
            sender_id: sender_id.to_string(),
            sender_name: sender_name.to_string(),
            text: text.to_string(),
            msg_type: "chat.poll".into(),
            ts,
            is_outgoing,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some(format!("teza-poll:{poll_json}")),
            ..Default::default()
        }
    };

    let syn_poll = PollDto {
        poll_id: 55,
        question: "Trưa ăn gì?".into(),
        options: vec![
            crate::chat::PollOptionDto {
                id: 1,
                content: "Phở".into(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            },
            crate::chat::PollOptionDto {
                id: 2,
                content: "Bún chả".into(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            },
        ],
        allow_multi: true,
        allow_add_option: true,
        is_anonymous: true,
        expired_time: 1_800_000_000_000,
        closed: false,
    };
    let syn_msg = make_poll(
        "local-poll-55",
        "u-alice",
        "Alice",
        true,
        1_700_000_100_000,
        "Bình chọn: Trưa ăn gì?",
        &syn_poll,
    );
    store.upsert_message(&syn_msg).unwrap();

    let sparse_m1_poll = PollDto {
        poll_id: 55,
        question: "Trưa ăn gì?".into(),
        options: Vec::new(),
        allow_multi: false,
        allow_add_option: false,
        is_anonymous: false,
        expired_time: 0,
        closed: false,
    };
    let m1 = make_poll(
        "M1",
        "u-alice",
        "Alice",
        true,
        1_700_000_101_000,
        "Bình chọn",
        &sparse_m1_poll,
    );
    let (saved_m1, updated_existing) = store
        .upsert_or_merge_poll_message("grp-poll", 55, &m1)
        .unwrap();
    assert!(!updated_existing);
    assert_eq!(saved_m1.msg_id, "M1");
    assert_eq!(saved_m1.text, "Bình chọn: Trưa ăn gì?");
    assert!(store.get_message("grp-poll", "local-poll-55").unwrap().is_none());
    let dto_after_m1 =
        parse_poll_dto_from_attachment_name(saved_m1.attachment_name.as_deref()).unwrap();
    assert!(dto_after_m1.allow_multi);
    assert!(dto_after_m1.allow_add_option);
    assert!(dto_after_m1.is_anonymous);
    assert_eq!(dto_after_m1.options.len(), 2);

    let vote_m2_poll = PollDto {
        poll_id: 55,
        question: "Bình chọn".into(),
        options: vec![
            crate::chat::PollOptionDto {
                id: 1,
                content: "Phở".into(),
                votes: 2,
                voted: true,
                voters: Vec::new(),
            },
            crate::chat::PollOptionDto {
                id: 2,
                content: "Bún chả".into(),
                votes: 1,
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
    let m2 = make_poll(
        "M2",
        "u-bob",
        "Bob",
        false,
        1_700_000_200_000,
        "Bob đã bình chọn",
        &vote_m2_poll,
    );
    let (saved_after_m2, updated_existing) = store
        .upsert_or_merge_poll_message("grp-poll", 55, &m2)
        .unwrap();
    assert!(updated_existing);
    assert_eq!(saved_after_m2.msg_id, "M1");
    assert_eq!(saved_after_m2.ts, 1_700_000_101_000);
    assert_eq!(saved_after_m2.sender_id, "u-alice");
    assert_eq!(saved_after_m2.sender_name, "Alice");
    assert!(saved_after_m2.is_outgoing);
    assert_eq!(saved_after_m2.text, "Bình chọn: Trưa ăn gì?");
    assert!(store.get_message("grp-poll", "M2").unwrap().is_none());
    let dto_after_m2 =
        parse_poll_dto_from_attachment_name(saved_after_m2.attachment_name.as_deref()).unwrap();
    assert_eq!(dto_after_m2.question, "Trưa ăn gì?");
    assert_eq!(dto_after_m2.options[0].votes, 2);
    assert!(dto_after_m2.options[0].voted);
    assert!(dto_after_m2.allow_multi);
    assert!(dto_after_m2.allow_add_option);
    assert!(dto_after_m2.is_anonymous);

    let mut closed_poll = dto_after_m2.clone();
    closed_poll.closed = true;
    let m1_closed = make_poll(
        "M1",
        "u-alice",
        "Alice",
        true,
        1_700_000_300_000,
        "Bình chọn: Trưa ăn gì?",
        &closed_poll,
    );
    let (saved_closed, updated_existing) = store
        .upsert_or_merge_poll_message("grp-poll", 55, &m1_closed)
        .unwrap();
    assert!(updated_existing);
    assert_eq!(saved_closed.msg_id, "M1");
    assert_eq!(saved_closed.ts, 1_700_000_101_000);
    assert!(
        parse_poll_dto_from_attachment_name(saved_closed.attachment_name.as_deref())
            .unwrap()
            .closed
    );

    let late_syn = make_poll(
        "poll-55",
        "u-alice",
        "Alice",
        true,
        1_700_000_400_000,
        "Bình chọn: Trưa ăn gì?",
        &syn_poll,
    );
    let (saved_after_syn, updated_existing) = store
        .upsert_or_merge_poll_message("grp-poll", 55, &late_syn)
        .unwrap();
    assert!(updated_existing);
    assert_eq!(saved_after_syn.msg_id, "M1");
    assert!(store.get_message("grp-poll", "poll-55").unwrap().is_none());
    assert!(
        parse_poll_dto_from_attachment_name(saved_after_syn.attachment_name.as_deref())
            .unwrap()
            .closed
    );

    let all_msgs = store.load_messages("grp-poll", None, 50).unwrap();
    assert_eq!(all_msgs.len(), 1);
    assert_eq!(all_msgs[0].msg_id, "M1");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn dedupe_duplicate_poll_messages_in_thread_collapses_preexisting_duplicates() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-poll-dedupe-thread-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("poll_dedupe_thread.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    let make_poll_row = |msg_id: &str, sender: &str, ts: i64, text: &str, poll: &PollDto| {
        MessageDto {
            msg_id: msg_id.to_string(),
            cli_msg_id: None,
            thread_id: "grp-dup".into(),
            sender_id: format!("u-{sender}"),
            sender_name: sender.to_string(),
            text: text.to_string(),
            msg_type: "chat.poll".into(),
            ts,
            is_outgoing: sender == "Alice",
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some(format!(
                "teza-poll:{}",
                serde_json::to_string(poll).unwrap()
            )),
            ..Default::default()
        }
    };

    let p88_v1 = PollDto {
        poll_id: 88,
        question: "Đi chơi cuối tuần?".into(),
        options: vec![crate::chat::PollOptionDto {
            id: 1,
            content: "Đà Lạt".into(),
            votes: 1,
            voted: true,
            voters: Vec::new(),
        }],
        allow_multi: true,
        allow_add_option: false,
        is_anonymous: false,
        expired_time: 0,
        closed: false,
    };
    let p88_v2 = PollDto {
        poll_id: 88,
        question: "Bình chọn".into(),
        options: vec![crate::chat::PollOptionDto {
            id: 1,
            content: "Đà Lạt".into(),
            votes: 3,
            voted: true,
            voters: Vec::new(),
        }],
        allow_multi: false,
        allow_add_option: false,
        is_anonymous: false,
        expired_time: 0,
        closed: false,
    };
    let p88_v3 = PollDto {
        poll_id: 88,
        question: "Bình chọn".into(),
        options: vec![crate::chat::PollOptionDto {
            id: 1,
            content: "Đà Lạt".into(),
            votes: 4,
            voted: true,
            voters: Vec::new(),
        }],
        allow_multi: false,
        allow_add_option: false,
        is_anonymous: false,
        expired_time: 0,
        closed: true,
    };
    let p89 = PollDto {
        poll_id: 89,
        question: "Họp thứ mấy?".into(),
        options: Vec::new(),
        allow_multi: false,
        allow_add_option: false,
        is_anonymous: false,
        expired_time: 0,
        closed: false,
    };

    store
        .upsert_message(&make_poll_row(
            "poll-88",
            "Alice",
            1_700_000_099_000,
            "Bình chọn tạm 88",
            &p88_v1,
        ))
        .unwrap();
    store
        .upsert_message(&make_poll_row(
            "M1",
            "Alice",
            1_700_000_100_000,
            "Bình chọn: Đi chơi cuối tuần?",
            &p88_v1,
        ))
        .unwrap();
    store
        .upsert_message(&make_poll_row(
            "M2",
            "Bob",
            1_700_000_200_000,
            "Bình chọn dup M2",
            &p88_v2,
        ))
        .unwrap();
    store
        .upsert_message(&make_poll_row(
            "M3",
            "Carol",
            1_700_000_300_000,
            "Bình chọn dup M3",
            &p88_v3,
        ))
        .unwrap();
    store
        .upsert_message(&make_poll_row(
            "M89",
            "Alice",
            1_700_000_400_000,
            "Bình chọn: Họp thứ mấy?",
            &p89,
        ))
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "TXT1".into(),
            cli_msg_id: None,
            thread_id: "grp-dup".into(),
            sender_id: "u-bob".into(),
            sender_name: "Bob".into(),
            text: "Chốt lịch nhé".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_500_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();

    let removed = store
        .dedupe_duplicate_poll_messages_in_thread("grp-dup")
        .unwrap();
    assert_eq!(removed, 3);

    assert_eq!(
        store
            .dedupe_duplicate_poll_messages_in_thread("grp-dup")
            .unwrap(),
        0
    );

    let msgs = store.load_messages("grp-dup", None, 50).unwrap();
    let ids: Vec<&str> = msgs.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(ids, vec!["M1", "M89", "TXT1"]);

    assert_eq!(msgs[0].sender_name, "Alice");
    assert_eq!(msgs[0].ts, 1_700_000_100_000);
    assert_eq!(msgs[0].text, "Bình chọn: Đi chơi cuối tuần?");
    let merged_88 =
        parse_poll_dto_from_attachment_name(msgs[0].attachment_name.as_deref()).unwrap();
    assert_eq!(merged_88.options[0].votes, 4);
    assert!(merged_88.allow_multi);
    assert!(merged_88.closed);

    assert!(store.search_messages("dup M2", 10).unwrap().is_empty());
    assert!(store.search_messages("dup M3", 10).unwrap().is_empty());
    assert!(store.search_messages("binh chon tam 88", 10).unwrap().is_empty());
    assert_eq!(
        store.search_messages("di choi cuoi tuan", 10).unwrap().len(),
        1
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn stranger_thread_fallback_meta_profile_upsert_ensure_and_unresolved_listing() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-stranger-threads-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("stranger_threads.db");
    let store = MessageStore::open(&db_path).unwrap();

    let created = store
        .update_thread_preview_with_fallback_meta(
            "900001",
            "Xin chào shop",
            1_700_000_100_000,
            true,
            false,
            Some("Anh Minh"),
            Some("https://avt.zdn.vn/minh.jpg"),
        )
        .unwrap();
    assert!(created);
    let t1 = store.get_thread_row("900001").unwrap().unwrap();
    assert_eq!(t1.title, "Anh Minh");
    assert_eq!(t1.avatar, "https://avt.zdn.vn/minh.jpg");
    assert_eq!(t1.last_preview, "Xin chào shop");
    assert_eq!(t1.unread_count, 1);

    let created2 = store
        .update_thread_preview_with_fallback_meta(
            "900002",
            "Alo",
            1_700_000_200_000,
            true,
            false,
            Some("900002"),
            Some(""),
        )
        .unwrap();
    assert!(created2);
    let t2_stub = store.get_thread_row("900002").unwrap().unwrap();
    assert_eq!(t2_stub.title, "900002");
    assert!(t2_stub.avatar.is_empty());

    let created2_again = store
        .update_thread_preview_with_fallback_meta(
            "900002",
            "Còn hàng không?",
            1_700_000_205_000,
            true,
            false,
            Some("Chị Lan"),
            Some("https://avt.zdn.vn/lan.jpg"),
        )
        .unwrap();
    assert!(!created2_again);
    let t2_upgraded = store.get_thread_row("900002").unwrap().unwrap();
    assert_eq!(t2_upgraded.title, "Chị Lan");
    assert_eq!(t2_upgraded.avatar, "https://avt.zdn.vn/lan.jpg");
    assert_eq!(t2_upgraded.unread_count, 2);

    let _ = store
        .update_thread_preview_with_fallback_meta(
            "900002",
            "Cảm ơn nhé",
            1_700_000_210_000,
            true,
            false,
            Some("Tên Khác"),
            Some("https://avt.zdn.vn/other.jpg"),
        )
        .unwrap();
    let t2_kept = store.get_thread_row("900002").unwrap().unwrap();
    assert_eq!(t2_kept.title, "Chị Lan");
    assert_eq!(t2_kept.avatar, "https://avt.zdn.vn/lan.jpg");

    store.set_thread_pinned("900001", true).unwrap();
    store.set_thread_muted("900001", true).unwrap();
    store.set_thread_archived("900001", true).unwrap();
    assert!(!store
        .upsert_thread_profile_meta("nonexistent", "Nobody", "https://avt.zdn.vn/x.jpg")
        .unwrap());
    assert!(!store
        .upsert_thread_profile_meta("900001", "900001", "")
        .unwrap());
    assert!(store
        .upsert_thread_profile_meta(
            "900001",
            "Anh Minh (VIP)",
            "https://avt.zdn.vn/minh_new.jpg"
        )
        .unwrap());
    let t1_after = store.get_thread_row("900001").unwrap().unwrap();
    assert_eq!(t1_after.title, "Anh Minh (VIP)");
    assert_eq!(t1_after.avatar, "https://avt.zdn.vn/minh_new.jpg");
    assert_eq!(t1_after.last_preview, "Xin chào shop");
    assert_eq!(t1_after.last_ts, 1_700_000_100_000);
    assert_eq!(t1_after.unread_count, 1);
    assert!(t1_after.is_pinned);
    assert!(t1_after.is_muted);
    assert!(t1_after.is_archived);
    assert_eq!(t1_after.kind, ThreadKind::Direct);

    let ensured_new = store
        .ensure_direct_thread("900003", "Khách Mới", "https://avt.zdn.vn/new.jpg")
        .unwrap();
    assert_eq!(ensured_new.id, "900003");
    assert_eq!(ensured_new.title, "Khách Mới");
    assert_eq!(ensured_new.avatar, "https://avt.zdn.vn/new.jpg");
    assert_eq!(ensured_new.kind, ThreadKind::Direct);
    assert_eq!(ensured_new.last_ts, 0);
    assert_eq!(ensured_new.unread_count, 0);

    let ensured_existing = store
        .ensure_direct_thread("900001", "Anh Minh (VIP 2)", "")
        .unwrap();
    assert_eq!(ensured_existing.title, "Anh Minh (VIP 2)");
    assert_eq!(ensured_existing.avatar, "https://avt.zdn.vn/minh_new.jpg");
    assert_eq!(ensured_existing.last_preview, "Xin chào shop");
    assert_eq!(ensured_existing.last_ts, 1_700_000_100_000);
    assert_eq!(ensured_existing.unread_count, 1);
    assert!(ensured_existing.is_pinned);

    let make_thread = |id: &str, title: &str, avatar: &str, kind: ThreadKind, last_ts: i64| {
        ThreadDto {
            id: id.into(),
            title: title.into(),
            avatar: avatar.into(),
            kind,
            last_preview: "hi".into(),
            last_ts,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        }
    };
    store
        .upsert_thread(&make_thread(
            "cloud_me",
            "",
            "",
            ThreadKind::Direct,
            1_700_000_999_000,
        ))
        .unwrap();
    store
        .upsert_thread(&make_thread(
            "g123456",
            "",
            "",
            ThreadKind::Direct,
            1_700_000_998_000,
        ))
        .unwrap();
    store
        .upsert_thread(&make_thread(
            "777000",
            "",
            "",
            ThreadKind::Group,
            1_700_000_997_000,
        ))
        .unwrap();
    store
        .upsert_thread(&make_thread(
            "800001",
            "800001",
            "https://avt.zdn.vn/1.jpg",
            ThreadKind::Direct,
            1_700_000_900_000,
        ))
        .unwrap();
    store
        .upsert_thread(&make_thread(
            "800002",
            "Người Không Avatar",
            "",
            ThreadKind::Direct,
            1_700_000_800_000,
        ))
        .unwrap();
    store
        .upsert_thread(&make_thread(
            "800003",
            "",
            "https://avt.zdn.vn/3.jpg",
            ThreadKind::Direct,
            1_700_000_700_000,
        ))
        .unwrap();
    store
        .upsert_thread(&make_thread(
            "800004",
            "999888777",
            "https://avt.zdn.vn/4.jpg",
            ThreadKind::Direct,
            1_700_000_600_000,
        ))
        .unwrap();

    assert_eq!(
        store.list_unresolved_direct_thread_ids(2).unwrap(),
        vec!["800001".to_string(), "800002".to_string()]
    );
    assert_eq!(
        store.list_unresolved_direct_thread_ids(20).unwrap(),
        vec![
            "800001".to_string(),
            "800002".to_string(),
            "800003".to_string(),
            "800004".to_string(),
        ]
    );
    assert!(store
        .list_unresolved_direct_thread_ids(0)
        .unwrap()
        .is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn suffixed_numeric_uid_title_is_treated_as_placeholder_rejected_as_fallback_and_rehydrated() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-suffixed-uid-placeholder-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("suffixed_uid_placeholder.db");
    let store = MessageStore::open(&db_path).unwrap();

    assert!(is_raw_numeric_uid_like("777001"));
    assert!(is_raw_numeric_uid_like("777001_0"));
    assert!(is_raw_numeric_uid_like(" 777001_12 "));
    assert!(!is_raw_numeric_uid_like(""));
    assert!(!is_raw_numeric_uid_like("   "));
    assert!(!is_raw_numeric_uid_like("minh_anh"));
    assert!(!is_raw_numeric_uid_like("user_123"));
    assert!(!is_raw_numeric_uid_like("123_abc"));
    assert!(!is_raw_numeric_uid_like("777001_"));
    assert!(!is_raw_numeric_uid_like("_0"));
    assert!(is_placeholder_thread_title("777001_0", "777001"));
    assert!(!is_placeholder_thread_title("minh_anh", "777001"));

    let created = store
        .update_thread_preview_with_fallback_meta(
            "777001",
            "Xin chào",
            1_700_000_100_000,
            true,
            false,
            Some("777001_0"),
            Some("https://avt.zdn.vn/777001.jpg"),
        )
        .unwrap();
    assert!(created);
    let stub = store.get_thread_row("777001").unwrap().unwrap();
    assert_eq!(stub.title, "777001");
    assert_eq!(stub.avatar, "https://avt.zdn.vn/777001.jpg");

    store
        .upsert_thread(&ThreadDto {
            id: "777002".into(),
            title: "777001_0".into(),
            avatar: "https://avt.zdn.vn/777002.jpg".into(),
            kind: ThreadKind::Direct,
            last_preview: "Alo".into(),
            last_ts: 1_700_000_200_000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    assert_eq!(
        store.list_unresolved_direct_thread_ids(10).unwrap(),
        vec!["777002".to_string(), "777001".to_string()]
    );

    let created_again = store
        .update_thread_preview_with_fallback_meta(
            "777002",
            "Gửi anh báo giá",
            1_700_000_205_000,
            true,
            false,
            Some("minh_anh"),
            None,
        )
        .unwrap();
    assert!(!created_again);
    let upgraded = store.get_thread_row("777002").unwrap().unwrap();
    assert_eq!(upgraded.title, "minh_anh");
    assert_eq!(upgraded.avatar, "https://avt.zdn.vn/777002.jpg");

    assert!(!store
        .upsert_thread_profile_meta("777002", "777001_0", "")
        .unwrap());
    assert_eq!(
        store.get_thread_row("777002").unwrap().unwrap().title,
        "minh_anh"
    );
    assert!(store
        .upsert_thread_profile_meta("777001", "Trần Quốc Bảo", "")
        .unwrap());
    assert_eq!(
        store.get_thread_row("777001").unwrap().unwrap().title,
        "Trần Quốc Bảo"
    );
    assert!(store
        .list_unresolved_direct_thread_ids(10)
        .unwrap()
        .is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn recall_of_old_synced_message_exports_via_updated_ts_and_cleans_media_on_import() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-recall-delta-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut src = MessageStore::open(&dir.join("src.db")).unwrap();
    let dst = MessageStore::open(&dir.join("dst.db")).unwrap();

    let make_msg = |mid: &str, text: &str, ts: i64, att: Option<&str>| MessageDto {
        msg_id: mid.into(),
        cli_msg_id: None,
        thread_id: "t1".into(),
        sender_id: "u1".into(),
        sender_name: "Alice".into(),
        text: text.into(),
        msg_type: if att.is_some() { "chat.photo" } else { "chat.text" }.into(),
        ts,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: att.map(str::to_string),
        attachment_name: att.map(|_| "secret.jpg".into()),
        ..Default::default()
    };

    src.upsert_message(&make_msg(
        "m1",
        "Confidential photo",
        1_600_000_001_000,
        Some("https://f10-zpc.zdn.vn/secret.jpg"),
    ))
    .unwrap();
    src.upsert_message(&make_msg("m2", "Followup", 1_600_000_002_000, None))
        .unwrap();
    src.upsert_cached_translations(
        &[(
            "m1".into(),
            "Confidential photo".into(),
            TranslationResult {
                msg_id: "m1".into(),
                translated_text: "Anh bi mat".into(),
                detected_source_lang: Some("EN".into()),
                skipped: false,
            },
        )],
        "VI",
        "deepl",
    )
    .unwrap();

    let sha_m1 = "a".repeat(64);
    src.upsert_media_object(&MediaObjectRecord {
        sha256: sha_m1.clone(),
        kind: "image".into(),
        mime: "image/jpeg".into(),
        size_bytes: 50_000,
        thumb_sha256: None,
        width: None,
        height: None,
        duration_ms: None,
        local_state: MEDIA_LOCAL_STATE_LOCAL,
        local_rel_path: Some("blobs/aa/aa/src_m1.enc".into()),
        is_encrypted: true,
        pin_count: 0,
        created_ts: 1_600_000_001_000,
        last_accessed_ts: 1_600_000_001_000,
        cloud_provider: Some("gdrive".into()),
        cloud_file_id: Some("drv-m1-secret".into()),
        cloud_encrypted: true,
        cloud_key_ver: 1,
        cloud_synced_ts: Some(1_600_000_001_500),
    })
    .unwrap();
    src.link_message_media(&MessageMediaRecord {
        thread_id: "t1".into(),
        msg_id: "m1".into(),
        variant: "primary".into(),
        url_hash: "uh-m1".into(),
        sha256: Some(sha_m1.clone()),
        original_name: Some("secret.jpg".into()),
        saved_user_path: None,
        cdn_status: MEDIA_CDN_STATUS_OK,
        updated_ts: 1_600_000_001_500,
    })
    .unwrap();

    let delta1 = src
        .export_history_delta_since_with_mutation_cursor("u1", "dev-A", 0, 0, 500)
        .unwrap();
    assert_eq!(delta1.messages.len(), 2);
    assert_eq!(delta1.cloud_media.len(), 1);
    assert_eq!(delta1.max_message_ts_cursor, Some(1_600_000_002_000));
    assert_eq!(delta1.max_mutation_ts_cursor, None);

    let imp1 = dst.import_history_delta_idempotent_detailed(&delta1).unwrap();
    assert_eq!(imp1.applied_messages, 2);
    dst.upsert_media_object(&MediaObjectRecord {
        sha256: sha_m1.clone(),
        kind: "image".into(),
        mime: "image/jpeg".into(),
        size_bytes: 50_000,
        thumb_sha256: None,
        width: None,
        height: None,
        duration_ms: None,
        local_state: MEDIA_LOCAL_STATE_LOCAL,
        local_rel_path: Some("blobs/aa/aa/dst_m1.enc".into()),
        is_encrypted: true,
        pin_count: 0,
        created_ts: 1_600_000_001_000,
        last_accessed_ts: 1_600_000_001_000,
        cloud_provider: Some("gdrive".into()),
        cloud_file_id: Some("drv-m1-secret".into()),
        cloud_encrypted: true,
        cloud_key_ver: 1,
        cloud_synced_ts: Some(1_600_000_001_500),
    })
    .unwrap();

    src.set_keep_recalled_messages(false).unwrap();
    dst.set_keep_recalled_messages(false).unwrap();
    let recalled = src.mark_recalled("t1", "m1").unwrap().unwrap();
    assert!(recalled.is_recalled);

    let pending_del = src.list_pending_cloud_deletes(10).unwrap();
    assert_eq!(pending_del.len(), 1);
    assert_eq!(pending_del[0].sha256, sha_m1);
    assert_eq!(pending_del[0].cloud_file_id, "drv-m1-secret");

    let delta2 = src
        .export_history_delta_since_with_mutation_cursor(
            "u1",
            "dev-A",
            1_600_000_002_001,
            0,
            500,
        )
        .unwrap();
    assert_eq!(delta2.messages.len(), 1);
    assert_eq!(delta2.messages[0].msg_id, "m1");
    assert!(delta2.messages[0].is_recalled);
    assert!(delta2.messages[0].attachment_url.is_none());
    assert_eq!(delta2.max_message_ts_cursor, None);
    assert!(delta2.max_mutation_ts_cursor.is_some());

    let imp2 = dst.import_history_delta_idempotent_detailed(&delta2).unwrap();
    assert_eq!(imp2.applied_messages, 1);
    assert_eq!(imp2.orphaned_local_paths, vec!["blobs/aa/aa/dst_m1.enc"]);
    let dst_m1 = dst.get_message("t1", "m1").unwrap().unwrap();
    assert!(dst_m1.is_recalled);
    assert!(dst_m1.attachment_url.is_none());
    assert!(dst
        .get_message_media_record("t1", "m1", "primary")
        .unwrap()
        .is_none());
    let dst_obj = dst.get_media_object(&sha_m1).unwrap().unwrap();
    assert_eq!(dst_obj.local_state, MEDIA_LOCAL_STATE_MISSING);
    assert!(dst_obj.local_rel_path.is_none());
    let dst_pending = dst.list_pending_cloud_deletes(10).unwrap();
    assert_eq!(dst_pending.len(), 1);
    assert_eq!(dst_pending[0].sha256, sha_m1);
    assert_eq!(dst_pending[0].cloud_file_id, "drv-m1-secret");
    dst.complete_pending_cloud_delete_for_file(&sha_m1, "drv-m1-secret")
        .unwrap();
    assert!(dst.get_media_object(&sha_m1).unwrap().is_none());
    let dst_echo = dst
        .export_history_delta_since_with_mutation_cursor("u1", "dev-B", 1_600_000_002_001, 0, 500)
        .unwrap();
    assert!(dst_echo.messages.is_empty());

    let imp_old = dst.import_history_delta_idempotent_detailed(&delta1).unwrap();
    assert_eq!(imp_old.applied_messages, 0);
    assert!(dst.get_message("t1", "m1").unwrap().unwrap().is_recalled);
    assert!(dst
        .get_message_media_record("t1", "m1", "primary")
        .unwrap()
        .is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn delete_message_and_delete_thread_tombstones_sync_prevent_resurrection_and_handle_rejoin() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-tombstones-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut src = MessageStore::open(&dir.join("src.db")).unwrap();
    let dst_in_order = MessageStore::open(&dir.join("dst_in_order.db")).unwrap();
    let dst_ooo = MessageStore::open(&dir.join("dst_ooo.db")).unwrap();

    let make_thread = |id: &str, title: &str, last_ts: i64| ThreadDto {
        id: id.into(),
        title: title.into(),
        avatar: String::new(),
        kind: ThreadKind::Group,
        last_preview: "hi".into(),
        last_ts,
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
            original_name: String::new(),
            alias: String::new(),
        birthday_sdob: String::new(),
    };
    let make_msg = |tid: &str, mid: &str, text: &str, ts: i64| MessageDto {
        msg_id: mid.into(),
        cli_msg_id: None,
        thread_id: tid.into(),
        sender_id: "u1".into(),
        sender_name: "Alice".into(),
        text: text.into(),
        msg_type: "chat.text".into(),
        ts,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    };

    src.upsert_thread(&make_thread("t_keep", "Keep", 1_600_000_010_000))
        .unwrap();
    src.upsert_thread(&make_thread("g_leave", "Leave Group", 1_600_000_020_000))
        .unwrap();
    src.save_chat_folder(&ChatFolderDto {
        id: "f-work".into(),
        name: "Work".into(),
        icon: "folder".into(),
        color: String::new(),
        thread_ids: vec!["t_keep".into(), "g_leave".into()],
        excluded_thread_ids: Vec::new(),
        include_kinds: Vec::new(),
        only_unread: false,
        exclude_muted: false,
        position: 0,
        remote_label_id: None,
    })
    .unwrap();
    src.upsert_message(&make_msg("t_keep", "m_keep", "keep me", 1_600_000_005_000))
        .unwrap();
    src.upsert_message(&make_msg("t_keep", "m_del", "delete me", 1_600_000_010_000))
        .unwrap();
    src.upsert_message(&make_msg("g_leave", "m_grp", "group msg", 1_600_000_020_000))
        .unwrap();

    let delta1 = src
        .export_history_delta_since_with_mutation_cursor("u1", "dev-A", 0, 0, 500)
        .unwrap();

    assert!(src.delete_message("t_keep", "m_del").unwrap());
    let _ = src.delete_thread("g_leave").unwrap();

    let delta2 = src
        .export_history_delta_since_with_mutation_cursor(
            "u1",
            "dev-A",
            1_600_000_020_001,
            0,
            500,
        )
        .unwrap();
    assert_eq!(delta2.deleted_messages.len(), 1);
    assert_eq!(delta2.deleted_messages[0].msg_id, "m_del");
    assert_eq!(delta2.deleted_threads.len(), 1);
    assert_eq!(delta2.deleted_threads[0].thread_id, "g_leave");
    let thread_del_ts = delta2.deleted_threads[0].deleted_ts;

    dst_in_order
        .import_history_delta_idempotent_detailed(&delta1)
        .unwrap();
    let rep2 = dst_in_order
        .import_history_delta_idempotent_detailed(&delta2)
        .unwrap();
    assert_eq!(rep2.deleted_messages, 1);
    assert_eq!(rep2.deleted_threads, 1);
    assert!(dst_in_order.get_message("t_keep", "m_keep").unwrap().is_some());
    assert!(dst_in_order.get_message("t_keep", "m_del").unwrap().is_none());
    assert!(dst_in_order.get_message("g_leave", "m_grp").unwrap().is_none());
    assert_eq!(dst_in_order.list_threads(FolderFilter::All).unwrap().len(), 1);
    assert_eq!(
        dst_in_order.list_chat_folders().unwrap()[0].thread_ids,
        vec!["t_keep".to_string()]
    );
    let echo_batch = dst_in_order
        .export_history_delta_since_with_mutation_cursor(
            "u1",
            "dev-B",
            1_600_000_020_001,
            0,
            500,
        )
        .unwrap();
    assert!(echo_batch.deleted_messages.is_empty());
    assert!(echo_batch.deleted_threads.is_empty());

    dst_ooo
        .import_history_delta_idempotent_detailed(&delta2)
        .unwrap();
    dst_ooo
        .import_history_delta_idempotent_detailed(&delta1)
        .unwrap();
    assert!(dst_ooo.get_message("t_keep", "m_keep").unwrap().is_some());
    assert!(dst_ooo.get_message("t_keep", "m_del").unwrap().is_none());
    assert!(dst_ooo.get_message("g_leave", "m_grp").unwrap().is_none());
    assert_eq!(dst_ooo.list_threads(FolderFilter::All).unwrap().len(), 1);
    assert_eq!(
        dst_ooo.list_chat_folders().unwrap()[0].thread_ids,
        vec!["t_keep".to_string()]
    );

    let rejoin_ts = thread_del_ts + 5_000;
    let delta3 = HistoryDeltaBatch {
        version: HistoryDeltaBatch::CURRENT_VERSION,
        uid: "u1".into(),
        device_id: "dev-A".into(),
        exported_ts: rejoin_ts,
        threads: vec![make_thread("g_leave", "Leave Group (Rejoined)", rejoin_ts)],
        messages: vec![
            make_msg("g_leave", "m_grp", "stale pre-leave msg", 1_600_000_020_000),
            make_msg("g_leave", "m_rejoin", "welcome back!", rejoin_ts),
        ],
        folders: Vec::new(),
        thread_folders: Vec::new(),
        translations: Vec::new(),
        cloud_media: Vec::new(),
        deleted_messages: Vec::new(),
        deleted_threads: Vec::new(),
        messages_truncated: false,
        cloud_media_truncated: false,
        mutations_truncated: false,
        max_message_ts_cursor: None,
        max_cloud_media_cursor_ts: None,
        max_mutation_ts_cursor: None,
    };
    dst_ooo
        .import_history_delta_idempotent_detailed(&delta3)
        .unwrap();
    assert!(dst_ooo.get_message("g_leave", "m_grp").unwrap().is_none());
    assert_eq!(
        dst_ooo
            .get_message("g_leave", "m_rejoin")
            .unwrap()
            .unwrap()
            .text,
        "welcome back!"
    );
    assert_eq!(dst_ooo.list_threads(FolderFilter::All).unwrap().len(), 2);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pending_cloud_delete_queue_respects_shared_blobs_relinks_and_remote_recall_upsert() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-cloud-del-queue-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("q.db")).unwrap();

    let sha_shared = "e".repeat(64);
    let sha_remote = "f".repeat(64);
    for (sha, cid, rel) in [
        (&sha_shared, "drv-shared", "blobs/ee/ee/shared.enc"),
        (&sha_remote, "drv-remote", "blobs/ff/ff/remote.enc"),
    ] {
        store
            .upsert_media_object(&MediaObjectRecord {
                sha256: sha.clone(),
                kind: "image".into(),
                mime: "image/png".into(),
                size_bytes: 12_345,
                thumb_sha256: None,
                width: None,
                height: None,
                duration_ms: None,
                local_state: MEDIA_LOCAL_STATE_LOCAL,
                local_rel_path: Some(rel.into()),
                is_encrypted: true,
                pin_count: 0,
                created_ts: 1_000,
                last_accessed_ts: 1_000,
                cloud_provider: Some("gdrive".into()),
                cloud_file_id: Some(cid.into()),
                cloud_encrypted: true,
                cloud_key_ver: 1,
                cloud_synced_ts: Some(2_000),
            })
            .unwrap();
    }

    let make_link = |mid: &str, sha: &str| MessageMediaRecord {
        thread_id: "t1".into(),
        msg_id: mid.into(),
        variant: "primary".into(),
        url_hash: format!("uh-{mid}"),
        sha256: Some(sha.into()),
        original_name: None,
        saved_user_path: None,
        cdn_status: MEDIA_CDN_STATUS_OK,
        updated_ts: 2_000,
    };
    store.link_message_media(&make_link("m1", &sha_shared)).unwrap();
    store.link_message_media(&make_link("m2", &sha_shared)).unwrap();
    store.link_message_media(&make_link("m_rem", &sha_remote)).unwrap();

    let _ = store.cleanup_orphaned_media_for_msg("t1", "m1").unwrap();
    assert!(store.list_pending_cloud_deletes(10).unwrap().is_empty());

    let _ = store.cleanup_orphaned_media_for_msg("t1", "m2").unwrap();
    let queued = store.list_pending_cloud_deletes(10).unwrap();
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].sha256, sha_shared);
    assert!(store.is_media_unreferenced(&sha_shared).unwrap());

    store.link_message_media(&make_link("m3", &sha_shared)).unwrap();
    assert!(store.list_pending_cloud_deletes(10).unwrap().is_empty());
    assert!(!store.is_media_unreferenced(&sha_shared).unwrap());

    let mut msg_rem = MessageDto {
        msg_id: "m_rem".into(),
        cli_msg_id: None,
        thread_id: "t1".into(),
        sender_id: "u2".into(),
        sender_name: "Bob".into(),
        text: "photo".into(),
        msg_type: "chat.photo".into(),
        ts: 1_500,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: Some("https://f10-zpc.zdn.vn/r.png".into()),
        attachment_name: Some("r.png".into()),
        ..Default::default()
    };
    store.upsert_message(&msg_rem).unwrap();
    store.set_keep_recalled_messages(false).unwrap();
    msg_rem.is_recalled = true;
    msg_rem.text = "[Tin nhắn đã thu hồi]".into();
    let orphans = store.upsert_message_returning_orphans(&msg_rem).unwrap();
    assert_eq!(orphans, vec!["blobs/ff/ff/remote.enc"]);

    let queued2 = store.list_pending_cloud_deletes(10).unwrap();
    assert_eq!(queued2.len(), 1);
    assert_eq!(queued2[0].sha256, sha_remote);
    assert_eq!(queued2[0].cloud_file_id, "drv-remote");

    store.complete_pending_cloud_delete(&sha_remote).unwrap();
    assert!(store.list_pending_cloud_deletes(10).unwrap().is_empty());
    assert!(store.get_media_object(&sha_remote).unwrap().is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cloud_media_uses_mutation_cursor_and_monotonic_mutation_seq_never_collides() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-cm-mut-cursor-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("cm_mut.db")).unwrap();

    let make_msg = |mid: &str, ts: i64| MessageDto {
        msg_id: mid.into(),
        cli_msg_id: None,
        thread_id: "t1".into(),
        sender_id: "u1".into(),
        sender_name: "Alice".into(),
        text: format!("msg {mid}"),
        msg_type: "chat.photo".into(),
        ts,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: Some("https://f10-zpc.zdn.vn/a.jpg".into()),
        attachment_name: Some("a.jpg".into()),
        ..Default::default()
    };
    store.upsert_message(&make_msg("m1", 1_600_000_001_000)).unwrap();

    let sha = "a".repeat(64);
    store
        .upsert_media_object(&MediaObjectRecord {
            sha256: sha.clone(),
            kind: "image".into(),
            mime: "image/jpeg".into(),
            size_bytes: 1234,
            thumb_sha256: None,
            width: None,
            height: None,
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some("blobs/aa/aa/a.enc".into()),
            is_encrypted: true,
            pin_count: 0,
            created_ts: 1_500_000_000_000,
            last_accessed_ts: 1_500_000_000_000,
            cloud_provider: None,
            cloud_file_id: None,
            cloud_encrypted: true,
            cloud_key_ver: 1,
            cloud_synced_ts: None,
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t1".into(),
            msg_id: "m1".into(),
            variant: "primary".into(),
            url_hash: "uh-a".into(),
            sha256: Some(sha.clone()),
            original_name: Some("a.jpg".into()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1_500_000_000_000,
        })
        .unwrap();

    store
        .mark_media_cloud_synced(&sha, "gdrive", "drv-a", 1, 1_500_000_000_500)
        .unwrap();
    let synced_ts = store
        .get_media_object(&sha)
        .unwrap()
        .unwrap()
        .cloud_synced_ts
        .unwrap();
    assert!(synced_ts > 1_500_000_000_500);

    let batch = store
        .export_history_delta_since_with_mutation_cursor(
            "u1",
            "dev-A",
            synced_ts + 999_999_999,
            0,
            500,
        )
        .unwrap();
    assert!(batch.messages.is_empty());
    assert_eq!(batch.max_message_ts_cursor, None);
    assert_eq!(batch.cloud_media.len(), 1);
    assert_eq!(batch.max_cloud_media_cursor_ts, Some(synced_ts));

    store
        .mark_media_cdn_status("uh-a", MEDIA_CDN_STATUS_EXPIRED)
        .unwrap();
    let batch_after = store
        .export_history_delta_since_with_mutation_cursor("u1", "dev-A", 0, synced_ts + 1, 500)
        .unwrap();
    assert!(batch_after.cloud_media.is_empty());

    store
        .set_gdrive_last_mutation_sync_ts(synced_ts + 10_000_000)
        .unwrap();
    let m1 = store.next_local_mutation_ts().unwrap();
    let m2 = store.next_local_mutation_ts().unwrap();
    let m3 = store.next_local_mutation_ts().unwrap();
    assert!(m1 >= synced_ts + 10_000_000);
    assert_eq!(m2, m1 + 1);
    assert_eq!(m3, m2 + 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn upsert_message_prevents_unrecall_and_sets_insert_updated_ts_for_backfill_and_recall() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-upsert-recall-backfill-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("ur.db")).unwrap();

    let orig = MessageDto {
        msg_id: "m1".into(),
        cli_msg_id: None,
        thread_id: "t1".into(),
        sender_id: "u1".into(),
        sender_name: "Alice".into(),
        text: "Top secret payload".into(),
        msg_type: "chat.photo".into(),
        ts: 1_600_000_010_000,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: Some("https://f10-zpc.zdn.vn/secret.jpg".into()),
        attachment_name: Some("secret.jpg".into()),
        ..Default::default()
    };
    store.upsert_message(&orig).unwrap();
    store.set_keep_recalled_messages(false).unwrap();
    store.mark_recalled("t1", "m1").unwrap();

    let recalled_before = store.get_message("t1", "m1").unwrap().unwrap();
    assert!(recalled_before.is_recalled);
    let mut_cursor_after_recall = store
        .export_history_delta_since_with_mutation_cursor("u1", "dev-A", 1_600_000_020_000, 0, 500)
        .unwrap()
        .max_mutation_ts_cursor
        .unwrap();

    store.upsert_message(&orig).unwrap();
    let after_stale = store.get_message("t1", "m1").unwrap().unwrap();
    assert!(after_stale.is_recalled);
    assert_eq!(after_stale.text, "[Tin nhắn đã thu hồi]");
    assert!(after_stale.attachment_url.is_none());
    assert!(after_stale.attachment_name.is_none());
    assert!(store.search_messages("Top secret", 10).unwrap().is_empty());
    let no_echo = store
        .export_history_delta_since_with_mutation_cursor(
            "u1",
            "dev-A",
            1_600_000_020_000,
            mut_cursor_after_recall + 1,
            500,
        )
        .unwrap();
    assert!(no_echo.messages.is_empty());

    store
        .set_gdrive_last_history_sync_ts(1_600_000_050_000)
        .unwrap();
    let mut backfilled = orig.clone();
    backfilled.msg_id = "m_old_backfill".into();
    backfilled.text = "Scrolled back message".into();
    backfilled.ts = 1_600_000_001_000;
    store.upsert_message(&backfilled).unwrap();

    let mut new_recalled = orig.clone();
    new_recalled.msg_id = "m_new_recalled".into();
    new_recalled.text = "[Tin nhắn đã thu hồi]".into();
    new_recalled.ts = 1_600_000_002_000;
    new_recalled.is_recalled = true;
    store.upsert_message(&new_recalled).unwrap();

    let exported = store
        .export_history_delta_since_with_mutation_cursor(
            "u1",
            "dev-A",
            1_600_000_050_000,
            mut_cursor_after_recall + 1,
            500,
        )
        .unwrap();
    let ids: Vec<&str> = exported.messages.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(ids, vec!["m_old_backfill", "m_new_recalled"]);
    assert!(exported.messages[1].is_recalled);
    assert!(exported.messages[1].attachment_url.is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn delete_thread_anchors_to_server_clock_and_step5_blocks_zombie_cloud_media() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-thread-tomb-skew-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut src = MessageStore::open(&dir.join("src.db")).unwrap();
    let dst = MessageStore::open(&dir.join("dst.db")).unwrap();

    src.upsert_thread(&ThreadDto {
        id: "g1".into(),
        title: "Team Chat".into(),
        avatar: String::new(),
        kind: ThreadKind::Group,
        last_preview: "old".into(),
        last_ts: 1_600_000_010_000,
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
            original_name: String::new(),
            alias: String::new(),
        birthday_sdob: String::new(),
    })
    .unwrap();
    src.upsert_message(&MessageDto {
        msg_id: "m_old".into(),
        cli_msg_id: None,
        thread_id: "g1".into(),
        sender_id: "u1".into(),
        sender_name: "Alice".into(),
        text: "old".into(),
        msg_type: "chat.text".into(),
        ts: 1_600_000_010_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    })
    .unwrap();

    let _ = src.delete_thread("g1").unwrap();
    let tomb_batch = src
        .export_history_delta_since_with_mutation_cursor("u1", "dev-A", 1_600_000_020_000, 0, 500)
        .unwrap();
    assert_eq!(tomb_batch.deleted_threads.len(), 1);
    assert_eq!(tomb_batch.deleted_threads[0].deleted_ts, 1_600_000_010_000);

    dst.import_history_delta_idempotent_detailed(&tomb_batch)
        .unwrap();

    let sha_zombie = "9".repeat(64);
    let late_batch = HistoryDeltaBatch {
        version: HistoryDeltaBatch::CURRENT_VERSION,
        uid: "u1".into(),
        device_id: "dev-B".into(),
        exported_ts: 1_900_000_000_000,
        threads: vec![ThreadDto {
            id: "g1".into(),
            title: "Team Chat".into(),
            avatar: String::new(),
            kind: ThreadKind::Group,
            last_preview: "rejoined".into(),
            last_ts: 1_600_000_015_000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        }],
        messages: vec![MessageDto {
            msg_id: "m_rejoin".into(),
            cli_msg_id: None,
            thread_id: "g1".into(),
            sender_id: "u2".into(),
            sender_name: "Bob".into(),
            text: "rejoined".into(),
            msg_type: "chat.text".into(),
            ts: 1_600_000_015_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        }],
        folders: Vec::new(),
        thread_folders: Vec::new(),
        translations: Vec::new(),
        cloud_media: vec![HistoryCloudMediaRecord {
            thread_id: "g1".into(),
            msg_id: "m_old".into(),
            variant: "primary".into(),
            url_hash: "uh-zombie".into(),
            sha256: sha_zombie.clone(),
            kind: "image".into(),
            mime: "image/jpeg".into(),
            size_bytes: 4096,
            original_name: Some("zombie.jpg".into()),
            cloud_provider: "gdrive".into(),
            cloud_file_id: "drv-zombie".into(),
            cloud_key_ver: 1,
            cloud_synced_ts: 1_900_000_000_000,
        }],
        deleted_messages: Vec::new(),
        deleted_threads: Vec::new(),
        messages_truncated: false,
        cloud_media_truncated: false,
        mutations_truncated: false,
        max_message_ts_cursor: None,
        max_cloud_media_cursor_ts: None,
        max_mutation_ts_cursor: None,
    };
    dst.import_history_delta_idempotent_detailed(&late_batch)
        .unwrap();
    assert!(dst.get_message("g1", "m_rejoin").unwrap().is_some());
    assert!(dst.get_message("g1", "m_old").unwrap().is_none());
    assert!(dst
        .get_message_media_record("g1", "m_old", "primary")
        .unwrap()
        .is_none());
    assert!(dst.get_media_object(&sha_zombie).unwrap().is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cloud_delete_backoff_poison_drop_qualified_complete_upload_backoff_and_vault_reset() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-queue-backoff-reset-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let store = MessageStore::open(&dir.join("qbr.db")).unwrap();

    let sha_poison = "1".repeat(64);
    let sha_ok = "2".repeat(64);
    for (sha, cid, rel) in [
        (&sha_poison, "drv-poison", "blobs/11/11/p.enc"),
        (&sha_ok, "drv-ok", "blobs/22/22/o.enc"),
    ] {
        store
            .upsert_media_object(&MediaObjectRecord {
                sha256: sha.clone(),
                kind: "image".into(),
                mime: "image/jpeg".into(),
                size_bytes: 1000,
                thumb_sha256: None,
                width: None,
                height: None,
                duration_ms: None,
                local_state: MEDIA_LOCAL_STATE_LOCAL,
                local_rel_path: Some(rel.into()),
                is_encrypted: true,
                pin_count: 0,
                created_ts: 1_000,
                last_accessed_ts: 1_000,
                cloud_provider: Some("gdrive".into()),
                cloud_file_id: Some(cid.into()),
                cloud_encrypted: true,
                cloud_key_ver: 1,
                cloud_synced_ts: Some(1_000),
            })
            .unwrap();
        store
            .link_message_media(&MessageMediaRecord {
                thread_id: "t1".into(),
                msg_id: format!("m-{cid}"),
                variant: "primary".into(),
                url_hash: format!("uh-{cid}"),
                sha256: Some(sha.clone()),
                original_name: None,
                saved_user_path: None,
                cdn_status: MEDIA_CDN_STATUS_OK,
                updated_ts: 1_000,
            })
            .unwrap();
        let _ = store
            .cleanup_orphaned_media_for_msg("t1", &format!("m-{cid}"))
            .unwrap();
    }

    let now = chrono::Utc::now().timestamp_millis();
    assert!(store
        .list_ready_pending_cloud_deletes(10, true, 0, now)
        .unwrap()
        .is_empty());

    store.record_gdrive_history_pull_completed(now).unwrap();
    let ready = store
        .list_ready_pending_cloud_deletes(10, true, 0, now)
        .unwrap();
    assert_eq!(ready.len(), 2);

    assert!(!store
        .record_pending_cloud_delete_failure(&sha_poison, "drv-poison", true, now)
        .unwrap());
    let ready_after_1 = store
        .list_ready_pending_cloud_deletes(10, true, 0, now)
        .unwrap();
    assert_eq!(ready_after_1.len(), 1);
    assert_eq!(ready_after_1[0].sha256, sha_ok);

    assert!(!store
        .record_pending_cloud_delete_failure(&sha_poison, "drv-poison", true, now + 120_000)
        .unwrap());
    assert!(store
        .record_pending_cloud_delete_failure(&sha_poison, "drv-poison", true, now + 500_000)
        .unwrap());
    assert!(store
        .list_ready_pending_cloud_deletes(10, true, 0, now + 10_000_000)
        .unwrap()
        .iter()
        .all(|r| r.sha256 != sha_poison));

    store
        .mark_media_cloud_synced(&sha_ok, "gdrive", "drv-ok-newer", 1, now)
        .unwrap();
    store
        .complete_pending_cloud_delete_for_file(&sha_ok, "drv-ok")
        .unwrap();
    assert_eq!(
        store
            .get_media_object(&sha_ok)
            .unwrap()
            .unwrap()
            .cloud_file_id
            .as_deref(),
        Some("drv-ok-newer")
    );

    let sha_bad_up = "3".repeat(64);
    let sha_good_up = "4".repeat(64);
    for (sha, created_ts) in [(&sha_bad_up, 1_000i64), (&sha_good_up, 2_000i64)] {
        store
            .upsert_media_object(&MediaObjectRecord {
                sha256: sha.clone(),
                kind: "image".into(),
                mime: "image/jpeg".into(),
                size_bytes: 512,
                thumb_sha256: None,
                width: None,
                height: None,
                duration_ms: None,
                local_state: MEDIA_LOCAL_STATE_LOCAL,
                local_rel_path: Some(format!("blobs/33/33/{sha}.enc")),
                is_encrypted: true,
                pin_count: 0,
                created_ts,
                last_accessed_ts: created_ts,
                cloud_provider: None,
                cloud_file_id: None,
                cloud_encrypted: true,
                cloud_key_ver: 1,
                cloud_synced_ts: None,
            })
            .unwrap();
    }
    store
        .record_media_cloud_upload_failure(&sha_bad_up, now)
        .unwrap();
    let pending_up = store.list_pending_cloud_uploads(10).unwrap();
    assert_eq!(pending_up.len(), 1);
    assert_eq!(pending_up[0].sha256, sha_good_up);

    store
        .mark_media_cloud_synced(&sha_good_up, "gdrive", "drv-good-old", 1, now)
        .unwrap();
    store.set_gdrive_last_history_sync_ts(999).unwrap();
    store.set_gdrive_last_mutation_sync_ts(888).unwrap();
    store.mark_delta_applied("d1", now).unwrap();
    store
        .reset_gdrive_sync_state_for_vault_recovery(true, true)
        .unwrap();
    assert_eq!(store.get_gdrive_last_history_sync_ts().unwrap(), Some(0));
    assert_eq!(store.get_gdrive_last_mutation_sync_ts().unwrap(), Some(0));
    assert!(!store.is_delta_applied("d1").unwrap());
    assert!(store.get_media_object(&sha_ok).unwrap().is_none());
    let good_after = store.get_media_object(&sha_good_up).unwrap().unwrap();
    assert_eq!(good_after.local_state, MEDIA_LOCAL_STATE_LOCAL);
    assert!(good_after.cloud_file_id.is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn atomic_recalled_backfill_and_ai_session_validation_trim_same_ms_title() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-backfill-ai-52-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("bf.db");

    {
        let mut store = MessageStore::open(&db_path).unwrap();
        store
            .upsert_message(&MessageDto {
                msg_id: "m_rec".into(),
                cli_msg_id: None,
                thread_id: "t1".into(),
                sender_id: "u1".into(),
                sender_name: "Alice".into(),
                text: "[Tin nhắn đã thu hồi]".into(),
                msg_type: "chat.text".into(),
                ts: 1_600_000_001_000,
                is_outgoing: true,
                is_recalled: true,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
        store
            .conn
            .execute(
                "UPDATE messages SET updated_ts = 0 WHERE msg_id = 'm_rec'",
                [],
            )
            .unwrap();
        store
            .conn
            .execute(
                "DELETE FROM store_meta WHERE k = 'backfilled_recalled_updated_ts_v1'",
                [],
            )
            .unwrap();
    }

    let store = MessageStore::open(&db_path).unwrap();
    let upd_ts: i64 = store
        .conn
        .query_row(
            "SELECT updated_ts FROM messages WHERE msg_id = 'm_rec'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(upd_ts > 0);

    let too_long_sid = "s".repeat(65);
    assert!(store
        .insert_ai_message(&AiStoredMessageDto {
            id: "ai-long".into(),
            session_id: too_long_sid,
            role: "user".into(),
            content: "hello".into(),
            model: "m".into(),
            backend: "cloud".into(),
            ts: 1_700_000_000_000,
        })
        .is_err());

    let enc_legacy_user = store
        .cipher
        .encrypt_str(&ai_msg_aad("u-same-ms"), "Hỏi về lịch họp tuần sau")
        .unwrap();
    store
        .conn
        .execute(
            "INSERT INTO ai_messages (id, session_id, role, content, model, backend, ts)
             VALUES ('u-same-ms', 'legacy-same', 'user', ?1, 'm', 'cloud', 1700000005000)",
            params![enc_legacy_user],
        )
        .unwrap();
    store
        .insert_ai_message(&AiStoredMessageDto {
            id: "m-same-ms".into(),
            session_id: "  legacy-same  ".into(),
            role: "model".into(),
            content: "Lịch họp vào thứ Hai lúc 9h.".into(),
            model: "m".into(),
            backend: "cloud".into(),
            ts: 1_700_000_005_000,
        })
        .unwrap();

    let sessions = store.list_ai_sessions(10).unwrap();
    let sess = sessions.iter().find(|s| s.id == "legacy-same").unwrap();
    assert_eq!(sess.title, "Hỏi về lịch họp tuần sau");

    let listed = store.list_ai_messages("  legacy-same  ", 10).unwrap();
    assert_eq!(listed.len(), 2);
    assert_eq!(store.clear_ai_messages("  legacy-same  ").unwrap(), 2);
    assert!(store.list_ai_messages("legacy-same", 10).unwrap().is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[derive(Debug, Clone, Copy)]
struct MockUsEastern2026;

impl MockUsEastern2026 {
    fn est() -> chrono::FixedOffset {
        chrono::FixedOffset::west_opt(5 * 3600).unwrap()
    }
    fn edt() -> chrono::FixedOffset {
        chrono::FixedOffset::west_opt(4 * 3600).unwrap()
    }
}

impl TimeZone for MockUsEastern2026 {
    type Offset = chrono::FixedOffset;

    fn from_offset(_offset: &Self::Offset) -> Self {
        MockUsEastern2026
    }

    fn offset_from_local_date(
        &self,
        local: &NaiveDate,
    ) -> chrono::LocalResult<Self::Offset> {
        let start = NaiveDate::from_ymd_opt(2026, 3, 8).unwrap();
        let end = NaiveDate::from_ymd_opt(2026, 11, 1).unwrap();
        if *local >= start && *local < end {
            chrono::LocalResult::Single(Self::edt())
        } else {
            chrono::LocalResult::Single(Self::est())
        }
    }

    fn offset_from_local_datetime(
        &self,
        local: &NaiveDateTime,
    ) -> chrono::LocalResult<Self::Offset> {
        let spring_start = NaiveDate::from_ymd_opt(2026, 3, 8)
            .unwrap()
            .and_hms_opt(2, 0, 0)
            .unwrap();
        let spring_end = NaiveDate::from_ymd_opt(2026, 3, 8)
            .unwrap()
            .and_hms_opt(3, 0, 0)
            .unwrap();
        let fall_start = NaiveDate::from_ymd_opt(2026, 11, 1)
            .unwrap()
            .and_hms_opt(1, 0, 0)
            .unwrap();
        let fall_end = NaiveDate::from_ymd_opt(2026, 11, 1)
            .unwrap()
            .and_hms_opt(2, 0, 0)
            .unwrap();

        if *local < spring_start {
            chrono::LocalResult::Single(Self::est())
        } else if *local < spring_end {
            chrono::LocalResult::None
        } else if *local < fall_start {
            chrono::LocalResult::Single(Self::edt())
        } else if *local < fall_end {
            chrono::LocalResult::Ambiguous(Self::edt(), Self::est())
        } else {
            chrono::LocalResult::Single(Self::est())
        }
    }

    fn offset_from_utc_date(&self, utc: &NaiveDate) -> Self::Offset {
        let start = NaiveDate::from_ymd_opt(2026, 3, 8).unwrap();
        let end = NaiveDate::from_ymd_opt(2026, 11, 1).unwrap();
        if *utc >= start && *utc < end {
            Self::edt()
        } else {
            Self::est()
        }
    }

    fn offset_from_utc_datetime(&self, utc: &NaiveDateTime) -> Self::Offset {
        let spring_utc = NaiveDate::from_ymd_opt(2026, 3, 8)
            .unwrap()
            .and_hms_opt(7, 0, 0)
            .unwrap();
        let fall_utc = NaiveDate::from_ymd_opt(2026, 11, 1)
            .unwrap()
            .and_hms_opt(6, 0, 0)
            .unwrap();
        if *utc >= spring_utc && *utc < fall_utc {
            Self::edt()
        } else {
            Self::est()
        }
    }
}

#[test]
fn compute_next_occurrence_preserves_anchor_day_utc_plus_7_and_dst_wall_clock() {
    let vn = chrono::FixedOffset::east_opt(7 * 3600).unwrap();

    let mar1_vn = DateTime::parse_from_rfc3339("2026-03-01T01:00:00+07:00")
        .unwrap()
        .timestamp_millis();
    let apr1_vn = DateTime::parse_from_rfc3339("2026-04-01T01:00:00+07:00")
        .unwrap()
        .timestamp_millis();
    assert_eq!(
        compute_next_occurrence_in_tz(&vn, mar1_vn, Some(1), "monthly", mar1_vn),
        Some(apr1_vn)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(&vn, mar1_vn, None, "monthly", mar1_vn),
        Some(apr1_vn)
    );

    let may1_vn = DateTime::parse_from_rfc3339("2026-05-01T06:00:00+07:00")
        .unwrap()
        .timestamp_millis();
    let jun1_vn = DateTime::parse_from_rfc3339("2026-06-01T06:00:00+07:00")
        .unwrap()
        .timestamp_millis();
    assert_eq!(
        compute_next_occurrence_in_tz(&vn, may1_vn, Some(1), "monthly", may1_vn),
        Some(jun1_vn)
    );

    let jan31_vn = DateTime::parse_from_rfc3339("2026-01-31T09:30:00+07:00")
        .unwrap()
        .timestamp_millis();
    let feb28_vn = DateTime::parse_from_rfc3339("2026-02-28T09:30:00+07:00")
        .unwrap()
        .timestamp_millis();
    let mar31_vn = DateTime::parse_from_rfc3339("2026-03-31T09:30:00+07:00")
        .unwrap()
        .timestamp_millis();
    let apr30_vn = DateTime::parse_from_rfc3339("2026-04-30T09:30:00+07:00")
        .unwrap()
        .timestamp_millis();
    let may31_vn = DateTime::parse_from_rfc3339("2026-05-31T09:30:00+07:00")
        .unwrap()
        .timestamp_millis();

    assert_eq!(
        compute_next_occurrence_in_tz(&vn, jan31_vn, Some(31), "monthly", jan31_vn),
        Some(feb28_vn)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(&vn, feb28_vn, Some(31), "monthly", feb28_vn),
        Some(mar31_vn)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(&vn, mar31_vn, Some(31), "monthly", mar31_vn),
        Some(apr30_vn)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(&vn, apr30_vn, Some(31), "monthly", apr30_vn),
        Some(may31_vn)
    );

    let jan31_2028_vn = DateTime::parse_from_rfc3339("2028-01-31T08:00:00+07:00")
        .unwrap()
        .timestamp_millis();
    let feb29_2028_vn = DateTime::parse_from_rfc3339("2028-02-29T08:00:00+07:00")
        .unwrap()
        .timestamp_millis();
    let mar31_2028_vn = DateTime::parse_from_rfc3339("2028-03-31T08:00:00+07:00")
        .unwrap()
        .timestamp_millis();
    assert_eq!(
        compute_next_occurrence_in_tz(&vn, jan31_2028_vn, Some(31), "monthly", jan31_2028_vn),
        Some(feb29_2028_vn)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(&vn, feb29_2028_vn, Some(31), "monthly", feb29_2028_vn),
        Some(mar31_2028_vn)
    );

    let tz = MockUsEastern2026;
    let mar7_0900 = DateTime::parse_from_rfc3339("2026-03-07T09:00:00-05:00")
        .unwrap()
        .timestamp_millis();
    let mar8_0900 = DateTime::parse_from_rfc3339("2026-03-08T09:00:00-04:00")
        .unwrap()
        .timestamp_millis();
    let mar14_0900 = DateTime::parse_from_rfc3339("2026-03-14T09:00:00-04:00")
        .unwrap()
        .timestamp_millis();
    assert_eq!(mar8_0900 - mar7_0900, 23 * 3600 * 1000);
    assert_eq!(
        compute_next_occurrence_in_tz(&tz, mar7_0900, None, "daily", mar7_0900),
        Some(mar8_0900)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(&tz, mar7_0900, None, "weekly", mar7_0900),
        Some(mar14_0900)
    );

    let oct31_0900 = DateTime::parse_from_rfc3339("2026-10-31T09:00:00-04:00")
        .unwrap()
        .timestamp_millis();
    let nov1_0900 = DateTime::parse_from_rfc3339("2026-11-01T09:00:00-05:00")
        .unwrap()
        .timestamp_millis();
    assert_eq!(nov1_0900 - oct31_0900, 25 * 3600 * 1000);
    assert_eq!(
        compute_next_occurrence_in_tz(&tz, oct31_0900, None, "daily", oct31_0900),
        Some(nov1_0900)
    );

    let mar7_0230 = DateTime::parse_from_rfc3339("2026-03-07T02:30:00-05:00")
        .unwrap()
        .timestamp_millis();
    let mar8_0300 = DateTime::parse_from_rfc3339("2026-03-08T03:00:00-04:00")
        .unwrap()
        .timestamp_millis();
    assert_eq!(
        compute_next_occurrence_in_tz(&tz, mar7_0230, None, "daily", mar7_0230),
        Some(mar8_0300)
    );

    let oct31_0130 = DateTime::parse_from_rfc3339("2026-10-31T01:30:00-04:00")
        .unwrap()
        .timestamp_millis();
    let nov1_0130_edt = DateTime::parse_from_rfc3339("2026-11-01T01:30:00-04:00")
        .unwrap()
        .timestamp_millis();
    assert_eq!(
        compute_next_occurrence_in_tz(&tz, oct31_0130, None, "daily", oct31_0130),
        Some(nov1_0130_edt)
    );
}

#[test]
fn scheduled_messages_cadence_revert_edit_reset_delete_guard_filter_and_migration() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-sched-ux-fixes-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("sched_ux.db");
    let store = MessageStore::open(&db_path).unwrap();

    let jan31_local = resolve_local_datetime_in_tz(
        &Local,
        NaiveDate::from_ymd_opt(2026, 1, 31)
            .unwrap()
            .and_hms_opt(9, 0, 0)
            .unwrap(),
    )
    .unwrap()
    .timestamp_millis();
    let feb28_local = resolve_local_datetime_in_tz(
        &Local,
        NaiveDate::from_ymd_opt(2026, 2, 28)
            .unwrap()
            .and_hms_opt(9, 0, 0)
            .unwrap(),
    )
    .unwrap()
    .timestamp_millis();
    let mar31_local = resolve_local_datetime_in_tz(
        &Local,
        NaiveDate::from_ymd_opt(2026, 3, 31)
            .unwrap()
            .and_hms_opt(9, 0, 0)
            .unwrap(),
    )
    .unwrap()
    .timestamp_millis();

    let monthly = store
        .create_scheduled_message(&NewScheduledMessageInput {
            thread_id: "t-monthly".into(),
            thread_title: "Kế toán".into(),
            thread_kind: "group".into(),
            text: "Chốt lương cuối tháng".into(),
            attachment_path: String::new(),
            send_at_ts: jan31_local,
            recurrence: "monthly".into(),
            misfire_policy: "ask".into(),
            misfire_grace_secs: 600,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(monthly.anchor_day, Some(31));
    assert_eq!(monthly.next_attempt_ts, None);
    assert!(!monthly.bypass_misfire);

    let claimed = store
        .claim_due_scheduled_messages(jan31_local, 10)
        .unwrap();
    assert_eq!(claimed.len(), 1);
    assert!(!store.delete_scheduled_message(&monthly.id).unwrap());
    assert!(store.get_scheduled_message(&monthly.id).unwrap().is_some());

    let reverted = store
        .revert_scheduled_message_to_pending(&monthly.id)
        .unwrap()
        .unwrap();
    assert_eq!(reverted.status, "pending");
    assert_eq!(reverted.retry_count, 0);
    assert_eq!(reverted.next_attempt_ts, None);
    assert!(!reverted.bypass_misfire);
    assert!(store
        .revert_scheduled_message_to_pending(&monthly.id)
        .unwrap()
        .is_none());

    assert_eq!(
        store
            .claim_due_scheduled_messages(jan31_local, 10)
            .unwrap()
            .len(),
        1
    );
    let retried = store
        .fail_or_retry_scheduled_message(
            &monthly.id,
            "network blip",
            Some(jan31_local + 30_000),
            jan31_local + 1_000,
        )
        .unwrap()
        .unwrap();
    assert_eq!(retried.send_at_ts, jan31_local);
    assert_eq!(retried.next_attempt_ts, Some(jan31_local + 30_000));
    assert_eq!(retried.retry_count, 1);
    assert_eq!(
        store.next_pending_schedule_ts().unwrap(),
        Some(jan31_local + 30_000)
    );
    assert!(store
        .claim_due_scheduled_messages(jan31_local + 29_999, 10)
        .unwrap()
        .is_empty());
    assert_eq!(
        store
            .claim_due_scheduled_messages(jan31_local + 30_000, 10)
            .unwrap()
            .len(),
        1
    );

    let after_jan = store
        .complete_scheduled_message(&monthly.id, jan31_local + 35_000)
        .unwrap()
        .unwrap();
    assert_eq!(after_jan.status, "pending");
    assert_eq!(after_jan.send_at_ts, feb28_local);
    assert_eq!(after_jan.anchor_day, Some(31));
    assert_eq!(after_jan.next_attempt_ts, None);
    assert!(!after_jan.bypass_misfire);

    let feb28_late = feb28_local + 5 * 3600 * 1000 + 37 * 60 * 1000;
    let _ = store
        .mark_scheduled_message_missed(&monthly.id, "Quá giờ", feb28_late)
        .unwrap();
    let resched = store
        .reschedule_now(&monthly.id, feb28_late + 1_000)
        .unwrap()
        .unwrap();
    assert_eq!(resched.status, "pending");
    assert_eq!(resched.send_at_ts, feb28_local);
    assert_eq!(resched.next_attempt_ts, Some(feb28_late + 1_000));
    assert!(resched.bypass_misfire);
    assert_eq!(resched.retry_count, 0);
    assert!(resched.last_error.is_empty());

    let after_feb = store
        .complete_scheduled_message(&monthly.id, feb28_late + 2_000)
        .unwrap()
        .unwrap();
    assert_eq!(after_feb.send_at_ts, mar31_local);
    assert_eq!(after_feb.anchor_day, Some(31));
    assert_eq!(after_feb.next_attempt_ts, None);
    assert!(!after_feb.bypass_misfire);

    let _ = store
        .fail_or_retry_scheduled_message(
            &monthly.id,
            "temp err",
            Some(mar31_local + 60_000),
            mar31_local + 1_000,
        )
        .unwrap();
    let text_only = store
        .update_scheduled_message(
            &monthly.id,
            &UpdateScheduledMessageInput {
                text: Some("Chốt lương (đã sửa nội dung)".into()),
                ..Default::default()
            },
        )
        .unwrap()
        .unwrap();
    assert_eq!(text_only.retry_count, 1);
    assert_eq!(text_only.last_error, "temp err");
    assert_eq!(text_only.next_attempt_ts, Some(mar31_local + 60_000));

    let apr15_local = resolve_local_datetime_in_tz(
        &Local,
        NaiveDate::from_ymd_opt(2026, 4, 15)
            .unwrap()
            .and_hms_opt(10, 0, 0)
            .unwrap(),
    )
    .unwrap()
    .timestamp_millis();
    let ts_changed = store
        .update_scheduled_message(
            &monthly.id,
            &UpdateScheduledMessageInput {
                send_at_ts: Some(apr15_local),
                ..Default::default()
            },
        )
        .unwrap()
        .unwrap();
    assert_eq!(ts_changed.retry_count, 0);
    assert!(ts_changed.last_error.is_empty());
    assert_eq!(ts_changed.next_attempt_ts, None);
    assert!(!ts_changed.bypass_misfire);
    assert_eq!(ts_changed.anchor_day, Some(15));

    let _ = store
        .fail_or_retry_scheduled_message(
            &monthly.id,
            "temp err 2",
            Some(apr15_local + 60_000),
            apr15_local + 1_000,
        )
        .unwrap();
    let rec_changed = store
        .update_scheduled_message(
            &monthly.id,
            &UpdateScheduledMessageInput {
                recurrence: Some("weekly".into()),
                ..Default::default()
            },
        )
        .unwrap()
        .unwrap();
    assert_eq!(rec_changed.recurrence, "weekly");
    assert_eq!(rec_changed.retry_count, 0);
    assert!(rec_changed.last_error.is_empty());
    assert_eq!(rec_changed.next_attempt_ts, None);
    assert!(!rec_changed.bypass_misfire);

    for i in 1..=3_i64 {
        store
            .create_scheduled_message(&NewScheduledMessageInput {
                thread_id: "t-other".into(),
                thread_title: "Other".into(),
                thread_kind: "direct".into(),
                text: format!("other {i}"),
                attachment_path: String::new(),
                send_at_ts: 1_750_000_000_000 + i * 1_000,
                recurrence: "once".into(),
                misfire_policy: "send_on_resume".into(),
                misfire_grace_secs: 600,
                ..Default::default()
            })
            .unwrap();
    }
    for i in 1..=2_i64 {
        store
            .create_scheduled_message(&NewScheduledMessageInput {
                thread_id: "t-allowed".into(),
                thread_title: "Allowed".into(),
                thread_kind: "direct".into(),
                text: format!("allowed {i}"),
                attachment_path: String::new(),
                send_at_ts: 1_750_000_100_000 + i * 1_000,
                recurrence: "once".into(),
                misfire_policy: "send_on_resume".into(),
                misfire_grace_secs: 600,
                ..Default::default()
            })
            .unwrap();
    }
    let filtered = store
        .list_scheduled_messages_filtered(Some("pending"), Some(&["t-allowed".to_string()]), 2)
        .unwrap();
    assert_eq!(filtered.len(), 2);
    assert!(filtered.iter().all(|s| s.thread_id == "t-allowed"));
    let unrestricted = store
        .list_scheduled_messages_filtered(Some("pending"), Some(&[]), 2)
        .unwrap();
    assert_eq!(unrestricted.len(), 2);
    assert!(unrestricted.iter().all(|s| s.thread_id == "t-other"));

    store
        .conn
        .execute(
            "UPDATE scheduled_messages SET anchor_day = NULL WHERE id = ?1",
            params![&monthly.id],
        )
        .unwrap();
    drop(store);
    let reopened = MessageStore::open(&db_path).unwrap();
    let reloaded = reopened
        .get_scheduled_message(&monthly.id)
        .unwrap()
        .unwrap();
    assert_eq!(reloaded.anchor_day, Some(15));
    assert!(reopened.delete_scheduled_message(&monthly.id).unwrap());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn api_idempotency_hash_load_around_has_newer_and_preview_fallback_kind() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-idem-around-kind-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("ux_meta.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    let t0 = 1_760_000_000_000_i64;
    store
        .put_api_idempotency_with_hash(
            "cli_1",
            "send:key-1",
            200,
            r#"{"ok":true,"msg_id":"m1"}"#,
            "a1b2c3d4",
            t0,
        )
        .unwrap();
    let rec = store
        .get_api_idempotency_record("cli_1", "send:key-1", DAY_MS, t0 + 5_000)
        .unwrap()
        .unwrap();
    assert_eq!(
        rec,
        ApiIdempotencyRecord {
            status_code: 200,
            response_json: r#"{"ok":true,"msg_id":"m1"}"#.to_string(),
            request_hash: "a1b2c3d4".to_string(),
        }
    );
    assert_eq!(
        store
            .get_api_idempotency("cli_1", "send:key-1", DAY_MS, t0 + 5_000)
            .unwrap(),
        Some((200, r#"{"ok":true,"msg_id":"m1"}"#.to_string()))
    );
    store
        .put_api_idempotency("cli_1", "send:key-legacy", 201, r#"{"ok":true}"#, t0)
        .unwrap();
    let legacy_rec = store
        .get_api_idempotency_record("cli_1", "send:key-legacy", DAY_MS, t0 + 1_000)
        .unwrap()
        .unwrap();
    assert_eq!(legacy_rec.request_hash, "");
    assert_eq!(legacy_rec.status_code, 201);

    for i in 1..=10_i64 {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("m-{i:02}"),
                cli_msg_id: None,
                thread_id: "t-hist".into(),
                sender_id: "u1".into(),
                sender_name: "Alice".into(),
                text: format!("message {i}"),
                msg_type: "chat.text".into(),
                ts: i * 1_000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
    }
    let (slice_mid, has_newer_mid) = store
        .load_messages_around_with_meta("t-hist", 3_000, 2, 3)
        .unwrap();
    let mid_ids: Vec<&str> = slice_mid.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(mid_ids, vec!["m-01", "m-02", "m-03", "m-04", "m-05"]);
    assert!(has_newer_mid);

    let (slice_end, has_newer_end) = store
        .load_messages_around_with_meta("t-hist", 8_000, 2, 3)
        .unwrap();
    let end_ids: Vec<&str> = slice_end.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(end_ids, vec!["m-06", "m-07", "m-08", "m-09", "m-10"]);
    assert!(!has_newer_end);

    let (slice_zero, has_newer_zero) = store
        .load_messages_around_with_meta("t-hist", 3_000, 2, 0)
        .unwrap();
    let zero_ids: Vec<&str> = slice_zero.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(zero_ids, vec!["m-01", "m-02"]);
    assert!(has_newer_zero);

    let created_grp = store
        .update_thread_preview_with_fallback_kind_and_meta(
            "g888123",
            "Bạn: Báo cáo tuần",
            t0,
            false,
            true,
            Some(ThreadKind::Group),
            Some("Nhóm Kỹ Thuật"),
            None,
        )
        .unwrap();
    assert!(created_grp);
    let grp_row = store.get_thread_row("g888123").unwrap().unwrap();
    assert_eq!(grp_row.kind, ThreadKind::Group);
    assert_eq!(grp_row.title, "Nhóm Kỹ Thuật");

    let created_cloud = store
        .update_thread_preview_with_fallback_kind_and_meta(
            "cloud_me",
            "Bạn: Ghi chú nhanh",
            t0,
            false,
            true,
            Some(ThreadKind::Cloud),
            Some("Cloud của tôi"),
            None,
        )
        .unwrap();
    assert!(created_cloud);
    let cloud_row = store.get_thread_row("cloud_me").unwrap().unwrap();
    assert_eq!(cloud_row.kind, ThreadKind::Cloud);
    assert_eq!(cloud_row.title, "Cloud của tôi");

    let created_direct = store
        .update_thread_preview_returning_created("u-direct-new", "Xin chào", t0, true, false)
        .unwrap();
    assert!(created_direct);
    let direct_row = store.get_thread_row("u-direct-new").unwrap().unwrap();
    assert_eq!(direct_row.kind, ThreadKind::Direct);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn clear_and_delete_thread_wipes_history_blocks_stale_resync_and_allows_new_messages() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-clear-delete-thread-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("clear_del.db")).unwrap();

    let tid = "u-clear-test";
    let t_old = 1_700_000_001_000_i64;
    let t_clear = 1_700_000_005_000_i64;
    let t_new = 1_700_000_010_000_i64;

    store
        .upsert_thread(&ThreadDto {
            id: tid.into(),
            title: "Minh Anh".into(),
            avatar: "https://example.com/a.jpg".into(),
            kind: ThreadKind::Direct,
            last_preview: "Tin nhắn cũ".into(),
            last_ts: t_old,
            unread_count: 2,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();

    let old_msg = MessageDto {
        msg_id: "m-old-1".into(),
        cli_msg_id: None,
        thread_id: tid.into(),
        sender_id: tid.into(),
        sender_name: "Minh Anh".into(),
        text: "Bí mật lịch sử cần xóa sạch".into(),
        msg_type: "chat.photo".into(),
        ts: t_old,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: Some("https://cdn.example.com/old.jpg".into()),
        attachment_name: Some("old.jpg".into()),
        ..Default::default()
    };
    store.upsert_message(&old_msg).unwrap();

    let sha = "c".repeat(64);
    store
        .upsert_media_object(&MediaObjectRecord {
            sha256: sha.clone(),
            kind: "image".into(),
            mime: "image/jpeg".into(),
            size_bytes: 512,
            thumb_sha256: None,
            width: None,
            height: None,
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some("blobs/cc/cc/old.enc".into()),
            is_encrypted: true,
            pin_count: 0,
            created_ts: t_old,
            last_accessed_ts: t_old,
            cloud_provider: None,
            cloud_file_id: None,
            cloud_encrypted: false,
            cloud_key_ver: 0,
            cloud_synced_ts: None,
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: tid.into(),
            msg_id: "m-old-1".into(),
            variant: "primary".into(),
            url_hash: "uh-old".into(),
            sha256: Some(sha.clone()),
            original_name: Some("old.jpg".into()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: t_old,
        })
        .unwrap();

    assert_eq!(store.list_threads(FolderFilter::All).unwrap().len(), 1);
    assert_eq!(store.load_messages_before(tid, None, None, 20).unwrap().len(), 1);
    assert!(!store.search_messages("bi mat lich su", 10).unwrap().is_empty());

    let orphans = store.clear_and_delete_thread(tid, t_clear).unwrap();
    assert_eq!(orphans, vec!["blobs/cc/cc/old.enc".to_string()]);
    assert_eq!(store.get_thread_cleared_before_ts(tid), t_clear);
    assert!(store.is_ts_cleared(tid, t_old));
    assert!(store.is_ts_cleared(tid, t_clear));
    assert!(!store.is_ts_cleared(tid, t_new));
    assert!(store.list_threads(FolderFilter::All).unwrap().is_empty());
    assert!(store.load_messages_before(tid, None, None, 20).unwrap().is_empty());
    assert!(store.search_messages("bi mat lich su", 10).unwrap().is_empty());

    store.upsert_message(&old_msg).unwrap();
    assert!(store.load_messages_before(tid, None, None, 20).unwrap().is_empty());

    store
        .upsert_thread_synced(&ThreadDto {
            id: tid.into(),
            title: "Minh Anh".into(),
            avatar: "".into(),
            kind: ThreadKind::Direct,
            last_preview: "Tin nhắn cũ".into(),
            last_ts: t_old,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    assert!(store.list_threads(FolderFilter::All).unwrap().is_empty());

    let stale_created = store
        .update_thread_preview_returning_created(tid, "Tin nhắn cũ", t_clear, true, false)
        .unwrap();
    assert!(!stale_created);
    assert!(store.list_threads(FolderFilter::All).unwrap().is_empty());

    let ensured = store.ensure_direct_thread(tid, "Minh Anh", "").unwrap();
    assert_eq!(ensured.id, tid);
    assert!(store.get_thread_row(tid).unwrap().is_some());
    assert_eq!(store.get_thread_row(tid).unwrap().unwrap().last_preview, "");
    store
        .upsert_thread_synced(&ThreadDto {
            id: tid.into(),
            title: "Minh Anh".into(),
            avatar: "".into(),
            kind: ThreadKind::Direct,
            last_preview: "Tin nhắn cũ không được hiện lại".into(),
            last_ts: t_old,
            unread_count: 5,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    assert_eq!(store.get_thread_row(tid).unwrap().unwrap().last_preview, "");

    let new_msg = MessageDto {
        msg_id: "m-new-1".into(),
        cli_msg_id: None,
        thread_id: tid.into(),
        sender_id: tid.into(),
        sender_name: "Minh Anh".into(),
        text: "Chào bạn ngày mới".into(),
        msg_type: "chat.text".into(),
        ts: t_new,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    };
    store.upsert_message(&new_msg).unwrap();
    let _ = store
        .update_thread_preview_returning_created(tid, "Chào bạn ngày mới", t_new, true, false)
        .unwrap();
    let loaded = store.load_messages_before(tid, None, None, 20).unwrap();
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].msg_id, "m-new-1");
    assert_eq!(
        store.get_thread_row(tid).unwrap().unwrap().last_preview,
        "Chào bạn ngày mới"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn deleted_group_resurrection_keeps_group_kind_self_heals_and_refreshes_meta() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-deleted-group-resurrect-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("del_grp.db")).unwrap();

    let gid = "5395913642515349161";
    let t_old = 1_798_000_001_000_i64;
    let t_clear = 1_798_000_005_000_i64;
    let t_new = 1_798_000_010_000_i64;

    store
        .upsert_thread(&ThreadDto {
            id: gid.into(),
            title: "Nhóm Dự Án".into(),
            original_name: "Nhóm Dự Án".into(),
            alias: String::new(),
            avatar: "https://example.com/grp.jpg".into(),
            kind: ThreadKind::Group,
            last_preview: "An: Tin cũ".into(),
            last_ts: t_old,
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: t_old,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            birthday_sdob: String::new(),
        })
        .unwrap();

    // User deletes group conversation & history.
    let _ = store.clear_and_delete_thread(gid, t_clear).unwrap();
    assert!(store.get_thread_row(gid).unwrap().is_none());

    // A sync with last_ts == 0 (<= watermark) MUST NOT resurrect the deleted group.
    let group_sync_meta = ThreadDto {
        id: gid.into(),
        title: "Nhóm Dự Án".into(),
        original_name: "Nhóm Dự Án".into(),
        alias: String::new(),
        avatar: "https://example.com/grp.jpg".into(),
        kind: ThreadKind::Group,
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
        ttl_ms: 0,
        birthday_sdob: String::new(),
    };
    store.upsert_thread_synced(&group_sync_meta).unwrap();
    assert!(store.get_thread_row(gid).unwrap().is_none());

    // A new group WS message arrives when group_meta_cache is cold:
    // fallback_kind = Group, fallback_title = None (NEVER the sender's name!).
    let created = store
        .update_thread_preview_with_fallback_kind_and_meta(
            gid,
            "Nguyễn Văn A: Họp lúc 3h nhé",
            t_new,
            true,
            false,
            Some(ThreadKind::Group),
            None,
            None,
        )
        .unwrap();
    assert!(created);
    let resurrected = store.get_thread_row(gid).unwrap().unwrap();
    assert_eq!(resurrected.kind, ThreadKind::Group);
    assert_eq!(resurrected.title, gid);
    assert_eq!(resurrected.last_preview, "Nguyễn Văn A: Họp lúc 3h nhé");
    assert_eq!(resurrected.unread_count, 1);
    assert!(store
        .list_unresolved_group_thread_ids(20)
        .unwrap()
        .contains(&gid.to_string()));

    // Next sync with last_ts == 0 (<= watermark) MUST refresh metadata on the already-resurrected row
    // without touching last_ts, last_preview, or unread_count.
    store.upsert_thread_synced(&group_sync_meta).unwrap();
    let healed_by_sync = store.get_thread_row(gid).unwrap().unwrap();
    assert_eq!(healed_by_sync.kind, ThreadKind::Group);
    assert_eq!(healed_by_sync.title, "Nhóm Dự Án");
    assert_eq!(healed_by_sync.avatar, "https://example.com/grp.jpg");
    assert_eq!(healed_by_sync.last_ts, t_new);
    assert_eq!(healed_by_sync.last_preview, "Nguyễn Văn A: Họp lúc 3h nhé");
    assert_eq!(healed_by_sync.unread_count, 1);
    assert!(store.list_unresolved_group_thread_ids(20).unwrap().is_empty());

    // Self-healing case: simulate an already-corrupted row from the old bug
    // (kind = 'direct', title = sender name, preview without sender prefix).
    let gid2 = "5395913642515349162";
    store
        .upsert_thread(&ThreadDto {
            id: gid2.into(),
            title: "Nguyễn Văn A".into(),
            original_name: "Nguyễn Văn A".into(),
            alias: String::new(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Alo cả nhà".into(),
            last_ts: t_new,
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
    let _ = store
        .update_thread_preview_with_fallback_kind_and_meta(
            gid2,
            "Trần B: Ok anh",
            t_new + 1_000,
            true,
            false,
            Some(ThreadKind::Group),
            Some("Nhóm Vận Hành"),
            Some("https://example.com/ops.jpg"),
        )
        .unwrap();
    let healed2 = store.get_thread_row(gid2).unwrap().unwrap();
    assert_eq!(healed2.kind, ThreadKind::Group);
    assert_eq!(healed2.title, "Nhóm Vận Hành");
    assert_eq!(healed2.original_name, "Nhóm Vận Hành");
    assert_eq!(healed2.avatar, "https://example.com/ops.jpg");
    assert_eq!(healed2.last_preview, "Trần B: Ok anh");

    // A WS group message can arrive before any metadata is available.
    let unknown = "5395913642515349163";
    store.update_thread_preview_with_fallback_kind_and_meta(
        unknown, "old", t_new, false, false, Some(ThreadKind::Direct),
        Some("Alice"), Some("person.png"),
    ).unwrap();
    store.update_thread_preview_with_fallback_kind_and_meta(
        unknown, "Bob: hi", t_new + 1_000, true, false, Some(ThreadKind::Group), None, None,
    ).unwrap();
    let pending = store.get_thread_by_id(unknown).unwrap().unwrap();
    assert_eq!(pending.kind, ThreadKind::Group);
    assert_eq!(pending.title, unknown);
    assert!(pending.original_name.is_empty() && pending.avatar.is_empty());
    assert_eq!(store.list_unresolved_group_thread_ids(60).unwrap(), vec![unknown]);
    assert!(!store.resolve_known_group_profiles().unwrap().contains_key(unknown));
    store.upsert_group_thread_profile_meta(unknown, "Team", "team.png").unwrap();
    let resolved = store.get_thread_by_id(unknown).unwrap().unwrap();
    assert_eq!(resolved.title, "Team");
    assert_eq!(resolved.avatar, "team.png");
    assert_eq!(resolved.unread_count, 1);
    assert_eq!(resolved.last_preview, "Bob: hi");
    assert!(store.list_unresolved_group_thread_ids(60).unwrap().is_empty());

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn get_image_download_context_resolves_thread_title_ts_and_album_same_second_index() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-img-dl-ctx-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("img_ctx.db")).unwrap();

    let tid = "g-ke-toan";
    let base_sec_ms = 1_764_430_205_000_i64;
    store
        .upsert_thread(&ThreadDto {
            id: tid.into(),
            title: "Nhóm Kế Toán".into(),
            avatar: String::new(),
            kind: ThreadKind::Group,
            last_preview: String::new(),
            last_ts: base_sec_ms,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();

    let make_photo = |mid: &str, ts: i64, name: Option<&str>| MessageDto {
        msg_id: mid.into(),
        cli_msg_id: None,
        thread_id: tid.into(),
        sender_id: "u1".into(),
        sender_name: "Lan".into(),
        text: String::new(),
        msg_type: "chat.photo".into(),
        ts,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: Some(format!("https://photo.zdn.vn/{mid}.jpg")),
        attachment_name: name.map(str::to_string),
        ..Default::default()
    };

    store
        .upsert_message(&make_photo("m-single", base_sec_ms - 5_000, Some("image.jpg")))
        .unwrap();
    let single_ctx = store.get_image_download_context(tid, "m-single").unwrap();
    assert_eq!(single_ctx.thread_title.as_deref(), Some("Nhóm Kế Toán"));
    assert_eq!(single_ctx.msg_ts_ms, Some(base_sec_ms - 5_000));
    assert_eq!(single_ctx.same_second_index, None);
    assert_eq!(single_ctx.msg_attachment_name.as_deref(), Some("image.jpg"));

    store
        .upsert_message(&make_photo("m-alb-1", base_sec_ms + 100, Some("image.jpg")))
        .unwrap();
    store
        .upsert_message(&make_photo("m-alb-2", base_sec_ms + 250, Some("bao_cao.png")))
        .unwrap();
    store
        .upsert_message(&make_photo("m-alb-3", base_sec_ms + 400, None))
        .unwrap();

    let c1 = store.get_image_download_context(tid, "m-alb-1").unwrap();
    let c2 = store.get_image_download_context(tid, "m-alb-2").unwrap();
    let c3 = store.get_image_download_context(tid, "m-alb-3").unwrap();
    assert_eq!(c1.same_second_index, Some(1));
    assert_eq!(c2.same_second_index, Some(2));
    assert_eq!(c2.msg_attachment_name.as_deref(), Some("bao_cao.png"));
    assert_eq!(c3.same_second_index, Some(3));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn audit_p0_delete_cancels_schedules_sets_remote_watermark_and_recall_wipes_quote_preview_fts()
{
    let dir = std::env::temp_dir().join(format!(
        "teza-store-audit-p0-fixes-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("audit_p0.db")).unwrap();
    let t_base = 1_764_430_000_000_i64;

    store
        .upsert_thread(&ThreadDto {
            id: "t-sched".into(),
            title: "Khách A".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Hi".into(),
            last_ts: t_base,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    let sched = store
        .create_scheduled_message(&NewScheduledMessageInput {
            thread_id: "t-sched".into(),
            thread_title: "Khách A".into(),
            thread_kind: "direct".into(),
            text: "Chúc mừng sinh nhật".into(),
            attachment_path: String::new(),
            send_at_ts: Utc::now().timestamp_millis() + 3_600_000,
            recurrence: "once".into(),
            misfire_policy: "send_on_resume".into(),
            misfire_grace_secs: 600,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(sched.status, "pending");
    store.clear_and_delete_thread("t-sched", t_base + 5_000).unwrap();
    let after = store.list_scheduled_messages(None, 20).unwrap();
    assert_eq!(after.len(), 1);
    assert_eq!(after[0].status, "cancelled");

    store.set_keep_recalled_messages(false).unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "t-rec".into(),
            title: "Đối tác B".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Mật khẩu mật tuyệt đối".into(),
            last_ts: t_base,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m-rec-1".into(),
            cli_msg_id: None,
            thread_id: "t-rec".into(),
            sender_id: "u2".into(),
            sender_name: "Đối tác B".into(),
            text: "Mật khẩu mật tuyệt đối".into(),
            msg_type: "chat.text".into(),
            ts: t_base,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: Some(QuoteRef {
                msg_id: "m-orig".into(),
                sender_name: "Bạn".into(),
                snippet: "Gửi mật khẩu giúp mình".into(),
                ..Default::default()
            }),
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    let recalled = store.mark_recalled("t-rec", "m-rec-1").unwrap().unwrap();
    assert!(recalled.is_recalled);
    assert_eq!(recalled.text, "[Tin nhắn đã thu hồi]");
    assert!(recalled.quote.is_none());
    assert_eq!(
        store.get_thread_row("t-rec").unwrap().unwrap().last_preview,
        "[Tin nhắn đã thu hồi]"
    );
    assert!(store.search_messages("mat khau mat", 10).unwrap().is_empty());

    store
        .upsert_thread(&ThreadDto {
            id: "t-remote-del".into(),
            title: "Nhóm Xóa Xa".into(),
            avatar: String::new(),
            kind: ThreadKind::Group,
            last_preview: "Cũ".into(),
            last_ts: t_base,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    let batch = HistoryDeltaBatch {
        version: 1,
        uid: "u-self".into(),
        device_id: "dev-A".into(),
        exported_ts: t_base + 10_000,
        threads: Vec::new(),
        messages: vec![MessageDto {
            msg_id: "m-remote-rec".into(),
            cli_msg_id: None,
            thread_id: "t-rec".into(),
            sender_id: "u2".into(),
            sender_name: "Đối tác B".into(),
            text: "Bí mật tài chính từ máy A".into(),
            msg_type: "chat.text".into(),
            ts: t_base + 2_000,
            is_outgoing: false,
            is_recalled: true,
            is_pinned: false,
            quote: Some(QuoteRef {
                msg_id: "m-q".into(),
                sender_name: "Bạn".into(),
                snippet: "Hỏi bí mật".into(),
                ..Default::default()
            }),
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        }],
        folders: Vec::new(),
        thread_folders: Vec::new(),
        translations: Vec::new(),
        cloud_media: Vec::new(),
        deleted_messages: Vec::new(),
        deleted_threads: vec![HistoryDeletedThreadTombstone {
            thread_id: "t-remote-del".into(),
            deleted_ts: t_base + 5_000,
        }],
        messages_truncated: false,
        cloud_media_truncated: false,
        mutations_truncated: false,
        max_message_ts_cursor: None,
        max_cloud_media_cursor_ts: None,
        max_mutation_ts_cursor: None,
    };
    let rep = store
        .import_history_delta_idempotent_detailed(&batch)
        .unwrap();
    assert_eq!(rep.deleted_threads, 1);
    assert_eq!(rep.deleted_thread_ids, vec!["t-remote-del".to_string()]);
    assert_eq!(
        store.get_thread_cleared_before_ts("t-remote-del"),
        t_base + 5_000
    );
    store
        .upsert_thread_synced(&ThreadDto {
            id: "t-remote-del".into(),
            title: "Nhóm Xóa Xa".into(),
            avatar: String::new(),
            kind: ThreadKind::Group,
            last_preview: "Cũ".into(),
            last_ts: t_base,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    assert!(store.get_thread_row("t-remote-del").unwrap().is_none());

    let remote_rec = store.get_message("t-rec", "m-remote-rec").unwrap().unwrap();
    assert_eq!(remote_rec.text, "[Tin nhắn đã thu hồi]");
    assert!(remote_rec.quote.is_none());
    assert!(store.search_messages("bi mat tai chinh", 10).unwrap().is_empty());

    store
        .upsert_message(&MessageDto {
            msg_id: "m-link-38".into(),
            cli_msg_id: None,
            thread_id: "t-rec".into(),
            sender_id: "u2".into(),
            sender_name: "Đối tác B".into(),
            text: "https://example.com/news".into(),
            msg_type: "38".into(),
            ts: t_base + 3_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://photo-stal-6.zdn.vn/thumb.jpg".into()),
            attachment_name: Some("News".into()),
            ..Default::default()
        })
        .unwrap();
    let (media_items, file_items) = store.list_thread_media("t-rec", 20).unwrap();
    assert!(media_items.is_empty());
    assert!(file_items.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn index_mask_backfill_partial_indexes_and_mutations_work() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-index-mask-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("index_mask.db");
    let mut store = MessageStore::open(&db_path).unwrap();
    let t_base = 1_700_600_000_000i64;

    let rows = vec![
        MessageDto {
            msg_id: "m-file-deep".into(),
            cli_msg_id: None,
            thread_id: "t-mask".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Tập tin] proposal.pdf".into(),
            msg_type: "share.file".into(),
            ts: t_base,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://f.zdn.vn/proposal.pdf".into()),
            attachment_name: Some("proposal.pdf".into()),
            ..Default::default()
        },
        MessageDto {
            msg_id: "m-voice".into(),
            cli_msg_id: None,
            thread_id: "t-mask".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Tin nhắn thoại]".into(),
            msg_type: "chat.voice".into(),
            ts: t_base + 1_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://f.zdn.vn/voice.aac".into()),
            attachment_name: Some("voice.aac".into()),
            ..Default::default()
        },
        MessageDto {
            msg_id: "m-video".into(),
            cli_msg_id: None,
            thread_id: "t-mask".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Video]".into(),
            msg_type: "chat.video".into(),
            ts: t_base + 2_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://f.zdn.vn/clip.mp4".into()),
            attachment_name: Some("clip.mp4".into()),
            ..Default::default()
        },
        MessageDto {
            msg_id: "m-link-pin".into(),
            cli_msg_id: None,
            thread_id: "t-mask".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Xem tài liệu tại https://docs.teza.app/guide".into(),
            msg_type: "chat.text".into(),
            ts: t_base + 3_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: true,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        },
        MessageDto {
            msg_id: "poll-999".into(),
            cli_msg_id: None,
            thread_id: "t-mask".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Bình chọn] Chọn ngày họp".into(),
            msg_type: "chat.poll".into(),
            ts: t_base + 4_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some("teza-poll:{\"poll_id\":999}".into()),
            ..Default::default()
        },
        MessageDto {
            msg_id: "m-card".into(),
            cli_msg_id: None,
            thread_id: "t-mask".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Danh thiếp: Minh".into(),
            msg_type: "chat.card".into(),
            ts: t_base + 5_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some("teza-card:{\"userId\":\"123\"}".into()),
            ..Default::default()
        },
    ];
    for r in &rows {
        store.upsert_message(r).unwrap();
    }
    for i in 0..350i64 {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("m-photo-{i:03}"),
                cli_msg_id: None,
                thread_id: "t-mask".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: "[Hình ảnh]".into(),
                msg_type: "chat.photo".into(),
                ts: t_base + 10_000 + i * 1_000,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: Some(format!("https://f.zdn.vn/p-{i}.jpg")),
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();
    }

    let mask_of = |s: &MessageStore, mid: &str| -> i64 {
        s.conn
            .query_row(
                "SELECT index_mask FROM messages WHERE thread_id = 't-mask' AND msg_id = ?1",
                params![mid],
                |r| r.get(0),
            )
            .unwrap()
    };
    assert_eq!(mask_of(&store, "m-file-deep"), MSG_INDEX_FILE);
    assert_eq!(mask_of(&store, "m-voice"), MSG_INDEX_VOICE);
    assert_eq!(mask_of(&store, "m-video"), MSG_INDEX_VIDEO);
    assert_eq!(mask_of(&store, "m-photo-000"), MSG_INDEX_PHOTO);
    assert_eq!(mask_of(&store, "m-link-pin"), MSG_INDEX_LINK | MSG_INDEX_PINNED);
    assert_eq!(mask_of(&store, "poll-999"), MSG_INDEX_POLL);
    assert_eq!(mask_of(&store, "m-card"), 0);

    let explain = |sql: &str| -> String {
        let mut stmt = store.conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let details: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(3))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        details.join(" | ")
    };
    assert!(
        explain("SELECT msg_id FROM messages WHERE thread_id = 't-mask' AND is_recalled = 0 AND (index_mask & 3) != 0 ORDER BY ts DESC, msg_id DESC LIMIT 20")
            .contains("idx_messages_mask_photo_video")
    );
    assert!(
        explain("SELECT msg_id FROM messages WHERE thread_id = 't-mask' AND is_recalled = 0 AND (index_mask & 12) != 0 ORDER BY ts DESC, msg_id DESC LIMIT 20")
            .contains("idx_messages_mask_file_voice")
    );
    assert!(
        explain("SELECT msg_id FROM messages WHERE thread_id = 't-mask' AND is_recalled = 0 AND (index_mask & 16) != 0 ORDER BY ts DESC, msg_id DESC LIMIT 20")
            .contains("idx_messages_mask_link")
    );
    assert!(
        explain("SELECT msg_id FROM messages WHERE thread_id = 't-mask' AND is_recalled = 0 AND (index_mask & 32) != 0 ORDER BY ts DESC, msg_id DESC LIMIT 20")
            .contains("idx_messages_mask_pinned")
    );
    assert!(
        explain("SELECT msg_id FROM messages WHERE thread_id = 't-mask' AND (index_mask & 64) != 0 ORDER BY ts ASC, msg_id ASC")
            .contains("idx_messages_mask_poll")
    );

    let (media, files) = store.list_thread_media("t-mask", 20).unwrap();
    assert_eq!(media.len(), 20);
    assert_eq!(files.len(), 2);
    assert_eq!(files[0].msg_id, "m-voice");
    assert_eq!(files[1].msg_id, "m-file-deep");

    store.set_message_pinned("t-mask", "m-link-pin", false).unwrap();
    assert_eq!(mask_of(&store, "m-link-pin"), MSG_INDEX_LINK);
    assert!(store.list_pinned_messages("t-mask", 10).unwrap().is_empty());

    store.set_message_pinned("t-mask", "m-video", true).unwrap();
    assert_eq!(mask_of(&store, "m-video"), MSG_INDEX_VIDEO | MSG_INDEX_PINNED);
    assert_eq!(store.list_pinned_messages("t-mask", 10).unwrap().len(), 1);

    store.mark_recalled("t-mask", "m-video").unwrap();
    assert_eq!(mask_of(&store, "m-video"), 0);
    assert!(store.list_pinned_messages("t-mask", 10).unwrap().is_empty());

    store
        .conn
        .execute_batch(
            "UPDATE messages SET index_mask = 0;
             DELETE FROM store_meta WHERE k = 'backfilled_index_mask_v1';",
        )
        .unwrap();
    drop(store);

    let reopened = MessageStore::open(&db_path).unwrap();
    assert_eq!(mask_of(&reopened, "m-file-deep"), MSG_INDEX_FILE);
    assert_eq!(mask_of(&reopened, "m-voice"), MSG_INDEX_VOICE);
    assert_eq!(mask_of(&reopened, "m-video"), 0);
    assert_eq!(mask_of(&reopened, "m-link-pin"), MSG_INDEX_LINK);
    assert_eq!(mask_of(&reopened, "poll-999"), MSG_INDEX_POLL);
    assert_eq!(reopened.list_thread_links("t-mask", 10).unwrap().len(), 1);
    let (_, files_after) = reopened.list_thread_media("t-mask", 10).unwrap();
    assert_eq!(files_after.len(), 2);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn wal_reader_pool_reads_concurrently_and_async_fts_warmup_preserves_live_writes() {
    let dir = std::env::temp_dir().join(format!(
        "litechat-store-wal-fts-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("wal_fts.db");
    let t_base = 1_700_700_000_000i64;

    {
        let mut store = MessageStore::open(&db_path).unwrap();
        store
            .upsert_thread(&ThreadDto {
                id: "t-wal".into(),
                title: "Nhóm WAL".into(),
                original_name: String::new(),
                alias: String::new(),
                avatar: String::new(),
                kind: ThreadKind::Group,
                last_preview: "Xin chào".into(),
                last_ts: t_base + 700_000,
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
            })
            .unwrap();
        for i in 0..620i64 {
            let text = match i {
                10 => "Báo cáo mật khẩu dự án Alpha cũ".to_string(),
                20 => "Tin nhắn sẽ bị xóa trước khi FTS warm-up xong".to_string(),
                615 => "안녕하세요 팀장님 회의 일정".to_string(),
                _ => format!("Tin nhắn thường số {i}"),
            };
            store
                .upsert_message(&MessageDto {
                    msg_id: format!("m-{i:04}"),
                    cli_msg_id: None,
                    thread_id: "t-wal".into(),
                    sender_id: "u1".into(),
                    sender_name: "An".into(),
                    text,
                    msg_type: "chat.text".into(),
                    ts: t_base + i * 1_000,
                    is_outgoing: false,
                    is_recalled: false,
                    is_pinned: i == 10,
                    quote: None,
                    reactions: Vec::new(),
                    attachment_url: None,
                    attachment_name: None,
                    ..Default::default()
                })
                .unwrap();
        }
    }

    let mut store = MessageStore::open_deferred_fts(&db_path).unwrap();
    assert_eq!(store.fts_warmup_status(), FtsWarmupStatus::Ready);
    let reader = store.create_reader().unwrap();
    assert_eq!(reader.fts_warmup_status(), FtsWarmupStatus::Ready);

    let fb_vi = reader.search_messages("du an alpha", 10).unwrap();
    assert_eq!(fb_vi.len(), 1);
    assert_eq!(fb_vi[0].msg_id, "m-0010");
    let fb_ko = reader.search_messages("ㅎㅇ", 10).unwrap();
    assert!(fb_ko.iter().any(|m| m.msg_id == "m-0615"));

    store
        .upsert_message(&MessageDto {
            msg_id: "m-live-new".into(),
            cli_msg_id: None,
            thread_id: "t-wal".into(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: "Ghi chú nóng trong lúc khởi động".into(),
            msg_type: "chat.text".into(),
            ts: t_base + 900_000,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        })
        .unwrap();
    assert!(store.delete_message("t-wal", "m-0020").unwrap());

    {
        let tx = store.conn.transaction_with_behavior(TransactionBehavior::Immediate).unwrap();
        let threads = reader.list_threads(FolderFilter::All).unwrap();
        assert_eq!(threads.len(), 1);
        let page = reader.load_messages_before("t-wal", None, None, 20).unwrap();
        assert_eq!(page.len(), 20);
        let pins = reader.list_pinned_messages("t-wal", 10).unwrap();
        assert_eq!(pins.len(), 1);
        assert_eq!(pins[0].msg_id, "m-0010");
        tx.rollback().unwrap();
    }

    assert!(!store.spawn_background_fts_warmup());
    assert_eq!(store.fts_warmup_status(), FtsWarmupStatus::Ready);
    assert_eq!(reader.fts_warmup_status(), FtsWarmupStatus::Ready);

    let hit_old = reader.search_messages("du an alpha", 10).unwrap();
    assert_eq!(hit_old.len(), 1);
    assert_eq!(hit_old[0].msg_id, "m-0010");

    let hit_live = reader.search_messages("ghi chu nong", 10).unwrap();
    assert_eq!(hit_live.len(), 1);
    assert_eq!(hit_live[0].msg_id, "m-live-new");

    let hit_deleted = reader.search_messages("se bi xoa truoc", 10).unwrap();
    assert!(hit_deleted.is_empty());

    drop(reader);
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn contact_card_upsert_preserves_rich_metadata_across_sparse_ws_echoes() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-card-merge-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("card_merge.db");
    let mut store = MessageStore::open(&db_path).unwrap();
    let thread = ThreadDto {
        id: "u-phong".into(),
        title: "Phong".into(),
        avatar: String::new(),
        kind: ThreadKind::Direct,
        last_preview: String::new(),
        last_ts: 1_700_000_000_000,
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
            original_name: String::new(),
            alias: String::new(),
        birthday_sdob: String::new(),
    };
    store.upsert_thread(&thread).unwrap();

    let rich_card = MessageDto {
        msg_id: "8544827769418".into(),
        cli_msg_id: Some("1700000001".into()),
        thread_id: "u-phong".into(),
        sender_id: "me".into(),
        sender_name: "Bạn".into(),
        text: "Danh thiếp: Tinh Thần Thép".into(),
        msg_type: "chat.card".into(),
        ts: 1_700_000_001_000,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(
            r#"teza-card:{"userId":"842918273645123456","displayName":"Tinh Thần Thép","avatar":"https://s120.avatar.talk.zdn.vn/d/6/8/c/16/120/e211c8cd2dde36db9f6e2dca4388f448.jpg","phone":"0909888777","qrCodeUrl":"https://f48-zpg-r.zdn.vn/1/qr.jpg"}"#
                .into(),
        ),
        ..Default::default()
    };
    store.upsert_message(&rich_card).unwrap();

    let sparse_card_echo = MessageDto {
        text: "Danh thiếp: Tinh Thần Thép".into(),
        msg_type: "chat.card".into(),
        attachment_url: None,
        attachment_name: Some(
            r#"teza-card:{"userId":"","displayName":"Tinh Thần Thép","avatar":"https://s120.avatar.talk.zdn.vn/d/6/8/c/16/120/e211c8cd2dde36db9f6e2dca4388f448.jpg","phone":"","qrCodeUrl":""}"#
                .into(),
        ),
        ..rich_card.clone()
    };
    store.upsert_message(&sparse_card_echo).unwrap();

    let legacy_echo = MessageDto {
        text: "Tinh Thần Thép\nhttps://zaloapp.com".into(),
        msg_type: "chat.recommended".into(),
        attachment_url: Some(
            "https://s120.avatar.talk.zdn.vn/d/6/8/c/16/120/e211c8cd2dde36db9f6e2dca4388f448.jpg"
                .into(),
        ),
        attachment_name: Some("Tinh Thần Thép".into()),
        ..rich_card.clone()
    };
    store.upsert_message(&legacy_echo).unwrap();

    let saved = store
        .get_message_by_ids("u-phong", "8544827769418", None)
        .unwrap()
        .expect("contact card row should exist");
    assert_eq!(saved.msg_type, "chat.card");
    assert_eq!(saved.attachment_url, None);
    assert_eq!(saved.text, "Danh thiếp: Tinh Thần Thép");
    let meta_raw = saved
        .attachment_name
        .as_deref()
        .and_then(|s| s.strip_prefix("teza-card:"))
        .expect("must keep teza-card JSON");
    let meta: serde_json::Value = serde_json::from_str(meta_raw).unwrap();
    assert_eq!(meta["userId"], "842918273645123456");
    assert_eq!(meta["displayName"], "Tinh Thần Thép");
    assert_eq!(meta["phone"], "0909888777");
    assert_eq!(meta["qrCodeUrl"], "https://f48-zpg-r.zdn.vn/1/qr.jpg");
    assert_eq!(
        meta["avatar"],
        "https://s120.avatar.talk.zdn.vn/d/6/8/c/16/120/e211c8cd2dde36db9f6e2dca4388f448.jpg"
    );

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn hidden_threads_pin_and_priority_persist_and_exclude_search_leaks() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-hidden-pin-priority-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("hidden_pin.db");
    let mut store = MessageStore::open(&db_path).expect("open store");

    let make_thread = |id: &str, title: &str| ThreadDto {
        id: id.into(),
        title: title.into(),
        avatar: String::new(),
        kind: ThreadKind::Direct,
        last_preview: String::new(),
        last_ts: 1_700_000_000_000,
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
        original_name: String::new(),
        alias: String::new(),
        birthday_sdob: String::new(),
    };

    store.upsert_thread(&make_thread("t-pri", "Lan Anh")).unwrap();
    store.upsert_thread(&make_thread("t-low", "Thông báo nhóm")).unwrap();
    store.upsert_thread(&make_thread("t-secret", "Bí mật")).unwrap();

    let pri_initial = store.list_threads(FolderFilter::Priority).unwrap();
    assert_eq!(pri_initial.len(), 3);
    assert!(store.list_threads(FolderFilter::LowPriority).unwrap().is_empty());

    store.set_thread_low_priority("t-low", true).unwrap();
    store.upsert_thread(&make_thread("t-low", "Thông báo nhóm")).unwrap();
    assert!(store.get_thread_row("t-low").unwrap().unwrap().is_low_priority);
    let pri_after = store.list_threads(FolderFilter::Priority).unwrap();
    assert_eq!(pri_after.len(), 2);
    assert_eq!(store.list_threads(FolderFilter::LowPriority).unwrap().len(), 1);

    assert!(!store.has_hidden_pin().unwrap());
    assert!(store.set_hidden_pin("123").is_err());
    assert!(store.set_hidden_pin("12ab").is_err());
    assert!(store.set_hidden_pin("12345").is_err());
    store.set_hidden_pin("2580").unwrap();
    assert!(store.has_hidden_pin().unwrap());
    assert!(store.verify_hidden_pin("2580").unwrap());
    assert!(!store.verify_hidden_pin("0000").unwrap());
    assert!(!store.change_hidden_pin("9999", "1357").unwrap());
    assert!(store.change_hidden_pin("2580", "1357").unwrap());
    assert!(!store.verify_hidden_pin("2580").unwrap());
    assert!(store.verify_hidden_pin("1357").unwrap());

    store.set_thread_hidden("t-secret", true).unwrap();
    store.upsert_thread(&make_thread("t-secret", "Bí mật")).unwrap();
    assert!(store.get_thread_row("t-secret").unwrap().unwrap().is_hidden);
    assert_eq!(store.list_threads(FolderFilter::Priority).unwrap().len(), 1);

    let secret_msg = MessageDto {
        msg_id: "m-sec-1".into(),
        thread_id: "t-secret".into(),
        sender_id: "u-sec".into(),
        sender_name: "Bí mật".into(),
        text: "mật khẩu ngân hàng zxy9911".into(),
        msg_type: "chat.text".into(),
        ts: 1_700_000_100_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: vec![],
        attachment_url: None,
        attachment_name: None,
        cli_msg_id: None,
        ..Default::default()
    };
    let normal_msg = MessageDto {
        msg_id: "m-pri-1".into(),
        thread_id: "t-pri".into(),
        sender_id: "u-pri".into(),
        sender_name: "Lan Anh".into(),
        text: "báo cáo tuần zxy9911".into(),
        msg_type: "chat.text".into(),
        ts: 1_700_000_101_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: vec![],
        attachment_url: None,
        attachment_name: None,
        cli_msg_id: None,
        ..Default::default()
    };
    store.upsert_message(&secret_msg).unwrap();
    store.upsert_message(&normal_msg).unwrap();

    let hits = store.search_messages("zxy9911", 20).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].msg_id, "m-pri-1");

    drop(store);
    let deferred = MessageStore::open_deferred_fts(&db_path).expect("reopen deferred");
    let hits_fallback = deferred.search_messages("zxy9911", 20).unwrap();
    assert_eq!(hits_fallback.len(), 1);
    assert_eq!(hits_fallback[0].msg_id, "m-pri-1");

    let unhidden = deferred.reset_hidden_pin_and_unhide_all().unwrap();
    assert_eq!(unhidden, vec!["t-secret".to_string()]);
    assert!(!deferred.has_hidden_pin().unwrap());
    assert!(!deferred.get_thread_row("t-secret").unwrap().unwrap().is_hidden);
    let hits_after = deferred.search_messages("zxy9911", 20).unwrap();
    assert_eq!(hits_after.len(), 2);

    drop(deferred);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn schema_version_fast_path_reopen_skips_full_migration_and_verifies_key_check() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-schema-fast-path-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("fast_path.db");

    {
        let store = MessageStore::open_deferred_fts(&db_path).expect("open fresh store");
        let schema_ver: Option<String> = store
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'schema_version' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()
            .unwrap();
        assert_eq!(schema_ver.as_deref(), Some("5"));
    }

    {
        let reopened = MessageStore::open_deferred_fts(&db_path).expect("fast-path reopen");
        assert_eq!(reopened.fts_warmup_status(), FtsWarmupStatus::Ready);
        assert!(!reopened.spawn_background_fts_warmup_delayed(std::time::Duration::from_millis(20)));
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn schema_v4_repairs_inflated_unread_batch_upserts_poll_dedupe_and_cursor_pagination() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-v4-perf-repair-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("v4_perf.db");
    let t0 = 1_700_800_000_000i64;

    let make_thread = |id: &str, title: &str, unread: u32, last_ts: i64, read_ts: i64| ThreadDto {
        id: id.into(),
        title: title.into(),
        avatar: String::new(),
        kind: ThreadKind::Group,
        last_preview: "Hi".into(),
        last_ts,
        unread_count: unread,
        is_pinned: false,
        is_muted: false,
        last_read_in_ts: read_ts,
        peer_read_ts: 0,
        muted_until_ts: 0,
        is_archived: false,
        is_hidden: false,
        is_low_priority: false,
        ttl_ms: 0,
        original_name: String::new(),
        alias: String::new(),
        birthday_sdob: String::new(),
    };

    let make_msg = |tid: &str, mid: &str, ts: i64, is_outgoing: bool, text: &str| MessageDto {
        msg_id: mid.into(),
        cli_msg_id: None,
        thread_id: tid.into(),
        sender_id: if is_outgoing { "me" } else { "peer" }.into(),
        sender_name: if is_outgoing { "Bạn" } else { "Peer" }.into(),
        text: text.into(),
        msg_type: "chat.text".into(),
        ts,
        is_outgoing,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    };

    {
        let mut store = MessageStore::open(&db_path).expect("open v4 store");
        let t_inflated = make_thread("g-inflated", "Nhóm bị lặp", 2392, t0 + 3_000, 0);
        let t_already_read = make_thread("g-read", "Nhóm đã đọc", 35, t0 + 2_000, t0 + 2_000);
        let t_manual_one = make_thread("g-manual", "Đánh dấu chưa đọc", 1, t0 + 1_000, t0 + 1_000);
        let t_stale_cache = make_thread("g-stale", "Nhóm chưa sync mới", 4, t0 + 50_000, t0 + 1_000);
        store
            .upsert_threads_synced_batch(&[
                (&t_inflated, false, false),
                (&t_already_read, false, false),
                (&t_manual_one, false, false),
                (&t_stale_cache, false, false),
            ])
            .unwrap();

        let batch_msgs = vec![
            make_msg("g-inflated", "m1", t0 + 1_000, false, "Một"),
            make_msg("g-inflated", "m2", t0 + 2_000, true, "Đã trả lời"),
            make_msg("g-inflated", "m3", t0 + 3_000, false, "Sau trả lời A"),
            make_msg("g-inflated", "m4", t0 + 3_000, false, "Sau trả lời B"),
            make_msg("g-read", "r1", t0 + 1_000, false, "Cũ 1"),
            make_msg("g-read", "r2", t0 + 2_000, false, "Cũ 2"),
            make_msg("g-manual", "x1", t0 + 1_000, true, "Outgoing"),
            make_msg("g-stale", "s1", t0 + 1_000, false, "Tin cũ đã cache"),
        ];
        store.upsert_messages_batch(&batch_msgs).unwrap();

        let page1 = store
            .load_messages_before("g-inflated", None, None, 1)
            .unwrap();
        assert_eq!(page1.len(), 1);
        assert_eq!(page1[0].msg_id, "m4");
        let page2 = store
            .load_messages_before("g-inflated", Some(page1[0].ts), Some(&page1[0].msg_id), 2)
            .unwrap();
        let ids2: Vec<&str> = page2.iter().map(|m| m.msg_id.as_str()).collect();
        assert_eq!(ids2, vec!["m2", "m3"]);

        store
            .update_thread_preview_with_unread(
                "g-inflated",
                "Bạn: tin cũ hơn",
                t0 + 500,
                false,
                true,
            )
            .unwrap();
        let after_old = store.get_thread_row("g-inflated").unwrap().unwrap();
        assert_eq!(after_old.last_preview, "Hi");
        assert_eq!(after_old.unread_count, 2392);

        let mut p1 = make_msg("g-inflated", "pm-1", t0 + 4_000, false, "Bình chọn 1");
        p1.msg_type = "chat.poll".into();
        p1.attachment_name = Some("teza-poll:{\"poll_id\":101,\"question\":\"Q1\",\"options\":[]}".into());
        let mut p2 = make_msg("g-inflated", "pm-2", t0 + 5_000, false, "Bình chọn 2");
        p2.msg_type = "chat.poll".into();
        p2.attachment_name = Some("teza-poll:{\"poll_id\":202,\"question\":\"Q2\",\"options\":[]}".into());
        store.upsert_messages_batch(&[p1, p2]).unwrap();
        assert!(!store.has_duplicate_poll_messages("g-inflated").unwrap());

        let mut p2_dup = make_msg("g-inflated", "poll-202", t0 + 5_100, false, "Bình chọn 2 dup");
        p2_dup.msg_type = "chat.poll".into();
        p2_dup.attachment_name = Some("teza-poll:{\"poll_id\":202,\"question\":\"Q2\",\"options\":[]}".into());
        store.upsert_message(&p2_dup).unwrap();
        assert!(store.has_duplicate_poll_messages("g-inflated").unwrap());

        store
            .conn
            .execute(
                "DELETE FROM store_meta WHERE k IN ('schema_version', 'repaired_inflated_unread_v1')",
                [],
            )
            .unwrap();
    }

    {
        let reopened = MessageStore::open_deferred_fts(&db_path).expect("reopen triggering v4 repair");
        assert_eq!(
            reopened.get_thread_row("g-inflated").unwrap().unwrap().unread_count,
            5
        );
        assert_eq!(
            reopened.get_thread_row("g-read").unwrap().unwrap().unread_count,
            0
        );
        assert_eq!(
            reopened.get_thread_row("g-manual").unwrap().unwrap().unread_count,
            1
        );
        assert_eq!(
            reopened.get_thread_row("g-stale").unwrap().unwrap().unread_count,
            4
        );
        let reader = reopened.create_reader().unwrap();
        assert_eq!(
            reader.get_thread_title("g-stale").unwrap().as_deref(),
            Some("Nhóm chưa sync mới")
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn list_threads_window_and_reader_bootstrap_queries_paginate_accurately() {
    let dir = std::env::temp_dir().join(format!(
        "teza_bootstrap_window_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::create_dir_all(&dir);
    let db = dir.join("history.db");

    {
        let store = MessageStore::open(&db).unwrap();
        for i in 1..=5 {
            store
                .upsert_thread(&ThreadDto {
                    id: format!("t{i}"),
                    title: format!("Thread {i}"),
                    avatar: String::new(),
                    kind: ThreadKind::Direct,
                    last_preview: format!("Preview {i}"),
                    last_ts: 1_760_000_000_000 + (i as i64) * 1000,
                    unread_count: 0,
                    is_pinned: i == 2,
                    is_muted: false,
                    last_read_in_ts: 0,
                    peer_read_ts: 0,
                    muted_until_ts: 0,
                    is_archived: false,
                    is_hidden: false,
                    is_low_priority: false,
                    ttl_ms: 0,
                    original_name: String::new(),
                    alias: String::new(),
                    birthday_sdob: String::new(),
                })
                .unwrap();
        }
        store
            .save_chat_folder(&ChatFolderDto {
                id: "f1".into(),
                name: "Work".into(),
                icon: "briefcase".into(),
                color: String::new(),
                include_kinds: vec![],
                thread_ids: vec!["t2".into()],
                excluded_thread_ids: vec![],
                exclude_muted: false,
                only_unread: false,
                position: 1,
                remote_label_id: None,
            })
            .unwrap();
        store.set_hidden_pin("1234").unwrap();

        let reader = store.create_reader().unwrap();
        let (page1, more1) = reader.list_threads_window(FolderFilter::All, 2, 0).unwrap();
        assert!(more1);
        assert_eq!(
            page1.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec!["t2", "t5"]
        );
        let (page2, more2) = reader.list_threads_window(FolderFilter::All, 2, 2).unwrap();
        assert!(more2);
        assert_eq!(
            page2.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec!["t4", "t3"]
        );
        let (page3, more3) = reader.list_threads_window(FolderFilter::All, 2, 4).unwrap();
        assert!(!more3);
        assert_eq!(
            page3.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec!["t1"]
        );
        assert_eq!(reader.list_chat_folders().unwrap().len(), 1);
        assert!(reader.has_hidden_pin().unwrap());
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn migrates_legacy_v4_row_encrypted_db_to_split_page_encrypted_v5_preserving_backup_and_all_data() {
    let dir = std::env::temp_dir().join(format!(
        "teza_v4_to_v5_mig_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::create_dir_all(&dir);
    let legacy_db = dir.join("123456_history.db");
    let key_path = DbCipher::key_path_for_db(&legacy_db);

    let raw_key = [0x42u8; 32];
    let sealed_good = dpapi::protect_secret(&B64.encode(raw_key)).unwrap();
    data_dir::write_private_atomic(&key_path, sealed_good.as_bytes()).unwrap();
    let v4_cipher = DbCipher::from_raw_key_legacy_v4(&raw_key);

    let key_check_enc = v4_cipher.encrypt_row_v4(b"meta:v1", KEY_CHECK_VALUE).unwrap();
    assert!(key_check_enc.starts_with(ENC_PREFIX));

    let pin_hash_plain = {
        let tmp_pin_db = dir.join("pin_helper.db");
        let helper = MessageStore::open(&tmp_pin_db).unwrap();
        helper.set_hidden_pin("2580").unwrap();
        let h: String = helper
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'hidden_chat_pin_v1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        drop(helper);
        h
    };
    let pin_hash_enc = v4_cipher
        .encrypt_row_v4(b"meta:hidden_chat_pin_v1", &pin_hash_plain)
        .unwrap();

    let api_raw_token = generate_api_token().unwrap();
    let api_token_hash = hash_api_token(&api_raw_token);
    let tr_mac = v4_cipher.keyed_translation_mac("m-vi-1", "Hello legacy world");

    {
        let conn = Connection::open(&legacy_db).unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE store_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
            CREATE TABLE threads (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                title_norm TEXT NOT NULL DEFAULT '',
                avatar TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL DEFAULT 'direct',
                last_preview TEXT NOT NULL DEFAULT '',
                last_ts INTEGER NOT NULL DEFAULT 0,
                unread_count INTEGER NOT NULL DEFAULT 0,
                is_pinned INTEGER NOT NULL DEFAULT 0,
                is_muted INTEGER NOT NULL DEFAULT 0,
                last_read_in_ts INTEGER NOT NULL DEFAULT 0,
                peer_read_ts INTEGER NOT NULL DEFAULT 0,
                muted_until_ts INTEGER NOT NULL DEFAULT 0,
                is_archived INTEGER NOT NULL DEFAULT 0,
                is_hidden INTEGER NOT NULL DEFAULT 0,
                is_low_priority INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE chat_folders (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                icon TEXT NOT NULL DEFAULT 'folder',
                config_json TEXT NOT NULL,
                position INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE messages (
                msg_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                sender_id TEXT NOT NULL,
                sender_name TEXT NOT NULL,
                text TEXT NOT NULL,
                text_norm TEXT NOT NULL DEFAULT '',
                msg_type TEXT NOT NULL DEFAULT 'chat.text',
                ts INTEGER NOT NULL,
                is_outgoing INTEGER NOT NULL DEFAULT 0,
                is_recalled INTEGER NOT NULL DEFAULT 0,
                is_pinned INTEGER NOT NULL DEFAULT 0,
                quote_json TEXT,
                reactions_json TEXT NOT NULL DEFAULT '[]',
                attachment_url TEXT,
                attachment_name TEXT,
                cli_msg_id TEXT NOT NULL DEFAULT '',
                reaction_actors_json TEXT NOT NULL DEFAULT '',
                updated_ts INTEGER NOT NULL DEFAULT 0,
                index_mask INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (thread_id, msg_id)
            );
            CREATE TABLE message_translations (
                msg_id TEXT NOT NULL,
                target_lang TEXT NOT NULL,
                text_hash TEXT NOT NULL,
                provider TEXT NOT NULL,
                translated_text TEXT NOT NULL,
                detected_source_lang TEXT,
                skipped INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (msg_id, target_lang)
            );
            CREATE TABLE media_objects (
                sha256 TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                mime TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                thumb_sha256 TEXT,
                width INTEGER,
                height INTEGER,
                duration_ms INTEGER,
                local_state INTEGER NOT NULL DEFAULT 0,
                local_rel_path TEXT,
                is_encrypted INTEGER NOT NULL DEFAULT 1,
                pin_count INTEGER NOT NULL DEFAULT 0,
                created_ts INTEGER NOT NULL,
                last_accessed_ts INTEGER NOT NULL,
                cloud_provider TEXT,
                cloud_file_id TEXT,
                cloud_encrypted INTEGER NOT NULL DEFAULT 1,
                cloud_key_ver INTEGER NOT NULL DEFAULT 1,
                cloud_synced_ts INTEGER
            );
            CREATE TABLE message_media (
                thread_id TEXT NOT NULL,
                msg_id TEXT NOT NULL,
                variant TEXT NOT NULL DEFAULT 'primary',
                url_hash TEXT NOT NULL,
                sha256 TEXT,
                original_name TEXT,
                saved_user_path TEXT,
                cdn_status INTEGER NOT NULL DEFAULT 0,
                updated_ts INTEGER NOT NULL,
                PRIMARY KEY (thread_id, msg_id, variant)
            );
            CREATE TABLE scheduled_messages (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                thread_title TEXT NOT NULL,
                thread_kind TEXT NOT NULL DEFAULT 'direct',
                text TEXT NOT NULL,
                attachment_path TEXT NOT NULL DEFAULT '',
                send_at_ts INTEGER NOT NULL,
                next_attempt_ts INTEGER,
                bypass_misfire INTEGER NOT NULL DEFAULT 0,
                anchor_day INTEGER,
                recurrence TEXT NOT NULL DEFAULT 'once',
                misfire_policy TEXT NOT NULL DEFAULT 'send_on_resume',
                misfire_grace_secs INTEGER NOT NULL DEFAULT 600,
                status TEXT NOT NULL DEFAULT 'pending',
                retry_count INTEGER NOT NULL DEFAULT 0,
                last_error TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                sent_at_ts INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE ai_sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_ts INTEGER NOT NULL,
                updated_ts INTEGER NOT NULL
            );
            CREATE TABLE ai_messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL DEFAULT 'default',
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                model TEXT NOT NULL DEFAULT '',
                backend TEXT NOT NULL DEFAULT '',
                ts INTEGER NOT NULL
            );
            CREATE TABLE api_clients (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                token_prefix TEXT NOT NULL,
                scopes TEXT NOT NULL,
                allowed_thread_ids_json TEXT NOT NULL DEFAULT '[]',
                rate_limit_per_min INTEGER NOT NULL DEFAULT 60,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL,
                last_used_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE api_audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                client_id TEXT NOT NULL,
                client_name TEXT NOT NULL,
                method TEXT NOT NULL,
                path TEXT NOT NULL,
                target_thread_id TEXT NOT NULL DEFAULT '',
                status_code INTEGER NOT NULL,
                outcome TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL
            );
            CREATE TABLE api_idempotency (
                client_id TEXT NOT NULL,
                idem_key TEXT NOT NULL,
                status_code INTEGER NOT NULL,
                response_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (client_id, idem_key)
            );
            "#,
        )
        .unwrap();

        conn.execute(
            "INSERT INTO store_meta (k, v) VALUES ('key_check', ?1), ('schema_version', '4'), ('hidden_chat_pin_v1', ?2)",
            params![key_check_enc, pin_hash_enc],
        )
        .unwrap();

        let t_aad = thread_aad("t-minh");
        conn.execute(
            "INSERT INTO threads (id, title, avatar, kind, last_preview, last_ts, unread_count, is_pinned)
             VALUES ('t-minh', ?1, ?2, 'direct', ?3, 1760000100000, 2, 1)",
            params![
                v4_cipher.encrypt_row_v4(&t_aad, "Minh DV").unwrap(),
                v4_cipher.encrypt_row_v4(&t_aad, "https://ava.zdn.vn/minh.jpg").unwrap(),
                v4_cipher.encrypt_row_v4(&t_aad, "Xem link OpenRouter nhé").unwrap(),
            ],
        )
        .unwrap();

        let f_aad = folder_aad("f-work");
        let folder_dto = ChatFolderDto {
            id: "f-work".into(),
            name: "Công việc mật".into(),
            icon: "briefcase".into(),
            color: String::new(),
            include_kinds: vec![],
            thread_ids: vec!["t-minh".into()],
            excluded_thread_ids: vec![],
            exclude_muted: false,
            only_unread: false,
            position: 1,
            remote_label_id: None,
        };
        conn.execute(
            "INSERT INTO chat_folders (id, name, icon, config_json, position)
             VALUES ('f-work', ?1, 'briefcase', ?2, 1)",
            params![
                v4_cipher.encrypt_row_v4(&f_aad, &folder_dto.name).unwrap(),
                v4_cipher
                    .encrypt_row_v4(&f_aad, &serde_json::to_string(&folder_dto).unwrap())
                    .unwrap(),
            ],
        )
        .unwrap();

        let m1_aad = msg_aad("t-minh", "m-vi-1");
        conn.execute(
            "INSERT INTO messages (msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, reactions_json)
             VALUES ('m-vi-1', 't-minh', ?1, ?2, ?3, 'chat.text', 1760000050000, 0, ?4)",
            params![
                v4_cipher.encrypt_row_v4(&m1_aad, "u-minh").unwrap(),
                v4_cipher.encrypt_row_v4(&m1_aad, "Minh DV").unwrap(),
                v4_cipher
                    .encrypt_row_v4(&m1_aad, "Báo cáo doanh số bí mật 안녕하세요")
                    .unwrap(),
                v4_cipher.encrypt_row_v4(&m1_aad, "[]").unwrap(),
            ],
        )
        .unwrap();

        let m2_aad = msg_aad("t-minh", "m-link-1");
        conn.execute(
            "INSERT INTO messages (msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, reactions_json, attachment_url, attachment_name, index_mask)
             VALUES ('m-link-1', 't-minh', ?1, ?2, ?3, 'chat.recommended', 1760000100000, 1, ?4, ?5, ?6, ?7)",
            params![
                v4_cipher.encrypt_row_v4(&m2_aad, "me").unwrap(),
                v4_cipher.encrypt_row_v4(&m2_aad, "Bạn").unwrap(),
                v4_cipher.encrypt_row_v4(&m2_aad, "OpenRouter").unwrap(),
                v4_cipher.encrypt_row_v4(&m2_aad, "[]").unwrap(),
                v4_cipher
                    .encrypt_row_v4(&m2_aad, "https://f52-zpg-r.zdn.vn/thumb_openrouter.jpg")
                    .unwrap(),
                v4_cipher
                    .encrypt_row_v4(&m2_aad, "https://openrouter.ai/workspaces/default/activity")
                    .unwrap(),
                MSG_INDEX_PHOTO,
            ],
        )
        .unwrap();

        let tr_aad = translation_aad("m-vi-1", "EN");
        conn.execute(
            "INSERT INTO message_translations (msg_id, target_lang, text_hash, provider, translated_text, detected_source_lang, skipped, updated_at)
             VALUES ('m-vi-1', 'EN', ?1, 'deepl', ?2, 'VI', 0, 1760000105000)",
            params![
                tr_mac,
                v4_cipher.encrypt_row_v4(&tr_aad, "Secret revenue report").unwrap(),
            ],
        )
        .unwrap();

        let sha = "c".repeat(64);
        conn.execute(
            "INSERT INTO media_objects (sha256, kind, mime, size_bytes, local_state, local_rel_path, is_encrypted, created_ts, last_accessed_ts)
             VALUES (?1, 'image', 'image/png', 1024, 1, 'blobs/cc/cc/test.enc', 1, 1760000100000, 1760000100000)",
            params![sha],
        )
        .unwrap();
        let mm_aad = message_media_aad("t-minh", "m-vi-1", "primary");
        conn.execute(
            "INSERT INTO message_media (thread_id, msg_id, variant, url_hash, sha256, original_name, saved_user_path, cdn_status, updated_ts)
             VALUES ('t-minh', 'm-vi-1', 'primary', 'uh-v4', ?1, ?2, ?3, 1, 1760000100000)",
            params![
                sha,
                v4_cipher.encrypt_row_v4(&mm_aad, "TaiLieuMat.png").unwrap(),
                v4_cipher.encrypt_row_v4(&mm_aad, r"J:\Downloads\TaiLieuMat.png").unwrap(),
            ],
        )
        .unwrap();

        let sc_aad = sched_aad("sched-v4-1");
        conn.execute(
            "INSERT INTO scheduled_messages (id, thread_id, thread_title, thread_kind, text, attachment_path, send_at_ts, recurrence, misfire_policy, misfire_grace_secs, status, retry_count, last_error, created_at, updated_at, sent_at_ts)
             VALUES ('sched-v4-1', 't-minh', ?1, 'direct', ?2, ?3, 1760009000000, 'once', 'ask', 600, 'pending', 0, ?4, 1760000100000, 1760000100000, 0)",
            params![
                v4_cipher.encrypt_row_v4(&sc_aad, "Minh DV").unwrap(),
                v4_cipher.encrypt_row_v4(&sc_aad, "Nhắc họp quý mật").unwrap(),
                v4_cipher.encrypt_row_v4(&sc_aad, "").unwrap(),
                v4_cipher.encrypt_row_v4(&sc_aad, "").unwrap(),
            ],
        )
        .unwrap();

        let ais_aad = ai_session_aad("ai-s-1");
        conn.execute(
            "INSERT INTO ai_sessions (id, title, created_ts, updated_ts) VALUES ('ai-s-1', ?1, 1760000000000, 1760000100000)",
            params![v4_cipher.encrypt_row_v4(&ais_aad, "Phân tích nội bộ").unwrap()],
        )
        .unwrap();
        let aim_aad = ai_msg_aad("ai-m-1");
        conn.execute(
            "INSERT INTO ai_messages (id, session_id, role, content, model, backend, ts)
             VALUES ('ai-m-1', 'ai-s-1', 'user', ?1, 'gemini', 'google', 1760000100000)",
            params![v4_cipher.encrypt_row_v4(&aim_aad, "Tóm tắt ngân sách mật").unwrap()],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO api_clients (id, name, token_hash, token_prefix, scopes, allowed_thread_ids_json, rate_limit_per_min, enabled, created_at, last_used_at)
             VALUES ('cli-v4', 'n8n', ?1, 'teza_1234', 'send', '[\"t-minh\"]', 30, 1, 1760000000000, 0)",
            params![api_token_hash],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO api_audit_logs (id, client_id, client_name, method, path, target_thread_id, status_code, outcome, detail, created_at)
             VALUES (1, 'cli-v4', 'n8n', 'POST', '/v1/messages/send', 't-minh', 200, 'ok', ?1, 1760000100000)",
            params![v4_cipher.encrypt_row_v4(&api_audit_aad(1), "Chi tiết audit mật").unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO api_idempotency (client_id, idem_key, status_code, response_json, created_at)
             VALUES ('cli-v4', 'idem-v4', 200, ?1, 1760000100000)",
            params![
                v4_cipher
                    .encrypt_row_v4(&api_idem_aad("cli-v4", "idem-v4"), r#"{"ok":true,"v4":"migrated"}"#)
                    .unwrap()
            ],
        )
        .unwrap();
    }

    let wrong_sealed = dpapi::protect_secret(&B64.encode([0x99u8; 32])).unwrap();
    data_dir::write_private_atomic(&key_path, wrong_sealed.as_bytes()).unwrap();
    assert!(MessageStore::open(&legacy_db).is_err());
    assert!(legacy_db.exists(), "legacy v4 DB must remain untouched on wrong key");
    let (meta_path, hist_path) = split_db_paths_for(&legacy_db);
    assert!(!meta_path.exists());
    assert!(!hist_path.exists());

    data_dir::write_private_atomic(&key_path, sealed_good.as_bytes()).unwrap();
    {
        let store = MessageStore::open_deferred_fts(&legacy_db).expect("v4 -> v5 migration must succeed");
        assert_eq!(store.fts_warmup_status(), FtsWarmupStatus::Ready);

        let threads = store.list_threads(FolderFilter::All).unwrap();
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].title, "Minh DV");
        assert_eq!(threads[0].last_preview, "Xem link OpenRouter nhé");
        assert!(threads[0].is_pinned);

        let folders = store.list_chat_folders().unwrap();
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0].name, "Công việc mật");

        assert!(store.has_hidden_pin().unwrap());
        assert!(store.verify_hidden_pin("2580").unwrap());
        assert!(!store.verify_hidden_pin("0000").unwrap());

        let vi_hits = store.search_messages("doanh so bi mat", 10).unwrap();
        assert_eq!(vi_hits.len(), 1);
        assert_eq!(vi_hits[0].msg_id, "m-vi-1");
        let ko_hits = store.search_messages("ㅇㄴㅎㅅㅇ", 10).unwrap();
        assert_eq!(ko_hits.len(), 1);
        assert_eq!(ko_hits[0].msg_id, "m-vi-1");

        let links = store.list_thread_links("t-minh", 20).unwrap();
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].msg_id, "m-link-1");
        let (photos, files) = store.list_thread_media("t-minh", 20).unwrap();
        assert!(photos.is_empty());
        assert!(files.is_empty());

        let trs = store
            .get_cached_translations(&[("m-vi-1".into(), "Hello legacy world".into())], "EN")
            .unwrap();
        assert_eq!(trs["m-vi-1"].translated_text, "Secret revenue report");

        assert_eq!(
            store.get_message_saved_path("t-minh", "m-vi-1").unwrap().as_deref(),
            Some(r"J:\Downloads\TaiLieuMat.png")
        );
        assert_eq!(
            store.find_media_original_name_by_hash("uh-v4").unwrap().as_deref(),
            Some("TaiLieuMat.png")
        );

        let sched = store.get_scheduled_message("sched-v4-1").unwrap().unwrap();
        assert_eq!(sched.text, "Nhắc họp quý mật");

        let ai_sessions = store.list_ai_sessions(10).unwrap();
        assert_eq!(ai_sessions.len(), 1);
        assert_eq!(ai_sessions[0].title, "Phân tích nội bộ");
        let ai_msgs = store.list_ai_messages("ai-s-1", 10).unwrap();
        assert_eq!(ai_msgs.len(), 1);
        assert_eq!(ai_msgs[0].content, "Tóm tắt ngân sách mật");

        assert!(store
            .verify_api_token(&api_raw_token, 1760000200000)
            .unwrap()
            .is_some());
        let audits = store.list_api_audit_logs(10).unwrap();
        assert_eq!(audits.len(), 1);
        assert_eq!(audits[0].detail, "Chi tiết audit mật");
        assert_eq!(
            store
                .get_api_idempotency("cli-v4", "idem-v4", DAY_MS, 1760000200000)
                .unwrap(),
            Some((200, r#"{"ok":true,"v4":"migrated"}"#.to_string()))
        );
    }

    assert!(!legacy_db.exists());
    assert!(dir.join("123456_history.db.v4.bak").exists());
    assert_eq!(meta_path, dir.join("123456_meta.db"));
    assert_eq!(hist_path, dir.join("123456_history_v5.db"));
    assert_split_v5_encrypted_on_disk(
        &legacy_db,
        &[
            "Minh DV",
            "Báo cáo doanh số bí mật",
            "Secret revenue report",
            "TaiLieuMat.png",
            "Nhắc họp quý mật",
            "Tóm tắt ngân sách mật",
            "Chi tiết audit mật",
            "migrated",
            "openrouter.ai",
        ],
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn insert_missing_messages_batch_recovers_offline_reminders_without_overwriting_or_resurrecting() {
    let dir = std::env::temp_dir().join(format!(
        "teza_insert_missing_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::create_dir_all(&dir);
    let db = dir.join("history.db");

    {
        let mut store = MessageStore::open(&db).unwrap();
        let existing_rich = MessageDto {
            msg_id: "m-existing".into(),
            cli_msg_id: None,
            thread_id: "t-dm".into(),
            sender_id: "peer".into(),
            sender_name: "Trang Mary".into(),
            text: "Full original message".into(),
            msg_type: "webchat".into(),
            ts: 1_796_090_000_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: true,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        };
        let to_delete = MessageDto {
            msg_id: "m-deleted".into(),
            cli_msg_id: None,
            thread_id: "t-dm".into(),
            sender_id: "peer".into(),
            sender_name: "Trang Mary".into(),
            text: "Deleted locally".into(),
            msg_type: "webchat".into(),
            ts: 1_796_091_000_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        };
        store.upsert_message(&existing_rich).unwrap();
        store.upsert_message(&to_delete).unwrap();
        assert!(store.delete_message("t-dm", "m-deleted").unwrap());

        let offline_reminder = MessageDto {
            msg_id: "8548200001030".into(),
            cli_msg_id: None,
            thread_id: "t-dm".into(),
            sender_id: "0".into(),
            sender_name: "Bạn".into(),
            text: "Nhắc hẹn: Uống nước lúc 10h30".into(),
            msg_type: "chat.reminder".into(),
            ts: 1_796_095_807_287,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some(
                r#"teza-reminder:{"reminderId":"","repeat":0,"scheduleText":"Thứ Ba, 1 tháng 12 lúc 10:30","startTime":0,"title":"Uống nước lúc 10h30"}"#
                    .into(),
            ),
            ..Default::default()
        };
        let sparser_existing = MessageDto {
            text: "Sparser preview that must NOT overwrite".into(),
            is_pinned: false,
            ..existing_rich.clone()
        };

        let inserted = store
            .insert_missing_messages_batch(&[
                sparser_existing,
                to_delete.clone(),
                offline_reminder.clone(),
            ])
            .unwrap();
        assert_eq!(inserted.len(), 1);
        assert_eq!(inserted[0].msg_id, "8548200001030");

        let loaded = store.load_messages("t-dm", None, 10).unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].msg_id, "m-existing");
        assert_eq!(loaded[0].text, "Full original message");
        assert!(loaded[0].is_pinned);
        assert_eq!(loaded[1].msg_id, "8548200001030");
        assert_eq!(loaded[1].msg_type, "chat.reminder");
        assert_eq!(store.search_messages("uong nuoc luc 10h30", 10).unwrap().len(), 1);
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn v5_page_encrypted_store_handles_literal_enc_v1_prefix_without_dos() {
    let dir = std::env::temp_dir().join(format!(
        "teza_v5_enc_prefix_dos_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db = dir.join("history.db");

    let key = [0x42u8; 32];
    let aad = msg_aad("t-dos", "m-dos");
    let v5_cipher = DbCipher::from_raw_key_page_encrypted(&key);
    let v4_cipher = DbCipher::from_raw_key_legacy_v4(&key);

    assert_eq!(
        v5_cipher.decrypt_str(&aad, "enc:v1:malicious").unwrap(),
        "enc:v1:malicious"
    );
    assert_eq!(
        v5_cipher.decrypt_or_legacy(&aad, "enc:v1:x").unwrap(),
        "enc:v1:x"
    );
    let genuine_v4_ct = v4_cipher.encrypt_row_v4(&aad, "legacy secret").unwrap();
    assert_eq!(
        v5_cipher.decrypt_str(&aad, &genuine_v4_ct).unwrap(),
        "legacy secret"
    );
    assert_eq!(
        v5_cipher.decrypt_or_legacy(&aad, &genuine_v4_ct).unwrap(),
        "legacy secret"
    );
    assert!(v4_cipher.decrypt_str(&aad, "enc:v1:malicious").is_err());
    assert!(v4_cipher.decrypt_or_legacy(&aad, "enc:v1:malicious").is_err());

    {
        let mut store = MessageStore::open(&db).unwrap();
        let thread = ThreadDto {
            id: "t-dos".into(),
            title: "enc:v1:malicious-title".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "enc:v1:malicious".into(),
            last_ts: 1_796_100_000_000,
            unread_count: 1,
            is_pinned: false,
            is_muted: false,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            last_read_in_ts: 0,
            peer_read_ts: 0,
            birthday_sdob: String::new(),
        };
        store.upsert_thread(&thread).unwrap();

        let msg = MessageDto {
            msg_id: "m-dos-1".into(),
            cli_msg_id: None,
            thread_id: "t-dos".into(),
            sender_id: "enc:v1:uid".into(),
            sender_name: "enc:v1:sender".into(),
            text: "enc:v1:malicious".into(),
            msg_type: "webchat".into(),
            ts: 1_796_100_000_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some("enc:v1:file.txt".into()),
            ..Default::default()
        };
        store.upsert_message(&msg).unwrap();

        let (threads_rw, _) = store.list_threads_window(FolderFilter::All, 50, 0).unwrap();
        assert_eq!(threads_rw.len(), 1);
        assert_eq!(threads_rw[0].title, "enc:v1:malicious-title");
        assert_eq!(threads_rw[0].last_preview, "enc:v1:malicious");

        let msgs_rw = store.load_messages_before("t-dos", None, None, 20).unwrap();
        assert_eq!(msgs_rw.len(), 1);
        assert_eq!(msgs_rw[0].text, "enc:v1:malicious");
        assert_eq!(msgs_rw[0].sender_name, "enc:v1:sender");
        assert_eq!(msgs_rw[0].attachment_name.as_deref(), Some("enc:v1:file.txt"));

        let reader = store.create_reader().unwrap();
        let (threads_ro, _) = reader.list_threads_window(FolderFilter::All, 50, 0).unwrap();
        assert_eq!(threads_ro.len(), 1);
        assert_eq!(threads_ro[0].last_preview, "enc:v1:malicious");

        let msgs_ro = reader.load_messages_before("t-dos", None, None, 20).unwrap();
        assert_eq!(msgs_ro.len(), 1);
        assert_eq!(msgs_ro[0].text, "enc:v1:malicious");
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn insert_missing_messages_batch_respects_gdrive_deleted_threads_tombstone() {
    let dir = std::env::temp_dir().join(format!(
        "teza_insert_missing_del_thread_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db = dir.join("history.db");

    {
        let mut store = MessageStore::open(&db).unwrap();
        let initial_ts = 1_796_200_000_000i64;
        let thread = ThreadDto {
            id: "t-del".into(),
            title: "Deleted Thread".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Old message".into(),
            last_ts: initial_ts,
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            last_read_in_ts: 0,
            peer_read_ts: 0,
            birthday_sdob: String::new(),
        };
        store.upsert_thread(&thread).unwrap();
        store
            .upsert_message(&MessageDto {
                msg_id: "m-old".into(),
                cli_msg_id: None,
                thread_id: "t-del".into(),
                sender_id: "peer".into(),
                sender_name: "Peer".into(),
                text: "Old message".into(),
                msg_type: "webchat".into(),
                ts: initial_ts,
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: Vec::new(),
                attachment_url: None,
                attachment_name: None,
                ..Default::default()
            })
            .unwrap();

        store.delete_thread("t-del").unwrap();

        let stale_equal = MessageDto {
            msg_id: "m-stale-eq".into(),
            cli_msg_id: None,
            thread_id: "t-del".into(),
            sender_id: "peer".into(),
            sender_name: "Peer".into(),
            text: "Must stay tombstoned".into(),
            msg_type: "webchat".into(),
            ts: initial_ts,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        };
        let stale_secs = MessageDto {
            msg_id: "m-stale-sec".into(),
            ts: initial_ts / 1000 - 5,
            ..stale_equal.clone()
        };
        let newer_msg = MessageDto {
            msg_id: " m-newer ".into(),
            thread_id: " t-del ".into(),
            text: "Brand new post-delete message".into(),
            ts: initial_ts + 5_000,
            ..stale_equal.clone()
        };

        let inserted = store
            .insert_missing_messages_batch(&[stale_equal, stale_secs, newer_msg])
            .unwrap();
        assert_eq!(inserted.len(), 1);
        assert_eq!(inserted[0].thread_id, "t-del");
        assert_eq!(inserted[0].msg_id, "m-newer");

        let loaded = store.load_messages("t-del", None, 10).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].msg_id, "m-newer");
        assert_eq!(loaded[0].text, "Brand new post-delete message");
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn gdrive_merge_card_update_refreshes_fts_index() {
    let dir = std::env::temp_dir().join(format!(
        "teza_gdrive_card_fts_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db = dir.join("history.db");

    {
        let mut store = MessageStore::open(&db).unwrap();
        let legacy_msg = MessageDto {
            msg_id: "m-card-1".into(),
            cli_msg_id: None,
            thread_id: "t-card".into(),
            sender_id: "peer".into(),
            sender_name: "Lan Anh".into(),
            text: "[Thiệp/Danh thiếp]".into(),
            msg_type: "chat.recommended".into(),
            ts: 1_796_300_000_000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        };
        store.upsert_message(&legacy_msg).unwrap();
        assert!(store.search_messages("Nguyen Van Bao", 10).unwrap().is_empty());

        let upgraded_msg = MessageDto {
            text: "Danh thiếp: Nguyễn Văn Bảo".into(),
            msg_type: "chat.card".into(),
            attachment_name: Some(
                r#"teza-card:{"userId":"9988","displayName":"Nguyễn Văn Bảo","avatar":""}"#.into(),
            ),
            ..legacy_msg.clone()
        };
        let batch = HistoryDeltaBatch {
            version: HistoryDeltaBatch::CURRENT_VERSION,
            uid: "u-test".into(),
            device_id: "dev-2".into(),
            exported_ts: 1_796_300_010_000,
            threads: Vec::new(),
            messages: vec![upgraded_msg],
            folders: Vec::new(),
            thread_folders: Vec::new(),
            translations: Vec::new(),
            cloud_media: Vec::new(),
            deleted_messages: Vec::new(),
            deleted_threads: Vec::new(),
            messages_truncated: false,
            cloud_media_truncated: false,
            mutations_truncated: false,
            max_message_ts_cursor: None,
            max_cloud_media_cursor_ts: None,
            max_mutation_ts_cursor: None,
        };
        let report = store
            .import_history_delta_idempotent_detailed(&batch)
            .unwrap();
        assert_eq!(report.applied_messages, 1);

        let hits = store.search_messages("nguyen van bao", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].msg_id, "m-card-1");
        assert_eq!(hits[0].msg_type, "chat.card");
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn phase_a_b_reconcile_hidden_archive_mute_pin_multitap_and_scoped_fts() {
    use crate::chat::MessageMention;
    use std::collections::{HashMap, HashSet};

    let dir = std::env::temp_dir().join(format!("teza-phase-ab-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("phase_ab.db")).unwrap();

    for (id, kind) in [
        ("u100", ThreadKind::Direct),
        ("g200", ThreadKind::Group),
        ("u300", ThreadKind::Direct),
    ] {
        store
            .upsert_thread(&ThreadDto {
                id: id.into(),
                title: format!("Thread {id}"),
                avatar: String::new(),
                kind,
                last_preview: "hi".into(),
                last_ts: 1_700_000_000_000,
                unread_count: 0,
                is_pinned: false,
                is_muted: id == "u300",
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: if id == "u300" { -1 } else { 0 },
                is_archived: id == "u300",
                is_hidden: id == "u300",
                is_low_priority: false,
                ttl_ms: 0,
                original_name: String::new(),
                alias: String::new(),
                birthday_sdob: String::new(),
            })
            .unwrap();
    }

    let mut archived = HashSet::new();
    archived.insert("u100".to_string());
    store.reconcile_archived_threads(&archived).unwrap();

    let mut hidden = HashSet::new();
    hidden.insert("200".to_string());
    store.reconcile_hidden_threads(&hidden).unwrap();

    let mut muted = HashMap::new();
    muted.insert("u100".to_string(), -1i64);
    store.reconcile_muted_threads(&muted).unwrap();

    let listed = store.list_threads(FolderFilter::All).unwrap();
    let by_id: HashMap<&str, &ThreadDto> = listed.iter().map(|t| (t.id.as_str(), t)).collect();
    assert!(by_id["u100"].is_archived);
    assert!(by_id["u100"].is_muted);
    assert!(!by_id["u100"].is_hidden);
    assert!(by_id["g200"].is_hidden);
    assert!(!by_id["g200"].is_archived);
    assert!(!by_id["u300"].is_archived);
    assert!(!by_id["u300"].is_hidden);
    assert!(!by_id["u300"].is_muted);

    // 2A mutual exclusivity: archiving clears low_priority, low_priority clears archive,
    // batch archive skips cloud/hidden & supports atomic rollback, monotonic version never regresses.
    store.set_thread_low_priority("u300", true).unwrap();
    let u300_low = store.get_thread_row("u300").unwrap().unwrap();
    assert!(u300_low.is_low_priority);
    assert!(!u300_low.is_archived);

    let batch_res = store
        .set_threads_archived_batch(
            &[
                "u300".to_string(),
                "g200".to_string(), // hidden -> skipped when archiving
                "u300".to_string(), // duplicate -> deduped
            ],
            true,
        )
        .unwrap();
    assert_eq!(batch_res.len(), 1);
    assert_eq!(batch_res[0].0, "u300");
    assert!(!batch_res[0].2); // prev_archived
    assert!(batch_res[0].3); // prev_low_priority

    let u300_arch = store.get_thread_row("u300").unwrap().unwrap();
    assert!(u300_arch.is_archived);
    assert!(!u300_arch.is_low_priority);

    // Protected IDs are skipped during reconcile_archived_threads_excluding
    let mut protected = HashSet::new();
    protected.insert("u300".to_string());
    let empty_arch = HashSet::new();
    store
        .reconcile_archived_threads_excluding(&empty_arch, &protected)
        .unwrap();
    assert!(store.get_thread_row("u300").unwrap().unwrap().is_archived);

    // Rollback restores exact previous (is_archived, is_low_priority)
    store.restore_threads_archive_state_batch(&batch_res).unwrap();
    let u300_restored = store.get_thread_row("u300").unwrap().unwrap();
    assert!(!u300_restored.is_archived);
    assert!(u300_restored.is_low_priority);

    // Unarchiving clears low_priority too, returning cleanly to Priority
    store.set_thread_archived("u300", false).unwrap();
    let u300_pri = store.get_thread_row("u300").unwrap().unwrap();
    assert!(!u300_pri.is_archived);
    assert!(!u300_pri.is_low_priority);

    // Monotonic remote_archived_version never rolls backwards
    assert_eq!(store.update_remote_archived_version_monotonic(100).unwrap(), 100);
    assert_eq!(store.update_remote_archived_version_monotonic(80).unwrap(), 100);
    assert_eq!(store.update_remote_archived_version_monotonic(105).unwrap(), 105);

    // Reconcile back to original test expectations for downstream assertions
    store.reconcile_archived_threads(&archived).unwrap();

    store
        .sync_remote_hidden_pin_md5(Some("81dc9bdb52d04dc20036dbd8313ed055"))
        .unwrap();
    assert!(store.verify_hidden_pin("1234").unwrap());
    assert!(!store.verify_hidden_pin("9999").unwrap());

    let m1 = MessageDto {
        msg_id: "m-ab-1".into(),
        thread_id: "g200".into(),
        sender_id: "alice".into(),
        sender_name: "Alice".into(),
        text: "Báo cáo doanh thu quý 4 @Bob".into(),
        msg_type: "chat.text".into(),
        ts: 1_700_000_100_000,
        is_outgoing: false,
        mentions: vec![MessageMention {
            pos: 24,
            len: 4,
            uid: "bob".into(),
            kind: 0,
        }],
        group_layout_id: Some("alb-77".into()),
        urgency: 2,
        duration_ms: Some(12_345),
        thumb_url: Some("https://cdn.example/thumb.jpg".into()),
        ..Default::default()
    };
    let m2 = MessageDto {
        msg_id: "m-ab-2".into(),
        thread_id: "g200".into(),
        sender_id: "bob".into(),
        sender_name: "Bob".into(),
        text: "Báo cáo doanh thu thường".into(),
        msg_type: "chat.text".into(),
        ts: 1_700_000_500_000,
        is_outgoing: true,
        urgency: 0,
        ..Default::default()
    };
    let m_other = MessageDto {
        msg_id: "m-ab-other".into(),
        thread_id: "u100".into(),
        sender_id: "alice".into(),
        sender_name: "Alice".into(),
        text: "Báo cáo doanh thu khác luồng".into(),
        msg_type: "chat.text".into(),
        ts: 1_700_000_200_000,
        urgency: 2,
        ..Default::default()
    };
    store.upsert_message(&m1).unwrap();
    store.upsert_message(&m2).unwrap();
    store.upsert_message(&m_other).unwrap();

    let loaded = store.get_message_by_ids("g200", "m-ab-1", None).unwrap().unwrap();
    assert_eq!(loaded.mentions.len(), 1);
    assert_eq!(loaded.mentions[0].uid, "bob");
    assert_eq!(loaded.group_layout_id.as_deref(), Some("alb-77"));
    assert_eq!(loaded.urgency, 2);
    assert_eq!(loaded.duration_ms, Some(12_345));
    assert_eq!(loaded.thumb_url.as_deref(), Some("https://cdn.example/thumb.jpg"));

    let tapped1 = store.tap_reaction("g200", "m-ab-1", "❤️").unwrap().unwrap();
    let tapped2 = store.tap_reaction("g200", "m-ab-1", "❤️").unwrap().unwrap();
    assert_eq!(tapped1.reactions[0].count, 1);
    assert_eq!(tapped2.reactions[0].count, 2);
    assert!(tapped2.reactions[0].me);
    assert_eq!(tapped2.reaction_actors.len(), 1);
    assert_eq!(tapped2.reaction_actors[0].count, 2);

    let all_g200 = store
        .search_thread_messages("g200", "doanh thu", None, None, None, None, 20)
        .unwrap();
    assert_eq!(all_g200.len(), 2);

    let only_urgent = store
        .search_thread_messages("g200", "doanh thu", None, None, None, Some(1), 20)
        .unwrap();
    assert_eq!(only_urgent.len(), 1);
    assert_eq!(only_urgent[0].msg_id, "m-ab-1");

    let only_bob = store
        .search_thread_messages("g200", "doanh thu", Some("bob"), None, None, None, 20)
        .unwrap();
    assert_eq!(only_bob.len(), 1);
    assert_eq!(only_bob[0].msg_id, "m-ab-2");

    let date_window = store
        .search_thread_messages(
            "g200",
            "",
            None,
            Some(1_700_000_400_000),
            Some(1_700_000_600_000),
            None,
            20,
        )
        .unwrap();
    assert_eq!(date_window.len(), 1);
    assert_eq!(date_window[0].msg_id, "m-ab-2");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn existing_v5_db_without_rich_columns_migrates_cleanly_on_reopen_p0_1() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-p0-1-v5-upgrade-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("upgrade_v5.db");

    {
        let store = MessageStore::open(&db_path).expect("open fresh store");
        store
            .conn
            .execute_batch(
                "DROP TABLE hist.messages;
                 CREATE TABLE hist.messages (
                     msg_id TEXT NOT NULL,
                     thread_id TEXT NOT NULL,
                     sender_id TEXT NOT NULL,
                     sender_name TEXT NOT NULL,
                     text TEXT NOT NULL,
                     text_norm TEXT NOT NULL DEFAULT '',
                     msg_type TEXT NOT NULL,
                     ts INTEGER NOT NULL,
                     is_outgoing INTEGER NOT NULL DEFAULT 0,
                     is_recalled INTEGER NOT NULL DEFAULT 0,
                     is_pinned INTEGER NOT NULL DEFAULT 0,
                     quote_json TEXT,
                     reactions_json TEXT NOT NULL DEFAULT '[]',
                     attachment_url TEXT,
                     attachment_name TEXT,
                     cli_msg_id TEXT NOT NULL DEFAULT '',
                     reaction_actors_json TEXT NOT NULL DEFAULT '',
                     updated_ts INTEGER NOT NULL DEFAULT 0,
                     index_mask INTEGER NOT NULL DEFAULT 0,
                     PRIMARY KEY (thread_id, msg_id)
                 );
                 DELETE FROM main.store_meta WHERE k = 'migrated_v5_rich_msg_cols_v1';",
            )
            .expect("simulate pre-migration v5 schema");
    }

    {
        let mut reopened = MessageStore::open(&db_path).expect("reopen pre-migration v5 store");
        let mut stmt = reopened
            .conn
            .prepare("PRAGMA hist.table_info(messages)")
            .unwrap();
        let cols: std::collections::HashSet<String> = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .unwrap()
            .filter_map(std::result::Result::ok)
            .collect();
        drop(stmt);
        for required in [
            "mentions_json",
            "group_layout_id",
            "urgency",
            "duration_ms",
            "thumb_url",
        ] {
            assert!(
                cols.contains(required),
                "missing migrated column `{required}` in hist.messages"
            );
        }

        reopened
            .upsert_thread(&ThreadDto {
                id: "g555".into(),
                title: "Upgrade Test".into(),
                avatar: String::new(),
                kind: ThreadKind::Group,
                last_preview: String::new(),
                last_ts: 1_700_000_000_000,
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
                original_name: String::new(),
                alias: String::new(),
                birthday_sdob: String::new(),
            })
            .unwrap();
        let rich = MessageDto {
            msg_id: "m-up-1".into(),
            cli_msg_id: Some("c-up-1".into()),
            thread_id: "g555".into(),
            sender_id: "u1".into(),
            sender_name: "Tester".into(),
            text: "@All check video".into(),
            msg_type: "chat.video".into(),
            ts: 1_700_000_000_100,
            mentions: vec![crate::chat::MessageMention {
                pos: 0,
                len: 4,
                uid: "-1".into(),
                kind: 1,
            }],
            group_layout_id: Some("lay-1".into()),
            urgency: 2,
            duration_ms: Some(7_500),
            thumb_url: Some("https://cdn.example/v.jpg".into()),
            ..Default::default()
        };
        reopened.upsert_message(&rich).unwrap();
        let loaded = reopened
            .load_messages("g555", None, 10)
            .unwrap()
            .into_iter()
            .next()
            .unwrap();
        assert_eq!(loaded.mentions.len(), 1);
        assert_eq!(loaded.group_layout_id.as_deref(), Some("lay-1"));
        assert_eq!(loaded.urgency, 2);
        assert_eq!(loaded.duration_ms, Some(7_500));
        assert_eq!(loaded.thumb_url.as_deref(), Some("https://cdn.example/v.jpg"));
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn gdrive_export_and_import_preserves_all_six_rich_columns_p1_5() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-p1-5-gdrive-rich-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let src_path = dir.join("src.db");
    let dst_fresh_path = dir.join("dst_fresh.db");
    let dst_merge_path = dir.join("dst_merge.db");

    let mut src = MessageStore::open(&src_path).unwrap();
    src.upsert_thread(&ThreadDto {
        id: "g777".into(),
        title: "Sync Group".into(),
        avatar: String::new(),
        kind: ThreadKind::Group,
        last_preview: String::new(),
        last_ts: 1_700_001_000_000,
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
        original_name: String::new(),
        alias: String::new(),
        birthday_sdob: String::new(),
    })
    .unwrap();
    let orig = MessageDto {
        msg_id: "m-sync-1".into(),
        cli_msg_id: Some("c-sync-1".into()),
        thread_id: "g777".into(),
        sender_id: "u10".into(),
        sender_name: "Lan".into(),
        text: "Urgent @Minh video".into(),
        msg_type: "chat.video".into(),
        ts: 1_700_001_000_000,
        attachment_url: Some("https://v.zdn.vn/clip.mp4".into()),
        attachment_name: Some("clip.mp4".into()),
        mentions: vec![crate::chat::MessageMention {
            pos: 7,
            len: 5,
            uid: "u20".into(),
            kind: 0,
        }],
        group_layout_id: Some("alb-99".into()),
        urgency: 2,
        duration_ms: Some(15_200),
        thumb_url: Some("https://t.zdn.vn/clip.jpg".into()),
        ..Default::default()
    };
    src.upsert_message(&orig).unwrap();
    src.tap_reaction("g777", "m-sync-1", "❤️").unwrap();
    src.tap_reaction("g777", "m-sync-1", "❤️").unwrap();
    src.apply_reaction_event_with_count(
        "g777",
        "m-sync-1",
        None,
        Some("u20"),
        Some("👍"),
        false,
        false,
        None,
        true,
    )
    .unwrap();

    let batch_ts = src
        .export_history_delta_since_with_mutation_cursor("me", "dev-a", 0, i64::MAX, 100)
        .unwrap();
    assert_eq!(batch_ts.messages.len(), 1);
    let dst_fresh = MessageStore::open(&dst_fresh_path).unwrap();
    dst_fresh.import_history_delta_idempotent(&batch_ts).unwrap();
    let got_fresh = dst_fresh.get_message("g777", "m-sync-1").unwrap().unwrap();
    assert_eq!(got_fresh.mentions.len(), 1);
    assert_eq!(got_fresh.mentions[0].uid, "u20");
    assert_eq!(got_fresh.group_layout_id.as_deref(), Some("alb-99"));
    assert_eq!(got_fresh.urgency, 2);
    assert_eq!(got_fresh.duration_ms, Some(15_200));
    assert_eq!(got_fresh.thumb_url.as_deref(), Some("https://t.zdn.vn/clip.jpg"));
    assert_eq!(got_fresh.reaction_actors.len(), 2);

    let batch_mut = src
        .export_history_delta_since_with_mutation_cursor("me", "dev-a", i64::MAX, 1, 100)
        .unwrap();
    assert_eq!(batch_mut.messages.len(), 1);
    assert_eq!(batch_mut.messages[0].mentions.len(), 1);
    assert_eq!(batch_mut.messages[0].group_layout_id.as_deref(), Some("alb-99"));
    assert_eq!(batch_mut.messages[0].urgency, 2);
    assert_eq!(batch_mut.messages[0].duration_ms, Some(15_200));
    assert_eq!(
        batch_mut.messages[0].thumb_url.as_deref(),
        Some("https://t.zdn.vn/clip.jpg")
    );
    assert_eq!(batch_mut.messages[0].reaction_actors.len(), 2);

    let mut dst_merge = MessageStore::open(&dst_merge_path).unwrap();
    dst_merge
        .upsert_message(&MessageDto {
            msg_id: "m-sync-1".into(),
            thread_id: "g777".into(),
            sender_id: "u10".into(),
            sender_name: "Lan".into(),
            text: "Urgent @Minh video".into(),
            msg_type: "chat.video".into(),
            ts: 1_700_001_000_000,
            ..Default::default()
        })
        .unwrap();
    dst_merge.import_history_delta_idempotent(&batch_mut).unwrap();
    let got_merged = dst_merge.get_message("g777", "m-sync-1").unwrap().unwrap();
    assert_eq!(got_merged.mentions.len(), 1);
    assert_eq!(got_merged.group_layout_id.as_deref(), Some("alb-99"));
    assert_eq!(got_merged.urgency, 2);
    assert_eq!(got_merged.duration_ms, Some(15_200));
    assert_eq!(
        got_merged.thumb_url.as_deref(),
        Some("https://t.zdn.vn/clip.jpg")
    );
    assert_eq!(got_merged.reaction_actors.len(), 2);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn multi_tap_peer_and_cross_device_reactions_preserve_prior_emojis_p1_4() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-p1-4-multitap-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("multitap.db");
    let mut store = MessageStore::open(&db_path).unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m-rx-1".into(),
            thread_id: "g888".into(),
            sender_id: "u1".into(),
            sender_name: "A".into(),
            text: "hello".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_002_000_000,
            ..Default::default()
        })
        .unwrap();

    store
        .apply_reaction_event_with_count("g888", "m-rx-1", None, Some("u2"), Some("❤️"), false, false, None, true)
        .unwrap();
    store
        .apply_reaction_event_with_count("g888", "m-rx-1", None, Some("u2"), Some("❤️"), false, false, None, true)
        .unwrap();
    let after_peer = store
        .apply_reaction_event_with_count("g888", "m-rx-1", None, Some("u2"), Some("👍"), false, false, None, true)
        .unwrap()
        .unwrap();
    assert_eq!(
        after_peer.reactions.iter().find(|r| r.emoji == "❤️").unwrap().count,
        2
    );
    assert_eq!(
        after_peer.reactions.iter().find(|r| r.emoji == "👍").unwrap().count,
        1
    );

    store
        .apply_reaction_event_with_count("g888", "m-rx-1", None, Some("me"), Some("❤️"), true, false, None, true)
        .unwrap();
    store
        .apply_reaction_event_with_count("g888", "m-rx-1", None, Some("me"), Some("❤️"), true, false, None, true)
        .unwrap();
    let after_self = store
        .apply_reaction_event_with_count("g888", "m-rx-1", None, Some("me"), Some("👍"), true, false, None, true)
        .unwrap()
        .unwrap();
    let heart = after_self.reactions.iter().find(|r| r.emoji == "❤️").unwrap();
    let thumb = after_self.reactions.iter().find(|r| r.emoji == "👍").unwrap();
    assert_eq!(heart.count, 4);
    assert!(heart.me);
    assert_eq!(thumb.count, 2);
    assert!(thumb.me);

    store
        .apply_reaction_event_with_count("g888", "m-rx-1", None, Some("me"), Some("❤️"), true, false, Some(5), true)
        .unwrap();
    let after_stale = store
        .apply_reaction_event_with_count("g888", "m-rx-1", None, Some("me"), Some("❤️"), true, false, Some(2), true)
        .unwrap()
        .unwrap();
    let heart_after_stale = after_stale.reactions.iter().find(|r| r.emoji == "❤️").unwrap();
    assert_eq!(heart_after_stale.count, 7);
    let self_heart_actor = after_stale
        .reaction_actors
        .iter()
        .find(|a| a.me && a.emoji == "❤️")
        .unwrap();
    assert_eq!(self_heart_actor.count, 5);
    let after_remove = store
        .apply_reaction_event_with_count("g888", "m-rx-1", None, Some("me"), Some("❤️"), true, true, None, false)
        .unwrap()
        .unwrap();
    let heart_after_remove = after_remove.reactions.iter().find(|r| r.emoji == "❤️").unwrap();
    assert_eq!(heart_after_remove.count, 2);
    assert!(!heart_after_remove.me);

    let after_multi = store.tap_reaction("g888", "m-rx-1", "❤️").unwrap().unwrap();
    let _ = store.tap_reaction("g888", "m-rx-1", "❤️").unwrap().unwrap();
    let after_second_kind = store.tap_reaction("g888", "m-rx-1", "😆").unwrap().unwrap();
    assert!(after_multi.reactions.iter().any(|r| r.emoji == "❤️" && r.me));
    assert_eq!(
        after_second_kind
            .reactions
            .iter()
            .find(|r| r.emoji == "❤️")
            .unwrap()
            .count,
        4
    );
    assert_eq!(
        after_second_kind
            .reactions
            .iter()
            .find(|r| r.emoji == "😆")
            .unwrap()
            .count,
        1
    );

    let cleared = store.remove_own_reactions("g888", "m-rx-1").unwrap().unwrap();
    assert!(!cleared.reactions.iter().any(|r| r.me));
    assert!(!cleared.reaction_actors.iter().any(|a| a.me));
    assert_eq!(
        cleared.reactions.iter().find(|r| r.emoji == "❤️").unwrap().count,
        2
    );
    assert_eq!(
        cleared.reactions.iter().find(|r| r.emoji == "👍").unwrap().count,
        1
    );
    assert!(cleared.reactions.iter().find(|r| r.emoji == "😆").is_none());

    store
        .upsert_message(&MessageDto {
            msg_id: "m-rx-hist".into(),
            thread_id: "g888".into(),
            sender_id: "u2".into(),
            sender_name: "Peer".into(),
            text: "Historical reactions".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_050_000,
            reactions: vec![ReactionSummary {
                emoji: "❤️".into(),
                count: 3,
                me: true,
            }],
            reaction_actors: vec![
                ReactionActorSummary {
                    actor_id: "me".into(),
                    emoji: "❤️".into(),
                    count: 1,
                    me: true,
                },
                ReactionActorSummary {
                    actor_id: "u2".into(),
                    emoji: "❤️".into(),
                    count: 2,
                    me: false,
                },
            ],
            ..Default::default()
        })
        .unwrap();
    let loaded_hist = store.get_message("g888", "m-rx-hist").unwrap().unwrap();
    assert_eq!(loaded_hist.reaction_actors.len(), 2);
    assert!(loaded_hist
        .reaction_actors
        .iter()
        .any(|a| !a.me && a.actor_id == "u2" && a.emoji == "❤️" && a.count == 2));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pre_migration_v5_and_v6_dbs_missing_text_styles_col_upgrade_cleanly() {
    for schema_ver in ["5", "6"] {
        let dir = std::env::temp_dir().join(format!(
            "teza-store-rtf-upgrade-v{schema_ver}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let db_path = dir.join(format!("upgrade_v{schema_ver}.db"));

        {
            let store = MessageStore::open(&db_path).expect("open fresh store");
            store
                .conn
                .execute_batch(&format!(
                    "DROP TABLE hist.messages;
                     CREATE TABLE hist.messages (
                         msg_id TEXT NOT NULL,
                         thread_id TEXT NOT NULL,
                         sender_id TEXT NOT NULL,
                         sender_name TEXT NOT NULL,
                         text TEXT NOT NULL,
                         text_norm TEXT NOT NULL DEFAULT '',
                         msg_type TEXT NOT NULL DEFAULT 'chat.text',
                         ts INTEGER NOT NULL,
                         is_outgoing INTEGER NOT NULL DEFAULT 0,
                         is_recalled INTEGER NOT NULL DEFAULT 0,
                         is_pinned INTEGER NOT NULL DEFAULT 0,
                         quote_json TEXT,
                         reactions_json TEXT NOT NULL DEFAULT '[]',
                         attachment_url TEXT,
                         attachment_name TEXT,
                         cli_msg_id TEXT NOT NULL DEFAULT '',
                         reaction_actors_json TEXT NOT NULL DEFAULT '',
                         updated_ts INTEGER NOT NULL DEFAULT 0,
                         index_mask INTEGER NOT NULL DEFAULT 0,
                         mentions_json TEXT NOT NULL DEFAULT '',
                         group_layout_id TEXT NOT NULL DEFAULT '',
                         urgency INTEGER NOT NULL DEFAULT 0,
                         duration_ms INTEGER NOT NULL DEFAULT 0,
                         thumb_url TEXT NOT NULL DEFAULT '',
                         PRIMARY KEY (thread_id, msg_id)
                     );
                     INSERT OR REPLACE INTO main.store_meta (k, v) VALUES ('schema_version', '{schema_ver}');
                     INSERT OR REPLACE INTO main.store_meta (k, v) VALUES ('migrated_v5_rich_msg_cols_v1', '1');
                     DELETE FROM main.store_meta WHERE k = 'migrated_v5_text_styles_col_v1';"
                ))
                .expect("simulate pre-RTF schema");
        }

        {
            let mut reopened = MessageStore::open(&db_path).expect("reopen pre-RTF store");
            let mut stmt = reopened
                .conn
                .prepare("PRAGMA hist.table_info(messages)")
                .unwrap();
            let cols: std::collections::HashSet<String> = stmt
                .query_map([], |r| r.get::<_, String>(1))
                .unwrap()
                .filter_map(std::result::Result::ok)
                .collect();
            drop(stmt);
            assert!(
                cols.contains("text_styles_json"),
                "missing migrated column `text_styles_json` for schema v{schema_ver}"
            );

            let msg = MessageDto {
                msg_id: "rtf-up-1".into(),
                thread_id: "t-rtf-up".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: "Chào bạn".into(),
                msg_type: "chat.text".into(),
                ts: 1_796_100_000_000,
                text_styles: Some(vec![crate::chat::TextStyleSpanDto {
                    start: 0,
                    len: 4,
                    st: "b,c_db342e".into(),
                }]),
                ..Default::default()
            };
            reopened.upsert_message(&msg).unwrap();
            let got = reopened
                .get_message("t-rtf-up", "rtf-up-1")
                .unwrap()
                .unwrap();
            assert_eq!(got.text_styles, msg.text_styles);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[test]
fn text_styles_preserved_across_upsert_load_search_and_cleared_on_recall() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-rtf-crud-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("rtf_crud.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "t-rtf".into(),
            title: "RTF Thread".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: String::new(),
            last_ts: 1_796_200_000_000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();

    let expected_styles = vec![
        crate::chat::TextStyleSpanDto {
            start: 0,
            len: 7,
            st: "b,c_db342e".into(),
        },
        crate::chat::TextStyleSpanDto {
            start: 8,
            len: 9,
            st: "i,f_18,lst_1,ind_10".into(),
        },
    ];
    let styled_msg = MessageDto {
        msg_id: "m-rtf-1".into(),
        cli_msg_id: Some("cli-rtf-1".into()),
        thread_id: "t-rtf".into(),
        sender_id: "u1".into(),
        sender_name: "Minh".into(),
        text: "Báo cáo quý tháng".into(),
        msg_type: "chat.text".into(),
        ts: 1_796_200_000_000,
        is_pinned: true,
        urgency: 2,
        text_styles: Some(expected_styles.clone()),
        ..Default::default()
    };
    store.upsert_message(&styled_msg).unwrap();

    let page = store
        .load_messages_before("t-rtf", None, None, 20)
        .unwrap();
    assert_eq!(page.len(), 1);
    assert_eq!(page[0].text_styles.as_deref(), Some(expected_styles.as_slice()));

    let by_kw = store
        .search_thread_messages("t-rtf", "bao cao", None, None, None, None, 10)
        .unwrap();
    assert_eq!(by_kw.len(), 1);
    assert_eq!(by_kw[0].text_styles.as_deref(), Some(expected_styles.as_slice()));

    let by_filter = store
        .search_thread_messages("t-rtf", "", None, None, None, Some(2), 10)
        .unwrap();
    assert_eq!(by_filter.len(), 1);
    assert_eq!(
        by_filter[0].text_styles.as_deref(),
        Some(expected_styles.as_slice())
    );

    let global_hits = store.search_messages("bao cao", 10).unwrap();
    assert_eq!(global_hits.len(), 1);
    assert_eq!(
        global_hits[0].text_styles.as_deref(),
        Some(expected_styles.as_slice())
    );
    let pinned = store.list_pinned_messages("t-rtf", 10).unwrap();
    assert_eq!(pinned.len(), 1);
    assert_eq!(
        pinned[0].text_styles.as_deref(),
        Some(expected_styles.as_slice())
    );

    let sparse_echo = MessageDto {
        text_styles: None,
        ..styled_msg.clone()
    };
    store.upsert_message(&sparse_echo).unwrap();
    let after_echo = store.get_message("t-rtf", "m-rtf-1").unwrap().unwrap();
    assert_eq!(
        after_echo.text_styles.as_deref(),
        Some(expected_styles.as_slice())
    );

    store.set_keep_recalled_messages(false).unwrap();
    store.mark_recalled("t-rtf", "m-rtf-1").unwrap();
    let after_recall = store.get_message("t-rtf", "m-rtf-1").unwrap().unwrap();
    assert!(after_recall.is_recalled);
    assert!(after_recall.text_styles.is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn gdrive_export_import_and_encrypted_delta_preserve_text_styles() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-rtf-gdrive-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let src_path = dir.join("src.db");
    let dst_fresh_path = dir.join("dst_fresh.db");
    let dst_merge_path = dir.join("dst_merge.db");

    let mut src = MessageStore::open(&src_path).unwrap();
    src.upsert_thread(&ThreadDto {
        id: "t-gd-rtf".into(),
        title: "RTF Sync".into(),
        avatar: String::new(),
        kind: ThreadKind::Direct,
        last_preview: String::new(),
        last_ts: 1_796_300_000_000,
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
        original_name: String::new(),
        alias: String::new(),
        birthday_sdob: String::new(),
    })
    .unwrap();

    let expected_styles = vec![
        crate::chat::TextStyleSpanDto {
            start: 0,
            len: 5,
            st: "b,u,c_db342e".into(),
        },
        crate::chat::TextStyleSpanDto {
            start: 6,
            len: 4,
            st: "i,f_22,lst_2,ind_20".into(),
        },
    ];
    src.upsert_message(&MessageDto {
        msg_id: "m-gd-rtf-1".into(),
        cli_msg_id: Some("cli-gd-rtf-1".into()),
        thread_id: "t-gd-rtf".into(),
        sender_id: "u1".into(),
        sender_name: "Lan".into(),
        text: "Hello Teza".into(),
        msg_type: "chat.text".into(),
        ts: 1_796_300_000_000,
        text_styles: Some(expected_styles.clone()),
        ..Default::default()
    })
    .unwrap();
    src.set_message_pinned("t-gd-rtf", "m-gd-rtf-1", true).unwrap();

    let batch_ts = src
        .export_history_delta_since_with_mutation_cursor("me", "dev-1", 0, i64::MAX, 100)
        .unwrap();
    assert_eq!(batch_ts.messages.len(), 1);
    assert_eq!(
        batch_ts.messages[0].text_styles.as_deref(),
        Some(expected_styles.as_slice())
    );

    let key = crate::gdrive::CloudMasterKey::generate().unwrap();
    let encrypted = crate::gdrive::encrypt_history_delta(&batch_ts, &key, "me").unwrap();
    let decrypted = crate::gdrive::decrypt_history_delta(&encrypted, &key, "me").unwrap();
    assert_eq!(
        decrypted.messages[0].text_styles.as_deref(),
        Some(expected_styles.as_slice())
    );

    let dst_fresh = MessageStore::open(&dst_fresh_path).unwrap();
    dst_fresh.import_history_delta_idempotent(&decrypted).unwrap();
    let got_fresh = dst_fresh
        .get_message("t-gd-rtf", "m-gd-rtf-1")
        .unwrap()
        .unwrap();
    assert_eq!(
        got_fresh.text_styles.as_deref(),
        Some(expected_styles.as_slice())
    );

    let batch_mut = src
        .export_history_delta_since_with_mutation_cursor("me", "dev-1", i64::MAX, 1, 100)
        .unwrap();
    assert_eq!(batch_mut.messages.len(), 1);
    assert_eq!(
        batch_mut.messages[0].text_styles.as_deref(),
        Some(expected_styles.as_slice())
    );

    let mut dst_merge = MessageStore::open(&dst_merge_path).unwrap();
    dst_merge
        .upsert_message(&MessageDto {
            msg_id: "m-gd-rtf-1".into(),
            thread_id: "t-gd-rtf".into(),
            sender_id: "u1".into(),
            sender_name: "Lan".into(),
            text: "Hello Teza".into(),
            msg_type: "chat.text".into(),
            ts: 1_796_300_000_000,
            text_styles: None,
            ..Default::default()
        })
        .unwrap();
    dst_merge.import_history_delta_idempotent(&batch_mut).unwrap();
    let got_merged = dst_merge
        .get_message("t-gd-rtf", "m-gd-rtf-1")
        .unwrap()
        .unwrap();
    assert_eq!(
        got_merged.text_styles.as_deref(),
        Some(expected_styles.as_slice())
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn delete_message_recomputes_sidebar_preview_and_blocks_resurrection() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-delete-preview-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("del_preview.db")).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "cloud-me".into(),
            title: "Cloud của tôi".into(),
            avatar: String::new(),
            kind: ThreadKind::Cloud,
            last_preview: "Bạn: Tin mới nhất".into(),
            last_ts: 1_796_400_003_000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();

    let m1 = MessageDto {
        msg_id: "m1".into(),
        thread_id: "cloud-me".into(),
        sender_id: "0".into(),
        sender_name: "Bạn".into(),
        text: "Tin đầu tiên".into(),
        msg_type: "chat.text".into(),
        ts: 1_796_400_001_000,
        is_outgoing: true,
        ..Default::default()
    };
    let m2 = MessageDto {
        msg_id: "m2".into(),
        thread_id: "cloud-me".into(),
        sender_id: "0".into(),
        sender_name: "Bạn".into(),
        text: "Tin thứ hai".into(),
        msg_type: "chat.text".into(),
        ts: 1_796_400_002_000,
        is_outgoing: true,
        ..Default::default()
    };
    let m3 = MessageDto {
        msg_id: "m3".into(),
        thread_id: "cloud-me".into(),
        sender_id: "0".into(),
        sender_name: "Bạn".into(),
        text: "Tin mới nhất".into(),
        msg_type: "chat.text".into(),
        ts: 1_796_400_003_000,
        is_outgoing: true,
        ..Default::default()
    };
    store.upsert_messages_batch(&[m1, m2, m3.clone()]).unwrap();

    assert!(store.delete_message("cloud-me", "m1").unwrap());
    let t_after_m1 = store.get_thread_by_id("cloud-me").unwrap().unwrap();
    assert_eq!(t_after_m1.last_preview, "Bạn: Tin mới nhất");
    assert_eq!(t_after_m1.last_ts, 1_796_400_003_000);

    assert!(store.delete_message("cloud-me", "m3").unwrap());
    let t_after_m3 = store.get_thread_by_id("cloud-me").unwrap().unwrap();
    assert_eq!(t_after_m3.last_preview, "Bạn: Tin thứ hai");
    assert_eq!(t_after_m3.last_ts, 1_796_400_002_000);

    store
        .upsert_messages_batch(std::slice::from_ref(&m3))
        .unwrap();
    assert!(store.get_message("cloud-me", "m3").unwrap().is_none());

    let mut synced_threads = vec![ThreadDto {
        id: "cloud-me".into(),
        title: "Cloud của tôi".into(),
        avatar: String::new(),
        kind: ThreadKind::Cloud,
        last_preview: "Bạn: Tin mới nhất".into(),
        last_ts: 1_796_400_003_000,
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
        original_name: String::new(),
        alias: String::new(),
        birthday_sdob: String::new(),
    }];
    let mut last_msg_ids = std::collections::HashMap::new();
    last_msg_ids.insert("cloud-me".to_string(), "m3".to_string());
    let suppressed = store
        .filter_tombstoned_synced_threads(&mut synced_threads, &last_msg_ids)
        .unwrap();
    assert_eq!(suppressed, vec!["cloud-me".to_string()]);
    assert!(synced_threads[0].last_preview.is_empty());
    assert_eq!(synced_threads[0].last_ts, 0);

    let batch: Vec<(&ThreadDto, bool, bool)> = synced_threads
        .iter()
        .map(|t| (t, true, true))
        .collect();
    store.upsert_threads_synced_batch(&batch).unwrap();
    let t_after_sync = store.get_thread_by_id("cloud-me").unwrap().unwrap();
    assert_eq!(t_after_sync.last_preview, "Bạn: Tin thứ hai");
    assert_eq!(t_after_sync.last_ts, 1_796_400_002_000);

    assert!(store.delete_message("cloud-me", "m2").unwrap());
    let t_empty = store.get_thread_by_id("cloud-me").unwrap().unwrap();
    assert_eq!(t_empty.last_preview, "");
    assert_eq!(t_empty.last_ts, 0);
    assert_eq!(t_empty.unread_count, 0);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn delete_message_by_any_id_only_me_recomputes_group_sidebar_preview() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-ws-del-preview-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("ws_del.db")).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "g999".into(),
            title: "Nhóm Dự Án".into(),
            avatar: String::new(),
            kind: ThreadKind::Group,
            last_preview: "Bạn: Xóa tin này".into(),
            last_ts: 1_796_410_002_000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();

    store
        .upsert_messages_batch(&[
            MessageDto {
                msg_id: "gm1".into(),
                thread_id: "g999".into(),
                sender_id: "u2".into(),
                sender_name: "Lan".into(),
                text: "Tin cũ trong nhóm".into(),
                msg_type: "chat.text".into(),
                ts: 1_796_410_001_000,
                is_outgoing: false,
                ..Default::default()
            },
            MessageDto {
                msg_id: "gm2".into(),
                cli_msg_id: Some("cli-gm2".into()),
                thread_id: "g999".into(),
                sender_id: "0".into(),
                sender_name: "Bạn".into(),
                text: "Xóa tin này".into(),
                msg_type: "chat.text".into(),
                ts: 1_796_410_002_000,
                is_outgoing: true,
                ..Default::default()
            },
        ])
        .unwrap();

    let deleted = store
        .delete_message_by_any_id("g999", None, Some("cli-gm2"), false)
        .unwrap();
    assert_eq!(deleted.as_deref(), Some("gm2"));

    let t_after = store.get_thread_by_id("g999").unwrap().unwrap();
    assert_eq!(t_after.last_preview, "Lan: Tin cũ trong nhóm");
    assert_eq!(t_after.last_ts, 1_796_410_001_000);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn repair_stale_deleted_thread_previews_heals_legacy_cloud_and_preserves_fresh_dm() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-repair-preview-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("repair.db");

    {
        let mut store = MessageStore::open(&db_path).unwrap();
        store
            .upsert_thread(&ThreadDto {
                id: "cloud-legacy".into(),
                title: "Cloud của tôi".into(),
                avatar: String::new(),
                kind: ThreadKind::Cloud,
                last_preview: "Bạn: Dòng đã xóa từ trước".into(),
                last_ts: 1_796_420_002_000,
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
                original_name: String::new(),
                alias: String::new(),
                birthday_sdob: String::new(),
            })
            .unwrap();
        store
            .upsert_message(&MessageDto {
                msg_id: "m_old".into(),
                thread_id: "cloud-legacy".into(),
                sender_id: "0".into(),
                sender_name: "Bạn".into(),
                text: "Tin cũ còn lại".into(),
                msg_type: "chat.text".into(),
                ts: 1_796_420_001_000,
                is_outgoing: true,
                ..Default::default()
            })
            .unwrap();
        store
            .conn
            .execute(
                "INSERT INTO gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts)
                 VALUES (?1, ?2, ?3, ?4)",
                params!["cloud-legacy", "m_gone", 1_796_420_005_000i64, 1_796_420_005_000i64],
            )
            .unwrap();

        store
            .upsert_thread(&ThreadDto {
                id: "dm-fresh".into(),
                title: "Minh".into(),
                avatar: String::new(),
                kind: ThreadKind::Direct,
                last_preview: "Xin chào từ máy khác".into(),
                last_ts: 1_796_420_009_000,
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
                original_name: String::new(),
                alias: String::new(),
                birthday_sdob: String::new(),
            })
            .unwrap();
    }

    let reopened = MessageStore::open(&db_path).unwrap();
    let cloud = reopened.get_thread_by_id("cloud-legacy").unwrap().unwrap();
    assert_eq!(cloud.last_preview, "Bạn: Tin cũ còn lại");
    assert_eq!(cloud.last_ts, 1_796_420_001_000);

    let dm = reopened.get_thread_by_id("dm-fresh").unwrap().unwrap();
    assert_eq!(dm.last_preview, "Xin chào từ máy khác");
    assert_eq!(dm.last_ts, 1_796_420_009_000);
    assert_eq!(dm.unread_count, 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reconcile_authoritative_preview_and_gdrive_tombstone_update_sidebar() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-reconcile-gd-preview-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("reconcile.db")).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "cloud-remote".into(),
            title: "Cloud của tôi".into(),
            avatar: String::new(),
            kind: ThreadKind::Cloud,
            last_preview: "Bạn: Đã xóa trên điện thoại".into(),
            last_ts: 1_796_430_005_000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "c1".into(),
            thread_id: "cloud-remote".into(),
            sender_id: "0".into(),
            sender_name: "Bạn".into(),
            text: "Ghi chú còn lại".into(),
            msg_type: "chat.text".into(),
            ts: 1_796_430_001_000,
            is_outgoing: true,
            ..Default::default()
        })
        .unwrap();
    assert!(store
        .reconcile_authoritative_thread_preview("cloud-remote")
        .unwrap());
    let cloud = store.get_thread_by_id("cloud-remote").unwrap().unwrap();
    assert_eq!(cloud.last_preview, "Bạn: Ghi chú còn lại");
    assert_eq!(cloud.last_ts, 1_796_430_001_000);

    store
        .upsert_thread(&ThreadDto {
            id: "t-gd-del".into(),
            title: "Đồng bộ".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Bạn: Tin sẽ bị xóa từ máy kia".into(),
            last_ts: 1_796_440_002_000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        })
        .unwrap();
    store
        .upsert_messages_batch(&[
            MessageDto {
                msg_id: "gd1".into(),
                thread_id: "t-gd-del".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: "Tin trước đó".into(),
                msg_type: "chat.text".into(),
                ts: 1_796_440_001_000,
                is_outgoing: false,
                ..Default::default()
            },
            MessageDto {
                msg_id: "gd2".into(),
                thread_id: "t-gd-del".into(),
                sender_id: "0".into(),
                sender_name: "Bạn".into(),
                text: "Tin sẽ bị xóa từ máy kia".into(),
                msg_type: "chat.text".into(),
                ts: 1_796_440_002_000,
                is_outgoing: true,
                ..Default::default()
            },
        ])
        .unwrap();

    let delta = HistoryDeltaBatch {
        version: 2,
        uid: "me".into(),
        device_id: "dev-2".into(),
        exported_ts: 1_796_440_005_000,
        threads: Vec::new(),
        folders: Vec::new(),
        thread_folders: Vec::new(),
        messages: Vec::new(),
        translations: Vec::new(),
        cloud_media: Vec::new(),
        deleted_messages: vec![HistoryDeletedMessageTombstone {
            thread_id: "t-gd-del".into(),
            msg_id: "gd2".into(),
            deleted_ts: 1_796_440_005_000,
        }],
        deleted_threads: Vec::new(),
        messages_truncated: false,
        cloud_media_truncated: false,
        mutations_truncated: false,
        max_message_ts_cursor: None,
        max_cloud_media_cursor_ts: None,
        max_mutation_ts_cursor: None,
    };
    let report = store
        .import_history_delta_idempotent_detailed(&delta)
        .unwrap();
    assert_eq!(report.deleted_messages, 1);

    let after_gd = store.get_thread_by_id("t-gd-del").unwrap().unwrap();
    assert_eq!(after_gd.last_preview, "Tin trước đó");
    assert_eq!(after_gd.last_ts, 1_796_440_001_000);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn upsert_message_updates_skewed_outgoing_ts_from_server_while_preserving_recall_and_poll_ts() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-server-ts-fix-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("server_ts.db")).unwrap();

    let skewed_out = MessageDto {
        msg_id: "7450000000101".into(),
        cli_msg_id: Some("1796500120000".into()),
        thread_id: "dm-relay".into(),
        sender_id: "0".into(),
        sender_name: "Bạn".into(),
        text: "Tin mình gửi trước".into(),
        msg_type: "chat.text".into(),
        ts: 1_796_500_120_000,
        is_outgoing: true,
        ..Default::default()
    };
    let peer_reply = MessageDto {
        msg_id: "7450000000102".into(),
        thread_id: "dm-relay".into(),
        sender_id: "peer-1".into(),
        sender_name: "Nam".into(),
        text: "Mình trả lời sau nè".into(),
        msg_type: "chat.text".into(),
        ts: 1_796_500_005_000,
        is_outgoing: false,
        ..Default::default()
    };
    store.upsert_messages_batch(&[skewed_out.clone(), peer_reply]).unwrap();

    let before = store.load_messages("dm-relay", None, 10).unwrap();
    assert_eq!(before[0].msg_id, "7450000000102");
    assert_eq!(before[1].msg_id, "7450000000101");

    let server_corrected = MessageDto {
        ts: 1_796_500_001_000,
        ..skewed_out
    };
    store.upsert_message(&server_corrected).unwrap();

    let after = store.load_messages("dm-relay", None, 10).unwrap();
    assert_eq!(after[0].msg_id, "7450000000101");
    assert_eq!(after[0].ts, 1_796_500_001_000);
    assert_eq!(after[1].msg_id, "7450000000102");
    assert_eq!(after[1].ts, 1_796_500_005_000);

    let recall_tombstone = MessageDto {
        msg_id: "7450000000101".into(),
        thread_id: "dm-relay".into(),
        sender_id: "0".into(),
        sender_name: "Bạn".into(),
        text: "[Tin nhắn đã thu hồi]".into(),
        msg_type: "chat.undo".into(),
        ts: 1_796_500_999_000,
        is_outgoing: true,
        is_recalled: true,
        ..Default::default()
    };
    store.upsert_message(&recall_tombstone).unwrap();
    let recalled = store.get_message("dm-relay", "7450000000101").unwrap().unwrap();
    assert!(recalled.is_recalled);
    assert_eq!(recalled.ts, 1_796_500_001_000);

    let poll_msg = MessageDto {
        msg_id: "7450000000200".into(),
        thread_id: "g-relay".into(),
        sender_id: "0".into(),
        sender_name: "Bạn".into(),
        text: "Bình chọn: Ăn gì?".into(),
        msg_type: "chat.poll".into(),
        ts: 1_796_500_010_000,
        is_outgoing: true,
        ..Default::default()
    };
    store.upsert_message(&poll_msg).unwrap();
    let poll_update = MessageDto {
        ts: 1_796_500_555_000,
        ..poll_msg
    };
    store.upsert_message(&poll_update).unwrap();
    let stored_poll = store.get_message("g-relay", "7450000000200").unwrap().unwrap();
    assert_eq!(stored_poll.ts, 1_796_500_010_000);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn upsert_or_merge_reminder_deduplicates_both_orders_and_ecards_without_id() {
    let dir = std::env::temp_dir().join(format!(
        "teza_reminder_dedupe_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db = dir.join("history.db");

    {
        let mut store = MessageStore::open(&db).unwrap();
        let tid = "555666";
        let base_ts = 1_796_600_000_000i64;
        let due_ts = base_ts + 1_800_000;

        let syn_1 = MessageDto {
            msg_id: "rem-42".into(),
            thread_id: tid.into(),
            sender_id: "900001".into(),
            sender_name: "Bạn".into(),
            text: "Nhắc hẹn: Họp dự án".into(),
            msg_type: "chat.reminder".into(),
            ts: base_ts,
            is_outgoing: true,
            attachment_name: Some(format!(
                r#"teza-reminder:{{"title":"Họp dự án","startTime":{due_ts},"repeat":1,"reminderId":"42"}}"#
            )),
            ..Default::default()
        };
        let (saved_syn, updated_1, deleted_1) = store.upsert_or_merge_reminder_message(&syn_1).unwrap();
        assert_eq!(saved_syn.msg_id, "rem-42");
        assert!(!updated_1);
        assert!(deleted_1.is_empty());

        let real_ecard = MessageDto {
            msg_id: "8012345678901".into(),
            thread_id: tid.into(),
            sender_id: "900001".into(),
            sender_name: "Bạn".into(),
            text: "⏰ Họp dự án".into(),
            msg_type: "chat.reminder".into(),
            ts: base_ts + 1_200,
            is_outgoing: true,
            attachment_name: Some(
                r#"teza-reminder:{"title":"Họp dự án","startTime":0,"repeat":0,"reminderId":"","scheduleText":"Thứ Tư, 2 tháng 12 lúc 20:00"}"#
                    .into(),
            ),
            ..Default::default()
        };
        let (merged_real, updated_2, deleted_2) =
            store.upsert_or_merge_reminder_message(&real_ecard).unwrap();
        assert_eq!(merged_real.msg_id, "8012345678901");
        assert!(!updated_2);
        assert_eq!(deleted_2, vec!["rem-42".to_string()]);
        let meta = merged_real.attachment_name.as_deref().unwrap();
        assert!(meta.contains(r#""reminderId":"42""#));
        assert!(meta.contains(&format!(r#""startTime":{due_ts}"#)));
        assert!(meta.contains(r#""repeat":1"#));
        assert!(meta.contains("Thứ Tư, 2 tháng 12 lúc 20:00"));

        let rows = store.load_messages(tid, None, 20).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].msg_id, "8012345678901");

        let real_first = MessageDto {
            msg_id: "8012345678999".into(),
            thread_id: tid.into(),
            sender_id: "900001".into(),
            sender_name: "Bạn".into(),
            text: "Nhắc hẹn: Nộp báo cáo".into(),
            msg_type: "chat.reminder".into(),
            ts: base_ts + 60_000,
            is_outgoing: true,
            attachment_name: Some(
                r#"teza-reminder:{"title":"Nộp báo cáo","startTime":0,"repeat":0,"reminderId":"99"}"#
                    .into(),
            ),
            ..Default::default()
        };
        let _ = store.upsert_or_merge_reminder_message(&real_first).unwrap();

        let syn_late = MessageDto {
            msg_id: "rem-99".into(),
            thread_id: tid.into(),
            sender_id: "900001".into(),
            sender_name: "Bạn".into(),
            text: "Nhắc hẹn: Nộp báo cáo".into(),
            msg_type: "chat.reminder".into(),
            ts: base_ts + 60_500,
            is_outgoing: true,
            attachment_name: Some(format!(
                r#"teza-reminder:{{"title":"Nộp báo cáo","startTime":{due_ts},"repeat":2,"reminderId":"99"}}"#
            )),
            ..Default::default()
        };
        let (merged_late, updated_late, _) =
            store.upsert_or_merge_reminder_message(&syn_late).unwrap();
        assert_eq!(merged_late.msg_id, "8012345678999");
        assert!(updated_late);
        assert!(merged_late
            .attachment_name
            .as_deref()
            .unwrap()
            .contains(r#""repeat":2"#));

        let rows_after = store.load_messages(tid, None, 20).unwrap();
        assert_eq!(rows_after.len(), 2);
        assert!(rows_after.iter().all(|m| !m.msg_id.starts_with("rem-")));

        store
            .upsert_message(&MessageDto {
                msg_id: "rem-777".into(),
                thread_id: tid.into(),
                sender_id: "900001".into(),
                sender_name: "Bạn".into(),
                text: "Nhắc hẹn: Mua cà phê".into(),
                msg_type: "chat.reminder".into(),
                ts: base_ts + 300_000,
                is_outgoing: true,
                attachment_name: Some(format!(
                    r#"teza-reminder:{{"title":"Mua cà phê","startTime":{due_ts},"repeat":0,"reminderId":"777"}}"#
                )),
                ..Default::default()
            })
            .unwrap();
        store
            .upsert_message(&MessageDto {
                msg_id: "8012345679777".into(),
                thread_id: tid.into(),
                sender_id: "900001".into(),
                sender_name: "Bạn".into(),
                text: "⏰ Mua cà phê".into(),
                msg_type: "chat.reminder".into(),
                ts: base_ts + 301_000,
                is_outgoing: true,
                attachment_name: Some(
                    r#"teza-reminder:{"title":"Mua cà phê","startTime":0,"repeat":0,"reminderId":""}"#
                        .into(),
                ),
                ..Default::default()
            })
            .unwrap();
        assert!(store.has_synthetic_reminder_messages(tid).unwrap());
        let removed = store.dedupe_duplicate_reminder_messages_in_thread(tid).unwrap();
        assert_eq!(removed, 1);
        assert!(!store.has_synthetic_reminder_messages(tid).unwrap());
        let healed = store.get_message(tid, "8012345679777").unwrap().unwrap();
        assert!(healed
            .attachment_name
            .as_deref()
            .unwrap()
            .contains(r#""reminderId":"777""#));
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn miniapps_installs_permissions_and_group_drivers_crud() {
    let store = MessageStore::open(Path::new(":memory:")).expect("open in-memory store");

    let manifest_v1 = r#"{"schemaVersion":1,"id":"vn.teza.notes","name":"Notes","version":"1.0.0"}"#;
    let manifest_v2 = r#"{"schemaVersion":1,"id":"vn.teza.notes","name":"Notes","version":"1.1.0"}"#;
    let sha_v1 = "aa11bb22aa11bb22aa11bb22aa11bb22aa11bb22aa11bb22aa11bb22aa11bb22";
    let sha_v2 = "cc33dd44cc33dd44cc33dd44cc33dd44cc33dd44cc33dd44cc33dd44cc33dd44";
    let inserted = store
        .upsert_miniapp_install(&MiniAppInstallRecord {
            app_id: "vn.teza.notes".into(),
            version: "1.0.0".into(),
            sha256: sha_v1.to_uppercase(),
            scope: "personal".into(),
            source: "builtin".into(),
            manifest_json: manifest_v1.into(),
            enabled: true,
            installed_at: 1_700_000_100_000,
            updated_at: 1_700_000_100_000,
        })
        .unwrap();
    assert_eq!(inserted.sha256, sha_v1);
    assert!(inserted.enabled);
    assert_eq!(inserted.installed_at, 1_700_000_100_000);

    let updated = store
        .upsert_miniapp_install(&MiniAppInstallRecord {
            app_id: "vn.teza.notes".into(),
            version: "1.1.0".into(),
            sha256: sha_v2.into(),
            scope: "both".into(),
            source: "local".into(),
            manifest_json: manifest_v2.into(),
            enabled: true,
            installed_at: 1_700_999_999_999,
            updated_at: 1_700_000_200_000,
        })
        .unwrap();
    assert_eq!(updated.version, "1.1.0");
    assert_eq!(updated.scope, "both");
    assert_eq!(updated.installed_at, 1_700_000_100_000);
    assert_eq!(updated.updated_at, 1_700_000_200_000);

    assert!(store.set_miniapp_enabled("vn.teza.notes", false).unwrap());
    assert!(!store.set_miniapp_enabled("vn.teza.nonexistent", true).unwrap());
    let fetched = store.get_miniapp_install("vn.teza.notes").unwrap().unwrap();
    assert!(!fetched.enabled);
    assert_eq!(store.list_miniapp_installs().unwrap().len(), 1);

    assert!(store
        .upsert_miniapp_install(&MiniAppInstallRecord {
            scope: "invalid_scope".into(),
            ..inserted.clone()
        })
        .is_err());
    assert!(store
        .upsert_miniapp_install(&MiniAppInstallRecord {
            manifest_json: "{not json".into(),
            ..inserted.clone()
        })
        .is_err());
    for bad_sha in [
        "AA11BB22",
        "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcde",
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0",
    ] {
        assert!(
            store
                .upsert_miniapp_install(&MiniAppInstallRecord {
                    sha256: bad_sha.into(),
                    ..inserted.clone()
                })
                .is_err(),
            "malformed sha256 {bad_sha:?} must be rejected"
        );
    }

    store
        .set_miniapp_permission("vn.teza.notes", None, "messages:read_recent", MINIAPP_PERMISSION_DENY)
        .unwrap();
    store
        .set_miniapp_permission(
            "vn.teza.notes",
            Some("thread-1"),
            "messages:read_recent",
            MINIAPP_PERMISSION_ALLOW,
        )
        .unwrap();
    store
        .set_miniapp_permission("vn.teza.notes", None, "thread:context", MINIAPP_PERMISSION_ALLOW)
        .unwrap();

    let eff_t1 = store
        .resolve_miniapp_permission("vn.teza.notes", Some("thread-1"), "messages:read_recent")
        .unwrap()
        .unwrap();
    assert_eq!(eff_t1.decision, MINIAPP_PERMISSION_ALLOW);
    assert_eq!(eff_t1.thread_id, "thread-1");

    let eff_t2 = store
        .resolve_miniapp_permission("vn.teza.notes", Some("thread-2"), "messages:read_recent")
        .unwrap()
        .unwrap();
    assert_eq!(eff_t2.decision, MINIAPP_PERMISSION_DENY);
    assert_eq!(eff_t2.thread_id, "");

    assert_eq!(store.list_miniapp_permissions("vn.teza.notes", None).unwrap().len(), 3);
    assert_eq!(store.list_miniapp_permissions("vn.teza.notes", Some("")).unwrap().len(), 2);
    assert_eq!(store.list_miniapp_permissions("vn.teza.notes", Some("thread-1")).unwrap().len(), 1);
    assert!(store
        .set_miniapp_permission("vn.teza.notes", None, "thread:context", "maybe")
        .is_err());

    store
        .set_miniapp_kv("vn.teza.notes", Some("thread-1"), "draft", r#"{"ok":true}"#)
        .unwrap();
    assert!(store.delete_miniapp_install("vn.teza.notes", true).unwrap());
    assert!(store.get_miniapp_install("vn.teza.notes").unwrap().is_none());
    assert!(store.list_miniapp_permissions("vn.teza.notes", None).unwrap().is_empty());
    assert!(store.list_miniapp_kv("vn.teza.notes", Some("thread-1"), None).unwrap().is_empty());

    let def_drv = store.get_or_default_miniapp_group_driver("grp-100").unwrap();
    assert_eq!(def_drv.driver_kind, MINIAPP_DRIVER_ZALO_NATIVE);
    assert_eq!(def_drv.updated_at, 0);

    let saved_drv = store
        .set_miniapp_group_driver(&MiniAppGroupDriverConfig {
            group_id: "grp-100".into(),
            driver_kind: MINIAPP_DRIVER_SHARED_FOLDER.into(),
            shared_folder_path: r"\\NAS\TezaApps".into(),
            hub_url: String::new(),
            updated_at: 0,
        })
        .unwrap();
    assert_eq!(saved_drv.driver_kind, MINIAPP_DRIVER_SHARED_FOLDER);
    assert_eq!(saved_drv.shared_folder_path, r"\\NAS\TezaApps");
    assert!(saved_drv.updated_at > 0);
    assert_eq!(
        store.get_miniapp_group_driver("grp-100").unwrap().unwrap(),
        saved_drv
    );
    assert_eq!(store.list_miniapp_group_drivers().unwrap().len(), 1);
    assert!(store
        .set_miniapp_group_driver(&MiniAppGroupDriverConfig {
            group_id: "grp-100".into(),
            driver_kind: "ftp_unknown".into(),
            shared_folder_path: String::new(),
            hub_url: String::new(),
            updated_at: 0,
        })
        .is_err());
    assert!(store.delete_miniapp_group_driver("grp-100").unwrap());
    assert!(store.get_miniapp_group_driver("grp-100").unwrap().is_none());
}

#[test]
fn miniapps_local_kv_enforces_per_app_and_per_thread_isolation() {
    let store = MessageStore::open(Path::new(":memory:")).expect("open in-memory store");

    store
        .set_miniapp_kv("vn.teza.notes", None, "note:1", r#"{"scope":"global"}"#)
        .unwrap();
    store
        .set_miniapp_kv("vn.teza.notes", Some("thread-A"), "note:1", r#"{"scope":"A"}"#)
        .unwrap();
    store
        .set_miniapp_kv("vn.teza.notes", Some("thread-A"), "note_2", r#"{"scope":"A2"}"#)
        .unwrap();
    store
        .set_miniapp_kv("vn.teza.notes", Some("thread-A"), "NOTE:3", r#"{"scope":"upper"}"#)
        .unwrap();
    store
        .set_miniapp_kv("vn.teza.notes", Some("thread-B"), "note:1", r#"{"scope":"B"}"#)
        .unwrap();
    store
        .set_miniapp_kv("vn.teza.quote", Some("thread-A"), "note:1", r#"{"app":"quote"}"#)
        .unwrap();

    assert_eq!(
        store.get_miniapp_kv("vn.teza.notes", None, "note:1").unwrap().unwrap().value_json,
        r#"{"scope":"global"}"#
    );
    assert_eq!(
        store.get_miniapp_kv("vn.teza.notes", Some("thread-A"), "note:1").unwrap().unwrap().value_json,
        r#"{"scope":"A"}"#
    );
    assert_eq!(
        store.get_miniapp_kv("vn.teza.notes", Some("thread-B"), "note:1").unwrap().unwrap().value_json,
        r#"{"scope":"B"}"#
    );
    assert_eq!(
        store.get_miniapp_kv("vn.teza.quote", Some("thread-A"), "note:1").unwrap().unwrap().value_json,
        r#"{"app":"quote"}"#
    );

    let colon_pref = store
        .list_miniapp_kv("vn.teza.notes", Some("thread-A"), Some("note:"))
        .unwrap();
    assert_eq!(colon_pref.len(), 1);
    assert_eq!(colon_pref[0].key, "note:1");

    let underscore_pref = store
        .list_miniapp_kv("vn.teza.notes", Some("thread-A"), Some("note_"))
        .unwrap();
    assert_eq!(underscore_pref.len(), 1);
    assert_eq!(underscore_pref[0].key, "note_2");

    let cleared = store.clear_miniapp_kv("vn.teza.notes", Some("thread-A")).unwrap();
    assert_eq!(cleared, 3);
    assert!(store.list_miniapp_kv("vn.teza.notes", Some("thread-A"), None).unwrap().is_empty());
    assert!(store.get_miniapp_kv("vn.teza.notes", None, "note:1").unwrap().is_some());
    assert!(store.get_miniapp_kv("vn.teza.notes", Some("thread-B"), "note:1").unwrap().is_some());
    assert!(store.get_miniapp_kv("vn.teza.quote", Some("thread-A"), "note:1").unwrap().is_some());

    assert!(store
        .set_miniapp_kv("vn.teza.notes", None, "bad", "not valid json")
        .is_err());
}

#[test]
fn miniapps_group_bindings_approval_rejection_revocation_and_sha256_lock() {
    let store = MessageStore::open(Path::new(":memory:")).expect("open in-memory store");
    let manifest = r#"{"schemaVersion":1,"id":"vn.teza.overtime","name":"Đăng ký tăng ca","version":"1.0.0","scope":"group"}"#;
    let good_sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    let pending = store
        .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
            group_id: "g-hr".into(),
            app_id: "vn.teza.overtime".into(),
            version: "1.0.0".into(),
            sha256: good_sha.to_uppercase(),
            status: MINIAPP_BINDING_PENDING.into(),
            submitted_by: "u-member-1".into(),
            approved_by: String::new(),
            reject_reason: String::new(),
            manifest_json: manifest.into(),
            package_path: "groups/g-hr/pending/overtime.teza-app".into(),
            created_at: 1_700_000_000_000,
            updated_at: 1_700_000_000_000,
        })
        .unwrap();
    assert_eq!(pending.status, MINIAPP_BINDING_PENDING);
    assert_eq!(pending.sha256, good_sha);

    let bad_err = store
        .approve_miniapp_group_binding(
            "g-hr",
            "vn.teza.overtime",
            "1.0.0",
            "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
            "u-admin-1",
        )
        .unwrap_err();
    assert!(bad_err.to_string().contains("SHA-256"));
    let still_pending = store
        .get_miniapp_group_binding("g-hr", "vn.teza.overtime", "1.0.0")
        .unwrap()
        .unwrap();
    assert_eq!(still_pending.status, MINIAPP_BINDING_PENDING);
    assert!(still_pending.approved_by.is_empty());

    let rejected = store
        .reject_miniapp_group_binding(
            "g-hr",
            "vn.teza.overtime",
            "1.0.0",
            "Cần bỏ quyền net:fetch trước khi duyệt",
        )
        .unwrap();
    assert_eq!(rejected.status, MINIAPP_BINDING_REJECTED);
    assert!(rejected.approved_by.is_empty());
    assert_eq!(rejected.reject_reason, "Cần bỏ quyền net:fetch trước khi duyệt");

    let approved = store
        .approve_miniapp_group_binding(
            "g-hr",
            "vn.teza.overtime",
            "1.0.0",
            good_sha,
            "u-admin-1",
        )
        .unwrap();
    assert_eq!(approved.status, MINIAPP_BINDING_APPROVED);
    assert_eq!(approved.approved_by, "u-admin-1");
    assert!(approved.reject_reason.is_empty());
    assert_eq!(approved.created_at, 1_700_000_000_000);

    assert!(store
        .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
            version: "1.0.1".into(),
            status: MINIAPP_BINDING_APPROVED.into(),
            approved_by: String::new(),
            ..approved.clone()
        })
        .is_err());

    let tampered_sha = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    assert!(store
        .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
            sha256: tampered_sha.into(),
            ..approved.clone()
        })
        .is_err());

    assert!(store
        .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
            status: MINIAPP_BINDING_PENDING.into(),
            approved_by: String::new(),
            ..approved.clone()
        })
        .is_err());

    let still_approved = store
        .get_miniapp_group_binding("g-hr", "vn.teza.overtime", "1.0.0")
        .unwrap()
        .unwrap();
    assert_eq!(still_approved.status, MINIAPP_BINDING_APPROVED);
    assert_eq!(still_approved.sha256, good_sha);
    assert_eq!(still_approved.approved_by, "u-admin-1");

    let cached = store
        .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
            package_path: "groups/g-hr/approved/overtime-1.0.0.teza-app".into(),
            ..approved.clone()
        })
        .unwrap();
    assert_eq!(cached.package_path, "groups/g-hr/approved/overtime-1.0.0.teza-app");

    let v101 = store
        .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
            version: "1.0.1".into(),
            sha256: tampered_sha.into(),
            status: MINIAPP_BINDING_PENDING.into(),
            approved_by: String::new(),
            ..approved.clone()
        })
        .unwrap();
    assert_eq!(v101.version, "1.0.1");
    assert_eq!(v101.status, MINIAPP_BINDING_PENDING);

    assert!(store
        .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
            version: "1.0.2".into(),
            sha256: "not-a-sha256".into(),
            status: MINIAPP_BINDING_PENDING.into(),
            approved_by: String::new(),
            ..approved.clone()
        })
        .is_err());
    assert!(store
        .approve_miniapp_group_binding("g-hr", "vn.teza.overtime", "1.0.1", "shorthex", "u-admin-1")
        .is_err());

    assert_eq!(
        store.list_miniapp_group_bindings("g-hr", Some(MINIAPP_BINDING_APPROVED)).unwrap().len(),
        1
    );
    assert_eq!(
        store.list_miniapp_group_bindings("g-hr", Some(MINIAPP_BINDING_PENDING)).unwrap().len(),
        1
    );

    let revoked = store
        .revoke_miniapp_group_binding("g-hr", "vn.teza.overtime", "1.0.0", "Ngừng dùng bản cũ")
        .unwrap();
    assert_eq!(revoked.status, MINIAPP_BINDING_REVOKED);
    assert!(revoked.approved_by.is_empty());
    assert_eq!(revoked.reject_reason, "Ngừng dùng bản cũ");

    let removed = store
        .delete_miniapp_group_bindings_for_app("g-hr", "vn.teza.overtime")
        .unwrap();
    assert_eq!(removed, 2);
    assert!(store.list_miniapp_group_bindings("g-hr", None).unwrap().is_empty());
}

#[test]
fn existing_v5_encrypted_db_migrates_miniapp_tables_safely_on_reopen() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-miniapp-v5-mig-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("uid123_history.db");

    {
        let store = MessageStore::open(&db_path).expect("open fresh v5 store");
        store
            .upsert_thread(&ThreadDto {
                id: "t-keep".into(),
                title: "Phòng Hành Chính".into(),
                avatar: String::new(),
                kind: ThreadKind::Group,
                last_preview: "Xin chào".into(),
                last_ts: 1_700_000_500_000,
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
                original_name: String::new(),
                alias: String::new(),
                birthday_sdob: String::new(),
            })
            .unwrap();
        store
            .conn
            .execute_batch(
                "DROP TABLE main.miniapp_installs;
                 DROP TABLE main.miniapp_permissions;
                 DROP TABLE main.miniapp_local_kv;
                 DROP TABLE main.miniapp_group_bindings;
                 DROP TABLE main.miniapp_group_drivers;
                 DELETE FROM main.store_meta WHERE k = 'migrated_v5_miniapp_tables_v1';",
            )
            .expect("simulate pre-miniapps v5 DB");
    }

    let secret_kv_marker = "MINIAPP_SECRET_OVERTIME_PAYLOAD_991188";
    {
        let reopened = MessageStore::open(&db_path).expect("reopen and migrate miniapp tables");
        let threads = reopened.list_threads(FolderFilter::All).unwrap();
        assert_eq!(
            threads.iter().find(|t| t.id == "t-keep").map(|t| t.title.as_str()),
            Some("Phòng Hành Chính")
        );
        let sentinel: Option<String> = reopened
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = 'migrated_v5_miniapp_tables_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()
            .unwrap();
        assert_eq!(sentinel.as_deref(), Some("1"));

        reopened
            .set_miniapp_kv(
                "vn.teza.notes",
                Some("t-keep"),
                "secret_note",
                &format!(r#"{{"body":"{secret_kv_marker}"}}"#),
            )
            .unwrap();
    }

    {
        let fast_reopened = MessageStore::open(&db_path).expect("fast-path reopen");
        let entry = fast_reopened
            .get_miniapp_kv("vn.teza.notes", Some("t-keep"), "secret_note")
            .unwrap()
            .unwrap();
        assert!(entry.value_json.contains(secret_kv_marker));
    }
    assert_split_v5_encrypted_on_disk(&db_path, &[secret_kv_marker, "Phòng Hành Chính"]);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn upsert_messages_batch_returning_persisted_and_preview_gap_detection() {
    let dir = std::env::temp_dir().join(format!(
        "teza_msg_sync_batch_gap_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("history.db");
    let mut store = MessageStore::open(&db_path).expect("open store");

    let mk_thread = |id: &str, last_ts: i64| ThreadDto {
        id: id.into(),
        title: format!("User {id}"),
        avatar: String::new(),
        kind: ThreadKind::Direct,
        last_preview: "Tin mới".into(),
        last_ts,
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
        original_name: String::new(),
        alias: String::new(),
        birthday_sdob: String::new(),
    };
    let mk_msg = |tid: &str, mid: &str, text: &str, ts: i64| MessageDto {
        msg_id: mid.into(),
        cli_msg_id: None,
        thread_id: tid.into(),
        sender_id: tid.into(),
        sender_name: "An".into(),
        text: text.into(),
        msg_type: "chat.text".into(),
        ts,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    };

    store.upsert_thread(&mk_thread("t-batch", 1_765_000_050_000)).unwrap();
    store
        .conn
        .execute(
            "INSERT INTO thread_clear_watermarks (thread_id, cleared_before_ts)
             VALUES (?1, ?2)",
            params!["t-batch", 1_765_000_020_000_i64],
        )
        .unwrap();
    store
        .conn
        .execute(
            "INSERT INTO gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts)
             VALUES (?1, ?2, ?3, ?4)",
            params!["t-batch", "m-del", 1_765_000_035_000_i64, 1_765_000_035_000_i64],
        )
        .unwrap();

    let batch = vec![
        mk_msg("t-batch", "m-old", "Before clear watermark", 1_765_000_010_000),
        mk_msg("t-batch", "m-del", "Tombstoned message", 1_765_000_030_000),
        mk_msg("t-batch", "m-ok", "Surviving message", 1_765_000_040_000),
    ];
    let (persisted, orphans) = store
        .upsert_messages_batch_returning_persisted(&batch)
        .unwrap();
    assert!(orphans.is_empty());
    assert_eq!(persisted.len(), 1);
    assert!(persisted.contains(&("t-batch".to_string(), "m-ok".to_string())));
    assert!(store.get_message("t-batch", "m-ok").unwrap().is_some());
    assert!(store.get_message("t-batch", "m-old").unwrap().is_none());
    assert!(store.get_message("t-batch", "m-del").unwrap().is_none());

    assert!(store.has_thread_preview_message_gap("t-batch").unwrap());

    let recovered = store
        .insert_missing_messages_batch(&[mk_msg(
            "t-batch",
            "m-new",
            "Recovered preview message",
            1_765_000_050_000,
        )])
        .unwrap();
    assert_eq!(recovered.len(), 1);
    assert!(!store.has_thread_preview_message_gap("t-batch").unwrap());

    store.upsert_thread(&mk_thread("t-cleared", 1_765_000_015_000)).unwrap();
    store
        .conn
        .execute(
            "INSERT INTO thread_clear_watermarks (thread_id, cleared_before_ts)
             VALUES (?1, ?2)",
            params!["t-cleared", 1_765_000_020_000_i64],
        )
        .unwrap();
    assert!(!store.has_thread_preview_message_gap("t-cleared").unwrap());

    store.upsert_thread(&mk_thread("t-tomb", 1_765_000_060_000)).unwrap();
    store
        .conn
        .execute(
            "INSERT INTO gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts)
             VALUES (?1, ?2, ?3, ?4)",
            params!["t-tomb", "m-gone", 1_765_000_060_000_i64, 1_765_000_060_000_i64],
        )
        .unwrap();
    assert!(!store.has_thread_preview_message_gap("t-tomb").unwrap());

    store.upsert_thread(&mk_thread("t-tomb", 1_765_000_070_000)).unwrap();
    assert!(store.has_thread_preview_message_gap("t-tomb").unwrap());

    store.upsert_thread(&mk_thread("t-fault", 1_765_000_090_000)).unwrap();
    store
        .conn
        .execute_batch(
            "CREATE TRIGGER hist.reject_bad_msg BEFORE INSERT ON messages
             WHEN NEW.msg_id = 'bad-row'
             BEGIN
                 SELECT RAISE(ABORT, 'simulated bad row');
             END;",
        )
        .unwrap();
    let faulty_batch = vec![
        mk_msg("t-fault", "good-1", "Good 1", 1_765_000_081_000),
        mk_msg("t-fault", "bad-row", "Bad", 1_765_000_082_000),
        mk_msg("t-fault", "good-2", "Good 2", 1_765_000_083_000),
    ];
    assert!(store
        .upsert_messages_batch_returning_persisted(&faulty_batch)
        .is_err());
    assert!(store.get_message("t-fault", "good-1").unwrap().is_none());
    let mut fallback_persisted = std::collections::HashSet::new();
    for item in &faulty_batch {
        if let Ok((true, _)) = store.upsert_message_returning_persisted(item) {
            fallback_persisted.insert(item.msg_id.clone());
        }
    }
    assert_eq!(fallback_persisted.len(), 2);
    assert!(fallback_persisted.contains("good-1"));
    assert!(fallback_persisted.contains("good-2"));
    assert!(store.get_message("t-fault", "good-1").unwrap().is_some());
    assert!(store.get_message("t-fault", "good-2").unwrap().is_some());
    assert!(store.get_message("t-fault", "bad-row").unwrap().is_none());

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn existing_v5_encrypted_db_migrates_original_name_alias_and_group_member_index_on_reopen() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-b7-v5-mig-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("uid777_history.db");

    {
        let store = MessageStore::open(&db_path).expect("open fresh v5 store");
        store
            .upsert_thread(&ThreadDto {
                id: "1001".into(),
                title: "Nguyễn Văn An".into(),
                kind: ThreadKind::Direct,
                last_preview: "Chào bạn".into(),
                last_ts: 1_765_000_100_000,
                ..Default::default()
            })
            .unwrap();
        store
            .conn
            .execute_batch(
                "DROP TABLE main.group_member_index;
                 ALTER TABLE main.threads RENAME TO threads_old;
                 CREATE TABLE main.threads (
                     id TEXT PRIMARY KEY,
                     title TEXT NOT NULL,
                     title_norm TEXT NOT NULL DEFAULT '',
                     avatar TEXT NOT NULL DEFAULT '',
                     kind TEXT NOT NULL DEFAULT 'direct',
                     last_preview TEXT NOT NULL DEFAULT '',
                     last_ts INTEGER NOT NULL DEFAULT 0,
                     unread_count INTEGER NOT NULL DEFAULT 0,
                     is_pinned INTEGER NOT NULL DEFAULT 0,
                     is_muted INTEGER NOT NULL DEFAULT 0,
                     last_read_in_ts INTEGER NOT NULL DEFAULT 0,
                     peer_read_ts INTEGER NOT NULL DEFAULT 0,
                     muted_until_ts INTEGER NOT NULL DEFAULT 0,
                     is_archived INTEGER NOT NULL DEFAULT 0,
                     is_hidden INTEGER NOT NULL DEFAULT 0,
                     is_low_priority INTEGER NOT NULL DEFAULT 0
                 );
                 INSERT INTO main.threads (id, title, title_norm, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority)
                 SELECT id, title, title_norm, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority
                 FROM main.threads_old;
                 DROP TABLE main.threads_old;
                 DELETE FROM main.store_meta WHERE k = 'migrated_v5_contacts_index_v1';",
            )
            .expect("simulate pre-B7 v5 DB");
    }

    let secret_alias = "BIET_DANH_SECRET_B7_992211";
    {
        let reopened = MessageStore::open(&db_path).expect("reopen and migrate B7 schema");
        let t = reopened.get_thread_by_id("1001").unwrap().expect("existing thread preserved");
        assert_eq!(t.title, "Nguyễn Văn An");
        assert_eq!(t.original_name, "");
        assert_eq!(t.alias, "");

        let aliased = reopened.set_thread_alias("1001", secret_alias).unwrap().unwrap();
        assert_eq!(aliased.title, secret_alias);
        assert_eq!(aliased.alias, secret_alias);
        assert_eq!(aliased.original_name, "Nguyễn Văn An");

        reopened
            .replace_group_member_index("g88001", &["1001_0".into(), "1002_1".into()])
            .unwrap();
        let found = reopened.find_groups_by_member_uids(&["1001".into()]).unwrap();
        assert_eq!(found.get("1001"), Some(&vec!["88001".to_string()]));

        let sentinel: Option<String> = reopened
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = 'migrated_v5_contacts_index_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()
            .unwrap();
        assert_eq!(sentinel.as_deref(), Some("1"));
    }

    {
        let reopened = MessageStore::open(&db_path).expect("fast-path reopen");
        reopened
            .conn
            .execute("DROP TABLE main.group_member_index", [])
            .unwrap();
    }
    {
        let healed = MessageStore::open(&db_path).expect("belt-and-suspenders reopen");
        let tbl_exists: i64 = healed
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = 'group_member_index')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tbl_exists, 1);
        let t = healed.get_thread_by_id("1001").unwrap().unwrap();
        assert_eq!(t.alias, secret_alias);
        assert_eq!(t.original_name, "Nguyễn Văn An");
    }

    assert_split_v5_encrypted_on_disk(&db_path, &[secret_alias, "Nguyễn Văn An"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn thread_original_name_and_alias_upsert_and_set_thread_alias_roundtrip() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-alias-rt-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("alias_rt.db");
    let store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "2001".into(),
            title: "Trần Minh".into(),
            original_name: "Trần Minh".into(),
            alias: "Sếp Minh".into(),
            kind: ThreadKind::Direct,
            last_ts: 1_765_000_010_000,
            ..Default::default()
        })
        .unwrap();
    let row = store.get_thread_by_id("2001").unwrap().unwrap();
    assert_eq!(row.title, "Sếp Minh");
    assert_eq!(row.alias, "Sếp Minh");
    assert_eq!(row.original_name, "Trần Minh");

    store
        .upsert_thread(&ThreadDto {
            id: "2001".into(),
            title: "2001".into(),
            original_name: "2001".into(),
            alias: String::new(),
            kind: ThreadKind::Direct,
            last_ts: 1_765_000_020_000,
            ..Default::default()
        })
        .unwrap();
    let row2 = store.get_thread_by_id("2001").unwrap().unwrap();
    assert_eq!(row2.title, "Sếp Minh");
    assert_eq!(row2.alias, "Sếp Minh");
    assert_eq!(row2.original_name, "Trần Minh");

    assert!(store
        .upsert_thread_profile_meta("2001", "Trần Quốc Minh", "https://s160-ava-talk.zadn.vn/m.jpg")
        .unwrap());
    let row3 = store.get_thread_by_id("2001").unwrap().unwrap();
    assert_eq!(row3.title, "Sếp Minh");
    assert_eq!(row3.alias, "Sếp Minh");
    assert_eq!(row3.original_name, "Trần Quốc Minh");

    let renamed = store.set_thread_alias("2001", "Anh Minh CTO").unwrap().unwrap();
    assert_eq!(renamed.title, "Anh Minh CTO");
    assert_eq!(renamed.alias, "Anh Minh CTO");
    assert_eq!(renamed.original_name, "Trần Quốc Minh");

    let cleared = store.set_thread_alias("2001", "   ").unwrap().unwrap();
    assert_eq!(cleared.title, "Trần Quốc Minh");
    assert_eq!(cleared.alias, "");
    assert_eq!(cleared.original_name, "Trần Quốc Minh");

    let listed = store.list_threads(FolderFilter::Direct).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].original_name, "Trần Quốc Minh");
    assert_eq!(listed[0].alias, "");

    assert!(store.set_thread_alias("does-not-exist", "X").unwrap().is_none());

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn group_member_index_replace_find_reader_and_delete_cleanup() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-gmi-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("gmi.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "5001".into(),
            title: "Nhóm Cũ".into(),
            kind: ThreadKind::Group,
            last_ts: 1_765_000_010_000,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "5002".into(),
            title: "Nhóm Mới".into(),
            kind: ThreadKind::Group,
            last_ts: 1_765_000_090_000,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "5003".into(),
            title: "Nhóm Ghim".into(),
            kind: ThreadKind::Group,
            last_ts: 1_765_000_005_000,
            is_pinned: true,
            ..Default::default()
        })
        .unwrap();

    store
        .replace_group_member_index("g5001", &["1001_0".into(), "1002_3".into(), "1001_5".into()])
        .unwrap();
    store
        .replace_group_member_index("5002", &["1001".into(), "1003_0".into()])
        .unwrap();
    store
        .replace_group_member_index("group_5003", &["1001_2".into()])
        .unwrap();

    let found = store
        .find_groups_by_member_uids(&["1001_0".into(), "1002".into(), "9999".into()])
        .unwrap();
    assert_eq!(
        found.get("1001"),
        Some(&vec!["5003".to_string(), "5002".to_string(), "5001".to_string()])
    );
    assert_eq!(found.get("1002"), Some(&vec!["5001".to_string()]));
    assert!(!found.contains_key("9999"));

    store
        .replace_group_member_index("5001", &["1004_0".into()])
        .unwrap();
    let found_after_replace = store
        .find_groups_by_member_uids(&["1001".into(), "1002".into(), "1004".into()])
        .unwrap();
    assert_eq!(
        found_after_replace.get("1001"),
        Some(&vec!["5003".to_string(), "5002".to_string()])
    );
    assert!(!found_after_replace.contains_key("1002"));
    assert_eq!(found_after_replace.get("1004"), Some(&vec!["5001".to_string()]));

    let reader = store.create_reader().unwrap();
    let from_reader = reader
        .find_groups_by_member_uids(&["1001".into(), "1004".into()])
        .unwrap();
    assert_eq!(
        from_reader.get("1001"),
        Some(&vec!["5003".to_string(), "5002".to_string()])
    );
    assert_eq!(from_reader.get("1004"), Some(&vec!["5001".to_string()]));

    store.delete_thread("5002").unwrap();
    let after_delete = store.find_groups_by_member_uids(&["1001".into()]).unwrap();
    assert_eq!(after_delete.get("1001"), Some(&vec!["5003".to_string()]));

    drop(reader);
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

fn phase3_temp_dir(label: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-{label}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

#[test]
fn quick_messages_encrypted_cache_crud_and_reader() {
    use crate::chat::{QuickMessageItemDto, QuickMessageListDto, QuickMessageMediaItemDto};

    let dir = phase3_temp_dir("quick_messages_cache");
    let db_path = dir.join("history.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    let empty = store.get_quick_messages().unwrap();
    assert_eq!(empty.version, 0);
    assert!(empty.items.is_empty());

    let item1 = QuickMessageItemDto {
        id: 101,
        keyword: "chao".into(),
        title: "Xin chào quý khách hàng bí mật".into(),
        msg_type: 0,
        created_time: 1_765_000_001_000,
        last_modified: 1_765_000_002_000,
        media_items: Vec::new(),
    };
    let item2 = QuickMessageItemDto {
        id: 102,
        keyword: "banggia".into(),
        title: "Bảng giá mới nhất".into(),
        msg_type: 1,
        created_time: 1_765_000_003_000,
        last_modified: 1_765_000_005_000,
        media_items: vec![QuickMessageMediaItemDto {
            media_type: 0,
            photo_id: Some(778899),
            title: "price.jpg".into(),
            width: 800,
            height: 600,
            preview_thumb: "https://cdn.zalo.me/thumb.jpg".into(),
            raw_url: "https://cdn.zalo.me/raw.jpg".into(),
            thumb_url: "https://cdn.zalo.me/thumb.jpg".into(),
            normal_url: "https://cdn.zalo.me/normal.jpg".into(),
            hd_url: "https://cdn.zalo.me/hd.jpg".into(),
        }],
    };

    store
        .replace_quick_messages(&QuickMessageListDto {
            version: 12,
            items: vec![item1.clone(), item2.clone()],
        })
        .unwrap();

    let fetched = store.get_quick_messages().unwrap();
    assert_eq!(fetched.version, 12);
    assert_eq!(fetched.items.len(), 2);
    assert_eq!(fetched.items[0].id, 102);
    assert_eq!(fetched.items[0].media_items.len(), 1);
    assert_eq!(fetched.items[0].media_items[0].photo_id, Some(778899));
    assert_eq!(fetched.items[1].id, 101);

    let single = store.get_quick_message_by_id(101).unwrap().unwrap();
    assert_eq!(single.keyword, "chao");

    let mut updated1 = item1.clone();
    updated1.title = "Xin chào cập nhật".into();
    updated1.last_modified = 1_765_000_010_000;
    let after_upsert = store
        .upsert_quick_message_items(&[updated1], Some(13))
        .unwrap();
    assert_eq!(after_upsert.version, 13);
    assert_eq!(after_upsert.items[0].id, 101);
    assert_eq!(after_upsert.items[0].title, "Xin chào cập nhật");

    let reader = store.create_reader().unwrap();
    let from_reader = reader.get_quick_messages().unwrap();
    assert_eq!(from_reader.version, 13);
    assert_eq!(from_reader.items.len(), 2);

    let after_del = store.delete_quick_message_items(&[102], Some(14)).unwrap();
    assert_eq!(after_del.version, 14);
    assert_eq!(after_del.items.len(), 1);
    assert_eq!(after_del.items[0].id, 101);
    assert!(store.get_quick_message_by_id(102).unwrap().is_none());

    drop(reader);
    drop(store);

    let (meta_path, _) = split_db_paths_for(&db_path);
    let raw_bytes = std::fs::read(&meta_path).unwrap();
    assert!(
        !raw_bytes
            .windows("Xin chào cập nhật".len())
            .any(|w| w == "Xin chào cập nhật".as_bytes()),
        "quick_messages payload must be encrypted at rest"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn thread_ttl_persistence_sync_and_expired_message_purge() {
    let dir = phase3_temp_dir("thread_ttl_and_purge");
    let db_path = dir.join("history.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "u100".into(),
            title: "An".into(),
            kind: ThreadKind::Direct,
            last_preview: "init".into(),
            last_ts: 1_000_000,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "g200".into(),
            title: "Team".into(),
            kind: ThreadKind::Group,
            last_preview: "init".into(),
            last_ts: 1_000_000,
            ..Default::default()
        })
        .unwrap();

    assert_eq!(store.get_thread_ttl("u100").unwrap(), 0);
    store.set_thread_ttl("u100", 3_600_000).unwrap();
    assert_eq!(store.get_thread_ttl("u100").unwrap(), 3_600_000);

    store
        .upsert_thread(&ThreadDto {
            id: "u100".into(),
            title: "An Updated".into(),
            kind: ThreadKind::Direct,
            last_preview: "new preview".into(),
            last_ts: 1_000_500,
            ttl_ms: 0,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(store.get_thread_ttl("u100").unwrap(), 3_600_000);
    assert_eq!(
        store.get_thread_by_id("u100").unwrap().unwrap().ttl_ms,
        3_600_000
    );

    let mut remote = std::collections::HashMap::new();
    remote.insert("200".to_string(), 86_400_000_i64);
    let changed = store.sync_threads_ttl_map(&remote).unwrap();
    assert!(changed.iter().any(|(id, ttl)| id == "g200" && *ttl == 86_400_000));
    assert!(changed.iter().any(|(id, ttl)| id == "u100" && *ttl == 0));
    assert_eq!(store.get_thread_ttl("g200").unwrap(), 86_400_000);
    assert_eq!(store.get_thread_ttl("u100").unwrap(), 0);

    let active_ttls = store.list_thread_ttls().unwrap();
    assert_eq!(active_ttls.get("g200"), Some(&86_400_000));
    assert!(!active_ttls.contains_key("u100"));

    let now_ms: i64 = Utc::now().timestamp_millis();
    store
        .upsert_message(&MessageDto {
            msg_id: "m-perm".into(),
            thread_id: "g200".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Tin nhắn vĩnh viễn giữ lại".into(),
            msg_type: "chat.text".into(),
            ts: now_ms - 10_000_000,
            ttl_ms: 0,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m-alive".into(),
            thread_id: "g200".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Tin nhắn tự xóa chưa hết hạn".into(),
            msg_type: "chat.text".into(),
            ts: now_ms - 1_000_000,
            ttl_ms: 3_600_000,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m-expired".into(),
            thread_id: "g200".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "BiMatTuXoaDaHetHan".into(),
            msg_type: "chat.text".into(),
            ts: now_ms - 4_000_000,
            ttl_ms: 3_600_000,
            ..Default::default()
        })
        .unwrap();

    assert!(store.get_message("g200", "m-expired").unwrap().is_none());
    assert!(store.search_messages("BiMatTuXoaDaHetHan", 10).unwrap().is_empty());

    assert_eq!(
        store.get_message("g200", "m-alive").unwrap().unwrap().ttl_ms,
        3_600_000
    );
    assert_eq!(
        store.get_message("g200", "m-perm").unwrap().unwrap().ttl_ms,
        0
    );

    let (affected_threads, deleted_count, _orphans) = store.purge_expired_messages(now_ms).unwrap();
    assert_eq!(deleted_count, 1);
    assert_eq!(affected_threads, vec!["g200".to_string()]);
    assert!(store.get_message("g200", "m-expired").unwrap().is_none());
    assert!(store.get_message("g200", "m-alive").unwrap().is_some());
    assert!(store.get_message("g200", "m-perm").unwrap().is_some());

    let g200 = store.get_thread_by_id("g200").unwrap().unwrap();
    assert_eq!(g200.last_preview, "An: Tin nhắn tự xóa chưa hết hạn");

    let fts_hits = store.search_messages("BiMatTuXoaDaHetHan", 10).unwrap();
    assert!(fts_hits.is_empty());

    let (affected2, deleted2, _) = store.purge_expired_messages(now_ms).unwrap();
    assert_eq!(deleted2, 0);
    assert!(affected2.is_empty());

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn fast_path_startup_migrates_pre_phase3_v5_db_cleanly() {
    let dir = phase3_temp_dir("phase3_v5_migration");
    let db_path = dir.join("history.db");

    {
        let mut store = MessageStore::open(&db_path).unwrap();
        store
            .upsert_thread(&ThreadDto {
                id: "u77".into(),
                title: "Pre-Phase3 Thread".into(),
                kind: ThreadKind::Direct,
                last_preview: "hello".into(),
                last_ts: 1_765_000_000_000,
                ..Default::default()
            })
            .unwrap();
        store
            .upsert_message(&MessageDto {
                msg_id: "m77".into(),
                thread_id: "u77".into(),
                sender_id: "u77".into(),
                sender_name: "Pre".into(),
                text: "preserved message".into(),
                msg_type: "chat.text".into(),
                ts: 1_765_000_000_000,
                ..Default::default()
            })
            .unwrap();

        store
            .conn
            .execute_batch(
                "
                DROP TABLE IF EXISTS main.quick_messages;
                DROP INDEX IF EXISTS hist.idx_messages_ttl_expiry;
                ALTER TABLE main.threads DROP COLUMN ttl_ms;
                ALTER TABLE hist.messages DROP COLUMN ttl_ms;
                DELETE FROM main.store_meta WHERE k = 'migrated_v5_phase3_qm_ttl_v1';
                ",
            )
            .unwrap();
    }

    let mut reopened = MessageStore::open_deferred_fts(&db_path).unwrap();
    assert_eq!(
        reopened.get_thread_by_id("u77").unwrap().unwrap().title,
        "Pre-Phase3 Thread"
    );
    assert_eq!(reopened.get_thread_ttl("u77").unwrap(), 0);
    assert_eq!(
        reopened.get_message("u77", "m77").unwrap().unwrap().text,
        "preserved message"
    );
    assert_eq!(
        reopened.get_message("u77", "m77").unwrap().unwrap().ttl_ms,
        0
    );
    assert!(reopened.get_quick_messages().unwrap().items.is_empty());

    reopened.set_thread_ttl("u77", 86_400_000).unwrap();
    assert_eq!(reopened.get_thread_ttl("u77").unwrap(), 86_400_000);
    let qm = reopened
        .upsert_quick_message_items(
            &[crate::chat::QuickMessageItemDto {
                id: 55,
                keyword: "hi".into(),
                title: "Hello!".into(),
                msg_type: 0,
                created_time: 1000,
                last_modified: 1000,
                media_items: Vec::new(),
            }],
            Some(1),
        )
        .unwrap();
    assert_eq!(qm.items.len(), 1);

    drop(reopened);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn phase4_special_card_upsert_upgrades_placeholder_rows_and_preserves_location_payload() {
    let dir = phase3_temp_dir("phase4_special_card_upgrade");
    let db_path = dir.join("history.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "oa-upg-1".into(),
            thread_id: "oa-thread".into(),
            sender_id: "oa-1".into(),
            sender_name: "Official Account".into(),
            text: "[Tin nhắn]".into(),
            msg_type: "chat.list.action".into(),
            ts: 1_765_200_000_000,
            ..Default::default()
        })
        .unwrap();

    let oa_att = r#"teza-oa:{"items":[{"item_type":"l.a.header.full","title":"Ưu đãi mới","description":"Chi tiết","thumb":"https://f10-zpc.zdn.vn/oa.jpg","href":"https://zalo.me/oa","action":"oa.open.url"}]}"#;
    store
        .upsert_message(&MessageDto {
            msg_id: "oa-upg-1".into(),
            thread_id: "oa-thread".into(),
            sender_id: "oa-1".into(),
            sender_name: "Official Account".into(),
            text: "Ưu đãi mới".into(),
            msg_type: "chat.list.action".into(),
            ts: 1_765_200_000_000,
            attachment_name: Some(oa_att.into()),
            thumb_url: Some("https://f10-zpc.zdn.vn/oa.jpg".into()),
            ..Default::default()
        })
        .unwrap();

    let upgraded = store.get_message("oa-thread", "oa-upg-1").unwrap().unwrap();
    assert_eq!(upgraded.text, "Ưu đãi mới");
    assert_eq!(upgraded.attachment_name.as_deref(), Some(oa_att));
    assert_eq!(
        upgraded.thumb_url.as_deref(),
        Some("https://f10-zpc.zdn.vn/oa.jpg")
    );

    store
        .upsert_message(&MessageDto {
            msg_id: "oa-upg-1".into(),
            thread_id: "oa-thread".into(),
            sender_id: "oa-1".into(),
            sender_name: "Official Account".into(),
            text: "[Tin nhắn]".into(),
            msg_type: "chat.list.action".into(),
            ts: 1_765_200_000_000,
            ..Default::default()
        })
        .unwrap();
    let kept = store.get_message("oa-thread", "oa-upg-1").unwrap().unwrap();
    assert_eq!(kept.text, "Ưu đãi mới");
    assert_eq!(kept.attachment_name.as_deref(), Some(oa_att));

    store
        .upsert_message(&MessageDto {
            msg_id: "loc-upg-1".into(),
            thread_id: "u55".into(),
            sender_id: "u55".into(),
            sender_name: "Peer".into(),
            text: "[Vị trí]".into(),
            msg_type: "chat.location.new".into(),
            ts: 1_765_200_001_000,
            ..Default::default()
        })
        .unwrap();
    let loc_att = r#"teza-location:{"latitude":10.77,"longitude":106.7,"place_id":"p1","title":"Quận 1","description":"TP.HCM","thumb":"https://f10-zpc.zdn.vn/map.jpg","maps_url":"https://maps.google.com/maps?q=10.77,106.7&z=14"}"#;
    store
        .upsert_message(&MessageDto {
            msg_id: "loc-upg-1".into(),
            thread_id: "u55".into(),
            sender_id: "u55".into(),
            sender_name: "Peer".into(),
            text: "Quận 1".into(),
            msg_type: "chat.location.new".into(),
            ts: 1_765_200_001_000,
            attachment_url: None,
            attachment_name: Some(loc_att.into()),
            thumb_url: Some("https://f10-zpc.zdn.vn/map.jpg".into()),
            ..Default::default()
        })
        .unwrap();
    let loc_row = store.get_message("u55", "loc-upg-1").unwrap().unwrap();
    assert_eq!(loc_row.text, "Quận 1");
    assert_eq!(loc_row.attachment_name.as_deref(), Some(loc_att));
    assert_eq!(
        loc_row.thumb_url.as_deref(),
        Some("https://f10-zpc.zdn.vn/map.jpg")
    );

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn fast_path_startup_migrates_pre_phase4_v5_db_for_sticker_cache_cleanly() {
    let dir = phase3_temp_dir("phase4_sticker_cache_migration");
    let db_path = dir.join("history.db");

    {
        let store = MessageStore::open(&db_path).unwrap();
        store
            .conn
            .execute_batch(
                "
                DROP TABLE IF EXISTS main.sticker_cache;
                DELETE FROM main.store_meta WHERE k = 'migrated_v5_phase4_sticker_cache_v1';
                ",
            )
            .unwrap();
    }

    let mut reopened = MessageStore::open_deferred_fts(&db_path).unwrap();
    let sample = crate::chat::messaging::StickerItem {
        id: 50501,
        cate_id: 10200,
        sticker_type: 7,
        url: "https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=50501&size=130".into(),
        category: String::new(),
        sticker_sprite_url: "https://zalo-api.zadn.vn/api/emoticon/sprite?eid=50501".into(),
        sticker_webp_url: "https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=50501".into(),
        total_frames: 12,
        duration: 120,
        fkey: 3,
        ext: 2,
    };
    reopened
        .upsert_cached_stickers_batch(std::slice::from_ref(&sample))
        .unwrap();

    let fetched = reopened.get_cached_sticker(50501).unwrap().unwrap();
    assert_eq!(fetched.id, 50501);
    assert_eq!(fetched.cate_id, 10200);
    assert_eq!(fetched.total_frames, 12);
    assert_eq!(fetched.duration, 120);
    assert_eq!(fetched.fkey, 3);
    assert_eq!(fetched.ext, 2);
    assert_eq!(fetched.sticker_sprite_url, sample.sticker_sprite_url);

    let by_cate = reopened.list_cached_stickers_by_cate(10200).unwrap();
    assert_eq!(by_cate.len(), 1);
    assert_eq!(by_cate[0].id, 50501);

    reopened
        .set_sticker_personalized_meta(9, &[10200, 10300])
        .unwrap();
    assert_eq!(
        reopened.get_sticker_personalized_meta().unwrap(),
        (9, vec![10200, 10300])
    );

    drop(reopened);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ws_queue_cursors_and_recent_group_cloud_threads_roundtrip() {
    let dir = phase3_temp_dir("ws_queue_cursors_roundtrip");
    let db_path = dir.join("history.db");
    let store = MessageStore::open(&db_path).unwrap();

    assert!(store.load_ws_queue_cursors().is_empty());
    let cur_510 = crate::socket::WsQueueCursor {
        last_id: serde_json::json!("7459001"),
        pre_ids: vec![serde_json::json!("p1"), serde_json::json!("p2")],
    };
    store.save_ws_queue_cursor("510_0", &cur_510).unwrap();
    let loaded = store.load_ws_queue_cursors();
    assert_eq!(loaded.get("510_0"), Some(&cur_510));

    store.clear_ws_queue_cursors().unwrap();
    assert!(store.load_ws_queue_cursors().is_empty());

    for t in [
        ThreadDto {
            id: "u1".into(),
            title: "Direct".into(),
            kind: ThreadKind::Direct,
            last_ts: 9000,
            ..Default::default()
        },
        ThreadDto {
            id: "g_active_1".into(),
            title: "Active 1".into(),
            kind: ThreadKind::Group,
            last_ts: 5000,
            ..Default::default()
        },
        ThreadDto {
            id: "g_pinned".into(),
            title: "Pinned Group".into(),
            kind: ThreadKind::Group,
            last_ts: 1000,
            is_pinned: true,
            ..Default::default()
        },
        ThreadDto {
            id: "cloud-me".into(),
            title: "Cloud".into(),
            kind: ThreadKind::Cloud,
            last_ts: 4000,
            ..Default::default()
        },
        ThreadDto {
            id: "g_archived".into(),
            title: "Archived".into(),
            kind: ThreadKind::Group,
            last_ts: 8000,
            is_archived: true,
            ..Default::default()
        },
        ThreadDto {
            id: "g_hidden".into(),
            title: "Hidden".into(),
            kind: ThreadKind::Group,
            last_ts: 8500,
            is_hidden: true,
            ..Default::default()
        },
    ] {
        store.upsert_thread(&t).unwrap();
    }

    let recent = store.list_recent_group_and_cloud_threads(10).unwrap();
    let ids: Vec<&str> = recent.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(ids, vec!["g_pinned", "g_active_1", "cloud-me"]);

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn scheduled_weekdays_ai_prompt_snapshot_and_api_attachment_roots_roundtrip() {
    use chrono::{FixedOffset, NaiveDate, TimeZone};

    let dir = phase3_temp_dir("sched_upgrade_roundtrip");
    let db_path = dir.join("history.db");
    let store = MessageStore::open(&db_path).unwrap();

    let tz_vn = FixedOffset::east_opt(7 * 3600).unwrap();
    let fri_ts = tz_vn
        .from_local_datetime(
            &NaiveDate::from_ymd_opt(2026, 12, 4)
                .unwrap()
                .and_hms_opt(8, 30, 0)
                .unwrap(),
        )
        .unwrap()
        .timestamp_millis();
    let mon_ts = tz_vn
        .from_local_datetime(
            &NaiveDate::from_ymd_opt(2026, 12, 7)
                .unwrap()
                .and_hms_opt(8, 30, 0)
                .unwrap(),
        )
        .unwrap()
        .timestamp_millis();
    let tue_ts = tz_vn
        .from_local_datetime(
            &NaiveDate::from_ymd_opt(2026, 12, 8)
                .unwrap()
                .and_hms_opt(8, 30, 0)
                .unwrap(),
        )
        .unwrap()
        .timestamp_millis();
    assert_eq!(
        compute_next_occurrence_in_tz(&tz_vn, fri_ts, None, "weekdays", fri_ts + 1_000),
        Some(mon_ts)
    );
    assert_eq!(
        compute_next_occurrence_in_tz(&tz_vn, mon_ts, None, "weekdays", mon_ts + 1_000),
        Some(tue_ts)
    );

    let ai_job = store
        .create_scheduled_message(&NewScheduledMessageInput {
            thread_id: String::new(),
            thread_title: String::new(),
            thread_kind: String::new(),
            task_kind: "ai_prompt".into(),
            text: "Đọc báo cáo Manpower và gửi tóm tắt sáng".into(),
            attachment_path: r"J:\reports\snapshot__manpower.xlsx".into(),
            snapshot_attachment: true,
            attachment_source_name: "manpower.xlsx".into(),
            send_at_ts: fri_ts,
            recurrence: "weekdays".into(),
            misfire_policy: "ask".into(),
            misfire_grace_secs: 600,
            text_styles: Vec::new(),
            batch_id: String::new(),
            batch_label: String::new(),
        })
        .unwrap();
    assert_eq!(ai_job.task_kind, "ai_prompt");
    assert_eq!(ai_job.thread_title, "Tác vụ AI");
    assert!(ai_job.snapshot_attachment);
    assert_eq!(ai_job.attachment_source_name, "manpower.xlsx");
    assert_eq!(ai_job.recurrence, "weekdays");

    let completed = store
        .complete_scheduled_message_with_result(
            &ai_job.id,
            fri_ts + 5_000,
            Some("Đã tổng hợp 42 dòng và gửi vào nhóm Vận hành."),
        )
        .unwrap()
        .unwrap();
    assert_eq!(completed.status, "pending");
    assert_eq!(
        completed.last_result,
        "Đã tổng hợp 42 dòng và gửi vào nhóm Vận hành."
    );
    assert!(completed.send_at_ts > fri_ts);

    let root_a = if cfg!(target_os = "windows") {
        r"J:\Reports"
    } else {
        "/tmp/reports"
    };
    let root_b = if cfg!(target_os = "windows") {
        r"D:\Exports"
    } else {
        "/var/exports"
    };
    let created = store
        .create_api_client_with_attachment_roots(
            "Report Bot",
            &["send".into(), "schedule".into()],
            &["grp-1".into()],
            &[root_a.into(), "relative/ignored".into(), root_a.into()],
            30,
        )
        .unwrap();
    assert_eq!(created.client.allowed_attachment_roots, vec![root_a]);

    let verified = store
        .verify_api_token(&created.raw_token, fri_ts)
        .unwrap()
        .expect("token should verify");
    assert_eq!(verified.allowed_attachment_roots, vec![root_a]);

    let updated = store
        .update_api_client_with_attachment_roots(
            &created.client.id,
            None,
            None,
            None,
            Some(&[root_a.into(), root_b.into()]),
            None,
        )
        .unwrap()
        .unwrap();
    assert_eq!(updated.allowed_attachment_roots, vec![root_a, root_b]);

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn sticker_picker_snapshot_survives_reopen_and_refreshes_only_stale_data() {
    let dir = phase3_temp_dir("sticker_picker_snapshot");
    let mut store = MessageStore::open(&dir).unwrap();
    let make = |id| crate::chat::messaging::StickerItem { id, cate_id: 44, ..Default::default() };
    let cat = crate::chat::StickerCategoryDto { id: 44, name: "Pack".into(), ..Default::default() };
    store.set_sticker_personalized_meta(9, &[44, 45]).unwrap();
    store.cache_sticker_pack(&cat, &[make(99), make(77), make(88)]).unwrap();
    store.cache_sticker_pack(&cat, &[make(88), make(77)]).unwrap();
    store.upsert_cached_sticker_suggest_entries(&[("hi".into(), vec![make(77)])]).unwrap();
    drop(store);
    let store = MessageStore::open(&dir).unwrap();
    let (version, ids, ts) = store.sticker_personalized_snapshot().unwrap();
    assert_eq!(version, 9);
    assert!(ts > 0);
    let (packs, missing) = store.local_sticker_packs(&ids, 1).unwrap();
    assert_eq!(missing, [45]);
    assert_eq!(packs[0].category.name, "Pack");
    assert_eq!(packs[0].stickers, [make(88), make(77)]);
    assert!(packs[1].stickers.is_empty());
    assert_eq!(store.local_sticker_packs(&ids, i64::MAX).unwrap().1, ids);
    let (suggestions, stale) = store.sticker_picker_suggestions(1).unwrap();
    assert_eq!(suggestions, [make(77)]);
    assert!(stale.contains(&"love") && !stale.contains(&"hi"));
    let (older, stale) = store.sticker_picker_suggestions(i64::MAX).unwrap();
    assert_eq!(older, suggestions);
    assert!(stale.contains(&"hi"));
    drop(store);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn sticker_suggest_index_persists_dedups_and_evicts_lru() {
    let dir = phase3_temp_dir("sticker_suggest_index");
    let store = MessageStore::open(&dir).unwrap();

    let make_stk = |id: u64| crate::chat::messaging::StickerItem {
        id,
        cate_id: 100,
        sticker_type: 7,
        url: format!("https://api.zaloapp.com/api/emoticon/sticker/webpc?eid={id}&size=130"),
        category: "Gợi ý".into(),
        ..Default::default()
    };

    store
        .upsert_cached_sticker_suggest_entries(&[
            ("  Cảm   Ơn ".into(), vec![make_stk(10), make_stk(10), make_stk(11)]),
            ("thanks".into(), (1..=30).map(make_stk).collect()),
        ])
        .unwrap();

    let loaded = store.get_cached_sticker_suggest_index().unwrap();
    assert_eq!(loaded.get("cảm ơn").map(|v| v.len()), Some(2));
    assert_eq!(loaded.get("thanks").map(|v| v.len()), Some(24));

    let bulk: Vec<(String, Vec<crate::chat::messaging::StickerItem>)> = (0..85)
        .map(|i| (format!("kw_{i:02}"), vec![make_stk(500 + i)]))
        .collect();
    store.upsert_cached_sticker_suggest_entries(&bulk).unwrap();
    let after_bulk = store.get_cached_sticker_suggest_index().unwrap();
    assert_eq!(after_bulk.len(), 80);
    assert!(after_bulk.contains_key("kw_84"));
    assert!(!after_bulk.contains_key("cảm ơn"));

    store
        .set_cached_sticker_keywords(
            1_780_000_000_000,
            &["  Cảm  Ơn ".into(), "cảm ơn".into(), "trà sữa".into()],
        )
        .unwrap();
    let (ts, kws) = store.get_cached_sticker_keywords().unwrap();
    assert_eq!(ts, 1_780_000_000_000);
    assert_eq!(kws, vec!["cảm ơn".to_string(), "trà sữa".to_string()]);

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn fast_path_startup_backfills_missing_scheduled_messages_and_api_clients_columns() {
    let dir = phase3_temp_dir("fast_path_scheduled_cols");
    let db_path = dir.join("history.db");

    {
        let store = MessageStore::open(&db_path).unwrap();
        store
            .conn
            .execute_batch(
                r#"
                DROP TABLE main.scheduled_messages;
                CREATE TABLE main.scheduled_messages (
                    id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    thread_title TEXT NOT NULL,
                    thread_kind TEXT NOT NULL DEFAULT 'direct',
                    text TEXT NOT NULL,
                    attachment_path TEXT NOT NULL DEFAULT '',
                    send_at_ts INTEGER NOT NULL,
                    next_attempt_ts INTEGER,
                    bypass_misfire INTEGER NOT NULL DEFAULT 0,
                    anchor_day INTEGER,
                    recurrence TEXT NOT NULL DEFAULT 'once',
                    misfire_policy TEXT NOT NULL DEFAULT 'send_on_resume',
                    misfire_grace_secs INTEGER NOT NULL DEFAULT 600,
                    status TEXT NOT NULL DEFAULT 'pending',
                    retry_count INTEGER NOT NULL DEFAULT 0,
                    last_error TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    sent_at_ts INTEGER NOT NULL DEFAULT 0
                );
                DROP TABLE main.api_clients;
                CREATE TABLE main.api_clients (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    token_hash TEXT NOT NULL UNIQUE,
                    token_prefix TEXT NOT NULL,
                    scopes TEXT NOT NULL,
                    allowed_thread_ids_json TEXT NOT NULL DEFAULT '[]',
                    rate_limit_per_min INTEGER NOT NULL DEFAULT 20,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    created_at INTEGER NOT NULL,
                    last_used_at INTEGER NOT NULL DEFAULT 0
                );
                "#,
            )
            .unwrap();
    }

    let store = MessageStore::open(&db_path).unwrap();
    let created = store
        .create_scheduled_message(&NewScheduledMessageInput {
            thread_id: "3948477506211801984".into(),
            thread_title: "Cường 89".into(),
            thread_kind: "direct".into(),
            text: "test".into(),
            attachment_path: String::new(),
            send_at_ts: 1_800_000_000_000,
            recurrence: "once".into(),
            misfire_policy: "send_on_resume".into(),
            misfire_grace_secs: 600,
            task_kind: "message".into(),
            snapshot_attachment: false,
            attachment_source_name: String::new(),
            text_styles: Vec::new(),
            batch_id: String::new(),
            batch_label: String::new(),
        })
        .unwrap();
    assert_eq!(created.task_kind, "message");
    let listed = store.list_scheduled_messages(None, 20).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, created.id);

    let api_clients = store.list_api_clients().unwrap();
    assert!(api_clients.is_empty());

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn fast_path_startup_backfills_birthday_and_batch_schedule_schema() {
    let dir = std::env::temp_dir().join(format!(
        "litechat_fast_path_bday_batch_{}_{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("history.db");

    {
        let store = MessageStore::open(&db_path).unwrap();
        store
            .conn
            .execute_batch(
                r#"
                DROP TABLE main.contact_birthday_notes;
                DROP TABLE main.threads;
                CREATE TABLE main.threads (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    title_norm TEXT NOT NULL DEFAULT '',
                    original_name TEXT NOT NULL DEFAULT '',
                    alias TEXT NOT NULL DEFAULT '',
                    avatar TEXT NOT NULL DEFAULT '',
                    kind TEXT NOT NULL DEFAULT 'direct',
                    last_preview TEXT NOT NULL DEFAULT '',
                    last_ts INTEGER NOT NULL DEFAULT 0,
                    unread_count INTEGER NOT NULL DEFAULT 0,
                    is_pinned INTEGER NOT NULL DEFAULT 0,
                    is_muted INTEGER NOT NULL DEFAULT 0,
                    last_read_in_ts INTEGER NOT NULL DEFAULT 0,
                    peer_read_ts INTEGER NOT NULL DEFAULT 0,
                    muted_until_ts INTEGER NOT NULL DEFAULT 0,
                    is_archived INTEGER NOT NULL DEFAULT 0,
                    is_hidden INTEGER NOT NULL DEFAULT 0,
                    is_low_priority INTEGER NOT NULL DEFAULT 0,
                    ttl_ms INTEGER NOT NULL DEFAULT 0
                );
                DROP TABLE main.scheduled_messages;
                CREATE TABLE main.scheduled_messages (
                    id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    thread_title TEXT NOT NULL,
                    thread_kind TEXT NOT NULL DEFAULT 'direct',
                    text TEXT NOT NULL,
                    attachment_path TEXT NOT NULL DEFAULT '',
                    send_at_ts INTEGER NOT NULL,
                    next_attempt_ts INTEGER,
                    bypass_misfire INTEGER NOT NULL DEFAULT 0,
                    anchor_day INTEGER,
                    recurrence TEXT NOT NULL DEFAULT 'once',
                    misfire_policy TEXT NOT NULL DEFAULT 'send_on_resume',
                    misfire_grace_secs INTEGER NOT NULL DEFAULT 600,
                    status TEXT NOT NULL DEFAULT 'pending',
                    retry_count INTEGER NOT NULL DEFAULT 0,
                    last_error TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    sent_at_ts INTEGER NOT NULL DEFAULT 0,
                    task_kind TEXT NOT NULL DEFAULT 'message',
                    snapshot_attachment INTEGER NOT NULL DEFAULT 0,
                    attachment_source_name TEXT NOT NULL DEFAULT '',
                    last_result TEXT NOT NULL DEFAULT ''
                );
                "#,
            )
            .unwrap();
    }

    let store = MessageStore::open(&db_path).unwrap();
    assert!(store.list_threads(FolderFilter::All).unwrap().is_empty());
    assert!(store.list_scheduled_messages(None, 20).unwrap().is_empty());
    assert!(store.list_contact_birthday_notes().unwrap().is_empty());

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn hidden_threads_excluded_from_global_media_hub_and_storage_managers() {
    let dir = phase3_temp_dir("hidden_media_storage_privacy");
    let db_path = dir.join("history.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "t_visible".into(),
            title: "Dự Án Công Khai".into(),
            kind: ThreadKind::Group,
            last_ts: 1_700_000_100_000,
            is_hidden: false,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "t_hidden".into(),
            title: "Quỹ Bí Mật".into(),
            kind: ThreadKind::Direct,
            last_ts: 1_700_000_200_000,
            is_hidden: true,
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m_vis_photo".into(),
            thread_id: "t_visible".into(),
            sender_id: "u_vis".into(),
            sender_name: "Nguyễn Công Khai".into(),
            text: "Ảnh công khai".into(),
            msg_type: "chat.photo".into(),
            ts: 1_700_000_001_000,
            attachment_url: Some("https://b-f1-zpg-r.zdn.vn/public-photo.jpg".into()),
            attachment_name: Some("public-photo.jpg".into()),
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m_vis_shared".into(),
            thread_id: "t_visible".into(),
            sender_id: "u_vis".into(),
            sender_name: "Nguyễn Công Khai".into(),
            text: "[Tệp]".into(),
            msg_type: "share.file".into(),
            ts: 1_700_000_002_000,
            attachment_url: Some("https://b-f1-zpg-r.zdn.vn/shared-public.pdf".into()),
            attachment_name: Some("shared-public.pdf".into()),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m_hid_photo".into(),
            thread_id: "t_hidden".into(),
            sender_id: "u_hid".into(),
            sender_name: "Trần Bí Mật".into(),
            text: "Ảnh bí mật nội bộ".into(),
            msg_type: "chat.photo".into(),
            ts: 1_700_000_003_000,
            attachment_url: Some("https://b-f1-zpg-r.zdn.vn/secret-vault.jpg".into()),
            attachment_name: Some("secret-vault.jpg".into()),
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m_hid_file".into(),
            thread_id: "t_hidden".into(),
            sender_id: "u_hid".into(),
            sender_name: "Trần Bí Mật".into(),
            text: "Hợp đồng bí mật".into(),
            msg_type: "share.file".into(),
            ts: 1_700_000_004_000,
            attachment_url: Some("https://b-f1-zpg-r.zdn.vn/secret-contract.pdf".into()),
            attachment_name: Some("secret-contract.pdf".into()),
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m_hid_shared".into(),
            thread_id: "t_hidden".into(),
            sender_id: "u_hid".into(),
            sender_name: "Trần Bí Mật".into(),
            text: "[Tệp]".into(),
            msg_type: "share.file".into(),
            ts: 1_700_000_005_000,
            attachment_url: Some("https://b-f1-zpg-r.zdn.vn/secret-alias.pdf".into()),
            attachment_name: Some("secret-alias.pdf".into()),
            ..Default::default()
        })
        .unwrap();

    let sha_vis_photo = "a".repeat(64);
    let sha_shared = "b".repeat(64);
    let sha_hid_photo = "c".repeat(64);
    let sha_hid_file = "d".repeat(64);

    for (sha, kind, mime, size, rel, cloud_id, synced_ts) in [
        (
            &sha_vis_photo,
            "image",
            "image/jpeg",
            200_000u64,
            "blobs/aa/vis_photo.enc",
            "drv-vis-photo",
            10_000i64,
        ),
        (
            &sha_shared,
            "file",
            "application/pdf",
            300_000u64,
            "blobs/bb/shared.enc",
            "drv-shared",
            20_000i64,
        ),
        (
            &sha_hid_photo,
            "image",
            "image/jpeg",
            900_000u64,
            "blobs/cc/hid_photo.enc",
            "drv-hid-photo",
            30_000i64,
        ),
        (
            &sha_hid_file,
            "file",
            "application/pdf",
            800_000u64,
            "blobs/dd/hid_file.enc",
            "drv-hid-file",
            40_000i64,
        ),
    ] {
        store
            .upsert_media_object(&MediaObjectRecord {
                sha256: sha.clone(),
                kind: kind.into(),
                mime: mime.into(),
                size_bytes: size,
                thumb_sha256: None,
                width: None,
                height: None,
                duration_ms: None,
                local_state: MEDIA_LOCAL_STATE_LOCAL,
                local_rel_path: Some(rel.into()),
                is_encrypted: true,
                pin_count: 0,
                created_ts: synced_ts,
                last_accessed_ts: synced_ts,
                cloud_provider: None,
                cloud_file_id: None,
                cloud_encrypted: true,
                cloud_key_ver: 1,
                cloud_synced_ts: None,
            })
            .unwrap();
        store
            .mark_media_cloud_synced(sha, "gdrive", cloud_id, 1, synced_ts)
            .unwrap();
    }

    for (tid, mid, uh, sha, name, updated_ts) in [
        ("t_visible", "m_vis_photo", "uh_vp", &sha_vis_photo, "public-photo.jpg", 10_000i64),
        ("t_visible", "m_vis_shared", "uh_vs", &sha_shared, "shared-public.pdf", 20_000i64),
        ("t_hidden", "m_hid_photo", "uh_hp", &sha_hid_photo, "secret-vault.jpg", 30_000i64),
        ("t_hidden", "m_hid_file", "uh_hf", &sha_hid_file, "secret-contract.pdf", 40_000i64),
        ("t_hidden", "m_hid_shared", "uh_hs", &sha_shared, "secret-alias.pdf", 90_000i64),
    ] {
        store
            .link_message_media(&MessageMediaRecord {
                thread_id: tid.into(),
                msg_id: mid.into(),
                variant: "primary".into(),
                url_hash: uh.into(),
                sha256: Some(sha.clone()),
                original_name: Some(name.into()),
                saved_user_path: None,
                cdn_status: MEDIA_CDN_STATUS_OK,
                updated_ts,
            })
            .unwrap();
    }

    let reader = store.create_reader().unwrap();

    for page in [
        store.query_media_hub(&MediaHubQueryDto::default()).unwrap(),
        reader.query_media_hub(&MediaHubQueryDto::default()).unwrap(),
        store
            .query_media_hub(&MediaHubQueryDto {
                thread_id: Some("   ".into()),
                ..Default::default()
            })
            .unwrap(),
    ] {
        let ids: Vec<&str> = page.items.iter().map(|it| it.msg_id.as_str()).collect();
        assert_eq!(ids, vec!["m_vis_shared", "m_vis_photo"]);
        assert!(page.items.iter().all(|it| it.thread_id == "t_visible"));
    }

    let secret_search = store
        .query_media_hub(&MediaHubQueryDto {
            query: Some("bi mat".into()),
            ..Default::default()
        })
        .unwrap();
    assert!(secret_search.items.is_empty());

    for hidden_page in [
        store
            .query_media_hub(&MediaHubQueryDto {
                thread_id: Some("t_hidden".into()),
                ..Default::default()
            })
            .unwrap(),
        reader
            .query_media_hub(&MediaHubQueryDto {
                thread_id: Some("t_hidden".into()),
                ..Default::default()
            })
            .unwrap(),
    ] {
        let ids: Vec<&str> = hidden_page.items.iter().map(|it| it.msg_id.as_str()).collect();
        assert_eq!(ids, vec!["m_hid_shared", "m_hid_file", "m_hid_photo"]);
        assert!(hidden_page.items.iter().all(|it| it.thread_title == "Quỹ Bí Mật"));
    }

    for senders in [
        store.list_media_hub_senders(None, None).unwrap(),
        reader.list_media_hub_senders(None, None).unwrap(),
    ] {
        assert_eq!(senders.len(), 1);
        assert_eq!(senders[0].sender_id, "u_vis");
        assert_eq!(senders[0].count, 2);
    }
    let hidden_senders = store.list_media_hub_senders(Some("t_hidden"), None).unwrap();
    assert_eq!(hidden_senders.len(), 1);
    assert_eq!(hidden_senders[0].sender_id, "u_hid");
    assert_eq!(hidden_senders[0].count, 3);

    for local_usage in [
        store.list_local_storage_by_thread(10).unwrap(),
        reader.list_local_storage_by_thread(10).unwrap(),
    ] {
        assert_eq!(local_usage.len(), 1);
        assert_eq!(local_usage[0].thread_id, "t_visible");
        assert_eq!(local_usage[0].thread_title, "Dự Án Công Khai");
        assert_eq!(local_usage[0].total_bytes, 500_000);
        assert_eq!(local_usage[0].object_count, 2);
    }

    let cloud_by_thread = store.list_cloud_usage_by_thread().unwrap();
    assert_eq!(cloud_by_thread.len(), 1);
    assert_eq!(cloud_by_thread[0].thread_id, "t_visible");
    assert_eq!(cloud_by_thread[0].thread_name, "Dự Án Công Khai");
    assert_eq!(cloud_by_thread[0].total_bytes, 500_000);
    assert_eq!(cloud_by_thread[0].object_count, 2);

    let largest = store.list_largest_cloud_items(2).unwrap();
    assert_eq!(largest.len(), 2);
    assert_eq!(largest[0].sha256, sha_shared);
    assert_eq!(largest[0].thread_id.as_deref(), Some("t_visible"));
    assert_eq!(largest[0].thread_name.as_deref(), Some("Dự Án Công Khai"));
    assert_eq!(largest[0].original_name.as_deref(), Some("shared-public.pdf"));
    assert_eq!(largest[1].sha256, sha_vis_photo);
    assert_eq!(largest[1].thread_id.as_deref(), Some("t_visible"));
    assert_eq!(largest[1].thread_name.as_deref(), Some("Dự Án Công Khai"));

    drop(reader);
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn clear_local_media_for_thread_delete_messages_purges_fts5_rows() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "t_fts_clean".into(),
            title: "Phòng Kế Hoạch".into(),
            kind: ThreadKind::Group,
            last_ts: 1_700_000_002_000,
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m_keep".into(),
            thread_id: "t_fts_clean".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Ghi chú dự án phoenix2026 giữ lại".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_001_000,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m_del_media".into(),
            thread_id: "t_fts_clean".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Bản vẽ phoenix2026 banvenhamay9981.pdf".into(),
            msg_type: "share.file".into(),
            ts: 1_700_000_002_000,
            attachment_url: Some("https://b-f1-zpg-r.zdn.vn/banvenhamay9981.pdf".into()),
            attachment_name: Some("banvenhamay9981.pdf".into()),
            ..Default::default()
        })
        .unwrap();

    let sha = "e".repeat(64);
    store
        .upsert_media_object(&MediaObjectRecord {
            sha256: sha.clone(),
            kind: "file".into(),
            mime: "application/pdf".into(),
            size_bytes: 120_000,
            thumb_sha256: None,
            width: None,
            height: None,
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some("blobs/ee/banvenhamay9981.enc".into()),
            is_encrypted: true,
            pin_count: 0,
            created_ts: 1_700_000_002_000,
            last_accessed_ts: 1_700_000_002_000,
            cloud_provider: None,
            cloud_file_id: None,
            cloud_encrypted: true,
            cloud_key_ver: 1,
            cloud_synced_ts: None,
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t_fts_clean".into(),
            msg_id: "m_del_media".into(),
            variant: "primary".into(),
            url_hash: "uh_fts_del".into(),
            sha256: Some(sha),
            original_name: Some("banvenhamay9981.pdf".into()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1_700_000_002_000,
        })
        .unwrap();

    assert_eq!(store.search_messages("banvenhamay9981", 10).unwrap().len(), 1);
    assert_eq!(store.search_messages("phoenix2026", 10).unwrap().len(), 2);

    let (stats, paths) = store
        .clear_local_media_for_thread("t_fts_clean", None, false, true)
        .unwrap();
    assert_eq!(stats.removed_messages, 1);
    assert_eq!(stats.removed_objects, 1);
    assert_eq!(paths, vec!["blobs/ee/banvenhamay9981.enc".to_string()]);
    assert!(store.get_message("t_fts_clean", "m_del_media").unwrap().is_none());
    assert!(store.get_message("t_fts_clean", "m_keep").unwrap().is_some());

    assert!(store.search_messages("banvenhamay9981", 10).unwrap().is_empty());
    let ghost_by_key: i64 = store
        .conn
        .query_row(
            "SELECT COUNT(*) FROM hist.messages_fts WHERE thread_id = ?1 AND msg_id = ?2",
            params!["t_fts_clean", "m_del_media"],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(ghost_by_key, 0);
    let ghost_by_match: i64 = store
        .conn
        .query_row(
            "SELECT COUNT(*) FROM hist.messages_fts WHERE messages_fts MATCH ?1",
            params!["\"banvenhamay9981\"*"],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(ghost_by_match, 0);

    let surviving = store.search_messages("phoenix2026", 1).unwrap();
    assert_eq!(surviving.len(), 1);
    assert_eq!(surviving[0].msg_id, "m_keep");
}

#[test]
fn delete_messages_up_to_ts_with_orphans_returns_deduplicated_orphan_blob_paths() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "t_clear_orphans".into(),
            title: "Dọn dẹp media".into(),
            kind: ThreadKind::Direct,
            last_ts: 1_700_000_003_000,
            ..Default::default()
        })
        .unwrap();

    for (mid, ts, text) in [
        ("m_old_1", 1_700_000_001_000_i64, "Ảnh 1"),
        ("m_old_2", 1_700_000_002_000_i64, "Ảnh 2"),
        ("m_new_keep", 1_700_000_003_000_i64, "Ảnh giữ lại"),
    ] {
        store
            .upsert_message(&MessageDto {
                msg_id: mid.into(),
                thread_id: "t_clear_orphans".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: text.into(),
                msg_type: "chat.photo".into(),
                ts,
                ..Default::default()
            })
            .unwrap();
    }

    let make_obj = |sha: &str, rel: &str| MediaObjectRecord {
        sha256: sha.to_string(),
        kind: "photo".into(),
        mime: "image/jpeg".into(),
        size_bytes: 4096,
        thumb_sha256: None,
        width: None,
        height: None,
        duration_ms: None,
        local_state: MEDIA_LOCAL_STATE_LOCAL,
        local_rel_path: Some(rel.to_string()),
        is_encrypted: true,
        pin_count: 0,
        created_ts: 1_700_000_001_000,
        last_accessed_ts: 1_700_000_001_000,
        cloud_provider: None,
        cloud_file_id: None,
        cloud_encrypted: true,
        cloud_key_ver: 1,
        cloud_synced_ts: None,
    };

    let sha_only_1 = "1".repeat(64);
    let sha_only_2 = "2".repeat(64);
    let sha_shared_with_survivor = "3".repeat(64);
    store
        .upsert_media_object(&make_obj(&sha_only_1, "blobs/11/old1.enc"))
        .unwrap();
    store
        .upsert_media_object(&make_obj(&sha_only_2, "blobs/22/old2.enc"))
        .unwrap();
    store
        .upsert_media_object(&make_obj(&sha_shared_with_survivor, "blobs/33/shared.enc"))
        .unwrap();

    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t_clear_orphans".into(),
            msg_id: "m_old_1".into(),
            variant: "primary".into(),
            url_hash: "uh_old_1_p".into(),
            sha256: Some(sha_only_1.clone()),
            original_name: None,
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1_700_000_001_000,
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t_clear_orphans".into(),
            msg_id: "m_old_1".into(),
            variant: "thumb".into(),
            url_hash: "uh_old_1_t".into(),
            sha256: Some(sha_only_1),
            original_name: None,
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1_700_000_001_000,
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t_clear_orphans".into(),
            msg_id: "m_old_2".into(),
            variant: "primary".into(),
            url_hash: "uh_old_2_p".into(),
            sha256: Some(sha_only_2),
            original_name: None,
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1_700_000_002_000,
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t_clear_orphans".into(),
            msg_id: "m_old_2".into(),
            variant: "thumb".into(),
            url_hash: "uh_old_2_shared".into(),
            sha256: Some(sha_shared_with_survivor.clone()),
            original_name: None,
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1_700_000_002_000,
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t_clear_orphans".into(),
            msg_id: "m_new_keep".into(),
            variant: "primary".into(),
            url_hash: "uh_new_keep".into(),
            sha256: Some(sha_shared_with_survivor.clone()),
            original_name: None,
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1_700_000_003_000,
        })
        .unwrap();

    let (deleted, mut orphans) = store
        .delete_messages_up_to_ts_with_orphans("t_clear_orphans", 1_700_000_002_000)
        .unwrap();
    orphans.sort();
    assert_eq!(deleted, 2);
    assert_eq!(
        orphans,
        vec![
            "blobs/11/old1.enc".to_string(),
            "blobs/22/old2.enc".to_string()
        ],
        "must return deduplicated orphan paths without unlinking blobs still referenced by surviving messages"
    );
    assert!(store.get_message("t_clear_orphans", "m_old_1").unwrap().is_none());
    assert!(store.get_message("t_clear_orphans", "m_old_2").unwrap().is_none());
    assert!(store.get_message("t_clear_orphans", "m_new_keep").unwrap().is_some());
    assert!(store.get_media_object(&sha_shared_with_survivor).unwrap().is_some());

    let (removed_final, final_orphans) = store
        .delete_message_with_orphans("t_clear_orphans", "m_new_keep")
        .unwrap();
    assert!(removed_final);
    assert_eq!(final_orphans, vec!["blobs/33/shared.enc".to_string()]);
}

#[test]
fn gdrive_delta_export_import_roundtrip_preserves_thread_and_message_ttl_ms() {
    let mut src = MessageStore::open(Path::new(":memory:")).unwrap();
    let mut dst = MessageStore::open(Path::new(":memory:")).unwrap();
    let base_ts = Utc::now().timestamp_millis();

    dst.upsert_thread(&ThreadDto {
        id: "t_ttl".into(),
        title: "Nhóm Tự Xóa".into(),
        kind: ThreadKind::Group,
        last_ts: base_ts - 2_000,
        ttl_ms: 0,
        ..Default::default()
    })
    .unwrap();
    dst.upsert_message(&MessageDto {
        msg_id: "m_existing".into(),
        thread_id: "t_ttl".into(),
        sender_id: "u1".into(),
        sender_name: "An".into(),
        text: "Tin đã có từ trước".into(),
        msg_type: "chat.text".into(),
        ts: base_ts - 2_000,
        ttl_ms: 0,
        ..Default::default()
    })
    .unwrap();

    src.upsert_thread(&ThreadDto {
        id: "t_ttl".into(),
        title: "Nhóm Tự Xóa".into(),
        kind: ThreadKind::Group,
        last_ts: base_ts - 1_000,
        ttl_ms: 604_800_000,
        ..Default::default()
    })
    .unwrap();
    src.upsert_message(&MessageDto {
        msg_id: "m_existing".into(),
        thread_id: "t_ttl".into(),
        sender_id: "u1".into(),
        sender_name: "An".into(),
        text: "Tin đã có từ trước".into(),
        msg_type: "chat.text".into(),
        ts: base_ts - 2_000,
        ttl_ms: 86_400_000,
        ..Default::default()
    })
    .unwrap();
    src.upsert_message(&MessageDto {
        msg_id: "m_fresh_ttl".into(),
        thread_id: "t_ttl".into(),
        sender_id: "u2".into(),
        sender_name: "Bình".into(),
        text: "Tin tự xóa mới".into(),
        msg_type: "chat.text".into(),
        ts: base_ts - 1_000,
        ttl_ms: 604_800_000,
        ..Default::default()
    })
    .unwrap();

    let delta = src
        .export_history_delta_since("u1", "dev-src", 0, 500)
        .unwrap();
    let applied = dst.import_history_delta_idempotent(&delta).unwrap();
    assert_eq!(applied, 2);

    let imported_thread = dst.get_thread_row("t_ttl").unwrap().unwrap();
    assert_eq!(imported_thread.ttl_ms, 604_800_000);

    let imported_existing = dst.get_message("t_ttl", "m_existing").unwrap().unwrap();
    assert_eq!(imported_existing.ttl_ms, 86_400_000);

    let imported_fresh = dst.get_message("t_ttl", "m_fresh_ttl").unwrap().unwrap();
    assert_eq!(imported_fresh.ttl_ms, 604_800_000);

    assert_eq!(dst.import_history_delta_idempotent(&delta).unwrap(), 0);

    let mut legacy_delta = delta;
    for t in &mut legacy_delta.threads {
        t.ttl_ms = 0;
    }
    for m in &mut legacy_delta.messages {
        m.ttl_ms = 0;
    }
    let _ = dst.import_history_delta_idempotent(&legacy_delta).unwrap();
    assert_eq!(dst.get_thread_row("t_ttl").unwrap().unwrap().ttl_ms, 604_800_000);
    assert_eq!(
        dst.get_message("t_ttl", "m_existing").unwrap().unwrap().ttl_ms,
        86_400_000
    );
    assert_eq!(
        dst.get_message("t_ttl", "m_fresh_ttl").unwrap().unwrap().ttl_ms,
        604_800_000
    );
}

#[test]
fn purge_expired_messages_inserts_gdrive_deleted_tombstones_and_propagates_via_delta() {
    let mut dev_a = MessageStore::open(Path::new(":memory:")).unwrap();
    let mut dev_b = MessageStore::open(Path::new(":memory:")).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let thread = ThreadDto {
        id: "t_exp_sync".into(),
        title: "Hội thoại tự xóa".into(),
        kind: ThreadKind::Direct,
        last_ts: now_ms - 1_000,
        ttl_ms: 5_000,
        ..Default::default()
    };
    let expired_msg = MessageDto {
        msg_id: "m_expired".into(),
        thread_id: "t_exp_sync".into(),
        sender_id: "u1".into(),
        sender_name: "An".into(),
        text: "Sẽ hết hạn".into(),
        msg_type: "chat.text".into(),
        ts: now_ms - 10_000,
        ttl_ms: 5_000,
        ..Default::default()
    };
    let live_msg = MessageDto {
        msg_id: "m_live".into(),
        thread_id: "t_exp_sync".into(),
        sender_id: "u1".into(),
        sender_name: "An".into(),
        text: "Còn hạn".into(),
        msg_type: "chat.text".into(),
        ts: now_ms - 1_000,
        ttl_ms: 600_000,
        ..Default::default()
    };

    for store in [&mut dev_a, &mut dev_b] {
        store.upsert_thread(&thread).unwrap();
        store.upsert_message(&expired_msg).unwrap();
        store.upsert_message(&live_msg).unwrap();
    }

    let (affected_threads, deleted_count, _orphans) =
        dev_a.purge_expired_messages(now_ms).unwrap();
    assert_eq!(affected_threads, vec!["t_exp_sync".to_string()]);
    assert_eq!(deleted_count, 1);
    assert!(dev_a.get_message("t_exp_sync", "m_expired").unwrap().is_none());
    assert!(dev_a.get_message("t_exp_sync", "m_live").unwrap().is_some());

    let (deleted_ts, local_mut_ts): (i64, i64) = dev_a
        .conn
        .query_row(
            "SELECT deleted_ts, local_mutation_ts FROM gdrive_deleted_messages WHERE thread_id = ?1 AND msg_id = ?2",
            params!["t_exp_sync", "m_expired"],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert!(deleted_ts >= now_ms);
    assert!(local_mut_ts > 0);

    let delta = dev_a
        .export_history_delta_since_with_mutation_cursor("u1", "dev-a", now_ms + 1_000, 1, 100)
        .unwrap();
    assert!(
        delta
            .deleted_messages
            .iter()
            .any(|t| t.thread_id == "t_exp_sync" && t.msg_id == "m_expired"),
        "exported delta must include tombstone for purged expired message"
    );

    let report = dev_b
        .import_history_delta_idempotent_detailed(&delta)
        .unwrap();
    assert_eq!(report.deleted_messages, 1);
    assert!(dev_b.get_message("t_exp_sync", "m_expired").unwrap().is_none());
    assert!(dev_b.get_message("t_exp_sync", "m_live").unwrap().is_some());
}

#[test]
fn upsert_threads_synced_batch_with_aliases_preserves_aliases_when_aliases_sync_failed() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    let initial = ThreadDto {
        id: "u_alias_1".into(),
        title: "Sếp An".into(),
        original_name: "Nguyễn Văn An".into(),
        alias: "Sếp An".into(),
        kind: ThreadKind::Direct,
        last_ts: 1_700_000_010_000,
        is_pinned: true,
        ..Default::default()
    };
    store.upsert_thread_synced(&initial).unwrap();

    let incoming_without_alias_and_unpinned = ThreadDto {
        id: "u_alias_1".into(),
        title: "Nguyễn Văn An".into(),
        original_name: "Nguyễn Văn An".into(),
        alias: String::new(),
        kind: ThreadKind::Direct,
        last_ts: 1_700_000_020_000,
        is_pinned: false,
        ..Default::default()
    };

    store
        .upsert_threads_synced_batch_with_aliases(
            &[(&incoming_without_alias_and_unpinned, true, false)],
            false,
        )
        .unwrap();
    let after_failed_alias = store.get_thread_by_id("u_alias_1").unwrap().unwrap();
    assert!(!after_failed_alias.is_pinned);
    assert_eq!(after_failed_alias.alias, "Sếp An");
    assert_eq!(after_failed_alias.title, "Sếp An");
    assert_eq!(after_failed_alias.original_name, "Nguyễn Văn An");

    store
        .upsert_threads_synced_batch_with_aliases(
            &[(&incoming_without_alias_and_unpinned, true, false)],
            true,
        )
        .unwrap();
    let after_synced_alias = store.get_thread_by_id("u_alias_1").unwrap().unwrap();
    assert_eq!(after_synced_alias.alias, "");
    assert_eq!(after_synced_alias.title, "Nguyễn Văn An");
}

#[test]
fn reset_all_local_media_state_for_vault_switch_preserves_cloud_and_message_links() {
    let store = MessageStore::open(Path::new(":memory:")).unwrap();
    store
        .upsert_media_object(&MediaObjectRecord {
            sha256: "sha_local_cloud".into(),
            kind: "image".into(),
            mime: "image/jpeg".into(),
            size_bytes: 4096,
            thumb_sha256: None,
            width: Some(800),
            height: Some(600),
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some("blobs/a.bin".into()),
            is_encrypted: true,
            pin_count: 1,
            created_ts: 1000,
            last_accessed_ts: 1000,
            cloud_provider: Some("gdrive".into()),
            cloud_file_id: Some("gd_a".into()),
            cloud_encrypted: true,
            cloud_key_ver: 1,
            cloud_synced_ts: Some(1000),
        })
        .unwrap();
    store
        .upsert_media_object(&MediaObjectRecord {
            sha256: "sha_cloud_only".into(),
            kind: "file".into(),
            mime: "application/pdf".into(),
            size_bytes: 8192,
            thumb_sha256: None,
            width: None,
            height: None,
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_MISSING,
            local_rel_path: None,
            is_encrypted: true,
            pin_count: 0,
            created_ts: 1000,
            last_accessed_ts: 1000,
            cloud_provider: Some("gdrive".into()),
            cloud_file_id: Some("gd_b".into()),
            cloud_encrypted: true,
            cloud_key_ver: 1,
            cloud_synced_ts: Some(1000),
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t1".into(),
            msg_id: "m1".into(),
            variant: "primary".into(),
            url_hash: "uh_m1".into(),
            sha256: Some("sha_local_cloud".into()),
            original_name: Some("pic.jpg".into()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1000,
        })
        .unwrap();

    let reset_count = store
        .reset_all_local_media_state_for_vault_switch()
        .unwrap();
    assert_eq!(reset_count, 1);

    let obj = store.get_media_object("sha_local_cloud").unwrap().unwrap();
    assert_eq!(obj.local_state, MEDIA_LOCAL_STATE_MISSING);
    assert!(obj.local_rel_path.is_none());
    assert_eq!(obj.cloud_file_id.as_deref(), Some("gd_a"));
    assert!(obj.cloud_encrypted);

    let mm = store
        .get_message_media_record("t1", "m1", "primary")
        .unwrap()
        .unwrap();
    assert_eq!(mm.sha256.as_deref(), Some("sha_local_cloud"));
}

#[test]
fn kind_filtered_cleanup_and_message_evict_preserve_unrelated_pinned_and_shared_thumbs() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "t_thumb".into(),
            title: "Media Thread".into(),
            kind: ThreadKind::Group,
            last_ts: 5000,
            ..Default::default()
        })
        .unwrap();

    let mk_obj = |sha: &str, kind: &str, size: u64, rel: &str, pins: u32, thumb: Option<&str>| {
        MediaObjectRecord {
            sha256: sha.into(),
            kind: kind.into(),
            mime: "application/octet-stream".into(),
            size_bytes: size,
            thumb_sha256: thumb.map(str::to_string),
            width: None,
            height: None,
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some(rel.into()),
            is_encrypted: true,
            pin_count: pins,
            created_ts: 1000,
            last_accessed_ts: 1000,
            cloud_provider: None,
            cloud_file_id: None,
            cloud_encrypted: false,
            cloud_key_ver: 0,
            cloud_synced_ts: None,
        }
    };
    let link = |store: &MessageStore, mid: &str, variant: &str, sha: &str| {
        store
            .link_message_media(&MessageMediaRecord {
                thread_id: "t_thumb".into(),
                msg_id: mid.into(),
                variant: variant.into(),
                url_hash: format!("uh-{mid}-{variant}"),
                sha256: Some(sha.into()),
                original_name: None,
                saved_user_path: None,
                cdn_status: MEDIA_CDN_STATUS_OK,
                updated_ts: 1000,
            })
            .unwrap();
    };

    store
        .upsert_media_object(&mk_obj("sha_tp", "thumb", 300, "blobs/tp.bin", 0, None))
        .unwrap();
    store
        .upsert_media_object(&mk_obj(
            "sha_p",
            "photo",
            2000,
            "blobs/p.bin",
            0,
            Some("sha_tp"),
        ))
        .unwrap();
    link(&store, "m_photo", "primary", "sha_p");
    link(&store, "m_photo", "thumb", "sha_tp");

    store
        .upsert_media_object(&mk_obj("sha_tv", "thumb", 400, "blobs/tv.bin", 0, None))
        .unwrap();
    store
        .upsert_media_object(&mk_obj("sha_v", "video", 9000, "blobs/v.bin", 0, None))
        .unwrap();
    link(&store, "m_video", "primary", "sha_v");
    link(&store, "m_video", "thumb", "sha_tv");

    store
        .upsert_media_object(&mk_obj("sha_tp_pin", "thumb", 350, "blobs/tp_pin.bin", 1, None))
        .unwrap();
    store
        .upsert_media_object(&mk_obj(
            "sha_p2",
            "photo",
            1500,
            "blobs/p2.bin",
            0,
            Some("sha_tp_pin"),
        ))
        .unwrap();
    link(&store, "m_photo2", "primary", "sha_p2");
    link(&store, "m_photo2", "thumb", "sha_tp_pin");

    let photo_only = vec!["photo".to_string()];
    let (res, paths) = store
        .clear_local_media_for_thread("t_thumb", Some(&photo_only), false, false)
        .unwrap();
    assert_eq!(res.removed_objects, 2);
    assert!(paths.contains(&"blobs/p.bin".to_string()));
    assert!(paths.contains(&"blobs/tp.bin".to_string()));
    assert!(paths.contains(&"blobs/p2.bin".to_string()));
    assert!(!paths.contains(&"blobs/tv.bin".to_string()));
    assert!(!paths.contains(&"blobs/tp_pin.bin".to_string()));
    assert_eq!(
        store.get_media_object("sha_tv").unwrap().unwrap().local_state,
        MEDIA_LOCAL_STATE_LOCAL
    );
    assert_eq!(
        store.get_media_object("sha_tp_pin").unwrap().unwrap().local_state,
        MEDIA_LOCAL_STATE_LOCAL
    );

    store
        .upsert_media_object(&mk_obj("sha_sh_t", "thumb", 250, "blobs/sh_t.bin", 0, None))
        .unwrap();
    store
        .upsert_media_object(&mk_obj(
            "sha_sel_p",
            "photo",
            1000,
            "blobs/sel_p.bin",
            0,
            Some("sha_sh_t"),
        ))
        .unwrap();
    link(&store, "m_sel", "primary", "sha_sel_p");
    link(&store, "m_sel", "thumb", "sha_sh_t");
    link(&store, "m_unsel", "thumb", "sha_sh_t");

    store
        .upsert_media_object(&mk_obj("sha_pin_t2", "thumb", 260, "blobs/pin_t2.bin", 1, None))
        .unwrap();
    store
        .upsert_media_object(&mk_obj(
            "sha_sel_p2",
            "photo",
            1100,
            "blobs/sel_p2.bin",
            0,
            Some("sha_pin_t2"),
        ))
        .unwrap();
    link(&store, "m_sel2", "primary", "sha_sel_p2");
    link(&store, "m_sel2", "thumb", "sha_pin_t2");

    let (ev_res, ev_paths) = store
        .evict_local_media_for_messages(
            &[
                ("t_thumb".into(), "m_sel".into()),
                ("t_thumb".into(), "m_sel2".into()),
            ],
            false,
        )
        .unwrap();
    assert_eq!(ev_res.removed_objects, 2);
    assert!(!ev_paths.contains(&"blobs/sh_t.bin".to_string()));
    assert!(!ev_paths.contains(&"blobs/pin_t2.bin".to_string()));
    assert_eq!(
        store.get_media_object("sha_sh_t").unwrap().unwrap().local_state,
        MEDIA_LOCAL_STATE_LOCAL
    );
    assert_eq!(
        store.get_media_object("sha_pin_t2").unwrap().unwrap().local_state,
        MEDIA_LOCAL_STATE_LOCAL
    );
}

#[test]
fn in_thread_korean_choseong_search_finds_older_matches_beyond_candidate_cap() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "t_ko".into(),
            title: "Korean Chat".into(),
            kind: ThreadKind::Direct,
            last_ts: 1_700_000_100_000,
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m_ko_old".into(),
            thread_id: "t_ko".into(),
            sender_id: "u1".into(),
            sender_name: "Minji".into(),
            text: "안녕하세요 한국어 보고서 공유합니다".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_001_000,
            ..Default::default()
        })
        .unwrap();

    for i in 0..30_i64 {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("m_en_{i:02}"),
                thread_id: "t_ko".into(),
                sender_id: "u2".into(),
                sender_name: "Alex".into(),
                text: format!("Regular English status update #{i}"),
                msg_type: "chat.text".into(),
                ts: 1_700_000_010_000 + i * 1_000,
                ..Default::default()
            })
            .unwrap();
    }

    let hits = store
        .search_thread_messages("t_ko", "ㅎㄱ", None, None, None, None, 5)
        .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].msg_id, "m_ko_old");
}

#[test]
fn local_backup_import_backfills_text_before_sanitizing_text_styles() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    let thread = ThreadDto {
        id: "t_styles".into(),
        title: "Styles Thread".into(),
        kind: ThreadKind::Direct,
        last_ts: 1_700_000_010_000,
        ..Default::default()
    };
    store.upsert_thread(&thread).unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m_style_1".into(),
            thread_id: "t_styles".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: String::new(),
            msg_type: "webchat".into(),
            ts: 1_700_000_010_000,
            text_styles: None,
            ..Default::default()
        })
        .unwrap();

    let rich = MessageDto {
        msg_id: "m_style_1".into(),
        thread_id: "t_styles".into(),
        sender_id: "u1".into(),
        sender_name: "An".into(),
        text: "Quan trọng".into(),
        msg_type: "webchat".into(),
        ts: 1_700_000_010_000,
        text_styles: Some(vec![crate::chat::TextStyleSpanDto {
            start: 0,
            len: 10,
            st: "b".into(),
        }]),
        ..Default::default()
    };
    let stats = store.import_local_history_data(&[thread], &[rich]).unwrap();
    assert_eq!(stats.imported_messages, 1);

    let restored = store.get_message("t_styles", "m_style_1").unwrap().unwrap();
    assert_eq!(restored.text, "Quan trọng");
    let styles = restored
        .text_styles
        .expect("backfilled text_styles must not be dropped against pre-backfill empty text");
    assert_eq!(styles.len(), 1);
    assert_eq!(styles[0].start, 0);
    assert_eq!(styles[0].len, 10);
    assert_eq!(styles[0].st, "b");
}

#[test]
fn update_scheduled_message_rejects_switching_targetless_ai_prompt_to_message() {
    let store = MessageStore::open(Path::new(":memory:")).unwrap();
    let created = store
        .create_scheduled_message(&NewScheduledMessageInput {
            thread_id: String::new(),
            thread_title: String::new(),
            thread_kind: "direct".into(),
            task_kind: "ai_prompt".into(),
            text: "Tóm tắt tin nhắn chưa đọc".into(),
            send_at_ts: 1_800_000_000_000,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(created.task_kind, "ai_prompt");
    assert!(created.thread_id.is_empty());

    let err = store
        .update_scheduled_message(
            &created.id,
            &UpdateScheduledMessageInput {
                task_kind: Some("message".into()),
                ..Default::default()
            },
        )
        .unwrap_err()
        .to_string();
    assert!(
        err.contains("Vui lòng chọn người nhận"),
        "unexpected error: {err}"
    );
}

#[test]
fn gdrive_delta_import_preserves_local_alias_title_and_sets_cloud_encrypted_on_conflict() {
    let store = MessageStore::open(Path::new(":memory:")).unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "u_gd_alias".into(),
            title: "Sếp An".into(),
            original_name: "Nguyễn Văn An".into(),
            alias: "Sếp An".into(),
            kind: ThreadKind::Direct,
            last_ts: 1_700_000_010_000,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_media_object(&MediaObjectRecord {
            sha256: "sha_gd_conflict".into(),
            kind: "image".into(),
            mime: "image/jpeg".into(),
            size_bytes: 2048,
            thumb_sha256: None,
            width: None,
            height: None,
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some("blobs/local_only.bin".into()),
            is_encrypted: true,
            pin_count: 0,
            created_ts: 1000,
            last_accessed_ts: 1000,
            cloud_provider: None,
            cloud_file_id: None,
            cloud_encrypted: false,
            cloud_key_ver: 0,
            cloud_synced_ts: None,
        })
        .unwrap();

    let delta = HistoryDeltaBatch {
        version: HistoryDeltaBatch::CURRENT_VERSION,
        uid: "u1".into(),
        device_id: "dev-remote".into(),
        exported_ts: 1_700_000_020_000,
        threads: vec![ThreadDto {
            id: "u_gd_alias".into(),
            title: "Nguyễn Văn An".into(),
            original_name: "Nguyễn Văn An".into(),
            alias: String::new(),
            kind: ThreadKind::Direct,
            last_ts: 1_700_000_015_000,
            ..Default::default()
        }],
        messages: Vec::new(),
        folders: Vec::new(),
        thread_folders: Vec::new(),
        translations: Vec::new(),
        cloud_media: vec![HistoryCloudMediaRecord {
            thread_id: "u_gd_alias".into(),
            msg_id: "m_img_1".into(),
            variant: "primary".into(),
            url_hash: "uh_gd_1".into(),
            sha256: "sha_gd_conflict".into(),
            kind: "image".into(),
            mime: "image/jpeg".into(),
            size_bytes: 2048,
            original_name: Some("photo.jpg".into()),
            cloud_provider: "gdrive".into(),
            cloud_file_id: "gd_file_enc_1".into(),
            cloud_key_ver: 1,
            cloud_synced_ts: 1_700_000_015_000,
        }],
        deleted_messages: Vec::new(),
        deleted_threads: Vec::new(),
        messages_truncated: false,
        cloud_media_truncated: false,
        mutations_truncated: false,
        max_message_ts_cursor: None,
        max_cloud_media_cursor_ts: None,
        max_mutation_ts_cursor: None,
    };

    store
        .import_history_delta_idempotent_detailed(&delta)
        .unwrap();

    let t = store.get_thread_by_id("u_gd_alias").unwrap().unwrap();
    assert_eq!(t.alias, "Sếp An");
    assert_eq!(t.title, "Sếp An");

    let media = store.get_media_object("sha_gd_conflict").unwrap().unwrap();
    assert_eq!(media.cloud_file_id.as_deref(), Some("gd_file_enc_1"));
    assert!(
        media.cloud_encrypted,
        "cloud_encrypted must be set to true when cloud_file_id is merged on conflict"
    );
    assert_eq!(media.cloud_key_ver, 1);
}

#[test]
fn media_hub_advances_cursor_to_last_scanned_row_when_scan_cap_hit_after_early_match() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "t_hub_cursor".into(),
            title: "Vault Pagination".into(),
            kind: ThreadKind::Group,
            last_ts: 1_700_001_000_000,
            ..Default::default()
        })
        .unwrap();

    let mut batch = Vec::with_capacity(412);
    batch.push(MessageDto {
        msg_id: "m_alice_new".into(),
        thread_id: "t_hub_cursor".into(),
        sender_id: "u_alice".into(),
        sender_name: "Alice".into(),
        text: "[Tệp]".into(),
        msg_type: "share.file".into(),
        ts: 1_700_001_000_000,
        attachment_url: Some("https://b-f1-zpg-r.zdn.vn/alice-new.pdf".into()),
        attachment_name: Some("alice-new.pdf".into()),
        ..Default::default()
    });
    for i in 0..410_i64 {
        batch.push(MessageDto {
            msg_id: format!("m_bob_{i:03}"),
            thread_id: "t_hub_cursor".into(),
            sender_id: "u_bob".into(),
            sender_name: "Bob".into(),
            text: "[Tệp]".into(),
            msg_type: "share.file".into(),
            ts: 1_700_000_999_000 - i * 1_000,
            attachment_url: Some(format!("https://b-f1-zpg-r.zdn.vn/bob-{i:03}.pdf")),
            attachment_name: Some(format!("bob-{i:03}.pdf")),
            ..Default::default()
        });
    }
    batch.push(MessageDto {
        msg_id: "m_alice_old".into(),
        thread_id: "t_hub_cursor".into(),
        sender_id: "u_alice".into(),
        sender_name: "Alice".into(),
        text: "[Tệp]".into(),
        msg_type: "share.file".into(),
        ts: 1_700_000_100_000,
        attachment_url: Some("https://b-f1-zpg-r.zdn.vn/alice-old.pdf".into()),
        attachment_name: Some("alice-old.pdf".into()),
        ..Default::default()
    });
    store.upsert_messages_batch(&batch).unwrap();

    let sender_page = store
        .query_media_hub(&MediaHubQueryDto {
            category: Some("file".into()),
            sender_id: Some("u_alice".into()),
            limit: Some(5),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        sender_page
            .items
            .iter()
            .map(|it| it.msg_id.as_str())
            .collect::<Vec<_>>(),
        vec!["m_alice_new", "m_alice_old"]
    );
    assert!(!sender_page.has_more);

    let page1 = store
        .query_media_hub(&MediaHubQueryDto {
            category: Some("file".into()),
            query: Some("alice".into()),
            limit: Some(5),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        page1.items.iter().map(|it| it.msg_id.as_str()).collect::<Vec<_>>(),
        vec!["m_alice_new"]
    );
    assert!(page1.has_more);
    assert_eq!(page1.next_before_msg_id.as_deref(), Some("m_bob_398"));
    assert_eq!(page1.next_before_ts, Some(1_700_000_999_000 - 398 * 1_000));

    let page2 = store
        .query_media_hub(&MediaHubQueryDto {
            category: Some("file".into()),
            query: Some("alice".into()),
            before_ts: page1.next_before_ts,
            before_msg_id: page1.next_before_msg_id.clone(),
            limit: Some(5),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        page2.items.iter().map(|it| it.msg_id.as_str()).collect::<Vec<_>>(),
        vec!["m_alice_old"]
    );
    assert!(!page2.has_more);
}

#[test]
fn expired_ttl_messages_never_leak_across_reads_search_media_ai_or_exports() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    store
        .upsert_thread(&ThreadDto {
            id: "t_ttl_guard".into(),
            title: "Nhóm Bảo Mật TTL".into(),
            kind: ThreadKind::Group,
            last_ts: now_ms,
            ttl_ms: 60_000,
            unread_count: 5,
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m_perm".into(),
            thread_id: "t_ttl_guard".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Tin vinh vien https://example.com/ok".into(),
            msg_type: "chat.text".into(),
            ts: now_ms - 500_000,
            ttl_ms: 0,
            is_pinned: true,
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m_live_ttl".into(),
            thread_id: "t_ttl_guard".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Tin tu xoa con han TTLGUARDTOKEN".into(),
            msg_type: "chat.photo".into(),
            ts: now_ms - 5_000,
            ttl_ms: 3_600_000,
            is_pinned: true,
            attachment_url: Some("https://b-f1-zpg-r.zdn.vn/live-ttl.jpg".into()),
            attachment_name: Some("live-ttl.jpg".into()),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m_exp_text".into(),
            thread_id: "t_ttl_guard".into(),
            sender_id: "u_ghost".into(),
            sender_name: "GhostSender".into(),
            text: "BiMatHetHanDocQuyen https://example.com/expired TTLGUARDTOKEN".into(),
            msg_type: "chat.text".into(),
            ts: now_ms - 90_000,
            ttl_ms: 60_000,
            is_pinned: true,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m_exp_photo".into(),
            thread_id: "t_ttl_guard".into(),
            sender_id: "u_ghost".into(),
            sender_name: "GhostSender".into(),
            text: "[Hình ảnh]".into(),
            msg_type: "chat.photo".into(),
            ts: now_ms - 80_000,
            ttl_ms: 60_000,
            attachment_url: Some("https://b-f1-zpg-r.zdn.vn/expired-secret.jpg".into()),
            attachment_name: Some("expired-secret.jpg".into()),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_media_object(&MediaObjectRecord {
            sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(),
            kind: "photo".into(),
            mime: "image/jpeg".into(),
            size_bytes: 4096,
            thumb_sha256: None,
            width: Some(800),
            height: Some(600),
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some("aa/expired.enc".into()),
            is_encrypted: true,
            pin_count: 0,
            created_ts: now_ms - 80_000,
            last_accessed_ts: now_ms - 80_000,
            cloud_provider: None,
            cloud_file_id: None,
            cloud_encrypted: true,
            cloud_key_ver: 1,
            cloud_synced_ts: None,
        })
        .unwrap();
    store
        .link_message_media(&MessageMediaRecord {
            thread_id: "t_ttl_guard".into(),
            msg_id: "m_exp_photo".into(),
            variant: "primary".into(),
            url_hash: "hash_exp_photo".into(),
            sha256: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
            original_name: Some("expired-secret.jpg".into()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: now_ms - 80_000,
        })
        .unwrap();

    assert!(store.get_message("t_ttl_guard", "m_exp_text").unwrap().is_none());
    assert!(store.get_message("t_ttl_guard", "m_exp_photo").unwrap().is_none());
    assert!(store.get_message("t_ttl_guard", "m_live_ttl").unwrap().is_some());

    let loaded = store.load_messages("t_ttl_guard", None, 50).unwrap();
    let loaded_ids: Vec<&str> = loaded.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(loaded_ids, vec!["m_perm", "m_live_ttl"]);

    let around = store
        .load_messages_around("t_ttl_guard", now_ms - 85_000, 10, 10)
        .unwrap();
    assert!(around.iter().all(|m| !m.msg_id.starts_with("m_exp_")));

    let pinned = store.list_pinned_messages("t_ttl_guard", 20).unwrap();
    assert!(pinned.iter().all(|m| m.msg_id != "m_exp_text"));

    let (drawer_media, _drawer_files) = store.list_thread_media("t_ttl_guard", 20).unwrap();
    assert_eq!(
        drawer_media.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
        vec!["m_live_ttl"]
    );
    let drawer_links = store.list_thread_links("t_ttl_guard", 20).unwrap();
    assert_eq!(
        drawer_links.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
        vec!["m_perm"]
    );

    assert!(store.search_messages("BiMatHetHanDocQuyen", 20).unwrap().is_empty());
    let fts_shared = store.search_messages("TTLGUARDTOKEN", 20).unwrap();
    assert_eq!(
        fts_shared.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
        vec!["m_live_ttl"]
    );
    assert!(store
        .search_thread_messages("t_ttl_guard", "", Some("u_ghost"), None, None, None, 20)
        .unwrap()
        .is_empty());
    let thread_kw = store
        .search_thread_messages("t_ttl_guard", "TTLGUARDTOKEN", None, None, None, None, 20)
        .unwrap();
    assert_eq!(
        thread_kw.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
        vec!["m_live_ttl"]
    );

    let hub_global = store.query_media_hub(&MediaHubQueryDto::default()).unwrap();
    assert!(hub_global.items.iter().all(|it| !it.msg_id.starts_with("m_exp_")));
    let hub_local = store
        .query_media_hub(&MediaHubQueryDto {
            local_only: Some(true),
            ..Default::default()
        })
        .unwrap();
    assert!(hub_local.items.is_empty());
    let hub_senders = store.list_media_hub_senders(None, None).unwrap();
    assert!(hub_senders.iter().all(|s| s.sender_id != "u_ghost"));

    let ai_msgs = store.list_unread_messages_for_summary("t_ttl_guard", 20).unwrap();
    assert!(ai_msgs.iter().all(|m| !m.msg_id.starts_with("m_exp_")));
    let (msg_cnt, _att_cnt, _max_ts) = store.thread_interaction_stats("t_ttl_guard").unwrap();
    assert_eq!(msg_cnt, 2);
    let relink = store.list_media_messages_for_relink(50).unwrap();
    assert_eq!(
        relink.iter().map(|c| c.msg_id.as_str()).collect::<Vec<_>>(),
        vec!["m_live_ttl"]
    );
    let mut streamed_all = Vec::new();
    store
        .for_each_media_message_for_relink(None, None, |c| streamed_all.push(c.msg_id))
        .unwrap();
    assert_eq!(streamed_all, vec!["m_live_ttl"]);
    let mut streamed_thread = Vec::new();
    store
        .for_each_media_message_for_relink(Some(now_ms - 86_400_000), Some("t_ttl_guard"), |c| {
            streamed_thread.push(c.msg_id)
        })
        .unwrap();
    assert_eq!(streamed_thread, vec!["m_live_ttl"]);
    let mut streamed_other_thread = Vec::new();
    store
        .for_each_media_message_for_relink(None, Some("t_other"), |c| {
            streamed_other_thread.push(c.msg_id)
        })
        .unwrap();
    assert!(streamed_other_thread.is_empty());
    let mut streamed_future = Vec::new();
    store
        .for_each_media_message_for_relink(Some(now_ms + 86_400_000), None, |c| {
            streamed_future.push(c.msg_id)
        })
        .unwrap();
    assert!(streamed_future.is_empty());
    let coverage = store.compute_photo_sync_coverage(now_ms - 86_400_000).unwrap();
    assert_eq!(coverage.total_photos, 1);

    let (_threads, exported_msgs) = store.export_local_history_data(Some("t_ttl_guard")).unwrap();
    assert_eq!(
        exported_msgs.iter().map(|m| m.msg_id.as_str()).collect::<Vec<_>>(),
        vec!["m_perm", "m_live_ttl"]
    );
    let delta = store
        .export_history_delta_since("u1", "dev1", 0, 500)
        .unwrap();
    assert!(delta.messages.iter().all(|m| !m.msg_id.starts_with("m_exp_")));

    let mut dst = MessageStore::open(Path::new(":memory:")).unwrap();
    let expired_incoming = MessageDto {
        msg_id: "m_imp_exp".into(),
        thread_id: "t_imp".into(),
        sender_id: "u1".into(),
        sender_name: "An".into(),
        text: "Đã hết hạn từ backup".into(),
        msg_type: "chat.text".into(),
        ts: now_ms - 120_000,
        ttl_ms: 60_000,
        ..Default::default()
    };
    let backup_stats = dst
        .import_local_history_data(&[], std::slice::from_ref(&expired_incoming))
        .unwrap();
    assert_eq!(backup_stats.imported_messages, 0);
    assert_eq!(backup_stats.skipped_messages, 1);
    let sync2_stats = dst
        .import_sync2_messages_chunk(&[], std::slice::from_ref(&expired_incoming))
        .unwrap();
    assert_eq!(sync2_stats.inserted_messages, 0);
    assert_eq!(sync2_stats.skipped_messages, 1);

    let mut stmt = store
        .conn
        .prepare(
            "EXPLAIN QUERY PLAN
             SELECT thread_id, msg_id, ts
             FROM hist.messages
             WHERE ttl_ms > 0 AND ts > 0 AND (ts + ttl_ms) <= ?1",
        )
        .unwrap();
    let plan: Vec<String> = stmt
        .query_map(params![now_ms], |r| r.get::<_, String>(3))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    let joined = plan.join(" | ");
    assert!(
        joined.contains("idx_messages_ttl_expiry"),
        "Expected TTL purge query to use idx_messages_ttl_expiry, got: {joined}"
    );
}

#[test]
fn search_thread_hits_keep_filters_ranking_and_substrings() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    let base = current_store_now_ms() - 60_000;
    for (offset, id, text) in [
        (1, "exact", "Lịch MAABC123 한국"),
        (2, "folded", "lich ABC123"),
        (3, "expired", "Lịch ABC123"),
        (4, "recalled", "Lịch ABC123"),
        (5, "other", "Lịch ABC123"),
    ] {
        store.upsert_message(&MessageDto {
            msg_id: id.into(),
            thread_id: if id == "other" { "other" } else { "room" }.into(),
            text: text.into(),
            ts: base + offset,
            sender_name: "Linh".into(),
            sender_id: "u1".into(),
            is_outgoing: id == "exact",
            urgency: if id == "exact" { 2 } else { 0 },
            is_recalled: id == "recalled",
            ttl_ms: if id == "expired" { 1 } else { 0 },
            ..Default::default()
        }).unwrap();
    }
    let find = |query: &str, sender: Option<&str>, from, to, urgency, limit| {
        MessageStore::search_thread_hits_with_conn(
            &store.conn, &store.cipher, "room", query, sender, from, to, urgency, limit,
        ).unwrap()
    };
    let hits = find("abc123", None, None, None, None, 10);
    assert_eq!(serde_json::to_value(hits).unwrap(), serde_json::json!([
        {"msg_id": "folded", "ts": base + 2}, {"msg_id": "exact", "ts": base + 1}
    ]));
    assert_eq!(find("lịch", None, None, None, None, 1)[0].msg_id, "exact");
    assert_eq!(find("lich", None, None, None, None, 1)[0].msg_id, "folded");
    assert_eq!(find("ㅎㄱ abc123", None, None, None, None, 1)[0].msg_id, "exact");
    assert_eq!(find("국", Some("me"), None, None, None, 1)[0].msg_id, "exact");
    assert_eq!(find("", Some("linh"), None, None, Some(2), 10).len(), 1);
    assert_eq!(find("abc123", Some("u1"), Some(base + 1), Some(base + 1), Some(2), 10).len(), 1);
    assert!(find("abc123", Some("u1"), Some(base + 2), None, Some(2), 10).is_empty());
    assert!(find("missing", None, None, None, None, 10).is_empty());
}

#[test]
fn search_thread_hits_filter_legacy_encrypted_senders() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    let cipher = DbCipher::from_raw_key_legacy_v4(&[7; 32]);
    for (id, ts, name) in [("a", 1000, "Linh"), ("b", 2000, "Hai")] {
        store.upsert_message(&MessageDto {
            msg_id: id.into(),
            thread_id: "room".into(),
            text: "Lịch MAABC123".into(),
            sender_name: name.into(),
            sender_id: id.into(),
            ts,
            ..Default::default()
        }).unwrap();
        let aad = msg_aad("room", id);
        store.conn.execute(
            "UPDATE hist.messages SET sender_id=?1, sender_name=?2, text=?3 WHERE msg_id=?4",
            params![cipher.encrypt_str(&aad, id).unwrap(), cipher.encrypt_str(&aad, name).unwrap(),
                    cipher.encrypt_str(&aad, "Lịch MAABC123").unwrap(), id],
        ).unwrap();
    }
    for (query, sender) in [("lịch", "linh"), ("abc123", "a"), ("", "a")] {
        let hits = MessageStore::search_thread_hits_with_conn(
            &store.conn, &cipher, "room", query, Some(sender), None, None, None, 1,
        ).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].msg_id, "a");
    }
}

#[test]
fn search_thread_messages_sender_filter_accurate_in_busy_group() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    let now_ms = Utc::now().timestamp_millis();
    store
        .upsert_thread(&ThreadDto {
            id: "g_busy".into(),
            title: "Nhóm Đông 1500 Tin".into(),
            kind: ThreadKind::Group,
            last_ts: now_ms,
            ..Default::default()
        })
        .unwrap();

    let mut batch = Vec::with_capacity(1_380);
    let mut ts_cursor = now_ms - 10_000_000;
    for i in 0..1_200_usize {
        ts_cursor += 1_000;
        batch.push(MessageDto {
            msg_id: format!("m_noise_{i:04}"),
            thread_id: "g_busy".into(),
            sender_id: format!("u_other_{}", i % 15),
            sender_name: format!("Member {}", i % 15),
            text: format!("baocao hang ngay so {i}"),
            msg_type: "chat.text".into(),
            ts: ts_cursor,
            ..Default::default()
        });
        if i % 9 == 0 && (i / 9) < 130 {
            let idx = i / 9;
            ts_cursor += 500;
            batch.push(MessageDto {
                msg_id: format!("m_rare_{idx:03}"),
                thread_id: "g_busy".into(),
                sender_id: "u_rare".into(),
                sender_name: "Lan Anh".into(),
                text: if idx % 2 == 0 {
                    format!("baocao cua Lan Anh dot {idx}")
                } else {
                    format!("ghi chu khac dot {idx}")
                },
                msg_type: "chat.text".into(),
                ts: ts_cursor,
                ..Default::default()
            });
        }
        if i % 40 == 0 {
            let idx = i / 40;
            ts_cursor += 250;
            batch.push(MessageDto {
                msg_id: format!("m_me_{idx:03}"),
                thread_id: "g_busy".into(),
                sender_id: "u_self".into(),
                sender_name: "Tôi".into(),
                text: format!("baocao tu toi {idx}"),
                msg_type: "chat.text".into(),
                ts: ts_cursor,
                is_outgoing: true,
                ..Default::default()
            });
        }
    }
    for idx in 130..140_usize {
        batch.push(MessageDto {
            msg_id: format!("m_rare_{idx:03}"),
            thread_id: "g_busy".into(),
            sender_id: "u_rare".into(),
            sender_name: "Lan Anh".into(),
            text: format!("baocao cu nhat {idx}"),
            msg_type: "chat.text".into(),
            ts: now_ms - 20_000_000 + (idx as i64) * 1_000,
            ..Default::default()
        });
    }
    batch.push(MessageDto {
        msg_id: "m_rare_recalled".into(),
        thread_id: "g_busy".into(),
        sender_id: "u_rare".into(),
        sender_name: "Lan Anh".into(),
        text: "baocao da thu hoi".into(),
        msg_type: "chat.text".into(),
        ts: now_ms - 500,
        is_recalled: true,
        ..Default::default()
    });
    batch.push(MessageDto {
        msg_id: "m_rare_expired".into(),
        thread_id: "g_busy".into(),
        sender_id: "u_rare".into(),
        sender_name: "Lan Anh".into(),
        text: "baocao tu xoa het han".into(),
        msg_type: "chat.text".into(),
        ts: now_ms - 90_000,
        ttl_ms: 60_000,
        ..Default::default()
    });
    store.upsert_messages_batch(&batch).unwrap();

    let by_id = store
        .search_thread_messages("g_busy", "", Some("u_rare"), None, None, None, 120)
        .unwrap();
    assert_eq!(by_id.len(), 120);
    assert!(by_id.iter().all(|m| m.sender_id == "u_rare" && !m.is_recalled));

    let by_name = store
        .search_thread_messages("g_busy", "", Some("lan anh"), None, None, None, 120)
        .unwrap();
    assert_eq!(by_name.len(), 120);

    let by_me = store
        .search_thread_messages("g_busy", "", Some("me"), None, None, None, 120)
        .unwrap();
    assert_eq!(by_me.len(), 30);
    assert!(by_me.iter().all(|m| m.is_outgoing));

    let kw_rare = store
        .search_thread_messages("g_busy", "baocao", Some("u_rare"), None, None, None, 120)
        .unwrap();
    assert_eq!(kw_rare.len(), 75);
    assert!(kw_rare.iter().all(|m| m.sender_id == "u_rare" && !m.is_recalled));
}

#[test]
fn media_hub_global_partial_index_local_only_join_and_migration() {
    let dir = phase3_temp_dir("media_hub_global_idx");
    let db_path = dir.join("history.db");

    {
        let mut store = MessageStore::open(&db_path).unwrap();
        let now_ms = Utc::now().timestamp_millis();
        store
            .upsert_thread(&ThreadDto {
                id: "t_mh_1".into(),
                title: "Kho Media 1".into(),
                kind: ThreadKind::Group,
                last_ts: now_ms,
                ..Default::default()
            })
            .unwrap();
        store
            .upsert_thread(&ThreadDto {
                id: "t_mh_2".into(),
                title: "Kho Media 2".into(),
                kind: ThreadKind::Direct,
                last_ts: now_ms,
                ..Default::default()
            })
            .unwrap();

        let mut batch = Vec::new();
        for i in 0..40_i64 {
            let tid = if i % 2 == 0 { "t_mh_1" } else { "t_mh_2" };
            batch.push(MessageDto {
                msg_id: format!("m_photo_{i:02}"),
                thread_id: tid.into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: "[Hình ảnh]".into(),
                msg_type: "chat.photo".into(),
                ts: now_ms - (40 - i) * 1_000,
                attachment_url: Some(format!("https://b-f1-zpg-r.zdn.vn/p-{i:02}.jpg")),
                attachment_name: Some(format!("p-{i:02}.jpg")),
                ..Default::default()
            });
        }
        store.upsert_messages_batch(&batch).unwrap();

        for i in [5_i64, 12, 19, 24, 31, 38] {
            let tid = if i % 2 == 0 { "t_mh_1" } else { "t_mh_2" };
            let sha = format!("{i:064x}");
            store
                .upsert_media_object(&MediaObjectRecord {
                    sha256: sha.clone(),
                    kind: "photo".into(),
                    mime: "image/jpeg".into(),
                    size_bytes: 2048 + (i as u64) * 100,
                    thumb_sha256: None,
                    width: Some(800),
                    height: Some(600),
                    duration_ms: None,
                    local_state: MEDIA_LOCAL_STATE_LOCAL,
                    local_rel_path: Some(format!("aa/{i:02}.enc")),
                    is_encrypted: true,
                    pin_count: 0,
                    created_ts: now_ms,
                    last_accessed_ts: now_ms,
                    cloud_provider: None,
                    cloud_file_id: None,
                    cloud_encrypted: true,
                    cloud_key_ver: 1,
                    cloud_synced_ts: None,
                })
                .unwrap();
            store
                .link_message_media(&MessageMediaRecord {
                    thread_id: tid.into(),
                    msg_id: format!("m_photo_{i:02}"),
                    variant: "primary".into(),
                    url_hash: format!("hash_p_{i:02}"),
                    sha256: Some(sha),
                    original_name: Some(format!("p-{i:02}.jpg")),
                    saved_user_path: None,
                    cdn_status: MEDIA_CDN_STATUS_OK,
                    updated_ts: now_ms,
                })
                .unwrap();
        }

        let explain = |sql: &str| -> String {
            let mut stmt = store.conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
            stmt.query_map([], |r| r.get::<_, String>(3))
                .unwrap()
                .map(|r| r.unwrap())
                .collect::<Vec<_>>()
                .join(" | ")
        };
        let global_plan = explain(
            "SELECT m.msg_id FROM messages m
             LEFT JOIN message_media mm
               ON mm.thread_id = m.thread_id AND mm.msg_id = m.msg_id AND mm.variant = 'primary'
             LEFT JOIN media_objects o ON o.sha256 = mm.sha256
             WHERE m.is_recalled = 0
               AND (m.index_mask & 31) != 0
               AND (m.index_mask & 1) != 0
               AND (m.ts, m.msg_id) < (1900000000000, 'm_photo_30')
             ORDER BY m.ts DESC, m.msg_id DESC
             LIMIT 120",
        );
        assert!(
            global_plan.contains("idx_messages_global_media_ts"),
            "Global Media Hub must use idx_messages_global_media_ts, got: {global_plan}"
        );
        assert!(
            !global_plan.contains("TEMP B-TREE"),
            "Global Media Hub must not sort with TEMP B-TREE, got: {global_plan}"
        );

        let local_plan = explain(
            "SELECT m.msg_id
             FROM media_objects o
             CROSS JOIN message_media mm ON mm.sha256 = o.sha256 AND mm.variant = 'primary'
             CROSS JOIN messages m ON m.thread_id = mm.thread_id AND m.msg_id = mm.msg_id
             WHERE o.local_state = 1
               AND m.is_recalled = 0
               AND (m.index_mask & 31) != 0
             ORDER BY m.ts DESC, m.msg_id DESC
             LIMIT 120",
        );
        assert!(
            (local_plan.contains("idx_media_objects_lru")
                || local_plan.contains("idx_media_objects_cloud_pending"))
                && local_plan.contains("idx_message_media_sha256"),
            "Global local_only must drive from media_objects -> message_media -> messages, got: {local_plan}"
        );

        let mut all_ids = Vec::new();
        let mut cur_ts = None;
        let mut cur_mid = None;
        loop {
            let p = store
                .query_media_hub(&MediaHubQueryDto {
                    category: Some("photo".into()),
                    before_ts: cur_ts,
                    before_msg_id: cur_mid.clone(),
                    limit: Some(15),
                    ..Default::default()
                })
                .unwrap();
            all_ids.extend(p.items.into_iter().map(|it| it.msg_id));
            if !p.has_more {
                break;
            }
            cur_ts = p.next_before_ts;
            cur_mid = p.next_before_msg_id;
        }
        assert_eq!(all_ids.len(), 40);
        assert_eq!(all_ids.first().map(String::as_str), Some("m_photo_39"));
        assert_eq!(all_ids.last().map(String::as_str), Some("m_photo_00"));

        let local_p1 = store
            .query_media_hub(&MediaHubQueryDto {
                local_only: Some(true),
                limit: Some(4),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            local_p1.items.iter().map(|it| it.msg_id.as_str()).collect::<Vec<_>>(),
            vec!["m_photo_38", "m_photo_31", "m_photo_24", "m_photo_19"]
        );
        assert!(local_p1.has_more);
        let local_p2 = store
            .query_media_hub(&MediaHubQueryDto {
                local_only: Some(true),
                before_ts: local_p1.next_before_ts,
                before_msg_id: local_p1.next_before_msg_id.clone(),
                limit: Some(4),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            local_p2.items.iter().map(|it| it.msg_id.as_str()).collect::<Vec<_>>(),
            vec!["m_photo_12", "m_photo_05"]
        );
        assert!(!local_p2.has_more);

        let thread_local = store
            .query_media_hub(&MediaHubQueryDto {
                thread_id: Some("t_mh_1".into()),
                local_only: Some(true),
                limit: Some(10),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            thread_local.items.iter().map(|it| it.msg_id.as_str()).collect::<Vec<_>>(),
            vec!["m_photo_38", "m_photo_24", "m_photo_12"]
        );

        store
            .conn
            .execute_batch(
                "DROP INDEX IF EXISTS hist.idx_messages_global_media_ts;
                 DELETE FROM main.store_meta WHERE k = 'migrated_v5_global_media_index_v1';",
            )
            .unwrap();
    }

    let reopened = MessageStore::open(&db_path).unwrap();
    let idx_exists: bool = reopened
        .conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM hist.sqlite_master WHERE type = 'index' AND name = 'idx_messages_global_media_ts')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(idx_exists);
    let flag: Option<String> = reopened
        .get_meta_string("migrated_v5_global_media_index_v1")
        .unwrap();
    assert_eq!(flag.as_deref(), Some("1"));
    drop(reopened);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn load_messages_auto_enriches_legacy_attachment_quotes_from_sqlite_and_respects_recall() {
    let dir = std::env::temp_dir().join(format!(
        "teza-quote-enrich-{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("store.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "t-quote-legacy".into(),
            title: "Nhóm Tài Liệu".into(),
            kind: ThreadKind::Group,
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m-orig-file".into(),
            cli_msg_id: Some("1796000001000".into()),
            thread_id: "t-quote-legacy".into(),
            sender_id: "u-an".into(),
            sender_name: "An".into(),
            text: "[Tệp đính kèm]".into(),
            msg_type: "share.file".into(),
            ts: 1_796_000_001_000,
            attachment_url: Some("https://f10-zpc.zdn.vn/KeHoach_T12.xlsx".into()),
            attachment_name: Some("KeHoach_T12.xlsx".into()),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m-orig-photo".into(),
            thread_id: "t-quote-legacy".into(),
            sender_id: "u-lan".into(),
            sender_name: "Lan".into(),
            text: "[Hình ảnh]".into(),
            msg_type: "chat.photo".into(),
            ts: 1_796_000_002_000,
            attachment_url: Some("https://f5-zpg-r.zdn.vn/p_orig.jpg".into()),
            thumb_url: Some("https://f5-zpg-r.zdn.vn/p_thumb.jpg".into()),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m-orig-recalled".into(),
            thread_id: "t-quote-legacy".into(),
            sender_id: "u-an".into(),
            sender_name: "An".into(),
            text: "[Tin nhắn đã thu hồi]".into(),
            msg_type: "share.file".into(),
            ts: 1_796_000_003_000,
            is_recalled: true,
            attachment_name: Some("BiMat_NoiBo.pdf".into()),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m-reply-file".into(),
            thread_id: "t-quote-legacy".into(),
            sender_id: "u-me".into(),
            sender_name: "Bạn".into(),
            text: "Em đã cập nhật cột tổng hợp rồi".into(),
            msg_type: "chat.text".into(),
            ts: 1_796_000_010_000,
            is_outgoing: true,
            quote: Some(QuoteRef {
                msg_id: "1796000001000".into(),
                sender_name: "An".into(),
                snippet: "[Tin nhắn đính kèm]".into(),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m-reply-photo".into(),
            thread_id: "t-quote-legacy".into(),
            sender_id: "u-me".into(),
            sender_name: "Bạn".into(),
            text: "Rõ rồi chị".into(),
            msg_type: "chat.text".into(),
            ts: 1_796_000_011_000,
            is_outgoing: true,
            quote: Some(QuoteRef {
                msg_id: "m-orig-photo".into(),
                sender_name: "Lan".into(),
                snippet: "[Tin nhắn đính kèm]".into(),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            msg_id: "m-reply-recalled".into(),
            thread_id: "t-quote-legacy".into(),
            sender_id: "u-me".into(),
            sender_name: "Bạn".into(),
            text: "Gửi lại giúp em".into(),
            msg_type: "chat.text".into(),
            ts: 1_796_000_012_000,
            is_outgoing: true,
            quote: Some(QuoteRef {
                msg_id: "m-orig-recalled".into(),
                sender_name: "An".into(),
                snippet: "[Tin nhắn đính kèm]".into(),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();

    let latest = store.load_messages("t-quote-legacy", None, 3).unwrap();
    assert_eq!(latest.len(), 3);

    let q_file = latest[0].quote.as_ref().expect("enriched file quote");
    assert_eq!(q_file.msg_type.as_deref(), Some("share.file"));
    assert_eq!(q_file.attachment_name.as_deref(), Some("KeHoach_T12.xlsx"));
    assert_eq!(q_file.snippet, "[Tập tin] KeHoach_T12.xlsx");

    let q_photo = latest[1].quote.as_ref().expect("enriched photo quote");
    assert_eq!(q_photo.msg_type.as_deref(), Some("chat.photo"));
    assert_eq!(q_photo.thumb_url.as_deref(), Some("https://f5-zpg-r.zdn.vn/p_thumb.jpg"));
    assert_eq!(q_photo.snippet, "[Hình ảnh]");

    let q_recalled = latest[2].quote.as_ref().expect("recalled quote untouched");
    assert_eq!(q_recalled.attachment_name, None);
    assert_eq!(q_recalled.snippet, "[Tin nhắn đính kèm]");

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn load_messages_populates_existing_saved_path_and_skips_missing_files() {
    let dir = std::env::temp_dir().join(format!(
        "teza-saved-path-enrich-{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let _ = std::fs::create_dir_all(&dir);
    let db_path = dir.join("store.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "t-saved-files".into(),
            title: "Tài liệu dự án".into(),
            kind: ThreadKind::Direct,
            ..Default::default()
        })
        .unwrap();

    let real_file = dir.join("BaoCao.xlsx");
    std::fs::write(&real_file, b"xlsx-bytes").unwrap();
    let missing_file = dir.join("DaBiXoa.pdf");

    store
        .upsert_message(&MessageDto {
            msg_id: "m-exists".into(),
            thread_id: "t-saved-files".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Tập tin] BaoCao.xlsx".into(),
            msg_type: "share.file".into(),
            ts: 1_796_200_001_000,
            attachment_url: Some("https://f10-zpc.zdn.vn/BaoCao.xlsx".into()),
            attachment_name: Some("BaoCao.xlsx".into()),
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            msg_id: "m-missing".into(),
            thread_id: "t-saved-files".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "[Tập tin] DaBiXoa.pdf".into(),
            msg_type: "share.file".into(),
            ts: 1_796_200_002_000,
            attachment_url: Some("https://f10-zpc.zdn.vn/DaBiXoa.pdf".into()),
            attachment_name: Some("DaBiXoa.pdf".into()),
            ..Default::default()
        })
        .unwrap();

    let real_str = real_file.to_string_lossy().into_owned();
    let missing_str = missing_file.to_string_lossy().into_owned();
    store
        .set_message_saved_path("t-saved-files", "m-exists", &real_str)
        .unwrap();
    store
        .set_message_saved_path("t-saved-files", "m-missing", &missing_str)
        .unwrap();

    let loaded = store.load_messages("t-saved-files", None, 10).unwrap();
    assert_eq!(loaded.len(), 2);
    assert_eq!(loaded[0].saved_path.as_deref(), Some(real_str.as_str()));
    assert_eq!(loaded[1].saved_path, None);

    store
        .clear_message_saved_path("t-saved-files", "m-exists")
        .unwrap();
    let after_clear = store.load_messages("t-saved-files", None, 10).unwrap();
    assert_eq!(after_clear[0].saved_path, None);

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn search_messages_excludes_hidden_threads_and_recalled_in_sql_without_dropping_visible_hits() {
    let dir = std::env::temp_dir().join(format!(
        "teza_fts_hidden_sql_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::create_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("msg.db")).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "t_hidden_heavy".into(),
            title: "Hidden Heavy".into(),
            is_hidden: true,
            last_ts: 9_000_000,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "t_visible_normal".into(),
            title: "Visible Normal".into(),
            is_hidden: false,
            last_ts: 1_000_000,
            ..Default::default()
        })
        .unwrap();

    for i in 0..160 {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("h_{i}"),
                thread_id: "t_hidden_heavy".into(),
                sender_id: "u_hidden".into(),
                sender_name: "Hidden User".into(),
                text: format!("bao cao tien do phien ban {i}"),
                ts: 5_000_000 + i,
                ..Default::default()
            })
            .unwrap();
    }

    for i in 0..5 {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("v_{i}"),
                thread_id: "t_visible_normal".into(),
                sender_id: "u_vis".into(),
                sender_name: "Visible User".into(),
                text: format!("bao cao tien do hop le {i}"),
                ts: 1_000_000 + i,
                ..Default::default()
            })
            .unwrap();
    }

    for i in 0..35 {
        store
            .upsert_message(&MessageDto {
                msg_id: format!("r_{i}"),
                thread_id: "t_visible_normal".into(),
                sender_id: "u_vis".into(),
                sender_name: "Visible User".into(),
                text: format!("bao cao tien do da thu hoi {i}"),
                ts: 2_000_000 + i,
                is_recalled: true,
                ..Default::default()
            })
            .unwrap();
    }

    let visible_all = store
        .search_messages_with_options("bao cao tien do", 30, false)
        .unwrap();
    assert_eq!(visible_all.len(), 30);
    assert!(visible_all.iter().all(|m| m.thread_id == "t_visible_normal"));

    let visible_no_recalled = store
        .search_messages_with_options("bao cao tien do", 30, true)
        .unwrap();
    assert_eq!(visible_no_recalled.len(), 5);
    assert!(visible_no_recalled
        .iter()
        .all(|m| m.thread_id == "t_visible_normal" && !m.is_recalled));

    let substring_hits = store
        .search_messages_with_options("hop le", 10, true)
        .unwrap();
    assert_eq!(substring_hits.len(), 5);
    assert!(substring_hits
        .iter()
        .all(|m| m.thread_id == "t_visible_normal"));

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn message_store_and_reader_pool_shrink_memory_safely() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-shrink-mem-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let store = MessageStore::open(&dir.join("msg.db")).unwrap();
    let reader = store.create_reader().unwrap();
    assert_eq!(reader.pool.len(), WAL_READER_POOL_SIZE);

    store.shrink_memory();
    reader.shrink_memory();

    let threads = reader.list_threads(FolderFilter::All).unwrap();
    assert!(threads.is_empty());

    drop(reader);
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn search_messages_requires_contiguous_phrase_and_prioritizes_exact_vietnamese_accents() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-phrase-search-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let mut store = MessageStore::open(&dir.join("msg.db")).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "t_phrase".into(),
            title: "Nhóm sản xuất".into(),
            kind: ThreadKind::Group,
            ..Default::default()
        })
        .unwrap();

    let samples = [
        ("m_exact_older", "Anh ơi hàng này có không?", 1_000_001),
        ("m_unaccented_newer", "Anh oi hang nay co khong?", 1_000_005),
        ("m_scattered_prefix", "Công ty hôm nay không làm tăng ca", 1_000_006),
        ("m_scattered_gap", "Có việc gấp nên không đi được", 1_000_007),
        ("m_reversed", "Không có hàng trong kho đâu", 1_000_008),
    ];
    for (mid, text, ts) in samples {
        store
            .upsert_message(&MessageDto {
                msg_id: mid.into(),
                thread_id: "t_phrase".into(),
                sender_id: "u1".into(),
                sender_name: "An".into(),
                text: text.into(),
                ts,
                ..Default::default()
            })
            .unwrap();
    }

    let global_hits = store.search_messages("có không", 20).unwrap();
    let global_ids: Vec<&str> = global_hits.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(global_ids, vec!["m_exact_older", "m_unaccented_newer"]);

    let thread_hits = store
        .search_thread_messages("t_phrase", "có không", None, None, None, None, 20)
        .unwrap();
    let thread_ids: Vec<&str> = thread_hits.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(thread_ids, vec!["m_exact_older", "m_unaccented_newer"]);

    let unaccented_query = store.search_messages("co khong", 20).unwrap();
    let unaccented_ids: Vec<&str> = unaccented_query.iter().map(|m| m.msg_id.as_str()).collect();
    assert_eq!(unaccented_ids, vec!["m_unaccented_newer", "m_exact_older"]);

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn fts_rowid_reuse_cannot_substitute_another_message() {
    let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "chat".into(),
            kind: ThreadKind::Group,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            thread_id: "chat".into(),
            msg_id: "current".into(),
            text: "current message".into(),
            ts: 123456789,
            sender_id: "u1".into(),
            ..Default::default()
        })
        .unwrap();
    let changed = store
        .conn
        .execute(
            "UPDATE hist.messages_fts SET msg_id='previous', text_norm='archivedword'
             WHERE thread_id='chat' AND msg_id='current'",
            [],
        )
        .unwrap();
    assert_eq!(changed, 1);
    assert!(store.search_messages("archivedword", 10).unwrap().is_empty());
    assert!(store
        .search_thread_messages("chat", "archivedword", None, None, None, None, 10)
        .unwrap()
        .is_empty());
}

#[test]
fn chat_reads_do_not_wait_for_search_or_pool_locks() {
    let dir = std::env::temp_dir().join(format!(
        "teza-chat-reader-isolated-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let store = MessageStore::open(&dir.join("msg.db")).unwrap();
    let reader = store.create_reader().unwrap();
    std::thread::scope(|scope| {
        let _search_guard = reader.search.lock().unwrap();
        let pool_guards = reader
            .pool
            .iter()
            .map(|s| s.lock().unwrap())
            .collect::<Vec<_>>();
        let (tx, rx) = std::sync::mpsc::channel();
        let reader = &reader;
        scope.spawn(move || {
            assert!(reader.list_threads_window(FolderFilter::All, 50, 0).unwrap().0.is_empty());
            assert!(reader.list_chat_folders().unwrap().is_empty());
            assert!(reader.get_thread_kind("test").unwrap().is_none());
            assert!(reader.list_pinned_messages("test", 10).unwrap().is_empty());
            assert!(!reader.has_duplicate_poll_messages("test").unwrap());
            assert!(!reader.has_synthetic_reminder_messages("test").unwrap());
            assert!(reader
                .load_thread_page_bundle("test", None, None, 61)
                .unwrap()
                .0
                .is_empty());
            assert!(reader.find_groups_by_member_uids(&["u1".into()]).unwrap().is_empty());
            tx.send(()).unwrap();
        });
        let result = rx.recv_timeout(std::time::Duration::from_secs(3));
        drop(pool_guards);
        drop(_search_guard);
        result.expect("chat reads must stay isolated from search and background pool locks");
    });
    drop(reader);
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn search_previews_honors_cancellation_without_leaking_progress_hook() {
    let dir = phase3_temp_dir("search-previews-smooth");
    let mut store = MessageStore::open(&dir.join("msg.db")).unwrap();
    for tid in ["alpha", "beta"] {
        store
            .upsert_thread(&ThreadDto {
                id: tid.into(),
                title: tid.into(),
                kind: ThreadKind::Direct,
                ..Default::default()
            })
            .unwrap();
        for n in 0..50 {
            store
                .upsert_message(&MessageDto {
                    thread_id: tid.into(),
                    msg_id: format!("msg-{n:03}"),
                    ts: 10_000 + n * 2 + i64::from(tid == "beta"),
                    sender_id: "user".into(),
                    sender_name: "Sender".into(),
                    text: if n % 3 == 0 { "có hàng" } else { "co hang" }.into(),
                    attachment_url: Some("https://example.com/test".into()),
                    ..Default::default()
                })
                .unwrap();
        }
    }
    let reader = store.create_reader().unwrap();
    let flag = Arc::new(AtomicBool::new(true));
    assert!(reader
        .search_previews("có", 60, true, flag.clone())
        .unwrap()
        .is_empty());
    flag.store(false, Ordering::Relaxed);
    for query in ["có", "co", "khongtimthay"] {
        let full = store.search_messages_with_options(query, 60, true).unwrap();
        let previews = reader
            .search_previews(query, 60, true, flag.clone())
            .unwrap();
        assert_eq!(full.len(), previews.len());
        assert_eq!(full.len(), if query == "khongtimthay" { 0 } else { 60 });
        for (m, hit) in full.iter().zip(previews.iter()) {
            assert_eq!(
                (&m.thread_id, &m.msg_id, m.ts, &m.text, &m.sender_name),
                (
                    &hit.thread_id,
                    &hit.msg_id,
                    hit.ts,
                    &hit.text,
                    &hit.sender_name
                )
            );
            assert!(hit.attachment_url.is_none());
            assert!(m.attachment_url.is_some());
        }
    }
    flag.store(true, Ordering::Relaxed);
    for _ in 0..3 {
        assert_eq!(reader.search_messages("co", 60).unwrap().len(), 60);
    }
    drop(reader);
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn synthetic_reminder_check_uses_glob_prefixes_precisely() {
    let temp = phase3_temp_dir("reminder-glob-prefix");
    let mut store = MessageStore::open(&temp.join("msg.db")).unwrap();
    for (tid, msg_id, expected) in [
        ("one", "rem-123", true),
        ("two", "local-rem-456", true),
        ("three", "not-rem-789", false),
        ("four", "local-reminder", false),
    ] {
        store
            .upsert_message(&MessageDto {
                thread_id: tid.to_owned(),
                msg_id: msg_id.to_owned(),
                ts: 1,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            store.has_synthetic_reminder_messages(tid).unwrap(),
            expected
        );
    }
    drop(store);
    let _ = std::fs::remove_dir_all(&temp);
}

#[test]
fn deleting_old_message_does_not_corrupt_newer_unfetched_preview_or_unread() {
    let temp = phase3_temp_dir("delete-old-msg-preserves-newer-preview");
    let mut store = MessageStore::open(&temp.join("msg.db")).unwrap();

    store
        .upsert_thread(&ThreadDto {
            id: "t-gap-del".into(),
            title: "Lan".into(),
            kind: ThreadKind::Direct,
            last_preview: "Tin mới chưa tải về".into(),
            last_ts: 1_796_500_050_000,
            unread_count: 2,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            thread_id: "t-gap-del".into(),
            msg_id: "m-old".into(),
            sender_id: "u2".into(),
            sender_name: "Lan".into(),
            text: "Tin cũ đã xem".into(),
            msg_type: "chat.text".into(),
            ts: 1_796_500_010_000,
            ..Default::default()
        })
        .unwrap();

    assert!(store.delete_message("t-gap-del", "m-old").unwrap());
    assert_eq!(store.repair_stale_deleted_thread_previews().unwrap(), 0);
    assert!(store.has_thread_preview_message_gap("t-gap-del").unwrap());

    let th = store.get_thread_by_id("t-gap-del").unwrap().unwrap();
    assert_eq!(th.last_preview, "Tin mới chưa tải về");
    assert_eq!(th.last_ts, 1_796_500_050_000);
    assert_eq!(th.unread_count, 2);

    drop(store);
    let _ = std::fs::remove_dir_all(&temp);
}

#[test]
fn messages_fts_preserves_existing_ts_and_sender_on_conflict() {
    let temp = phase3_temp_dir("fts-conflict-preserves-ts-sender");
    let mut store = MessageStore::open(&temp.join("msg.db")).unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "t-fts-c".into(),
            title: "Group FTS".into(),
            kind: ThreadKind::Group,
            last_ts: 1_796_500_100_000,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_message(&MessageDto {
            thread_id: "t-fts-c".into(),
            msg_id: "m-fts-1".into(),
            sender_id: "u1".into(),
            sender_name: "Nguyễn Văn An".into(),
            text: "Báo cáo lô hàng SMT".into(),
            msg_type: "chat.text".into(),
            ts: 1_796_500_100_000,
            ..Default::default()
        })
        .unwrap();

    store
        .upsert_message(&MessageDto {
            thread_id: "t-fts-c".into(),
            msg_id: "m-fts-1".into(),
            sender_id: "u1".into(),
            sender_name: String::new(),
            text: "Báo cáo lô hàng SMT cập nhật".into(),
            msg_type: "chat.text".into(),
            ts: 0,
            ..Default::default()
        })
        .unwrap();

    let (fts_ts, fts_sender): (i64, String) = store
        .conn
        .query_row(
            "SELECT ts, sender_name FROM hist.messages_fts WHERE thread_id = ?1 AND msg_id = ?2",
            params!["t-fts-c", "m-fts-1"],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(fts_ts, 1_796_500_100_000);
    assert!(fts_sender.contains("nguyen van an"));

    drop(store);
    let _ = std::fs::remove_dir_all(&temp);
}

#[test]
fn upgrade_existing_v5_db_without_gdrive_deleted_msg_ts_allows_message_deletion() {
    let temp = phase3_temp_dir("upgrade-v5-missing-msg-ts");
    let db_path = temp.join("msg.db");
    {
        let mut store = MessageStore::open(&db_path).unwrap();
        store
            .upsert_thread(&ThreadDto {
                id: "t-up".into(),
                title: "Upgrade Test".into(),
                original_name: "Upgrade Test".into(),
                alias: String::new(),
                avatar: String::new(),
                kind: ThreadKind::Direct,
                last_preview: "hello".into(),
                last_ts: 1_796_500_000_000,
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
            })
            .unwrap();
        store
            .upsert_message(&MessageDto {
                msg_id: "m-up-1".into(),
                cli_msg_id: None,
                thread_id: "t-up".into(),
                sender_id: "u1".into(),
                sender_name: "Tester".into(),
                text: "message to delete".into(),
                msg_type: "webchat".into(),
                ts: 1_796_500_000_000,
                is_outgoing: true,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions: vec![],
                reaction_actors: vec![],
                attachment_url: None,
                attachment_name: None,
                saved_path: None,
                mentions: vec![],
                group_layout_id: None,
                urgency: 0,
                duration_ms: None,
                thumb_url: None,
                text_styles: None,
                ttl_ms: 0,
            })
            .unwrap();
        store
            .conn
            .execute_batch(
                "DROP TABLE main.gdrive_deleted_messages;
                 CREATE TABLE main.gdrive_deleted_messages (
                     thread_id TEXT NOT NULL,
                     msg_id TEXT NOT NULL,
                     deleted_ts INTEGER NOT NULL,
                     local_mutation_ts INTEGER NOT NULL DEFAULT 0,
                     PRIMARY KEY (thread_id, msg_id)
                 );
                 DELETE FROM main.store_meta WHERE k = 'migrated_v5_gdrive_deleted_msg_ts_v1';",
            )
            .unwrap();
    }

    let mut reopened = MessageStore::open(&db_path).unwrap();
    let deleted = reopened.delete_message("t-up", "m-up-1").unwrap();
    assert!(deleted);

    let stored_msg_ts: i64 = reopened
        .conn
        .query_row(
            "SELECT msg_ts FROM main.gdrive_deleted_messages WHERE thread_id = ?1 AND msg_id = ?2",
            params!["t-up", "m-up-1"],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stored_msg_ts, 1_796_500_000_000);

    drop(reopened);
    let _ = std::fs::remove_dir_all(&temp);
}

#[test]
fn find_quoted_message_resolves_photo_by_cli_msg_id_group_prefix_and_thumb_url() {
    let dir = std::env::temp_dir().join(format!(
        "teza-store-find-quote-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("find_quote.db");
    let mut store = MessageStore::open(&db_path).unwrap();

    let photo = MessageDto {
        msg_id: "790011223344".into(),
        cli_msg_id: Some("1782286269667".into()),
        thread_id: "7560225984834507848".into(),
        sender_id: "u1".into(),
        sender_name: "An".into(),
        text: "[Hình ảnh]".into(),
        msg_type: "chat.photo".into(),
        ts: 1_782_286_269_667,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: Some(
            "https://f48-zpg-r.zdn.vn/abc/123/6e9b4f1a2c3d4e5f6a7b8c9d.jpg".into(),
        ),
        attachment_name: Some("photo.jpg".into()),
        thumb_url: Some(
            "https://t-f48-zpg-r.zdn.vn/abc/123/6e9b4f1a2c3d4e5f6a7b8c9d.jpg".into(),
        ),
        ..Default::default()
    };
    store.upsert_message(&photo).unwrap();

    let by_cli = store
        .find_quoted_message(
            "group_7560225984834507848",
            "0",
            Some("1782286269667"),
            None,
            None,
        )
        .unwrap();
    assert_eq!(by_cli.as_ref().map(|m| m.msg_id.as_str()), Some("790011223344"));

    let by_cli_as_mid = store
        .find_quoted_message("group_7560225984834507848", "1782286269667", None, None, None)
        .unwrap();
    assert_eq!(
        by_cli_as_mid.as_ref().map(|m| m.msg_id.as_str()),
        Some("790011223344")
    );

    let by_thumb = store
        .find_quoted_message(
            "group_7560225984834507848",
            "999888777",
            None,
            Some("http://t-f99-zpg-r.zdn.vn/xyz/999/6e9b4f1a2c3d4e5f6a7b8c9d.jpg?sig=1"),
            Some(1_782_286_279_000),
        )
        .unwrap();
    assert_eq!(
        by_thumb.as_ref().map(|m| m.msg_id.as_str()),
        Some("790011223344")
    );

    let no_match = store
        .find_quoted_message(
            "group_7560225984834507848",
            "0",
            None,
            Some("https://other.invalid/different/photo.jpg"),
            Some(1_782_286_279_000),
        )
        .unwrap();
    assert!(no_match.is_none());

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn upgrade_existing_v5_db_creates_saved_media_library_and_birthday_notes() {
    let temp = std::env::temp_dir().join(format!(
        "teza-store-upgrade-media-lib-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&temp);
    std::fs::create_dir_all(&temp).unwrap();
    let db_path = temp.join("messages.db");

    {
        let store = MessageStore::open(&db_path).unwrap();
        store
            .conn
            .execute_batch(
                "DROP TABLE IF EXISTS main.saved_media_library;
                 DROP TABLE IF EXISTS main.contact_birthday_notes;
                 DELETE FROM main.store_meta WHERE k = 'migrated_v5_media_library_v1';",
            )
            .unwrap();
    }

    let reopened = MessageStore::open(&db_path).unwrap();
    let stats = reopened.get_media_library_stats(&temp).unwrap();
    assert_eq!(stats.total_count, 0);
    let note_count: i64 = reopened
        .conn
        .query_row("SELECT COUNT(1) FROM main.contact_birthday_notes", [], |r| r.get(0))
        .unwrap();
    assert_eq!(note_count, 0);

    drop(reopened);
    let _ = std::fs::remove_dir_all(&temp);
}

#[test]
fn refresh_group_preview_without_rewind_preserves_newer_preview_and_unread() {
    let temp = phase3_temp_dir("refresh-group-preview-no-rewind");
    let mut store = MessageStore::open(&temp.join("msg.db")).unwrap();

    // Case A: group thread with server preview/unread and zero local messages.
    store
        .upsert_thread(&ThreadDto {
            id: "g-hydrate-1".into(),
            title: "Nhóm Sản Xuất".into(),
            kind: ThreadKind::Group,
            last_preview: "An: Tin mới từ server".into(),
            last_ts: 1_798_500_200_000,
            unread_count: 4,
            ..Default::default()
        })
        .unwrap();
    assert!(!store.refresh_group_preview_without_rewind("g-hydrate-1").unwrap());
    let row = store.get_thread_by_id("g-hydrate-1").unwrap().unwrap();
    assert_eq!(row.last_preview, "An: Tin mới từ server");
    assert_eq!(row.last_ts, 1_798_500_200_000);
    assert_eq!(row.unread_count, 4);

    // Case B: only an older local message exists (msg_ts < thread_ts) -> must not rewind.
    store
        .upsert_message(&MessageDto {
            msg_id: "m-old-1".into(),
            thread_id: "g-hydrate-1".into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Tin cũ hôm qua".into(),
            msg_type: "chat.text".into(),
            ts: 1_798_500_100_000,
            ..Default::default()
        })
        .unwrap();
    assert!(!store.refresh_group_preview_without_rewind("g-hydrate-1").unwrap());
    let row = store.get_thread_by_id("g-hydrate-1").unwrap().unwrap();
    assert_eq!(row.last_preview, "An: Tin mới từ server");
    assert_eq!(row.last_ts, 1_798_500_200_000);
    assert_eq!(row.unread_count, 4);

    // Case C: latest local message matches thread_ts and current preview lacks sender prefix.
    store
        .upsert_message(&MessageDto {
            msg_id: "m-latest-2".into(),
            thread_id: "g-hydrate-1".into(),
            sender_id: "u2".into(),
            sender_name: "Bình".into(),
            text: "Chào cả nhóm".into(),
            msg_type: "chat.text".into(),
            ts: 1_798_500_200_000,
            ..Default::default()
        })
        .unwrap();
    store
        .conn
        .execute(
            "UPDATE threads SET last_preview = ?1, unread_count = 4 WHERE id = ?2",
            params!["Chào cả nhóm", "g-hydrate-1"],
        )
        .unwrap();
    assert!(store.refresh_group_preview_without_rewind("g-hydrate-1").unwrap());
    let row = store.get_thread_by_id("g-hydrate-1").unwrap().unwrap();
    assert_eq!(row.last_preview, "Bình: Chào cả nhóm");
    assert_eq!(row.last_ts, 1_798_500_200_000);
    assert_eq!(row.unread_count, 4);

    // Case D: idempotent when already up-to-date.
    assert!(!store.refresh_group_preview_without_rewind("g-hydrate-1").unwrap());

    drop(store);
    let _ = std::fs::remove_dir_all(&temp);
}

#[test]
fn upsert_thread_watermark_refresh_never_downgrades_group_to_direct() {
    let temp = phase3_temp_dir("watermark-no-group-downgrade");
    let mut store = MessageStore::open(&temp.join("msg.db")).unwrap();

    // 1) Resurrected group thread with an active clear watermark: stale Direct upsert
    //    (last_ts <= cleared_before_ts) must NOT downgrade kind or overwrite group title/avatar.
    let gid = "5395913642515349161";
    store
        .upsert_thread(&ThreadDto {
            id: gid.into(),
            title: "Nhóm Giao Hàng".into(),
            original_name: "Nhóm Giao Hàng".into(),
            avatar: "https://example.com/group.jpg".into(),
            kind: ThreadKind::Group,
            last_ts: 1_798_500_100_000,
            ..Default::default()
        })
        .unwrap();
    let _ = store.clear_and_delete_thread(gid, 1_798_500_150_000).unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: gid.into(),
            title: "Nhóm Giao Hàng".into(),
            original_name: "Nhóm Giao Hàng".into(),
            avatar: "https://example.com/group.jpg".into(),
            kind: ThreadKind::Group,
            last_preview: "Lan: Đã nhận".into(),
            last_ts: 1_798_500_200_000,
            last_read_in_ts: 1_798_500_100_000,
            unread_count: 1,
            ..Default::default()
        })
        .unwrap();

    // Enters clear-watermark branch (last_ts <= 1_798_500_150_000) with misclassified Direct kind.
    store
        .upsert_thread(&ThreadDto {
            id: gid.into(),
            title: "Lan".into(),
            original_name: "Lan".into(),
            avatar: "https://example.com/lan.jpg".into(),
            kind: ThreadKind::Direct,
            last_preview: "Đã nhận".into(),
            last_ts: 1_798_500_140_000,
            ..Default::default()
        })
        .unwrap();
    let row = store.get_thread_by_id(gid).unwrap().unwrap();
    assert_eq!(row.kind, ThreadKind::Group);
    assert_eq!(row.title, "Nhóm Giao Hàng");
    assert_eq!(row.avatar, "https://example.com/group.jpg");

    // 2) Enters main ON CONFLICT branch (last_ts > clear watermark) with misclassified Direct kind.
    store
        .upsert_thread(&ThreadDto {
            id: gid.into(),
            title: "Lan".into(),
            original_name: "Lan".into(),
            avatar: "https://example.com/lan.jpg".into(),
            kind: ThreadKind::Direct,
            last_preview: "Đã nhận".into(),
            last_ts: 1_798_500_180_000,
            last_read_in_ts: 1_798_500_200_000,
            unread_count: 0,
            ..Default::default()
        })
        .unwrap();
    let row2 = store.get_thread_by_id(gid).unwrap().unwrap();
    assert_eq!(row2.kind, ThreadKind::Group);
    assert_eq!(row2.title, "Nhóm Giao Hàng");
    assert_eq!(row2.avatar, "https://example.com/group.jpg");
    assert_eq!(row2.last_read_in_ts, 1_798_500_200_000);

    drop(store);
    let _ = std::fs::remove_dir_all(&temp);
}

#[test]
fn stale_direct_alias_cannot_rename_or_clear_a_group() {
    let temp = phase3_temp_dir("stale-direct-alias");
    let mut store = MessageStore::open(&temp.join("msg.db")).unwrap();
    let group = ThreadDto {
        id: "1234567890".into(),
        title: "Group".into(),
        original_name: "Group".into(),
        alias: "Team".into(),
        kind: ThreadKind::Group,
        last_ts: 1_798_500_100_000,
        ..Default::default()
    };
    store.upsert_thread(&group).unwrap();
    for alias in ["Person", ""] {
        let direct = ThreadDto {
            id: group.id.clone(),
            title: "Contact".into(),
            alias: alias.into(),
            last_ts: group.last_ts - 2_000,
            ..Default::default()
        };
        store.upsert_thread(&direct).unwrap();
        assert_eq!(store.get_thread_by_id(&group.id).unwrap().unwrap().alias, "Team");
        store.upsert_threads_synced_batch_with_aliases(&[(&direct, true, false)], true).unwrap();
        assert_eq!(store.get_thread_by_id(&group.id).unwrap().unwrap().alias, "Team");
    }
    drop(store);
    let _ = std::fs::remove_dir_all(temp);
}
