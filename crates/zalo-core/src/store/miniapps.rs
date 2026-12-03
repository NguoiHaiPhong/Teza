use anyhow::{bail, Context, Result};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::MessageStore;

pub const MINIAPP_PERMISSION_ALLOW: &str = "allow";
pub const MINIAPP_PERMISSION_DENY: &str = "deny";
pub const MINIAPP_PERMISSION_PROMPT: &str = "prompt";

pub const MINIAPP_BINDING_PENDING: &str = "pending";
pub const MINIAPP_BINDING_APPROVED: &str = "approved";
pub const MINIAPP_BINDING_REJECTED: &str = "rejected";
pub const MINIAPP_BINDING_REVOKED: &str = "revoked";

pub const MINIAPP_DRIVER_ZALO_NATIVE: &str = "zalo_native";
pub const MINIAPP_DRIVER_SHARED_FOLDER: &str = "shared_folder";
pub const MINIAPP_DRIVER_HUB: &str = "hub";

const MAX_MINIAPP_ID_LEN: usize = 128;
const MAX_MINIAPP_FIELD_LEN: usize = 512;
const MAX_MINIAPP_KV_KEY_LEN: usize = 256;
const MAX_MINIAPP_KV_VALUE_BYTES: usize = 512 * 1024;
const MAX_MINIAPP_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_MINIAPP_REASON_CHARS: usize = 1000;

/// Installed Mini App record persisted in `main.miniapp_installs`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MiniAppInstallRecord {
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub scope: String,
    pub source: String,
    pub manifest_json: String,
    pub enabled: bool,
    pub installed_at: i64,
    pub updated_at: i64,
}

/// Permission grant/denial record persisted in `main.miniapp_permissions`.
///
/// `thread_id == ""` represents an app-wide permission; a non-empty `thread_id` scopes the
/// decision to a single conversation thread.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MiniAppPermissionRecord {
    pub app_id: String,
    pub thread_id: String,
    pub permission: String,
    pub decision: String,
    pub updated_at: i64,
}

/// Per-app (and optionally per-thread) local key-value entry persisted in `main.miniapp_local_kv`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MiniAppKvEntry {
    pub app_id: String,
    pub thread_id: String,
    pub key: String,
    pub value_json: String,
    pub updated_at: i64,
}

/// Group Mini App submission/approval binding persisted in `main.miniapp_group_bindings`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MiniAppGroupBindingRecord {
    pub group_id: String,
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub status: String,
    pub submitted_by: String,
    pub approved_by: String,
    pub reject_reason: String,
    pub manifest_json: String,
    pub package_path: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Selected storage driver configuration for a group persisted in `main.miniapp_group_drivers`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MiniAppGroupDriverConfig {
    pub group_id: String,
    pub driver_kind: String,
    pub shared_folder_path: String,
    pub hub_url: String,
    pub updated_at: i64,
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis().max(1)
}

fn normalize_non_empty(raw: &str, label: &str, max_len: usize) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("{label} không được để trống");
    }
    if trimmed.chars().count() > max_len {
        bail!("{label} quá dài (tối đa {max_len} ký tự)");
    }
    if trimmed.chars().any(|c| c.is_control() || c == '\0') {
        bail!("{label} chứa ký tự điều khiển không hợp lệ");
    }
    Ok(trimmed.to_string())
}

fn normalize_optional_field(raw: &str, label: &str, max_len: usize) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.chars().count() > max_len {
        bail!("{label} quá dài (tối đa {max_len} ký tự)");
    }
    if trimmed.chars().any(|c| c.is_control() || c == '\0') {
        bail!("{label} chứa ký tự điều khiển không hợp lệ");
    }
    Ok(trimmed.to_string())
}

fn sanitize_reason(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control() || matches!(*c, '\n' | '\r' | '\t'))
        .take(MAX_MINIAPP_REASON_CHARS)
        .collect::<String>()
        .trim()
        .to_string()
}

fn normalize_thread_id(thread_id: Option<&str>) -> Result<String> {
    match thread_id {
        None => Ok(String::new()),
        Some(raw) => normalize_optional_field(raw, "thread_id", MAX_MINIAPP_ID_LEN),
    }
}

fn normalize_sha256(raw: &str) -> Result<String> {
    let clean = normalize_non_empty(raw, "sha256", 64)?;
    if clean.len() != 64 || !clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("sha256 không hợp lệ (phải gồm đúng 64 ký tự hex)");
    }
    Ok(clean.to_ascii_lowercase())
}

fn normalize_scope(raw: &str) -> Result<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "personal" => Ok("personal"),
        "group" => Ok("group"),
        "both" => Ok("both"),
        other => bail!("Phạm vi Mini App không hợp lệ: {other}"),
    }
}

fn normalize_permission_decision(raw: &str) -> Result<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        MINIAPP_PERMISSION_ALLOW => Ok(MINIAPP_PERMISSION_ALLOW),
        MINIAPP_PERMISSION_DENY => Ok(MINIAPP_PERMISSION_DENY),
        MINIAPP_PERMISSION_PROMPT => Ok(MINIAPP_PERMISSION_PROMPT),
        other => bail!("Quyết định quyền Mini App không hợp lệ: {other}"),
    }
}

