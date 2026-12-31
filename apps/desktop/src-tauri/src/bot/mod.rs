//! Multi-Role Autonomous Bot subsystem (`agy` ACP + 3-Tier Memory + Knowledge Packs + Guardrails).
//! Runs cleanly inside the foreground parent process, routing reads/sends through the isolated
//! multi-account worker pipe so single-account users incur zero overhead when Bot is disabled.
pub(crate) mod ai_source;
pub(crate) mod commands;
pub(crate) mod guard;
pub(crate) mod knowledge;
pub(crate) mod memory;
pub(crate) mod ocr_helper;
pub(crate) mod preflight;
pub(crate) mod prompt;
pub(crate) mod runner;
pub(crate) mod storage;
pub(crate) mod seed_plan;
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
    // Readers may update the current account, but must release this guard before
    // waiting on AI/network I/O. Every delayed continuation revalidates its ticket.
    pub(crate) generation: tokio::sync::RwLock<u64>,
    check_lock: Mutex<()>,
    restore_on_start: bool,
    pub(crate) restore_pending_unlock: std::sync::atomic::AtomicBool,
    restore_error: Mutex<Option<String>>,
    pub(crate) config: Mutex<BotConfig>,
    pub(crate) seed_preview: Mutex<Option<seed_plan::Plan>>,
    pub(crate) memory: Mutex<BotMemoryStore>,
    memory_writer: Mutex<()>,
    pub(crate) guard: Mutex<GuardState>,
    pub(crate) pending_drafts: Mutex<Vec<BotPendingDraft>>,
    pub(crate) handoffs: Mutex<Vec<BotHandoffAlert>>,
    pub(crate) activity: Mutex<Vec<BotActivityEntry>>,
    pub(crate) activated_at: std::sync::atomic::AtomicI64,
    pub(crate) turn_slots: tokio::sync::Semaphore,
    pub(crate) lanes: Mutex<HashMap<String, std::sync::Arc<Mutex<()>>>>,
    pub(crate) seen_thread_ts: Mutex<HashMap<String, i64>>,
    pub(crate) last_handled_msg_id: Mutex<HashMap<String, String>>,
    pub(crate) debounce_seq: Mutex<HashMap<String, (i64, i64)>>,
    pub(crate) active_cancels: Mutex<HashMap<String, AiCancelToken>>,
    pub(crate) ocr_cache: Mutex<HashMap<String, Option<String>>>,
}

impl BotManager {
    pub(crate) fn new(shared_root: &Path) -> Self {
        let mut cfg = load_config(shared_root);
        let restore_on_start = cfg.enabled && !cfg.emergency_stopped;
        if restore_on_start { cfg.enabled = false; }
        let mem = load_memory(shared_root, &cfg.profile_key);
        let act = load_activity(shared_root, &cfg.profile_key);
        Self {
            generation: Default::default(),
            check_lock: Mutex::new(()),
            restore_on_start,
            restore_pending_unlock: std::sync::atomic::AtomicBool::new(false),
            restore_error: Mutex::default(),
            config: Mutex::new(cfg),
            seed_preview: Mutex::default(),
            memory: Mutex::new(mem),
            memory_writer: Mutex::default(),
            guard: Mutex::new(GuardState::default()),
            pending_drafts: Mutex::new(Vec::new()),
            handoffs: Mutex::new(Vec::new()),
            activity: Mutex::new(act),
            activated_at: std::sync::atomic::AtomicI64::new(memory::now_ms()),
            turn_slots: tokio::sync::Semaphore::new(4),
            lanes: Mutex::new(HashMap::new()),
            seen_thread_ts: Mutex::new(HashMap::new()),
            last_handled_msg_id: Mutex::new(HashMap::new()),
            debounce_seq: Mutex::new(HashMap::new()),
            active_cancels: Mutex::new(HashMap::new()),
            ocr_cache: Mutex::new(HashMap::new()),
        }
    }

    // Callers hold the generation lease through publication. Readers see the
    // previous committed snapshot while the single writer persists a new one.
    pub(crate) async fn write_memory(
        &self,
        root: &Path,
        profile: &str,
        change: impl FnOnce(&mut BotMemoryStore) -> Result<(), String>,
    ) -> Result<(), String> {
        let _writer = self.memory_writer.lock().await;
        self.require_memory_owner(profile).await?;
        let mut next = self.memory.lock().await.clone();
        change(&mut next)?;
        let root = root.to_path_buf();
        let owner = profile.to_owned();
        let committed = tokio::task::spawn_blocking(move || storage::save_memory(&root, &owner, next))
            .await
            .map_err(|e| e.to_string())??;
        *self.memory.lock().await = committed;
        Ok(())
    }

    pub(crate) async fn require_memory_owner(&self, expected: &str) -> Result<(), String> {
        if expected.is_empty() || self.config.lock().await.profile_key != expected {
            return Err("Tài khoản Bot đã thay đổi. Hãy mở lại bộ nhớ.".into());
        }
        Ok(())
    }

