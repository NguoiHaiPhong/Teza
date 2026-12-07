//! Pluggable zero-server Group Storage Drivers (`GroupStorageDriver`):
//! - `SharedFolderDriver`: append-only per-user JSONL logs (`groups/<gid>/<app_id>/events/<uid>.jsonl`)
//!   + `pending/` and `approved/registry.json` SHA-256 verification.
//! - `ZaloNativeDriver`: human-readable dual-line event messages (`[TezaApp|v1|...]`)
//!   and Admin approval codec (`[TezaApp-Approve|app_id|version|sha256]`) verifying `actor_uid`
//!   against `creator_id` / `admin_ids`.

use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::RwLock;

use anyhow::{anyhow, bail, Context, Result};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::miniapps::manifest::{validate_app_id, validate_semver};
use crate::miniapps::package::{
    parse_teza_app_zip_bytes, sha256_hex, verify_sha256_hex, PackedMiniApp,
    MAX_PACKAGE_ARCHIVE_BYTES,
};

pub const MAX_EVENT_PAYLOAD_BYTES: usize = 32 * 1024;
pub const MAX_ZALO_EVENT_MESSAGE_BYTES: usize = 48 * 1024;
const MAX_REGISTRY_FILE_BYTES: u64 = 2 * 1024 * 1024;
static NEXT_ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum GroupDriverKind {
    #[serde(rename = "zalo_native")]
    ZaloNative,
    #[serde(rename = "shared_folder")]
    SharedFolder,
    #[serde(rename = "hub")]
    Hub,
}

impl GroupDriverKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ZaloNative => "zalo_native",
            Self::SharedFolder => "shared_folder",
            Self::Hub => "hub",
        }
    }

    pub fn from_driver_str(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "zalo_native" => Some(Self::ZaloNative),
            "shared_folder" => Some(Self::SharedFolder),
            "hub" => Some(Self::Hub),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GroupDbOperation {
    Put,
    Delete,
}

impl GroupDbOperation {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Put => "put",
            Self::Delete => "delete",
        }
    }

    pub fn from_op_str(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "put" => Some(Self::Put),
            "delete" => Some(Self::Delete),
            _ => None,
        }
    }
}

/// Immutable append-only mutation event for `Teza.groupDb`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupDbEvent {
    pub event_id: String,
    pub group_id: String,
    pub app_id: String,
    pub collection: String,
    pub record_id: String,
    pub op: GroupDbOperation,
    pub actor_uid: String,
    #[serde(default)]
    pub actor_name: String,
    pub ts_ms: i64,
    #[serde(default)]
    pub payload: Option<serde_json::Value>,
}

/// Materialized LWW record returned to Mini Apps from `Teza.groupDb`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupDbRecord {
    pub collection: String,
    pub record_id: String,
    pub payload: serde_json::Value,
    pub updated_by_uid: String,
    pub updated_by_name: String,
    pub updated_at_ms: i64,
    pub last_event_id: String,
}

/// Optional query filter for `Teza.groupDb.list`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupDbFilter {
    pub prefix: Option<String>,
    pub updated_by_uid: Option<String>,
}

/// Group admin roster used to authorize package approvals and governance events.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupAdminRoleSet {
    pub creator_id: String,
    #[serde(default)]
    pub admin_ids: Vec<String>,
}

fn normalize_group_member_uid(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some((head, tail)) = trimmed.rsplit_once('_') {
        if !head.is_empty()
            && head.bytes().all(|b| b.is_ascii_digit())
            && !tail.is_empty()
            && tail.bytes().all(|b| b.is_ascii_digit())
        {
            return head;
        }
    }
    trimmed
}

impl GroupAdminRoleSet {
    pub fn is_admin(&self, actor_uid: &str) -> bool {
        let uid = normalize_group_member_uid(actor_uid);
        if uid.is_empty() {
            return false;
        }
        let creator = normalize_group_member_uid(&self.creator_id);
        if !creator.is_empty() && creator == uid {
            return true;
        }
        self.admin_ids
            .iter()
            .any(|id| normalize_group_member_uid(id) == uid)
    }
}

/// Tamper-evident group Mini App approval record bound strictly to `(app_id, version, sha256)`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupApprovalRecord {
    pub group_id: String,
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub approved_by_uid: String,
    pub approved_at_ms: i64,
    #[serde(default)]
    pub package_file: Option<String>,
}

/// Pending `.teza-app` package submitted by a group member awaiting Admin review.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingGroupPackage {
    pub group_id: String,
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub submitted_by_uid: String,
    pub submitted_at_ms: i64,
    pub package_file: String,
}

/// Unified storage driver contract shared by `ZaloNativeDriver`, `SharedFolderDriver`, and future `HubDriver`.
pub trait GroupStorageDriver: Send + Sync {
    fn kind(&self) -> GroupDriverKind;

    fn append_event(&self, event: &GroupDbEvent) -> Result<()>;

    fn list_events(&self, group_id: &str, app_id: &str) -> Result<Vec<GroupDbEvent>>;

    fn get_record(
        &self,
        group_id: &str,
        app_id: &str,
        collection: &str,
        record_id: &str,
    ) -> Result<Option<GroupDbRecord>> {
        let events = self.list_events(group_id, app_id)?;
        let state = reduce_group_db_events(&events);
        Ok(state
            .get(&(collection.to_string(), record_id.to_string()))
            .cloned())
    }

    fn list_records(
        &self,
        group_id: &str,
        app_id: &str,
        collection: &str,
        filter: Option<&GroupDbFilter>,
    ) -> Result<Vec<GroupDbRecord>> {
        let events = self.list_events(group_id, app_id)?;
        let state = reduce_group_db_events(&events);
        let mut records: Vec<GroupDbRecord> = state
            .into_values()
            .filter(|rec| rec.collection == collection)
            .filter(|rec| {
                if let Some(f) = filter {
                    if let Some(ref pfx) = f.prefix {
                        if !rec.record_id.starts_with(pfx) {
                            return false;
                        }
                    }
                    if let Some(ref uid) = f.updated_by_uid {
                        if rec.updated_by_uid != *uid {
                            return false;
                        }
                    }
                }
                true
            })
            .collect();
        records.sort_by(|a, b| {
            b.updated_at_ms
                .cmp(&a.updated_at_ms)
                .then_with(|| a.record_id.cmp(&b.record_id))
        });
        Ok(records)
    }
}

