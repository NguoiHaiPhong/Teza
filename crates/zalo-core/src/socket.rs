//! Real-time `zpw_ws` WebSocket client with AES-GCM + zlib/gzip frame decryption.

use std::collections::HashMap;
use std::io::Read;
use std::sync::Arc;
use std::time::Duration;

use aes::{Aes128, Aes256};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::AesGcm;
use anyhow::{anyhow, bail, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use futures_util::{SinkExt, StreamExt};
use generic_array::typenum::U16;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, COOKIE, ORIGIN, USER_AGENT};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, WebSocketStream};

use crate::session::{truncate, Session};

pub const CMD_AUTHEN: u16 = 1;
pub const CMD_PING: u16 = 2;
pub const SUB_KEEP_CONNECTION: u8 = 1;

pub const CMD_PUSH_MSG_1_1: u16 = 501;
pub const CMD_DELIVERED_1_1: u16 = 502;
pub const CMD_SEEN_1_1: u16 = 503;
pub const CMD_CLEAR_UNREAD_1_1: u16 = 504;
pub const CMD_PULL_MSG_1_1: u16 = 510;
pub const CMD_PULL_MSG_GROUP: u16 = 511;
pub const CMD_PULL_MSG_E2EE_1_1: u16 = 512;
pub const CMD_PULL_MSG_513: u16 = 513;
pub const CMD_PULL_MSG_514: u16 = 514;
pub const CMD_PULL_MSG_515: u16 = 515;
pub const CMD_PULL_MSG_E2EE_GROUP: u16 = 516;
pub const CMD_PULL_MSG_517: u16 = 517;
pub const CMD_PULL_MSG_518: u16 = 518;
pub const CMD_PULL_ACK_GROUP: u16 = 519;
pub const CMD_PUSH_MSG_GROUP: u16 = 521;
pub const CMD_DELIVERED_GROUP: u16 = 522;
pub const CMD_SEEN_GROUP: u16 = 523;
pub const CMD_CLEAR_UNREAD_GROUP: u16 = 524;
pub const CMD_HAS_MSG: u16 = 533;
pub const CMD_PUSH_MISS_MSG: u16 = 534;
pub const CMD_PUSH_MSG_E2EE_1_1: u16 = 551;
pub const CMD_PUSH_MSG_E2EE_GROUP: u16 = 552;
pub const CMD_E2EE_DELIVER_SEEN_1_1: u16 = 553;
pub const CMD_E2EE_DELIVER_SEEN_GROUP: u16 = 554;
pub const CMD_GET_MSG: u16 = 570;
pub const CMD_SYNC2_REQUEST: u16 = 590;
pub const CMD_SYNC2_ACK_DELETE: u16 = 591;
pub const CMD_SYNC2_WAKE_UP: u16 = 592;

pub const CMD_CTRL_PUSH_CTRL: u16 = 601;
pub const CMD_CTRL_ACTION: u16 = 602;
pub const CMD_CTRL_PULL_CTRL: u16 = 603;
pub const CMD_CTRL_PULL_VOIP: u16 = 604;
pub const CMD_CTRL_PULL_610: u16 = 610;
pub const CMD_REACTION_PULL_GROUP: u16 = 611;
pub const CMD_REACTION_PUSH: u16 = 612;
pub const CMD_CTRL_PUSH_CLEAR_REACT: u16 = 613;
pub const CMD_MAX_CONNECTION: u16 = 3000;

const PING_SECS: u64 = 15;
const WS_LIVENESS_TICK_SECS: u64 = 5;
/// Allow up to 15s for server pong/activity so parallel Sync V2 HTTPS downloads and SQLite
/// commits do not trigger false-positive zombie disconnects while keeping stale detection snappy.
const WS_PONG_TIMEOUT_SECS: u64 = 15;
const WS_WALL_CLOCK_SLEEP_JUMP_MS: i64 = 45_000;
const WS_WRITE_TIMEOUT_SECS: u64 = 10;
const WS_HANDSHAKE_TIMEOUT_SECS: u64 = 15;
const WS_AUTH_TIMEOUT_SECS: u64 = 20;
const WS_IDLE_READ_TIMEOUT_SECS: u64 = 55;
const MAX_WS_INFLATE_BYTES: usize = 16 * 1024 * 1024;
const MAX_WS_PULL_PAGES_PER_QUEUE: usize = 100;
const MAX_GET_MSG_BATCH: usize = 20;
const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ZaloPC/26.11.12 Chrome/122.0.0.0 Electron/29.0.0 Safari/537.36";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WsStatus {
    Connecting,
    Connected,
    Reconnecting,
}

#[derive(Debug, Clone)]
pub struct WsEvent {
    pub cmd: u16,
    pub sub_cmd: u8,
    pub version: u8,
    pub payload: Value,
}

fn unwrap_json_str(v: &Value) -> std::borrow::Cow<'_, Value> {
    if let Value::String(s) = v {
        let trimmed = s.trim();
        if (trimmed.starts_with('{') && trimmed.ends_with('}'))
            || (trimmed.starts_with('[') && trimmed.ends_with(']'))
        {
            if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                return std::borrow::Cow::Owned(parsed);
            }
        }
    }
    std::borrow::Cow::Borrowed(v)
}

fn value_has_non_empty_chat_bucket(node: &Value, depth: u8) -> bool {
    const CHAT_MESSAGE_BUCKETS: &[&str] = &[
        "msgs",
        "groupMsgs",
        "pageMsgs",
        "strangerMsgs",
        "strangers",
        "otherMsgs",
        "lastMsgs",
    ];
    let unwrapped = unwrap_json_str(node);
    let Some(obj) = unwrapped.as_object() else {
        return false;
    };
    for key in CHAT_MESSAGE_BUCKETS {
        if let Some(raw) = obj.get(*key) {
            let bucket = unwrap_json_str(raw);
            if bucket.as_array().is_some_and(|arr| !arr.is_empty()) {
                return true;
            }
        }
    }
    if depth > 0 {
        if let Some(inner) = obj.get("data") {
            if value_has_non_empty_chat_bucket(inner, depth - 1) {
                return true;
            }
        }
    }
    false
}

impl WsEvent {
    pub fn is_chat_ish(&self) -> bool {
        matches!(
            self.cmd,
            CMD_PUSH_MSG_1_1
                | CMD_PUSH_MSG_GROUP
                | CMD_PULL_MSG_1_1
                | CMD_PULL_MSG_GROUP
                | CMD_PULL_MSG_E2EE_1_1
                | CMD_PULL_MSG_513
                | CMD_PULL_MSG_514
                | CMD_PULL_MSG_515
                | CMD_PULL_MSG_E2EE_GROUP
                | CMD_PULL_MSG_517
                | CMD_PULL_MSG_518
                | CMD_PUSH_MISS_MSG
                | CMD_PUSH_MSG_E2EE_1_1
                | CMD_PUSH_MSG_E2EE_GROUP
                | CMD_GET_MSG
        )
    }

    pub fn has_chat_message_payload(&self) -> bool {
        value_has_non_empty_chat_bucket(&self.payload, 3)
    }

    pub fn is_control_ish(&self) -> bool {
        matches!(
            self.cmd,
            CMD_CTRL_PUSH_CTRL
                | CMD_CTRL_ACTION
                | CMD_CTRL_PULL_CTRL
                | CMD_CTRL_PULL_VOIP
                | CMD_CTRL_PULL_610
                | CMD_REACTION_PULL_GROUP
                | CMD_REACTION_PUSH
                | CMD_CTRL_PUSH_CLEAR_REACT
        )
    }

    pub fn is_voip_ish(&self) -> bool {
        self.is_control_ish()
    }

    pub fn is_receipt_ish(&self) -> bool {
        matches!(
            self.cmd,
            CMD_DELIVERED_1_1
                | CMD_SEEN_1_1
                | CMD_CLEAR_UNREAD_1_1
                | CMD_PULL_ACK_GROUP
                | CMD_DELIVERED_GROUP
                | CMD_SEEN_GROUP
                | CMD_CLEAR_UNREAD_GROUP
                | CMD_E2EE_DELIVER_SEEN_1_1
                | CMD_E2EE_DELIVER_SEEN_GROUP
        )
    }
}

/// Persistent WebSocket offline-queue pull cursor (`lastActionId` + up to 10 `preIds`),
/// matching Zalo PC 26.11.12 `queueIds.getLastActionIdsForSocket`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WsQueueCursor {
    pub last_id: Value,
    #[serde(default)]
    pub pre_ids: Vec<Value>,
}

const MAX_WS_QUEUE_PRE_IDS: usize = 10;

