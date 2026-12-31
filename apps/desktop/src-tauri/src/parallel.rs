//! Narrow, request/response protocol for a single already authenticated profile.
//! The parent's pipe determines the owner. No session, generic IPC name or DB path
//! is accepted from the renderer or transferred to the other profile.
mod download;

use crate::{
    background::{
        emit_reply, read_bounded_line, Headless, PipeLine, Workers, MAX_REPLY_LINE_BYTES,
        MAX_REQUEST_LINE_BYTES,
    },
    commands::{chat, media},
    profiles::Profiles,
    AppState,
};
use base64::{engine::general_purpose::STANDARD as B64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::Write,
    path::Path,
    process::ChildStdin,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::{oneshot, Semaphore};
use zalo_core::chat::{FolderFilter, MessageDto, ThreadDto};
use zalo_core::media_vault::sniff_mime_from_bytes;

const MAX_PARALLEL_MEDIA_BYTES: usize = 4 * 1024 * 1024;

const REQUEST: &str = "teza-inbox:request:";
const RESPONSE: &str = "teza-inbox:reply:";
const OFFLINE: &str = "PROFILE_OFFLINE";
const STALE: &str = "PROFILE_CHANGED";
const LOCKED: &str = "PROFILE_LOCKED";
type Reply = Result<Value, String>;

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Query {
    Present {
        bounds: Option<crate::account_window::Frame>,
        target: Option<crate::account_window::Destination>,
        #[serde(default)]
        chrome: Option<crate::account_window::WorkspaceChrome>,
    },
    Chrome {
        chrome: crate::account_window::WorkspaceChrome,
    },
    Conceal,
    List,
    Resolve {
        thread: String,
    },
    Send {
        epoch: u64,
        thread: String,
        text: String,
        #[serde(default)]
        reply_to: Option<String>,
    },
    SendFile {
        epoch: u64,
        thread: String,
        path: String,
        #[serde(default)]
        caption: String,
    },
    React {
        epoch: u64,
        thread: String,
        msg_id: String,
        emoji: String,
    },
    Read {
        epoch: u64,
        thread: String,
    },
    Page {
        epoch: u64,
        thread: String,
        before: Option<(i64, String)>,
        #[serde(default)]
        local_only: bool,
    },
    Media {
        epoch: u64,
        thread: String,
        msg_id: String,
        #[serde(default)]
        thumb: bool,
    },
    Audio {
        epoch: u64,
        thread: String,
        msg_id: String,
    },
    OpenFile {
        epoch: u64,
        thread: String,
        msg_id: String,
        #[serde(default)]
        open: bool,
    },
    Recall {
        epoch: u64,
        thread: String,
        msg_id: String,
    },
    Stickers {
        #[serde(default)]
        keyword: Option<String>,
    },
    SendSticker {
        epoch: u64,
        thread: String,
        sticker_id: u64,
        cate_id: u64,
        sticker_type: u64,
    },
    Gifs {
        #[serde(default)]
        keyword: String,
    },
    KlipyGifs {
        epoch: u64,
        keyword: String,
        locale: String,
    },
    SendGif {
        epoch: u64,
        thread: String,
        gif_url: String,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        preview_url: Option<String>,
        #[serde(default)]
        width: Option<u32>,
        #[serde(default)]
        height: Option<u32>,
    },
}

#[derive(Serialize, Deserialize)]
struct Request {
    id: u64,
    query: Query,
}
#[derive(Serialize, Deserialize)]
struct Response {
    id: u64,
    reply: Reply,
}

fn response_line(id: u64, reply: Reply) -> String {
    let error = match serde_json::to_string(&Response { id, reply }) {
        Ok(data) if RESPONSE.len() + data.len() < MAX_REPLY_LINE_BYTES => {
            return format!("{RESPONSE}{data}");
        }
        Ok(_) => "PROFILE_REPLY_TOO_LARGE",
        Err(_) => "ENCODE_FAILED",
    };
    // Keep the original request ID even if the full payload cannot cross the pipe.
    let fallback = json!({"id": id, "reply": {"Err": error}});
    format!("{RESPONSE}{fallback}")
}

fn request_timeout(query: &Query) -> Duration {
    match query {
        Query::SendFile { .. } | Query::OpenFile { .. } => Duration::from_secs(300),
        _ => Duration::from_secs(35),
    }
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>;

pub struct Client {
    tx: std::sync::mpsc::SyncSender<String>,
    next: AtomicU64,
    pending: Pending,
}

struct Ticket<'a>(&'a Pending, u64);
impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.0.lock() {
            map.remove(&self.1);
        }
    }
}
impl Client {
    pub fn start(mut input: ChildStdin) -> std::io::Result<Arc<Self>> {
        let (tx, rx) = std::sync::mpsc::sync_channel::<String>(24);
        std::thread::Builder::new()
            .name("teza-inbox-write".into())
            .spawn(move || {
                for data in rx {
                    if writeln!(input, "{REQUEST}{data}").is_err() {
                        break;
                    }
                }
            })?;
        Ok(Arc::new(Self {
            tx,
            next: AtomicU64::new(1),
            pending: Default::default(),
        }))
    }
    pub fn disconnect(&self) {
        if let Ok(mut map) = self.pending.lock() {
            map.clear();
        }
    }
    pub fn accept(&self, line: &str) -> bool {
        let Some(body) = line.strip_prefix(RESPONSE) else {
            return false;
        };
        if let Ok(response) = serde_json::from_str::<Response>(body) {
            if let Ok(mut map) = self.pending.lock() {
                if let Some(waiting) = map.remove(&response.id) {
                    let _ = waiting.send(response.reply);
                }
            }
        }
        true
    }
    pub async fn ask(&self, query: Query) -> Reply {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let mut map = self.pending.lock().map_err(|_| OFFLINE)?;
            if map.len() >= 24 {
                return Err("PROFILE_BUSY".into());
            }
            map.insert(id, tx);
        }
        let _cleanup = Ticket(&self.pending, id);
        let timeout = request_timeout(&query);
        let data = serde_json::to_string(&Request { id, query }).map_err(|_| "ENCODE_FAILED")?;
        if REQUEST.len() + data.len() >= MAX_REQUEST_LINE_BYTES {
            return Err("PROFILE_REQUEST_TOO_LARGE".into());
        }
        self.tx.try_send(data).map_err(|err| match err {
            std::sync::mpsc::TrySendError::Full(_) => "PROFILE_BUSY",
            std::sync::mpsc::TrySendError::Disconnected(_) => OFFLINE,
        })?;
        tokio::time::timeout(timeout, rx)
            .await
            .map_err(|_| "PROFILE_TIMEOUT")?
            .map_err(|_| OFFLINE)?
    }
}

