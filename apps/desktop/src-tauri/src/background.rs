//! Background profiles run the existing WS reducer and scheduler in their own
//! process. No webview, tray, API server, LAN discovery or microphone is started.
//! Stdin is the parent lifetime pipe. Only the parent knows which slot owns stdout.
use crate::{parallel::Client, profiles::Profiles, AppState};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Listener, Manager};
use zalo_core::chat::{MessageDto, ThreadDto, ThreadKind};

const WORKER: &str = "--teza-background-profile";
const UP: &str = "teza-profile:connected";
const DOWN: &str = "teza-profile:disconnected";
pub(crate) const MAX_KEY_LINE_BYTES: usize = 256;
pub(crate) const MAX_REQUEST_LINE_BYTES: usize = 256 * 1024;
pub(crate) const MAX_REPLY_LINE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PipeLine {
    Eof,
    Line(String),
    Skipped,
}

pub(crate) fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    max_bytes: usize,
) -> std::io::Result<PipeLine> {
    let mut buf = Vec::new();
    let mut oversized = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if buf.is_empty() && !oversized {
                return Ok(PipeLine::Eof);
            }
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            if !oversized {
                if buf.len().saturating_add(pos) <= max_bytes {
                    buf.extend_from_slice(&available[..pos]);
                } else {
                    oversized = true;
                    buf.clear();
                }
            }
            reader.consume(pos + 1);
            break;
        }
        let len = available.len();
        if !oversized {
            if buf.len().saturating_add(len) <= max_bytes {
                buf.extend_from_slice(available);
            } else {
                oversized = true;
                buf.clear();
            }
        }
        reader.consume(len);
    }
    if oversized {
        return Ok(PipeLine::Skipped);
    }
    if buf.last() == Some(&b'\r') {
        buf.pop();
    }
    match String::from_utf8(buf) {
        Ok(s) => Ok(PipeLine::Line(s)),
        Err(_) => Ok(PipeLine::Skipped),
    }
}

// A busy stream of notifications must not displace a completed command.
// Replies apply backpressure to the async producer, never to the WS reducer.
struct Outbox {
    replies: tokio::sync::mpsc::Sender<String>,
    status: tokio::sync::watch::Sender<bool>,
    dirty: tokio::sync::mpsc::Sender<()>,
    notices: tokio::sync::mpsc::Sender<String>,
}

struct OutboxReader {
    replies: tokio::sync::mpsc::Receiver<String>,
    status: tokio::sync::watch::Receiver<bool>,
    dirty: tokio::sync::mpsc::Receiver<()>,
    notices: tokio::sync::mpsc::Receiver<String>,
}

fn outbox() -> (Outbox, OutboxReader) {
    use tokio::sync::{mpsc, watch};
    let (replies, rx_replies) = mpsc::channel(24);
    let (status, rx_status) = watch::channel(false);
    let (dirty, rx_dirty) = mpsc::channel(1);
    let (notices, rx_notices) = mpsc::channel(256);
    (
        Outbox {
            replies,
            status,
            dirty,
            notices,
        },
        OutboxReader {
            replies: rx_replies,
            status: rx_status,
            dirty: rx_dirty,
            notices: rx_notices,
        },
    )
}

impl OutboxReader {
    async fn next(&mut self) -> Option<String> {
        tokio::select! {
            biased;
            line = self.replies.recv() => line,
            changed = self.status.changed() => {
                changed.ok()?;
                Some(if *self.status.borrow_and_update() { UP } else { DOWN }.to_owned())
            }
            Some(()) = self.dirty.recv() => Some(DIRTY.to_owned()),
            line = self.notices.recv() => line,
        }
    }
}

fn stdout_sender() -> &'static Outbox {
    static TX: std::sync::OnceLock<Outbox> = std::sync::OnceLock::new();
    TX.get_or_init(|| {
        let (tx, mut rx) = outbox();
        std::thread::Builder::new()
            .name("teza-profile-stdout".into())
            .spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .build()
                    .expect("profile output runtime");
                while let Some(line) = rt.block_on(rx.next()) {
                    let mut out = std::io::stdout().lock();
                    if writeln!(out, "{line}").is_err() || out.flush().is_err() {
                        break;
                    }
                }
            })
            .expect("profile output thread");
        tx
    })
}

