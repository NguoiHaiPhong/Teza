use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, bail, Context, Result};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::ServerConfig;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, Notify};
use tokio_rustls::TlsAcceptor;

const PIPE_ALPN: &[u8] = b"teza-pipe/1";
const PIPE_MAGIC: &[u8; 3] = b"TP2";
const PIPE_HEADER_LEN: usize = 53;
const PUMP_CHUNK_BYTES: usize = 256 * 1024;
const CLIENT_HELLO_PEEK_MAX: usize = 4096;

#[derive(Debug, Clone, Deserialize)]
struct RelayFileConfig {
    #[serde(default = "default_listen_addr")]
    listen_addr: String,
    #[serde(default = "default_upstream_iroh_addr")]
    upstream_iroh_addr: String,
    #[serde(default = "default_status_bind_addr")]
    status_bind_addr: String,
    #[serde(default = "default_cert_dir")]
    cert_dir: String,
    #[serde(default = "default_quota_file")]
    quota_file: String,
    #[serde(default)]
    auth_token: Option<String>,
    #[serde(default = "default_soft_quota")]
    soft_quota_bytes: u64,
    #[serde(default = "default_hard_quota")]
    hard_quota_bytes: u64,
    #[serde(default = "default_max_active_pairs")]
    max_active_pairs: usize,
    #[serde(default = "default_max_pending_lanes")]
    max_pending_lanes: usize,
    #[serde(default = "default_max_passthrough_conns")]
    max_passthrough_conns: usize,
    #[serde(default = "default_max_active_conns_per_ip")]
    max_active_conns_per_ip: usize,
    #[serde(default = "default_max_pending_lanes_per_ip")]
    max_pending_lanes_per_ip: usize,
    #[serde(default = "default_max_handshakes_per_ip_per_min")]
    max_handshakes_per_ip_per_min: u32,
    #[serde(default = "default_header_timeout_secs")]
    header_timeout_secs: u64,
    #[serde(default = "default_pair_timeout_secs")]
    pair_timeout_secs: u64,
    #[serde(default = "default_idle_timeout_secs")]
    idle_timeout_secs: u64,
}

