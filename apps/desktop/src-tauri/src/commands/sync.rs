use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{Mutex, RwLock};
use zalo_core::chat::parser::format_thread_preview;
use zalo_core::chat::threads;
use zalo_core::chat::{
    format_local_filename_timestamp, PreloadConversResultDto, ThreadKind,
};
use zalo_core::data_dir::StoragePaths;
use zalo_core::gdrive::{
    ensure_relay_disabled, load_or_create_device_id, CloudMasterKey, GDriveClient, GDriveConfigDto,
    GDriveError, GDrivePruneResultDto, GDriveStatusDto, GDriveStorageOverviewDto,
    GDriveStoredConfig, GDriveTokens, OAuthLoopbackFlow, VaultFolderIds, GDRIVE_PHASE_CONNECTING,
    GDRIVE_PHASE_ERROR, GDRIVE_PHASE_IDLE, GDRIVE_PHASE_PAUSED_RELAY, GDRIVE_PHASE_PRUNING,
    GDRIVE_PHASE_REHYDRATING, GDRIVE_PHASE_SYNCING_HISTORY, GDRIVE_PHASE_UPLOADING_MEDIA,
    GDRIVE_PROVIDER_NAME, MIN_VAULT_PASSPHRASE_LEN,
};
use zalo_core::history_backup::{
    build_archive_from_store, open_archive_bytes, seal_archive_bytes, validate_backup_passphrase,
    write_tezabak_atomic, LocalHistoryExportResultDto, LocalHistoryImportResultDto,
};
use zalo_core::media_vault::MediaVault;
use zalo_core::relay::RelayConfig;
use zalo_core::session::{MediaDownloadError, Session};
use zalo_core::store::{
    CloudMediaBreakdown, MediaObjectRecord, MessageStore, MEDIA_CDN_STATUS_EXPIRED,
    MEDIA_LOCAL_STATE_LOCAL, MEDIA_LOCAL_STATE_MISSING,
};

use crate::commands::chat::{persist_recovered_last_messages, resolve_and_upsert_remote_messages};
use crate::delta::{emit_core_delta, CoreDeltaOp, ThreadDeltaPatch};
use crate::file_dialog;
use crate::runtime::{
    chrono_now_ms, clear_expired_session, expired_code, is_matching_account_epoch,
    main_window_hwnd, AppState, TempFileGuard, ThreadMessagesSyncedPayload,
};

fn is_matching_account_epoch_opt<R: tauri::Runtime>(
    app: Option<&AppHandle<R>>,
    expected_epoch: Option<u64>,
) -> bool {
    match (app, expected_epoch) {
        (Some(a), Some(exp)) => {
            a.try_state::<AppState>()
                .map(|st| st.account.current_epoch())
                == Some(exp)
        }
        _ => true,
    }
}

pub(crate) const GDRIVE_MEDIA_SYNC_BATCH_LIMIT: usize = 50;
pub(crate) const GDRIVE_CLOUD_DELETE_BATCH_LIMIT: usize = 100;
pub(crate) const GDRIVE_SYNC_WAKE_COALESCE_SECS: u64 = 2;
pub(crate) const GDRIVE_STARTUP_SYNC_DELAY_SECS: u64 = 5;

pub(crate) fn effective_gdrive_uid(uid: Option<&str>) -> &str {
    uid.map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default")
}

pub(crate) fn check_gdrive_relay_gate(relay_enabled: bool) -> Result<(), String> {
    ensure_relay_disabled(relay_enabled).map_err(|e| e.to_string())
}

pub(crate) fn validate_gdrive_passphrase(passphrase: &str) -> Result<(), String> {
    if passphrase.trim().chars().count() < MIN_VAULT_PASSPHRASE_LEN {
        return Err(format!(
            "Mật khẩu đồng bộ E2EE phải có ít nhất {MIN_VAULT_PASSPHRASE_LEN} ký tự"
        ));
    }
    Ok(())
}

pub(crate) fn compute_prune_cutoff_ts_ms(now_ms: i64, older_than_days: u32) -> i64 {
    let delta_ms = i64::from(older_than_days).saturating_mul(86_400_000);
    now_ms.saturating_sub(delta_ms)
}

pub(crate) fn should_trigger_gdrive_rehydration(
    relay_enabled: bool,
    gdrive_ready: bool,
    primary_err: &anyhow::Error,
    cloud_candidate: Option<&MediaObjectRecord>,
) -> bool {
    if relay_enabled || !gdrive_ready {
        return false;
    }
    let Some(obj) = cloud_candidate else {
        return false;
    };
    if !obj
        .cloud_file_id
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
    {
        return false;
    }
    let can_try_cloud_copy = primary_err
        .downcast_ref::<MediaDownloadError>()
        .is_some_and(|dl| {
            dl.is_cdn_expired()
                || dl.is_unreachable_host()
                || matches!(dl, MediaDownloadError::HttpStatus { status } if *status == 403 || *status == 404 || *status == 410)
        });
    can_try_cloud_copy || obj.local_state == MEDIA_LOCAL_STATE_MISSING
}

pub(crate) struct GDriveInner {
    pub(crate) uid: Option<String>,
    pub(crate) config: GDriveStoredConfig,
    pub(crate) tokens: Option<GDriveTokens>,
    pub(crate) master_key: Option<CloudMasterKey>,
    pub(crate) has_remote_manifest: bool,
    pub(crate) syncing: bool,
    pub(crate) phase: String,
    pub(crate) progress_done: u64,
    pub(crate) progress_total: u64,
    pub(crate) last_sync_ts: Option<i64>,
    pub(crate) last_history_sync_ts: Option<i64>,
    pub(crate) last_error: Option<String>,
}

pub(crate) fn build_gdrive_status_snapshot(
    relay_blocked: bool,
    inner: &GDriveInner,
    breakdown: &CloudMediaBreakdown,
) -> GDriveStatusDto {
    let connected = inner.tokens.is_some();
    let vault_unlocked = connected && inner.master_key.is_some();
    let has_remote_manifest = inner.has_remote_manifest
        || inner
            .tokens
            .as_ref()
            .is_some_and(|t| t.manifest_file_id.is_some());
    let (syncing, phase, progress_done, progress_total) = if relay_blocked {
        (false, GDRIVE_PHASE_PAUSED_RELAY.to_string(), 0, 0)
    } else {
        let p = if inner.phase == GDRIVE_PHASE_PAUSED_RELAY || inner.phase.is_empty() {
            GDRIVE_PHASE_IDLE.to_string()
        } else {
            inner.phase.clone()
        };
        (inner.syncing, p, inner.progress_done, inner.progress_total)
    };
    GDriveStatusDto {
        relay_blocked,
        oauth_configured: inner.config.is_oauth_configured(),
        connected,
        account_email: inner.tokens.as_ref().and_then(|t| t.account_email.clone()),
        account_name: inner.tokens.as_ref().and_then(|t| t.account_name.clone()),
        root_folder_id: inner.tokens.as_ref().and_then(|t| t.root_folder_id.clone()),
        vault_unlocked,
        has_remote_manifest,
        sync_enabled: inner.config.sync_enabled,
        sync_media: inner.config.sync_media,
        sync_history: inner.config.sync_history,
        syncing,
        phase,
        progress_done,
        progress_total,
        pending_media_count: breakdown.pending_count,
        pending_media_bytes: breakdown.pending_bytes,
        last_sync_ts: inner.last_sync_ts,
        last_history_sync_ts: inner.last_history_sync_ts,
        last_error: inner.last_error.clone(),
    }
}

pub struct GDriveRuntime {
    paths: StoragePaths,
    client: GDriveClient,
    device_id: String,
    inner: Mutex<GDriveInner>,
    sync_lock: Mutex<()>,
    connect_lock: Mutex<()>,
    sync_notify: Arc<tokio::sync::Notify>,
    cancel_tx: tokio::sync::watch::Sender<u64>,
    oauth_cancel: Arc<tokio::sync::Notify>,
    bg_task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    rehydrating: std::sync::Mutex<HashMap<String, tokio::sync::watch::Receiver<bool>>>,
}

impl GDriveRuntime {
    pub(crate) fn new(
        paths: StoragePaths,
        uid: Option<&str>,
        last_sync_ts: Option<i64>,
        last_history_sync_ts: Option<i64>,
    ) -> Self {
        let config = GDriveStoredConfig::load_from_file(&paths.gdrive_config_file());
        let device_id = load_or_create_device_id(&paths.gdrive_device_id_file())
            .unwrap_or_else(|_| format!("dev-fallback-{}", std::process::id()));
        let client = GDriveClient::new().expect("Failed to initialize direct Google Drive client");
        let clean_uid = uid
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let (tokens, master_key) = if let Some(ref u) = clean_uid {
            let t = GDriveTokens::load_from_file(&paths.gdrive_tokens_file(Some(u)))
                .ok()
                .flatten();
            let k = if t.is_some() {
                CloudMasterKey::load_from_file(&paths.gdrive_master_key_file(Some(u)))
                    .ok()
                    .flatten()
            } else {
                None
            };
            (t, k)
        } else {
            (None, None)
        };
        let has_remote_manifest = tokens
            .as_ref()
            .is_some_and(|t| t.manifest_file_id.is_some())
            || master_key.is_some();
        let (cancel_tx, _) = tokio::sync::watch::channel(0u64);
        Self {
            paths,
            client,
            device_id,
            inner: Mutex::new(GDriveInner {
                uid: clean_uid,
                config,
                tokens,
                master_key,
                has_remote_manifest,
                syncing: false,
                phase: GDRIVE_PHASE_IDLE.to_string(),
                progress_done: 0,
                progress_total: 0,
                last_sync_ts,
                last_history_sync_ts,
                last_error: None,
            }),
            sync_lock: Mutex::new(()),
            connect_lock: Mutex::new(()),
            sync_notify: Arc::new(tokio::sync::Notify::new()),
            cancel_tx,
            oauth_cancel: Arc::new(tokio::sync::Notify::new()),
            bg_task: Mutex::new(None),
            rehydrating: std::sync::Mutex::new(HashMap::new()),
        }
    }

    pub(crate) fn notify_sync(&self) {
        self.sync_notify.notify_one();
    }

    pub(crate) fn cancel_active_operations(&self) {
        self.cancel_tx.send_modify(|v| *v = v.wrapping_add(1));
        self.oauth_cancel.notify_waiters();
    }

    fn cancel_oauth_flow(&self) {
        self.cancel_tx.send_modify(|v| *v = v.wrapping_add(1));
        self.oauth_cancel.notify_waiters();
    }

    pub(crate) async fn shutdown(&self) {
        self.cancel_active_operations();
        if let Some(handle) = self.bg_task.lock().await.take() {
            handle.abort();
        }
    }

    async fn auto_sync_interval_secs(&self) -> u64 {
        self.inner
            .lock()
            .await
            .config
            .auto_sync_interval_secs
            .clamp(30, 86_400)
    }

    pub(crate) async fn is_connected_and_unlocked(&self) -> bool {
        let guard = self.inner.lock().await;
        guard.tokens.is_some() && guard.master_key.is_some()
    }

    async fn can_background_sync(&self) -> bool {
        let guard = self.inner.lock().await;
        guard.tokens.is_some()
            && guard.master_key.is_some()
            && guard.config.sync_enabled
            && (guard.config.sync_media || guard.config.sync_history)
    }

    async fn snapshot_status(
        &self,
        relay_blocked: bool,
        store: &Arc<Mutex<MessageStore>>,
    ) -> GDriveStatusDto {
        let breakdown = {
            let guard = store.lock().await;
            guard.compute_cloud_media_breakdown().unwrap_or_default()
        };
        let inner = self.inner.lock().await;
        build_gdrive_status_snapshot(relay_blocked, &inner, &breakdown)
    }

    async fn emit_status<R: tauri::Runtime>(
        &self,
        app: &AppHandle<R>,
        relay_blocked: bool,
        store: &Arc<Mutex<MessageStore>>,
    ) -> GDriveStatusDto {
        let status = self.snapshot_status(relay_blocked, store).await;
        let _ = app.emit("core://gdrive-sync-status", &status);
        status
    }

    pub(crate) async fn clear_for_logout_and_emit(
        &self,
        app: &AppHandle,
        relay_cfg: &Arc<Mutex<RelayConfig>>,
        store: &Arc<Mutex<MessageStore>>,
    ) {
        self.cancel_active_operations();
        let relay_enabled = relay_cfg.lock().await.enabled;
        {
            let mut inner = self.inner.lock().await;
            inner.uid = None;
            inner.tokens = None;
            inner.master_key = None;
            inner.has_remote_manifest = false;
            inner.syncing = false;
            inner.phase = if relay_enabled {
                GDRIVE_PHASE_PAUSED_RELAY.to_string()
            } else {
                GDRIVE_PHASE_IDLE.to_string()
            };
            inner.progress_done = 0;
            inner.progress_total = 0;
            inner.last_sync_ts = None;
            inner.last_history_sync_ts = None;
            inner.last_error = None;
        }
        let _ = self.emit_status(app, relay_enabled, store).await;
    }

