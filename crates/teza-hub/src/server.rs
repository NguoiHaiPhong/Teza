//! Pure-Tokio hardened HTTP/1.1 + WebSocket (`tokio-tungstenite`) server for `teza-hub`.

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context as TaskContext, Poll};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{broadcast, watch, Semaphore};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

use crate::auth::{
    authenticate_bearer, bootstrap_admin_if_configured, complete_group_challenge_verification,
    is_group_admin, is_group_member, issue_group_challenge, provision_user, AuthError,
};
use crate::config::HubConfig;
use crate::db::{
    now_ms, DbError, GroupBinding, GroupDbRecord, HubDb, HubGroup, HubUser, NewStorePackage,
    SubmitGroupBindingInput, UpsertGroupDbInput, BINDING_STATUS_APPROVED, BINDING_STATUS_PENDING,
};
use crate::package::{
    constant_time_sha256_eq, group_package_path, inspect_teza_app_archive, normalize_sha256_hex,
    read_verified_package, remove_stored_package_if_contained, store_package_path, validate_app_id,
    validate_safe_identifier, validate_version, verify_minisign_signature, write_package_atomic,
};

const MAX_HEADER_BYTES: usize = 8 * 1024;
const MAX_HEADER_COUNT: usize = 64;
const HEADER_READ_TIMEOUT: Duration = Duration::from_secs(10);
const BODY_READ_TIMEOUT: Duration = Duration::from_secs(30);
const RESPONSE_WRITE_TIMEOUT: Duration = Duration::from_secs(15);
const SHUTDOWN_JOIN_TIMEOUT: Duration = Duration::from_secs(3);
const WS_BROADCAST_CAPACITY: usize = 512;
const WS_MAX_SUBSCRIBED_GROUPS: usize = 64;
const WS_MAX_INCOMING_BYTES: usize = 256 * 1024;
const WS_HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);

const SINGLE_VALUE_SECURITY_HEADERS: [&str; 8] = [
    "host",
    "content-length",
    "origin",
    "sec-fetch-site",
    "authorization",
    "upgrade",
    "sec-websocket-key",
    "sec-websocket-version",
];

#[derive(Debug, Clone)]
pub struct HubRealtimeEvent {
    pub group_id: String,
    pub event_type: &'static str,
    pub payload_json: String,
}

pub struct HubState {
    pub config: HubConfig,
    pub bound_addr: SocketAddr,
    pub db: Arc<HubDb>,
    pub packages_dir: PathBuf,
    pub events_tx: broadcast::Sender<HubRealtimeEvent>,
    pub shutdown_rx: watch::Receiver<bool>,
}

struct GroupAppsChange<'a> {
    group_id: &'a str,
    app_id: &'a str,
    version: &'a str,
    op: &'a str,
    status: &'a str,
    sha256: &'a str,
    actor_uid: &'a str,
    updated_at: i64,
}

impl HubState {
    fn broadcast_group_db_changed(&self, rec: &GroupDbRecord, op: &str) {
        let payload_val: Value = if op == "delete" {
            Value::Null
        } else {
            serde_json::from_str(&rec.payload_json).unwrap_or(Value::Null)
        };
        let frame = json!({
            "event": "groupDb:changed",
            "group_id": rec.group_id,
            "app_id": rec.app_id,
            "collection": rec.collection,
            "record_id": rec.record_id,
            "op": op,
            "is_encrypted": rec.is_encrypted,
            "payload": payload_val,
            "actor_uid": rec.actor_uid,
            "actor_name": rec.actor_name,
            "updated_at": rec.updated_at,
        });
        let _ = self.events_tx.send(HubRealtimeEvent {
            group_id: rec.group_id.clone(),
            event_type: "groupDb:changed",
            payload_json: frame.to_string(),
        });
    }

    fn broadcast_group_apps_changed(&self, ev: GroupAppsChange<'_>) {
        let frame = json!({
            "event": "groupApps:changed",
            "group_id": ev.group_id,
            "app_id": ev.app_id,
            "version": ev.version,
            "op": ev.op,
            "status": ev.status,
            "sha256": ev.sha256,
            "actor_uid": ev.actor_uid,
            "updated_at": ev.updated_at,
        });
        let _ = self.events_tx.send(HubRealtimeEvent {
            group_id: ev.group_id.to_string(),
            event_type: "groupApps:changed",
            payload_json: frame.to_string(),
        });
    }
}

pub struct HubServerHandle {
    local_addr: SocketAddr,
    db: Arc<HubDb>,
    shutdown_tx: watch::Sender<bool>,
    join_handle: JoinHandle<()>,
}

impl HubServerHandle {
    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    pub fn db(&self) -> &Arc<HubDb> {
        &self.db
    }

    pub fn shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
    }

    pub async fn wait_for_shutdown(self) {
        let _ = self.shutdown_tx.send(true);
        let _ = tokio::time::timeout(SHUTDOWN_JOIN_TIMEOUT, self.join_handle).await;
    }
}

/// Start `teza-hub` bound to `config.listen` and return a live handle for shutdown/inspection.
pub async fn start_hub_server(config: HubConfig) -> Result<HubServerHandle> {
    config.validate()?;
    std::fs::create_dir_all(&config.data_dir)
        .with_context(|| format!("failed to create data_dir {}", config.data_dir.display()))?;
    let packages_dir = config.packages_dir();
    std::fs::create_dir_all(&packages_dir)
        .with_context(|| format!("failed to create packages_dir {}", packages_dir.display()))?;

    let db = Arc::new(HubDb::open(&config.db_path())?);
    let _ = bootstrap_admin_if_configured(&db, &config)?;

    let listener = TcpListener::bind(&config.listen)
        .await
        .with_context(|| format!("failed to bind teza-hub listener on {}", config.listen))?;
    let local_addr = listener.local_addr()?;

    let (events_tx, _) = broadcast::channel::<HubRealtimeEvent>(WS_BROADCAST_CAPACITY);
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let conn_limit = Arc::new(Semaphore::new(config.max_connections));

    let state = Arc::new(HubState {
        config,
        bound_addr: local_addr,
        db: Arc::clone(&db),
        packages_dir,
        events_tx,
        shutdown_rx: shutdown_rx.clone(),
    });

    let mut accept_shutdown = shutdown_rx;
    let join_handle = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = accept_shutdown.changed() => {
                    if *accept_shutdown.borrow() {
                        break;
                    }
                }
                accepted = listener.accept() => {
                    let (stream, peer) = match accepted {
                        Ok(pair) => pair,
                        Err(err) => {
                            tracing::warn!("accept error: {err}");
                            tokio::time::sleep(Duration::from_millis(50)).await;
                            continue;
                        }
                    };
                    let Ok(permit) = conn_limit.clone().try_acquire_owned() else {
                        let mut busy = stream;
                        let resp = HttpResponse::error(
                            503,
                            "server_busy",
                            "Too many concurrent hub connections",
                        );
                        let _ = write_http_response(&mut busy, &resp).await;
                        continue;
                    };
                    let st = Arc::clone(&state);
                    tokio::spawn(async move {
                        let _permit = permit;
                        handle_connection(stream, peer, st).await;
                    });
                }
            }
        }
        drop(listener);
    });

    Ok(HubServerHandle {
        local_addr,
        db,
        shutdown_tx,
        join_handle,
    })
}

/// Run `teza-hub` until Ctrl+C / SIGINT and shut down gracefully.
pub async fn run_hub_server_until_ctrl_c(config: HubConfig) -> Result<()> {
    let auth_mode = config.auth_mode;
    let e2ee_required = config.e2ee_required;
    let data_dir = config.data_dir.display().to_string();
    let has_bootstrap = config.admin_bootstrap_token.is_some();
    let handle = start_hub_server(config).await?;
    eprintln!(
        "teza-hub v{} listening on http://{} (data_dir: {}, auth_mode: {}, e2ee_required: {}, bootstrap_admin: {})",
        env!("CARGO_PKG_VERSION"),
        handle.local_addr(),
        data_dir,
        auth_mode,
        e2ee_required,
        if has_bootstrap { "configured" } else { "none" }
    );

    tokio::signal::ctrl_c()
        .await
        .context("failed while waiting for Ctrl+C shutdown signal")?;
    eprintln!("teza-hub shutting down gracefully...");
    handle.wait_for_shutdown().await;
    Ok(())
}

// ============================================================================
// Pure-Tokio Minimal HTTP/1.1 Parser, Security Validators & Response Writer
// ============================================================================

#[derive(Debug)]
struct HttpRequest {
    method: String,
    path: String,
    query: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
    /// Exact raw bytes read for WebSocket upgrade handoff (only populated on WS upgrade).
    raw_ws_prefix: Option<Vec<u8>>,
}

#[derive(Debug, Clone)]
struct HttpResponse {
    status: u16,
    reason: &'static str,
    content_type: &'static str,
    extra_headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpResponse {
    fn json(status: u16, value: &Value) -> Self {
        Self {
            status,
            reason: status_reason(status),
            content_type: "application/json; charset=utf-8",
            extra_headers: vec![("Cache-Control".into(), "no-store".into())],
            body: value.to_string().into_bytes(),
        }
    }

    fn binary(status: u16, bytes: Vec<u8>) -> Self {
        Self {
            status,
            reason: status_reason(status),
            content_type: "application/octet-stream",
            extra_headers: vec![("Cache-Control".into(), "private, max-age=60".into())],
            body: bytes,
        }
    }

    fn empty(status: u16) -> Self {
        Self {
            status,
            reason: status_reason(status),
            content_type: "application/json; charset=utf-8",
            extra_headers: Vec::new(),
            body: Vec::new(),
        }
    }

    fn error(status: u16, code: &str, message: &str) -> Self {
        Self::json(
            status,
            &json!({
                "ok": false,
                "error": code,
                "message": message,
            }),
        )
    }

    fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.extra_headers.push((name.into(), value.into()));
        self
    }

    fn from_auth_error(err: AuthError) -> Self {
        match err {
            AuthError::Unauthorized(m) => Self::error(401, "unauthorized", &m),
            AuthError::Forbidden(m) => Self::error(403, "forbidden", &m),
            AuthError::NotFound(m) => Self::error(404, "not_found", &m),
            AuthError::Conflict(m) => Self::error(409, "conflict", &m),
            AuthError::Expired(m) => Self::error(410, "challenge_expired", &m),
            AuthError::BadRequest(m) => Self::error(400, "bad_request", &m),
            AuthError::Internal(_) => {
                Self::error(500, "internal_error", "Internal server error")
            }
        }
    }

    fn from_db_error(err: DbError) -> Self {
        match err {
            DbError::NotFound(m) => Self::error(404, "not_found", &m),
            DbError::Conflict(m) => Self::error(409, "conflict", &m),
            DbError::Sha256Mismatch(m) => Self::error(409, "sha256_mismatch", &m),
            DbError::Sha256Immutable(m) => Self::error(409, "sha256_immutable", &m),
            DbError::Expired(m) => Self::error(410, "challenge_expired", &m),
            DbError::InvalidInput(m) => Self::error(400, "invalid_input", &m),
            DbError::Forbidden(m) => Self::error(403, "forbidden", &m),
            DbError::Internal(_) => {
                Self::error(500, "internal_error", "Internal database error")
            }
        }
    }
}

