//! Configuration for `teza-hub` (JSON file, environment variables, and CLI overrides).

use std::fmt;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::str::FromStr;

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

pub const DEFAULT_LISTEN: &str = "127.0.0.1:17880";
pub const DEFAULT_DATA_DIR: &str = "teza-hub-data";
pub const DEFAULT_MAX_PACKAGE_BYTES: usize = 10 * 1024 * 1024; // 10 MiB
pub const DEFAULT_MAX_BODY_BYTES: usize = 2 * 1024 * 1024; // 2 MiB
pub const MIN_LIMIT_BYTES: usize = 1024;
pub const MAX_PACKAGE_BYTES_CEIL: usize = 64 * 1024 * 1024; // 64 MiB
pub const MAX_BODY_BYTES_CEIL: usize = 16 * 1024 * 1024; // 16 MiB
pub const DEFAULT_CHALLENGE_TTL_SECS: i64 = 600;
pub const MIN_CHALLENGE_TTL_SECS: i64 = 30;
pub const MAX_CHALLENGE_TTL_SECS: i64 = 86_400;
pub const DEFAULT_MAX_CONNECTIONS: usize = 128;
pub const MIN_MAX_CONNECTIONS: usize = 4;
pub const MAX_MAX_CONNECTIONS: usize = 4_096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AuthMode {
    #[default]
    InternalToken,
    Challenge,
}

impl AuthMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::InternalToken => "internal_token",
            Self::Challenge => "challenge",
        }
    }
}

impl fmt::Display for AuthMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for AuthMode {
    type Err = anyhow::Error;

    fn from_str(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "internal_token" | "internal-token" | "token" => Ok(Self::InternalToken),
            "challenge" | "challenge_response" | "challenge-response" => Ok(Self::Challenge),
            other => bail!(
                "invalid auth_mode '{other}': expected 'internal_token' or 'challenge'"
            ),
        }
    }
}

fn default_listen() -> String {
    DEFAULT_LISTEN.to_string()
}

fn default_data_dir() -> PathBuf {
    PathBuf::from(DEFAULT_DATA_DIR)
}

fn default_max_package_bytes() -> usize {
    DEFAULT_MAX_PACKAGE_BYTES
}

fn default_max_body_bytes() -> usize {
    DEFAULT_MAX_BODY_BYTES
}

fn default_store_public_read() -> bool {
    true
}

fn default_challenge_ttl_secs() -> i64 {
    DEFAULT_CHALLENGE_TTL_SECS
}

fn default_max_connections() -> usize {
    DEFAULT_MAX_CONNECTIONS
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct HubConfig {
    #[serde(default = "default_listen")]
    pub listen: String,
    #[serde(default = "default_data_dir")]
    pub data_dir: PathBuf,
    #[serde(default)]
    pub auth_mode: AuthMode,
    #[serde(default)]
    pub admin_bootstrap_token: Option<String>,
    #[serde(default = "default_max_package_bytes")]
    pub max_package_bytes: usize,
    #[serde(default = "default_max_body_bytes")]
    pub max_body_bytes: usize,
    #[serde(default)]
    pub e2ee_required: bool,
    #[serde(default)]
    pub allowed_origins: Vec<String>,
    #[serde(default)]
    pub allowed_hosts: Vec<String>,
    #[serde(default)]
    pub store_minisign_public_key: Option<String>,
    #[serde(default = "default_store_public_read")]
    pub store_public_read: bool,
    #[serde(default = "default_challenge_ttl_secs")]
    pub challenge_ttl_secs: i64,
    #[serde(default = "default_max_connections")]
    pub max_connections: usize,
    #[serde(default)]
    pub verbose: bool,
}

impl Default for HubConfig {
    fn default() -> Self {
        Self {
            listen: default_listen(),
            data_dir: default_data_dir(),
            auth_mode: AuthMode::InternalToken,
            admin_bootstrap_token: None,
            max_package_bytes: DEFAULT_MAX_PACKAGE_BYTES,
            max_body_bytes: DEFAULT_MAX_BODY_BYTES,
            e2ee_required: false,
            allowed_origins: Vec::new(),
            allowed_hosts: Vec::new(),
            store_minisign_public_key: None,
            store_public_read: true,
            challenge_ttl_secs: DEFAULT_CHALLENGE_TTL_SECS,
            max_connections: DEFAULT_MAX_CONNECTIONS,
            verbose: false,
        }
    }
}

impl fmt::Debug for HubConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HubConfig")
            .field("listen", &self.listen)
            .field("data_dir", &self.data_dir)
            .field("auth_mode", &self.auth_mode)
            .field(
                "admin_bootstrap_token",
                &self.admin_bootstrap_token.as_ref().map(|_| "[REDACTED]"),
            )
            .field("max_package_bytes", &self.max_package_bytes)
            .field("max_body_bytes", &self.max_body_bytes)
            .field("e2ee_required", &self.e2ee_required)
            .field("allowed_origins", &self.allowed_origins)
            .field("allowed_hosts", &self.allowed_hosts)
            .field("store_minisign_public_key", &self.store_minisign_public_key)
            .field("store_public_read", &self.store_public_read)
            .field("challenge_ttl_secs", &self.challenge_ttl_secs)
            .field("max_connections", &self.max_connections)
            .field("verbose", &self.verbose)
            .finish()
    }
}