    pub(crate) async fn rebind_for_uid_and_emit(
        &self,
        app: &AppHandle,
        uid: Option<&str>,
        relay_cfg: &Arc<Mutex<RelayConfig>>,
        store: &Arc<Mutex<MessageStore>>,
    ) {
        self.cancel_active_operations();
        let clean_uid = uid
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let (last_sync_ts, last_history_sync_ts) = {
            let guard = store.lock().await;
            (
                guard.get_gdrive_last_sync_ts().ok().flatten(),
                guard.get_gdrive_last_history_sync_ts().ok().flatten(),
            )
        };
        let (tokens, master_key) = if let Some(ref u) = clean_uid {
            let t = GDriveTokens::load_from_file(&self.paths.gdrive_tokens_file(Some(u)))
                .ok()
                .flatten();
            let k = if t.is_some() {
                CloudMasterKey::load_from_file(&self.paths.gdrive_master_key_file(Some(u)))
                    .ok()
                    .flatten()
            } else {
                None
            };
            (t, k)
        } else {
            (None, None)
        };
        let relay_enabled = relay_cfg.lock().await.enabled;
        let should_wake = {
            let mut inner = self.inner.lock().await;
            inner.uid = clean_uid;
            inner.has_remote_manifest = tokens
                .as_ref()
                .is_some_and(|t| t.manifest_file_id.is_some())
                || master_key.is_some();
            inner.tokens = tokens;
            inner.master_key = master_key;
            inner.syncing = false;
            inner.phase = if relay_enabled {
                GDRIVE_PHASE_PAUSED_RELAY.to_string()
            } else {
                GDRIVE_PHASE_IDLE.to_string()
            };
            inner.progress_done = 0;
            inner.progress_total = 0;
            inner.last_sync_ts = last_sync_ts;
            inner.last_history_sync_ts = last_history_sync_ts;
            inner.last_error = None;
            !relay_enabled
                && inner.config.sync_enabled
                && inner.tokens.is_some()
                && inner.master_key.is_some()
        };
        let _ = self.emit_status(app, relay_enabled, store).await;
        if should_wake {
            self.notify_sync();
        }
    }

    pub(crate) async fn pause_for_relay_and_emit(
        &self,
        app: &AppHandle,
        store: &Arc<Mutex<MessageStore>>,
    ) -> GDriveStatusDto {
        self.cancel_active_operations();
        {
            let mut inner = self.inner.lock().await;
            inner.syncing = false;
            inner.phase = GDRIVE_PHASE_PAUSED_RELAY.to_string();
            inner.progress_done = 0;
            inner.progress_total = 0;
        }
        self.emit_status(app, true, store).await
    }

    pub(crate) async fn resume_after_relay_and_emit(
        &self,
        app: &AppHandle,
        store: &Arc<Mutex<MessageStore>>,
    ) -> GDriveStatusDto {
        let should_wake = {
            let mut inner = self.inner.lock().await;
            if inner.phase == GDRIVE_PHASE_PAUSED_RELAY {
                inner.phase = GDRIVE_PHASE_IDLE.to_string();
            }
            inner.config.sync_enabled && inner.tokens.is_some() && inner.master_key.is_some()
        };
        let status = self.emit_status(app, false, store).await;
        if should_wake {
            self.notify_sync();
        }
        status
    }

    async fn ensure_fresh_tokens(
        &self,
        relay_enabled: bool,
    ) -> Result<(GDriveTokens, Option<String>), GDriveError> {
        ensure_relay_disabled(relay_enabled)?;
        let (mut tokens, oauth_cfg, uid_opt) = {
            let inner = self.inner.lock().await;
            let tokens = inner.tokens.clone().ok_or(GDriveError::NotConnected)?;
            let oauth_cfg = inner.config.resolve_oauth_config()?;
            (tokens, oauth_cfg, inner.uid.clone())
        };
        let refreshed = self
            .client
            .refresh_access_token_with_broker(
                relay_enabled,
                &oauth_cfg.client_id,
                oauth_cfg.client_secret.as_deref(),
                oauth_cfg.token_broker_url.as_deref(),
                &mut tokens,
            )
            .await?;
        if refreshed {
            let mut inner = self.inner.lock().await;
            if inner.uid == uid_opt && inner.tokens.is_some() {
                tokens.save_to_file(&self.paths.gdrive_tokens_file(uid_opt.as_deref()))?;
                inner.tokens = Some(tokens.clone());
            }
        }
        Ok((tokens, uid_opt))
    }

    async fn ensure_folders_cached(
        &self,
        relay_enabled: bool,
        tokens: &mut GDriveTokens,
        uid_opt: Option<&str>,
    ) -> Result<VaultFolderIds, GDriveError> {
        ensure_relay_disabled(relay_enabled)?;
        let access_token = tokens.access_token.clone();
        let (folders, updated) = self
            .client
            .verify_or_recover_vault_folders(
                relay_enabled,
                &access_token,
                effective_gdrive_uid(uid_opt),
                tokens,
            )
            .await?;
        if updated {
            let mut inner = self.inner.lock().await;
            if inner.uid.as_deref() == uid_opt && inner.tokens.is_some() {
                let _ = tokens.save_to_file(&self.paths.gdrive_tokens_file(uid_opt));
                inner.tokens = Some(tokens.clone());
                inner.has_remote_manifest = folders.manifest_file_id.is_some();
            }
        }
        Ok(folders)
    }
}

pub(crate) fn spawn_gdrive_background_sync_loop(
    app: AppHandle,
    gdrive: Arc<GDriveRuntime>,
    relay_cfg: Arc<Mutex<RelayConfig>>,
    store: Arc<Mutex<MessageStore>>,
    media_vault: Arc<RwLock<Arc<MediaVault>>>,
) {
    let gdrive_bg = gdrive.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let mut first_tick = true;
        loop {
            let interval_secs = if first_tick && gdrive_bg.can_background_sync().await {
                first_tick = false;
                GDRIVE_STARTUP_SYNC_DELAY_SECS
            } else {
                first_tick = false;
                gdrive_bg.auto_sync_interval_secs().await
            };
            let woke_by_notify = tokio::select! {
                _ = tokio::time::sleep(std::time::Duration::from_secs(interval_secs)) => false,
                _ = gdrive_bg.sync_notify.notified() => true,
            };
            if woke_by_notify {
                tokio::time::sleep(std::time::Duration::from_secs(
                    GDRIVE_SYNC_WAKE_COALESCE_SECS,
                ))
                .await;
            }
            let relay_enabled = relay_cfg.lock().await.enabled;
            if relay_enabled || !gdrive_bg.can_background_sync().await {
                continue;
            }
            let _ =
                run_gdrive_sync_cycle(&app, &gdrive_bg, &relay_cfg, &store, &media_vault, false)
                    .await;
        }
    });
    tauri::async_runtime::spawn(async move {
        let mut guard = gdrive.bg_task.lock().await;
        if let Some(prev) = guard.replace(handle) {
            prev.abort();
        }
    });
}

pub(crate) enum SyncCycleOutcome {
    Finished,
    Cancelled,
}

