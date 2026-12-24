pub mod pipe;
pub mod protocol;

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, bail, Context, Result};
use iroh::endpoint::{presets, Connection, QuicTransportConfig, VarInt};
use iroh::protocol::{AcceptError, ProtocolHandler, Router};
use iroh::{Endpoint, EndpointAddr, RelayMap, RelayMode, TransportAddr};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::fs::{self, File, OpenOptions};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};

pub use pipe::{
    adaptive_lane_count, hmac_sha256, PipeFileSpec, PipeRelayEndpoint, PipeTransferSpec,
    PIPE_ALPN, PIPE_DEFAULT_CHUNK_BYTES, PIPE_MIN_TOTAL_BYTES,
};
pub use protocol::{
    constant_time_eq, format_rel_path, random_hex_token, read_json_frame, sanitize_relative_path,
    write_json_frame, ClientRequest, FetchFileResponse, FileDigestEntry, GetDigestsResponse,
    ManifestResponse, OpenPipeResponse, P2pSharedFileMeta, TezaP2pTicket, ALPN, MAX_DIR_DEPTH,
    MAX_PIN_ATTEMPTS, MAX_SHARED_FILES, STREAM_CHUNK_BYTES, TICKET_PREFIX,
};

pub const DEFAULT_TEZA_RELAY_URL: &str = "https://relay.longvu.xyz/";
pub const DEFAULT_PIPE_RELAY_HOST: &str = "relay.longvu.xyz";
pub const DEFAULT_PIPE_RELAY_PORT: u16 = 443;
pub const DIRECT_MAX_FAST_RTT_MS: u64 = 120;
pub const DIRECT_SPEED_PROBE_WINDOW: Duration = Duration::from_secs(3);
pub const DIRECT_MIN_SPEED_BPS: u64 = 5 * 1024 * 1024;
pub const DIRECT_UPGRADE_MIN_REMAINING_BYTES: u64 = 8 * 1024 * 1024;