impl HubConfig {
    pub fn load_from_file(path: &Path) -> Result<Self> {
        let raw = std::fs::read_to_string(path)
            .with_context(|| format!("failed to read hub config file {}", path.display()))?;
        let cfg: Self = serde_json::from_str(&raw)
            .with_context(|| format!("failed to parse hub config JSON {}", path.display()))?;
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn validate(&self) -> Result<()> {
        let listen_trimmed = self.listen.trim();
        if listen_trimmed.is_empty() {
            bail!("listen address must not be empty");
        }
        listen_trimmed
            .parse::<SocketAddr>()
            .with_context(|| format!("invalid listen SocketAddr '{listen_trimmed}'"))?;

        if self.data_dir.as_os_str().is_empty() {
            bail!("data_dir must not be empty");
        }

        if self.max_package_bytes < MIN_LIMIT_BYTES
            || self.max_package_bytes > MAX_PACKAGE_BYTES_CEIL
        {
            bail!(
                "max_package_bytes must be between {MIN_LIMIT_BYTES} and {MAX_PACKAGE_BYTES_CEIL}"
            );
        }

        if self.max_body_bytes < MIN_LIMIT_BYTES || self.max_body_bytes > MAX_BODY_BYTES_CEIL {
            bail!("max_body_bytes must be between {MIN_LIMIT_BYTES} and {MAX_BODY_BYTES_CEIL}");
        }

        if self.challenge_ttl_secs < MIN_CHALLENGE_TTL_SECS
            || self.challenge_ttl_secs > MAX_CHALLENGE_TTL_SECS
        {
            bail!(
                "challenge_ttl_secs must be between {MIN_CHALLENGE_TTL_SECS} and {MAX_CHALLENGE_TTL_SECS}"
            );
        }

        if self.max_connections < MIN_MAX_CONNECTIONS || self.max_connections > MAX_MAX_CONNECTIONS
        {
            bail!(
                "max_connections must be between {MIN_MAX_CONNECTIONS} and {MAX_MAX_CONNECTIONS}"
            );
        }

        if let Some(ref tok) = self.admin_bootstrap_token {
            if tok.is_empty()
                || tok.len() > 512
                || tok.bytes().any(|b| b <= 0x20 || b == 0x7f)
            {
                bail!("admin_bootstrap_token must be 1..=512 visible ASCII/UTF-8 bytes with no spaces or control characters");
            }
        }

        for origin in &self.allowed_origins {
            let trimmed = origin.trim();
            if trimmed.is_empty()
                || trimmed == "*"
                || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7f)
                || !(trimmed.starts_with("http://")
                    || trimmed.starts_with("https://")
                    || trimmed.starts_with("tauri://"))
            {
                bail!(
                    "invalid allowed_origins entry '{origin}': must be an explicit http://, https://, or tauri:// origin (no wildcards)"
                );
            }
        }

        for host in &self.allowed_hosts {
            let trimmed = host.trim();
            if trimmed.is_empty()
                || trimmed.len() > 260
                || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7f || b == b'/' || b == b'@')
            {
                bail!("invalid allowed_hosts entry '{host}'");
            }
        }

        if let Some(ref pk) = self.store_minisign_public_key {
            let trimmed = pk.trim();
            if trimmed.is_empty() {
                bail!("store_minisign_public_key must not be empty when set");
            }
            minisign_verify::PublicKey::from_base64(trimmed)
                .map_err(|e| anyhow::anyhow!("invalid store_minisign_public_key: {e:?}"))?;
        }

        Ok(())
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("teza_hub.db")
    }

    pub fn packages_dir(&self) -> PathBuf {
        self.data_dir.join("packages")
    }
}

/// Outcome of CLI argument parsing (`Run` or `ShowHelp`).
#[derive(Debug)]
pub enum CliAction {
    Run(HubConfig),
    ShowHelp,
}