/// Deterministic deduplicated Last-Write-Wins (LWW) reducer across concurrent multi-user event logs.
pub fn reduce_group_db_events(events: &[GroupDbEvent]) -> BTreeMap<(String, String), GroupDbRecord> {
    let mut seen_ids = HashSet::with_capacity(events.len());
    let mut unique: Vec<&GroupDbEvent> = Vec::with_capacity(events.len());
    for ev in events {
        if ev.event_id.trim().is_empty() {
            continue;
        }
        if seen_ids.insert(ev.event_id.as_str()) {
            unique.push(ev);
        }
    }

    // Deterministic total order: timestamp -> event_id -> actor_uid so concurrent nodes converge identically.
    unique.sort_by(|a, b| {
        a.ts_ms
            .cmp(&b.ts_ms)
            .then_with(|| a.event_id.cmp(&b.event_id))
            .then_with(|| a.actor_uid.cmp(&b.actor_uid))
    });

    let mut state: BTreeMap<(String, String), GroupDbRecord> = BTreeMap::new();
    for ev in unique {
        let key = (ev.collection.clone(), ev.record_id.clone());
        match ev.op {
            GroupDbOperation::Put => {
                let payload = ev.payload.clone().unwrap_or(serde_json::Value::Null);
                state.insert(
                    key,
                    GroupDbRecord {
                        collection: ev.collection.clone(),
                        record_id: ev.record_id.clone(),
                        payload,
                        updated_by_uid: ev.actor_uid.clone(),
                        updated_by_name: ev.actor_name.clone(),
                        updated_at_ms: ev.ts_ms,
                        last_event_id: ev.event_id.clone(),
                    },
                );
            }
            GroupDbOperation::Delete => {
                state.remove(&key);
            }
        }
    }

    state
}

fn validate_event(event: &GroupDbEvent) -> Result<()> {
    validate_safe_segment("event_id", &event.event_id)?;
    validate_safe_segment("group_id", &event.group_id)?;
    validate_app_id(&event.app_id)?;
    validate_safe_segment("collection", &event.collection)?;
    validate_safe_segment("record_id", &event.record_id)?;
    validate_safe_segment("actor_uid", &event.actor_uid)?;
    if let Some(ref payload) = event.payload {
        let encoded = serde_json::to_vec(payload)?;
        if encoded.len() > MAX_EVENT_PAYLOAD_BYTES {
            bail!(
                "Payload sự kiện vượt quá giới hạn tối đa {} bytes",
                MAX_EVENT_PAYLOAD_BYTES
            );
        }
    }
    Ok(())
}

fn validate_safe_segment(label: &str, value: &str) -> Result<()> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        bail!("{label} rỗng hoặc vượt quá 128 ký tự");
    }
    if trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.contains('|')
        || trimmed.bytes().any(|b| b < 0x20 || b == 0x7F)
    {
        bail!("{label} chứa ký tự không an toàn: '{trimmed}'");
    }
    Ok(())
}

// ============================================================================
// Driver 1: SharedFolderDriver (LAN / NAS / Synced Drive)
// ============================================================================

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApprovedRegistryFile {
    pub schema_version: u32,
    pub group_id: String,
    pub approvals: Vec<GroupApprovalRecord>,
}

/// Zero-server shared-folder driver (LAN SMB/NAS/Google Drive/OneDrive).
///
/// Layout:
/// - `<base_dir>/groups/<group_id>/<app_id>/events/<uid>.jsonl` (append-only per-user log)
/// - `<base_dir>/groups/<group_id>/pending/<app_id>_<version>.teza-app` + `.meta.json`
/// - `<base_dir>/groups/<group_id>/approved/<app_id>_<version>.teza-app`
/// - `<base_dir>/groups/<group_id>/approved/registry.json`
#[derive(Debug, Clone)]
pub struct SharedFolderDriver {
    base_dir: PathBuf,
}

impl SharedFolderDriver {
    pub fn new(base_dir: impl Into<PathBuf>) -> Self {
        Self {
            base_dir: base_dir.into(),
        }
    }

    pub fn base_dir(&self) -> &Path {
        &self.base_dir
    }

    fn events_dir(&self, group_id: &str, app_id: &str) -> Result<PathBuf> {
        validate_safe_segment("group_id", group_id)?;
        validate_app_id(app_id)?;
        Ok(self
            .base_dir
            .join("groups")
            .join(group_id)
            .join(app_id)
            .join("events"))
    }

    fn pending_dir(&self, group_id: &str) -> Result<PathBuf> {
        validate_safe_segment("group_id", group_id)?;
        Ok(self.base_dir.join("groups").join(group_id).join("pending"))
    }

    fn approved_dir(&self, group_id: &str) -> Result<PathBuf> {
        validate_safe_segment("group_id", group_id)?;
        Ok(self.base_dir.join("groups").join(group_id).join("approved"))
    }

    fn package_file_name(app_id: &str, version: &str) -> Result<String> {
        validate_app_id(app_id)?;
        validate_semver(version)?;
        Ok(format!("{app_id}_{version}.teza-app"))
    }