pub(crate) async fn run_gdrive_sync_cycle(
    app: &AppHandle,
    gdrive: &Arc<GDriveRuntime>,
    relay_cfg: &Arc<Mutex<RelayConfig>>,
    store: &Arc<Mutex<MessageStore>>,
    media_vault: &Arc<RwLock<Arc<MediaVault>>>,
    force: bool,
) -> Result<GDriveStatusDto, String> {
    let initial_relay = relay_cfg.lock().await.enabled;
    if initial_relay {
        let status = gdrive.snapshot_status(true, store).await;
        return if force {
            Err(GDriveError::RelayBlocked.to_string())
        } else {
            Ok(status)
        };
    }

    let _sync_guard = if force {
        gdrive.sync_lock.lock().await
    } else {
        match gdrive.sync_lock.try_lock() {
            Ok(g) => g,
            Err(_) => {
                let relay_now = relay_cfg.lock().await.enabled;
                return Ok(gdrive.snapshot_status(relay_now, store).await);
            }
        }
    };

    let relay_now = relay_cfg.lock().await.enabled;
    if relay_now {
        let status = gdrive.snapshot_status(true, store).await;
        return if force {
            Err(GDriveError::RelayBlocked.to_string())
        } else {
            Ok(status)
        };
    }

    enum SyncPrep {
        Ready {
            master_key: CloudMasterKey,
            uid_opt: Option<String>,
            sync_media: bool,
            sync_history: bool,
            cancel_rx: tokio::sync::watch::Receiver<u64>,
        },
        NotConnected,
        VaultLocked,
        Skip,
    }
    let expected_epoch = app
        .try_state::<AppState>()
        .map(|st| st.account.current_epoch());
    let prep = {
        let mut inner = gdrive.inner.lock().await;
        let mut cancel_rx = gdrive.cancel_tx.subscribe();
        let _ = cancel_rx.borrow_and_update();
        if !is_matching_account_epoch(app, expected_epoch) {
            SyncPrep::Skip
        } else if inner.tokens.is_none() {
            SyncPrep::NotConnected
        } else if let Some(mk) = inner.master_key.clone() {
            if (!force && !inner.config.sync_enabled)
                || (!inner.config.sync_media && !inner.config.sync_history)
            {
                SyncPrep::Skip
            } else {
                inner.syncing = true;
                inner.last_error = None;
                inner.progress_done = 0;
                inner.progress_total = 0;
                inner.phase = if inner.config.sync_media {
                    GDRIVE_PHASE_UPLOADING_MEDIA.to_string()
                } else {
                    GDRIVE_PHASE_SYNCING_HISTORY.to_string()
                };
                SyncPrep::Ready {
                    master_key: mk,
                    uid_opt: inner.uid.clone(),
                    sync_media: inner.config.sync_media,
                    sync_history: inner.config.sync_history,
                    cancel_rx,
                }
            }
        } else {
            SyncPrep::VaultLocked
        }
    };
    let (master_key, uid_opt, sync_media, sync_history, mut cancel_rx) = match prep {
        SyncPrep::Ready {
            master_key,
            uid_opt,
            sync_media,
            sync_history,
            cancel_rx,
        } => (master_key, uid_opt, sync_media, sync_history, cancel_rx),
        SyncPrep::NotConnected => {
            return if force {
                Err(GDriveError::NotConnected.to_string())
            } else {
                Ok(gdrive.snapshot_status(false, store).await)
            };
        }
        SyncPrep::VaultLocked => {
            return if force {
                Err(GDriveError::VaultLocked.to_string())
            } else {
                Ok(gdrive.snapshot_status(false, store).await)
            };
        }
        SyncPrep::Skip => {
            return Ok(gdrive.snapshot_status(false, store).await);
        }
    };

    if is_matching_account_epoch(app, expected_epoch) {
        let _ = gdrive.emit_status(app, false, store).await;
    }

    let sync_body = async {
        if !is_matching_account_epoch(app, expected_epoch) {
            return Ok(SyncCycleOutcome::Cancelled);
        }
        let relay_tokens = relay_cfg.lock().await.enabled;
        let (mut tokens, token_uid) = gdrive
            .ensure_fresh_tokens(relay_tokens)
            .await
            .map_err(|e| e.to_string())?;
        if token_uid != uid_opt || !is_matching_account_epoch(app, expected_epoch) {
            return Ok(SyncCycleOutcome::Cancelled);
        }
        let relay_folders = relay_cfg.lock().await.enabled;
        let folders = gdrive
            .ensure_folders_cached(relay_folders, &mut tokens, uid_opt.as_deref())
            .await
            .map_err(|e| e.to_string())?;
        if !is_matching_account_epoch(app, expected_epoch) {
            return Ok(SyncCycleOutcome::Cancelled);
        }

        if let Some((reset_blobs, reset_history)) = gdrive
            .client
            .take_pending_store_recovery_reset(effective_gdrive_uid(uid_opt.as_deref()))
        {
            {
                let guard = store.lock().await;
                if !is_matching_account_epoch(app, expected_epoch) {
                    return Ok(SyncCycleOutcome::Cancelled);
                }
                guard
                    .reset_gdrive_sync_state_for_vault_recovery(reset_blobs, reset_history)
                    .map_err(|e| e.to_string())?;
            }
            if reset_history {
                let mut inner = gdrive.inner.lock().await;
                if inner.uid == uid_opt && is_matching_account_epoch(app, expected_epoch) {
                    inner.last_history_sync_ts = None;
                }
            }
        }

        let mut media_err: Option<String> = None;
        if sync_media {
            let media_res: Result<(), GDriveError> = async {
                let vault = media_vault.read().await.clone();
                if !is_matching_account_epoch(app, expected_epoch) {
                    return Ok(());
                }
                let initial_pending = {
                    let guard = store.lock().await;
                    if !is_matching_account_epoch(app, expected_epoch) {
                        return Ok(());
                    }
                    guard
                        .compute_cloud_media_breakdown()
                        .map(|b| b.pending_count)
                        .unwrap_or(0)
                };
                if initial_pending > 0 {
                    {
                        let mut inner = gdrive.inner.lock().await;
                        if inner.uid != uid_opt || !is_matching_account_epoch(app, expected_epoch) {
                            return Ok(());
                        }
                        inner.phase = GDRIVE_PHASE_UPLOADING_MEDIA.to_string();
                        inner.progress_done = 0;
                        inner.progress_total = initial_pending;
                    }
                    if is_matching_account_epoch(app, expected_epoch) {
                        let _ = gdrive.emit_status(app, false, store).await;
                    }

                    let mut attempted = std::collections::HashSet::<String>::new();
                    let mut uploaded_count: u64 = 0;
                    let mut first_blob_err: Option<String> = None;
                    loop {
                        if !is_matching_account_epoch(app, expected_epoch) {
                            return Ok(());
                        }
                        let batch = {
                            let guard = store.lock().await;
                            if !is_matching_account_epoch(app, expected_epoch) {
                                return Ok(());
                            }
                            guard
                                .list_pending_cloud_uploads(GDRIVE_MEDIA_SYNC_BATCH_LIMIT)
                                .map_err(|e| {
                                    GDriveError::Other(format!(
                                        "SQLite pending cloud uploads failed: {e}"
                                    ))
                                })?
                        };
                        let next_items: Vec<MediaObjectRecord> = batch
                            .into_iter()
                            .filter(|obj| attempted.insert(obj.sha256.clone()))
                            .collect();
                        if next_items.is_empty() {
                            break;
                        }

                        for obj in next_items {
                            if !is_matching_account_epoch(app, expected_epoch) {
                                return Ok(());
                            }
                            let relay_step = relay_cfg.lock().await.enabled;
                            ensure_relay_disabled(relay_step)?;

                            let (fresh_tokens, step_uid) =
                                gdrive.ensure_fresh_tokens(relay_step).await?;
                            if step_uid != uid_opt
                                || !is_matching_account_epoch(app, expected_epoch)
                            {
                                return Ok(());
                            }
                            tokens = fresh_tokens;

                            let blob_name = format!("{}.tzmb", obj.sha256);
                            let existing_id = gdrive
                                .client
                                .find_file_in_folder(
                                    relay_step,
                                    &tokens.access_token,
                                    &folders.blobs_folder_id,
                                    &blob_name,
                                    None,
                                )
                                .await?
                                .map(|f| f.id);

                            let cloud_file_id = if let Some(fid) = existing_id {
                                fid
                            } else {
                                let tmp_guard = TempFileGuard::new(
                                    vault.next_cloud_tmp_path("gdrive-up", "tzmb"),
                                );
                                if let Err(prep_err) = vault
                                    .prepare_cloud_encrypted_temp(
                                        &obj,
                                        master_key.as_bytes(),
                                        tmp_guard.path(),
                                    )
                                    .await
                                {
                                    if !is_matching_account_epoch(app, expected_epoch) {
                                        return Ok(());
                                    }
                                    let missing_on_disk = obj
                                        .local_rel_path
                                        .as_deref()
                                        .and_then(|rel| vault.resolve_blob_path(rel).ok())
                                        .is_some_and(|p| !p.exists());
                                    if missing_on_disk {
                                        let guard = store.lock().await;
                                        if is_matching_account_epoch(app, expected_epoch) {
                                            let _ = guard.mark_media_evicted(&obj.sha256);
                                        }
                                        continue;
                                    }
                                    {
                                        let guard = store.lock().await;
                                        if is_matching_account_epoch(app, expected_epoch) {
                                            let _ = guard.record_media_cloud_upload_failure(
                                                &obj.sha256,
                                                chrono_now_ms(),
                                            );
                                        }
                                    }
                                    if first_blob_err.is_none() {
                                        first_blob_err = Some(format!(
                                            "Không chuẩn bị được tệp mã hóa đám mây: {prep_err}"
                                        ));
                                    }
                                    continue;
                                }

                                let relay_upload = relay_cfg.lock().await.enabled;
                                ensure_relay_disabled(relay_upload)?;

                                let fid = gdrive
                                    .client
                                    .upload_file_resumable(
                                        relay_upload,
                                        &tokens.access_token,
                                        &folders.blobs_folder_id,
                                        &blob_name,
                                        "application/octet-stream",
                                        tmp_guard.path(),
                                    )
                                    .await?;
                                drop(tmp_guard);
                                fid
                            };

                            let synced_ts = chrono_now_ms();
                            {
                                let guard = store.lock().await;
                                if !is_matching_account_epoch(app, expected_epoch) {
                                    return Ok(());
                                }
                                guard
                                    .mark_media_cloud_synced(
                                        &obj.sha256,
                                        GDRIVE_PROVIDER_NAME,
                                        &cloud_file_id,
                                        1,
                                        synced_ts,
                                    )
                                    .map_err(|e| {
                                        GDriveError::Other(format!(
                                            "SQLite mark_media_cloud_synced: {e}"
                                        ))
                                    })?;
                            }
                            uploaded_count = uploaded_count.saturating_add(1);
                            {
                                let mut inner = gdrive.inner.lock().await;
                                if inner.uid != uid_opt
                                    || !is_matching_account_epoch(app, expected_epoch)
                                {
                                    return Ok(());
                                }
                                inner.progress_done = uploaded_count;
                                if inner.progress_total < uploaded_count {
                                    inner.progress_total = uploaded_count;
                                }
                            }
                            if is_matching_account_epoch(app, expected_epoch) {
                                let _ = gdrive.emit_status(app, false, store).await;
                            }
                        }
                    }
                    if let Some(err_msg) = first_blob_err {
                        return Err(GDriveError::Other(err_msg));
                    }
                }
                Ok(())
            }
            .await;
            if !is_matching_account_epoch(app, expected_epoch) {
                return Ok(SyncCycleOutcome::Cancelled);
            }
            if let Err(err) = media_res {
                if matches!(err, GDriveError::RelayBlocked) {
                    return Err(err.to_string());
                }
                media_err = Some(err.to_string());
            }
        }

        if sync_history {
            if !is_matching_account_epoch(app, expected_epoch) {
                return Ok(SyncCycleOutcome::Cancelled);
            }
            let relay_hist = relay_cfg.lock().await.enabled;
            check_gdrive_relay_gate(relay_hist)?;

            {
                let mut inner = gdrive.inner.lock().await;
                if inner.uid != uid_opt || !is_matching_account_epoch(app, expected_epoch) {
                    return Ok(SyncCycleOutcome::Cancelled);
                }
                inner.phase = GDRIVE_PHASE_SYNCING_HISTORY.to_string();
                inner.progress_done = 0;
                inner.progress_total = 0;
            }
            if is_matching_account_epoch(app, expected_epoch) {
                let _ = gdrive.emit_status(app, false, store).await;
            }

            let (fresh_tokens, hist_uid) = gdrive
                .ensure_fresh_tokens(relay_hist)
                .await
                .map_err(|e| e.to_string())?;
            if hist_uid != uid_opt || !is_matching_account_epoch(app, expected_epoch) {
                return Ok(SyncCycleOutcome::Cancelled);
            }
            tokens = fresh_tokens;

            let last_hist_ts = {
                let guard = store.lock().await;
                if !is_matching_account_epoch(app, expected_epoch) {
                    return Ok(SyncCycleOutcome::Cancelled);
                }
                guard
                    .get_gdrive_last_history_sync_ts()
                    .ok()
                    .flatten()
                    .unwrap_or(0)
            };

            let vault_for_hist = media_vault.read().await.clone();
            if !is_matching_account_epoch(app, expected_epoch) {
                return Ok(SyncCycleOutcome::Cancelled);
            }
            let report = gdrive
                .client
                .sync_history_deltas(
                    relay_hist,
                    &tokens.access_token,
                    &folders.history_folder_id,
                    store,
                    &master_key,
                    effective_gdrive_uid(uid_opt.as_deref()),
                    &gdrive.device_id,
                    last_hist_ts,
                )
                .await
                .map_err(|e| e.to_string())?;

            if !is_matching_account_epoch(app, expected_epoch) {
                return Ok(SyncCycleOutcome::Cancelled);
            }
            let persisted_hist_ts = {
                let guard = store.lock().await;
                if !is_matching_account_epoch(app, expected_epoch) {
                    return Ok(SyncCycleOutcome::Cancelled);
                }
                guard.get_gdrive_last_history_sync_ts().ok().flatten()
            };
            {
                let mut inner = gdrive.inner.lock().await;
                if inner.uid != uid_opt || !is_matching_account_epoch(app, expected_epoch) {
                    return Ok(SyncCycleOutcome::Cancelled);
                }
                if let Some(ts) = persisted_hist_ts {
                    inner.last_history_sync_ts = Some(ts);
                } else if report.new_last_history_sync_ts > 0 {
                    inner.last_history_sync_ts = Some(report.new_last_history_sync_ts);
                }
            }
            if !report.orphaned_local_paths.is_empty()
                && is_matching_account_epoch(app, expected_epoch)
            {
                vault_for_hist
                    .unlink_rel_paths(&report.orphaned_local_paths)
                    .await;
            }
            if !is_matching_account_epoch(app, expected_epoch) {
                return Ok(SyncCycleOutcome::Cancelled);
            }
            if !report.deleted_thread_ids.is_empty() {
                for tid in &report.deleted_thread_ids {
                    let _ = app.emit(
                        "core://thread-deleted",
                        serde_json::json!({ "thread_id": tid }),
                    );
                }
                if let Some(st) = app.try_state::<AppState>() {
                    st.scheduler.notify_changed();
                }
                let _ = app.emit("core://schedule-updated", ());
            }
            if report.downloaded_deltas > 0
                || report.applied_messages > 0
                || report.deleted_messages > 0
                || report.deleted_threads > 0
            {
                if report.applied_messages > 0 {
                    if let Some(st) = app.try_state::<AppState>() {
                        crate::runtime::run_expired_messages_purge_pass(app, &st).await;
                    }
                }
                let _ = app.emit("core://threads-updated", ());
            }
        }

        {
            if !is_matching_account_epoch(app, expected_epoch) {
                return Ok(SyncCycleOutcome::Cancelled);
            }
            let relay_prune = relay_cfg.lock().await.enabled;
            check_gdrive_relay_gate(relay_prune)?;
            let has_pending_deletes = {
                let guard = store.lock().await;
                if !is_matching_account_epoch(app, expected_epoch) {
                    return Ok(SyncCycleOutcome::Cancelled);
                }
                guard
                    .list_pending_cloud_deletes(1)
                    .map(|rows| !rows.is_empty())
                    .unwrap_or(false)
            };
            if has_pending_deletes {
                let (fresh_tokens, prune_uid) = gdrive
                    .ensure_fresh_tokens(relay_prune)
                    .await
                    .map_err(|e| e.to_string())?;
                if prune_uid != uid_opt || !is_matching_account_epoch(app, expected_epoch) {
                    return Ok(SyncCycleOutcome::Cancelled);
                }
                tokens = fresh_tokens;
                match gdrive
                    .client
                    .drain_pending_cloud_deletes(
                        relay_prune,
                        &tokens.access_token,
                        store,
                        GDRIVE_CLOUD_DELETE_BATCH_LIMIT,
                    )
                    .await
                {
                    Ok(_) => {}
                    Err(GDriveError::RelayBlocked) => {
                        return Err(GDriveError::RelayBlocked.to_string());
                    }
                    Err(_) => {
                    }
                }
            }
        }

        if !is_matching_account_epoch(app, expected_epoch) {
            return Ok(SyncCycleOutcome::Cancelled);
        }
        let now_ms = chrono_now_ms();
        {
            let guard = store.lock().await;
            if !is_matching_account_epoch(app, expected_epoch) {
                return Ok(SyncCycleOutcome::Cancelled);
            }
            let _ = guard.set_gdrive_last_sync_ts(now_ms);
        }
        {
            let mut inner = gdrive.inner.lock().await;
            if inner.uid != uid_opt || !is_matching_account_epoch(app, expected_epoch) {
                return Ok(SyncCycleOutcome::Cancelled);
            }
            inner.last_sync_ts = Some(now_ms);
        }
        if let Some(err) = media_err {
            return Err(err);
        }
        Ok::<SyncCycleOutcome, String>(SyncCycleOutcome::Finished)
    };

    let outcome = tokio::select! {
        biased;
        _ = cancel_rx.changed() => Ok(SyncCycleOutcome::Cancelled),
        res = sync_body => res,
    };

    let relay_after = relay_cfg.lock().await.enabled;
    match outcome {
        Ok(SyncCycleOutcome::Finished) => {
            let same_account = {
                let mut inner = gdrive.inner.lock().await;
                if inner.uid == uid_opt && is_matching_account_epoch(app, expected_epoch) {
                    inner.syncing = false;
                    inner.phase = if relay_after {
                        GDRIVE_PHASE_PAUSED_RELAY.to_string()
                    } else {
                        GDRIVE_PHASE_IDLE.to_string()
                    };
                    inner.progress_done = 0;
                    inner.progress_total = 0;
                    inner.last_error = None;
                    true
                } else {
                    false
                }
            };
            if same_account {
                Ok(gdrive.emit_status(app, relay_after, store).await)
            } else {
                Ok(gdrive.snapshot_status(relay_after, store).await)
            }
        }
        Ok(SyncCycleOutcome::Cancelled) => {
            let same_account = {
                let mut inner = gdrive.inner.lock().await;
                if inner.uid == uid_opt && is_matching_account_epoch(app, expected_epoch) {
                    inner.syncing = false;
                    inner.phase = if relay_after {
                        GDRIVE_PHASE_PAUSED_RELAY.to_string()
                    } else {
                        GDRIVE_PHASE_IDLE.to_string()
                    };
                    inner.progress_done = 0;
                    inner.progress_total = 0;
                    true
                } else {
                    false
                }
            };
            let status = if same_account {
                gdrive.emit_status(app, relay_after, store).await
            } else {
                gdrive.snapshot_status(relay_after, store).await
            };
            if force && relay_after {
                Err(GDriveError::RelayBlocked.to_string())
            } else {
                Ok(status)
            }
        }
        Err(err_msg) => {
            let same_account = {
                let mut inner = gdrive.inner.lock().await;
                if inner.uid == uid_opt && is_matching_account_epoch(app, expected_epoch) {
                    inner.syncing = false;
                    if relay_after {
                        inner.phase = GDRIVE_PHASE_PAUSED_RELAY.to_string();
                        inner.last_error = None;
                    } else {
                        inner.phase = GDRIVE_PHASE_ERROR.to_string();
                        inner.last_error = Some(err_msg.clone());
                    }
                    inner.progress_done = 0;
                    inner.progress_total = 0;
                    true
                } else {
                    false
                }
            };
            if same_account {
                let _ = gdrive.emit_status(app, relay_after, store).await;
            }
            Err(if relay_after {
                GDriveError::RelayBlocked.to_string()
            } else {
                err_msg
            })
        }
    }
}

pub(crate) struct CloudLookupResult {
    obj: MediaObjectRecord,
    original_name: Option<String>,
    cdn_expired: bool,
}

pub(crate) async fn lookup_cloud_candidate(
    store: &Arc<Mutex<MessageStore>>,
    url: &str,
    kind: &str,
    msg_ref: Option<(&str, &str)>,
) -> Option<CloudLookupResult> {
    lookup_cloud_candidate_with_reader(None, store, url, kind, msg_ref).await
}

