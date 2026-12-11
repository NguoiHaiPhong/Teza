//! Comprehensive unit and end-to-end HTTP + WebSocket tests for `teza-hub`.

use std::collections::HashMap;
use std::io::Write as _;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

use crate::auth::{
    extract_bearer_token, hash_token, verify_token_hash_constant_time, SYSTEM_ADMIN_UID,
};
use crate::config::{parse_config_from_args_and_env, AuthMode, CliAction, HubConfig};
use crate::db::{HubDb, SubmitGroupBindingInput, BINDING_STATUS_APPROVED};
use crate::package::{
    build_stored_zip, crc32_ieee, inspect_teza_app_archive, sha256_hex, validate_app_id,
    validate_network_allowlist_entry, validate_version, verify_minisign_signature,
};
use crate::server::{
    is_valid_hub_host, start_hub_server, validate_origin_policy, HubServerHandle, OriginDecision,
};

static TEST_DIR_COUNTER: AtomicU64 = AtomicU64::new(1);

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let path = std::env::temp_dir().join(format!("teza_hub_test_{label}_{pid}_{seq}"));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("create temp test dir");
        Self { path }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn make_test_package(app_id: &str, version: &str, scope: &str, body_note: &str) -> Vec<u8> {
    let manifest = json!({
        "schemaVersion": 1,
        "id": app_id,
        "name": format!("Test App {app_id}"),
        "version": version,
        "author": "Teza QA",
        "description": "Mini App fixture for teza-hub tests",
        "scope": scope,
        "placements": ["side-panel"],
        "entry": "index.html",
        "permissions": ["theme:read", "group:db"],
        "networkAllowlist": []
    })
    .to_string();
    let html = format!("<!doctype html><html><body><h1>{body_note}</h1></body></html>");
    build_stored_zip(&[
        ("manifest.json", manifest.as_bytes()),
        ("index.html", html.as_bytes()),
    ])
}

struct RawHttpReply {
    status: u16,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

impl RawHttpReply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_else(|e| {
            panic!(
                "expected valid JSON response (status {}): {e}; body={}",
                self.status,
                String::from_utf8_lossy(&self.body)
            )
        })
    }
}

async fn send_http(
    addr: SocketAddr,
    method: &str,
    target: &str,
    extra_headers: &[(&str, &str)],
    body: &[u8],
) -> RawHttpReply {
    let mut stream = TcpStream::connect(addr).await.expect("connect to hub");
    let mut has_host = false;
    let mut has_cl = false;
    let mut has_ct = false;
    for &(k, _) in extra_headers {
        if k.eq_ignore_ascii_case("host") {
            has_host = true;
        }
        if k.eq_ignore_ascii_case("content-length") {
            has_cl = true;
        }
        if k.eq_ignore_ascii_case("content-type") {
            has_ct = true;
        }
    }

    let mut req = format!("{method} {target} HTTP/1.1\r\n");
    if !has_host {
        req.push_str(&format!("Host: 127.0.0.1:{}\r\n", addr.port()));
    }
    if !body.is_empty() && !has_ct {
        req.push_str("Content-Type: application/json\r\n");
    }
    if !has_cl && !body.is_empty() {
        req.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    for &(k, v) in extra_headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("Connection: close\r\n\r\n");

    stream.write_all(req.as_bytes()).await.expect("write headers");
    if !body.is_empty() {
        stream.write_all(body).await.expect("write body");
    }
    stream.flush().await.expect("flush request");

    let mut raw = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut raw))
        .await
        .expect("HTTP response timed out")
        .expect("read HTTP response");

    let sep = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .expect("missing HTTP header separator");
    let head = std::str::from_utf8(&raw[..sep]).expect("UTF-8 response headers");
    let mut lines = head.split("\r\n");
    let status_line = lines.next().expect("status line");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .expect("status code")
        .parse()
        .expect("parse status code");
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let body = raw[sep + 4..].to_vec();
    RawHttpReply {
        status,
        headers,
        body,
    }
}

async fn spawn_test_hub(
    tmp: &TempDirGuard,
    mut customize: impl FnMut(&mut HubConfig),
) -> (HubServerHandle, String) {
    let admin_token = "tzh_bootstrap_admin_secret_token_9988776655".to_string();
    let mut cfg = HubConfig {
        listen: "127.0.0.1:0".to_string(),
        data_dir: tmp.path.clone(),
        admin_bootstrap_token: Some(admin_token.clone()),
        ..Default::default()
    };
    customize(&mut cfg);
    let handle = start_hub_server(cfg).await.expect("start test hub server");
    (handle, admin_token)
}

async fn create_user_via_api(
    addr: SocketAddr,
    admin_token: &str,
    uid: &str,
    display_name: &str,
    is_system_admin: bool,
) -> String {
    let body = json!({
        "uid": uid,
        "display_name": display_name,
        "is_system_admin": is_system_admin,
    })
    .to_string();
    let auth = format!("Bearer {admin_token}");
    let resp = send_http(
        addr,
        "POST",
        "/v1/admin/users",
        &[("Authorization", &auth)],
        body.as_bytes(),
    )
    .await;
    assert_eq!(resp.status, 201, "create user {uid} failed: {:?}", resp.json());
    resp.json()["token"]
        .as_str()
        .expect("returned plaintext token")
        .to_string()
}

async fn set_group_members_via_api(
    addr: SocketAddr,
    admin_token: &str,
    gid: &str,
    member_uids: &[&str],
) {
    let auth = format!("Bearer {admin_token}");
    let resp = send_http(
        addr,
        "PUT",
        &format!("/v1/groups/{gid}/members"),
        &[("Authorization", &auth)],
        json!({ "member_uids": member_uids }).to_string().as_bytes(),
    )
    .await;
    assert_eq!(
        resp.status,
        200,
        "set members for {gid} failed: {:?}",
        resp.json()
    );
}

// ============================================================================
// Unit Tests
// ============================================================================

#[test]
fn config_validation_redaction_and_cli_parsing() {
    let tmp = TempDirGuard::new("cfg");
    let cfg_file = tmp.path.join("hub.json");
    std::fs::write(
        &cfg_file,
        json!({
            "listen": "127.0.0.1:17881",
            "data_dir": tmp.path.to_string_lossy(),
            "auth_mode": "challenge",
            "admin_bootstrap_token": "super_secret_bootstrap_value_1234",
            "max_package_bytes": 5242880,
            "max_body_bytes": 1048576,
            "e2ee_required": false,
            "allowed_origins": ["https://teza.internal"]
        })
        .to_string(),
    )
    .unwrap();

    let args = vec![
        "teza-hub".to_string(),
        "--config".to_string(),
        cfg_file.to_string_lossy().to_string(),
        "--listen".to_string(),
        "127.0.0.1:17889".to_string(),
        "--e2ee-required".to_string(),
    ];
    let action = parse_config_from_args_and_env(&args, |k| {
        if k == "TEZA_HUB_LISTEN" {
            Some("127.0.0.1:17885".to_string())
        } else {
            None
        }
    })
    .expect("parse CLI config");

    let CliAction::Run(cfg) = action else {
        panic!("expected CliAction::Run");
    };
    // CLI flag wins over env var and JSON config
    assert_eq!(cfg.listen, "127.0.0.1:17889");
    assert_eq!(cfg.auth_mode, AuthMode::Challenge);
    assert!(cfg.e2ee_required);
    assert_eq!(cfg.allowed_origins, vec!["https://teza.internal".to_string()]);
    // Debug must NEVER leak admin_bootstrap_token
    let dbg = format!("{cfg:?}");
    assert!(!dbg.contains("super_secret_bootstrap_value_1234"));
    assert!(dbg.contains("[REDACTED]"));

    // Wildcard origin rejected
    let mut bad = cfg.clone();
    bad.allowed_origins = vec!["*".to_string()];
    assert!(bad.validate().is_err());

    // Help action
    let help = parse_config_from_args_and_env(&["teza-hub".into(), "--help".into()], |_| None)
        .expect("parse --help");
    assert!(matches!(help, CliAction::ShowHelp));
}