/// Parse CLI args + optional JSON config + environment overrides.
///
/// Precedence (highest to lowest): CLI flags > env vars > config file > defaults.
pub fn parse_config_from_args_and_env<F>(args: &[String], mut env_lookup: F) -> Result<CliAction>
where
    F: FnMut(&str) -> Option<String>,
{
    let mut config_path: Option<PathBuf> = None;
    let mut i = 1usize;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => return Ok(CliAction::ShowHelp),
            "--config" => {
                let val = args
                    .get(i + 1)
                    .ok_or_else(|| anyhow::anyhow!("--config requires a file path"))?;
                config_path = Some(PathBuf::from(val));
                i += 2;
            }
            arg if arg.starts_with("--config=") => {
                if let Some(val) = arg.strip_prefix("--config=") {
                    config_path = Some(PathBuf::from(val));
                }
                i += 1;
            }
            _ => i += 1,
        }
    }

    let mut cfg = match config_path {
        Some(path) => HubConfig::load_from_file(&path)?,
        None => HubConfig::default(),
    };

    if let Some(v) = env_lookup("TEZA_HUB_LISTEN") {
        if !v.trim().is_empty() {
            cfg.listen = v.trim().to_string();
        }
    }
    if let Some(v) = env_lookup("TEZA_HUB_DATA_DIR") {
        if !v.trim().is_empty() {
            cfg.data_dir = PathBuf::from(v.trim());
        }
    }
    if let Some(v) = env_lookup("TEZA_HUB_AUTH_MODE") {
        if !v.trim().is_empty() {
            cfg.auth_mode = AuthMode::from_str(&v)?;
        }
    }
    if let Some(v) = env_lookup("TEZA_HUB_ADMIN_TOKEN") {
        if !v.trim().is_empty() {
            cfg.admin_bootstrap_token = Some(v.trim().to_string());
        }
    }
    if let Some(v) = env_lookup("TEZA_HUB_E2EE_REQUIRED") {
        let lower = v.trim().to_ascii_lowercase();
        if matches!(lower.as_str(), "1" | "true" | "yes" | "on") {
            cfg.e2ee_required = true;
        } else if matches!(lower.as_str(), "0" | "false" | "no" | "off") {
            cfg.e2ee_required = false;
        }
    }
    if let Some(v) = env_lookup("TEZA_HUB_ALLOWED_ORIGINS") {
        let origins: Vec<String> = v
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        if !origins.is_empty() {
            cfg.allowed_origins = origins;
        }
    }
    if let Some(v) = env_lookup("TEZA_HUB_ALLOWED_HOSTS") {
        let hosts: Vec<String> = v
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        if !hosts.is_empty() {
            cfg.allowed_hosts = hosts;
        }
    }
    if let Some(v) = env_lookup("TEZA_HUB_STORE_MINISIGN_PUBKEY") {
        if !v.trim().is_empty() {
            cfg.store_minisign_public_key = Some(v.trim().to_string());
        }
    }

    let mut idx = 1usize;
    while idx < args.len() {
        match args[idx].as_str() {
            "--config" => idx += 2,
            arg if arg.starts_with("--config=") => idx += 1,
            "--listen" => {
                let val = args
                    .get(idx + 1)
                    .ok_or_else(|| anyhow::anyhow!("--listen requires an address (host:port)"))?;
                cfg.listen = val.trim().to_string();
                idx += 2;
            }
            arg if arg.starts_with("--listen=") => {
                if let Some(val) = arg.strip_prefix("--listen=") {
                    cfg.listen = val.trim().to_string();
                }
                idx += 1;
            }
            "--data-dir" => {
                let val = args
                    .get(idx + 1)
                    .ok_or_else(|| anyhow::anyhow!("--data-dir requires a directory path"))?;
                cfg.data_dir = PathBuf::from(val.trim());
                idx += 2;
            }
            arg if arg.starts_with("--data-dir=") => {
                if let Some(val) = arg.strip_prefix("--data-dir=") {
                    cfg.data_dir = PathBuf::from(val.trim());
                }
                idx += 1;
            }
            "--auth-mode" => {
                let val = args
                    .get(idx + 1)
                    .ok_or_else(|| anyhow::anyhow!("--auth-mode requires 'internal_token' or 'challenge'"))?;
                cfg.auth_mode = AuthMode::from_str(val)?;
                idx += 2;
            }
            arg if arg.starts_with("--auth-mode=") => {
                if let Some(val) = arg.strip_prefix("--auth-mode=") {
                    cfg.auth_mode = AuthMode::from_str(val)?;
                }
                idx += 1;
            }
            "--e2ee-required" => {
                cfg.e2ee_required = true;
                idx += 1;
            }
            "--verbose" | "-v" => {
                cfg.verbose = true;
                idx += 1;
            }
            unknown => bail!("unknown CLI option '{unknown}' (use --help for usage)"),
        }
    }

    cfg.validate()?;
    Ok(CliAction::Run(cfg))
}

pub fn cli_usage() -> &'static str {
    "Usage: teza-hub [OPTIONS]\n\
     \n\
     Options:\n\
       --config <PATH>            Load JSON HubConfig file\n\
       --listen <ADDR>            Bind address (default: 127.0.0.1:17880)\n\
       --data-dir <DIR>           Data directory for teza_hub.db and packages (default: teza-hub-data)\n\
       --auth-mode <MODE>         'internal_token' (default) or 'challenge'\n\
       --e2ee-required            Require E2EE envelopes for all GroupDB writes\n\
       -v, --verbose              Enable verbose request logging\n\
       -h, --help                 Show this help message\n\
     \n\
     Environment variables:\n\
       TEZA_HUB_LISTEN, TEZA_HUB_DATA_DIR, TEZA_HUB_AUTH_MODE,\n\
       TEZA_HUB_ADMIN_TOKEN, TEZA_HUB_E2EE_REQUIRED,\n\
       TEZA_HUB_ALLOWED_ORIGINS, TEZA_HUB_ALLOWED_HOSTS,\n\
       TEZA_HUB_STORE_MINISIGN_PUBKEY"
}