pub(crate) async fn emit_reply(line: String) -> bool {
    stdout_sender().replies.send(line).await.is_ok()
}

fn mark_dirty() {
    // An occupied slot already represents all outstanding invalidations.
    let _ = stdout_sender().dirty.try_send(());
}

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    #[repr(C)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;

    unsafe extern "system" {
        fn CreateJobObjectW(attrs: *const c_void, name: *const u16) -> isize;
        fn SetInformationJobObject(
            job: isize,
            class: u32,
            info: *const c_void,
            len: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: isize, proc: isize) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }

    pub(super) struct WorkerJob(isize);

    impl WorkerJob {
        pub(super) fn create() -> Option<Self> {
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle == 0 {
                return None;
            }
            let mut info: JobObjectExtendedLimitInformation = unsafe { std::mem::zeroed() };
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = unsafe {
                SetInformationJobObject(
                    handle,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    (&raw const info).cast::<c_void>(),
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                )
            };
            if ok == 0 {
                unsafe {
                    CloseHandle(handle);
                }
                return None;
            }
            Some(Self(handle))
        }

        pub(super) fn assign(&self, child: &Child) {
            let _ = unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle() as isize) };
        }
    }

    impl Drop for WorkerJob {
        fn drop(&mut self) {
            if self.0 != 0 {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }
}

pub fn requested() -> Option<String> {
    if !std::env::args().any(|arg| arg == WORKER) {
        return None;
    }
    let mut stdin = std::io::stdin().lock();
    match read_bounded_line(&mut stdin, MAX_KEY_LINE_BYTES) {
        Ok(PipeLine::Line(key)) => Some(key.trim().to_owned()),
        _ => Some(String::new()),
    }
}

pub struct Headless;

pub fn ws_status(app: &AppHandle, connected: bool) {
    if app.try_state::<Headless>().is_some() {
        stdout_sender().status.send_replace(connected);
    }
}

const DIRTY: &str = "teza-profile:dirty";
const REFRESH: &str = "teza://background-inbox-dirty";
const STATUS: &str = "teza://background-profile-status";

fn status_changed(online: &AtomicBool, connected: bool) -> bool {
    online.swap(connected, Ordering::AcqRel) != connected
}

const MESSAGE: &str = "teza-profile:incoming:";

fn eligible(msg: &MessageDto, thread: &ThreadDto) -> bool {
    !msg.is_outgoing
        && !msg.is_recalled
        && msg.thread_id == thread.id
        && !thread.is_muted
        && !thread.is_hidden
        && !thread.is_archived
        && thread.kind != ThreadKind::Cloud
        && valid_thread(&thread.id)
}
fn valid_thread(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn incoming(app: &AppHandle, msg: &MessageDto, thread: &ThreadDto) {
    if eligible(msg, thread)
        && app
            .state::<Profiles>()
            .allows(thread.kind == ThreadKind::Group)
    {
        let _ = stdout_sender()
            .notices
            .try_send(format!("{MESSAGE}{}", thread.id));
    }
}

#[derive(Default)]
struct Recent {
    serial: u64,
    items: std::collections::VecDeque<(u64, String)>,
}
impl Recent {
    fn push(&mut self, line: &str) -> bool {
        let Some(id) = line.strip_prefix(MESSAGE).filter(|s| valid_thread(s)) else {
            return false;
        };
        self.serial += 1;
        if self.items.len() >= 32 {
            self.items.pop_front();
        }
        self.items.push_back((self.serial, id.into()));
        true
    }
    fn lookup(&self, serial: u64) -> Option<String> {
        self.items
            .iter()
            .find(|(n, _)| *n == serial)
            .map(|(_, id)| id.clone())
    }
}

struct Worker {
    key: String,
    process: Child,
    client: Option<Arc<Client>>,
    connected: Arc<AtomicBool>,
    recent: Arc<Mutex<Recent>>,
    reaped: bool,
}
impl Worker {
    fn spawn(
        app: AppHandle,
        key: String,
        pool: Arc<Mutex<Vec<Worker>>>,
        #[cfg(windows)] job: Option<&win_job::WorkerJob>,
    ) -> std::io::Result<Self> {
        let mut cmd = Command::new(std::env::current_exe()?);
        cmd.arg(WORKER)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut process = cmd.spawn()?;
        #[cfg(windows)]
        if let Some(job) = job {
            job.assign(&process);
        }
        let pid = process.id();
        let stdout = process.stdout.take().expect("piped worker output");
        let mut worker = Self {
            key,
            process,
            client: None,
            connected: Arc::new(AtomicBool::new(false)),
            recent: Default::default(),
            reaped: false,
        };
        writeln!(
            worker.process.stdin.as_mut().expect("parent pipe"),
            "{}",
            worker.key
        )?;
        let client = Client::start(worker.process.stdin.take().expect("worker input"))?;
        let reader = Arc::downgrade(&client);
        worker.client = Some(client);
        let online = worker.connected.clone();
        let recent = worker.recent.clone();
        let slot = worker.key.clone();
        std::thread::Builder::new()
            .name("teza-profile-status".into())
            .spawn(move || {
                let mut buf = BufReader::new(stdout);
                loop {
                    let line = match read_bounded_line(&mut buf, MAX_REPLY_LINE_BYTES) {
                        Ok(PipeLine::Line(s)) => s,
                        Ok(PipeLine::Skipped) => continue,
                        Ok(PipeLine::Eof) => break,
                        Err(err) => {
                            eprintln!("[profiles] worker stdout read error ({slot}): {err}");
                            break;
                        }
                    };
                    if reader.upgrade().is_some_and(|rpc| rpc.accept(&line)) {
                        continue;
                    }
                    if crate::account_window::accept(&app, &slot, &line) {
                        continue;
                    }
                    match line.as_str() {
                        DIRTY => {
                            let _ = app.emit_to("main", REFRESH, &slot);
                            crate::bot::on_profile_dirty_event(&app, &slot);
                        }
                        UP | DOWN => {
                            if status_changed(&online, line == UP) {
                                let _ = app.emit_to("main", STATUS, &slot);
                            }
                        }
                        _ => {
                            let added =
                                recent.lock().unwrap_or_else(|e| e.into_inner()).push(&line);
                            if added {
                                let _ = app.emit_to("main", "teza://background-message", &slot);
                            }
                        }
                    }
                }
                online.store(false, Ordering::Release);
                if let Some(rpc) = reader.upgrade() {
                    rpc.disconnect();
                }
                // Prune the exited worker from the pool so its stdin writer exits cleanly
                // and a subsequent start() can relaunch the slot without restarting Teza.
                let removed = {
                    let mut guard = pool.lock().unwrap_or_else(|e| e.into_inner());
                    guard
                        .iter()
                        .position(|w| w.key == slot && w.process.id() == pid)
                        .map(|pos| guard.remove(pos))
                };
                drop(removed);
                crate::account_window::restore(&app, Some(slot.clone()));
                let _ = app.emit_to("main", STATUS, &slot);
            })?;
        Ok(worker)
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        drop(self.client.take());
        drop(self.process.stdin.take());
        if self.reaped {
            return;
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.process.try_wait() {
                self.reaped = true;
                return;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        let _ = self.process.kill();
        let _ = self.process.wait();
        self.reaped = true;
    }
}

pub struct Workers {
    pool: Arc<Mutex<Vec<Worker>>>,
    #[cfg(windows)]
    job: Option<win_job::WorkerJob>,
}
impl Default for Workers {
    fn default() -> Self {
        Self {
            pool: Default::default(),
            #[cfg(windows)]
            job: win_job::WorkerJob::create(),
        }
    }
}
impl Workers {
    pub fn start(&self, app: &AppHandle, profiles: &Profiles) {
        // Never acquire the profile index while holding the worker pool.
        let keys = profiles.background_keys();
        let mut pool = self.pool.lock().unwrap_or_else(|e| e.into_inner());
        for key in keys {
            if !pool.iter().any(|w| w.key == key) {
                match Worker::spawn(
                    app.clone(),
                    key,
                    self.pool.clone(),
                    #[cfg(windows)]
                    self.job.as_ref(),
                ) {
                    Ok(child) => pool.push(child),
                    Err(e) => eprintln!("[profiles] failed to start background process: {e}"),
                }
            }
        }
    }
    pub fn client(&self, key: &str) -> Option<Arc<Client>> {
        self.pool
            .lock()
            .ok()?
            .iter()
            .find(|w| w.key == key)?
            .client
            .clone()
    }
    pub fn latest(&self, key: &str) -> u64 {
        let pool = self.pool.lock().unwrap_or_else(|e| e.into_inner());
        pool.iter()
            .find(|w| w.key == key)
            .map(|w| w.recent.lock().unwrap_or_else(|e| e.into_inner()).serial)
            .unwrap_or(0)
    }
    pub fn target(&self, key: &str, serial: u64) -> Option<String> {
        let pool = self.pool.lock().ok()?;
        let worker = pool.iter().find(|w| w.key == key)?;
        let recent = worker.recent.lock().ok()?;
        recent.lookup(serial)
    }
    pub fn connected(&self, key: &str) -> bool {
        self.pool
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .any(|w| w.key == key && w.connected.load(Ordering::Acquire))
    }
    pub fn stop_key(&self, key: &str) {
        let removed: Vec<Worker> = {
            let mut pool = self.pool.lock().unwrap_or_else(|e| e.into_inner());
            let mut out = Vec::new();
            let mut i = 0;
            while i < pool.len() {
                if pool[i].key == key {
                    out.push(pool.remove(i));
                } else {
                    i += 1;
                }
            }
            out
        };
        Self::terminate_parallel(removed);
    }
    pub fn stop(&self) {
        let workers = std::mem::take(&mut *self.pool.lock().unwrap_or_else(|e| e.into_inner()));
        Self::terminate_parallel(workers);
    }
    fn terminate_parallel(mut workers: Vec<Worker>) {
        if workers.is_empty() {
            return;
        }
        // Signal all workers before polling against one shared deadline.
        for w in &mut workers {
            drop(w.client.take());
            drop(w.process.stdin.take());
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let mut pending = false;
            for w in &mut workers {
                if w.reaped {
                    continue;
                }
                if let Ok(Some(_)) = w.process.try_wait() {
                    w.reaped = true;
                } else {
                    pending = true;
                }
            }
            if !pending {
                return;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        for w in &mut workers {
            if !w.reaped {
                let _ = w.process.kill();
                let _ = w.process.wait();
                w.reaped = true;
            }
        }
    }
}

pub fn setup(app: &AppHandle) {
    app.manage(Headless);
    // A muted conversation must still refresh. Do not use notification payloads
    // as a data feed or expose message content in event names.
    for event in [
        "core://message-new",
        "core://message-updated",
        "core://message-recalled",
        "core://message-deleted",
        "core://threads-updated",
        "core://thread-deleted",
        "core://thread-read-synced",
        "core://auth-expired",
    ] {
        app.listen(event, |_| {
            mark_dirty();
        });
    }
    crate::parallel::serve(app.clone());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let s = app.state::<AppState>();
        crate::runtime::ensure_ws_worker(
            app.clone(),
            s.session.clone(),
            s.store.clone(),
            s.media_vault.clone(),
            s.ws_task.clone(),
            s.active_thread_id.clone(),
            s.call_mgr.clone(),
            s.paths.clone(),
        )
        .await;
        let task = crate::scheduler::spawn_scheduler(
            app.clone(),
            s.session.clone(),
            s.store.clone(),
            s.media_vault.clone(),
            s.gdrive.clone(),
            s.scheduler.notify_arc(),
        );
        let mut tick = tokio::time::interval(Duration::from_secs(45));
        loop {
            tick.tick().await;
            if !s.session.lock().await.is_authenticated() {
                task.abort();
                app.exit(0);
                return;
            }
            crate::runtime::run_expired_messages_purge_pass(&app, &s).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saturated_notice_queue_preserves_command_replies_status_and_refresh() {
        let (tx, mut rx) = outbox();
        for i in 0..256 {
            tx.notices.try_send(i.to_string()).unwrap();
        }
        assert!(tx.notices.try_send("overflow".into()).is_err());
        tx.dirty.try_send(()).unwrap();
        assert!(tx.dirty.try_send(()).is_err());
        tx.status.send_replace(true);
        tx.status.send_replace(false);
        for i in 0..24 {
            tx.replies.try_send(format!("reply:{i}")).unwrap();
        }
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        rt.block_on(async {
            // Backpressure on a full reply lane releases after the first read.
            let (next, result) = tokio::join!(rx.next(), tx.replies.send("last".into()));
            result.unwrap();
            assert_eq!(next.as_deref(), Some("reply:0"));
            for i in 1..24 {
                assert_eq!(rx.next().await.unwrap(), format!("reply:{i}"));
            }
            assert_eq!(rx.next().await.as_deref(), Some("last"));
            assert_eq!(rx.next().await.as_deref(), Some(DOWN));
            assert_eq!(rx.next().await.as_deref(), Some(DIRTY));
            assert_eq!(rx.next().await.as_deref(), Some("0"));
            drop(rx);
            assert!(tx.replies.send("closed".into()).await.is_err());
        });
    }

    #[test]
    fn background_status_only_invalidates_profiles_on_transitions() {
        let online = AtomicBool::new(false);
        assert!(!status_changed(&online, false));
        assert!(status_changed(&online, true));
        assert!(!status_changed(&online, true));
        assert!(status_changed(&online, false));
        assert!(!online.load(Ordering::Acquire));
    }

    #[test]
    fn simultaneous_notices_preserve_slot_and_original_destination() {
        let mut a = Recent::default();
        let mut b = Recent::default();
        assert!(!a.push("debug info"));
        assert!(!a.push("teza-profile:incoming:../../other"));
        assert!(a.push("teza-profile:incoming:101"));
        assert!(b.push("teza-profile:incoming:201"));
        assert!(a.push("teza-profile:incoming:102"));
        assert_eq!(a.lookup(1).as_deref(), Some("101"));
        assert_eq!(b.lookup(1).as_deref(), Some("201"));
        for _ in 0..32 {
            a.push("teza-profile:incoming:103");
        }
        assert!(a.lookup(1).is_none());
        assert_eq!(b.lookup(1).as_deref(), Some("201"));
    }
    #[test]
    fn no_notice_for_hidden_muted_recalled_or_own_messages() {
        let mut thread = ThreadDto {
            id: "101".into(),
            ..Default::default()
        };
        let mut msg = MessageDto {
            thread_id: "101".into(),
            ..Default::default()
        };
        assert!(eligible(&msg, &thread));
        thread.is_hidden = true;
        assert!(!eligible(&msg, &thread));
        thread.is_hidden = false;
        thread.is_muted = true;
        assert!(!eligible(&msg, &thread));
        thread.is_muted = false;
        msg.is_outgoing = true;
        assert!(!eligible(&msg, &thread));
        msg.is_outgoing = false;
        msg.is_recalled = true;
        assert!(!eligible(&msg, &thread));
    }

    #[test]
    fn bounded_pipe_reader_skips_oversized_and_invalid_utf8_without_aborting() {
        let mut stream = Vec::new();
        stream.extend_from_slice(b"first-line\r\n");
        stream.extend_from_slice(b"0123456789abcdef_oversized\n");
        stream.extend_from_slice(&[0xff, 0xfe, b'b', b'a', b'd', b'\n']);
        stream.extend_from_slice(b"survivor\n");
        let mut cursor = std::io::Cursor::new(stream);

        assert_eq!(
            read_bounded_line(&mut cursor, 16).unwrap(),
            PipeLine::Line("first-line".into())
        );
        assert_eq!(read_bounded_line(&mut cursor, 16).unwrap(), PipeLine::Skipped);
        assert_eq!(read_bounded_line(&mut cursor, 16).unwrap(), PipeLine::Skipped);
        assert_eq!(
            read_bounded_line(&mut cursor, 16).unwrap(),
            PipeLine::Line("survivor".into())
        );
        assert_eq!(read_bounded_line(&mut cursor, 16).unwrap(), PipeLine::Eof);
    }
}
