//! Multi-Role Autonomous Bot subsystem (`agy` ACP + 3-Tier Memory + Knowledge Packs + Guardrails).
//! Runs cleanly inside the foreground parent process, routing reads/sends through the isolated
//! multi-account worker pipe so single-account users incur zero overhead when Bot is disabled.
pub(crate) mod commands;
pub(crate) mod guard;
pub(crate) mod knowledge;
pub(crate) mod memory;
pub(crate) mod ocr_helper;
pub(crate) mod prompt;
pub(crate) mod runner;
pub(crate) mod storage;
pub(crate) mod types;
pub(crate) mod web_search;

use std::collections::HashMap;
use std::path::Path;
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;
use zalo_core::ai::AiCancelToken;

use guard::GuardState;
use storage::{load_activity, load_config, load_memory};
use types::{BotActivityEntry, BotConfig, BotHandoffAlert, BotMemoryStore, BotPendingDraft};

pub(crate) struct BotManager {
    pub(crate) config: Mutex<BotConfig>,
    pub(crate) memory: Mutex<BotMemoryStore>,
    pub(crate) guard: Mutex<GuardState>,
    pub(crate) pending_drafts: Mutex<Vec<BotPendingDraft>>,
    pub(crate) handoffs: Mutex<Vec<BotHandoffAlert>>,
    pub(crate) activity: Mutex<Vec<BotActivityEntry>>,
    pub(crate) seen_thread_ts: Mutex<HashMap<String, i64>>,
    pub(crate) last_handled_msg_id: Mutex<HashMap<String, String>>,
    pub(crate) debounce_seq: Mutex<HashMap<String, u64>>,
    pub(crate) active_cancels: Mutex<HashMap<String, AiCancelToken>>,
}

impl BotManager {
    pub(crate) fn new(shared_root: &Path) -> Self {
        let cfg = load_config(shared_root);
        let mem = load_memory(shared_root, &cfg.profile_key);
        let act = load_activity(shared_root, &cfg.profile_key);
        Self {
            config: Mutex::new(cfg),
            memory: Mutex::new(mem),
            guard: Mutex::new(GuardState::default()),
            pending_drafts: Mutex::new(Vec::new()),
            handoffs: Mutex::new(Vec::new()),
            activity: Mutex::new(act),
            seen_thread_ts: Mutex::new(HashMap::new()),
            last_handled_msg_id: Mutex::new(HashMap::new()),
            debounce_seq: Mutex::new(HashMap::new()),
            active_cancels: Mutex::new(HashMap::new()),
        }
    }

    pub(crate) fn notify_profile_dirty(&self, app: &AppHandle, slot: &str) {
        let app_clone = app.clone();
        let slot_owned = slot.to_string();
        tauri::async_runtime::spawn(async move {
            runner::handle_profile_dirty(app_clone, slot_owned).await;
        });
    }

    pub(crate) async fn cancel_all_in_flight(&self) {
        self.debounce_seq.lock().await.clear();
        let cancels: Vec<AiCancelToken> = self
            .active_cancels
            .lock()
            .await
            .drain()
            .map(|(_, tok)| tok)
            .collect();
        for tok in cancels {
            tok.cancel();
        }
    }
}

pub(crate) fn on_profile_dirty_event(app: &AppHandle, slot: &str) {
    if let Some(mgr) = app.try_state::<BotManager>() {
        mgr.notify_profile_dirty(app, slot);
    }
}