fn default_listen_addr() -> String {
    "[::]:443".to_string()
}
fn default_upstream_iroh_addr() -> String {
    "127.0.0.1:4443".to_string()
}
fn default_status_bind_addr() -> String {
    "127.0.0.1:9091".to_string()
}
fn default_cert_dir() -> String {
    "/var/lib/iroh-relay".to_string()
}
fn default_quota_file() -> String {
    "/var/lib/teza-pipe/quota.json".to_string()
}
fn default_soft_quota() -> u64 {
    8_000_000_000_000
}
fn default_hard_quota() -> u64 {
    9_000_000_000_000
}
fn default_max_active_pairs() -> usize {
    256
}
fn default_max_pending_lanes() -> usize {
    512
}
fn default_max_passthrough_conns() -> usize {
    1024
}
fn default_max_active_conns_per_ip() -> usize {
    32
}
fn default_max_pending_lanes_per_ip() -> usize {
    24
}
fn default_max_handshakes_per_ip_per_min() -> u32 {
    180
}
fn default_header_timeout_secs() -> u64 {
    10
}
fn default_pair_timeout_secs() -> u64 {
    45
}
fn default_idle_timeout_secs() -> u64 {
    60
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct QuotaSnapshot {
    month: String,
    bytes_used: u64,
}

struct QuotaTracker {
    month: RwLock<String>,
    bytes_used: AtomicU64,
    soft_limit: u64,
    hard_limit: u64,
    soft_warned: AtomicBool,
    quota_path: PathBuf,
}

impl QuotaTracker {
    fn load(cfg: &RelayFileConfig) -> Self {
        let cur_month = current_utc_month();
        let quota_path = PathBuf::from(&cfg.quota_file);
        let mut bytes_used = 0u64;
        if let Ok(raw) = std::fs::read_to_string(&quota_path) {
            if let Ok(snap) = serde_json::from_str::<QuotaSnapshot>(&raw) {
                if snap.month == cur_month {
                    bytes_used = snap.bytes_used;
                }
            }
        }
        Self {
            month: RwLock::new(cur_month),
            bytes_used: AtomicU64::new(bytes_used),
            soft_limit: cfg.soft_quota_bytes,
            hard_limit: cfg.hard_quota_bytes,
            soft_warned: AtomicBool::new(bytes_used >= cfg.soft_quota_bytes),
            quota_path,
        }
    }

    fn rollover_if_needed(&self) {
        let now_month = current_utc_month();
        let needs_roll = self.month.read().map(|m| *m != now_month).unwrap_or(false);
        if needs_roll {
            if let Ok(mut m) = self.month.write() {
                if *m != now_month {
                    *m = now_month;
                    self.bytes_used.store(0, Ordering::Release);
                    self.soft_warned.store(false, Ordering::Release);
                }
            }
        }
    }

    fn is_hard_exceeded(&self) -> bool {
        self.rollover_if_needed();
        self.hard_limit > 0 && self.bytes_used.load(Ordering::Acquire) >= self.hard_limit
    }

    fn add_bytes(&self, delta: u64) {
        self.rollover_if_needed();
        let total = self.bytes_used.fetch_add(delta, Ordering::AcqRel) + delta;
        if self.soft_limit > 0
            && total >= self.soft_limit
            && !self.soft_warned.swap(true, Ordering::AcqRel)
        {
            eprintln!(
                "WARN quota soft limit reached: {} / {} bytes",
                total, self.soft_limit
            );
        }
    }

    fn snapshot(&self) -> QuotaSnapshot {
        self.rollover_if_needed();
        QuotaSnapshot {
            month: self.month.read().map(|m| m.clone()).unwrap_or_default(),
            bytes_used: self.bytes_used.load(Ordering::Acquire),
        }
    }

    async fn persist(&self) -> Result<()> {
        let snap = self.snapshot();
        if let Some(parent) = self.quota_path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let tmp = self.quota_path.with_extension("json.tmp");
        let data = serde_json::to_vec_pretty(&snap)?;
        tokio::fs::write(&tmp, data).await?;
        tokio::fs::rename(&tmp, &self.quota_path).await?;
        Ok(())
    }
}

struct IpWindow {
    window_start: Instant,
    handshakes: u32,
}

struct RateLimiter {
    per_ip_windows: Mutex<HashMap<IpAddr, IpWindow>>,
    per_ip_active: Mutex<HashMap<IpAddr, usize>>,
    per_ip_pending: Mutex<HashMap<IpAddr, usize>>,
    max_handshakes_per_min: u32,
    max_active_per_ip: usize,
    max_pending_per_ip: usize,
}

impl RateLimiter {
    fn new(cfg: &RelayFileConfig) -> Self {
        Self {
            per_ip_windows: Mutex::new(HashMap::new()),
            per_ip_active: Mutex::new(HashMap::new()),
            per_ip_pending: Mutex::new(HashMap::new()),
            max_handshakes_per_min: cfg.max_handshakes_per_ip_per_min,
            max_active_per_ip: cfg.max_active_conns_per_ip,
            max_pending_per_ip: cfg.max_pending_lanes_per_ip,
        }
    }

    async fn allow_handshake(&self, ip: IpAddr) -> bool {
        let mut map = self.per_ip_windows.lock().await;
        let now = Instant::now();
        if map.len() > 8192 {
            map.retain(|_, w| now.duration_since(w.window_start) < Duration::from_secs(120));
        }
        let entry = map.entry(ip).or_insert(IpWindow {
            window_start: now,
            handshakes: 0,
        });
        if now.duration_since(entry.window_start) >= Duration::from_secs(60) {
            entry.window_start = now;
            entry.handshakes = 0;
        }
        if entry.handshakes >= self.max_handshakes_per_min {
            return false;
        }
        entry.handshakes += 1;
        true
    }

    async fn try_acquire_active(&self, ip: IpAddr) -> bool {
        let mut map = self.per_ip_active.lock().await;
        let count = map.entry(ip).or_insert(0);
        if *count >= self.max_active_per_ip {
            return false;
        }
        *count += 1;
        true
    }

    async fn release_active(&self, ip: IpAddr) {
        let mut map = self.per_ip_active.lock().await;
        if let Some(count) = map.get_mut(&ip) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                map.remove(&ip);
            }
        }
    }

    async fn try_acquire_pending(&self, ip: IpAddr) -> bool {
        let mut map = self.per_ip_pending.lock().await;
        let count = map.entry(ip).or_insert(0);
        if *count >= self.max_pending_per_ip {
            return false;
        }
        *count += 1;
        true
    }

    async fn release_pending(&self, ip: IpAddr) {
        let mut map = self.per_ip_pending.lock().await;
        if let Some(count) = map.get_mut(&ip) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                map.remove(&ip);
            }
        }
    }
}