fn status_reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        409 => "Conflict",
        410 => "Gone",
        413 => "Payload Too Large",
        426 => "Upgrade Required",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        503 => "Service Unavailable",
        505 => "HTTP Version Not Supported",
        _ => "Error",
    }
}

enum ReadRequestResult {
    Request(HttpRequest),
    Error(HttpResponse),
    EmptyClose,
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn is_package_upload_route(method: &str, path: &str) -> bool {
    if method != "POST" {
        return false;
    }
    if path == "/v1/store/publish" {
        return true;
    }
    let segs: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    matches!(segs.as_slice(), ["v1", "groups", _, "apps", "submit"])
}

fn max_body_limit_for_request(
    method: &str,
    path: &str,
    content_type: Option<&str>,
    cfg: &HubConfig,
) -> usize {
    if is_package_upload_route(method, path) {
        let is_binary = content_type
            .map(|ct| {
                let lower = ct.to_ascii_lowercase();
                lower.starts_with("application/octet-stream")
                    || lower.starts_with("application/zip")
            })
            .unwrap_or(false);
        if is_binary {
            cfg.max_package_bytes
        } else {
            // Allow base64 inflation (4/3) + JSON metadata envelope overhead;
            // decoded archive bytes are strictly capped at `cfg.max_package_bytes`.
            (cfg.max_package_bytes / 3)
                .saturating_mul(4)
                .saturating_add(256 * 1024)
        }
    } else {
        cfg.max_body_bytes
    }
}

async fn read_http_request(stream: &mut TcpStream, cfg: &HubConfig) -> ReadRequestResult {
    let header_deadline = Instant::now() + HEADER_READ_TIMEOUT;
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];

    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return ReadRequestResult::Error(HttpResponse::error(
                431,
                "headers_too_large",
                "HTTP headers exceed 8 KiB limit",
            ));
        }
        let Some(remaining) = header_deadline.checked_duration_since(Instant::now()) else {
            return ReadRequestResult::Error(HttpResponse::error(
                408,
                "request_timeout",
                "HTTP header read timed out",
            ));
        };
        match tokio::time::timeout(remaining, stream.read(&mut chunk)).await {
            Ok(Ok(0)) => {
                if buf.is_empty() {
                    return ReadRequestResult::EmptyClose;
                }
                return ReadRequestResult::Error(HttpResponse::error(
                    400,
                    "incomplete_request",
                    "Connection closed before HTTP headers completed",
                ));
            }
            Ok(Ok(n)) => {
                buf.extend_from_slice(&chunk[..n]);
                let abs_cap = MAX_HEADER_BYTES
                    + (cfg.max_package_bytes / 3)
                        .saturating_mul(4)
                        .saturating_add(256 * 1024)
                    + 4;
                if buf.len() > abs_cap {
                    return ReadRequestResult::Error(HttpResponse::error(
                        413,
                        "payload_too_large",
                        "HTTP request exceeds maximum allowed size",
                    ));
                }
            }
            Ok(Err(_)) => return ReadRequestResult::EmptyClose,
            Err(_) => {
                return ReadRequestResult::Error(HttpResponse::error(
                    408,
                    "request_timeout",
                    "HTTP header read timed out",
                ));
            }
        }
    };

    if header_end + 4 > MAX_HEADER_BYTES {
        return ReadRequestResult::Error(HttpResponse::error(
            431,
            "headers_too_large",
            "HTTP headers exceed 8 KiB limit",
        ));
    }

    let head_str = match std::str::from_utf8(&buf[..header_end]) {
        Ok(s) => s,
        Err(_) => {
            return ReadRequestResult::Error(HttpResponse::error(
                400,
                "invalid_encoding",
                "HTTP headers must be valid UTF-8",
            ));
        }
    };

    let mut lines = head_str.split("\r\n");
    let Some(request_line) = lines.next() else {
        return ReadRequestResult::Error(HttpResponse::error(
            400,
            "bad_request",
            "Missing HTTP request line",
        ));
    };

    let mut rl_parts = request_line.split(' ');
    let (Some(method), Some(target), Some(version), None) = (
        rl_parts.next(),
        rl_parts.next(),
        rl_parts.next(),
        rl_parts.next(),
    ) else {
        return ReadRequestResult::Error(HttpResponse::error(
            400,
            "bad_request_line",
            "Malformed HTTP request line",
        ));
    };

    if version != "HTTP/1.1" && version != "HTTP/1.0" {
        return ReadRequestResult::Error(HttpResponse::error(
            505,
            "http_version_not_supported",
            "Only HTTP/1.0 and HTTP/1.1 are supported",
        ));
    }

    if method.is_empty()
        || !method.bytes().all(|b| b.is_ascii_uppercase())
        || !target.starts_with('/')
        || target.bytes().any(|b| b < 0x21 || b == 0x7f)
    {
        return ReadRequestResult::Error(HttpResponse::error(
            400,
            "invalid_target",
            "Invalid HTTP method or request target",
        ));
    }

    let method = method.to_string();
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (target.to_string(), String::new()),
    };

    let mut headers: HashMap<String, String> = HashMap::new();
    let mut header_count = 0usize;
    for line in lines {
        header_count += 1;
        if header_count > MAX_HEADER_COUNT {
            return ReadRequestResult::Error(HttpResponse::error(
                431,
                "too_many_headers",
                "Too many HTTP headers",
            ));
        }
        let Some((raw_name, raw_val)) = line.split_once(':') else {
            return ReadRequestResult::Error(HttpResponse::error(
                400,
                "malformed_header",
                "Malformed HTTP header line",
            ));
        };
        if raw_name.is_empty()
            || !raw_name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return ReadRequestResult::Error(HttpResponse::error(
                400,
                "invalid_header_name",
                "Invalid HTTP header name",
            ));
        }
        let name = raw_name.to_ascii_lowercase();
        let val = raw_val.trim_matches(|c| c == ' ' || c == '\t');
        if val.bytes().any(|b| (b < 0x20 && b != b'\t') || b == 0x7f) {
            return ReadRequestResult::Error(HttpResponse::error(
                400,
                "invalid_header_value",
                "Invalid control characters in HTTP header value",
            ));
        }
        if name == "transfer-encoding" {
            return ReadRequestResult::Error(HttpResponse::error(
                501,
                "transfer_encoding_unsupported",
                "Transfer-Encoding is not supported; send explicit Content-Length",
            ));
        }
        if SINGLE_VALUE_SECURITY_HEADERS.contains(&name.as_str()) && headers.contains_key(&name) {
            return ReadRequestResult::Error(HttpResponse::error(
                400,
                "duplicate_header",
                "Duplicate single-value security header",
            ));
        }
        headers.insert(name, val.to_string());
    }

    // Preserve raw handshake bytes for WebSocket upgrades before splitting body.
    let has_upgrade_connection = headers
        .get("connection")
        .map(|v| {
            v.split(',')
                .any(|tok| tok.trim().eq_ignore_ascii_case("upgrade"))
        })
        .unwrap_or(false);
    let is_ws_upgrade = method == "GET"
        && path == "/v1/ws"
        && has_upgrade_connection
        && headers
            .get("upgrade")
            .map(|v| v.eq_ignore_ascii_case("websocket"))
            .unwrap_or(false)
        && headers.contains_key("sec-websocket-key");
    if is_ws_upgrade {
        if let Some(cl) = headers.get("content-length") {
            if cl != "0" {
                return ReadRequestResult::Error(HttpResponse::error(
                    400,
                    "invalid_ws_upgrade",
                    "WebSocket upgrade request must not include a body",
                ));
            }
        }
        return ReadRequestResult::Request(HttpRequest {
            method,
            path,
            query,
            headers,
            body: Vec::new(),
            raw_ws_prefix: Some(buf),
        });
    }

    let max_body = max_body_limit_for_request(
        &method,
        &path,
        headers.get("content-type").map(String::as_str),
        cfg,
    );
    let content_length = match headers.get("content-length") {
        Some(raw_len) => match raw_len.parse::<usize>() {
            Ok(n) if n <= max_body => n,
            Ok(_) => {
                return ReadRequestResult::Error(HttpResponse::error(
                    413,
                    "payload_too_large",
                    &format!("Request body exceeds maximum allowed size ({max_body} bytes)"),
                ));
            }
            Err(_) => {
                return ReadRequestResult::Error(HttpResponse::error(
                    400,
                    "invalid_content_length",
                    "Invalid Content-Length header",
                ));
            }
        },
        None => 0,
    };

    let mut body = buf.split_off(header_end + 4);
    if body.len() > content_length {
        body.truncate(content_length);
    }

    let body_deadline = Instant::now() + BODY_READ_TIMEOUT;

    if let Some(expect_val) = headers.get("expect") {
        if expect_val.trim().eq_ignore_ascii_case("100-continue") && body.len() < content_length {
            let Some(remaining) = body_deadline.checked_duration_since(Instant::now()) else {
                return ReadRequestResult::Error(HttpResponse::error(
                    408,
                    "request_timeout",
                    "Request timed out before 100 Continue",
                ));
            };
            let continue_fut = async {
                stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await?;
                stream.flush().await
            };
            match tokio::time::timeout(remaining, continue_fut).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => return ReadRequestResult::EmptyClose,
                Err(_) => {
                    return ReadRequestResult::Error(HttpResponse::error(
                        408,
                        "request_timeout",
                        "Timed out sending 100 Continue",
                    ));
                }
            }
        }
    }

    while body.len() < content_length {
        let Some(remaining) = body_deadline.checked_duration_since(Instant::now()) else {
            return ReadRequestResult::Error(HttpResponse::error(
                408,
                "request_timeout",
                "Request body read timed out",
            ));
        };
        let to_read = (content_length - body.len()).min(chunk.len());
        match tokio::time::timeout(remaining, stream.read(&mut chunk[..to_read])).await {
            Ok(Ok(0)) => {
                return ReadRequestResult::Error(HttpResponse::error(
                    400,
                    "incomplete_body",
                    "Connection closed before full request body was received",
                ));
            }
            Ok(Ok(n)) => body.extend_from_slice(&chunk[..n]),
            Ok(Err(_)) => return ReadRequestResult::EmptyClose,
            Err(_) => {
                return ReadRequestResult::Error(HttpResponse::error(
                    408,
                    "request_timeout",
                    "Request body read timed out",
                ));
            }
        }
    }

    ReadRequestResult::Request(HttpRequest {
        method,
        path,
        query,
        headers,
        body,
        raw_ws_prefix: None,
    })
}