pub fn serve(app: AppHandle) {
    // Reading the initial profile key already consumed exactly one line.
    let permits = Arc::new(Semaphore::new(24));
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        loop {
            let line = match read_bounded_line(&mut stdin, MAX_REQUEST_LINE_BYTES) {
                Ok(PipeLine::Line(s)) => s,
                Ok(PipeLine::Skipped) => continue,
                Ok(PipeLine::Eof) | Err(_) => break,
            };
            let Some(body) = line.strip_prefix(REQUEST) else {
                continue;
            };
            let Ok(Request { id, query }) = serde_json::from_str::<Request>(body) else {
                continue;
            };
            let handle = app.clone();
            let sem = permits.clone();
            tauri::async_runtime::spawn(async move {
                let permit = sem.try_acquire_owned();
                // A busy profile must still be able to hide or refresh chrome badges on a tab switch.
                let reply = if permit.is_ok()
                    || matches!(query, Query::Conceal | Query::Chrome { .. })
                {
                    execute(&handle, query).await
                } else {
                    Err("PROFILE_BUSY".into())
                };
                // Keep the permit while waiting so blocked writes cannot accumulate
                // an unbounded number of media responses.
                if !emit_reply(response_line(id, reply)).await {
                    handle.exit(1);
                }
                drop(permit);
            });
        }
        app.exit(0);
    });
}

fn require_epoch(current: u64, expected: u64) -> Result<(), String> {
    if current == expected {
        Ok(())
    } else {
        Err(STALE.into())
    }
}

fn validate_text(text: &str) -> Result<(), String> {
    if text.trim().is_empty() || text.chars().count() > 4000 {
        return Err("INVALID_TEXT".into());
    }
    Ok(())
}

pub(crate) fn visible(t: &ThreadDto) -> bool {
    !t.is_hidden && !t.is_archived
}
// Only a retained original may expose media. A deletion or a recall with
// retention disabled can still have a stale thumbnail in older stores.
fn retained(m: &MessageDto) -> bool {
    !m.is_recalled
        || m.attachment_url.is_some()
        || m.attachment_name.is_some()
        || m.quote.is_some()
        || !matches!(
            m.text.trim(),
            "" | "[Tin nhắn đã thu hồi]"
                | "[Tin nhắn đã bị xóa]"
                | "Tin nhắn đã được thu hồi"
                | "[Message recalled]"
        )
}

fn entry(t: ThreadDto) -> Value {
    json!({"id":t.id,"title":if t.alias.trim().is_empty(){t.title}else{t.alias},
        "kind":t.kind,"preview":t.last_preview,"ts":t.last_ts,"unread":t.unread_count,
        "pinned":t.is_pinned,"muted":t.is_muted,"avatar":t.avatar})
}

pub(crate) fn check_headless_unlocked(app: &AppHandle) -> Result<(), String> {
    if app.try_state::<Headless>().is_some() {
        let s = app.state::<AppState>();
        if crate::commands::settings::is_passcode_enabled_on_disk(&s.paths.root) {
            return Err(LOCKED.into());
        }
    }
    Ok(())
}

pub(crate) async fn session_epoch(app: &AppHandle) -> Result<u64, String> {
    let s = app.state::<AppState>();
    chat::ensure_not_passcode_locked(&s.passcode_locked).map_err(|_| LOCKED)?;
    // An inactive passcode-protected profile needs its own unlock screen.
    check_headless_unlocked(app)?;
    let session = s.session.lock().await;
    if !session.is_authenticated() {
        return Err(OFFLINE.into());
    }
    Ok(s.account.current_epoch())
}