type PipeStream = tokio_rustls::server::TlsStream<TcpStream>;
type LaneKey = ([u8; 16], u8);

enum PendingEntry {
    Waiting {
        role: u8,
        stream: Option<PipeStream>,
        notify: Arc<Notify>,
    },
}

struct RelayState {
    cfg: RelayFileConfig,
    auth_token_bytes: Option<Vec<u8>>,
    quota: QuotaTracker,
    limiter: RateLimiter,
    pending: Mutex<HashMap<LaneKey, PendingEntry>>,
    acceptor: RwLock<Option<(Arc<TlsAcceptor>, PathBuf, SystemTime)>>,
    active_pairs: AtomicUsize,
    pending_lanes: AtomicUsize,
    passthrough_conns: AtomicUsize,
    rejected_auth: AtomicU64,
    rejected_rate: AtomicU64,
    rejected_quota: AtomicU64,
    total_pairs_completed: AtomicU64,
    started_at: Instant,
}

impl RelayState {
    fn verify_auth(&self, header: &[u8; PIPE_HEADER_LEN]) -> bool {
        let Some(secret) = self.auth_token_bytes.as_deref() else {
            return true;
        };
        let expected = hmac_sha256(secret, &header[..21]);
        constant_time_eq(&expected, &header[21..53])
    }

    fn current_acceptor(&self) -> Option<Arc<TlsAcceptor>> {
        self.acceptor
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(|(a, _, _)| Arc::clone(a)))
    }

    fn try_reload_cert(&self) -> Result<()> {
        let Some((path, mtime)) = find_latest_cert_file(Path::new(&self.cfg.cert_dir)) else {
            return Ok(());
        };
        let already_loaded = self
            .acceptor
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(|(_, p, t)| *p == path && *t == mtime))
            .unwrap_or(false);
        if already_loaded {
            return Ok(());
        }
        let acceptor = load_tls_acceptor(&path)?;
        if let Ok(mut g) = self.acceptor.write() {
            *g = Some((Arc::new(acceptor), path.clone(), mtime));
        }
        eprintln!("INFO loaded TLS cert from {}", path.display());
        Ok(())
    }
}

fn find_latest_cert_file(dir: &Path) -> Option<(PathBuf, SystemTime)> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<(PathBuf, SystemTime)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("cached_cert_") {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) if m.is_file() && m.len() > 256 => m,
            _ => continue,
        };
        let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
        if best.as_ref().is_none_or(|(_, t)| mtime > *t) {
            best = Some((entry.path(), mtime));
        }
    }
    best
}

fn parse_pem_blocks(pem: &str) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    let mut cur_label: Option<String> = None;
    let mut cur_b64 = String::new();
    for line in pem.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("-----BEGIN ") {
            if let Some(label) = rest.strip_suffix("-----") {
                cur_label = Some(label.to_string());
                cur_b64.clear();
            }
        } else if let Some(rest) = trimmed.strip_prefix("-----END ") {
            if let Some(label) = rest.strip_suffix("-----") {
                if cur_label.as_deref() == Some(label) {
                    if let Ok(der) = STANDARD.decode(cur_b64.as_bytes()) {
                        out.push((label.to_string(), der));
                    }
                }
            }
            cur_label = None;
            cur_b64.clear();
        } else if cur_label.is_some() {
            cur_b64.push_str(trimmed);
        }
    }
    out
}