#[derive(Debug, Clone)]
pub enum WsSignal {
    Status(WsStatus),
    Event(WsEvent),
    QueueCursor {
        queue_key: String,
        cursor: WsQueueCursor,
    },
    QueueOverflow,
    ResetQueueCursors,
    Expired { code: i64, message: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum WsRunOutcome {
    Disconnected,
    Expired { code: i64, message: String },
    Kicked { code: u16, reason: String },
    UntrustedHost,
}

/// Encode `u8 version | u16 LE cmd | u8 subCmd | JSON body`.
pub fn encode_frame(cmd: u16, sub_cmd: u8, version: u8, body: Option<&Value>) -> Vec<u8> {
    let mut out = Vec::with_capacity(64);
    out.push(version);
    out.extend_from_slice(&cmd.to_le_bytes());
    out.push(sub_cmd);
    if let Some(v) = body {
        out.extend_from_slice(v.to_string().as_bytes());
    }
    out
}

/// Decode `u8 version | u16 LE cmd | u8 subCmd | JSON body`.
pub fn decode_frame(buf: &[u8]) -> Option<(u8, u16, u8, Value)> {
    if buf.len() < 4 {
        return None;
    }
    let version = buf[0];
    let cmd = u16::from_le_bytes([buf[1], buf[2]]);
    let sub_cmd = buf[3];
    let body = &buf[4..];
    let val = if body.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(body).ok()?
    };
    Some((version, cmd, sub_cmd, val))
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

type DecompressFn = fn(&[u8]) -> Box<dyn Read + '_>;

enum BoundedReadError {
    LimitExceeded,
    Io(std::io::Error),
}

fn read_bounded<R: Read>(reader: R, max_bytes: usize) -> std::result::Result<Vec<u8>, BoundedReadError> {
    let mut out = Vec::new();
    let limit = (max_bytes as u64).saturating_add(1);
    reader
        .take(limit)
        .read_to_end(&mut out)
        .map_err(BoundedReadError::Io)?;
    if out.len() > max_bytes {
        return Err(BoundedReadError::LimitExceeded);
    }
    Ok(out)
}

fn inflate_with_limit(buf: &[u8], max_bytes: usize) -> Result<Vec<u8>> {
    let attempts: [DecompressFn; 2] = [
        |b| Box::new(flate2::read::GzDecoder::new(b)),
        |b| Box::new(flate2::read::ZlibDecoder::new(b)),
    ];
    let order: [usize; 2] = if buf.starts_with(&[0x1f, 0x8b]) {
        [0, 1]
    } else {
        [1, 0]
    };
    let mut last_err = None;
    for idx in order {
        match read_bounded(attempts[idx](buf), max_bytes) {
            Ok(out) if !out.is_empty() => return Ok(out),
            Ok(_) => last_err = Some(anyhow!("empty compressed stream")),
            Err(BoundedReadError::LimitExceeded) => {
                bail!("decompressed ws payload exceeds limit ({max_bytes} bytes)");
            }
            Err(BoundedReadError::Io(e)) => last_err = Some(anyhow!(e)),
        }
    }
    let out = match read_bounded(flate2::read::DeflateDecoder::new(buf), max_bytes) {
        Ok(out) => out,
        Err(BoundedReadError::LimitExceeded) => {
            bail!("decompressed ws payload exceeds limit ({max_bytes} bytes)");
        }
        Err(BoundedReadError::Io(e)) => return Err(anyhow!(e)),
    };
    if out.is_empty() {
        return Err(last_err.unwrap_or_else(|| anyhow!("empty inflate output")));
    }
    Ok(out)
}

fn inflate(buf: &[u8]) -> Result<Vec<u8>> {
    inflate_with_limit(buf, MAX_WS_INFLATE_BYTES)
}

/// AES-GCM with 16-byte nonce: `iv(16) | aad(16) | ciphertext||tag(16)`.
fn gcm_decrypt(key: &[u8], blob: &[u8]) -> Result<Vec<u8>> {
    if blob.len() < 48 {
        bail!("aes-gcm blob too short ({})", blob.len());
    }
    let nonce = aes_gcm::Nonce::<U16>::from_slice(&blob[..16]);
    let payload = Payload {
        msg: &blob[32..],
        aad: &blob[16..32],
    };
    let plain = match key.len() {
        32 => AesGcm::<Aes256, U16>::new_from_slice(key)
            .map_err(|e| anyhow!("aes key: {e}"))?
            .decrypt(nonce, payload)
            .map_err(|e| anyhow!("aes-gcm: {e}"))?,
        16 => AesGcm::<Aes128, U16>::new_from_slice(key)
            .map_err(|e| anyhow!("aes key: {e}"))?
            .decrypt(nonce, payload)
            .map_err(|e| anyhow!("aes-gcm: {e}"))?,
        n => bail!("unsupported AES key length {n}"),
    };
    Ok(plain)
}

pub fn decrypt_payload(cipher_key: Option<&[u8]>, encrypt: u8, data: &str) -> Result<Vec<u8>> {
    match encrypt {
        0 => Ok(data.as_bytes().to_vec()),
        1 => inflate(&B64.decode(data)?),
        2 => {
            let key = cipher_key.ok_or_else(|| anyhow!("missing ws cipher key"))?;
            let raw = B64.decode(percent_decode(data))?;
            inflate(&gcm_decrypt(key, &raw)?)
        }
        3 => {
            let key = cipher_key.ok_or_else(|| anyhow!("missing ws cipher key"))?;
            let raw = B64.decode(percent_decode(data))?;
            gcm_decrypt(key, &raw)
        }
        other => bail!("unsupported encrypt scheme {other}"),
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn build_ws_url(sess: &Session, endpoint_idx: usize) -> String {
    let endpoints = &sess.domains.ws;
    let base = if endpoints.is_empty() {
        "wss://ws1-msg.chat.zalo.me".to_string()
    } else {
        endpoints[endpoint_idx % endpoints.len()].clone()
    };
    let (host, query) = match base.split_once('?') {
        Some((h, q)) => (h, Some(q)),
        None => (base.as_str(), None),
    };
    let after_scheme = host.split_once("://").map(|(_, rest)| rest).unwrap_or(host);
    let has_path = after_scheme.contains('/');
    let mut url = format!("{host}{}", if has_path { "" } else { "/" });
    url.push('?');
    if let Some(q) = query {
        url.push_str(q);
        url.push('&');
    }
    url.push_str(&format!("{}&t={}", sess.common_params(), now_ms()));
    url
}

fn queues_from_auth(auth: &Value) -> Vec<(u16, u8)> {
    let mut out = Vec::new();
    for key in ["ctrl_qCmds", "qCmds"] {
        if let Some(arr) = auth.pointer(&format!("/data/{key}")).and_then(Value::as_array) {
            for q in arr {
                let cmd = q.get("cmd").and_then(Value::as_u64);
                let sub = q
                    .get("subCmd")
                    .or_else(|| q.get("sub_cmd"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                if let Some(c) = cmd {
                    let pair = (c as u16, sub as u8);
                    if !out.contains(&pair) {
                        out.push(pair);
                    }
                }
            }
        }
    }
    out
}

fn is_none_ids_queue(cmd: u16) -> bool {
    matches!(cmd, CMD_PULL_MSG_518 | CMD_PULL_ACK_GROUP)
}

fn is_offline_pull_cursor_cmd(cmd: u16) -> bool {
    matches!(
        cmd,
        CMD_PULL_MSG_1_1
            | CMD_PULL_MSG_GROUP
            | CMD_PULL_MSG_E2EE_1_1
            | CMD_PULL_MSG_513
            | CMD_PULL_MSG_514
            | CMD_PULL_MSG_515
            | CMD_PULL_MSG_E2EE_GROUP
            | CMD_PULL_MSG_517
            | CMD_CTRL_PULL_CTRL
            | CMD_CTRL_PULL_VOIP
            | CMD_CTRL_PULL_610
            | CMD_REACTION_PULL_GROUP
    )
}

fn parse_cursor_i64(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n
            .as_i64()
            .filter(|&i| i > 1)
            .or_else(|| n.as_u64().and_then(|u| i64::try_from(u).ok()).filter(|&i| i > 1)),
        Value::String(s) => s.trim().parse::<i64>().ok().filter(|&i| i > 1),
        _ => None,
    }
}

fn normalize_cursor_value(v: &Value) -> Value {
    match parse_cursor_i64(v) {
        Some(n) => Value::from(n),
        None => v.clone(),
    }
}

fn normalize_queue_status_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.contains('_') {
        trimmed.to_string()
    } else if trimmed.chars().all(|c| c.is_ascii_digit()) && !trimmed.is_empty() {
        format!("{trimmed}_0")
    } else {
        trimmed.to_string()
    }
}

fn queue_key_cmd(qkey: &str) -> Option<u16> {
    qkey.split('_').next()?.parse::<u16>().ok()
}

fn extract_reset_last_action_id(payload: &Value) -> Option<i64> {
    payload
        .pointer("/data/resetLastActionId")
        .or_else(|| payload.get("resetLastActionId"))
        .and_then(parse_cursor_i64)
}

fn is_truthy_flag(v: &Value) -> bool {
    match v {
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_i64().is_some_and(|i| i != 0),
        Value::String(s) => matches!(s.trim().to_ascii_lowercase().as_str(), "1" | "true"),
        _ => false,
    }
}

fn merge_cursor_monotonically(
    existing: Option<&WsQueueCursor>,
    incoming_last_id: &Value,
    incoming_ids: Option<&[Value]>,
) -> Option<WsQueueCursor> {
    if !is_valid_advancing_pull_cursor(incoming_last_id) {
        return None;
    }
    let norm_in = normalize_cursor_value(incoming_last_id);
    let in_num = parse_cursor_i64(&norm_in);

    let (next_last_id, regressed) = match existing {
        Some(prev) => {
            let prev_norm = normalize_cursor_value(&prev.last_id);
            match (parse_cursor_i64(&prev_norm), in_num) {
                (Some(old_n), Some(new_n)) => {
                    if new_n < old_n {
                        (prev_norm, true)
                    } else {
                        (Value::from(new_n), false)
                    }
                }
                _ => (norm_in, false),
            }
        }
        None => (norm_in, false),
    };

    let mut merged_ids: Vec<Value> = existing
        .map(|prev| {
            prev.pre_ids
                .iter()
                .map(normalize_cursor_value)
                .collect()
        })
        .unwrap_or_default();

    if let Some(ids) = incoming_ids {
        for raw_id in ids {
            if raw_id.is_null() {
                continue;
            }
            let norm_id = normalize_cursor_value(raw_id);
            if !merged_ids.contains(&norm_id) {
                merged_ids.push(norm_id);
            }
        }
    }
    if merged_ids.len() > MAX_WS_QUEUE_PRE_IDS {
        let drop_n = merged_ids.len() - MAX_WS_QUEUE_PRE_IDS;
        merged_ids.drain(0..drop_n);
    }

    let next = WsQueueCursor {
        last_id: next_last_id,
        pre_ids: merged_ids,
    };
    if regressed && existing.is_some_and(|p| p.pre_ids == next.pre_ids) {
        return None;
    }
    if existing == Some(&next) {
        None
    } else {
        Some(next)
    }
}

/// Update persistent per-queue cursors from BOTH offline pull responses (`510..517, 603, 604, 610, 611`)
/// AND live push frames (`501, 521, 502, 522, 504, 524, 534, 570, 601, 612, 613`), matching Zalo PC 26.11.12:
/// - `resetLastActionId` anchors THAT queue's `last_id` to `+resetLastActionId` (NEVER clears all queues back to 1!).
/// - Every `data.queueStatus[q]` entry advances `queue_cursors[q]` monotonically (`max(old, new)`) with rolling 10 `preIds`.
/// - Detects `queueStatus[q].evict == 1` queue overflow so the runtime can trigger HTTP catch-up.
fn update_queue_cursors_from_payload(
    cmd: u16,
    sub_cmd: u8,
    payload: &Value,
    queue_cursors: &mut HashMap<String, WsQueueCursor>,
) -> (Vec<(String, WsQueueCursor)>, bool) {
    let mut updates: Vec<(String, WsQueueCursor)> = Vec::new();
    let mut updated_keys: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut overflow = false;

    let self_qkey = format!("{cmd}_{sub_cmd}");

    // 1. Official Zalo PC `resetLastActionId`: anchor THIS queue at the server-assigned head ID.
    if is_offline_pull_cursor_cmd(cmd) && !is_none_ids_queue(cmd) {
        if let Some(reset_id) = extract_reset_last_action_id(payload) {
            let anchored = WsQueueCursor {
                last_id: Value::from(reset_id),
                pre_ids: Vec::new(),
            };
            if queue_cursors.get(&self_qkey) != Some(&anchored) {
                queue_cursors.insert(self_qkey.clone(), anchored.clone());
                updates.push((self_qkey.clone(), anchored));
            }
            updated_keys.insert(self_qkey.clone());
        }
    }

    // 2. Merge ALL entries in `data.queueStatus` (present on live pushes AND offline pulls).
    if let Some(qs) = payload.pointer("/data/queueStatus").and_then(Value::as_object) {
        for (raw_key, entry) in qs {
            if entry.get("evict").is_some_and(is_truthy_flag) {
                overflow = true;
            }
            let qkey = normalize_queue_status_key(raw_key);
            if qkey.is_empty() {
                continue;
            }
            if queue_key_cmd(&qkey).is_some_and(is_none_ids_queue) {
                continue;
            }
            let Some(lid) = entry.get("lastId").filter(|v| is_valid_advancing_pull_cursor(v)) else {
                continue;
            };
            let ids_slice = entry.get("ids").and_then(Value::as_array).map(Vec::as_slice);
            if let Some(next_cursor) =
                merge_cursor_monotonically(queue_cursors.get(&qkey), lid, ids_slice)
            {
                queue_cursors.insert(qkey.clone(), next_cursor.clone());
                if let Some(existing_pos) = updates.iter().position(|(k, _)| k == &qkey) {
                    updates[existing_pos].1 = next_cursor;
                } else {
                    updates.push((qkey.clone(), next_cursor));
                }
                updated_keys.insert(qkey);
            }
        }
    }

    // 3. Fallback top-level `lastActionId` / `lastId` / `lastMsgId` for offline pull responses.
    if is_offline_pull_cursor_cmd(cmd)
        && !is_none_ids_queue(cmd)
        && !updated_keys.contains(&self_qkey)
    {
        if let Some(lid) = ["/data/lastActionId", "/data/lastId", "/data/lastMsgId"]
            .into_iter()
            .filter_map(|ptr| payload.pointer(ptr))
            .find(|v| is_valid_advancing_pull_cursor(v))
        {
            if let Some(next_cursor) =
                merge_cursor_monotonically(queue_cursors.get(&self_qkey), lid, None)
            {
                queue_cursors.insert(self_qkey.clone(), next_cursor.clone());
                updates.push((self_qkey, next_cursor));
            }
        }
    }

    (updates, overflow)
}

fn pull_frame_with_cursor(
    cmd: u16,
    sub_cmd: u8,
    req_id: &str,
    cursor: Option<&WsQueueCursor>,
) -> Vec<u8> {
    let (last_id, pre_ids) = if !is_none_ids_queue(cmd) {
        match cursor.filter(|c| is_valid_advancing_pull_cursor(&c.last_id)) {
            Some(c) => {
                let capped: Vec<Value> = c
                    .pre_ids
                    .iter()
                    .take(MAX_WS_QUEUE_PRE_IDS)
                    .map(normalize_cursor_value)
                    .collect();
                (normalize_cursor_value(&c.last_id), Value::Array(capped))
            }
            None => (json!(1), json!([])),
        }
    } else {
        (json!(1), json!([]))
    };
    let data = json!({
        "first": true,
        "reqId": req_id,
        "lastId": last_id,
        "preIds": pre_ids,
    });
    encode_frame(cmd, sub_cmd, 1, Some(&data))
}

fn pull_next_frame(cmd: u16, sub_cmd: u8, req_id: &str, last_id: Value, pre_ids: Value) -> Vec<u8> {
    let data = json!({
        "first": false,
        "reqId": req_id,
        "lastId": last_id,
        "preIds": pre_ids,
    });
    encode_frame(cmd, sub_cmd, 1, Some(&data))
}

fn is_valid_advancing_pull_cursor(v: &Value) -> bool {
    match v {
        Value::Number(n) => n
            .as_i64()
            .is_some_and(|i| i > 1)
            || n.as_u64().is_some_and(|u| u > 1),
        Value::String(s) => {
            let t = s.trim();
            !t.is_empty() && !matches!(t, "0" | "1" | "-1")
        }
        _ => false,
    }
}

fn extract_pull_next_cursor(cmd: u16, sub_cmd: u8, payload: &Value) -> Option<(Value, Value)> {
    let qkey = format!("{cmd}_{sub_cmd}");
    let cmd_key = cmd.to_string();
    let qstatus_qkey_last = format!("/data/queueStatus/{qkey}/lastId");
    let qstatus_cmd_last = format!("/data/queueStatus/{cmd_key}/lastId");

    let mut last_id = [
        "/data/lastActionId",
        "/data/lastId",
        "/data/lastMsgId",
        qstatus_qkey_last.as_str(),
        qstatus_cmd_last.as_str(),
    ]
    .into_iter()
    .filter_map(|ptr| payload.pointer(ptr))
    .find(|v| is_valid_advancing_pull_cursor(v))
    .cloned();

    let mut fallback_ids: Option<Value> = None;
    if last_id.is_none() {
        if let Some(qs) = payload.pointer("/data/queueStatus").and_then(Value::as_object) {
            if let Some((first_lid, first_ids)) = qs.values().find_map(|entry| {
                let lid = entry.get("lastId").filter(|v| is_valid_advancing_pull_cursor(v))?;
                Some((lid, entry.get("ids")))
            }) {
                last_id = Some(first_lid.clone());
                fallback_ids = first_ids.cloned();
            }
        }
    }

    let last_id = last_id?;
    let pre_ids = payload
        .pointer(&format!("/data/queueStatus/{qkey}/ids"))
        .or_else(|| payload.pointer(&format!("/data/queueStatus/{cmd_key}/ids")))
        .cloned()
        .or(fallback_ids)
        .unwrap_or_else(|| json!([]));
    Some((last_id, pre_ids))
}

fn compute_backoff_after_run(
    current_backoff: u64,
    is_clean_disconnect: bool,
    reached_authed: bool,
) -> (u64, u64) {
    let sleep_secs = if is_clean_disconnect || reached_authed {
        2
    } else {
        current_backoff
    };
    let next_backoff = (sleep_secs * 2).min(30);
    (sleep_secs, next_backoff)
}

/// Client-initiated outbound WebSocket frame command (e.g. Sync V2 `cmd 590/591/592`).
#[derive(Debug)]
pub struct WsOutboundCommand {
    pub frame: Vec<u8>,
    pub req_id: Option<String>,
    pub ack_tx: Option<tokio::sync::oneshot::Sender<Result<Value>>>,
}

/// Sender handle for pushing client-initiated binary frames into the active `zpw_ws` connection.
#[derive(Clone, Debug)]
pub struct WsCommandSender {
    tx: mpsc::UnboundedSender<WsOutboundCommand>,
}

impl WsCommandSender {
    /// Send a raw binary WS frame and optionally wait for its `reqId`-correlated ACK response.
    pub async fn send_request(
        &self,
        frame: Vec<u8>,
        req_id: String,
        timeout: Duration,
    ) -> Result<Value> {
        let (ack_tx, ack_rx) = tokio::sync::oneshot::channel();
        self.tx
            .send(WsOutboundCommand {
                frame,
                req_id: Some(req_id),
                ack_tx: Some(ack_tx),
            })
            .map_err(|_| anyhow!("Kết nối WebSocket Zalo chưa sẵn sàng"))?;
        tokio::time::timeout(timeout, ack_rx)
            .await
            .map_err(|_| anyhow!("Quá thời gian chờ phản hồi WebSocket Zalo"))?
            .map_err(|_| anyhow!("Kết nối WebSocket bị ngắt trong lúc chờ phản hồi"))?
    }

    /// Fire-and-forget binary WS frame (best effort, e.g. cancel/wakeup).
    pub fn send_fire_and_forget(&self, frame: Vec<u8>) -> Result<()> {
        self.tx
            .send(WsOutboundCommand {
                frame,
                req_id: None,
                ack_tx: None,
            })
            .map_err(|_| anyhow!("Kết nối WebSocket Zalo chưa sẵn sàng"))
    }
}

/// Spawn background `zpw_ws` loop. Dropping the returned receiver terminates the loop.
pub fn spawn(sess: Session) -> mpsc::UnboundedReceiver<WsSignal> {
    spawn_with_cursors(sess, HashMap::new())
}

/// Spawn background `zpw_ws` loop initialized with persisted per-queue offline pull cursors
/// (`"{cmd}_{sub_cmd}" -> WsQueueCursor`) so restarts resume cleanly from the last acknowledged
/// `lastActionId` like Zalo PC 26.11.12.
pub fn spawn_with_cursors(
    sess: Session,
    initial_cursors: HashMap<String, WsQueueCursor>,
) -> mpsc::UnboundedReceiver<WsSignal> {
    let (rx, _cmd_tx) = spawn_with_cursors_and_commands(sess, initial_cursors);
    rx
}

/// Spawn background `zpw_ws` loop returning both the inbound [`WsSignal`] receiver AND an
/// outbound [`WsCommandSender`] for bidirectional commands such as Sync V2 (`cmd 590/591/592`).
pub fn spawn_with_cursors_and_commands(
    sess: Session,
    initial_cursors: HashMap<String, WsQueueCursor>,
) -> (mpsc::UnboundedReceiver<WsSignal>, WsCommandSender) {
    spawn_with_session_and_cursors(Arc::new(Mutex::new(sess)), initial_cursors)
}

/// Spawn background `zpw_ws` loop backed by a shared live [`Session`] lock so every reconnect
/// picks up freshly refreshed `domains.ws` and `zpw_sek` credentials.
pub fn spawn_with_session_and_cursors(
    sess_arc: Arc<Mutex<Session>>,
    initial_cursors: HashMap<String, WsQueueCursor>,
) -> (mpsc::UnboundedReceiver<WsSignal>, WsCommandSender) {
    let (tx, rx) = mpsc::unbounded_channel();
    let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<WsOutboundCommand>();
    tokio::spawn(async move {
        let mut backoff = 2u64;
        let mut endpoint_idx = 0usize;
        let mut queue_cursors = initial_cursors;
        loop {
            if tx.is_closed() {
                break;
            }
            if endpoint_idx == 0 && tx.send(WsSignal::Status(WsStatus::Connecting)).is_err() {
                break;
            }
            let sess = {
                let guard = sess_arc.lock().await;
                if !guard.is_authenticated() {
                    break;
                }
                guard.clone_shallow()
            };
            let mut reached_authed = false;
            let run_res = tokio::select! {
                biased;
                _ = tx.closed() => break,
                res = run_once(
                    &sess,
                    &tx,
                    &mut cmd_rx,
                    endpoint_idx,
                    &mut reached_authed,
                    &mut queue_cursors,
                ) => res,
            };
            let is_clean_disconnect = match run_res {
                Ok(WsRunOutcome::Disconnected) => true,
                Ok(WsRunOutcome::Expired { code, message }) => {
                    let _ = tx.send(WsSignal::Expired { code, message });
                    break;
                }
                Ok(WsRunOutcome::Kicked { code, reason }) => {
                    eprintln!("[litechat][ws] kicked (code={code}, reason={reason})");
                    let message = if reason.trim().is_empty() {
                        format!("Kết nối bị ngắt do đăng nhập từ thiết bị khác (mã {code})")
                    } else {
                        reason
                    };
                    let _ = tx.send(WsSignal::Expired {
                        code: i64::from(code),
                        message,
                    });
                    break;
                }
                Ok(WsRunOutcome::UntrustedHost) => {
                    break;
                }
                Err(_) => false,
            };
            if tx.send(WsSignal::Status(WsStatus::Reconnecting)).is_err() {
                break;
            }
            let (sleep_secs, next_backoff) =
                compute_backoff_after_run(backoff, is_clean_disconnect, reached_authed);
            backoff = next_backoff;
            endpoint_idx = endpoint_idx.wrapping_add(1);
            tokio::select! {
                biased;
                _ = tx.closed() => break,
                _ = tokio::time::sleep(Duration::from_secs(sleep_secs)) => {}
            }
        }
    });
    (rx, WsCommandSender { tx: cmd_tx })
}

async fn run_once(
    sess: &Session,
    tx: &mpsc::UnboundedSender<WsSignal>,
    cmd_rx: &mut mpsc::UnboundedReceiver<WsOutboundCommand>,
    endpoint_idx: usize,
    reached_authed: &mut bool,
    queue_cursors: &mut HashMap<String, WsQueueCursor>,
) -> Result<WsRunOutcome> {
    let url = build_ws_url(sess, endpoint_idx);
    if !crate::session::is_allowed_zalo_ws_url(&url) {
        return Ok(WsRunOutcome::UntrustedHost);
    }
    let mut req = url.clone().into_client_request()?;
    {
        let h = req.headers_mut();
        if let Some(sek) = sess.effective_zpw_sek() {
            h.insert(
                COOKIE,
                HeaderValue::from_str(&format!("zpw_sek={sek}; _zlang=vi"))?,
            );
            h.insert("zpw_sek", HeaderValue::from_str(&sek)?);
        }
        h.insert(ORIGIN, HeaderValue::from_static("https://chat.zalo.me"));
        h.insert(USER_AGENT, HeaderValue::from_static(BROWSER_UA));
    }

    if sess.relay.enabled {
        let parsed = reqwest::Url::parse(&url)?;
        let host = parsed
            .host_str()
            .ok_or_else(|| anyhow!("Thiếu hostname WebSocket"))?
            .to_string();
        let port = parsed.port_or_known_default().unwrap_or(443);
        let tls_stream = sess.relay.connect_tls(&host, port).await?;
        let (ws, _resp) = tokio::time::timeout(
            Duration::from_secs(WS_HANDSHAKE_TIMEOUT_SECS),
            tokio_tungstenite::client_async(req, tls_stream),
        )
        .await
        .map_err(|_| anyhow!("ws relay upgrade timeout"))??;
        ws_loop_with_cursors(ws, tx, cmd_rx, reached_authed, queue_cursors).await
    } else {
        let (ws, _resp) = tokio::time::timeout(
            Duration::from_secs(WS_HANDSHAKE_TIMEOUT_SECS),
            connect_async(req),
        )
        .await
        .map_err(|_| anyhow!("ws connect timeout"))??;
        ws_loop_with_cursors(ws, tx, cmd_rx, reached_authed, queue_cursors).await
    }
}

fn is_ws_liveness_expired(
    authed: bool,
    connected_elapsed: Duration,
    last_rx_elapsed: Duration,
) -> Option<&'static str> {
    if !authed && connected_elapsed >= Duration::from_secs(WS_AUTH_TIMEOUT_SECS) {
        return Some("ws auth handshake timeout");
    }
    if authed && last_rx_elapsed >= Duration::from_secs(WS_IDLE_READ_TIMEOUT_SECS) {
        return Some("ws server read timeout (zombie connection)");
    }
    None
}

fn unwrap_data_str(mut v: Value) -> Value {
    if let Some(d_str) = v.get("data").and_then(Value::as_str) {
        let trimmed = d_str.trim();
        if (trimmed.starts_with('{') && trimmed.ends_with('}'))
            || (trimmed.starts_with('[') && trimmed.ends_with(']'))
        {
            if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                v["data"] = parsed;
            }
        }
    }
    // Also unwrap one nested level (`data.data` stringified JSON, e.g. encrypt=0 inner envelopes).
    if let Some(inner_obj) = v.get_mut("data").and_then(Value::as_object_mut) {
        if let Some(nested_str) = inner_obj.get("data").and_then(Value::as_str) {
            let trimmed = nested_str.trim();
            if (trimmed.starts_with('{') && trimmed.ends_with('}'))
                || (trimmed.starts_with('[') && trimmed.ends_with(']'))
            {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    inner_obj.insert("data".to_string(), parsed);
                }
            }
        }
    }
    v
}

async fn send_ws_with_timeout_dur<S>(
    ws: &mut WebSocketStream<S>,
    msg: Message,
    timeout: Duration,
    label: &'static str,
) -> Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    tokio::time::timeout(timeout, ws.send(msg))
        .await
        .map_err(|_| anyhow!("ws {label} write timeout"))??;
    Ok(())
}