async fn execute(app: &AppHandle, query: Query) -> Reply {
    // Hiding and badge sync must work even if the worker was locked while visible.
    match query {
        Query::Conceal => {
            crate::account_window::conceal(app)?;
            return Ok(Value::Null);
        }
        Query::Chrome { chrome } => {
            crate::account_window::update_chrome(app, chrome)?;
            return Ok(Value::Null);
        }
        _ => {}
    }
    let current = session_epoch(app).await?;
    let s = app.state::<AppState>();
    let result = match query {
        Query::Conceal | Query::Chrome { .. } => unreachable!(),
        Query::Present {
            bounds,
            target,
            chrome,
        } => {
            if let Some(dest) = &target {
                require_epoch(current, dest.epoch)?;
                check_thread(&s, &dest.thread).await?;
            }
            crate::account_window::present(app, bounds, target, chrome)?;
            Value::Null
        }
        Query::Resolve { thread } => {
            check_thread(&s, &thread).await?;
            json!({"thread":thread,"epoch":current})
        }
        Query::List => {
            let list = chat::threads_list(app.state(), FolderFilter::All).await?;
            let rows: Vec<_> = list.into_iter().filter(visible).map(entry).collect();
            json!({"epoch":current,"rows":rows})
        }
        Query::Send {
            epoch,
            thread,
            text,
            reply_to,
        } => {
            require_epoch(current, epoch)?;
            validate_text(&text)?;
            let reply_id = reply_to
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let msg = if let Some(quoted_id) = reply_id {
                chat::send_quote_at_epoch(
                    app.clone(),
                    app.state(),
                    thread,
                    text,
                    quoted_id,
                    None,
                    None,
                    None,
                    None,
                    None,
                    Some(epoch),
                )
                .await
                .map_err(|_| "SEND_FAILED")?
            } else {
                chat::send_text_at_epoch(
                    app.clone(),
                    app.state(),
                    thread,
                    text,
                    None,
                    None,
                    None,
                    Some(epoch),
                )
                .await
                .map_err(|_| "SEND_FAILED")?
            };
            json!({"id":msg.msg_id})
        }
        Query::SendFile {
            epoch,
            thread,
            path,
            caption,
        } => {
            require_epoch(current, epoch)?;
            check_thread(&s, &thread).await?;
            check_headless_unlocked(app)?;
            if caption.chars().count() > 4000 {
                return Err("INVALID_TEXT".into());
            }
            {
                let mut approved = s
                    .approved_attachment_paths
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                media::record_approved_attachment_path(&mut approved, Path::new(&path));
            }
            let msg = media::message_send_attachment_path(
                app.clone(),
                app.state(),
                thread,
                path,
                caption,
                None,
                None,
                None,
                None,
                Some(epoch),
            )
            .await
            .map_err(|_| "SEND_FAILED")?;
            json!({"id":msg.msg_id})
        }
        Query::React {
            epoch,
            thread,
            msg_id,
            emoji,
        } => {
            require_epoch(current, epoch)?;
            let updated =
                chat::react_at_epoch(app.clone(), app.state(), thread, msg_id, emoji, Some(epoch))
                    .await
                    .map_err(|_| "REACT_FAILED")?;
            let reactions: Vec<_> = updated
                .reactions
                .into_iter()
                .map(|r| json!({"emoji": r.emoji, "count": r.count, "me": r.me}))
                .collect();
            json!({"reactions": reactions})
        }
        Query::Read { epoch, thread } => {
            require_epoch(current, epoch)?;
            chat::mark_read_at_epoch(app.clone(), app.state(), thread, Some(epoch))
                .await
                .map_err(|_| "READ_FAILED")?;
            Value::Null
        }
        Query::Page {
            epoch,
            thread,
            before,
            local_only,
        } => {
            require_epoch(current, epoch)?;
            check_thread(&s, &thread).await?;
            let (ts, id) = before.map_or((None, None), |(ts, id)| (Some(ts), Some(id)));
            // Live refreshes are authoritative local reads. Never pull a deleted
            // page back from the network simply because its local cache is empty.
            let (messages, more) = if local_only {
                let reader = s.store_reader.read().await.clone();
                let tid = thread.clone();
                let mut rows = tokio::task::spawn_blocking(move || {
                    reader
                        .load_messages_before(&tid, ts, id.as_deref(), 51)
                        .map_err(|e| e.to_string())
                })
                .await
                .map_err(|e| e.to_string())??;
                let more = rows.len() > 50;
                if more {
                    rows.remove(0);
                }
                (rows, more)
            } else {
                let page = chat::messages_load(
                    app.clone(),
                    app.state(),
                    thread.clone(),
                    ts,
                    id,
                    Some(50),
                    Some(false),
                )
                .await?;
                (page.messages, page.has_more)
            };
            check_thread(&s, &thread).await?;
            let mut messages = messages;
            let mut sources = HashMap::new();
            // A quoted message can be outside the page currently loaded.
            if messages.iter().any(|m| m.quote.is_some()) {
                let reader = s.store_reader.read().await.clone();
                let tid = thread.clone();
                (messages, sources) = tokio::task::spawn_blocking(move || {
                    for message in &mut messages {
                        if let Some(q) = &message.quote {
                            match reader.get_message(&tid, &q.msg_id) {
                                Ok(Some(m)) if !m.is_recalled => {
                                    // Reuse the existing local lookup for off-page quotes.
                                    // Do not include attachment data or nested quotations.
                                    sources.insert(q.msg_id.clone(), json!({
                                        "senderId": m.sender_id, "sender": m.sender_name,
                                        "outgoing": m.is_outgoing, "type": m.msg_type,
                                        "text": m.text.chars().take(160).collect::<String>(),
                                    }));
                                }
                                Ok(None) => {}
                                _ => message.quote = None,
                            }
                        }
                    }
                    (messages, sources)
                })
                .await
                .map_err(|e| e.to_string())?;
                check_thread(&s, &thread).await?;
            }
            let rows: Vec<_> = messages
                .into_iter()
                .filter(|m| m.thread_id == thread)
                .map(|m| {
                    let keep = retained(&m);
                    let quote = if !keep {
                        None
                    } else {
                        m.quote.map(|q| {
                            let text = if !q.snippet.trim().is_empty() {
                                q.snippet
                            } else {
                                q.attachment_name.unwrap_or_default()
                            };
                            json!({
                                "msgId": q.msg_id,
                                "sender": q.sender_name,
                                "text": text,
                                "thumb": q.thumb_url,
                                "source": sources.get(&q.msg_id),
                            })
                        })
                    };
                    let reactions: Vec<_> = if m.is_recalled {
                        Vec::new()
                    } else {
                        m.reactions
                            .into_iter()
                            .map(|r| json!({"emoji": r.emoji, "count": r.count, "me": r.me}))
                            .collect()
                    };
                    json!({
                        "id": m.msg_id,
                        "ts": m.ts,
                        "outgoing": m.is_outgoing,
                        "sender": m.sender_name,
                        "senderId": m.sender_id,
                        "recalled": m.is_recalled,
                        "text": if keep { m.text } else { String::new() },
                        "type": m.msg_type,
                        "file": if !keep { None } else { m.attachment_name },
                        "url": if !keep { None } else { m.attachment_url },
                        "thumb": if !keep { None } else { m.thumb_url },
                        "quote": quote,
                        "reactions": reactions,
                        "durationMs": if !keep { None } else { m.duration_ms },
                        "ttl": m.ttl_ms,
                    })
                })
                .collect();
            json!({"messages":rows,"more":more})
        }
        Query::Media {
            epoch,
            thread,
            msg_id,
            thumb,
        } => {
            require_epoch(current, epoch)?;
            check_thread(&s, &thread).await?;
            let data_url = load_message_media_data_url(&s, &thread, &msg_id, thumb).await?;
            json!({"dataUrl": data_url})
        }
        Query::Audio {
            epoch,
            thread,
            msg_id,
        } => {
            require_epoch(current, epoch)?;
            check_thread(&s, &thread).await?;
            let data_url = load_message_audio_data_url(&s, &thread, &msg_id).await?;
            json!({"dataUrl": data_url})
        }
        Query::OpenFile {
            epoch,
            thread,
            msg_id,
            open,
        } => {
            require_epoch(current, epoch)?;
            check_thread(&s, &thread).await?;
            check_headless_unlocked(app)?;
            download_and_open_parallel_file(&s, &thread, &msg_id, open).await?
        }
        Query::Recall {
            epoch,
            thread,
            msg_id,
        } => {
            require_epoch(current, epoch)?;
            check_thread(&s, &thread).await?;
            check_headless_unlocked(app)?;
            chat::message_recall(app.clone(), app.state(), thread, msg_id)
                .await
                .map_err(|_| "RECALL_FAILED")?;
            json!({"recalled": true})
        }
        Query::Stickers { keyword } => {
            let kw = keyword.as_deref().map(str::trim).unwrap_or("");
            let mut items = if kw.is_empty() {
                chat::stickers_list(app.state()).await?
            } else {
                chat::stickers_search(app.clone(), app.state(), kw.to_owned()).await?
            };
            items.truncate(60);
            json!({"items": items})
        }
        Query::SendSticker {
            epoch,
            thread,
            sticker_id,
            cate_id,
            sticker_type,
        } => {
            require_epoch(current, epoch)?;
            check_thread(&s, &thread).await?;
            check_headless_unlocked(app)?;
            let msg = chat::message_send_sticker(
                app.clone(),
                app.state(),
                thread,
                sticker_id,
                cate_id,
                sticker_type,
            )
            .await
            .map_err(|_| "SEND_FAILED")?;
            json!({"id": msg.msg_id})
        }
        Query::Gifs { keyword } => {
            let mut items = chat::gifs_search(app.state(), keyword.trim().to_owned()).await?;
            items.truncate(36);
            json!({"items": items})
        }
        Query::KlipyGifs { epoch, keyword, locale } => {
            require_epoch(current, epoch)?;
            check_headless_unlocked(app)?;
            let locale = match locale.as_str() {
                "kr" => "kr",
                "us" => "us",
                _ => "vn",
            };
            // Only an explicit source selection uses the owning profile's KLIPY configuration.
            let request = crate::commands::media_library::klipy_browse(
                app.state(), Some("gif".into()), Some(keyword.trim().to_owned()),
                Some(locale.into()), Some(1), Some(24),
            );
            let items = tokio::time::timeout(Duration::from_secs(8), request)
                .await
                .map_err(|_| "GIF_TIMEOUT")?
                .map_err(|e| if e == "KLIPY_NOT_CONFIGURED" { "KLIPY_NOT_CONFIGURED" } else { "GIF_UNAVAILABLE" })?;
            check_headless_unlocked(app)?;
            require_epoch(s.account.current_epoch(), epoch)?;
            let items: Vec<_> = items.into_iter().map(|item| zalo_core::chat::messaging::GifItem {
                id: item.id,
                preview_url: if item.preview_url.is_empty() { item.url.clone() } else { item.preview_url },
                url: item.url,
                title: if item.title.is_empty() { item.slug } else { item.title },
                width: item.width,
                height: item.height,
                category: "KLIPY".into(),
                source: "klipy".into(),
            }).collect();
            json!({"items":items})
        }
        Query::SendGif {
            epoch,
            thread,
            gif_url,
            title,
            preview_url,
            width,
            height,
        } => {
            require_epoch(current, epoch)?;
            check_thread(&s, &thread).await?;
            check_headless_unlocked(app)?;
            let msg = chat::message_send_gif(
                app.clone(),
                app.state(),
                thread,
                gif_url,
                title,
                None,
                None,
                None,
                width,
                height,
                preview_url,
            )
            .await
            .map_err(|_| "SEND_FAILED")?;
            json!({"id": msg.msg_id})
        }
    };
    if session_epoch(app).await? != current {
        return Err(STALE.into());
    }
    Ok(result)
}
async fn load_message_media_data_url(
    s: &AppState,
    thread: &str,
    msg_id: &str,
    prefer_thumb: bool,
) -> Result<String, String> {
    let msg = {
        let store = s.store.lock().await;
        store
            .get_message_by_ids(thread, msg_id, None)
            .map_err(|_| "MEDIA_UNAVAILABLE")?
            .ok_or("MEDIA_UNAVAILABLE")?
    };
    if !retained(&msg) {
        return Err("MEDIA_UNAVAILABLE".into());
    }
    let candidates: Vec<&str> = if prefer_thumb {
        [msg.thumb_url.as_deref(), msg.attachment_url.as_deref()]
    } else {
        [msg.attachment_url.as_deref(), msg.thumb_url.as_deref()]
    }
    .into_iter()
    .flatten()
    .map(str::trim)
    .filter(|u| !u.is_empty())
    .collect();
    if candidates.is_empty() {
        return Err("MEDIA_UNAVAILABLE".into());
    }

    let vault = s.media_vault.read().await.clone();
    for url in &candidates {
        if let Ok(Some(obj)) = vault.lookup_local_by_url(&s.store, url).await {
            if obj.size_bytes > 0 && (obj.size_bytes as usize) <= MAX_PARALLEL_MEDIA_BYTES {
                let end = obj.size_bytes.saturating_sub(1);
                if let Ok(bytes) = vault.read_range(&obj, 0, end).await {
                    let mime = sniff_mime_from_bytes(&bytes).unwrap_or(obj.mime.as_str());
                    if mime.starts_with("image/") && !mime.eq_ignore_ascii_case("image/svg+xml") {
                        return Ok(format!(
                            "data:{mime};base64,{}",
                            B64_STANDARD.encode(&bytes)
                        ));
                    }
                }
            }
        }
    }

    // Never re-fetch a recalled attachment from the network.
    if msg.is_recalled {
        return Err("MEDIA_UNAVAILABLE".into());
    }
    let sess_snapshot = {
        let sess = s.session.lock().await;
        sess.clone_shallow()
    };
    for url in &candidates {
        if let Ok(data_url) = sess_snapshot
            .download_media_data_url(url, MAX_PARALLEL_MEDIA_BYTES)
            .await
        {
            if data_url.starts_with("data:image/")
                && !data_url
                    .get(..19)
                    .is_some_and(|p| p.eq_ignore_ascii_case("data:image/svg+xml"))
            {
                return Ok(data_url);
            }
        }
    }
    Err("MEDIA_UNAVAILABLE".into())
}