    /// Submits a `.teza-app` package into `groups/<gid>/pending/` for Admin approval.
    pub fn submit_pending_package(
        &self,
        group_id: &str,
        package_bytes: &[u8],
        submitted_by_uid: &str,
        now_ms: i64,
    ) -> Result<PendingGroupPackage> {
        validate_safe_segment("group_id", group_id)?;
        validate_safe_segment("submitted_by_uid", submitted_by_uid)?;

        let packed = parse_teza_app_zip_bytes(package_bytes)?;
        let file_name = Self::package_file_name(&packed.manifest.id, &packed.manifest.version)?;

        // Reject colliding pending submission if `(app_id, version)` is already approved with a different SHA-256.
        let adir = self.approved_dir(group_id)?;
        let reg_path = adir.join("registry.json");
        if reg_path.exists() {
            if let Ok(raw) = fs::read_to_string(&reg_path) {
                if let Ok(reg) = serde_json::from_str::<ApprovedRegistryFile>(&raw) {
                    if let Some(existing) = reg
                        .approvals
                        .iter()
                        .find(|r| r.app_id == packed.manifest.id && r.version == packed.manifest.version)
                    {
                        if !verify_sha256_hex(&existing.sha256, &packed.sha256) {
                            bail!(
                                "Phiên bản '{}@{}' đã được duyệt với mã SHA-256 khác; vui lòng tăng version để nộp bản mới",
                                packed.manifest.id,
                                packed.manifest.version
                            );
                        }
                    }
                }
            }
        }

        let pdir = self.pending_dir(group_id)?;
        fs::create_dir_all(&pdir)?;

        let pkg_path = pdir.join(&file_name);
        atomic_write_bytes(&pkg_path, package_bytes)?;

        let record = PendingGroupPackage {
            group_id: group_id.to_string(),
            app_id: packed.manifest.id,
            version: packed.manifest.version,
            sha256: packed.sha256,
            submitted_by_uid: submitted_by_uid.to_string(),
            submitted_at_ms: now_ms,
            package_file: file_name.clone(),
        };
        let meta_path = pdir.join(format!("{file_name}.meta.json"));
        let meta_json = serde_json::to_vec_pretty(&record)?;
        atomic_write_bytes(&meta_path, &meta_json)?;

        Ok(record)
    }

    /// Lists all pending submissions inside `groups/<gid>/pending/`.
    pub fn list_pending_packages(&self, group_id: &str) -> Result<Vec<PendingGroupPackage>> {
        let pdir = self.pending_dir(group_id)?;
        if !pdir.exists() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for entry in fs::read_dir(&pdir)? {
            let entry = entry?;
            let path = entry.path();
            if path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(".meta.json"))
            {
                if let Ok(raw) = fs::read_to_string(&path) {
                    if let Ok(rec) = serde_json::from_str::<PendingGroupPackage>(&raw) {
                        out.push(rec);
                    }
                }
            }
        }
        out.sort_by_key(|a| std::cmp::Reverse(a.submitted_at_ms));
        Ok(out)
    }

    /// Approves a pending package as a verified Group Admin (`creator_id`/`admin_ids`),
    /// verifying its `SHA-256`, promoting it to `approved/`, and updating `approved/registry.json`.
    #[allow(clippy::too_many_arguments)]
    pub fn approve_pending_package(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
        expected_sha256: &str,
        actor_uid: &str,
        admins: &GroupAdminRoleSet,
        now_ms: i64,
    ) -> Result<GroupApprovalRecord> {
        validate_safe_segment("group_id", group_id)?;
        if !admins.is_admin(actor_uid) {
            bail!("Chỉ Trưởng nhóm hoặc Phó nhóm mới có quyền duyệt Mini App cho nhóm");
        }
        let file_name = Self::package_file_name(app_id, version)?;
        let pending_pkg = self.pending_dir(group_id)?.join(&file_name);
        let pending_meta = fs::symlink_metadata(&pending_pkg).with_context(|| {
            format!(
                "Không tìm thấy gói chờ duyệt '{file_name}' trong {}",
                pending_pkg.display()
            )
        })?;
        if pending_meta.file_type().is_symlink() || !pending_meta.is_file() {
            bail!("Từ chối gói chờ duyệt không phải tệp thường hoặc là symlink");
        }
        if pending_meta.len() > MAX_PACKAGE_ARCHIVE_BYTES {
            bail!(
                "Gói chờ duyệt vượt quá dung lượng tối đa {} MiB",
                MAX_PACKAGE_ARCHIVE_BYTES / (1024 * 1024)
            );
        }
        let pkg_bytes = fs::read(&pending_pkg)?;

        let actual_sha = sha256_hex(&pkg_bytes);
        if !verify_sha256_hex(&actual_sha, expected_sha256) {
            bail!(
                "Mã SHA-256 của gói chờ duyệt không khớp (mong đợi {expected_sha256}, thực tế {actual_sha})"
            );
        }
        let packed = parse_teza_app_zip_bytes(&pkg_bytes)?;
        if packed.manifest.id != app_id || packed.manifest.version != version {
            bail!("Metadata trong manifest.json không khớp app_id/version đang duyệt");
        }

        let adir = self.approved_dir(group_id)?;
        fs::create_dir_all(&adir)?;
        let approved_pkg = adir.join(&file_name);
        atomic_write_bytes(&approved_pkg, &pkg_bytes)?;

        let approval = GroupApprovalRecord {
            group_id: group_id.to_string(),
            app_id: app_id.to_string(),
            version: version.to_string(),
            sha256: actual_sha,
            approved_by_uid: actor_uid.to_string(),
            approved_at_ms: now_ms,
            package_file: Some(file_name.clone()),
        };

        let reg_path = adir.join("registry.json");
        let mut reg = if reg_path.exists() {
            let reg_meta = fs::symlink_metadata(&reg_path)?;
            if reg_meta.file_type().is_symlink() || !reg_meta.is_file() {
                bail!("Từ chối registry.json không phải tệp thường hoặc là symlink");
            }
            if reg_meta.len() > MAX_REGISTRY_FILE_BYTES {
                bail!("Tệp registry.json vượt quá giới hạn dung lượng an toàn");
            }
            let raw = fs::read_to_string(&reg_path)?;
            serde_json::from_str::<ApprovedRegistryFile>(&raw).unwrap_or(ApprovedRegistryFile {
                schema_version: 1,
                group_id: group_id.to_string(),
                approvals: Vec::new(),
            })
        } else {
            ApprovedRegistryFile {
                schema_version: 1,
                group_id: group_id.to_string(),
                approvals: Vec::new(),
            }
        };
        if let Some(existing) = reg
            .approvals
            .iter()
            .find(|r| r.app_id == app_id && r.version == version)
        {
            if !verify_sha256_hex(&existing.sha256, &approval.sha256) {
                bail!(
                    "Không được ghi đè SHA-256 cho phiên bản đã duyệt '{app_id}@{version}' (cần tăng version)"
                );
            }
        }
        reg.approvals
            .retain(|r| !(r.app_id == app_id && r.version == version));
        reg.approvals.push(approval.clone());
        let reg_bytes = serde_json::to_vec_pretty(&reg)?;
        atomic_write_bytes(&reg_path, &reg_bytes)?;

        // Clean up pending copy + metadata after approval commits.
        let _ = fs::remove_file(&pending_pkg);
        let _ = fs::remove_file(self.pending_dir(group_id)?.join(format!("{file_name}.meta.json")));

        Ok(approval)
    }

    /// Reads `approved/registry.json` and loads the approved `.teza-app` ONLY if its path,
    /// manifest identity `(app_id, version)`, and `SHA-256` all match!
    pub fn load_verified_approved_package(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
    ) -> Result<(GroupApprovalRecord, PackedMiniApp)> {
        let expected_file_name = Self::package_file_name(app_id, version)?;
        let adir = self.approved_dir(group_id)?;
        let reg_path = adir.join("registry.json");
        let reg_meta = fs::symlink_metadata(&reg_path)
            .with_context(|| format!("Không tìm thấy registry duyệt nhóm: {}", reg_path.display()))?;
        if reg_meta.file_type().is_symlink() || !reg_meta.is_file() {
            bail!("Từ chối registry.json là symlink hoặc không phải tệp thường");
        }
        if reg_meta.len() > MAX_REGISTRY_FILE_BYTES {
            bail!("Tệp registry.json vượt quá giới hạn dung lượng an toàn");
        }
        let reg_raw = fs::read_to_string(&reg_path)?;
        let reg: ApprovedRegistryFile = serde_json::from_str(&reg_raw)?;
        let record = reg
            .approvals
            .into_iter()
            .find(|r| r.app_id == app_id && r.version == version)
            .ok_or_else(|| anyhow!("Mini App '{app_id}@{version}' chưa được duyệt trong nhóm"))?;

        let file_name = match record.package_file.as_deref() {
            Some(raw_name) => {
                if raw_name != expected_file_name
                    || raw_name.contains('/')
                    || raw_name.contains('\\')
                    || raw_name.contains("..")
                    || raw_name.contains(':')
                {
                    bail!(
                        "Tên tệp gói trong registry.json không an toàn hoặc không khớp '{expected_file_name}': '{raw_name}'"
                    );
                }
                raw_name.to_string()
            }
            None => expected_file_name,
        };
        let pkg_path = adir.join(&file_name);
        let pkg_meta = fs::symlink_metadata(&pkg_path)?;
        if pkg_meta.file_type().is_symlink() || !pkg_meta.is_file() {
            bail!("Từ chối gói đã duyệt là symlink hoặc không phải tệp thường");
        }
        if pkg_meta.len() > MAX_PACKAGE_ARCHIVE_BYTES {
            bail!(
                "Gói đã duyệt vượt quá dung lượng tối đa {} MiB",
                MAX_PACKAGE_ARCHIVE_BYTES / (1024 * 1024)
            );
        }
        let pkg_bytes = fs::read(&pkg_path)?;
        let actual_sha = sha256_hex(&pkg_bytes);
        if !verify_sha256_hex(&actual_sha, &record.sha256) {
            bail!(
                "Phát hiện gói Mini App đã bị thay đổi sau khi Admin duyệt (SHA-256 sai lệch): mong đợi {}, thực tế {}",
                record.sha256,
                actual_sha
            );
        }
        let packed = parse_teza_app_zip_bytes(&pkg_bytes)?;
        if packed.manifest.id != app_id || packed.manifest.version != version {
            bail!(
                "manifest.json bên trong gói đã duyệt ('{}@{}') không khớp mục đăng ký '{app_id}@{version}'",
                packed.manifest.id,
                packed.manifest.version
            );
        }
        Ok((record, packed))
    }
}