fn load_tls_acceptor(path: &Path) -> Result<TlsAcceptor> {
    let pem = std::fs::read_to_string(path)
        .with_context(|| format!("Failed to read cert file {}", path.display()))?;
    let blocks = parse_pem_blocks(&pem);
    let certs: Vec<CertificateDer<'static>> = blocks
        .iter()
        .filter(|(label, _)| label == "CERTIFICATE")
        .map(|(_, der)| CertificateDer::from(der.clone()))
        .collect();
    if certs.is_empty() {
        bail!("No CERTIFICATE blocks found in {}", path.display());
    }
    let key = blocks
        .iter()
        .find_map(|(label, der)| match label.as_str() {
            "PRIVATE KEY" => PrivateKeyDer::try_from(der.clone()).ok(),
            "EC PRIVATE KEY" => Some(PrivateKeyDer::Sec1(der.clone().into())),
            "RSA PRIVATE KEY" => Some(PrivateKeyDer::Pkcs1(der.clone().into())),
            _ => None,
        })
        .ok_or_else(|| anyhow!("No private key block found in {}", path.display()))?;

    let mut config = ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .context("Failed to configure TLS protocol versions")?
    .with_no_client_auth()
    .with_single_cert(certs, key)
    .context("Failed to build rustls ServerConfig")?;
    config.alpn_protocols = vec![PIPE_ALPN.to_vec()];
    Ok(TlsAcceptor::from(Arc::new(config)))
}

fn client_hello_has_alpn(buf: &[u8], target: &[u8]) -> bool {
    if buf.len() < 9 || buf[0] != 0x16 {
        return false;
    }
    let rec_len = u16::from_be_bytes([buf[3], buf[4]]) as usize;
    let end = (5 + rec_len).min(buf.len());
    let hs = &buf[5..end];
    if hs.len() < 38 || hs[0] != 0x01 {
        return false;
    }
    let mut pos = 4 + 2 + 32;
    if pos >= hs.len() {
        return false;
    }
    let sid_len = hs[pos] as usize;
    pos += 1 + sid_len;
    if pos + 2 > hs.len() {
        return false;
    }
    let cs_len = u16::from_be_bytes([hs[pos], hs[pos + 1]]) as usize;
    pos += 2 + cs_len;
    if pos >= hs.len() {
        return false;
    }
    let comp_len = hs[pos] as usize;
    pos += 1 + comp_len;
    if pos + 2 > hs.len() {
        return false;
    }
    let ext_total = u16::from_be_bytes([hs[pos], hs[pos + 1]]) as usize;
    pos += 2;
    let ext_end = (pos + ext_total).min(hs.len());
    while pos + 4 <= ext_end {
        let ext_type = u16::from_be_bytes([hs[pos], hs[pos + 1]]);
        let ext_len = u16::from_be_bytes([hs[pos + 2], hs[pos + 3]]) as usize;
        pos += 4;
        if pos + ext_len > ext_end {
            break;
        }
        if ext_type == 0x0010 && ext_len >= 2 {
            let list_len = u16::from_be_bytes([hs[pos], hs[pos + 1]]) as usize;
            let mut ap = pos + 2;
            let ap_end = (ap + list_len).min(pos + ext_len);
            while ap < ap_end {
                let plen = hs[ap] as usize;
                ap += 1;
                if ap + plen > ap_end {
                    break;
                }
                if &hs[ap..ap + plen] == target {
                    return true;
                }
                ap += plen;
            }
        }
        pos += ext_len;
    }
    false
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k_pad = [0u8; 64];
    if key.len() > 64 {
        let hashed = Sha256::digest(key);
        k_pad[..32].copy_from_slice(&hashed);
    } else {
        k_pad[..key.len()].copy_from_slice(key);
    }
    let mut inner = [0x36u8; 64];
    let mut outer = [0x5cu8; 64];
    for i in 0..64 {
        inner[i] ^= k_pad[i];
        outer[i] ^= k_pad[i];
    }
    let mut ih = Sha256::new();
    ih.update(inner);
    ih.update(msg);
    let inner_digest = ih.finalize();

    let mut oh = Sha256::new();
    oh.update(outer);
    oh.update(inner_digest);
    let outer_digest = oh.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&outer_digest);
    out
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let max_len = a.len().max(b.len());
    let mut diff = (a.len() ^ b.len()) as u8;
    for i in 0..max_len {
        diff |= a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0);
    }
    diff == 0
}

fn current_utc_month() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let mut y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    format!("{y:04}-{m:02}")
}

fn normalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(ip),
        other => other,
    }
}

struct CounterGuard<'a>(&'a AtomicUsize);
impl Drop for CounterGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

