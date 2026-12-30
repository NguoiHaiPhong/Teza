//! Narrow, request/response protocol for a single already authenticated profile.
//! The parent's pipe determines the owner. No session, generic IPC name or DB path
//! is accepted from the renderer or transferred to the other profile.
use crate::{
    background::{emit_line, read_bounded_line, Headless, PipeLine, Workers, MAX_REQUEST_LINE_BYTES},
    commands::chat,
    profiles::Profiles,
    AppState,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::Write,
    process::ChildStdin,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::{oneshot, Semaphore};
use zalo_core::chat::{FolderFilter, ThreadDto};

const REQUEST: &str = "teza-inbox:request:";
const RESPONSE: &str = "teza-inbox:reply:";
const OFFLINE: &str = "PROFILE_OFFLINE";
const STALE: &str = "PROFILE_CHANGED";
const LOCKED: &str = "PROFILE_LOCKED";
type Reply = Result<Value, String>;

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Query {
    List,
    Resolve {
        thread: String,
    },
    Send {
        epoch: u64,
        thread: String,
        text: String,
    },
    Read {
        epoch: u64,
        thread: String,
    },
    Page {
        epoch: u64,
        thread: String,
        before: Option<(i64, String)>,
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

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>;

pub struct Client {
    tx: std::sync::mpsc::SyncSender<Request>,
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
        let (tx, rx) = std::sync::mpsc::sync_channel::<Request>(24);
        std::thread::Builder::new()
            .name("teza-inbox-write".into())
            .spawn(move || {
                for req in rx {
                    let Ok(data) = serde_json::to_string(&req) else {
                        break;
                    };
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
        self.tx.try_send(Request { id, query }).map_err(|err| match err {
            std::sync::mpsc::TrySendError::Full(_) => "PROFILE_BUSY",
            std::sync::mpsc::TrySendError::Disconnected(_) => OFFLINE,
        })?;
        tokio::time::timeout(Duration::from_secs(35), rx)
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
                let reply = match sem.try_acquire_owned() {
                    Ok(_permit) => execute(&handle, query).await,
                    Err(_) => Err("PROFILE_BUSY".into()),
                };
                let data = serde_json::to_string(&Response { id, reply }).unwrap_or_else(|_| {
                    serde_json::to_string(&Response {
                        id,
                        reply: Err("ENCODE_FAILED".into()),
                    })
                    .unwrap_or_default()
                });
                if !data.is_empty() {
                    emit_line(format!("{RESPONSE}{data}"));
                }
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

async fn session_epoch(app: &AppHandle) -> Result<u64, String> {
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
    let current = session_epoch(app).await?;
    let s = app.state::<AppState>();
    let result = match query {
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
        } => {
            require_epoch(current, epoch)?;
            validate_text(&text)?;
            let msg = chat::send_text_at_epoch(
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
            .map_err(|_| "SEND_FAILED")?;
            json!({"id":msg.msg_id})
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
        } => {
            require_epoch(current, epoch)?;
            check_thread(&s, &thread).await?;
            let (ts, id) = before.map_or((None, None), |(ts, id)| (Some(ts), Some(id)));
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
            check_thread(&s, &thread).await?;
            let rows:Vec<_>=page.messages.into_iter().filter(|m|m.thread_id==thread).map(|m|{
                json!({"id":m.msg_id,"ts":m.ts,"outgoing":m.is_outgoing,"sender":m.sender_name,
                     "recalled":m.is_recalled,"text":if m.is_recalled{String::new()}else{m.text},
                     "type":m.msg_type,"file":if m.is_recalled{None}else{m.attachment_name},"ttl":m.ttl_ms})
            }).collect();
            json!({"messages":rows,"more":page.has_more})
        }
    };
    if session_epoch(app).await? != current {
        return Err(STALE.into());
    }
    Ok(result)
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

#[tauri::command]
pub(crate) async fn parallel_query(window: WebviewWindow, key: String, query: Query) -> Reply {
    if window.label() != "main" {
        return Err(LOCKED.into());
    }
    let app = window.app_handle();
    let origin = session_epoch(app).await?;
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
    fn client() -> (Client, std::sync::mpsc::Receiver<Request>) {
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
        full.tx
            .try_send(Request {
                id: 99,
                query: Query::List,
            })
            .unwrap();
        assert_eq!(
            rt.block_on(full.ask(Query::List)).unwrap_err(),
            "PROFILE_BUSY"
        );
        assert!(full.pending.lock().unwrap().is_empty());
    }
}