    pub(crate) async fn permit(&self, ticket: u64, slot: &str) -> Option<tokio::sync::RwLockReadGuard<'_, u64>> {
        let generation = self.generation.read().await;
        let cfg = self.config.lock().await;
        (*generation == ticket && cfg.enabled && !cfg.emergency_stopped
            && !slot.is_empty() && cfg.profile_key == slot).then_some(generation)
    }

    async fn replace_config(
        &self, root: &Path, mut next: BotConfig, emergency: bool, expected: Option<u64>,
    ) -> Result<BotConfig, String> {
        let mut generation = self.generation.write().await;
        if expected.is_some_and(|ticket| ticket != *generation) {
            return Err("Cấu hình đã thay đổi. Hãy thử lại.".into());
        }
        let mut cfg = self.config.lock().await;
        if emergency {
            let stop = next.emergency_stopped;
            next = cfg.clone();
            next.emergency_stopped = stop;
        } else {
            // A delayed form save must never undo an emergency stop.
            next.emergency_stopped = cfg.emergency_stopped;
        }
        next = storage::sanitize_config(next);
        let switched = cfg.profile_key != next.profile_key;
        if switched {
            next.ai_source_key.clear();
        }
        if next.ai_source_key == next.profile_key {
            next.ai_source_key.clear();
        }
        let source_changed = switched || next.ai_source_key != cfg.ai_source_key;
        if source_changed {
            next.enabled = false;
            next.fast_model.clear();
            next.smart_model.clear();
        }
        if switched {
            next.enabled = false;
            next.web_search_enabled = false;
            next.thread_rules.clear();
            next.blacklist_sender_ids.clear();
            next.blacklist_thread_ids.clear();
        }
        if next.profile_key.is_empty() {
            next.enabled = false;
        }
        // Stop in memory even if persisting the change fails.
        let result = storage::save_config(root, &next);
        if result.is_err() && next.enabled && !next.emergency_stopped {
            return result;
        }
        *generation += 1;
        self.restore_pending_unlock
            .store(false, std::sync::atomic::Ordering::Release);
        self.restore_error.lock().await.take();
        self.seed_preview.lock().await.take();
        self.cancel_all_in_flight().await;
        if next.emergency_stopped { cfg.emergency_stopped = true; }
        if !next.enabled { cfg.enabled = false; }
        let saved = result?;
        if source_changed {
            self.pending_drafts.lock().await.clear();
        }
        if switched {
            *self.memory.lock().await = load_memory(root, &saved.profile_key);
            *self.activity.lock().await = load_activity(root, &saved.profile_key);
            *self.guard.lock().await = GuardState::default();
            self.handoffs.lock().await.clear();
            self.pending_drafts.lock().await.clear();
            self.ocr_cache.lock().await.clear();
        }
        self.activated_at.store(memory::now_ms(), std::sync::atomic::Ordering::Release);
        self.seen_thread_ts.lock().await.clear();
        self.lanes.lock().await.clear();
        self.last_handled_msg_id.lock().await.clear();
        *cfg = saved.clone();
        Ok(saved)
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

#[cfg(test)]
mod lifecycle_tests {
    use super::*;

    #[test]
    fn memory_writes_are_serialized_and_failed_edits_never_become_visible() {
        let dir = std::env::temp_dir().join(format!("bot-writes-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let manager = BotManager::new(&dir);
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(async {
            manager.config.lock().await.profile_key = "A".into();
            let add = |id: &'static str| move |mem: &mut BotMemoryStore| {
                mem.contacts.insert(id.into(), types::BotContactProfile {
                    sender_id: id.into(), ..Default::default()
                });
                Ok(())
            };
            let (a, b) = tokio::join!(
                manager.write_memory(&dir, "A", add("first")),
                manager.write_memory(&dir, "A", add("second")),
            );
            a.unwrap();
            b.unwrap();
            let committed = load_memory(&dir, "A");
            assert_eq!(committed.contacts.len(), 2);
            assert!(manager.write_memory(&dir, "B", add("other")).await.is_err());
            let invalid = dir.join("file");
            std::fs::write(&invalid, b"file").unwrap();
            assert!(manager.write_memory(&invalid, "A", add("failed")).await.is_err());
            assert_eq!(*manager.memory.lock().await, committed);
            assert_eq!(load_memory(&dir, "A"), committed);
        });
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn switching_and_stopping_retire_outstanding_tickets() {
        let dir = std::env::temp_dir().join(format!("bot-session-{}", std::process::id()));
        let manager = BotManager::new(&dir);
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(async {
            let mut cfg = BotConfig { profile_key: "A".into(), enabled: true, ..Default::default() };
            *manager.config.lock().await = cfg.clone();
            assert!(manager.permit(0, "A").await.is_some());
            manager.guard.lock().await.mark_human_takeover("shared", 2, 0);
            manager.seen_thread_ts.lock().await.insert("shared".into(), 12);
            cfg.ai_source_key = "A".into();
            cfg.profile_key = "B".into();
            let saved = manager.replace_config(&dir, cfg.clone(), false, None).await.unwrap();
            assert!(!saved.enabled);
            assert!(saved.ai_source_key.is_empty());
            cfg.ai_source_key.clear();
            assert!(manager.require_memory_owner("A").await.is_err());
            assert!(manager.require_memory_owner("").await.is_err());
            assert!(manager.require_memory_owner("B").await.is_ok());
            assert!(manager.permit(0, "A").await.is_none());
            assert!(manager.guard.lock().await.paused_threads(1).is_empty());
            assert!(manager.seen_thread_ts.lock().await.is_empty());
            manager.replace_config(&dir, cfg.clone(), false, None).await.unwrap();
            let ticket = *manager.generation.read().await;
            assert!(manager.permit(ticket, "B").await.is_some());
            assert!(manager.permit(ticket, "A").await.is_none());
            let stop = BotConfig { emergency_stopped: true, ..Default::default() };
            manager.replace_config(&dir, stop, true, None).await.unwrap();
            assert!(manager.permit(ticket, "B").await.is_none());
            assert!(manager.replace_config(&dir, cfg.clone(), false, Some(ticket)).await.is_err());
            assert!(manager.replace_config(&dir, cfg, false, None).await.unwrap().emergency_stopped);
        });
        let _ = std::fs::remove_dir_all(dir);
    }
}