async fn handle_passthrough(
    mut client: TcpStream,
    upstream_addr: &str,
    state: Arc<RelayState>,
) -> Result<()> {
    let prev = state.passthrough_conns.fetch_add(1, Ordering::AcqRel);
    if prev >= state.cfg.max_passthrough_conns {
        state.passthrough_conns.fetch_sub(1, Ordering::AcqRel);
        state.rejected_rate.fetch_add(1, Ordering::AcqRel);
        return Ok(());
    }
    let _guard = CounterGuard(&state.passthrough_conns);
    let mut upstream = tokio::time::timeout(
        Duration::from_secs(10),
        TcpStream::connect(upstream_addr),
    )
    .await
    .context("Upstream iroh-relay connect timeout")??;
    let _ = upstream.set_nodelay(true);
    let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
    Ok(())
}

async fn pump_pipe(
    mut sender: PipeStream,
    mut receiver: PipeStream,
    state: Arc<RelayState>,
) -> Result<()> {
    let _pair_guard = CounterGuard(&state.active_pairs);
    let idle = Duration::from_secs(state.cfg.idle_timeout_secs);
    let mut buf = vec![0u8; PUMP_CHUNK_BYTES];
    loop {
        let n = match tokio::time::timeout(idle, sender.read(&mut buf)).await {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => n,
            Ok(Err(_)) | Err(_) => break,
        };
        match tokio::time::timeout(idle, receiver.write_all(&buf[..n])).await {
            Ok(Ok(())) => {
                state.quota.add_bytes(n as u64);
            }
            Ok(Err(_)) | Err(_) => break,
        }
    }
    let _ = tokio::time::timeout(Duration::from_secs(5), receiver.flush()).await;
    let _ = tokio::time::timeout(Duration::from_secs(5), receiver.shutdown()).await;
    let _ = tokio::time::timeout(Duration::from_secs(5), sender.shutdown()).await;
    state.total_pairs_completed.fetch_add(1, Ordering::AcqRel);
    Ok(())
}

