use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{anyhow, bail, Context, Result};
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, RootCertStore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpSocket, TcpStream};
use tokio_rustls::TlsConnector;

pub const PIPE_ALPN: &[u8] = b"teza-pipe/1";
pub const PIPE_MAGIC: &[u8; 3] = b"TP2";
pub const PIPE_SUBFRAME_BYTES: usize = 256 * 1024;
pub const PIPE_DEFAULT_CHUNK_BYTES: u64 = 2 * 1024 * 1024;
pub const PIPE_MIN_TOTAL_BYTES: u64 = 1024 * 1024;
const MAX_PAYLOAD_BYTES: usize = PIPE_SUBFRAME_BYTES + 128;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PipeRelayEndpoint {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipeFileSpec {
    pub file_id: u32,
    pub size_bytes: u64,
    #[serde(default)]
    pub start_offset: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipeTransferSpec {
    pub session_id_hex: String,
    pub key_hex: String,
    pub chunk_bytes: u64,
    pub lanes: usize,
    pub files: Vec<PipeFileSpec>,
}

#[derive(Debug, Clone, Copy)]
struct WorkChunk {
    file_id: u32,
    offset: u64,
    len: u64,
}

pub fn adaptive_lane_count(total_bytes: u64) -> usize {
    if total_bytes < PIPE_MIN_TOTAL_BYTES {
        0
    } else if total_bytes < 8 * 1024 * 1024 {
        2
    } else {
        4
    }
}

pub fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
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

fn build_header(
    role: u8,
    session_id: &[u8; 16],
    lane_id: u8,
    auth_token: Option<&str>,
) -> [u8; 53] {
    let mut hdr = [0u8; 53];
    hdr[..3].copy_from_slice(PIPE_MAGIC);
    hdr[3] = role;
    hdr[4..20].copy_from_slice(session_id);
    hdr[20] = lane_id;
    let secret = auth_token
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::as_bytes)
        .unwrap_or(&[]);
    if !secret.is_empty() {
        let mac = hmac_sha256(secret, &hdr[..21]);
        hdr[21..53].copy_from_slice(&mac);
    }
    hdr
}

fn make_nonce(lane_id: u8, seq: u64) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[0] = lane_id;
    n[4..12].copy_from_slice(&seq.to_be_bytes());
    n
}

fn make_aad(session_id: &[u8; 16], lane_id: u8, file_id: u32, offset: u64) -> [u8; 29] {
    let mut aad = [0u8; 29];
    aad[..16].copy_from_slice(session_id);
    aad[16] = lane_id;
    aad[17..21].copy_from_slice(&file_id.to_be_bytes());
    aad[21..29].copy_from_slice(&offset.to_be_bytes());
    aad
}

fn build_tls_connector() -> Arc<TlsConnector> {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let mut cfg = ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .expect("tls versions")
    .with_root_certificates(roots)
    .with_no_client_auth();
    cfg.alpn_protocols = vec![PIPE_ALPN.to_vec()];
    Arc::new(TlsConnector::from(Arc::new(cfg)))
}

struct PipeLaneConnectParams<'a> {
    endpoint: &'a PipeRelayEndpoint,
    bind_ip: Option<IpAddr>,
    role: u8,
    session_id: &'a [u8; 16],
    lane_id: u8,
    auth_token: Option<&'a str>,
}

