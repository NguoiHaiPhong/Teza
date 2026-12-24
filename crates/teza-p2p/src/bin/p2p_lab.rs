use std::io::Write;
use std::net::IpAddr;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use teza_p2p::{
    fetch_manifest, random_hex_token, receive_to_dir, sha256_file_sync, EndpointNetworkConfig,
    P2pReceiveOptions, P2pShareOptions, P2pShareServer, P2pTransportKind, PipeRelayEndpoint,
    RelayPreference, TezaP2pTicket,
};

fn print_usage() {
    println!(
        "\
teza-p2p `p2p_lab` — Standalone QUIC Internet P2P file transfer verification CLI

USAGE:
  p2p_lab self-test [--size-mb 20] [--relay-size-mb 5] [--relay-url URL] [--skip-relay]
  p2p_lab send <PATH>... [--pin PIN] [--title TITLE] [--ttl-secs 3600]
               [--relay-url URL | --no-relay] [--force-relay] [--bind-ip IP]
  p2p_lab recv <TICKET> <OUT_DIR> [--pin PIN] [--relay-url URL | --no-relay]
               [--force-relay] [--bind-ip IP] [--wait-direct-ms MS] [--no-resume]
  p2p_lab inspect <TICKET> [--pin PIN] [--relay-url URL | --no-relay]
                  [--force-relay] [--bind-ip IP]
"
    );
}

fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().any(|a| a == flag)
}

fn flag_val(args: &[String], flag: &str) -> Option<String> {
    for i in 0..args.len() {
        if args[i] == flag {
            if let Some(v) = args.get(i + 1) {
                if !v.starts_with("--") {
                    return Some(v.clone());
                }
            }
        }
    }
    None
}

fn positional_args(args: &[String], value_flags: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let cur = &args[i];
        if cur.starts_with("--") {
            if value_flags.contains(&cur.as_str())
                && args.get(i + 1).is_some_and(|v| !v.starts_with("--"))
            {
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        out.push(cur.clone());
        i += 1;
    }
    out
}

fn parse_network_config(args: &[String]) -> Result<EndpointNetworkConfig> {
    let relay = if has_flag(args, "--no-relay") {
        RelayPreference::Disabled
    } else if let Some(url) = flag_val(args, "--relay-url") {
        RelayPreference::Custom(url)
    } else {
        RelayPreference::Default
    };
    let bind_ip = match flag_val(args, "--bind-ip") {
        Some(raw) => Some(
            raw.trim()
                .parse::<IpAddr>()
                .with_context(|| format!("Invalid --bind-ip value `{raw}`"))?,
        ),
        None => None,
    };
    Ok(EndpointNetworkConfig {
        relay,
        force_relay: has_flag(args, "--force-relay"),
        bind_ip,
        online_timeout: Duration::from_secs(15),
    })
}

fn format_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    let b = bytes as f64;
    if b >= GB {
        format!("{:.2} GB", b / GB)
    } else if b >= MB {
        format!("{:.2} MB", b / MB)
    } else if b >= KB {
        format!("{:.1} KB", b / KB)
    } else {
        format!("{bytes} B")
    }
}

fn write_pseudo_random_file(path: &PathBuf, size_bytes: usize) -> Result<()> {
    let mut f = std::fs::File::create(path)
        .with_context(|| format!("Failed to create {}", path.display()))?;
    let mut chunk = vec![0u8; 256 * 1024];
    let mut state: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut remaining = size_bytes;
    while remaining > 0 {
        let n = remaining.min(chunk.len());
        for b in &mut chunk[..n] {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            *b = (state >> 56) as u8;
        }
        f.write_all(&chunk[..n])?;
        remaining -= n;
    }
    f.flush()?;
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(cmd) = args.first().map(String::as_str) else {
        print_usage();
        return Ok(());
    };
    match cmd {
        "help" | "-h" | "--help" => {
            print_usage();
            Ok(())
        }
        "self-test" => cmd_self_test(&args[1..]).await,
        "send" => cmd_send(&args[1..]).await,
        "recv" => cmd_recv(&args[1..]).await,
        "inspect" => cmd_inspect(&args[1..]).await,
        other => {
            print_usage();
            bail!("Unknown subcommand `{other}`");
        }
    }
}