async fn handle_pipe_connection(
    tcp: TcpStream,
    peer_ip: IpAddr,
    acceptor: Arc<TlsAcceptor>,
    state: Arc<RelayState>,
) -> Result<()> {
    if !state.limiter.try_acquire_active(peer_ip).await {
        state.rejected_rate.fetch_add(1, Ordering::AcqRel);
        return Ok(());
    }

    let header_timeout = Duration::from_secs(state.cfg.header_timeout_secs);
    let mut tls = match tokio::time::timeout(header_timeout, acceptor.accept(tcp)).await {
        Ok(Ok(stream)) => stream,
        _ => {
            state.limiter.release_active(peer_ip).await;
            return Ok(());
        }
    };

    let mut hdr = [0u8; PIPE_HEADER_LEN];
    let read_res = tokio::time::timeout(header_timeout, tls.read_exact(&mut hdr)).await;
    if !matches!(read_res, Ok(Ok(_))) {
        let _ = tls.shutdown().await;
        state.limiter.release_active(peer_ip).await;
        return Ok(());
    }

    if &hdr[..3] != PIPE_MAGIC || !matches!(hdr[3], b'S' | b'R') || hdr[20] >= 32 {
        let _ = tls.write_all(b"AU").await;
        let _ = tls.shutdown().await;
        state.rejected_auth.fetch_add(1, Ordering::AcqRel);
        state.limiter.release_active(peer_ip).await;
        return Ok(());
    }

    if !state.verify_auth(&hdr) {
        let _ = tls.write_all(b"AU").await;
        let _ = tls.shutdown().await;
        state.rejected_auth.fetch_add(1, Ordering::AcqRel);
        state.limiter.release_active(peer_ip).await;
        return Ok(());
    }

    if state.quota.is_hard_exceeded() {
        let _ = tls.write_all(b"QT").await;
        let _ = tls.shutdown().await;
        state.rejected_quota.fetch_add(1, Ordering::AcqRel);
        state.limiter.release_active(peer_ip).await;
        return Ok(());
    }

    let role = hdr[3];
    let other_role = if role == b'S' { b'R' } else { b'S' };
    let mut sid = [0u8; 16];
    sid.copy_from_slice(&hdr[4..20]);
    let key: LaneKey = (sid, hdr[20]);

    let matched = {
        let mut pending = state.pending.lock().await;
        match pending.get(&key) {
            Some(PendingEntry::Waiting { role: r, .. }) if *r == other_role => {
                if let Some(PendingEntry::Waiting {
                    role: prev_role,
                    mut stream,
                    notify,
                }) = pending.remove(&key)
                {
                    let peer_stream = stream.take();
                    notify.notify_one();
                    peer_stream.map(|ps| (prev_role, ps))
                } else {
                    None
                }
            }
            _ => None,
        }
    };

    if let Some((prev_role, mut peer_stream)) = matched {
        let cur_pairs = state.active_pairs.fetch_add(1, Ordering::AcqRel);
        if cur_pairs >= state.cfg.max_active_pairs {
            state.active_pairs.fetch_sub(1, Ordering::AcqRel);
            let _ = tls.write_all(b"RL").await;
            let _ = tls.shutdown().await;
            let _ = peer_stream.write_all(b"RL").await;
            let _ = peer_stream.shutdown().await;
            state.rejected_rate.fetch_add(1, Ordering::AcqRel);
            state.limiter.release_active(peer_ip).await;
            return Ok(());
        }

        let ok1 = tls.write_all(b"OK").await;
        let ok2 = peer_stream.write_all(b"OK").await;
        let fl1 = tls.flush().await;
        let fl2 = peer_stream.flush().await;
        if ok1.is_err() || ok2.is_err() || fl1.is_err() || fl2.is_err() {
            state.active_pairs.fetch_sub(1, Ordering::AcqRel);
            let _ = tls.shutdown().await;
            let _ = peer_stream.shutdown().await;
            state.limiter.release_active(peer_ip).await;
            return Ok(());
        }

        if role == b'S' && prev_role == b'R' {
            let _ = pump_pipe(tls, peer_stream, Arc::clone(&state)).await;
        } else {
            let _ = pump_pipe(peer_stream, tls, Arc::clone(&state)).await;
        }
        state.limiter.release_active(peer_ip).await;
        return Ok(());
    }

    if state.pending_lanes.load(Ordering::Acquire) >= state.cfg.max_pending_lanes
        || !state.limiter.try_acquire_pending(peer_ip).await
    {
        let _ = tls.write_all(b"RL").await;
        let _ = tls.shutdown().await;
        state.rejected_rate.fetch_add(1, Ordering::AcqRel);
        state.limiter.release_active(peer_ip).await;
        return Ok(());
    }

    state.pending_lanes.fetch_add(1, Ordering::AcqRel);
    let notify = Arc::new(Notify::new());
    {
        let mut pending = state.pending.lock().await;
        pending.insert(
            key,
            PendingEntry::Waiting {
                role,
                stream: Some(tls),
                notify: Arc::clone(&notify),
            },
        );
    }

    let wait_res = tokio::time::timeout(
        Duration::from_secs(state.cfg.pair_timeout_secs),
        notify.notified(),
    )
    .await;

    state.pending_lanes.fetch_sub(1, Ordering::AcqRel);
    state.limiter.release_pending(peer_ip).await;

    if wait_res.is_err() {
        let mut pending = state.pending.lock().await;
        if let Some(PendingEntry::Waiting { mut stream, .. }) = pending.remove(&key) {
            if let Some(mut s) = stream.take() {
                let _ = s.write_all(b"TO").await;
                let _ = s.shutdown().await;
            }
        }
    }

    state.limiter.release_active(peer_ip).await;
    Ok(())
}