async fn connect_pipe_lane(
    connector: &TlsConnector,
    params: PipeLaneConnectParams<'_>,
) -> Result<tokio_rustls::client::TlsStream<TcpStream>> {
    let host = params.endpoint.host.as_str();
    let port = params.endpoint.port;
    let addr = (host, port)
        .to_socket_addrs()?
        .find(|a| match params.bind_ip {
            Some(IpAddr::V4(_)) => a.is_ipv4(),
            Some(IpAddr::V6(_)) => a.is_ipv6(),
            None => true,
        })
        .ok_or_else(|| anyhow!("Failed to resolve pipe relay {host}:{port}"))?;

    let stream = match params.bind_ip {
        Some(ip) => {
            let sock = match ip {
                IpAddr::V4(_) => TcpSocket::new_v4()?,
                IpAddr::V6(_) => TcpSocket::new_v6()?,
            };
            sock.bind(SocketAddr::new(ip, 0))?;
            tokio::time::timeout(Duration::from_secs(10), sock.connect(addr))
                .await
                .context("Timed out connecting to pipe relay")??
        }
        None => tokio::time::timeout(Duration::from_secs(10), TcpStream::connect(addr))
            .await
            .context("Timed out connecting to pipe relay")??,
    };
    let _ = stream.set_nodelay(true);
    let server_name = ServerName::try_from(host.to_string())
        .map_err(|_| anyhow!("Invalid DNS name for pipe relay: {host}"))?;
    let mut tls = tokio::time::timeout(Duration::from_secs(10), connector.connect(server_name, stream))
        .await
        .context("Timed out during TLS handshake with pipe relay")?
        .with_context(|| format!("TLS handshake failed with {host}:{port}"))?;

    let hdr = build_header(params.role, params.session_id, params.lane_id, params.auth_token);
    tls.write_all(&hdr).await?;
    tls.flush().await?;

    let mut status = [0u8; 2];
    tokio::time::timeout(Duration::from_secs(30), tls.read_exact(&mut status))
        .await
        .context("Timed out waiting for pipe peer pairing")??;
    match &status {
        b"OK" => Ok(tls),
        b"AU" => bail!("PIPE_UNAUTHORIZED"),
        b"QT" => bail!("PIPE_QUOTA_EXCEEDED"),
        b"RL" => bail!("PIPE_RATE_LIMITED"),
        b"TO" => bail!("PIPE_PAIR_TIMEOUT"),
        other => bail!("PIPE_REJECTED:{}", String::from_utf8_lossy(other)),
    }
}

fn build_work_chunks(files: &[PipeFileSpec], chunk_bytes: u64) -> Vec<WorkChunk> {
    let step = chunk_bytes.clamp(256 * 1024, 16 * 1024 * 1024);
    let mut out = Vec::new();
    for f in files {
        let mut offset = f.start_offset.min(f.size_bytes);
        if offset >= f.size_bytes {
            continue;
        }
        while offset < f.size_bytes {
            let len = step.min(f.size_bytes - offset);
            out.push(WorkChunk {
                file_id: f.file_id,
                offset,
                len,
            });
            offset += len;
        }
    }
    out
}

