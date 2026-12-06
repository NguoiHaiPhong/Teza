use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64_URL, Engine};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::fmt;

use super::{api_audit_aad, api_idem_aad, generate_prefixed_id, MessageStore};
use crate::chat::parser::normalize_ts_ms;

const API_AUDIT_LOG_MAX_ROWS: i64 = 500;
const API_IDEMPOTENCY_RETENTION_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiClientDto {
    pub id: String,
    pub name: String,
    pub token_prefix: String,
    pub scopes: Vec<String>,
    #[serde(default)]
    pub allowed_thread_ids: Vec<String>,
    #[serde(default)]
    pub allowed_attachment_roots: Vec<String>,
    pub rate_limit_per_min: u32,
    pub enabled: bool,
    pub created_at: i64,
    pub last_used_at: i64,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreatedApiClientDto {
    pub client: ApiClientDto,
    pub raw_token: String,
}

impl fmt::Debug for CreatedApiClientDto {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CreatedApiClientDto")
            .field("client", &self.client)
            .field("raw_token", &"[REDACTED]")
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiAuditLogDto {
    pub id: i64,
    pub client_id: String,
    pub client_name: String,
    pub method: String,
    pub path: String,
    pub target_thread_id: String,
    pub status_code: u16,
    pub outcome: String,
    pub detail: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiIdempotencyRecord {
    pub status_code: u16,
    pub response_json: String,
    #[serde(default)]
    pub request_hash: String,
}


/// Computes the SHA-256 lowercase hex digest of a raw Local Automation API token.
pub fn hash_api_token(raw_token: &str) -> String {
    let mut hasher = <Sha256 as sha2::Digest>::new();
    sha2::Digest::update(&mut hasher, raw_token.as_bytes());
    let digest = sha2::Digest::finalize(hasher);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(out, "{b:02x}");
    }
    out
}

/// Generates a cryptographically random Local Automation API token (`teza_` + 32 random bytes base64url).
pub fn generate_api_token() -> Result<String> {
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).context("Không tạo được token ngẫu nhiên CSPRNG")?;
    Ok(format!("teza_{}", B64_URL.encode(raw)))
}


fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}


fn sanitize_api_scopes(scopes: &[String]) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for raw in scopes {
        let s = raw.trim().to_ascii_lowercase();
        if s.is_empty() {
            continue;
        }
        let canonical = match s.as_str() {
            "send" => "send",
            "schedule" => "schedule",
            "read_threads" => "read_threads",
            other => bail!("Quyền API không hợp lệ: {other}"),
        };
        if !out.iter().any(|x| x == canonical) {
            out.push(canonical.to_string());
        }
    }
    if out.is_empty() {
        bail!("Cần chọn ít nhất một quyền (scope) cho ứng dụng API");
    }
    Ok(out)
}