impl GroupStorageDriver for SharedFolderDriver {
    fn kind(&self) -> GroupDriverKind {
        GroupDriverKind::SharedFolder
    }

    fn append_event(&self, event: &GroupDbEvent) -> Result<()> {
        validate_event(event)?;
        let dir = self.events_dir(&event.group_id, &event.app_id)?;
        fs::create_dir_all(&dir)?;

        let mut line = serde_json::to_string(event)?;
        if line.contains('\n') || line.contains('\r') {
            bail!("Sự kiện JSONL chứa ký tự xuống dòng không hợp lệ");
        }
        line.push('\n');

        let user_log_path = dir.join(format!("{}.jsonl", event.actor_uid));
        if user_log_path.exists() {
            let meta = fs::symlink_metadata(&user_log_path)?;
            if meta.file_type().is_symlink() || !meta.is_file() {
                bail!(
                    "Từ chối ghi vào tệp log không phải tệp thường hoặc là symlink: {}",
                    user_log_path.display()
                );
            }
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&user_log_path)
            .with_context(|| format!("Không mở được tệp log {}", user_log_path.display()))?;
        file.write_all(line.as_bytes())?;
        file.flush()?;
        Ok(())
    }

    fn list_events(&self, group_id: &str, app_id: &str) -> Result<Vec<GroupDbEvent>> {
        let dir = self.events_dir(group_id, app_id)?;
        if !dir.exists() {
            return Ok(Vec::new());
        }

        let mut log_files: Vec<PathBuf> = Vec::new();
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let path = entry.path();
            let meta = fs::symlink_metadata(&path)?;
            if meta.file_type().is_symlink() || !meta.is_file() {
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                log_files.push(path);
            }
        }
        log_files.sort();