async fn send_ws_with_timeout<S>(
    ws: &mut WebSocketStream<S>,
    msg: Message,
    label: &'static str,
) -> Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    send_ws_with_timeout_dur(ws, msg, Duration::from_secs(WS_WRITE_TIMEOUT_SECS), label).await
}

fn is_ws_auth_error_code(code: i64) -> bool {
    crate::session::is_session_expired_code(code) || matches!(code, 401 | 403 | 3000)
}

fn has_more_flag(payload: &Value) -> bool {
    match payload.pointer("/data/more") {
        Some(Value::Number(n)) => n.as_i64() == Some(1) || n.as_u64() == Some(1),
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            trimmed == "1" || trimmed.eq_ignore_ascii_case("true")
        }
        _ => false,
    }
}

fn is_sync2_ack_cmd(cmd: u16) -> bool {
    matches!(
        cmd,
        CMD_SYNC2_REQUEST | CMD_SYNC2_ACK_DELETE | CMD_SYNC2_WAKE_UP
    )
}

fn extract_ws_req_id(v: &Value) -> Option<String> {
    for ptr in [
        "/reqId",
        "/data/reqId",
        "/data/data/reqId",
        "/req_id",
        "/data/req_id",
        "/data/data/req_id",
    ] {
        match v.pointer(ptr) {
            Some(Value::String(s)) if !s.trim().is_empty() => return Some(s.trim().to_string()),
            Some(Value::Number(n)) => return Some(n.to_string()),
            _ => {}
        }
    }
    None
}

