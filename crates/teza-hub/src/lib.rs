//! Standalone Teza Mini Apps Hub server library.
//!
//! Provides:
//! - Store & Package Registry API (`/v1/store/*`) with SHA-256 and optional Minisign verification
//! - Group Mini App Approval workflow (`/v1/groups/{gid}/apps/*`) with immutable SHA-256 locking
//!   and Challenge-Response 1-time group ownership verification (`/v1/groups/{gid}/challenge|verify`)
//! - Realtime GroupDB storage (`/v1/groups/{gid}/db/*` + `/v1/ws`) supporting both plaintext JSON
//!   and zero-knowledge E2EE ciphertext envelopes

pub mod auth;
pub mod config;
pub mod db;
pub mod package;
pub mod server;

#[cfg(test)]
mod tests;
