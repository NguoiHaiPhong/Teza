//! `zalo-core` — Headless protocol, cryptography, session, and storage engine for `litechat`.
//!
//! Strictly decoupled from any GUI toolkit or local unauthenticated HTTP servers.

pub mod ai;
pub mod antigravity_acp;
pub mod chat;
pub mod crypto;
pub mod data_dir;
pub mod dpapi;
pub mod endpoints;
pub mod gdrive;
pub mod history_backup;
pub mod login;
pub mod media_vault;
pub mod param_cipher;
pub mod qr;
pub mod relay;
pub mod session;
pub mod socket;
pub mod store;
pub mod sync2;
pub mod sync2_media;
pub mod translate;
