use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{anyhow, bail, Context, Result};
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, RootCertStore};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpSocket, TcpStream};
use tokio_rustls::TlsConnector;

const MAGIC: &[u8; 3] = b"TP1";
const SUBFRAME_BYTES: usize = 256 * 1024;
const MAX_PAYLOAD_BYTES: usize = SUBFRAME_BYTES + 128;

fn build_tls_connector() -> Arc<TlsConnector> {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let cfg = ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    Arc::new(TlsConnector::from(Arc::new(cfg)))
}

async fn connect_relay_tls(
    host: &str,
    port: u16,
    bind_ip: Option<IpAddr>,
    connector: &TlsConnector,
) -> Result<tokio_rustls::client::TlsStream<TcpStream>> {
    let addr = (host, port)
        .to_socket_addrs()?
        .find(|a| match bind_ip {
            Some(IpAddr::V4(_)) => a.is_ipv4(),
            Some(IpAddr::V6(_)) => a.is_ipv6(),
            None => true,
        })
        .ok_or_else(|| anyhow!("Failed to resolve {host}:{port}"))?;

    let stream = match bind_ip {
        Some(ip) => {
            let sock = match ip {
                IpAddr::V4(_) => TcpSocket::new_v4()?,
                IpAddr::V6(_) => TcpSocket::new_v6()?,
            };
            sock.bind(SocketAddr::new(ip, 0))?;
            sock.connect(addr).await?
        }
        None => TcpStream::connect(addr).await?,
    };
    let _ = stream.set_nodelay(true);
    let server_name = ServerName::try_from(host.to_string())
        .map_err(|_| anyhow!("Invalid DNS name: {host}"))?;
    connector
        .connect(server_name, stream)
        .await
        .with_context(|| format!("TLS handshake failed with {host}:{port}"))
}

fn make_header(role: u8, session_id: &[u8; 16], lane_id: u8) -> [u8; 21] {
    let mut hdr = [0u8; 21];
    hdr[..3].copy_from_slice(MAGIC);
    hdr[3] = role;
    hdr[4..20].copy_from_slice(session_id);
    hdr[20] = lane_id;
    hdr
}

fn make_nonce(lane_id: u8, seq: u64) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[0] = lane_id;
    n[4..12].copy_from_slice(&seq.to_be_bytes());
    n
}

fn make_aad(session_id: &[u8; 16], lane_id: u8, offset: u64) -> [u8; 25] {
    let mut aad = [0u8; 25];
    aad[..16].copy_from_slice(session_id);
    aad[16] = lane_id;
    aad[17..25].copy_from_slice(&offset.to_be_bytes());
    aad
}

fn sha256_file(path: &Path) -> Result<String> {
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; SUBFRAME_BYTES];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex::encode(h.finalize()))
}

fn parse_flag(args: &[String], flag: &str) -> Option<String> {
    for i in 0..args.len() {
        if args[i] == flag {
            if let Some(v) = args.get(i + 1) {
                return Some(v.clone());
            }
        }
    }
    None
}

