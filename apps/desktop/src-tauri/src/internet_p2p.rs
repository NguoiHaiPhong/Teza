use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use teza_p2p::{
    receive_to_dir, EndpointNetworkConfig, P2pReceiveOptions, P2pShareOptions, P2pShareServer,
    P2pTransportKind, PipeRelayEndpoint, RelayPreference, TezaP2pTicket,
    DEFAULT_PIPE_RELAY_HOST, DEFAULT_PIPE_RELAY_PORT, DEFAULT_TEZA_RELAY_URL,
};
use tokio::sync::{watch, Mutex};
use tokio::task::JoinHandle;
use zalo_core::media_vault::generate_protocol_token;

use crate::commands::media::{
    mark_of_the_web_ads_path, record_recent_saved_file, should_apply_mark_of_the_web,
};
use crate::file_dialog;
use crate::lan_share::{default_lan_downloads_dir, LanSharedFileDto};

pub const EVENT_P2P_SHARE_UPDATED: &str = "core://p2p-share-updated";
pub const EVENT_P2P_DOWNLOAD_PROGRESS: &str = "core://p2p-download-progress";

const RELAY_CONFIG_FILE: &str = "p2p_relay.json";
const MAX_ACTIVE_SESSIONS: usize = 12;
const DEFAULT_TTL_SECS: u64 = 30 * 60;
const MIN_TTL_SECS: u64 = 60;
const MAX_TTL_SECS: u64 = 24 * 60 * 60;

fn default_relay_url() -> String {
    DEFAULT_TEZA_RELAY_URL.to_string()
}

fn default_pipe_host() -> String {
    DEFAULT_PIPE_RELAY_HOST.to_string()
}