fn sniff_audio_mime(bytes: &[u8], fallback: &str) -> &'static str {
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        return "audio/mp4";
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"OggS" {
        return "audio/ogg";
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"RIFF" && bytes.len() >= 12 && &bytes[8..12] == b"WAVE" {
        return "audio/wav";
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"\x1a\x45\xdf\xa3" {
        return "audio/webm";
    }
    if bytes.len() >= 3 && &bytes[0..3] == b"ID3" {
        return "audio/mpeg";
    }
    if bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xF0) == 0xF0 {
        return "audio/aac";
    }
    let low = fallback.trim().to_ascii_lowercase();
    if low.contains("ogg") {
        "audio/ogg"
    } else if low.contains("wav") {
        "audio/wav"
    } else if low.contains("webm") {
        "audio/webm"
    } else if low.contains("mpeg") || low.contains("mp3") {
        "audio/mpeg"
    } else if low.contains("aac") {
        "audio/aac"
    } else {
        "audio/mp4"
    }
}

async fn load_message_audio_data_url(
    s: &AppState,
    thread: &str,
    msg_id: &str,
) -> Result<String, String> {
    let msg = {
        let store = s.store.lock().await;
        store
            .get_message_by_ids(thread, msg_id, None)
            .map_err(|_| "MEDIA_UNAVAILABLE")?
            .ok_or("MEDIA_UNAVAILABLE")?
    };
    if !retained(&msg) {
        return Err("MEDIA_UNAVAILABLE".into());
    }
    let url = msg
        .attachment_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .ok_or("MEDIA_UNAVAILABLE")?;

    let vault = s.media_vault.read().await.clone();
    if let Ok(Some(obj)) = vault.lookup_local_by_url(&s.store, url).await {
        if obj.size_bytes > 0 && (obj.size_bytes as usize) <= MAX_PARALLEL_MEDIA_BYTES {
            let end = obj.size_bytes.saturating_sub(1);
            if let Ok(bytes) = vault.read_range(&obj, 0, end).await {
                let mime = sniff_audio_mime(&bytes, &obj.mime);
                return Ok(format!("data:{mime};base64,{}", B64_STANDARD.encode(&bytes)));
            }
        }
    }
    if msg.is_recalled {
        return Err("MEDIA_UNAVAILABLE".into());
    }
    let sess_snapshot = {
        let sess = s.session.lock().await;
        sess.clone_shallow()
    };
    let (bytes, raw_mime) = sess_snapshot
        .download_media_bytes(url, MAX_PARALLEL_MEDIA_BYTES)
        .await
        .map_err(|_| "MEDIA_UNAVAILABLE")?;
    if bytes.is_empty() {
        return Err("MEDIA_UNAVAILABLE".into());
    }
    let mime = sniff_audio_mime(&bytes, &raw_mime);
    Ok(format!("data:{mime};base64,{}", B64_STANDARD.encode(&bytes)))
}