fn normalize_binding_status(raw: &str) -> Result<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        MINIAPP_BINDING_PENDING => Ok(MINIAPP_BINDING_PENDING),
        MINIAPP_BINDING_APPROVED => Ok(MINIAPP_BINDING_APPROVED),
        MINIAPP_BINDING_REJECTED => Ok(MINIAPP_BINDING_REJECTED),
        MINIAPP_BINDING_REVOKED => Ok(MINIAPP_BINDING_REVOKED),
        other => bail!("Trạng thái duyệt Mini App nhóm không hợp lệ: {other}"),
    }
}

fn normalize_driver_kind(raw: &str) -> Result<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        MINIAPP_DRIVER_ZALO_NATIVE => Ok(MINIAPP_DRIVER_ZALO_NATIVE),
        MINIAPP_DRIVER_SHARED_FOLDER => Ok(MINIAPP_DRIVER_SHARED_FOLDER),
        MINIAPP_DRIVER_HUB => Ok(MINIAPP_DRIVER_HUB),
        other => bail!("Loại Storage Driver Mini App không hợp lệ: {other}"),
    }
}

fn validate_json_payload(raw: &str, label: &str, max_bytes: usize) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("{label} không được để trống");
    }
    if trimmed.len() > max_bytes {
        bail!("{label} vượt quá giới hạn dung lượng ({max_bytes} bytes)");
    }
    serde_json::from_str::<serde_json::Value>(trimmed)
        .with_context(|| format!("{label} không phải JSON hợp lệ"))?;
    Ok(trimmed.to_string())
}

impl MessageStore {
    // -------------------------------------------------------------------------
    // Mini Apps — Installed packages (`main.miniapp_installs`)
    // -------------------------------------------------------------------------

    fn decode_miniapp_install_row(
        row: &rusqlite::Row<'_>,
    ) -> rusqlite::Result<MiniAppInstallRecord> {
        Ok(MiniAppInstallRecord {
            app_id: row.get(0)?,
            version: row.get(1)?,
            sha256: row.get(2)?,
            scope: row.get(3)?,
            source: row.get(4)?,
            manifest_json: row.get(5)?,
            enabled: row.get::<_, i64>(6)? != 0,
            installed_at: row.get(7)?,
            updated_at: row.get(8)?,
        })
    }