        let mut events = Vec::new();
        for log_path in log_files {
            let Some(file_stem) = log_path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let f = File::open(&log_path)?;
            let reader = BufReader::new(f);
            for line_res in reader.lines() {
                let Ok(line) = line_res else {
                    continue;
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(ev) = serde_json::from_str::<GroupDbEvent>(trimmed) {
                    // Enforce per-user log ownership: `<uid>.jsonl` may ONLY emit events for `actor_uid == uid`.
                    if ev.group_id == group_id && ev.app_id == app_id && ev.actor_uid == file_stem {
                        events.push(ev);
                    }
                }
            }
        }
        Ok(events)
    }
}

fn atomic_write_bytes(dest: &Path, bytes: &[u8]) -> Result<()> {
    let parent = dest.parent().ok_or_else(|| anyhow!("Thiếu thư mục cha"))?;
    fs::create_dir_all(parent)?;
    if dest.exists() {
        let meta = fs::symlink_metadata(dest)?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            bail!(
                "Từ chối ghi đè đích là symlink hoặc không phải tệp thường: {}",
                dest.display()
            );
        }
    }
    let seq = NEXT_ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let base_name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("teza_tmp");
    let tmp = parent.join(format!(".{base_name}.{}.{seq}.tmp", std::process::id()));
    {
        let mut f = File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(&tmp, dest)?;
    Ok(())
}

// ============================================================================
// Driver 2: ZaloNativeDriver (Zero-Server over Zalo Group Messages)
// ============================================================================

pub const ZALO_EVENT_PREFIX: &str = "[TezaApp|v1|";
pub const ZALO_APPROVE_PREFIX: &str = "[TezaApp-Approve|";

/// Encodes a `GroupDbEvent` into a dual-line Zalo group message:
/// - Line 1: Clean human-readable Vietnamese summary so mobile Zalo users read it naturally.
/// - Line 2: Compact structured `[TezaApp|v1|...]` machine tag.
pub fn encode_zalo_event_message(
    event: &GroupDbEvent,
    app_display_name: Option<&str>,
    human_summary: Option<&str>,
) -> Result<String> {
    validate_event(event)?;
    let payload_b64 = match (&event.op, &event.payload) {
        (GroupDbOperation::Put, Some(val)) => {
            let json_bytes = serde_json::to_vec(val)?;
            if json_bytes.len() > MAX_EVENT_PAYLOAD_BYTES {
                bail!("Payload sự kiện vượt quá giới hạn cho phép");
            }
            URL_SAFE_NO_PAD.encode(&json_bytes)
        }
        (GroupDbOperation::Put, None) => URL_SAFE_NO_PAD.encode(b"null"),
        (GroupDbOperation::Delete, _) => String::new(),
    };

    let readable = match human_summary.map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => custom.replace(['\r', '\n'], " "),
        None => {
            let app_label = app_display_name
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&event.app_id);
            let actor = if event.actor_name.trim().is_empty() {
                &event.actor_uid
            } else {
                event.actor_name.trim()
            };
            let action_vi = match event.op {
                GroupDbOperation::Put => "cập nhật",
                GroupDbOperation::Delete => "xóa",
            };
            format!(
                "[Mini App: {app_label}] {actor} đã {action_vi} mục {}/{}",
                event.collection, event.record_id
            )
        }
    };

    let tag = format!(
        "{ZALO_EVENT_PREFIX}{}|{}|{}|{}|{}|{}|{}]",
        event.app_id,
        event.op.as_str(),
        event.collection,
        event.record_id,
        event.event_id,
        event.ts_ms,
        payload_b64
    );

    let full = format!("{readable}\n{tag}");
    if full.len() > MAX_ZALO_EVENT_MESSAGE_BYTES {
        bail!("Tin nhắn sự kiện Zalo-Native vượt quá kích thước an toàn");
    }
    Ok(full)
}

/// Parses a Zalo group message for a `[TezaApp|v1|...]` structured event.
///
/// Security invariant: `actor_uid` and `actor_name` are ALWAYS bound from the authenticated
/// Zalo message sender (`sender_uid`, `sender_name`), never from untrusted message text.
pub fn parse_zalo_event_message(
    message_text: &str,
    group_id: &str,
    sender_uid: &str,
    sender_name: &str,
    fallback_ts_ms: i64,
) -> Option<GroupDbEvent> {
    if message_text.len() > MAX_ZALO_EVENT_MESSAGE_BYTES {
        return None;
    }
    for raw_line in message_text.lines() {
        let line = raw_line.trim();
        let Some(inner) = line
            .strip_prefix(ZALO_EVENT_PREFIX)
            .and_then(|s| s.strip_suffix(']'))
        else {
            continue;
        };

        let parts: Vec<&str> = inner.split('|').collect();
        if parts.len() != 7 {
            continue;
        }
        let app_id = parts[0].trim();
        let op = GroupDbOperation::from_op_str(parts[1])?;
        let collection = parts[2].trim();
        let record_id = parts[3].trim();
        let event_id = parts[4].trim();
        let ts_ms = parts[5].trim().parse::<i64>().unwrap_or(fallback_ts_ms);
        let payload_b64 = parts[6].trim();

        if validate_app_id(app_id).is_err()
            || validate_safe_segment("group_id", group_id).is_err()
            || validate_safe_segment("collection", collection).is_err()
            || validate_safe_segment("record_id", record_id).is_err()
            || validate_safe_segment("event_id", event_id).is_err()
            || validate_safe_segment("sender_uid", sender_uid).is_err()
        {
            return None;
        }

        let payload = match op {
            GroupDbOperation::Delete => None,
            GroupDbOperation::Put => {
                let decoded = URL_SAFE_NO_PAD.decode(payload_b64).ok()?;
                if decoded.len() > MAX_EVENT_PAYLOAD_BYTES {
                    return None;
                }
                Some(serde_json::from_slice(&decoded).ok()?)
            }
        };

        return Some(GroupDbEvent {
            event_id: event_id.to_string(),
            group_id: group_id.to_string(),
            app_id: app_id.to_string(),
            collection: collection.to_string(),
            record_id: record_id.to_string(),
            op,
            actor_uid: sender_uid.trim().to_string(),
            actor_name: sender_name.trim().to_string(),
            ts_ms,
            payload,
        });
    }
    None
}