async fn cmd_self_test(args: &[String]) -> Result<()> {
    let size_mb: usize = flag_val(args, "--size-mb")
        .and_then(|v| v.parse().ok())
        .unwrap_or(20);
    let relay_size_mb: usize = flag_val(args, "--relay-size-mb")
        .and_then(|v| v.parse().ok())
        .unwrap_or(5);
    let relay_url = flag_val(args, "--relay-url");
    let skip_relay = has_flag(args, "--skip-relay");

    let nonce = random_hex_token(6)?;
    let root = std::env::temp_dir().join(format!("teza_p2p_lab_{nonce}"));
    let src_dir = root.join("src");
    let folder = src_dir.join("teza_bundle");
    let nested = folder.join("docs");
    let direct_out = root.join("out_direct");
    let resume_out = root.join("out_resume");
    let relay_out = root.join("out_relay");
    std::fs::create_dir_all(&nested)?;

    let direct_payload = folder.join("payload.bin");
    let relay_payload = src_dir.join("relay_payload.bin");
    let note_file = nested.join("readme.txt");
    let empty_file = nested.join("empty.txt");

    println!("=== TEZA P2P LAB SELF-TEST ===");
    println!(
        "Generating test fixtures: direct={} MB (+nested files), relay={} MB...",
        size_mb, relay_size_mb
    );
    let direct_bytes = size_mb.max(1) * 1024 * 1024;
    let relay_bytes = relay_size_mb.max(1) * 1024 * 1024;
    write_pseudo_random_file(&direct_payload, direct_bytes)?;
    write_pseudo_random_file(&relay_payload, relay_bytes)?;
    std::fs::write(
        &note_file,
        "Teza Internet P2P QUIC verification note (UTF-8 tiếng Việt OK).\n",
    )?;
    std::fs::write(&empty_file, b"")?;

    let direct_sha = sha256_file_sync(&direct_payload)?;
    let note_sha = sha256_file_sync(&note_file)?;
    let relay_sha = sha256_file_sync(&relay_payload)?;

    let relay_pref = match &relay_url {
        Some(url) => RelayPreference::Custom(url.clone()),
        None => RelayPreference::Default,
    };

    println!("\n[1/3] DIRECT QUIC P2P + PIN AUTH + MULTI-FILE FOLDER TEST");
    let server = P2pShareServer::start(
        std::slice::from_ref(&folder),
        P2pShareOptions {
            title: Some("Teza Direct Test".to_string()),
            pin: Some("482910".to_string()),
            ttl_secs: 600,
            network: EndpointNetworkConfig {
                relay: relay_pref.clone(),
                force_relay: false,
                bind_ip: None,
                online_timeout: Duration::from_secs(12),
            },
            pipe_relay: None,
            pipe_auth_token: None,
            force_relay_pipe: false,
        },
    )
    .await?;
    let ticket_str = server.ticket_string()?;
    let ticket = TezaP2pTicket::decode(&ticket_str)?;
    println!(
        "  Sender ready: id={} ticket_len={} bytes addrs={}",
        ticket.endpoint_addr.id.fmt_short(),
        ticket_str.len(),
        ticket.endpoint_addr.addrs.len()
    );

    let denied = fetch_manifest(
        &ticket,
        &P2pReceiveOptions {
            pin: Some("999999".to_string()),
            network: EndpointNetworkConfig {
                relay: relay_pref.clone(),
                force_relay: false,
                bind_ip: None,
                online_timeout: Duration::from_secs(12),
            },
            resume: true,
            connect_timeout: Duration::from_secs(20),
            wait_direct_timeout: Duration::ZERO,
            pipe_auth_token: None,
            prefer_pipe_relay: false,
            pipe_lanes_override: None,
        },
    )
    .await?;
    if denied.ok || denied.error_code.as_deref() != Some("invalid_pin") {
        bail!("Expected invalid_pin denial, got {:?}", denied);
    }
    println!("  PIN guard verified: wrong PIN rejected (invalid_pin)");

    let direct_summary = receive_to_dir(
        &ticket,
        &direct_out,
        P2pReceiveOptions {
            pin: Some("482910".to_string()),
            network: EndpointNetworkConfig {
                relay: relay_pref.clone(),
                force_relay: false,
                bind_ip: None,
                online_timeout: Duration::from_secs(12),
            },
            resume: true,
            connect_timeout: Duration::from_secs(20),
            wait_direct_timeout: Duration::ZERO,
            pipe_auth_token: None,
            prefer_pipe_relay: false,
            pipe_lanes_override: None,
        },
        |_| {},
    )
    .await?;

    let got_direct_sha = sha256_file_sync(&direct_out.join("teza_bundle/payload.bin"))?;
    let got_note_sha = sha256_file_sync(&direct_out.join("teza_bundle/docs/readme.txt"))?;
    if got_direct_sha != direct_sha || got_note_sha != note_sha {
        bail!("SHA-256 mismatch on direct transfer");
    }
    println!(
        "  PASS Direct P2P: files={} bytes={} connect={}ms transfer={}ms speed={:.2} MB/s transport={} addr={} rtt={:?}ms sha256=OK",
        direct_summary.files.len(),
        format_bytes(direct_summary.total_bytes),
        direct_summary.connect_ms,
        direct_summary.transfer_ms,
        direct_summary.throughput_mbps,
        direct_summary.transport,
        direct_summary.selected_remote_addr,
        direct_summary.rtt_ms
    );

    println!("\n[2/3] INTERRUPTED BYTE-OFFSET RESUME + FULL-FILE SHA-256 TEST");
    let seed_len = (direct_bytes * 4) / 10;
    let partial_file = resume_out.join("teza_bundle/payload.bin.teza.part");
    std::fs::create_dir_all(partial_file.parent().context("parent")?)?;
    {
        let mut src = std::fs::File::open(&direct_payload)?;
        let mut dst = std::fs::File::create(&partial_file)?;
        let mut prefix = vec![0u8; seed_len];
        std::io::Read::read_exact(&mut src, &mut prefix)?;
        dst.write_all(&prefix)?;
    }

    let resume_summary = receive_to_dir(
        &ticket,
        &resume_out,
        P2pReceiveOptions {
            pin: Some("482910".to_string()),
            network: EndpointNetworkConfig {
                relay: relay_pref.clone(),
                force_relay: false,
                bind_ip: None,
                online_timeout: Duration::from_secs(12),
            },
            resume: true,
            connect_timeout: Duration::from_secs(20),
            wait_direct_timeout: Duration::ZERO,
            pipe_auth_token: None,
            prefer_pipe_relay: false,
            pipe_lanes_override: None,
        },
        |_| {},
    )
    .await?;
    let resumed_sha = sha256_file_sync(&resume_out.join("teza_bundle/payload.bin"))?;
    if resumed_sha != direct_sha {
        bail!("SHA-256 mismatch after resume");
    }
    let resumed_entry = resume_summary
        .files
        .iter()
        .find(|f| f.rel_path == "teza_bundle/payload.bin")
        .context("missing resumed entry")?;
    if resumed_entry.resumed_from_bytes != seed_len as u64 {
        bail!(
            "Expected resume from {} bytes, got {}",
            seed_len,
            resumed_entry.resumed_from_bytes
        );
    }
    println!(
        "  PASS Resume: resumed_from={} transferred={} total={} connect={}ms transfer={}ms speed={:.2} MB/s sha256=OK",
        format_bytes(resumed_entry.resumed_from_bytes),
        format_bytes(resume_summary.transferred_bytes),
        format_bytes(resume_summary.total_bytes),
        resume_summary.connect_ms,
        resume_summary.transfer_ms,
        resume_summary.throughput_mbps
    );

    server.shutdown().await?;

    if !skip_relay {
        println!("\n[3/3] LIVE INTERNET FORCED-RELAY (E2EE TLS 1.3, ZERO UDP) TEST");
        let relay_server = P2pShareServer::start(
            std::slice::from_ref(&relay_payload),
            P2pShareOptions {
                title: Some("Teza Forced Relay Test".to_string()),
                pin: None,
                ttl_secs: 600,
                network: EndpointNetworkConfig {
                    relay: relay_pref.clone(),
                    force_relay: true,
                    bind_ip: None,
                    online_timeout: Duration::from_secs(15),
                },
                pipe_relay: None,
                pipe_auth_token: None,
                force_relay_pipe: false,
            },
        )
        .await?;
        let relay_ticket_str = relay_server.ticket_string()?;
        let relay_ticket = TezaP2pTicket::decode(&relay_ticket_str)?;
        let home_relay = relay_ticket
            .endpoint_addr
            .relay_urls()
            .next()
            .map(ToString::to_string)
            .unwrap_or_else(|| "<none>".to_string());
        println!(
            "  Sender bound relay-only: id={} home_relay={}",
            relay_ticket.endpoint_addr.id.fmt_short(),
            home_relay
        );

        let relay_summary = receive_to_dir(
            &relay_ticket,
            &relay_out,
            P2pReceiveOptions {
                pin: None,
                network: EndpointNetworkConfig {
                    relay: relay_pref,
                    force_relay: true,
                    bind_ip: None,
                    online_timeout: Duration::from_secs(15),
                },
                resume: false,
                connect_timeout: Duration::from_secs(25),
                wait_direct_timeout: Duration::ZERO,
                pipe_auth_token: None,
                prefer_pipe_relay: false,
                pipe_lanes_override: None,
            },
            |_| {},
        )
        .await?;

        let got_relay_sha = sha256_file_sync(&relay_out.join("relay_payload.bin"))?;
        if got_relay_sha != relay_sha {
            bail!("SHA-256 mismatch on forced relay transfer");
        }
        if relay_summary.transport != P2pTransportKind::Relay {
            bail!(
                "Expected forced relay transport, observed {}",
                relay_summary.transport
            );
        }
        println!(
            "  PASS Forced Relay: bytes={} connect={}ms transfer={}ms speed={:.2} MB/s transport={} relay={} rtt={:?}ms sha256=OK",
            format_bytes(relay_summary.total_bytes),
            relay_summary.connect_ms,
            relay_summary.transfer_ms,
            relay_summary.throughput_mbps,
            relay_summary.transport,
            relay_summary.selected_remote_addr,
            relay_summary.rtt_ms
        );
        relay_server.shutdown().await?;
    } else {
        println!("\n[3/3] SKIPPED Forced Relay test (--skip-relay)");
    }

    let _ = std::fs::remove_dir_all(&root);
    println!("\nALL SELF-TESTS PASSED.");
    Ok(())
}