async fn download_and_open_parallel_file(
    s: &AppState,
    thread: &str,
    msg_id: &str,
    open: bool,
) -> Result<Value, String> {
    let (msg, saved_existing) = {
        let store = s.store.lock().await;
        let msg = store
            .get_message_by_ids(thread, msg_id, None)
            .map_err(|_| "MEDIA_UNAVAILABLE")?
            .ok_or("MEDIA_UNAVAILABLE")?;
        let saved = store.get_message_saved_path(thread, msg_id).ok().flatten();
        (msg, saved)
    };
    if !retained(&msg) {
        return Err("MEDIA_UNAVAILABLE".into());
    }

    let dest: std::path::PathBuf = if let Some(existing) = saved_existing
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_file())
    {
        existing
    } else {
        let url = msg
            .attachment_url
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .ok_or("MEDIA_UNAVAILABLE")?;
        let vault = s.media_vault.read().await.clone();
        let cfg = vault.config();
        let dest_dir = media::resolve_auto_download_dir(&cfg, &s.paths);
        tokio::fs::create_dir_all(&dest_dir)
            .await
            .map_err(|_| "DOWNLOAD_FAILED")?;
        let suggested = msg
            .attachment_name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or("teza_attachment");
        let safe_name =
            crate::file_dialog::sanitize_suggested_filename_preserving_ext(suggested, None);
        let staged = tokio::task::spawn_blocking(move || download::Staged::create(&dest_dir))
            .await.map_err(|_| "DOWNLOAD_FAILED")?.map_err(|_| "DOWNLOAD_FAILED")?;
        let size = if let Ok(Some(obj)) = vault.lookup_local_by_url(&s.store, url).await {
            if obj.size_bytes == 0 {
                return Err("MEDIA_UNAVAILABLE".into());
            }
            vault.export_to_path(&obj, &staged.0).await.map_err(|_| "DOWNLOAD_FAILED")?;
            obj.size_bytes
        } else {
            if msg.is_recalled {
                return Err("MEDIA_UNAVAILABLE".into());
            }
            let sess_snapshot = s.session.lock().await.clone_shallow();
            sess_snapshot
                .download_media_to_temp_file(url, &staged.0, |_, _| {})
                .await
                .map_err(|_| "DOWNLOAD_FAILED")?
                .size_bytes
        };
        let final_path = tokio::task::spawn_blocking(move || staged.publish(&safe_name, size))
            .await.map_err(|_| "DOWNLOAD_FAILED")?.map_err(|_| "DOWNLOAD_FAILED")?;

        let display_path = crate::file_dialog::normalize_os_display_path(&final_path)
            .to_string_lossy()
            .into_owned();
        {
            let store = s.store.lock().await;
            let _ = store.set_message_saved_path(thread, msg_id, &display_path);
        }
        final_path
    };

    let dangerous = crate::file_dialog::is_dangerous_executable_ext(&dest);
    let display = crate::file_dialog::normalize_os_display_path(&dest)
        .to_string_lossy()
        .into_owned();
    let target = dest.clone();
    let should_open = open && !dangerous;
    tokio::task::spawn_blocking(move || {
        if should_open {
            crate::file_dialog::open_local_file(&target)
        } else {
            crate::file_dialog::reveal_local_file(&target)
        }
    })
    .await
    .map_err(|_| "OPEN_FAILED")??;
    let status = if should_open {
        "opened"
    } else if dangerous && open {
        "revealed_unsafe"
    } else {
        "revealed"
    };
    Ok(json!({"status": status, "path": display}))
}