async fn run_status_server(bind_addr: String, state: Arc<RelayState>) -> Result<()> {
    let listener = TcpListener::bind(&bind_addr)
        .await
        .with_context(|| format!("Failed to bind status endpoint {bind_addr}"))?;
    loop {
        let (mut sock, _) = listener.accept().await?;
        let st = Arc::clone(&state);
        tokio::spawn(async move {
            let mut req = [0u8; 512];
            let _ = tokio::time::timeout(Duration::from_secs(2), sock.read(&mut req)).await;
            let quota = st.quota.snapshot();
            let body = serde_json::json!({
                "service": "teza-pipe-relay",
                "uptime_secs": st.started_at.elapsed().as_secs(),
                "month": quota.month,
                "bytes_used": quota.bytes_used,
                "soft_limit_bytes": st.quota.soft_limit,
                "hard_limit_bytes": st.quota.hard_limit,
                "soft_limit_reached": st.quota.soft_limit > 0 && quota.bytes_used >= st.quota.soft_limit,
                "hard_limit_reached": st.quota.hard_limit > 0 && quota.bytes_used >= st.quota.hard_limit,
                "active_pairs": st.active_pairs.load(Ordering::Acquire),
                "pending_lanes": st.pending_lanes.load(Ordering::Acquire),
                "passthrough_conns": st.passthrough_conns.load(Ordering::Acquire),
                "total_pairs_completed": st.total_pairs_completed.load(Ordering::Acquire),
                "rejected_auth": st.rejected_auth.load(Ordering::Acquire),
                "rejected_rate": st.rejected_rate.load(Ordering::Acquire),
                "rejected_quota": st.rejected_quota.load(Ordering::Acquire),
                "auth_enabled": st.auth_token_bytes.is_some(),
            });
            let json = serde_json::to_vec(&body).unwrap_or_default();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                json.len()
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            let _ = sock.write_all(&json).await;
            let _ = sock.shutdown().await;
        });
    }
}

async fn handle_tcp(tcp: TcpStream, raw_peer: SocketAddr, state: Arc<RelayState>) {
    let _ = tcp.set_nodelay(true);
    let peer_ip = normalize_ip(raw_peer.ip());
    if !state.limiter.allow_handshake(peer_ip).await {
        state.rejected_rate.fetch_add(1, Ordering::AcqRel);
        return;
    }

    let mut peek_buf = vec![0u8; CLIENT_HELLO_PEEK_MAX];
    let peek_n = match tokio::time::timeout(
        Duration::from_secs(state.cfg.header_timeout_secs),
        tcp.peek(&mut peek_buf),
    )
    .await
    {
        Ok(Ok(n)) if n > 0 => n,
        _ => return,
    };

    if client_hello_has_alpn(&peek_buf[..peek_n], PIPE_ALPN) {
        if let Some(acceptor) = state.current_acceptor() {
            let _ = handle_pipe_connection(tcp, peer_ip, acceptor, state).await;
        }
        return;
    }

    let upstream = state.cfg.upstream_iroh_addr.clone();
    let _ = handle_passthrough(tcp, &upstream, state).await;
}