async fn cmd_send(args: &[String]) -> Result<()> {
    let raw_paths = positional_args(
        args,
        &[
            "--pin",
            "--title",
            "--ttl-secs",
            "--relay-url",
            "--bind-ip",
            "--pipe-host",
            "--pipe-port",
            "--pipe-token",
        ],
    );
    if raw_paths.is_empty() {
        bail!("Missing <PATH>... to share");
    }
    let paths: Vec<PathBuf> = raw_paths.into_iter().map(PathBuf::from).collect();
    let pin = flag_val(args, "--pin");
    let title = flag_val(args, "--title");
    let ttl_secs: u64 = flag_val(args, "--ttl-secs")
        .and_then(|v| v.parse().ok())
        .unwrap_or(3_600);
    let pipe_relay = flag_val(args, "--pipe-host").map(|host| PipeRelayEndpoint {
        host,
        port: flag_val(args, "--pipe-port")
            .and_then(|v| v.parse().ok())
            .unwrap_or(443),
    });
    let pipe_auth_token = flag_val(args, "--pipe-token")
        .or_else(|| std::env::var("TEZA_PIPE_TOKEN").ok());
    let network = parse_network_config(args)?;

    let server = P2pShareServer::start(
        &paths,
        P2pShareOptions {
            title,
            pin,
            ttl_secs,
            network,
            pipe_relay,
            pipe_auth_token,
            force_relay_pipe: false,
        },
    )
    .await?;
    let ticket = server.ticket();
    let ticket_str = server.ticket_string()?;
    println!("=== TEZA P2P SHARE ACTIVE ===");
    println!("Title:      {}", ticket.title);
    println!("Files:      {} ({})", ticket.total_files, format_bytes(ticket.total_bytes));
    println!("PIN:        {}", if ticket.has_pin { "REQUIRED" } else { "none" });
    println!("EndpointId: {}", ticket.endpoint_addr.id);
    for addr in &ticket.endpoint_addr.addrs {
        println!("Addr:       {addr}");
    }
    println!("\nTICKET:\n{ticket_str}\n");
    println!("Waiting for peers (Ctrl+C to stop)...");

    let mut interval = tokio::time::interval(Duration::from_secs(2));
    let mut last_sent = 0u64;
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                println!("\nShutting down P2P share...");
                break;
            }
            _ = interval.tick() => {
                let st = server.stats();
                if st.bytes_sent != last_sent || st.active_transfers > 0 {
                    last_sent = st.bytes_sent;
                    println!(
                        "[STATS] active={} completed_files={} sent={} failed_pin={} locked={}",
                        st.active_transfers,
                        st.completed_files,
                        format_bytes(st.bytes_sent),
                        st.failed_pin_attempts,
                        st.pin_locked
                    );
                }
            }
        }
    }
    server.shutdown().await?;
    println!("Stopped.");
    Ok(())
}