#[tauri::command]
pub(crate) async fn parallel_stage_pasted_image(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    data_base64: String,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err(LOCKED.into());
    }
    chat::ensure_not_passcode_locked(&state.passcode_locked)?;
    let raw = data_base64
        .trim()
        .split_once(',')
        .map(|(_, rhs)| rhs)
        .unwrap_or(data_base64.trim());
    if raw.is_empty() || raw.len() > 14 * 1024 * 1024 {
        return Err("INVALID_IMAGE".into());
    }
    let bytes = B64_STANDARD.decode(raw).map_err(|_| "INVALID_IMAGE")?;
    if bytes.is_empty() || bytes.len() > 10 * 1024 * 1024 {
        return Err("INVALID_IMAGE".into());
    }
    let ext = match sniff_mime_from_bytes(&bytes) {
        Some("image/png") => "png",
        Some("image/jpeg") => "jpg",
        Some("image/webp") => "webp",
        Some("image/gif") => "gif",
        _ => return Err("UNSUPPORTED_IMAGE".into()),
    };
    let dir = state.shared_root.join("tmp_paste");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|_| "STAGE_FAILED")?;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    // Prune stale pasted images older than 15 minutes.
    if let Ok(mut rd) = tokio::fs::read_dir(&dir).await {
        let cutoff = std::time::SystemTime::now()
            .checked_sub(Duration::from_secs(900));
        while let Ok(Some(entry)) = rd.next_entry().await {
            if let (Some(cut), Ok(meta)) = (cutoff, entry.metadata().await) {
                if meta.modified().is_ok_and(|m| m < cut) {
                    let _ = tokio::fs::remove_file(entry.path()).await;
                }
            }
        }
    }
    let path = tokio::task::spawn_blocking(move || -> std::io::Result<_> {
        let staged = download::Staged::create(&dir)?;
        std::fs::write(&staged.0, &bytes)?;
        staged.publish(&format!("paste-{now_ms}.{ext}"), bytes.len() as u64)
    }).await.map_err(|_| "STAGE_FAILED")?.map_err(|_| "STAGE_FAILED")?;
    let canonical = {
        let mut approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        media::record_approved_attachment_path(&mut approved, &path)
    };
    Ok(canonical.to_string_lossy().into_owned())
}