#[test]
fn package_archive_validation_and_security_guards() {
    assert!(validate_app_id("vn.teza.overtime-register").is_ok());
    assert!(validate_app_id("../evil").is_err());
    assert!(validate_app_id("BAD.UPPER").is_err());
    assert!(validate_version("1.2.3").is_ok());
    assert!(validate_version("1.2.3-rc.1+build42").is_ok());
    assert!(validate_version("01.2.3").is_err());
    assert!(validate_version("1.2").is_err());

    // 1. Valid STORED archive
    let pkg = make_test_package("vn.teza.overtime-register", "1.0.0", "group", "hello");
    let verified = inspect_teza_app_archive(&pkg, 10 * 1024 * 1024).expect("valid package");
    assert_eq!(verified.manifest.id, "vn.teza.overtime-register");
    assert_eq!(verified.manifest.version, "1.0.0");
    assert_eq!(verified.sha256, sha256_hex(&pkg));
    assert_eq!(verified.file_count, 2);

    // 2. Valid DEFLATE-compressed archive
    let manifest_bytes = json!({
        "schemaVersion": 1,
        "id": "vn.teza.deflate-app",
        "name": "Deflate App",
        "version": "2.0.1",
        "scope": "personal",
        "entry": "index.html"
    })
    .to_string()
    .into_bytes();
    let html_bytes = b"<html><body>compressed content repeated repeated repeated</body></html>";
    let deflated_zip = build_deflated_zip(&[
        ("manifest.json", &manifest_bytes),
        ("index.html", html_bytes),
    ]);
    let verified_deflate =
        inspect_teza_app_archive(&deflated_zip, 1024 * 1024).expect("valid deflated zip");
    assert_eq!(verified_deflate.manifest.id, "vn.teza.deflate-app");

    // 3. Zip-slip traversal rejected
    let evil_slip = build_stored_zip(&[
        ("manifest.json", &manifest_bytes),
        ("index.html", html_bytes),
        ("../escape.txt", b"boom"),
    ]);
    assert!(inspect_teza_app_archive(&evil_slip, 1024 * 1024).is_err());

    // 4. Forbidden executable extension rejected
    let evil_exe = build_stored_zip(&[
        ("manifest.json", &manifest_bytes),
        ("index.html", html_bytes),
        ("assets/dropper.exe", b"MZ"),
    ]);
    assert!(inspect_teza_app_archive(&evil_exe, 1024 * 1024).is_err());

    // 5. Missing entry file rejected
    let missing_entry = build_stored_zip(&[("manifest.json", &manifest_bytes)]);
    assert!(inspect_teza_app_archive(&missing_entry, 1024 * 1024).is_err());

    // 6. Corrupted CRC-32 rejected
    let mut bad_crc = pkg.clone();
    // Flip a byte inside index.html content
    let html_pos = bad_crc
        .windows(5)
        .position(|w| w == b"hello")
        .expect("find hello in zip");
    bad_crc[html_pos] = b'H';
    assert!(inspect_teza_app_archive(&bad_crc, 1024 * 1024).is_err());

    // 7. Unix symlink entry rejected
    let mut symlink_zip = build_stored_zip(&[
        ("manifest.json", &manifest_bytes),
        ("index.html", html_bytes),
        ("link.txt", b"/etc/passwd"),
    ]);
    // Patch external_attr of the 3rd central directory entry from 0o100644<<16 to 0o120777<<16 (symlink)
    let link_cd_sig = 0x0201_4b50u32.to_le_bytes();
    let cd_positions: Vec<usize> = symlink_zip
        .windows(4)
        .enumerate()
        .filter_map(|(idx, w)| if w == link_cd_sig { Some(idx) } else { None })
        .collect();
    assert_eq!(cd_positions.len(), 3);
    let third_cd = cd_positions[2];
    symlink_zip[third_cd + 38..third_cd + 42].copy_from_slice(&(0o120777u32 << 16).to_le_bytes());
    assert!(inspect_teza_app_archive(&symlink_zip, 1024 * 1024).is_err());

    // 8. DEFLATE zip-bomb expanding past max_package_bytes rejected
    let big_zero_payload = vec![b'A'; 128 * 1024];
    let zip_bomb = build_deflated_zip(&[
        ("manifest.json", &manifest_bytes),
        ("index.html", &big_zero_payload),
    ]);
    assert!(zip_bomb.len() < 4096, "deflated bomb should be tiny on wire");
    assert!(inspect_teza_app_archive(&zip_bomb, 16 * 1024).is_err());

    // 9. P1-2: Case-insensitive path collision rejected (Windows/macOS safety)
    let case_collide = build_stored_zip(&[
        ("manifest.json", &manifest_bytes),
        ("index.html", html_bytes),
        ("Index.html", b"<html>shadow</html>"),
    ]);
    assert!(inspect_teza_app_archive(&case_collide, 1024 * 1024).is_err());

    // 10. P1-2: Non-HTML manifest.entry rejected
    let bad_entry_manifest = json!({
        "schemaVersion": 1,
        "id": "vn.teza.bad-entry",
        "name": "Bad Entry",
        "version": "1.0.0",
        "scope": "personal",
        "entry": "app.js"
    })
    .to_string()
    .into_bytes();
    let bad_entry_zip = build_stored_zip(&[
        ("manifest.json", &bad_entry_manifest),
        ("app.js", b"console.log(1);"),
    ]);
    assert!(inspect_teza_app_archive(&bad_entry_zip, 1024 * 1024).is_err());

    // 11. P1-2: Unknown manifest permission rejected
    let bad_perm_manifest = json!({
        "schemaVersion": 1,
        "id": "vn.teza.bad-perm",
        "name": "Bad Perm",
        "version": "1.0.0",
        "scope": "personal",
        "entry": "index.html",
        "permissions": ["system:exec"]
    })
    .to_string()
    .into_bytes();
    let bad_perm_zip = build_stored_zip(&[
        ("manifest.json", &bad_perm_manifest),
        ("index.html", html_bytes),
    ]);
    assert!(inspect_teza_app_archive(&bad_perm_zip, 1024 * 1024).is_err());

    // 12. P1-2: networkAllowlist HTTPS-only & SSRF/traversal validation parity
    assert!(validate_network_allowlist_entry("https://api.example.com/v1/").is_ok());
    assert!(validate_network_allowlist_entry("https://hooks.company.com:8443/teza").is_ok());
    for bad_url in [
        "http://api.example.com/v1/",
        "https://localhost/api",
        "https://teza-app.localhost/",
        "https://127.0.0.1/api",
        "https://127.1/api",
        "https://127.0.1/api",
        "https://0x7f000001/api",
        "https://169.254.169.254/latest/meta-data",
        "https://[::1]/api",
        "https://api.example.com/v1/../admin",
        "https://api.example.com/%2e%2e/admin",
        "https://user:pass@api.example.com/v1/",
        "https://internal.local/api",
        "https://service.internal/api",
    ] {
        assert!(
            validate_network_allowlist_entry(bad_url).is_err(),
            "expected networkAllowlist rejection for {bad_url}"
        );
    }
}

fn build_deflated_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut cd = Vec::new();
    for &(name, data) in entries {
        let local_offset = out.len() as u32;
        let name_bytes = name.as_bytes();
        let crc = crc32_ieee(data);
        let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
        enc.write_all(data).unwrap();
        let comp = enc.finish().unwrap();

        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&8u16.to_le_bytes()); // DEFLATE
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&(comp.len() as u32).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(&comp);

        cd.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        cd.extend_from_slice(&0x0314u16.to_le_bytes());
        cd.extend_from_slice(&20u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&8u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&crc.to_le_bytes());
        cd.extend_from_slice(&(comp.len() as u32).to_le_bytes());
        cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
        cd.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&(0o100644u32 << 16).to_le_bytes());
        cd.extend_from_slice(&local_offset.to_le_bytes());
        cd.extend_from_slice(name_bytes);
    }
    let cd_offset = out.len() as u32;
    let cd_size = cd.len() as u32;
    out.extend_from_slice(&cd);
    let count = entries.len() as u16;
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[test]
fn auth_token_hashing_and_host_origin_validators() {
    let raw = "tzh_plaintext_secret_token_abc123";
    let hashed = hash_token(raw);
    assert_eq!(hashed.len(), 64);
    assert_ne!(hashed, raw);
    assert!(verify_token_hash_constant_time(raw, &hashed));
    assert!(!verify_token_hash_constant_time("wrong_token", &hashed));

    assert_eq!(extract_bearer_token(Some("Bearer abc123")), Some("abc123"));
    assert_eq!(extract_bearer_token(Some("bearer   xyz  ")), Some("xyz"));
    assert_eq!(extract_bearer_token(Some("Basic dXNlcjpwYXNz")), None);
    assert_eq!(extract_bearer_token(Some("Bearer bad token")), None);
    assert_eq!(extract_bearer_token(None), None);

    let loopback: SocketAddr = "127.0.0.1:17880".parse().unwrap();
    assert!(is_valid_hub_host("127.0.0.1:17880", loopback, &[]));
    assert!(is_valid_hub_host("localhost:17880", loopback, &[]));
    assert!(!is_valid_hub_host("evil.attacker.example", loopback, &[]));
    assert!(is_valid_hub_host(
        "hub.company.local:17880",
        loopback,
        &["hub.company.local:17880".to_string()]
    ));

    assert_eq!(validate_origin_policy(None, None, &[]), OriginDecision::AllowNoCors);
    assert_eq!(
        validate_origin_policy(Some("https://evil.example"), None, &[]),
        OriginDecision::Deny
    );
    assert_eq!(
        validate_origin_policy(None, Some("cross-site"), &[]),
        OriginDecision::Deny
    );
    assert_eq!(
        validate_origin_policy(None, Some("none"), &[]),
        OriginDecision::AllowNoCors
    );
    assert_eq!(
        validate_origin_policy(
            Some("https://app.company.local"),
            Some("cross-site"),
            &["https://app.company.local".to_string()]
        ),
        OriginDecision::AllowCors("https://app.company.local".to_string())
    );
}