async fn cmd_send(args: &[String]) -> Result<()> {
    let path = PathBuf::from(args.first().context("Missing file path")?);
    let host = parse_flag(args, "--host").unwrap_or_else(|| "relay.longvu.xyz".to_string());
    let port: u16 = parse_flag(args, "--port")
        .and_then(|v| v.parse().ok())
        .unwrap_or(443);
    let lanes: usize = parse_flag(args, "--lanes")
        .and_then(|v| v.parse().ok())
        .unwrap_or(4)
        .clamp(1, 32);
    let chunk_bytes: u64 = parse_flag(args, "--chunk-kb")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(2048)
        .clamp(256, 16384)
        * 1024;
    let bind_ip: Option<IpAddr> = parse_flag(args, "--bind-ip").and_then(|s| s.parse().ok());
    let session_hex = parse_flag(args, "--session").context("Missing --session hex16")?;
    let key_hex = parse_flag(args, "--key").context("Missing --key hex32")?;

    let session_id: [u8; 16] = hex::decode(session_hex)?
        .try_into()
        .map_err(|_| anyhow!("Session must be 16 bytes"))?;
    let key: [u8; 32] = hex::decode(key_hex)?
        .try_into()
        .map_err(|_| anyhow!("Key must be 32 bytes"))?;

    let total_bytes = std::fs::metadata(&path)?.len();
    let total_chunks = total_bytes.div_ceil(chunk_bytes);
    let next_chunk = Arc::new(AtomicU64::new(0));
    let connector = build_tls_connector();
    let started = Instant::now();

    let mut handles = Vec::with_capacity(lanes);
    for idx in 0..lanes {
        let lane_id = idx as u8;
        let path_c = path.clone();
        let host_c = host.clone();
        let conn_c = Arc::clone(&connector);
        let next_c = Arc::clone(&next_chunk);
        handles.push(tokio::spawn(async move {
            let mut tls = connect_relay_tls(&host_c, port, bind_ip, &conn_c).await?;
            let hdr = make_header(b'S', &session_id, lane_id);
            tls.write_all(&hdr).await?;
            tls.flush().await?;
            let mut ok = [0u8; 2];
            tokio::time::timeout(Duration::from_secs(30), tls.read_exact(&mut ok))
                .await
                .context("Timed out waiting for receiver peer")??;
            if &ok != b"OK" {
                bail!("Relay rejected sender lane {lane_id}");
            }

            let lane_started = Instant::now();
            let cipher = Aes256Gcm::new_from_slice(&key).expect("key32");
            let mut file = std::fs::File::open(&path_c)?;
            let mut buf = vec![0u8; SUBFRAME_BYTES];
            let mut seq = 0u64;
            let mut sent_bytes = 0u64;
            let mut chunks_sent = 0u64;

            loop {
                let cid = next_c.fetch_add(1, Ordering::Relaxed);
                if cid >= total_chunks {
                    break;
                }
                let chunk_start = cid * chunk_bytes;
                let chunk_end = (chunk_start + chunk_bytes).min(total_bytes);
                file.seek(SeekFrom::Start(chunk_start))?;
                let mut offset = chunk_start;
                while offset < chunk_end {
                    let to_read = ((chunk_end - offset) as usize).min(buf.len());
                    let n = file.read(&mut buf[..to_read])?;
                    if n == 0 {
                        bail!("Unexpected EOF at {offset}");
                    }
                    let nonce_bytes = make_nonce(lane_id, seq);
                    let aad = make_aad(&session_id, lane_id, offset);
                    let ct = cipher
                        .encrypt(
                            Nonce::from_slice(&nonce_bytes),
                            Payload {
                                msg: &buf[..n],
                                aad: &aad,
                            },
                        )
                        .map_err(|_| anyhow!("AES-256-GCM encrypt failed"))?;
                    let payload_len = (8 + nonce_bytes.len() + ct.len()) as u32;
                    let mut frame = Vec::with_capacity(4 + payload_len as usize);
                    frame.extend_from_slice(&payload_len.to_be_bytes());
                    frame.extend_from_slice(&offset.to_be_bytes());
                    frame.extend_from_slice(&nonce_bytes);
                    frame.extend_from_slice(&ct);
                    tls.write_all(&frame).await?;
                    offset += n as u64;
                    sent_bytes += n as u64;
                    seq += 1;
                }
                chunks_sent += 1;
            }
            tls.write_all(&0u32.to_be_bytes()).await?;
            tls.flush().await?;
            let _ = tls.shutdown().await;
            Ok::<(u8, u64, u64, u64), anyhow::Error>((
                lane_id,
                sent_bytes,
                chunks_sent,
                lane_started.elapsed().as_millis() as u64,
            ))
        }));
    }

    let mut max_xfer_ms = 0u64;
    let mut lane_stats = Vec::new();
    for h in handles {
        let (id, bytes, chunks, ms) = h.await??;
        max_xfer_ms = max_xfer_ms.max(ms);
        lane_stats.push(format!(
            "L{}:{:.1}MB/{}c/{:.2}s",
            id,
            bytes as f64 / (1024.0 * 1024.0),
            chunks,
            ms as f64 / 1000.0
        ));
    }
    let wall_secs = started.elapsed().as_secs_f64().max(0.001);
    let xfer_secs = (max_xfer_ms as f64 / 1000.0).max(0.001);
    let mb = total_bytes as f64 / (1024.0 * 1024.0);
    println!(
        "SEND_OK bytes={:.2}MB lanes={} chunk={}KB wall={:.2}s ({:.2} MB/s) xfer={:.2}s ({:.2} MB/s) [{}]",
        mb,
        lanes,
        chunk_bytes / 1024,
        wall_secs,
        mb / wall_secs,
        xfer_secs,
        mb / xfer_secs,
        lane_stats.join(" ")
    );
    Ok(())
}

