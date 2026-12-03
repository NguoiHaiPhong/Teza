//! Constant-time Bearer token authentication, Challenge-Response group ownership verification,
//! role-based authorization, and audit helpers for `teza-hub`.

use std::fmt;

use anyhow::{anyhow, Result};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::json;

use crate::config::{AuthMode, HubConfig};
use crate::db::{now_ms, DbError, HubDb, HubGroup, HubUser};
use crate::package::{constant_time_sha256_eq, hex_encode, sha256_hex, validate_safe_identifier};

pub const MAX_BEARER_TOKEN_BYTES: usize = 512;
pub const SYSTEM_ADMIN_UID: &str = "system_admin";

#[derive(Debug)]
pub enum AuthError {
    Unauthorized(String),
    Forbidden(String),
    NotFound(String),
    Conflict(String),
    Expired(String),
    BadRequest(String),
    Internal(anyhow::Error),
}

impl fmt::Display for AuthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unauthorized(m)
            | Self::Forbidden(m)
            | Self::NotFound(m)
            | Self::Conflict(m)
            | Self::Expired(m)
            | Self::BadRequest(m) => f.write_str(m),
            Self::Internal(err) => write!(f, "{err:#}"),
        }
    }
}

impl std::error::Error for AuthError {}

impl From<DbError> for AuthError {
    fn from(err: DbError) -> Self {
        match err {
            DbError::NotFound(m) => Self::NotFound(m),
            DbError::Conflict(m) | DbError::Sha256Mismatch(m) | DbError::Sha256Immutable(m) => {
                Self::Conflict(m)
            }
            DbError::Expired(m) => Self::Expired(m),
            DbError::InvalidInput(m) => Self::BadRequest(m),
            DbError::Forbidden(m) => Self::Forbidden(m),
            DbError::Internal(e) => Self::Internal(e),
        }
    }
}

/// Hash a plaintext Bearer token using SHA-256 (lowercase 64-hex).
/// Plaintext tokens are never persisted in SQLite.
pub fn hash_token(plaintext_token: &str) -> String {
    sha256_hex(plaintext_token.as_bytes())
}

/// Constant-time check verifying a plaintext Bearer token against a stored SHA-256 hex hash.
pub fn verify_token_hash_constant_time(plaintext_token: &str, stored_hash_hex: &str) -> bool {
    let presented_hash = hash_token(plaintext_token);
    constant_time_sha256_eq(&presented_hash, stored_hash_hex)
}

/// Generate a cryptographically random 256-bit Bearer token with the given prefix.
pub fn generate_secure_token(prefix: &str) -> Result<String> {
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).map_err(|e| anyhow!("OS CSPRNG failure: {e}"))?;
    Ok(format!("{prefix}{}", URL_SAFE_NO_PAD.encode(raw)))
}

/// Generate a cryptographically random 128-bit one-time group ownership verification challenge code.
pub fn generate_challenge_code() -> Result<String> {
    let mut raw = [0u8; 16];
    getrandom::fill(&mut raw).map_err(|e| anyhow!("OS CSPRNG failure: {e}"))?;
    Ok(format!(
        "TEZA-HUB-VERIFY-{}",
        hex_encode(&raw).to_ascii_uppercase()
    ))
}

/// Safely extract a Bearer token from an HTTP `Authorization` header.
pub fn extract_bearer_token(auth_header: Option<&str>) -> Option<&str> {
    let raw = auth_header?.trim();
    let (scheme, rest) = raw.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let token = rest.trim();
    if token.is_empty()
        || token.len() > MAX_BEARER_TOKEN_BYTES
        || token.bytes().any(|b| b <= 0x20 || b == 0x7f)
    {
        return None;
    }
    Some(token)
}

/// Authenticate a request using `Authorization: Bearer <token>` against hashed tokens in `hub_users`.
pub fn authenticate_bearer(
    db: &HubDb,
    auth_header: Option<&str>,
) -> std::result::Result<HubUser, AuthError> {
    let Some(token) = extract_bearer_token(auth_header) else {
        return Err(AuthError::Unauthorized(
            "missing or malformed Authorization Bearer token".to_string(),
        ));
    };
    let presented_hash = hash_token(token);
    let candidate = db.find_user_by_token_hash(&presented_hash)?;
    match candidate {
        Some(user) if verify_token_hash_constant_time(token, &user.token_hash) => Ok(user),
        _ => Err(AuthError::Unauthorized("invalid bearer token".to_string())),
    }
}

