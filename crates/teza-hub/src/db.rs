//! SQLite WAL persistence layer (`teza_hub.db`) for `teza-hub`.

use std::fmt;
use std::path::Path;
use std::sync::Mutex;

use anyhow::{Context, Result};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

use crate::package::{constant_time_sha256_eq, normalize_sha256_hex, sha256_hex};

pub const BINDING_STATUS_PENDING: &str = "pending";
pub const BINDING_STATUS_APPROVED: &str = "approved";
pub const BINDING_STATUS_REJECTED: &str = "rejected";
pub const MAX_CHALLENGE_FAILED_ATTEMPTS: i64 = 5;

#[derive(Debug)]
pub enum DbError {
    NotFound(String),
    Conflict(String),
    Sha256Mismatch(String),
    Sha256Immutable(String),
    Expired(String),
    InvalidInput(String),
    Forbidden(String),
    Internal(anyhow::Error),
}

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound(m)
            | Self::Conflict(m)
            | Self::Sha256Mismatch(m)
            | Self::Sha256Immutable(m)
            | Self::Expired(m)
            | Self::InvalidInput(m)
            | Self::Forbidden(m) => f.write_str(m),
            Self::Internal(err) => write!(f, "{err:#}"),
        }
    }
}

impl std::error::Error for DbError {}

impl From<rusqlite::Error> for DbError {
    fn from(err: rusqlite::Error) -> Self {
        let msg = err.to_string();
        if msg.contains("approved binding sha256 is immutable") {
            return Self::Sha256Immutable(
                "approved group binding SHA-256 is immutable".to_string(),
            );
        }
        Self::Internal(anyhow::Error::new(err))
    }
}

impl From<anyhow::Error> for DbError {
    fn from(err: anyhow::Error) -> Self {
        Self::Internal(err)
    }
}

pub type DbResult<T> = std::result::Result<T, DbError>;

pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HubUser {
    pub uid: String,
    pub display_name: String,
    #[serde(skip_serializing)]
    pub token_hash: String,
    pub is_system_admin: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HubGroup {
    pub group_id: String,
    pub verified_owner_uid: String,
    pub admin_uids: Vec<String>,
    #[serde(skip_serializing)]
    pub challenge_code_hash: Option<String>,
    #[serde(skip_serializing)]
    pub challenge_requester_uid: Option<String>,
    #[serde(skip_serializing)]
    pub challenge_failed_attempts: i64,
    pub challenge_expires_at: Option<i64>,
    pub verified_at: Option<i64>,
}

impl HubGroup {
    pub fn is_verified(&self) -> bool {
        self.verified_at.is_some() && !self.verified_owner_uid.is_empty()
    }

    pub fn is_admin_uid(&self, uid: &str) -> bool {
        if !self.verified_owner_uid.is_empty() && self.verified_owner_uid == uid {
            return true;
        }
        self.admin_uids.iter().any(|a| a == uid)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorePackage {
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub minisign_sig: String,
    pub manifest_json: String,
    pub category: String,
    pub scope: String,
    #[serde(skip_serializing)]
    pub package_path: String,
    pub published_at: i64,
}

#[derive(Debug, Clone)]
pub struct NewStorePackage {
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub minisign_sig: String,
    pub manifest_json: String,
    pub category: String,
    pub scope: String,
    pub package_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroupBinding {
    pub group_id: String,
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub status: String,
    pub submitted_by: String,
    pub approved_by: Option<String>,
    pub reject_reason: Option<String>,
    pub manifest_json: String,
    #[serde(skip_serializing)]
    pub package_path: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct SubmitGroupBindingInput {
    pub group_id: String,
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub status: String,
    pub submitted_by: String,
    pub approved_by: Option<String>,
    pub manifest_json: String,
    pub package_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroupDbRecord {
    pub group_id: String,
    pub app_id: String,
    pub collection: String,
    pub record_id: String,
    pub payload_json: String,
    pub is_encrypted: bool,
    pub actor_uid: String,
    pub actor_name: String,
    pub updated_at: i64,
    pub deleted: bool,
}

#[derive(Debug, Clone)]
pub struct UpsertGroupDbInput {
    pub group_id: String,
    pub app_id: String,
    pub collection: String,
    pub record_id: String,
    pub payload_json: String,
    pub is_encrypted: bool,
    pub actor_uid: String,
    pub actor_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditLogEntry {
    pub id: i64,
    pub actor_uid: String,
    pub group_id: Option<String>,
    pub action: String,
    pub detail_json: String,
    pub created_at: i64,
}

pub struct HubDb {
    conn: Mutex<Connection>,
}

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS hub_users (
    uid TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    is_system_admin INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_groups (
    group_id TEXT PRIMARY KEY,
    verified_owner_uid TEXT NOT NULL DEFAULT '',
    admin_uids_json TEXT NOT NULL DEFAULT '[]',
    challenge_code_hash TEXT,
    challenge_requester_uid TEXT,
    challenge_failed_attempts INTEGER NOT NULL DEFAULT 0,
    challenge_expires_at INTEGER,
    verified_at INTEGER
);

CREATE TABLE IF NOT EXISTS group_members (
    group_id TEXT NOT NULL,
    uid TEXT NOT NULL,
    added_by TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, uid)
);
CREATE INDEX IF NOT EXISTS idx_group_members_uid
    ON group_members (uid);

CREATE TABLE IF NOT EXISTS store_packages (
    app_id TEXT NOT NULL,
    version TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    minisign_sig TEXT NOT NULL DEFAULT '',
    manifest_json TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'utility',
    scope TEXT NOT NULL DEFAULT 'personal',
    package_path TEXT NOT NULL,
    published_at INTEGER NOT NULL,
    PRIMARY KEY (app_id, version)
);
CREATE INDEX IF NOT EXISTS idx_store_packages_category_scope
    ON store_packages (category, scope, published_at DESC);

CREATE TABLE IF NOT EXISTS group_bindings (
    group_id TEXT NOT NULL,
    app_id TEXT NOT NULL,
    version TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    status TEXT NOT NULL,
    submitted_by TEXT NOT NULL,
    approved_by TEXT,
    reject_reason TEXT,
    manifest_json TEXT NOT NULL,
    package_path TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, app_id, version)
);
CREATE INDEX IF NOT EXISTS idx_group_bindings_group_status
    ON group_bindings (group_id, status, updated_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_group_bindings_approved_sha_immutable
BEFORE UPDATE ON group_bindings
WHEN OLD.status = 'approved' AND (NEW.sha256 != OLD.sha256 OR NEW.status != 'approved')
BEGIN
    SELECT RAISE(ABORT, 'approved binding sha256 is immutable');
END;

CREATE TABLE IF NOT EXISTS group_db_records (
    group_id TEXT NOT NULL,
    app_id TEXT NOT NULL,
    collection TEXT NOT NULL,
    record_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    is_encrypted INTEGER NOT NULL DEFAULT 0,
    actor_uid TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, app_id, collection, record_id)
);
CREATE INDEX IF NOT EXISTS idx_group_db_lookup
    ON group_db_records (group_id, app_id, collection, deleted, updated_at);
CREATE INDEX IF NOT EXISTS idx_group_db_cursor
    ON group_db_records (group_id, app_id, collection, deleted, updated_at, record_id);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_uid TEXT NOT NULL,
    group_id TEXT,
    action TEXT NOT NULL,
    detail_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_group_time
    ON audit_logs (group_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_time
    ON audit_logs (created_at DESC, id DESC);
"#;

impl HubDb {
    pub fn open(path: &Path) -> Result<Self> {
        // Ensure static sqlite3mc linkage is retained.
        let _sqlite_ver = teza_sqlite3mc::sqlite_version();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).with_context(|| {
                    format!("failed to create database directory {}", parent.display())
                })?;
            }
        }
        let conn = Connection::open(path)
            .with_context(|| format!("failed to open SQLite database {}", path.display()))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .context("failed to enable SQLite WAL journal_mode")?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .context("failed to set SQLite synchronous=NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .context("failed to enable SQLite foreign_keys")?;
        conn.pragma_update(None, "busy_timeout", 5000i64)
            .context("failed to set SQLite busy_timeout")?;
        conn.execute_batch(SCHEMA_SQL)
            .context("failed to initialize teza_hub SQLite schema")?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn lock_conn(&self) -> DbResult<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| DbError::Internal(anyhow::anyhow!("database mutex poisoned")))
    }

    pub fn journal_mode(&self) -> DbResult<String> {
        let conn = self.lock_conn()?;
        let mode: String = conn.pragma_query_value(None, "journal_mode", |row| row.get(0))?;
        Ok(mode)
    }

    // ------------------------------------------------------------------------
    // Users
    // ------------------------------------------------------------------------

    pub fn upsert_user(
        &self,
        uid: &str,
        display_name: &str,
        token_hash: &str,
        is_system_admin: bool,
    ) -> DbResult<HubUser> {
        let norm_hash = normalize_sha256_hex(token_hash)
            .map_err(|e| DbError::InvalidInput(e.to_string()))?;
        let ts = now_ms();
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO hub_users (uid, display_name, token_hash, is_system_admin, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(uid) DO UPDATE SET
                 display_name = excluded.display_name,
                 token_hash = excluded.token_hash,
                 is_system_admin = excluded.is_system_admin",
            params![uid, display_name, norm_hash, i64::from(is_system_admin), ts],
        )?;
        let user = conn.query_row(
            "SELECT uid, display_name, token_hash, is_system_admin, created_at
             FROM hub_users WHERE uid = ?1",
            params![uid],
            map_user_row,
        )?;
        Ok(user)
    }

    pub fn find_user_by_token_hash(&self, token_hash: &str) -> DbResult<Option<HubUser>> {
        let norm_hash = normalize_sha256_hex(token_hash)
            .map_err(|e| DbError::InvalidInput(e.to_string()))?;
        let conn = self.lock_conn()?;
        let user = conn
            .query_row(
                "SELECT uid, display_name, token_hash, is_system_admin, created_at
                 FROM hub_users WHERE token_hash = ?1",
                params![norm_hash],
                map_user_row,
            )
            .optional()?;
        Ok(user)
    }

    pub fn get_user(&self, uid: &str) -> DbResult<Option<HubUser>> {
        let conn = self.lock_conn()?;
        let user = conn
            .query_row(
                "SELECT uid, display_name, token_hash, is_system_admin, created_at
                 FROM hub_users WHERE uid = ?1",
                params![uid],
                map_user_row,
            )
            .optional()?;
        Ok(user)
    }

    // ------------------------------------------------------------------------
    // Groups & Challenge-Response Verification
    // ------------------------------------------------------------------------

    pub fn get_group(&self, group_id: &str) -> DbResult<Option<HubGroup>> {
        let conn = self.lock_conn()?;
        let grp = conn
            .query_row(
                "SELECT group_id, verified_owner_uid, admin_uids_json,
                        challenge_code_hash, challenge_requester_uid,
                        challenge_failed_attempts, challenge_expires_at, verified_at
                 FROM hub_groups WHERE group_id = ?1",
                params![group_id],
                map_group_row,
            )
            .optional()?;
        Ok(grp)
    }

    /// Atomically issue a one-time hashed challenge bound to `requester_uid`.
    /// Rejects overwriting an active unexpired challenge initiated by a different non-admin user.
    #[allow(clippy::too_many_arguments)]
    pub fn set_group_challenge(
        &self,
        group_id: &str,
        challenge_code_hash: &str,
        requester_uid: &str,
        expires_at_ms: i64,
        now_ts_ms: i64,
        actor_is_system_admin: bool,
    ) -> DbResult<HubGroup> {
        let norm_hash = normalize_sha256_hex(challenge_code_hash)
            .map_err(|e| DbError::InvalidInput(e.to_string()))?;
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let existing = tx
            .query_row(
                "SELECT group_id, verified_owner_uid, admin_uids_json,
                        challenge_code_hash, challenge_requester_uid,
                        challenge_failed_attempts, challenge_expires_at, verified_at
                 FROM hub_groups WHERE group_id = ?1",
                params![group_id],
                map_group_row,
            )
            .optional()?;

        if let Some(ref grp) = existing {
            if grp.is_verified() && !actor_is_system_admin && !grp.is_admin_uid(requester_uid) {
                return Err(DbError::Forbidden(
                    "group is already verified; only verified group admins or system admin may re-challenge"
                        .to_string(),
                ));
            }
            let has_active_challenge = grp.challenge_code_hash.is_some()
                && grp.challenge_expires_at.unwrap_or(0) > now_ts_ms;
            if has_active_challenge {
                let same_requester = grp.challenge_requester_uid.as_deref() == Some(requester_uid);
                let is_existing_admin = actor_is_system_admin
                    || (grp.is_verified() && grp.is_admin_uid(requester_uid));
                if !same_requester && !is_existing_admin {
                    return Err(DbError::Conflict(
                        "another user already has an active unexpired verification challenge for this group"
                            .to_string(),
                    ));
                }
            }
        }

        tx.execute(
            "INSERT INTO hub_groups
                (group_id, verified_owner_uid, admin_uids_json, challenge_code_hash,
                 challenge_requester_uid, challenge_failed_attempts, challenge_expires_at, verified_at)
             VALUES (?1, '', '[]', ?2, ?3, 0, ?4, NULL)
             ON CONFLICT(group_id) DO UPDATE SET
                 challenge_code_hash = excluded.challenge_code_hash,
                 challenge_requester_uid = excluded.challenge_requester_uid,
                 challenge_failed_attempts = 0,
                 challenge_expires_at = excluded.challenge_expires_at",
            params![group_id, norm_hash, requester_uid, expires_at_ms],
        )?;
        let grp = tx.query_row(
            "SELECT group_id, verified_owner_uid, admin_uids_json,
                    challenge_code_hash, challenge_requester_uid,
                    challenge_failed_attempts, challenge_expires_at, verified_at
             FROM hub_groups WHERE group_id = ?1",
            params![group_id],
            map_group_row,
        )?;
        tx.commit()?;
        Ok(grp)
    }

    /// Atomically verify and consume a one-time hashed group challenge code.
    /// Enforces requester binding, verified-group admin & owner transfer protection, TTL, and attempt lockout.
    #[allow(clippy::too_many_arguments)]
    pub fn verify_and_consume_group_challenge(
        &self,
        group_id: &str,
        submitted_code: &str,
        actor_uid: &str,
        actor_is_system_admin: bool,
        requested_owner_uid: Option<&str>,
        admin_uids: &[String],
        now_ts_ms: i64,
    ) -> DbResult<HubGroup> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing = tx
            .query_row(
                "SELECT group_id, verified_owner_uid, admin_uids_json,
                        challenge_code_hash, challenge_requester_uid,
                        challenge_failed_attempts, challenge_expires_at, verified_at
                 FROM hub_groups WHERE group_id = ?1",
                params![group_id],
                map_group_row,
            )
            .optional()?;

        let Some(group) = existing else {
            return Err(DbError::NotFound(format!(
                "no pending challenge for group '{group_id}'"
            )));
        };

        // Already-verified groups can NEVER be verified/taken over by a non-admin.
        if group.is_verified() && !actor_is_system_admin && !group.is_admin_uid(actor_uid) {
            return Err(DbError::Forbidden(
                "group is already verified; only verified group admins or system admin may verify"
                    .to_string(),
            ));
        }

        let Some(expected_hash) = group.challenge_code_hash.as_deref() else {
            return Err(DbError::Conflict(
                "no active one-time challenge code for this group".to_string(),
            ));
        };

        // Only the challenge initiator (or system admin) may complete verification.
        if !actor_is_system_admin && group.challenge_requester_uid.as_deref() != Some(actor_uid) {
            return Err(DbError::Forbidden(
                "only the user who initiated this challenge (or system admin) may verify it"
                    .to_string(),
            ));
        }

        let expires_at = group.challenge_expires_at.unwrap_or(0);
        if now_ts_ms > expires_at {
            // Expire & clear stale challenge so it cannot be replayed.
            tx.execute(
                "UPDATE hub_groups
                 SET challenge_code_hash = NULL,
                     challenge_requester_uid = NULL,
                     challenge_failed_attempts = 0,
                     challenge_expires_at = NULL
                 WHERE group_id = ?1",
                params![group_id],
            )?;
            tx.commit()?;
            return Err(DbError::Expired(
                "group verification challenge code has expired".to_string(),
            ));
        }

        // Resolve target owner_uid safely (preventing deputy takeover on already-verified groups).
        let final_owner_uid = if group.is_verified() {
            match requested_owner_uid {
                Some(req_owner) if req_owner != group.verified_owner_uid => {
                    if !actor_is_system_admin && actor_uid != group.verified_owner_uid {
                        return Err(DbError::Forbidden(
                            "only current group owner or system admin may transfer group ownership"
                                .to_string(),
                        ));
                    }
                    req_owner.to_string()
                }
                _ => group.verified_owner_uid.clone(),
            }
        } else {
            requested_owner_uid.unwrap_or(actor_uid).to_string()
        };

        // Constant-time comparison of SHA-256 hashes (plaintext challenge is never persisted).
        let submitted_hash = sha256_hex(submitted_code.trim().as_bytes());
        if !constant_time_sha256_eq(expected_hash, &submitted_hash) {
            let next_attempts = group.challenge_failed_attempts.saturating_add(1);
            if next_attempts >= MAX_CHALLENGE_FAILED_ATTEMPTS {
                tx.execute(
                    "UPDATE hub_groups
                     SET challenge_code_hash = NULL,
                         challenge_requester_uid = NULL,
                         challenge_failed_attempts = 0,
                         challenge_expires_at = NULL
                     WHERE group_id = ?1",
                    params![group_id],
                )?;
                tx.commit()?;
                return Err(DbError::Forbidden(
                    "challenge invalidated after maximum failed attempts".to_string(),
                ));
            }
            tx.execute(
                "UPDATE hub_groups SET challenge_failed_attempts = ?2 WHERE group_id = ?1",
                params![group_id, next_attempts],
            )?;
            tx.commit()?;
            return Err(DbError::Forbidden(
                "challenge code mismatch".to_string(),
            ));
        }

        let mut dedup_admins: Vec<String> = Vec::new();
        for uid in admin_uids {
            if !uid.is_empty() && uid != &final_owner_uid && !dedup_admins.contains(uid) {
                dedup_admins.push(uid.clone());
            }
        }
        let admins_json = serde_json::to_string(&dedup_admins)
            .map_err(|e| DbError::Internal(anyhow::Error::new(e)))?;

        tx.execute(
            "UPDATE hub_groups
             SET verified_owner_uid = ?2,
                 admin_uids_json = ?3,
                 challenge_code_hash = NULL,
                 challenge_requester_uid = NULL,
                 challenge_failed_attempts = 0,
                 challenge_expires_at = NULL,
                 verified_at = ?4
             WHERE group_id = ?1",
            params![group_id, final_owner_uid, admins_json, now_ts_ms],
        )?;
        let updated = tx.query_row(
            "SELECT group_id, verified_owner_uid, admin_uids_json,
                    challenge_code_hash, challenge_requester_uid,
                    challenge_failed_attempts, challenge_expires_at, verified_at
             FROM hub_groups WHERE group_id = ?1",
            params![group_id],
            map_group_row,
        )?;
        tx.commit()?;
        Ok(updated)
    }

    pub fn set_group_admins(
        &self,
        group_id: &str,
        owner_uid: &str,
        admin_uids: &[String],
    ) -> DbResult<HubGroup> {
        let ts = now_ms();
        let mut dedup_admins: Vec<String> = Vec::new();
        for uid in admin_uids {
            if !uid.is_empty() && uid != owner_uid && !dedup_admins.contains(uid) {
                dedup_admins.push(uid.clone());
            }
        }
        let admins_json = serde_json::to_string(&dedup_admins)
            .map_err(|e| DbError::Internal(anyhow::Error::new(e)))?;
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO hub_groups
                (group_id, verified_owner_uid, admin_uids_json, challenge_code_hash,
                 challenge_requester_uid, challenge_failed_attempts, challenge_expires_at, verified_at)
             VALUES (?1, ?2, ?3, NULL, NULL, 0, NULL, ?4)
             ON CONFLICT(group_id) DO UPDATE SET
                 verified_owner_uid = CASE
                     WHEN excluded.verified_owner_uid != '' THEN excluded.verified_owner_uid
                     ELSE hub_groups.verified_owner_uid
                 END,
                 admin_uids_json = excluded.admin_uids_json,
                 verified_at = COALESCE(hub_groups.verified_at, excluded.verified_at)",
            params![group_id, owner_uid, admins_json, ts],
        )?;
        let grp = conn.query_row(
            "SELECT group_id, verified_owner_uid, admin_uids_json,
                    challenge_code_hash, challenge_requester_uid,
                    challenge_failed_attempts, challenge_expires_at, verified_at
             FROM hub_groups WHERE group_id = ?1",
            params![group_id],
            map_group_row,
        )?;
        Ok(grp)
    }

    // ------------------------------------------------------------------------
    // Group Memberships (tenant isolation)
    // ------------------------------------------------------------------------

    pub fn is_explicit_group_member(&self, group_id: &str, uid: &str) -> DbResult<bool> {
        let conn = self.lock_conn()?;
        let found: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM group_members WHERE group_id = ?1 AND uid = ?2",
                params![group_id, uid],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    pub fn list_group_members(&self, group_id: &str) -> DbResult<Vec<String>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT uid FROM group_members WHERE group_id = ?1 ORDER BY uid ASC",
        )?;
        let rows = stmt
            .query_map(params![group_id], |row| row.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Atomically replace the explicit member list for `group_id`.
    pub fn set_group_members(
        &self,
        group_id: &str,
        member_uids: &[String],
        actor_uid: &str,
    ) -> DbResult<Vec<String>> {
        let ts = now_ms();
        let mut dedup: Vec<String> = Vec::with_capacity(member_uids.len());
        for uid in member_uids {
            if !uid.is_empty() && !dedup.contains(uid) {
                dedup.push(uid.clone());
            }
        }
        dedup.sort();
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("DELETE FROM group_members WHERE group_id = ?1", params![group_id])?;
        for uid in &dedup {
            tx.execute(
                "INSERT INTO group_members (group_id, uid, added_by, added_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![group_id, uid, actor_uid, ts],
            )?;
        }
        tx.commit()?;
        Ok(dedup)
    }

    /// Incrementally add and/or remove explicit members for `group_id`.
    pub fn update_group_members(
        &self,
        group_id: &str,
        add_uids: &[String],
        remove_uids: &[String],
        actor_uid: &str,
    ) -> DbResult<Vec<String>> {
        let ts = now_ms();
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        for uid in add_uids {
            tx.execute(
                "INSERT OR IGNORE INTO group_members (group_id, uid, added_by, added_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![group_id, uid, actor_uid, ts],
            )?;
        }
        for uid in remove_uids {
            tx.execute(
                "DELETE FROM group_members WHERE group_id = ?1 AND uid = ?2",
                params![group_id, uid],
            )?;
        }
        let current = {
            let mut stmt = tx.prepare(
                "SELECT uid FROM group_members WHERE group_id = ?1 ORDER BY uid ASC",
            )?;
            let mapped = stmt.query_map(params![group_id], |row| row.get::<_, String>(0))?;
            mapped.collect::<std::result::Result<Vec<_>, _>>()?
        };
        tx.commit()?;
        Ok(current)
    }

    // ------------------------------------------------------------------------
    // Store Packages
    // ------------------------------------------------------------------------

    pub fn publish_store_package(&self, input: NewStorePackage) -> DbResult<StorePackage> {
        let sha = normalize_sha256_hex(&input.sha256)
            .map_err(|e| DbError::InvalidInput(e.to_string()))?;
        let ts = now_ms();
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let existing: Option<String> = tx
            .query_row(
                "SELECT sha256 FROM store_packages WHERE app_id = ?1 AND version = ?2",
                params![input.app_id, input.version],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(existing_sha) = existing {
            if !constant_time_sha256_eq(&existing_sha, &sha) {
                return Err(DbError::Sha256Immutable(format!(
                    "store package {}@{} already exists with a different SHA-256",
                    input.app_id, input.version
                )));
            }
        }

        tx.execute(
            "INSERT INTO store_packages
                (app_id, version, sha256, minisign_sig, manifest_json, category, scope, package_path, published_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(app_id, version) DO UPDATE SET
                 minisign_sig = excluded.minisign_sig,
                 manifest_json = excluded.manifest_json,
                 category = excluded.category,
                 scope = excluded.scope,
                 package_path = excluded.package_path,
                 published_at = excluded.published_at",
            params![
                input.app_id,
                input.version,
                sha,
                input.minisign_sig,
                input.manifest_json,
                input.category,
                input.scope,
                input.package_path,
                ts
            ],
        )?;
        let pkg = tx.query_row(
            "SELECT app_id, version, sha256, minisign_sig, manifest_json, category, scope, package_path, published_at
             FROM store_packages WHERE app_id = ?1 AND version = ?2",
            params![input.app_id, input.version],
            map_store_package_row,
        )?;
        tx.commit()?;
        Ok(pkg)
    }

    pub fn get_store_package(&self, app_id: &str, version: &str) -> DbResult<Option<StorePackage>> {
        let conn = self.lock_conn()?;
        let pkg = conn
            .query_row(
                "SELECT app_id, version, sha256, minisign_sig, manifest_json, category, scope, package_path, published_at
                 FROM store_packages WHERE app_id = ?1 AND version = ?2",
                params![app_id, version],
                map_store_package_row,
            )
            .optional()?;
        Ok(pkg)
    }

    pub fn list_store_packages(
        &self,
        category_filter: Option<&str>,
        scope_filter: Option<&str>,
    ) -> DbResult<Vec<StorePackage>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT app_id, version, sha256, minisign_sig, manifest_json, category, scope, package_path, published_at
             FROM store_packages
             WHERE (?1 IS NULL OR category = ?1)
               AND (?2 IS NULL OR scope = ?2 OR scope = 'both')
             ORDER BY published_at DESC, app_id ASC, version DESC",
        )?;
        let rows = stmt
            .query_map(params![category_filter, scope_filter], map_store_package_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    // ------------------------------------------------------------------------
    // Group Bindings (with SHA-256 immutability enforcement)
    // ------------------------------------------------------------------------

    pub fn submit_group_binding(&self, input: SubmitGroupBindingInput) -> DbResult<GroupBinding> {
        let sha = normalize_sha256_hex(&input.sha256)
            .map_err(|e| DbError::InvalidInput(e.to_string()))?;
        let ts = now_ms();
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let existing = tx
            .query_row(
                "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by,
                        reject_reason, manifest_json, package_path, created_at, updated_at
                 FROM group_bindings
                 WHERE group_id = ?1 AND app_id = ?2 AND version = ?3",
                params![input.group_id, input.app_id, input.version],
                map_group_binding_row,
            )
            .optional()?;

        if let Some(prev) = existing {
            if prev.status == BINDING_STATUS_APPROVED {
                if !constant_time_sha256_eq(&prev.sha256, &sha) {
                    return Err(DbError::Sha256Immutable(format!(
                        "approved binding {}@{} in group {} is locked to SHA-256 {}",
                        input.app_id, input.version, input.group_id, prev.sha256
                    )));
                }
                if input.status != BINDING_STATUS_APPROVED {
                    return Err(DbError::Conflict(format!(
                        "binding {}@{} is already approved and cannot be downgraded to {}",
                        input.app_id, input.version, input.status
                    )));
                }
                // Idempotent admin re-submit of identical approved package.
                tx.commit()?;
                return Ok(prev);
            }

            tx.execute(
                "UPDATE group_bindings
                 SET sha256 = ?4,
                     status = ?5,
                     submitted_by = ?6,
                     approved_by = ?7,
                     reject_reason = NULL,
                     manifest_json = ?8,
                     package_path = ?9,
                     updated_at = ?10
                 WHERE group_id = ?1 AND app_id = ?2 AND version = ?3",
                params![
                    input.group_id,
                    input.app_id,
                    input.version,
                    sha,
                    input.status,
                    input.submitted_by,
                    input.approved_by,
                    input.manifest_json,
                    input.package_path,
                    ts
                ],
            )?;
        } else {
            tx.execute(
                "INSERT INTO group_bindings
                    (group_id, app_id, version, sha256, status, submitted_by, approved_by,
                     reject_reason, manifest_json, package_path, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9, ?10, ?10)",
                params![
                    input.group_id,
                    input.app_id,
                    input.version,
                    sha,
                    input.status,
                    input.submitted_by,
                    input.approved_by,
                    input.manifest_json,
                    input.package_path,
                    ts
                ],
            )?;
        }

        let binding = tx.query_row(
            "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by,
                    reject_reason, manifest_json, package_path, created_at, updated_at
             FROM group_bindings
             WHERE group_id = ?1 AND app_id = ?2 AND version = ?3",
            params![input.group_id, input.app_id, input.version],
            map_group_binding_row,
        )?;
        tx.commit()?;
        Ok(binding)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn review_group_binding(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
        expected_sha256: &str,
        approve: bool,
        reviewer_uid: &str,
        reject_reason: Option<&str>,
    ) -> DbResult<GroupBinding> {
        let norm_expected = normalize_sha256_hex(expected_sha256)
            .map_err(|e| DbError::InvalidInput(e.to_string()))?;
        let ts = now_ms();
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let existing = tx
            .query_row(
                "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by,
                        reject_reason, manifest_json, package_path, created_at, updated_at
                 FROM group_bindings
                 WHERE group_id = ?1 AND app_id = ?2 AND version = ?3",
                params![group_id, app_id, version],
                map_group_binding_row,
            )
            .optional()?;

        let Some(binding) = existing else {
            return Err(DbError::NotFound(format!(
                "group binding {}@{} not found in group {}",
                app_id, version, group_id
            )));
        };

        if !constant_time_sha256_eq(&binding.sha256, &norm_expected) {
            return Err(DbError::Sha256Mismatch(format!(
                "expected_sha256 does not match stored binding SHA-256 for {}@{}",
                app_id, version
            )));
        }

        if binding.status == BINDING_STATUS_APPROVED {
            if !approve {
                return Err(DbError::Sha256Immutable(format!(
                    "approved binding {}@{} cannot be downgraded via review; use DELETE to remove it",
                    app_id, version
                )));
            }
            // Idempotent re-approval of identical SHA-256 without mutating locked row.
            tx.commit()?;
            return Ok(binding);
        }

        let next_status = if approve {
            BINDING_STATUS_APPROVED
        } else {
            BINDING_STATUS_REJECTED
        };
        let approved_by_val: Option<&str> = if approve { Some(reviewer_uid) } else { None };
        let reason_clean: Option<String> = if approve {
            None
        } else {
            reject_reason
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(500).collect())
        };

        let changed = tx.execute(
            "UPDATE group_bindings
             SET status = ?5,
                 approved_by = ?6,
                 reject_reason = ?7,
                 updated_at = ?8
             WHERE group_id = ?1 AND app_id = ?2 AND version = ?3 AND sha256 = ?4",
            params![
                group_id,
                app_id,
                version,
                binding.sha256,
                next_status,
                approved_by_val,
                reason_clean,
                ts
            ],
        )?;
        if changed == 0 {
            return Err(DbError::Sha256Mismatch(
                "binding changed concurrently during review".to_string(),
            ));
        }

        let updated = tx.query_row(
            "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by,
                    reject_reason, manifest_json, package_path, created_at, updated_at
             FROM group_bindings
             WHERE group_id = ?1 AND app_id = ?2 AND version = ?3",
            params![group_id, app_id, version],
            map_group_binding_row,
        )?;
        tx.commit()?;
        Ok(updated)
    }

    pub fn get_group_binding(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
    ) -> DbResult<Option<GroupBinding>> {
        let conn = self.lock_conn()?;
        let binding = conn
            .query_row(
                "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by,
                        reject_reason, manifest_json, package_path, created_at, updated_at
                 FROM group_bindings
                 WHERE group_id = ?1 AND app_id = ?2 AND version = ?3",
                params![group_id, app_id, version],
                map_group_binding_row,
            )
            .optional()?;
        Ok(binding)
    }

    pub fn list_group_bindings(
        &self,
        group_id: &str,
        status_filter: Option<&str>,
    ) -> DbResult<Vec<GroupBinding>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by,
                    reject_reason, manifest_json, package_path, created_at, updated_at
             FROM group_bindings
             WHERE group_id = ?1 AND (?2 IS NULL OR status = ?2)
             ORDER BY updated_at DESC, app_id ASC, version DESC",
        )?;
        let rows = stmt
            .query_map(params![group_id, status_filter], map_group_binding_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn delete_group_bindings(
        &self,
        group_id: &str,
        app_id: &str,
        version_filter: Option<&str>,
    ) -> DbResult<Vec<GroupBinding>> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let removed: Vec<GroupBinding> = {
            let mut stmt = tx.prepare(
                "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by,
                        reject_reason, manifest_json, package_path, created_at, updated_at
                 FROM group_bindings
                 WHERE group_id = ?1 AND app_id = ?2 AND (?3 IS NULL OR version = ?3)",
            )?;
            let mapped = stmt.query_map(
                params![group_id, app_id, version_filter],
                map_group_binding_row,
            )?;
            mapped.collect::<std::result::Result<Vec<_>, _>>()?
        };
        if !removed.is_empty() {
            tx.execute(
                "DELETE FROM group_bindings
                 WHERE group_id = ?1 AND app_id = ?2 AND (?3 IS NULL OR version = ?3)",
                params![group_id, app_id, version_filter],
            )?;
        }
        tx.commit()?;
        Ok(removed)
    }

    // ------------------------------------------------------------------------
    // GroupDB Records
    // ------------------------------------------------------------------------

    pub fn upsert_group_db_record(&self, input: UpsertGroupDbInput) -> DbResult<GroupDbRecord> {
        let ts = now_ms();
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO group_db_records
                (group_id, app_id, collection, record_id, payload_json, is_encrypted,
                 actor_uid, actor_name, updated_at, deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0)
             ON CONFLICT(group_id, app_id, collection, record_id) DO UPDATE SET
                 payload_json = excluded.payload_json,
                 is_encrypted = excluded.is_encrypted,
                 actor_uid = excluded.actor_uid,
                 actor_name = excluded.actor_name,
                 updated_at = excluded.updated_at,
                 deleted = 0",
            params![
                input.group_id,
                input.app_id,
                input.collection,
                input.record_id,
                input.payload_json,
                i64::from(input.is_encrypted),
                input.actor_uid,
                input.actor_name,
                ts
            ],
        )?;
        let rec = conn.query_row(
            "SELECT group_id, app_id, collection, record_id, payload_json, is_encrypted,
                    actor_uid, actor_name, updated_at, deleted
             FROM group_db_records
             WHERE group_id = ?1 AND app_id = ?2 AND collection = ?3 AND record_id = ?4",
            params![input.group_id, input.app_id, input.collection, input.record_id],
            map_group_db_row,
        )?;
        Ok(rec)
    }

    pub fn get_group_db_record(
        &self,
        group_id: &str,
        app_id: &str,
        collection: &str,
        record_id: &str,
        include_deleted: bool,
    ) -> DbResult<Option<GroupDbRecord>> {
        let conn = self.lock_conn()?;
        let rec = conn
            .query_row(
                "SELECT group_id, app_id, collection, record_id, payload_json, is_encrypted,
                        actor_uid, actor_name, updated_at, deleted
                 FROM group_db_records
                 WHERE group_id = ?1 AND app_id = ?2 AND collection = ?3 AND record_id = ?4
                   AND (?5 = 1 OR deleted = 0)",
                params![
                    group_id,
                    app_id,
                    collection,
                    record_id,
                    i64::from(include_deleted)
                ],
                map_group_db_row,
            )
            .optional()?;
        Ok(rec)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn list_group_db_records(
        &self,
        group_id: &str,
        app_id: &str,
        collection: &str,
        since_ms: Option<i64>,
        include_deleted: bool,
        limit: usize,
        after_updated_at: Option<i64>,
        after_record_id: Option<&str>,
    ) -> DbResult<Vec<GroupDbRecord>> {
        let capped_limit = limit.clamp(1, 1_000) as i64;
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT group_id, app_id, collection, record_id, payload_json, is_encrypted,
                    actor_uid, actor_name, updated_at, deleted
             FROM group_db_records
             WHERE group_id = ?1 AND app_id = ?2 AND collection = ?3
               AND (?4 IS NULL OR updated_at >= ?4)
               AND (?5 = 1 OR deleted = 0)
               AND (?7 IS NULL OR updated_at > ?7 OR (?8 IS NOT NULL AND updated_at = ?7 AND record_id > ?8))
             ORDER BY updated_at ASC, record_id ASC
             LIMIT ?6",
        )?;
        let rows = stmt
            .query_map(
                params![
                    group_id,
                    app_id,
                    collection,
                    since_ms,
                    i64::from(include_deleted),
                    capped_limit,
                    after_updated_at,
                    after_record_id
                ],
                map_group_db_row,
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn delete_group_db_record(
        &self,
        group_id: &str,
        app_id: &str,
        collection: &str,
        record_id: &str,
        actor_uid: &str,
        actor_name: &str,
    ) -> DbResult<Option<GroupDbRecord>> {
        let ts = now_ms();
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE group_db_records
             SET deleted = 1,
                 actor_uid = ?5,
                 actor_name = ?6,
                 updated_at = ?7
             WHERE group_id = ?1 AND app_id = ?2 AND collection = ?3 AND record_id = ?4",
            params![
                group_id,
                app_id,
                collection,
                record_id,
                actor_uid,
                actor_name,
                ts
            ],
        )?;
        if changed == 0 {
            tx.commit()?;
            return Ok(None);
        }
        let rec = tx.query_row(
            "SELECT group_id, app_id, collection, record_id, payload_json, is_encrypted,
                    actor_uid, actor_name, updated_at, deleted
             FROM group_db_records
             WHERE group_id = ?1 AND app_id = ?2 AND collection = ?3 AND record_id = ?4",
            params![group_id, app_id, collection, record_id],
            map_group_db_row,
        )?;
        tx.commit()?;
        Ok(Some(rec))
    }

    // ------------------------------------------------------------------------
    // Audit Logs
    // ------------------------------------------------------------------------

    pub fn record_audit_log(
        &self,
        actor_uid: &str,
        group_id: Option<&str>,
        action: &str,
        detail: &serde_json::Value,
    ) -> DbResult<AuditLogEntry> {
        let ts = now_ms();
        let detail_json = serde_json::to_string(detail)
            .map_err(|e| DbError::Internal(anyhow::Error::new(e)))?;
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO audit_logs (actor_uid, group_id, action, detail_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![actor_uid, group_id, action, detail_json, ts],
        )?;
        let id = conn.last_insert_rowid();
        Ok(AuditLogEntry {
            id,
            actor_uid: actor_uid.to_string(),
            group_id: group_id.map(ToString::to_string),
            action: action.to_string(),
            detail_json,
            created_at: ts,
        })
    }

    pub fn list_audit_logs(
        &self,
        group_id: Option<&str>,
        limit: usize,
    ) -> DbResult<Vec<AuditLogEntry>> {
        let capped = limit.clamp(1, 200) as i64;
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, actor_uid, group_id, action, detail_json, created_at
             FROM audit_logs
             WHERE (?1 IS NULL OR group_id = ?1)
             ORDER BY created_at DESC, id DESC
             LIMIT ?2",
        )?;
        let rows = stmt
            .query_map(params![group_id, capped], |row| {
                Ok(AuditLogEntry {
                    id: row.get(0)?,
                    actor_uid: row.get(1)?,
                    group_id: row.get(2)?,
                    action: row.get(3)?,
                    detail_json: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }
}

fn map_user_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<HubUser> {
    Ok(HubUser {
        uid: row.get(0)?,
        display_name: row.get(1)?,
        token_hash: row.get(2)?,
        is_system_admin: row.get::<_, i64>(3)? != 0,
        created_at: row.get(4)?,
    })
}

fn map_group_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<HubGroup> {
    let raw_admins: String = row.get(2)?;
    let admin_uids: Vec<String> = serde_json::from_str(&raw_admins).unwrap_or_default();
    Ok(HubGroup {
        group_id: row.get(0)?,
        verified_owner_uid: row.get(1)?,
        admin_uids,
        challenge_code_hash: row.get(3)?,
        challenge_requester_uid: row.get(4)?,
        challenge_failed_attempts: row.get(5)?,
        challenge_expires_at: row.get(6)?,
        verified_at: row.get(7)?,
    })
}

fn map_store_package_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StorePackage> {
    Ok(StorePackage {
        app_id: row.get(0)?,
        version: row.get(1)?,
        sha256: row.get(2)?,
        minisign_sig: row.get(3)?,
        manifest_json: row.get(4)?,
        category: row.get(5)?,
        scope: row.get(6)?,
        package_path: row.get(7)?,
        published_at: row.get(8)?,
    })
}

fn map_group_binding_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GroupBinding> {
    Ok(GroupBinding {
        group_id: row.get(0)?,
        app_id: row.get(1)?,
        version: row.get(2)?,
        sha256: row.get(3)?,
        status: row.get(4)?,
        submitted_by: row.get(5)?,
        approved_by: row.get(6)?,
        reject_reason: row.get(7)?,
        manifest_json: row.get(8)?,
        package_path: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

fn map_group_db_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GroupDbRecord> {
    Ok(GroupDbRecord {
        group_id: row.get(0)?,
        app_id: row.get(1)?,
        collection: row.get(2)?,
        record_id: row.get(3)?,
        payload_json: row.get(4)?,
        is_encrypted: row.get::<_, i64>(5)? != 0,
        actor_uid: row.get(6)?,
        actor_name: row.get(7)?,
        updated_at: row.get(8)?,
        deleted: row.get::<_, i64>(9)? != 0,
    })
}