#[test]
fn db_wal_mode_and_approved_sha256_immutability_trigger() {
    let tmp = TempDirGuard::new("db_wal");
    let db_path = tmp.path.join("teza_hub.db");
    let db = HubDb::open(&db_path).expect("open hub db");
    assert_eq!(
        db.journal_mode().expect("journal_mode").to_ascii_lowercase(),
        "wal"
    );

    let sha_a = "a".repeat(64);
    let sha_b = "b".repeat(64);
    db.submit_group_binding(SubmitGroupBindingInput {
        group_id: "g_lock".into(),
        app_id: "vn.teza.locktest".into(),
        version: "1.0.0".into(),
        sha256: sha_a.clone(),
        status: BINDING_STATUS_APPROVED.into(),
        submitted_by: "u_admin".into(),
        approved_by: Some("u_admin".into()),
        manifest_json: "{}".into(),
        package_path: "pkg.teza-app".into(),
    })
    .expect("insert approved binding");

    // Attempting to replace approved binding with different SHA-256 must fail
    let conflict = db.submit_group_binding(SubmitGroupBindingInput {
        group_id: "g_lock".into(),
        app_id: "vn.teza.locktest".into(),
        version: "1.0.0".into(),
        sha256: sha_b.clone(),
        status: BINDING_STATUS_APPROVED.into(),
        submitted_by: "u_admin".into(),
        approved_by: Some("u_admin".into()),
        manifest_json: "{}".into(),
        package_path: "pkg2.teza-app".into(),
    });
    assert!(conflict.is_err());

    // Even direct SQL UPDATE on approved row (mutating sha256 OR downgrading status) is blocked by SQLite trigger!
    let raw_conn = rusqlite::Connection::open(&db_path).expect("open raw conn");
    let sql_err = raw_conn
        .execute(
            "UPDATE group_bindings SET sha256 = ?1 WHERE group_id = 'g_lock'",
            rusqlite::params![sha_b],
        )
        .unwrap_err();
    assert!(
        sql_err.to_string().contains("approved binding sha256 is immutable"),
        "unexpected SQLite error: {sql_err}"
    );
    let downgrade_err = raw_conn
        .execute(
            "UPDATE group_bindings SET status = 'rejected' WHERE group_id = 'g_lock'",
            [],
        )
        .unwrap_err();
    assert!(
        downgrade_err
            .to_string()
            .contains("approved binding sha256 is immutable"),
        "expected SQLite trigger to block approved status downgrade, got: {downgrade_err}"
    );
}

// ============================================================================
// End-to-End Live HTTP + WebSocket Integration Tests (127.0.0.1:0)
// ============================================================================

#[tokio::test]
async fn e2e_store_publish_registry_and_sha256_package_download() {
    let tmp = TempDirGuard::new("e2e_store");
    let (hub, admin_token) = spawn_test_hub(&tmp, |_| {}).await;
    let addr = hub.local_addr();

    // 1. Health check
    let health = send_http(addr, "GET", "/v1/health", &[], &[]).await;
    assert_eq!(health.status, 200);
    assert_eq!(health.json()["ok"], true);
    assert_eq!(health.json()["service"], "teza-hub");

    // 2. Provision non-admin member; verify non-admin CANNOT publish to Store (403)
    let member_token = create_user_via_api(addr, &admin_token, "u_member", "Member", false).await;
    let pkg_bytes = make_test_package("vn.teza.overtime-register", "1.0.0", "group", "v1-store");
    let pkg_sha = sha256_hex(&pkg_bytes);
    let publish_body = json!({
        "app_id": "vn.teza.overtime-register",
        "version": "1.0.0",
        "sha256": pkg_sha,
        "category": "hr",
        "package_base64": B64.encode(&pkg_bytes),
    })
    .to_string();

    let member_auth = format!("Bearer {member_token}");
    let denied = send_http(
        addr,
        "POST",
        "/v1/store/publish",
        &[("Authorization", &member_auth)],
        publish_body.as_bytes(),
    )
    .await;
    assert_eq!(denied.status, 403);

    // 3. System admin with wrong declared SHA-256 gets 409
    let admin_auth = format!("Bearer {admin_token}");
    let wrong_sha_body = json!({
        "sha256": "0".repeat(64),
        "category": "hr",
        "package_base64": B64.encode(&pkg_bytes),
    })
    .to_string();
    let mismatch = send_http(
        addr,
        "POST",
        "/v1/store/publish",
        &[("Authorization", &admin_auth)],
        wrong_sha_body.as_bytes(),
    )
    .await;
    assert_eq!(mismatch.status, 409);

    // 4. System admin publishes valid package -> 201 Created
    let published = send_http(
        addr,
        "POST",
        "/v1/store/publish",
        &[("Authorization", &admin_auth)],
        publish_body.as_bytes(),
    )
    .await;
    assert_eq!(published.status, 201, "publish failed: {:?}", published.json());
    assert_eq!(published.json()["package"]["sha256"], pkg_sha);

    // 5. Re-publishing same (app_id, version) with different bytes rejected (409)
    let tampered_pkg = make_test_package("vn.teza.overtime-register", "1.0.0", "group", "v1-evil");
    let republish_body = json!({
        "category": "hr",
        "package_base64": B64.encode(&tampered_pkg),
    })
    .to_string();
    let republish_conflict = send_http(
        addr,
        "POST",
        "/v1/store/publish",
        &[("Authorization", &admin_auth)],
        republish_body.as_bytes(),
    )
    .await;
    assert_eq!(republish_conflict.status, 409);

    // 6. Fetch registry.json (public read) & verify entry + category filter
    let reg = send_http(addr, "GET", "/v1/store/registry.json?category=hr", &[], &[]).await;
    assert_eq!(reg.status, 200);
    let reg_json = reg.json();
    assert_eq!(reg_json["schemaVersion"], 1);
    let apps = reg_json["apps"].as_array().expect("apps array");
    assert_eq!(apps.len(), 1);
    assert_eq!(apps[0]["id"], "vn.teza.overtime-register");
    assert_eq!(apps[0]["sha256"], pkg_sha);
    let dl_path = apps[0]["downloadPath"].as_str().unwrap();

    // 7. Download package bytes & verify exact SHA-256
    let dl = send_http(addr, "GET", dl_path, &[], &[]).await;
    assert_eq!(dl.status, 200);
    assert_eq!(dl.headers.get("x-teza-sha256").map(String::as_str), Some(pkg_sha.as_str()));
    assert_eq!(sha256_hex(&dl.body), pkg_sha);
    assert_eq!(dl.body, pkg_bytes);

    // 8. Disk tampering detected on download -> 500 integrity error (never serves tampered bytes)
    let stored_disk = tmp
        .path
        .join("packages")
        .join("store")
        .join("vn.teza.overtime-register")
        .join("1.0.0.teza-app");
    std::fs::write(&stored_disk, b"tampered bytes").unwrap();
    let tampered_dl = send_http(addr, "GET", dl_path, &[], &[]).await;
    assert_eq!(tampered_dl.status, 500);

    // Verify plaintext bootstrap token is NEVER stored in hub_users
    let admin_row = hub.db().get_user(SYSTEM_ADMIN_UID).unwrap().unwrap();
    assert_eq!(admin_row.token_hash, hash_token(&admin_token));
    assert_ne!(admin_row.token_hash, admin_token);

    hub.wait_for_shutdown().await;
}