async fn write_http_response(stream: &mut TcpStream, resp: &HttpResponse) -> std::io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\n",
        resp.status,
        resp.reason,
        resp.content_type,
        resp.body.len()
    );
    for (k, v) in &resp.extra_headers {
        let clean_k: String = k.chars().filter(|&c| c != '\r' && c != '\n').collect();
        let clean_v: String = v.chars().filter(|&c| c != '\r' && c != '\n').collect();
        head.push_str(&clean_k);
        head.push_str(": ");
        head.push_str(&clean_v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");

    let write_fut = async {
        stream.write_all(head.as_bytes()).await?;
        if !resp.body.is_empty() {
            stream.write_all(&resp.body).await?;
        }
        stream.flush().await?;
        let _ = stream.shutdown().await;
        Ok::<(), std::io::Error>(())
    };
    match tokio::time::timeout(RESPONSE_WRITE_TIMEOUT, write_fut).await {
        Ok(res) => res,
        Err(_) => Ok(()),
    }
}

/// DNS rebinding protection: validates `Host` header against bound address and configured `allowed_hosts`.
pub fn is_valid_hub_host(host: &str, bound_addr: SocketAddr, allowed_hosts: &[String]) -> bool {
    let normalized = host.trim().to_ascii_lowercase();
    if normalized.is_empty()
        || normalized.len() > 260
        || normalized
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f || b == b'/' || b == b'@' || b == b'\\')
    {
        return false;
    }

    if allowed_hosts
        .iter()
        .any(|h| h.trim().eq_ignore_ascii_case(&normalized))
    {
        return true;
    }

    let port = bound_addr.port();
    let is_loopback_host = normalized == "127.0.0.1"
        || normalized == "localhost"
        || normalized == "[::1]"
        || normalized == format!("127.0.0.1:{port}")
        || normalized == format!("localhost:{port}")
        || normalized == format!("[::1]:{port}");

    if bound_addr.ip().is_loopback() {
        return is_loopback_host;
    }

    if bound_addr.ip().is_unspecified() {
        if !allowed_hosts.is_empty() {
            return is_loopback_host;
        }
        return is_syntactically_valid_host_port(&normalized);
    }

    let ip_str = match bound_addr.ip() {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => format!("[{v6}]"),
    };
    is_loopback_host || normalized == ip_str || normalized == format!("{ip_str}:{port}")
}

fn is_syntactically_valid_host_port(host_port: &str) -> bool {
    let host = if let Some(rest) = host_port.strip_prefix('[') {
        let Some((v6, after)) = rest.split_once(']') else {
            return false;
        };
        if !after.is_empty() {
            let Some(port_s) = after.strip_prefix(':') else {
                return false;
            };
            if port_s.parse::<u16>().is_err() {
                return false;
            }
        }
        return v6.parse::<IpAddr>().is_ok();
    } else if let Some((h, p)) = host_port.rsplit_once(':') {
        if p.parse::<u16>().is_err() {
            return false;
        }
        h
    } else {
        host_port
    };

    if host.parse::<IpAddr>().is_ok() {
        return true;
    }
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    host.split('.').all(|label| {
        let bytes = label.as_bytes();
        !bytes.is_empty()
            && bytes.len() <= 63
            && bytes[0].is_ascii_alphanumeric()
            && bytes[bytes.len() - 1].is_ascii_alphanumeric()
            && bytes
                .iter()
                .all(|b| b.is_ascii_alphanumeric() || *b == b'-')
    })
}

/// Decision returned by [`validate_origin_policy`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OriginDecision {
    AllowNoCors,
    AllowCors(String),
    Deny,
}

/// Evaluate browser `Origin` and `Sec-Fetch-Site` headers against `allowed_origins`.
pub fn validate_origin_policy(
    origin: Option<&str>,
    sec_fetch_site: Option<&str>,
    allowed_origins: &[String],
) -> OriginDecision {
    if let Some(raw_origin) = origin {
        let trimmed = raw_origin.trim();
        if allowed_origins.is_empty() {
            return OriginDecision::Deny;
        }
        if let Some(matched) = allowed_origins
            .iter()
            .find(|allowed| allowed.trim().eq_ignore_ascii_case(trimmed))
        {
            return OriginDecision::AllowCors(matched.trim().to_string());
        }
        return OriginDecision::Deny;
    }

    if allowed_origins.is_empty() {
        if let Some(sfs) = sec_fetch_site {
            if !sfs.trim().eq_ignore_ascii_case("none") {
                return OriginDecision::Deny;
            }
        }
    }
    OriginDecision::AllowNoCors
}

fn percent_decode_segment(raw: &str) -> Result<String, ()> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(());
            }
            let hi = (bytes[i + 1] as char).to_digit(16).ok_or(())?;
            let lo = (bytes[i + 2] as char).to_digit(16).ok_or(())?;
            let b = ((hi << 4) | lo) as u8;
            if b == 0 || b == b'/' || b == b'\\' {
                return Err(());
            }
            out.push(b);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let decoded = String::from_utf8(out).map_err(|_| ())?;
    if decoded == "." || decoded == ".." {
        return Err(());
    }
    Ok(decoded)
}

fn parse_query_params(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if query.is_empty() {
        return map;
    }
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        if let (Ok(dk), Ok(dv)) = (percent_decode_query(k), percent_decode_query(v)) {
            map.insert(dk, dv);
        }
    }
    map
}

fn percent_decode_query(raw: &str) -> Result<String, ()> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hi = (bytes[i + 1] as char).to_digit(16).ok_or(())?;
                let lo = (bytes[i + 2] as char).to_digit(16).ok_or(())?;
                out.push(((hi << 4) | lo) as u8);
                i += 3;
            }
            b'%' => return Err(()),
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

// ============================================================================
// Connection & Route Dispatcher
// ============================================================================

async fn handle_connection(mut stream: TcpStream, peer: SocketAddr, state: Arc<HubState>) {
    let req = match read_http_request(&mut stream, &state.config).await {
        ReadRequestResult::Request(r) => r,
        ReadRequestResult::Error(resp) => {
            let _ = write_http_response(&mut stream, &resp).await;
            return;
        }
        ReadRequestResult::EmptyClose => return,
    };

    if state.config.verbose {
        tracing::info!(
            peer = %peer,
            method = %req.method,
            path = %req.path,
            "hub request"
        );
    }

    // 1. Host header validation (DNS rebinding guard)
    let Some(host) = req.headers.get("host").map(String::as_str) else {
        let resp = HttpResponse::error(400, "missing_host", "Missing Host header");
        let _ = write_http_response(&mut stream, &resp).await;
        return;
    };
    if !is_valid_hub_host(host, state.bound_addr, &state.config.allowed_hosts) {
        let resp = HttpResponse::error(403, "forbidden_host", "Host header rejected");
        let _ = write_http_response(&mut stream, &resp).await;
        return;
    }

    // 2. Origin / CSRF policy check
    let matched_origin = match validate_origin_policy(
        req.headers.get("origin").map(String::as_str),
        req.headers.get("sec-fetch-site").map(String::as_str),
        &state.config.allowed_origins,
    ) {
        OriginDecision::AllowNoCors => None,
        OriginDecision::AllowCors(origin) => Some(origin),
        OriginDecision::Deny => {
            let resp = HttpResponse::error(
                403,
                "forbidden_origin",
                "Origin or cross-site browser request rejected",
            );
            let _ = write_http_response(&mut stream, &resp).await;
            return;
        }
    };

    // 3. CORS preflight when Origin is explicitly allowlisted
    if req.method == "OPTIONS" {
        if let Some(origin) = matched_origin {
            let resp = HttpResponse::empty(204)
                .with_header("Access-Control-Allow-Origin", origin)
                .with_header("Vary", "Origin")
                .with_header(
                    "Access-Control-Allow-Methods",
                    "GET, POST, PUT, DELETE, OPTIONS",
                )
                .with_header(
                    "Access-Control-Allow-Headers",
                    "Authorization, Content-Type, X-Teza-Sha256, X-Teza-Minisign-Sig, X-Teza-Category",
                )
                .with_header("Access-Control-Max-Age", "600");
            let _ = write_http_response(&mut stream, &resp).await;
        } else {
            let resp = HttpResponse::error(405, "method_not_allowed", "OPTIONS not allowed");
            let _ = write_http_response(&mut stream, &resp).await;
        }
        return;
    }

    // 4. WebSocket upgrade on GET /v1/ws
    if req.path == "/v1/ws" {
        if req.method != "GET" {
            let resp = HttpResponse::error(405, "method_not_allowed", "Use GET for /v1/ws");
            let _ = write_http_response(&mut stream, &resp).await;
            return;
        }
        let user = match authenticate_bearer(
            &state.db,
            req.headers.get("authorization").map(String::as_str),
        ) {
            Ok(u) => u,
            Err(err) => {
                let mut resp = HttpResponse::from_auth_error(err);
                if let Some(origin) = matched_origin {
                    resp = resp
                        .with_header("Access-Control-Allow-Origin", origin)
                        .with_header("Vary", "Origin");
                }
                let _ = write_http_response(&mut stream, &resp).await;
                return;
            }
        };
        let Some(raw_prefix) = req.raw_ws_prefix else {
            let resp = HttpResponse::error(
                426,
                "upgrade_required",
                "Expected WebSocket upgrade (Upgrade: websocket)",
            )
            .with_header("Upgrade", "websocket");
            let _ = write_http_response(&mut stream, &resp).await;
            return;
        };
        handle_websocket_connection(stream, raw_prefix, &req.query, user, state).await;
        return;
    }

    // 5. Normal HTTP route dispatch
    let mut resp = dispatch_http_request(&req, &state);
    if let Some(origin) = matched_origin {
        resp = resp
            .with_header("Access-Control-Allow-Origin", origin)
            .with_header("Vary", "Origin");
    }
    let _ = write_http_response(&mut stream, &resp).await;
}