/// Encodes an Admin approval / pin message for Zalo-Native groups:
/// `[TezaApp-Approve|<app_id>|<version>|<sha256>]` paired with a readable Vietnamese header.
pub fn encode_zalo_approval_message(
    app_id: &str,
    version: &str,
    sha256: &str,
    app_display_name: Option<&str>,
) -> Result<String> {
    validate_app_id(app_id)?;
    validate_semver(version)?;
    let clean_sha = sha256.trim().to_ascii_lowercase();
    if clean_sha.len() != 64 || !clean_sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("SHA-256 phê duyệt không hợp lệ (cần đúng 64 ký tự hex)");
    }
    let display = app_display_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(app_id);
    Ok(format!(
        "Đã duyệt Mini App nhóm: {display} (v{version})\n{ZALO_APPROVE_PREFIX}{app_id}|{version}|{clean_sha}]"
    ))
}

/// Parses a Zalo group message for `[TezaApp-Approve|app_id|version|sha256]` and strictly verifies
/// that `actor_uid` is in `admins` (`creator_id` / `admin_ids`).
///
/// Returns:
/// - `Ok(None)` if the message does not contain an approval tag.
/// - `Ok(Some(GroupApprovalRecord))` if valid AND sent by a verified group owner/admin.
/// - `Err(...)` if an approval tag is malformed OR forged by a non-admin member!
pub fn parse_and_verify_zalo_approval_message(
    message_text: &str,
    group_id: &str,
    actor_uid: &str,
    admins: &GroupAdminRoleSet,
    msg_ts_ms: i64,
) -> Result<Option<GroupApprovalRecord>> {
    validate_safe_segment("group_id", group_id)?;

    for raw_line in message_text.lines() {
        let line = raw_line.trim();
        let Some(inner) = line
            .strip_prefix(ZALO_APPROVE_PREFIX)
            .and_then(|s| s.strip_suffix(']'))
        else {
            continue;
        };

        let parts: Vec<&str> = inner.split('|').collect();
        if parts.len() != 3 {
            bail!("Thẻ duyệt [TezaApp-Approve] sai định dạng");
        }
        let app_id = parts[0].trim();
        let version = parts[1].trim();
        let sha256 = parts[2].trim().to_ascii_lowercase();

        validate_app_id(app_id)?;
        validate_semver(version)?;
        if sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            bail!("Mã SHA-256 trong thẻ duyệt không hợp lệ");
        }

        if !admins.is_admin(actor_uid) {
            bail!(
                "Từ chối thẻ duyệt giả mạo từ thành viên '{}' (không phải Trưởng/Phó nhóm)",
                actor_uid.trim()
            );
        }

        return Ok(Some(GroupApprovalRecord {
            group_id: group_id.to_string(),
            app_id: app_id.to_string(),
            version: version.to_string(),
            sha256,
            approved_by_uid: actor_uid.trim().to_string(),
            approved_at_ms: msg_ts_ms,
            package_file: None,
        }));
    }

    Ok(None)
}

/// Zero-server `GroupStorageDriver` backed by Zalo group messages.
///
/// Outbound mutations are queued as human-readable dual-line Zalo messages via `take_outbound_messages()`,
/// and incoming/historical Zalo messages are ingested via `ingest_zalo_message(...)`.
#[derive(Debug, Default)]
pub struct ZaloNativeDriver {
    events: RwLock<Vec<GroupDbEvent>>,
    outbound_messages: RwLock<Vec<(String, String)>>,
}

impl ZaloNativeDriver {
    pub fn new() -> Self {
        Self::default()
    }

    /// Ingests a Zalo group message into the local event log if it carries a valid `[TezaApp|v1|...]` tag.
    pub fn ingest_zalo_message(
        &self,
        group_id: &str,
        sender_uid: &str,
        sender_name: &str,
        message_text: &str,
        msg_ts_ms: i64,
    ) -> Option<GroupDbEvent> {
        let ev = parse_zalo_event_message(message_text, group_id, sender_uid, sender_name, msg_ts_ms)?;
        if let Ok(mut guard) = self.events.write() {
            guard.push(ev.clone());
        }
        Some(ev)
    }

    /// Appends an event and encodes a custom human-readable Zalo message into the outbound queue.
    pub fn append_event_with_summary(
        &self,
        event: &GroupDbEvent,
        app_display_name: Option<&str>,
        human_summary: Option<&str>,
    ) -> Result<String> {
        let msg = encode_zalo_event_message(event, app_display_name, human_summary)?;
        if let Ok(mut guard) = self.events.write() {
            guard.push(event.clone());
        }
        if let Ok(mut out) = self.outbound_messages.write() {
            out.push((event.group_id.clone(), msg.clone()));
        }
        Ok(msg)
    }

    /// Drains queued `(group_id, formatted_zalo_message)` payloads ready to send via `zalo-core`.
    pub fn drain_outbound_messages(&self) -> Vec<(String, String)> {
        if let Ok(mut out) = self.outbound_messages.write() {
            std::mem::take(&mut *out)
        } else {
            Vec::new()
        }
    }
}

impl GroupStorageDriver for ZaloNativeDriver {
    fn kind(&self) -> GroupDriverKind {
        GroupDriverKind::ZaloNative
    }

    fn append_event(&self, event: &GroupDbEvent) -> Result<()> {
        let _ = self.append_event_with_summary(event, None, None)?;
        Ok(())
    }