#[tokio::test]
async fn e2e_group_approval_workflow_sha256_lock_and_audit_log() {
    let tmp = TempDirGuard::new("e2e_approval");
    let (hub, sys_token) = spawn_test_hub(&tmp, |_| {}).await;
    let addr = hub.local_addr();

    let member_token = create_user_via_api(addr, &sys_token, "u_member", "Nhan Vien", false).await;
    let other_token = create_user_via_api(addr, &sys_token, "u_other", "Member 2", false).await;
    let admin_token = create_user_via_api(addr, &sys_token, "u_gadmin", "Truong Nhom", false).await;

    let sys_auth = format!("Bearer {sys_token}");
    let member_auth = format!("Bearer {member_token}");
    let other_auth = format!("Bearer {other_token}");
    let admin_auth = format!("Bearer {admin_token}");

    // Assign u_gadmin as admin of g_overtime and enroll u_member & u_other as group members
    let set_admins = send_http(
        addr,
        "PUT",
        "/v1/groups/g_overtime/admins",
        &[("Authorization", &sys_auth)],
        json!({ "owner_uid": "u_gadmin", "admin_uids": [] })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(set_admins.status, 200);
    set_group_members_via_api(addr, &admin_token, "g_overtime", &["u_member", "u_other"]).await;

    // 1. Member submits package -> status == "pending"
    let pkg_v1 = make_test_package("vn.teza.overtime-register", "1.0.0", "group", "ot-v1");
    let pkg_v1_sha = sha256_hex(&pkg_v1);
    let submit_body = json!({
        "package_base64": B64.encode(&pkg_v1),
    })
    .to_string();
    let sub_resp = send_http(
        addr,
        "POST",
        "/v1/groups/g_overtime/apps/submit",
        &[("Authorization", &member_auth)],
        submit_body.as_bytes(),
    )
    .await;
    assert_eq!(sub_resp.status, 200, "submit failed: {:?}", sub_resp.json());
    assert_eq!(sub_resp.json()["binding"]["status"], "pending");
    assert_eq!(sub_resp.json()["binding"]["sha256"], pkg_v1_sha);

    // 2. Unrelated member cannot download unapproved package (403); admin CAN download for preview (200)
    let dl_url = "/v1/groups/g_overtime/apps/vn.teza.overtime-register/1.0.0.teza-app";
    let dl_other = send_http(addr, "GET", dl_url, &[("Authorization", &other_auth)], &[]).await;
    assert_eq!(dl_other.status, 403);
    let dl_admin = send_http(addr, "GET", dl_url, &[("Authorization", &admin_auth)], &[]).await;
    assert_eq!(dl_admin.status, 200);
    assert_eq!(dl_admin.body, pkg_v1);

    // 3. Member CANNOT self-approve -> 403 Forbidden
    let self_approve = send_http(
        addr,
        "POST",
        "/v1/groups/g_overtime/apps/review",
        &[("Authorization", &member_auth)],
        json!({
            "app_id": "vn.teza.overtime-register",
            "version": "1.0.0",
            "expected_sha256": pkg_v1_sha,
            "approve": true
        })
        .to_string()
        .as_bytes(),
    )
    .await;
    assert_eq!(self_approve.status, 403);

    // 4. Admin tries to approve with WRONG SHA-256 -> 409 Conflict
    let wrong_sha_approve = send_http(
        addr,
        "POST",
        "/v1/groups/g_overtime/apps/review",
        &[("Authorization", &admin_auth)],
        json!({
            "app_id": "vn.teza.overtime-register",
            "version": "1.0.0",
            "expected_sha256": "f".repeat(64),
            "approve": true
        })
        .to_string()
        .as_bytes(),
    )
    .await;
    assert_eq!(wrong_sha_approve.status, 409);
    assert_eq!(wrong_sha_approve.json()["error"], "sha256_mismatch");

    // 5. Admin approves with EXACT SHA-256 -> 200 OK
    let approve_ok = send_http(
        addr,
        "POST",
        "/v1/groups/g_overtime/apps/review",
        &[("Authorization", &admin_auth)],
        json!({
            "app_id": "vn.teza.overtime-register",
            "version": "1.0.0",
            "expected_sha256": pkg_v1_sha,
            "approve": true
        })
        .to_string()
        .as_bytes(),
    )
    .await;
    assert_eq!(approve_ok.status, 200, "approve failed: {:?}", approve_ok.json());
    assert_eq!(approve_ok.json()["binding"]["status"], "approved");
    assert_eq!(approve_ok.json()["binding"]["approved_by"], "u_gadmin");

    // 6. Now any member can download the approved package with verified SHA-256
    let dl_after = send_http(addr, "GET", dl_url, &[("Authorization", &other_auth)], &[]).await;
    assert_eq!(dl_after.status, 200);
    assert_eq!(sha256_hex(&dl_after.body), pkg_v1_sha);

    // 7. Tampering attempt: re-submitting same (app_id, version) with different bytes rejected (409)
    let pkg_tampered = make_test_package("vn.teza.overtime-register", "1.0.0", "group", "TAMPERED");
    let tamper_resp = send_http(
        addr,
        "POST",
        "/v1/groups/g_overtime/apps/submit",
        &[("Authorization", &admin_auth)],
        json!({ "package_base64": B64.encode(&pkg_tampered) })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(tamper_resp.status, 409);
    assert_eq!(tamper_resp.json()["error"], "sha256_immutable");

    // 7b. P1-1: Cannot downgrade an already-approved binding to rejected via review(approve: false) -> 409
    let downgrade_resp = send_http(
        addr,
        "POST",
        "/v1/groups/g_overtime/apps/review",
        &[("Authorization", &admin_auth)],
        json!({
            "app_id": "vn.teza.overtime-register",
            "version": "1.0.0",
            "expected_sha256": pkg_v1_sha,
            "approve": false,
            "reject_reason": "attempt bypass"
        })
        .to_string()
        .as_bytes(),
    )
    .await;
    assert_eq!(downgrade_resp.status, 409);
    assert_eq!(downgrade_resp.json()["error"], "sha256_immutable");

    // 8. Admin direct submit of a new app -> immediately approved!
    let pkg_v2 = make_test_package("vn.teza.lunch-order", "1.0.0", "group", "lunch");
    let admin_sub = send_http(
        addr,
        "POST",
        "/v1/groups/g_overtime/apps/submit",
        &[("Authorization", &admin_auth)],
        json!({ "package_base64": B64.encode(&pkg_v2) })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(admin_sub.status, 200);
    assert_eq!(admin_sub.json()["binding"]["status"], "approved");

    // 9. List apps returns both approved apps
    let list = send_http(
        addr,
        "GET",
        "/v1/groups/g_overtime/apps?status=approved",
        &[("Authorization", &member_auth)],
        &[],
    )
    .await;
    assert_eq!(list.status, 200);
    assert_eq!(list.json()["apps"].as_array().unwrap().len(), 2);

    // 10. Audit Log recorded all privileged actions & denied attempts
    let audit = send_http(
        addr,
        "GET",
        "/v1/groups/g_overtime/audit",
        &[("Authorization", &admin_auth)],
        &[],
    )
    .await;
    assert_eq!(audit.status, 200);
    let audit_json = audit.json();
    let actions: Vec<&str> = audit_json["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["action"].as_str())
        .collect();
    assert!(actions.contains(&"group.app.submit_pending"));
    assert!(actions.contains(&"group.app.review_denied"));
    assert!(actions.contains(&"group.app.review_failed"));
    assert!(actions.contains(&"group.app.approved"));
    assert!(actions.contains(&"group.app.submit_immutable_conflict"));
    assert!(actions.contains(&"group.app.submit_approved"));

    // 11. Member cannot delete (403); Admin deletes successfully (200)
    let del_denied = send_http(
        addr,
        "DELETE",
        "/v1/groups/g_overtime/apps/vn.teza.lunch-order",
        &[("Authorization", &member_auth)],
        &[],
    )
    .await;
    assert_eq!(del_denied.status, 403);

    let del_ok = send_http(
        addr,
        "DELETE",
        "/v1/groups/g_overtime/apps/vn.teza.lunch-order",
        &[("Authorization", &admin_auth)],
        &[],
    )
    .await;
    assert_eq!(del_ok.status, 200);
    assert_eq!(del_ok.json()["removed"], 1);

    hub.wait_for_shutdown().await;
}

#[tokio::test]
async fn e2e_group_db_crud_e2ee_passthrough_and_ws_realtime_broadcast() {
    let tmp = TempDirGuard::new("e2e_groupdb_ws");
    let (hub, sys_token) = spawn_test_hub(&tmp, |_| {}).await;
    let addr = hub.local_addr();

    let alice_token = create_user_via_api(addr, &sys_token, "u_alice", "Alice", false).await;
    let bob_token = create_user_via_api(addr, &sys_token, "u_bob", "Bob", false).await;
    set_group_members_via_api(addr, &sys_token, "g_team", &["u_alice", "u_bob"]).await;
    let alice_auth = format!("Bearer {alice_token}");

    // 1. Bob connects to WebSocket subscribed to g_team
    let ws_url = format!("ws://127.0.0.1:{}/v1/ws?groups=g_team", addr.port());
    let mut ws_req = ws_url.into_client_request().expect("build ws request");
    ws_req.headers_mut().insert(
        "Authorization",
        format!("Bearer {bob_token}").parse().unwrap(),
    );
    let (mut bob_ws, _) = tokio_tungstenite::connect_async(ws_req)
        .await
        .expect("connect Bob WS");

    let welcome_txt = tokio::time::timeout(Duration::from_secs(3), bob_ws.next())
        .await
        .expect("welcome timeout")
        .expect("welcome frame")
        .expect("welcome ok")
        .into_text()
        .expect("welcome text");
    let welcome: Value = serde_json::from_str(&welcome_txt).unwrap();
    assert_eq!(welcome["event"], "connected");
    assert_eq!(welcome["uid"], "u_bob");
    assert_eq!(welcome["groups"], json!(["g_team"]));

    // 2. Alice upserts plain JSON GroupDB record -> Bob receives real-time WS broadcast
    let put_plain = send_http(
        addr,
        "PUT",
        "/v1/groups/g_team/db/vn.teza.overtime-register/requests/req_1",
        &[("Authorization", &alice_auth)],
        json!({ "date": "2026-12-03", "shift": "evening", "hours": 2.5 })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(put_plain.status, 200);
    assert_eq!(put_plain.json()["record"]["is_encrypted"], false);
    assert_eq!(put_plain.json()["record"]["actor_uid"], "u_alice");

    let ev1_txt = tokio::time::timeout(Duration::from_secs(3), bob_ws.next())
        .await
        .expect("ws event 1 timeout")
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
    let ev1: Value = serde_json::from_str(&ev1_txt).unwrap();
    assert_eq!(ev1["event"], "groupDb:changed");
    assert_eq!(ev1["group_id"], "g_team");
    assert_eq!(ev1["record_id"], "req_1");
    assert_eq!(ev1["op"], "put");
    assert_eq!(ev1["is_encrypted"], false);
    assert_eq!(ev1["actor_uid"], "u_alice");
    assert_eq!(ev1["payload"]["hours"], 2.5);

    // 3. Alice upserts E2EE ciphertext envelope -> stored & broadcast verbatim (zero-knowledge)
    let e2ee_envelope = json!({
        "e2ee": true,
        "alg": "AES-256-GCM",
        "nonce": "bm9uY2UxMjM0NTY=",
        "ciphertext": "Y2lwaGVydGV4dF9zZWNyZXRfZGF0YQ=="
    });
    let put_e2ee = send_http(
        addr,
        "PUT",
        "/v1/groups/g_team/db/vn.teza.overtime-register/requests/req_2",
        &[("Authorization", &alice_auth)],
        e2ee_envelope.to_string().as_bytes(),
    )
    .await;
    assert_eq!(put_e2ee.status, 200);
    assert_eq!(put_e2ee.json()["record"]["is_encrypted"], true);
    assert_eq!(put_e2ee.json()["record"]["payload"], e2ee_envelope);

    let ev2_txt = tokio::time::timeout(Duration::from_secs(3), bob_ws.next())
        .await
        .expect("ws event 2 timeout")
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
    let ev2: Value = serde_json::from_str(&ev2_txt).unwrap();
    assert_eq!(ev2["event"], "groupDb:changed");
    assert_eq!(ev2["record_id"], "req_2");
    assert_eq!(ev2["is_encrypted"], true);
    assert_eq!(ev2["payload"], e2ee_envelope);

    // 4. List GroupDB records returns both req_1 and req_2
    let list_resp = send_http(
        addr,
        "GET",
        "/v1/groups/g_team/db/vn.teza.overtime-register/requests",
        &[("Authorization", &alice_auth)],
        &[],
    )
    .await;
    assert_eq!(list_resp.status, 200);
    let recs = list_resp.json()["records"].as_array().unwrap().clone();
    assert_eq!(recs.len(), 2);

    // 5. Delete req_1 -> soft deleted, excluded from default list, broadcast over WS
    let del_resp = send_http(
        addr,
        "DELETE",
        "/v1/groups/g_team/db/vn.teza.overtime-register/requests/req_1",
        &[("Authorization", &alice_auth)],
        &[],
    )
    .await;
    assert_eq!(del_resp.status, 200);
    assert_eq!(del_resp.json()["deleted"], true);

    let ev3_txt = tokio::time::timeout(Duration::from_secs(3), bob_ws.next())
        .await
        .expect("ws delete event timeout")
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
    let ev3: Value = serde_json::from_str(&ev3_txt).unwrap();
    assert_eq!(ev3["event"], "groupDb:changed");
    assert_eq!(ev3["record_id"], "req_1");
    assert_eq!(ev3["op"], "delete");

    let list_after = send_http(
        addr,
        "GET",
        "/v1/groups/g_team/db/vn.teza.overtime-register/requests",
        &[("Authorization", &alice_auth)],
        &[],
    )
    .await;
    assert_eq!(list_after.json()["records"].as_array().unwrap().len(), 1);
    let list_with_tombstones = send_http(
        addr,
        "GET",
        "/v1/groups/g_team/db/vn.teza.overtime-register/requests?include_deleted=true",
        &[("Authorization", &alice_auth)],
        &[],
    )
    .await;
    assert_eq!(
        list_with_tombstones.json()["records"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // 6. Submitting a group app broadcasts `groupApps:changed` to Bob
    let pkg = make_test_package("vn.teza.overtime-register", "1.0.0", "group", "ws-app");
    let sub = send_http(
        addr,
        "POST",
        "/v1/groups/g_team/apps/submit",
        &[("Authorization", &alice_auth)],
        json!({ "package_base64": B64.encode(&pkg) })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(sub.status, 200);

    let ev4_txt = tokio::time::timeout(Duration::from_secs(3), bob_ws.next())
        .await
        .expect("ws groupApps event timeout")
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
    let ev4: Value = serde_json::from_str(&ev4_txt).unwrap();
    assert_eq!(ev4["event"], "groupApps:changed");
    assert_eq!(ev4["group_id"], "g_team");
    assert_eq!(ev4["app_id"], "vn.teza.overtime-register");
    assert_eq!(ev4["status"], "pending");

    // 7. Interactive WS ping/pong & dynamic subscribe
    bob_ws
        .send(Message::Text(json!({ "op": "ping" }).to_string()))
        .await
        .unwrap();
    let pong_txt = tokio::time::timeout(Duration::from_secs(3), bob_ws.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
    let pong: Value = serde_json::from_str(&pong_txt).unwrap();
    assert_eq!(pong["event"], "pong");

    let _ = bob_ws.close(None).await;
    hub.wait_for_shutdown().await;
}

#[tokio::test]
async fn e2e_e2ee_required_enforces_ciphertext_envelopes() {
    let tmp = TempDirGuard::new("e2e_e2ee_req");
    let (hub, sys_token) = spawn_test_hub(&tmp, |cfg| {
        cfg.e2ee_required = true;
    })
    .await;
    let addr = hub.local_addr();
    let user_token = create_user_via_api(addr, &sys_token, "u_sec", "Sec User", false).await;
    set_group_members_via_api(addr, &sys_token, "g_sec", &["u_sec"]).await;
    let auth = format!("Bearer {user_token}");

    // Plaintext rejected
    let plain = send_http(
        addr,
        "PUT",
        "/v1/groups/g_sec/db/vn.teza.secret/items/i1",
        &[("Authorization", &auth)],
        json!({ "secret": "plaintext" }).to_string().as_bytes(),
    )
    .await;
    assert_eq!(plain.status, 400);
    assert_eq!(plain.json()["error"], "e2ee_required");

    // Malformed E2EE envelope (missing ciphertext) rejected
    let malformed = send_http(
        addr,
        "PUT",
        "/v1/groups/g_sec/db/vn.teza.secret/items/i1",
        &[("Authorization", &auth)],
        json!({ "e2ee": true, "alg": "AES-256-GCM", "nonce": "abc" })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(malformed.status, 400);
    assert_eq!(malformed.json()["error"], "invalid_e2ee_envelope");

    // Valid E2EE envelope accepted
    let ok = send_http(
        addr,
        "PUT",
        "/v1/groups/g_sec/db/vn.teza.secret/items/i1",
        &[("Authorization", &auth)],
        json!({
            "e2ee": true,
            "alg": "AES-256-GCM",
            "nonce": "MTIzNDU2Nzg5MDEy",
            "ciphertext": "ZW5jcnlwdGVkX3BheWxvYWQ="
        })
        .to_string()
        .as_bytes(),
    )
    .await;
    assert_eq!(ok.status, 200);
    assert_eq!(ok.json()["record"]["is_encrypted"], true);

    hub.wait_for_shutdown().await;
}

#[tokio::test]
async fn e2e_challenge_response_one_time_group_verification() {
    let tmp = TempDirGuard::new("e2e_challenge");
    let (hub, sys_token) = spawn_test_hub(&tmp, |cfg| {
        cfg.auth_mode = AuthMode::Challenge;
    })
    .await;
    let addr = hub.local_addr();

    let owner_token = create_user_via_api(addr, &sys_token, "u_owner", "Owner", false).await;
    let deputy_token = create_user_via_api(addr, &sys_token, "u_deputy", "Deputy", false).await;
    let attacker_token = create_user_via_api(addr, &sys_token, "u_evil", "Attacker", false).await;
    let owner_auth = format!("Bearer {owner_token}");
    let deputy_auth = format!("Bearer {deputy_token}");
    let attacker_auth = format!("Bearer {attacker_token}");

    // 1. Request one-time challenge code
    let ch = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/challenge",
        &[("Authorization", &owner_auth)],
        &[],
    )
    .await;
    assert_eq!(ch.status, 200);
    let code = ch.json()["challenge_code"]
        .as_str()
        .expect("challenge_code")
        .to_string();
    assert!(code.starts_with("TEZA-HUB-VERIFY-"));

    // 1b. P0-2: DB stores SHA-256 hash + requester_uid, NEVER plaintext challenge_code
    let grp_row = hub.db().get_group("g_chal").unwrap().unwrap();
    assert_eq!(grp_row.challenge_code_hash.as_deref(), Some(hash_token(&code).as_str()));
    assert_ne!(grp_row.challenge_code_hash.as_deref(), Some(code.as_str()));
    assert_eq!(grp_row.challenge_requester_uid.as_deref(), Some("u_owner"));

    // 1c. P0-2: Unverified race/overwrite blocked (409) & attacker cannot steal posted challenge (403)
    let overwrite_race = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/challenge",
        &[("Authorization", &attacker_auth)],
        &[],
    )
    .await;
    assert_eq!(overwrite_race.status, 409);

    let steal_unverified = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/verify",
        &[("Authorization", &attacker_auth)],
        json!({ "challenge_code": code }).to_string().as_bytes(),
    )
    .await;
    assert_eq!(steal_unverified.status, 403);

    // 2. Wrong challenge code rejected (403)
    let bad_verify = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/verify",
        &[("Authorization", &owner_auth)],
        json!({ "challenge_code": "TEZA-HUB-VERIFY-WRONG" })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(bad_verify.status, 403);

    // 3. Exact challenge code verifies group & promotes owner + deputy admin
    let ok_verify = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/verify",
        &[("Authorization", &owner_auth)],
        json!({
            "challenge_code": code,
            "admin_uids": ["u_deputy"],
            "proof_message_id": "zalo_msg_991"
        })
        .to_string()
        .as_bytes(),
    )
    .await;
    assert_eq!(ok_verify.status, 200, "verify failed: {:?}", ok_verify.json());
    assert_eq!(ok_verify.json()["group"]["verified_owner_uid"], "u_owner");
    assert_eq!(ok_verify.json()["group"]["admin_uids"], json!(["u_deputy"]));

    // 4. Replaying the same challenge code MUST fail (strictly 1-time use -> 409)
    let replay = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/verify",
        &[("Authorization", &owner_auth)],
        json!({ "challenge_code": code }).to_string().as_bytes(),
    )
    .await;
    assert_eq!(replay.status, 409);

    // 5. Attacker cannot hijack already-verified group by requesting a new challenge (403)
    let hijack = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/challenge",
        &[("Authorization", &attacker_auth)],
        &[],
    )
    .await;
    assert_eq!(hijack.status, 403);

    // 5b. P0-2: Even when verified owner initiates a re-challenge and posts code, attacker CANNOT hijack via /verify!
    let re_ch = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/challenge",
        &[("Authorization", &owner_auth)],
        &[],
    )
    .await;
    assert_eq!(re_ch.status, 200);
    let re_code = re_ch.json()["challenge_code"].as_str().unwrap().to_string();

    let hijack_verified = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/verify",
        &[("Authorization", &attacker_auth)],
        json!({ "challenge_code": re_code }).to_string().as_bytes(),
    )
    .await;
    assert_eq!(hijack_verified.status, 403);
    // Group owner & admin list remain completely intact
    let after_hijack = hub.db().get_group("g_chal").unwrap().unwrap();
    assert_eq!(after_hijack.verified_owner_uid, "u_owner");
    assert_eq!(after_hijack.admin_uids, vec!["u_deputy".to_string()]);

    // 5c. P0-2: 5 failed guesses invalidate the active challenge (6th try with real code -> 409)
    for _ in 0..5 {
        let wrong = send_http(
            addr,
            "POST",
            "/v1/groups/g_chal/verify",
            &[("Authorization", &owner_auth)],
            json!({ "challenge_code": "TEZA-HUB-VERIFY-BADGUESS" })
                .to_string()
                .as_bytes(),
        )
        .await;
        assert_eq!(wrong.status, 403);
    }
    let after_lockout = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/verify",
        &[("Authorization", &owner_auth)],
        json!({ "challenge_code": re_code }).to_string().as_bytes(),
    )
    .await;
    assert_eq!(after_lockout.status, 409);

    // 5d. P1-1: Deputy admin CANNOT hijack verified_owner_uid via PUT /admins (403) OR re-challenge!
    let deputy_takeover = send_http(
        addr,
        "PUT",
        "/v1/groups/g_chal/admins",
        &[("Authorization", &deputy_auth)],
        json!({ "owner_uid": "u_deputy", "admin_uids": [] })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(deputy_takeover.status, 403);

    let dep_ch = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/challenge",
        &[("Authorization", &deputy_auth)],
        &[],
    )
    .await;
    assert_eq!(dep_ch.status, 200);
    let dep_code = dep_ch.json()["challenge_code"].as_str().unwrap().to_string();
    let dep_verify_owner = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/verify",
        &[("Authorization", &deputy_auth)],
        json!({ "challenge_code": dep_code, "owner_uid": "u_deputy" })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(dep_verify_owner.status, 403);
    // Deputy omitting owner_uid preserves original verified_owner_uid
    let dep_verify_preserve = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/verify",
        &[("Authorization", &deputy_auth)],
        json!({ "challenge_code": dep_code, "admin_uids": ["u_deputy"] })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(dep_verify_preserve.status, 200);
    assert_eq!(
        dep_verify_preserve.json()["group"]["verified_owner_uid"],
        "u_owner"
    );

    // 6. Verified deputy admin can submit & auto-approve immediately
    let pkg = make_test_package("vn.teza.verified-app", "1.0.0", "group", "ok");
    let sub = send_http(
        addr,
        "POST",
        "/v1/groups/g_chal/apps/submit",
        &[("Authorization", &deputy_auth)],
        json!({ "package_base64": B64.encode(&pkg) })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(sub.status, 200);
    assert_eq!(sub.json()["binding"]["status"], "approved");

    hub.wait_for_shutdown().await;
}

#[tokio::test]
async fn e2e_security_hardening_unauthorized_oversized_host_and_origin() {
    let tmp = TempDirGuard::new("e2e_sec");
    let (hub, sys_token) = spawn_test_hub(&tmp, |cfg| {
        cfg.max_body_bytes = 2048;
    })
    .await;
    let addr = hub.local_addr();
    let user_token = create_user_via_api(addr, &sys_token, "u_sec2", "Sec 2", false).await;
    let auth = format!("Bearer {user_token}");

    // 1. Missing auth -> 401
    let no_auth = send_http(addr, "GET", "/v1/groups/g1/apps", &[], &[]).await;
    assert_eq!(no_auth.status, 401);

    // 2. Invalid Bearer token -> 401
    let bad_auth = send_http(
        addr,
        "GET",
        "/v1/groups/g1/apps",
        &[("Authorization", "Bearer invalid_token_xyz")],
        &[],
    )
    .await;
    assert_eq!(bad_auth.status, 401);

    // 3. Unauthenticated WebSocket upgrade -> 401
    let ws_no_auth = send_http(
        addr,
        "GET",
        "/v1/ws",
        &[
            ("Upgrade", "websocket"),
            ("Connection", "Upgrade"),
            ("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ=="),
            ("Sec-WebSocket-Version", "13"),
        ],
        &[],
    )
    .await;
    assert_eq!(ws_no_auth.status, 401);

    // 4. Oversized body (> max_body_bytes = 2048) -> 413 Payload Too Large
    let big_body = format!("{{\"pad\":\"{}\"}}", "X".repeat(4096));
    let too_big = send_http(
        addr,
        "PUT",
        "/v1/groups/g1/db/vn.teza.app/col/rec1",
        &[("Authorization", &auth)],
        big_body.as_bytes(),
    )
    .await;
    assert_eq!(too_big.status, 413);

    // 5. Oversized headers (> 8 KiB) -> 431
    let huge_hdr = "A".repeat(9000);
    let too_big_hdr = send_http(
        addr,
        "GET",
        "/v1/health",
        &[("X-Huge", &huge_hdr)],
        &[],
    )
    .await;
    assert_eq!(too_big_hdr.status, 431);

    // 6. Transfer-Encoding rejected (501)
    let te_resp = send_http(
        addr,
        "POST",
        "/v1/groups/g1/challenge",
        &[("Authorization", &auth), ("Transfer-Encoding", "chunked")],
        &[],
    )
    .await;
    assert_eq!(te_resp.status, 501);

    // 7. Duplicate Authorization header rejected (400)
    let dup_hdr = send_http(
        addr,
        "GET",
        "/v1/groups/g1/apps",
        &[("Authorization", &auth), ("Authorization", &auth)],
        &[],
    )
    .await;
    assert_eq!(dup_hdr.status, 400);

    // 8. DNS rebinding Host rejected (403)
    let evil_host = send_http(
        addr,
        "GET",
        "/v1/health",
        &[("Host", "evil.rebinding.example")],
        &[],
    )
    .await;
    assert_eq!(evil_host.status, 403);

    // 9. Forbidden browser Origin rejected (403) when allowed_origins is empty
    let evil_origin = send_http(
        addr,
        "GET",
        "/v1/health",
        &[("Origin", "https://evil.example")],
        &[],
    )
    .await;
    assert_eq!(evil_origin.status, 403);

    // 10. Plain GET /v1/ws without WebSocket upgrade headers -> 426 Upgrade Required
    let ws_no_upgrade = send_http(
        addr,
        "GET",
        "/v1/ws",
        &[("Authorization", &auth)],
        &[],
    )
    .await;
    assert_eq!(ws_no_upgrade.status, 426);

    hub.wait_for_shutdown().await;
}

#[tokio::test]
async fn e2e_minisign_policy_cors_allowlist_raw_binary_upload_and_reject_resubmit() {
    // 1. Official Minisign verification test vector passes & rejects tampered payload
    let pubkey = "RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3";
    let valid_sig = "untrusted comment: signature from minisign secret key\n\
RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=\n\
trusted comment: timestamp:1633700835\tfile:test\tprehashed\n\
wLMDjy9FLAuxZ3q4NlEvkgtyhrr0gtTu6KC4KBJdITbbOeAi1zBIYo0v4iTgt8jJpIidRJnp94ABQkJAgAooBQ==";
    verify_minisign_signature(pubkey, valid_sig, b"test").expect("valid minisign vector");
    assert!(verify_minisign_signature(pubkey, valid_sig, b"tampered").is_err());

    // 2. Hub enforcing Minisign public key + explicit CORS allowed_origins
    let tmp = TempDirGuard::new("e2e_cors_minisign");
    let (hub, sys_token) = spawn_test_hub(&tmp, |cfg| {
        cfg.allowed_origins = vec!["https://teza.company.local".to_string()];
        cfg.store_minisign_public_key = Some(pubkey.to_string());
    })
    .await;
    let addr = hub.local_addr();
    let sys_auth = format!("Bearer {sys_token}");

    // CORS preflight for allowlisted origin -> 204 with exact origin (never *)
    let preflight = send_http(
        addr,
        "OPTIONS",
        "/v1/store/registry.json",
        &[("Origin", "https://teza.company.local")],
        &[],
    )
    .await;
    assert_eq!(preflight.status, 204);
    assert_eq!(
        preflight
            .headers
            .get("access-control-allow-origin")
            .map(String::as_str),
        Some("https://teza.company.local")
    );

    // Non-allowlisted origin still blocked (403)
    let bad_origin = send_http(
        addr,
        "GET",
        "/v1/health",
        &[("Origin", "https://evil.example")],
        &[],
    )
    .await;
    assert_eq!(bad_origin.status, 403);

    // Store publish without Minisign signature rejected when store_minisign_public_key is set
    let pkg = make_test_package("vn.teza.signed-demo", "1.0.0", "group", "v1");
    let unsigned_pub = send_http(
        addr,
        "POST",
        "/v1/store/publish",
        &[("Authorization", &sys_auth)],
        json!({ "package_base64": B64.encode(&pkg) })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(unsigned_pub.status, 400);
    assert_eq!(unsigned_pub.json()["error"], "missing_minisign_signature");

    // Forged Minisign signature rejected
    let forged_pub = send_http(
        addr,
        "POST",
        "/v1/store/publish",
        &[("Authorization", &sys_auth)],
        json!({
            "package_base64": B64.encode(&pkg),
            "minisign_sig": valid_sig,
        })
        .to_string()
        .as_bytes(),
    )
    .await;
    assert_eq!(forged_pub.status, 400);
    assert_eq!(forged_pub.json()["error"], "invalid_minisign_signature");

    // 3. Raw binary upload (`application/octet-stream`) + Admin reject + member resubmit
    let member_token = create_user_via_api(addr, &sys_token, "u_dev", "Dev", false).await;
    set_group_members_via_api(addr, &sys_token, "g_bin", &["u_dev"]).await;
    let member_auth = format!("Bearer {member_token}");
    let pkg_sha = sha256_hex(&pkg);

    let bin_sub = send_http(
        addr,
        "POST",
        "/v1/groups/g_bin/apps/submit",
        &[
            ("Authorization", &member_auth),
            ("Content-Type", "application/octet-stream"),
            ("X-Teza-Sha256", &pkg_sha),
        ],
        &pkg,
    )
    .await;
    assert_eq!(bin_sub.status, 200);
    assert_eq!(bin_sub.json()["binding"]["status"], "pending");

    // System admin rejects with reason; approved_by MUST remain null on rejected bindings (P1-1)
    let rej = send_http(
        addr,
        "POST",
        "/v1/groups/g_bin/apps/review",
        &[("Authorization", &sys_auth)],
        json!({
            "app_id": "vn.teza.signed-demo",
            "version": "1.0.0",
            "expected_sha256": pkg_sha,
            "approve": false,
            "reject_reason": "Please include app icon"
        })
        .to_string()
        .as_bytes(),
    )
    .await;
    assert_eq!(rej.status, 200);
    assert_eq!(rej.json()["binding"]["status"], "rejected");
    assert!(rej.json()["binding"]["approved_by"].is_null());
    assert_eq!(rej.json()["binding"]["reject_reason"], "Please include app icon");

    // Member can resubmit fixed build for rejected version (not yet approved!)
    let pkg_fixed = make_test_package("vn.teza.signed-demo", "1.0.0", "group", "v1-fixed");
    let fixed_sha = sha256_hex(&pkg_fixed);
    let resub = send_http(
        addr,
        "POST",
        "/v1/groups/g_bin/apps/submit",
        &[
            ("Authorization", &member_auth),
            ("Content-Type", "application/octet-stream"),
            ("X-Teza-Sha256", &fixed_sha),
        ],
        &pkg_fixed,
    )
    .await;
    assert_eq!(resub.status, 200);
    assert_eq!(resub.json()["binding"]["status"], "pending");
    assert_eq!(resub.json()["binding"]["sha256"], fixed_sha);

    hub.wait_for_shutdown().await;
}

#[tokio::test]
async fn e2e_group_membership_tenant_isolation_http_and_ws() {
    let tmp = TempDirGuard::new("e2e_isolation");
    let (hub, sys_token) = spawn_test_hub(&tmp, |_| {}).await;
    let addr = hub.local_addr();
    let sys_auth = format!("Bearer {sys_token}");

    let admin_token = create_user_via_api(addr, &sys_token, "u_admin", "Group Admin", false).await;
    let alice_token = create_user_via_api(addr, &sys_token, "u_alice", "Alice", false).await;
    let bob_token = create_user_via_api(addr, &sys_token, "u_bob", "Bob", false).await;
    let outsider_token =
        create_user_via_api(addr, &sys_token, "u_outsider", "Outsider", false).await;

    let admin_auth = format!("Bearer {admin_token}");
    let alice_auth = format!("Bearer {alice_token}");
    let outsider_auth = format!("Bearer {outsider_token}");

    // Configure g_priv: owner u_admin, members u_alice & u_bob (u_outsider NOT a member!)
    let set_admins = send_http(
        addr,
        "PUT",
        "/v1/groups/g_priv/admins",
        &[("Authorization", &sys_auth)],
        json!({ "owner_uid": "u_admin", "admin_uids": [] })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(set_admins.status, 200);
    set_group_members_via_api(addr, &admin_token, "g_priv", &["u_alice", "u_bob"]).await;

    // Non-admin / outsider cannot modify group members (403)
    let self_add = send_http(
        addr,
        "PUT",
        "/v1/groups/g_priv/members",
        &[("Authorization", &outsider_auth)],
        json!({ "add": ["u_outsider"] }).to_string().as_bytes(),
    )
    .await;
    assert_eq!(self_add.status, 403);

    // Admin installs an approved private group app and Alice writes a private GroupDB record
    let pkg = make_test_package("vn.teza.private-app", "1.0.0", "group", "secret-app");
    let sub_ok = send_http(
        addr,
        "POST",
        "/v1/groups/g_priv/apps/submit",
        &[("Authorization", &admin_auth)],
        json!({ "package_base64": B64.encode(&pkg) })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(sub_ok.status, 200);
    assert_eq!(sub_ok.json()["binding"]["status"], "approved");

    let put_ok = send_http(
        addr,
        "PUT",
        "/v1/groups/g_priv/db/vn.teza.private-app/secrets/s1",
        &[("Authorization", &alice_auth)],
        json!({ "salary": 99999 }).to_string().as_bytes(),
    )
    .await;
    assert_eq!(put_ok.status, 200);

    // 1. Cross-group HTTP isolation: outsider gets 403 on EVERY group endpoint
    assert_eq!(
        send_http(
            addr,
            "GET",
            "/v1/groups/g_priv/apps",
            &[("Authorization", &outsider_auth)],
            &[]
        )
        .await
        .status,
        403
    );
    // Submit rejects non-member with 403 BEFORE archive/JSON parsing (even invalid body -> 403, not 400!)
    assert_eq!(
        send_http(
            addr,
            "POST",
            "/v1/groups/g_priv/apps/submit",
            &[("Authorization", &outsider_auth)],
            b"not-even-valid-json-or-zip"
        )
        .await
        .status,
        403
    );
    // Even approved private group packages cannot be downloaded by non-members
    assert_eq!(
        send_http(
            addr,
            "GET",
            "/v1/groups/g_priv/apps/vn.teza.private-app/1.0.0.teza-app",
            &[("Authorization", &outsider_auth)],
            &[]
        )
        .await
        .status,
        403
    );
    assert_eq!(
        send_http(
            addr,
            "GET",
            "/v1/groups/g_priv/db/vn.teza.private-app/secrets",
            &[("Authorization", &outsider_auth)],
            &[]
        )
        .await
        .status,
        403
    );
    assert_eq!(
        send_http(
            addr,
            "GET",
            "/v1/groups/g_priv/db/vn.teza.private-app/secrets/s1",
            &[("Authorization", &outsider_auth)],
            &[]
        )
        .await
        .status,
        403
    );
    assert_eq!(
        send_http(
            addr,
            "PUT",
            "/v1/groups/g_priv/db/vn.teza.private-app/secrets/s1",
            &[("Authorization", &outsider_auth)],
            json!({ "hacked": true }).to_string().as_bytes()
        )
        .await
        .status,
        403
    );
    assert_eq!(
        send_http(
            addr,
            "DELETE",
            "/v1/groups/g_priv/db/vn.teza.private-app/secrets/s1",
            &[("Authorization", &outsider_auth)],
            &[]
        )
        .await
        .status,
        403
    );
    assert_eq!(
        send_http(
            addr,
            "GET",
            "/v1/groups/g_priv/members",
            &[("Authorization", &outsider_auth)],
            &[]
        )
        .await
        .status,
        403
    );

    // 2. WebSocket isolation: outsider denied on both initial ?groups= AND dynamic subscribe, with ZERO event leakage
    let ws_url_out = format!("ws://127.0.0.1:{}/v1/ws?groups=g_priv", addr.port());
    let mut out_req = ws_url_out.into_client_request().unwrap();
    out_req.headers_mut().insert(
        "Authorization",
        format!("Bearer {outsider_token}").parse().unwrap(),
    );
    let (mut outsider_ws, _) = tokio_tungstenite::connect_async(out_req)
        .await
        .expect("connect outsider WS");

    let out_welcome: Value = serde_json::from_str(
        &tokio::time::timeout(Duration::from_secs(3), outsider_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(out_welcome["event"], "connected");
    assert_eq!(out_welcome["groups"], json!([]));
    assert_eq!(out_welcome["denied_groups"], json!(["g_priv"]));

    // Dynamic subscribe attempt also denied
    outsider_ws
        .send(Message::Text(
            json!({ "op": "subscribe", "group_id": "g_priv" }).to_string(),
        ))
        .await
        .unwrap();
    let sub_reply: Value = serde_json::from_str(
        &tokio::time::timeout(Duration::from_secs(3), outsider_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(sub_reply["error"], "forbidden");
    assert_eq!(sub_reply["groups"], json!([]));
    assert_eq!(sub_reply["denied_groups"], json!(["g_priv"]));

    // 3. Live WS revocation: Bob subscribes while member, receives event 1, gets removed, receives ZERO further events!
    let ws_url_bob = format!("ws://127.0.0.1:{}/v1/ws?groups=g_priv", addr.port());
    let mut bob_req = ws_url_bob.into_client_request().unwrap();
    bob_req.headers_mut().insert(
        "Authorization",
        format!("Bearer {bob_token}").parse().unwrap(),
    );
    let (mut bob_ws, _) = tokio_tungstenite::connect_async(bob_req)
        .await
        .expect("connect bob WS");
    let bob_welcome: Value = serde_json::from_str(
        &tokio::time::timeout(Duration::from_secs(3), bob_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(bob_welcome["groups"], json!(["g_priv"]));

    // Alice writes record 2 -> Bob receives it; Outsider receives NOTHING
    let put2 = send_http(
        addr,
        "PUT",
        "/v1/groups/g_priv/db/vn.teza.private-app/secrets/s2",
        &[("Authorization", &alice_auth)],
        json!({ "note": "visible-to-bob" }).to_string().as_bytes(),
    )
    .await;
    assert_eq!(put2.status, 200);

    let bob_ev1: Value = serde_json::from_str(
        &tokio::time::timeout(Duration::from_secs(3), bob_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(bob_ev1["event"], "groupDb:changed");
    assert_eq!(bob_ev1["record_id"], "s2");

    // Verify Outsider received ZERO events by sending ping and confirming next frame is strictly pong
    outsider_ws
        .send(Message::Text(json!({ "op": "ping" }).to_string()))
        .await
        .unwrap();
    let out_next: Value = serde_json::from_str(
        &tokio::time::timeout(Duration::from_secs(3), outsider_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(out_next["event"], "pong");

    // Now revoke Bob's membership via PUT /members { remove: ["u_bob"] }
    let revoke_bob = send_http(
        addr,
        "PUT",
        "/v1/groups/g_priv/members",
        &[("Authorization", &admin_auth)],
        json!({ "remove": ["u_bob"] }).to_string().as_bytes(),
    )
    .await;
    assert_eq!(revoke_bob.status, 200);

    // Alice writes sensitive record 3 -> Bob receives ONLY revocation notice (NEVER the payload!)
    let put3 = send_http(
        addr,
        "PUT",
        "/v1/groups/g_priv/db/vn.teza.private-app/secrets/s3",
        &[("Authorization", &alice_auth)],
        json!({ "top_secret": "DO_NOT_LEAK_TO_REVOKED_BOB" })
            .to_string()
            .as_bytes(),
    )
    .await;
    assert_eq!(put3.status, 200);

    let bob_next_txt = tokio::time::timeout(Duration::from_secs(3), bob_ws.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
    assert!(!bob_next_txt.contains("DO_NOT_LEAK_TO_REVOKED_BOB"));
    let bob_next: Value = serde_json::from_str(&bob_next_txt).unwrap();
    assert_eq!(bob_next["event"], "unsubscribed");
    assert_eq!(bob_next["reason"], "membership_revoked");
    assert_eq!(bob_next["group_id"], "g_priv");

    // Audit log recorded cross-group denials
    let audit = send_http(
        addr,
        "GET",
        "/v1/groups/g_priv/audit",
        &[("Authorization", &admin_auth)],
        &[],
    )
    .await;
    assert_eq!(audit.status, 200);
    let audit_json = audit.json();
    let actions: Vec<&str> = audit_json["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["action"].as_str())
        .collect();
    assert!(actions.contains(&"group.access.denied"));
    assert!(actions.contains(&"ws.subscribe.denied"));
    assert!(actions.contains(&"group.members.update"));

    let _ = outsider_ws.close(None).await;
    let _ = bob_ws.close(None).await;
    hub.wait_for_shutdown().await;
}

#[tokio::test]
async fn e2e_group_db_list_cursor_pagination_with_updated_at_ties() {
    use std::collections::HashSet;

    let tmp = TempDirGuard::new("e2e_group_db_pagination");
    let (hub, sys_token) = spawn_test_hub(&tmp, |_| {}).await;
    let addr = hub.local_addr();

    let user_token = create_user_via_api(addr, &sys_token, "u_pager", "Pager", false).await;
    set_group_members_via_api(addr, &sys_token, "g_page", &["u_pager"]).await;
    let user_auth = format!("Bearer {user_token}");

    // Seed 12 records via HTTP PUT.
    for idx in 1..=12usize {
        let rid = format!("rec_{idx:02}");
        let put = send_http(
            addr,
            "PUT",
            &format!("/v1/groups/g_page/db/vn.teza.paginate/items/{rid}"),
            &[("Authorization", &user_auth)],
            json!({ "idx": idx }).to_string().as_bytes(),
        )
        .await;
        assert_eq!(put.status, 200, "put {rid} failed: {:?}", put.json());
    }

    // Force deterministic updated_at timestamps with ties straddling BOTH page boundaries
    // (limit=5: page 1 ends on rec_05 @ 2000 while rec_06..rec_07 also have 2000;
    // page 2 ends on rec_10 @ 3000 while rec_11 also has 3000).
    let forced_ts: [(&str, i64); 12] = [
        ("rec_01", 1_000),
        ("rec_02", 1_000),
        ("rec_03", 2_000),
        ("rec_04", 2_000),
        ("rec_05", 2_000),
        ("rec_06", 2_000),
        ("rec_07", 2_000),
        ("rec_08", 3_000),
        ("rec_09", 3_000),
        ("rec_10", 3_000),
        ("rec_11", 3_000),
        ("rec_12", 4_000),
    ];
    {
        let raw_conn =
            rusqlite::Connection::open(tmp.path.join("teza_hub.db")).expect("open hub sqlite");
        for (rid, ts) in forced_ts {
            let changed = raw_conn
                .execute(
                    "UPDATE group_db_records SET updated_at = ?1
                     WHERE group_id = 'g_page' AND app_id = 'vn.teza.paginate'
                       AND collection = 'items' AND record_id = ?2",
                    rusqlite::params![ts, rid],
                )
                .expect("update forced updated_at");
            assert_eq!(changed, 1);
        }
    }

    // Walk all 3 pages with limit=5 using (after_updated_at, after_record_id).
    let mut collected_ids: Vec<String> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut cursor: Option<(i64, String)> = None;
    let mut page_sizes: Vec<usize> = Vec::new();

    for _ in 0..10 {
        let target = match cursor.as_ref() {
            Some((after_ts, after_rid)) => format!(
                "/v1/groups/g_page/db/vn.teza.paginate/items?limit=5&after_updated_at={after_ts}&after_record_id={after_rid}"
            ),
            None => "/v1/groups/g_page/db/vn.teza.paginate/items?limit=5".to_string(),
        };
        let resp = send_http(addr, "GET", &target, &[("Authorization", &user_auth)], &[]).await;
        assert_eq!(resp.status, 200, "list page failed: {:?}", resp.json());
        let body = resp.json();
        let arr = body["records"].as_array().expect("records array");
        page_sizes.push(arr.len());

        for rec in arr {
            let rid = rec["record_id"].as_str().expect("record_id").to_string();
            assert!(
                seen_ids.insert(rid.clone()),
                "duplicate record returned across pages: {rid}"
            );
            collected_ids.push(rid);
        }

        if arr.len() < 5 {
            break;
        }
        let last = arr.last().expect("non-empty full page");
        cursor = Some((
            last["updated_at"].as_i64().expect("updated_at"),
            last["record_id"].as_str().expect("record_id").to_string(),
        ));
    }

    assert_eq!(page_sizes, vec![5, 5, 2]);
    let expected_ids: Vec<String> = (1..=12).map(|i| format!("rec_{i:02}")).collect();
    assert_eq!(collected_ids, expected_ids);

    // Backward-compatible request without cursor params still returns all 12 in order.
    let all_resp = send_http(
        addr,
        "GET",
        "/v1/groups/g_page/db/vn.teza.paginate/items",
        &[("Authorization", &user_auth)],
        &[],
    )
    .await;
    assert_eq!(all_resp.status, 200);
    let all_ids: Vec<String> = all_resp.json()["records"]
        .as_array()
        .expect("records array")
        .iter()
        .map(|r| r["record_id"].as_str().expect("record_id").to_string())
        .collect();
    assert_eq!(all_ids, expected_ids);

    // after_updated_at without after_record_id returns strictly newer records (> 2000).
    let ts_only = send_http(
        addr,
        "GET",
        "/v1/groups/g_page/db/vn.teza.paginate/items?after_updated_at=2000",
        &[("Authorization", &user_auth)],
        &[],
    )
    .await;
    assert_eq!(ts_only.status, 200);
    let ts_only_ids: Vec<String> = ts_only.json()["records"]
        .as_array()
        .expect("records array")
        .iter()
        .map(|r| r["record_id"].as_str().expect("record_id").to_string())
        .collect();
    assert_eq!(ts_only_ids, vec!["rec_08", "rec_09", "rec_10", "rec_11", "rec_12"]);

    // Malformed cursor query params return 400.
    let bad_ts = send_http(
        addr,
        "GET",
        "/v1/groups/g_page/db/vn.teza.paginate/items?after_updated_at=not_a_number",
        &[("Authorization", &user_auth)],
        &[],
    )
    .await;
    assert_eq!(bad_ts.status, 400);

    let rid_without_ts = send_http(
        addr,
        "GET",
        "/v1/groups/g_page/db/vn.teza.paginate/items?after_record_id=rec_05",
        &[("Authorization", &user_auth)],
        &[],
    )
    .await;
    assert_eq!(rid_without_ts.status, 400);

    hub.wait_for_shutdown().await;
}