/// For `encrypt == 0` Sync2 ACKs, Zalo wraps the inner JSON envelope `{ error_code, error_message, data: { reqId } }`
/// inside the outer `{ error_code: 0, encrypt: 0, data: "<inner>" }`. Promote the inner envelope so callers
/// always see the real inner `error_code` and `reqId` (matching Zalo PC `0/DH._onRawData`).
fn normalize_sync2_ack_payload(payload: &Value) -> Value {
    let outer_ok = payload
        .get("error_code")
        .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())))
        .unwrap_or(0)
        == 0;
    if outer_ok {
        if let Some(inner) = payload.get("data").filter(|v| v.is_object()) {
            let has_inner_envelope = inner.get("error_code").is_some()
                || inner.get("errorCode").is_some()
                || inner.get("err").is_some()
                || inner.pointer("/data/reqId").is_some();
            if has_inner_envelope {
                return inner.clone();
            }
        }
    }
    payload.clone()
}

fn frame_cmd_from_bytes(frame: &[u8]) -> u16 {
    if frame.len() >= 3 {
        u16::from_le_bytes([frame[1], frame[2]])
    } else {
        0
    }
}

fn deliver_pending_ack(
    pending_acks: &mut HashMap<String, (u16, tokio::sync::oneshot::Sender<Result<Value>>)>,
    cmd: u16,
    payload: &Value,
) {
    pending_acks.retain(|_, (_, ack_tx)| !ack_tx.is_closed());
    let normalized = normalize_sync2_ack_payload(payload);
    if let Some(rid) = extract_ws_req_id(&normalized).or_else(|| extract_ws_req_id(payload)) {
        if let Some((_, ack_tx)) = pending_acks.remove(&rid) {
            let _ = ack_tx.send(Ok(normalized));
            return;
        }
    }
    // Only fall back to single-waiter delivery when exactly one waiter is registered for the SAME `cmd`
    // (prevents a fire-and-forget `cmd 591` dispose ACK from resolving a pending `cmd 590` request).
    let matching_keys: Vec<String> = pending_acks
        .iter()
        .filter(|(_, (pending_cmd, _))| *pending_cmd == cmd)
        .map(|(k, _)| k.clone())
        .collect();
    if matching_keys.len() == 1 {
        if let Some((_, ack_tx)) = pending_acks.remove(&matching_keys[0]) {
            let _ = ack_tx.send(Ok(normalized));
        }
    }
}

#[cfg(test)]
async fn ws_loop<S>(
    ws: WebSocketStream<S>,
    tx: &mpsc::UnboundedSender<WsSignal>,
    reached_authed: &mut bool,
) -> Result<WsRunOutcome>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let mut cursors = HashMap::new();
    let (_cmd_tx, mut cmd_rx) = mpsc::unbounded_channel();
    ws_loop_with_cursors(ws, tx, &mut cmd_rx, reached_authed, &mut cursors).await
}