async fn check_thread(s: &AppState, id: &str) -> Result<(), String> {
    if !s
        .store
        .lock()
        .await
        .get_thread_by_id(id)
        .ok()
        .flatten()
        .as_ref()
        .is_some_and(visible)
    {
        return Err("THREAD_UNAVAILABLE".into());
    }
    Ok(())
}

pub(crate) async fn query_profile_internal(app: &AppHandle, key: &str, query: Query) -> Reply {
    if app.state::<Profiles>().is_current(key) {
        execute(app, query).await
    } else {
        let client = app.state::<Workers>().client(key).ok_or(OFFLINE)?;
        client.ask(query).await
    }
}

#[tauri::command]
pub(crate) async fn parallel_query(window: WebviewWindow, key: String, mut query: Query) -> Reply {
    if window.label() != "main"
        || matches!(
            query,
            Query::Present { .. } | Query::Conceal | Query::Chrome { .. }
        )
    {
        return Err(LOCKED.into());
    }
    let app = window.app_handle();
    let origin = session_epoch(app).await?;
    // For file sends, validate the path against the foreground window's approved
    // native file-picker registry BEFORE forwarding over any worker pipe.
    if let Query::SendFile { ref mut path, .. } = query {
        let state = app.state::<AppState>();
        let approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let verified = media::validate_approved_attachment_path(&approved, Path::new(path))
            .map_err(|_| "UNAPPROVED_PATH".to_string())?;
        *path = verified.to_string_lossy().into_owned();
    }
    let result = if app.state::<Profiles>().is_current(&key) {
        execute(app, query).await?
    } else {
        let client = app.state::<Workers>().client(&key).ok_or(OFFLINE)?;
        client.ask(query).await?
    };
    if origin != session_epoch(app).await? {
        return Err(STALE.into());
    }
    Ok(result)
}

