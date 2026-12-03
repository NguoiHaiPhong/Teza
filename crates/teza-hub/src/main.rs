//! Standalone CLI entrypoint for `teza-hub`.

use std::net::SocketAddr;

use anyhow::Result;
use teza_hub::config::{cli_usage, parse_config_from_args_and_env, CliAction};
use teza_hub::server::run_hub_server_until_ctrl_c;

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let cfg = match parse_config_from_args_and_env(&args, |key| std::env::var(key).ok())? {
        CliAction::ShowHelp => {
            println!("{}", cli_usage());
            return Ok(());
        }
        CliAction::Run(cfg) => cfg,
    };

    if let Ok(addr) = cfg.listen.parse::<SocketAddr>() {
        if !addr.ip().is_loopback() {
            eprintln!(
                "[WARN] teza-hub is binding to non-loopback address {}; terminate TLS via a reverse proxy (Caddy/Nginx) before exposing beyond a trusted LAN.",
                addr
            );
        }
    }
    if let Some(ref tok) = cfg.admin_bootstrap_token {
        if tok.len() < 24 {
            eprintln!(
                "[WARN] admin_bootstrap_token is shorter than 24 characters; use a high-entropy random token in production."
            );
        }
    }

    run_hub_server_until_ctrl_c(cfg).await
}