async fn cmd_recv(args: &[String]) -> Result<()> {
    let pos = positional_args(
        args,
        &[
            "--pin",
            "--relay-url",
            "--bind-ip",
            "--wait-direct-ms",
            "--pipe-token",
            "--pipe-lanes",
        ],
    );
    if pos.len() < 2 {
        bail!("Usage: p2p_lab recv <TICKET> <OUT_DIR> [--pin PIN]");
    }
    let ticket = TezaP2pTicket::decode(&pos[0])?;
    let out_dir = PathBuf::from(&pos[1]);
    let wait_direct_ms: u64 = flag_val(args, "--wait-direct-ms")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1800);
    let pipe_auth_token = flag_val(args, "--pipe-token")
        .or_else(|| std::env::var("TEZA_PIPE_TOKEN").ok());
    let pipe_lanes_override = flag_val(args, "--pipe-lanes").and_then(|v| v.parse().ok());
    let options = P2pReceiveOptions {
        pin: flag_val(args, "--pin"),
        network: parse_network_config(args)?,
        resume: !has_flag(args, "--no-resume"),
        connect_timeout: Duration::from_secs(25),
        wait_direct_timeout: Duration::from_millis(wait_direct_ms),
        pipe_auth_token,
        prefer_pipe_relay: !has_flag(args, "--no-pipe"),
        pipe_lanes_override,
    };

    println!(
        "Connecting to {} ({} files, {})...",
        ticket.endpoint_addr.id.fmt_short(),
        ticket.total_files,
        format_bytes(ticket.total_bytes)
    );
    let mut last_print = Instant::now();
    let summary = receive_to_dir(&ticket, &out_dir, options, |p| {
        if last_print.elapsed() >= Duration::from_millis(500)
            || p.file_bytes_done == p.file_bytes_total
        {
            last_print = Instant::now();
            let pct = if p.total_bytes > 0 {
                (p.total_bytes_done as f64 * 100.0) / p.total_bytes as f64
            } else {
                100.0
            };
            println!(
                "[{:>5.1}%] ({}/{}) {} — {}/{} ({:.2} MB/s via {} {})",
                pct,
                p.file_index + 1,
                p.total_files,
                p.rel_path,
                format_bytes(p.file_bytes_done),
                format_bytes(p.file_bytes_total),
                p.speed_bps as f64 / (1024.0 * 1024.0),
                p.transport,
                p.remote_addr
            );
        }
    })
    .await?;

    println!("\n=== RECEIVE COMPLETE ===");
    println!("Title:      {}", summary.title);
    println!("Saved to:   {}", out_dir.display());
    println!("Files:      {}", summary.files.len());
    println!(
        "Bytes:      {} transferred / {} total",
        format_bytes(summary.transferred_bytes),
        format_bytes(summary.total_bytes)
    );
    println!(
        "Speed:      {:.2} MB/s (connect={} ms, direct_upgrade={:?} ms, transfer={} ms)",
        summary.throughput_mbps, summary.connect_ms, summary.direct_upgrade_ms, summary.transfer_ms
    );
    println!(
        "Transport:  {} ({}, rtt={:?}ms)",
        summary.transport, summary.selected_remote_addr, summary.rtt_ms
    );
    println!("Paths:      {}", summary.observed_paths.join(", "));
    for f in &summary.files {
        println!(
            "  [OK] {} ({}, sha256={}...)",
            f.rel_path,
            format_bytes(f.size_bytes),
            &f.sha256[..16]
        );
    }
    Ok(())
}

