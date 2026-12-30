//! Narrow, request/response protocol for a single already authenticated profile.
//! The parent's pipe determines the owner. No session, generic IPC name or DB path
//! is accepted from the renderer or transferred to the other profile.
use crate::{
    background::{Headless, Workers},
    commands::chat,
    profiles::Profiles,
    AppState,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, Write},
    process::ChildStdin,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::oneshot;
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
        self.tx
            .try_send(Request { id, query })
            .map_err(|_| OFFLINE)?;
        tokio::time::timeout(Duration::from_secs(35), rx)
            .await
            .map_err(|_| "PROFILE_TIMEOUT")?
            .map_err(|_| OFFLINE)?
    }
}

pub fn serve(app: AppHandle) {
    // Reading the initial profile key already consumed exactly one line.
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            let Some(body) = line.strip_prefix(REQUEST) else {
                continue;
            };
            let Ok(Request { id, query }) = serde_json::from_str::<Request>(body) else {
                continue;
            };
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                let reply = execute(&handle, query).await;
                if let Ok(data) = serde_json::to_string(&Response { id, reply }) {
                    let _ = writeln!(std::io::stdout(), "{RESPONSE}{data}");
                }
            });
        }
        app.exit(0);
    });
}

fn visible(t: &ThreadDto) -> bool {
    !t.is_hidden && !t.is_archived
}
fn entry(t: ThreadDto) -> Value {
    json!({"id":t.id,"title":if t.alias.trim().is_empty(){t.title}else{t.alias},
        "kind":t.kind,"preview":t.last_preview,"ts":t.last_ts,"unread":t.unread_count,
        "pinned":t.is_pinned,"muted":t.is_muted,"avatar":t.avatar})
}

async fn session_epoch(app: &AppHandle) -> Result<u64, String> {
    let s = app.state::<AppState>();
    chat::ensure_not_passcode_locked(&s.passcode_locked).map_err(|_| LOCKED)?;
    if app.try_state::<Headless>().is_some() {
        // An inactive passcode-protected profile needs its own unlock screen.
        let cfg =
            crate::commands::settings::app_get_passcode_config(app.state()).map_err(|_| LOCKED)?;
        if cfg.is_some_and(|c| c.enabled) {
            return Err(LOCKED.into());
        }
    }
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
        Query::List => {
            let list = chat::threads_list(app.state(), FolderFilter::All).await?;
            let rows: Vec<_> = list.into_iter().filter(visible).map(entry).collect();
            json!({"epoch":current,"rows":rows})
        }
        Query::Page {
            epoch,
            thread,
            before,
        } => {
            if current != epoch {
                return Err(STALE.into());
            }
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
    }
}