    /// Insert or update an installed Mini App record (preserving original `installed_at` on update).
    pub fn upsert_miniapp_install(
        &self,
        record: &MiniAppInstallRecord,
    ) -> Result<MiniAppInstallRecord> {
        let app_id = normalize_non_empty(&record.app_id, "app_id", MAX_MINIAPP_ID_LEN)?;
        let version = normalize_non_empty(&record.version, "version", 64)?;
        let sha256 = normalize_sha256(&record.sha256)?;
        let scope = normalize_scope(&record.scope)?;
        let source = normalize_non_empty(&record.source, "source", 128)?;
        let manifest_json = validate_json_payload(
            &record.manifest_json,
            "manifest_json",
            MAX_MINIAPP_MANIFEST_BYTES,
        )?;
        let now = now_ms();
        let installed_at = if record.installed_at > 0 {
            record.installed_at
        } else {
            now
        };
        let updated_at = if record.updated_at > 0 {
            record.updated_at
        } else {
            now
        };
        let enabled_int: i64 = if record.enabled { 1 } else { 0 };

        self.conn.execute(
            "INSERT INTO main.miniapp_installs
                (app_id, version, sha256, scope, source, manifest_json, enabled, installed_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(app_id) DO UPDATE SET
                version = excluded.version,
                sha256 = excluded.sha256,
                scope = excluded.scope,
                source = excluded.source,
                manifest_json = excluded.manifest_json,
                enabled = excluded.enabled,
                updated_at = excluded.updated_at",
            params![
                app_id,
                version,
                sha256,
                scope,
                source,
                manifest_json,
                enabled_int,
                installed_at,
                updated_at,
            ],
        )?;

        self.get_miniapp_install(&app_id)?
            .context("Không đọc lại được bản ghi Mini App sau khi lưu")
    }

    pub fn get_miniapp_install(&self, app_id: &str) -> Result<Option<MiniAppInstallRecord>> {
        let trimmed = app_id.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let rec = self
            .conn
            .query_row(
                "SELECT app_id, version, sha256, scope, source, manifest_json, enabled, installed_at, updated_at
                 FROM main.miniapp_installs
                 WHERE app_id = ?1
                 LIMIT 1",
                params![trimmed],
                Self::decode_miniapp_install_row,
            )
            .optional()?;
        Ok(rec)
    }

    pub fn list_miniapp_installs(&self) -> Result<Vec<MiniAppInstallRecord>> {
        let mut stmt = self.conn.prepare(
            "SELECT app_id, version, sha256, scope, source, manifest_json, enabled, installed_at, updated_at
             FROM main.miniapp_installs
             ORDER BY installed_at ASC, app_id ASC",
        )?;
        let rows = stmt
            .query_map([], Self::decode_miniapp_install_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Enable or disable an installed Mini App. Returns `true` if the app existed.
    pub fn set_miniapp_enabled(&self, app_id: &str, enabled: bool) -> Result<bool> {
        let app_id = normalize_non_empty(app_id, "app_id", MAX_MINIAPP_ID_LEN)?;
        let changed = self.conn.execute(
            "UPDATE main.miniapp_installs
             SET enabled = ?2, updated_at = ?3
             WHERE app_id = ?1",
            params![app_id, if enabled { 1i64 } else { 0i64 }, now_ms()],
        )?;
        Ok(changed > 0)
    }

    /// Remove an installed Mini App. When `purge_data` is `true`, also removes its
    /// stored permissions and local KV entries atomically.
    pub fn delete_miniapp_install(&self, app_id: &str, purge_data: bool) -> Result<bool> {
        let trimmed = app_id.trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        let tx = self.conn.unchecked_transaction()?;
        let deleted = tx.execute(
            "DELETE FROM main.miniapp_installs WHERE app_id = ?1",
            params![trimmed],
        )?;
        if purge_data {
            tx.execute(
                "DELETE FROM main.miniapp_permissions WHERE app_id = ?1",
                params![trimmed],
            )?;
            tx.execute(
                "DELETE FROM main.miniapp_local_kv WHERE app_id = ?1",
                params![trimmed],
            )?;
        }
        tx.commit()?;
        Ok(deleted > 0)
    }

    // -------------------------------------------------------------------------
    // Mini Apps — Permissions (`main.miniapp_permissions`)
    // -------------------------------------------------------------------------

    fn decode_miniapp_permission_row(
        row: &rusqlite::Row<'_>,
    ) -> rusqlite::Result<MiniAppPermissionRecord> {
        Ok(MiniAppPermissionRecord {
            app_id: row.get(0)?,
            thread_id: row.get(1)?,
            permission: row.get(2)?,
            decision: row.get(3)?,
            updated_at: row.get(4)?,
        })
    }

    /// Upsert a Mini App permission decision (`"allow"` | `"deny"` | `"prompt"`).
    /// Pass `thread_id = None` (or `Some("")`) for an app-wide permission.
    pub fn set_miniapp_permission(
        &self,
        app_id: &str,
        thread_id: Option<&str>,
        permission: &str,
        decision: &str,
    ) -> Result<MiniAppPermissionRecord> {
        let app_id = normalize_non_empty(app_id, "app_id", MAX_MINIAPP_ID_LEN)?;
        let thread_id = normalize_thread_id(thread_id)?;
        let permission = normalize_non_empty(permission, "permission", 128)?;
        let decision = normalize_permission_decision(decision)?;
        let updated_at = now_ms();

        self.conn.execute(
            "INSERT INTO main.miniapp_permissions (app_id, thread_id, permission, decision, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(app_id, thread_id, permission) DO UPDATE SET
                decision = excluded.decision,
                updated_at = excluded.updated_at",
            params![app_id, thread_id, permission, decision, updated_at],
        )?;

        Ok(MiniAppPermissionRecord {
            app_id,
            thread_id,
            permission,
            decision: decision.to_string(),
            updated_at,
        })
    }

    /// Exact lookup for `(app_id, thread_id, permission)`.
    pub fn get_miniapp_permission(
        &self,
        app_id: &str,
        thread_id: Option<&str>,
        permission: &str,
    ) -> Result<Option<MiniAppPermissionRecord>> {
        let app_id = app_id.trim();
        let permission = permission.trim();
        if app_id.is_empty() || permission.is_empty() {
            return Ok(None);
        }
        let thread_id = normalize_thread_id(thread_id)?;
        let rec = self
            .conn
            .query_row(
                "SELECT app_id, thread_id, permission, decision, updated_at
                 FROM main.miniapp_permissions
                 WHERE app_id = ?1 AND thread_id = ?2 AND permission = ?3
                 LIMIT 1",
                params![app_id, thread_id, permission],
                Self::decode_miniapp_permission_row,
            )
            .optional()?;
        Ok(rec)
    }

    /// Resolve an effective permission decision: checks thread-specific override first when
    /// `thread_id` is non-empty, then falls back to app-wide (`thread_id = ''`).
    pub fn resolve_miniapp_permission(
        &self,
        app_id: &str,
        thread_id: Option<&str>,
        permission: &str,
    ) -> Result<Option<MiniAppPermissionRecord>> {
        let norm_tid = normalize_thread_id(thread_id)?;
        if !norm_tid.is_empty() {
            if let Some(scoped) = self.get_miniapp_permission(app_id, Some(&norm_tid), permission)? {
                return Ok(Some(scoped));
            }
        }
        self.get_miniapp_permission(app_id, None, permission)
    }

    /// List stored permissions for `app_id`.
    /// When `thread_id` is `Some(tid)`, filters to that exact thread bucket (`Some("")` = app-wide).
    /// When `thread_id` is `None`, returns all permission records for `app_id` across all threads.
    pub fn list_miniapp_permissions(
        &self,
        app_id: &str,
        thread_id: Option<&str>,
    ) -> Result<Vec<MiniAppPermissionRecord>> {
        let trimmed = app_id.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        if let Some(raw_tid) = thread_id {
            let tid = normalize_optional_field(raw_tid, "thread_id", MAX_MINIAPP_ID_LEN)?;
            let mut stmt = self.conn.prepare(
                "SELECT app_id, thread_id, permission, decision, updated_at
                 FROM main.miniapp_permissions
                 WHERE app_id = ?1 AND thread_id = ?2
                 ORDER BY permission ASC",
            )?;
            let rows = stmt
                .query_map(params![trimmed, tid], Self::decode_miniapp_permission_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            return Ok(rows);
        }

        let mut stmt = self.conn.prepare(
            "SELECT app_id, thread_id, permission, decision, updated_at
             FROM main.miniapp_permissions
             WHERE app_id = ?1
             ORDER BY thread_id ASC, permission ASC",
        )?;
        let rows = stmt
            .query_map(params![trimmed], Self::decode_miniapp_permission_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn delete_miniapp_permission(
        &self,
        app_id: &str,
        thread_id: Option<&str>,
        permission: &str,
    ) -> Result<bool> {
        let app_id = app_id.trim();
        let permission = permission.trim();
        if app_id.is_empty() || permission.is_empty() {
            return Ok(false);
        }
        let thread_id = normalize_thread_id(thread_id)?;
        let deleted = self.conn.execute(
            "DELETE FROM main.miniapp_permissions
             WHERE app_id = ?1 AND thread_id = ?2 AND permission = ?3",
            params![app_id, thread_id, permission],
        )?;
        Ok(deleted > 0)
    }

    pub fn clear_miniapp_permissions(&self, app_id: &str) -> Result<usize> {
        let trimmed = app_id.trim();
        if trimmed.is_empty() {
            return Ok(0);
        }
        let deleted = self.conn.execute(
            "DELETE FROM main.miniapp_permissions WHERE app_id = ?1",
            params![trimmed],
        )?;
        Ok(deleted)
    }

    // -------------------------------------------------------------------------
    // Mini Apps — Local KV (`main.miniapp_local_kv`)
    // -------------------------------------------------------------------------

    fn decode_miniapp_kv_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MiniAppKvEntry> {
        Ok(MiniAppKvEntry {
            app_id: row.get(0)?,
            thread_id: row.get(1)?,
            key: row.get(2)?,
            value_json: row.get(3)?,
            updated_at: row.get(4)?,
        })
    }

    /// Upsert a JSON value in `main.miniapp_local_kv`, strictly isolated by `(app_id, thread_id, key)`.
    pub fn set_miniapp_kv(
        &self,
        app_id: &str,
        thread_id: Option<&str>,
        key: &str,
        value_json: &str,
    ) -> Result<MiniAppKvEntry> {
        let app_id = normalize_non_empty(app_id, "app_id", MAX_MINIAPP_ID_LEN)?;
        let thread_id = normalize_thread_id(thread_id)?;
        let key = normalize_non_empty(key, "key", MAX_MINIAPP_KV_KEY_LEN)?;
        let value_json = validate_json_payload(value_json, "v_json", MAX_MINIAPP_KV_VALUE_BYTES)?;
        let updated_at = now_ms();

        self.conn.execute(
            "INSERT INTO main.miniapp_local_kv (app_id, thread_id, k, v_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(app_id, thread_id, k) DO UPDATE SET
                v_json = excluded.v_json,
                updated_at = excluded.updated_at",
            params![app_id, thread_id, key, value_json, updated_at],
        )?;

        Ok(MiniAppKvEntry {
            app_id,
            thread_id,
            key,
            value_json,
            updated_at,
        })
    }

    pub fn get_miniapp_kv(
        &self,
        app_id: &str,
        thread_id: Option<&str>,
        key: &str,
    ) -> Result<Option<MiniAppKvEntry>> {
        let app_id = app_id.trim();
        let key = key.trim();
        if app_id.is_empty() || key.is_empty() {
            return Ok(None);
        }
        let thread_id = normalize_thread_id(thread_id)?;
        let entry = self
            .conn
            .query_row(
                "SELECT app_id, thread_id, k, v_json, updated_at
                 FROM main.miniapp_local_kv
                 WHERE app_id = ?1 AND thread_id = ?2 AND k = ?3
                 LIMIT 1",
                params![app_id, thread_id, key],
                Self::decode_miniapp_kv_row,
            )
            .optional()?;
        Ok(entry)
    }

    pub fn delete_miniapp_kv(
        &self,
        app_id: &str,
        thread_id: Option<&str>,
        key: &str,
    ) -> Result<bool> {
        let app_id = app_id.trim();
        let key = key.trim();
        if app_id.is_empty() || key.is_empty() {
            return Ok(false);
        }
        let thread_id = normalize_thread_id(thread_id)?;
        let deleted = self.conn.execute(
            "DELETE FROM main.miniapp_local_kv
             WHERE app_id = ?1 AND thread_id = ?2 AND k = ?3",
            params![app_id, thread_id, key],
        )?;
        Ok(deleted > 0)
    }

    /// List KV entries strictly scoped to `(app_id, thread_id)` (where `None` means global `""`),
    /// optionally filtering by an exact, case-sensitive key prefix.
    pub fn list_miniapp_kv(
        &self,
        app_id: &str,
        thread_id: Option<&str>,
        prefix: Option<&str>,
    ) -> Result<Vec<MiniAppKvEntry>> {
        let app_id = app_id.trim();
        if app_id.is_empty() {
            return Ok(Vec::new());
        }
        let thread_id = normalize_thread_id(thread_id)?;
        let clean_prefix = prefix.map(str::trim).filter(|p| !p.is_empty());

        if let Some(p) = clean_prefix {
            let mut stmt = self.conn.prepare(
                "SELECT app_id, thread_id, k, v_json, updated_at
                 FROM main.miniapp_local_kv
                 WHERE app_id = ?1 AND thread_id = ?2 AND substr(k, 1, length(?3)) = ?3
                 ORDER BY k ASC",
            )?;
            let rows = stmt
                .query_map(params![app_id, thread_id, p], Self::decode_miniapp_kv_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            return Ok(rows);
        }

        let mut stmt = self.conn.prepare(
            "SELECT app_id, thread_id, k, v_json, updated_at
             FROM main.miniapp_local_kv
             WHERE app_id = ?1 AND thread_id = ?2
             ORDER BY k ASC",
        )?;
        let rows = stmt
            .query_map(params![app_id, thread_id], Self::decode_miniapp_kv_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Clear KV entries for `app_id`.
    /// When `thread_id` is `Some(tid)`, clears only that exact thread bucket (`Some("")` = global).
    /// When `thread_id` is `None`, clears all KV buckets for `app_id`.
    pub fn clear_miniapp_kv(&self, app_id: &str, thread_id: Option<&str>) -> Result<usize> {
        let app_id = app_id.trim();
        if app_id.is_empty() {
            return Ok(0);
        }
        let deleted = if let Some(raw_tid) = thread_id {
            let tid = normalize_optional_field(raw_tid, "thread_id", MAX_MINIAPP_ID_LEN)?;
            self.conn.execute(
                "DELETE FROM main.miniapp_local_kv WHERE app_id = ?1 AND thread_id = ?2",
                params![app_id, tid],
            )?
        } else {
            self.conn.execute(
                "DELETE FROM main.miniapp_local_kv WHERE app_id = ?1",
                params![app_id],
            )?
        };
        Ok(deleted)
    }

    // -------------------------------------------------------------------------
    // Mini Apps — Group Bindings (`main.miniapp_group_bindings`)
    // -------------------------------------------------------------------------

    fn decode_miniapp_group_binding_row(
        row: &rusqlite::Row<'_>,
    ) -> rusqlite::Result<MiniAppGroupBindingRecord> {
        Ok(MiniAppGroupBindingRecord {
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

    /// Insert or update a group Mini App binding `(group_id, app_id, version)`,
    /// preserving original `created_at` on update.
    pub fn upsert_miniapp_group_binding(
        &self,
        record: &MiniAppGroupBindingRecord,
    ) -> Result<MiniAppGroupBindingRecord> {
        let group_id = normalize_non_empty(&record.group_id, "group_id", MAX_MINIAPP_ID_LEN)?;
        let app_id = normalize_non_empty(&record.app_id, "app_id", MAX_MINIAPP_ID_LEN)?;
        let version = normalize_non_empty(&record.version, "version", 64)?;
        let sha256 = normalize_sha256(&record.sha256)?;
        let status = normalize_binding_status(&record.status)?;
        let submitted_by =
            normalize_optional_field(&record.submitted_by, "submitted_by", MAX_MINIAPP_ID_LEN)?;
        let approved_by =
            normalize_optional_field(&record.approved_by, "approved_by", MAX_MINIAPP_ID_LEN)?;
        if status == MINIAPP_BINDING_APPROVED && approved_by.is_empty() {
            bail!("Bản duyệt Mini App nhóm (status = 'approved') bắt buộc phải có approved_by");
        }
        let reject_reason = sanitize_reason(&record.reject_reason);
        let manifest_json = validate_json_payload(
            &record.manifest_json,
            "manifest_json",
            MAX_MINIAPP_MANIFEST_BYTES,
        )?;
        let package_path =
            normalize_optional_field(&record.package_path, "package_path", MAX_MINIAPP_FIELD_LEN)?;

        let now = now_ms();
        let created_at = if record.created_at > 0 {
            record.created_at
        } else {
            now
        };
        let updated_at = if record.updated_at > 0 {
            record.updated_at
        } else {
            now
        };

        let tx = self.conn.unchecked_transaction()?;
        let existing: Option<(String, String)> = tx
            .query_row(
                "SELECT status, sha256
                 FROM main.miniapp_group_bindings
                 WHERE group_id = ?1 AND app_id = ?2 AND version = ?3
                 LIMIT 1",
                params![group_id, app_id, version],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((existing_status, existing_sha256)) = existing {
            if existing_status == MINIAPP_BINDING_APPROVED {
                if !existing_sha256.eq_ignore_ascii_case(&sha256) {
                    bail!(
                        "Không thể thay đổi SHA-256 của bản Mini App nhóm đã duyệt ({app_id}@{version}); hãy thu hồi/gỡ bản cũ hoặc tăng phiên bản"
                    );
                }
                if status == MINIAPP_BINDING_PENDING {
                    bail!(
                        "Không thể hạ trạng thái bản Mini App nhóm đã duyệt ({app_id}@{version}) về 'pending'; hãy thu hồi/gỡ bản cũ hoặc tăng phiên bản"
                    );
                }
            }
        }

        tx.execute(
            "INSERT INTO main.miniapp_group_bindings
                (group_id, app_id, version, sha256, status, submitted_by, approved_by, reject_reason, manifest_json, package_path, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(group_id, app_id, version) DO UPDATE SET
                sha256 = excluded.sha256,
                status = excluded.status,
                submitted_by = excluded.submitted_by,
                approved_by = excluded.approved_by,
                reject_reason = excluded.reject_reason,
                manifest_json = excluded.manifest_json,
                package_path = excluded.package_path,
                updated_at = excluded.updated_at",
            params![
                group_id,
                app_id,
                version,
                sha256,
                status,
                submitted_by,
                approved_by,
                reject_reason,
                manifest_json,
                package_path,
                created_at,
                updated_at,
            ],
        )?;
        tx.commit()?;

        self.get_miniapp_group_binding(&group_id, &app_id, &version)?
            .context("Không đọc lại được bản ghi Mini App nhóm sau khi lưu")
    }

    pub fn get_miniapp_group_binding(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
    ) -> Result<Option<MiniAppGroupBindingRecord>> {
        let group_id = group_id.trim();
        let app_id = app_id.trim();
        let version = version.trim();
        if group_id.is_empty() || app_id.is_empty() || version.is_empty() {
            return Ok(None);
        }
        let rec = self
            .conn
            .query_row(
                "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by, reject_reason, manifest_json, package_path, created_at, updated_at
                 FROM main.miniapp_group_bindings
                 WHERE group_id = ?1 AND app_id = ?2 AND version = ?3
                 LIMIT 1",
                params![group_id, app_id, version],
                Self::decode_miniapp_group_binding_row,
            )
            .optional()?;
        Ok(rec)
    }

    pub fn list_miniapp_group_bindings(
        &self,
        group_id: &str,
        status_filter: Option<&str>,
    ) -> Result<Vec<MiniAppGroupBindingRecord>> {
        let group_id = group_id.trim();
        if group_id.is_empty() {
            return Ok(Vec::new());
        }
        if let Some(raw_status) = status_filter.map(str::trim).filter(|s| !s.is_empty()) {
            let status = normalize_binding_status(raw_status)?;
            let mut stmt = self.conn.prepare(
                "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by, reject_reason, manifest_json, package_path, created_at, updated_at
                 FROM main.miniapp_group_bindings
                 WHERE group_id = ?1 AND status = ?2
                 ORDER BY updated_at DESC, app_id ASC, version DESC",
            )?;
            let rows = stmt
                .query_map(params![group_id, status], Self::decode_miniapp_group_binding_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            return Ok(rows);
        }

        let mut stmt = self.conn.prepare(
            "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by, reject_reason, manifest_json, package_path, created_at, updated_at
             FROM main.miniapp_group_bindings
             WHERE group_id = ?1
             ORDER BY updated_at DESC, app_id ASC, version DESC",
        )?;
        let rows = stmt
            .query_map(params![group_id], Self::decode_miniapp_group_binding_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_all_miniapp_group_bindings(
        &self,
        status_filter: Option<&str>,
    ) -> Result<Vec<MiniAppGroupBindingRecord>> {
        if let Some(raw_status) = status_filter.map(str::trim).filter(|s| !s.is_empty()) {
            let status = normalize_binding_status(raw_status)?;
            let mut stmt = self.conn.prepare(
                "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by, reject_reason, manifest_json, package_path, created_at, updated_at
                 FROM main.miniapp_group_bindings
                 WHERE status = ?1
                 ORDER BY updated_at DESC, group_id ASC, app_id ASC, version DESC",
            )?;
            let rows = stmt
                .query_map(params![status], Self::decode_miniapp_group_binding_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            return Ok(rows);
        }

        let mut stmt = self.conn.prepare(
            "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by, reject_reason, manifest_json, package_path, created_at, updated_at
             FROM main.miniapp_group_bindings
             ORDER BY updated_at DESC, group_id ASC, app_id ASC, version DESC",
        )?;
        let rows = stmt
            .query_map([], Self::decode_miniapp_group_binding_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Atomically approve a group Mini App binding after verifying its `sha256` matches
    /// `expected_sha256` (tamper-proof lock). Clears any previous `reject_reason`.
    pub fn approve_miniapp_group_binding(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
        expected_sha256: &str,
        approved_by: &str,
    ) -> Result<MiniAppGroupBindingRecord> {
        let group_id = normalize_non_empty(group_id, "group_id", MAX_MINIAPP_ID_LEN)?;
        let app_id = normalize_non_empty(app_id, "app_id", MAX_MINIAPP_ID_LEN)?;
        let version = normalize_non_empty(version, "version", 64)?;
        let expected_sha256 = normalize_sha256(expected_sha256)?;
        let approved_by = normalize_non_empty(approved_by, "approved_by", MAX_MINIAPP_ID_LEN)?;

        let tx = self.conn.unchecked_transaction()?;
        let existing = tx
            .query_row(
                "SELECT group_id, app_id, version, sha256, status, submitted_by, approved_by, reject_reason, manifest_json, package_path, created_at, updated_at
                 FROM main.miniapp_group_bindings
                 WHERE group_id = ?1 AND app_id = ?2 AND version = ?3
                 LIMIT 1",
                params![group_id, app_id, version],
                Self::decode_miniapp_group_binding_row,
            )
            .optional()?;
        let Some(existing) = existing else {
            bail!("Không tìm thấy bản đề xuất Mini App ({app_id}@{version}) trong nhóm {group_id}");
        };
        if !existing.sha256.eq_ignore_ascii_case(&expected_sha256) {
            bail!(
                "Mã SHA-256 của gói Mini App không khớp (mong đợi {}, thực tế {})",
                expected_sha256,
                existing.sha256
            );
        }

        let updated_at = now_ms().max(existing.updated_at);
        tx.execute(
            "UPDATE main.miniapp_group_bindings
             SET status = ?4, approved_by = ?5, reject_reason = '', updated_at = ?6
             WHERE group_id = ?1 AND app_id = ?2 AND version = ?3",
            params![
                group_id,
                app_id,
                version,
                MINIAPP_BINDING_APPROVED,
                approved_by,
                updated_at,
            ],
        )?;
        tx.commit()?;

        self.get_miniapp_group_binding(&group_id, &app_id, &version)?
            .context("Không đọc lại được bản ghi Mini App nhóm sau khi duyệt")
    }

    /// Atomically reject a group Mini App binding with an optional reason.
    /// Clears `approved_by` so a rejected entry never appears approved.
    pub fn reject_miniapp_group_binding(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
        reject_reason: &str,
    ) -> Result<MiniAppGroupBindingRecord> {
        let group_id = normalize_non_empty(group_id, "group_id", MAX_MINIAPP_ID_LEN)?;
        let app_id = normalize_non_empty(app_id, "app_id", MAX_MINIAPP_ID_LEN)?;
        let version = normalize_non_empty(version, "version", 64)?;
        let reason = sanitize_reason(reject_reason);

        let tx = self.conn.unchecked_transaction()?;
        let existing_updated_at: Option<i64> = tx
            .query_row(
                "SELECT updated_at
                 FROM main.miniapp_group_bindings
                 WHERE group_id = ?1 AND app_id = ?2 AND version = ?3
                 LIMIT 1",
                params![group_id, app_id, version],
                |r| r.get(0),
            )
            .optional()?;
        let Some(prev_updated_at) = existing_updated_at else {
            bail!("Không tìm thấy bản đề xuất Mini App ({app_id}@{version}) trong nhóm {group_id}");
        };

        let updated_at = now_ms().max(prev_updated_at);
        tx.execute(
            "UPDATE main.miniapp_group_bindings
             SET status = ?4, approved_by = '', reject_reason = ?5, updated_at = ?6
             WHERE group_id = ?1 AND app_id = ?2 AND version = ?3",
            params![
                group_id,
                app_id,
                version,
                MINIAPP_BINDING_REJECTED,
                reason,
                updated_at,
            ],
        )?;
        tx.commit()?;

        self.get_miniapp_group_binding(&group_id, &app_id, &version)?
            .context("Không đọc lại được bản ghi Mini App nhóm sau khi từ chối")
    }

    /// Atomically revoke a previously approved/pending group Mini App binding.
    pub fn revoke_miniapp_group_binding(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
        reason: &str,
    ) -> Result<MiniAppGroupBindingRecord> {
        let group_id = normalize_non_empty(group_id, "group_id", MAX_MINIAPP_ID_LEN)?;
        let app_id = normalize_non_empty(app_id, "app_id", MAX_MINIAPP_ID_LEN)?;
        let version = normalize_non_empty(version, "version", 64)?;
        let clean_reason = sanitize_reason(reason);

        let tx = self.conn.unchecked_transaction()?;
        let existing_updated_at: Option<i64> = tx
            .query_row(
                "SELECT updated_at
                 FROM main.miniapp_group_bindings
                 WHERE group_id = ?1 AND app_id = ?2 AND version = ?3
                 LIMIT 1",
                params![group_id, app_id, version],
                |r| r.get(0),
            )
            .optional()?;
        let Some(prev_updated_at) = existing_updated_at else {
            bail!("Không tìm thấy bản ghi Mini App ({app_id}@{version}) trong nhóm {group_id}");
        };

        let updated_at = now_ms().max(prev_updated_at);
        tx.execute(
            "UPDATE main.miniapp_group_bindings
             SET status = ?4, approved_by = '', reject_reason = ?5, updated_at = ?6
             WHERE group_id = ?1 AND app_id = ?2 AND version = ?3",
            params![
                group_id,
                app_id,
                version,
                MINIAPP_BINDING_REVOKED,
                clean_reason,
                updated_at,
            ],
        )?;
        tx.commit()?;

        self.get_miniapp_group_binding(&group_id, &app_id, &version)?
            .context("Không đọc lại được bản ghi Mini App nhóm sau khi thu hồi")
    }

    pub fn delete_miniapp_group_binding(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
    ) -> Result<bool> {
        let group_id = group_id.trim();
        let app_id = app_id.trim();
        let version = version.trim();
        if group_id.is_empty() || app_id.is_empty() || version.is_empty() {
            return Ok(false);
        }
        let deleted = self.conn.execute(
            "DELETE FROM main.miniapp_group_bindings
             WHERE group_id = ?1 AND app_id = ?2 AND version = ?3",
            params![group_id, app_id, version],
        )?;
        Ok(deleted > 0)
    }

    pub fn delete_miniapp_group_bindings_for_app(
        &self,
        group_id: &str,
        app_id: &str,
    ) -> Result<usize> {
        let group_id = group_id.trim();
        let app_id = app_id.trim();
        if group_id.is_empty() || app_id.is_empty() {
            return Ok(0);
        }
        let deleted = self.conn.execute(
            "DELETE FROM main.miniapp_group_bindings
             WHERE group_id = ?1 AND app_id = ?2",
            params![group_id, app_id],
        )?;
        Ok(deleted)
    }

    // -------------------------------------------------------------------------
    // Mini Apps — Group Storage Drivers (`main.miniapp_group_drivers`)
    // -------------------------------------------------------------------------

    fn decode_miniapp_group_driver_row(
        row: &rusqlite::Row<'_>,
    ) -> rusqlite::Result<MiniAppGroupDriverConfig> {
        Ok(MiniAppGroupDriverConfig {
            group_id: row.get(0)?,
            driver_kind: row.get(1)?,
            shared_folder_path: row.get(2)?,
            hub_url: row.get(3)?,
            updated_at: row.get(4)?,
        })
    }

    pub fn set_miniapp_group_driver(
        &self,
        config: &MiniAppGroupDriverConfig,
    ) -> Result<MiniAppGroupDriverConfig> {
        let group_id = normalize_non_empty(&config.group_id, "group_id", MAX_MINIAPP_ID_LEN)?;
        let driver_kind = normalize_driver_kind(&config.driver_kind)?;
        let shared_folder_path = normalize_optional_field(
            &config.shared_folder_path,
            "shared_folder_path",
            MAX_MINIAPP_FIELD_LEN,
        )?;
        let hub_url = normalize_optional_field(&config.hub_url, "hub_url", MAX_MINIAPP_FIELD_LEN)?;
        let updated_at = if config.updated_at > 0 {
            config.updated_at
        } else {
            now_ms()
        };

        self.conn.execute(
            "INSERT INTO main.miniapp_group_drivers
                (group_id, driver_kind, shared_folder_path, hub_url, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(group_id) DO UPDATE SET
                driver_kind = excluded.driver_kind,
                shared_folder_path = excluded.shared_folder_path,
                hub_url = excluded.hub_url,
                updated_at = excluded.updated_at",
            params![group_id, driver_kind, shared_folder_path, hub_url, updated_at],
        )?;

        Ok(MiniAppGroupDriverConfig {
            group_id,
            driver_kind: driver_kind.to_string(),
            shared_folder_path,
            hub_url,
            updated_at,
        })
    }

    pub fn get_miniapp_group_driver(
        &self,
        group_id: &str,
    ) -> Result<Option<MiniAppGroupDriverConfig>> {
        let group_id = group_id.trim();
        if group_id.is_empty() {
            return Ok(None);
        }
        let rec = self
            .conn
            .query_row(
                "SELECT group_id, driver_kind, shared_folder_path, hub_url, updated_at
                 FROM main.miniapp_group_drivers
                 WHERE group_id = ?1
                 LIMIT 1",
                params![group_id],
                Self::decode_miniapp_group_driver_row,
            )
            .optional()?;
        Ok(rec)
    }

    /// Return the configured group driver, falling back to zero-server `zalo_native`.
    pub fn get_or_default_miniapp_group_driver(
        &self,
        group_id: &str,
    ) -> Result<MiniAppGroupDriverConfig> {
        let clean_gid = normalize_non_empty(group_id, "group_id", MAX_MINIAPP_ID_LEN)?;
        if let Some(existing) = self.get_miniapp_group_driver(&clean_gid)? {
            return Ok(existing);
        }
        Ok(MiniAppGroupDriverConfig {
            group_id: clean_gid,
            driver_kind: MINIAPP_DRIVER_ZALO_NATIVE.to_string(),
            shared_folder_path: String::new(),
            hub_url: String::new(),
            updated_at: 0,
        })
    }

    pub fn list_miniapp_group_drivers(&self) -> Result<Vec<MiniAppGroupDriverConfig>> {
        let mut stmt = self.conn.prepare(
            "SELECT group_id, driver_kind, shared_folder_path, hub_url, updated_at
             FROM main.miniapp_group_drivers
             ORDER BY updated_at DESC, group_id ASC",
        )?;
        let rows = stmt
            .query_map([], Self::decode_miniapp_group_driver_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn delete_miniapp_group_driver(&self, group_id: &str) -> Result<bool> {
        let group_id = group_id.trim();
        if group_id.is_empty() {
            return Ok(false);
        }
        let deleted = self.conn.execute(
            "DELETE FROM main.miniapp_group_drivers WHERE group_id = ?1",
            params![group_id],
        )?;
        Ok(deleted > 0)
    }
}