pub fn is_direct_path_fast(
    kind: P2pTransportKind,
    rtt_ms: Option<u64>,
    force_relay_pipe: bool,
) -> bool {
    !force_relay_pipe
        && kind == P2pTransportKind::Direct
        && rtt_ms.is_none_or(|rtt| rtt <= DIRECT_MAX_FAST_RTT_MS)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RelayPreference {
    #[default]
    Default,
    Custom(String),
    Disabled,
}

#[derive(Debug, Clone)]
pub struct EndpointNetworkConfig {
    pub relay: RelayPreference,
    pub force_relay: bool,
    pub bind_ip: Option<IpAddr>,
    pub online_timeout: Duration,
}

impl Default for EndpointNetworkConfig {
    fn default() -> Self {
        Self {
            relay: RelayPreference::Default,
            force_relay: false,
            bind_ip: None,
            online_timeout: Duration::from_secs(12),
        }
    }
}

#[derive(Debug, Clone)]
pub struct P2pShareOptions {
    pub title: Option<String>,
    pub pin: Option<String>,
    pub ttl_secs: u64,
    pub network: EndpointNetworkConfig,
    pub pipe_relay: Option<PipeRelayEndpoint>,
    pub pipe_auth_token: Option<String>,
    pub force_relay_pipe: bool,
}

impl Default for P2pShareOptions {
    fn default() -> Self {
        Self {
            title: None,
            pin: None,
            ttl_secs: 3_600,
            network: EndpointNetworkConfig::default(),
            pipe_relay: None,
            pipe_auth_token: None,
            force_relay_pipe: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum P2pTransportKind {
    Direct,
    Relay,
    PipeRelay,
    Mixed,
    Unknown,
}

impl std::fmt::Display for P2pTransportKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Direct => write!(f, "direct"),
            Self::Relay => write!(f, "relay"),
            Self::PipeRelay => write!(f, "pipe_relay"),
            Self::Mixed => write!(f, "mixed"),
            Self::Unknown => write!(f, "unknown"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pShareStats {
    pub active_transfers: usize,
    pub completed_files: u64,
    pub bytes_sent: u64,
    pub failed_pin_attempts: u32,
    pub pin_locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pTransferProgress {
    pub file_index: usize,
    pub total_files: usize,
    pub rel_path: String,
    pub file_bytes_done: u64,
    pub file_bytes_total: u64,
    pub total_bytes_done: u64,
    pub total_bytes: u64,
    pub speed_bps: u64,
    pub transport: P2pTransportKind,
    pub remote_addr: String,
}

#[derive(Debug, Clone)]
pub struct P2pReceiveOptions {
    pub pin: Option<String>,
    pub network: EndpointNetworkConfig,
    pub resume: bool,
    pub connect_timeout: Duration,
    pub wait_direct_timeout: Duration,
    pub pipe_auth_token: Option<String>,
    pub prefer_pipe_relay: bool,
    pub pipe_lanes_override: Option<usize>,
}

impl Default for P2pReceiveOptions {
    fn default() -> Self {
        Self {
            pin: None,
            network: EndpointNetworkConfig::default(),
            resume: true,
            connect_timeout: Duration::from_secs(25),
            wait_direct_timeout: Duration::from_millis(1800),
            pipe_auth_token: None,
            prefer_pipe_relay: true,
            pipe_lanes_override: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pReceivedFile {
    pub rel_path: String,
    pub saved_path: PathBuf,
    pub size_bytes: u64,
    pub resumed_from_bytes: u64,
    pub sha256: String,
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pReceiveSummary {
    pub title: String,
    pub files: Vec<P2pReceivedFile>,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub connect_ms: u64,
    pub direct_upgrade_ms: Option<u64>,
    pub transfer_ms: u64,
    pub elapsed_ms: u64,
    pub throughput_mbps: f64,
    pub transport: P2pTransportKind,
    pub selected_remote_addr: String,
    pub rtt_ms: Option<u64>,
    pub observed_paths: Vec<String>,
}

#[derive(Debug, Clone)]
struct SharedFileEntry {
    meta: P2pSharedFileMeta,
    disk_path: PathBuf,
}

#[derive(Debug)]
struct ShareState {
    title: String,
    token: String,
    pin: Option<String>,
    expires_at_ms: u64,
    files: Vec<SharedFileEntry>,
    total_bytes: u64,
    pipe_relay: Option<PipeRelayEndpoint>,
    pipe_auth_token: Option<String>,
    bind_ip: Option<IpAddr>,
    pipe_digests: Mutex<HashMap<String, tokio::sync::oneshot::Receiver<Vec<FileDigestEntry>>>>,
    active_transfers: AtomicUsize,
    completed_files: AtomicU64,
    bytes_sent: Arc<AtomicU64>,
    failed_pin_attempts: AtomicU32,
}

impl ShareState {
    fn verify_access(&self, token: &str, pin: Option<&str>) -> std::result::Result<(), (&'static str, String)> {
        if self.expires_at_ms > 0 && now_epoch_ms() >= self.expires_at_ms {
            return Err(("expired", "P2P share session has expired".to_string()));
        }
        if !constant_time_eq(self.token.as_bytes(), token.as_bytes()) {
            return Err(("invalid_token", "Invalid P2P session token".to_string()));
        }
        if let Some(expected_pin) = self.pin.as_deref() {
            let attempts = self.failed_pin_attempts.load(Ordering::Acquire);
            if attempts >= MAX_PIN_ATTEMPTS {
                return Err((
                    "pin_locked",
                    "PIN locked after too many invalid attempts".to_string(),
                ));
            }
            let Some(given_pin) = pin.map(str::trim).filter(|p| !p.is_empty()) else {
                return Err(("pin_required", "PIN is required for this share".to_string()));
            };
            if !constant_time_eq(expected_pin.as_bytes(), given_pin.as_bytes()) {
                let next = self.failed_pin_attempts.fetch_add(1, Ordering::AcqRel) + 1;
                if next >= MAX_PIN_ATTEMPTS {
                    return Err((
                        "pin_locked",
                        "PIN locked after too many invalid attempts".to_string(),
                    ));
                }
                return Err((
                    "invalid_pin",
                    format!(
                        "Invalid PIN ({} attempts remaining)",
                        MAX_PIN_ATTEMPTS.saturating_sub(next)
                    ),
                ));
            }
        }
        Ok(())
    }

    fn stats(&self) -> P2pShareStats {
        let failed_pin_attempts = self.failed_pin_attempts.load(Ordering::Acquire);
        P2pShareStats {
            active_transfers: self.active_transfers.load(Ordering::Acquire),
            completed_files: self.completed_files.load(Ordering::Acquire),
            bytes_sent: self.bytes_sent.load(Ordering::Acquire),
            failed_pin_attempts,
            pin_locked: self.pin.is_some() && failed_pin_attempts >= MAX_PIN_ATTEMPTS,
        }
    }
}

#[derive(Debug, Clone)]
struct TezaFileProtocol {
    state: Arc<ShareState>,
}

impl ProtocolHandler for TezaFileProtocol {
    async fn accept(&self, connection: Connection) -> std::result::Result<(), AcceptError> {
        loop {
            let (mut send, mut recv) = match connection.accept_bi().await {
                Ok(streams) => streams,
                Err(_) => break,
            };
            let state = Arc::clone(&self.state);
            tokio::spawn(async move {
                let _ = handle_client_stream(state, &mut send, &mut recv).await;
            });
        }
        Ok(())
    }
}

struct ActiveTransferGuard {
    counter: Arc<ShareState>,
}

impl ActiveTransferGuard {
    fn new(state: Arc<ShareState>) -> Self {
        state.active_transfers.fetch_add(1, Ordering::AcqRel);
        Self { counter: state }
    }
}

impl Drop for ActiveTransferGuard {
    fn drop(&mut self) {
        self.counter.active_transfers.fetch_sub(1, Ordering::AcqRel);
    }
}

async fn handle_client_stream(
    state: Arc<ShareState>,
    send: &mut iroh::endpoint::SendStream,
    recv: &mut iroh::endpoint::RecvStream,
) -> Result<()> {
    let req: ClientRequest = read_json_frame(recv).await?;
    match req {
        ClientRequest::Manifest { token, pin } => {
            let resp = match state.verify_access(&token, pin.as_deref()) {
                Ok(()) => ManifestResponse {
                    ok: true,
                    error: None,
                    error_code: None,
                    title: state.title.clone(),
                    files: state.files.iter().map(|f| f.meta.clone()).collect(),
                    total_bytes: state.total_bytes,
                },
                Err((code, msg)) => ManifestResponse {
                    ok: false,
                    error: Some(msg),
                    error_code: Some(code.to_string()),
                    title: String::new(),
                    files: Vec::new(),
                    total_bytes: 0,
                },
            };
            write_json_frame(send, &resp).await?;
            let _ = send.finish();
            Ok(())
        }
        ClientRequest::FetchFile {
            token,
            pin,
            file_id,
            offset,
        } => {
            if let Err((code, msg)) = state.verify_access(&token, pin.as_deref()) {
                let resp = FetchFileResponse {
                    ok: false,
                    error: Some(msg),
                    error_code: Some(code.to_string()),
                    file_id,
                    size_bytes: 0,
                    offset: 0,
                };
                write_json_frame(send, &resp).await?;
                let _ = send.finish();
                return Ok(());
            }
            let Some(entry) = state.files.iter().find(|f| f.meta.id == file_id) else {
                let resp = FetchFileResponse {
                    ok: false,
                    error: Some(format!("Unknown file_id: {file_id}")),
                    error_code: Some("not_found".to_string()),
                    file_id,
                    size_bytes: 0,
                    offset: 0,
                };
                write_json_frame(send, &resp).await?;
                let _ = send.finish();
                return Ok(());
            };
            let metadata = fs::metadata(&entry.disk_path)
                .await
                .with_context(|| format!("Failed to stat {}", entry.disk_path.display()))?;
            let actual_size = metadata.len();
            if offset > actual_size {
                let resp = FetchFileResponse {
                    ok: false,
                    error: Some(format!(
                        "Requested offset {offset} exceeds file size {actual_size}"
                    )),
                    error_code: Some("invalid_offset".to_string()),
                    file_id,
                    size_bytes: actual_size,
                    offset,
                };
                write_json_frame(send, &resp).await?;
                let _ = send.finish();
                return Ok(());
            }
            let _guard = ActiveTransferGuard::new(Arc::clone(&state));
            let mut file = File::open(&entry.disk_path)
                .await
                .with_context(|| format!("Failed to open {}", entry.disk_path.display()))?;
            let resp = FetchFileResponse {
                ok: true,
                error: None,
                error_code: None,
                file_id,
                size_bytes: actual_size,
                offset,
            };
            write_json_frame(send, &resp).await?;

            let mut hasher = Sha256::new();
            let mut buf = vec![0u8; STREAM_CHUNK_BYTES];

            if offset > 0 {
                let mut prefix_remaining = offset;
                while prefix_remaining > 0 {
                    let to_read = (prefix_remaining as usize).min(buf.len());
                    let n = file.read(&mut buf[..to_read]).await?;
                    if n == 0 {
                        bail!("Source file shrank while hashing resume prefix");
                    }
                    hasher.update(&buf[..n]);
                    prefix_remaining -= n as u64;
                }
            }

            let mut remaining = actual_size - offset;
            while remaining > 0 {
                let to_read = (remaining as usize).min(buf.len());
                let n = file.read(&mut buf[..to_read]).await?;
                if n == 0 {
                    bail!("Source file shrank during P2P stream");
                }
                hasher.update(&buf[..n]);
                send.write_all(&buf[..n]).await?;
                state.bytes_sent.fetch_add(n as u64, Ordering::AcqRel);
                remaining -= n as u64;
            }

            let digest = hasher.finalize();
            send.write_all(digest.as_slice()).await?;
            let _ = send.finish();
            state.completed_files.fetch_add(1, Ordering::AcqRel);
            Ok(())
        }
        ClientRequest::OpenPipe {
            token,
            pin,
            file_ids,
            lanes,
            file_offsets,
        } => {
            if let Err((code, msg)) = state.verify_access(&token, pin.as_deref()) {
                let resp = OpenPipeResponse {
                    ok: false,
                    error: Some(msg),
                    error_code: Some(code.to_string()),
                    session_id_hex: String::new(),
                    key_hex: String::new(),
                    chunk_bytes: 0,
                    lanes: 0,
                    files: Vec::new(),
                };
                write_json_frame(send, &resp).await?;
                let _ = send.finish();
                return Ok(());
            }
            let Some(pipe_ep) = state.pipe_relay.clone() else {
                let resp = OpenPipeResponse {
                    ok: false,
                    error: Some("Pipe relay is not configured on sender".to_string()),
                    error_code: Some("pipe_unavailable".to_string()),
                    session_id_hex: String::new(),
                    key_hex: String::new(),
                    chunk_bytes: 0,
                    lanes: 0,
                    files: Vec::new(),
                };
                write_json_frame(send, &resp).await?;
                let _ = send.finish();
                return Ok(());
            };
            let offsets_map: HashMap<u32, u64> = file_offsets.into_iter().collect();
            let mut selected_specs = Vec::new();
            let mut path_map = HashMap::new();
            let mut hash_targets = Vec::new();
            let mut total_sel = 0u64;
            for fid in file_ids {
                if let Some(entry) = state.files.iter().find(|f| f.meta.id == fid) {
                    let meta = match std::fs::metadata(&entry.disk_path) {
                        Ok(m) => m,
                        Err(_) => continue,
                    };
                    let sz = meta.len();
                    let start_offset = offsets_map.get(&fid).copied().unwrap_or(0).min(sz);
                    selected_specs.push(PipeFileSpec {
                        file_id: fid,
                        size_bytes: sz,
                        start_offset,
                    });
                    path_map.insert(fid, entry.disk_path.clone());
                    hash_targets.push((fid, entry.disk_path.clone()));
                    total_sel = total_sel.saturating_add(sz.saturating_sub(start_offset));
                }
            }
            if selected_specs.is_empty() {
                let resp = OpenPipeResponse {
                    ok: false,
                    error: Some("No matching files requested for pipe transfer".to_string()),
                    error_code: Some("not_found".to_string()),
                    session_id_hex: String::new(),
                    key_hex: String::new(),
                    chunk_bytes: 0,
                    lanes: 0,
                    files: Vec::new(),
                };
                write_json_frame(send, &resp).await?;
                let _ = send.finish();
                return Ok(());
            }
            let session_id_hex = random_hex_token(16)?;
            let key_hex = random_hex_token(32)?;
            let resolved_lanes = if lanes > 0 {
                lanes.clamp(1, 8)
            } else {
                adaptive_lane_count(total_sel).max(1)
            };
            let spec = PipeTransferSpec {
                session_id_hex: session_id_hex.clone(),
                key_hex: key_hex.clone(),
                chunk_bytes: PIPE_DEFAULT_CHUNK_BYTES,
                lanes: resolved_lanes,
                files: selected_specs.clone(),
            };

            let (digest_tx, digest_rx) = tokio::sync::oneshot::channel();
            if let Ok(mut map) = state.pipe_digests.lock() {
                map.insert(session_id_hex.clone(), digest_rx);
            }
            tokio::task::spawn_blocking(move || {
                let mut digests = Vec::with_capacity(hash_targets.len());
                for (fid, p) in hash_targets {
                    if let Ok(sha) = sha256_file_sync(&p) {
                        digests.push(FileDigestEntry {
                            file_id: fid,
                            sha256: sha,
                        });
                    }
                }
                let _ = digest_tx.send(digests);
            });

            let resp = OpenPipeResponse {
                ok: true,
                error: None,
                error_code: None,
                session_id_hex,
                key_hex,
                chunk_bytes: PIPE_DEFAULT_CHUNK_BYTES,
                lanes: resolved_lanes,
                files: selected_specs,
            };
            write_json_frame(send, &resp).await?;
            let _ = send.finish();

            let state_bg = Arc::clone(&state);
            let auth_token = state.pipe_auth_token.clone();
            let bind_ip = state.bind_ip;
            let file_count = path_map.len() as u64;
            tokio::spawn(async move {
                let _guard = ActiveTransferGuard::new(Arc::clone(&state_bg));
                let res = pipe::send_files_over_pipe(
                    spec,
                    pipe_ep,
                    auth_token,
                    path_map,
                    bind_ip,
                    Some(Arc::clone(&state_bg.bytes_sent)),
                )
                .await;
                match res {
                    Ok(_) => {
                        state_bg
                            .completed_files
                            .fetch_add(file_count, Ordering::AcqRel);
                    }
                    Err(err) => {
                        eprintln!("[teza-p2p] pipe_relay sender error: {err}");
                    }
                }
            });
            Ok(())
        }
        ClientRequest::GetDigests {
            token,
            pin,
            session_id_hex,
        } => {
            if let Err((code, msg)) = state.verify_access(&token, pin.as_deref()) {
                let resp = GetDigestsResponse {
                    ok: false,
                    error: Some(msg),
                    error_code: Some(code.to_string()),
                    digests: Vec::new(),
                };
                write_json_frame(send, &resp).await?;
                let _ = send.finish();
                return Ok(());
            }
            let rx = state
                .pipe_digests
                .lock()
                .ok()
                .and_then(|mut m| m.remove(&session_id_hex));
            let resp = match rx {
                Some(r) => match tokio::time::timeout(Duration::from_secs(60), r).await {
                    Ok(Ok(digests)) => GetDigestsResponse {
                        ok: true,
                        error: None,
                        error_code: None,
                        digests,
                    },
                    _ => GetDigestsResponse {
                        ok: false,
                        error: Some("Timed out computing SHA-256 digests".to_string()),
                        error_code: Some("digest_timeout".to_string()),
                        digests: Vec::new(),
                    },
                },
                None => GetDigestsResponse {
                    ok: false,
                    error: Some("Unknown pipe session id".to_string()),
                    error_code: Some("not_found".to_string()),
                    digests: Vec::new(),
                },
            };
            write_json_frame(send, &resp).await?;
            let _ = send.finish();
            Ok(())
        }
    }
}

pub struct P2pShareServer {
    router: Router,
    state: Arc<ShareState>,
    ticket: TezaP2pTicket,
}

impl P2pShareServer {
    pub async fn start(paths: &[PathBuf], options: P2pShareOptions) -> Result<Self> {
        let (entries, default_title) = collect_shared_files(paths)?;
        if entries.is_empty() {
            bail!("No regular files found to share");
        }
        let total_bytes: u64 = entries.iter().map(|e| e.meta.size_bytes).sum();
        let title = options
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or(default_title);
        let pin = options
            .pin
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let token = random_hex_token(16)?;
        let expires_at_ms = if options.ttl_secs > 0 {
            now_epoch_ms().saturating_add(options.ttl_secs.saturating_mul(1_000))
        } else {
            0
        };

        let mut effective_network = options.network;
        if options.force_relay_pipe {
            effective_network.force_relay = true;
        }
        let endpoint = build_endpoint(&effective_network, true).await?;
        if !matches!(effective_network.relay, RelayPreference::Disabled) {
            let _ = tokio::time::timeout(effective_network.online_timeout, endpoint.online()).await;
        }
        let endpoint_addr = endpoint.addr();
        if effective_network.force_relay && endpoint_addr.relay_urls().next().is_none() {
            endpoint.close().await;
            bail!("Force-relay enabled, but endpoint failed to connect to any relay server");
        }
        if endpoint_addr.addrs.is_empty() {
            endpoint.close().await;
            bail!("Endpoint has neither IP nor Relay addresses available");
        }

        let state = Arc::new(ShareState {
            title: title.clone(),
            token: token.clone(),
            pin: pin.clone(),
            expires_at_ms,
            files: entries,
            total_bytes,
            pipe_relay: options.pipe_relay.clone(),
            pipe_auth_token: options.pipe_auth_token.clone(),
            bind_ip: effective_network.bind_ip,
            pipe_digests: Mutex::new(HashMap::new()),
            active_transfers: AtomicUsize::new(0),
            completed_files: AtomicU64::new(0),
            bytes_sent: Arc::new(AtomicU64::new(0)),
            failed_pin_attempts: AtomicU32::new(0),
        });

        let protocol = TezaFileProtocol {
            state: Arc::clone(&state),
        };
        let router = Router::builder(endpoint).accept(ALPN, protocol).spawn();

        let ticket = TezaP2pTicket {
            v: protocol::TICKET_VERSION,
            endpoint_addr,
            token,
            has_pin: pin.is_some(),
            title,
            total_files: state.files.len(),
            total_bytes,
            expires_at_ms,
            pipe_relay: options.pipe_relay,
            force_relay_pipe: options.force_relay_pipe,
        };

        Ok(Self {
            router,
            state,
            ticket,
        })
    }

    pub fn ticket(&self) -> &TezaP2pTicket {
        &self.ticket
    }

    pub fn ticket_string(&self) -> Result<String> {
        self.ticket.encode()
    }

    pub fn endpoint_addr(&self) -> EndpointAddr {
        self.router.endpoint().addr()
    }

    pub fn files(&self) -> Vec<P2pSharedFileMeta> {
        self.state.files.iter().map(|f| f.meta.clone()).collect()
    }

    pub fn stats(&self) -> P2pShareStats {
        self.state.stats()
    }

    pub async fn shutdown(self) -> Result<()> {
        self.router
            .shutdown()
            .await
            .map_err(|e| anyhow!("Failed to shut down P2P router: {e}"))
    }
}

pub async fn fetch_manifest(
    ticket: &TezaP2pTicket,
    options: &P2pReceiveOptions,
) -> Result<ManifestResponse> {
    if ticket.is_expired(now_epoch_ms()) {
        bail!("P2P ticket has expired");
    }
    let endpoint = build_endpoint(&options.network, false).await?;
    let result = async {
        let target_addr = prepare_dial_addr(&ticket.endpoint_addr, &options.network)?;
        if should_wait_online_for_dial(&target_addr, &options.network) {
            let _ = tokio::time::timeout(options.network.online_timeout, endpoint.online()).await;
        }
        let conn = tokio::time::timeout(
            options.connect_timeout,
            endpoint.connect(target_addr, ALPN),
        )
        .await
        .context("Timed out connecting to P2P sender")?
        .map_err(|e| anyhow!("Failed to establish QUIC connection: {e}"))?;
        let resp = request_manifest(&conn, &ticket.token, options.pin.clone()).await?;
        conn.close(0u32.into(), b"manifest_done");
        Ok::<ManifestResponse, anyhow::Error>(resp)
    }
    .await;
    endpoint.close().await;
    result
}

pub async fn receive_to_dir<F>(
    ticket: &TezaP2pTicket,
    output_dir: &Path,
    options: P2pReceiveOptions,
    mut on_progress: F,
) -> Result<P2pReceiveSummary>
where
    F: FnMut(P2pTransferProgress) + Send,
{
    if ticket.is_expired(now_epoch_ms()) {
        bail!("P2P ticket has expired");
    }
    fs::create_dir_all(output_dir)
        .await
        .with_context(|| format!("Failed to create output dir {}", output_dir.display()))?;

    let started = Instant::now();
    let endpoint = build_endpoint(&options.network, false).await?;

    let result = async {
        let target_addr = prepare_dial_addr(&ticket.endpoint_addr, &options.network)?;
        if should_wait_online_for_dial(&target_addr, &options.network) {
            let _ = tokio::time::timeout(options.network.online_timeout, endpoint.online()).await;
        }
        let conn = tokio::time::timeout(
            options.connect_timeout,
            endpoint.connect(target_addr, ALPN),
        )
        .await
        .context("Timed out connecting to P2P sender")?
        .map_err(|e| anyhow!("Failed to establish QUIC connection: {e}"))?;

        let manifest = request_manifest(&conn, &ticket.token, options.pin.clone()).await?;
        if !manifest.ok {
            let code = manifest.error_code.as_deref().unwrap_or("denied");
            let msg = manifest
                .error
                .as_deref()
                .unwrap_or("Sender denied manifest request");
            conn.close(1u32.into(), b"manifest_denied");
            bail!("Sender rejected request ({code}): {msg}");
        }

        let connect_ms = started.elapsed().as_millis() as u64;
        let direct_upgrade_ms = if !ticket.force_relay_pipe
            && !options.network.force_relay
            && !options.wait_direct_timeout.is_zero()
        {
            wait_for_direct_path(&conn, options.wait_direct_timeout).await
        } else {
            None
        };
        let transfer_started = Instant::now();

        let total_files = manifest.files.len();
        let total_bytes = manifest.total_bytes;
        let mut received_files = Vec::with_capacity(total_files);
        let mut total_bytes_done: u64 = 0;
        let mut transferred_bytes: u64 = 0;
        let mut saw_direct = false;
        let mut saw_relay = false;
        let mut used_pipe_relay = false;
        let mut observed_paths: Vec<String> = Vec::new();
        let mut last_selected_addr = String::new();
        let mut last_rtt_ms: Option<u64> = None;

        let path_now = inspect_connection_paths(&conn);
        let direct_fast =
            is_direct_path_fast(path_now.kind, path_now.rtt_ms, ticket.force_relay_pipe);
        let should_try_pipe = options.prefer_pipe_relay
            && ticket.pipe_relay.is_some()
            && total_bytes >= PIPE_MIN_TOTAL_BYTES
            && (ticket.force_relay_pipe || !direct_fast);
        let mut pipe_attempted = should_try_pipe;

        if should_try_pipe {
            let pipe_ep = ticket.pipe_relay.clone().expect("checked");
            let file_ids: Vec<u32> = manifest.files.iter().map(|f| f.id).collect();
            let req_lanes = options
                .pipe_lanes_override
                .unwrap_or_else(|| adaptive_lane_count(total_bytes));
            if let Ok(open_resp) = request_open_pipe(
                &conn,
                &ticket.token,
                options.pin.clone(),
                file_ids,
                req_lanes,
                Vec::new(),
            )
            .await
            {
                if open_resp.ok {
                    let mut part_paths = HashMap::new();
                    let mut final_paths = HashMap::new();
                    for meta in &manifest.files {
                        let safe_rel = sanitize_relative_path(&meta.rel_path)?;
                        let final_path = output_dir.join(&safe_rel);
                        if let Some(parent) = final_path.parent() {
                            fs::create_dir_all(parent).await?;
                        }
                        part_paths.insert(meta.id, make_part_path(&final_path));
                        final_paths.insert(meta.id, final_path);
                    }
                    let spec = PipeTransferSpec {
                        session_id_hex: open_resp.session_id_hex.clone(),
                        key_hex: open_resp.key_hex.clone(),
                        chunk_bytes: open_resp.chunk_bytes,
                        lanes: open_resp.lanes,
                        files: open_resp.files.clone(),
                    };
                    let remote_label = format!("pipe://{}:{} ({}L)", pipe_ep.host, pipe_ep.port, spec.lanes);
                    let pipe_res = pipe::recv_files_over_pipe(
                        spec,
                        pipe_ep.clone(),
                        options.pipe_auth_token.clone(),
                        part_paths.clone(),
                        options.network.bind_ip,
                        |done, speed_bps| {
                            on_progress(P2pTransferProgress {
                                file_index: 0,
                                total_files,
                                rel_path: manifest.title.clone(),
                                file_bytes_done: done,
                                file_bytes_total: total_bytes,
                                total_bytes_done: done,
                                total_bytes,
                                speed_bps,
                                transport: P2pTransportKind::PipeRelay,
                                remote_addr: remote_label.clone(),
                            });
                        },
                    )
                    .await;

                    match pipe_res {
                    Ok(got_bytes) => {
                        let digests_resp = request_get_digests(
                            &conn,
                            &ticket.token,
                            options.pin.clone(),
                            &open_resp.session_id_hex,
                        )
                        .await?;
                        if !digests_resp.ok {
                            bail!(
                                "Failed to obtain SHA-256 digests: {}",
                                digests_resp.error.unwrap_or_default()
                            );
                        }
                        let digest_map: HashMap<u32, String> = digests_resp
                            .digests
                            .into_iter()
                            .map(|d| (d.file_id, d.sha256))
                            .collect();
                        for meta in &manifest.files {
                            let part_path = part_paths.get(&meta.id).expect("part");
                            let final_path = final_paths.get(&meta.id).expect("final").clone();
                            let expected_sha = digest_map
                                .get(&meta.id)
                                .ok_or_else(|| anyhow!("Missing SHA-256 digest for {}", meta.rel_path))?;
                            let actual_sha = sha256_file_sync(part_path)?;
                            if !constant_time_eq(actual_sha.as_bytes(), expected_sha.as_bytes()) {
                                let _ = fs::remove_file(part_path).await;
                                bail!(
                                    "SHA-256 mismatch for {}: expected {expected_sha}, got {actual_sha}",
                                    meta.rel_path
                                );
                            }
                            if fs::try_exists(&final_path).await.unwrap_or(false) {
                                let _ = fs::remove_file(&final_path).await;
                            }
                            fs::rename(part_path, &final_path).await?;
                            received_files.push(P2pReceivedFile {
                                rel_path: meta.rel_path.clone(),
                                saved_path: final_path,
                                size_bytes: meta.size_bytes,
                                resumed_from_bytes: 0,
                                sha256: actual_sha,
                                verified: true,
                            });
                        }
                        transferred_bytes = got_bytes;
                        used_pipe_relay = true;
                        last_selected_addr = remote_label.clone();
                        last_rtt_ms = path_now.rtt_ms;
                        observed_paths.push(remote_label);
                    }
                    Err(pipe_err) => {
                        eprintln!("[teza-p2p] pipe_relay unavailable, falling back to iroh-relay: {pipe_err}");
                        for p in part_paths.values() {
                            let _ = fs::remove_file(p).await;
                        }
                    }
                    }
                }
            }
        }

        if !used_pipe_relay {
        let mut file_index = 0usize;
        let mut pending_offset_override: Option<u64> = None;
        let mut already_counted_file_done = false;
        while file_index < manifest.files.len() {
            let meta = &manifest.files[file_index];
            let safe_rel = sanitize_relative_path(&meta.rel_path)?;
            let final_path = output_dir.join(&safe_rel);
            if let Some(parent) = final_path.parent() {
                fs::create_dir_all(parent).await?;
            }
            let part_path = make_part_path(&final_path);

            let mut resume_offset: u64 = 0;
            let mut hasher = Sha256::new();
            let override_offset = pending_offset_override.take();
            if options.resume || override_offset.is_some() {
                if let Ok(part_meta) = fs::metadata(&part_path).await {
                    let target_len = override_offset
                        .map(|o| o.min(part_meta.len()))
                        .unwrap_or(part_meta.len());
                    if target_len > 0 && target_len <= meta.size_bytes {
                        let mut existing = File::open(&part_path).await?;
                        let mut hash_buf = vec![0u8; STREAM_CHUNK_BYTES];
                        let mut hashed_bytes = 0u64;
                        while hashed_bytes < target_len {
                            let to_read = ((target_len - hashed_bytes) as usize).min(hash_buf.len());
                            let n = existing.read(&mut hash_buf[..to_read]).await?;
                            if n == 0 {
                                break;
                            }
                            hasher.update(&hash_buf[..n]);
                            hashed_bytes += n as u64;
                        }
                        if hashed_bytes == target_len {
                            resume_offset = target_len;
                        } else {
                            hasher = Sha256::new();
                        }
                    }
                }
            }

            let (mut send, mut recv) = conn
                .open_bi()
                .await
                .map_err(|e| anyhow!("Failed to open QUIC bi-stream: {e}"))?;
            let req = ClientRequest::FetchFile {
                token: ticket.token.clone(),
                pin: options.pin.clone(),
                file_id: meta.id,
                offset: resume_offset,
            };
            write_json_frame(&mut send, &req).await?;
            send.finish()
                .map_err(|e| anyhow!("Failed to finish FetchFile request stream: {e}"))?;

            let resp: FetchFileResponse = read_json_frame(&mut recv).await?;
            if !resp.ok {
                let code = resp.error_code.as_deref().unwrap_or("denied");
                let msg = resp
                    .error
                    .as_deref()
                    .unwrap_or("Sender denied file request");
                conn.close(2u32.into(), b"fetch_denied");
                bail!("Sender rejected file {} ({code}): {msg}", meta.rel_path);
            }
            if resp.offset != resume_offset {
                bail!(
                    "Protocol mismatch: requested offset {resume_offset} but sender returned {}",
                    resp.offset
                );
            }
            let expected_size = resp.size_bytes;

            let mut out_file = Some(if resume_offset > 0 {
                let mut f = OpenOptions::new().write(true).open(&part_path).await?;
                f.seek(SeekFrom::Start(resume_offset)).await?;
                f
            } else {
                File::create(&part_path).await?
            });

            let mut file_bytes_done = resume_offset;
            if !already_counted_file_done {
                total_bytes_done = total_bytes_done.saturating_add(resume_offset);
            }
            already_counted_file_done = false;
            let mut remaining = expected_size.saturating_sub(resume_offset);
            let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
            let mut last_progress_emit = Instant::now();
            let file_wire_started = Instant::now();
            let mut file_wire_bytes: u64 = 0;
            let mut upgraded_to_pipe = false;
            let mut retry_with_fetch = false;

            while remaining > 0 {
                let to_read = (remaining as usize).min(buf.len());
                let n = recv
                    .read(&mut buf[..to_read])
                    .await
                    .map_err(|e| anyhow!("QUIC stream read error: {e}"))?
                    .ok_or_else(|| {
                        anyhow!(
                            "Unexpected EOF receiving {} ({} bytes remaining)",
                            meta.rel_path,
                            remaining
                        )
                    })?;
                if n == 0 {
                    bail!("Zero-byte read before EOF on {}", meta.rel_path);
                }
                if let Some(f) = out_file.as_mut() {
                    f.write_all(&buf[..n]).await?;
                }
                hasher.update(&buf[..n]);
                file_bytes_done += n as u64;
                file_wire_bytes += n as u64;
                total_bytes_done += n as u64;
                transferred_bytes += n as u64;
                remaining -= n as u64;

                if !pipe_attempted
                    && options.prefer_pipe_relay
                    && ticket.pipe_relay.is_some()
                    && file_wire_started.elapsed() >= DIRECT_SPEED_PROBE_WINDOW
                {
                    let live_secs = file_wire_started.elapsed().as_secs_f64().max(0.001);
                    let live_bps = (file_wire_bytes as f64 / live_secs) as u64;
                    let tail_other_bytes: u64 = manifest.files[file_index + 1..]
                        .iter()
                        .map(|m| m.size_bytes)
                        .sum();
                    let total_rem = remaining.saturating_add(tail_other_bytes);
                    if live_bps < DIRECT_MIN_SPEED_BPS
                        && total_rem >= DIRECT_UPGRADE_MIN_REMAINING_BYTES
                    {
                        pipe_attempted = true;
                        if let Some(mut f) = out_file.take() {
                            f.flush().await?;
                            drop(f);
                        }
                        let _ = recv.stop(0u32.into());

                        let pipe_ep = ticket.pipe_relay.clone().expect("checked");
                        let rem_metas = &manifest.files[file_index..];
                        let file_ids: Vec<u32> = rem_metas.iter().map(|m| m.id).collect();
                        let file_offsets = vec![(meta.id, file_bytes_done)];
                        let req_lanes = options
                            .pipe_lanes_override
                            .unwrap_or_else(|| adaptive_lane_count(total_rem));
                        let mut pipe_ok = false;

                        if let Ok(open_resp) = request_open_pipe(
                            &conn,
                            &ticket.token,
                            options.pin.clone(),
                            file_ids,
                            req_lanes,
                            file_offsets,
                        )
                        .await
                        {
                            let sender_honored_offset = open_resp.ok
                                && open_resp
                                    .files
                                    .iter()
                                    .find(|f| f.file_id == meta.id)
                                    .is_some_and(|f| f.start_offset == file_bytes_done);
                            if sender_honored_offset {
                                let mut part_paths = HashMap::new();
                                let mut final_paths = HashMap::new();
                                for rm in rem_metas {
                                    let r_safe = sanitize_relative_path(&rm.rel_path)?;
                                    let r_final = output_dir.join(&r_safe);
                                    if let Some(parent) = r_final.parent() {
                                        fs::create_dir_all(parent).await?;
                                    }
                                    part_paths.insert(rm.id, make_part_path(&r_final));
                                    final_paths.insert(rm.id, r_final);
                                }
                                let spec = PipeTransferSpec {
                                    session_id_hex: open_resp.session_id_hex.clone(),
                                    key_hex: open_resp.key_hex.clone(),
                                    chunk_bytes: open_resp.chunk_bytes,
                                    lanes: open_resp.lanes,
                                    files: open_resp.files.clone(),
                                };
                                let remote_label = format!(
                                    "pipe://{}:{} ({}L)",
                                    pipe_ep.host, pipe_ep.port, spec.lanes
                                );
                                let base_done = total_bytes_done;
                                let pipe_res = pipe::recv_files_over_pipe(
                                    spec,
                                    pipe_ep.clone(),
                                    options.pipe_auth_token.clone(),
                                    part_paths.clone(),
                                    options.network.bind_ip,
                                    |done, speed_bps| {
                                        on_progress(P2pTransferProgress {
                                            file_index,
                                            total_files,
                                            rel_path: manifest.title.clone(),
                                            file_bytes_done: file_bytes_done.saturating_add(done),
                                            file_bytes_total: expected_size,
                                            total_bytes_done: base_done.saturating_add(done),
                                            total_bytes,
                                            speed_bps,
                                            transport: P2pTransportKind::PipeRelay,
                                            remote_addr: remote_label.clone(),
                                        });
                                    },
                                )
                                .await;

                                match pipe_res {
                                    Ok(got_bytes) => {
                                        let digests_resp = request_get_digests(
                                            &conn,
                                            &ticket.token,
                                            options.pin.clone(),
                                            &open_resp.session_id_hex,
                                        )
                                        .await?;
                                        if !digests_resp.ok {
                                            bail!(
                                                "Failed to obtain SHA-256 digests: {}",
                                                digests_resp.error.unwrap_or_default()
                                            );
                                        }
                                        let digest_map: HashMap<u32, String> = digests_resp
                                            .digests
                                            .into_iter()
                                            .map(|d| (d.file_id, d.sha256))
                                            .collect();
                                        for rm in rem_metas {
                                            let p_path = part_paths.get(&rm.id).expect("part");
                                            let f_path =
                                                final_paths.get(&rm.id).expect("final").clone();
                                            let exp_sha = digest_map
                                                .get(&rm.id)
                                                .ok_or_else(|| {
                                                    anyhow!(
                                                        "Missing SHA-256 digest for {}",
                                                        rm.rel_path
                                                    )
                                                })?;
                                            let act_sha = sha256_file_sync(p_path)?;
                                            if !constant_time_eq(
                                                act_sha.as_bytes(),
                                                exp_sha.as_bytes(),
                                            ) {
                                                let _ = fs::remove_file(p_path).await;
                                                bail!(
                                                    "SHA-256 mismatch for {}: expected {exp_sha}, got {act_sha}",
                                                    rm.rel_path
                                                );
                                            }
                                            if fs::try_exists(&f_path).await.unwrap_or(false) {
                                                let _ = fs::remove_file(&f_path).await;
                                            }
                                            fs::rename(p_path, &f_path).await?;
                                            received_files.push(P2pReceivedFile {
                                                rel_path: rm.rel_path.clone(),
                                                saved_path: f_path,
                                                size_bytes: rm.size_bytes,
                                                resumed_from_bytes: if rm.id == meta.id {
                                                    file_bytes_done
                                                } else {
                                                    0
                                                },
                                                sha256: act_sha,
                                                verified: true,
                                            });
                                        }
                                        transferred_bytes =
                                            transferred_bytes.saturating_add(got_bytes);
                                        total_bytes_done = base_done.saturating_add(got_bytes);
                                        used_pipe_relay = true;
                                        saw_direct = true;
                                        last_selected_addr = remote_label.clone();
                                        last_rtt_ms = path_now.rtt_ms;
                                        observed_paths.push(remote_label);
                                        pipe_ok = true;
                                        upgraded_to_pipe = true;
                                    }
                                    Err(pipe_err) => {
                                        eprintln!(
                                            "[teza-p2p] mid-stream pipe upgrade failed, resuming direct: {pipe_err}"
                                        );
                                    }
                                }
                            }
                        }

                        if !pipe_ok {
                            pending_offset_override = Some(file_bytes_done);
                            already_counted_file_done = true;
                            retry_with_fetch = true;
                        }
                        break;
                    }
                }

                if last_progress_emit.elapsed() >= Duration::from_millis(120) || remaining == 0 {
                    last_progress_emit = Instant::now();
                    let snap = inspect_connection_paths(&conn);
                    record_path_observation(
                        &snap,
                        &mut saw_direct,
                        &mut saw_relay,
                        &mut observed_paths,
                        &mut last_selected_addr,
                        &mut last_rtt_ms,
                    );
                    let elapsed_secs = transfer_started.elapsed().as_secs_f64().max(0.001);
                    on_progress(P2pTransferProgress {
                        file_index,
                        total_files,
                        rel_path: meta.rel_path.clone(),
                        file_bytes_done,
                        file_bytes_total: expected_size,
                        total_bytes_done,
                        total_bytes,
                        speed_bps: (transferred_bytes as f64 / elapsed_secs) as u64,
                        transport: snap.kind,
                        remote_addr: snap.selected_addr,
                    });
                }
            }

            if upgraded_to_pipe {
                break;
            }
            if retry_with_fetch {
                continue;
            }

            let mut expected_digest = [0u8; 32];
            recv.read_exact(&mut expected_digest)
                .await
                .map_err(|e| anyhow!("Missing SHA-256 trailer for {}: {e}", meta.rel_path))?;
            if let Some(mut f) = out_file.take() {
                f.flush().await?;
                drop(f);
            }

            let actual_digest = hasher.finalize();
            if !constant_time_eq(actual_digest.as_slice(), &expected_digest) {
                let _ = fs::remove_file(&part_path).await;
                bail!(
                    "SHA-256 verification failed for {}: expected {}, got {}",
                    meta.rel_path,
                    hex::encode(expected_digest),
                    hex::encode(actual_digest)
                );
            }

            if fs::try_exists(&final_path).await.unwrap_or(false) {
                let _ = fs::remove_file(&final_path).await;
            }
            fs::rename(&part_path, &final_path).await.with_context(|| {
                format!(
                    "Failed to finalize {} -> {}",
                    part_path.display(),
                    final_path.display()
                )
            })?;

            let snap = inspect_connection_paths(&conn);
            record_path_observation(
                &snap,
                &mut saw_direct,
                &mut saw_relay,
                &mut observed_paths,
                &mut last_selected_addr,
                &mut last_rtt_ms,
            );

            received_files.push(P2pReceivedFile {
                rel_path: meta.rel_path.clone(),
                saved_path: final_path,
                size_bytes: expected_size,
                resumed_from_bytes: resume_offset,
                sha256: hex::encode(actual_digest),
                verified: true,
            });
            file_index += 1;
        }
        }

        let final_snap = inspect_connection_paths(&conn);
        if !used_pipe_relay {
            record_path_observation(
                &final_snap,
                &mut saw_direct,
                &mut saw_relay,
                &mut observed_paths,
                &mut last_selected_addr,
                &mut last_rtt_ms,
            );
        }

        conn.close(0u32.into(), b"complete");

        let transfer_elapsed = transfer_started.elapsed();
        let transfer_ms = transfer_elapsed.as_millis() as u64;
        let elapsed_ms = started.elapsed().as_millis() as u64;
        let transfer_secs = transfer_elapsed.as_secs_f64().max(0.001);
        let throughput_mbps = (transferred_bytes as f64 / (1024.0 * 1024.0)) / transfer_secs;
        let transport = if used_pipe_relay {
            P2pTransportKind::PipeRelay
        } else {
            match (saw_direct, saw_relay) {
                (true, false) => P2pTransportKind::Direct,
                (false, true) => P2pTransportKind::Relay,
                (true, true) => P2pTransportKind::Mixed,
                (false, false) => final_snap.kind,
            }
        };

        Ok::<P2pReceiveSummary, anyhow::Error>(P2pReceiveSummary {
            title: manifest.title,
            files: received_files,
            total_bytes,
            transferred_bytes,
            connect_ms,
            direct_upgrade_ms,
            transfer_ms,
            elapsed_ms,
            throughput_mbps,
            transport,
            selected_remote_addr: last_selected_addr,
            rtt_ms: last_rtt_ms,
            observed_paths,
        })
    }
    .await;

    endpoint.close().await;
    result
}

async fn request_manifest(
    conn: &Connection,
    token: &str,
    pin: Option<String>,
) -> Result<ManifestResponse> {
    let (mut send, mut recv) = conn
        .open_bi()
        .await
        .map_err(|e| anyhow!("Failed to open manifest bi-stream: {e}"))?;
    let req = ClientRequest::Manifest {
        token: token.to_string(),
        pin,
    };
    write_json_frame(&mut send, &req).await?;
    send.finish()
        .map_err(|e| anyhow!("Failed to finish manifest request stream: {e}"))?;
    read_json_frame(&mut recv).await
}

async fn request_open_pipe(
    conn: &Connection,
    token: &str,
    pin: Option<String>,
    file_ids: Vec<u32>,
    lanes: usize,
    file_offsets: Vec<(u32, u64)>,
) -> Result<OpenPipeResponse> {
    let (mut send, mut recv) = conn
        .open_bi()
        .await
        .map_err(|e| anyhow!("Failed to open pipe control stream: {e}"))?;
    let req = ClientRequest::OpenPipe {
        token: token.to_string(),
        pin,
        file_ids,
        lanes,
        file_offsets,
    };
    write_json_frame(&mut send, &req).await?;
    send.finish()
        .map_err(|e| anyhow!("Failed to finish OpenPipe request stream: {e}"))?;
    read_json_frame(&mut recv).await
}

async fn request_get_digests(
    conn: &Connection,
    token: &str,
    pin: Option<String>,
    session_id_hex: &str,
) -> Result<GetDigestsResponse> {
    let (mut send, mut recv) = conn
        .open_bi()
        .await
        .map_err(|e| anyhow!("Failed to open digests control stream: {e}"))?;
    let req = ClientRequest::GetDigests {
        token: token.to_string(),
        pin,
        session_id_hex: session_id_hex.to_string(),
    };
    write_json_frame(&mut send, &req).await?;
    send.finish()
        .map_err(|e| anyhow!("Failed to finish GetDigests request stream: {e}"))?;
    read_json_frame(&mut recv).await
}

struct PathSnapshot {
    kind: P2pTransportKind,
    selected_addr: String,
    rtt_ms: Option<u64>,
    all_addrs: Vec<String>,
}

fn inspect_connection_paths(conn: &Connection) -> PathSnapshot {
    let paths = conn.paths();
    let mut selected_kind = P2pTransportKind::Unknown;
    let mut selected_addr = String::new();
    let mut rtt_ms = None;
    let mut all_addrs = Vec::new();
    let mut fallback_kind = P2pTransportKind::Unknown;
    let mut fallback_addr = String::new();
    let mut fallback_rtt = None;

    for path in paths.iter() {
        let addr_str = path.remote_addr().to_string();
        let kind = if path.is_ip() {
            P2pTransportKind::Direct
        } else if path.is_relay() {
            P2pTransportKind::Relay
        } else {
            P2pTransportKind::Unknown
        };
        let path_rtt = Some(path.rtt().as_millis() as u64);
        all_addrs.push(format!(
            "{}{}",
            addr_str,
            if path.is_selected() { "*" } else { "" }
        ));
        if path.is_selected() {
            selected_kind = kind;
            selected_addr = addr_str;
            rtt_ms = path_rtt;
        } else if fallback_addr.is_empty() {
            fallback_kind = kind;
            fallback_addr = addr_str;
            fallback_rtt = path_rtt;
        }
    }

    if selected_addr.is_empty() {
        selected_kind = fallback_kind;
        selected_addr = fallback_addr;
        rtt_ms = fallback_rtt;
    }

    PathSnapshot {
        kind: selected_kind,
        selected_addr,
        rtt_ms,
        all_addrs,
    }
}

fn record_path_observation(
    snap: &PathSnapshot,
    saw_direct: &mut bool,
    saw_relay: &mut bool,
    observed_paths: &mut Vec<String>,
    last_selected_addr: &mut String,
    last_rtt_ms: &mut Option<u64>,
) {
    match snap.kind {
        P2pTransportKind::Direct => *saw_direct = true,
        P2pTransportKind::Relay => *saw_relay = true,
        P2pTransportKind::Mixed => {
            *saw_direct = true;
            *saw_relay = true;
        }
        P2pTransportKind::PipeRelay | P2pTransportKind::Unknown => {}
    }
    if !snap.selected_addr.is_empty() {
        *last_selected_addr = snap.selected_addr.clone();
    }
    if snap.rtt_ms.is_some() {
        *last_rtt_ms = snap.rtt_ms;
    }
    for entry in &snap.all_addrs {
        if !observed_paths.contains(entry) {
            observed_paths.push(entry.clone());
        }
    }
}

async fn build_endpoint(network: &EndpointNetworkConfig, accept_alpn: bool) -> Result<Endpoint> {
    if network.force_relay && matches!(network.relay, RelayPreference::Disabled) {
        bail!("Cannot enable force_relay while relay is disabled");
    }

    let relay_mode = match &network.relay {
        RelayPreference::Default => RelayMode::Default,
        RelayPreference::Disabled => RelayMode::Disabled,
        RelayPreference::Custom(url) => {
            let trimmed = url.trim();
            if trimmed.is_empty() {
                bail!("Custom relay URL cannot be empty");
            }
            let map = RelayMap::try_from_iter([trimmed])
                .map_err(|e| anyhow!("Invalid custom relay URL `{trimmed}`: {e}"))?;
            RelayMode::Custom(map)
        }
    };

    let transport_cfg = QuicTransportConfig::builder()
        .stream_receive_window(VarInt::from_u32(16 * 1024 * 1024))
        .receive_window(VarInt::from_u32(32 * 1024 * 1024))
        .send_window(32 * 1024 * 1024)
        .build();

    let mut builder = Endpoint::builder(presets::Minimal)
        .relay_mode(relay_mode)
        .transport_config(transport_cfg);
    if accept_alpn {
        builder = builder.alpns(vec![ALPN.to_vec()]);
    }
    if network.force_relay {
        builder = builder.clear_ip_transports();
    } else if let Some(ip) = network.bind_ip {
        builder = builder
            .clear_ip_transports()
            .bind_addr(SocketAddr::new(ip, 0))
            .map_err(|e| anyhow!("Failed to bind iroh socket on {ip}: {e}"))?;
    }

    builder
        .bind()
        .await
        .map_err(|e| anyhow!("Failed to bind iroh P2P endpoint: {e}"))
}

async fn wait_for_direct_path(conn: &Connection, timeout: Duration) -> Option<u64> {
    let wait_start = Instant::now();
    loop {
        let snap = inspect_connection_paths(conn);
        if snap.kind == P2pTransportKind::Direct {
            return Some(wait_start.elapsed().as_millis() as u64);
        }
        if wait_start.elapsed() >= timeout {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn should_wait_online_for_dial(
    target_addr: &EndpointAddr,
    network: &EndpointNetworkConfig,
) -> bool {
    if matches!(network.relay, RelayPreference::Disabled) {
        return false;
    }
    network.force_relay || target_addr.ip_addrs().next().is_none()
}

fn prepare_dial_addr(
    addr: &EndpointAddr,
    network: &EndpointNetworkConfig,
) -> Result<EndpointAddr> {
    let mut filtered = EndpointAddr::new(addr.id);
    for transport in &addr.addrs {
        match transport {
            TransportAddr::Relay(url) if !matches!(network.relay, RelayPreference::Disabled) => {
                filtered.addrs.insert(TransportAddr::Relay(url.clone()));
            }
            TransportAddr::Ip(sock) if !network.force_relay => {
                filtered.addrs.insert(TransportAddr::Ip(*sock));
            }
            TransportAddr::Custom(custom) if !network.force_relay => {
                filtered.addrs.insert(TransportAddr::Custom(custom.clone()));
            }
            _ => {}
        }
    }
    if network.force_relay && filtered.relay_urls().next().is_none() {
        if let RelayPreference::Custom(custom_url) = &network.relay {
            let parsed = custom_url
                .trim()
                .parse()
                .map_err(|e| anyhow!("Invalid custom relay URL `{custom_url}`: {e}"))?;
            filtered.addrs.insert(TransportAddr::Relay(parsed));
        } else {
            bail!("Ticket contains no relay URL for force-relay transfer");
        }
    }
    if filtered.addrs.is_empty() {
        bail!("No compatible transport addresses left in P2P ticket for current network mode");
    }
    Ok(filtered)
}

fn make_part_path(final_path: &Path) -> PathBuf {
    let mut os = final_path.as_os_str().to_os_string();
    os.push(".teza.part");
    PathBuf::from(os)
}

fn collect_shared_files(inputs: &[PathBuf]) -> Result<(Vec<SharedFileEntry>, String)> {
    if inputs.is_empty() {
        bail!("At least one file or folder path is required");
    }
    let mut entries = Vec::new();
    let mut used_rel_paths: HashSet<String> = HashSet::new();
    let mut next_id: u32 = 1;

    let first_name = inputs[0]
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Teza Share".to_string());
    let default_title = if inputs.len() == 1 {
        first_name
    } else {
        format!("{first_name} (+{})", inputs.len() - 1)
    };

    for raw_input in inputs {
        let meta = std::fs::symlink_metadata(raw_input)
            .with_context(|| format!("Cannot access path {}", raw_input.display()))?;
        if meta.file_type().is_symlink() {
            bail!("Symlinks are not allowed for P2P sharing: {}", raw_input.display());
        }
        if meta.is_file() {
            let file_name = raw_input
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .ok_or_else(|| anyhow!("Invalid file path: {}", raw_input.display()))?;
            let unique_rel = dedupe_rel_path(&file_name, &mut used_rel_paths);
            sanitize_relative_path(&unique_rel)?;
            entries.push(SharedFileEntry {
                meta: P2pSharedFileMeta {
                    id: next_id,
                    rel_path: unique_rel,
                    name: file_name,
                    size_bytes: meta.len(),
                },
                disk_path: raw_input.clone(),
            });
            next_id += 1;
            if entries.len() > MAX_SHARED_FILES {
                bail!("Too many shared files (max {MAX_SHARED_FILES})");
            }
        } else if meta.is_dir() {
            let root_name = raw_input
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "folder".to_string());
            let mut stack: Vec<(PathBuf, PathBuf, usize)> =
                vec![(raw_input.clone(), PathBuf::from(root_name), 0)];
            while let Some((dir_disk, dir_rel, depth)) = stack.pop() {
                if depth > MAX_DIR_DEPTH {
                    bail!("Directory nesting exceeds maximum depth ({MAX_DIR_DEPTH})");
                }
                let mut children: Vec<PathBuf> = std::fs::read_dir(&dir_disk)
                    .with_context(|| format!("Failed to read dir {}", dir_disk.display()))?
                    .filter_map(|res| res.ok().map(|e| e.path()))
                    .collect();
                children.sort();
                for child in children {
                    let cmeta = match std::fs::symlink_metadata(&child) {
                        Ok(m) => m,
                        Err(_) => continue,
                    };
                    if cmeta.file_type().is_symlink() {
                        continue;
                    }
                    let Some(cname) = child.file_name().map(|n| n.to_string_lossy().into_owned())
                    else {
                        continue;
                    };
                    let child_rel = dir_rel.join(&cname);
                    if cmeta.is_dir() {
                        stack.push((child, child_rel, depth + 1));
                    } else if cmeta.is_file() {
                        let rel_str = format_rel_path(&child_rel);
                        let unique_rel = dedupe_rel_path(&rel_str, &mut used_rel_paths);
                        sanitize_relative_path(&unique_rel)?;
                        entries.push(SharedFileEntry {
                            meta: P2pSharedFileMeta {
                                id: next_id,
                                rel_path: unique_rel,
                                name: cname,
                                size_bytes: cmeta.len(),
                            },
                            disk_path: child,
                        });
                        next_id += 1;
                        if entries.len() > MAX_SHARED_FILES {
                            bail!("Too many shared files (max {MAX_SHARED_FILES})");
                        }
                    }
                }
            }
        }
    }

    Ok((entries, default_title))
}

fn dedupe_rel_path(candidate: &str, used: &mut HashSet<String>) -> String {
    let key = candidate.to_ascii_lowercase();
    if used.insert(key) {
        return candidate.to_string();
    }
    let path = Path::new(candidate);
    let parent = path.parent().map(format_rel_path).unwrap_or_default();
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());
    let ext = path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();

    for idx in 2..=10_000 {
        let renamed = if parent.is_empty() {
            format!("{stem}_{idx}{ext}")
        } else {
            format!("{parent}/{stem}_{idx}{ext}")
        };
        if used.insert(renamed.to_ascii_lowercase()) {
            return renamed;
        }
    }
    candidate.to_string()
}

pub fn sha256_file_sync(path: &Path) -> Result<String> {
    let mut file = std::fs::File::open(path)
        .with_context(|| format!("Failed to open {} for sha256", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
    loop {
        let n = std::io::Read::read(&mut file, &mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::SecretKey;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let nonce = random_hex_token(6).expect("rng");
        let dir = std::env::temp_dir().join(format!("teza_p2p_test_{tag}_{nonce}"));
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn ticket_roundtrip_and_expiry() {
        let key = SecretKey::generate();
        let addr = EndpointAddr::new(key.public())
            .with_ip_addr("127.0.0.1:4433".parse().expect("addr"));
        let ticket = TezaP2pTicket {
            v: 1,
            endpoint_addr: addr,
            token: "0123456789abcdef0123456789abcdef".to_string(),
            has_pin: true,
            title: "demo.zip".to_string(),
            total_files: 3,
            total_bytes: 123_456,
            expires_at_ms: 2_000,
            pipe_relay: None,
            force_relay_pipe: true,
        };
        let encoded = ticket.encode().expect("encode");
        assert!(encoded.starts_with(TICKET_PREFIX));
        let decoded = TezaP2pTicket::decode(&encoded).expect("decode");
        assert_eq!(decoded.token, ticket.token);
        assert_eq!(decoded.title, "demo.zip");
        assert_eq!(decoded.total_files, 3);
        assert_eq!(decoded.total_bytes, 123_456);
        assert!(decoded.has_pin);
        assert!(decoded.force_relay_pipe);
        assert!(!decoded.is_expired(1_999));
        assert!(decoded.is_expired(2_000));

        let legacy_json = serde_json::json!({
            "v": 1,
            "endpoint_addr": decoded.endpoint_addr,
            "token": "0123456789abcdef0123456789abcdef",
            "has_pin": false,
            "title": "legacy.bin",
            "total_files": 1,
            "total_bytes": 100,
            "expires_at_ms": 0
        });
        let legacy_raw = format!(
            "{TICKET_PREFIX}{}",
            base64::Engine::encode(
                &base64::engine::general_purpose::URL_SAFE_NO_PAD,
                serde_json::to_vec(&legacy_json).expect("json"),
            )
        );
        let legacy_dec = TezaP2pTicket::decode(&legacy_raw).expect("legacy decode");
        assert!(!legacy_dec.force_relay_pipe);
    }

    #[test]
    fn direct_path_fast_filters_high_rtt_and_forced_relay() {
        assert!(is_direct_path_fast(P2pTransportKind::Direct, Some(15), false));
        assert!(is_direct_path_fast(P2pTransportKind::Direct, Some(120), false));
        assert!(!is_direct_path_fast(P2pTransportKind::Direct, Some(121), false));
        assert!(!is_direct_path_fast(P2pTransportKind::Direct, Some(719), false));
        assert!(!is_direct_path_fast(P2pTransportKind::Relay, Some(20), false));
        assert!(!is_direct_path_fast(P2pTransportKind::Direct, Some(10), true));
        assert!(is_direct_path_fast(P2pTransportKind::Direct, None, false));
    }

    #[test]
    fn sanitize_relative_path_blocks_traversal_and_reserved() {
        assert!(sanitize_relative_path("folder/sub/report.xlsx").is_ok());
        assert!(sanitize_relative_path("../secret.txt").is_err());
        assert!(sanitize_relative_path("a/../b.txt").is_err());
        assert!(sanitize_relative_path("/etc/passwd").is_err());
        assert!(sanitize_relative_path("C:/Windows/win.ini").is_err());
        assert!(sanitize_relative_path("folder/CON.txt").is_err());
        assert!(sanitize_relative_path("folder/NUL").is_err());
        assert!(sanitize_relative_path("bad\0name.txt").is_err());
    }

    #[tokio::test]
    async fn direct_local_multifile_pin_and_resume_end_to_end() {
        let src_dir = temp_test_dir("src");
        let out_dir = temp_test_dir("out");
        let resume_dir = temp_test_dir("resume");

        let folder = src_dir.join("bundle");
        let sub = folder.join("nested");
        std::fs::create_dir_all(&sub).expect("mkdir");

        let payload_path = folder.join("big.bin");
        let mut payload = vec![0u8; 2 * 1024 * 1024 + 13_579];
        for (i, b) in payload.iter_mut().enumerate() {
            *b = ((i.wrapping_mul(31) ^ (i >> 7)) & 0xff) as u8;
        }
        std::fs::write(&payload_path, &payload).expect("write payload");
        std::fs::write(sub.join("notes.txt"), "Xin chào Teza P2P QUIC!").expect("write text");
        std::fs::write(sub.join("empty.dat"), b"").expect("write empty");

        let expected_payload_sha = sha256_file_sync(&payload_path).expect("sha payload");
        let expected_notes_sha = sha256_file_sync(&sub.join("notes.txt")).expect("sha notes");

        let server = P2pShareServer::start(
            std::slice::from_ref(&folder),
            P2pShareOptions {
                title: Some("Bundle Test".to_string()),
                pin: Some("246810".to_string()),
                ttl_secs: 300,
                network: EndpointNetworkConfig {
                    relay: RelayPreference::Disabled,
                    force_relay: false,
                    bind_ip: None,
                    online_timeout: Duration::from_secs(3),
                },
                pipe_relay: None,
                pipe_auth_token: None,
                force_relay_pipe: false,
            },
        )
        .await
        .expect("start server");

        let ticket_str = server.ticket_string().expect("encode ticket");
        let ticket = TezaP2pTicket::decode(&ticket_str).expect("decode ticket");

        let wrong_pin = fetch_manifest(
            &ticket,
            &P2pReceiveOptions {
                pin: Some("000000".to_string()),
                network: EndpointNetworkConfig {
                    relay: RelayPreference::Disabled,
                    force_relay: false,
                    bind_ip: None,
                    online_timeout: Duration::from_secs(3),
                },
                resume: true,
                connect_timeout: Duration::from_secs(10),
                wait_direct_timeout: Duration::ZERO,
                pipe_auth_token: None,
                prefer_pipe_relay: false,
                pipe_lanes_override: None,
            },
        )
        .await
        .expect("manifest response");
        assert!(!wrong_pin.ok);
        assert_eq!(wrong_pin.error_code.as_deref(), Some("invalid_pin"));

        let summary = receive_to_dir(
            &ticket,
            &out_dir,
            P2pReceiveOptions {
                pin: Some("246810".to_string()),
                network: EndpointNetworkConfig {
                    relay: RelayPreference::Disabled,
                    force_relay: false,
                    bind_ip: None,
                    online_timeout: Duration::from_secs(3),
                },
                resume: true,
                connect_timeout: Duration::from_secs(10),
                wait_direct_timeout: Duration::ZERO,
                pipe_auth_token: None,
                prefer_pipe_relay: false,
                pipe_lanes_override: None,
            },
            |_| {},
        )
        .await
        .expect("receive full bundle");

        assert_eq!(summary.files.len(), 3);
        assert_eq!(summary.transport, P2pTransportKind::Direct);
        assert_eq!(
            sha256_file_sync(&out_dir.join("bundle/big.bin")).expect("sha"),
            expected_payload_sha
        );
        assert_eq!(
            sha256_file_sync(&out_dir.join("bundle/nested/notes.txt")).expect("sha"),
            expected_notes_sha
        );
        assert_eq!(
            std::fs::metadata(out_dir.join("bundle/nested/empty.dat"))
                .expect("empty")
                .len(),
            0
        );

        let partial_len = payload.len() / 2;
        let partial_target = resume_dir.join("bundle/big.bin.teza.part");
        std::fs::create_dir_all(partial_target.parent().expect("parent")).expect("mkdir");
        std::fs::write(&partial_target, &payload[..partial_len]).expect("seed partial");

        let resumed = receive_to_dir(
            &ticket,
            &resume_dir,
            P2pReceiveOptions {
                pin: Some("246810".to_string()),
                network: EndpointNetworkConfig {
                    relay: RelayPreference::Disabled,
                    force_relay: false,
                    bind_ip: None,
                    online_timeout: Duration::from_secs(3),
                },
                resume: true,
                connect_timeout: Duration::from_secs(10),
                wait_direct_timeout: Duration::ZERO,
                pipe_auth_token: None,
                prefer_pipe_relay: false,
                pipe_lanes_override: None,
            },
            |_| {},
        )
        .await
        .expect("resume transfer");

        let big_entry = resumed
            .files
            .iter()
            .find(|f| f.rel_path == "bundle/big.bin")
            .expect("big entry");
        assert_eq!(big_entry.resumed_from_bytes, partial_len as u64);
        assert_eq!(big_entry.sha256, expected_payload_sha);
        assert!(resumed.transferred_bytes < resumed.total_bytes);

        server.shutdown().await.expect("shutdown");
        let _ = std::fs::remove_dir_all(&src_dir);
        let _ = std::fs::remove_dir_all(&out_dir);
        let _ = std::fs::remove_dir_all(&resume_dir);
    }
}