async fn cmd_recv(args: &[String]) -> Result<()> {
    let out_path = PathBuf::from(args.first().context("Missing output path")?);
    let size_bytes: u64 = parse_flag(args, "--size")
        .and_then(|v| v.parse().ok())
        .context("Missing --size bytes")?;
    let host = parse_flag(args, "--host").unwrap_or_else(|| "relay.longvu.xyz".to_string());
    let port: u16 = parse_flag(args, "--port")
        .and_then(|v| v.parse().ok())
        .unwrap_or(443);
    let lanes: usize = parse_flag(args, "--lanes")
        .and_then(|v| v.parse().ok())
        .unwrap_or(4)
        .clamp(1, 32);
    let bind_ip: Option<IpAddr> = parse_flag(args, "--bind-ip").and_then(|s| s.parse().ok());
    let session_hex = parse_flag(args, "--session").context("Missing --session hex16")?;
    let key_hex = parse_flag(args, "--key").context("Missing --key hex32")?;
    let expect_sha = parse_flag(args, "--sha256");

    let session_id: [u8; 16] = hex::decode(session_hex)?
        .try_into()
        .map_err(|_| anyhow!("Session must be 16 bytes"))?;
    let key: [u8; 32] = hex::decode(key_hex)?
        .try_into()
        .map_err(|_| anyhow!("Key must be 32 bytes"))?;

    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    {
        let pre = std::fs::File::create(&out_path)?;
        pre.set_len(size_bytes)?;
    }

    let total_received = Arc::new(AtomicU64::new(0));
    let connector = build_tls_connector();
    let started = Instant::now();

    let mut handles = Vec::with_capacity(lanes);
    for idx in 0..lanes {
        let lane_id = idx as u8;
        let out_c = out_path.clone();
        let host_c = host.clone();
        let conn_c = Arc::clone(&connector);
        let recv_c = Arc::clone(&total_received);
        handles.push(tokio::spawn(async move {
            let mut tls = connect_relay_tls(&host_c, port, bind_ip, &conn_c).await?;
            let hdr = make_header(b'R', &session_id, lane_id);
            tls.write_all(&hdr).await?;
            tls.flush().await?;
            let mut ok = [0u8; 2];
            tokio::time::timeout(Duration::from_secs(30), tls.read_exact(&mut ok))
                .await
                .context("Timed out waiting for sender peer")??;
            if &ok != b"OK" {
                bail!("Relay rejected receiver lane {lane_id}");
            }

            let lane_started = Instant::now();
            let cipher = Aes256Gcm::new_from_slice(&key).expect("key32");
            let mut file = std::fs::OpenOptions::new().write(true).open(&out_c)?;
            let mut frame_buf = Vec::new();
            let mut lane_bytes = 0u64;

            loop {
                let mut len_b = [0u8; 4];
                tls.read_exact(&mut len_b).await?;
                let payload_len = u32::from_be_bytes(len_b) as usize;
                if payload_len == 0 {
                    break;
                }
                if !(36..=MAX_PAYLOAD_BYTES).contains(&payload_len) {
                    bail!("Invalid encrypted frame length: {payload_len}");
                }
                frame_buf.resize(payload_len, 0);
                tls.read_exact(&mut frame_buf).await?;
                let offset = u64::from_be_bytes(frame_buf[..8].try_into().expect("offset8"));
                let nonce_slice = &frame_buf[8..20];
                let ct_slice = &frame_buf[20..];
                let aad = make_aad(&session_id, lane_id, offset);
                let pt = cipher
                    .decrypt(
                        Nonce::from_slice(nonce_slice),
                        Payload {
                            msg: ct_slice,
                            aad: &aad,
                        },
                    )
                    .map_err(|_| anyhow!("AES-256-GCM decrypt failed on lane {lane_id}"))?;
                if offset.saturating_add(pt.len() as u64) > size_bytes {
                    bail!("Frame exceeds declared file size at offset {offset}");
                }
                file.seek(SeekFrom::Start(offset))?;
                file.write_all(&pt)?;
                lane_bytes += pt.len() as u64;
                recv_c.fetch_add(pt.len() as u64, Ordering::Relaxed);
            }
            file.flush()?;
            Ok::<(u8, u64, u64), anyhow::Error>((
                lane_id,
                lane_bytes,
                lane_started.elapsed().as_millis() as u64,
            ))
        }));
    }

    let mut max_xfer_ms = 0u64;
    let mut lane_reports = Vec::new();
    for h in handles {
        let (id, bytes, ms) = h.await??;
        max_xfer_ms = max_xfer_ms.max(ms);
        let mb_lane = bytes as f64 / (1024.0 * 1024.0);
        let s_lane = (ms as f64 / 1000.0).max(0.001);
        lane_reports.push(format!("L{}:{:.1}MB/{:.2}s({:.1}MB/s)", id, mb_lane, s_lane, mb_lane / s_lane));
    }

    let got_total = total_received.load(Ordering::Acquire);
    if got_total != size_bytes {
        bail!("Byte count mismatch: expected {size_bytes}, received {got_total}");
    }
    let wall_secs = started.elapsed().as_secs_f64().max(0.001);
    let xfer_secs = (max_xfer_ms as f64 / 1000.0).max(0.001);
    let mb = size_bytes as f64 / (1024.0 * 1024.0);
    let got_sha = sha256_file(&out_path)?;
    if let Some(exp) = expect_sha {
        if got_sha != exp.to_ascii_lowercase() {
            bail!("SHA-256 mismatch: expected {exp}, got {got_sha}");
        }
    }
    println!(
        "RECV_OK bytes={:.2}MB lanes={} wall={:.2}s ({:.2} MB/s / {:.1} Mbps) xfer={:.2}s ({:.2} MB/s / {:.1} Mbps) sha256={} [{}]",
        mb,
        lanes,
        wall_secs,
        mb / wall_secs,
        (mb * 8.0) / wall_secs,
        xfer_secs,
        mb / xfer_secs,
        (mb * 8.0) / xfer_secs,
        &got_sha[..16],
        lane_reports.join(" ")
    );
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(cmd) = args.first().map(String::as_str) else {
        bail!("Usage: pipe_lab send|recv ...");
    };
    match cmd {
        "send" => cmd_send(&args[1..]).await,
        "recv" => cmd_recv(&args[1..]).await,
        other => bail!("Unknown subcommand: {other}"),
    }
}