pub(crate) async fn lookup_cloud_candidate_with_reader(
    store_reader: Option<&Arc<zalo_core::store::MessageStoreReader>>,
    store: &Arc<Mutex<MessageStore>>,
    url: &str,
    kind: &str,
    msg_ref: Option<(&str, &str)>,
) -> Option<CloudLookupResult> {
    let variant = if kind.eq_ignore_ascii_case("thumb") {
        "thumb"
    } else {
        "primary"
    };
    if let Some(reader) = store_reader {
        let reader_c = Arc::clone(reader);
        let url_owned = url.to_string();
        let variant_owned = variant.to_string();
        let msg_ref_owned = msg_ref.map(|(t, m)| (t.to_string(), m.to_string()));
        return tokio::task::spawn_blocking(move || {
            if let Some((ref tid, ref mid)) = msg_ref_owned {
                if let Ok(Some(obj)) = reader_c.lookup_media_by_msg(tid, mid, &variant_owned) {
                    if obj
                        .cloud_file_id
                        .as_deref()
                        .is_some_and(|s| !s.trim().is_empty())
                    {
                        let mm = reader_c
                            .get_message_media_record(tid, mid, &variant_owned)
                            .ok()
                            .flatten();
                        let original_name = mm.as_ref().and_then(|r| r.original_name.clone());
                        let cdn_expired = mm
                            .as_ref()
                            .is_some_and(|r| r.cdn_status == MEDIA_CDN_STATUS_EXPIRED);
                        return Some(CloudLookupResult {
                            obj,
                            original_name,
                            cdn_expired,
                        });
                    }
                }
            }
            if !url_owned.trim().is_empty() {
                let url_hash = MediaVault::sha256_url(&url_owned);
                if let Ok(Some(obj)) = reader_c.lookup_media_by_url_hash(&url_hash) {
                    if obj
                        .cloud_file_id
                        .as_deref()
                        .is_some_and(|s| !s.trim().is_empty())
                    {
                        let mm = reader_c
                            .get_message_media_record("__url__", &url_hash, &variant_owned)
                            .ok()
                            .flatten();
                        let original_name = mm.as_ref().and_then(|r| r.original_name.clone());
                        let cdn_expired = mm
                            .as_ref()
                            .is_some_and(|r| r.cdn_status == MEDIA_CDN_STATUS_EXPIRED);
                        return Some(CloudLookupResult {
                            obj,
                            original_name,
                            cdn_expired,
                        });
                    }
                }
            }
            None
        })
        .await
        .ok()
        .flatten();
    }
    let guard = store.lock().await;
    if let Some((tid, mid)) = msg_ref {
        if let Ok(Some(obj)) = guard.lookup_media_by_msg(tid, mid, variant) {
            if obj
                .cloud_file_id
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
            {
                let mm = guard
                    .get_message_media_record(tid, mid, variant)
                    .ok()
                    .flatten();
                let original_name = mm.as_ref().and_then(|r| r.original_name.clone());
                let cdn_expired = mm
                    .as_ref()
                    .is_some_and(|r| r.cdn_status == MEDIA_CDN_STATUS_EXPIRED);
                return Some(CloudLookupResult {
                    obj,
                    original_name,
                    cdn_expired,
                });
            }
        }
    }
    if !url.trim().is_empty() {
        let url_hash = MediaVault::sha256_url(url);
        if let Ok(Some(obj)) = guard.lookup_media_by_url_hash(&url_hash) {
            if obj
                .cloud_file_id
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
            {
                let mm = guard
                    .get_message_media_record("__url__", &url_hash, variant)
                    .ok()
                    .flatten();
                let original_name = mm.as_ref().and_then(|r| r.original_name.clone());
                let cdn_expired = mm
                    .as_ref()
                    .is_some_and(|r| r.cdn_status == MEDIA_CDN_STATUS_EXPIRED);
                return Some(CloudLookupResult {
                    obj,
                    original_name,
                    cdn_expired,
                });
            }
        }
    }
    None
}

pub(crate) async fn try_rehydrate_local_hit(
    vault: &Arc<MediaVault>,
    store: &Arc<Mutex<MessageStore>>,
    sha256: &str,
) -> Option<MediaObjectRecord> {
    let obj = {
        let guard = store.lock().await;
        guard.get_media_object(sha256).ok().flatten()?
    };
    if obj.local_state != MEDIA_LOCAL_STATE_LOCAL {
        return None;
    }
    let rel = obj.local_rel_path.as_deref()?;
    let path = vault.resolve_blob_path(rel).ok()?;
    if tokio::fs::try_exists(&path).await.unwrap_or(false) {
        Some(obj)
    } else {
        None
    }
}

pub(crate) struct RehydrateLeaderGuard<'a> {
    pub(crate) map: &'a std::sync::Mutex<HashMap<String, tokio::sync::watch::Receiver<bool>>>,
    pub(crate) sha: String,
    pub(crate) tx: Option<tokio::sync::watch::Sender<bool>>,
}