    fn list_events(&self, group_id: &str, app_id: &str) -> Result<Vec<GroupDbEvent>> {
        let guard = self
            .events
            .read()
            .map_err(|_| anyhow!("Lỗi khóa bộ đệm sự kiện ZaloNativeDriver"))?;
        Ok(guard
            .iter()
            .filter(|ev| ev.group_id == group_id && ev.app_id == app_id)
            .cloned()
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::builtins::{pack_builtin_miniapp, BUILTIN_ID_OVERTIME_REGISTER};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let mut dir = std::env::temp_dir();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        dir.push(format!("teza-miniapp-drv-{label}-{}-{nanos}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_event(
        event_id: &str,
        actor_uid: &str,
        record_id: &str,
        op: GroupDbOperation,
        ts_ms: i64,
        payload: Option<serde_json::Value>,
    ) -> GroupDbEvent {
        GroupDbEvent {
            event_id: event_id.into(),
            group_id: "g_1001".into(),
            app_id: BUILTIN_ID_OVERTIME_REGISTER.into(),
            collection: "entries".into(),
            record_id: record_id.into(),
            op,
            actor_uid: actor_uid.into(),
            actor_name: format!("User {actor_uid}"),
            ts_ms,
            payload,
        }
    }

    #[test]
    fn shared_folder_driver_handles_concurrent_multi_user_logs_lww_and_approvals() {
        let dir = unique_temp_dir("shared");
        let drv = SharedFolderDriver::new(&dir);

        // User 1 submits entry, then User 2 (admin) approves the SAME record_id in a separate `<uid>.jsonl` file!
        let ev1 = sample_event(
            "ev_1",
            "u_emp1",
            "2026-12-03_u_emp1",
            GroupDbOperation::Put,
            1000,
            Some(serde_json::json!({"hours": 2, "status": "pending"})),
        );
        let ev2 = sample_event(
            "ev_2",
            "u_emp2",
            "2026-12-03_u_emp2",
            GroupDbOperation::Put,
            1050,
            Some(serde_json::json!({"hours": 3, "status": "pending"})),
        );
        let ev3_approve = sample_event(
            "ev_3",
            "u_admin",
            "2026-12-03_u_emp1",
            GroupDbOperation::Put,
            2000,
            Some(serde_json::json!({"hours": 2, "status": "approved"})),
        );
        // Duplicate delivery of ev1 must be deduplicated cleanly.
        drv.append_event(&ev1).unwrap();
        drv.append_event(&ev1).unwrap();
        drv.append_event(&ev2).unwrap();
        drv.append_event(&ev3_approve).unwrap();

        // Verify per-user JSONL isolation (`u_emp1.jsonl`, `u_emp2.jsonl`, `u_admin.jsonl`).
        let ev_dir = dir
            .join("groups")
            .join("g_1001")
            .join(BUILTIN_ID_OVERTIME_REGISTER)
            .join("events");
        assert!(ev_dir.join("u_emp1.jsonl").is_file());
        assert!(ev_dir.join("u_emp2.jsonl").is_file());
        assert!(ev_dir.join("u_admin.jsonl").is_file());

        let rec1 = drv
            .get_record("g_1001", BUILTIN_ID_OVERTIME_REGISTER, "entries", "2026-12-03_u_emp1")
            .unwrap()
            .unwrap();
        assert_eq!(rec1.payload["status"], "approved");
        assert_eq!(rec1.updated_by_uid, "u_admin");

        // Delete removes record cleanly.
        let ev4_del = sample_event(
            "ev_4",
            "u_emp2",
            "2026-12-03_u_emp2",
            GroupDbOperation::Delete,
            3000,
            None,
        );
        drv.append_event(&ev4_del).unwrap();
        let all = drv
            .list_records("g_1001", BUILTIN_ID_OVERTIME_REGISTER, "entries", None)
            .unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].record_id, "2026-12-03_u_emp1");

        // Pending submission -> Admin approval -> Tamper detection!
        let (packed, pkg_bytes) = pack_builtin_miniapp(BUILTIN_ID_OVERTIME_REGISTER).unwrap();
        let pending = drv
            .submit_pending_package("g_1001", &pkg_bytes, "u_emp1", 4000)
            .unwrap();
        assert_eq!(pending.sha256, packed.sha256);
        assert_eq!(drv.list_pending_packages("g_1001").unwrap().len(), 1);

        let admins = GroupAdminRoleSet {
            creator_id: "u_owner".into(),
            admin_ids: vec!["u_admin".into()],
        };

        // Regular member CANNOT approve.
        assert!(drv
            .approve_pending_package(
                "g_1001",
                &packed.manifest.id,
                &packed.manifest.version,
                &packed.sha256,
                "u_emp1",
                &admins,
                5000
            )
            .is_err());

        // Admin approves with matching SHA-256.
        let approved = drv
            .approve_pending_package(
                "g_1001",
                &packed.manifest.id,
                &packed.manifest.version,
                &packed.sha256,
                "u_admin",
                &admins,
                5000,
            )
            .unwrap();
        assert_eq!(approved.sha256, packed.sha256);
        assert!(drv.list_pending_packages("g_1001").unwrap().is_empty());

        // Verified load succeeds.
        let (rec, loaded_pkg) = drv
            .load_verified_approved_package("g_1001", &packed.manifest.id, &packed.manifest.version)
            .unwrap();
        assert_eq!(rec.approved_by_uid, "u_admin");
        assert_eq!(loaded_pkg.sha256, packed.sha256);

        // Colliding resubmission of same (app_id, version) with different content/SHA-256 is rejected!
        let mut alt_files = packed.files.clone();
        alt_files.insert("extra.txt".into(), b"different".to_vec());
        let alt_bytes = crate::miniapps::package::build_teza_app_zip_bytes(&alt_files).unwrap();
        assert!(drv
            .submit_pending_package("g_1001", &alt_bytes, "u_emp1", 5500)
            .is_err());

        // Mutate 1 byte of the approved `.teza-app` file -> MUST fail SHA-256 check!
        let approved_file = dir
            .join("groups")
            .join("g_1001")
            .join("approved")
            .join(approved.package_file.unwrap());
        let mut tampered = fs::read(&approved_file).unwrap();
        tampered[0] ^= 0xff;
        fs::write(&approved_file, tampered).unwrap();
        assert!(drv
            .load_verified_approved_package("g_1001", &packed.manifest.id, &packed.manifest.version)
            .is_err());

        // P0-1: Forged `actor_uid` inside `u_emp1.jsonl` must be ignored by `list_events`.
        let forged_ev = sample_event(
            "ev_forged",
            "u_admin",
            "2026-12-03_forged",
            GroupDbOperation::Put,
            9999,
            Some(serde_json::json!({"status": "approved"})),
        );
        let mut emp_log = OpenOptions::new()
            .append(true)
            .open(ev_dir.join("u_emp1.jsonl"))
            .unwrap();
        writeln!(emp_log, "{}", serde_json::to_string(&forged_ev).unwrap()).unwrap();
        assert!(drv
            .get_record("g_1001", BUILTIN_ID_OVERTIME_REGISTER, "entries", "2026-12-03_forged")
            .unwrap()
            .is_none());

        // P0-1: Traversal in `registry.json` `packageFile` must be rejected!
        let reg_path = dir.join("groups").join("g_1001").join("approved").join("registry.json");
        let evil_reg = serde_json::json!({
            "schemaVersion": 1,
            "groupId": "g_1001",
            "approvals": [{
                "groupId": "g_1001",
                "appId": packed.manifest.id,
                "version": packed.manifest.version,
                "sha256": packed.sha256,
                "approvedByUid": "u_admin",
                "approvedAtMs": 5000,
                "packageFile": "../../outside.teza-app"
            }]
        });
        fs::write(&reg_path, serde_json::to_vec_pretty(&evil_reg).unwrap()).unwrap();
        assert!(drv
            .load_verified_approved_package("g_1001", &packed.manifest.id, &packed.manifest.version)
            .is_err());

        // P1-5: GroupDriverKind serde values match core-store and frontend-ui exactly.
        assert_eq!(serde_json::to_string(&GroupDriverKind::ZaloNative).unwrap(), "\"zalo_native\"");
        assert_eq!(serde_json::to_string(&GroupDriverKind::SharedFolder).unwrap(), "\"shared_folder\"");
        assert_eq!(serde_json::to_string(&GroupDriverKind::Hub).unwrap(), "\"hub\"");
        assert_eq!(GroupDriverKind::from_driver_str("zalo_native"), Some(GroupDriverKind::ZaloNative));
        assert_eq!(GroupDriverKind::from_driver_str("shared_folder"), Some(GroupDriverKind::SharedFolder));
        assert_eq!(GroupDriverKind::from_driver_str("hub"), Some(GroupDriverKind::Hub));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn zalo_native_driver_encodes_human_readable_events_and_verifies_admin_approvals() {
        let drv = ZaloNativeDriver::new();
        let ev = sample_event(
            "ev_10",
            "u_emp1",
            "2026-12-03_u_emp1",
            GroupDbOperation::Put,
            1_700_000_000_000,
            Some(serde_json::json!({"date": "2026-12-03", "hours": 3, "reason": "Chốt sổ"})),
        );

        let encoded = drv
            .append_event_with_summary(
                &ev,
                Some("Đăng ký tăng ca"),
                Some("Nguyễn Văn A đăng ký tăng ca 03/12 (3h - Chốt sổ)"),
            )
            .unwrap();
        assert!(encoded.starts_with("Nguyễn Văn A đăng ký tăng ca 03/12 (3h - Chốt sổ)\n[TezaApp|v1|"));

        // Another client ingests the Zalo message; actor_uid is bound to authenticated sender_uid.
        let peer = ZaloNativeDriver::new();
        let parsed = peer
            .ingest_zalo_message("g_1001", "u_emp1", "Nguyễn Văn A", &encoded, 1_700_000_000_001)
            .unwrap();
        assert_eq!(parsed.actor_uid, "u_emp1");
        assert_eq!(parsed.payload.as_ref().unwrap()["hours"], 3);

        let list = peer
            .list_records("g_1001", BUILTIN_ID_OVERTIME_REGISTER, "entries", None)
            .unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].payload["reason"], "Chốt sổ");

        // Admin approval message codec & authorization check.
        let sha = "a".repeat(64);
        let msg = encode_zalo_approval_message(
            BUILTIN_ID_OVERTIME_REGISTER,
            "1.0.0",
            &sha,
            Some("Đăng ký tăng ca"),
        )
        .unwrap();
        assert!(msg.contains("Đã duyệt Mini App nhóm: Đăng ký tăng ca (v1.0.0)"));
        assert!(msg.contains(&format!("[TezaApp-Approve|{BUILTIN_ID_OVERTIME_REGISTER}|1.0.0|{sha}]")));

        // GroupAdminRoleSet::is_admin normalizes Zalo numeric `_device` suffixes (e.g. `10001_0` == `10001`)
        let suffixed_admins = GroupAdminRoleSet {
            creator_id: "10001_0".into(),
            admin_ids: vec!["20002_1".into()],
        };
        assert!(suffixed_admins.is_admin("10001"));
        assert!(suffixed_admins.is_admin("10001_2"));
        assert!(suffixed_admins.is_admin("20002"));
        assert!(!suffixed_admins.is_admin("30003"));

        let admins = GroupAdminRoleSet {
            creator_id: "u_owner".into(),
            admin_ids: vec!["u_deputy".into()],
        };

        // Regular message -> Ok(None)
        assert!(parse_and_verify_zalo_approval_message("Hello team", "g_1001", "u_member", &admins, 100)
            .unwrap()
            .is_none());

        // Forged approval tag from non-admin -> Err!
        assert!(parse_and_verify_zalo_approval_message(&msg, "g_1001", "u_member", &admins, 100).is_err());

        // Creator & deputy admin both verify cleanly.
        let by_owner = parse_and_verify_zalo_approval_message(&msg, "g_1001", "u_owner", &admins, 100)
            .unwrap()
            .unwrap();
        assert_eq!(by_owner.sha256, sha);
        assert_eq!(by_owner.approved_by_uid, "u_owner");

        let by_deputy = parse_and_verify_zalo_approval_message(&msg, "g_1001", "u_deputy", &admins, 100)
            .unwrap()
            .unwrap();
        assert_eq!(by_deputy.approved_by_uid, "u_deputy");
    }
}