fn dispatch_http_request(req: &HttpRequest, state: &HubState) -> HttpResponse {
    let trimmed = req.path.trim_start_matches('/');
    if trimmed.is_empty() {
        return HttpResponse::error(404, "not_found", "Endpoint not found");
    }
    let mut segs: Vec<String> = Vec::new();
    for raw_seg in trimmed.split('/') {
        if raw_seg.is_empty() {
            return HttpResponse::error(400, "invalid_path", "Empty path segment");
        }
        let Ok(decoded) = percent_decode_segment(raw_seg) else {
            return HttpResponse::error(400, "invalid_path", "Malformed or forbidden path segment");
        };
        segs.push(decoded);
    }
    let seg_refs: Vec<&str> = segs.iter().map(String::as_str).collect();
    let query = parse_query_params(&req.query);
    let auth_header = req.headers.get("authorization").map(String::as_str);

    match (req.method.as_str(), seg_refs.as_slice()) {
        // Health
        ("GET", ["v1", "health"]) => HttpResponse::json(
            200,
            &json!({
                "ok": true,
                "service": "teza-hub",
                "version": env!("CARGO_PKG_VERSION"),
                "auth_mode": state.config.auth_mode.as_str(),
                "e2ee_required": state.config.e2ee_required,
                "max_package_bytes": state.config.max_package_bytes,
                "max_body_bytes": state.config.max_body_bytes,
                "ts": now_ms(),
            }),
        ),

        // Store API
        ("GET", ["v1", "store", "registry.json"]) => {
            if let Some(resp) = check_store_read_auth(state, auth_header) {
                return resp;
            }
            handle_store_registry(&query, state)
        }
        ("GET", ["v1", "store", "packages", app_id, version_file]) => {
            if let Some(resp) = check_store_read_auth(state, auth_header) {
                return resp;
            }
            let Some(version) = version_file.strip_suffix(".teza-app") else {
                return HttpResponse::error(404, "not_found", "Expected <version>.teza-app");
            };
            handle_store_download(app_id, version, state)
        }
        ("POST", ["v1", "store", "publish"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_store_publish(req, &user, state)
        }

        // Admin & Audit API
        ("POST", ["v1", "admin", "users"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_admin_create_user(req, &user, state)
        }
        ("GET", ["v1", "audit"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            if !user.is_system_admin {
                return HttpResponse::error(
                    403,
                    "forbidden",
                    "System admin privileges required to read global audit logs",
                );
            }
            let limit = query
                .get("limit")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(100);
            match state.db.list_audit_logs(None, limit) {
                Ok(entries) => HttpResponse::json(200, &json!({ "ok": true, "entries": entries })),
                Err(err) => HttpResponse::from_db_error(err),
            }
        }

        // Group Challenge-Response & Admins & Audit
        ("POST", ["v1", "groups", gid, "challenge"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            match issue_group_challenge(
                &state.db,
                &user,
                gid,
                state.config.challenge_ttl_secs,
                state.config.auth_mode,
            ) {
                Ok(ch) => HttpResponse::json(
                    200,
                    &json!({
                        "ok": true,
                        "group_id": ch.group_id,
                        "challenge_code": ch.challenge_code,
                        "expires_at": ch.expires_at,
                        "instructions": "Pin or post this one-time verification code in your Zalo group and confirm via POST /v1/groups/{gid}/verify",
                    }),
                ),
                Err(err) => HttpResponse::from_auth_error(err),
            }
        }
        ("POST", ["v1", "groups", gid, "verify"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_verify(req, gid, &user, state)
        }
        ("PUT", ["v1", "groups", gid, "admins"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_set_admins(req, gid, &user, state)
        }
        ("PUT", ["v1", "groups", gid, "members"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_set_members(req, gid, &user, state)
        }
        ("GET", ["v1", "groups", gid, "members"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_list_members(gid, &user, state)
        }
        ("GET", ["v1", "groups", gid, "audit"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            if let Err(e) = validate_safe_identifier(gid, "group_id") {
                return HttpResponse::error(400, "invalid_group_id", &e.to_string());
            }
            let group = match state.db.get_group(gid) {
                Ok(g) => g,
                Err(err) => return HttpResponse::from_db_error(err),
            };
            if !is_group_admin(&user, group.as_ref(), state.config.auth_mode) {
                return HttpResponse::error(
                    403,
                    "forbidden",
                    "Group admin privileges required to read group audit logs",
                );
            }
            let limit = query
                .get("limit")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(100);
            match state.db.list_audit_logs(Some(gid), limit) {
                Ok(entries) => HttpResponse::json(200, &json!({ "ok": true, "entries": entries })),
                Err(err) => HttpResponse::from_db_error(err),
            }
        }

        // Group Approval API
        ("GET", ["v1", "groups", gid, "apps"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_list_apps(gid, &query, &user, state)
        }
        ("POST", ["v1", "groups", gid, "apps", "submit"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_submit_app(req, gid, &user, state)
        }
        ("POST", ["v1", "groups", gid, "apps", "review"]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_review_app(req, gid, &user, state)
        }
        ("DELETE", ["v1", "groups", gid, "apps", app_id]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_delete_app(gid, app_id, &query, &user, state)
        }
        ("GET", ["v1", "groups", gid, "apps", app_id, version_file]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            let Some(version) = version_file.strip_suffix(".teza-app") else {
                return HttpResponse::error(404, "not_found", "Expected <version>.teza-app");
            };
            handle_group_download_app(gid, app_id, version, &user, state)
        }

        // GroupDB Realtime API
        ("GET", ["v1", "groups", gid, "db", app_id, collection]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_db_list(gid, app_id, collection, &query, &user, state)
        }
        ("GET", ["v1", "groups", gid, "db", app_id, collection, record_id]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_db_get(gid, app_id, collection, record_id, &query, &user, state)
        }
        ("PUT", ["v1", "groups", gid, "db", app_id, collection, record_id]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_db_put(req, gid, app_id, collection, record_id, &user, state)
        }
        ("DELETE", ["v1", "groups", gid, "db", app_id, collection, record_id]) => {
            let user = match authenticate_bearer(&state.db, auth_header) {
                Ok(u) => u,
                Err(err) => return HttpResponse::from_auth_error(err),
            };
            handle_group_db_delete(gid, app_id, collection, record_id, &user, state)
        }

        _ => HttpResponse::error(404, "not_found", "Endpoint not found"),
    }
}

fn check_store_read_auth(state: &HubState, auth_header: Option<&str>) -> Option<HttpResponse> {
    if !state.config.store_public_read || auth_header.is_some() {
        if let Err(err) = authenticate_bearer(&state.db, auth_header) {
            return Some(HttpResponse::from_auth_error(err));
        }
    }
    None
}

// ============================================================================
// Store Handlers
// ============================================================================

fn handle_store_registry(query: &HashMap<String, String>, state: &HubState) -> HttpResponse {
    let category = query
        .get("category")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let scope = query
        .get("scope")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let search_q = query
        .get("q")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    let packages = match state.db.list_store_packages(category, scope) {
        Ok(list) => list,
        Err(err) => return HttpResponse::from_db_error(err),
    };

    let mut apps = Vec::with_capacity(packages.len());
    for pkg in packages {
        let manifest_val: Value =
            serde_json::from_str(&pkg.manifest_json).unwrap_or_else(|_| json!({}));
        let name = manifest_val
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(&pkg.app_id)
            .to_string();
        let author = manifest_val
            .get("author")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let description = manifest_val
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        if let Some(ref needle) = search_q {
            let hay = format!(
                "{} {} {} {} {}",
                pkg.app_id, name, author, description, pkg.category
            )
            .to_ascii_lowercase();
            if !hay.contains(needle) {
                continue;
            }
        }

        apps.push(json!({
            "id": pkg.app_id,
            "version": pkg.version,
            "name": name,
            "author": author,
            "description": description,
            "category": pkg.category,
            "scope": pkg.scope,
            "sha256": pkg.sha256,
            "minisignSig": pkg.minisign_sig,
            "downloadPath": format!("/v1/store/packages/{}/{}.teza-app", pkg.app_id, pkg.version),
            "publishedAt": pkg.published_at,
            "manifest": manifest_val,
        }));
    }

    HttpResponse::json(
        200,
        &json!({
            "schemaVersion": 1,
            "hubVersion": env!("CARGO_PKG_VERSION"),
            "generatedAt": now_ms(),
            "apps": apps,
        }),
    )
}

fn handle_store_download(app_id: &str, version: &str, state: &HubState) -> HttpResponse {
    if let Err(e) = validate_app_id(app_id) {
        return HttpResponse::error(400, "invalid_app_id", &e.to_string());
    }
    if let Err(e) = validate_version(version) {
        return HttpResponse::error(400, "invalid_version", &e.to_string());
    }
    let pkg = match state.db.get_store_package(app_id, version) {
        Ok(Some(p)) => p,
        Ok(None) => return HttpResponse::error(404, "not_found", "Store package not found"),
        Err(err) => return HttpResponse::from_db_error(err),
    };
    let disk_path = PathBuf::from(&pkg.package_path);
    match read_verified_package(
        &state.packages_dir,
        &disk_path,
        &pkg.sha256,
        state.config.max_package_bytes,
    ) {
        Ok(bytes) => HttpResponse::binary(200, bytes)
            .with_header("X-Teza-Sha256", pkg.sha256.clone())
            .with_header("ETag", format!("\"{}\"", pkg.sha256)),
        Err(_) => HttpResponse::error(
            500,
            "package_integrity_error",
            "Stored package failed integrity verification",
        ),
    }
}

#[derive(Debug, Deserialize)]
struct PackageUploadJson {
    #[serde(default, alias = "appId")]
    app_id: Option<String>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    sha256: Option<String>,
    #[serde(default, alias = "minisignSig")]
    minisign_sig: Option<String>,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default, alias = "packageBase64")]
    package_base64: String,
}

struct ParsedPackageUpload {
    bytes: Vec<u8>,
    declared_app_id: Option<String>,
    declared_version: Option<String>,
    declared_sha256: Option<String>,
    minisign_sig: String,
    category: Option<String>,
    scope: Option<String>,
}

fn parse_package_upload(
    req: &HttpRequest,
    max_package_bytes: usize,
) -> std::result::Result<ParsedPackageUpload, HttpResponse> {
    let ct = req
        .headers
        .get("content-type")
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if ct.starts_with("application/octet-stream") || ct.starts_with("application/zip") {
        if req.body.is_empty() {
            return Err(HttpResponse::error(
                400,
                "empty_package",
                "Package upload body is empty",
            ));
        }
        if req.body.len() > max_package_bytes {
            return Err(HttpResponse::error(
                413,
                "package_too_large",
                "Package exceeds max_package_bytes",
            ));
        }
        return Ok(ParsedPackageUpload {
            bytes: req.body.clone(),
            declared_app_id: None,
            declared_version: None,
            declared_sha256: req.headers.get("x-teza-sha256").cloned(),
            minisign_sig: req
                .headers
                .get("x-teza-minisign-sig")
                .cloned()
                .unwrap_or_default(),
            category: req.headers.get("x-teza-category").cloned(),
            scope: None,
        });
    }

    let parsed: PackageUploadJson = serde_json::from_slice(&req.body).map_err(|e| {
        HttpResponse::error(400, "invalid_json", &format!("Invalid upload JSON: {e}"))
    })?;
    if parsed.package_base64.trim().is_empty() {
        return Err(HttpResponse::error(
            400,
            "missing_package",
            "package_base64 is required",
        ));
    }
    let decoded = B64
        .decode(parsed.package_base64.trim())
        .map_err(|_| HttpResponse::error(400, "invalid_base64", "Invalid package_base64"))?;
    if decoded.is_empty() {
        return Err(HttpResponse::error(
            400,
            "empty_package",
            "Decoded package archive is empty",
        ));
    }
    if decoded.len() > max_package_bytes {
        return Err(HttpResponse::error(
            413,
            "package_too_large",
            "Decoded package exceeds max_package_bytes",
        ));
    }
    Ok(ParsedPackageUpload {
        bytes: decoded,
        declared_app_id: parsed.app_id,
        declared_version: parsed.version,
        declared_sha256: parsed.sha256,
        minisign_sig: parsed.minisign_sig.unwrap_or_default(),
        category: parsed.category,
        scope: parsed.scope,
    })
}

fn handle_store_publish(req: &HttpRequest, user: &HubUser, state: &HubState) -> HttpResponse {
    if !user.is_system_admin {
        let _ = state.db.record_audit_log(
            &user.uid,
            None,
            "store.package.publish_denied",
            &json!({ "reason": "not_system_admin" }),
        );
        return HttpResponse::error(
            403,
            "forbidden",
            "System admin privileges are required to publish to Store",
        );
    }

    let upload = match parse_package_upload(req, state.config.max_package_bytes) {
        Ok(u) => u,
        Err(resp) => return resp,
    };

    let verified = match inspect_teza_app_archive(&upload.bytes, state.config.max_package_bytes) {
        Ok(v) => v,
        Err(err) => return HttpResponse::error(400, "invalid_package", &err.to_string()),
    };

    if let Some(ref decl_id) = upload.declared_app_id {
        if decl_id.trim() != verified.manifest.id {
            return HttpResponse::error(
                400,
                "manifest_mismatch",
                "Declared app_id does not match manifest.json id inside archive",
            );
        }
    }
    if let Some(ref decl_ver) = upload.declared_version {
        if decl_ver.trim() != verified.manifest.version {
            return HttpResponse::error(
                400,
                "manifest_mismatch",
                "Declared version does not match manifest.json version inside archive",
            );
        }
    }
    if let Some(ref decl_sha) = upload.declared_sha256 {
        let Ok(norm_sha) = normalize_sha256_hex(decl_sha) else {
            return HttpResponse::error(400, "invalid_sha256", "Declared sha256 must be 64 hex chars");
        };
        if !constant_time_sha256_eq(&verified.sha256, &norm_sha) {
            return HttpResponse::error(
                409,
                "sha256_mismatch",
                "Declared sha256 does not match computed package SHA-256",
            );
        }
    }

    if let Some(ref pubkey) = state.config.store_minisign_public_key {
        if upload.minisign_sig.trim().is_empty() {
            return HttpResponse::error(
                400,
                "missing_minisign_signature",
                "This hub requires a valid Minisign signature for Store packages",
            );
        }
        if let Err(err) =
            verify_minisign_signature(pubkey, &upload.minisign_sig, &upload.bytes)
        {
            return HttpResponse::error(400, "invalid_minisign_signature", &err.to_string());
        }
    }

    let category = upload
        .category
        .or_else(|| verified.manifest.category.clone())
        .unwrap_or_else(|| "utility".to_string());
    if let Err(err) = validate_safe_identifier(&category, "category") {
        return HttpResponse::error(400, "invalid_category", &err.to_string());
    }
    let scope = upload
        .scope
        .unwrap_or_else(|| verified.manifest.scope.clone());
    if !matches!(scope.as_str(), "personal" | "group" | "both") {
        return HttpResponse::error(400, "invalid_scope", "Invalid package scope");
    }

    // Check immutability BEFORE touching disk.
    if let Ok(Some(existing)) = state
        .db
        .get_store_package(&verified.manifest.id, &verified.manifest.version)
    {
        if !constant_time_sha256_eq(&existing.sha256, &verified.sha256) {
            return HttpResponse::error(
                409,
                "sha256_immutable",
                "Store package version already exists with a different SHA-256",
            );
        }
    }

    let disk_path = match store_package_path(
        &state.packages_dir,
        &verified.manifest.id,
        &verified.manifest.version,
    ) {
        Ok(p) => p,
        Err(err) => return HttpResponse::error(400, "invalid_path", &err.to_string()),
    };

    if let Err(err) = write_package_atomic(&state.packages_dir, &disk_path, &upload.bytes) {
        return HttpResponse::error(
            500,
            "storage_error",
            &format!("Failed to persist package: {err}"),
        );
    }

    let pkg = match state.db.publish_store_package(NewStorePackage {
        app_id: verified.manifest.id.clone(),
        version: verified.manifest.version.clone(),
        sha256: verified.sha256.clone(),
        minisign_sig: upload.minisign_sig.trim().to_string(),
        manifest_json: verified.manifest_json.clone(),
        category,
        scope,
        package_path: disk_path.to_string_lossy().to_string(),
    }) {
        Ok(p) => p,
        Err(err) => return HttpResponse::from_db_error(err),
    };

    let _ = state.db.record_audit_log(
        &user.uid,
        None,
        "store.package.publish",
        &json!({
            "app_id": pkg.app_id,
            "version": pkg.version,
            "sha256": pkg.sha256,
            "category": pkg.category,
            "scope": pkg.scope,
        }),
    );

    HttpResponse::json(
        201,
        &json!({
            "ok": true,
            "package": {
                "app_id": pkg.app_id,
                "version": pkg.version,
                "sha256": pkg.sha256,
                "category": pkg.category,
                "scope": pkg.scope,
                "published_at": pkg.published_at,
                "download_path": format!("/v1/store/packages/{}/{}.teza-app", pkg.app_id, pkg.version),
            }
        }),
    )
}

// ============================================================================
// Admin & Group Challenge Handlers
// ============================================================================

#[derive(Debug, Deserialize)]
struct CreateUserRequest {
    uid: String,
    #[serde(alias = "displayName")]
    display_name: String,
    #[serde(default, alias = "isSystemAdmin")]
    is_system_admin: bool,
    #[serde(default)]
    token: Option<String>,
}

fn handle_admin_create_user(req: &HttpRequest, actor: &HubUser, state: &HubState) -> HttpResponse {
    let payload: CreateUserRequest = match serde_json::from_slice(&req.body) {
        Ok(p) => p,
        Err(err) => {
            return HttpResponse::error(400, "invalid_json", &format!("Invalid JSON: {err}"));
        }
    };
    match provision_user(
        &state.db,
        actor,
        payload.uid.trim(),
        &payload.display_name,
        payload.is_system_admin,
        payload.token.as_deref(),
    ) {
        Ok((user, plaintext_token)) => HttpResponse::json(
            201,
            &json!({
                "ok": true,
                "user": user,
                "token": plaintext_token,
            }),
        ),
        Err(err) => HttpResponse::from_auth_error(err),
    }
}

#[derive(Debug, Deserialize)]
struct GroupVerifyRequest {
    #[serde(alias = "challengeCode")]
    challenge_code: String,
    #[serde(default, alias = "ownerUid")]
    owner_uid: Option<String>,
    #[serde(default, alias = "adminUids")]
    admin_uids: Vec<String>,
    #[serde(default, alias = "proofMessageId")]
    proof_message_id: Option<String>,
}

fn handle_group_verify(
    req: &HttpRequest,
    gid: &str,
    actor: &HubUser,
    state: &HubState,
) -> HttpResponse {
    let payload: GroupVerifyRequest = match serde_json::from_slice(&req.body) {
        Ok(p) => p,
        Err(err) => {
            return HttpResponse::error(400, "invalid_json", &format!("Invalid JSON: {err}"));
        }
    };
    match complete_group_challenge_verification(
        &state.db,
        actor,
        gid,
        &payload.challenge_code,
        payload.owner_uid.as_deref(),
        &payload.admin_uids,
        payload.proof_message_id.as_deref(),
    ) {
        Ok(group) => HttpResponse::json(200, &json!({ "ok": true, "group": group })),
        Err(err) => HttpResponse::from_auth_error(err),
    }
}

#[derive(Debug, Deserialize)]
struct SetGroupAdminsRequest {
    #[serde(default, alias = "ownerUid")]
    owner_uid: Option<String>,
    #[serde(default, alias = "adminUids")]
    admin_uids: Vec<String>,
}

fn handle_group_set_admins(
    req: &HttpRequest,
    gid: &str,
    actor: &HubUser,
    state: &HubState,
) -> HttpResponse {
    if let Err(err) = validate_safe_identifier(gid, "group_id") {
        return HttpResponse::error(400, "invalid_group_id", &err.to_string());
    }
    let existing = match state.db.get_group(gid) {
        Ok(g) => g,
        Err(err) => return HttpResponse::from_db_error(err),
    };
    if !is_group_admin(actor, existing.as_ref(), state.config.auth_mode) {
        let _ = state.db.record_audit_log(
            &actor.uid,
            Some(gid),
            "group.admins.update_denied",
            &json!({ "reason": "not_group_admin" }),
        );
        return HttpResponse::error(
            403,
            "forbidden",
            "Group admin or system admin privileges required",
        );
    }

    let payload: SetGroupAdminsRequest = match serde_json::from_slice(&req.body) {
        Ok(p) => p,
        Err(err) => {
            return HttpResponse::error(400, "invalid_json", &format!("Invalid JSON: {err}"));
        }
    };
    if payload.admin_uids.len() > 64 {
        return HttpResponse::error(400, "too_many_admins", "admin_uids max 64 entries");
    }
    let mut clean_admins = Vec::with_capacity(payload.admin_uids.len());
    for uid in &payload.admin_uids {
        let trimmed = uid.trim();
        if let Err(err) = validate_safe_identifier(trimmed, "admin_uid") {
            return HttpResponse::error(400, "invalid_admin_uid", &err.to_string());
        }
        clean_admins.push(trimmed.to_string());
    }
    let owner_uid = match payload.owner_uid.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(uid) => {
            if let Err(err) = validate_safe_identifier(uid, "owner_uid") {
                return HttpResponse::error(400, "invalid_owner_uid", &err.to_string());
            }
            if let Some(ref grp) = existing {
                if !grp.verified_owner_uid.is_empty()
                    && grp.verified_owner_uid != uid
                    && !actor.is_system_admin
                    && actor.uid != grp.verified_owner_uid
                {
                    let _ = state.db.record_audit_log(
                        &actor.uid,
                        Some(gid),
                        "group.admins.owner_change_denied",
                        &json!({
                            "current_owner_uid": grp.verified_owner_uid,
                            "requested_owner_uid": uid,
                        }),
                    );
                    return HttpResponse::error(
                        403,
                        "forbidden",
                        "Only the current group owner or system admin may transfer group ownership",
                    );
                }
            }
            uid.to_string()
        }
        None => existing
            .as_ref()
            .map(|g| g.verified_owner_uid.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| actor.uid.clone()),
    };

    match state.db.set_group_admins(gid, &owner_uid, &clean_admins) {
        Ok(group) => {
            let _ = state.db.record_audit_log(
                &actor.uid,
                Some(gid),
                "group.admins.update",
                &json!({
                    "verified_owner_uid": group.verified_owner_uid,
                    "admin_uids": group.admin_uids,
                }),
            );
            HttpResponse::json(200, &json!({ "ok": true, "group": group }))
        }
        Err(err) => HttpResponse::from_db_error(err),
    }
}

/// Enforce strict group membership for any tenant-scoped group endpoint.
/// Logs an audit entry and returns `403 Forbidden` if `user` is not a member or admin of `gid`.
fn require_group_membership(
    state: &HubState,
    user: &HubUser,
    gid: &str,
    action: &str,
) -> std::result::Result<Option<HubGroup>, HttpResponse> {
    if let Err(err) = validate_safe_identifier(gid, "group_id") {
        return Err(HttpResponse::error(400, "invalid_group_id", &err.to_string()));
    }
    let group = state.db.get_group(gid).map_err(HttpResponse::from_db_error)?;
    let allowed = is_group_member(&state.db, user, group.as_ref(), gid, state.config.auth_mode)
        .map_err(HttpResponse::from_auth_error)?;
    if !allowed {
        let _ = state.db.record_audit_log(
            &user.uid,
            Some(gid),
            "group.access.denied",
            &json!({ "action": action, "reason": "not_group_member" }),
        );
        return Err(HttpResponse::error(
            403,
            "forbidden",
            "Group membership is required to access this group",
        ));
    }
    Ok(group)
}

#[derive(Debug, Deserialize)]
struct SetGroupMembersRequest {
    #[serde(default, alias = "memberUids")]
    member_uids: Option<Vec<String>>,
    #[serde(default)]
    add: Vec<String>,
    #[serde(default)]
    remove: Vec<String>,
}

fn handle_group_set_members(
    req: &HttpRequest,
    gid: &str,
    actor: &HubUser,
    state: &HubState,
) -> HttpResponse {
    if let Err(err) = validate_safe_identifier(gid, "group_id") {
        return HttpResponse::error(400, "invalid_group_id", &err.to_string());
    }
    let existing = match state.db.get_group(gid) {
        Ok(g) => g,
        Err(err) => return HttpResponse::from_db_error(err),
    };
    if !is_group_admin(actor, existing.as_ref(), state.config.auth_mode) {
        let _ = state.db.record_audit_log(
            &actor.uid,
            Some(gid),
            "group.members.update_denied",
            &json!({ "reason": "not_group_admin" }),
        );
        return HttpResponse::error(
            403,
            "forbidden",
            "Group admin or system admin privileges required to manage group members",
        );
    }

    let payload: SetGroupMembersRequest = match serde_json::from_slice(&req.body) {
        Ok(p) => p,
        Err(err) => {
            return HttpResponse::error(400, "invalid_json", &format!("Invalid JSON: {err}"));
        }
    };

    let updated = if let Some(member_uids) = payload.member_uids {
        if member_uids.len() > 2_000 {
            return HttpResponse::error(400, "too_many_members", "member_uids max 2000 entries");
        }
        let mut clean = Vec::with_capacity(member_uids.len());
        for uid in &member_uids {
            let trimmed = uid.trim();
            if let Err(err) = validate_safe_identifier(trimmed, "member_uid") {
                return HttpResponse::error(400, "invalid_member_uid", &err.to_string());
            }
            clean.push(trimmed.to_string());
        }
        match state.db.set_group_members(gid, &clean, &actor.uid) {
            Ok(list) => list,
            Err(err) => return HttpResponse::from_db_error(err),
        }
    } else {
        if payload.add.len() + payload.remove.len() > 500 {
            return HttpResponse::error(400, "too_many_members", "add/remove batch max 500 entries");
        }
        let mut clean_add = Vec::with_capacity(payload.add.len());
        for uid in &payload.add {
            let trimmed = uid.trim();
            if let Err(err) = validate_safe_identifier(trimmed, "member_uid") {
                return HttpResponse::error(400, "invalid_member_uid", &err.to_string());
            }
            clean_add.push(trimmed.to_string());
        }
        let mut clean_rem = Vec::with_capacity(payload.remove.len());
        for uid in &payload.remove {
            let trimmed = uid.trim();
            if let Err(err) = validate_safe_identifier(trimmed, "member_uid") {
                return HttpResponse::error(400, "invalid_member_uid", &err.to_string());
            }
            clean_rem.push(trimmed.to_string());
        }
        match state
            .db
            .update_group_members(gid, &clean_add, &clean_rem, &actor.uid)
        {
            Ok(list) => list,
            Err(err) => return HttpResponse::from_db_error(err),
        }
    };

    let _ = state.db.record_audit_log(
        &actor.uid,
        Some(gid),
        "group.members.update",
        &json!({ "member_count": updated.len(), "members": updated }),
    );
    HttpResponse::json(
        200,
        &json!({
            "ok": true,
            "group_id": gid,
            "members": updated,
        }),
    )
}

fn handle_group_list_members(gid: &str, user: &HubUser, state: &HubState) -> HttpResponse {
    let group = match require_group_membership(state, user, gid, "group.members.list") {
        Ok(g) => g,
        Err(resp) => return resp,
    };
    let members = match state.db.list_group_members(gid) {
        Ok(list) => list,
        Err(err) => return HttpResponse::from_db_error(err),
    };
    HttpResponse::json(
        200,
        &json!({
            "ok": true,
            "group_id": gid,
            "verified_owner_uid": group.as_ref().map(|g| g.verified_owner_uid.as_str()).unwrap_or(""),
            "admin_uids": group.as_ref().map(|g| g.admin_uids.clone()).unwrap_or_default(),
            "members": members,
        }),
    )
}

// ============================================================================
// Group Approval API Handlers
// ============================================================================

fn binding_to_json(binding: &GroupBinding) -> Value {
    let manifest_val: Value =
        serde_json::from_str(&binding.manifest_json).unwrap_or_else(|_| json!({}));
    json!({
        "group_id": binding.group_id,
        "app_id": binding.app_id,
        "version": binding.version,
        "sha256": binding.sha256,
        "status": binding.status,
        "submitted_by": binding.submitted_by,
        "approved_by": binding.approved_by,
        "reject_reason": binding.reject_reason,
        "manifest": manifest_val,
        "download_path": format!(
            "/v1/groups/{}/apps/{}/{}.teza-app",
            binding.group_id, binding.app_id, binding.version
        ),
        "created_at": binding.created_at,
        "updated_at": binding.updated_at,
    })
}

fn handle_group_list_apps(
    gid: &str,
    query: &HashMap<String, String>,
    user: &HubUser,
    state: &HubState,
) -> HttpResponse {
    let group = match require_group_membership(state, user, gid, "group.apps.list") {
        Ok(g) => g,
        Err(resp) => return resp,
    };
    let status_filter = query
        .get("status")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(st) = status_filter {
        if !matches!(st, "pending" | "approved" | "rejected") {
            return HttpResponse::error(
                400,
                "invalid_status",
                "status filter must be pending, approved, or rejected",
            );
        }
    }
    let bindings = match state.db.list_group_bindings(gid, status_filter) {
        Ok(list) => list,
        Err(err) => return HttpResponse::from_db_error(err),
    };
    let apps: Vec<Value> = bindings.iter().map(binding_to_json).collect();
    HttpResponse::json(
        200,
        &json!({
            "ok": true,
            "group_id": gid,
            "group_verified": group.as_ref().map(|g| g.is_verified()).unwrap_or(false),
            "apps": apps,
        }),
    )
}

fn handle_group_submit_app(
    req: &HttpRequest,
    gid: &str,
    user: &HubUser,
    state: &HubState,
) -> HttpResponse {
    // Enforce membership BEFORE parsing archive bytes to prevent unprivileged CPU/storage abuse.
    let group = match require_group_membership(state, user, gid, "group.apps.submit") {
        Ok(g) => g,
        Err(resp) => return resp,
    };
    let upload = match parse_package_upload(req, state.config.max_package_bytes) {
        Ok(u) => u,
        Err(resp) => return resp,
    };
    let verified = match inspect_teza_app_archive(&upload.bytes, state.config.max_package_bytes) {
        Ok(v) => v,
        Err(err) => return HttpResponse::error(400, "invalid_package", &err.to_string()),
    };

    if let Some(ref decl_id) = upload.declared_app_id {
        if decl_id.trim() != verified.manifest.id {
            return HttpResponse::error(
                400,
                "manifest_mismatch",
                "Declared app_id does not match manifest.json id inside archive",
            );
        }
    }
    if let Some(ref decl_ver) = upload.declared_version {
        if decl_ver.trim() != verified.manifest.version {
            return HttpResponse::error(
                400,
                "manifest_mismatch",
                "Declared version does not match manifest.json version inside archive",
            );
        }
    }
    if let Some(ref decl_sha) = upload.declared_sha256 {
        let Ok(norm_sha) = normalize_sha256_hex(decl_sha) else {
            return HttpResponse::error(400, "invalid_sha256", "Declared sha256 must be 64 hex chars");
        };
        if !constant_time_sha256_eq(&verified.sha256, &norm_sha) {
            return HttpResponse::error(
                409,
                "sha256_mismatch",
                "Declared sha256 does not match computed package SHA-256",
            );
        }
    }

    let caller_is_admin = is_group_admin(user, group.as_ref(), state.config.auth_mode);

    // Check approved SHA-256 immutability BEFORE overwriting disk file!
    if let Ok(Some(existing)) =
        state
            .db
            .get_group_binding(gid, &verified.manifest.id, &verified.manifest.version)
    {
        if existing.status == BINDING_STATUS_APPROVED {
            if !constant_time_sha256_eq(&existing.sha256, &verified.sha256) {
                let _ = state.db.record_audit_log(
                    &user.uid,
                    Some(gid),
                    "group.app.submit_immutable_conflict",
                    &json!({
                        "app_id": verified.manifest.id,
                        "version": verified.manifest.version,
                        "existing_sha256": existing.sha256,
                        "submitted_sha256": verified.sha256,
                    }),
                );
                return HttpResponse::error(
                    409,
                    "sha256_immutable",
                    "Cannot overwrite an approved group app version with a different SHA-256",
                );
            }
            if !caller_is_admin {
                return HttpResponse::error(
                    409,
                    "already_approved",
                    "This app version is already approved in the group",
                );
            }
        }
    }

    let disk_path = match group_package_path(
        &state.packages_dir,
        gid,
        &verified.manifest.id,
        &verified.manifest.version,
    ) {
        Ok(p) => p,
        Err(err) => return HttpResponse::error(400, "invalid_path", &err.to_string()),
    };

    if let Err(err) = write_package_atomic(&state.packages_dir, &disk_path, &upload.bytes) {
        return HttpResponse::error(
            500,
            "storage_error",
            &format!("Failed to persist group package: {err}"),
        );
    }

    let (status, approved_by, audit_action) = if caller_is_admin {
        (
            BINDING_STATUS_APPROVED,
            Some(user.uid.clone()),
            "group.app.submit_approved",
        )
    } else {
        (BINDING_STATUS_PENDING, None, "group.app.submit_pending")
    };

    let binding = match state.db.submit_group_binding(SubmitGroupBindingInput {
        group_id: gid.to_string(),
        app_id: verified.manifest.id.clone(),
        version: verified.manifest.version.clone(),
        sha256: verified.sha256.clone(),
        status: status.to_string(),
        submitted_by: user.uid.clone(),
        approved_by,
        manifest_json: verified.manifest_json.clone(),
        package_path: disk_path.to_string_lossy().to_string(),
    }) {
        Ok(b) => b,
        Err(err) => return HttpResponse::from_db_error(err),
    };

    let _ = state.db.record_audit_log(
        &user.uid,
        Some(gid),
        audit_action,
        &json!({
            "app_id": binding.app_id,
            "version": binding.version,
            "sha256": binding.sha256,
            "status": binding.status,
        }),
    );

    state.broadcast_group_apps_changed(GroupAppsChange {
        group_id: &binding.group_id,
        app_id: &binding.app_id,
        version: &binding.version,
        op: "submit",
        status: &binding.status,
        sha256: &binding.sha256,
        actor_uid: &user.uid,
        updated_at: binding.updated_at,
    });

    HttpResponse::json(
        200,
        &json!({
            "ok": true,
            "binding": binding_to_json(&binding),
        }),
    )
}

#[derive(Debug, Deserialize)]
struct ReviewGroupAppRequest {
    #[serde(alias = "appId")]
    app_id: String,
    version: String,
    #[serde(alias = "expectedSha256")]
    expected_sha256: String,
    approve: bool,
    #[serde(default, alias = "rejectReason")]
    reject_reason: Option<String>,
}

fn handle_group_review_app(
    req: &HttpRequest,
    gid: &str,
    user: &HubUser,
    state: &HubState,
) -> HttpResponse {
    if let Err(err) = validate_safe_identifier(gid, "group_id") {
        return HttpResponse::error(400, "invalid_group_id", &err.to_string());
    }
    let group = match state.db.get_group(gid) {
        Ok(g) => g,
        Err(err) => return HttpResponse::from_db_error(err),
    };
    if !is_group_admin(user, group.as_ref(), state.config.auth_mode) {
        let _ = state.db.record_audit_log(
            &user.uid,
            Some(gid),
            "group.app.review_denied",
            &json!({ "reason": "not_group_admin" }),
        );
        return HttpResponse::error(
            403,
            "forbidden",
            "Only verified group admins can approve or reject Mini Apps",
        );
    }

    let payload: ReviewGroupAppRequest = match serde_json::from_slice(&req.body) {
        Ok(p) => p,
        Err(err) => {
            return HttpResponse::error(400, "invalid_json", &format!("Invalid review JSON: {err}"));
        }
    };
    if let Err(err) = validate_app_id(&payload.app_id) {
        return HttpResponse::error(400, "invalid_app_id", &err.to_string());
    }
    if let Err(err) = validate_version(&payload.version) {
        return HttpResponse::error(400, "invalid_version", &err.to_string());
    }

    let binding = match state.db.review_group_binding(
        gid,
        &payload.app_id,
        &payload.version,
        &payload.expected_sha256,
        payload.approve,
        &user.uid,
        payload.reject_reason.as_deref(),
    ) {
        Ok(b) => b,
        Err(err) => {
            let _ = state.db.record_audit_log(
                &user.uid,
                Some(gid),
                "group.app.review_failed",
                &json!({
                    "app_id": payload.app_id,
                    "version": payload.version,
                    "expected_sha256": payload.expected_sha256,
                    "approve": payload.approve,
                    "error": err.to_string(),
                }),
            );
            return HttpResponse::from_db_error(err);
        }
    };

    let action = if payload.approve {
        "group.app.approved"
    } else {
        "group.app.rejected"
    };
    let _ = state.db.record_audit_log(
        &user.uid,
        Some(gid),
        action,
        &json!({
            "app_id": binding.app_id,
            "version": binding.version,
            "sha256": binding.sha256,
            "status": binding.status,
            "reject_reason": binding.reject_reason,
        }),
    );

    let ws_op = if payload.approve { "approved" } else { "rejected" };
    state.broadcast_group_apps_changed(GroupAppsChange {
        group_id: &binding.group_id,
        app_id: &binding.app_id,
        version: &binding.version,
        op: ws_op,
        status: &binding.status,
        sha256: &binding.sha256,
        actor_uid: &user.uid,
        updated_at: binding.updated_at,
    });

    HttpResponse::json(
        200,
        &json!({
            "ok": true,
            "binding": binding_to_json(&binding),
        }),
    )
}

fn handle_group_delete_app(
    gid: &str,
    app_id: &str,
    query: &HashMap<String, String>,
    user: &HubUser,
    state: &HubState,
) -> HttpResponse {
    if let Err(err) = validate_safe_identifier(gid, "group_id") {
        return HttpResponse::error(400, "invalid_group_id", &err.to_string());
    }
    if let Err(err) = validate_app_id(app_id) {
        return HttpResponse::error(400, "invalid_app_id", &err.to_string());
    }
    let version_filter = query
        .get("version")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(v) = version_filter {
        if let Err(err) = validate_version(v) {
            return HttpResponse::error(400, "invalid_version", &err.to_string());
        }
    }

    let group = match state.db.get_group(gid) {
        Ok(g) => g,
        Err(err) => return HttpResponse::from_db_error(err),
    };
    if !is_group_admin(user, group.as_ref(), state.config.auth_mode) {
        let _ = state.db.record_audit_log(
            &user.uid,
            Some(gid),
            "group.app.delete_denied",
            &json!({ "app_id": app_id, "version": version_filter }),
        );
        return HttpResponse::error(
            403,
            "forbidden",
            "Only verified group admins can remove group Mini Apps",
        );
    }

    let removed = match state.db.delete_group_bindings(gid, app_id, version_filter) {
        Ok(list) => list,
        Err(err) => return HttpResponse::from_db_error(err),
    };
    if removed.is_empty() {
        return HttpResponse::error(404, "not_found", "Group app binding not found");
    }

    let ts = now_ms();
    for b in &removed {
        remove_stored_package_if_contained(&state.packages_dir, &PathBuf::from(&b.package_path));
        state.broadcast_group_apps_changed(GroupAppsChange {
            group_id: gid,
            app_id: &b.app_id,
            version: &b.version,
            op: "delete",
            status: "deleted",
            sha256: &b.sha256,
            actor_uid: &user.uid,
            updated_at: ts,
        });
    }

    let _ = state.db.record_audit_log(
        &user.uid,
        Some(gid),
        "group.app.deleted",
        &json!({
            "app_id": app_id,
            "versions": removed.iter().map(|b| &b.version).collect::<Vec<_>>(),
        }),
    );

    HttpResponse::json(
        200,
        &json!({
            "ok": true,
            "removed": removed.len(),
        }),
    )
}

fn handle_group_download_app(
    gid: &str,
    app_id: &str,
    version: &str,
    user: &HubUser,
    state: &HubState,
) -> HttpResponse {
    let group = match require_group_membership(state, user, gid, "group.apps.download") {
        Ok(g) => g,
        Err(resp) => return resp,
    };
    if let Err(err) = validate_app_id(app_id) {
        return HttpResponse::error(400, "invalid_app_id", &err.to_string());
    }
    if let Err(err) = validate_version(version) {
        return HttpResponse::error(400, "invalid_version", &err.to_string());
    }

    let binding = match state.db.get_group_binding(gid, app_id, version) {
        Ok(Some(b)) => b,
        Ok(None) => return HttpResponse::error(404, "not_found", "Group package not found"),
        Err(err) => return HttpResponse::from_db_error(err),
    };

    if binding.status != BINDING_STATUS_APPROVED {
        let allowed = is_group_admin(user, group.as_ref(), state.config.auth_mode)
            || binding.submitted_by == user.uid;
        if !allowed {
            return HttpResponse::error(
                403,
                "forbidden",
                "Unapproved group packages can only be downloaded by group admins or the submitter",
            );
        }
    }

    let disk_path = PathBuf::from(&binding.package_path);
    match read_verified_package(
        &state.packages_dir,
        &disk_path,
        &binding.sha256,
        state.config.max_package_bytes,
    ) {
        Ok(bytes) => HttpResponse::binary(200, bytes)
            .with_header("X-Teza-Sha256", binding.sha256.clone())
            .with_header("ETag", format!("\"{}\"", binding.sha256)),
        Err(_) => HttpResponse::error(
            500,
            "package_integrity_error",
            "Stored group package failed SHA-256 integrity verification",
        ),
    }
}

// ============================================================================
// GroupDB Realtime API Handlers
// ============================================================================

fn group_db_record_to_json(rec: &GroupDbRecord) -> Value {
    let payload_val: Value =
        serde_json::from_str(&rec.payload_json).unwrap_or(Value::Null);
    json!({
        "group_id": rec.group_id,
        "app_id": rec.app_id,
        "collection": rec.collection,
        "record_id": rec.record_id,
        "payload": payload_val,
        "is_encrypted": rec.is_encrypted,
        "actor_uid": rec.actor_uid,
        "actor_name": rec.actor_name,
        "updated_at": rec.updated_at,
        "deleted": rec.deleted,
    })
}

fn validate_group_db_payload(
    body: &[u8],
    e2ee_required: bool,
) -> std::result::Result<(String, bool), HttpResponse> {
    let value: Value = serde_json::from_slice(body)
        .map_err(|e| HttpResponse::error(400, "invalid_json", &format!("Invalid JSON: {e}")))?;

    let is_e2ee = value
        .as_object()
        .and_then(|obj| obj.get("e2ee"))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    if is_e2ee {
        let obj = value.as_object().ok_or_else(|| {
            HttpResponse::error(400, "invalid_e2ee_envelope", "E2EE envelope must be an object")
        })?;
        let alg = obj
            .get("alg")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let nonce = obj
            .get("nonce")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let ciphertext = obj
            .get("ciphertext")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if alg.is_empty() || alg.len() > 64 {
            return Err(HttpResponse::error(
                400,
                "invalid_e2ee_envelope",
                "E2EE envelope requires non-empty string field 'alg' (<= 64 chars)",
            ));
        }
        if nonce.is_empty() || nonce.len() > 256 {
            return Err(HttpResponse::error(
                400,
                "invalid_e2ee_envelope",
                "E2EE envelope requires non-empty string field 'nonce' (<= 256 chars)",
            ));
        }
        if ciphertext.is_empty() {
            return Err(HttpResponse::error(
                400,
                "invalid_e2ee_envelope",
                "E2EE envelope requires non-empty string field 'ciphertext'",
            ));
        }
        let canonical = serde_json::to_string(&value)
            .map_err(|_| HttpResponse::error(500, "serialize_error", "Failed to serialize payload"))?;
        return Ok((canonical, true));
    }

    if e2ee_required {
        return Err(HttpResponse::error(
            400,
            "e2ee_required",
            "This hub enforces E2EE envelopes ({ e2ee: true, alg, nonce, ciphertext }) for GroupDB writes",
        ));
    }

    let canonical = serde_json::to_string(&value)
        .map_err(|_| HttpResponse::error(500, "serialize_error", "Failed to serialize payload"))?;
    Ok((canonical, false))
}

fn handle_group_db_list(
    gid: &str,
    app_id: &str,
    collection: &str,
    query: &HashMap<String, String>,
    user: &HubUser,
    state: &HubState,
) -> HttpResponse {
    if let Err(resp) = require_group_membership(state, user, gid, "group.db.list") {
        return resp;
    }
    if let Err(err) = validate_app_id(app_id) {
        return HttpResponse::error(400, "invalid_app_id", &err.to_string());
    }
    if let Err(err) = validate_safe_identifier(collection, "collection") {
        return HttpResponse::error(400, "invalid_collection", &err.to_string());
    }

    let since_ms = query.get("since").and_then(|s| s.parse::<i64>().ok());
    let include_deleted = query
        .get("include_deleted")
        .map(|s| matches!(s.as_str(), "1" | "true" | "yes"))
        .unwrap_or(false);
    let limit = query
        .get("limit")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(500);
    let after_updated_at = match query
        .get("after_updated_at")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => match raw.parse::<i64>() {
            Ok(ts) => Some(ts),
            Err(_) => {
                return HttpResponse::error(
                    400,
                    "invalid_cursor",
                    "after_updated_at must be a valid integer timestamp",
                );
            }
        },
        None => None,
    };
    let after_record_id = match query
        .get("after_record_id")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            if let Err(err) = validate_safe_identifier(raw, "after_record_id") {
                return HttpResponse::error(400, "invalid_cursor", &err.to_string());
            }
            Some(raw.to_string())
        }
        None => None,
    };
    if after_record_id.is_some() && after_updated_at.is_none() {
        return HttpResponse::error(
            400,
            "invalid_cursor",
            "after_record_id requires after_updated_at",
        );
    }

    let records = match state.db.list_group_db_records(
        gid,
        app_id,
        collection,
        since_ms,
        include_deleted,
        limit,
        after_updated_at,
        after_record_id.as_deref(),
    ) {
        Ok(list) => list,
        Err(err) => return HttpResponse::from_db_error(err),
    };
    let items: Vec<Value> = records.iter().map(group_db_record_to_json).collect();
    HttpResponse::json(
        200,
        &json!({
            "ok": true,
            "group_id": gid,
            "app_id": app_id,
            "collection": collection,
            "records": items,
        }),
    )
}

fn handle_group_db_get(
    gid: &str,
    app_id: &str,
    collection: &str,
    record_id: &str,
    query: &HashMap<String, String>,
    user: &HubUser,
    state: &HubState,
) -> HttpResponse {
    if let Err(resp) = require_group_membership(state, user, gid, "group.db.get") {
        return resp;
    }
    if let Err(err) = validate_app_id(app_id) {
        return HttpResponse::error(400, "invalid_app_id", &err.to_string());
    }
    if let Err(err) = validate_safe_identifier(collection, "collection") {
        return HttpResponse::error(400, "invalid_collection", &err.to_string());
    }
    if let Err(err) = validate_safe_identifier(record_id, "record_id") {
        return HttpResponse::error(400, "invalid_record_id", &err.to_string());
    }
    let include_deleted = query
        .get("include_deleted")
        .map(|s| matches!(s.as_str(), "1" | "true" | "yes"))
        .unwrap_or(false);
    match state
        .db
        .get_group_db_record(gid, app_id, collection, record_id, include_deleted)
    {
        Ok(Some(rec)) => HttpResponse::json(
            200,
            &json!({
                "ok": true,
                "record": group_db_record_to_json(&rec),
            }),
        ),
        Ok(None) => HttpResponse::error(404, "not_found", "Record not found"),
        Err(err) => HttpResponse::from_db_error(err),
    }
}

fn handle_group_db_put(
    req: &HttpRequest,
    gid: &str,
    app_id: &str,
    collection: &str,
    record_id: &str,
    user: &HubUser,
    state: &HubState,
) -> HttpResponse {
    if let Err(resp) = require_group_membership(state, user, gid, "group.db.put") {
        return resp;
    }
    if let Err(err) = validate_app_id(app_id) {
        return HttpResponse::error(400, "invalid_app_id", &err.to_string());
    }
    if let Err(err) = validate_safe_identifier(collection, "collection") {
        return HttpResponse::error(400, "invalid_collection", &err.to_string());
    }
    if let Err(err) = validate_safe_identifier(record_id, "record_id") {
        return HttpResponse::error(400, "invalid_record_id", &err.to_string());
    }

    let (payload_json, is_encrypted) =
        match validate_group_db_payload(&req.body, state.config.e2ee_required) {
            Ok(pair) => pair,
            Err(resp) => return resp,
        };

    let rec = match state.db.upsert_group_db_record(UpsertGroupDbInput {
        group_id: gid.to_string(),
        app_id: app_id.to_string(),
        collection: collection.to_string(),
        record_id: record_id.to_string(),
        payload_json,
        is_encrypted,
        actor_uid: user.uid.clone(),
        actor_name: user.display_name.clone(),
    }) {
        Ok(r) => r,
        Err(err) => return HttpResponse::from_db_error(err),
    };

    state.broadcast_group_db_changed(&rec, "put");

    HttpResponse::json(
        200,
        &json!({
            "ok": true,
            "record": group_db_record_to_json(&rec),
        }),
    )
}

fn handle_group_db_delete(
    gid: &str,
    app_id: &str,
    collection: &str,
    record_id: &str,
    user: &HubUser,
    state: &HubState,
) -> HttpResponse {
    if let Err(resp) = require_group_membership(state, user, gid, "group.db.delete") {
        return resp;
    }
    if let Err(err) = validate_app_id(app_id) {
        return HttpResponse::error(400, "invalid_app_id", &err.to_string());
    }
    if let Err(err) = validate_safe_identifier(collection, "collection") {
        return HttpResponse::error(400, "invalid_collection", &err.to_string());
    }
    if let Err(err) = validate_safe_identifier(record_id, "record_id") {
        return HttpResponse::error(400, "invalid_record_id", &err.to_string());
    }

    match state.db.delete_group_db_record(
        gid,
        app_id,
        collection,
        record_id,
        &user.uid,
        &user.display_name,
    ) {
        Ok(Some(rec)) => {
            state.broadcast_group_db_changed(&rec, "delete");
            HttpResponse::json(
                200,
                &json!({
                    "ok": true,
                    "deleted": true,
                    "record_id": rec.record_id,
                    "updated_at": rec.updated_at,
                }),
            )
        }
        Ok(None) => HttpResponse::error(404, "not_found", "Record not found"),
        Err(err) => HttpResponse::from_db_error(err),
    }
}

// ============================================================================
// WebSocket Upgrade (PrefixedStream + tokio-tungstenite)
// ============================================================================

struct PrefixedStream {
    prefix: Vec<u8>,
    pos: usize,
    inner: TcpStream,
}

impl PrefixedStream {
    fn new(prefix: Vec<u8>, inner: TcpStream) -> Self {
        Self {
            prefix,
            pos: 0,
            inner,
        }
    }
}

impl AsyncRead for PrefixedStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        if self.pos < self.prefix.len() {
            let remaining = &self.prefix[self.pos..];
            let to_copy = remaining.len().min(buf.remaining());
            buf.put_slice(&remaining[..to_copy]);
            self.pos += to_copy;
            if self.pos >= self.prefix.len() {
                self.prefix = Vec::new();
                self.pos = 0;
            }
            return Poll::Ready(Ok(()));
        }
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl AsyncWrite for PrefixedStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

#[derive(Debug, Deserialize)]
struct WsClientCommand {
    op: String,
    #[serde(default)]
    groups: Vec<String>,
    #[serde(default, alias = "groupId")]
    group_id: Option<String>,
}

fn is_user_authorized_for_group_ws(state: &HubState, user: &HubUser, gid: &str) -> bool {
    let Ok(group) = state.db.get_group(gid) else {
        return false;
    };
    is_group_member(&state.db, user, group.as_ref(), gid, state.config.auth_mode).unwrap_or(false)
}

async fn handle_websocket_connection(
    stream: TcpStream,
    raw_prefix: Vec<u8>,
    query_raw: &str,
    user: HubUser,
    state: Arc<HubState>,
) {
    let query = parse_query_params(query_raw);
    let mut subscribed: HashSet<String> = HashSet::new();
    let mut denied_initial: Vec<String> = Vec::new();

    let mut initial_candidates: Vec<String> = Vec::new();
    if let Some(gid) = query.get("group_id") {
        let trimmed = gid.trim();
        if !trimmed.is_empty() {
            initial_candidates.push(trimmed.to_string());
        }
    }
    if let Some(groups_csv) = query.get("groups") {
        for raw in groups_csv.split(',') {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                initial_candidates.push(trimmed.to_string());
            }
        }
    }

    for candidate in initial_candidates {
        if subscribed.len() >= WS_MAX_SUBSCRIBED_GROUPS {
            break;
        }
        if validate_safe_identifier(&candidate, "group_id").is_err() {
            denied_initial.push(candidate);
            continue;
        }
        if is_user_authorized_for_group_ws(&state, &user, &candidate) {
            subscribed.insert(candidate);
        } else {
            let _ = state.db.record_audit_log(
                &user.uid,
                Some(&candidate),
                "ws.subscribe.denied",
                &json!({ "phase": "connect" }),
            );
            if !denied_initial.contains(&candidate) {
                denied_initial.push(candidate);
            }
        }
    }

    let ws_cfg = WebSocketConfig {
        max_message_size: Some(WS_MAX_INCOMING_BYTES),
        max_frame_size: Some(WS_MAX_INCOMING_BYTES),
        max_write_buffer_size: 1024 * 1024,
        ..Default::default()
    };

    let prefixed = PrefixedStream::new(raw_prefix, stream);
    let Some(mut ws) = tokio::time::timeout(
        HEADER_READ_TIMEOUT,
        tokio_tungstenite::accept_async_with_config(prefixed, Some(ws_cfg)),
    )
    .await
    .ok()
    .and_then(std::result::Result::ok) else {
        return;
    };

    let mut events_rx = state.events_tx.subscribe();
    let mut shutdown_rx = state.shutdown_rx.clone();
    let mut heartbeat = tokio::time::interval(WS_HEARTBEAT_INTERVAL);
    heartbeat.tick().await; // consume initial immediate tick

    let mut initial_groups: Vec<String> = subscribed.iter().cloned().collect();
    initial_groups.sort();
    denied_initial.sort();
    let welcome = json!({
        "event": "connected",
        "uid": user.uid,
        "groups": initial_groups,
        "denied_groups": denied_initial,
        "ts": now_ms(),
    });
    if ws.send(Message::Text(welcome.to_string())).await.is_err() {
        return;
    }

    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    let _ = ws.send(Message::Close(None)).await;
                    break;
                }
            }
            _ = heartbeat.tick() => {
                if ws.send(Message::Ping(Vec::new())).await.is_err() {
                    break;
                }
            }
            recv_ev = events_rx.recv() => {
                match recv_ev {
                    Ok(ev) => {
                        if subscribed.contains(&ev.group_id) {
                            // Re-verify live membership before forwarding so revoked members stop receiving events immediately.
                            if !is_user_authorized_for_group_ws(&state, &user, &ev.group_id) {
                                subscribed.remove(&ev.group_id);
                                let revoke_notice = json!({
                                    "event": "unsubscribed",
                                    "reason": "membership_revoked",
                                    "group_id": ev.group_id,
                                    "ts": now_ms(),
                                });
                                if ws.send(Message::Text(revoke_notice.to_string())).await.is_err() {
                                    break;
                                }
                                continue;
                            }
                            if ws.send(Message::Text(ev.payload_json)).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        let notice = json!({
                            "event": "resync_required",
                            "skipped": skipped,
                            "ts": now_ms(),
                        });
                        if ws.send(Message::Text(notice.to_string())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = ws.next() => {
                match incoming {
                    Some(Ok(Message::Text(txt))) => {
                        match serde_json::from_str::<WsClientCommand>(&txt) {
                            Ok(cmd) => {
                                let reply = handle_ws_command(cmd, &user, &state, &mut subscribed);
                                if ws.send(Message::Text(reply.to_string())).await.is_err() {
                                    break;
                                }
                            }
                            Err(_) => {
                                let err_msg = json!({
                                    "event": "error",
                                    "error": "invalid_command",
                                    "message": "Expected JSON command { op: 'subscribe' | 'unsubscribe' | 'ping' }",
                                });
                                if ws.send(Message::Text(err_msg.to_string())).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if ws.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) => {}
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(Message::Binary(_))) | Some(Ok(Message::Frame(_))) => {}
                }
            }
        }
    }
}

fn handle_ws_command(
    cmd: WsClientCommand,
    user: &HubUser,
    state: &HubState,
    subscribed: &mut HashSet<String>,
) -> Value {
    let mut targets: Vec<String> = cmd.groups;
    if let Some(single) = cmd.group_id {
        targets.push(single);
    }

    match cmd.op.as_str() {
        "subscribe" => {
            let mut denied: Vec<String> = Vec::new();
            for raw in targets {
                if subscribed.len() >= WS_MAX_SUBSCRIBED_GROUPS {
                    break;
                }
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if validate_safe_identifier(trimmed, "group_id").is_err() {
                    denied.push(trimmed.to_string());
                    continue;
                }
                if is_user_authorized_for_group_ws(state, user, trimmed) {
                    subscribed.insert(trimmed.to_string());
                } else {
                    let _ = state.db.record_audit_log(
                        &user.uid,
                        Some(trimmed),
                        "ws.subscribe.denied",
                        &json!({ "phase": "command" }),
                    );
                    if !denied.contains(&trimmed.to_string()) {
                        denied.push(trimmed.to_string());
                    }
                }
            }
            let mut list: Vec<String> = subscribed.iter().cloned().collect();
            list.sort();
            denied.sort();
            if denied.is_empty() {
                json!({ "event": "subscribed", "groups": list, "denied_groups": [] })
            } else {
                json!({
                    "event": "subscribed",
                    "error": "forbidden",
                    "groups": list,
                    "denied_groups": denied,
                })
            }
        }
        "unsubscribe" => {
            for raw in targets {
                subscribed.remove(raw.trim());
            }
            let mut list: Vec<String> = subscribed.iter().cloned().collect();
            list.sort();
            json!({ "event": "unsubscribed", "groups": list })
        }
        "ping" => json!({ "event": "pong", "ts": now_ms() }),
        other => json!({
            "event": "error",
            "error": "unknown_op",
            "message": format!("Unsupported WebSocket op '{other}'"),
        }),
    }
}