/// Look up a frozen notice in the owning worker only. No thread identifier
/// leaves the worker pool until the destination passes normal access checks.
#[tauri::command]
pub(crate) async fn parallel_notice(window: WebviewWindow, key: String, serial: u64) -> Reply {
    if window.label() != "main" {
        return Err(LOCKED.into());
    }
    let app = window.app_handle();
    let _ = session_epoch(app).await?;
    let thread = window
        .state::<Workers>()
        .target(&key, serial)
        .ok_or(STALE)?;
    parallel_query(window, key, Query::Resolve { thread }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn client() -> (Client, std::sync::mpsc::Receiver<String>) {
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        (
            Client {
                tx,
                next: AtomicU64::new(1),
                pending: Default::default(),
            },
            rx,
        )
    }
    #[test]
    fn retain_archives_but_never_reveal_deleted_thumbnails() {
        let mut m = MessageDto {
            is_recalled: true,
            text: "[Tin nhắn đã thu hồi]".into(),
            thumb_url: Some("stale".into()),
            ..Default::default()
        };
        assert!(!retained(&m));
        m.text = "[Tin nhắn đã bị xóa]".into();
        assert!(!retained(&m));
        m.text = "original".into();
        assert!(retained(&m));
        m.text.clear();
        m.attachment_url = Some("local-photo".into());
        assert!(retained(&m));
    }
    #[test]
    fn writes_require_scoped_epoch_and_reject_owner_override() {
        assert!(require_epoch(2, 1).is_err());
        assert!(require_epoch(2, 2).is_ok());
        assert!(validate_text("  ").is_err());
        assert!(validate_text(&"a".repeat(4001)).is_err());
        assert!(validate_text("xin chào").is_ok());
        for q in [
            json!({"kind":"send","thread":"same","text":"sample"}),
            json!({"kind":"send","thread":"same","epoch":1,"text":"sample","key":"other"}),
            json!({"kind":"read","thread":"same","epoch":1,"key":"other"}),
        ] {
            assert!(serde_json::from_value::<Query>(q).is_err());
        }
        assert!(serde_json::from_value::<Query>(
            json!({"kind":"send","thread":"same","epoch":0,"text":"sample"})
        )
        .is_ok());
        assert!(serde_json::from_value::<Query>(
            json!({"kind":"send","thread":"same","epoch":1,"text":"hi","reply_to":"m-1"})
        )
        .is_ok());
        assert!(serde_json::from_value::<Query>(
            json!({"kind":"sendFile","thread":"same","epoch":1,"path":"C:\\a.pdf","caption":"bao cao"})
        )
        .is_ok());
        assert!(serde_json::from_value::<Query>(
            json!({"kind":"react","thread":"same","epoch":1,"msg_id":"m-1","emoji":"❤️"})
        )
        .is_ok());
        assert!(serde_json::from_value::<Query>(
            json!({"kind":"media","thread":"same","epoch":1,"msg_id":"m-1","thumb":true})
        )
        .is_ok());
        // Unknown owner override fields are rejected across all new query kinds.
        assert!(serde_json::from_value::<Query>(
            json!({"kind":"sendFile","thread":"same","epoch":1,"path":"C:\\a.pdf","key":"other"})
        )
        .is_err());
        assert!(serde_json::from_value::<Query>(
            json!({"kind":"media","thread":"same","epoch":1,"msg_id":"m-1","key":"other"})
        )
        .is_err());
    }
    #[test]
    fn duplicate_sequence_ids_are_isolated_by_worker() {
        let (a, _) = client();
        let (b, _) = client();
        let mut reads = Vec::new();
        for c in [&a, &b] {
            let (tx, rx) = oneshot::channel();
            c.pending.lock().unwrap().insert(1, tx);
            reads.push(rx);
        }
        assert!(!a.accept("other-event"));
        for (c, name) in [(&b, "second"), (&a, "first")] {
            let line = serde_json::to_string(&Response {
                id: 1,
                reply: Ok(json!(name)),
            })
            .unwrap();
            assert!(c.accept(&format!("{RESPONSE}{line}")));
        }
        assert_eq!(reads[0].try_recv().unwrap().unwrap(), "first");
        assert_eq!(reads[1].try_recv().unwrap().unwrap(), "second");
    }
    #[test]
    fn oversized_response_resolves_the_right_ticket_without_timeout() {
        let (client, _rx) = client();
        let (tx, mut reply) = oneshot::channel();
        client.pending.lock().unwrap().insert(77, tx);
        let line = response_line(77, Ok(Value::String("x".repeat(MAX_REPLY_LINE_BYTES))));
        assert!(line.len() < MAX_REPLY_LINE_BYTES);
        assert!(client.accept(&line));
        assert_eq!(
            reply.try_recv().unwrap().unwrap_err(),
            "PROFILE_REPLY_TOO_LARGE"
        );
        assert!(client.pending.lock().unwrap().is_empty());
    }

    #[test]
    fn oversized_requests_fail_before_queueing_and_uploads_have_a_separate_timeout() {
        let (client, rx) = client();
        let upload = Query::SendFile {
            epoch: 1,
            thread: "shared".to_string(),
            path: "x".repeat(MAX_REQUEST_LINE_BYTES),
            caption: String::new(),
        };
        assert!(request_timeout(&upload) > request_timeout(&Query::List));
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        assert_eq!(
            rt.block_on(client.ask(upload)).unwrap_err(),
            "PROFILE_REQUEST_TOO_LARGE"
        );
        assert!(client.pending.lock().unwrap().is_empty());
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn disconnect_releases_waiters_without_waiting_for_timeout() {
        let (a, _rx) = client();
        let (tx, mut reply) = oneshot::channel();
        a.pending.lock().unwrap().insert(1, tx);
        a.disconnect();
        assert_eq!(reply.try_recv(), Err(oneshot::error::TryRecvError::Closed));
        assert!(a.pending.lock().unwrap().is_empty());
    }
    #[test]
    fn closed_pipe_drops_the_request_and_hidden_rows_are_excluded() {
        let (a, rx) = client();
        drop(rx);
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        assert!(rt.block_on(a.ask(Query::List)).is_err());
        assert!(a.pending.lock().unwrap().is_empty());
        assert!(!visible(&ThreadDto {
            is_hidden: true,
            ..Default::default()
        }));
        assert!(!visible(&ThreadDto {
            is_archived: true,
            ..Default::default()
        }));
        assert!(serde_json::from_value::<Query>(json!({"kind":"unknown"})).is_err());

        // Full writer queue returns PROFILE_BUSY (not PROFILE_OFFLINE).
        let (tx, _rx_held) = std::sync::mpsc::sync_channel(1);
        let full = Client {
            tx,
            next: AtomicU64::new(1),
            pending: Default::default(),
        };
        full.tx.try_send("occupied".to_string()).unwrap();
        assert_eq!(
            rt.block_on(full.ask(Query::List)).unwrap_err(),
            "PROFILE_BUSY"
        );
        assert!(full.pending.lock().unwrap().is_empty());
    }
}