fn load_config(path: &Path) -> Result<RelayFileConfig> {
    let raw = std::fs::read_to_string(path)
        .with_context(|| format!("Failed to read config {}", path.display()))?;
    toml::from_str(&raw).context("Invalid relay config TOML")
}

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cfg_path = args
        .windows(2)
        .find(|w| w[0] == "--config" || w[0] == "-c")
        .map(|w| PathBuf::from(&w[1]))
        .unwrap_or_else(|| PathBuf::from("/etc/teza-pipe/relay.toml"));

    let cfg = load_config(&cfg_path)?;
    let auth_token_bytes = cfg
        .auth_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.as_bytes().to_vec());

    let state = Arc::new(RelayState {
        quota: QuotaTracker::load(&cfg),
        limiter: RateLimiter::new(&cfg),
        pending: Mutex::new(HashMap::new()),
        acceptor: RwLock::new(None),
        active_pairs: AtomicUsize::new(0),
        pending_lanes: AtomicUsize::new(0),
        passthrough_conns: AtomicUsize::new(0),
        rejected_auth: AtomicU64::new(0),
        rejected_rate: AtomicU64::new(0),
        rejected_quota: AtomicU64::new(0),
        total_pairs_completed: AtomicU64::new(0),
        started_at: Instant::now(),
        auth_token_bytes,
        cfg: cfg.clone(),
    });

    if let Err(e) = state.try_reload_cert() {
        eprintln!("WARN initial TLS cert load failed: {e}");
    }

    let listener = TcpListener::bind(&cfg.listen_addr)
        .await
        .with_context(|| format!("Failed to bind {}", cfg.listen_addr))?;
    eprintln!(
        "INFO teza-pipe-relay listening on {} (upstream={}, auth={}, hard_quota={} bytes)",
        cfg.listen_addr,
        cfg.upstream_iroh_addr,
        state.auth_token_bytes.is_some(),
        cfg.hard_quota_bytes
    );

    let bg_state = Arc::clone(&state);
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(10));
        let mut cert_ticks = 0u32;
        loop {
            tick.tick().await;
            let _ = bg_state.quota.persist().await;
            cert_ticks = (cert_ticks + 1) % 6;
            if cert_ticks == 0 {
                if let Err(e) = bg_state.try_reload_cert() {
                    eprintln!("WARN cert reload failed: {e}");
                }
            }
        }
    });

    let status_state = Arc::clone(&state);
    let status_addr = cfg.status_bind_addr.clone();
    tokio::spawn(async move {
        if let Err(e) = run_status_server(status_addr, status_state).await {
            eprintln!("WARN status server stopped: {e}");
        }
    });

    loop {
        tokio::select! {
            accepted = listener.accept() => {
                match accepted {
                    Ok((tcp, addr)) => {
                        let st = Arc::clone(&state);
                        tokio::spawn(async move {
                            handle_tcp(tcp, addr, st).await;
                        });
                    }
                    Err(e) => {
                        eprintln!("WARN accept error: {e}");
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                }
            }
            _ = shutdown_signal() => {
                eprintln!("INFO shutting down teza-pipe-relay...");
                let _ = state.quota.persist().await;
                break;
            }
        }
    }
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut term =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                .expect("sigterm handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_sample_client_hello(alpn: &[u8]) -> Vec<u8> {
        let mut ext_data = Vec::new();
        let list_len = 1 + alpn.len();
        ext_data.extend_from_slice(&(list_len as u16).to_be_bytes());
        ext_data.push(alpn.len() as u8);
        ext_data.extend_from_slice(alpn);

        let mut exts = Vec::new();
        exts.extend_from_slice(&0x0010u16.to_be_bytes());
        exts.extend_from_slice(&(ext_data.len() as u16).to_be_bytes());
        exts.extend_from_slice(&ext_data);

        let mut body = Vec::new();
        body.extend_from_slice(&[0x03, 0x03]);
        body.extend_from_slice(&[0u8; 32]);
        body.push(0);
        body.extend_from_slice(&2u16.to_be_bytes());
        body.extend_from_slice(&[0x13, 0x01]);
        body.push(1);
        body.push(0);
        body.extend_from_slice(&(exts.len() as u16).to_be_bytes());
        body.extend_from_slice(&exts);

        let mut hs = Vec::new();
        hs.push(0x01);
        let hs_len = body.len();
        hs.push(((hs_len >> 16) & 0xff) as u8);
        hs.push(((hs_len >> 8) & 0xff) as u8);
        hs.push((hs_len & 0xff) as u8);
        hs.extend_from_slice(&body);

        let mut rec = Vec::new();
        rec.push(0x16);
        rec.extend_from_slice(&[0x03, 0x01]);
        rec.extend_from_slice(&(hs.len() as u16).to_be_bytes());
        rec.extend_from_slice(&hs);
        rec
    }

    #[test]
    fn alpn_peek_matches_teza_pipe_and_rejects_others() {
        let hello_pipe = build_sample_client_hello(PIPE_ALPN);
        assert!(client_hello_has_alpn(&hello_pipe, PIPE_ALPN));
        assert!(!client_hello_has_alpn(&hello_pipe, b"h2"));

        let hello_h2 = build_sample_client_hello(b"h2");
        assert!(!client_hello_has_alpn(&hello_h2, PIPE_ALPN));
        assert!(!client_hello_has_alpn(b"GET / HTTP/1.1\r\n", PIPE_ALPN));
    }

    #[test]
    fn hmac_sha256_rfc4231_vector_and_constant_time() {
        let key = b"Jefe";
        let msg = b"what do ya want for nothing?";
        let mac = hmac_sha256(key, msg);
        assert_eq!(
            hex::encode(mac),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        assert!(constant_time_eq(&mac, &mac));
        let mut flipped = mac;
        flipped[0] ^= 1;
        assert!(!constant_time_eq(&mac, &flipped));
    }

    #[test]
    fn utc_month_format_is_valid() {
        let m = current_utc_month();
        assert_eq!(m.len(), 7);
        assert_eq!(&m[4..5], "-");
    }
}