/// Bootstrap the system admin account when `admin_bootstrap_token` is configured.
pub fn bootstrap_admin_if_configured(db: &HubDb, cfg: &HubConfig) -> Result<Option<HubUser>> {
    let Some(ref token) = cfg.admin_bootstrap_token else {
        return Ok(None);
    };
    let token_hash = hash_token(token);
    let user = db
        .upsert_user(SYSTEM_ADMIN_UID, "System Admin", &token_hash, true)
        .map_err(|e| anyhow!("failed to bootstrap system admin: {e}"))?;
    let _ = db.record_audit_log(
        SYSTEM_ADMIN_UID,
        None,
        "system.bootstrap_admin",
        &json!({ "uid": user.uid }),
    );
    Ok(Some(user))
}

/// Check whether `user` holds Group Admin privileges for `group`.
pub fn is_group_admin(user: &HubUser, group: Option<&HubGroup>, auth_mode: AuthMode) -> bool {
    if user.is_system_admin {
        return true;
    }
    let Some(grp) = group else {
        return false;
    };
    match auth_mode {
        AuthMode::Challenge => grp.is_verified() && grp.is_admin_uid(&user.uid),
        AuthMode::InternalToken => grp.is_admin_uid(&user.uid),
    }
}

/// Check whether `user` is an authorized member of `group_id`.
/// System admins, verified group owner, and group admins are implicitly members;
/// regular users MUST be explicitly listed in `group_members`.
pub fn is_group_member(
    db: &HubDb,
    user: &HubUser,
    group: Option<&HubGroup>,
    group_id: &str,
    auth_mode: AuthMode,
) -> std::result::Result<bool, AuthError> {
    if is_group_admin(user, group, auth_mode) {
        return Ok(true);
    }
    Ok(db.is_explicit_group_member(group_id, &user.uid)?)
}

/// Check whether `user` is permitted to initiate a group verification challenge.
/// Already-verified groups can only be re-challenged by existing group admins or a system admin.
pub fn can_initiate_group_challenge(
    user: &HubUser,
    group: Option<&HubGroup>,
    auth_mode: AuthMode,
) -> bool {
    match group {
        None => true,
        Some(grp) if !grp.is_verified() => true,
        Some(grp) => is_group_admin(user, Some(grp), auth_mode),
    }
}

#[derive(Debug, Clone)]
pub struct IssuedChallenge {
    pub group_id: String,
    pub challenge_code: String,
    pub expires_at: i64,
}

/// Create a 1-time group ownership verification challenge (storing only SHA-256 hash + requester UID)
/// and record an Audit Log entry.
pub fn issue_group_challenge(
    db: &HubDb,
    actor: &HubUser,
    group_id: &str,
    ttl_secs: i64,
    auth_mode: AuthMode,
) -> std::result::Result<IssuedChallenge, AuthError> {
    validate_safe_identifier(group_id, "group_id")
        .map_err(|e| AuthError::BadRequest(e.to_string()))?;

    let existing = db.get_group(group_id)?;
    if !can_initiate_group_challenge(actor, existing.as_ref(), auth_mode) {
        let _ = db.record_audit_log(
            &actor.uid,
            Some(group_id),
            "group.challenge.denied",
            &json!({ "reason": "group_already_verified" }),
        );
        return Err(AuthError::Forbidden(
            "group is already verified; only verified group admins or system admin may re-challenge"
                .to_string(),
        ));
    }

    let code = generate_challenge_code().map_err(AuthError::Internal)?;
    let code_hash = hash_token(&code);
    let now = now_ms();
    let expires_at = now + ttl_secs * 1_000;
    if let Err(err) = db.set_group_challenge(
        group_id,
        &code_hash,
        &actor.uid,
        expires_at,
        now,
        actor.is_system_admin,
    ) {
        let _ = db.record_audit_log(
            &actor.uid,
            Some(group_id),
            "group.challenge.denied",
            &json!({ "error": err.to_string() }),
        );
        return Err(err.into());
    }
    let _ = db.record_audit_log(
        &actor.uid,
        Some(group_id),
        "group.challenge.create",
        &json!({ "requester_uid": actor.uid, "expires_at": expires_at }),
    );
    Ok(IssuedChallenge {
        group_id: group_id.to_string(),
        challenge_code: code,
        expires_at,
    })
}

