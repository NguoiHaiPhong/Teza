use std::path::{Component, Path, PathBuf};

use anyhow::{anyhow, bail, Context, Result};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use iroh::EndpointAddr;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::pipe::{PipeFileSpec, PipeRelayEndpoint};

pub const ALPN: &[u8] = b"teza/p2p-file/1";
pub const TICKET_PREFIX: &str = "teza-p2p://v1/";
pub const TICKET_VERSION: u8 = 1;
pub const MAX_CONTROL_FRAME_BYTES: usize = 4 * 1024 * 1024;
pub const STREAM_CHUNK_BYTES: usize = 128 * 1024;
pub const MAX_SHARED_FILES: usize = 5_000;
pub const MAX_DIR_DEPTH: usize = 12;
pub const MAX_PIN_ATTEMPTS: u32 = 5;

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TezaP2pTicket {
    pub v: u8,
    pub endpoint_addr: EndpointAddr,
    pub token: String,
    pub has_pin: bool,
    pub title: String,
    pub total_files: usize,
    pub total_bytes: u64,
    pub expires_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pipe_relay: Option<PipeRelayEndpoint>,
    #[serde(default)]
    pub force_relay_pipe: bool,
}

impl TezaP2pTicket {
    pub fn encode(&self) -> Result<String> {
        let json = serde_json::to_vec(self).context("Failed to serialize P2P ticket")?;
        Ok(format!("{TICKET_PREFIX}{}", URL_SAFE_NO_PAD.encode(json)))
    }

    pub fn decode(raw: &str) -> Result<Self> {
        let trimmed = raw.trim();
        let encoded = trimmed
            .strip_prefix(TICKET_PREFIX)
            .ok_or_else(|| anyhow!("Invalid Teza P2P ticket prefix"))?;
        let bytes = URL_SAFE_NO_PAD
            .decode(encoded.as_bytes())
            .context("Invalid base64url encoding in P2P ticket")?;
        if bytes.len() > MAX_CONTROL_FRAME_BYTES {
            bail!("P2P ticket payload exceeds maximum size");
        }
        let ticket: Self =
            serde_json::from_slice(&bytes).context("Invalid JSON payload in P2P ticket")?;
        if ticket.v != TICKET_VERSION {
            bail!("Unsupported Teza P2P ticket version: {}", ticket.v);
        }
        if ticket.token.trim().is_empty() {
            bail!("Missing session token in P2P ticket");
        }
        Ok(ticket)
    }