pub(super) fn sanitize_allowed_thread_ids(ids: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in ids {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !out.iter().any(|x| x == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    out
}

pub fn sanitize_allowed_attachment_roots(roots: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in roots {
        let trimmed = raw.trim().trim_matches('"').trim();
        if trimmed.is_empty() || trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
            continue;
        }
        let path = std::path::Path::new(trimmed);
        if !path.is_absolute() {
            continue;
        }
        let already = out.iter().any(|existing| {
            #[cfg(target_os = "windows")]
            {
                existing.eq_ignore_ascii_case(trimmed)
            }
            #[cfg(not(target_os = "windows"))]
            {
                existing == trimmed
            }
        });
        if !already {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn sanitize_rate_limit_per_min(raw: u32) -> u32 {
    if raw == 0 {
        20
    } else {
        raw.clamp(1, 600)
    }
}


impl MessageStore {
    // -------------------------------------------------------------------------
    // Item 3: Local Automation API Clients, Audit Logs & Idempotency
    // -------------------------------------------------------------------------

    fn decode_api_client_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ApiClientDto> {
        let id: String = row.get(0)?;
        let name: String = row.get(1)?;
        let token_prefix: String = row.get(2)?;
        let scopes_csv: String = row.get(3)?;
        let allowed_json: String = row.get(4)?;
        let rate_limit_per_min: i64 = row.get(5)?;
        let enabled: i64 = row.get(6)?;
        let created_at: i64 = row.get(7)?;
        let last_used_at: i64 = row.get(8)?;
        let allowed_roots_json: String = row.get(9)?;

        let scopes = scopes_csv
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        let allowed_thread_ids: Vec<String> =
            serde_json::from_str(&allowed_json).unwrap_or_default();
        let allowed_attachment_roots: Vec<String> =
            serde_json::from_str(&allowed_roots_json).unwrap_or_default();

        Ok(ApiClientDto {
            id,
            name,
            token_prefix,
            scopes,
            allowed_thread_ids,
            allowed_attachment_roots,
            rate_limit_per_min: rate_limit_per_min.max(1) as u32,
            enabled: enabled != 0,
            created_at,
            last_used_at,
        })
    }

    fn get_api_client_by_id(&self, id: &str) -> Result<Option<ApiClientDto>> {
        let client = self
            .conn
            .query_row(
                "SELECT id, name, token_prefix, scopes, allowed_thread_ids_json,
                        rate_limit_per_min, enabled, created_at, last_used_at,
                        allowed_attachment_roots_json
                 FROM api_clients
                 WHERE id = ?1
                 LIMIT 1",
                params![id],
                Self::decode_api_client_row,
            )
            .optional()?;
        Ok(client)
    }

    pub fn create_api_client(
        &self,
        name: &str,
        scopes: &[String],
        allowed_thread_ids: &[String],
        rate_limit_per_min: u32,
    ) -> Result<CreatedApiClientDto> {
        self.create_api_client_with_attachment_roots(
            name,
            scopes,
            allowed_thread_ids,
            &[],
            rate_limit_per_min,
        )
    }

    pub fn create_api_client_with_attachment_roots(
        &self,
        name: &str,
        scopes: &[String],
        allowed_thread_ids: &[String],
        allowed_attachment_roots: &[String],
        rate_limit_per_min: u32,
    ) -> Result<CreatedApiClientDto> {
        let clean_name = name.trim();
        if clean_name.is_empty() {
            bail!("Tên ứng dụng API không được để trống");
        }
        if clean_name.chars().count() > 100 {
            bail!("Tên ứng dụng API tối đa 100 ký tự");
        }
        let clean_scopes = sanitize_api_scopes(scopes)?;
        let clean_allowed = sanitize_allowed_thread_ids(allowed_thread_ids);
        let clean_roots = sanitize_allowed_attachment_roots(allowed_attachment_roots);
        let rate_limit = sanitize_rate_limit_per_min(rate_limit_per_min);

        let id = generate_prefixed_id("client")?;
        let raw_token = generate_api_token()?;
        let token_hash = hash_api_token(&raw_token);
        let token_prefix: String = raw_token.chars().take(12).collect();
        let scopes_csv = clean_scopes.join(",");
        let allowed_json = serde_json::to_string(&clean_allowed)?;
        let allowed_roots_json = serde_json::to_string(&clean_roots)?;
        let now_ms = Utc::now().timestamp_millis();

        self.conn.execute(
            "INSERT INTO api_clients (
                id, name, token_hash, token_prefix, scopes, allowed_thread_ids_json,
                allowed_attachment_roots_json, rate_limit_per_min, enabled, created_at, last_used_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, 0)",
            params![
                id,
                clean_name,
                token_hash,
                token_prefix,
                scopes_csv,
                allowed_json,
                allowed_roots_json,
                i64::from(rate_limit),
                now_ms,
            ],
        )?;

        Ok(CreatedApiClientDto {
            client: ApiClientDto {
                id,
                name: clean_name.to_string(),
                token_prefix,
                scopes: clean_scopes,
                allowed_thread_ids: clean_allowed,
                allowed_attachment_roots: clean_roots,
                rate_limit_per_min: rate_limit,
                enabled: true,
                created_at: now_ms,
                last_used_at: 0,
            },
            raw_token,
        })
    }

    pub fn list_api_clients(&self) -> Result<Vec<ApiClientDto>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, token_prefix, scopes, allowed_thread_ids_json,
                    rate_limit_per_min, enabled, created_at, last_used_at,
                    allowed_attachment_roots_json
             FROM api_clients
             ORDER BY created_at DESC, id DESC",
        )?;
        let out = stmt
            .query_map([], Self::decode_api_client_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(out)
    }

    pub fn update_api_client(
        &self,
        id: &str,
        enabled: Option<bool>,
        scopes: Option<&[String]>,
        allowed_thread_ids: Option<&[String]>,
        rate_limit_per_min: Option<u32>,
    ) -> Result<Option<ApiClientDto>> {
        self.update_api_client_with_attachment_roots(
            id,
            enabled,
            scopes,
            allowed_thread_ids,
            None,
            rate_limit_per_min,
        )
    }

    pub fn update_api_client_with_attachment_roots(
        &self,
        id: &str,
        enabled: Option<bool>,
        scopes: Option<&[String]>,
        allowed_thread_ids: Option<&[String]>,
        allowed_attachment_roots: Option<&[String]>,
        rate_limit_per_min: Option<u32>,
    ) -> Result<Option<ApiClientDto>> {
        let Some(mut cur) = self.get_api_client_by_id(id)? else {
            return Ok(None);
        };
        if let Some(v) = enabled {
            cur.enabled = v;
        }
        if let Some(sc) = scopes {
            cur.scopes = sanitize_api_scopes(sc)?;
        }
        if let Some(ids) = allowed_thread_ids {
            cur.allowed_thread_ids = sanitize_allowed_thread_ids(ids);
        }
        if let Some(roots) = allowed_attachment_roots {
            cur.allowed_attachment_roots = sanitize_allowed_attachment_roots(roots);
        }
        if let Some(rl) = rate_limit_per_min {
            cur.rate_limit_per_min = sanitize_rate_limit_per_min(rl);
        }

        let scopes_csv = cur.scopes.join(",");
        let allowed_json = serde_json::to_string(&cur.allowed_thread_ids)?;
        let allowed_roots_json = serde_json::to_string(&cur.allowed_attachment_roots)?;
        let affected = self.conn.execute(
            "UPDATE api_clients
             SET enabled = ?2,
                 scopes = ?3,
                 allowed_thread_ids_json = ?4,
                 allowed_attachment_roots_json = ?5,
                 rate_limit_per_min = ?6
             WHERE id = ?1",
            params![
                cur.id,
                cur.enabled as i64,
                scopes_csv,
                allowed_json,
                allowed_roots_json,
                i64::from(cur.rate_limit_per_min),
            ],
        )?;
        if affected == 0 {
            return Ok(None);
        }
        Ok(Some(cur))
    }

    pub fn delete_api_client(&self, id: &str) -> Result<bool> {
        self.conn.execute_batch("BEGIN IMMEDIATE;")?;
        let res = (|| -> Result<bool> {
            self.conn.execute(
                "DELETE FROM api_idempotency WHERE client_id = ?1",
                params![id],
            )?;
            let affected = self
                .conn
                .execute("DELETE FROM api_clients WHERE id = ?1", params![id])?;
            Ok(affected > 0)
        })();
        match res {
            Ok(deleted) => {
                self.conn.execute_batch("COMMIT;")?;
                Ok(deleted)
            }
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    /// Verifies a raw Bearer token via SHA-256 hash lookup + constant-time hash comparison,
    /// ensures `enabled == 1`, and updates `last_used_at`.
    pub fn verify_api_token(&self, raw_token: &str, now_ms: i64) -> Result<Option<ApiClientDto>> {
        if raw_token.is_empty() || raw_token != raw_token.trim() {
            return Ok(None);
        }
        let candidate_hash = hash_api_token(raw_token);
        let row: Option<(String, ApiClientDto)> = self
            .conn
            .query_row(
                "SELECT id, name, token_prefix, scopes, allowed_thread_ids_json,
                        rate_limit_per_min, enabled, created_at, last_used_at,
                        allowed_attachment_roots_json, token_hash
                 FROM api_clients
                 WHERE token_hash = ?1
                 LIMIT 1",
                params![&candidate_hash],
                |r| {
                    let stored_hash: String = r.get(10)?;
                    let dto = Self::decode_api_client_row(r)?;
                    Ok((stored_hash, dto))
                },
            )
            .optional()?;
        let Some((stored_hash, mut client)) = row else {
            return Ok(None);
        };
        if !constant_time_eq(stored_hash.as_bytes(), candidate_hash.as_bytes()) || !client.enabled {
            return Ok(None);
        }
        let now_ms = normalize_ts_ms(now_ms);
        let next_last_used = client.last_used_at.max(now_ms);
        self.conn.execute(
            "UPDATE api_clients SET last_used_at = MAX(last_used_at, ?2) WHERE id = ?1",
            params![&client.id, next_last_used],
        )?;
        client.last_used_at = next_last_used;
        Ok(Some(client))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn append_api_audit_log(
        &self,
        client_id: &str,
        client_name: &str,
        method: &str,
        path: &str,
        target_thread_id: &str,
        status_code: u16,
        outcome: &str,
        detail: &str,
        now_ms: i64,
    ) -> Result<ApiAuditLogDto> {
        let now_ms = normalize_ts_ms(now_ms);
        self.conn.execute_batch("BEGIN IMMEDIATE;")?;
        let res = (|| -> Result<ApiAuditLogDto> {
            self.conn.execute(
                "INSERT INTO api_audit_logs (
                    client_id, client_name, method, path, target_thread_id,
                    status_code, outcome, detail, created_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '', ?8)",
                params![
                    client_id,
                    client_name,
                    method,
                    path,
                    target_thread_id,
                    i64::from(status_code),
                    outcome,
                    now_ms,
                ],
            )?;
            let id = self.conn.last_insert_rowid();
            let enc_detail = self.cipher.encrypt_str(&api_audit_aad(id), detail)?;
            self.conn.execute(
                "UPDATE api_audit_logs SET detail = ?2 WHERE id = ?1",
                params![id, enc_detail],
            )?;
            self.conn.execute(
                "DELETE FROM api_audit_logs
                 WHERE id NOT IN (
                     SELECT id FROM api_audit_logs
                     ORDER BY created_at DESC, id DESC
                     LIMIT ?1
                 )",
                params![API_AUDIT_LOG_MAX_ROWS],
            )?;
            Ok(ApiAuditLogDto {
                id,
                client_id: client_id.to_string(),
                client_name: client_name.to_string(),
                method: method.to_string(),
                path: path.to_string(),
                target_thread_id: target_thread_id.to_string(),
                status_code,
                outcome: outcome.to_string(),
                detail: detail.to_string(),
                created_at: now_ms,
            })
        })();
        match res {
            Ok(dto) => {
                self.conn.execute_batch("COMMIT;")?;
                Ok(dto)
            }
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn list_api_audit_logs(&self, limit: usize) -> Result<Vec<ApiAuditLogDto>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let safe_limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let mut stmt = self.conn.prepare(
            "SELECT id, client_id, client_name, method, path, target_thread_id,
                    status_code, outcome, detail, created_at
             FROM api_audit_logs
             ORDER BY created_at DESC, id DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![safe_limit], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, i64>(9)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                client_id,
                client_name,
                method,
                path,
                target_thread_id,
                status_code,
                outcome,
                enc_detail,
                created_at,
            ) = row?;
            let detail = self
                .cipher
                .decrypt_or_legacy(&api_audit_aad(id), &enc_detail)?;
            out.push(ApiAuditLogDto {
                id,
                client_id,
                client_name,
                method,
                path,
                target_thread_id,
                status_code: u16::try_from(status_code).unwrap_or(0),
                outcome,
                detail,
                created_at,
            });
        }
        Ok(out)
    }

    pub fn clear_api_audit_logs(&self) -> Result<usize> {
        let affected = self.conn.execute("DELETE FROM api_audit_logs", [])?;
        Ok(affected)
    }

    pub fn get_api_idempotency_record(
        &self,
        client_id: &str,
        idem_key: &str,
        ttl_ms: i64,
        now_ms: i64,
    ) -> Result<Option<ApiIdempotencyRecord>> {
        if client_id.trim().is_empty() || idem_key.trim().is_empty() {
            return Ok(None);
        }
        let now_ms = normalize_ts_ms(now_ms);
        let row: Option<(i64, String, String, i64)> = self
            .conn
            .query_row(
                "SELECT status_code, response_json, request_hash, created_at
                 FROM api_idempotency
                 WHERE client_id = ?1 AND idem_key = ?2
                 LIMIT 1",
                params![client_id, idem_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((status_code, enc_response, request_hash, created_at)) = row else {
            return Ok(None);
        };
        if ttl_ms <= 0 || now_ms.saturating_sub(created_at) > ttl_ms {
            let _ = self.conn.execute(
                "DELETE FROM api_idempotency WHERE client_id = ?1 AND idem_key = ?2",
                params![client_id, idem_key],
            );
            return Ok(None);
        }
        let response_json = self
            .cipher
            .decrypt_str(&api_idem_aad(client_id, idem_key), &enc_response)?;
        Ok(Some(ApiIdempotencyRecord {
            status_code: u16::try_from(status_code).unwrap_or(200),
            response_json,
            request_hash,
        }))
    }

    pub fn get_api_idempotency(
        &self,
        client_id: &str,
        idem_key: &str,
        ttl_ms: i64,
        now_ms: i64,
    ) -> Result<Option<(u16, String)>> {
        Ok(self
            .get_api_idempotency_record(client_id, idem_key, ttl_ms, now_ms)?
            .map(|r| (r.status_code, r.response_json)))
    }

    pub fn put_api_idempotency_with_hash(
        &self,
        client_id: &str,
        idem_key: &str,
        status_code: u16,
        response_json: &str,
        request_hash: &str,
        now_ms: i64,
    ) -> Result<()> {
        if client_id.trim().is_empty() || idem_key.trim().is_empty() {
            bail!("client_id và idem_key không được để trống");
        }
        if idem_key.len() > 128 {
            bail!("idem_key tối đa 128 ký tự");
        }
        let now_ms = normalize_ts_ms(now_ms);
        let enc_response = self
            .cipher
            .encrypt_str(&api_idem_aad(client_id, idem_key), response_json)?;
        let clean_hash = request_hash.trim();
        let prune_cutoff = now_ms.saturating_sub(API_IDEMPOTENCY_RETENTION_MS);

        self.conn.execute_batch("BEGIN IMMEDIATE;")?;
        let res = (|| -> Result<()> {
            self.conn.execute(
                "INSERT OR REPLACE INTO api_idempotency (
                    client_id, idem_key, status_code, response_json, request_hash, created_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    client_id,
                    idem_key,
                    i64::from(status_code),
                    enc_response,
                    clean_hash,
                    now_ms,
                ],
            )?;
            self.conn.execute(
                "DELETE FROM api_idempotency WHERE created_at < ?1",
                params![prune_cutoff],
            )?;
            Ok(())
        })();
        match res {
            Ok(()) => {
                self.conn.execute_batch("COMMIT;")?;
                Ok(())
            }
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn put_api_idempotency(
        &self,
        client_id: &str,
        idem_key: &str,
        status_code: u16,
        response_json: &str,
        now_ms: i64,
    ) -> Result<()> {
        self.put_api_idempotency_with_hash(client_id, idem_key, status_code, response_json, "", now_ms)
    }
}
