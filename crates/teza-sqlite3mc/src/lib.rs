//! Static linkage anchor for SQLite3MultipleCiphers (`sqlite3mc`).
//!
//! Dependent crates link `rusqlite` with `features = ["in_gecko"]` (skipping `libsqlite3-sys`'s
//! stock `sqlite3.c`) and depend on `teza-sqlite3mc` so every `sqlite3_*` symbol resolves to the
//! bundled `sqlite3mc` amalgamation compiled with FTS5 and ChaCha20-Poly1305 page encryption.

extern "C" {
    fn sqlite3_libversion() -> *const std::ffi::c_char;
}

/// Returns the linked SQLite version string (ensuring the static archive is never dead-stripped).
pub fn sqlite_version() -> &'static str {
    // SAFETY: `sqlite3_libversion()` returns a static null-terminated UTF-8 string.
    unsafe {
        std::ffi::CStr::from_ptr(sqlite3_libversion())
            .to_str()
            .unwrap_or("unknown")
    }
}

/// Format a 32-byte (256-bit) raw key as a `sqlite3mc` `raw:<64-hex>` literal for `PRAGMA key`.
pub fn format_raw_hex_key(key: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(4 + 64);
    out.push_str("raw:");
    for &b in key {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{Connection, OpenFlags};

    fn apply_chacha20_key(conn: &Connection, key: &[u8; 32]) {
        let raw_key = format_raw_hex_key(key);
        conn.pragma_update(None, "cipher", "chacha20").unwrap();
        conn.pragma_update(None, "legacy", 0i64).unwrap();
        conn.pragma_update(None, "key", &raw_key).unwrap();
    }

    #[test]
    fn sqlite3mc_encrypts_pages_wal_fts5_and_attach_with_zero_plaintext_on_disk() {
        assert!(sqlite_version().starts_with("3."));

        let dir = std::env::temp_dir().join(format!(
            "teza_sqlite3mc_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let meta_path = dir.join("acc_meta.db");
        let hist_path = dir.join("acc_history_v5.db");
        let plain_v4_path = dir.join("acc_legacy_v4.db");

        let key = [0x42u8; 32];
        let wrong_key = [0x99u8; 32];
        let secret_needle = "TEZA_SUPER_SECRET_VN_MESSAGE_991188";

        // 1. Create an unencrypted legacy v4 DB (to verify coexistence & migration readability)
        {
            let legacy = Connection::open(&plain_v4_path).unwrap();
            legacy
                .execute_batch("CREATE TABLE legacy_rows (id TEXT PRIMARY KEY, val TEXT); INSERT INTO legacy_rows VALUES ('1', 'legacy_ok');")
                .unwrap();
        }

        // 2. Create encrypted meta.db + encrypted history_v5.db with WAL + on-disk FTS5
        {
            let hist = Connection::open(&hist_path).unwrap();
            apply_chacha20_key(&hist, &key);
            hist.pragma_update(None, "journal_mode", "WAL").unwrap();
            hist.execute_batch(
                "CREATE TABLE messages (msg_id TEXT PRIMARY KEY, body TEXT NOT NULL);
                 CREATE VIRTUAL TABLE messages_fts USING fts5(msg_id UNINDEXED, body);",
            )
            .unwrap();
            hist.execute(
                "INSERT INTO messages (msg_id, body) VALUES ('m1', ?1)",
                [secret_needle],
            )
            .unwrap();
            hist.execute(
                "INSERT INTO messages_fts (msg_id, body) VALUES ('m1', ?1)",
                [secret_needle],
            )
            .unwrap();
        }

        {
            let meta = Connection::open(&meta_path).unwrap();
            apply_chacha20_key(&meta, &key);
            meta.pragma_update(None, "journal_mode", "WAL").unwrap();
            meta.execute_batch("CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL);")
                .unwrap();
            meta.execute(
                "INSERT INTO threads (id, title) VALUES ('t1', ?1)",
                [secret_needle],
            )
            .unwrap();
        }

        // 3. Verify ZERO plaintext bytes exist anywhere in meta.db, history_v5.db, or their -wal files!
        for p in [&meta_path, &hist_path] {
            let bytes = std::fs::read(p).unwrap();
            assert!(!bytes.starts_with(b"SQLite format 3\0"), "header must be encrypted for {}", p.display());
            assert!(
                !bytes.windows(secret_needle.len()).any(|w| w == secret_needle.as_bytes()),
                "plaintext leaked into {}",
                p.display()
            );
            let wal = std::path::PathBuf::from(format!("{}-wal", p.display()));
            if wal.exists() {
                let wal_bytes = std::fs::read(&wal).unwrap();
                assert!(
                    !wal_bytes.windows(secret_needle.len()).any(|w| w == secret_needle.as_bytes()),
                    "plaintext leaked into WAL {}",
                    wal.display()
                );
            }
        }

        // 4. Wrong key MUST fail to read
        {
            let bad = Connection::open(&hist_path).unwrap();
            apply_chacha20_key(&bad, &wrong_key);
            assert!(
                bad.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get::<_, i64>(0))
                    .is_err()
            );
        }

        // 5. Reopen with correct key + ATTACH encrypted history_v5.db onto encrypted meta.db,
        //    query persistent on-disk FTS5 immediately (0 ms warmup!) AND open a concurrent RO WAL reader!
        {
            let main_conn = Connection::open(&meta_path).unwrap();
            apply_chacha20_key(&main_conn, &key);
            let raw_key = format_raw_hex_key(&key);
            main_conn
                .execute(
                    "ATTACH DATABASE ?1 AS hist KEY ?2",
                    rusqlite::params![hist_path.to_string_lossy().as_ref(), raw_key],
                )
                .unwrap();

            let title: String = main_conn
                .query_row("SELECT title FROM threads WHERE id = 't1'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(title, secret_needle);

            let hit_id: String = main_conn
                .query_row(
                    "SELECT msg_id FROM messages_fts WHERE messages_fts MATCH 'TEZA_SUPER_SECRET_VN_MESSAGE_991188'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(hit_id, "m1");

            // Concurrent read-only WAL reader with ATTACH
            let ro_conn = Connection::open_with_flags(
                &meta_path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .unwrap();
            apply_chacha20_key(&ro_conn, &key);
            let raw_key_ro = format_raw_hex_key(&key);
            ro_conn
                .execute(
                    "ATTACH DATABASE ?1 AS hist KEY ?2",
                    rusqlite::params![hist_path.to_string_lossy().as_ref(), raw_key_ro],
                )
                .unwrap();
            let ro_hit: String = ro_conn
                .query_row(
                    "SELECT msg_id FROM messages_fts WHERE messages_fts MATCH 'TEZA_SUPER_SECRET_VN_MESSAGE_991188'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(ro_hit, "m1");
        }

        // 6. Legacy plaintext v4 DB still opens cleanly without PRAGMA key
        {
            let legacy = Connection::open(&plain_v4_path).unwrap();
            let val: String = legacy
                .query_row("SELECT val FROM legacy_rows WHERE id = '1'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(val, "legacy_ok");
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