fn default_pipe_port() -> u16 {
    DEFAULT_PIPE_RELAY_PORT
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pRelayConfig {
    #[serde(default = "default_relay_url")]
    pub relay_url: String,
    #[serde(default = "default_pipe_host")]
    pub pipe_host: String,
    #[serde(default = "default_pipe_port")]
    pub pipe_port: u16,
    #[serde(default)]
    pub pipe_auth_token: String,
    #[serde(default = "default_true")]
    pub prefer_pipe_relay: bool,
}

impl Default for P2pRelayConfig {
    fn default() -> Self {
        Self {
            relay_url: default_relay_url(),
            pipe_host: default_pipe_host(),
            pipe_port: default_pipe_port(),
            pipe_auth_token: String::new(),
            prefer_pipe_relay: true,
        }
    }
}

impl P2pRelayConfig {
    pub fn load_from_file(path: &Path) -> Self {
        let Ok(raw) = std::fs::read_to_string(path) else {
            return Self::default();
        };
        let mut parsed: Self = match serde_json::from_str(&raw) {
            Ok(cfg) => cfg,
            Err(_) => return Self::default(),
        };
        if parsed.relay_url.trim().is_empty() {
            parsed.relay_url = default_relay_url();
        }
        if parsed.pipe_host.trim().is_empty() {
            parsed.pipe_host = default_pipe_host();
        }
        if parsed.pipe_port == 0 {
            parsed.pipe_port = default_pipe_port();
        }
        parsed
    }

    pub fn save_to_file(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("Không thể tạo thư mục cấu hình {}", parent.display()))?;
        }
        let body = serde_json::to_string_pretty(self)
            .context("Không thể tuần tự hóa cấu hình P2P relay")?;
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, body.as_bytes())
            .with_context(|| format!("Không thể ghi cấu hình tạm {}", tmp.display()))?;
        std::fs::rename(&tmp, path)
            .with_context(|| format!("Không thể lưu cấu hình P2P relay {}", path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    pub fn resolve_pipe_auth_token(&self) -> (Option<String>, &'static str) {
        let custom = self.pipe_auth_token.trim();
        if !custom.is_empty() {
            return (Some(custom.to_string()), "custom");
        }
        if let Ok(env_tok) = std::env::var("TEZA_PIPE_TOKEN") {
            let trimmed = env_tok.trim();
            if !trimmed.is_empty() {
                return (Some(trimmed.to_string()), "env");
            }
        }
        if let Some(builtin) = option_env!("TEZA_PIPE_TOKEN") {
            let trimmed = builtin.trim();
            if !trimmed.is_empty() {
                return (Some(trimmed.to_string()), "builtin");
            }
        }
        (None, "none")
    }

    pub fn to_dto(&self) -> P2pRelayConfigDto {
        let (tok, source) = self.resolve_pipe_auth_token();
        P2pRelayConfigDto {
            relay_url: self.relay_url.clone(),
            pipe_host: self.pipe_host.clone(),
            pipe_port: self.pipe_port,
            prefer_pipe_relay: self.prefer_pipe_relay,
            has_pipe_token: tok.is_some(),
            pipe_token_source: source.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pRelayConfigDto {
    pub relay_url: String,
    pub pipe_host: String,
    pub pipe_port: u16,
    pub prefer_pipe_relay: bool,
    pub has_pipe_token: bool,
    pub pipe_token_source: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct P2pSaveRelayConfigInput {
    pub relay_url: String,
    pub pipe_host: String,
    pub pipe_port: u16,
    #[serde(default)]
    pub pipe_auth_token: Option<String>,
    #[serde(default = "default_true")]
    pub prefer_pipe_relay: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct P2pCreateSendInput {
    pub paths: Vec<String>,
    #[serde(default)]
    pub pin: Option<String>,
    #[serde(default)]
    pub ttl_secs: Option<u64>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub force_relay_pipe: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pShareSessionDto {
    pub id: String,
    pub title: String,
    pub ticket: String,
    pub endpoint_id: String,
    pub has_pin: bool,
    pub pin_preview: Option<String>,
    pub total_files: usize,
    pub total_bytes: u64,
    pub files: Vec<LanSharedFileDto>,
    pub active_transfers: usize,
    pub completed_files: u64,
    pub bytes_sent: u64,
    pub failed_pin_attempts: u32,
    pub pin_locked: bool,
    pub relay_url: String,
    pub pipe_enabled: bool,
    pub created_at_ms: i64,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pStatusDto {
    pub relay: P2pRelayConfigDto,
    pub sessions: Vec<P2pShareSessionDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pDownloadProgressDto {
    pub download_id: String,
    pub phase: String,
    pub file_name: String,
    pub files_done: usize,
    pub files_total: usize,
    pub bytes_downloaded: u64,
    pub total_bytes: u64,
    pub speed_bps: u64,
    pub transport: String,
    pub remote_addr: String,
    pub saved_paths: Vec<String>,
    pub primary_path: Option<String>,
    pub can_open_directly: bool,
    pub sha256: Option<String>,
    pub done: bool,
    pub cancelled: bool,
    pub error_message: Option<String>,
}

struct ActiveP2pSession {
    id: String,
    server: P2pShareServer,
    ticket: String,
    pin_preview: Option<String>,
    files: Vec<LanSharedFileDto>,
    relay_url: String,
    pipe_enabled: bool,
    created_at_ms: i64,
    expires_at_ms: i64,
}

impl ActiveP2pSession {
    fn to_dto(&self) -> P2pShareSessionDto {
        let tk = self.server.ticket();
        let st = self.server.stats();
        P2pShareSessionDto {
            id: self.id.clone(),
            title: tk.title.clone(),
            ticket: self.ticket.clone(),
            endpoint_id: tk.endpoint_addr.id.fmt_short().to_string(),
            has_pin: tk.has_pin,
            pin_preview: self.pin_preview.clone(),
            total_files: tk.total_files,
            total_bytes: tk.total_bytes,
            files: self.files.clone(),
            active_transfers: st.active_transfers,
            completed_files: st.completed_files,
            bytes_sent: st.bytes_sent,
            failed_pin_attempts: st.failed_pin_attempts,
            pin_locked: st.pin_locked,
            relay_url: self.relay_url.clone(),
            pipe_enabled: self.pipe_enabled,
            created_at_ms: self.created_at_ms,
            expires_at_ms: self.expires_at_ms,
        }
    }
}

struct P2pInner {
    relay_cfg: P2pRelayConfig,
    sessions: HashMap<String, ActiveP2pSession>,
    monitor_task: Option<JoinHandle<()>>,
}

pub struct InternetP2pManager {
    config_path: PathBuf,
    inner: Arc<Mutex<P2pInner>>,
    active_downloads: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
}

impl InternetP2pManager {
    pub fn new(root_dir: &Path) -> Self {
        let config_path = root_dir.join(RELAY_CONFIG_FILE);
        let relay_cfg = P2pRelayConfig::load_from_file(&config_path);
        Self {
            config_path,
            inner: Arc::new(Mutex::new(P2pInner {
                relay_cfg,
                sessions: HashMap::new(),
                monitor_task: None,
            })),
            active_downloads: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub async fn get_status(&self) -> P2pStatusDto {
        let mut guard = self.inner.lock().await;
        Self::purge_expired_locked(&mut guard);
        Self::snapshot_locked(&guard)
    }

    pub async fn save_relay_config(&self, input: P2pSaveRelayConfigInput) -> Result<P2pStatusDto> {
        let relay_url = validate_relay_url(&input.relay_url)?;
        let pipe_host = validate_pipe_host(&input.pipe_host)?;
        if input.pipe_port == 0 {
            bail!("Cổng Pipe Relay không hợp lệ");
        }
        let mut guard = self.inner.lock().await;
        let next_token = match input.pipe_auth_token {
            Some(raw) => raw.trim().to_string(),
            None => guard.relay_cfg.pipe_auth_token.clone(),
        };
        let next_cfg = P2pRelayConfig {
            relay_url,
            pipe_host,
            pipe_port: input.pipe_port,
            pipe_auth_token: next_token,
            prefer_pipe_relay: input.prefer_pipe_relay,
        };
        next_cfg.save_to_file(&self.config_path)?;
        guard.relay_cfg = next_cfg;
        Ok(Self::snapshot_locked(&guard))
    }

    pub async fn create_send_session(
        &self,
        app: AppHandle,
        input: P2pCreateSendInput,
    ) -> Result<P2pShareSessionDto> {
        if input.paths.is_empty() {
            bail!("Vui lòng chọn ít nhất một tệp hoặc thư mục");
        }
        let normalized_pin = normalize_optional_pin(input.pin.as_deref())?;
        let ttl_secs = input
            .ttl_secs
            .unwrap_or(DEFAULT_TTL_SECS)
            .clamp(MIN_TTL_SECS, MAX_TTL_SECS);
        let paths: Vec<PathBuf> = input
            .paths
            .iter()
            .map(|p| p.trim())
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
            .collect();
        if paths.is_empty() {
            bail!("Không có đường dẫn hợp lệ để chia sẻ");
        }

        let relay_cfg = {
            let mut guard = self.inner.lock().await;
            Self::purge_expired_locked(&mut guard);
            if guard.sessions.len() >= MAX_ACTIVE_SESSIONS {
                bail!("Đã đạt giới hạn {MAX_ACTIVE_SESSIONS} phiên P2P đang hoạt động");
            }
            guard.relay_cfg.clone()
        };

        let (pipe_token, _) = relay_cfg.resolve_pipe_auth_token();
        let pipe_enabled = relay_cfg.prefer_pipe_relay
            && !relay_cfg.pipe_host.trim().is_empty()
            && relay_cfg.pipe_port > 0;
        let pipe_relay = if pipe_enabled {
            Some(PipeRelayEndpoint {
                host: relay_cfg.pipe_host.clone(),
                port: relay_cfg.pipe_port,
            })
        } else {
            None
        };

        let server = P2pShareServer::start(
            &paths,
            P2pShareOptions {
                title: input.title,
                pin: normalized_pin.clone(),
                ttl_secs,
                network: EndpointNetworkConfig {
                    relay: RelayPreference::Custom(relay_cfg.relay_url.clone()),
                    force_relay: input.force_relay_pipe,
                    bind_ip: None,
                    online_timeout: Duration::from_secs(12),
                },
                pipe_relay,
                pipe_auth_token: pipe_token,
                force_relay_pipe: input.force_relay_pipe,
            },
        )
        .await
        .map_err(|e| anyhow!("Không thể khởi tạo phiên P2P Internet: {e}"))?;

        let ticket = server
            .ticket_string()
            .map_err(|e| anyhow!("Không thể tạo mã ticket P2P: {e}"))?;
        let raw_ticket = server.ticket();
        let id = format!(
            "p2p_{}",
            generate_protocol_token()
                .map(|t| t.chars().take(12).collect::<String>())
                .unwrap_or_else(|_| now_epoch_ms().to_string())
        );
        let now_ms = now_epoch_ms() as i64;
        let expires_at_ms = if raw_ticket.expires_at_ms > 0 {
            raw_ticket.expires_at_ms as i64
        } else {
            now_ms + (ttl_secs as i64 * 1000)
        };
        let files: Vec<LanSharedFileDto> = server
            .files()
            .into_iter()
            .map(|f| LanSharedFileDto {
                id: f.id.to_string(),
                name: f.name,
                rel_path: f.rel_path,
                size_bytes: f.size_bytes,
            })
            .collect();

        let session = ActiveP2pSession {
            id: id.clone(),
            server,
            ticket,
            pin_preview: normalized_pin,
            files,
            relay_url: relay_cfg.relay_url,
            pipe_enabled,
            created_at_ms: now_ms,
            expires_at_ms,
        };
        let dto = session.to_dto();

        let snapshot = {
            let mut guard = self.inner.lock().await;
            guard.sessions.insert(id, session);
            Self::ensure_monitor_locked(&mut guard, self.inner.clone(), app.clone());
            Self::snapshot_locked(&guard)
        };
        let _ = app.emit(EVENT_P2P_SHARE_UPDATED, &snapshot);
        Ok(dto)
    }

    pub async fn stop_session(&self, app: Option<&AppHandle>, session_id: &str) -> P2pStatusDto {
        let removed = {
            let mut guard = self.inner.lock().await;
            guard.sessions.remove(session_id)
        };
        if let Some(sess) = removed {
            let _ = sess.server.shutdown().await;
        }
        let snapshot = {
            let mut guard = self.inner.lock().await;
            Self::purge_expired_locked(&mut guard);
            Self::snapshot_locked(&guard)
        };
        if let Some(handle) = app {
            let _ = handle.emit(EVENT_P2P_SHARE_UPDATED, &snapshot);
        }
        snapshot
    }

    pub async fn stop_all(&self, app: Option<&AppHandle>) -> P2pStatusDto {
        let (drained, monitor) = {
            let mut guard = self.inner.lock().await;
            let list: Vec<ActiveP2pSession> = guard.sessions.drain().map(|(_, v)| v).collect();
            let mon = guard.monitor_task.take();
            (list, mon)
        };
        if let Some(handle) = monitor {
            handle.abort();
        }
        for sess in drained {
            let _ = sess.server.shutdown().await;
        }
        let cancels: Vec<watch::Sender<bool>> = {
            let mut dl = self.active_downloads.lock().await;
            dl.drain().map(|(_, tx)| tx).collect()
        };
        for tx in cancels {
            let _ = tx.send(true);
        }
        let snapshot = {
            let guard = self.inner.lock().await;
            Self::snapshot_locked(&guard)
        };
        if let Some(handle) = app {
            let _ = handle.emit(EVENT_P2P_SHARE_UPDATED, &snapshot);
        }
        snapshot
    }

    pub async fn shutdown(&self) {
        let _ = self.stop_all(None).await;
    }

    pub async fn cancel_download(&self, download_id: &str) -> bool {
        let tx = {
            let dl = self.active_downloads.lock().await;
            dl.get(download_id).cloned()
        };
        if let Some(sender) = tx {
            let _ = sender.send(true);
            true
        } else {
            false
        }
    }

    pub async fn download_from_ticket(
        &self,
        app: AppHandle,
        recent_saved_files: Arc<Mutex<std::collections::VecDeque<PathBuf>>>,
        download_id: String,
        ticket_raw: String,
        pin: Option<String>,
    ) -> Result<P2pDownloadProgressDto> {
        let ticket = TezaP2pTicket::decode(ticket_raw.trim())
            .map_err(|e| anyhow!("Mã chia sẻ P2P không hợp lệ: {e}"))?;
        if ticket.is_expired(now_epoch_ms()) {
            bail!("Phiên chia sẻ P2P đã hết hạn");
        }
        let clean_pin = pin
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        if ticket.has_pin && clean_pin.is_none() {
            bail!("PIN_REQUIRED: Phiên này yêu cầu mã PIN");
        }

        let relay_cfg = {
            let guard = self.inner.lock().await;
            guard.relay_cfg.clone()
        };
        let (pipe_token, _) = relay_cfg.resolve_pipe_auth_token();
        let out_dir = default_lan_downloads_dir(Some("Teza P2P Received"));
        tokio::fs::create_dir_all(&out_dir)
            .await
            .with_context(|| format!("Không thể tạo thư mục tải về {}", out_dir.display()))?;

        let (cancel_tx, mut cancel_rx) = watch::channel(false);
        {
            let mut dl = self.active_downloads.lock().await;
            if let Some(prev) = dl.insert(download_id.clone(), cancel_tx) {
                let _ = prev.send(true);
            }
        }

        let init_prog = P2pDownloadProgressDto {
            download_id: download_id.clone(),
            phase: "connecting".to_string(),
            file_name: ticket.title.clone(),
            files_done: 0,
            files_total: ticket.total_files,
            bytes_downloaded: 0,
            total_bytes: ticket.total_bytes,
            speed_bps: 0,
            transport: "unknown".to_string(),
            remote_addr: String::new(),
            saved_paths: Vec::new(),
            primary_path: None,
            can_open_directly: false,
            sha256: None,
            done: false,
            cancelled: false,
            error_message: None,
        };
        let _ = app.emit(EVENT_P2P_DOWNLOAD_PROGRESS, &init_prog);

        let options = P2pReceiveOptions {
            pin: clean_pin,
            network: EndpointNetworkConfig {
                relay: RelayPreference::Custom(relay_cfg.relay_url.clone()),
                force_relay: false,
                bind_ip: None,
                online_timeout: Duration::from_secs(12),
            },
            resume: true,
            connect_timeout: Duration::from_secs(25),
            wait_direct_timeout: Duration::from_millis(1800),
            pipe_auth_token: pipe_token,
            prefer_pipe_relay: relay_cfg.prefer_pipe_relay,
            pipe_lanes_override: None,
        };

        let app_emit = app.clone();
        let dl_id_emit = download_id.clone();
        let last_emit = Arc::new(std::sync::Mutex::new(Instant::now() - Duration::from_secs(1)));
        let out_dir_clone = out_dir.clone();

        let transfer_fut = receive_to_dir(&ticket, &out_dir_clone, options, move |p| {
            let should_emit = {
                let mut ts = last_emit.lock().unwrap_or_else(|e| e.into_inner());
                if p.file_bytes_done == p.file_bytes_total
                    || ts.elapsed() >= Duration::from_millis(180)
                {
                    *ts = Instant::now();
                    true
                } else {
                    false
                }
            };
            if should_emit {
                let dto = P2pDownloadProgressDto {
                    download_id: dl_id_emit.clone(),
                    phase: "downloading".to_string(),
                    file_name: p.rel_path,
                    files_done: p.file_index,
                    files_total: p.total_files,
                    bytes_downloaded: p.total_bytes_done,
                    total_bytes: p.total_bytes,
                    speed_bps: p.speed_bps,
                    transport: p.transport.to_string(),
                    remote_addr: p.remote_addr,
                    saved_paths: Vec::new(),
                    primary_path: None,
                    can_open_directly: false,
                    sha256: None,
                    done: false,
                    cancelled: false,
                    error_message: None,
                };
                let _ = app_emit.emit(EVENT_P2P_DOWNLOAD_PROGRESS, &dto);
            }
        });

        let outcome = tokio::select! {
            res = transfer_fut => Some(res),
            _ = async {
                loop {
                    if *cancel_rx.borrow() {
                        break;
                    }
                    if cancel_rx.changed().await.is_err() {
                        break;
                    }
                }
            } => None,
        };

        {
            let mut dl = self.active_downloads.lock().await;
            dl.remove(&download_id);
        }

        let Some(res) = outcome else {
            let cancelled = P2pDownloadProgressDto {
                download_id,
                phase: "cancelled".to_string(),
                file_name: ticket.title,
                files_done: 0,
                files_total: ticket.total_files,
                bytes_downloaded: 0,
                total_bytes: ticket.total_bytes,
                speed_bps: 0,
                transport: "unknown".to_string(),
                remote_addr: String::new(),
                saved_paths: Vec::new(),
                primary_path: None,
                can_open_directly: false,
                sha256: None,
                done: true,
                cancelled: true,
                error_message: None,
            };
            let _ = app.emit(EVENT_P2P_DOWNLOAD_PROGRESS, &cancelled);
            return Ok(cancelled);
        };

        let summary = match res {
            Ok(s) => s,
            Err(err) => {
                let raw = err.to_string();
                let friendly = if raw.contains("pin_required") || raw.contains("invalid_pin") {
                    format!("PIN_REQUIRED: {raw}")
                } else {
                    raw
                };
                let err_dto = P2pDownloadProgressDto {
                    download_id,
                    phase: "error".to_string(),
                    file_name: ticket.title,
                    files_done: 0,
                    files_total: ticket.total_files,
                    bytes_downloaded: 0,
                    total_bytes: ticket.total_bytes,
                    speed_bps: 0,
                    transport: "unknown".to_string(),
                    remote_addr: String::new(),
                    saved_paths: Vec::new(),
                    primary_path: None,
                    can_open_directly: false,
                    sha256: None,
                    done: true,
                    cancelled: false,
                    error_message: Some(friendly.clone()),
                };
                let _ = app.emit(EVENT_P2P_DOWNLOAD_PROGRESS, &err_dto);
                return Err(anyhow!(friendly));
            }
        };

        let mut saved_paths = Vec::with_capacity(summary.files.len());
        let mut primary_path: Option<String> = None;
        let mut can_open_directly = false;
        let mut last_sha: Option<String> = None;

        for f in &summary.files {
            #[cfg(target_os = "windows")]
            if should_apply_mark_of_the_web(&f.saved_path) {
                let _ = std::fs::write(
                    mark_of_the_web_ads_path(&f.saved_path),
                    "[ZoneTransfer]\r\nZoneId=3\r\n",
                );
            }
            let display_path = file_dialog::normalize_os_display_path(&f.saved_path);
            {
                let mut recent = recent_saved_files.lock().await;
                record_recent_saved_file(&mut recent, &display_path);
            }
            let disp_str = display_path.to_string_lossy().into_owned();
            if primary_path.is_none() {
                can_open_directly = !file_dialog::is_dangerous_executable_ext(&display_path);
                primary_path = Some(disp_str.clone());
            }
            saved_paths.push(disp_str);
            if !f.sha256.is_empty() {
                last_sha = Some(f.sha256.clone());
            }
        }

        let speed_bps = (summary.throughput_mbps * 1024.0 * 1024.0).max(0.0) as u64;
        let done_dto = P2pDownloadProgressDto {
            download_id,
            phase: "done".to_string(),
            file_name: summary.title,
            files_done: summary.files.len(),
            files_total: summary.files.len(),
            bytes_downloaded: summary.total_bytes,
            total_bytes: summary.total_bytes,
            speed_bps,
            transport: if summary.transport == P2pTransportKind::Unknown {
                "relay".to_string()
            } else {
                summary.transport.to_string()
            },
            remote_addr: summary.selected_remote_addr,
            saved_paths,
            primary_path,
            can_open_directly,
            sha256: last_sha,
            done: true,
            cancelled: false,
            error_message: None,
        };
        let _ = app.emit(EVENT_P2P_DOWNLOAD_PROGRESS, &done_dto);
        Ok(done_dto)
    }

    fn snapshot_locked(guard: &P2pInner) -> P2pStatusDto {
        let mut sessions: Vec<P2pShareSessionDto> =
            guard.sessions.values().map(ActiveP2pSession::to_dto).collect();
        sessions.sort_by_key(|a| std::cmp::Reverse(a.created_at_ms));
        P2pStatusDto {
            relay: guard.relay_cfg.to_dto(),
            sessions,
        }
    }

    fn purge_expired_locked(guard: &mut P2pInner) -> Vec<ActiveP2pSession> {
        let now_ms = now_epoch_ms() as i64;
        let expired_ids: Vec<String> = guard
            .sessions
            .iter()
            .filter(|(_, s)| s.expires_at_ms > 0 && now_ms >= s.expires_at_ms)
            .map(|(id, _)| id.clone())
            .collect();
        let mut out = Vec::with_capacity(expired_ids.len());
        for id in expired_ids {
            if let Some(sess) = guard.sessions.remove(&id) {
                out.push(sess);
            }
        }
        out
    }

    fn ensure_monitor_locked(
        guard: &mut P2pInner,
        inner: Arc<Mutex<P2pInner>>,
        app: AppHandle,
    ) {
        if guard.monitor_task.is_some() {
            return;
        }
        guard.monitor_task = Some(tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(1500));
            let mut last_sig = String::new();
            loop {
                interval.tick().await;
                let (expired, should_stop, sig, snapshot) = {
                    let mut g = inner.lock().await;
                    let expired = Self::purge_expired_locked(&mut g);
                    if g.sessions.is_empty() {
                        g.monitor_task = None;
                        (expired, true, String::new(), Self::snapshot_locked(&g))
                    } else {
                        let snap = Self::snapshot_locked(&g);
                        let sig = snap
                            .sessions
                            .iter()
                            .map(|s| {
                                format!(
                                    "{}:{}:{}:{}:{}",
                                    s.id,
                                    s.active_transfers,
                                    s.completed_files,
                                    s.bytes_sent,
                                    s.failed_pin_attempts
                                )
                            })
                            .collect::<Vec<_>>()
                            .join("|");
                        (expired, false, sig, snap)
                    }
                };
                for sess in expired {
                    let _ = sess.server.shutdown().await;
                }
                if should_stop {
                    let _ = app.emit(EVENT_P2P_SHARE_UPDATED, &snapshot);
                    break;
                }
                if sig != last_sig {
                    last_sig = sig;
                    let _ = app.emit(EVENT_P2P_SHARE_UPDATED, &snapshot);
                }
            }
        }));
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_optional_pin(raw: Option<&str>) -> Result<Option<String>> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if val.len() < 4 || val.len() > 6 || !val.bytes().all(|b| b.is_ascii_digit()) {
        bail!("Mã PIN phải gồm từ 4 đến 6 chữ số");
    }
    Ok(Some(val.to_string()))
}

fn validate_relay_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("Địa chỉ Relay URL không được để trống");
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| anyhow!("Địa chỉ Relay URL không hợp lệ: {e}"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| anyhow!("Relay URL thiếu tên miền"))?;
    let is_loopback = host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1";
    if parsed.scheme() != "https" && !(is_loopback && parsed.scheme() == "http") {
        bail!("Relay URL bắt buộc dùng giao thức https://");
    }
    Ok(trimmed.to_string())
}

fn validate_pipe_host(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.contains("://")
        || trimmed.contains('/')
        || trimmed.contains(' ')
        || trimmed.contains(':')
    {
        bail!("Pipe Relay host chỉ nhập tên miền hoặc IP (không kèm https:// hay cổng)");
    }
    Ok(trimmed.to_string())
}