impl Drop for RehydrateLeaderGuard<'_> {
    fn drop(&mut self) {
        {
            let mut map = self.map.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&self.sha);
        }
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(true);
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn rehydrate_cloud_object<R: tauri::Runtime>(
    app: Option<&AppHandle<R>>,
    vault: &Arc<MediaVault>,
    store: &Arc<Mutex<MessageStore>>,
    gdrive: &Arc<GDriveRuntime>,
    relay_cfg: &Arc<Mutex<RelayConfig>>,
    candidate: &CloudLookupResult,
    url: &str,
    kind: &str,
    msg_ref: Option<(&str, &str)>,
) -> Result<MediaObjectRecord, GDriveError> {
    let expected_epoch = app
        .and_then(|a| a.try_state::<AppState>())
        .map(|st| st.account.current_epoch());
    let sha = candidate.obj.sha256.clone();
    let cloud_file_id = candidate
        .obj
        .cloud_file_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .ok_or(GDriveError::NotFound)?;

    loop {
        if !is_matching_account_epoch_opt(app, expected_epoch) {
            return Err(GDriveError::NotConnected);
        }
        enum RehydrateSlot<'a> {
            Leader(RehydrateLeaderGuard<'a>),
            Follower(tokio::sync::watch::Receiver<bool>),
        }
        let slot = {
            let mut map = gdrive
                .rehydrating
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(existing) = map.get(&sha) {
                RehydrateSlot::Follower(existing.clone())
            } else {
                let (tx, rx) = tokio::sync::watch::channel(false);
                map.insert(sha.clone(), rx);
                RehydrateSlot::Leader(RehydrateLeaderGuard {
                    map: &gdrive.rehydrating,
                    sha: sha.clone(),
                    tx: Some(tx),
                })
            }
        };
        match slot {
            RehydrateSlot::Follower(mut rx) => {
                let _ = rx.wait_for(|&done| done).await;
                if !is_matching_account_epoch_opt(app, expected_epoch) {
                    return Err(GDriveError::NotConnected);
                }
                if let Some(hit) = try_rehydrate_local_hit(vault, store, &sha).await {
                    return Ok(hit);
                }
                if relay_cfg.lock().await.enabled {
                    return Err(GDriveError::RelayBlocked);
                }
                let still_has_cloud = {
                    let guard = store.lock().await;
                    if !is_matching_account_epoch_opt(app, expected_epoch) {
                        return Err(GDriveError::NotConnected);
                    }
                    guard
                        .get_media_object(&sha)
                        .ok()
                        .flatten()
                        .and_then(|o| o.cloud_file_id)
                        .is_some_and(|s| !s.trim().is_empty())
                };
                if !still_has_cloud {
                    return Err(GDriveError::NotFound);
                }
                continue;
            }
            RehydrateSlot::Leader(_leader_guard) => {
                let result: Result<MediaObjectRecord, GDriveError> = async {
                    if !is_matching_account_epoch_opt(app, expected_epoch) {
                        return Err(GDriveError::NotConnected);
                    }
                    if let Some(hit) = try_rehydrate_local_hit(vault, store, &sha).await {
                        return Ok(hit);
                    }
                    let relay_now = relay_cfg.lock().await.enabled;
                    ensure_relay_disabled(relay_now)?;
                    let (master_key, initial_uid, mut cancel_rx) = {
                        let inner = gdrive.inner.lock().await;
                        let mut cancel_rx = gdrive.cancel_tx.subscribe();
                        let _ = cancel_rx.borrow_and_update();
                        if !is_matching_account_epoch_opt(app, expected_epoch) {
                            return Err(GDriveError::NotConnected);
                        }
                        if inner.tokens.is_none() {
                            return Err(GDriveError::NotConnected);
                        }
                        let mk = inner.master_key.clone().ok_or(GDriveError::VaultLocked)?;
                        (mk, inner.uid.clone(), cancel_rx)
                    };
                    let (tokens, token_uid) = gdrive.ensure_fresh_tokens(relay_now).await?;
                    if token_uid != initial_uid
                        || cancel_rx.has_changed().unwrap_or(false)
                        || !is_matching_account_epoch_opt(app, expected_epoch)
                    {
                        return Err(GDriveError::NotConnected);
                    }

                    let set_rehydrating_phase = {
                        let mut inner = gdrive.inner.lock().await;
                        if inner.uid != initial_uid
                            || inner.tokens.is_none()
                            || !is_matching_account_epoch_opt(app, expected_epoch)
                        {
                            return Err(GDriveError::NotConnected);
                        }
                        if !inner.syncing {
                            inner.phase = GDRIVE_PHASE_REHYDRATING.to_string();
                            true
                        } else {
                            false
                        }
                    };
                    if set_rehydrating_phase && is_matching_account_epoch_opt(app, expected_epoch) {
                        if let Some(app_h) = app {
                            let _ = gdrive.emit_status(app_h, false, store).await;
                        }
                    }

                    let tmp_guard =
                        TempFileGuard::new(vault.next_cloud_tmp_path("gdrive-dl", "tzmb"));
                    let relay_dl = relay_cfg.lock().await.enabled;
                    let dl_res = if cancel_rx.has_changed().unwrap_or(false)
                        || !is_matching_account_epoch_opt(app, expected_epoch)
                    {
                        Err(GDriveError::NotConnected)
                    } else {
                        tokio::select! {
                            biased;
                            _ = cancel_rx.changed() => Err(GDriveError::RelayBlocked),
                            res = gdrive.client.download_file_to_path(
                                relay_dl,
                                &tokens.access_token,
                                &cloud_file_id,
                                tmp_guard.path(),
                            ) => res,
                        }
                    };

                    if set_rehydrating_phase {
                        let relay_after = relay_cfg.lock().await.enabled;
                        let same_account = {
                            let mut inner = gdrive.inner.lock().await;
                            if inner.uid == initial_uid
                                && is_matching_account_epoch_opt(app, expected_epoch)
                            {
                                if inner.phase == GDRIVE_PHASE_REHYDRATING {
                                    inner.phase = if relay_after {
                                        GDRIVE_PHASE_PAUSED_RELAY.to_string()
                                    } else {
                                        GDRIVE_PHASE_IDLE.to_string()
                                    };
                                }
                                true
                            } else {
                                false
                            }
                        };
                        if same_account {
                            if let Some(app_h) = app {
                                let _ = gdrive.emit_status(app_h, relay_after, store).await;
                            }
                        }
                    }

                    match dl_res {
                        Ok(_) => {}
                        Err(GDriveError::NotFound) => {
                            let same_uid = {
                                let inner = gdrive.inner.lock().await;
                                inner.uid == initial_uid
                            };
                            if same_uid && is_matching_account_epoch_opt(app, expected_epoch) {
                                let guard = store.lock().await;
                                if is_matching_account_epoch_opt(app, expected_epoch) {
                                    let _ = guard
                                        .clear_media_cloud_links(std::slice::from_ref(&sha));
                                }
                            }
                            return Err(GDriveError::NotFound);
                        }
                        Err(e) => return Err(e),
                    }

                    let still_same_account = {
                        let inner = gdrive.inner.lock().await;
                        inner.uid == initial_uid
                            && inner.tokens.is_some()
                            && !cancel_rx.has_changed().unwrap_or(false)
                            && is_matching_account_epoch_opt(app, expected_epoch)
                    };
                    if !still_same_account {
                        return Err(GDriveError::NotConnected);
                    }

                    let eff_kind = if candidate.obj.kind.trim().is_empty() {
                        kind
                    } else {
                        candidate.obj.kind.as_str()
                    };
                    let eff_mime = if candidate.obj.mime.trim().is_empty() {
                        "application/octet-stream"
                    } else {
                        candidate.obj.mime.as_str()
                    };
                    let variant = if eff_kind.eq_ignore_ascii_case("thumb") {
                        "thumb"
                    } else {
                        "primary"
                    };
                    let msg_ref_variant = msg_ref.map(|(t, m)| (t, m, variant));

                    let obj = vault
                        .ingest_from_cloud_encrypted_temp(
                            store,
                            tmp_guard.path(),
                            master_key.as_bytes(),
                            &sha,
                            eff_kind,
                            eff_mime,
                            (!url.trim().is_empty()).then_some(url),
                            msg_ref_variant,
                            candidate.original_name.as_deref(),
                        )
                        .await
                        .map_err(|e| GDriveError::Other(e.to_string()))?;
                    drop(tmp_guard);

                    if vault.config().quota_mb > 0
                        && is_matching_account_epoch_opt(app, expected_epoch)
                    {
                        let _ = vault
                            .run_lru_eviction_excluding(store, Some(&obj.sha256))
                            .await;
                    }
                    Ok(obj)
                }
                .await;

                return result;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn resolve_media_with_tier2_gdrive<R: tauri::Runtime, F>(
    app: Option<&AppHandle<R>>,
    vault: &Arc<MediaVault>,
    session: &Session,
    store: &Arc<Mutex<MessageStore>>,
    gdrive: &Arc<GDriveRuntime>,
    relay_cfg: &Arc<Mutex<RelayConfig>>,
    url: &str,
    kind: &str,
    msg_ref: Option<(&str, &str)>,
    on_progress: F,
) -> Result<MediaObjectRecord, anyhow::Error>
where
    F: FnMut(u64, Option<u64>),
{
    resolve_media_with_tier2_gdrive_priority(
        app,
        vault,
        session,
        store,
        gdrive,
        relay_cfg,
        url,
        kind,
        msg_ref,
        msg_ref.map(|(t, _)| t),
        zalo_core::media_vault::DownloadPriority::Urgent,
        on_progress,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn resolve_media_with_tier2_gdrive_priority<R: tauri::Runtime, F>(
    app: Option<&AppHandle<R>>,
    vault: &Arc<MediaVault>,
    session: &Session,
    store: &Arc<Mutex<MessageStore>>,
    gdrive: &Arc<GDriveRuntime>,
    relay_cfg: &Arc<Mutex<RelayConfig>>,
    url: &str,
    kind: &str,
    msg_ref: Option<(&str, &str)>,
    priority_tid: Option<&str>,
    priority: zalo_core::media_vault::DownloadPriority,
    on_progress: F,
) -> Result<MediaObjectRecord, anyhow::Error>
where
    F: FnMut(u64, Option<u64>),
{
    let expected_epoch = app
        .and_then(|a| a.try_state::<AppState>())
        .map(|st| st.account.current_epoch());
    if !is_matching_account_epoch_opt(app, expected_epoch) {
        return Err(anyhow::anyhow!("Phiên tài khoản đã thay đổi"));
    }
    let store_reader_opt: Option<Arc<zalo_core::store::MessageStoreReader>> =
        if let Some(st) = app.and_then(|a| a.try_state::<AppState>()) {
            Some(st.store_reader.read().await.clone())
        } else {
            None
        };

    // Fast path: if the media blob is already cached locally on disk, return immediately
    // via the lock-free RAM cache / WAL reader pool without touching the writer mutex or GDrive.
    if let Ok(Some(hit)) = vault
        .try_hit_cache_fast(store_reader_opt.as_ref(), store, url, kind, msg_ref)
        .await
    {
        if !is_matching_account_epoch_opt(app, expected_epoch) {
            return Err(anyhow::anyhow!("Phiên tài khoản đã thay đổi"));
        }
        return Ok(hit);
    }

    if let Some(candidate) =
        lookup_cloud_candidate_with_reader(store_reader_opt.as_ref(), store, url, kind, msg_ref)
            .await
    {
        if !is_matching_account_epoch_opt(app, expected_epoch) {
            return Err(anyhow::anyhow!("Phiên tài khoản đã thay đổi"));
        }
        if candidate.obj.local_state == MEDIA_LOCAL_STATE_MISSING && candidate.cdn_expired {
            let relay_enabled = relay_cfg.lock().await.enabled;
            if !relay_enabled && gdrive.is_connected_and_unlocked().await {
                match rehydrate_cloud_object(
                    app, vault, store, gdrive, relay_cfg, &candidate, url, kind, msg_ref,
                )
                .await
                {
                    Ok(obj) => return Ok(obj),
                    Err(GDriveError::NotFound) => {
                        return Err(anyhow::Error::new(MediaDownloadError::HttpStatus {
                            status: 404,
                        }));
                    }
                    Err(_) => {}
                }
            }
        }
    }

    if !is_matching_account_epoch_opt(app, expected_epoch) {
        return Err(anyhow::anyhow!("Phiên tài khoản đã thay đổi"));
    }
    match vault
        .ensure_cached_url_routed_with_reader(
            session,
            store,
            store_reader_opt.as_ref(),
            url,
            kind,
            msg_ref,
            priority_tid,
            None,
            priority,
            on_progress,
        )
        .await
    {
        Ok(obj) => {
            if !is_matching_account_epoch_opt(app, expected_epoch) {
                return Err(anyhow::anyhow!("Phiên tài khoản đã thay đổi"));
            }
            if obj.cloud_file_id.is_none() {
                gdrive.notify_sync();
            }
            Ok(obj)
        }
        Err(primary_err) => {
            if !is_matching_account_epoch_opt(app, expected_epoch) {
                return Err(anyhow::anyhow!("Phiên tài khoản đã thay đổi"));
            }
            let candidate = lookup_cloud_candidate_with_reader(
                store_reader_opt.as_ref(),
                store,
                url,
                kind,
                msg_ref,
            )
            .await;
            if !is_matching_account_epoch_opt(app, expected_epoch) {
                return Err(anyhow::anyhow!("Phiên tài khoản đã thay đổi"));
            }
            let relay_enabled = relay_cfg.lock().await.enabled;
            let gdrive_ready = if relay_enabled {
                false
            } else {
                gdrive.is_connected_and_unlocked().await
            };
            if should_trigger_gdrive_rehydration(
                relay_enabled,
                gdrive_ready,
                &primary_err,
                candidate.as_ref().map(|c| &c.obj),
            ) {
                if let Some(cand) = candidate {
                    return match rehydrate_cloud_object(
                        app, vault, store, gdrive, relay_cfg, &cand, url, kind, msg_ref,
                    )
                    .await
                    {
                        Ok(obj) => Ok(obj),
                        Err(GDriveError::NotFound) => {
                            Err(anyhow::Error::new(MediaDownloadError::HttpStatus {
                                status: 404,
                            }))
                        }
                        Err(_) => Err(primary_err),
                    };
                }
            }
            Err(primary_err)
        }
    }
}

#[tauri::command]
pub(crate) async fn gdrive_get_config(state: State<'_, AppState>) -> Result<GDriveConfigDto, String> {
    let inner = state.gdrive.inner.lock().await;
    Ok(inner.config.to_dto())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn gdrive_save_config(
    app: AppHandle,
    state: State<'_, AppState>,
    client_id: Option<String>,
    client_secret: Option<String>,
    token_broker_url: Option<String>,
    reset_custom_oauth: Option<bool>,
    sync_enabled: Option<bool>,
    sync_media: Option<bool>,
    sync_history: Option<bool>,
) -> Result<GDriveConfigDto, String> {
    let relay_enabled = state.relay_cfg.lock().await.enabled;
    let (dto, should_wake) = {
        let mut inner = state.gdrive.inner.lock().await;
        let mut staged = inner.config.clone();
        if reset_custom_oauth.unwrap_or(false) {
            staged.reset_custom_oauth();
        } else {
            if let Some(cid) = client_id {
                staged.client_id = cid.trim().to_string();
            }
            if let Some(secret) = client_secret {
                staged
                    .set_client_secret(Some(&secret))
                    .map_err(|e| e.to_string())?;
            }
            if let Some(broker) = token_broker_url {
                staged
                    .set_token_broker_url(Some(&broker))
                    .map_err(|e| e.to_string())?;
            }
        }
        if let Some(v) = sync_enabled {
            staged.sync_enabled = v;
        }
        if let Some(v) = sync_media {
            staged.sync_media = v;
        }
        if let Some(v) = sync_history {
            staged.sync_history = v;
        }
        staged
            .save_to_file(&state.paths.gdrive_config_file())
            .map_err(|e| e.to_string())?;
        inner.config = staged;
        let dto = inner.config.to_dto();
        let wake = !relay_enabled
            && inner.config.sync_enabled
            && inner.tokens.is_some()
            && inner.master_key.is_some();
        (dto, wake)
    };
    let _ = state
        .gdrive
        .emit_status(&app, relay_enabled, &state.store)
        .await;
    if should_wake {
        state.gdrive.notify_sync();
    }
    Ok(dto)
}

#[tauri::command]
pub(crate) async fn gdrive_get_status(state: State<'_, AppState>) -> Result<GDriveStatusDto, String> {
    let relay_enabled = state.relay_cfg.lock().await.enabled;
    Ok(state
        .gdrive
        .snapshot_status(relay_enabled, &state.store)
        .await)
}

#[tauri::command]
pub(crate) async fn gdrive_connect_start(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<GDriveStatusDto, String> {
    let relay_enabled = state.relay_cfg.lock().await.enabled;
    check_gdrive_relay_gate(relay_enabled)?;

    let _connect_guard = state.gdrive.connect_lock.lock().await;
    let relay_check = state.relay_cfg.lock().await.enabled;
    check_gdrive_relay_gate(relay_check)?;

    let auth_epoch = state.account.current_epoch();
    let current_uid = {
        let sess = state.session.lock().await;
        let u = sess.profile.uid.trim();
        (!u.is_empty()).then(|| u.to_string())
    };
    let (oauth_cfg, uid_opt, mut cancel_rx) = {
        let mut inner = state.gdrive.inner.lock().await;
        let mut cancel_rx = state.gdrive.cancel_tx.subscribe();
        let _ = cancel_rx.borrow_and_update();
        if state.account.current_epoch() != auth_epoch {
            return Err(GDriveError::AuthCancelled.to_string());
        }
        if current_uid.is_some() {
            inner.uid = current_uid;
        }
        let oauth_cfg = inner
            .config
            .resolve_oauth_config()
            .map_err(|e| e.to_string())?;
        (oauth_cfg, inner.uid.clone(), cancel_rx)
    };

    let flow = OAuthLoopbackFlow::bind(relay_check, &oauth_cfg.client_id)
        .await
        .map_err(|e| e.to_string())?;
    let auth_url = flow.auth_url.clone();

    {
        let mut inner = state.gdrive.inner.lock().await;
        if state.account.current_epoch() != auth_epoch
            || inner.uid != uid_opt
            || cancel_rx.has_changed().unwrap_or(false)
        {
            return Err(GDriveError::AuthCancelled.to_string());
        }
        inner.phase = GDRIVE_PHASE_CONNECTING.to_string();
        inner.last_error = None;
    }
    let _ = state.gdrive.emit_status(&app, false, &state.store).await;

    let open_res = tokio::task::spawn_blocking(move || file_dialog::open_url_with_shell(&auth_url))
        .await
        .map_err(|e| format!("Không mở được trình duyệt hệ thống: {e}"))
        .and_then(|r| r);
    if let Err(err_msg) = open_res {
        let relay_now = state.relay_cfg.lock().await.enabled;
        let same_account = {
            let mut inner = state.gdrive.inner.lock().await;
            if state.account.current_epoch() == auth_epoch && inner.uid == uid_opt {
                inner.phase = if relay_now {
                    GDRIVE_PHASE_PAUSED_RELAY.to_string()
                } else {
                    GDRIVE_PHASE_ERROR.to_string()
                };
                inner.last_error = if relay_now { None } else { Some(err_msg.clone()) };
                true
            } else {
                false
            }
        };
        if same_account {
            let _ = state.gdrive.emit_status(&app, relay_now, &state.store).await;
        }
        return Err(err_msg);
    }

    let relay_before_wait = state.relay_cfg.lock().await.enabled;
    let wait_res = if relay_before_wait {
        Err(GDriveError::RelayBlocked)
    } else if cancel_rx.has_changed().unwrap_or(false)
        || state.account.current_epoch() != auth_epoch
    {
        Err(GDriveError::AuthCancelled)
    } else {
        tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                if state.relay_cfg.lock().await.enabled {
                    Err(GDriveError::RelayBlocked)
                } else {
                    Err(GDriveError::AuthCancelled)
                }
            }
            res = flow.wait_for_code(Some(state.gdrive.oauth_cancel.clone())) => res,
        }
    };

    let (code, code_verifier, redirect_uri) = match wait_res {
        Ok(tuple) => tuple,
        Err(e) => {
            let relay_now = state.relay_cfg.lock().await.enabled;
            let err_msg = if relay_now {
                GDriveError::RelayBlocked.to_string()
            } else {
                e.to_string()
            };
            let same_account = {
                let mut inner = state.gdrive.inner.lock().await;
                if state.account.current_epoch() == auth_epoch && inner.uid == uid_opt {
                    inner.phase = if relay_now {
                        GDRIVE_PHASE_PAUSED_RELAY.to_string()
                    } else {
                        GDRIVE_PHASE_IDLE.to_string()
                    };
                    inner.last_error = if relay_now
                        || matches!(e, GDriveError::AuthCancelled | GDriveError::RelayBlocked)
                    {
                        None
                    } else {
                        Some(err_msg.clone())
                    };
                    true
                } else {
                    false
                }
            };
            if same_account {
                let _ = state.gdrive.emit_status(&app, relay_now, &state.store).await;
            }
            return Err(err_msg);
        }
    };

    if cancel_rx.has_changed().unwrap_or(false) || state.account.current_epoch() != auth_epoch {
        return Err(GDriveError::AuthCancelled.to_string());
    }

    let relay_after_cb = state.relay_cfg.lock().await.enabled;
    if let Err(err_msg) = check_gdrive_relay_gate(relay_after_cb) {
        let _ = state.gdrive.emit_status(&app, true, &state.store).await;
        return Err(err_msg);
    }

    if let Some(main_win) = app.get_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.set_focus();
    }

    let setup_fut = async {
        let mut tokens = state
            .gdrive
            .client
            .exchange_oauth_code_with_broker(
                relay_after_cb,
                &oauth_cfg.client_id,
                oauth_cfg.client_secret.as_deref(),
                oauth_cfg.token_broker_url.as_deref(),
                &code,
                &code_verifier,
                &redirect_uri,
            )
            .await?;

        let relay_quota = state.relay_cfg.lock().await.enabled;
        let (quota, email, name) = state
            .gdrive
            .client
            .fetch_drive_quota(relay_quota, &tokens.access_token)
            .await?;
        tokens.account_email = email;
        tokens.account_name = name;

        let access_token = tokens.access_token.clone();
        let relay_folders = state.relay_cfg.lock().await.enabled;
        let (has_manifest, mut connect_warning) = match state
            .gdrive
            .client
            .ensure_vault_folders(
                relay_folders,
                &access_token,
                effective_gdrive_uid(uid_opt.as_deref()),
                &mut tokens,
            )
            .await
        {
            Ok(folders) => (folders.manifest_file_id.is_some(), None),
            Err(GDriveError::StorageQuotaExceeded) => (
                false,
                Some(GDriveError::StorageQuotaExceeded.to_string()),
            ),
            Err(e) => return Err(e),
        };
        if connect_warning.is_none()
            && quota
                .drive_limit_bytes
                .is_some_and(|lim| lim > 0 && quota.drive_usage_bytes >= lim)
        {
            connect_warning = Some(GDriveError::StorageQuotaExceeded.to_string());
        }
        Ok((tokens, has_manifest, connect_warning))
    };

    let setup_res: Result<(GDriveTokens, bool, Option<String>), GDriveError> = tokio::select! {
        biased;
        _ = cancel_rx.changed() => {
            if state.relay_cfg.lock().await.enabled {
                Err(GDriveError::RelayBlocked)
            } else {
                Err(GDriveError::AuthCancelled)
            }
        }
        res = setup_fut => res,
    };

    let (tokens, has_manifest, connect_warning) = match setup_res {
        Ok(triple) => triple,
        Err(e) => {
            let relay_now = state.relay_cfg.lock().await.enabled;
            let err_msg = if relay_now {
                GDriveError::RelayBlocked.to_string()
            } else {
                e.to_string()
            };
            let same_account = {
                let mut inner = state.gdrive.inner.lock().await;
                if state.account.current_epoch() == auth_epoch && inner.uid == uid_opt {
                    inner.phase = if relay_now {
                        GDRIVE_PHASE_PAUSED_RELAY.to_string()
                    } else if matches!(e, GDriveError::AuthCancelled) {
                        GDRIVE_PHASE_IDLE.to_string()
                    } else {
                        GDRIVE_PHASE_ERROR.to_string()
                    };
                    inner.last_error = if relay_now
                        || matches!(e, GDriveError::AuthCancelled | GDriveError::RelayBlocked)
                    {
                        None
                    } else {
                        Some(err_msg.clone())
                    };
                    true
                } else {
                    false
                }
            };
            if same_account {
                let _ = state.gdrive.emit_status(&app, relay_now, &state.store).await;
            }
            return Err(err_msg);
        }
    };

    let relay_final = state.relay_cfg.lock().await.enabled;
    check_gdrive_relay_gate(relay_final)?;

    {
        let mut inner = state.gdrive.inner.lock().await;
        if state.account.current_epoch() != auth_epoch
            || inner.uid != uid_opt
            || cancel_rx.has_changed().unwrap_or(false)
        {
            return Err(GDriveError::AuthCancelled.to_string());
        }
        tokens
            .save_to_file(&state.paths.gdrive_tokens_file(uid_opt.as_deref()))
            .map_err(|e| e.to_string())?;
        CloudMasterKey::delete_file(&state.paths.gdrive_master_key_file(uid_opt.as_deref()));
        inner.tokens = Some(tokens);
        inner.master_key = None;
        inner.has_remote_manifest = has_manifest;
        inner.syncing = false;
        inner.phase = GDRIVE_PHASE_IDLE.to_string();
        inner.progress_done = 0;
        inner.progress_total = 0;
        inner.last_error = connect_warning;
    }

    Ok(state.gdrive.emit_status(&app, false, &state.store).await)
}

#[tauri::command]
pub(crate) async fn gdrive_connect_cancel(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<GDriveStatusDto, String> {
    state.gdrive.cancel_oauth_flow();
    let relay_enabled = state.relay_cfg.lock().await.enabled;
    {
        let mut inner = state.gdrive.inner.lock().await;
        if inner.phase == GDRIVE_PHASE_CONNECTING {
            inner.phase = if relay_enabled {
                GDRIVE_PHASE_PAUSED_RELAY.to_string()
            } else {
                GDRIVE_PHASE_IDLE.to_string()
            };
            inner.last_error = None;
        }
    }
    Ok(state
        .gdrive
        .emit_status(&app, relay_enabled, &state.store)
        .await)
}

#[tauri::command]
pub(crate) async fn gdrive_disconnect(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<GDriveStatusDto, String> {
    state.gdrive.cancel_active_operations();
    let session_uid = {
        let sess = state.session.lock().await;
        let u = sess.profile.uid.trim();
        (!u.is_empty()).then(|| u.to_string())
    };
    let stored_uid = {
        let mut inner = state.gdrive.inner.lock().await;
        let prev_uid = inner.uid.clone();
        inner.tokens = None;
        inner.master_key = None;
        inner.has_remote_manifest = false;
        inner.syncing = false;
        inner.phase = GDRIVE_PHASE_IDLE.to_string();
        inner.progress_done = 0;
        inner.progress_total = 0;
        inner.last_error = None;
        prev_uid
    };
    GDriveTokens::delete_file(&state.paths.gdrive_tokens_file(stored_uid.as_deref()));
    CloudMasterKey::delete_file(&state.paths.gdrive_master_key_file(stored_uid.as_deref()));
    if session_uid != stored_uid {
        GDriveTokens::delete_file(&state.paths.gdrive_tokens_file(session_uid.as_deref()));
        CloudMasterKey::delete_file(&state.paths.gdrive_master_key_file(session_uid.as_deref()));
    }
    let relay_enabled = state.relay_cfg.lock().await.enabled;
    Ok(state
        .gdrive
        .emit_status(&app, relay_enabled, &state.store)
        .await)
}

#[tauri::command]
pub(crate) async fn gdrive_unlock_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    passphrase: String,
) -> Result<GDriveStatusDto, String> {
    let relay_enabled = state.relay_cfg.lock().await.enabled;
    check_gdrive_relay_gate(relay_enabled)?;
    validate_gdrive_passphrase(&passphrase)?;

    let (mut tokens, uid_opt) = state
        .gdrive
        .ensure_fresh_tokens(relay_enabled)
        .await
        .map_err(|e| e.to_string())?;

    let access_token = tokens.access_token.clone();
    let relay_unlock = state.relay_cfg.lock().await.enabled;
    let (master_key, _created_new) = state
        .gdrive
        .client
        .unlock_or_init_vault(
            relay_unlock,
            &access_token,
            effective_gdrive_uid(uid_opt.as_deref()),
            &passphrase,
            &mut tokens,
        )
        .await
        .map_err(|e| e.to_string())?;

    let relay_after = state.relay_cfg.lock().await.enabled;
    check_gdrive_relay_gate(relay_after)?;

    master_key
        .save_to_file(&state.paths.gdrive_master_key_file(uid_opt.as_deref()))
        .map_err(|e| e.to_string())?;
    tokens
        .save_to_file(&state.paths.gdrive_tokens_file(uid_opt.as_deref()))
        .map_err(|e| e.to_string())?;

    let should_wake = {
        let mut inner = state.gdrive.inner.lock().await;
        if inner.uid != uid_opt {
            return Err("Tài khoản đã thay đổi trong lúc mở khóa kho đám mây".into());
        }
        inner.tokens = Some(tokens);
        inner.master_key = Some(master_key);
        inner.has_remote_manifest = true;
        inner.phase = GDRIVE_PHASE_IDLE.to_string();
        inner.last_error = None;
        inner.config.sync_enabled
    };

    let status = state.gdrive.emit_status(&app, false, &state.store).await;
    if should_wake {
        state.gdrive.notify_sync();
    }
    Ok(status)
}

#[tauri::command]
pub(crate) async fn gdrive_lock_vault(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.gdrive.cancel_active_operations();
    let session_uid = {
        let sess = state.session.lock().await;
        let u = sess.profile.uid.trim();
        (!u.is_empty()).then(|| u.to_string())
    };
    let stored_uid = {
        let mut inner = state.gdrive.inner.lock().await;
        let prev_uid = inner.uid.clone();
        inner.master_key = None;
        inner.syncing = false;
        inner.progress_done = 0;
        inner.progress_total = 0;
        if inner.phase != GDRIVE_PHASE_PAUSED_RELAY {
            inner.phase = GDRIVE_PHASE_IDLE.to_string();
        }
        prev_uid
    };
    CloudMasterKey::delete_file(&state.paths.gdrive_master_key_file(stored_uid.as_deref()));
    if session_uid != stored_uid {
        CloudMasterKey::delete_file(&state.paths.gdrive_master_key_file(session_uid.as_deref()));
    }
    let relay_enabled = state.relay_cfg.lock().await.enabled;
    let _ = state
        .gdrive
        .emit_status(&app, relay_enabled, &state.store)
        .await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn gdrive_sync_now(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<GDriveStatusDto, String> {
    let relay_enabled = state.relay_cfg.lock().await.enabled;
    check_gdrive_relay_gate(relay_enabled)?;
    run_gdrive_sync_cycle(
        &app,
        &state.gdrive,
        &state.relay_cfg,
        &state.store,
        &state.media_vault,
        true,
    )
    .await
}

#[tauri::command]
pub(crate) async fn gdrive_get_storage_overview(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<GDriveStorageOverviewDto, String> {
    let relay_enabled = state.relay_cfg.lock().await.enabled;
    check_gdrive_relay_gate(relay_enabled)?;

    let (mut tokens, uid_opt) = state
        .gdrive
        .ensure_fresh_tokens(relay_enabled)
        .await
        .map_err(|e| e.to_string())?;

    let relay_quota = state.relay_cfg.lock().await.enabled;
    let (quota, email, name) = state
        .gdrive
        .client
        .fetch_drive_quota(relay_quota, &tokens.access_token)
        .await
        .map_err(|e| e.to_string())?;

    if email.is_some() || name.is_some() {
        let mut changed = false;
        if email.is_some() && tokens.account_email != email {
            tokens.account_email = email;
            changed = true;
        }
        if name.is_some() && tokens.account_name != name {
            tokens.account_name = name;
            changed = true;
        }
        if changed {
            let mut inner = state.gdrive.inner.lock().await;
            if inner.uid == uid_opt && inner.tokens.is_some() {
                let _ = tokens.save_to_file(&state.paths.gdrive_tokens_file(uid_opt.as_deref()));
                inner.tokens = Some(tokens.clone());
            }
        }
    }

    let relay_folders = state.relay_cfg.lock().await.enabled;
    let folders = state
        .gdrive
        .ensure_folders_cached(relay_folders, &mut tokens, uid_opt.as_deref())
        .await
        .map_err(|e| e.to_string())?;

    let relay_list = state.relay_cfg.lock().await.enabled;
    let history_files = state
        .gdrive
        .client
        .list_folder_files(
            relay_list,
            &tokens.access_token,
            &folders.history_folder_id,
        )
        .await
        .map_err(|e| e.to_string())?;
    let mut history_bytes: u64 = 0;
    let mut history_file_count: u64 = 0;
    for f in history_files {
        if f.name.ends_with(".delta.enc") {
            history_bytes = history_bytes.saturating_add(f.size);
            history_file_count = history_file_count.saturating_add(1);
        }
    }

    let relay_after_list = state.relay_cfg.lock().await.enabled;
    check_gdrive_relay_gate(relay_after_list)?;

    let clamped_limit = limit.unwrap_or(50).clamp(1, 500);
    let (breakdown, by_thread, largest_items) = {
        let guard = state.store.lock().await;
        let breakdown = guard
            .compute_cloud_media_breakdown()
            .map_err(|e| e.to_string())?;
        let by_thread = guard
            .list_cloud_usage_by_thread()
            .map_err(|e| e.to_string())?;
        let largest_items = guard
            .list_largest_cloud_items(clamped_limit)
            .map_err(|e| e.to_string())?;
        (breakdown, by_thread, largest_items)
    };

    Ok(GDriveStorageOverviewDto {
        quota: Some(quota),
        teza_cloud_total_bytes: breakdown.total_bytes.saturating_add(history_bytes),
        teza_cloud_object_count: breakdown.total_count,
        images_bytes: breakdown.images_bytes,
        videos_bytes: breakdown.videos_bytes,
        voice_bytes: breakdown.voice_bytes,
        files_bytes: breakdown.files_bytes,
        history_bytes,
        history_file_count,
        by_thread,
        largest_items,
    })
}

pub(crate) async fn execute_gdrive_prune_targets<F>(
    app: &AppHandle,
    state: &State<'_, AppState>,
    expected_epoch: u64,
    load_targets: F,
) -> Result<GDrivePruneResultDto, String>
where
    F: FnOnce(&MessageStore) -> Result<Vec<(String, String, u64)>, String>,
{
    let relay_enabled = state.relay_cfg.lock().await.enabled;
    check_gdrive_relay_gate(relay_enabled)?;

    let _sync_guard = state.gdrive.sync_lock.lock().await;
    if state.account.current_epoch() != expected_epoch {
        return Err("Tài khoản đã thay đổi, hủy dọn dẹp dữ liệu đám mây".to_string());
    }

    let (initial_uid, mut cancel_rx) = {
        let inner = state.gdrive.inner.lock().await;
        let mut cancel_rx = state.gdrive.cancel_tx.subscribe();
        let _ = cancel_rx.borrow_and_update();
        if state.account.current_epoch() != expected_epoch || inner.tokens.is_none() {
            return Err(GDriveError::NotConnected.to_string());
        }
        (inner.uid.clone(), cancel_rx)
    };

    let targets = {
        let guard = state.store.lock().await;
        if state.account.current_epoch() != expected_epoch {
            return Err("Tài khoản đã thay đổi, hủy dọn dẹp dữ liệu đám mây".to_string());
        }
        load_targets(&guard)?
    };

    let relay_tokens = state.relay_cfg.lock().await.enabled;
    check_gdrive_relay_gate(relay_tokens)?;

    let (mut tokens, refreshed_uid) = state
        .gdrive
        .ensure_fresh_tokens(relay_tokens)
        .await
        .map_err(|e| e.to_string())?;
    if refreshed_uid != initial_uid
        || state.account.current_epoch() != expected_epoch
        || cancel_rx.has_changed().unwrap_or(false)
    {
        return Err(GDriveError::NotConnected.to_string());
    }

    if targets.is_empty() {
        let _ = state.gdrive.emit_status(app, false, &state.store).await;
        return Ok(GDrivePruneResultDto::default());
    }

    let total = targets.len() as u64;
    {
        let mut inner = state.gdrive.inner.lock().await;
        if inner.tokens.is_none()
            || inner.uid != initial_uid
            || state.account.current_epoch() != expected_epoch
        {
            return Err(GDriveError::NotConnected.to_string());
        }
        inner.syncing = true;
        inner.phase = GDRIVE_PHASE_PRUNING.to_string();
        inner.progress_done = 0;
        inner.progress_total = total;
        inner.last_error = None;
    }
    let _ = state.gdrive.emit_status(app, false, &state.store).await;

    let mut deleted_shas: Vec<String> = Vec::with_capacity(targets.len());
    let mut deleted_count: u64 = 0;
    let mut freed_bytes: u64 = 0;
    let mut failed_count: u64 = 0;
    let mut relay_interrupted = false;
    let mut disconnected_interrupted = false;
    let mut cancelled_interrupted = false;

    for (idx, (sha, cloud_file_id, size_bytes)) in targets.into_iter().enumerate() {
        if state.account.current_epoch() != expected_epoch {
            disconnected_interrupted = true;
            break;
        }
        if cancel_rx.has_changed().unwrap_or(false) {
            cancelled_interrupted = true;
            break;
        }
        let relay_step = state.relay_cfg.lock().await.enabled;
        if relay_step {
            relay_interrupted = true;
            break;
        }
        {
            let inner = state.gdrive.inner.lock().await;
            if inner.tokens.is_none() || inner.uid != initial_uid {
                disconnected_interrupted = true;
                break;
            }
        }
        let refresh_res = tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                cancelled_interrupted = true;
                break;
            }
            res = state.gdrive.ensure_fresh_tokens(relay_step) => res,
        };
        match refresh_res {
            Ok((fresh_tokens, uid_now)) => {
                if uid_now != initial_uid || state.account.current_epoch() != expected_epoch {
                    disconnected_interrupted = true;
                    break;
                }
                tokens = fresh_tokens;
            }
            Err(GDriveError::NotConnected) => {
                disconnected_interrupted = true;
                break;
            }
            Err(GDriveError::RelayBlocked) => {
                relay_interrupted = true;
                break;
            }
            Err(_) => {
                if state.gdrive.inner.lock().await.tokens.is_none() {
                    disconnected_interrupted = true;
                    break;
                }
            }
        }
        let delete_res = tokio::select! {
            biased;
            _ = cancel_rx.changed() => {
                cancelled_interrupted = true;
                break;
            }
            res = state
                .gdrive
                .client
                .delete_drive_file(relay_step, &tokens.access_token, &cloud_file_id) => res,
        };
        match delete_res {
            Ok(()) => {
                deleted_shas.push(sha);
                deleted_count = deleted_count.saturating_add(1);
                freed_bytes = freed_bytes.saturating_add(size_bytes);
            }
            Err(GDriveError::RelayBlocked) => {
                relay_interrupted = true;
                break;
            }
            Err(_) => {
                failed_count = failed_count.saturating_add(1);
            }
        }
        {
            let mut inner = state.gdrive.inner.lock().await;
            if inner.tokens.is_none()
                || inner.uid != initial_uid
                || state.account.current_epoch() != expected_epoch
            {
                disconnected_interrupted = true;
                break;
            }
            inner.progress_done = (idx as u64).saturating_add(1);
        }
        if state.account.current_epoch() == expected_epoch {
            let _ = state.gdrive.emit_status(app, false, &state.store).await;
        }
    }

    let same_uid_after = {
        let inner = state.gdrive.inner.lock().await;
        inner.uid == initial_uid && state.account.current_epoch() == expected_epoch
    };
    if !deleted_shas.is_empty() && same_uid_after {
        let guard = state.store.lock().await;
        if state.account.current_epoch() == expected_epoch {
            let _ = guard.mark_media_cloud_pruned(&deleted_shas);
        }
    }

    let relay_after = relay_interrupted || state.relay_cfg.lock().await.enabled;
    let (disconnected_now, same_account_status) = {
        let mut inner = state.gdrive.inner.lock().await;
        let same_acct = inner.uid == initial_uid && state.account.current_epoch() == expected_epoch;
        if same_acct {
            inner.syncing = false;
            inner.phase = if relay_after {
                GDRIVE_PHASE_PAUSED_RELAY.to_string()
            } else {
                GDRIVE_PHASE_IDLE.to_string()
            };
            inner.progress_done = 0;
            inner.progress_total = 0;
        }
        (inner.tokens.is_none() || !same_acct, same_acct)
    };
    if same_account_status {
        let _ = state
            .gdrive
            .emit_status(app, relay_after, &state.store)
            .await;
    }

    if relay_interrupted {
        return Err(GDriveError::RelayBlocked.to_string());
    }
    if disconnected_interrupted || (cancelled_interrupted && disconnected_now) {
        return Err(GDriveError::NotConnected.to_string());
    }
    if cancelled_interrupted {
        return Err("Đã hủy tiến trình dọn dẹp dữ liệu đám mây".to_string());
    }
    Ok(GDrivePruneResultDto {
        deleted_count,
        freed_bytes,
        failed_count,
    })
}

#[tauri::command]
pub(crate) async fn gdrive_delete_cloud_items(
    app: AppHandle,
    state: State<'_, AppState>,
    sha256s: Vec<String>,
) -> Result<GDrivePruneResultDto, String> {
    let auth_epoch = state.account.current_epoch();
    execute_gdrive_prune_targets(&app, &state, auth_epoch, move |store| {
        store
            .list_cloud_items_by_sha256s(&sha256s)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn gdrive_delete_cloud_by_thread(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<GDrivePruneResultDto, String> {
    let trimmed = thread_id.trim().to_string();
    if trimmed.is_empty() {
        return Err("Mã cuộc trò chuyện không hợp lệ".into());
    }
    let auth_epoch = state.account.current_epoch();
    execute_gdrive_prune_targets(&app, &state, auth_epoch, move |store| {
        store
            .list_cloud_items_exclusive_to_thread(&trimmed)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn gdrive_prune_cloud_older_than(
    app: AppHandle,
    state: State<'_, AppState>,
    older_than_days: u32,
) -> Result<GDrivePruneResultDto, String> {
    let auth_epoch = state.account.current_epoch();
    let cutoff_ms = compute_prune_cutoff_ts_ms(chrono_now_ms(), older_than_days);
    execute_gdrive_prune_targets(&app, &state, auth_epoch, move |store| {
        store
            .list_cloud_items_older_than(cutoff_ms)
            .map_err(|e| e.to_string())
    })
    .await
}

pub(crate) const PRELOAD_CONVERS_POST_SYNC_COOLDOWN: Duration = Duration::from_secs(45);

fn zeroize_passphrase_string(s: &mut String) {
    unsafe {
        for b in s.as_bytes_mut() {
            std::ptr::write_volatile(b, 0);
        }
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
    s.clear();
}

pub(crate) fn build_tezabak_default_filename(scope_title: Option<&str>, now_ms: i64) -> String {
    let ts = format_local_filename_timestamp(now_ms);
    let slug = scope_title
        .map(|t| file_dialog::slugify_thread_title_for_filename(t, 32))
        .filter(|s| !s.is_empty());
    match slug {
        Some(s) => format!("teza_history_{s}_{ts}.tezabak"),
        None => format!("teza_history_all_{ts}.tezabak"),
    }
}

pub(crate) fn apply_preload_convers_to_store(
    store: &mut MessageStore,
    last_msgs: Option<&threads::PreloadLastMsgsResponse>,
    extra_seen_entries: &[threads::PreloadSeenEntry],
) -> (
    PreloadConversResultDto,
    Vec<zalo_core::chat::MessageDto>,
    Vec<(String, i64, i64)>,
) {
    let mut updated_thread_ids: HashSet<String> = HashSet::new();
    let mut inserted_msgs: Vec<zalo_core::chat::MessageDto> = Vec::new();
    let mut combined_seen: Vec<threads::PreloadSeenEntry> = Vec::new();

    if let Some(parsed) = last_msgs {
        inserted_msgs = persist_recovered_last_messages(store, &parsed.messages);
        let mut preview_kind_map: HashMap<&str, ThreadKind> = HashMap::new();
        for pt in &parsed.preview_threads {
            preview_kind_map.insert(pt.id.as_str(), pt.kind);
        }

        for msg in &inserted_msgs {
            let existing = store.get_thread_by_id(&msg.thread_id).ok().flatten();
            let should_update = match existing.as_ref() {
                None => msg.ts > 0,
                Some(t) => {
                    msg.ts > t.last_ts
                        || (msg.ts == t.last_ts && t.last_preview.trim().is_empty())
                }
            };
            if !should_update {
                continue;
            }
            let preview_kind = preview_kind_map.get(msg.thread_id.as_str()).copied();
            let kind = if preview_kind == Some(ThreadKind::Group) {
                ThreadKind::Group
            } else {
                existing
                    .as_ref()
                    .map(|t| t.kind)
                    .or(preview_kind)
                    .unwrap_or(ThreadKind::Direct)
            };
            let preview = format_thread_preview(
                &msg.text,
                msg.is_outgoing,
                &msg.sender_name,
                kind == ThreadKind::Group,
            );
            if preview.is_empty() {
                continue;
            }
            let fallback_title =
                crate::runtime::ws_message_fallback_title_for_kind(msg, kind);
            if store
                .update_thread_preview_with_fallback_kind_and_meta(
                    &msg.thread_id,
                    &preview,
                    msg.ts,
                    false,
                    msg.is_outgoing,
                    Some(kind),
                    fallback_title,
                    None,
                )
                .is_ok()
            {
                updated_thread_ids.insert(msg.thread_id.clone());
            }
        }

        for pt in &parsed.preview_threads {
            if pt.last_ts <= 0 || pt.last_preview.trim().is_empty() {
                continue;
            }
            let existing = store.get_thread_by_id(&pt.id).ok().flatten();
            let should_update = match existing.as_ref() {
                None => true,
                Some(t) => {
                    pt.last_ts > t.last_ts
                        || (pt.last_ts == t.last_ts && t.last_preview.trim().is_empty())
                }
            };
            if !should_update {
                continue;
            }
            let fallback_title = (!pt.title.trim().is_empty()).then_some(pt.title.as_str());
            if store
                .update_thread_preview_with_fallback_kind_and_meta(
                    &pt.id,
                    &pt.last_preview,
                    pt.last_ts,
                    false,
                    pt.last_preview.starts_with("Bạn:"),
                    Some(pt.kind),
                    fallback_title,
                    None,
                )
                .is_ok()
            {
                updated_thread_ids.insert(pt.id.clone());
            }
        }

        combined_seen.extend(parsed.seen_entries.iter().cloned());
    }

    combined_seen.extend(extra_seen_entries.iter().cloned());
    let seen_updates = store
        .apply_preload_seen_entries(&combined_seen)
        .unwrap_or_default();

    let dto = PreloadConversResultDto {
        updated_threads: updated_thread_ids.len(),
        inserted_messages: inserted_msgs.len(),
        updated_seen_threads: seen_updates.len(),
    };
    (dto, inserted_msgs, seen_updates)
}

pub(crate) async fn execute_preload_convers(
    app: &AppHandle,
    state: &AppState,
) -> Result<PreloadConversResultDto, String> {
    let auth_epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        sess.clone_shallow()
    };
    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên tài khoản đã thay đổi".into());
    }

    let (thread_local_msgs, known_titles) = {
        let store = state.store.lock().await;
        if state.account.current_epoch() != auth_epoch {
            return Err("Phiên tài khoản đã thay đổi".into());
        }
        let threads_info = store
            .list_threads_with_latest_server_msg_id()
            .map_err(|e| e.to_string())?;
        let titles = store.resolve_known_titles().unwrap_or_default();
        (threads_info, titles)
    };
    let seen_targets: Vec<(String, ThreadKind)> = thread_local_msgs
        .iter()
        .map(|(id, kind, _)| (id.clone(), *kind))
        .collect();

    let (last_msgs_res, last_seen_res) = tokio::join!(
        threads::preload_convers_last_msgs(&sess_snapshot, &thread_local_msgs, &known_titles),
        threads::preload_convers_last_seen(&sess_snapshot, &seen_targets),
    );

    for err in [last_msgs_res.as_ref().err(), last_seen_res.as_ref().err()]
        .into_iter()
        .flatten()
    {
        if let Some(code) = expired_code(err) {
            let reason = format!(
                "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
            );
            if state.account.current_epoch() == auth_epoch {
                clear_expired_session(
                    app,
                    &state.session,
                    Some(&state.ws_task),
                    &state.paths,
                    Some(auth_epoch),
                    reason.clone(),
                    true,
                )
                .await;
            }
            return Err(reason);
        }
    }

    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên tài khoản đã thay đổi".into());
    }

    let (last_msgs_opt, last_msgs_err) = match last_msgs_res {
        Ok(v) => (Some(v), None),
        Err(e) => (None, Some(e)),
    };
    let (last_seen_vec, last_seen_err) = match last_seen_res {
        Ok(v) => (v, None),
        Err(e) => (Vec::new(), Some(e)),
    };

    if last_msgs_opt.is_none() && last_seen_err.is_some() {
        let msg = last_msgs_err
            .map(|e| e.to_string())
            .or_else(|| last_seen_err.map(|e| e.to_string()))
            .unwrap_or_else(|| "Không thể đồng bộ tin nhắn gần nhất".into());
        return Err(msg);
    }
    if let Some(ref e) = last_msgs_err {
        eprintln!("[teza][preloadconvers] get-last-msgs non-fatal error: {e}");
    }
    if let Some(ref e) = last_seen_err {
        eprintln!("[teza][preloadconvers] get-last-seen non-fatal error: {e}");
    }

    let (dto, inserted_msgs, seen_updates) = {
        let mut store = state.store.lock().await;
        if state.account.current_epoch() != auth_epoch {
            return Err("Phiên tài khoản đã thay đổi".into());
        }
        apply_preload_convers_to_store(&mut store, last_msgs_opt.as_ref(), &last_seen_vec)
    };

    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên tài khoản đã thay đổi".into());
    }

    for msg in &inserted_msgs {
        if let Ok(mut emitted) = serde_json::to_value(msg) {
            if let Some(obj) = emitted.as_object_mut() {
                obj.insert("is_live".into(), serde_json::Value::Bool(false));
                obj.insert("suppress_unread".into(), serde_json::Value::Bool(true));
            }
            let _ = app.emit("core://message-new", emitted);
        } else {
            let _ = app.emit("core://message-new", msg);
        }
    }

    let mut delta_ops: Vec<CoreDeltaOp> = Vec::new();
    for (tid, read_in_ts, peer_read_ts) in &seen_updates {
        delta_ops.push(CoreDeltaOp::ThreadPatch {
            thread_id: tid.clone(),
            patch: ThreadDeltaPatch {
                last_read_in_ts: (*read_in_ts > 0).then_some(*read_in_ts),
                peer_read_ts: (*peer_read_ts > 0).then_some(*peer_read_ts),
                ..Default::default()
            },
        });
    }
    if dto.updated_threads > 0 || dto.inserted_messages > 0 || dto.updated_seen_threads > 0 {
        delta_ops.push(CoreDeltaOp::ThreadsInvalidate);
        emit_core_delta(app, &state.account, delta_ops);
        let _ = app.emit("core://threads-updated", ());
    }
    eprintln!(
        "[teza][preloadconvers] ok: updated_threads={}, inserted_messages={}, updated_seen_threads={}",
        dto.updated_threads, dto.inserted_messages, dto.updated_seen_threads
    );

    let recent_cloud_targets = {
        let store = state.store.lock().await;
        if state.account.current_epoch() != auth_epoch {
            Vec::new()
        } else {
            store
                .list_recent_group_and_cloud_threads(POST_SYNC_RECENT_GROUPS_LIMIT)
                .unwrap_or_default()
        }
    };
    if !recent_cloud_targets.is_empty()
        && sess_snapshot.is_authenticated()
        && state.account.current_epoch() == auth_epoch
    {
        let app_bg = app.clone();
        let sess_bg = sess_snapshot;
        tauri::async_runtime::spawn(async move {
            sync_recent_group_and_cloud_threads(
                app_bg,
                sess_bg,
                auth_epoch,
                recent_cloud_targets,
            )
            .await;
        });
    }

    Ok(dto)
}

const POST_SYNC_RECENT_GROUPS_LIMIT: usize = 25;
const POST_SYNC_RECENT_GROUPS_CONCURRENCY: usize = 3;
const POST_SYNC_RECENT_GROUPS_MSG_COUNT: u32 = 25;

async fn sync_recent_group_and_cloud_threads(
    app: AppHandle,
    sess: Session,
    account_epoch: u64,
    targets: Vec<(String, ThreadKind)>,
) {
    let is_same_epoch = || {
        app.try_state::<AppState>()
            .is_some_and(|st| st.account.current_epoch() == account_epoch)
    };
    if !is_same_epoch() || !sess.is_authenticated() {
        return;
    }

    let mut any_updated = false;
    let mut synced_threads = 0usize;
    let mut fetched_msgs = 0usize;
    for batch in targets.chunks(POST_SYNC_RECENT_GROUPS_CONCURRENCY) {
        if !is_same_epoch() {
            return;
        }
        let futs = batch.iter().map(|(tid, kind)| {
            let s = sess.clone_shallow();
            let tid_owned = tid.clone();
            let k = *kind;
            async move {
                let res = threads::fetch_thread_history_page(
                    &s,
                    &tid_owned,
                    k,
                    POST_SYNC_RECENT_GROUPS_MSG_COUNT,
                )
                .await;
                (tid_owned, k, res)
            }
        });
        let results = futures_util::future::join_all(futs).await;
        for (tid, kind, res) in results {
            if !is_same_epoch() {
                return;
            }
            let Some(st) = app.try_state::<AppState>() else {
                return;
            };
            match res {
                Ok(mut page) => {
                    if page.messages.is_empty() {
                        continue;
                    }
                    synced_threads += 1;
                    fetched_msgs += page.messages.len();
                    let prev_latest_ts = {
                        let store = st.store.lock().await;
                        if !is_same_epoch() {
                            return;
                        }
                        store
                            .get_thread_by_id(&tid)
                            .ok()
                            .flatten()
                            .map(|t| t.last_ts)
                            .unwrap_or(0)
                    };
                    resolve_and_upsert_remote_messages(
                        &app,
                        &st.store,
                        &sess,
                        &tid,
                        kind,
                        &mut page.messages,
                        true,
                        Some(account_epoch),
                    )
                    .await;
                    let new_max_ts = page.messages.iter().map(|m| m.ts).max().unwrap_or(0);
                    if new_max_ts > prev_latest_ts {
                        any_updated = true;
                    }
                    let is_active = st
                        .active_thread_id
                        .lock()
                        .await
                        .as_deref()
                        == Some(tid.as_str());
                    if is_active && is_same_epoch() {
                        let reader = st.store_reader.read().await.clone();
                        let tid_for_read = tid.clone();
                        if let Ok(Ok(mut latest_msgs)) = tokio::task::spawn_blocking(move || {
                            reader.load_messages_before(&tid_for_read, None, None, 51)
                        })
                        .await
                        {
                            let has_more = latest_msgs.len() > 50 || page.has_more;
                            if latest_msgs.len() > 50 {
                                let excess = latest_msgs.len() - 50;
                                latest_msgs.drain(0..excess);
                            }
                            let _ = app.emit(
                                "core://thread-messages-synced",
                                ThreadMessagesSyncedPayload {
                                    thread_id: tid,
                                    messages: latest_msgs,
                                    has_more,
                                },
                            );
                        }
                    }
                }
                Err(e) => {
                    if let Some(code) = expired_code(&e) {
                        let reason = format!(
                            "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                        );
                        clear_expired_session(
                            &app,
                            &st.session,
                            Some(&st.ws_task),
                            &st.paths,
                            Some(account_epoch),
                            reason,
                            true,
                        )
                        .await;
                        return;
                    }
                    eprintln!(
                        "[teza][sync] background recent group sync error (kind={kind:?}): {e}"
                    );
                }
            }
        }
    }

    if any_updated && is_same_epoch() {
        if let Some(st) = app.try_state::<AppState>() {
            emit_core_delta(&app, &st.account, vec![CoreDeltaOp::ThreadsInvalidate]);
        }
        let _ = app.emit("core://threads-updated", ());
    }
    eprintln!(
        "[teza][sync] recent group/cloud sync finished: targets={}, synced_threads={}, fetched_msgs={}",
        targets.len(),
        synced_threads,
        fetched_msgs
    );
}

#[tauri::command]
pub(crate) async fn history_preload_convers(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<PreloadConversResultDto, String> {
    state.account.record_preload_convers_run();
    execute_preload_convers(&app, &state).await
}

#[derive(Debug, Clone, Serialize)]
struct HistoryImportedEventPayload {
    imported_threads: usize,
    imported_messages: usize,
}

#[tauri::command]
pub(crate) async fn history_export_local_encrypted(
    app: AppHandle,
    state: State<'_, AppState>,
    mut passphrase: String,
    thread_id: Option<String>,
) -> Result<LocalHistoryExportResultDto, String> {
    if let Err(e) = validate_backup_passphrase(&passphrase) {
        zeroize_passphrase_string(&mut passphrase);
        return Err(e.to_string());
    }

    let scope_tid = thread_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let scope_title: Option<String> = if let Some(ref tid) = scope_tid {
        let store = state.store.lock().await;
        match store.get_thread_by_id(tid).map_err(|e| e.to_string())? {
            Some(t) => Some(t.title),
            None => {
                zeroize_passphrase_string(&mut passphrase);
                return Err(format!("Không tìm thấy hội thoại cần xuất ({tid})"));
            }
        }
    } else {
        None
    };

    let default_name = build_tezabak_default_filename(scope_title.as_deref(), chrono_now_ms());
    let owner_hwnd = main_window_hwnd(&app);
    let picked = tokio::task::spawn_blocking(move || {
        file_dialog::pick_save_tezabak_file(owner_hwnd, &default_name)
    })
    .await
    .map_err(|e| format!("Hộp thoại lưu tệp lỗi: {e}"))??;

    let Some(target_path) = picked else {
        zeroize_passphrase_string(&mut passphrase);
        return Ok(LocalHistoryExportResultDto {
            cancelled: true,
            path: None,
            thread_count: 0,
            message_count: 0,
            bytes_written: 0,
        });
    };

    let self_uid = {
        let sess = state.session.lock().await;
        sess.profile.uid.clone()
    };

    let archive = {
        let store = state.store.lock().await;
        match build_archive_from_store(&store, &self_uid, scope_tid.as_deref()) {
            Ok(a) => a,
            Err(e) => {
                zeroize_passphrase_string(&mut passphrase);
                return Err(e.to_string());
            }
        }
    };
    let thread_count = archive.threads.len();
    let message_count = archive.messages.len();
    let target_for_worker = target_path.clone();

    let bytes_written = tokio::task::spawn_blocking(move || -> Result<u64, String> {
        let seal_res = seal_archive_bytes(&archive, &passphrase);
        zeroize_passphrase_string(&mut passphrase);
        let sealed = seal_res.map_err(|e| e.to_string())?;
        write_tezabak_atomic(&target_for_worker, &sealed).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Tiến trình mã hóa lịch sử lỗi: {e}"))??;

    let display_path = file_dialog::normalize_os_display_path(&target_path)
        .to_string_lossy()
        .into_owned();

    Ok(LocalHistoryExportResultDto {
        cancelled: false,
        path: Some(display_path),
        thread_count,
        message_count,
        bytes_written,
    })
}

#[tauri::command]
pub(crate) async fn history_import_local_encrypted(
    app: AppHandle,
    state: State<'_, AppState>,
    mut passphrase: String,
) -> Result<LocalHistoryImportResultDto, String> {
    if let Err(e) = validate_backup_passphrase(&passphrase) {
        zeroize_passphrase_string(&mut passphrase);
        return Err(e.to_string());
    }

    let auth_epoch = state.account.current_epoch();
    let owner_hwnd = main_window_hwnd(&app);
    let picked =
        tokio::task::spawn_blocking(move || file_dialog::pick_open_tezabak_file(owner_hwnd))
            .await
            .map_err(|e| format!("Hộp thoại chọn tệp sao lưu lỗi: {e}"))??;

    let Some(source_path) = picked else {
        zeroize_passphrase_string(&mut passphrase);
        return Ok(LocalHistoryImportResultDto {
            cancelled: true,
            path: None,
            imported_threads: 0,
            imported_messages: 0,
            skipped_messages: 0,
        });
    };

    if state.account.current_epoch() != auth_epoch {
        zeroize_passphrase_string(&mut passphrase);
        return Err("Phiên tài khoản đã thay đổi trong lúc chọn tệp sao lưu".into());
    }

    let expected_self_uid = {
        let sess = state.session.lock().await;
        let trimmed = sess.profile.uid.trim().to_string();
        (!trimmed.is_empty()).then_some(trimmed)
    };

    let source_for_worker = source_path.clone();
    let archive = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let blob_res = std::fs::read(&source_for_worker)
            .map_err(|e| format!("Không thể đọc tệp sao lưu: {e}"));
        let blob = match blob_res {
            Ok(b) => b,
            Err(err) => {
                zeroize_passphrase_string(&mut passphrase);
                return Err(err);
            }
        };
        let open_res = open_archive_bytes(&blob, &passphrase, expected_self_uid.as_deref());
        zeroize_passphrase_string(&mut passphrase);
        open_res.map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Tiến trình giải mã lịch sử lỗi: {e}"))??;

    let stats = {
        let mut store = state.store.lock().await;
        if state.account.current_epoch() != auth_epoch {
            return Err("Phiên tài khoản đã thay đổi trong lúc nhập lịch sử".into());
        }
        store
            .import_local_history_data(&archive.threads, &archive.messages)
            .map_err(|e| e.to_string())?
    };

    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên tài khoản đã thay đổi trong lúc nhập lịch sử".into());
    }

    crate::runtime::run_expired_messages_purge_pass(&app, &state).await;

    let _ = app.emit(
        "core://history-imported",
        HistoryImportedEventPayload {
            imported_threads: stats.imported_threads,
            imported_messages: stats.imported_messages,
        },
    );
    emit_core_delta(&app, &state.account, vec![CoreDeltaOp::ThreadsInvalidate]);
    let _ = app.emit("core://threads-updated", ());

    let display_path = file_dialog::normalize_os_display_path(&source_path)
        .to_string_lossy()
        .into_owned();

    Ok(LocalHistoryImportResultDto {
        cancelled: false,
        path: Some(display_path),
        imported_threads: stats.imported_threads,
        imported_messages: stats.imported_messages,
        skipped_messages: stats.skipped_messages,
    })
}
