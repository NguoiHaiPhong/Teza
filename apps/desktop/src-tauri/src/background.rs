//! Background profiles run the existing WS reducer and scheduler in their own
//! process. No webview, tray, API server, LAN discovery or microphone is started.
//! Stdin is the parent lifetime pipe. Only the parent knows which slot owns stdout.
use crate::{profiles::Profiles, AppState};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const WORKER: &str = "--teza-background-profile";
const UP: &str = "teza-profile:connected";
const DOWN: &str = "teza-profile:disconnected";

pub fn requested() -> Option<String> {
    if !std::env::args().any(|arg| arg == WORKER) {
        return None;
    }
    let mut key = String::new();
    if std::io::stdin().read_line(&mut key).unwrap_or_default() == 0 {
        return Some(String::new());
    }
    Some(key.trim().to_owned())
}

pub struct Headless;

pub fn ws_status(app: &AppHandle, connected: bool) {
    if app.try_state::<Headless>().is_some() {
        let _ = writeln!(std::io::stdout(), "{}", if connected { UP } else { DOWN });
    }
}

struct Worker {
    key: String,
    process: Child,
    connected: Arc<AtomicBool>,
}
impl Worker {
    fn spawn(key: String) -> std::io::Result<Self> {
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
        let stdout = process.stdout.take().expect("piped worker output");
        let mut worker = Self {
            key,
            process,
            connected: Arc::new(AtomicBool::new(false)),
        };
        writeln!(
            worker.process.stdin.as_mut().expect("parent pipe"),
            "{}",
            worker.key
        )?;
        let online = worker.connected.clone();
        std::thread::Builder::new()
            .name("teza-profile-status".into())
            .spawn(move || {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    match line.as_str() {
                        UP => online.store(true, Ordering::Release),
                        DOWN => online.store(false, Ordering::Release),
                        _ => {}
                    }
                }
                online.store(false, Ordering::Release);
            })?;
        Ok(worker)
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        drop(self.process.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.process.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

#[derive(Default)]
pub struct Workers(Mutex<Vec<Worker>>);
impl Workers {
    pub fn start(&self, profiles: &Profiles) {
        let mut pool = self.0.lock().unwrap_or_else(|e| e.into_inner());
        for key in profiles.background_keys() {
            if !pool.iter().any(|w| w.key == key) {
                match Worker::spawn(key) {
                    Ok(child) => pool.push(child),
                    Err(e) => eprintln!("[profiles] failed to start background process: {e}"),
                }
            }
        }
    }
    pub fn connected(&self, key: &str) -> bool {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .any(|w| w.key == key && w.connected.load(Ordering::Acquire))
    }
    pub fn stop(&self) {
        let mut workers = std::mem::take(&mut *self.0.lock().unwrap_or_else(|e| e.into_inner()));
        // Signal all profiles before waiting, so normal exits overlap.
        for w in &mut workers {
            drop(w.process.stdin.take());
        }
        drop(workers);
    }
}

pub fn setup(app: &AppHandle) {
    app.manage(Headless);
    let exit = app.clone();
    std::thread::spawn(move || {
        let mut end = String::new();
        let _ = std::io::stdin().read_line(&mut end);
        exit.exit(0);
    });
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