pub async fn send_files_over_pipe(
    spec: PipeTransferSpec,
    endpoint: PipeRelayEndpoint,
    auth_token: Option<String>,
    file_paths: HashMap<u32, PathBuf>,
    bind_ip: Option<IpAddr>,
    bytes_sent_counter: Option<Arc<AtomicU64>>,
) -> Result<u64> {
    let session_id: [u8; 16] = hex::decode(&spec.session_id_hex)?
        .try_into()
        .map_err(|_| anyhow!("Invalid pipe session id length"))?;
    let key: [u8; 32] = hex::decode(&spec.key_hex)?
        .try_into()
        .map_err(|_| anyhow!("Invalid pipe encryption key length"))?;

    let chunks = Arc::new(build_work_chunks(&spec.files, spec.chunk_bytes));
    if chunks.is_empty() {
        return Ok(0);
    }
    let lane_count = spec.lanes.clamp(1, 8).min(chunks.len());
    let next_idx = Arc::new(AtomicUsize::new(0));
    let paths_arc = Arc::new(file_paths);
    let auth_arc = Arc::new(auth_token);
    let connector = build_tls_connector();
    let total_sent = Arc::new(AtomicU64::new(0));

    let mut handles = Vec::with_capacity(lane_count);
    for idx in 0..lane_count {
        let lane_id = idx as u8;
        let ep_c = endpoint.clone();
        let conn = Arc::clone(&connector);
        let chunks_c = Arc::clone(&chunks);
        let next_c = Arc::clone(&next_idx);
        let paths_c = Arc::clone(&paths_arc);
        let auth_c = Arc::clone(&auth_arc);
        let total_c = Arc::clone(&total_sent);
        let ext_c = bytes_sent_counter.clone();

        handles.push(tokio::spawn(async move {
            let mut tls = connect_pipe_lane(
                &conn,
                PipeLaneConnectParams {
                    endpoint: &ep_c,
                    bind_ip,
                    role: b'S',
                    session_id: &session_id,
                    lane_id,
                    auth_token: auth_c.as_deref(),
                },
            )
            .await?;

            let cipher = Aes256Gcm::new_from_slice(&key).expect("key32");
            let mut open_files: HashMap<u32, std::fs::File> = HashMap::new();
            let mut buf = vec![0u8; PIPE_SUBFRAME_BYTES];
            let mut seq = 0u64;

            loop {
                let ci = next_c.fetch_add(1, Ordering::Relaxed);
                if ci >= chunks_c.len() {
                    break;
                }
                let chunk = chunks_c[ci];
                let file = match open_files.entry(chunk.file_id) {
                    std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
                    std::collections::hash_map::Entry::Vacant(e) => {
                        let p = paths_c
                            .get(&chunk.file_id)
                            .ok_or_else(|| anyhow!("Missing source path for file_id {}", chunk.file_id))?;
                        let f = std::fs::File::open(p)
                            .with_context(|| format!("Failed to open {}", p.display()))?;
                        e.insert(f)
                    }
                };
                file.seek(SeekFrom::Start(chunk.offset))?;
                let mut offset = chunk.offset;
                let end = chunk.offset + chunk.len;
                while offset < end {
                    let to_read = ((end - offset) as usize).min(buf.len());
                    let n = file.read(&mut buf[..to_read])?;
                    if n == 0 {
                        bail!("Source file shrank while streaming over pipe");
                    }
                    let nonce_bytes = make_nonce(lane_id, seq);
                    let aad = make_aad(&session_id, lane_id, chunk.file_id, offset);
                    let ct = cipher
                        .encrypt(
                            Nonce::from_slice(&nonce_bytes),
                            Payload {
                                msg: &buf[..n],
                                aad: &aad,
                            },
                        )
                        .map_err(|_| anyhow!("AES-256-GCM encrypt failure"))?;
                    let payload_len = (4 + 8 + nonce_bytes.len() + ct.len()) as u32;
                    let mut frame = Vec::with_capacity(4 + payload_len as usize);
                    frame.extend_from_slice(&payload_len.to_be_bytes());
                    frame.extend_from_slice(&chunk.file_id.to_be_bytes());
                    frame.extend_from_slice(&offset.to_be_bytes());
                    frame.extend_from_slice(&nonce_bytes);
                    frame.extend_from_slice(&ct);
                    tls.write_all(&frame).await?;
                    offset += n as u64;
                    total_c.fetch_add(n as u64, Ordering::AcqRel);
                    if let Some(ref c) = ext_c {
                        c.fetch_add(n as u64, Ordering::AcqRel);
                    }
                    seq += 1;
                }
            }
            tls.write_all(&0u32.to_be_bytes()).await?;
            tls.flush().await?;
            let _ = tls.shutdown().await;
            Ok::<(), anyhow::Error>(())
        }));
    }

    let mut first_err = None;
    for h in handles {
        match h.await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                if first_err.is_none() {
                    first_err = Some(e);
                }
            }
            Err(e) => {
                if first_err.is_none() {
                    first_err = Some(anyhow!("Pipe sender task join error: {e}"));
                }
            }
        }
    }
    if let Some(err) = first_err {
        return Err(err);
    }
    Ok(total_sent.load(Ordering::Acquire))
}