async fn ws_loop_with_cursors<S>(
    mut ws: WebSocketStream<S>,
    tx: &mpsc::UnboundedSender<WsSignal>,
    cmd_rx: &mut mpsc::UnboundedReceiver<WsOutboundCommand>,
    reached_authed: &mut bool,
    queue_cursors: &mut HashMap<String, WsQueueCursor>,
) -> Result<WsRunOutcome>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let mut cipher_key: Option<Vec<u8>> = None;
    let mut authed = false;
    let mut cmd_rx_open = true;
    let mut req_id = 0u64;
    let mut pull_pages: std::collections::HashMap<(u16, u8), (String, usize)> =
        std::collections::HashMap::new();
    let mut pending_acks: HashMap<String, (u16, tokio::sync::oneshot::Sender<Result<Value>>)> =
        HashMap::new();
    let connected_at = tokio::time::Instant::now();
    let mut last_rx_at = connected_at;
    let mut last_rx_wall_ms = now_ms();
    let mut last_ping_sent_at = connected_at;
    let mut pending_ping_since: Option<tokio::time::Instant> = None;

    let mut liveness_tick = tokio::time::interval(Duration::from_secs(WS_LIVENESS_TICK_SECS));
    liveness_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    liveness_tick.tick().await;

    loop {
        tokio::select! {
            biased;
            _ = tx.closed() => {
                return Ok(WsRunOutcome::Disconnected);
            }
            maybe_cmd = cmd_rx.recv(), if authed && cmd_rx_open => {
                match maybe_cmd {
                    Some(outbound) => {
                        if outbound
                            .ack_tx
                            .as_ref()
                            .is_some_and(tokio::sync::oneshot::Sender::is_closed)
                        {
                            continue;
                        }
                        let out_cmd = frame_cmd_from_bytes(&outbound.frame);
                        pending_acks.retain(|_, (_, ack_tx)| !ack_tx.is_closed());
                        if let (Some(rid), Some(ack_tx)) = (outbound.req_id, outbound.ack_tx) {
                            pending_acks.insert(rid, (out_cmd, ack_tx));
                        }
                        if let Err(err) = send_ws_with_timeout(
                            &mut ws,
                            Message::Binary(outbound.frame),
                            "outbound_cmd",
                        )
                        .await
                        {
                            for (_, (_, ack_tx)) in pending_acks.drain() {
                                let _ = ack_tx.send(Err(anyhow!("Lỗi gửi khung WebSocket: {err}")));
                            }
                            return Err(err);
                        }
                    }
                    None => {
                        cmd_rx_open = false;
                    }
                }
            }
            _ = liveness_tick.tick() => {
                if pending_ping_since.is_some_and(|t| t.elapsed() >= Duration::from_secs(WS_PONG_TIMEOUT_SECS)) {
                    bail!("ws ping pong timeout (zombie connection)");
                }
                if let Some(reason) = is_ws_liveness_expired(
                    authed,
                    connected_at.elapsed(),
                    last_rx_at.elapsed(),
                ) {
                    bail!("{reason}");
                }
                let wall_gap_ms = now_ms().saturating_sub(last_rx_wall_ms);
                let wake_probe_needed = wall_gap_ms >= WS_WALL_CLOCK_SLEEP_JUMP_MS;
                if authed
                    && pending_ping_since.is_none()
                    && (last_ping_sent_at.elapsed() >= Duration::from_secs(PING_SECS)
                        || wake_probe_needed)
                {
                    let body = json!({ "eventId": now_ms() });
                    let f = encode_frame(CMD_PING, SUB_KEEP_CONNECTION, 1, Some(&body));
                    send_ws_with_timeout(&mut ws, Message::Binary(f), "ping").await?;
                    let sent_now = tokio::time::Instant::now();
                    last_ping_sent_at = sent_now;
                    pending_ping_since = Some(sent_now);
                }
            }
            incoming = ws.next() => {
                let Some(incoming) = incoming else {
                    return Ok(WsRunOutcome::Disconnected);
                };
                let incoming = incoming?;
                last_rx_at = tokio::time::Instant::now();
                last_rx_wall_ms = now_ms();
                pending_ping_since = None;
                let buf = match incoming {
                    Message::Binary(b) => b,
                    Message::Ping(p) => {
                        if tx.is_closed() {
                            return Ok(WsRunOutcome::Disconnected);
                        }
                        send_ws_with_timeout(&mut ws, Message::Pong(p), "pong").await?;
                        continue;
                    }
                    Message::Close(Some(frame)) => {
                        let code = u16::from(frame.code);
                        let reason = frame.reason.to_string();
                        match code {
                            3000 => {
                                let message = if reason.trim().is_empty() {
                                    "Phiên đăng nhập đã hết hạn".to_string()
                                } else {
                                    reason
                                };
                                return Ok(WsRunOutcome::Expired {
                                    code: 3000,
                                    message,
                                });
                            }
                            3001 | 3003 => {
                                let clean_reason = if reason.trim().is_empty() {
                                    if code == 3001 {
                                        "max_connection".to_string()
                                    } else {
                                        "kick_connection".to_string()
                                    }
                                } else {
                                    reason
                                };
                                return Ok(WsRunOutcome::Kicked {
                                    code,
                                    reason: clean_reason,
                                });
                            }
                            _ => return Ok(WsRunOutcome::Disconnected),
                        }
                    }
                    Message::Close(None) => return Ok(WsRunOutcome::Disconnected),
                    _ => continue,
                };

                let Some((version, cmd, sub_cmd, envelope)) = decode_frame(&buf) else {
                    continue;
                };
                let encrypt = envelope.get("encrypt").and_then(Value::as_u64).unwrap_or(0) as u8;
                let outer_code = envelope
                    .get("error_code")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);

                if cmd == CMD_AUTHEN {
                    if outer_code != 0 {
                        let msg = envelope
                            .get("error_message")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or("Phiên đăng nhập đã hết hạn")
                            .to_string();
                        if is_ws_auth_error_code(outer_code) {
                            return Ok(WsRunOutcome::Expired {
                                code: outer_code,
                                message: msg,
                            });
                        }
                        bail!("ws auth rejected (error_code={outer_code}): {msg}");
                    }
                    if let Some(key) = envelope.get("key").and_then(Value::as_str).filter(|k| !k.is_empty()) {
                        cipher_key = Some(B64.decode(key)?);
                    }
                    let raw = envelope.get("data").and_then(Value::as_str).unwrap_or_default();
                    let plain = decrypt_payload(cipher_key.as_deref(), encrypt, raw)?;
                    let auth: Value = unwrap_data_str(serde_json::from_slice(&plain)?);
                    let code = auth.get("error_code").and_then(Value::as_i64).unwrap_or(0);
                    if code != 0 {
                        if is_ws_auth_error_code(code) {
                            let msg = auth
                                .get("error_message")
                                .and_then(Value::as_str)
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or("Phiên đăng nhập đã hết hạn")
                                .to_string();
                            return Ok(WsRunOutcome::Expired { code, message: msg });
                        }
                        bail!("ws auth rejected: {}", truncate(&auth.to_string(), 200));
                    }
                    authed = true;
                    *reached_authed = true;
                    if tx.send(WsSignal::Status(WsStatus::Connected)).is_err() {
                        return Ok(WsRunOutcome::Disconnected);
                    }
                    if tx
                        .send(WsSignal::Event(WsEvent {
                            cmd,
                            sub_cmd,
                            version,
                            payload: auth.clone(),
                        }))
                        .is_err()
                    {
                        return Ok(WsRunOutcome::Disconnected);
                    }

                    for (qcmd, qsub) in queues_from_auth(&auth) {
                        if tx.is_closed() {
                            return Ok(WsRunOutcome::Disconnected);
                        }
                        let id = format!("req_{req_id}");
                        req_id += 1;
                        let qkey = format!("{qcmd}_{qsub}");
                        let saved_cursor = queue_cursors.get(&qkey);
                        send_ws_with_timeout(
                            &mut ws,
                            Message::Binary(pull_frame_with_cursor(qcmd, qsub, &id, saved_cursor)),
                            "pull",
                        )
                        .await?;
                    }
                    continue;
                }

                if cmd == CMD_MAX_CONNECTION {
                    return Ok(WsRunOutcome::Kicked {
                        code: CMD_MAX_CONNECTION,
                        reason: "max_connection".into(),
                    });
                }

                if outer_code != 0 {
                    if is_ws_auth_error_code(outer_code) {
                        let msg = envelope
                            .get("error_message")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or("Phiên đăng nhập đã hết hạn")
                            .to_string();
                        return Ok(WsRunOutcome::Expired {
                            code: outer_code,
                            message: msg,
                        });
                    }
                    if is_sync2_ack_cmd(cmd) {
                        let mut ack_val = if encrypt != 0 {
                            envelope
                                .get("data")
                                .and_then(Value::as_str)
                                .and_then(|d| decrypt_payload(cipher_key.as_deref(), encrypt, d).ok())
                                .and_then(|plain| serde_json::from_slice::<Value>(&plain).ok())
                                .map(unwrap_data_str)
                                .unwrap_or_else(|| unwrap_data_str(envelope.clone()))
                        } else {
                            unwrap_data_str(envelope.clone())
                        };
                        if let Some(obj) = ack_val.as_object_mut() {
                            obj.insert("error_code".to_string(), Value::from(outer_code));
                            if let Some(msg) = envelope.get("error_message").cloned() {
                                obj.entry("error_message".to_string()).or_insert(msg);
                            }
                        }
                        deliver_pending_ack(&mut pending_acks, cmd, &ack_val);
                        continue;
                    }
                    eprintln!(
                        "[litechat][ws] skipping frame cmd={cmd} sub={sub_cmd} with outer error_code={outer_code}"
                    );
                    continue;
                }

                let raw_payload = if encrypt == 0 {
                    envelope
                } else {
                    let Some(d) = envelope.get("data").and_then(Value::as_str) else {
                        eprintln!(
                            "[litechat][ws] skipping encrypted frame cmd={cmd} sub={sub_cmd} (encrypt={encrypt}): missing data string"
                        );
                        continue;
                    };
                    let plain = match decrypt_payload(cipher_key.as_deref(), encrypt, d) {
                        Ok(b) => b,
                        Err(e) => {
                            eprintln!(
                                "[litechat][ws] skipping undecryptable frame cmd={cmd} sub={sub_cmd} (encrypt={encrypt}): {e}"
                            );
                            continue;
                        }
                    };
                    match serde_json::from_slice::<Value>(&plain) {
                        Ok(parsed) => parsed,
                        Err(e) => {
                            eprintln!(
                                "[litechat][ws] skipping invalid JSON frame cmd={cmd} sub={sub_cmd}: {e}"
                            );
                            continue;
                        }
                    }
                };
                let payload = unwrap_data_str(raw_payload);

                if is_sync2_ack_cmd(cmd) {
                    deliver_pending_ack(&mut pending_acks, cmd, &payload);
                }

                if tx.is_closed() {
                    return Ok(WsRunOutcome::Disconnected);
                }

                if cmd == CMD_HAS_MSG {
                    if let (Some(qid), Some(ids_val)) = (
                        payload.pointer("/data/queueId").cloned(),
                        payload
                            .pointer("/data/ids")
                            .or_else(|| payload.pointer("/data/msgIds"))
                            .cloned(),
                    ) {
                        let batches: Vec<Value> = match ids_val {
                            Value::Array(items) if !items.is_empty() => items
                                .chunks(MAX_GET_MSG_BATCH)
                                .map(|chunk| Value::Array(chunk.to_vec()))
                                .collect(),
                            Value::Array(_) => Vec::new(),
                            other => vec![other],
                        };
                        for batch in batches {
                            if tx.is_closed() {
                                return Ok(WsRunOutcome::Disconnected);
                            }
                            let id = format!("req_{req_id}");
                            req_id += 1;
                            let qid_cursor_key = qid
                                .as_str()
                                .map(normalize_queue_status_key)
                                .or_else(|| qid.as_i64().map(|n| format!("{n}_0")));
                            let get_msg_last_id = qid_cursor_key
                                .as_deref()
                                .and_then(|k| queue_cursors.get(k))
                                .filter(|c| is_valid_advancing_pull_cursor(&c.last_id))
                                .map(|c| normalize_cursor_value(&c.last_id))
                                .unwrap_or_else(|| json!(1));
                            let get_req = json!({
                                "queueId": qid.clone(),
                                "ids": batch,
                                "lastId": get_msg_last_id,
                                "reqId": id,
                            });
                            send_ws_with_timeout(
                                &mut ws,
                                Message::Binary(encode_frame(CMD_GET_MSG, 0, 1, Some(&get_req))),
                                "get_msg",
                            )
                            .await?;
                        }
                    }
                }

                let (cursor_updates, queue_overflow) =
                    update_queue_cursors_from_payload(cmd, sub_cmd, &payload, queue_cursors);
                for (qkey, cursor) in cursor_updates {
                    let _ = tx.send(WsSignal::QueueCursor {
                        queue_key: qkey,
                        cursor,
                    });
                }
                if queue_overflow {
                    let _ = tx.send(WsSignal::QueueOverflow);
                }

                if has_more_flag(&payload) {
                    if let Some((last_id, pre_ids)) =
                        extract_pull_next_cursor(cmd, sub_cmd, &payload)
                    {
                        let cursor_sig = format!("{last_id}|{pre_ids}");
                        let entry = pull_pages
                            .entry((cmd, sub_cmd))
                            .or_insert_with(|| (String::new(), 0));
                        let cursor_advanced = entry.0 != cursor_sig;
                        if cursor_advanced && entry.1 < MAX_WS_PULL_PAGES_PER_QUEUE {
                            entry.0 = cursor_sig;
                            entry.1 += 1;
                            let id = format!("req_{req_id}");
                            req_id += 1;
                            send_ws_with_timeout(
                                &mut ws,
                                Message::Binary(pull_next_frame(
                                    cmd, sub_cmd, &id, last_id, pre_ids,
                                )),
                                "pull_next",
                            )
                            .await?;
                        }
                    }
                } else {
                    pull_pages.remove(&(cmd, sub_cmd));
                }

                for (file_id, file_url) in
                    crate::chat::parser::extract_file_done_controls(&payload)
                {
                    crate::chat::messaging::notify_async_file_done(&file_id, &file_url);
                }
                for ev in crate::chat::parser::extract_photo_success_controls(&payload) {
                    crate::chat::messaging::notify_async_photo_done(ev);
                }
                for ev in crate::chat::parser::extract_voice_done_controls(&payload) {
                    crate::chat::messaging::notify_async_voice_done(ev);
                }

                if tx.send(WsSignal::Event(WsEvent { cmd, sub_cmd, version, payload })).is_err() {
                    return Ok(WsRunOutcome::Disconnected);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_roundtrip() {
        let body = json!({ "a": 1, "b": "x" });
        let f = encode_frame(501, 0, 1, Some(&body));
        assert_eq!(f[0], 1);
        assert_eq!(u16::from_le_bytes([f[1], f[2]]), 501);
        let (v, cmd, sub, val) = decode_frame(&f).unwrap();
        assert_eq!((v, cmd, sub), (1, 501, 0));
        assert_eq!(val, body);
    }

    #[test]
    fn gcm_rejects_short_blob() {
        assert!(gcm_decrypt(&[0u8; 32], &[0u8; 16]).is_err());
    }

    #[test]
    fn unwraps_stringified_ws_data_json() {
        let v = json!({
            "data": "{\"queueId\":\"q1\",\"ids\":[101,102]}"
        });
        let unwrapped = unwrap_data_str(v);
        assert_eq!(unwrapped.pointer("/data/queueId").unwrap(), "q1");
        assert_eq!(unwrapped.pointer("/data/ids/0").unwrap(), 101);

        let arr = json!({ "data": "[{\"msgId\":\"m1\"}]" });
        assert_eq!(unwrap_data_str(arr).pointer("/data/0/msgId").unwrap(), "m1");

        let plain = json!({ "data": "not-json" });
        assert_eq!(unwrap_data_str(plain).get("data").unwrap(), "not-json");
    }

    #[test]
    fn decode_frame_rejects_short_or_corrupt_json_buffers() {
        assert!(decode_frame(&[1, 2, 3]).is_none());
        assert!(decode_frame(&[1, 1, 0, 0, b'{', b'b']).is_none());
        let (_, _, _, empty_val) = decode_frame(&[1, 2, 0, 1]).unwrap();
        assert_eq!(empty_val, Value::Null);
    }

    #[test]
    fn decrypt_payload_handles_plain_compressed_and_missing_key_errors() {
        assert_eq!(decrypt_payload(None, 0, "hello").unwrap(), b"hello");

        let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut enc, b"{\"ok\":true}").unwrap();
        let compressed = enc.finish().unwrap();
        let b64 = B64.encode(compressed);
        assert_eq!(decrypt_payload(None, 1, &b64).unwrap(), b"{\"ok\":true}");

        assert!(decrypt_payload(None, 2, "abc").is_err());
        assert!(decrypt_payload(None, 3, "abc").is_err());
        assert!(decrypt_payload(None, 99, "abc").is_err());
    }

    #[test]
    fn queues_from_auth_deduplicates_ctrl_and_chat_queues() {
        let auth = json!({
            "data": {
                "ctrl_qCmds": [
                    { "cmd": 603, "subCmd": 0 },
                    { "cmd": 603, "subCmd": 0 }
                ],
                "qCmds": [
                    { "cmd": 510, "subCmd": 1 },
                    { "cmd": 511, "subCmd": 0 },
                    { "cmd": 603, "subCmd": 0 }
                ]
            }
        });
        assert_eq!(queues_from_auth(&auth), vec![(603, 0), (510, 1), (511, 0)]);
    }

    #[test]
    fn control_cmd_610_and_ws_constants_match_pc_profile() {
        for cmd in [
            CMD_CTRL_PULL_610,
            CMD_REACTION_PULL_GROUP,
            CMD_REACTION_PUSH,
            CMD_CTRL_PUSH_CLEAR_REACT,
        ] {
            let ev = WsEvent {
                cmd,
                sub_cmd: 0,
                version: 1,
                payload: json!({}),
            };
            assert!(ev.is_control_ish(), "cmd {cmd} should be control-ish");
            assert!(ev.is_voip_ish(), "cmd {cmd} should be voip-ish");
        }
        assert_eq!(CMD_REACTION_PULL_GROUP, 611);
        assert_eq!(CMD_REACTION_PUSH, 612);
        assert_eq!(CMD_CTRL_PUSH_CLEAR_REACT, 613);
        assert_eq!(CMD_MAX_CONNECTION, 3000);
        assert_eq!(PING_SECS, 15);
        assert!(BROWSER_UA.contains("ZaloPC/26.11.12"));
    }

    #[test]
    fn clear_unread_and_e2ee_ack_cmds_are_receipt_ish() {
        for cmd in [
            CMD_DELIVERED_1_1,
            CMD_SEEN_1_1,
            CMD_CLEAR_UNREAD_1_1,
            CMD_PULL_ACK_GROUP,
            CMD_DELIVERED_GROUP,
            CMD_SEEN_GROUP,
            CMD_CLEAR_UNREAD_GROUP,
            CMD_E2EE_DELIVER_SEEN_1_1,
            CMD_E2EE_DELIVER_SEEN_GROUP,
        ] {
            let ev = WsEvent {
                cmd,
                sub_cmd: 0,
                version: 1,
                payload: json!({}),
            };
            assert!(ev.is_receipt_ish(), "cmd {cmd} should be receipt-ish");
        }

        let auth = json!({
            "data": {
                "qCmds": [
                    { "cmd": 504, "sub_cmd": 1 },
                    { "cmd": 524, "subCmd": 1 }
                ]
            }
        });
        assert_eq!(queues_from_auth(&auth), vec![(504, 1), (524, 1)]);
    }

    #[test]
    fn e2ee_chat_cmds_are_chat_ish_and_payload_detector_finds_nested_stranger_buckets() {
        for cmd in [
            CMD_PULL_MSG_E2EE_1_1,
            CMD_PULL_MSG_E2EE_GROUP,
            CMD_PUSH_MSG_E2EE_1_1,
            CMD_PUSH_MSG_E2EE_GROUP,
        ] {
            let ev = WsEvent {
                cmd,
                sub_cmd: 0,
                version: 1,
                payload: json!({}),
            };
            assert!(ev.is_chat_ish(), "cmd {cmd} should be chat-ish");
        }

        let stranger_ev = WsEvent {
            cmd: 599,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "strangerMsgs": [{ "msgId": "s1", "uidFrom": "999", "content": "Hi" }]
                }
            }),
        };
        assert!(stranger_ev.has_chat_message_payload());

        let nested_other_ev = WsEvent {
            cmd: 599,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "data": {
                        "otherMsgs": [{ "msgId": "s2", "uidFrom": "888", "content": "Hello" }]
                    }
                }
            }),
        };
        assert!(nested_other_ev.has_chat_message_payload());

        let stringified_ev = WsEvent {
            cmd: 599,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": "{\"strangers\":\"[{\\\"msgId\\\":\\\"s3\\\"}]\"}"
            }),
        };
        assert!(stringified_ev.has_chat_message_payload());

        let last_msgs_ev = WsEvent {
            cmd: 599,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": { "lastMsgs": [{ "msgId": "s4" }] }
            }),
        };
        assert!(last_msgs_ev.has_chat_message_payload());

        let empty_ev = WsEvent {
            cmd: 599,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "msgs": [],
                    "groupMsgs": [],
                    "strangerMsgs": [],
                    "seens": [{ "idTo": "999" }]
                }
            }),
        };
        assert!(!empty_ev.has_chat_message_payload());
    }

    #[test]
    fn ws_liveness_detects_auth_hang_and_zombie_relay_connections() {
        assert_eq!(
            is_ws_liveness_expired(false, Duration::from_secs(5), Duration::from_secs(5)),
            None
        );
        assert!(is_ws_liveness_expired(false, Duration::from_secs(21), Duration::from_secs(21)).is_some());
        assert_eq!(
            is_ws_liveness_expired(true, Duration::from_secs(120), Duration::from_secs(30)),
            None
        );
        assert!(is_ws_liveness_expired(true, Duration::from_secs(120), Duration::from_secs(55)).is_some());
    }

    #[test]
    fn inflate_rejects_oversized_gzip_zlib_and_deflate_payloads() {
        let big = vec![0u8; MAX_WS_INFLATE_BYTES + 1024];

        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut gz, &big).unwrap();
        let gz_bytes = gz.finish().unwrap();
        let gz_err = inflate(&gz_bytes).unwrap_err().to_string();
        assert!(gz_err.contains("exceeds limit"), "unexpected gz err: {gz_err}");

        let mut zl = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut zl, &big).unwrap();
        let zl_bytes = zl.finish().unwrap();
        let zl_err = inflate(&zl_bytes).unwrap_err().to_string();
        assert!(zl_err.contains("exceeds limit"), "unexpected zlib err: {zl_err}");
        let b64_err = decrypt_payload(None, 1, &B64.encode(&zl_bytes))
            .unwrap_err()
            .to_string();
        assert!(b64_err.contains("exceeds limit"), "unexpected decrypt_payload err: {b64_err}");

        let mut df = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut df, &big).unwrap();
        let df_bytes = df.finish().unwrap();
        let df_err = inflate(&df_bytes).unwrap_err().to_string();
        assert!(df_err.contains("exceeds limit"), "unexpected deflate err: {df_err}");

        // Exact boundary passes, boundary + 1 fails
        let mut exact_enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut exact_enc, &[b'A'; 64]).unwrap();
        let exact_bytes = exact_enc.finish().unwrap();
        assert_eq!(inflate_with_limit(&exact_bytes, 64).unwrap().len(), 64);
        assert!(inflate_with_limit(&exact_bytes, 63).is_err());
    }

    #[test]
    fn backoff_resets_after_error_terminated_authed_session() {
        let mut backoff = 2u64;
        let mut sleeps = Vec::new();
        for _ in 0..5 {
            let (s, next) = compute_backoff_after_run(backoff, false, false);
            sleeps.push(s);
            backoff = next;
        }
        assert_eq!(sleeps, vec![2, 4, 8, 16, 30]);
        assert_eq!(backoff, 30);

        // Error-terminated session that previously reached authed=true MUST reset sleep to 2s
        let (sleep_after_healthy_err, next_after_healthy_err) =
            compute_backoff_after_run(backoff, false, true);
        assert_eq!(sleep_after_healthy_err, 2);
        assert_eq!(next_after_healthy_err, 4);

        // Clean disconnect also resets to 2s
        let (sleep_clean, next_clean) = compute_backoff_after_run(30, true, false);
        assert_eq!(sleep_clean, 2);
        assert_eq!(next_clean, 4);
    }

    #[tokio::test]
    async fn send_ws_with_timeout_times_out_on_stalled_transport() {
        let (client_io, server_io) = tokio::io::duplex(64);
        let server_task = tokio::spawn(async move {
            tokio_tungstenite::accept_async(server_io).await.unwrap()
        });
        let (mut client_ws, _) =
            tokio_tungstenite::client_async("ws://localhost/", client_io)
                .await
                .unwrap();
        // Hold server stream open without reading so client duplex buffer fills and blocks writes.
        let _server_ws = server_task.await.unwrap();

        let big_msg = Message::Binary(vec![0xAB; 4096]);
        let err = send_ws_with_timeout_dur(
            &mut client_ws,
            big_msg,
            Duration::from_millis(80),
            "pull",
        )
        .await
        .unwrap_err();
        assert!(
            err.to_string().contains("ws pull write timeout"),
            "unexpected error: {err}"
        );
    }

    #[tokio::test]
    async fn ws_loop_exits_on_dropped_rx_without_sending_auth_pulls_and_propagates_write_errors() {
        // 1. Idle ws_loop exits immediately when rx is dropped (no server frames needed).
        {
            let (client_io, server_io) = tokio::io::duplex(4096);
            let srv = tokio::spawn(async move {
                tokio_tungstenite::accept_async(server_io).await.unwrap()
            });
            let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
                .await
                .unwrap();
            let _server_ws = srv.await.unwrap();

            let (tx, rx) = mpsc::unbounded_channel();
            drop(rx);
            let mut reached_authed = false;
            let outcome = tokio::time::timeout(
                Duration::from_millis(300),
                ws_loop(client_ws, &tx, &mut reached_authed),
            )
            .await
            .expect("ws_loop must exit promptly once rx is dropped")
            .unwrap();
            assert!(matches!(outcome, WsRunOutcome::Disconnected));
            assert!(!reached_authed);
        }

        // 2. CMD_AUTHEN with dropped rx MUST NOT send any pull frames.
        {
            let (client_io, server_io) = tokio::io::duplex(4096);
            let srv = tokio::spawn(async move {
                let mut server_ws = tokio_tungstenite::accept_async(server_io).await.unwrap();
                let auth_body = json!({
                    "error_code": 0,
                    "data": { "qCmds": [{ "cmd": 510, "subCmd": 0 }] }
                });
                let auth_envelope = json!({
                    "encrypt": 0,
                    "data": auth_body.to_string()
                });
                let frame = encode_frame(CMD_AUTHEN, 0, 1, Some(&auth_envelope));
                server_ws.send(Message::Binary(frame)).await.unwrap();
                // Wait briefly to confirm client sends no pull frame before closing.
                tokio::time::timeout(Duration::from_millis(120), server_ws.next()).await
            });
            let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
                .await
                .unwrap();

            let (tx, rx) = mpsc::unbounded_channel();
            // Keep rx alive briefly until client is inside ws_loop, wait: dropping rx right now
            // exercises the biased select / CMD_AUTHEN guard cleanly.
            drop(rx);
            let mut reached_authed = false;
            let outcome = ws_loop(client_ws, &tx, &mut reached_authed).await.unwrap();
            assert!(matches!(outcome, WsRunOutcome::Disconnected));
            let srv_seen = srv.await.unwrap();
            assert!(
                !matches!(srv_seen, Ok(Some(Ok(Message::Binary(_))))),
                "dead consumer must never emit pull_frame to server"
            );
        }

        // 3. Authenticated session sets reached_authed=true and propagates CMD_GET_MSG write errors.
        {
            let (client_io, server_io) = tokio::io::duplex(4096);
            let srv = tokio::spawn(async move {
                let mut server_ws = tokio_tungstenite::accept_async(server_io).await.unwrap();
                let auth_body = json!({
                    "error_code": 0,
                    "data": { "qCmds": [] }
                });
                let auth_envelope = json!({
                    "encrypt": 0,
                    "data": auth_body.to_string()
                });
                server_ws
                    .send(Message::Binary(encode_frame(
                        CMD_AUTHEN,
                        0,
                        1,
                        Some(&auth_envelope),
                    )))
                    .await
                    .unwrap();
                let has_msg = json!({
                    "encrypt": 0,
                    "data": { "queueId": "q1", "ids": [1, 2] }
                });
                server_ws
                    .send(Message::Binary(encode_frame(
                        CMD_HAS_MSG,
                        0,
                        1,
                        Some(&has_msg),
                    )))
                    .await
                    .unwrap();
                // Immediately drop server stream so client's CMD_GET_MSG write hits broken pipe.
                drop(server_ws);
            });
            let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
                .await
                .unwrap();
            let (tx, mut rx) = mpsc::unbounded_channel();
            let mut reached_authed = false;
            let res = ws_loop(client_ws, &tx, &mut reached_authed).await;
            srv.await.unwrap();
            assert!(reached_authed, "reached_authed must be recorded after CMD_AUTHEN");
            assert!(
                res.is_err(),
                "CMD_HAS_MSG -> CMD_GET_MSG write failure must propagate as Err instead of being swallowed"
            );
            assert!(matches!(
                rx.try_recv().ok(),
                Some(WsSignal::Status(WsStatus::Connected))
            ));
        }
    }

    #[test]
    fn extract_pull_next_cursor_rejects_missing_or_sentinel_one_and_accepts_advancing_cursors() {
        assert!(extract_pull_next_cursor(511, 0, &json!({ "data": { "more": 1 } })).is_none());
        assert!(
            extract_pull_next_cursor(511, 0, &json!({ "data": { "more": 1, "lastActionId": 1 } }))
                .is_none()
        );
        assert!(
            extract_pull_next_cursor(
                511,
                0,
                &json!({ "data": { "more": 1, "lastActionId": "1" } })
            )
            .is_none()
        );
        assert!(
            extract_pull_next_cursor(
                511,
                0,
                &json!({ "data": { "more": 1, "lastId": "-1" } })
            )
            .is_none()
        );

        let (last_id, pre_ids) = extract_pull_next_cursor(
            511,
            0,
            &json!({
                "data": {
                    "more": 1,
                    "queueStatus": {
                        "511_0": { "lastId": "987654321", "ids": ["a", "b"] }
                    }
                }
            }),
        )
        .expect("queueStatus cursor must be extracted");
        assert_eq!(last_id, json!("987654321"));
        assert_eq!(pre_ids, json!(["a", "b"]));

        let (last_id2, _) = extract_pull_next_cursor(
            510,
            1,
            &json!({ "data": { "more": 1, "lastId": 555123 } }),
        )
        .expect("data.lastId cursor must be extracted");
        assert_eq!(last_id2, json!(555123));
    }

    #[tokio::test]
    async fn ws_loop_halts_pull_next_when_more_has_missing_or_repeated_cursor() {
        let (client_io, server_io) = tokio::io::duplex(8192);
        let srv = tokio::spawn(async move {
            let mut server_ws = tokio_tungstenite::accept_async(server_io).await.unwrap();
            let auth_body = json!({ "error_code": 0, "data": { "qCmds": [] } });
            let auth_env = json!({ "encrypt": 0, "data": auth_body.to_string() });
            server_ws
                .send(Message::Binary(encode_frame(CMD_AUTHEN, 0, 1, Some(&auth_env))))
                .await
                .unwrap();

            // 1. Frame with more=1 and NO cursor -> client MUST NOT send pull_next.
            let no_cursor = json!({ "encrypt": 0, "data": { "more": 1, "groupMsgs": [] } });
            server_ws
                .send(Message::Binary(encode_frame(
                    CMD_PULL_MSG_GROUP,
                    0,
                    1,
                    Some(&no_cursor),
                )))
                .await
                .unwrap();

            // 2. Two consecutive frames with the EXACT same cursor -> client sends pull_next ONCE.
            let same_cursor = json!({
                "encrypt": 0,
                "data": { "more": 1, "lastActionId": "424242", "groupMsgs": [] }
            });
            server_ws
                .send(Message::Binary(encode_frame(
                    CMD_PULL_MSG_GROUP,
                    0,
                    1,
                    Some(&same_cursor),
                )))
                .await
                .unwrap();
            server_ws
                .send(Message::Binary(encode_frame(
                    CMD_PULL_MSG_GROUP,
                    0,
                    1,
                    Some(&same_cursor),
                )))
                .await
                .unwrap();

            let mut pull_next_frames = Vec::new();
            while let Ok(Some(Ok(Message::Binary(frame)))) =
                tokio::time::timeout(Duration::from_millis(120), server_ws.next()).await
            {
                if let Some((_, cmd, _, body)) = decode_frame(&frame) {
                    if cmd == CMD_PULL_MSG_GROUP {
                        pull_next_frames.push(body);
                    }
                }
            }
            pull_next_frames
        });

        let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
            .await
            .unwrap();
        let (tx, _rx) = mpsc::unbounded_channel();
        let mut reached_authed = false;
        let _ = tokio::time::timeout(
            Duration::from_millis(250),
            ws_loop(client_ws, &tx, &mut reached_authed),
        )
        .await;
        let frames = srv.await.unwrap();
        assert_eq!(
            frames.len(),
            1,
            "missing cursor must be skipped and duplicate cursor must halt pagination after 1 pull_next: {frames:?}"
        );
        assert_eq!(frames[0].get("lastId"), Some(&json!("424242")));
    }

    #[test]
    fn page_msgs_bucket_and_more_flag_variants_are_recognized() {
        let page_ev = WsEvent {
            cmd: 599,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": { "pageMsgs": [{ "msgId": "oa_1", "uidFrom": "oa_99" }] }
            }),
        };
        assert!(page_ev.has_chat_message_payload());

        assert!(has_more_flag(&json!({ "data": { "more": 1 } })));
        assert!(has_more_flag(&json!({ "data": { "more": true } })));
        assert!(has_more_flag(&json!({ "data": { "more": "1" } })));
        assert!(has_more_flag(&json!({ "data": { "more": "true" } })));
        assert!(!has_more_flag(&json!({ "data": { "more": 0 } })));
        assert!(!has_more_flag(&json!({ "data": { "more": false } })));
        assert!(!has_more_flag(&json!({ "data": { "more": "0" } })));
        assert!(!has_more_flag(&json!({ "data": {} })));
    }

    #[tokio::test]
    async fn ws_loop_handles_close_codes_3000_3001_3003_and_cmd_max_connection() {
        use std::borrow::Cow;
        use tokio_tungstenite::tungstenite::protocol::{frame::coding::CloseCode, CloseFrame};

        for (close_code, reason_txt, expect_expired) in [
            (3000u16, "session_expired", true),
            (3001u16, "read_max_conn", false),
            (3003u16, "kicked_other_client", false),
        ] {
            let (client_io, server_io) = tokio::io::duplex(4096);
            let srv = tokio::spawn(async move {
                let mut server_ws = tokio_tungstenite::accept_async(server_io).await.unwrap();
                server_ws
                    .send(Message::Close(Some(CloseFrame {
                        code: CloseCode::from(close_code),
                        reason: Cow::Borrowed(reason_txt),
                    })))
                    .await
                    .unwrap();
            });
            let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
                .await
                .unwrap();
            let (tx, _rx) = mpsc::unbounded_channel();
            let mut reached_authed = false;
            let outcome = ws_loop(client_ws, &tx, &mut reached_authed).await.unwrap();
            srv.await.unwrap();
            if expect_expired {
                assert_eq!(
                    outcome,
                    WsRunOutcome::Expired {
                        code: 3000,
                        message: reason_txt.to_string(),
                    }
                );
            } else {
                assert_eq!(
                    outcome,
                    WsRunOutcome::Kicked {
                        code: close_code,
                        reason: reason_txt.to_string(),
                    }
                );
            }
        }

        // CMD_MAX_CONNECTION (3000) returns Kicked { code: 3000, reason: "max_connection" }.
        let (client_io, server_io) = tokio::io::duplex(4096);
        let srv = tokio::spawn(async move {
            let mut server_ws = tokio_tungstenite::accept_async(server_io).await.unwrap();
            let env = json!({ "encrypt": 0, "data": {} });
            server_ws
                .send(Message::Binary(encode_frame(
                    CMD_MAX_CONNECTION,
                    0,
                    1,
                    Some(&env),
                )))
                .await
                .unwrap();
        });
        let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
            .await
            .unwrap();
        let (tx, _rx) = mpsc::unbounded_channel();
        let mut reached_authed = false;
        let outcome = ws_loop(client_ws, &tx, &mut reached_authed).await.unwrap();
        srv.await.unwrap();
        assert_eq!(
            outcome,
            WsRunOutcome::Kicked {
                code: CMD_MAX_CONNECTION,
                reason: "max_connection".to_string(),
            }
        );
    }

    #[tokio::test]
    async fn ws_loop_checks_outer_error_code_before_decrypt_and_skips_undecryptable_frames() {
        // 1. Outer error_code on CMD_AUTHEN returns Expired BEFORE decrypting garbage data.
        {
            let (client_io, server_io) = tokio::io::duplex(4096);
            let srv = tokio::spawn(async move {
                let mut server_ws = tokio_tungstenite::accept_async(server_io).await.unwrap();
                let auth_err = json!({
                    "error_code": 600,
                    "error_message": "token expired",
                    "encrypt": 2,
                    "data": "not-decryptable-ciphertext"
                });
                server_ws
                    .send(Message::Binary(encode_frame(
                        CMD_AUTHEN,
                        0,
                        1,
                        Some(&auth_err),
                    )))
                    .await
                    .unwrap();
            });
            let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
                .await
                .unwrap();
            let (tx, _rx) = mpsc::unbounded_channel();
            let mut reached_authed = false;
            let outcome = ws_loop(client_ws, &tx, &mut reached_authed).await.unwrap();
            srv.await.unwrap();
            assert_eq!(
                outcome,
                WsRunOutcome::Expired {
                    code: 600,
                    message: "token expired".to_string(),
                }
            );
        }

        // 2. Non-AUTHEN frames with outer error_code != 0 or bad ciphertext are skipped,
        // never forwarded as raw ciphertext, while valid frames still arrive.
        {
            let (client_io, server_io) = tokio::io::duplex(4096);
            let srv = tokio::spawn(async move {
                let mut server_ws = tokio_tungstenite::accept_async(server_io).await.unwrap();
                let auth_body = json!({ "error_code": 0, "data": { "qCmds": [] } });
                let auth_env = json!({ "encrypt": 0, "data": auth_body.to_string() });
                server_ws
                    .send(Message::Binary(encode_frame(
                        CMD_AUTHEN,
                        0,
                        1,
                        Some(&auth_env),
                    )))
                    .await
                    .unwrap();

                let err_frame = json!({
                    "error_code": 500,
                    "encrypt": 2,
                    "data": "should-not-forward"
                });
                server_ws
                    .send(Message::Binary(encode_frame(
                        CMD_PUSH_MSG_1_1,
                        0,
                        1,
                        Some(&err_frame),
                    )))
                    .await
                    .unwrap();

                let bad_cipher = json!({
                    "error_code": 0,
                    "encrypt": 2,
                    "data": "corrupted_ciphertext_no_key"
                });
                server_ws
                    .send(Message::Binary(encode_frame(
                        CMD_PUSH_MSG_1_1,
                        0,
                        1,
                        Some(&bad_cipher),
                    )))
                    .await
                    .unwrap();

                let good_frame = json!({
                    "error_code": 0,
                    "encrypt": 0,
                    "data": { "msgs": [{ "msgId": "good_1" }] }
                });
                server_ws
                    .send(Message::Binary(encode_frame(
                        CMD_PUSH_MSG_1_1,
                        0,
                        1,
                        Some(&good_frame),
                    )))
                    .await
                    .unwrap();
                server_ws.close(None).await.unwrap();
            });
            let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
                .await
                .unwrap();
            let (tx, mut rx) = mpsc::unbounded_channel();
            let mut reached_authed = false;
            let outcome = ws_loop(client_ws, &tx, &mut reached_authed).await.unwrap();
            srv.await.unwrap();
            assert_eq!(outcome, WsRunOutcome::Disconnected);

            let mut pushed_msgs = Vec::new();
            while let Ok(sig) = rx.try_recv() {
                if let WsSignal::Event(ev) = sig {
                    if ev.cmd == CMD_PUSH_MSG_1_1 {
                        pushed_msgs.push(ev.payload);
                    }
                }
            }
            assert_eq!(pushed_msgs.len(), 1);
            assert_eq!(
                pushed_msgs[0].pointer("/data/msgs/0/msgId"),
                Some(&json!("good_1"))
            );
        }
    }

    #[tokio::test]
    async fn ws_loop_chunks_has_msg_ids_into_batches_of_20_and_paginates_on_bool_or_str_more() {
        let (client_io, server_io) = tokio::io::duplex(16384);
        let srv = tokio::spawn(async move {
            let mut server_ws = tokio_tungstenite::accept_async(server_io).await.unwrap();
            let auth_body = json!({ "error_code": 0, "data": { "qCmds": [] } });
            let auth_env = json!({ "encrypt": 0, "data": auth_body.to_string() });
            server_ws
                .send(Message::Binary(encode_frame(
                    CMD_AUTHEN,
                    0,
                    1,
                    Some(&auth_env),
                )))
                .await
                .unwrap();

            // 45 message IDs -> must be chunked into 3 CMD_GET_MSG frames (20 + 20 + 5).
            let ids: Vec<u64> = (1..=45).collect();
            let has_msg = json!({
                "encrypt": 0,
                "data": { "queueId": "q_batch", "ids": ids }
            });
            server_ws
                .send(Message::Binary(encode_frame(
                    CMD_HAS_MSG,
                    0,
                    1,
                    Some(&has_msg),
                )))
                .await
                .unwrap();

            // Pagination with `more: true` (bool) and `more: "1"` (string) must emit pull_next.
            let pull_bool = json!({
                "encrypt": 0,
                "data": { "more": true, "lastId": "700001", "msgs": [] }
            });
            server_ws
                .send(Message::Binary(encode_frame(
                    CMD_PULL_MSG_1_1,
                    0,
                    1,
                    Some(&pull_bool),
                )))
                .await
                .unwrap();

            let pull_str = json!({
                "encrypt": 0,
                "data": { "more": "1", "lastId": "700002", "msgs": [] }
            });
            server_ws
                .send(Message::Binary(encode_frame(
                    CMD_PULL_MSG_1_1,
                    0,
                    1,
                    Some(&pull_str),
                )))
                .await
                .unwrap();

            let mut get_msg_batches = Vec::new();
            let mut pull_nexts = Vec::new();
            while let Ok(Some(Ok(Message::Binary(frame)))) =
                tokio::time::timeout(Duration::from_millis(150), server_ws.next()).await
            {
                if let Some((_, cmd, _, body)) = decode_frame(&frame) {
                    if cmd == CMD_GET_MSG {
                        get_msg_batches.push(body);
                    } else if cmd == CMD_PULL_MSG_1_1 {
                        pull_nexts.push(body);
                    }
                }
            }
            (get_msg_batches, pull_nexts)
        });

        let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
            .await
            .unwrap();
        let (tx, _rx) = mpsc::unbounded_channel();
        let mut reached_authed = false;
        let _ = tokio::time::timeout(
            Duration::from_millis(300),
            ws_loop(client_ws, &tx, &mut reached_authed),
        )
        .await;
        let (get_msg_batches, pull_nexts) = srv.await.unwrap();

        let batch_lens: Vec<usize> = get_msg_batches
            .iter()
            .map(|b| b["ids"].as_array().map(Vec::len).unwrap_or(0))
            .collect();
        assert_eq!(batch_lens, vec![20, 20, 5]);
        assert_eq!(get_msg_batches[0]["queueId"], json!("q_batch"));
        assert_eq!(get_msg_batches[2]["ids"][4], json!(45));

        assert_eq!(pull_nexts.len(), 2);
        assert_eq!(pull_nexts[0]["lastId"], json!("700001"));
        assert_eq!(pull_nexts[1]["lastId"], json!("700002"));
    }

    #[tokio::test]
    async fn ws_loop_reuses_persisted_cursors_on_auth_and_emits_cursor_updates_and_reset() {
        let (client_io, server_io) = tokio::io::duplex(32 * 1024);
        let srv = tokio::spawn(async move {
            let mut server_ws = tokio_tungstenite::accept_async(server_io).await.unwrap();
            let auth_inner = json!({
                "error_code": 0,
                "data": {
                    "qCmds": [
                        { "cmd": 510, "subCmd": 0 },
                        { "cmd": 519, "subCmd": 0 }
                    ]
                }
            });
            let auth = json!({
                "encrypt": 0,
                "data": auth_inner.to_string(),
            });
            server_ws
                .send(Message::Binary(encode_frame(CMD_AUTHEN, 0, 1, Some(&auth))))
                .await
                .unwrap();

            // Capture the 2 initial pull frames sent by client
            let mut initial_pulls = Vec::new();
            for _ in 0..2 {
                if let Some(Ok(Message::Binary(frame))) = server_ws.next().await {
                    if let Some((_, cmd, sub, body)) = decode_frame(&frame) {
                        initial_pulls.push((cmd, sub, body));
                    }
                }
            }

            // Send offline pull response advancing 510_0 cursor
            let pull_resp = json!({
                "encrypt": 0,
                "data": {
                    "more": 0,
                    "lastActionId": "990022",
                    "queueStatus": {
                        "510_0": { "lastId": "990022", "ids": ["a1", "a2"] }
                    },
                    "msgs": []
                }
            });
            server_ws
                .send(Message::Binary(encode_frame(
                    CMD_PULL_MSG_1_1,
                    0,
                    1,
                    Some(&pull_resp),
                )))
                .await
                .unwrap();

            // Send resetLastActionId frame on 510_0
            let reset_resp = json!({
                "encrypt": 0,
                "data": {
                    "more": 0,
                    "resetLastActionId": "999999",
                    "msgs": []
                }
            });
            server_ws
                .send(Message::Binary(encode_frame(
                    CMD_PULL_MSG_1_1,
                    0,
                    1,
                    Some(&reset_resp),
                )))
                .await
                .unwrap();

            initial_pulls
        });

        let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
            .await
            .unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let mut reached_authed = false;
        let mut cursors = HashMap::new();
        cursors.insert(
            "510_0".to_string(),
            WsQueueCursor {
                last_id: json!("880011"),
                pre_ids: vec![json!("p1"), json!("p2")],
            },
        );
        cursors.insert(
            "519_0".to_string(),
            WsQueueCursor {
                last_id: json!("770011"),
                pre_ids: vec![json!("ignored")],
            },
        );

        let (_cmd_tx, mut cmd_rx) = mpsc::unbounded_channel();
        let _ = tokio::time::timeout(
            Duration::from_millis(300),
            ws_loop_with_cursors(client_ws, &tx, &mut cmd_rx, &mut reached_authed, &mut cursors),
        )
        .await;
        let initial_pulls = srv.await.unwrap();

        let p510 = initial_pulls.iter().find(|(c, _, _)| *c == 510).unwrap();
        assert_eq!(p510.2["lastId"], json!(880011));
        assert_eq!(p510.2["preIds"], json!(["p1", "p2"]));

        // `519` is in `none_ids_queue`, so it MUST always send lastId=1, preIds=[]
        let p519 = initial_pulls.iter().find(|(c, _, _)| *c == 519).unwrap();
        assert_eq!(p519.2["lastId"], json!(1));
        assert_eq!(p519.2["preIds"], json!([]));

        let mut cursor_events: Vec<(String, WsQueueCursor)> = Vec::new();
        let mut saw_reset = false;
        while let Ok(sig) = rx.try_recv() {
            match sig {
                WsSignal::QueueCursor { queue_key, cursor } => {
                    cursor_events.push((queue_key, cursor));
                }
                WsSignal::ResetQueueCursors => {
                    saw_reset = true;
                }
                _ => {}
            }
        }
        // First pull advances 510_0 to 990022 with pre_ids merged, then resetLastActionId
        // MUST anchor 510_0 at 999999 (matching Zalo PC `T.resetId(+r.resetLastActionId)`)
        // instead of clearing all cursors back to empty / lastId=1!
        assert!(!saw_reset, "resetLastActionId must NOT emit ResetQueueCursors wipe");
        assert!(cursor_events.len() >= 2);
        assert_eq!(cursor_events[0].0, "510_0");
        assert_eq!(cursor_events[0].1.last_id, json!(990022));
        assert!(cursor_events[0].1.pre_ids.contains(&json!("a1")));
        assert!(cursor_events[0].1.pre_ids.contains(&json!("a2")));

        let last_ev = cursor_events.last().unwrap();
        assert_eq!(last_ev.0, "510_0");
        assert_eq!(last_ev.1.last_id, json!(999999));
        assert!(last_ev.1.pre_ids.is_empty());
        assert_eq!(cursors.get("510_0").unwrap().last_id, json!(999999));
        // Other queues must stay intact (never globally cleared)
        assert!(cursors.contains_key("519_0"));
    }

    #[test]
    fn live_push_queue_status_advances_cursors_monotonically_and_detects_overflow() {
        let mut cursors: HashMap<String, WsQueueCursor> = HashMap::new();
        cursors.insert(
            "510_0".to_string(),
            WsQueueCursor {
                last_id: json!(1000),
                pre_ids: vec![json!(999)],
            },
        );
        cursors.insert(
            "511_0".to_string(),
            WsQueueCursor {
                last_id: json!(5000),
                pre_ids: vec![],
            },
        );

        // Live push frame (CMD_PUSH_MSG_1_1 = 501) carrying multi-key queueStatus:
        // - 510_0 advances to 1050 with new IDs
        // - 511_0 has stale out-of-order 4900 (MUST NOT regress below 5000!)
        let live_push = json!({
            "data": {
                "queueStatus": {
                    "510_0": { "lastId": "1050", "ids": ["1049", "1050"] },
                    "511_0": { "lastId": 4900, "ids": [] }
                }
            }
        });
        let (updates, overflow) =
            update_queue_cursors_from_payload(CMD_PUSH_MSG_1_1, 0, &live_push, &mut cursors);
        assert!(!overflow);
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].0, "510_0");
        assert_eq!(updates[0].1.last_id, json!(1050));
        assert_eq!(
            updates[0].1.pre_ids,
            vec![json!(999), json!(1049), json!(1050)]
        );
        assert_eq!(cursors["511_0"].last_id, json!(5000));

        // Eviction flag (`evict: 1`) triggers QueueOverflow signal
        let evict_push = json!({
            "data": {
                "queueStatus": {
                    "511_0": { "lastId": 5200, "ids": [5200], "evict": 1 }
                }
            }
        });
        let (updates2, overflow2) =
            update_queue_cursors_from_payload(CMD_PUSH_MSG_GROUP, 0, &evict_push, &mut cursors);
        assert!(overflow2);
        assert_eq!(updates2.len(), 1);
        assert_eq!(cursors["511_0"].last_id, json!(5200));
    }

    #[test]
    fn sync2_ack_normalization_and_cmd_scoped_delivery_preserve_inner_errors() {
        // 1. Two-level stringified JSON `data` unwraps cleanly (encrypt=0 inner envelope)
        let raw = json!({
            "error_code": 0,
            "encrypt": 0,
            "data": "{\"error_code\":211,\"error_message\":\"Mobile not support\",\"data\":\"{\\\"reqId\\\":\\\"req_100001\\\"}\"}"
        });
        let unwrapped = unwrap_data_str(raw);
        let normalized = normalize_sync2_ack_payload(&unwrapped);
        assert_eq!(normalized.get("error_code").and_then(Value::as_i64), Some(211));
        assert_eq!(
            extract_ws_req_id(&normalized).as_deref(),
            Some("req_100001")
        );

        // 2. A fire-and-forget cmd 591 (dispose) ACK must NEVER resolve a pending cmd 590 (request)
        let mut pending: HashMap<String, (u16, tokio::sync::oneshot::Sender<Result<Value>>)> =
            HashMap::new();
        let (tx_req, mut rx_req) = tokio::sync::oneshot::channel();
        pending.insert("req_100001".to_string(), (CMD_SYNC2_REQUEST, tx_req));

        let dispose_ack = json!({ "error_code": 0, "data": { "reqId": "req_999999" } });
        deliver_pending_ack(&mut pending, CMD_SYNC2_ACK_DELETE, &dispose_ack);
        assert!(
            pending.contains_key("req_100001"),
            "cmd 591 ACK must not consume pending cmd 590 waiter"
        );
        assert!(rx_req.try_recv().is_err());

        // 3. Matching cmd 590 ACK with inner 211 resolves the waiter with real error_code=211
        deliver_pending_ack(&mut pending, CMD_SYNC2_REQUEST, &unwrapped);
        assert!(pending.is_empty());
        let delivered = rx_req.try_recv().unwrap().unwrap();
        assert_eq!(delivered.get("error_code").and_then(Value::as_i64), Some(211));
    }

    #[test]
    fn deliver_pending_ack_prunes_closed_waiters_so_single_live_waiter_resolves() {
        let mut pending: HashMap<String, (u16, tokio::sync::oneshot::Sender<Result<Value>>)> =
            HashMap::new();
        let (dead_tx, dead_rx) = tokio::sync::oneshot::channel();
        drop(dead_rx);
        pending.insert("req_timed_out".to_string(), (CMD_SYNC2_REQUEST, dead_tx));

        let (live_tx, mut live_rx) = tokio::sync::oneshot::channel();
        pending.insert("req_live".to_string(), (CMD_SYNC2_REQUEST, live_tx));

        // Server ACK without reqId must prune `req_timed_out` and deliver to `req_live`.
        let ack_without_req_id = json!({
            "error_code": 0,
            "data": { "status": "ok" }
        });
        deliver_pending_ack(&mut pending, CMD_SYNC2_REQUEST, &ack_without_req_id);
        assert!(pending.is_empty());
        let delivered = live_rx
            .try_recv()
            .expect("live waiter must receive reqId-less ACK")
            .expect("ACK payload should be Ok");
        assert_eq!(delivered["data"]["status"], json!("ok"));
    }

    #[tokio::test]
    async fn ws_loop_skips_abandoned_outbound_commands_after_auth() {
        let (client_io, server_io) = tokio::io::duplex(32 * 1024);
        let srv = tokio::spawn(async move {
            let mut server_ws = tokio_tungstenite::accept_async(server_io).await.unwrap();
            let auth_inner = json!({
                "error_code": 0,
                "data": { "qCmds": [] }
            });
            let auth = json!({
                "encrypt": 0,
                "data": auth_inner.to_string(),
            });
            server_ws
                .send(Message::Binary(encode_frame(CMD_AUTHEN, 0, 1, Some(&auth))))
                .await
                .unwrap();

            let mut received_sync2_reqs = Vec::new();
            while let Ok(Some(Ok(Message::Binary(frame)))) =
                tokio::time::timeout(Duration::from_millis(150), server_ws.next()).await
            {
                if let Some((_, cmd, _, body)) = decode_frame(&frame) {
                    if cmd == CMD_SYNC2_REQUEST {
                        received_sync2_reqs.push(body.clone());
                        let ack = json!({
                            "encrypt": 0,
                            "data": json!({
                                "error_code": 0,
                                "data": { "reqId": body["reqId"].clone() }
                            }).to_string(),
                        });
                        server_ws
                            .send(Message::Binary(encode_frame(
                                CMD_SYNC2_REQUEST,
                                0,
                                1,
                                Some(&ack),
                            )))
                            .await
                            .unwrap();
                    }
                }
            }
            received_sync2_reqs
        });

        let (client_ws, _) = tokio_tungstenite::client_async("ws://localhost/", client_io)
            .await
            .unwrap();
        let (tx, _rx) = mpsc::unbounded_channel();
        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel();

        // Queue a timed-out/abandoned cmd 590 (receiver dropped before WS authed)
        let (stale_ack_tx, stale_ack_rx) = tokio::sync::oneshot::channel();
        drop(stale_ack_rx);
        let stale_body = json!({ "reqId": "req_abandoned" });
        cmd_tx
            .send(WsOutboundCommand {
                frame: encode_frame(CMD_SYNC2_REQUEST, 0, 1, Some(&stale_body)),
                req_id: Some("req_abandoned".to_string()),
                ack_tx: Some(stale_ack_tx),
            })
            .unwrap();

        // Queue a live cmd 590 whose waiter is still listening
        let (live_ack_tx, live_ack_rx) = tokio::sync::oneshot::channel();
        let live_body = json!({ "reqId": "req_live_590" });
        cmd_tx
            .send(WsOutboundCommand {
                frame: encode_frame(CMD_SYNC2_REQUEST, 0, 1, Some(&live_body)),
                req_id: Some("req_live_590".to_string()),
                ack_tx: Some(live_ack_tx),
            })
            .unwrap();

        let mut reached_authed = false;
        let mut cursors = HashMap::new();
        let _ = tokio::time::timeout(
            Duration::from_millis(250),
            ws_loop_with_cursors(client_ws, &tx, &mut cmd_rx, &mut reached_authed, &mut cursors),
        )
        .await;

        let received = srv.await.unwrap();
        assert_eq!(received.len(), 1, "abandoned cmd=590 must never be transmitted");
        assert_eq!(received[0]["reqId"], json!("req_live_590"));
        let ack_val = live_ack_rx.await.unwrap().unwrap();
        assert_eq!(ack_val["data"]["reqId"], json!("req_live_590"));
    }
}