/// Verify and consume a 1-time group challenge, promoting owner/admins and writing an Audit Log entry.
#[allow(clippy::too_many_arguments)]
pub fn complete_group_challenge_verification(
    db: &HubDb,
    actor: &HubUser,
    group_id: &str,
    submitted_code: &str,
    requested_owner_uid: Option<&str>,
    requested_admin_uids: &[String],
    proof_message_id: Option<&str>,
) -> std::result::Result<HubGroup, AuthError> {
    validate_safe_identifier(group_id, "group_id")
        .map_err(|e| AuthError::BadRequest(e.to_string()))?;

    let code_trimmed = submitted_code.trim();
    if code_trimmed.is_empty() || code_trimmed.len() > 128 {
        return Err(AuthError::BadRequest(
            "challenge_code must be 1..=128 characters".to_string(),
        ));
    }

    let clean_requested_owner = match requested_owner_uid.map(str::trim).filter(|s| !s.is_empty()) {
        Some(uid) => {
            validate_safe_identifier(uid, "owner_uid")
                .map_err(|e| AuthError::BadRequest(e.to_string()))?;
            if uid != actor.uid && !actor.is_system_admin {
                let _ = db.record_audit_log(
                    &actor.uid,
                    Some(group_id),
                    "group.challenge.verify_denied",
                    &json!({ "reason": "owner_uid_mismatch", "requested_owner_uid": uid }),
                );
                return Err(AuthError::Forbidden(
                    "only system admin may verify a group on behalf of a different owner_uid"
                        .to_string(),
                ));
            }
            Some(uid.to_string())
        }
        None => None,
    };

    if requested_admin_uids.len() > 64 {
        return Err(AuthError::BadRequest(
            "admin_uids exceeds maximum of 64 entries".to_string(),
        ));
    }
    let mut clean_admins = Vec::with_capacity(requested_admin_uids.len());
    for uid in requested_admin_uids {
        let trimmed = uid.trim();
        validate_safe_identifier(trimmed, "admin_uid")
            .map_err(|e| AuthError::BadRequest(e.to_string()))?;
        clean_admins.push(trimmed.to_string());
    }

    let result = db.verify_and_consume_group_challenge(
        group_id,
        code_trimmed,
        &actor.uid,
        actor.is_system_admin,
        clean_requested_owner.as_deref(),
        &clean_admins,
        now_ms(),
    );

    match result {
        Ok(verified_group) => {
            let _ = db.record_audit_log(
                &actor.uid,
                Some(group_id),
                "group.challenge.verified",
                &json!({
                    "verified_owner_uid": verified_group.verified_owner_uid,
                    "admin_uids": verified_group.admin_uids,
                    "proof_message_id": proof_message_id,
                }),
            );
            Ok(verified_group)
        }
        Err(err) => {
            let _ = db.record_audit_log(
                &actor.uid,
                Some(group_id),
                "group.challenge.verify_failed",
                &json!({ "error": err.to_string() }),
            );
            Err(err.into())
        }
    }
}

/// Create a user in `hub_users` storing only the SHA-256 hash of its token; returns `(HubUser, plaintext_token)`.
pub fn provision_user(
    db: &HubDb,
    actor: &HubUser,
    uid: &str,
    display_name: &str,
    is_system_admin: bool,
    explicit_token: Option<&str>,
) -> std::result::Result<(HubUser, String), AuthError> {
    if !actor.is_system_admin {
        let _ = db.record_audit_log(
            &actor.uid,
            None,
            "admin.user.create_denied",
            &json!({ "target_uid": uid }),
        );
        return Err(AuthError::Forbidden(
            "system admin role is required to provision users".to_string(),
        ));
    }
    validate_safe_identifier(uid, "uid").map_err(|e| AuthError::BadRequest(e.to_string()))?;
    let name_trimmed = display_name.trim();
    if name_trimmed.is_empty() || name_trimmed.chars().count() > 128 {
        return Err(AuthError::BadRequest(
            "display_name must be 1..=128 characters".to_string(),
        ));
    }
    let token = match explicit_token {
        Some(t) => {
            if t.is_empty()
                || t.len() > MAX_BEARER_TOKEN_BYTES
                || t.bytes().any(|b| b <= 0x20 || b == 0x7f)
            {
                return Err(AuthError::BadRequest(
                    "invalid explicit token format".to_string(),
                ));
            }
            t.to_string()
        }
        None => generate_secure_token("tzh_").map_err(AuthError::Internal)?,
    };
    let token_hash = hash_token(&token);
    let user = db.upsert_user(uid, name_trimmed, &token_hash, is_system_admin)?;
    let _ = db.record_audit_log(
        &actor.uid,
        None,
        "admin.user.create",
        &json!({
            "uid": user.uid,
            "display_name": user.display_name,
            "is_system_admin": user.is_system_admin,
        }),
    );
    Ok((user, token))
}