async fn cmd_inspect(args: &[String]) -> Result<()> {
    let pos = positional_args(args, &["--pin", "--relay-url", "--bind-ip"]);
    let raw = pos
        .first()
        .context("Usage: p2p_lab inspect <TICKET> [--pin PIN]")?;
    let ticket = TezaP2pTicket::decode(raw)?;
    println!("=== TICKET METADATA ===");
    println!("Title:      {}", ticket.title);
    println!("EndpointId: {}", ticket.endpoint_addr.id);
    println!("PIN:        {}", ticket.has_pin);
    println!("Files:      {} ({})", ticket.total_files, format_bytes(ticket.total_bytes));
    for addr in &ticket.endpoint_addr.addrs {
        println!("Addr:       {addr}");
    }

    let resp = fetch_manifest(
        &ticket,
        &P2pReceiveOptions {
            pin: flag_val(args, "--pin"),
            network: parse_network_config(args)?,
            resume: true,
            connect_timeout: Duration::from_secs(20),
            wait_direct_timeout: Duration::ZERO,
            pipe_auth_token: None,
            prefer_pipe_relay: false,
            pipe_lanes_override: None,
        },
    )
    .await?;
    println!("\n=== REMOTE MANIFEST ===");
    println!("{}", serde_json::to_string_pretty(&resp)?);
    Ok(())
}