pub async fn recv_files_over_pipe<F>(
    spec: PipeTransferSpec,
    endpoint: PipeRelayEndpoint,
    auth_token: Option<String>,
    part_paths: HashMap<u32, PathBuf>,
    bind_ip: Option<IpAddr>,
    mut on_bytes: F,
) -> Result<u64>
where
    F: FnMut(u64, u64) + Send,
{
    let session_id: [u8; 16] = hex::decode(&spec.session_id_hex)?
        .try_into()
        .map_err(|_| anyhow!("Invalid pipe session id length"))?;
    let key: [u8; 32] = hex::decode(&spec.key_hex)?
        .try_into()
        .map_err(|_| anyhow!("Invalid pipe encryption key length"))?;

    let mut sizes_map: HashMap<u32, u64> = HashMap::new();
    let mut expected_total = 0u64;
    let mut created_parts: Vec<PathBuf> = Vec::with_capacity(spec.files.len());
    let mut preexisting_offsets: Vec<(PathBuf, u64)> = Vec::new();
    for f in &spec.files {
        let start = f.start_offset.min(f.size_bytes);
        sizes_map.insert(f.file_id, f.size_bytes);
        expected_total = expected_total.saturating_add(f.size_bytes.saturating_sub(start));
        let p = part_paths
            .get(&f.file_id)
            .ok_or_else(|| anyhow!("Missing output part path for file_id {}", f.file_id))?;
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent)?;
        }
        if start == 0 {
            let pre = std::fs::File::create(p)?;
            pre.set_len(f.size_bytes)?;
            created_parts.push(p.clone());
        } else {
            let pre = std::fs::OpenOptions::new().read(true).write(true).open(p)?;
            let cur_len = pre.metadata()?.len();
            if cur_len < start {
                bail!("Existing partial file shorter than start_offset {start} ({cur_len})");
            }
            pre.set_len(f.size_bytes)?;
            preexisting_offsets.push((p.clone(), start));
        }
    }
    if expected_total == 0 {
        return Ok(0);
    }

    let chunks_count = build_work_chunks(&spec.files, spec.chunk_bytes).len();
    let lane_count = spec.lanes.clamp(1, 8).min(chunks_count.max(1));
    let parts_arc = Arc::new(part_paths);
    let sizes_arc = Arc::new(sizes_map);
    let auth_arc = Arc::new(auth_token);
    let bytes_done = Arc::new(AtomicU64::new(0));
    let done_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let connector = build_tls_connector();
    let started = Instant::now();

    let mut handles = Vec::with_capacity(lane_count);
    for idx in 0..lane_count {
        let lane_id = idx as u8;
        let ep_c = endpoint.clone();
        let conn = Arc::clone(&connector);
        let parts_c = Arc::clone(&parts_arc);
        let sizes_c = Arc::clone(&sizes_arc);
        let auth_c = Arc::clone(&auth_arc);
        let done_c = Arc::clone(&bytes_done);

        handles.push(tokio::spawn(async move {
            let mut tls = connect_pipe_lane(
                &conn,
                PipeLaneConnectParams {
                    endpoint: &ep_c,
                    bind_ip,
                    role: b'R',
                    session_id: &session_id,
                    lane_id,
                    auth_token: auth_c.as_deref(),
                },
            )
            .await?;

            let cipher = Aes256Gcm::new_from_slice(&key).expect("key32");
            let mut open_files: HashMap<u32, std::fs::File> = HashMap::new();
            let mut frame_buf = Vec::new();

            loop {
                let mut len_b = [0u8; 4];
                tls.read_exact(&mut len_b).await?;
                let payload_len = u32::from_be_bytes(len_b) as usize;
                if payload_len == 0 {
                    break;
                }
                if !(40..=MAX_PAYLOAD_BYTES).contains(&payload_len) {
                    bail!("Invalid encrypted pipe frame length: {payload_len}");
                }
                frame_buf.resize(payload_len, 0);
                tls.read_exact(&mut frame_buf).await?;
                let file_id = u32::from_be_bytes(frame_buf[..4].try_into().expect("fid4"));
                let offset = u64::from_be_bytes(frame_buf[4..12].try_into().expect("off8"));
                let nonce_slice = &frame_buf[12..24];
                let ct_slice = &frame_buf[24..];
                let file_size = *sizes_c
                    .get(&file_id)
                    .ok_or_else(|| anyhow!("Unexpected file_id {file_id} on pipe"))?;
                let aad = make_aad(&session_id, lane_id, file_id, offset);
                let pt = cipher
                    .decrypt(
                        Nonce::from_slice(nonce_slice),
                        Payload {
                            msg: ct_slice,
                            aad: &aad,
                        },
                    )
                    .map_err(|_| anyhow!("AES-256-GCM decrypt failed on lane {lane_id}"))?;
                if offset.saturating_add(pt.len() as u64) > file_size {
                    bail!("Pipe frame exceeds declared size for file_id {file_id}");
                }
                let file = match open_files.entry(file_id) {
                    std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
                    std::collections::hash_map::Entry::Vacant(e) => {
                        let p = parts_c
                            .get(&file_id)
                            .ok_or_else(|| anyhow!("Missing part path for file_id {file_id}"))?;
                        let f = std::fs::OpenOptions::new().write(true).open(p)?;
                        e.insert(f)
                    }
                };
                file.seek(SeekFrom::Start(offset))?;
                file.write_all(&pt)?;
                done_c.fetch_add(pt.len() as u64, Ordering::AcqRel);
            }
            for f in open_files.values_mut() {
                f.flush()?;
            }
            Ok::<(), anyhow::Error>(())
        }));
    }

    let mut tick = tokio::time::interval(Duration::from_millis(120));
    tick.tick().await;
    let mut first_err = None;
    let mut remaining_handles = handles;
    while !remaining_handles.is_empty() {
        let mut current = remaining_handles.remove(0);
        let res = loop {
            tokio::select! {
                _ = tick.tick() => {
                    let done = bytes_done.load(Ordering::Acquire);
                    let elapsed = started.elapsed().as_secs_f64().max(0.001);
                    on_bytes(done, (done as f64 / elapsed) as u64);
                }
                r = &mut current => break r,
            }
        };
        match res {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                if first_err.is_none() {
                    first_err = Some(e);
                }
                for h in remaining_handles.drain(..) {
                    h.abort();
                }
                break;
            }
            Err(e) => {
                if first_err.is_none() {
                    first_err = Some(anyhow!("Pipe receiver task join error: {e}"));
                }
                for h in remaining_handles.drain(..) {
                    h.abort();
                }
                break;
            }
        }
    }
    done_flag.store(true, Ordering::Release);
    if let Some(err) = first_err {
        for p in &created_parts {
            let _ = std::fs::remove_file(p);
        }
        for (p, orig_len) in &preexisting_offsets {
            if let Ok(f) = std::fs::OpenOptions::new().write(true).open(p) {
                let _ = f.set_len(*orig_len);
            }
        }
        return Err(err);
    }
    let final_done = bytes_done.load(Ordering::Acquire);
    let elapsed = started.elapsed().as_secs_f64().max(0.001);
    on_bytes(final_done, (final_done as f64 / elapsed) as u64);
    if final_done != expected_total {
        for p in &created_parts {
            let _ = std::fs::remove_file(p);
        }
        for (p, orig_len) in &preexisting_offsets {
            if let Ok(f) = std::fs::OpenOptions::new().write(true).open(p) {
                let _ = f.set_len(*orig_len);
            }
        }
        bail!("Pipe transfer incomplete: expected {expected_total} bytes, got {final_done}");
    }
    Ok(final_done)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_work_chunks_respects_start_offset() {
        let files = vec![
            PipeFileSpec {
                file_id: 1,
                size_bytes: 10 * 1024 * 1024,
                start_offset: 3 * 1024 * 1024,
            },
            PipeFileSpec {
                file_id: 2,
                size_bytes: 1024,
                start_offset: 1024,
            },
        ];
        let chunks = build_work_chunks(&files, 2 * 1024 * 1024);
        assert_eq!(chunks.len(), 4);
        assert_eq!(chunks[0].file_id, 1);
        assert_eq!(chunks[0].offset, 3 * 1024 * 1024);
        assert_eq!(chunks[0].len, 2 * 1024 * 1024);
        assert_eq!(chunks[3].offset, 9 * 1024 * 1024);
        assert_eq!(chunks[3].len, 1024 * 1024);
        let covered: u64 = chunks.iter().map(|c| c.len).sum();
        assert_eq!(covered, 7 * 1024 * 1024);
    }
}