    pub fn is_expired(&self, now_ms: u64) -> bool {
        self.expires_at_ms > 0 && now_ms >= self.expires_at_ms
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct P2pSharedFileMeta {
    pub id: u32,
    pub rel_path: String,
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ClientRequest {
    Manifest {
        token: String,
        #[serde(default)]
        pin: Option<String>,
    },
    FetchFile {
        token: String,
        #[serde(default)]
        pin: Option<String>,
        file_id: u32,
        #[serde(default)]
        offset: u64,
    },
    OpenPipe {
        token: String,
        #[serde(default)]
        pin: Option<String>,
        file_ids: Vec<u32>,
        #[serde(default)]
        lanes: usize,
        #[serde(default)]
        file_offsets: Vec<(u32, u64)>,
    },
    GetDigests {
        token: String,
        #[serde(default)]
        pin: Option<String>,
        session_id_hex: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenPipeResponse {
    pub ok: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub error_code: Option<String>,
    #[serde(default)]
    pub session_id_hex: String,
    #[serde(default)]
    pub key_hex: String,
    #[serde(default)]
    pub chunk_bytes: u64,
    #[serde(default)]
    pub lanes: usize,
    #[serde(default)]
    pub files: Vec<PipeFileSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileDigestEntry {
    pub file_id: u32,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GetDigestsResponse {
    pub ok: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub error_code: Option<String>,
    #[serde(default)]
    pub digests: Vec<FileDigestEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManifestResponse {
    pub ok: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub error_code: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub files: Vec<P2pSharedFileMeta>,
    #[serde(default)]
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FetchFileResponse {
    pub ok: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub error_code: Option<String>,
    #[serde(default)]
    pub file_id: u32,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub offset: u64,
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let max_len = a.len().max(b.len());
    let mut diff = (a.len() ^ b.len()) as u8;
    for i in 0..max_len {
        let av = a.get(i).copied().unwrap_or(0);
        let bv = b.get(i).copied().unwrap_or(0);
        diff |= av ^ bv;
    }
    diff == 0
}

pub fn random_hex_token(byte_len: usize) -> Result<String> {
    let mut buf = vec![0u8; byte_len];
    getrandom::fill(&mut buf).map_err(|e| anyhow!("OS CSPRNG failure: {e}"))?;
    Ok(hex::encode(buf))
}

pub fn sanitize_relative_path(raw: &str) -> Result<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("Empty relative file path");
    }
    if trimmed.contains('\0') {
        bail!("Path contains NUL byte");
    }
    let normalized = trimmed.replace('\\', "/");
    if normalized.starts_with('/') || normalized.starts_with("//") {
        bail!("Absolute paths are forbidden: {raw}");
    }
    let mut out = PathBuf::new();
    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            bail!("Unsafe path segment in relative path: {raw}");
        }
        if segment.contains(':') {
            bail!("Drive or stream colon forbidden in relative path: {raw}");
        }
        if segment.ends_with('.') || segment.ends_with(' ') {
            bail!("Trailing dot or space forbidden in path segment: {raw}");
        }
        let stem = segment.split('.').next().unwrap_or(segment);
        let upper = stem.to_ascii_uppercase();
        if WINDOWS_RESERVED_NAMES.contains(&upper.as_str()) {
            bail!("Reserved Windows device name forbidden: {raw}");
        }
        for ch in segment.chars() {
            if ch.is_control() || matches!(ch, '<' | '>' | '"' | '|' | '?' | '*') {
                bail!("Forbidden character in path segment: {raw}");
            }
        }
        out.push(segment);
    }
    if out.as_os_str().is_empty() {
        bail!("Resolved empty relative path");
    }
    for comp in out.components() {
        if !matches!(comp, Component::Normal(_)) {
            bail!("Non-normal path component in relative path: {raw}");
        }
    }
    Ok(out)
}

pub fn format_rel_path(path: &Path) -> String {
    let mut parts = Vec::new();
    for comp in path.components() {
        if let Component::Normal(seg) = comp {
            parts.push(seg.to_string_lossy().into_owned());
        }
    }
    parts.join("/")
}

pub async fn write_json_frame<W, T>(writer: &mut W, payload: &T) -> Result<()>
where
    W: AsyncWrite + Unpin,
    T: Serialize,
{
    let data = serde_json::to_vec(payload).context("Failed to serialize control frame")?;
    if data.len() > MAX_CONTROL_FRAME_BYTES {
        bail!("Control frame exceeds max limit ({} bytes)", data.len());
    }
    let len_be = (data.len() as u32).to_be_bytes();
    writer
        .write_all(&len_be)
        .await
        .context("Failed to write control frame length")?;
    writer
        .write_all(&data)
        .await
        .context("Failed to write control frame body")?;
    Ok(())
}

pub async fn read_json_frame<R, T>(reader: &mut R) -> Result<T>
where
    R: AsyncRead + Unpin,
    T: DeserializeOwned,
{
    let mut len_buf = [0u8; 4];
    reader
        .read_exact(&mut len_buf)
        .await
        .context("Failed to read control frame length")?;
    let frame_len = u32::from_be_bytes(len_buf) as usize;
    if frame_len == 0 || frame_len > MAX_CONTROL_FRAME_BYTES {
        bail!("Invalid control frame size: {frame_len} bytes");
    }
    let mut body = vec![0u8; frame_len];
    reader
        .read_exact(&mut body)
        .await
        .context("Failed to read control frame body")?;
    serde_json::from_slice(&body).context("Failed to parse control frame JSON")
}
