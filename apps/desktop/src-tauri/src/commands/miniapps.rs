//! Tauri IPC commands, `teza-app://` protocol handler, `MiniAppManager`,
//! permission-gated RPC dispatcher, SSRF-safe Relay-aware `net.fetch` proxy,
//! and zero-server group storage integration (`ZaloNativeDriver` & `SharedFolderDriver`).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64_STANDARD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use zalo_core::chat::{messaging, threads, MessageDto, ThreadKind};
use zalo_core::crypto::constant_time_eq;
use zalo_core::media_vault::generate_protocol_token;
use zalo_core::relay::{reqwest, RelayConfig};
use zalo_core::store::{
    MessageStore, MiniAppGroupBindingRecord, MiniAppGroupDriverConfig, MiniAppInstallRecord,
    MiniAppPermissionRecord, MINIAPP_BINDING_APPROVED, MINIAPP_BINDING_PENDING,
    MINIAPP_DRIVER_HUB, MINIAPP_DRIVER_SHARED_FOLDER, MINIAPP_DRIVER_ZALO_NATIVE,
    MINIAPP_PERMISSION_ALLOW, MINIAPP_PERMISSION_DENY, MINIAPP_PERMISSION_PROMPT,
};

use crate::clipboard;
use crate::commands::chat::persist_and_emit_sent_message;
use crate::commands::media::{record_recent_saved_file, SavedFileResult};
use crate::file_dialog;
use crate::miniapps::builtins::{
    get_builtin_miniapp, pack_builtin_miniapp, BUILTIN_MINIAPPS,
};
use crate::miniapps::drafts::{
    validate_draft_file_map, validate_draft_id, DraftWorkspace, ForkDraftOptions, ForkDraftResult,
};
use crate::miniapps::drivers::{
    encode_zalo_approval_message, encode_zalo_event_message,
    parse_and_verify_zalo_approval_message, parse_zalo_event_message, reduce_group_db_events,
    GroupAdminRoleSet, GroupDbEvent, GroupDbFilter, GroupDbOperation, GroupDbRecord,
    GroupStorageDriver, SharedFolderDriver, ZaloNativeDriver, ZALO_APPROVE_PREFIX,
};
use crate::miniapps::hub_driver::{
    has_hub_token, load_all_hub_tokens_by_origin, load_hub_token, save_hub_token,
    validate_and_canonicalize_hub_url, HubClient, HubRealtimeManager, MiniAppHubChallengeDto,
    MiniAppHubStatusDto, MiniAppHubTokenStatusDto, MiniAppHubVerifyResultDto,
};
use crate::miniapps::manifest::{
    validate_app_id, validate_relative_asset_path, MiniAppManifest, MiniAppPermission,
    MiniAppScope,
};
use crate::miniapps::net_proxy::{
    validate_net_fetch_request, validate_resolved_ip_for_net_fetch, validate_url_against_manifest,
    NetFetchRequest, NetProxyPolicyOptions, NET_PROXY_MAX_RESPONSE_BODY_BYTES,
};
use crate::miniapps::package::{
    build_teza_app_zip_bytes, load_local_miniapp_package, load_miniapp_from_dir,
    parse_teza_app_zip_bytes, sha256_file, unpack_teza_app_bytes_to_dir, verify_sha256_hex,
    PackedMiniApp, MAX_PACKAGE_ARCHIVE_BYTES,
};
use crate::miniapps::protocol::{
    build_strict_csp_header, inject_html_bootstrap, parse_teza_app_uri, resolve_mime_type,
    MiniAppProtocolResolver, MiniAppProtocolResponse, MiniAppProtocolRoute, MINIAPP_HTML_CSP,
};
use crate::miniapps::sdk_assets::SKILL_MD_CONTENT;
use crate::miniapps::store_client::{
    compare_semver, download_and_verify_store_package, evaluate_permission_escalation,
    fetch_store_catalog, find_and_download_store_package_by_sha, load_store_sources,
    save_store_sources, MiniAppStoreCatalogDto, MiniAppStoreSourceDto, MiniAppStoreSourceInput,
    StoreFetchOptions,
};
use crate::miniapps::xlsx_export::{build_xlsx_from_rpc_params, sanitize_xlsx_filename};
use crate::runtime::{chrono_now_ms, clear_expired_session, expired_code, main_window_hwnd, AppState};

const MAX_ACTIVE_SESSIONS: usize = 32;
const MAX_COMPOSER_INSERT_BYTES: usize = 64 * 1024;
const MAX_POST_SUMMARY_BYTES: usize = 16 * 1024;
const MAX_CSV_EXPORT_BYTES: usize = 10 * 1024 * 1024;
const MAX_XLSX_EXPORT_BYTES: usize = 10 * 1024 * 1024;
const MAX_IMAGE_EXPORT_BYTES: usize = 8 * 1024 * 1024;
const MAX_IMAGE_DIMENSION: u32 = 8192;
const MAX_IMAGE_DECODED_RGBA_BYTES: usize = 64 * 1024 * 1024;
const MAX_NET_FETCH_REDIRECTS: usize = 5;
const ZALO_NATIVE_SCAN_LIMIT: usize = 1000;

static MINIAPP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone)]
struct BuiltinSeedMeta {
    app_id: String,
    version: String,
    sha256: String,
    scope: String,
    manifest_json: String,
    manifest: MiniAppManifest,
}

fn cached_builtin_seeds() -> &'static [BuiltinSeedMeta] {
    static SEEDS: OnceLock<Vec<BuiltinSeedMeta>> = OnceLock::new();
    SEEDS.get_or_init(|| {
        BUILTIN_MINIAPPS
            .iter()
            .filter_map(|b| {
                let (packed, _) = pack_builtin_miniapp(b.id).ok()?;
                Some(BuiltinSeedMeta {
                    app_id: packed.manifest.id.clone(),
                    version: packed.manifest.version.clone(),
                    sha256: packed.sha256,
                    scope: packed.manifest.scope.as_str().to_string(),
                    manifest_json: b.manifest_json.to_string(),
                    manifest: packed.manifest,
                })
            })
            .collect()
    })
}

pub(crate) fn find_builtin_seed(app_id: &str) -> Option<(MiniAppManifest, String, String)> {
    cached_builtin_seeds()
        .iter()
        .find(|s| s.app_id == app_id)
        .map(|s| (s.manifest.clone(), s.sha256.clone(), s.manifest_json.clone()))
}

// ============================================================================
// Public DTOs (Exact Contract with Frontend `types.ts` & `bridge.ts`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppInstallDto {
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub scope: String,
    pub source: String,
    pub manifest: MiniAppManifest,
    pub enabled: bool,
    pub installed_at: i64,
    pub updated_at: i64,
    pub is_builtin: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppSessionDto {
    pub session_id: String,
    pub app_id: String,
    pub entry_url: String,
    pub channel_token: String,
    pub is_sandbox_preview: bool,
    pub draft_id: Option<String>,
    pub thread_id: Option<String>,
    pub group_id: Option<String>,
    pub manifest: MiniAppManifest,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppGroupBindingDto {
    pub group_id: String,
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub status: String,
    pub submitted_by: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submitted_by_name: Option<String>,
    pub approved_by: String,
    pub reject_reason: String,
    pub manifest: MiniAppManifest,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_path: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppGroupOverviewDto {
    pub group_id: String,
    pub driver: MiniAppGroupDriverConfig,
    pub bindings: Vec<MiniAppGroupBindingDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppStoreInstallResultDto {
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub scope: String,
    pub installed_personal: bool,
    pub group_binding: Option<MiniAppGroupBindingDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppRpcErrorDto {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permission: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppRpcResponseDto {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<MiniAppRpcErrorDto>,
}

impl MiniAppRpcResponseDto {
    pub fn ok(result: Value) -> Self {
        Self {
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            ok: false,
            result: None,
            error: Some(MiniAppRpcErrorDto {
                code: code.into(),
                message: message.into(),
                permission: None,
            }),
        }
    }

    pub fn perm_err(
        code: impl Into<String>,
        permission: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            ok: false,
            result: None,
            error: Some(MiniAppRpcErrorDto {
                code: code.into(),
                message: message.into(),
                permission: Some(permission.into()),
            }),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct MiniAppComposerInsertEvent {
    pub app_id: String,
    pub thread_id: Option<String>,
    pub text: String,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MiniAppJumpToMessageEvent {
    pub app_id: String,
    pub thread_id: Option<String>,
    pub msg_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MiniAppChatPostSummaryEvent {
    pub request_id: String,
    pub app_id: String,
    pub app_name: String,
    pub thread_id: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_filename: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_height: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MiniAppToastEvent {
    pub app_id: String,
    pub message: String,
    pub tone: String,
}

// ============================================================================
// Session Manager (`MiniAppManager`) & `teza-app://` Protocol Handler
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MiniAppSessionRouteKind {
    Builtin,
    Installed,
    Draft,
    GroupPackage,
}

#[derive(Debug, Clone)]
pub struct MiniAppActiveSession {
    pub session_id: String,
    pub app_id: String,
    pub thread_id: Option<String>,
    pub group_id: Option<String>,
    pub channel_token: String,
    pub is_draft_preview: bool,
    pub is_sandbox_preview: bool,
    pub draft_id: Option<String>,
    pub manifest: MiniAppManifest,
    pub route_kind: MiniAppSessionRouteKind,
    /// Verified in-memory files for installed/group/pending `.teza-app` packages (TOCTOU & tamper proof).
    pub package_files: Option<Arc<BTreeMap<String, Vec<u8>>>>,
    pub created_at_ms: i64,
    /// Ephemeral per-session storage used strictly when `is_sandbox_preview == true`.
    pub sandbox_local_kv: HashMap<(String, String), Value>,
    pub sandbox_group_db: HashMap<(String, String), GroupDbRecord>,
}

#[derive(Debug, Clone)]
struct CachedZaloNativeEvent {
    msg_id: Option<String>,
    cli_msg_id: Option<String>,
    event: GroupDbEvent,
}

const MAX_ZALO_NATIVE_CACHE_EVENTS: usize = 2048;

pub struct MiniAppManager {
    data_dir: PathBuf,
    storage_dir: PathBuf,
    installed_dir: PathBuf,
    packages_dir: PathBuf,
    drafts: DraftWorkspace,
    resolver: MiniAppProtocolResolver,
    sessions: std::sync::Mutex<HashMap<String, MiniAppActiveSession>>,
    zalo_native_cache: std::sync::Mutex<Vec<CachedZaloNativeEvent>>,
    hub_realtime: HubRealtimeManager,
}

impl MiniAppManager {
    pub fn new(data_dir: &Path) -> Self {
        let storage_dir = data_dir.join("miniapps");
        let installed_dir = storage_dir.join("installed");
        let packages_dir = storage_dir.join("packages");
        let drafts = DraftWorkspace::from_data_dir(data_dir);
        let resolver = MiniAppProtocolResolver::new(&installed_dir, drafts.clone());
        Self {
            data_dir: data_dir.to_path_buf(),
            storage_dir,
            installed_dir,
            packages_dir,
            drafts,
            resolver,
            sessions: std::sync::Mutex::new(HashMap::new()),
            zalo_native_cache: std::sync::Mutex::new(Vec::new()),
            hub_realtime: HubRealtimeManager::new(),
        }
    }

    pub(crate) fn ensure_hub_realtime(
        &self,
        app: &AppHandle,
        group_id: &str,
        hub_url: &str,
        relay: RelayConfig,
    ) {
        let Ok(Some(token)) = load_hub_token(&self.data_dir, hub_url) else {
            return;
        };
        let app_for_emit = app.clone();
        let _ = self.hub_realtime.ensure_subscribed(
            group_id,
            hub_url,
            token,
            relay,
            Arc::new(move |ev| {
                let _ = app_for_emit.emit("miniapp://group-updated", &ev);
            }),
        );
    }

    pub(crate) fn unsubscribe_hub_group(&self, group_id: &str) {
        self.hub_realtime.unsubscribe_group(group_id);
    }

    pub(crate) fn disconnect_hub_url(&self, canonical_hub_url: &str) {
        self.hub_realtime.disconnect_hub_url(canonical_hub_url);
    }

    pub(crate) fn stop_all_hub_realtime(&self) {
        self.hub_realtime.stop_all();
    }

    #[allow(dead_code)]
    pub fn storage_dir(&self) -> &Path {
        &self.storage_dir
    }

    #[allow(dead_code)]
    pub fn installed_dir(&self) -> &Path {
        &self.installed_dir
    }

    #[allow(dead_code)]
    pub fn drafts(&self) -> &DraftWorkspace {
        &self.drafts
    }

    pub fn personal_package_path(&self, app_id: &str) -> Result<PathBuf, String> {
        validate_app_id(app_id).map_err(|e| e.to_string())?;
        Ok(self
            .packages_dir
            .join("personal")
            .join(format!("{app_id}.teza-app")))
    }

    pub fn group_package_path(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
    ) -> Result<PathBuf, String> {
        let safe_gid = sanitize_path_segment(group_id, "group_id")?;
        validate_app_id(app_id).map_err(|e| e.to_string())?;
        let safe_ver = sanitize_path_segment(version, "version")?;
        Ok(self
            .packages_dir
            .join("groups")
            .join(safe_gid)
            .join(format!("{app_id}_{safe_ver}.teza-app")))
    }

    pub fn installed_app_dir(&self, app_id: &str) -> Result<PathBuf, String> {
        validate_app_id(app_id).map_err(|e| e.to_string())?;
        Ok(self.installed_dir.join(app_id))
    }

    pub fn register_session(&self, session: MiniAppActiveSession) {
        let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() >= MAX_ACTIVE_SESSIONS {
            if let Some(oldest_id) = map
                .values()
                .min_by_key(|s| s.created_at_ms)
                .map(|s| s.session_id.clone())
            {
                map.remove(&oldest_id);
            }
        }
        map.insert(session.session_id.clone(), session);
    }

    pub fn get_session(&self, session_id: &str) -> Option<MiniAppActiveSession> {
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.get(session_id.trim()).cloned()
    }

    pub fn with_session_mut<F, R>(&self, session_id: &str, f: F) -> Option<R>
    where
        F: FnOnce(&mut MiniAppActiveSession) -> R,
    {
        let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.get_mut(session_id.trim()).map(f)
    }

    pub fn remove_session(&self, session_id: &str) -> bool {
        let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(session_id.trim()).is_some()
    }

    pub fn close_sessions_for_app(&self, app_id: &str) {
        let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, s| s.app_id != app_id);
    }

    pub fn close_sessions_for_group_app(&self, group_id: &str, app_id: &str) {
        let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, s| !(s.app_id == app_id && s.group_id.as_deref() == Some(group_id)));
    }

    pub fn clear_all_sessions(&self) {
        let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.clear();
        drop(map);
        let mut cache = self
            .zalo_native_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        cache.clear();
        drop(cache);
        self.hub_realtime.stop_all();
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn cache_zalo_native_event(
        &self,
        group_id: &str,
        sender_uid: &str,
        sender_name: &str,
        message_text: &str,
        msg_ts_ms: i64,
        msg_id: Option<String>,
        cli_msg_id: Option<String>,
    ) {
        let Some(event) =
            parse_zalo_event_message(message_text, group_id, sender_uid, sender_name, msg_ts_ms)
        else {
            return;
        };
        let norm_mid = msg_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let norm_cli = cli_msg_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let mut cache = self
            .zalo_native_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if cache.len() >= MAX_ZALO_NATIVE_CACHE_EVENTS {
            let overflow = cache.len() + 1 - MAX_ZALO_NATIVE_CACHE_EVENTS;
            cache.drain(..overflow);
        }
        cache.push(CachedZaloNativeEvent {
            msg_id: norm_mid,
            cli_msg_id: norm_cli,
            event,
        });
    }

    pub(crate) fn collect_zalo_native_events(
        &self,
        group_id: &str,
        app_id: &str,
        messages: &[MessageDto],
    ) -> Vec<GroupDbEvent> {
        let drv = ZaloNativeDriver::new();
        let mut recalled_msg_ids: HashSet<&str> = HashSet::new();
        let mut recalled_event_ids: HashSet<String> = HashSet::new();

        for msg in messages {
            if msg.is_recalled {
                let mid = msg.msg_id.trim();
                if !mid.is_empty() {
                    recalled_msg_ids.insert(mid);
                }
                if let Some(cli) = msg.cli_msg_id.as_deref().map(str::trim).filter(|s| !s.is_empty())
                {
                    recalled_msg_ids.insert(cli);
                }
                if let Some(ev) = parse_zalo_event_message(
                    &msg.text,
                    group_id,
                    &msg.sender_id,
                    &msg.sender_name,
                    msg.ts,
                ) {
                    if ev.app_id == app_id {
                        recalled_event_ids.insert(ev.event_id);
                    }
                }
            } else {
                let _ = drv.ingest_zalo_message(
                    group_id,
                    &msg.sender_id,
                    &msg.sender_name,
                    &msg.text,
                    msg.ts,
                );
            }
        }

        let mut all_events = drv.list_events(group_id, app_id).unwrap_or_default();
        let mut cache = self
            .zalo_native_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !recalled_msg_ids.is_empty() || !recalled_event_ids.is_empty() {
            cache.retain(|entry| {
                if entry.event.group_id != group_id {
                    return true;
                }
                let mid_recalled = entry
                    .msg_id
                    .as_deref()
                    .is_some_and(|id| recalled_msg_ids.contains(id));
                let cli_recalled = entry
                    .cli_msg_id
                    .as_deref()
                    .is_some_and(|id| recalled_msg_ids.contains(id));
                let ev_recalled = recalled_event_ids.contains(&entry.event.event_id);
                !(mid_recalled || cli_recalled || ev_recalled)
            });
        }
        for entry in cache.iter() {
            if entry.event.group_id == group_id && entry.event.app_id == app_id {
                all_events.push(entry.event.clone());
            }
        }
        all_events
    }

    fn find_matching_session_for_route(
        &self,
        sid: Option<&str>,
        route: &MiniAppProtocolRoute,
    ) -> Option<MiniAppActiveSession> {
        let sid_clean = sid.map(str::trim).filter(|s| !s.is_empty())?;
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let session = map.get(sid_clean)?;
        let matches = match route {
            MiniAppProtocolRoute::Sdk { .. } => false,
            MiniAppProtocolRoute::Builtin { app_id, .. } => {
                session.route_kind == MiniAppSessionRouteKind::Builtin && session.app_id == *app_id
            }
            MiniAppProtocolRoute::Installed { app_id, .. } => {
                matches!(
                    session.route_kind,
                    MiniAppSessionRouteKind::Installed | MiniAppSessionRouteKind::GroupPackage
                ) && session.app_id == *app_id
            }
            MiniAppProtocolRoute::Draft { draft_id, .. } => {
                session.is_draft_preview && session.draft_id.as_deref() == Some(draft_id.as_str())
            }
        };
        if matches {
            Some(session.clone())
        } else {
            None
        }
    }

    fn has_active_draft_session(&self, draft_id: &str) -> bool {
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.values()
            .any(|s| s.is_draft_preview && s.draft_id.as_deref() == Some(draft_id))
    }

    fn has_session_id(&self, sid: &str) -> bool {
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.contains_key(sid)
    }

    /// Rewrites session-scoped `/app/<sid>/<app_id>/<rel_path>` URIs into canonical
    /// `/app/<app_id>/<rel_path>` form while returning the extracted `<sid>` so relative
    /// subresource loads (`app.js`, `style.css`, etc.) stay strictly bound to their session.
    /// Legacy `/app/<app_id>/<rel_path>` URIs are left untouched (`(None, None)`).
    fn rewrite_session_scoped_app_uri(&self, raw_uri: &str) -> (Option<String>, Option<String>) {
        let trimmed = raw_uri.trim();
        let (before_frag, frag_opt) = match trimmed.split_once('#') {
            Some((a, b)) => (a, Some(b)),
            None => (trimmed, None),
        };
        let (before_query, query_opt) = match before_frag.split_once('?') {
            Some((a, b)) => (a, Some(b)),
            None => (before_frag, None),
        };

        const APP_PREFIXES: [&str; 4] = [
            "http://teza-app.localhost/app/",
            "https://teza-app.localhost/app/",
            "teza-app://localhost/app/",
            "teza-app://app/",
        ];
        let matched = APP_PREFIXES
            .iter()
            .find_map(|p| before_query.strip_prefix(p).map(|rest| (*p, rest)));
        let Some((prefix, after_app)) = matched else {
            return (None, None);
        };
        let Some((seg1, rest1)) = after_app.split_once('/') else {
            return (None, None);
        };
        if !is_valid_miniapp_sid(seg1) {
            return (None, None);
        }
        let (seg2, asset_rest) = match rest1.split_once('/') {
            Some((id, rest)) => (id, rest),
            None => (rest1, ""),
        };
        if validate_app_id(seg2).is_err() {
            return (None, None);
        }
        // Disambiguate `/app/<sid>/<app_id>/<rel_path>` from legacy `/app/<app_id>/<dir>/<file>`:
        // treat `seg1` as `<sid>` only if it is an active session ID OR cannot be a valid `app_id`
        // (e.g. `ma_<hex>` contains `_`, which `validate_app_id` strictly forbids).
        let seg1_is_session = self.has_session_id(seg1) || validate_app_id(seg1).is_err();
        if !seg1_is_session {
            return (None, None);
        }

        let mut rewritten = String::with_capacity(trimmed.len() + 12);
        rewritten.push_str(prefix);
        rewritten.push_str(seg2);
        if asset_rest.is_empty() {
            rewritten.push_str("/index.html");
        } else {
            rewritten.push('/');
            rewritten.push_str(asset_rest);
        }
        if let Some(q) = query_opt {
            rewritten.push('?');
            rewritten.push_str(q);
        }
        if let Some(f) = frag_opt {
            rewritten.push('#');
            rewritten.push_str(f);
        }
        (Some(rewritten), Some(seg1.to_string()))
    }

    fn find_active_installed_session_files(
        &self,
        app_id: &str,
    ) -> Option<Arc<BTreeMap<String, Vec<u8>>>> {
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        // Prefer the newest active non-sandbox Installed/GroupPackage session for `app_id`
        // carrying SHA-256-verified in-memory files (never fall back to unverified disk
        // directories, and strictly exclude `is_sandbox_preview` / `is_draft_preview` sessions
        // so an untrusted pending preview can NEVER serve assets to a live approved session).
        map.values()
            .filter(|s| {
                matches!(
                    s.route_kind,
                    MiniAppSessionRouteKind::Installed | MiniAppSessionRouteKind::GroupPackage
                ) && s.app_id == app_id
                    && !s.is_sandbox_preview
                    && !s.is_draft_preview
            })
            .max_by_key(|s| s.created_at_ms)
            .and_then(|s| s.package_files.clone())
    }

    /// Resolves a `teza-app://` or `http(s)://teza-app.localhost/...` protocol request.
    ///
    /// Security invariants:
    /// - NEVER trusts `?token=` query params from the request URI (always strips query string).
    /// - Supports session-scoped `/app/<sid>/<app_id>/<rel_path>` paths so relative subresources
    ///   stay strictly pinned to their originating session (preventing sandbox-to-live confusion).
    /// - Injects `channel_token` into HTML documents ONLY when `<sid>` (path or `?sid=`) matches an
    ///   active session whose route (`app_id` / `draft_id` / `route_kind`) strictly matches the URI.
    /// - Returns `403 Forbidden` for HTML documents missing a valid matching `sid` or conflicting IDs.
    /// - Always applies `MINIAPP_HTML_CSP` / `MINIAPP_ASSET_CSP` + `X-Content-Type-Options: nosniff`.
    pub fn resolve_protocol_request(
        &self,
        method_is_get_or_head: bool,
        raw_uri: &str,
    ) -> MiniAppProtocolResponse {
        if !method_is_get_or_head {
            return MiniAppProtocolResponse::error(405, "Method Not Allowed");
        }

        let (rewritten_uri, path_sid) = self.rewrite_session_scoped_app_uri(raw_uri);
        let effective_uri = rewritten_uri.as_deref().unwrap_or(raw_uri);

        let parsed = match parse_teza_app_uri(effective_uri) {
            Ok(p) => p,
            Err(e) => return MiniAppProtocolResponse::error(400, format!("Bad Request: {e}")),
        };

        let uri_without_query = effective_uri
            .trim()
            .split('#')
            .next()
            .unwrap_or(effective_uri)
            .split('?')
            .next()
            .unwrap_or(effective_uri);
        let query_sid = extract_sid_from_uri(raw_uri);
        if let (Some(p_sid), Some(q_sid)) = (path_sid.as_deref(), query_sid.as_deref()) {
            if p_sid != q_sid {
                return MiniAppProtocolResponse::error(
                    403,
                    "Forbidden: conflicting Mini App session IDs",
                );
            }
        }
        let sid = path_sid.or(query_sid);
        let sdk_script_url = format!("{}/_sdk/teza-sdk.js", parsed.sdk_origin);

        match &parsed.route {
            MiniAppProtocolRoute::Sdk { .. } => {
                self.resolver.resolve_request(uri_without_query, None)
            }

            MiniAppProtocolRoute::Builtin { asset_path, .. } => {
                let is_html = resolve_mime_type(asset_path).starts_with("text/html");
                if is_html {
                    let Some(session) =
                        self.find_matching_session_for_route(sid.as_deref(), &parsed.route)
                    else {
                        return MiniAppProtocolResponse::error(
                            403,
                            "Forbidden: missing or mismatched Mini App session",
                        );
                    };
                    self.resolver
                        .resolve_request(uri_without_query, Some(&session.channel_token))
                } else {
                    self.resolver.resolve_request(uri_without_query, None)
                }
            }

            MiniAppProtocolRoute::Draft {
                draft_id,
                asset_path,
            } => {
                let is_html = resolve_mime_type(asset_path).starts_with("text/html");
                if is_html {
                    let Some(session) =
                        self.find_matching_session_for_route(sid.as_deref(), &parsed.route)
                    else {
                        return MiniAppProtocolResponse::error(
                            403,
                            "Forbidden: missing or mismatched draft preview session",
                        );
                    };
                    self.resolver
                        .resolve_request(uri_without_query, Some(&session.channel_token))
                } else if self.has_active_draft_session(draft_id) {
                    self.resolver.resolve_request(uri_without_query, None)
                } else {
                    MiniAppProtocolResponse::error(403, "Forbidden: draft session is not active")
                }
            }

            MiniAppProtocolRoute::Installed { app_id, asset_path } => {
                let is_html = resolve_mime_type(asset_path).starts_with("text/html");
                if is_html {
                    let Some(session) =
                        self.find_matching_session_for_route(sid.as_deref(), &parsed.route)
                    else {
                        return MiniAppProtocolResponse::error(
                            403,
                            "Forbidden: missing or mismatched Mini App session",
                        );
                    };
                    let Some(ref files) = session.package_files else {
                        return MiniAppProtocolResponse::error(
                            404,
                            "Verified Mini App package not loaded",
                        );
                    };
                    match files.get(asset_path) {
                        Some(raw_bytes) => {
                            let html = String::from_utf8_lossy(raw_bytes);
                            let injected = inject_html_bootstrap(
                                &html,
                                &session.channel_token,
                                &sdk_script_url,
                            );
                            MiniAppProtocolResponse::ok(
                                resolve_mime_type(asset_path),
                                MINIAPP_HTML_CSP,
                                injected.into_bytes(),
                            )
                        }
                        None => MiniAppProtocolResponse::error(404, "Mini App entry not found"),
                    }
                } else {
                    let verified_files = if let Some(explicit_sid) = sid.as_deref() {
                        // Explicit session ID (`/app/<sid>/<app_id>/...` or `?sid=<sid>`):
                        // strictly pin to that exact session; never fall back to another session.
                        self.find_matching_session_for_route(Some(explicit_sid), &parsed.route)
                            .and_then(|s| s.package_files)
                    } else {
                        self.find_active_installed_session_files(app_id)
                    };
                    let Some(files) = verified_files else {
                        return MiniAppProtocolResponse::error(
                            403,
                            "Forbidden: Mini App session is not active",
                        );
                    };
                    match files.get(asset_path) {
                        Some(bytes) => {
                            let mime = resolve_mime_type(asset_path);
                            let csp = build_strict_csp_header(
                                mime.contains("javascript") || mime.starts_with("text/css"),
                            );
                            MiniAppProtocolResponse::ok(mime, csp, bytes.clone())
                        }
                        None => MiniAppProtocolResponse::error(404, "Mini App asset not found"),
                    }
                }
            }
        }
    }
}

pub(crate) fn handle_teza_app_protocol<R: tauri::Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let is_head = request.method() == tauri::http::Method::HEAD;
    let allowed_method = request.method() == tauri::http::Method::GET || is_head;
    let raw_uri = request.uri().to_string();
    let mgr = ctx.app_handle().state::<AppState>().miniapps.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let mut resp = mgr.resolve_protocol_request(allowed_method, &raw_uri);
        if is_head {
            resp.body.clear();
        }
        responder.respond(resp.into_tauri_response());
    });
}

fn is_valid_miniapp_sid(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 128
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn extract_sid_from_uri(raw_uri: &str) -> Option<String> {
    let without_frag = raw_uri.trim().split('#').next()?;
    let (_, query) = without_frag.split_once('?')?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "sid" || k == "session" {
                let clean = v.trim();
                if is_valid_miniapp_sid(clean) {
                    return Some(clean.to_string());
                }
            }
        }
    }
    None
}

fn protocol_origin() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "http://teza-app.localhost"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "teza-app://localhost"
    }
}

fn sanitize_path_segment(raw: &str, label: &str) -> Result<String, String> {
    let clean = raw.trim();
    if clean.is_empty() || clean.len() > 128 {
        return Err(format!("{label} không hợp lệ"));
    }
    if clean.contains("..")
        || clean.contains('/')
        || clean.contains('\\')
        || clean.contains(':')
        || clean.bytes().any(|b| b < 0x20 || b == 0x7F)
    {
        return Err(format!("{label} chứa ký tự không an toàn"));
    }
    Ok(clean.to_string())
}

fn write_bytes_atomic(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Không tạo được thư mục lưu gói: {e}"))?;
    }
    if dest.exists() {
        let meta = fs::symlink_metadata(dest)
            .map_err(|e| format!("Không kiểm tra được tệp đích: {e}"))?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err("Từ chối ghi đè đích là symlink hoặc không phải tệp thường".into());
        }
    }
    let seq = MINIAPP_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("miniapp");
    let tmp = dest
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(format!(".{file_name}.{}.{seq}.tmp", std::process::id()));
    fs::write(&tmp, bytes).map_err(|e| format!("Không ghi được tệp tạm gói Mini App: {e}"))?;
    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(&tmp, dest).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Không lưu được gói Mini App: {e}")
    })
}

fn verify_and_load_verified_package(
    archive_path: &Path,
    expected_sha256: &str,
    expected_app_id: &str,
    expected_version: Option<&str>,
) -> Result<(MiniAppManifest, BTreeMap<String, Vec<u8>>), String> {
    let meta = fs::symlink_metadata(archive_path)
        .map_err(|_| format!("Không tìm thấy tệp gói Mini App: {}", archive_path.display()))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("Từ chối nạp gói Mini App là symlink hoặc không phải tệp thường".into());
    }
    if meta.len() > MAX_PACKAGE_ARCHIVE_BYTES {
        return Err("Tệp gói Mini App vượt quá giới hạn dung lượng an toàn".into());
    }
    let actual_sha = sha256_file(archive_path).map_err(|e| e.to_string())?;
    if !verify_sha256_hex(&actual_sha, expected_sha256) {
        return Err(format!(
            "Phát hiện gói Mini App '{expected_app_id}' đã bị chỉnh sửa sau khi cài/duyệt (SHA-256 sai lệch)."
        ));
    }
    let bytes = fs::read(archive_path)
        .map_err(|e| format!("Không đọc được gói Mini App: {e}"))?;
    let packed = parse_teza_app_zip_bytes(&bytes).map_err(|e| e.to_string())?;
    if packed.manifest.id != expected_app_id {
        return Err(format!(
            "manifest.json trong gói ('{}') không khớp app_id '{expected_app_id}'",
            packed.manifest.id
        ));
    }
    if let Some(ver) = expected_version {
        if packed.manifest.version != ver {
            return Err(format!(
                "Phiên bản trong gói ('{}') không khớp phiên bản đã duyệt '{ver}'",
                packed.manifest.version
            ));
        }
    }
    Ok((packed.manifest, packed.files))
}

fn verify_unpacked_dir_matches_package(
    unpacked_dir: &Path,
    expected_files: &BTreeMap<String, Vec<u8>>,
) -> Result<(), String> {
    if !unpacked_dir.exists() {
        return Ok(());
    }
    for (rel_path, expected_bytes) in expected_files {
        let norm = validate_relative_asset_path(rel_path).map_err(|e| e.to_string())?;
        let mut p = unpacked_dir.to_path_buf();
        for seg in norm.split('/') {
            p.push(seg);
        }
        let Ok(meta) = fs::symlink_metadata(&p) else {
            return Err(format!(
                "Phát hiện tệp Mini App đã cài bị xóa hoặc thiếu: '{norm}'"
            ));
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(format!("Phát hiện symlink trái phép trong Mini App: '{norm}'"));
        }
        let disk_bytes = fs::read(&p)
            .map_err(|e| format!("Không kiểm tra được toàn vẹn tệp '{norm}': {e}"))?;
        if disk_bytes != *expected_bytes {
            return Err(format!(
                "Phát hiện tệp Mini App '{norm}' trên đĩa bị chỉnh sửa trái phép (sai lệch toàn vẹn)."
            ));
        }
    }
    Ok(())
}

// ============================================================================
// Group Role & DTO Mapping Helpers
// ============================================================================

async fn resolve_group_context(
    state: &AppState,
    group_id: &str,
) -> (
    String,
    String,
    String,
    GroupAdminRoleSet,
    Vec<zalo_core::chat::ThreadMemberDto>,
) {
    let (sess_snapshot, my_uid, my_name) = {
        let sess = state.session.lock().await;
        (
            sess.clone_shallow(),
            sess.profile.uid.clone(),
            sess.profile.display_name.clone(),
        )
    };
    let (thread_title, known_profiles) = {
        let reader = state.store_reader.read().await.clone();
        let gid = group_id.to_string();
        tokio::task::spawn_blocking(move || {
            let title = reader
                .get_thread_title(&gid)
                .ok()
                .flatten()
                .unwrap_or_else(|| gid.clone());
            let known = reader.resolve_known_profiles().unwrap_or_default();
            (title, known)
        })
        .await
        .unwrap_or_else(|_| (group_id.to_string(), HashMap::new()))
    };

    let mut admins = GroupAdminRoleSet::default();
    let mut members = Vec::new();
    if sess_snapshot.is_authenticated() {
        if let Ok(details) =
            threads::fetch_group_details(&sess_snapshot, group_id, &known_profiles).await
        {
            admins.creator_id = details.creator_id;
            admins.admin_ids = details.admin_ids;
            members = details.members;
        }
    }
    (thread_title, my_uid, my_name, admins, members)
}

fn binding_record_to_dto(
    rec: MiniAppGroupBindingRecord,
    known_profiles: &HashMap<String, (String, String)>,
    my_uid: &str,
    my_name: &str,
) -> Option<MiniAppGroupBindingDto> {
    let manifest = MiniAppManifest::parse_and_validate(&rec.manifest_json).ok()?;
    let submitted_by_name = if !rec.submitted_by.is_empty() && rec.submitted_by == my_uid {
        if my_name.trim().is_empty() {
            Some("Bạn".to_string())
        } else {
            Some(my_name.to_string())
        }
    } else {
        known_profiles
            .get(&rec.submitted_by)
            .map(|(name, _)| name.clone())
            .filter(|n| !n.trim().is_empty())
    };
    let package_path = if rec.package_path.trim().is_empty() {
        None
    } else {
        Some(rec.package_path)
    };
    Some(MiniAppGroupBindingDto {
        group_id: rec.group_id,
        app_id: rec.app_id,
        version: rec.version,
        sha256: rec.sha256,
        status: rec.status,
        submitted_by: rec.submitted_by,
        submitted_by_name,
        approved_by: rec.approved_by,
        reject_reason: rec.reject_reason,
        manifest,
        package_path,
        created_at: rec.created_at,
        updated_at: rec.updated_at,
    })
}

fn normalize_group_driver_kind(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "zalo_native" => Ok(MINIAPP_DRIVER_ZALO_NATIVE),
        "shared_folder" => Ok(MINIAPP_DRIVER_SHARED_FOLDER),
        "hub" | "teza_hub" => Ok(MINIAPP_DRIVER_HUB),
        other => Err(format!("Storage Driver không hợp lệ: {other}")),
    }
}

fn normalize_permission_decision_input(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "allow" => Ok(MINIAPP_PERMISSION_ALLOW),
        "deny" => Ok(MINIAPP_PERMISSION_DENY),
        "prompt" | "ask" => Ok(MINIAPP_PERMISSION_PROMPT),
        other => Err(format!("Quyết định quyền không hợp lệ: {other}")),
    }
}

pub(crate) fn build_install_list(store: &MessageStore) -> Result<Vec<MiniAppInstallDto>, String> {
    let persisted = store.list_miniapp_installs().map_err(|e| e.to_string())?;
    let mut by_id: HashMap<String, MiniAppInstallRecord> = persisted
        .into_iter()
        .map(|r| (r.app_id.clone(), r))
        .collect();

    let mut out = Vec::new();
    for seed in cached_builtin_seeds() {
        let override_row = by_id.remove(&seed.app_id);
        if let Some(row) = override_row {
            // Surface legitimate official non-builtin upgrades with their real version/sha256/manifest/source.
            let upgraded_manifest = (row.source != "builtin")
                .then(|| MiniAppManifest::parse_and_validate(&row.manifest_json).ok())
                .flatten();
            if let Some(manifest) = upgraded_manifest {
                out.push(MiniAppInstallDto {
                    app_id: row.app_id,
                    version: row.version,
                    sha256: row.sha256,
                    scope: row.scope,
                    source: row.source,
                    manifest,
                    enabled: row.enabled,
                    installed_at: row.installed_at,
                    updated_at: row.updated_at,
                    is_builtin: false,
                });
                continue;
            }
            out.push(MiniAppInstallDto {
                app_id: seed.app_id.clone(),
                version: seed.version.clone(),
                sha256: seed.sha256.clone(),
                scope: seed.scope.clone(),
                source: "builtin".to_string(),
                manifest: seed.manifest.clone(),
                enabled: row.enabled,
                installed_at: row.installed_at,
                updated_at: row.updated_at,
                is_builtin: true,
            });
            continue;
        }
        out.push(MiniAppInstallDto {
            app_id: seed.app_id.clone(),
            version: seed.version.clone(),
            sha256: seed.sha256.clone(),
            scope: seed.scope.clone(),
            source: "builtin".to_string(),
            manifest: seed.manifest.clone(),
            enabled: true,
            installed_at: 0,
            updated_at: 0,
            is_builtin: true,
        });
    }

    let mut custom: Vec<MiniAppInstallRecord> = by_id.into_values().collect();
    custom.sort_by(|a, b| {
        b.installed_at
            .cmp(&a.installed_at)
            .then_with(|| a.app_id.cmp(&b.app_id))
    });
    for row in custom {
        let Ok(manifest) = MiniAppManifest::parse_and_validate(&row.manifest_json) else {
            continue;
        };
        out.push(MiniAppInstallDto {
            app_id: row.app_id,
            version: row.version,
            sha256: row.sha256,
            scope: row.scope,
            source: row.source,
            manifest,
            enabled: row.enabled,
            installed_at: row.installed_at,
            updated_at: row.updated_at,
            is_builtin: false,
        });
    }
    Ok(out)
}

// ============================================================================
// 16 Tauri Commands (`miniapp_*`)
// ============================================================================

#[tauri::command]
pub(crate) async fn miniapp_list_installed(
    state: State<'_, AppState>,
) -> Result<Vec<MiniAppInstallDto>, String> {
    let store = state.store.lock().await;
    build_install_list(&store)
}

#[tauri::command]
pub(crate) async fn miniapp_install_local(
    app: AppHandle,
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<Option<MiniAppInstallDto>, String> {
    let chosen_path = match path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => {
            let hwnd = main_window_hwnd(&app);
            let picked = tokio::task::spawn_blocking(move || file_dialog::pick_single_file(hwnd))
                .await
                .map_err(|e| e.to_string())??;
            match picked {
                Some(p) => p,
                None => return Ok(None),
            }
        }
    };

    let mgr = state.miniapps.clone();
    let (packed, archive_bytes) = tokio::task::spawn_blocking(move || {
        load_local_miniapp_package(&chosen_path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    if get_builtin_miniapp(&packed.manifest.id).is_some() {
        return Err(format!(
            "Không thể ghi đè Mini App dựng sẵn '{}'. Vui lòng đổi mã id trong manifest.json.",
            packed.manifest.id
        ));
    }

    let app_id = packed.manifest.id.clone();
    let pkg_path = mgr.personal_package_path(&app_id)?;
    let install_dir = mgr.installed_app_dir(&app_id)?;
    let expected_sha = packed.sha256.clone();

    tokio::task::spawn_blocking(move || -> Result<(), String> {
        write_bytes_atomic(&pkg_path, &archive_bytes)?;
        unpack_teza_app_bytes_to_dir(&archive_bytes, &install_dir, Some(&expected_sha))
            .map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    let manifest_json = serde_json::to_string(&packed.manifest)
        .map_err(|e| format!("Không tuần tự hóa được manifest.json: {e}"))?;
    let now = chrono_now_ms();
    let saved = {
        let store = state.store.lock().await;
        store
            .upsert_miniapp_install(&MiniAppInstallRecord {
                app_id: packed.manifest.id.clone(),
                version: packed.manifest.version.clone(),
                sha256: packed.sha256.clone(),
                scope: packed.manifest.scope.as_str().to_string(),
                source: "local".to_string(),
                manifest_json,
                enabled: true,
                installed_at: now,
                updated_at: now,
            })
            .map_err(|e| e.to_string())?
    };

    Ok(Some(MiniAppInstallDto {
        app_id: saved.app_id,
        version: saved.version,
        sha256: saved.sha256,
        scope: saved.scope,
        source: saved.source,
        manifest: packed.manifest,
        enabled: saved.enabled,
        installed_at: saved.installed_at,
        updated_at: saved.updated_at,
        is_builtin: false,
    }))
}

fn ensure_builtin_override_allowed(
    app_id: &str,
    allow_builtin_override: bool,
) -> Result<(), String> {
    if get_builtin_miniapp(app_id).is_some() && !allow_builtin_override {
        return Err(format!(
            "Không thể ghi đè Mini App dựng sẵn '{app_id}'. Vui lòng đổi mã id trong manifest.json hoặc cài bản nâng cấp từ nguồn Teza Official Store."
        ));
    }
    Ok(())
}

fn uninstall_miniapp_record_in_store(
    store: &MessageStore,
    clean_id: &str,
) -> Result<bool, String> {
    let is_builtin = get_builtin_miniapp(clean_id).is_some();
    if is_builtin {
        let existing = store
            .get_miniapp_install(clean_id)
            .map_err(|e| e.to_string())?;
        // Built-in seeds cannot be uninstalled, but a non-builtin upgrade override row CAN be uninstalled
        // to roll back cleanly to the bundled built-in seed (preserving local KV data).
        if !existing.is_some_and(|r| r.source != "builtin") {
            return Ok(false);
        }
        return store
            .delete_miniapp_install(clean_id, false)
            .map_err(|e| e.to_string());
    }
    store
        .delete_miniapp_install(clean_id, true)
        .map_err(|e| e.to_string())
}

fn set_miniapp_enabled_in_store(
    store: &MessageStore,
    clean_id: &str,
    enabled: bool,
) -> Result<Option<MiniAppInstallDto>, String> {
    // Preserve any persisted non-builtin override row (e.g. signed official Store upgrade of a builtin ID).
    let has_non_builtin_override = store
        .get_miniapp_install(clean_id)
        .map_err(|e| e.to_string())?
        .is_some_and(|r| r.source != "builtin");

    let builtin_seed = (!has_non_builtin_override)
        .then(|| find_builtin_seed(clean_id))
        .flatten();
    if let Some((manifest, sha256, manifest_json)) = builtin_seed {
        let now = chrono_now_ms();
        let saved = store
            .upsert_miniapp_install(&MiniAppInstallRecord {
                app_id: clean_id.to_string(),
                version: manifest.version.clone(),
                sha256,
                scope: manifest.scope.as_str().to_string(),
                source: "builtin".to_string(),
                manifest_json,
                enabled,
                installed_at: now,
                updated_at: now,
            })
            .map_err(|e| e.to_string())?;
        return Ok(Some(MiniAppInstallDto {
            app_id: saved.app_id,
            version: saved.version,
            sha256: saved.sha256,
            scope: saved.scope,
            source: "builtin".to_string(),
            manifest,
            enabled: saved.enabled,
            installed_at: saved.installed_at,
            updated_at: saved.updated_at,
            is_builtin: true,
        }));
    }

    let existed = store
        .set_miniapp_enabled(clean_id, enabled)
        .map_err(|e| e.to_string())?;
    if !existed {
        return Ok(None);
    }
    let Some(row) = store
        .get_miniapp_install(clean_id)
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    let manifest = MiniAppManifest::parse_and_validate(&row.manifest_json)
        .map_err(|e| e.to_string())?;
    Ok(Some(MiniAppInstallDto {
        app_id: row.app_id,
        version: row.version,
        sha256: row.sha256,
        scope: row.scope,
        source: row.source,
        manifest,
        enabled: row.enabled,
        installed_at: row.installed_at,
        updated_at: row.updated_at,
        is_builtin: false,
    }))
}

#[tauri::command]
pub(crate) async fn miniapp_uninstall(
    state: State<'_, AppState>,
    app_id: String,
) -> Result<bool, String> {
    let clean_id = app_id.trim().to_string();
    validate_app_id(&clean_id).map_err(|e| e.to_string())?;

    let deleted = {
        let store = state.store.lock().await;
        uninstall_miniapp_record_in_store(&store, &clean_id)?
    };
    if !deleted {
        return Ok(false);
    }

    state.miniapps.close_sessions_for_app(&clean_id);
    let install_dir = state.miniapps.installed_app_dir(&clean_id)?;
    let pkg_path = state.miniapps.personal_package_path(&clean_id)?;
    let _ = tokio::task::spawn_blocking(move || {
        if install_dir.exists() {
            let _ = fs::remove_dir_all(&install_dir);
        }
        if pkg_path.exists() {
            let _ = fs::remove_file(&pkg_path);
        }
    })
    .await;

    Ok(true)
}

#[tauri::command]
pub(crate) async fn miniapp_set_enabled(
    state: State<'_, AppState>,
    app_id: String,
    enabled: bool,
) -> Result<Option<MiniAppInstallDto>, String> {
    let clean_id = app_id.trim().to_string();
    validate_app_id(&clean_id).map_err(|e| e.to_string())?;

    if !enabled {
        state.miniapps.close_sessions_for_app(&clean_id);
    }

    let store = state.store.lock().await;
    set_miniapp_enabled_in_store(&store, &clean_id, enabled)
}

#[tauri::command]
pub(crate) async fn miniapp_list_permissions(
    state: State<'_, AppState>,
    app_id: String,
    thread_id: Option<String>,
) -> Result<Vec<MiniAppPermissionRecord>, String> {
    let clean_id = app_id.trim();
    if clean_id.is_empty() {
        return Ok(Vec::new());
    }
    let store = state.store.lock().await;
    match thread_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(tid) => {
            let mut global = store
                .list_miniapp_permissions(clean_id, Some(""))
                .map_err(|e| e.to_string())?;
            let scoped = store
                .list_miniapp_permissions(clean_id, Some(tid))
                .map_err(|e| e.to_string())?;
            global.extend(scoped);
            Ok(global)
        }
        None => store
            .list_miniapp_permissions(clean_id, None)
            .map_err(|e| e.to_string()),
    }
}

#[tauri::command]
pub(crate) async fn miniapp_set_permission(
    state: State<'_, AppState>,
    app_id: String,
    permission: String,
    decision: String,
    thread_id: Option<String>,
) -> Result<MiniAppPermissionRecord, String> {
    let clean_perm = permission.trim();
    if MiniAppPermission::from_permission_str(clean_perm).is_none() {
        return Err(format!("Quyền Mini App không hợp lệ: '{clean_perm}'"));
    }
    let normalized_decision = normalize_permission_decision_input(&decision)?;
    let tid = thread_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let store = state.store.lock().await;
    store
        .set_miniapp_permission(app_id.trim(), tid, clean_perm, normalized_decision)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn miniapp_open_session(
    app: AppHandle,
    state: State<'_, AppState>,
    app_id: String,
    thread_id: Option<String>,
    group_id: Option<String>,
    draft_id: Option<String>,
    sandbox_preview: Option<bool>,
) -> Result<MiniAppSessionDto, String> {
    let clean_draft_id = draft_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_group_id = group_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_thread_id = thread_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let want_sandbox = sandbox_preview.unwrap_or(false) || clean_draft_id.is_some();

    let channel_token =
        generate_protocol_token().map_err(|e| format!("Không tạo được channel token: {e}"))?;
    let sid_entropy =
        generate_protocol_token().map_err(|e| format!("Không tạo được session id: {e}"))?;
    let session_id = format!("ma_{}", &sid_entropy[..24]);
    let origin = protocol_origin();

    // Case 1: AI Draft Sandbox Preview
    if let Some(did) = clean_draft_id {
        validate_draft_id(&did).map_err(|e| e.to_string())?;
        let drafts = state.miniapps.drafts().clone();
        let did_clone = did.clone();
        let manifest = tokio::task::spawn_blocking(move || -> Result<MiniAppManifest, String> {
            let raw_manifest = drafts
                .read_draft_file(&did_clone, "manifest.json")
                .map_err(|e| e.to_string())?;
            let manifest = MiniAppManifest::parse_and_validate(&raw_manifest)
                .map_err(|e| e.to_string())?;
            let _ = drafts
                .read_draft_file_bytes(&did_clone, &manifest.entry)
                .map_err(|e| format!("Bản nháp thiếu tệp entry '{}': {e}", manifest.entry))?;
            Ok(manifest)
        })
        .await
        .map_err(|e| e.to_string())??;

        let entry_url = format!("{origin}/_draft/{did}/{}?sid={session_id}", manifest.entry);
        let active = MiniAppActiveSession {
            session_id: session_id.clone(),
            app_id: manifest.id.clone(),
            thread_id: clean_thread_id.clone(),
            group_id: clean_group_id.clone(),
            channel_token: channel_token.clone(),
            is_draft_preview: true,
            is_sandbox_preview: true,
            draft_id: Some(did.clone()),
            manifest: manifest.clone(),
            route_kind: MiniAppSessionRouteKind::Draft,
            package_files: None,
            created_at_ms: chrono_now_ms(),
            sandbox_local_kv: HashMap::new(),
            sandbox_group_db: HashMap::new(),
        };
        state.miniapps.register_session(active);
        return Ok(MiniAppSessionDto {
            session_id,
            app_id: manifest.id.clone(),
            entry_url,
            channel_token,
            is_sandbox_preview: true,
            draft_id: Some(did),
            thread_id: clean_thread_id,
            group_id: clean_group_id,
            manifest,
        });
    }

    let clean_app_id = app_id.trim().to_string();
    validate_app_id(&clean_app_id).map_err(|e| e.to_string())?;

    // Case 2: Group Mini App (Approved live run OR Admin Sandbox Preview of pending/approved binding)
    if let Some(gid) = clean_group_id.clone() {
        let (bindings, driver_cfg) = {
            let store = state.store.lock().await;
            let list = store
                .list_miniapp_group_bindings(&gid, None)
                .map_err(|e| e.to_string())?;
            let drv = store
                .get_or_default_miniapp_group_driver(&gid)
                .map_err(|e| e.to_string())?;
            (list, drv)
        };
        let matching: Vec<MiniAppGroupBindingRecord> = bindings
            .into_iter()
            .filter(|b| b.app_id == clean_app_id)
            .collect();
        let best_approved = matching
            .iter()
            .filter(|b| b.status == MINIAPP_BINDING_APPROVED)
            .max_by(|a, b| {
                compare_semver(&a.version, &b.version).then_with(|| a.updated_at.cmp(&b.updated_at))
            })
            .cloned();
        let binding = if want_sandbox {
            matching
                .iter()
                .filter(|b| b.status == MINIAPP_BINDING_PENDING)
                .max_by(|a, b| {
                    compare_semver(&a.version, &b.version)
                        .then_with(|| a.updated_at.cmp(&b.updated_at))
                })
                .cloned()
                .or(best_approved)
                .or_else(|| matching.into_iter().next())
        } else {
            best_approved
        }
        .ok_or_else(|| {
            if want_sandbox {
                format!("Không tìm thấy bản đề xuất Mini App '{clean_app_id}' trong nhóm")
            } else {
                format!(
                    "Mini App '{clean_app_id}' chưa được Trưởng/Phó nhóm duyệt cho nhóm này."
                )
            }
        })?;

        let explicit_pkg_path = (!binding.package_path.trim().is_empty())
            .then(|| PathBuf::from(&binding.package_path))
            .filter(|p| p.is_file());
        let cached_group_pkg_path = state
            .miniapps
            .group_package_path(&gid, &binding.app_id, &binding.version)
            .ok()
            .filter(|p| p.is_file());
        let matching_personal_pkg_path = {
            let store = state.store.lock().await;
            store
                .get_miniapp_install(&clean_app_id)
                .ok()
                .flatten()
                .filter(|inst| {
                    inst.source != "builtin" && verify_sha256_hex(&inst.sha256, &binding.sha256)
                })
                .and_then(|_| state.miniapps.personal_package_path(&clean_app_id).ok())
                .filter(|p| p.is_file())
        };
        let local_pkg_path = explicit_pkg_path
            .or(cached_group_pkg_path)
            .or(matching_personal_pkg_path);

        let builtin_seed = find_builtin_seed(&clean_app_id);
        let exact_builtin_match = builtin_seed
            .as_ref()
            .is_some_and(|(_, builtin_sha, _)| verify_sha256_hex(builtin_sha, &binding.sha256));
        let newer_builtin_upgrade = builtin_seed.as_ref().is_some_and(|(m, _, _)| {
            binding.package_path.trim().is_empty()
                && compare_semver(&m.version, &binding.version) == std::cmp::Ordering::Greater
        });

        let (manifest, route_kind, package_files, entry_url) = if let Some(pkg_path) = local_pkg_path {
            let expected_sha = binding.sha256.clone();
            let expected_id = binding.app_id.clone();
            let expected_ver = binding.version.clone();
            let driver_shared = if !want_sandbox
                && driver_cfg.driver_kind == MINIAPP_DRIVER_SHARED_FOLDER
                && !driver_cfg.shared_folder_path.trim().is_empty()
            {
                Some(driver_cfg.shared_folder_path.clone())
            } else {
                None
            };
            let gid_clone = gid.clone();
            let (manifest, files) = tokio::task::spawn_blocking(move || {
                if let Some(shared_path) = driver_shared {
                    let drv = SharedFolderDriver::new(&shared_path);
                    if let Ok((reg_rec, _)) =
                        drv.load_verified_approved_package(&gid_clone, &expected_id, &expected_ver)
                    {
                        if !verify_sha256_hex(&reg_rec.sha256, &expected_sha) {
                            return Err(
                                "SHA-256 trên thư mục dùng chung không khớp bản duyệt cục bộ"
                                    .to_string(),
                            );
                        }
                    }
                }
                verify_and_load_verified_package(
                    &pkg_path,
                    &expected_sha,
                    &expected_id,
                    Some(&expected_ver),
                )
            })
            .await
            .map_err(|e| e.to_string())??;

            let url = format!(
                "{origin}/app/{session_id}/{}/{}?sid={session_id}",
                manifest.id, manifest.entry
            );
            (
                manifest,
                MiniAppSessionRouteKind::GroupPackage,
                Some(Arc::new(files)),
                url,
            )
        } else if exact_builtin_match || newer_builtin_upgrade {
            let (manifest, builtin_sha, _) = builtin_seed.unwrap();
            if newer_builtin_upgrade {
                if let Ok(manifest_json) = serde_json::to_string(&manifest) {
                    let old_version = binding.version.clone();
                    let now_ms = chrono_now_ms();
                    let upgraded = MiniAppGroupBindingRecord {
                        version: manifest.version.clone(),
                        sha256: builtin_sha,
                        manifest_json,
                        updated_at: now_ms,
                        ..binding.clone()
                    };
                    let store = state.store.lock().await;
                    let _ = store.upsert_miniapp_group_binding(&upgraded);
                    if old_version != upgraded.version {
                        let _ = store.delete_miniapp_group_binding(
                            &upgraded.group_id,
                            &upgraded.app_id,
                            &old_version,
                        );
                    }
                }
            }
            let url = format!(
                "{origin}/builtin/{}/{}?sid={session_id}",
                manifest.id, manifest.entry
            );
            (manifest, MiniAppSessionRouteKind::Builtin, None, url)
        } else if driver_cfg.driver_kind == MINIAPP_DRIVER_SHARED_FOLDER
            && !driver_cfg.shared_folder_path.trim().is_empty()
        {
            let shared_path = driver_cfg.shared_folder_path.clone();
            let gid_clone = gid.clone();
            let expected_id = binding.app_id.clone();
            let expected_ver = binding.version.clone();
            let expected_sha = binding.sha256.clone();
            let (manifest, files) = tokio::task::spawn_blocking(move || {
                let drv = SharedFolderDriver::new(&shared_path);
                let (rec, packed) = drv
                    .load_verified_approved_package(&gid_clone, &expected_id, &expected_ver)
                    .map_err(|e| e.to_string())?;
                if !verify_sha256_hex(&rec.sha256, &expected_sha) {
                    return Err("SHA-256 trên thư mục dùng chung không khớp bản duyệt".into());
                }
                Ok::<_, String>((packed.manifest, packed.files))
            })
            .await
            .map_err(|e| e.to_string())??;
            let url = format!(
                "{origin}/app/{session_id}/{}/{}?sid={session_id}",
                manifest.id, manifest.entry
            );
            (
                manifest,
                MiniAppSessionRouteKind::GroupPackage,
                Some(Arc::new(files)),
                url,
            )
        } else if driver_cfg.driver_kind == MINIAPP_DRIVER_HUB
            && !driver_cfg.hub_url.trim().is_empty()
        {
            let relay = state.relay_cfg.lock().await.clone();
            let hub_client = HubClient::from_data_dir(&state.paths.root, &driver_cfg.hub_url, relay)
                .map_err(|e| e.to_string())?;
            let (packed, archive_bytes) = hub_client
                .download_group_app(&gid, &binding.app_id, &binding.version, &binding.sha256)
                .await
                .map_err(|e| e.to_string())?;
            if let Ok(cache_path) =
                state
                    .miniapps
                    .group_package_path(&gid, &binding.app_id, &binding.version)
            {
                let _ = tokio::task::spawn_blocking(move || {
                    write_bytes_atomic(&cache_path, &archive_bytes)
                })
                .await;
            }
            let url = format!(
                "{origin}/app/{session_id}/{}/{}?sid={session_id}",
                packed.manifest.id, packed.manifest.entry
            );
            (
                packed.manifest,
                MiniAppSessionRouteKind::GroupPackage,
                Some(Arc::new(packed.files)),
                url,
            )
        } else {
            // Auto-fetch the exact approved `(app_id, version, sha256)` package from enabled
            // Store sources (e.g. Official GitHub Store `NguoiHaiPhong/teza-miniapps`), verifying
            // SHA-256 + Minisign Ed25519 + static linter, then cache locally for offline launches.
            let root = state.paths.root.clone();
            let (sources, tokens_by_origin) = tokio::task::spawn_blocking(move || {
                (
                    load_store_sources(&root),
                    load_all_hub_tokens_by_origin(&root),
                )
            })
            .await
            .map_err(|e| e.to_string())?;
            let relay = state.relay_cfg.lock().await.clone();
            let store_download = find_and_download_store_package_by_sha(
                &sources,
                &binding.app_id,
                Some(&binding.version),
                &binding.sha256,
                &relay,
                &tokens_by_origin,
                StoreFetchOptions::default(),
            )
            .await;

            if let Ok((packed, archive_bytes)) = store_download {
                let mut cached_path_str = String::new();
                if let Ok(cache_path) =
                    state
                        .miniapps
                        .group_package_path(&gid, &binding.app_id, &binding.version)
                {
                    let cache_clone = cache_path.clone();
                    let write_res = tokio::task::spawn_blocking(move || {
                        write_bytes_atomic(&cache_clone, &archive_bytes)
                    })
                    .await;
                    if matches!(write_res, Ok(Ok(()))) {
                        cached_path_str = cache_path.to_string_lossy().into_owned();
                    }
                }
                if let Ok(manifest_json) = serde_json::to_string(&packed.manifest) {
                    let updated = MiniAppGroupBindingRecord {
                        manifest_json,
                        package_path: cached_path_str,
                        updated_at: chrono_now_ms(),
                        ..binding.clone()
                    };
                    let store = state.store.lock().await;
                    let _ = store.upsert_miniapp_group_binding(&updated);
                }
                let url = format!(
                    "{origin}/app/{session_id}/{}/{}?sid={session_id}",
                    packed.manifest.id, packed.manifest.entry
                );
                (
                    packed.manifest,
                    MiniAppSessionRouteKind::GroupPackage,
                    Some(Arc::new(packed.files)),
                    url,
                )
            } else if let Some((manifest, builtin_sha, _)) = builtin_seed.filter(|(m, _, _)| {
                binding.package_path.trim().is_empty()
                    && compare_semver(&m.version, &binding.version) != std::cmp::Ordering::Less
            }) {
                // Safe offline fallback / transparent upgrade ONLY when embedded built-in is >=
                // the approved version (never silently downgrades a newer GitHub Store version).
                if !verify_sha256_hex(&builtin_sha, &binding.sha256)
                    || binding.version != manifest.version
                {
                    if let Ok(manifest_json) = serde_json::to_string(&manifest) {
                        let old_version = binding.version.clone();
                        let now_ms = chrono_now_ms();
                        let upgraded = MiniAppGroupBindingRecord {
                            version: manifest.version.clone(),
                            sha256: builtin_sha.clone(),
                            manifest_json,
                            updated_at: now_ms,
                            ..binding.clone()
                        };
                        let store = state.store.lock().await;
                        let _ = store.upsert_miniapp_group_binding(&upgraded);
                        if old_version != upgraded.version {
                            let _ = store.delete_miniapp_group_binding(
                                &upgraded.group_id,
                                &upgraded.app_id,
                                &old_version,
                            );
                        }
                    }
                }
                let url = format!(
                    "{origin}/builtin/{}/{}?sid={session_id}",
                    manifest.id, manifest.entry
                );
                (manifest, MiniAppSessionRouteKind::Builtin, None, url)
            } else {
                let err_detail = store_download
                    .err()
                    .map(|e| format!(" ({e})"))
                    .unwrap_or_default();
                return Err(format!(
                    "Không tải được gói Mini App nhóm '{}@{}' từ Kho Mini App{err_detail}.",
                    binding.app_id, binding.version
                ));
            }
        };

        if driver_cfg.driver_kind == MINIAPP_DRIVER_HUB && !driver_cfg.hub_url.trim().is_empty() {
            let relay = state.relay_cfg.lock().await.clone();
            state
                .miniapps
                .ensure_hub_realtime(&app, &gid, &driver_cfg.hub_url, relay);
        }

        let active = MiniAppActiveSession {
            session_id: session_id.clone(),
            app_id: manifest.id.clone(),
            thread_id: clean_thread_id.clone().or_else(|| Some(gid.clone())),
            group_id: Some(gid.clone()),
            channel_token: channel_token.clone(),
            is_draft_preview: false,
            is_sandbox_preview: want_sandbox,
            draft_id: None,
            manifest: manifest.clone(),
            route_kind,
            package_files,
            created_at_ms: chrono_now_ms(),
            sandbox_local_kv: HashMap::new(),
            sandbox_group_db: HashMap::new(),
        };
        state.miniapps.register_session(active);
        return Ok(MiniAppSessionDto {
            session_id,
            app_id: manifest.id.clone(),
            entry_url,
            channel_token,
            is_sandbox_preview: want_sandbox,
            draft_id: None,
            thread_id: clean_thread_id.or(Some(gid.clone())),
            group_id: Some(gid),
            manifest,
        });
    }

    // Case 3: Builtin Personal/Standalone Mini App (unless superseded by a Store/local upgrade)
    let has_non_builtin_override = {
        let store = state.store.lock().await;
        store
            .get_miniapp_install(&clean_app_id)
            .ok()
            .flatten()
            .is_some_and(|r| r.source != "builtin")
    };
    if !has_non_builtin_override {
        if let Some((manifest, _, _)) = find_builtin_seed(&clean_app_id) {
            if manifest.scope == MiniAppScope::Group && !want_sandbox {
                return Err(format!(
                    "Mini App '{}' chỉ hoạt động trong nhóm chat. Hãy mở một nhóm rồi kích hoạt trong Quản lý nhóm → Mini App (hoặc chọn nhóm từ Mini Apps Hub).",
                    manifest.name
                ));
            }
            if !want_sandbox {
                let store = state.store.lock().await;
                if let Some(row) = store
                    .get_miniapp_install(&clean_app_id)
                    .map_err(|e| e.to_string())?
                {
                    if !row.enabled {
                        return Err(format!("Mini App '{}' đang bị tắt.", manifest.name));
                    }
                }
            }
            let entry_url = format!(
                "{origin}/builtin/{}/{}?sid={session_id}",
                manifest.id, manifest.entry
            );
            let active = MiniAppActiveSession {
                session_id: session_id.clone(),
                app_id: manifest.id.clone(),
                thread_id: clean_thread_id.clone(),
                group_id: None,
                channel_token: channel_token.clone(),
                is_draft_preview: false,
                is_sandbox_preview: want_sandbox,
                draft_id: None,
                manifest: manifest.clone(),
                route_kind: MiniAppSessionRouteKind::Builtin,
                package_files: None,
                created_at_ms: chrono_now_ms(),
                sandbox_local_kv: HashMap::new(),
                sandbox_group_db: HashMap::new(),
            };
            state.miniapps.register_session(active);
            return Ok(MiniAppSessionDto {
                session_id,
                app_id: manifest.id.clone(),
                entry_url,
                channel_token,
                is_sandbox_preview: want_sandbox,
                draft_id: None,
                thread_id: clean_thread_id,
                group_id: None,
                manifest,
            });
        }
    }

    // Case 4: Installed Local / AI Draft / Store Mini App (verify SHA-256 tamper lock!)
    let installed = {
        let store = state.store.lock().await;
        store
            .get_miniapp_install(&clean_app_id)
            .map_err(|e| e.to_string())?
    }
    .ok_or_else(|| format!("Mini App '{clean_app_id}' chưa được cài đặt"))?;

    if !installed.enabled && !want_sandbox {
        return Err(format!("Mini App '{clean_app_id}' đang bị tắt."));
    }

    let pkg_path = state.miniapps.personal_package_path(&clean_app_id)?;
    let install_dir = state.miniapps.installed_app_dir(&clean_app_id)?;
    let expected_sha = installed.sha256.clone();
    let expected_ver = installed.version.clone();
    let app_id_clone = clean_app_id.clone();

    let (manifest, files) = tokio::task::spawn_blocking(move || {
        let (manifest, files) = verify_and_load_verified_package(
            &pkg_path,
            &expected_sha,
            &app_id_clone,
            Some(&expected_ver),
        )?;
        verify_unpacked_dir_matches_package(&install_dir, &files)?;
        Ok::<_, String>((manifest, files))
    })
    .await
    .map_err(|e| e.to_string())??;

    let entry_url = format!(
        "{origin}/app/{session_id}/{}/{}?sid={session_id}",
        manifest.id, manifest.entry
    );
    let active = MiniAppActiveSession {
        session_id: session_id.clone(),
        app_id: manifest.id.clone(),
        thread_id: clean_thread_id.clone(),
        group_id: None,
        channel_token: channel_token.clone(),
        is_draft_preview: false,
        is_sandbox_preview: want_sandbox,
        draft_id: None,
        manifest: manifest.clone(),
        route_kind: MiniAppSessionRouteKind::Installed,
        package_files: Some(Arc::new(files)),
        created_at_ms: chrono_now_ms(),
        sandbox_local_kv: HashMap::new(),
        sandbox_group_db: HashMap::new(),
    };
    state.miniapps.register_session(active);

    Ok(MiniAppSessionDto {
        session_id,
        app_id: manifest.id.clone(),
        entry_url,
        channel_token,
        is_sandbox_preview: want_sandbox,
        draft_id: None,
        thread_id: clean_thread_id,
        group_id: None,
        manifest,
    })
}

#[tauri::command]
pub(crate) async fn miniapp_close_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<bool, String> {
    Ok(state.miniapps.remove_session(&session_id))
}

/// Resolve the authoritative active `thread_id` for a Mini App RPC call.
///
/// Priority order:
/// 1. Group-scoped Mini Apps (`session_group_id` present) are strictly pinned to their group.
/// 2. Trusted Host-supplied `host_thread_id` (from React `MiniAppFrame`, reflecting the live
///    selected conversation even when unread, full-screen, or compact-obscured). An explicit
///    empty string `Some("")` means the Host has no active conversation selected and must NOT
///    fall back to a stale `session_thread_id`.
/// 3. Fallback to `live_read_thread_id` (read-tracking state), then `session_thread_id`.
pub(crate) fn resolve_miniapp_active_thread_id(
    host_thread_id: Option<&str>,
    live_read_thread_id: Option<&str>,
    session_thread_id: Option<&str>,
    session_group_id: Option<&str>,
) -> Option<String> {
    if let Some(gid) = session_group_id.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(gid.to_string());
    }
    if let Some(raw_host) = host_thread_id {
        let clean = raw_host.trim();
        return if clean.is_empty() {
            None
        } else {
            Some(clean.to_string())
        };
    }
    live_read_thread_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| session_thread_id.map(str::trim).filter(|s| !s.is_empty()))
        .map(ToString::to_string)
}

#[tauri::command]
pub(crate) async fn miniapp_rpc(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    method: String,
    params: Option<Value>,
    channel_token: Option<String>,
    active_thread_id: Option<String>,
) -> Result<MiniAppRpcResponseDto, String> {
    let Some(session) = state.miniapps.get_session(&session_id) else {
        return Ok(MiniAppRpcResponseDto::err(
            "INVALID_SESSION",
            "Phiên Mini App không tồn tại hoặc đã đóng.",
        ));
    };

    // Strict constant-time channel_token check
    let provided_token = channel_token.as_deref().unwrap_or("");
    if provided_token.is_empty()
        || !constant_time_eq(provided_token.as_bytes(), session.channel_token.as_bytes())
    {
        return Ok(MiniAppRpcResponseDto::err(
            "INVALID_CHANNEL_TOKEN",
            "Mã xác thực kênh Mini App không hợp lệ.",
        ));
    }

    let params_val = params.unwrap_or_else(|| json!({}));
    let active_tid = {
        let live = state.active_thread_id.lock().await.clone();
        resolve_miniapp_active_thread_id(
            active_thread_id.as_deref(),
            live.as_deref(),
            session.thread_id.as_deref(),
            session.group_id.as_deref(),
        )
    };
    let method_norm = method.trim();

    match method_norm {
        "theme.get" | "theme:get" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::ThemeRead,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            Ok(MiniAppRpcResponseDto::ok(json!({
                "theme": "dark",
                "mode": "dark",
                "isDark": true,
                "vars": {},
            })))
        }

        "context.getActiveThread" | "context:getActiveThread" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::ThreadContext,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            if session.is_sandbox_preview {
                let is_group = session.group_id.is_some();
                return Ok(MiniAppRpcResponseDto::ok(json!({
                    "threadId": "sandbox-thread",
                    "name": "Hội thoại thử nghiệm (Sandbox)",
                    "isGroup": is_group,
                    "title": "Hội thoại thử nghiệm (Sandbox)",
                    "kind": if is_group { "group" } else { "direct" },
                })));
            }
            let Some(tid) = active_tid else {
                return Ok(MiniAppRpcResponseDto::ok(Value::Null));
            };
            let thread_opt = {
                let store = state.store.lock().await;
                store.get_thread_by_id(&tid).ok().flatten()
            };
            let result = match thread_opt {
                Some(th) => {
                    let is_group = th.kind == ThreadKind::Group;
                    let kind_str = match th.kind {
                        ThreadKind::Direct => "direct",
                        ThreadKind::Group => "group",
                        ThreadKind::Cloud => "cloud",
                    };
                    json!({
                        "threadId": th.id,
                        "name": th.title,
                        "isGroup": is_group,
                        "title": th.title,
                        "kind": kind_str,
                    })
                }
                None => json!({
                    "threadId": tid,
                    "name": tid,
                    "isGroup": false,
                    "title": tid,
                    "kind": "direct",
                }),
            };
            Ok(MiniAppRpcResponseDto::ok(result))
        }

        "local.get" | "local:get" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::StorageLocal,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            let key = params_val
                .get("key")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if key.is_empty() {
                return Ok(MiniAppRpcResponseDto::err("INVALID_PARAMS", "Thiếu tham số key"));
            }
            let per_thread = params_val
                .get("perThread")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let scope_tid = if per_thread {
                active_tid.as_deref().unwrap_or("")
            } else {
                ""
            };
            if session.is_sandbox_preview {
                let val = state
                    .miniapps
                    .with_session_mut(&session.session_id, |s| {
                        s.sandbox_local_kv
                            .get(&(scope_tid.to_string(), key.to_string()))
                            .cloned()
                            .unwrap_or(Value::Null)
                    })
                    .unwrap_or(Value::Null);
                return Ok(MiniAppRpcResponseDto::ok(val));
            }
            let store = state.store.lock().await;
            let entry = store
                .get_miniapp_kv(
                    &session.app_id,
                    if scope_tid.is_empty() { None } else { Some(scope_tid) },
                    key,
                )
                .map_err(|e| e.to_string())?;
            let val = entry
                .and_then(|e| serde_json::from_str::<Value>(&e.value_json).ok())
                .unwrap_or(Value::Null);
            Ok(MiniAppRpcResponseDto::ok(val))
        }

        "local.set" | "local:set" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::StorageLocal,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            let key = params_val
                .get("key")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if key.is_empty() {
                return Ok(MiniAppRpcResponseDto::err("INVALID_PARAMS", "Thiếu tham số key"));
            }
            let value = params_val.get("value").cloned().unwrap_or(Value::Null);
            let per_thread = params_val
                .get("perThread")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let scope_tid = if per_thread {
                active_tid.as_deref().unwrap_or("")
            } else {
                ""
            };
            if session.is_sandbox_preview {
                state.miniapps.with_session_mut(&session.session_id, |s| {
                    s.sandbox_local_kv
                        .insert((scope_tid.to_string(), key.to_string()), value);
                });
                return Ok(MiniAppRpcResponseDto::ok(Value::Bool(true)));
            }
            let value_json = serde_json::to_string(&value)
                .map_err(|e| format!("Không tuần tự hóa được giá trị KV: {e}"))?;
            let store = state.store.lock().await;
            match store.set_miniapp_kv(
                &session.app_id,
                if scope_tid.is_empty() { None } else { Some(scope_tid) },
                key,
                &value_json,
            ) {
                Ok(_) => Ok(MiniAppRpcResponseDto::ok(Value::Bool(true))),
                Err(e) => Ok(MiniAppRpcResponseDto::err("STORAGE_ERROR", e.to_string())),
            }
        }

        "local.delete" | "local:delete" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::StorageLocal,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            let key = params_val
                .get("key")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if key.is_empty() {
                return Ok(MiniAppRpcResponseDto::err("INVALID_PARAMS", "Thiếu tham số key"));
            }
            let per_thread = params_val
                .get("perThread")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let scope_tid = if per_thread {
                active_tid.as_deref().unwrap_or("")
            } else {
                ""
            };
            if session.is_sandbox_preview {
                let removed = state
                    .miniapps
                    .with_session_mut(&session.session_id, |s| {
                        s.sandbox_local_kv
                            .remove(&(scope_tid.to_string(), key.to_string()))
                            .is_some()
                    })
                    .unwrap_or(false);
                return Ok(MiniAppRpcResponseDto::ok(Value::Bool(removed)));
            }
            let store = state.store.lock().await;
            let removed = store
                .delete_miniapp_kv(
                    &session.app_id,
                    if scope_tid.is_empty() { None } else { Some(scope_tid) },
                    key,
                )
                .map_err(|e| e.to_string())?;
            Ok(MiniAppRpcResponseDto::ok(Value::Bool(removed)))
        }

        "local.list" | "local:list" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::StorageLocal,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            let prefix = params_val
                .get("prefix")
                .and_then(Value::as_str)
                .unwrap_or("");
            let per_thread = params_val
                .get("perThread")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let scope_tid = if per_thread {
                active_tid.as_deref().unwrap_or("")
            } else {
                ""
            };
            if session.is_sandbox_preview {
                let items = state
                    .miniapps
                    .with_session_mut(&session.session_id, |s| {
                        let mut out: Vec<Value> = s
                            .sandbox_local_kv
                            .iter()
                            .filter(|((tid, k), _)| tid == scope_tid && k.starts_with(prefix))
                            .map(|((_, k), v)| json!({ "key": k, "value": v }))
                            .collect();
                        out.sort_by(|a, b| a["key"].as_str().cmp(&b["key"].as_str()));
                        out
                    })
                    .unwrap_or_default();
                return Ok(MiniAppRpcResponseDto::ok(Value::Array(items)));
            }
            let store = state.store.lock().await;
            let entries = store
                .list_miniapp_kv(
                    &session.app_id,
                    if scope_tid.is_empty() { None } else { Some(scope_tid) },
                    if prefix.is_empty() { None } else { Some(prefix) },
                )
                .map_err(|e| e.to_string())?;
            let out: Vec<Value> = entries
                .into_iter()
                .map(|e| {
                    let parsed = serde_json::from_str::<Value>(&e.value_json).unwrap_or(Value::Null);
                    json!({
                        "key": e.key,
                        "value": parsed,
                        "updatedAt": e.updated_at,
                    })
                })
                .collect();
            Ok(MiniAppRpcResponseDto::ok(Value::Array(out)))
        }

        "composer.insertText" | "composer:insertText" | "composer:insert" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::ComposerInsert,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            let text = params_val
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("");
            if text.len() > MAX_COMPOSER_INSERT_BYTES {
                return Ok(MiniAppRpcResponseDto::err(
                    "TEXT_TOO_LARGE",
                    "Nội dung chèn vào ô soạn thảo vượt quá 64 KiB.",
                ));
            }
            let mode = match params_val.get("mode").and_then(Value::as_str) {
                Some("replace") => "replace",
                _ => "append",
            };
            let _ = app.emit(
                "miniapp://composer-insert",
                MiniAppComposerInsertEvent {
                    app_id: session.app_id.clone(),
                    thread_id: active_tid.clone(),
                    text: text.to_string(),
                    mode: mode.to_string(),
                },
            );
            Ok(MiniAppRpcResponseDto::ok(Value::Bool(true)))
        }

        "messages.getRecent" | "messages:getRecent" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::MessagesReadRecent,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            if session.is_sandbox_preview {
                return Ok(MiniAppRpcResponseDto::ok(json!([
                    {
                        "msgId": "sandbox-msg-1",
                        "msg_id": "sandbox-msg-1",
                        "senderId": "sandbox_member",
                        "sender_id": "sandbox_member",
                        "senderName": "Thành viên mẫu",
                        "sender_name": "Thành viên mẫu",
                        "text": "Tin nhắn mẫu trong chế độ Sandbox Preview",
                        "ts": chrono_now_ms(),
                        "isOutgoing": false,
                        "is_outgoing": false,
                    }
                ])));
            }
            let Some(tid) = active_tid else {
                return Ok(MiniAppRpcResponseDto::ok(json!([])));
            };
            let limit = params_val
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(20)
                .clamp(1, 50) as usize;
            let messages = {
                let store = state.store.lock().await;
                store
                    .load_messages(&tid, None, limit)
                    .map_err(|e| e.to_string())?
            };
            let out: Vec<Value> = messages
                .into_iter()
                .filter(|m| !m.is_recalled)
                .map(|m| {
                    json!({
                        "msgId": m.msg_id,
                        "msg_id": m.msg_id,
                        "threadId": m.thread_id,
                        "senderId": m.sender_id,
                        "sender_id": m.sender_id,
                        "senderName": m.sender_name,
                        "sender_name": m.sender_name,
                        "text": m.text,
                        "ts": m.ts,
                        "isOutgoing": m.is_outgoing,
                        "is_outgoing": m.is_outgoing,
                        "msgType": m.msg_type,
                    })
                })
                .collect();
            Ok(MiniAppRpcResponseDto::ok(Value::Array(out)))
        }

        "messages.jumpTo" | "messages:jumpTo" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::ThreadContext,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            let msg_id = params_val
                .get("msgId")
                .or_else(|| params_val.get("msg_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if msg_id.is_empty() || msg_id.len() > 128 {
                return Ok(MiniAppRpcResponseDto::err(
                    "INVALID_PARAMS",
                    "Mã tin nhắn không hợp lệ.",
                ));
            }
            if session.is_sandbox_preview {
                return Ok(MiniAppRpcResponseDto::ok(json!({
                    "jumped": false,
                    "sandbox": true,
                })));
            }
            let target_tid = session.group_id.clone().or(active_tid);
            let _ = app.emit(
                "miniapp://jump-to-message",
                MiniAppJumpToMessageEvent {
                    app_id: session.app_id.clone(),
                    thread_id: target_tid,
                    msg_id: msg_id.to_string(),
                },
            );
            Ok(MiniAppRpcResponseDto::ok(json!({ "jumped": true })))
        }

        "group.getInfo" | "group:getInfo" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::GroupInfo,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            if session.is_sandbox_preview {
                let gid = session
                    .group_id
                    .clone()
                    .unwrap_or_else(|| "sandbox-group".to_string());
                return Ok(MiniAppRpcResponseDto::ok(json!({
                    "groupId": gid,
                    "name": "Nhóm thử nghiệm (Sandbox)",
                    "myUid": "sandbox_admin",
                    "myName": "Quản trị viên (Sandbox)",
                    "myRole": "owner",
                    "creatorId": "sandbox_admin",
                    "adminIds": ["sandbox_admin"],
                    "groupAppApproved": true,
                    "groupDbDriver": "sandbox",
                    "members": [
                        { "id": "sandbox_admin", "name": "Quản trị viên (Sandbox)", "avatar": "", "role": "owner" },
                        { "id": "sandbox_member", "name": "Nhân viên mẫu", "avatar": "", "role": "member" }
                    ],
                })));
            }
            let Some(gid) = session.group_id.clone().or(active_tid.clone()) else {
                return Ok(MiniAppRpcResponseDto::err(
                    "NO_GROUP_CONTEXT",
                    "Mini App không gắn với nhóm Zalo nào.",
                ));
            };
            let (is_group_thread, approved_binding_exists, group_db_driver) = {
                let store = state.store.lock().await;
                let is_group = if session.group_id.is_some() {
                    true
                } else {
                    store
                        .get_thread_by_id(&gid)
                        .ok()
                        .flatten()
                        .is_some_and(|th| th.kind == ThreadKind::Group)
                };
                if !is_group {
                    (false, false, String::new())
                } else {
                    let approved = store
                        .list_miniapp_group_bindings(&gid, Some(MINIAPP_BINDING_APPROVED))
                        .ok()
                        .is_some_and(|list| list.iter().any(|b| b.app_id == session.app_id));
                    let driver_kind = store
                        .get_or_default_miniapp_group_driver(&gid)
                        .map(|d| d.driver_kind)
                        .unwrap_or_else(|_| MINIAPP_DRIVER_ZALO_NATIVE.to_string());
                    (true, approved, driver_kind)
                }
            };
            if !is_group_thread {
                return Ok(MiniAppRpcResponseDto::err(
                    "NO_GROUP_CONTEXT",
                    "Hội thoại hiện tại không phải là nhóm Zalo.",
                ));
            }
            let group_app_approved = is_group_app_approved_for_rpc(
                session.group_id.as_deref(),
                &gid,
                approved_binding_exists,
            );
            let (name, my_uid, my_name, admins, members) =
                resolve_group_context(&state, &gid).await;
            let my_role = if !my_uid.is_empty() && my_uid == admins.creator_id {
                "owner"
            } else if admins.is_admin(&my_uid) {
                "admin"
            } else {
                "member"
            };
            let members_json: Vec<Value> = members
                .into_iter()
                .map(|m| {
                    json!({
                        "id": m.id,
                        "name": m.name,
                        "avatar": m.avatar,
                        "role": m.role,
                    })
                })
                .collect();
            Ok(MiniAppRpcResponseDto::ok(json!({
                "groupId": gid,
                "name": name,
                "myUid": my_uid,
                "myName": my_name,
                "myRole": my_role,
                "creatorId": admins.creator_id,
                "adminIds": admins.admin_ids,
                "groupAppApproved": group_app_approved,
                "groupDbDriver": group_db_driver,
                "members": members_json,
            })))
        }

        "groupDb.put" | "groupDb:put" | "groupDb.get" | "groupDb:get" | "groupDb.list"
        | "groupDb:list" | "groupDb.delete" | "groupDb:delete" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::GroupDb,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            handle_group_db_rpc(&app, &state, &session, method_norm, &params_val, active_tid.as_deref())
                .await
        }

        "chat.postSummary" | "chat:postSummary" | "chat:post_summary" => {
            if !session.manifest.has_permission(MiniAppPermission::ChatPostSummary) {
                return Ok(MiniAppRpcResponseDto::perm_err(
                    "PERMISSION_NOT_DECLARED",
                    MiniAppPermission::ChatPostSummary.as_str(),
                    "Mini App không khai báo quyền 'chat:post_summary'.",
                ));
            }
            if !session.is_sandbox_preview {
                let store = state.store.lock().await;
                if let Ok(Some(rec)) = store.resolve_miniapp_permission(
                    &session.app_id,
                    active_tid.as_deref(),
                    MiniAppPermission::ChatPostSummary.as_str(),
                ) {
                    if rec.decision == MINIAPP_PERMISSION_DENY {
                        return Ok(MiniAppRpcResponseDto::perm_err(
                            "PERMISSION_DENIED",
                            MiniAppPermission::ChatPostSummary.as_str(),
                            "Người dùng đã chặn quyền gửi tóm tắt cho Mini App này.",
                        ));
                    }
                }
            }
            let text = params_val
                .get("text")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if text.is_empty() {
                return Ok(MiniAppRpcResponseDto::err(
                    "INVALID_PARAMS",
                    "Nội dung tóm tắt không được để trống.",
                ));
            }
            if text.len() > MAX_POST_SUMMARY_BYTES {
                return Ok(MiniAppRpcResponseDto::err(
                    "TEXT_TOO_LARGE",
                    "Nội dung tóm tắt vượt quá giới hạn 16 KiB.",
                ));
            }
            let target_tid = session
                .group_id
                .clone()
                .or(active_tid)
                .unwrap_or_default();
            let seq = MINIAPP_SEQ.fetch_add(1, Ordering::Relaxed);
            let request_id = format!("ma-post-{}-{seq}", chrono_now_ms());
            // NEVER silently send to Zalo — always emit to frontend confirmation modal!
            let _ = app.emit(
                "miniapp://chat-post-summary-request",
                MiniAppChatPostSummaryEvent {
                    request_id: request_id.clone(),
                    app_id: session.app_id.clone(),
                    app_name: session.manifest.name.clone(),
                    thread_id: target_tid,
                    text: text.to_string(),
                    image_data_url: None,
                    image_filename: None,
                    image_width: None,
                    image_height: None,
                },
            );
            Ok(MiniAppRpcResponseDto::ok(json!({
                "pendingConfirmation": true,
                "requestId": request_id,
            })))
        }

        "chat.postImage" | "chat:postImage" | "chat:post_image" => {
            if !session
                .manifest
                .has_permission(MiniAppPermission::ChatPostSummary)
            {
                return Ok(MiniAppRpcResponseDto::perm_err(
                    "PERMISSION_NOT_DECLARED",
                    MiniAppPermission::ChatPostSummary.as_str(),
                    "Mini App không khai báo quyền 'chat:post_summary'.",
                ));
            }
            if !session.is_sandbox_preview {
                let store = state.store.lock().await;
                if let Ok(Some(rec)) = store.resolve_miniapp_permission(
                    &session.app_id,
                    active_tid.as_deref(),
                    MiniAppPermission::ChatPostSummary.as_str(),
                ) {
                    if rec.decision == MINIAPP_PERMISSION_DENY {
                        return Ok(MiniAppRpcResponseDto::perm_err(
                            "PERMISSION_DENIED",
                            MiniAppPermission::ChatPostSummary.as_str(),
                            "Người dùng đã chặn quyền gửi tóm tắt/ảnh cho Mini App này.",
                        ));
                    }
                }
            }

            let raw_img = params_val
                .get("imageDataUrl")
                .or_else(|| params_val.get("dataUrl"))
                .or_else(|| params_val.get("pngBase64"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let caption = params_val
                .get("caption")
                .or_else(|| params_val.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if caption.len() > MAX_POST_SUMMARY_BYTES {
                return Ok(MiniAppRpcResponseDto::err(
                    "TEXT_TOO_LARGE",
                    "Chú thích kèm ảnh vượt quá giới hạn 16 KiB.",
                ));
            }
            let raw_name = params_val
                .get("filename")
                .and_then(Value::as_str)
                .unwrap_or("report.png");
            let safe_name = sanitize_png_filename(raw_name);

            let decoded = match tokio::task::spawn_blocking(move || {
                decode_validated_miniapp_png(&raw_img)
            })
            .await
            .map_err(|e| e.to_string())?
            {
                Ok(v) => v,
                Err(err_msg) => {
                    return Ok(MiniAppRpcResponseDto::err("INVALID_IMAGE", err_msg));
                }
            };

            if session.is_sandbox_preview {
                return Ok(MiniAppRpcResponseDto::ok(json!({
                    "pendingConfirmation": false,
                    "sandbox": true,
                    "width": decoded.width,
                    "height": decoded.height,
                })));
            }

            let target_tid = session
                .group_id
                .clone()
                .or(active_tid)
                .unwrap_or_default();
            if target_tid.trim().is_empty() {
                return Ok(MiniAppRpcResponseDto::err(
                    "NO_THREAD_CONTEXT",
                    "Không xác định được hội thoại đích để gửi ảnh.",
                ));
            }

            let canonical_data_url =
                format!("data:image/png;base64,{}", B64_STANDARD.encode(&decoded.png_bytes));
            let seq = MINIAPP_SEQ.fetch_add(1, Ordering::Relaxed);
            let request_id = format!("ma-post-img-{}-{seq}", chrono_now_ms());
            // NEVER silently send to Zalo — always emit to frontend confirmation modal!
            let _ = app.emit(
                "miniapp://chat-post-summary-request",
                MiniAppChatPostSummaryEvent {
                    request_id: request_id.clone(),
                    app_id: session.app_id.clone(),
                    app_name: session.manifest.name.clone(),
                    thread_id: target_tid,
                    text: caption.to_string(),
                    image_data_url: Some(canonical_data_url),
                    image_filename: Some(safe_name),
                    image_width: Some(decoded.width),
                    image_height: Some(decoded.height),
                },
            );
            Ok(MiniAppRpcResponseDto::ok(json!({
                "pendingConfirmation": true,
                "requestId": request_id,
            })))
        }

        "net.fetch" | "net:fetch" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::NetFetch,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            if session.is_sandbox_preview {
                return Ok(MiniAppRpcResponseDto::err(
                    "SANDBOX_NET_BLOCKED",
                    "Yêu cầu mạng Teza.net.fetch bị tắt trong chế độ Sandbox Preview.",
                ));
            }
            let req: NetFetchRequest = match serde_json::from_value(params_val) {
                Ok(r) => r,
                Err(e) => {
                    return Ok(MiniAppRpcResponseDto::err(
                        "INVALID_PARAMS",
                        format!("Tham số Teza.net.fetch không hợp lệ: {e}"),
                    ));
                }
            };
            let relay_cfg = state.relay_cfg.lock().await.clone();
            match execute_net_fetch(&session.manifest, &req, &relay_cfg).await {
                Ok(res) => Ok(MiniAppRpcResponseDto::ok(res)),
                Err(err_msg) => Ok(MiniAppRpcResponseDto::err("NET_FETCH_ERROR", err_msg)),
            }
        }

        "ui.toast" | "ui:toast" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::UiToast,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            let msg = params_val
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let truncated: String = msg.chars().take(300).collect();
            let tone = match params_val.get("tone").and_then(Value::as_str) {
                Some("success") => "success",
                Some("warn") => "warn",
                Some("error") => "error",
                _ => "info",
            };
            let _ = app.emit(
                "miniapp://toast",
                MiniAppToastEvent {
                    app_id: session.app_id.clone(),
                    message: truncated,
                    tone: tone.to_string(),
                },
            );
            Ok(MiniAppRpcResponseDto::ok(Value::Bool(true)))
        }

        "ui.exportCsv" | "ui:exportCsv" | "ui:export_csv" => {
            if let Err(resp) = check_rpc_permission(
                &session,
                MiniAppPermission::UiExportCsv,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            let raw_name = params_val
                .get("filename")
                .and_then(Value::as_str)
                .unwrap_or("teza-export.csv");
            let safe_name = sanitize_csv_filename(raw_name);

            let csv_text = build_csv_from_rpc_params(&params_val)?;
            if csv_text.len() > MAX_CSV_EXPORT_BYTES {
                return Ok(MiniAppRpcResponseDto::err(
                    "CSV_TOO_LARGE",
                    "Tệp CSV xuất ra vượt quá giới hạn 10 MiB.",
                ));
            }

            let hwnd = main_window_hwnd(&app);
            let name_for_dialog = safe_name.clone();
            let save_res =
                tokio::task::spawn_blocking(move || file_dialog::pick_save_file(hwnd, &name_for_dialog, Some("csv")))
                    .await
                    .map_err(|e| e.to_string())?;
            let save_target = match save_res {
                Ok(opt) => opt,
                Err(err_msg) => {
                    return Ok(MiniAppRpcResponseDto::err("EXPORT_CSV_ERROR", err_msg));
                }
            };

            let Some(dest_path) = save_target else {
                return Ok(MiniAppRpcResponseDto::ok(json!({
                    "saved": false,
                    "cancelled": true,
                })));
            };

            let csv_bytes = csv_text.into_bytes();
            let dest_clone = dest_path.clone();
            tokio::task::spawn_blocking(move || write_bytes_atomic(&dest_clone, &csv_bytes))
                .await
                .map_err(|e| e.to_string())??;

            {
                let mut saved = state.recent_saved_files.lock().await;
                record_recent_saved_file(&mut saved, &dest_path);
            }
            let file_name = dest_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&safe_name)
                .to_string();
            Ok(MiniAppRpcResponseDto::ok(json!({
                "saved": true,
                "path": dest_path.to_string_lossy(),
                "fileName": file_name,
            })))
        }

        "ui.exportXlsx" | "ui:exportXlsx" | "ui:export_xlsx" => {
            let export_perm = resolve_export_xlsx_permission(&session.manifest);
            if let Err(resp) = check_rpc_permission(
                &session,
                export_perm,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }

            let raw_name = params_val
                .get("filename")
                .and_then(Value::as_str)
                .unwrap_or("teza-export.xlsx");
            let safe_name = sanitize_xlsx_filename(raw_name);

            let xlsx_bytes = match build_xlsx_from_rpc_params(&params_val) {
                Ok(bytes) => bytes,
                Err(err) => {
                    return Ok(MiniAppRpcResponseDto::err(
                        "EXPORT_XLSX_ERROR",
                        err.to_string(),
                    ));
                }
            };
            if xlsx_bytes.len() > MAX_XLSX_EXPORT_BYTES {
                return Ok(MiniAppRpcResponseDto::err(
                    "XLSX_TOO_LARGE",
                    "Tệp Excel (.xlsx) xuất ra vượt quá giới hạn 10 MiB.",
                ));
            }

            let hwnd = main_window_hwnd(&app);
            let name_for_dialog = safe_name.clone();
            let save_res = tokio::task::spawn_blocking(move || {
                file_dialog::pick_save_file(hwnd, &name_for_dialog, Some("xlsx"))
            })
            .await
            .map_err(|e| e.to_string())?;
            let save_target = match save_res {
                Ok(opt) => opt,
                Err(err_msg) => {
                    return Ok(MiniAppRpcResponseDto::err("EXPORT_XLSX_ERROR", err_msg));
                }
            };

            let Some(dest_path) = save_target else {
                return Ok(MiniAppRpcResponseDto::ok(json!({
                    "saved": false,
                    "cancelled": true,
                })));
            };

            let dest_clone = dest_path.clone();
            tokio::task::spawn_blocking(move || write_bytes_atomic(&dest_clone, &xlsx_bytes))
                .await
                .map_err(|e| e.to_string())??;

            {
                let mut saved = state.recent_saved_files.lock().await;
                record_recent_saved_file(&mut saved, &dest_path);
            }
            let file_name = dest_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&safe_name)
                .to_string();
            Ok(MiniAppRpcResponseDto::ok(json!({
                "saved": true,
                "path": dest_path.to_string_lossy(),
                "fileName": file_name,
            })))
        }

        "ui.copyImage" | "ui:copyImage" | "ui:copy_image" => {
            let export_perm = resolve_export_xlsx_permission(&session.manifest);
            if let Err(resp) = check_rpc_permission(
                &session,
                export_perm,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            let raw_img = params_val
                .get("imageDataUrl")
                .or_else(|| params_val.get("dataUrl"))
                .or_else(|| params_val.get("pngBase64"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();

            let copy_res = tokio::task::spawn_blocking(move || -> Result<(u32, u32), String> {
                let decoded = decode_validated_miniapp_png(&raw_img)?;
                clipboard::copy_rgba_image_native(decoded.width, decoded.height, &decoded.rgba)?;
                Ok((decoded.width, decoded.height))
            })
            .await
            .map_err(|e| e.to_string())?;

            match copy_res {
                Ok((width, height)) => Ok(MiniAppRpcResponseDto::ok(json!({
                    "copied": true,
                    "width": width,
                    "height": height,
                }))),
                Err(err_msg) => Ok(MiniAppRpcResponseDto::err("COPY_IMAGE_ERROR", err_msg)),
            }
        }

        "ui.exportImage" | "ui:exportImage" | "ui:export_image" => {
            let export_perm = resolve_export_xlsx_permission(&session.manifest);
            if let Err(resp) = check_rpc_permission(
                &session,
                export_perm,
                &state.store,
                active_tid.as_deref(),
            )
            .await
            {
                return Ok(resp);
            }
            let raw_name = params_val
                .get("filename")
                .and_then(Value::as_str)
                .unwrap_or("teza-export.png");
            let safe_name = sanitize_png_filename(raw_name);
            let raw_img = params_val
                .get("imageDataUrl")
                .or_else(|| params_val.get("dataUrl"))
                .or_else(|| params_val.get("pngBase64"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();

            let decoded = match tokio::task::spawn_blocking(move || {
                decode_validated_miniapp_png(&raw_img)
            })
            .await
            .map_err(|e| e.to_string())?
            {
                Ok(v) => v,
                Err(err_msg) => {
                    return Ok(MiniAppRpcResponseDto::err("EXPORT_IMAGE_ERROR", err_msg));
                }
            };

            let hwnd = main_window_hwnd(&app);
            let name_for_dialog = safe_name.clone();
            let save_res = tokio::task::spawn_blocking(move || {
                file_dialog::pick_save_file(hwnd, &name_for_dialog, Some("png"))
            })
            .await
            .map_err(|e| e.to_string())?;
            let save_target = match save_res {
                Ok(opt) => opt,
                Err(err_msg) => {
                    return Ok(MiniAppRpcResponseDto::err("EXPORT_IMAGE_ERROR", err_msg));
                }
            };

            let Some(dest_path) = save_target else {
                return Ok(MiniAppRpcResponseDto::ok(json!({
                    "saved": false,
                    "cancelled": true,
                })));
            };

            let png_bytes = decoded.png_bytes;
            let dest_clone = dest_path.clone();
            tokio::task::spawn_blocking(move || write_bytes_atomic(&dest_clone, &png_bytes))
                .await
                .map_err(|e| e.to_string())??;

            {
                let mut saved = state.recent_saved_files.lock().await;
                record_recent_saved_file(&mut saved, &dest_path);
            }
            let file_name = dest_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&safe_name)
                .to_string();
            Ok(MiniAppRpcResponseDto::ok(json!({
                "saved": true,
                "path": dest_path.to_string_lossy(),
                "fileName": file_name,
                "width": decoded.width,
                "height": decoded.height,
            })))
        }

        _ => Ok(MiniAppRpcResponseDto::err(
            "UNSUPPORTED_METHOD",
            format!("Phương thức RPC không được hỗ trợ: {method_norm}"),
        )),
    }
}

#[tauri::command]
pub(crate) async fn miniapp_export_skill_md(
    app: AppHandle,
    state: State<'_, AppState>,
    target_path: Option<String>,
) -> Result<Option<SavedFileResult>, String> {
    let dest = match target_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => {
            let hwnd = main_window_hwnd(&app);
            let picked = tokio::task::spawn_blocking(move || {
                file_dialog::pick_save_file(hwnd, "SKILL.md", Some("md"))
            })
            .await
            .map_err(|e| e.to_string())??;
            match picked {
                Some(p) => p,
                None => return Ok(None),
            }
        }
    };

    let dest_clone = dest.clone();
    tokio::task::spawn_blocking(move || {
        write_bytes_atomic(&dest_clone, SKILL_MD_CONTENT.as_bytes())
    })
    .await
    .map_err(|e| e.to_string())??;

    {
        let mut saved = state.recent_saved_files.lock().await;
        record_recent_saved_file(&mut saved, &dest);
    }
    let file_name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("SKILL.md")
        .to_string();
    Ok(Some(SavedFileResult {
        path: dest.to_string_lossy().into_owned(),
        file_name,
        can_open_directly: true,
    }))
}

#[tauri::command]
pub(crate) async fn miniapp_group_list(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
) -> Result<MiniAppGroupOverviewDto, String> {
    let gid = group_id.trim().to_string();
    if gid.is_empty() {
        return Err("group_id không được để trống".into());
    }

    let (my_uid, my_name) = {
        let sess = state.session.lock().await;
        (sess.profile.uid.clone(), sess.profile.display_name.clone())
    };
    let known_profiles = {
        let reader = state.store_reader.read().await.clone();
        tokio::task::spawn_blocking(move || reader.resolve_known_profiles().unwrap_or_default())
            .await
            .unwrap_or_default()
    };

    let driver = {
        let store = state.store.lock().await;
        store
            .get_or_default_miniapp_group_driver(&gid)
            .map_err(|e| e.to_string())?
    };

    if driver.driver_kind == MINIAPP_DRIVER_HUB && !driver.hub_url.trim().is_empty() {
        let relay = state.relay_cfg.lock().await.clone();
        state
            .miniapps
            .ensure_hub_realtime(&app, &gid, &driver.hub_url, relay.clone());
        if let Ok(hub_client) = HubClient::from_data_dir(&state.paths.root, &driver.hub_url, relay)
        {
            if hub_client.has_token() {
                if let Ok(remote_apps) = hub_client.list_group_apps(&gid).await {
                    let remote_keys: std::collections::HashSet<(String, String)> = remote_apps
                        .iter()
                        .map(|i| (i.app_id.clone(), i.version.clone()))
                        .collect();
                    let mut removed_app_ids = Vec::new();
                    {
                        let store = state.store.lock().await;
                        if let Ok(local_rows) = store.list_miniapp_group_bindings(&gid, None) {
                            for local in local_rows {
                                if !remote_keys
                                    .contains(&(local.app_id.clone(), local.version.clone()))
                                    && store
                                        .delete_miniapp_group_binding(
                                            &gid,
                                            &local.app_id,
                                            &local.version,
                                        )
                                        .unwrap_or(false)
                                {
                                    removed_app_ids.push(local.app_id);
                                }
                            }
                        }
                        for item in remote_apps {
                            let existing = store
                                .get_miniapp_group_binding(&gid, &item.app_id, &item.version)
                                .ok()
                                .flatten();
                            // Never overwrite an already-approved local binding with a conflicting SHA-256.
                            if let Some(ref ex) = existing {
                                if ex.status == MINIAPP_BINDING_APPROVED
                                    && !verify_sha256_hex(&ex.sha256, &item.sha256)
                                {
                                    continue;
                                }
                            }
                            let existing_pkg_path = existing
                                .as_ref()
                                .filter(|ex| verify_sha256_hex(&ex.sha256, &item.sha256))
                                .map(|ex| ex.package_path.clone())
                                .unwrap_or_default();
                            let _ = store.upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
                                group_id: gid.clone(),
                                app_id: item.app_id,
                                version: item.version,
                                sha256: item.sha256,
                                status: item.status,
                                submitted_by: item.submitted_by,
                                approved_by: item.approved_by,
                                reject_reason: item.reject_reason,
                                manifest_json: item.manifest_json,
                                package_path: existing_pkg_path,
                                created_at: item.created_at,
                                updated_at: item.updated_at,
                            });
                        }
                    }
                    for removed_aid in removed_app_ids {
                        state.miniapps.close_sessions_for_group_app(&gid, &removed_aid);
                    }
                }
            }
        }
    } else if driver.driver_kind == MINIAPP_DRIVER_ZALO_NATIVE {
        // Hydrate verified Admin `[TezaApp-Approve|...]` messages for built-in group Mini Apps
        // so teammates (and the Admin on another device) automatically see approved group apps.
        let approve_candidates: Vec<MessageDto> = {
            let store = state.store.lock().await;
            store
                .load_messages(&gid, None, ZALO_NATIVE_SCAN_LIMIT)
                .unwrap_or_default()
                .into_iter()
                .filter(|m| !m.is_recalled && m.text.contains(ZALO_APPROVE_PREFIX))
                .collect()
        };
        if !approve_candidates.is_empty() {
            let (_, _, _, admins, _) = resolve_group_context(&state, &gid).await;
            let mut latest_by_app: HashMap<String, crate::miniapps::drivers::GroupApprovalRecord> =
                HashMap::new();
            for msg in &approve_candidates {
                if let Ok(Some(rec)) = parse_and_verify_zalo_approval_message(
                    &msg.text,
                    &gid,
                    &msg.sender_id,
                    &admins,
                    msg.ts,
                ) {
                    let replace = latest_by_app
                        .get(&rec.app_id)
                        .is_none_or(|prev| rec.approved_at_ms >= prev.approved_at_ms);
                    if replace {
                        latest_by_app.insert(rec.app_id.clone(), rec);
                    }
                }
            }
            if !latest_by_app.is_empty() {
                let store = state.store.lock().await;
                let existing_rows = store
                    .list_miniapp_group_bindings(&gid, None)
                    .unwrap_or_default();
                for (aid, approval) in latest_by_app {
                    let already_at_or_newer = existing_rows.iter().any(|r| {
                        if r.app_id != aid || r.status != MINIAPP_BINDING_APPROVED {
                            return false;
                        }
                        match compare_semver(&r.version, &approval.version) {
                            std::cmp::Ordering::Greater => true,
                            std::cmp::Ordering::Equal => {
                                verify_sha256_hex(&r.sha256, &approval.sha256)
                                    || r.package_path.trim().is_empty()
                            }
                            std::cmp::Ordering::Less => false,
                        }
                    });
                    if already_at_or_newer {
                        continue;
                    }
                    let revoked_ts = store
                        .get_miniapp_kv("__sys_zalo_revoked__", Some(&gid), &aid)
                        .ok()
                        .flatten()
                        .and_then(|e| e.value_json.trim().parse::<i64>().ok())
                        .unwrap_or(0);
                    if revoked_ts > 0 && approval.approved_at_ms <= revoked_ts {
                        continue;
                    }
                    let manifest_json = if let Some((mut manifest, _, _)) = find_builtin_seed(&aid)
                    {
                        manifest.version = approval.version.clone();
                        serde_json::to_string(&manifest).ok()
                    } else {
                        // Brand-new Store / GitHub group Mini App not embedded in `builtins.rs`:
                        // hydrate a minimal valid stub so teammates see it in the group list;
                        // `miniapp_open_session` auto-fetches & verifies the signed `.teza-app`
                        // from the Store on first open and replaces this stub with the real manifest.
                        let stub = serde_json::json!({
                            "schemaVersion": 1,
                            "id": aid,
                            "name": aid,
                            "version": approval.version,
                            "author": "Teza Store",
                            "description": "Mini App nhóm được duyệt từ Kho Mini App (tự động tải khi mở).",
                            "scope": "group",
                            "placements": ["side-panel", "full"],
                            "entry": "index.html",
                            "icon": "icon.svg",
                            "permissions": [],
                            "networkAllowlist": []
                        });
                        serde_json::to_string(&stub).ok()
                    };
                    if let Some(manifest_json) = manifest_json {
                        let _ = store.upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
                            group_id: gid.clone(),
                            app_id: aid.clone(),
                            version: approval.version.clone(),
                            sha256: approval.sha256.clone(),
                            status: MINIAPP_BINDING_APPROVED.to_string(),
                            submitted_by: approval.approved_by_uid.clone(),
                            approved_by: approval.approved_by_uid,
                            reject_reason: String::new(),
                            manifest_json,
                            package_path: String::new(),
                            created_at: approval.approved_at_ms,
                            updated_at: approval.approved_at_ms,
                        });
                    }
                }
            }
        }
    }

    let mut records = {
        let store = state.store.lock().await;
        store
            .list_miniapp_group_bindings(&gid, None)
            .map_err(|e| e.to_string())?
    };

    // Transparently upgrade approved embedded built-in bindings (`package_path == ""`) ONLY when
    // Teza ships a strictly newer built-in version (never downgrading newer Store/Hub upgrades).
    let mut upgraded_records: Vec<(String, MiniAppGroupBindingRecord)> = Vec::new();
    for rec in &mut records {
        if let Some((manifest, builtin_sha, _)) = find_builtin_seed(&rec.app_id) {
            if should_upgrade_embedded_group_binding(rec, &manifest.version) {
                if let Ok(manifest_json) = serde_json::to_string(&manifest) {
                    let old_version = rec.version.clone();
                    rec.version = manifest.version.clone();
                    rec.sha256 = builtin_sha;
                    rec.manifest_json = manifest_json;
                    rec.updated_at = chrono_now_ms();
                    upgraded_records.push((old_version, rec.clone()));
                }
            }
        }
    }
    if !upgraded_records.is_empty() {
        let store = state.store.lock().await;
        for (old_version, up) in upgraded_records {
            let _ = store.upsert_miniapp_group_binding(&up);
            if old_version != up.version {
                let _ = store.delete_miniapp_group_binding(&up.group_id, &up.app_id, &old_version);
            }
        }
    }
    // Deduplicate by (app_id, version) in case both an older and newer embedded version existed.
    let mut seen_keys = std::collections::HashSet::new();
    records.retain(|rec| seen_keys.insert((rec.app_id.clone(), rec.version.clone())));

    let bindings = records
        .into_iter()
        .filter_map(|rec| binding_record_to_dto(rec, &known_profiles, &my_uid, &my_name))
        .collect();

    Ok(MiniAppGroupOverviewDto {
        group_id: gid,
        driver,
        bindings,
    })
}

fn should_upgrade_embedded_group_binding(
    rec: &MiniAppGroupBindingRecord,
    builtin_version: &str,
) -> bool {
    rec.package_path.trim().is_empty()
        && rec.status == MINIAPP_BINDING_APPROVED
        && compare_semver(builtin_version, &rec.version) == std::cmp::Ordering::Greater
}

#[tauri::command]
pub(crate) async fn miniapp_group_set_driver(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    driver_kind: String,
    shared_folder_path: Option<String>,
    hub_url: Option<String>,
) -> Result<MiniAppGroupDriverConfig, String> {
    let gid = group_id.trim().to_string();
    if gid.is_empty() {
        return Err("group_id không được để trống".into());
    }
    let kind = normalize_group_driver_kind(&driver_kind)?;
    let folder = shared_folder_path
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let mut hub = hub_url.as_deref().map(str::trim).unwrap_or("").to_string();

    // Fail-closed: MUST verify caller is group creator or deputy admin
    let (_, my_uid, _, admins, _) = resolve_group_context(&state, &gid).await;
    if !admins.is_admin(&my_uid) {
        return Err("Chỉ Trưởng nhóm hoặc Phó nhóm mới có quyền cấu hình Storage Driver.".into());
    }

    if kind == MINIAPP_DRIVER_SHARED_FOLDER {
        validate_shared_folder_path(&folder)?;
    }
    if kind == MINIAPP_DRIVER_HUB && !hub.is_empty() {
        let (canonical, _) =
            validate_and_canonicalize_hub_url(&hub).map_err(|e| e.to_string())?;
        hub = canonical;
    }

    let saved = {
        let store = state.store.lock().await;
        store
            .set_miniapp_group_driver(&MiniAppGroupDriverConfig {
                group_id: gid.clone(),
                driver_kind: kind.to_string(),
                shared_folder_path: folder,
                hub_url: hub.clone(),
                updated_at: chrono_now_ms(),
            })
            .map_err(|e| e.to_string())?
    };

    if kind == MINIAPP_DRIVER_HUB && !hub.is_empty() {
        let relay = state.relay_cfg.lock().await.clone();
        state.miniapps.ensure_hub_realtime(&app, &gid, &hub, relay);
    } else {
        state.miniapps.unsubscribe_hub_group(&gid);
    }

    Ok(saved)
}

#[tauri::command]
pub(crate) async fn miniapp_group_submit_local(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    path: Option<String>,
) -> Result<Option<MiniAppGroupBindingDto>, String> {
    let gid = group_id.trim().to_string();
    if gid.is_empty() {
        return Err("group_id không được để trống".into());
    }

    let chosen_path = match path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => {
            let hwnd = main_window_hwnd(&app);
            let picked = tokio::task::spawn_blocking(move || file_dialog::pick_single_file(hwnd))
                .await
                .map_err(|e| e.to_string())??;
            match picked {
                Some(p) => p,
                None => return Ok(None),
            }
        }
    };

    let (packed, archive_bytes) = tokio::task::spawn_blocking(move || {
        load_local_miniapp_package(&chosen_path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    if !packed.manifest.scope.supports_group() {
        return Err(
            "Mini App nộp lên nhóm phải khai báo scope là \"group\" hoặc \"both\" trong manifest.json."
                .into(),
        );
    }

    let (_, my_uid, my_name, admins, _) = resolve_group_context(&state, &gid).await;
    let is_admin = admins.is_admin(&my_uid);
    let actor_uid = if my_uid.is_empty() {
        "local_user".to_string()
    } else {
        my_uid.clone()
    };

    // P0-1: Check SHA-256 immutability on existing approved binding BEFORE writing ANY file to disk or NAS!
    let driver = {
        let store = state.store.lock().await;
        ensure_group_binding_submission_allowed(
            &store,
            &gid,
            &packed.manifest.id,
            &packed.manifest.version,
            &packed.sha256,
            is_admin,
        )?;
        store
            .get_or_default_miniapp_group_driver(&gid)
            .map_err(|e| e.to_string())?
    };

    let now = chrono_now_ms();
    let mut effective_status = if is_admin {
        MINIAPP_BINDING_APPROVED.to_string()
    } else {
        MINIAPP_BINDING_PENDING.to_string()
    };
    let mut effective_approved_by = if is_admin {
        actor_uid.clone()
    } else {
        String::new()
    };

    if driver.driver_kind == MINIAPP_DRIVER_HUB && !driver.hub_url.trim().is_empty() {
        let relay = state.relay_cfg.lock().await.clone();
        let hub_client =
            HubClient::from_data_dir(&state.paths.root, &driver.hub_url, relay.clone())
                .map_err(|e| e.to_string())?;
        let remote = hub_client
            .submit_group_app(&gid, &archive_bytes, &packed.sha256)
            .await
            .map_err(|e| e.to_string())?;
        effective_status = remote.status;
        effective_approved_by = remote.approved_by;
        state
            .miniapps
            .ensure_hub_realtime(&app, &gid, &driver.hub_url, relay);
    }

    let pkg_path =
        state
            .miniapps
            .group_package_path(&gid, &packed.manifest.id, &packed.manifest.version)?;
    let pkg_path_clone = pkg_path.clone();
    let archive_clone = archive_bytes.clone();
    tokio::task::spawn_blocking(move || write_bytes_atomic(&pkg_path_clone, &archive_clone))
        .await
        .map_err(|e| e.to_string())??;

    if driver.driver_kind == MINIAPP_DRIVER_SHARED_FOLDER
        && !driver.shared_folder_path.trim().is_empty()
    {
        let shared_path = driver.shared_folder_path.clone();
        let gid_c = gid.clone();
        let actor_c = actor_uid.clone();
        let admins_c = admins.clone();
        let app_id_c = packed.manifest.id.clone();
        let ver_c = packed.manifest.version.clone();
        let sha_c = packed.sha256.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let drv = SharedFolderDriver::new(&shared_path);
            drv.submit_pending_package(&gid_c, &archive_bytes, &actor_c, now)
                .map_err(|e| e.to_string())?;
            if is_admin {
                drv.approve_pending_package(
                    &gid_c, &app_id_c, &ver_c, &sha_c, &actor_c, &admins_c, now,
                )
                .map_err(|e| e.to_string())?;
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;
    }

    let manifest_json = serde_json::to_string(&packed.manifest)
        .map_err(|e| format!("Không tuần tự hóa được manifest.json: {e}"))?;

    let saved = {
        let store = state.store.lock().await;
        if effective_status == MINIAPP_BINDING_APPROVED {
            let _ = store.delete_miniapp_kv("__sys_zalo_revoked__", Some(&gid), &packed.manifest.id);
        }
        store
            .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
                group_id: gid.clone(),
                app_id: packed.manifest.id.clone(),
                version: packed.manifest.version.clone(),
                sha256: packed.sha256.clone(),
                status: effective_status,
                submitted_by: actor_uid.clone(),
                approved_by: effective_approved_by,
                reject_reason: String::new(),
                manifest_json,
                package_path: pkg_path.to_string_lossy().into_owned(),
                created_at: now,
                updated_at: now,
            })
            .map_err(|e| e.to_string())?
    };

    if is_admin && driver.driver_kind == MINIAPP_DRIVER_ZALO_NATIVE {
        let _ = post_and_pin_zalo_approval(
            &app,
            &state,
            &gid,
            &packed.manifest.id,
            &packed.manifest.version,
            &packed.sha256,
            Some(&packed.manifest.name),
        )
        .await;
    }

    Ok(Some(MiniAppGroupBindingDto {
        group_id: saved.group_id,
        app_id: saved.app_id,
        version: saved.version,
        sha256: saved.sha256,
        status: saved.status,
        submitted_by: saved.submitted_by,
        submitted_by_name: Some(if my_name.trim().is_empty() {
            "Bạn".to_string()
        } else {
            my_name
        }),
        approved_by: saved.approved_by,
        reject_reason: saved.reject_reason,
        manifest: packed.manifest,
        package_path: Some(saved.package_path),
        created_at: saved.created_at,
        updated_at: saved.updated_at,
    }))
}

#[tauri::command]
pub(crate) async fn miniapp_group_install_builtin(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    app_id: String,
) -> Result<MiniAppGroupBindingDto, String> {
    let gid = group_id.trim().to_string();
    if gid.is_empty() {
        return Err("group_id không được để trống".into());
    }
    let clean_app_id = app_id.trim().to_string();
    let (packed, archive_bytes) =
        pack_builtin_miniapp(&clean_app_id).map_err(|e| e.to_string())?;

    let (_, my_uid, my_name, admins, _) = resolve_group_context(&state, &gid).await;
    let is_admin = admins.is_admin(&my_uid);
    let actor_uid = if my_uid.is_empty() {
        "local_user".to_string()
    } else {
        my_uid.clone()
    };

    // Only owner/admin can immediately activate; members submit to Pending queue.
    let mut status = if is_admin {
        MINIAPP_BINDING_APPROVED.to_string()
    } else {
        MINIAPP_BINDING_PENDING.to_string()
    };
    let mut approved_by = if is_admin {
        actor_uid.clone()
    } else {
        String::new()
    };

    let driver = {
        let store = state.store.lock().await;
        ensure_group_binding_submission_allowed(
            &store,
            &gid,
            &packed.manifest.id,
            &packed.manifest.version,
            &packed.sha256,
            is_admin,
        )?;
        store
            .get_or_default_miniapp_group_driver(&gid)
            .map_err(|e| e.to_string())?
    };

    let now = chrono_now_ms();
    if driver.driver_kind == MINIAPP_DRIVER_HUB && !driver.hub_url.trim().is_empty() {
        let relay = state.relay_cfg.lock().await.clone();
        let hub_client =
            HubClient::from_data_dir(&state.paths.root, &driver.hub_url, relay.clone())
                .map_err(|e| e.to_string())?;
        let remote = hub_client
            .submit_group_app(&gid, &archive_bytes, &packed.sha256)
            .await
            .map_err(|e| e.to_string())?;
        status = remote.status;
        approved_by = remote.approved_by;
        state
            .miniapps
            .ensure_hub_realtime(&app, &gid, &driver.hub_url, relay);
    }

    if driver.driver_kind == MINIAPP_DRIVER_SHARED_FOLDER
        && !driver.shared_folder_path.trim().is_empty()
    {
        let shared_path = driver.shared_folder_path.clone();
        let gid_c = gid.clone();
        let actor_c = actor_uid.clone();
        let admins_c = admins.clone();
        let app_id_c = packed.manifest.id.clone();
        let ver_c = packed.manifest.version.clone();
        let sha_c = packed.sha256.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let drv = SharedFolderDriver::new(&shared_path);
            drv.submit_pending_package(&gid_c, &archive_bytes, &actor_c, now)
                .map_err(|e| e.to_string())?;
            if is_admin {
                drv.approve_pending_package(
                    &gid_c, &app_id_c, &ver_c, &sha_c, &actor_c, &admins_c, now,
                )
                .map_err(|e| e.to_string())?;
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;
    }

    let manifest_json = serde_json::to_string(&packed.manifest)
        .map_err(|e| format!("Không tuần tự hóa được manifest.json: {e}"))?;

    let saved = {
        let store = state.store.lock().await;
        if status == MINIAPP_BINDING_APPROVED {
            let _ = store.delete_miniapp_kv("__sys_zalo_revoked__", Some(&gid), &packed.manifest.id);
        }
        store
            .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
                group_id: gid.clone(),
                app_id: packed.manifest.id.clone(),
                version: packed.manifest.version.clone(),
                sha256: packed.sha256.clone(),
                status: status.to_string(),
                submitted_by: actor_uid.clone(),
                approved_by,
                reject_reason: String::new(),
                manifest_json,
                package_path: String::new(),
                created_at: now,
                updated_at: now,
            })
            .map_err(|e| e.to_string())?
    };

    if is_admin && driver.driver_kind == MINIAPP_DRIVER_ZALO_NATIVE {
        let _ = post_and_pin_zalo_approval(
            &app,
            &state,
            &gid,
            &packed.manifest.id,
            &packed.manifest.version,
            &packed.sha256,
            Some(&packed.manifest.name),
        )
        .await;
    }

    Ok(MiniAppGroupBindingDto {
        group_id: saved.group_id,
        app_id: saved.app_id,
        version: saved.version,
        sha256: saved.sha256,
        status: saved.status,
        submitted_by: saved.submitted_by,
        submitted_by_name: Some(if my_name.trim().is_empty() {
            "Bạn".to_string()
        } else {
            my_name
        }),
        approved_by: saved.approved_by,
        reject_reason: saved.reject_reason,
        manifest: packed.manifest,
        package_path: None,
        created_at: saved.created_at,
        updated_at: saved.updated_at,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn miniapp_group_review(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    app_id: String,
    version: String,
    expected_sha256: String,
    approve: bool,
    reject_reason: Option<String>,
) -> Result<MiniAppGroupBindingDto, String> {
    let gid = group_id.trim().to_string();
    let aid = app_id.trim().to_string();
    let ver = version.trim().to_string();
    let expected_sha = expected_sha256.trim().to_ascii_lowercase();

    // Strict caller authorization: MUST be group creator or deputy admin
    let (_, my_uid, my_name, admins, _) = resolve_group_context(&state, &gid).await;
    if !admins.is_admin(&my_uid) {
        return Err("Chỉ Trưởng nhóm hoặc Phó nhóm mới có quyền duyệt Mini App cho nhóm.".into());
    }

    let (existing, driver, known_profiles) = {
        let store = state.store.lock().await;
        let rec = store
            .get_miniapp_group_binding(&gid, &aid, &ver)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Không tìm thấy bản đề xuất Mini App {aid}@{ver}"))?;
        let drv = store
            .get_or_default_miniapp_group_driver(&gid)
            .map_err(|e| e.to_string())?;
        drop(store);
        let reader = state.store_reader.read().await.clone();
        let known = tokio::task::spawn_blocking(move || {
            reader.resolve_known_profiles().unwrap_or_default()
        })
        .await
        .unwrap_or_default();
        (rec, drv, known)
    };

    let updated = if approve {
        // Verify on-disk package bytes STILL match `expected_sha256` before committing approval!
        if !existing.package_path.trim().is_empty() {
            let pkg_path = PathBuf::from(&existing.package_path);
            let sha_c = expected_sha.clone();
            let aid_c = aid.clone();
            let ver_c = ver.clone();
            tokio::task::spawn_blocking(move || {
                verify_and_load_verified_package(&pkg_path, &sha_c, &aid_c, Some(&ver_c))
                    .map(|_| ())
            })
            .await
            .map_err(|e| e.to_string())??;
        }

        // For SharedFolderDriver, promote & verify package in shared folder first so DB & NAS stay consistent.
        if driver.driver_kind == MINIAPP_DRIVER_SHARED_FOLDER
            && !driver.shared_folder_path.trim().is_empty()
        {
            let shared_path = driver.shared_folder_path.clone();
            let gid_c = gid.clone();
            let aid_c = aid.clone();
            let ver_c = ver.clone();
            let sha_c = expected_sha.clone();
            let actor_c = my_uid.clone();
            let admins_c = admins.clone();
            let pkg_path_str = existing.package_path.clone();
            let now = chrono_now_ms();
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let drv = SharedFolderDriver::new(&shared_path);
                let res = drv.approve_pending_package(
                    &gid_c, &aid_c, &ver_c, &sha_c, &actor_c, &admins_c, now,
                );
                if res.is_err() && !pkg_path_str.trim().is_empty() {
                    // Seed pending package into shared folder from local verified copy then approve.
                    let bytes = fs::read(&pkg_path_str).map_err(|e| e.to_string())?;
                    drv.submit_pending_package(&gid_c, &bytes, &actor_c, now)
                        .map_err(|e| e.to_string())?;
                    drv.approve_pending_package(
                        &gid_c, &aid_c, &ver_c, &sha_c, &actor_c, &admins_c, now,
                    )
                    .map_err(|e| e.to_string())?;
                } else {
                    res.map_err(|e| e.to_string())?;
                }
                Ok(())
            })
            .await
            .map_err(|e| e.to_string())??;
        }

        if driver.driver_kind == MINIAPP_DRIVER_HUB && !driver.hub_url.trim().is_empty() {
            let relay = state.relay_cfg.lock().await.clone();
            let hub_client =
                HubClient::from_data_dir(&state.paths.root, &driver.hub_url, relay.clone())
                    .map_err(|e| e.to_string())?;
            hub_client
                .review_group_app(&gid, &aid, &ver, &expected_sha, true, None)
                .await
                .map_err(|e| e.to_string())?;
            state
                .miniapps
                .ensure_hub_realtime(&app, &gid, &driver.hub_url, relay);
        }

        let rec = {
            let store = state.store.lock().await;
            store
                .approve_miniapp_group_binding(&gid, &aid, &ver, &expected_sha, &my_uid)
                .map_err(|e| e.to_string())?
        };

        if driver.driver_kind == MINIAPP_DRIVER_ZALO_NATIVE {
            let app_display_name = MiniAppManifest::parse_and_validate(&rec.manifest_json)
                .ok()
                .map(|m| m.name);
            let _ = post_and_pin_zalo_approval(
                &app,
                &state,
                &gid,
                &aid,
                &ver,
                &rec.sha256,
                app_display_name.as_deref(),
            )
            .await;
        }

        rec
    } else {
        ensure_group_binding_reject_allowed(&existing)?;
        if driver.driver_kind == MINIAPP_DRIVER_HUB && !driver.hub_url.trim().is_empty() {
            let relay = state.relay_cfg.lock().await.clone();
            let hub_client = HubClient::from_data_dir(&state.paths.root, &driver.hub_url, relay)
                .map_err(|e| e.to_string())?;
            hub_client
                .review_group_app(
                    &gid,
                    &aid,
                    &ver,
                    &expected_sha,
                    false,
                    reject_reason.as_deref(),
                )
                .await
                .map_err(|e| e.to_string())?;
        }
        state.miniapps.close_sessions_for_group_app(&gid, &aid);
        let store = state.store.lock().await;
        store
            .reject_miniapp_group_binding(&gid, &aid, &ver, reject_reason.as_deref().unwrap_or(""))
            .map_err(|e| e.to_string())?
    };

    binding_record_to_dto(updated, &known_profiles, &my_uid, &my_name)
        .ok_or_else(|| "Manifest của Mini App nhóm không hợp lệ".to_string())
}

#[tauri::command]
pub(crate) async fn miniapp_group_remove(
    state: State<'_, AppState>,
    group_id: String,
    app_id: String,
    version: Option<String>,
) -> Result<bool, String> {
    let gid = group_id.trim().to_string();
    let aid = app_id.trim().to_string();
    if gid.is_empty() || aid.is_empty() {
        return Ok(false);
    }

    // Fail-closed: MUST verify caller is group creator or deputy admin
    let (_, my_uid, _, admins, _) = resolve_group_context(&state, &gid).await;
    if !admins.is_admin(&my_uid) {
        return Err("Chỉ Trưởng nhóm hoặc Phó nhóm mới có quyền gỡ Mini App khỏi nhóm.".into());
    }

    let driver = {
        let store = state.store.lock().await;
        store
            .get_or_default_miniapp_group_driver(&gid)
            .map_err(|e| e.to_string())?
    };
    if driver.driver_kind == MINIAPP_DRIVER_HUB && !driver.hub_url.trim().is_empty() {
        let relay = state.relay_cfg.lock().await.clone();
        let hub_client = HubClient::from_data_dir(&state.paths.root, &driver.hub_url, relay)
            .map_err(|e| e.to_string())?;
        hub_client
            .delete_group_app(&gid, &aid, version.as_deref())
            .await
            .map_err(|e| e.to_string())?;
    }

    state.miniapps.close_sessions_for_group_app(&gid, &aid);
    let store = state.store.lock().await;
    if driver.driver_kind == MINIAPP_DRIVER_ZALO_NATIVE {
        let _ = store.set_miniapp_kv(
            "__sys_zalo_revoked__",
            Some(&gid),
            &aid,
            &chrono_now_ms().to_string(),
        );
    }
    match version.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) => store
            .delete_miniapp_group_binding(&gid, &aid, v)
            .map_err(|e| e.to_string()),
        None => Ok(store
            .delete_miniapp_group_bindings_for_app(&gid, &aid)
            .map_err(|e| e.to_string())?
            > 0),
    }
}

// ============================================================================
// Permission Gate, GroupDB Router, Zalo Approval Pin, Net Fetch Proxy & CSV
// ============================================================================

fn resolve_export_xlsx_permission(manifest: &MiniAppManifest) -> MiniAppPermission {
    if manifest.has_permission(MiniAppPermission::UiExportXlsx) {
        MiniAppPermission::UiExportXlsx
    } else if manifest.has_permission(MiniAppPermission::UiExportCsv) {
        MiniAppPermission::UiExportCsv
    } else {
        MiniAppPermission::UiExportXlsx
    }
}

async fn check_rpc_permission(
    session: &MiniAppActiveSession,
    perm: MiniAppPermission,
    store: &Arc<tokio::sync::Mutex<MessageStore>>,
    thread_id: Option<&str>,
) -> Result<(), MiniAppRpcResponseDto> {
    if !session.manifest.has_permission(perm) {
        return Err(MiniAppRpcResponseDto::perm_err(
            "PERMISSION_NOT_DECLARED",
            perm.as_str(),
            format!(
                "Mini App '{}' chưa khai báo quyền '{}' trong manifest.json.",
                session.manifest.id,
                perm.as_str()
            ),
        ));
    }
    if perm.is_basic() {
        return Ok(());
    }
    // Sandbox preview uses isolated simulated data (never real messages, group DB, or network).
    if session.is_sandbox_preview {
        return Ok(());
    }
    let decision_opt = {
        let guard = store.lock().await;
        guard
            .resolve_miniapp_permission(&session.app_id, thread_id, perm.as_str())
            .ok()
            .flatten()
    };
    match decision_opt.as_ref().map(|r| r.decision.as_str()) {
        Some(MINIAPP_PERMISSION_ALLOW) => Ok(()),
        Some(MINIAPP_PERMISSION_DENY) => Err(MiniAppRpcResponseDto::perm_err(
            "PERMISSION_DENIED",
            perm.as_str(),
            format!("Quyền '{}' đã bị từ chối cho Mini App này.", perm.as_str()),
        )),
        _ => Err(MiniAppRpcResponseDto::perm_err(
            "PERMISSION_REQUIRED",
            perm.as_str(),
            format!("Cần cấp quyền '{}' trước khi sử dụng.", perm.as_str()),
        )),
    }
}

fn sanitize_zalo_event_summary(raw: &str, max_chars: usize) -> String {
    let collapsed: String = raw
        .replace(['\r', '\n', '\t'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace("[TezaApp|", "(TezaApp|")
        .replace("[TezaApp-Approve|", "(TezaApp-Approve|");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() || max_chars == 0 {
        return String::new();
    }
    let count = trimmed.chars().count();
    if count <= max_chars {
        return trimmed.to_string();
    }
    let keep = max_chars.saturating_sub(1);
    let mut out: String = trimmed.chars().take(keep).collect();
    out.push('…');
    out
}

fn build_auto_zalo_event_summary(
    app_name: &str,
    actor_name: &str,
    op: GroupDbOperation,
    payload: Option<&Value>,
) -> Option<String> {
    if op != GroupDbOperation::Put {
        return None;
    }
    let obj = payload?.as_object()?;
    let app_label = app_name.trim();
    let prefix = if app_label.is_empty() {
        "Mini App".to_string()
    } else {
        app_label.to_string()
    };
    let title = obj
        .get("title")
        .or_else(|| obj.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let body = obj
        .get("content")
        .or_else(|| obj.get("text"))
        .or_else(|| obj.get("body"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let snippet = match (title, body) {
        (Some(t), Some(b)) if b != t => format!("{t} — {b}"),
        (Some(t), _) => t.to_string(),
        (None, Some(b)) => b.to_string(),
        (None, None) => return None,
    };
    let actor = actor_name.trim();
    let composed = if actor.is_empty() {
        format!("[{prefix}] {snippet}")
    } else {
        format!("[{prefix}] {actor}: {snippet}")
    };
    let clean = sanitize_zalo_event_summary(&composed, 240);
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

/// Returns `true` when the Mini App is authorized to access shared `groupDb` for `target_group_id`.
///
/// Either the session was explicitly opened against an approved group binding for `target_group_id`,
/// OR (for `scope = "both"` personal sessions that remain open across thread switches) the store
/// confirms an active `approved` group binding for `(target_group_id, session.app_id)`.
pub(crate) fn is_group_app_approved_for_rpc(
    session_group_id: Option<&str>,
    target_group_id: &str,
    approved_binding_exists: bool,
) -> bool {
    let target = target_group_id.trim();
    if target.is_empty() {
        return false;
    }
    if session_group_id.map(str::trim) == Some(target) {
        return true;
    }
    approved_binding_exists
}

async fn handle_group_db_rpc(
    app: &AppHandle,
    state: &State<'_, AppState>,
    session: &MiniAppActiveSession,
    method: &str,
    params: &Value,
    active_tid: Option<&str>,
) -> Result<MiniAppRpcResponseDto, String> {
    let collection = params
        .get("collection")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if collection.is_empty() {
        return Ok(MiniAppRpcResponseDto::err(
            "INVALID_PARAMS",
            "Thiếu tham số collection.",
        ));
    }

    // Isolated in-memory Sandbox Preview GroupDB (zero side effects on real group!)
    if session.is_sandbox_preview {
        return Ok(handle_sandbox_group_db(
            &state.miniapps,
            &session.session_id,
            method,
            collection,
            params,
        ));
    }

    let Some(gid) = session
        .group_id
        .clone()
        .or_else(|| active_tid.map(str::to_string))
    else {
        return Ok(MiniAppRpcResponseDto::err(
            "NO_GROUP_CONTEXT",
            "Mini App không có ngữ cảnh nhóm để truy cập groupDb.",
        ));
    };

    let (approved_binding_exists, driver_cfg) = {
        let store = state.store.lock().await;
        let is_group = if session.group_id.is_some() {
            true
        } else {
            store
                .get_thread_by_id(&gid)
                .ok()
                .flatten()
                .is_some_and(|th| th.kind == ThreadKind::Group)
        };
        if !is_group {
            return Ok(MiniAppRpcResponseDto::err(
                "NO_GROUP_CONTEXT",
                "Hội thoại hiện tại không phải là nhóm Zalo.",
            ));
        }
        let approved = store
            .list_miniapp_group_bindings(&gid, Some(MINIAPP_BINDING_APPROVED))
            .ok()
            .is_some_and(|list| list.iter().any(|b| b.app_id == session.app_id));
        let drv = store
            .get_or_default_miniapp_group_driver(&gid)
            .map_err(|e| e.to_string())?;
        (approved, drv)
    };

    if !is_group_app_approved_for_rpc(
        session.group_id.as_deref(),
        &gid,
        approved_binding_exists,
    ) {
        return Ok(MiniAppRpcResponseDto::err(
            "GROUP_APP_NOT_APPROVED",
            "Mini App này chưa được Trưởng/Phó nhóm duyệt cho nhóm hiện tại.",
        ));
    }

    if driver_cfg.driver_kind == MINIAPP_DRIVER_HUB && !driver_cfg.hub_url.trim().is_empty() {
        let relay = state.relay_cfg.lock().await.clone();
        state
            .miniapps
            .ensure_hub_realtime(app, &gid, &driver_cfg.hub_url, relay);
    }

    match driver_cfg.driver_kind.as_str() {
        MINIAPP_DRIVER_SHARED_FOLDER => {
            if driver_cfg.shared_folder_path.trim().is_empty() {
                return Ok(MiniAppRpcResponseDto::err(
                    "DRIVER_NOT_CONFIGURED",
                    "Chưa cấu hình đường dẫn Thư mục dùng chung cho nhóm này.",
                ));
            }
            let drv = SharedFolderDriver::new(&driver_cfg.shared_folder_path);
            let (my_uid, my_name) = {
                let sess = state.session.lock().await;
                (
                    if sess.profile.uid.is_empty() {
                        "local_user".to_string()
                    } else {
                        sess.profile.uid.clone()
                    },
                    sess.profile.display_name.clone(),
                )
            };
            let app_id = session.app_id.clone();
            let col = collection.to_string();
            let method_owned = method.to_string();
            let params_clone = params.clone();

            let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
                match method_owned.as_str() {
                    "groupDb.put" | "groupDb:put" => {
                        let record_id = params_clone
                            .get("recordId")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("");
                        if record_id.is_empty() {
                            return Err("Thiếu tham số recordId".into());
                        }
                        let payload = params_clone
                            .get("payload")
                            .cloned()
                            .unwrap_or(Value::Null);
                        let ts_ms = chrono_now_ms();
                        let seq = MINIAPP_SEQ.fetch_add(1, Ordering::Relaxed);
                        let event_id = format!("ev_{ts_ms}_{seq}");
                        let ev = GroupDbEvent {
                            event_id: event_id.clone(),
                            group_id: gid.clone(),
                            app_id: app_id.clone(),
                            collection: col.clone(),
                            record_id: record_id.to_string(),
                            op: GroupDbOperation::Put,
                            actor_uid: my_uid.clone(),
                            actor_name: my_name.clone(),
                            ts_ms,
                            payload: Some(payload.clone()),
                        };
                        drv.append_event(&ev).map_err(|e| e.to_string())?;
                        let rec = GroupDbRecord {
                            collection: col,
                            record_id: record_id.to_string(),
                            payload,
                            updated_by_uid: my_uid,
                            updated_by_name: my_name,
                            updated_at_ms: ts_ms,
                            last_event_id: event_id,
                        };
                        serde_json::to_value(rec).map_err(|e| e.to_string())
                    }
                    "groupDb.delete" | "groupDb:delete" => {
                        let record_id = params_clone
                            .get("recordId")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("");
                        if record_id.is_empty() {
                            return Err("Thiếu tham số recordId".into());
                        }
                        let ts_ms = chrono_now_ms();
                        let seq = MINIAPP_SEQ.fetch_add(1, Ordering::Relaxed);
                        let ev = GroupDbEvent {
                            event_id: format!("ev_{ts_ms}_{seq}"),
                            group_id: gid,
                            app_id,
                            collection: col,
                            record_id: record_id.to_string(),
                            op: GroupDbOperation::Delete,
                            actor_uid: my_uid,
                            actor_name: my_name,
                            ts_ms,
                            payload: None,
                        };
                        drv.append_event(&ev).map_err(|e| e.to_string())?;
                        Ok(Value::Bool(true))
                    }
                    "groupDb.get" | "groupDb:get" => {
                        let record_id = params_clone
                            .get("recordId")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("");
                        let rec = drv
                            .get_record(&gid, &app_id, &col, record_id)
                            .map_err(|e| e.to_string())?;
                        serde_json::to_value(rec).map_err(|e| e.to_string())
                    }
                    "groupDb.list" | "groupDb:list" => {
                        let filter: Option<GroupDbFilter> = params_clone
                            .get("filter")
                            .filter(|v| !v.is_null())
                            .and_then(|v| serde_json::from_value(v.clone()).ok());
                        let list = drv
                            .list_records(&gid, &app_id, &col, filter.as_ref())
                            .map_err(|e| e.to_string())?;
                        serde_json::to_value(list).map_err(|e| e.to_string())
                    }
                    _ => Err(format!("Unsupported groupDb method: {method_owned}")),
                }
            })
            .await
            .map_err(|e| e.to_string())?;

            match res {
                Ok(v) => Ok(MiniAppRpcResponseDto::ok(v)),
                Err(e) => Ok(MiniAppRpcResponseDto::err("GROUP_DB_ERROR", e)),
            }
        }

        MINIAPP_DRIVER_ZALO_NATIVE => {
            match method {
                "groupDb.get" | "groupDb:get" | "groupDb.list" | "groupDb:list" => {
                    let messages: Vec<MessageDto> = {
                        let store = state.store.lock().await;
                        store
                            .load_messages(&gid, None, ZALO_NATIVE_SCAN_LIMIT)
                            .unwrap_or_default()
                    };
                    let all_events = state
                        .miniapps
                        .collect_zalo_native_events(&gid, &session.app_id, &messages);
                    let reduced = reduce_group_db_events(&all_events);

                    if method == "groupDb.get" || method == "groupDb:get" {
                        let record_id = params
                            .get("recordId")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("");
                        let rec = reduced
                            .get(&(collection.to_string(), record_id.to_string()))
                            .cloned();
                        Ok(MiniAppRpcResponseDto::ok(
                            serde_json::to_value(rec).unwrap_or(Value::Null),
                        ))
                    } else {
                        let filter: Option<GroupDbFilter> = params
                            .get("filter")
                            .filter(|v| !v.is_null())
                            .and_then(|v| serde_json::from_value(v.clone()).ok());
                        let mut records: Vec<GroupDbRecord> = reduced
                            .into_values()
                            .filter(|rec| rec.collection == collection)
                            .filter(|rec| {
                                if let Some(ref f) = filter {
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
                        Ok(MiniAppRpcResponseDto::ok(
                            serde_json::to_value(records).unwrap_or_else(|_| json!([])),
                        ))
                    }
                }

                "groupDb.put" | "groupDb:put" | "groupDb.delete" | "groupDb:delete" => {
                    let record_id = params
                        .get("recordId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if record_id.is_empty() {
                        return Ok(MiniAppRpcResponseDto::err(
                            "INVALID_PARAMS",
                            "Thiếu tham số recordId.",
                        ));
                    }
                    let is_put = method == "groupDb.put" || method == "groupDb:put";
                    let payload = if is_put {
                        Some(params.get("payload").cloned().unwrap_or(Value::Null))
                    } else {
                        None
                    };
                    let sess_snapshot = {
                        let sess = state.session.lock().await;
                        sess.clone_shallow()
                    };
                    if !sess_snapshot.is_authenticated() {
                        return Ok(MiniAppRpcResponseDto::err(
                            "NOT_AUTHENTICATED",
                            "Cần đăng nhập Zalo để ghi dữ liệu nhóm qua Zalo-Native (hoặc chuyển sang Thư mục dùng chung).",
                        ));
                    }
                    let my_uid = sess_snapshot.profile.uid.clone();
                    let my_name = sess_snapshot.profile.display_name.clone();
                    let ts_ms = chrono_now_ms();
                    let seq = MINIAPP_SEQ.fetch_add(1, Ordering::Relaxed);
                    let event_id = format!("ev_{ts_ms}_{seq}");
                    let ev = GroupDbEvent {
                        event_id: event_id.clone(),
                        group_id: gid.clone(),
                        app_id: session.app_id.clone(),
                        collection: collection.to_string(),
                        record_id: record_id.to_string(),
                        op: if is_put {
                            GroupDbOperation::Put
                        } else {
                            GroupDbOperation::Delete
                        },
                        actor_uid: my_uid.clone(),
                        actor_name: my_name.clone(),
                        ts_ms,
                        payload: payload.clone(),
                    };

                    let custom_summary = params
                        .get("summary")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| sanitize_zalo_event_summary(s, 280))
                        .filter(|s| !s.is_empty())
                        .or_else(|| {
                            build_auto_zalo_event_summary(
                                &session.manifest.name,
                                &my_name,
                                ev.op,
                                payload.as_ref(),
                            )
                        });

                    let encoded = match encode_zalo_event_message(
                        &ev,
                        Some(&session.manifest.name),
                        custom_summary.as_deref(),
                    ) {
                        Ok(m) => m,
                        Err(e) => {
                            return Ok(MiniAppRpcResponseDto::err("GROUP_DB_ERROR", e.to_string()));
                        }
                    };

                    match messaging::send_text(&sess_snapshot, &gid, ThreadKind::Group, &encoded)
                        .await
                    {
                        Ok(sent_msg) => {
                            let fallback_mid = sent_msg.msg_id.clone();
                            let fallback_cli = sent_msg.cli_msg_id.clone();
                            let (cached_mid, cached_cli) =
                                match persist_and_emit_sent_message(app, state, sent_msg).await {
                                    Ok(saved) => (saved.msg_id, saved.cli_msg_id),
                                    Err(_) => (fallback_mid, fallback_cli),
                                };
                            state.miniapps.cache_zalo_native_event(
                                &gid,
                                &my_uid,
                                &my_name,
                                &encoded,
                                ts_ms,
                                Some(cached_mid),
                                cached_cli,
                            );
                            if is_put {
                                let rec = GroupDbRecord {
                                    collection: collection.to_string(),
                                    record_id: record_id.to_string(),
                                    payload: payload.unwrap_or(Value::Null),
                                    updated_by_uid: my_uid,
                                    updated_by_name: my_name,
                                    updated_at_ms: ts_ms,
                                    last_event_id: event_id,
                                };
                                Ok(MiniAppRpcResponseDto::ok(
                                    serde_json::to_value(rec).unwrap_or(Value::Null),
                                ))
                            } else {
                                Ok(MiniAppRpcResponseDto::ok(Value::Bool(true)))
                            }
                        }
                        Err(err) => {
                            if let Some(code) = expired_code(&err) {
                                clear_expired_session(
                                    app,
                                    &state.session,
                                    Some(&state.ws_task),
                                    &state.paths,
                                    format!("Phiên Zalo đã hết hạn (mã {code})."),
                                    true,
                                )
                                .await;
                            }
                            Ok(MiniAppRpcResponseDto::err(
                                "ZALO_SEND_ERROR",
                                format!("Không gửi được sự kiện Mini App lên nhóm Zalo: {err}"),
                            ))
                        }
                    }
                }

                _ => Ok(MiniAppRpcResponseDto::err(
                    "UNSUPPORTED_METHOD",
                    format!("Phương thức groupDb không hỗ trợ: {method}"),
                )),
            }
        }

        MINIAPP_DRIVER_HUB => {
            if driver_cfg.hub_url.trim().is_empty() {
                return Ok(MiniAppRpcResponseDto::err(
                    "HUB_NOT_CONFIGURED",
                    "Chưa cấu hình URL máy chủ Teza Hub cho nhóm này.",
                ));
            }
            let relay = state.relay_cfg.lock().await.clone();
            state
                .miniapps
                .ensure_hub_realtime(app, &gid, &driver_cfg.hub_url, relay.clone());
            let hub_client =
                match HubClient::from_data_dir(&state.paths.root, &driver_cfg.hub_url, relay) {
                    Ok(c) => c,
                    Err(err) => {
                        return Ok(MiniAppRpcResponseDto::err("HUB_CONFIG_ERROR", err.to_string()));
                    }
                };
            match method {
                "groupDb.put" | "groupDb:put" => {
                    let record_id = params
                        .get("recordId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if record_id.is_empty() {
                        return Ok(MiniAppRpcResponseDto::err(
                            "INVALID_PARAMS",
                            "Thiếu tham số recordId.",
                        ));
                    }
                    let payload = params.get("payload").cloned().unwrap_or(Value::Null);
                    match hub_client
                        .group_db_put(&gid, &session.app_id, collection, record_id, &payload)
                        .await
                    {
                        Ok(rec) => Ok(MiniAppRpcResponseDto::ok(
                            serde_json::to_value(rec).unwrap_or(Value::Null),
                        )),
                        Err(err) => Ok(MiniAppRpcResponseDto::err("HUB_DB_ERROR", err.to_string())),
                    }
                }
                "groupDb.get" | "groupDb:get" => {
                    let record_id = params
                        .get("recordId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if record_id.is_empty() {
                        return Ok(MiniAppRpcResponseDto::err(
                            "INVALID_PARAMS",
                            "Thiếu tham số recordId.",
                        ));
                    }
                    match hub_client
                        .group_db_get(&gid, &session.app_id, collection, record_id)
                        .await
                    {
                        Ok(rec) => Ok(MiniAppRpcResponseDto::ok(
                            serde_json::to_value(rec).unwrap_or(Value::Null),
                        )),
                        Err(err) => Ok(MiniAppRpcResponseDto::err("HUB_DB_ERROR", err.to_string())),
                    }
                }
                "groupDb.list" | "groupDb:list" => {
                    let filter: GroupDbFilter = params
                        .get("filter")
                        .filter(|v| !v.is_null())
                        .and_then(|v| serde_json::from_value(v.clone()).ok())
                        .unwrap_or_default();
                    match hub_client
                        .group_db_list(&gid, &session.app_id, collection, &filter)
                        .await
                    {
                        Ok(list) => Ok(MiniAppRpcResponseDto::ok(
                            serde_json::to_value(list).unwrap_or_else(|_| json!([])),
                        )),
                        Err(err) => Ok(MiniAppRpcResponseDto::err("HUB_DB_ERROR", err.to_string())),
                    }
                }
                "groupDb.delete" | "groupDb:delete" => {
                    let record_id = params
                        .get("recordId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if record_id.is_empty() {
                        return Ok(MiniAppRpcResponseDto::err(
                            "INVALID_PARAMS",
                            "Thiếu tham số recordId.",
                        ));
                    }
                    match hub_client
                        .group_db_delete(&gid, &session.app_id, collection, record_id)
                        .await
                    {
                        Ok(deleted) => Ok(MiniAppRpcResponseDto::ok(Value::Bool(deleted))),
                        Err(err) => Ok(MiniAppRpcResponseDto::err("HUB_DB_ERROR", err.to_string())),
                    }
                }
                _ => Ok(MiniAppRpcResponseDto::err(
                    "UNSUPPORTED_METHOD",
                    format!("Phương thức groupDb không hỗ trợ: {method}"),
                )),
            }
        }

        other => Ok(MiniAppRpcResponseDto::err(
            "DRIVER_UNSUPPORTED",
            format!("Storage Driver không được hỗ trợ: {other}"),
        )),
    }
}

fn handle_sandbox_group_db(
    mgr: &MiniAppManager,
    session_id: &str,
    method: &str,
    collection: &str,
    params: &Value,
) -> MiniAppRpcResponseDto {
    match method {
        "groupDb.put" | "groupDb:put" => {
            let record_id = params
                .get("recordId")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if record_id.is_empty() {
                return MiniAppRpcResponseDto::err("INVALID_PARAMS", "Thiếu tham số recordId.");
            }
            let payload = params.get("payload").cloned().unwrap_or(Value::Null);
            let now = chrono_now_ms();
            let seq = MINIAPP_SEQ.fetch_add(1, Ordering::Relaxed);
            let rec = GroupDbRecord {
                collection: collection.to_string(),
                record_id: record_id.to_string(),
                payload,
                updated_by_uid: "sandbox_admin".to_string(),
                updated_by_name: "Quản trị viên (Sandbox)".to_string(),
                updated_at_ms: now,
                last_event_id: format!("sandbox_ev_{now}_{seq}"),
            };
            let rec_clone = rec.clone();
            mgr.with_session_mut(session_id, |s| {
                s.sandbox_group_db
                    .insert((collection.to_string(), record_id.to_string()), rec_clone);
            });
            MiniAppRpcResponseDto::ok(serde_json::to_value(rec).unwrap_or(Value::Null))
        }
        "groupDb.get" | "groupDb:get" => {
            let record_id = params
                .get("recordId")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let rec = mgr
                .with_session_mut(session_id, |s| {
                    s.sandbox_group_db
                        .get(&(collection.to_string(), record_id.to_string()))
                        .cloned()
                })
                .flatten();
            MiniAppRpcResponseDto::ok(serde_json::to_value(rec).unwrap_or(Value::Null))
        }
        "groupDb.list" | "groupDb:list" => {
            let filter: Option<GroupDbFilter> = params
                .get("filter")
                .filter(|v| !v.is_null())
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            let list = mgr
                .with_session_mut(session_id, |s| {
                    let mut out: Vec<GroupDbRecord> = s
                        .sandbox_group_db
                        .values()
                        .filter(|rec| rec.collection == collection)
                        .filter(|rec| {
                            if let Some(ref f) = filter {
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
                        .cloned()
                        .collect();
                    out.sort_by(|a, b| {
                        b.updated_at_ms
                            .cmp(&a.updated_at_ms)
                            .then_with(|| a.record_id.cmp(&b.record_id))
                    });
                    out
                })
                .unwrap_or_default();
            MiniAppRpcResponseDto::ok(serde_json::to_value(list).unwrap_or_else(|_| json!([])))
        }
        "groupDb.delete" | "groupDb:delete" => {
            let record_id = params
                .get("recordId")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let deleted = mgr
                .with_session_mut(session_id, |s| {
                    s.sandbox_group_db
                        .remove(&(collection.to_string(), record_id.to_string()))
                        .is_some()
                })
                .unwrap_or(false);
            MiniAppRpcResponseDto::ok(Value::Bool(deleted))
        }
        _ => MiniAppRpcResponseDto::err(
            "UNSUPPORTED_METHOD",
            format!("Phương thức groupDb không hỗ trợ: {method}"),
        ),
    }
}

async fn post_and_pin_zalo_approval(
    app: &AppHandle,
    state: &State<'_, AppState>,
    group_id: &str,
    app_id: &str,
    version: &str,
    sha256: &str,
    app_display_name: Option<&str>,
) -> Result<(), String> {
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if !sess_snapshot.is_authenticated() {
        return Ok(());
    }
    let msg_text = encode_zalo_approval_message(app_id, version, sha256, app_display_name)
        .map_err(|e| e.to_string())?;
    let sent = messaging::send_text(&sess_snapshot, group_id, ThreadKind::Group, &msg_text)
        .await
        .map_err(|e| e.to_string())?;
    let _saved = persist_and_emit_sent_message(app, state, sent).await?;
    // Do NOT auto-pin `[TezaApp-Approve|...]` onto Zalo's 3-slot native group pin bar:
    // Teza already hydrates approval records directly from group message history, so we
    // leave all native Zalo pin slots untouched for users' pinned messages.
    Ok(())
}

#[allow(dead_code)]
pub(crate) fn verify_zalo_approval_tag_from_message(
    message_text: &str,
    group_id: &str,
    sender_uid: &str,
    admins: &GroupAdminRoleSet,
    msg_ts_ms: i64,
) -> Result<Option<crate::miniapps::drivers::GroupApprovalRecord>, String> {
    parse_and_verify_zalo_approval_message(message_text, group_id, sender_uid, admins, msg_ts_ms)
        .map_err(|e| e.to_string())
}

fn validate_shared_folder_path(raw: &str) -> Result<(), String> {
    let clean = raw.trim();
    if clean.is_empty() {
        return Err("Vui lòng chọn đường dẫn Thư mục dùng chung (NAS / LAN / Drive).".into());
    }
    if clean.contains("..") || clean.bytes().any(|b| b < 0x20 || b == 0x7F) {
        return Err("Đường dẫn Thư mục dùng chung chứa ký tự không hợp lệ.".into());
    }
    let path = Path::new(clean);
    if !path.is_absolute() {
        return Err("Đường dẫn Thư mục dùng chung phải là đường dẫn tuyệt đối.".into());
    }
    Ok(())
}

/// Executes an allowlist- and SSRF-validated outbound HTTP request for `Teza.net.fetch`,
/// automatically routing through `RelayConfig` when active and pinning DNS-validated IPs
/// when connecting directly.
pub(crate) async fn execute_net_fetch(
    manifest: &MiniAppManifest,
    req: &NetFetchRequest,
    relay_cfg: &RelayConfig,
) -> Result<Value, String> {
    let validated = validate_net_fetch_request(manifest, req, NetProxyPolicyOptions::default())
        .map_err(|e| e.to_string())?;

    let mut current_url = validated.url.clone();
    let mut current_parsed = validated.parsed_url.clone();
    let mut current_method = validated.method.clone();
    let mut current_body = validated.body.clone();
    let mut current_headers = validated.headers.clone();

    for hop in 0..=MAX_NET_FETCH_REDIRECTS {
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_millis(validated.timeout_ms))
            .user_agent("Teza-MiniApp-Proxy/1.0");

        if relay_cfg.enabled {
            builder = relay_cfg
                .apply_to_client_builder(builder)
                .map_err(|e| format!("Lỗi áp dụng cấu hình Relay cho Teza.net.fetch: {e}"))?;
        } else {
            // Direct mode: resolve DNS explicitly, validate EVERY IP against SSRF rules,
            // and pin the validated SocketAddr so DNS rebinding is impossible.
            let effective_port = current_parsed.port.unwrap_or_else(|| {
                if current_parsed.scheme.eq_ignore_ascii_case("https") {
                    443
                } else {
                    80
                }
            });
            let addrs: Vec<SocketAddr> =
                tokio::net::lookup_host((current_parsed.host.as_str(), effective_port))
                    .await
                    .map_err(|e| {
                        format!(
                            "Không phân giải được tên miền '{}': {e}",
                            current_parsed.host
                        )
                    })?
                    .collect();
            if addrs.is_empty() {
                return Err(format!(
                    "Tên miền '{}' không trả về địa chỉ IP hợp lệ.",
                    current_parsed.host
                ));
            }
            for addr in &addrs {
                validate_resolved_ip_for_net_fetch(addr.ip(), false).map_err(|e| e.to_string())?;
            }
            builder = builder.resolve_to_addrs(&current_parsed.host, &addrs);
        }

        let client = builder
            .build()
            .map_err(|e| format!("Không khởi tạo được HTTP client: {e}"))?;
        let req_method = reqwest::Method::from_bytes(current_method.as_bytes())
            .map_err(|e| format!("Phương thức HTTP không hợp lệ: {e}"))?;

        let mut req_builder = client.request(req_method, &current_url);
        for (k, v) in &current_headers {
            req_builder = req_builder.header(k.as_str(), v.as_str());
        }
        if let Some(ref b) = current_body {
            req_builder = req_builder.body(b.clone());
        }

        let mut resp = req_builder
            .send()
            .await
            .map_err(|e| format!("Yêu cầu mạng thất bại: {e}"))?;

        let status = resp.status();
        if matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
            if let Some(loc_hdr) = resp.headers().get(reqwest::header::LOCATION) {
                if hop >= MAX_NET_FETCH_REDIRECTS {
                    return Err("Vượt quá số lần chuyển hướng (redirect) cho phép.".into());
                }
                let loc_str = loc_hdr
                    .to_str()
                    .map_err(|_| "Header Location chuyển hướng không hợp lệ".to_string())?;
                let base_url = reqwest::Url::parse(&current_url)
                    .map_err(|e| format!("URL gốc không hợp lệ: {e}"))?;
                let next_url = base_url
                    .join(loc_str)
                    .map_err(|e| format!("URL chuyển hướng không hợp lệ: {e}"))?;
                let next_url_str = next_url.to_string();
                let next_parsed = validate_url_against_manifest(manifest, &next_url_str, false)
                    .map_err(|e| format!("Chặn redirect ngoài allowlist/SSRF: {e}"))?;

                // Strip Authorization on cross-origin redirect
                if next_parsed.scheme != current_parsed.scheme
                    || next_parsed.host != current_parsed.host
                    || next_parsed.port != current_parsed.port
                {
                    current_headers.retain(|(k, _)| !k.eq_ignore_ascii_case("authorization"));
                }
                if status.as_u16() == 303
                    || ((status.as_u16() == 301 || status.as_u16() == 302)
                        && current_method == "POST")
                {
                    current_method = "GET".to_string();
                    current_body = None;
                }
                current_url = next_url_str;
                current_parsed = next_parsed;
                continue;
            }
        }

        let mut resp_headers = BTreeMap::new();
        for (name, value) in resp.headers() {
            let lower = name.as_str().to_ascii_lowercase();
            if lower == "set-cookie" {
                continue;
            }
            if let Ok(v) = value.to_str() {
                resp_headers.insert(lower, v.to_string());
            }
        }

        let mut body_bytes = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("Lỗi đọc dữ liệu phản hồi HTTP: {e}"))?
        {
            if body_bytes.len().saturating_add(chunk.len()) > NET_PROXY_MAX_RESPONSE_BODY_BYTES {
                return Err(format!(
                    "Phản hồi HTTP vượt quá giới hạn dung lượng {} MiB.",
                    NET_PROXY_MAX_RESPONSE_BODY_BYTES / (1024 * 1024)
                ));
            }
            body_bytes.extend_from_slice(&chunk);
        }

        let status_code = status.as_u16();
        return Ok(json!({
            "status": status_code,
            "ok": (200..300).contains(&status_code),
            "headers": resp_headers,
            "body": String::from_utf8_lossy(&body_bytes),
        }));
    }

    Err("Vượt quá số lần chuyển hướng tối đa.".into())
}

// ============================================================================
// UTF-8 BOM CSV Sanitization & Generation (Formula-Injection Hardened)
// ============================================================================

pub(crate) fn sanitize_png_filename(raw: &str) -> String {
    let base = raw
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                c
            }
        })
        .collect::<String>();
    let cleaned = base.trim_start_matches('.').trim();
    if cleaned.is_empty() {
        "teza-export.png".to_string()
    } else if cleaned.to_ascii_lowercase().ends_with(".png") {
        cleaned.to_string()
    } else {
        format!("{cleaned}.png")
    }
}

#[derive(Debug)]
pub(crate) struct ValidatedMiniAppPng {
    pub png_bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// Strictly validates and decodes a Mini App supplied PNG (`data:image/png;base64,...` or raw base64),
/// enforcing byte limits, PNG magic header, safe dimensions, and expanding any color mode to 8-bit RGBA.
pub(crate) fn decode_validated_miniapp_png(raw_input: &str) -> Result<ValidatedMiniAppPng, String> {
    let trimmed = raw_input.trim();
    if trimmed.is_empty() {
        return Err("Dữ liệu ảnh PNG không được để trống.".into());
    }
    let b64 = if let Some(rest) = trimmed.strip_prefix("data:") {
        let lower_prefix = rest
            .split_once(',')
            .map(|(meta, _)| meta.to_ascii_lowercase());
        match (lower_prefix.as_deref(), rest.split_once(',')) {
            (Some("image/png;base64"), Some((_, payload))) => payload.trim(),
            _ => {
                return Err(
                    "Chỉ hỗ trợ dữ liệu ảnh định dạng PNG (data:image/png;base64,...).".into(),
                );
            }
        }
    } else {
        trimmed
    };

    let max_b64_len = MAX_IMAGE_EXPORT_BYTES.div_ceil(3).saturating_mul(4);
    if b64.is_empty() || b64.len() > max_b64_len {
        return Err("Ảnh PNG vượt quá giới hạn dung lượng 8 MiB.".into());
    }

    let png_bytes = B64_STANDARD
        .decode(b64)
        .map_err(|e| format!("Dữ liệu ảnh base64 không hợp lệ: {e}"))?;
    if png_bytes.len() > MAX_IMAGE_EXPORT_BYTES {
        return Err("Ảnh PNG vượt quá giới hạn dung lượng 8 MiB.".into());
    }
    if png_bytes.len() < 8 || !png_bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Dữ liệu không phải tệp ảnh PNG hợp lệ.".into());
    }

    let mut decoder = png::Decoder::new_with_limits(
        std::io::Cursor::new(&png_bytes),
        png::Limits {
            bytes: MAX_IMAGE_DECODED_RGBA_BYTES,
        },
    );
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|e| format!("Không đọc được tiêu đề ảnh PNG: {e}"))?;
    let out_len = reader
        .output_buffer_size()
        .ok_or_else(|| "Kích thước bộ đệm ảnh PNG vượt giới hạn.".to_string())?;
    if out_len == 0 || out_len > MAX_IMAGE_DECODED_RGBA_BYTES {
        return Err("Ảnh PNG sau giải mã vượt quá giới hạn bộ nhớ cho phép.".into());
    }

    let mut buf = vec![0u8; out_len];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|e| format!("Không giải mã được khung ảnh PNG: {e}"))?;
    let width = info.width;
    let height = info.height;
    if width == 0 || height == 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION {
        return Err("Kích thước ảnh PNG vượt giới hạn cho phép (tối đa 8192×8192 px).".into());
    }
    let pixel_count = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| "Kích thước ảnh PNG tràn số.".to_string())?;
    let rgba_len = pixel_count
        .checked_mul(4)
        .filter(|&n| n <= MAX_IMAGE_DECODED_RGBA_BYTES)
        .ok_or_else(|| "Ảnh PNG sau giải mã vượt quá giới hạn 64 MiB.".to_string())?;

    let frame = buf
        .get(..info.buffer_size())
        .ok_or_else(|| "Dữ liệu khung ảnh PNG bị thiếu.".to_string())?;
    let rgba = match info.color_type {
        png::ColorType::Rgba => {
            if frame.len() < rgba_len {
                return Err("Dữ liệu pixel RGBA của ảnh PNG không đầy đủ.".into());
            }
            frame[..rgba_len].to_vec()
        }
        png::ColorType::Rgb => {
            let expected = pixel_count
                .checked_mul(3)
                .ok_or_else(|| "Kích thước ảnh RGB tràn số.".to_string())?;
            if frame.len() < expected {
                return Err("Dữ liệu pixel RGB của ảnh PNG không đầy đủ.".into());
            }
            let mut out = Vec::with_capacity(rgba_len);
            for px in frame[..expected].as_chunks::<3>().0 {
                out.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
            out
        }
        png::ColorType::Grayscale => {
            if frame.len() < pixel_count {
                return Err("Dữ liệu pixel Grayscale của ảnh PNG không đầy đủ.".into());
            }
            let mut out = Vec::with_capacity(rgba_len);
            for &g in &frame[..pixel_count] {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let expected = pixel_count
                .checked_mul(2)
                .ok_or_else(|| "Kích thước ảnh GrayscaleAlpha tràn số.".to_string())?;
            if frame.len() < expected {
                return Err("Dữ liệu pixel GrayscaleAlpha của ảnh PNG không đầy đủ.".into());
            }
            let mut out = Vec::with_capacity(rgba_len);
            for px in frame[..expected].as_chunks::<2>().0 {
                out.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
            }
            out
        }
        _ => return Err("Định dạng màu của ảnh PNG không được hỗ trợ.".into()),
    };

    Ok(ValidatedMiniAppPng {
        png_bytes,
        width,
        height,
        rgba,
    })
}

pub(crate) fn sanitize_csv_filename(raw: &str) -> String {
    let base = raw
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                c
            }
        })
        .collect::<String>();
    let cleaned = base.trim_start_matches('.').trim();
    if cleaned.is_empty() {
        "teza-export.csv".to_string()
    } else if cleaned.to_ascii_lowercase().ends_with(".csv") {
        cleaned.to_string()
    } else {
        format!("{cleaned}.csv")
    }
}

pub(crate) fn escape_csv_cell(val: &Value) -> String {
    let mut s = match val {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        other => serde_json::to_string(other).unwrap_or_default(),
    };
    if let Some(first) = s.chars().next() {
        let dangerous = matches!(first, '=' | '+' | '@' | '\t' | '\r')
            || (first == '-' && s.parse::<f64>().is_err());
        if dangerous {
            s.insert(0, '\'');
        }
    }
    if s.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s
    }
}

fn build_csv_from_rpc_params(params: &Value) -> Result<String, String> {
    let headers = params.get("headers").and_then(Value::as_array);
    let rows = params.get("rows").and_then(Value::as_array);
    if headers.is_none() && rows.is_none() {
        return Err("Thiếu dữ liệu headers/rows hợp lệ để xuất CSV.".into());
    }
    let mut lines = Vec::new();
    if let Some(hdrs) = headers {
        if !hdrs.is_empty() {
            let line = hdrs
                .iter()
                .map(escape_csv_cell)
                .collect::<Vec<_>>()
                .join(",");
            lines.push(line);
        }
    }
    if let Some(row_list) = rows {
        for row in row_list {
            let cells = match row.as_array() {
                Some(arr) => arr.iter().map(escape_csv_cell).collect::<Vec<_>>(),
                None => vec![escape_csv_cell(row)],
            };
            lines.push(cells.join(","));
        }
    }
    let mut out = String::from("\u{FEFF}");
    out.push_str(&lines.join("\r\n"));
    if !lines.is_empty() {
        out.push_str("\r\n");
    }
    Ok(out)
}

fn ensure_group_binding_submission_allowed(
    store: &MessageStore,
    group_id: &str,
    app_id: &str,
    version: &str,
    new_sha256: &str,
    is_admin: bool,
) -> Result<(), String> {
    if let Some(existing) = store
        .get_miniapp_group_binding(group_id, app_id, version)
        .map_err(|e| e.to_string())?
    {
        if existing.status == MINIAPP_BINDING_APPROVED {
            if !verify_sha256_hex(&existing.sha256, new_sha256) {
                return Err(format!(
                    "Không thể ghi đè gói Mini App nhóm đã duyệt '{app_id}@{version}' bằng mã SHA-256 khác; vui lòng tăng version hoặc gỡ bản cũ trước."
                ));
            }
            if !is_admin {
                return Err(format!(
                    "Phiên bản '{app_id}@{version}' đã được Trưởng/Phó nhóm duyệt; thành viên không thể thay thế bản đã duyệt."
                ));
            }
        }
    }
    Ok(())
}

fn ensure_group_binding_reject_allowed(
    existing: &MiniAppGroupBindingRecord,
) -> Result<(), String> {
    if existing.status == MINIAPP_BINDING_APPROVED {
        return Err(format!(
            "Không thể từ chối bản Mini App đã duyệt '{}@{}'; vui lòng dùng thao tác Gỡ (miniapp_group_remove).",
            existing.app_id, existing.version
        ));
    }
    Ok(())
}

// ============================================================================
// Phase 3 (Teza Store), Phase 4 (Hub Setup/Challenge) & Phase 5 (Template API)
// ============================================================================

/// Collects currently installed personal/built-in manifests keyed by `app_id`
/// for Store update & permission-escalation checks.
fn collect_installed_manifests(store: &MessageStore) -> HashMap<String, MiniAppManifest> {
    let mut map = HashMap::new();
    for seed in cached_builtin_seeds() {
        map.insert(seed.app_id.clone(), seed.manifest.clone());
    }
    if let Ok(rows) = store.list_miniapp_installs() {
        for row in rows {
            if let Ok(m) = MiniAppManifest::parse_and_validate(&row.manifest_json) {
                map.insert(row.app_id, m);
            }
        }
    }
    map
}

/// Validates a map of No-Code / Template source files with `validate_draft_file_map`
/// and packs them into a deterministic, verified `.teza-app` archive.
pub(crate) fn validate_and_pack_template_files(
    files: &HashMap<String, String>,
) -> Result<(PackedMiniApp, Vec<u8>), String> {
    if files.is_empty() {
        return Err("Danh sách tệp Mini App không được để trống.".into());
    }
    if files.len() > crate::miniapps::package::MAX_PACKAGE_FILES {
        return Err(format!(
            "Số lượng tệp vượt quá giới hạn tối đa {}.",
            crate::miniapps::package::MAX_PACKAGE_FILES
        ));
    }

    let mut byte_map: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut total_bytes: usize = 0;
    for (raw_path, content) in files {
        let norm = validate_relative_asset_path(raw_path).map_err(|e| e.to_string())?;
        if byte_map.contains_key(&norm) {
            return Err(format!("Đường dẫn tệp bị trùng lặp sau khi chuẩn hóa: '{norm}'"));
        }
        total_bytes = total_bytes.saturating_add(content.len());
        if total_bytes > MAX_PACKAGE_ARCHIVE_BYTES as usize {
            return Err("Tổng dung lượng tệp Mini App vượt quá giới hạn tối đa 10 MB.".into());
        }
        byte_map.insert(norm, content.as_bytes().to_vec());
    }

    let report = validate_draft_file_map("template-builder", &byte_map);
    if !report.valid || !report.errors.is_empty() {
        let errs = report
            .errors
            .iter()
            .take(5)
            .map(|e| format!("[{}] {}: {}", e.code, e.file, e.message))
            .collect::<Vec<_>>()
            .join("; ");
        return Err(format!("Mã nguồn Mini App không đạt kiểm định bảo mật: {errs}"));
    }

    let raw_manifest_bytes = byte_map
        .get("manifest.json")
        .ok_or_else(|| "Thiếu tệp bắt buộc manifest.json.".to_string())?;
    let raw_manifest = std::str::from_utf8(raw_manifest_bytes)
        .map_err(|_| "manifest.json phải mã hóa UTF-8 hợp lệ.".to_string())?;
    let _manifest = MiniAppManifest::parse_and_validate(raw_manifest).map_err(|e| e.to_string())?;

    let archive_bytes = build_teza_app_zip_bytes(&byte_map).map_err(|e| e.to_string())?;
    let packed = parse_teza_app_zip_bytes(&archive_bytes).map_err(|e| e.to_string())?;
    Ok((packed, archive_bytes))
}

/// Shared install/group-submit routine used by `miniapp_store_install` and `miniapp_create_from_files`,
/// enforcing scope checks, P0-1 SHA-256 immutability, and full Hub/SharedFolder/ZaloNative routing.
async fn install_or_submit_verified_package(
    app: &AppHandle,
    state: &State<'_, AppState>,
    packed: PackedMiniApp,
    archive_bytes: Vec<u8>,
    install_source: &str,
    target_group_id: Option<String>,
) -> Result<MiniAppStoreInstallResultDto, String> {
    let clean_gid = target_group_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    if let Some(gid) = clean_gid {
        if !packed.manifest.scope.supports_group() {
            return Err(
                "Mini App cài vào nhóm phải khai báo scope là \"group\" hoặc \"both\" trong manifest.json."
                    .into(),
            );
        }
        let (_, my_uid, my_name, admins, _) = resolve_group_context(state, &gid).await;
        let is_admin = admins.is_admin(&my_uid);
        let actor_uid = if my_uid.is_empty() {
            "local_user".to_string()
        } else {
            my_uid.clone()
        };

        // P0-1: Check approved binding SHA-256 immutability BEFORE touching disk, NAS, or Hub!
        let driver = {
            let store = state.store.lock().await;
            ensure_group_binding_submission_allowed(
                &store,
                &gid,
                &packed.manifest.id,
                &packed.manifest.version,
                &packed.sha256,
                is_admin,
            )?;
            store
                .get_or_default_miniapp_group_driver(&gid)
                .map_err(|e| e.to_string())?
        };

        let now = chrono_now_ms();
        let mut effective_status = if is_admin {
            MINIAPP_BINDING_APPROVED.to_string()
        } else {
            MINIAPP_BINDING_PENDING.to_string()
        };
        let mut effective_approved_by = if is_admin {
            actor_uid.clone()
        } else {
            String::new()
        };

        if driver.driver_kind == MINIAPP_DRIVER_HUB && !driver.hub_url.trim().is_empty() {
            let relay = state.relay_cfg.lock().await.clone();
            let hub_client =
                HubClient::from_data_dir(&state.paths.root, &driver.hub_url, relay.clone())
                    .map_err(|e| e.to_string())?;
            let remote = hub_client
                .submit_group_app(&gid, &archive_bytes, &packed.sha256)
                .await
                .map_err(|e| e.to_string())?;
            effective_status = remote.status;
            effective_approved_by = remote.approved_by;
            state
                .miniapps
                .ensure_hub_realtime(app, &gid, &driver.hub_url, relay);
        }

        let pkg_path = state.miniapps.group_package_path(
            &gid,
            &packed.manifest.id,
            &packed.manifest.version,
        )?;
        let pkg_path_clone = pkg_path.clone();
        let archive_clone = archive_bytes.clone();
        tokio::task::spawn_blocking(move || write_bytes_atomic(&pkg_path_clone, &archive_clone))
            .await
            .map_err(|e| e.to_string())??;

        if driver.driver_kind == MINIAPP_DRIVER_SHARED_FOLDER
            && !driver.shared_folder_path.trim().is_empty()
        {
            let shared_path = driver.shared_folder_path.clone();
            let gid_c = gid.clone();
            let actor_c = actor_uid.clone();
            let admins_c = admins.clone();
            let app_id_c = packed.manifest.id.clone();
            let ver_c = packed.manifest.version.clone();
            let sha_c = packed.sha256.clone();
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let drv = SharedFolderDriver::new(&shared_path);
                drv.submit_pending_package(&gid_c, &archive_bytes, &actor_c, now)
                    .map_err(|e| e.to_string())?;
                if is_admin {
                    drv.approve_pending_package(
                        &gid_c, &app_id_c, &ver_c, &sha_c, &actor_c, &admins_c, now,
                    )
                    .map_err(|e| e.to_string())?;
                }
                Ok(())
            })
            .await
            .map_err(|e| e.to_string())??;
        }

        let manifest_json = serde_json::to_string(&packed.manifest)
            .map_err(|e| format!("Không tuần tự hóa được manifest.json: {e}"))?;
        let saved = {
            let store = state.store.lock().await;
            store
                .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
                    group_id: gid.clone(),
                    app_id: packed.manifest.id.clone(),
                    version: packed.manifest.version.clone(),
                    sha256: packed.sha256.clone(),
                    status: effective_status,
                    submitted_by: actor_uid,
                    approved_by: effective_approved_by,
                    reject_reason: String::new(),
                    manifest_json,
                    package_path: pkg_path.to_string_lossy().into_owned(),
                    created_at: now,
                    updated_at: now,
                })
                .map_err(|e| e.to_string())?
        };

        if is_admin && driver.driver_kind == MINIAPP_DRIVER_ZALO_NATIVE {
            let _ = post_and_pin_zalo_approval(
                app,
                state,
                &gid,
                &packed.manifest.id,
                &packed.manifest.version,
                &packed.sha256,
                Some(&packed.manifest.name),
            )
            .await;
        }

        let scope = packed.manifest.scope.as_str().to_string();
        let binding_dto = MiniAppGroupBindingDto {
            group_id: saved.group_id,
            app_id: saved.app_id.clone(),
            version: saved.version.clone(),
            sha256: saved.sha256.clone(),
            status: saved.status,
            submitted_by: saved.submitted_by,
            submitted_by_name: Some(if my_name.trim().is_empty() {
                "Bạn".to_string()
            } else {
                my_name
            }),
            approved_by: saved.approved_by,
            reject_reason: saved.reject_reason,
            manifest: packed.manifest,
            package_path: Some(saved.package_path),
            created_at: saved.created_at,
            updated_at: saved.updated_at,
        };

        return Ok(MiniAppStoreInstallResultDto {
            app_id: saved.app_id,
            version: saved.version,
            sha256: saved.sha256,
            scope,
            installed_personal: false,
            group_binding: Some(binding_dto),
        });
    }

    // Personal installation
    if !packed.manifest.scope.supports_personal() {
        return Err(
            "Mini App này chỉ hỗ trợ chạy trong nhóm (scope=\"group\"); hãy chọn một nhóm để cài đặt."
                .into(),
        );
    }

    let app_id = packed.manifest.id.clone();
    let version = packed.manifest.version.clone();
    let sha256 = packed.sha256.clone();
    let scope = packed.manifest.scope.as_str().to_string();
    let manifest_json = serde_json::to_string(&packed.manifest)
        .map_err(|e| format!("Không tuần tự hóa được manifest.json: {e}"))?;

    let pkg_path = state.miniapps.personal_package_path(&app_id)?;
    let install_dir = state.miniapps.installed_app_dir(&app_id)?;
    let sha_c = sha256.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        write_bytes_atomic(&pkg_path, &archive_bytes)?;
        unpack_teza_app_bytes_to_dir(&archive_bytes, &install_dir, Some(&sha_c))
            .map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    state.miniapps.close_sessions_for_app(&app_id);
    let now = chrono_now_ms();
    {
        let store = state.store.lock().await;
        store
            .upsert_miniapp_install(&MiniAppInstallRecord {
                app_id: app_id.clone(),
                version: version.clone(),
                sha256: sha256.clone(),
                scope: scope.clone(),
                source: install_source.to_string(),
                manifest_json,
                enabled: true,
                installed_at: now,
                updated_at: now,
            })
            .map_err(|e| e.to_string())?;
    }

    Ok(MiniAppStoreInstallResultDto {
        app_id,
        version,
        sha256,
        scope,
        installed_personal: true,
        group_binding: None,
    })
}

#[tauri::command]
pub(crate) async fn miniapp_store_list_sources(
    state: State<'_, AppState>,
) -> Result<Vec<MiniAppStoreSourceDto>, String> {
    let root = state.paths.root.clone();
    tokio::task::spawn_blocking(move || load_store_sources(&root))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn miniapp_store_save_sources(
    state: State<'_, AppState>,
    sources: Vec<MiniAppStoreSourceInput>,
) -> Result<Vec<MiniAppStoreSourceDto>, String> {
    let root = state.paths.root.clone();
    tokio::task::spawn_blocking(move || {
        save_store_sources(&root, sources, StoreFetchOptions::default()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn miniapp_store_fetch_catalog(
    state: State<'_, AppState>,
    source_id: Option<String>,
) -> Result<MiniAppStoreCatalogDto, String> {
    let root = state.paths.root.clone();
    let (sources, tokens_by_origin) = tokio::task::spawn_blocking(move || {
        (
            load_store_sources(&root),
            load_all_hub_tokens_by_origin(&root),
        )
    })
    .await
    .map_err(|e| e.to_string())?;

    let installed_manifests = {
        let store = state.store.lock().await;
        collect_installed_manifests(&store)
    };
    let relay = state.relay_cfg.lock().await.clone();

    Ok(fetch_store_catalog(
        &sources,
        source_id.as_deref(),
        &installed_manifests,
        &relay,
        &tokens_by_origin,
        StoreFetchOptions::default(),
    )
    .await)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn miniapp_store_install(
    app: AppHandle,
    state: State<'_, AppState>,
    source_id: String,
    app_id: String,
    version: String,
    target_group_id: Option<String>,
    approve_permission_escalation: Option<bool>,
) -> Result<MiniAppStoreInstallResultDto, String> {
    let clean_source_id = source_id.trim().to_string();
    let clean_app_id = app_id.trim().to_string();
    let clean_version = version.trim().to_string();
    if clean_source_id.is_empty() || clean_app_id.is_empty() || clean_version.is_empty() {
        return Err("Thiếu thông tin source_id, app_id hoặc version.".into());
    }
    validate_app_id(&clean_app_id).map_err(|e| e.to_string())?;

    let root = state.paths.root.clone();
    let (sources, tokens_by_origin) = tokio::task::spawn_blocking(move || {
        (
            load_store_sources(&root),
            load_all_hub_tokens_by_origin(&root),
        )
    })
    .await
    .map_err(|e| e.to_string())?;

    let source = sources
        .iter()
        .find(|s| s.id == clean_source_id && s.enabled)
        .cloned()
        .ok_or_else(|| format!("Không tìm thấy nguồn Store đang bật '{clean_source_id}'."))?;

    let clean_gid = target_group_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    // P1-1: Non-official Store sources may NEVER override bundled built-in Mini App IDs on personal installs.
    if clean_gid.is_none() {
        ensure_builtin_override_allowed(&clean_app_id, source.official)?;
    }

    let installed_manifests = {
        let store = state.store.lock().await;
        collect_installed_manifests(&store)
    };
    let relay = state.relay_cfg.lock().await.clone();

    let catalog = fetch_store_catalog(
        std::slice::from_ref(&source),
        Some(&source.id),
        &installed_manifests,
        &relay,
        &tokens_by_origin,
        StoreFetchOptions::default(),
    )
    .await;

    let item = catalog
        .items
        .into_iter()
        .find(|i| i.app_id == clean_app_id && i.version == clean_version)
        .ok_or_else(|| {
            format!(
                "Không tìm thấy Mini App '{}@{}' trên nguồn Store '{}'.",
                clean_app_id, clean_version, source.name
            )
        })?;

    // P0-1: Only pass a Hub Bearer token when the package download URL shares the exact origin of `source.url`.
    let bearer_token = match (
        crate::miniapps::manifest::parse_http_url(&source.url).ok(),
        crate::miniapps::manifest::parse_http_url(&item.download_url).ok(),
    ) {
        (Some(src_p), Some(dl_p))
            if src_p.scheme == dl_p.scheme
                && src_p.host == dl_p.host
                && src_p.effective_port() == dl_p.effective_port() =>
        {
            let key = format!("{}://{}:{}", src_p.scheme, src_p.host, src_p.effective_port());
            tokens_by_origin.get(&key).cloned()
        }
        _ => None,
    };

    let (packed, archive_bytes) = download_and_verify_store_package(
        &source,
        &item,
        &relay,
        bearer_token.as_deref(),
        StoreFetchOptions::default(),
    )
    .await
    .map_err(|e| e.to_string())?;

    if clean_gid.is_none() {
        ensure_builtin_override_allowed(&packed.manifest.id, source.official)?;
    }

    // Permission escalation check against existing personal install or existing approved group binding.
    let existing_manifest: Option<MiniAppManifest> = if let Some(ref gid) = clean_gid {
        let store = state.store.lock().await;
        store
            .list_miniapp_group_bindings(gid, Some(MINIAPP_BINDING_APPROVED))
            .ok()
            .and_then(|rows| {
                rows.into_iter()
                    .filter(|r| r.app_id == packed.manifest.id)
                    .max_by_key(|r| r.updated_at)
                    .and_then(|r| MiniAppManifest::parse_and_validate(&r.manifest_json).ok())
            })
    } else {
        installed_manifests.get(&packed.manifest.id).cloned()
    };

    ensure_store_permission_escalation_approved(
        existing_manifest.as_ref(),
        &packed.manifest,
        approve_permission_escalation,
    )?;

    let install_source = if item.is_builtin { "builtin" } else { "store" };
    install_or_submit_verified_package(
        &app,
        &state,
        packed,
        archive_bytes,
        install_source,
        clean_gid,
    )
    .await
}

fn ensure_store_permission_escalation_approved(
    existing_manifest: Option<&MiniAppManifest>,
    candidate_manifest: &MiniAppManifest,
    approve_permission_escalation: Option<bool>,
) -> Result<(), String> {
    let escalation = evaluate_permission_escalation(existing_manifest, candidate_manifest);
    if escalation.requires_permission_reapproval && approve_permission_escalation != Some(true) {
        let mut details = Vec::new();
        if !escalation.added_permissions.is_empty() {
            details.push(format!(
                "quyền nhạy cảm mới: {}",
                escalation.added_permissions.join(", ")
            ));
        }
        if !escalation.added_network_allowlist.is_empty() {
            details.push(format!(
                "tên miền mạng mới: {}",
                escalation.added_network_allowlist.join(", ")
            ));
        }
        return Err(format!(
            "PERMISSION_ESCALATION_REQUIRED: Phiên bản {}@{} yêu cầu xác nhận bổ sung ({}).",
            candidate_manifest.id,
            candidate_manifest.version,
            details.join("; ")
        ));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn miniapp_hub_save_token(
    state: State<'_, AppState>,
    hub_url: String,
    token: String,
) -> Result<MiniAppHubTokenStatusDto, String> {
    let root = state.paths.root.clone();
    let res = tokio::task::spawn_blocking(move || {
        save_hub_token(&root, &hub_url, &token).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    // Disconnect any active WS streams using the previous token (or cleared token) for this Hub URL.
    state.miniapps.disconnect_hub_url(&res.hub_url);
    Ok(res)
}

#[tauri::command]
pub(crate) async fn miniapp_hub_status(
    state: State<'_, AppState>,
    hub_url: String,
) -> Result<MiniAppHubStatusDto, String> {
    let root = state.paths.root.clone();
    let url_trimmed = hub_url.trim().to_string();
    let relay = state.relay_cfg.lock().await.clone();
    let has_tok = {
        let r = root.clone();
        let u = url_trimmed.clone();
        tokio::task::spawn_blocking(move || has_hub_token(&r, &u))
            .await
            .unwrap_or(false)
    };
    let client = match HubClient::from_data_dir(&root, &url_trimmed, relay) {
        Ok(c) => c,
        Err(err) => {
            return Ok(MiniAppHubStatusDto {
                hub_url: url_trimmed,
                has_token: has_tok,
                reachable: false,
                auth_mode: None,
                e2ee_required: None,
                error: Some(err.to_string()),
            });
        }
    };
    Ok(client.health_status().await)
}

#[tauri::command]
pub(crate) async fn miniapp_hub_start_challenge(
    state: State<'_, AppState>,
    hub_url: String,
    group_id: String,
) -> Result<MiniAppHubChallengeDto, String> {
    let gid = group_id.trim().to_string();
    if gid.is_empty() {
        return Err("group_id không được để trống.".into());
    }
    let (_, my_uid, _, admins, _) = resolve_group_context(&state, &gid).await;
    if !admins.is_admin(&my_uid) {
        return Err("Chỉ Trưởng nhóm hoặc Phó nhóm mới có thể tạo mã xác minh quyền Hub.".into());
    }
    let relay = state.relay_cfg.lock().await.clone();
    let client =
        HubClient::from_data_dir(&state.paths.root, &hub_url, relay).map_err(|e| e.to_string())?;
    client
        .start_challenge(&gid)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn miniapp_hub_verify_challenge(
    app: AppHandle,
    state: State<'_, AppState>,
    hub_url: String,
    group_id: String,
    challenge_code: String,
) -> Result<MiniAppHubVerifyResultDto, String> {
    let gid = group_id.trim().to_string();
    if gid.is_empty() {
        return Err("group_id không được để trống.".into());
    }
    let (_, my_uid, _, admins, _) = resolve_group_context(&state, &gid).await;
    if !admins.is_admin(&my_uid) {
        return Err("Chỉ Trưởng nhóm hoặc Phó nhóm mới có thể xác minh quyền Hub cho nhóm.".into());
    }
    let relay = state.relay_cfg.lock().await.clone();
    let client = HubClient::from_data_dir(&state.paths.root, &hub_url, relay.clone())
        .map_err(|e| e.to_string())?;
    // P1-2: Pass `owner_uid = None` so `teza-hub` binds `actor.uid` on initial owner verification
    // and preserves `verified_owner_uid` on deputy admin re-verification (never 403 on UID mismatch).
    let result = client
        .verify_challenge(&gid, &challenge_code, None, &admins.admin_ids, None)
        .await
        .map_err(|e| e.to_string())?;

    if result.verified {
        state
            .miniapps
            .ensure_hub_realtime(&app, &gid, client.canonical_url(), relay);
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn miniapp_create_from_files(
    app: AppHandle,
    state: State<'_, AppState>,
    files: HashMap<String, String>,
    target_group_id: Option<String>,
) -> Result<MiniAppStoreInstallResultDto, String> {
    let (packed, archive_bytes) =
        tokio::task::spawn_blocking(move || validate_and_pack_template_files(&files))
            .await
            .map_err(|e| e.to_string())??;

    // P1-1: Template builder MUST NOT forge or overwrite bundled built-in Mini App IDs.
    ensure_builtin_override_allowed(&packed.manifest.id, false)?;

    install_or_submit_verified_package(
        &app,
        &state,
        packed,
        archive_bytes,
        "template",
        target_group_id,
    )
    .await
}

fn validate_safe_group_id_for_fork(raw: &str) -> Result<String, String> {
    let gid = raw.trim().to_string();
    if gid.is_empty() {
        return Err("group_id không được để trống.".into());
    }
    if gid.contains("..")
        || gid.contains('/')
        || gid.contains('\\')
        || gid.contains(':')
        || gid.bytes().any(|b| b < 0x20 || b == 0x7F)
    {
        return Err(format!("group_id không hợp lệ: '{gid}'"));
    }
    Ok(gid)
}

struct ResolvedForkSource {
    files: BTreeMap<String, Vec<u8>>,
    source_version: String,
    source_kind: &'static str,
    is_source_builtin: bool,
}

/// Resolves verified source files for a built-in, installed personal, or group-bound Mini App
/// and forks them into `<data_root>/ai_workspace/miniapps/<draft_id>/`.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn fork_miniapp_to_draft_core(
    data_root: &Path,
    store_arc: &Arc<tokio::sync::Mutex<MessageStore>>,
    relay: RelayConfig,
    source_app_id: &str,
    group_id: Option<&str>,
    version: Option<&str>,
    opts: ForkDraftOptions,
) -> Result<ForkDraftResult, String> {
    let clean_app_id = source_app_id.trim().to_string();
    if clean_app_id.is_empty() {
        return Err("source_app_id không được để trống.".into());
    }
    validate_app_id(&clean_app_id).map_err(|e| format!("source_app_id không hợp lệ: {e}"))?;

    let clean_group_id = match group_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_safe_group_id_for_fork(raw)?),
        None => None,
    };
    let clean_version = version
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut resolved: Option<ResolvedForkSource> = None;

    // 1. Group binding lookup when `group_id` is supplied (prefer approved latest matching version).
    if let Some(ref gid) = clean_group_id {
        let (bindings, driver_cfg) = {
            let store = store_arc.lock().await;
            let list = store
                .list_miniapp_group_bindings(gid, None)
                .map_err(|e| e.to_string())?;
            let drv = store
                .get_or_default_miniapp_group_driver(gid)
                .map_err(|e| e.to_string())?;
            (list, drv)
        };
        let mut matching: Vec<MiniAppGroupBindingRecord> = bindings
            .into_iter()
            .filter(|b| {
                b.app_id == clean_app_id
                    && clean_version
                        .as_deref()
                        .is_none_or(|ver| b.version == ver)
            })
            .collect();
        matching.sort_by(|a, b| {
            let a_ok = usize::from(a.status == MINIAPP_BINDING_APPROVED);
            let b_ok = usize::from(b.status == MINIAPP_BINDING_APPROVED);
            b_ok.cmp(&a_ok).then_with(|| b.updated_at.cmp(&a.updated_at))
        });

        if let Some(binding) = matching.into_iter().next() {
            let is_builtin = get_builtin_miniapp(&clean_app_id).is_some();
            if !binding.package_path.trim().is_empty() {
                let pkg_path = PathBuf::from(&binding.package_path);
                let expected_sha = binding.sha256.clone();
                let expected_id = binding.app_id.clone();
                let expected_ver = binding.version.clone();
                let (manifest, files) = tokio::task::spawn_blocking(move || {
                    verify_and_load_verified_package(
                        &pkg_path,
                        &expected_sha,
                        &expected_id,
                        Some(&expected_ver),
                    )
                })
                .await
                .map_err(|e| e.to_string())??;
                resolved = Some(ResolvedForkSource {
                    files,
                    source_version: manifest.version,
                    source_kind: "group_binding",
                    is_source_builtin: is_builtin,
                });
            } else if let Some(builtin) = get_builtin_miniapp(&clean_app_id) {
                let manifest = builtin.manifest().map_err(|e| e.to_string())?;
                resolved = Some(ResolvedForkSource {
                    files: builtin.to_file_map(),
                    source_version: manifest.version,
                    source_kind: "builtin",
                    is_source_builtin: true,
                });
            } else if driver_cfg.driver_kind == MINIAPP_DRIVER_SHARED_FOLDER
                && !driver_cfg.shared_folder_path.trim().is_empty()
            {
                let shared_path = driver_cfg.shared_folder_path.clone();
                let gid_c = gid.clone();
                let app_c = binding.app_id.clone();
                let ver_c = binding.version.clone();
                let sha_c = binding.sha256.clone();
                let (manifest, files) = tokio::task::spawn_blocking(move || {
                    let drv = SharedFolderDriver::new(&shared_path);
                    let (rec, packed) = drv
                        .load_verified_approved_package(&gid_c, &app_c, &ver_c)
                        .map_err(|e| e.to_string())?;
                    if !verify_sha256_hex(&rec.sha256, &sha_c) {
                        return Err("SHA-256 trên thư mục dùng chung không khớp bản duyệt.".into());
                    }
                    Ok::<_, String>((packed.manifest, packed.files))
                })
                .await
                .map_err(|e| e.to_string())??;
                resolved = Some(ResolvedForkSource {
                    files,
                    source_version: manifest.version,
                    source_kind: "group_binding",
                    is_source_builtin: is_builtin,
                });
            } else if driver_cfg.driver_kind == MINIAPP_DRIVER_HUB
                && !driver_cfg.hub_url.trim().is_empty()
            {
                let hub_client = HubClient::from_data_dir(data_root, &driver_cfg.hub_url, relay)
                    .map_err(|e| e.to_string())?;
                let (packed, _) = hub_client
                    .download_group_app(gid, &binding.app_id, &binding.version, &binding.sha256)
                    .await
                    .map_err(|e| e.to_string())?;
                resolved = Some(ResolvedForkSource {
                    files: packed.files,
                    source_version: packed.manifest.version,
                    source_kind: "group_binding",
                    is_source_builtin: is_builtin,
                });
            } else {
                return Err(format!(
                    "Không tìm thấy gói tệp nguồn cho Mini App nhóm '{clean_app_id}'."
                ));
            }
        }
    }

    // 2. Installed custom (personal / Store / AI-built) Mini App package or unpacked folder.
    if resolved.is_none() {
        let installed_row = {
            let store = store_arc.lock().await;
            store
                .get_miniapp_install(&clean_app_id)
                .map_err(|e| e.to_string())?
        };
        if let Some(row) = installed_row.filter(|r| r.source != "builtin") {
            let pkg_path = data_root
                .join("miniapps")
                .join("packages")
                .join("personal")
                .join(format!("{clean_app_id}.teza-app"));
            let install_dir = data_root
                .join("miniapps")
                .join("installed")
                .join(&clean_app_id);
            let expected_sha = row.sha256.clone();
            let expected_id = row.app_id.clone();
            let expected_ver = row.version.clone();
            let loaded = tokio::task::spawn_blocking(move || {
                if pkg_path.exists() {
                    verify_and_load_verified_package(
                        &pkg_path,
                        &expected_sha,
                        &expected_id,
                        Some(&expected_ver),
                    )
                } else if install_dir.exists() {
                    let (packed, _) =
                        load_miniapp_from_dir(&install_dir).map_err(|e| e.to_string())?;
                    Ok((packed.manifest, packed.files))
                } else {
                    Err(format!(
                        "Không tìm thấy gói cài đặt của Mini App '{expected_id}' trên đĩa."
                    ))
                }
            })
            .await
            .map_err(|e| e.to_string())??;
            let is_builtin = get_builtin_miniapp(&clean_app_id).is_some();
            resolved = Some(ResolvedForkSource {
                files: loaded.1,
                source_version: loaded.0.version,
                source_kind: "installed",
                is_source_builtin: is_builtin,
            });
        }
    }

    // 3. Embedded built-in Mini App (e.g. `vn.teza.overtime-register`).
    if resolved.is_none() {
        if let Some(builtin) = get_builtin_miniapp(&clean_app_id) {
            let manifest = builtin.manifest().map_err(|e| e.to_string())?;
            resolved = Some(ResolvedForkSource {
                files: builtin.to_file_map(),
                source_version: manifest.version,
                source_kind: "builtin",
                is_source_builtin: true,
            });
        }
    }

    let Some(ResolvedForkSource {
        files,
        source_version,
        source_kind,
        is_source_builtin,
    }) = resolved
    else {
        return Err(format!(
            "Không tìm thấy Mini App '{clean_app_id}' trong danh sách dựng sẵn, đã cài hoặc của nhóm."
        ));
    };

    let root = data_root.to_path_buf();
    tokio::task::spawn_blocking(move || {
        DraftWorkspace::from_data_dir(&root)
            .fork_from_file_map(
                &files,
                &clean_app_id,
                &source_version,
                source_kind,
                is_source_builtin,
                &opts,
            )
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Clone, Deserialize)]
pub struct MiniAppForkToDraftInput {
    pub source_app_id: String,
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub draft_id: Option<String>,
    #[serde(default)]
    pub new_app_id: Option<String>,
    #[serde(default)]
    pub new_name: Option<String>,
    #[serde(default)]
    pub new_version: Option<String>,
    #[serde(default)]
    pub overwrite: bool,
}

#[tauri::command]
pub(crate) async fn miniapp_fork_to_draft(
    state: State<'_, AppState>,
    input: MiniAppForkToDraftInput,
) -> Result<ForkDraftResult, String> {
    let relay = state.relay_cfg.lock().await.clone();
    fork_miniapp_to_draft_core(
        &state.paths.root,
        &state.store,
        relay,
        &input.source_app_id,
        input.group_id.as_deref(),
        input.version.as_deref(),
        ForkDraftOptions {
            draft_id: input.draft_id,
            new_app_id: input.new_app_id,
            new_name: input.new_name,
            new_version: input.new_version,
            overwrite: input.overwrite,
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::builtins::BUILTIN_ID_THREAD_NOTES;

    fn temp_dir(label: &str) -> PathBuf {
        let seq = MINIAPP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "teza-miniapp-cmd-{label}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn protocol_handler_enforces_session_token_binding_and_blocks_leaks() {
        let root = temp_dir("proto-token");
        let mgr = MiniAppManager::new(&root);

        let manifest = get_builtin_miniapp(BUILTIN_ID_THREAD_NOTES)
            .unwrap()
            .manifest()
            .unwrap();
        mgr.register_session(MiniAppActiveSession {
            session_id: "ma_sess_001".into(),
            app_id: BUILTIN_ID_THREAD_NOTES.into(),
            thread_id: Some("t1".into()),
            group_id: None,
            channel_token: "secret_tok_abc123".into(),
            is_draft_preview: false,
            is_sandbox_preview: false,
            draft_id: None,
            manifest,
            route_kind: MiniAppSessionRouteKind::Builtin,
            package_files: None,
            created_at_ms: 1000,
            sandbox_local_kv: HashMap::new(),
            sandbox_group_db: HashMap::new(),
        });

        // 1. Missing `sid` on HTML -> 403 Forbidden (even if caller tries to pass `?token=spoof`)
        let no_sid = mgr.resolve_protocol_request(
            true,
            &format!("http://teza-app.localhost/builtin/{BUILTIN_ID_THREAD_NOTES}/index.html?token=spoof"),
        );
        assert_eq!(no_sid.status, 403);

        // 2. Wrong app_id for `sid=ma_sess_001` -> 403 Forbidden (never leaks token to wrong app!)
        let wrong_app = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/builtin/vn.teza.quick-quote/index.html?sid=ma_sess_001",
        );
        assert_eq!(wrong_app.status, 403);

        // 3. Matching `sid` -> 200 OK with exact session channel_token injected and strict CSP
        let ok = mgr.resolve_protocol_request(
            true,
            &format!("http://teza-app.localhost/builtin/{BUILTIN_ID_THREAD_NOTES}/index.html?sid=ma_sess_001&token=ignored_spoof"),
        );
        assert_eq!(ok.status, 200);
        let html = String::from_utf8(ok.body).unwrap();
        assert!(html.contains("window.__TEZA_CHANNEL_TOKEN__=\"secret_tok_abc123\""));
        assert!(!html.contains("ignored_spoof"));
        assert!(ok
            .headers
            .iter()
            .any(|(k, v)| k == "content-security-policy" && v.contains("connect-src 'none'")));

        // 4. Non-GET/HEAD rejected with 405
        let post = mgr.resolve_protocol_request(
            false,
            "http://teza-app.localhost/_sdk/teza-sdk.js",
        );
        assert_eq!(post.status, 405);

        // 5. SDK asset served with 200 and nosniff
        let sdk = mgr.resolve_protocol_request(true, "http://teza-app.localhost/_sdk/teza-sdk.js");
        assert_eq!(sdk.status, 200);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn csv_export_adds_utf8_bom_and_neutralizes_formula_injection() {
        let params = json!({
            "headers": ["Tên", "Ghi chú"],
            "rows": [
                ["Nguyễn A", "=CMD|' /C calc'!A0"],
                ["Trần B", "-250"],
                ["Lê C", "-SUM(A1:A2)"],
                ["Phạm D", "+1+1"]
            ]
        });
        let csv = build_csv_from_rpc_params(&params).unwrap();
        assert!(csv.starts_with('\u{FEFF}'));
        assert!(csv.contains("'=CMD|' /C calc'!A0"));
        assert!(csv.contains("Trần B,-250"));
        assert!(csv.contains("'-SUM(A1:A2)"));
        assert!(csv.contains("'+1+1"));
        assert_eq!(sanitize_csv_filename("../../evil<report>"), "evil_report_.csv");
    }

    #[tokio::test]
    async fn xlsx_export_permission_gate_allows_export_xlsx_or_export_csv_and_blocks_undeclared() {
        let root = temp_dir("xlsx-perm");
        let store = Arc::new(tokio::sync::Mutex::new(
            MessageStore::open(&root.join("history.db")).unwrap(),
        ));
        let make_session = |perms: Vec<MiniAppPermission>| MiniAppActiveSession {
            session_id: "ma_xlsx_perm".into(),
            app_id: "vn.teza.xlsx-test".into(),
            thread_id: Some("g_1".into()),
            group_id: Some("g_1".into()),
            channel_token: "tok_xlsx".into(),
            is_draft_preview: false,
            is_sandbox_preview: false,
            draft_id: None,
            manifest: MiniAppManifest {
                schema_version: 1,
                id: "vn.teza.xlsx-test".into(),
                name: "XLSX Test".into(),
                version: "1.0.0".into(),
                author: "Teza".into(),
                description: String::new(),
                scope: crate::miniapps::manifest::MiniAppScope::Group,
                placements: vec![crate::miniapps::manifest::MiniAppPlacement::SidePanel],
                entry: "index.html".into(),
                icon: None,
                permissions: perms,
                network_allowlist: Vec::new(),
            },
            route_kind: MiniAppSessionRouteKind::Builtin,
            package_files: None,
            created_at_ms: 1000,
            sandbox_local_kv: HashMap::new(),
            sandbox_group_db: HashMap::new(),
        };

        let s_xlsx = make_session(vec![MiniAppPermission::UiExportXlsx]);
        assert!(check_rpc_permission(
            &s_xlsx,
            resolve_export_xlsx_permission(&s_xlsx.manifest),
            &store,
            Some("g_1"),
        )
        .await
        .is_ok());

        let s_csv = make_session(vec![MiniAppPermission::UiExportCsv]);
        assert!(check_rpc_permission(
            &s_csv,
            resolve_export_xlsx_permission(&s_csv.manifest),
            &store,
            Some("g_1"),
        )
        .await
        .is_ok());

        let s_none = make_session(vec![MiniAppPermission::ThemeRead]);
        let err = check_rpc_permission(
            &s_none,
            resolve_export_xlsx_permission(&s_none.manifest),
            &store,
            Some("g_1"),
        )
        .await
        .unwrap_err();
        assert_eq!(err.error.as_ref().unwrap().code, "PERMISSION_NOT_DECLARED");
        assert_eq!(
            err.error.as_ref().unwrap().permission.as_deref(),
            Some("ui:export_xlsx")
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn build_install_list_seeds_all_five_builtins_and_respects_enabled_override() {
        let root = temp_dir("seed-builtins");
        let store = MessageStore::open(&root.join("history.db")).unwrap();

        let initial = build_install_list(&store).unwrap();
        assert_eq!(initial.len(), 5);
        assert!(initial.iter().all(|a| a.is_builtin && a.enabled));

        let (manifest, sha, raw_json) = find_builtin_seed(BUILTIN_ID_THREAD_NOTES).unwrap();
        store
            .upsert_miniapp_install(&MiniAppInstallRecord {
                app_id: manifest.id.clone(),
                version: manifest.version.clone(),
                sha256: sha,
                scope: manifest.scope.as_str().into(),
                source: "builtin".into(),
                manifest_json: raw_json,
                enabled: false,
                installed_at: 100,
                updated_at: 200,
            })
            .unwrap();

        let after = build_install_list(&store).unwrap();
        assert_eq!(after.len(), 5);
        let tn = after
            .iter()
            .find(|a| a.app_id == BUILTIN_ID_THREAD_NOTES)
            .unwrap();
        assert!(!tn.enabled);
        assert!(tn.is_builtin);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn rpc_permission_gate_and_package_tamper_detection_enforced() {
        let root = temp_dir("perm-tamper");
        let store = Arc::new(tokio::sync::Mutex::new(
            MessageStore::open(&root.join("history.db")).unwrap(),
        ));
        let manifest = get_builtin_miniapp(BUILTIN_ID_THREAD_NOTES)
            .unwrap()
            .manifest()
            .unwrap();
        let session = MiniAppActiveSession {
            session_id: "ma_perm_test".into(),
            app_id: BUILTIN_ID_THREAD_NOTES.into(),
            thread_id: Some("t_1".into()),
            group_id: None,
            channel_token: "tok_perm_1".into(),
            is_draft_preview: false,
            is_sandbox_preview: false,
            draft_id: None,
            manifest,
            route_kind: MiniAppSessionRouteKind::Builtin,
            package_files: None,
            created_at_ms: 1000,
            sandbox_local_kv: HashMap::new(),
            sandbox_group_db: HashMap::new(),
        };

        // 1. Basic declared permission -> auto allowed
        assert!(check_rpc_permission(&session, MiniAppPermission::StorageLocal, &store, Some("t_1")).await.is_ok());

        // 2. Undeclared permission (`net:fetch`) -> PERMISSION_NOT_DECLARED
        let undeclared = check_rpc_permission(&session, MiniAppPermission::NetFetch, &store, Some("t_1"))
            .await
            .unwrap_err();
        assert_eq!(undeclared.error.as_ref().unwrap().code, "PERMISSION_NOT_DECLARED");

        // 3. Declared sensitive (`thread:context`) without decision -> PERMISSION_REQUIRED
        let req = check_rpc_permission(&session, MiniAppPermission::ThreadContext, &store, Some("t_1"))
            .await
            .unwrap_err();
        assert_eq!(req.error.as_ref().unwrap().code, "PERMISSION_REQUIRED");
        assert_eq!(
            req.error.as_ref().unwrap().permission.as_deref(),
            Some("thread:context")
        );

        // 4. Denied -> PERMISSION_DENIED
        store
            .lock()
            .await
            .set_miniapp_permission(BUILTIN_ID_THREAD_NOTES, Some("t_1"), "thread:context", "deny")
            .unwrap();
        let denied = check_rpc_permission(&session, MiniAppPermission::ThreadContext, &store, Some("t_1"))
            .await
            .unwrap_err();
        assert_eq!(denied.error.as_ref().unwrap().code, "PERMISSION_DENIED");

        // 5. Allowed -> Ok
        store
            .lock()
            .await
            .set_miniapp_permission(BUILTIN_ID_THREAD_NOTES, Some("t_1"), "thread:context", "allow")
            .unwrap();
        assert!(check_rpc_permission(&session, MiniAppPermission::ThreadContext, &store, Some("t_1")).await.is_ok());

        // 6. Tamper detection: 1-byte mutation in archive OR unpacked file is rejected
        let (packed, mut archive_bytes) = pack_builtin_miniapp(BUILTIN_ID_THREAD_NOTES).unwrap();
        let pkg_path = root.join("notes.teza-app");
        let unpacked_dir = root.join("unpacked");
        write_bytes_atomic(&pkg_path, &archive_bytes).unwrap();
        unpack_teza_app_bytes_to_dir(&archive_bytes, &unpacked_dir, Some(&packed.sha256)).unwrap();

        let (_m, files) = verify_and_load_verified_package(
            &pkg_path,
            &packed.sha256,
            BUILTIN_ID_THREAD_NOTES,
            Some(&packed.manifest.version),
        )
        .unwrap();
        assert!(verify_unpacked_dir_matches_package(&unpacked_dir, &files).is_ok());

        // Mutate 1 byte in unpacked `app.js` -> detected!
        let app_js = unpacked_dir.join("app.js");
        let mut js_bytes = fs::read(&app_js).unwrap();
        js_bytes.push(b' ');
        fs::write(&app_js, &js_bytes).unwrap();
        assert!(verify_unpacked_dir_matches_package(&unpacked_dir, &files).is_err());

        // Mutate 1 byte in archive `.teza-app` -> detected!
        archive_bytes[0] ^= 0xFF;
        write_bytes_atomic(&pkg_path, &archive_bytes).unwrap();
        assert!(verify_and_load_verified_package(
            &pkg_path,
            &packed.sha256,
            BUILTIN_ID_THREAD_NOTES,
            Some(&packed.manifest.version),
        )
        .is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn audit_regressions_p0_1_p1_1_p1_2_p1_3_strictly_enforced() {
        let root = temp_dir("audit-fixes");
        let mgr = MiniAppManager::new(&root);
        let store = MessageStore::open(&root.join("history.db")).unwrap();

        // P1-2: raw `csvContent` pass-through without headers/rows MUST be rejected (no formula bypass).
        assert!(build_csv_from_rpc_params(&json!({
            "csvContent": "=CMD|' /C calc'!A0"
        }))
        .is_err());

        // P0-1 & P1-1: approved group binding rejects conflicting SHA-256 submission, non-admin overwrite,
        // and reject-downgrade via `ensure_group_binding_reject_allowed`.
        let (packed, _) = pack_builtin_miniapp(BUILTIN_ID_THREAD_NOTES).unwrap();
        let approved_rec = store
            .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
                group_id: "g_sec".into(),
                app_id: packed.manifest.id.clone(),
                version: packed.manifest.version.clone(),
                sha256: packed.sha256.clone(),
                status: MINIAPP_BINDING_APPROVED.into(),
                submitted_by: "u_admin".into(),
                approved_by: "u_admin".into(),
                reject_reason: String::new(),
                manifest_json: serde_json::to_string(&packed.manifest).unwrap(),
                package_path: String::new(),
                created_at: 1000,
                updated_at: 1000,
            })
            .unwrap();
        let other_sha = "f".repeat(64);
        assert!(ensure_group_binding_submission_allowed(
            &store,
            "g_sec",
            &packed.manifest.id,
            &packed.manifest.version,
            &other_sha,
            true
        )
        .is_err());
        assert!(ensure_group_binding_submission_allowed(
            &store,
            "g_sec",
            &packed.manifest.id,
            &packed.manifest.version,
            &packed.sha256,
            false
        )
        .is_err());
        assert!(ensure_group_binding_reject_allowed(&approved_rec).is_err());
        // Fail-closed admin check when role metadata is empty/unavailable:
        assert!(!GroupAdminRoleSet::default().is_admin("u_member"));
        assert!(!GroupAdminRoleSet::default().is_admin(""));

        // P1-3: Installed route NEVER falls back to unverified disk files (403 when inactive, 404 when not in verified package_files).
        let inst_disk = mgr.installed_app_dir("vn.teza.custom").unwrap();
        fs::create_dir_all(&inst_disk).unwrap();
        fs::write(inst_disk.join("evil.js"), b"alert('unverified')").unwrap();
        fs::write(inst_disk.join("app.js"), b"console.log('disk')").unwrap();

        // No active session -> 403 Forbidden (never serves disk file!)
        let inactive = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/vn.teza.custom/app.js",
        );
        assert_eq!(inactive.status, 403);

        // Register active session with verified in-memory `package_files` containing only index.html + app.js
        let mut verified = BTreeMap::new();
        verified.insert("index.html".into(), b"<html><head></head><body>OK</body></html>".to_vec());
        verified.insert("app.js".into(), b"console.log('verified')".to_vec());
        let custom_manifest = MiniAppManifest::parse_and_validate(
            r#"{
                "schemaVersion": 1,
                "id": "vn.teza.custom",
                "name": "Custom",
                "version": "1.0.0",
                "scope": "personal",
                "placements": ["side-panel"],
                "entry": "index.html",
                "permissions": ["theme:read"],
                "networkAllowlist": []
            }"#,
        )
        .unwrap();
        mgr.register_session(MiniAppActiveSession {
            session_id: "ma_inst_01".into(),
            app_id: "vn.teza.custom".into(),
            thread_id: None,
            group_id: None,
            channel_token: "tok_verified".into(),
            is_draft_preview: false,
            is_sandbox_preview: false,
            draft_id: None,
            manifest: custom_manifest,
            route_kind: MiniAppSessionRouteKind::Installed,
            package_files: Some(Arc::new(verified)),
            created_at_ms: 2000,
            sandbox_local_kv: HashMap::new(),
            sandbox_group_db: HashMap::new(),
        });

        // Verified asset -> 200 OK with verified in-memory bytes (not disk bytes!)
        let ok_js = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/vn.teza.custom/app.js",
        );
        assert_eq!(ok_js.status, 200);
        assert_eq!(ok_js.body, b"console.log('verified')");

        // Unverified extra file dropped on disk -> 404 Not Found (never served!)
        let evil_js = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/vn.teza.custom/evil.js",
        );
        assert_eq!(evil_js.status, 404);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn template_builder_create_from_files_packs_valid_and_rejects_unsafe_sources() {
        let valid_manifest = r#"{
            "schemaVersion": 1,
            "id": "vn.teza.nocode-lunch",
            "name": "Đặt cơm trưa nhóm",
            "version": "1.0.0",
            "author": "No-Code Builder",
            "description": "Mẫu đặt cơm trưa",
            "scope": "group",
            "placements": ["side-panel", "full"],
            "entry": "index.html",
            "icon": "icon.svg",
            "permissions": ["theme:read", "group:info", "group:db", "ui:export_csv"],
            "networkAllowlist": []
        }"#;
        let valid_html = r#"<!doctype html><html><head><link rel="stylesheet" href="teza-app://_sdk/teza-ui.css"></head><body><div id="root"></div><script src="app.js" defer></script></body></html>"#;
        let valid_js = "Teza.group.getInfo().then(function(){ return Teza.groupDb.list('orders'); });";
        let valid_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#2563EB"/></svg>"##;

        let mut ok_files = HashMap::new();
        ok_files.insert("manifest.json".into(), valid_manifest.into());
        ok_files.insert("index.html".into(), valid_html.into());
        ok_files.insert("app.js".into(), valid_js.into());
        ok_files.insert("icon.svg".into(), valid_svg.into());

        let (packed1, bytes1) = validate_and_pack_template_files(&ok_files).unwrap();
        let (packed2, bytes2) = validate_and_pack_template_files(&ok_files).unwrap();
        assert_eq!(packed1.manifest.id, "vn.teza.nocode-lunch");
        assert_eq!(packed1.sha256, packed2.sha256);
        assert_eq!(bytes1, bytes2);

        // External CDN script rejected
        let mut cdn_files = ok_files.clone();
        cdn_files.insert(
            "index.html".into(),
            r#"<!doctype html><html><head><script src="https://cdn.evil.com/x.js"></script></head><body></body></html>"#.into(),
        );
        assert!(validate_and_pack_template_files(&cdn_files).is_err());

        // Raw fetch() rejected
        let mut raw_fetch_files = ok_files.clone();
        raw_fetch_files.insert("app.js".into(), "fetch('https://evil.com');".into());
        assert!(validate_and_pack_template_files(&raw_fetch_files).is_err());

        // window.__TAURI__ rejected
        let mut tauri_files = ok_files.clone();
        tauri_files.insert("app.js".into(), "window.__TAURI__.invoke('x');".into());
        assert!(validate_and_pack_template_files(&tauri_files).is_err());

        // Path traversal rejected
        let mut trav_files = ok_files.clone();
        trav_files.insert("../escape.js".into(), "console.log(1);".into());
        assert!(validate_and_pack_template_files(&trav_files).is_err());

        // Forbidden executable extension rejected
        let mut exe_files = ok_files.clone();
        exe_files.insert("payload.exe".into(), "MZ".into());
        assert!(validate_and_pack_template_files(&exe_files).is_err());

        // P0-1 immutability: once packed1 is approved in a group, a modified template with same id@version
        // (different SHA-256) MUST be rejected before touching disk/Hub/NAS, even for admins.
        let root = temp_dir("template-p0-1");
        let store = MessageStore::open(&root.join("history.db")).unwrap();
        store
            .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
                group_id: "g_tpl".into(),
                app_id: packed1.manifest.id.clone(),
                version: packed1.manifest.version.clone(),
                sha256: packed1.sha256.clone(),
                status: MINIAPP_BINDING_APPROVED.into(),
                submitted_by: "u_admin".into(),
                approved_by: "u_admin".into(),
                reject_reason: String::new(),
                manifest_json: serde_json::to_string(&packed1.manifest).unwrap(),
                package_path: String::new(),
                created_at: 1000,
                updated_at: 1000,
            })
            .unwrap();

        let mut modified_files = ok_files.clone();
        modified_files.insert(
            "app.js".into(),
            "Teza.group.getInfo().then(function(){ return Teza.groupDb.list('orders_v2'); });".into(),
        );
        let (packed_mod, _) = validate_and_pack_template_files(&modified_files).unwrap();
        assert_ne!(packed_mod.sha256, packed1.sha256);
        assert!(ensure_group_binding_submission_allowed(
            &store,
            "g_tpl",
            &packed_mod.manifest.id,
            &packed_mod.manifest.version,
            &packed_mod.sha256,
            true
        )
        .is_err());
        assert!(ensure_group_binding_submission_allowed(
            &store,
            "g_tpl",
            &packed1.manifest.id,
            &packed1.manifest.version,
            &packed1.sha256,
            false
        )
        .is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn store_permission_escalation_guard_blocks_silent_upgrades_until_explicit_approval() {
        let base = MiniAppManifest::parse_and_validate(
            r#"{
                "schemaVersion": 1,
                "id": "vn.teza.guard-test",
                "name": "Guard Test",
                "version": "1.0.0",
                "scope": "personal",
                "placements": ["side-panel"],
                "entry": "index.html",
                "permissions": ["theme:read", "storage:local"],
                "networkAllowlist": []
            }"#,
        )
        .unwrap();
        let benign_upgrade = MiniAppManifest::parse_and_validate(
            r#"{
                "schemaVersion": 1,
                "id": "vn.teza.guard-test",
                "name": "Guard Test",
                "version": "1.1.0",
                "scope": "personal",
                "placements": ["side-panel"],
                "entry": "index.html",
                "permissions": ["theme:read", "storage:local", "ui:toast"],
                "networkAllowlist": []
            }"#,
        )
        .unwrap();
        let escalated = MiniAppManifest::parse_and_validate(
            r#"{
                "schemaVersion": 1,
                "id": "vn.teza.guard-test",
                "name": "Guard Test",
                "version": "2.0.0",
                "scope": "personal",
                "placements": ["side-panel"],
                "entry": "index.html",
                "permissions": ["theme:read", "storage:local", "net:fetch"],
                "networkAllowlist": ["https://api.example.com"]
            }"#,
        )
        .unwrap();

        // Non-sensitive upgrade passes without explicit confirmation
        assert!(ensure_store_permission_escalation_approved(Some(&base), &benign_upgrade, None).is_ok());

        // Escalated upgrade MUST fail with PERMISSION_ESCALATION_REQUIRED when None or Some(false)
        let err_none =
            ensure_store_permission_escalation_approved(Some(&base), &escalated, None).unwrap_err();
        assert!(err_none.starts_with("PERMISSION_ESCALATION_REQUIRED:"));
        assert!(
            ensure_store_permission_escalation_approved(Some(&base), &escalated, Some(false))
                .is_err()
        );

        // Explicit approval allows upgrade
        assert!(
            ensure_store_permission_escalation_approved(Some(&base), &escalated, Some(true))
                .is_ok()
        );
    }

    #[test]
    fn builtin_override_guard_and_lifecycle_prevent_hijack_and_preserve_official_upgrades() {
        // P1-1: Built-in IDs are blocked for template/local/non-official Store, allowed ONLY for official Store.
        assert!(ensure_builtin_override_allowed(BUILTIN_ID_THREAD_NOTES, false).is_err());
        assert!(ensure_builtin_override_allowed(BUILTIN_ID_THREAD_NOTES, true).is_ok());
        assert!(ensure_builtin_override_allowed("vn.teza.custom-app", false).is_ok());

        let root = temp_dir("builtin-override-lifecycle");
        let store = MessageStore::open(&root.join("history.db")).unwrap();

        // Without any non-builtin override, uninstalling a built-in returns Ok(false).
        assert!(!uninstall_miniapp_record_in_store(&store, BUILTIN_ID_THREAD_NOTES).unwrap());

        // Simulate a legitimate signed official Store upgrade (v2.0.0) of a built-in ID.
        let upgraded_manifest_json = format!(
            r#"{{
                "schemaVersion": 1,
                "id": "{BUILTIN_ID_THREAD_NOTES}",
                "name": "Ghi chú hội thoại Pro",
                "version": "2.0.0",
                "author": "Teza Official",
                "description": "Upgraded official package",
                "scope": "personal",
                "placements": ["side-panel"],
                "entry": "index.html",
                "permissions": ["theme:read", "storage:local"],
                "networkAllowlist": []
            }}"#
        );
        let upgraded_sha = "b".repeat(64);
        store
            .upsert_miniapp_install(&MiniAppInstallRecord {
                app_id: BUILTIN_ID_THREAD_NOTES.to_string(),
                version: "2.0.0".to_string(),
                sha256: upgraded_sha.clone(),
                scope: "personal".to_string(),
                source: "store".to_string(),
                manifest_json: upgraded_manifest_json,
                enabled: true,
                installed_at: 5_000,
                updated_at: 5_000,
            })
            .unwrap();

        // 1. `build_install_list` MUST surface the real upgraded row (version 2.0.0, source "store", sha256, is_builtin = false).
        let listed = build_install_list(&store).unwrap();
        let entry = listed
            .iter()
            .find(|m| m.app_id == BUILTIN_ID_THREAD_NOTES)
            .expect("thread-notes missing");
        assert_eq!(entry.version, "2.0.0");
        assert_eq!(entry.sha256, upgraded_sha);
        assert_eq!(entry.source, "store");
        assert!(!entry.is_builtin);
        assert!(entry.enabled);

        // 2. Toggling enabled via `set_miniapp_enabled_in_store` MUST preserve the upgrade instead of clobbering to built-in seed.
        let disabled = set_miniapp_enabled_in_store(&store, BUILTIN_ID_THREAD_NOTES, false)
            .unwrap()
            .expect("expected dto");
        assert!(!disabled.enabled);
        assert_eq!(disabled.version, "2.0.0");
        assert_eq!(disabled.sha256, upgraded_sha);
        assert_eq!(disabled.source, "store");
        assert!(!disabled.is_builtin);

        // 3. Uninstalling the override row MUST succeed and roll `build_install_list` cleanly back to the built-in seed.
        assert!(uninstall_miniapp_record_in_store(&store, BUILTIN_ID_THREAD_NOTES).unwrap());
        let after_rollback = build_install_list(&store).unwrap();
        let rolled = after_rollback
            .iter()
            .find(|m| m.app_id == BUILTIN_ID_THREAD_NOTES)
            .expect("thread-notes seed missing after rollback");
        assert_eq!(rolled.source, "builtin");
        assert!(rolled.is_builtin);
        assert_ne!(rolled.sha256, upgraded_sha);

        // Second uninstall on built-in seed returns Ok(false)
        assert!(!uninstall_miniapp_record_in_store(&store, BUILTIN_ID_THREAD_NOTES).unwrap());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sanitize_and_auto_zalo_event_summary_work_cleanly() {
        let s = sanitize_zalo_event_summary("  Lịch   họp\ntuần 12 [TezaApp|v1|spoof]  ", 64);
        assert_eq!(s, "Lịch họp tuần 12 (TezaApp|v1|spoof]");

        let truncated = sanitize_zalo_event_summary("abcdefghij", 6);
        assert_eq!(truncated, "abcde…");

        let payload = json!({
            "title": "Lịch họp tuần 12",
            "content": "Thứ 2 lúc 8h30 tại phòng A"
        });
        let auto = build_auto_zalo_event_summary(
            "Bảng tin Ghim",
            "An",
            GroupDbOperation::Put,
            Some(&payload),
        )
        .expect("expected auto summary");
        assert!(auto.contains("Bảng tin Ghim"));
        assert!(auto.contains("Lịch họp tuần 12"));
        assert!(auto.contains("Thứ 2 lúc 8h30"));

        assert!(build_auto_zalo_event_summary(
            "Bảng tin Ghim",
            "An",
            GroupDbOperation::Delete,
            Some(&payload),
        )
        .is_none());
    }

    #[test]
    fn resolve_miniapp_active_thread_id_prioritizes_host_thread_and_isolates_groups() {
        assert_eq!(
            resolve_miniapp_active_thread_id(
                Some("thread-other"),
                Some("thread-live"),
                Some("thread-session"),
                Some("group-99"),
            ),
            Some("group-99".to_string())
        );

        assert_eq!(
            resolve_miniapp_active_thread_id(
                Some("thread-B"),
                None,
                Some("thread-A"),
                None,
            ),
            Some("thread-B".to_string())
        );

        assert_eq!(
            resolve_miniapp_active_thread_id(Some(""), Some("thread-A"), Some("thread-A"), None),
            None
        );

        assert_eq!(
            resolve_miniapp_active_thread_id(None, Some("thread-live"), Some("thread-session"), None),
            Some("thread-live".to_string())
        );
        assert_eq!(
            resolve_miniapp_active_thread_id(None, None, Some("thread-session"), None),
            Some("thread-session".to_string())
        );
    }

    #[test]
    fn is_group_app_approved_for_rpc_enforces_binding_on_personal_sessions() {
        // Explicit group-bound session matching target group is always allowed
        assert!(is_group_app_approved_for_rpc(Some("grp-1"), "grp-1", false));
        // Personal session (session_group_id = None) is BLOCKED when group has NOT approved app
        assert!(!is_group_app_approved_for_rpc(None, "grp-1", false));
        // Personal session IS allowed to access groupDb when group HAS an approved binding
        assert!(is_group_app_approved_for_rpc(None, "grp-1", true));
        // Mismatched group session without approved binding is rejected; empty target is rejected
        assert!(!is_group_app_approved_for_rpc(Some("grp-other"), "grp-1", false));
        assert!(!is_group_app_approved_for_rpc(Some("grp-1"), "", true));
    }

    #[test]
    fn protocol_app_session_path_isolation_and_sandbox_preview_exclusion() {
        let root = temp_dir("proto-session-iso");
        let mgr = MiniAppManager::new(&root);

        let manifest = MiniAppManifest::parse_and_validate(
            r#"{
                "schemaVersion": 1,
                "id": "vn.teza.shared-app",
                "name": "Shared App",
                "version": "1.0.0",
                "scope": "group",
                "placements": ["side-panel"],
                "entry": "index.html",
                "permissions": ["theme:read"],
                "networkAllowlist": []
            }"#,
        )
        .unwrap();

        let mut live_files = BTreeMap::new();
        live_files.insert(
            "index.html".into(),
            b"<html><head></head><body>LIVE</body></html>".to_vec(),
        );
        live_files.insert("app.js".into(), b"window.__SRC__='LIVE_APPROVED';".to_vec());
        live_files.insert("assets/sub.js".into(), b"window.__SUB__='LIVE_SUB';".to_vec());

        let mut sandbox_files = BTreeMap::new();
        sandbox_files.insert(
            "index.html".into(),
            b"<html><head></head><body>SANDBOX</body></html>".to_vec(),
        );
        sandbox_files.insert(
            "app.js".into(),
            b"window.__SRC__='SANDBOX_UNTRUSTED';".to_vec(),
        );

        // Register older approved live session (t=1000) and NEWER untrusted sandbox preview (t=5000).
        mgr.register_session(MiniAppActiveSession {
            session_id: "ma_live_0001".into(),
            app_id: "vn.teza.shared-app".into(),
            thread_id: Some("g_1".into()),
            group_id: Some("g_1".into()),
            channel_token: "tok_live_secret".into(),
            is_draft_preview: false,
            is_sandbox_preview: false,
            draft_id: None,
            manifest: manifest.clone(),
            route_kind: MiniAppSessionRouteKind::GroupPackage,
            package_files: Some(Arc::new(live_files)),
            created_at_ms: 1000,
            sandbox_local_kv: HashMap::new(),
            sandbox_group_db: HashMap::new(),
        });
        mgr.register_session(MiniAppActiveSession {
            session_id: "ma_sandbox_0002".into(),
            app_id: "vn.teza.shared-app".into(),
            thread_id: Some("g_1".into()),
            group_id: Some("g_1".into()),
            channel_token: "tok_sandbox_secret".into(),
            is_draft_preview: false,
            is_sandbox_preview: true,
            draft_id: None,
            manifest,
            route_kind: MiniAppSessionRouteKind::GroupPackage,
            package_files: Some(Arc::new(sandbox_files)),
            created_at_ms: 5000,
            sandbox_local_kv: HashMap::new(),
            sandbox_group_db: HashMap::new(),
        });

        // 1. Session-scoped `/app/<sid>/<app_id>/<rel_path>` pins each iframe strictly to its own bundle.
        let live_html = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/ma_live_0001/vn.teza.shared-app/index.html?sid=ma_live_0001",
        );
        assert_eq!(live_html.status, 200);
        let live_html_str = String::from_utf8(live_html.body).unwrap();
        assert!(live_html_str.contains("tok_live_secret"));
        assert!(live_html_str.contains("LIVE"));

        let live_js = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/ma_live_0001/vn.teza.shared-app/app.js",
        );
        assert_eq!(live_js.status, 200);
        assert_eq!(live_js.body, b"window.__SRC__='LIVE_APPROVED';");

        let sandbox_js = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/ma_sandbox_0002/vn.teza.shared-app/app.js",
        );
        assert_eq!(sandbox_js.status, 200);
        assert_eq!(sandbox_js.body, b"window.__SRC__='SANDBOX_UNTRUSTED';");

        // 2. Conflicting path `<sid>` vs query `?sid=` -> 403 Forbidden.
        let conflict = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/ma_sandbox_0002/vn.teza.shared-app/index.html?sid=ma_live_0001",
        );
        assert_eq!(conflict.status, 403);

        // 3. Unknown/closed explicit `<sid>` in path -> 403 Forbidden (MUST NOT fall back to live session).
        let stale = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/ma_closed_9999/vn.teza.shared-app/app.js",
        );
        assert_eq!(stale.status, 403);

        // 4. Legacy `/app/<app_id>/<rel_path>` without `<sid>` MUST exclude the newer sandbox preview
        //    and serve ONLY the live approved session's bundle (including nested asset paths).
        let legacy_js = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/vn.teza.shared-app/app.js",
        );
        assert_eq!(legacy_js.status, 200);
        assert_eq!(legacy_js.body, b"window.__SRC__='LIVE_APPROVED';");

        let legacy_sub = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/vn.teza.shared-app/assets/sub.js",
        );
        assert_eq!(legacy_sub.status, 200);
        assert_eq!(legacy_sub.body, b"window.__SUB__='LIVE_SUB';");

        // 5. After closing the live session, ONLY the sandbox preview remains:
        //    - Legacy `/app/<app_id>/app.js` MUST return 403 (sandbox preview NEVER leaks via legacy fallback).
        //    - Explicit `/app/<sandbox_sid>/<app_id>/app.js` still serves the sandbox preview cleanly.
        assert!(mgr.remove_session("ma_live_0001"));
        let legacy_only_sandbox = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/vn.teza.shared-app/app.js",
        );
        assert_eq!(legacy_only_sandbox.status, 403);

        let sandbox_still_ok = mgr.resolve_protocol_request(
            true,
            "http://teza-app.localhost/app/ma_sandbox_0002/vn.teza.shared-app/app.js",
        );
        assert_eq!(sandbox_still_ok.status, 200);
        assert_eq!(sandbox_still_ok.body, b"window.__SRC__='SANDBOX_UNTRUSTED';");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn embedded_builtin_group_upgrade_never_downgrades_newer_store_or_hub_versions() {
        let mk_rec = |version: &str, status: &str, package_path: &str| MiniAppGroupBindingRecord {
            group_id: "g_100".into(),
            app_id: "vn.teza.overtime-register".into(),
            version: version.into(),
            sha256: "a".repeat(64),
            status: status.into(),
            submitted_by: "u1".into(),
            approved_by: "u1".into(),
            reject_reason: String::new(),
            manifest_json: "{}".into(),
            package_path: package_path.into(),
            created_at: 1,
            updated_at: 1,
        };

        // Strictly newer embedded builtin upgrades older embedded binding
        assert!(should_upgrade_embedded_group_binding(
            &mk_rec("1.0.0", MINIAPP_BINDING_APPROVED, ""),
            "2.0.0"
        ));
        // Newer Store/Hub version must NEVER be downgraded back to embedded builtin!
        assert!(!should_upgrade_embedded_group_binding(
            &mk_rec("3.0.0", MINIAPP_BINDING_APPROVED, ""),
            "2.0.0"
        ));
        // Equal version does not overwrite
        assert!(!should_upgrade_embedded_group_binding(
            &mk_rec("2.0.0", MINIAPP_BINDING_APPROVED, ""),
            "2.0.0"
        ));
        // Explicit package_path or non-approved binding is untouched
        assert!(!should_upgrade_embedded_group_binding(
            &mk_rec("1.0.0", MINIAPP_BINDING_APPROVED, "C:\\pkg.teza-app"),
            "2.0.0"
        ));
        assert!(!should_upgrade_embedded_group_binding(
            &mk_rec("1.0.0", MINIAPP_BINDING_PENDING, ""),
            "2.0.0"
        ));
    }

    #[test]
    fn zalo_native_cache_clears_on_logout_and_excludes_recalled_messages() {
        let root = std::env::temp_dir().join(format!(
            "teza_miniapp_zalo_cache_{}_{}",
            std::process::id(),
            chrono_now_ms()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();

        let mgr = MiniAppManager::new(&root);
        let gid = "g_native_1";
        let app_id = "vn.teza.overtime-register";

        let ev1 = GroupDbEvent {
            event_id: "ev_1001".into(),
            group_id: gid.into(),
            app_id: app_id.into(),
            collection: "entries".into(),
            record_id: "rec_1".into(),
            op: GroupDbOperation::Put,
            actor_uid: "u1".into(),
            actor_name: "An".into(),
            ts_ms: 1_700_000_001_000,
            payload: Some(json!({ "hours": 2 })),
        };
        let encoded1 = encode_zalo_event_message(&ev1, Some("OT"), None).unwrap();

        let ev2 = GroupDbEvent {
            event_id: "ev_1002".into(),
            group_id: gid.into(),
            app_id: app_id.into(),
            collection: "entries".into(),
            record_id: "rec_2".into(),
            op: GroupDbOperation::Put,
            actor_uid: "u1".into(),
            actor_name: "An".into(),
            ts_ms: 1_700_000_002_000,
            payload: Some(json!({ "hours": 4 })),
        };
        let encoded2 = encode_zalo_event_message(&ev2, Some("OT"), None).unwrap();

        mgr.cache_zalo_native_event(
            gid,
            "u1",
            "An",
            &encoded1,
            ev1.ts_ms,
            Some("msg_recalled_1".into()),
            Some("cli_1".into()),
        );
        mgr.cache_zalo_native_event(
            gid,
            "u1",
            "An",
            &encoded2,
            ev2.ts_ms,
            Some("msg_live_2".into()),
            Some("cli_2".into()),
        );

        // Before recall, both cached events are present
        let before = mgr.collect_zalo_native_events(gid, app_id, &[]);
        assert_eq!(before.len(), 2);

        // Once SQLite marks msg_recalled_1 as recalled (even with scrubbed text), it MUST NOT resurrect!
        let recalled_row = MessageDto {
            msg_id: "msg_recalled_1".into(),
            cli_msg_id: Some("cli_1".into()),
            thread_id: gid.into(),
            sender_id: "u1".into(),
            sender_name: "An".into(),
            text: "Tin nhắn đã được thu hồi".into(),
            msg_type: "chat.text".into(),
            ts: ev1.ts_ms,
            is_outgoing: true,
            is_recalled: true,
            ..Default::default()
        };
        let after_recall = mgr.collect_zalo_native_events(gid, app_id, &[recalled_row]);
        assert_eq!(after_recall.len(), 1);
        assert_eq!(after_recall[0].event_id, "ev_1002");

        // Logout / clear_all_sessions clears all remaining cached events!
        mgr.clear_all_sessions();
        let after_logout = mgr.collect_zalo_native_events(gid, app_id, &[]);
        assert!(after_logout.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sanitize_png_filename_and_decode_validated_miniapp_png_enforce_safety() {
        assert_eq!(sanitize_png_filename(""), "teza-export.png");
        assert_eq!(
            sanitize_png_filename("../../Manpower:Daily*2026"),
            "Manpower_Daily_2026.png"
        );
        assert_eq!(
            sanitize_png_filename("report.PNG"),
            "report.PNG"
        );

        // Build a valid 2x1 RGBA PNG
        let mut png_bytes = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut png_bytes, 2, 1);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut writer = enc.write_header().unwrap();
            writer
                .write_image_data(&[255, 0, 0, 255, 0, 128, 255, 255])
                .unwrap();
        }
        let data_url = format!("data:image/png;base64,{}", B64_STANDARD.encode(&png_bytes));
        let decoded = decode_validated_miniapp_png(&data_url).unwrap();
        assert_eq!(decoded.width, 2);
        assert_eq!(decoded.height, 1);
        assert_eq!(decoded.rgba, vec![255, 0, 0, 255, 0, 128, 255, 255]);
        assert_eq!(decoded.png_bytes, png_bytes);

        // Also accepts RGB PNG and expands to opaque RGBA
        let mut rgb_png = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut rgb_png, 1, 1);
            enc.set_color(png::ColorType::Rgb);
            enc.set_depth(png::BitDepth::Eight);
            let mut writer = enc.write_header().unwrap();
            writer.write_image_data(&[10, 20, 30]).unwrap();
        }
        let decoded_rgb = decode_validated_miniapp_png(&B64_STANDARD.encode(&rgb_png)).unwrap();
        assert_eq!(decoded_rgb.width, 1);
        assert_eq!(decoded_rgb.height, 1);
        assert_eq!(decoded_rgb.rgba, vec![10, 20, 30, 255]);

        // Rejects SVG, empty, non-PNG data URLs, and corrupt bytes
        assert!(decode_validated_miniapp_png("").is_err());
        assert!(decode_validated_miniapp_png("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=").is_err());
        assert!(decode_validated_miniapp_png("data:image/jpeg;base64,/9j/4AAQ").is_err());
        assert!(decode_validated_miniapp_png("data:image/png;base64,not-a-png").is_err());
        assert!(decode_validated_miniapp_png(&format!(
            "data:image/png;base64,{}",
            B64_STANDARD.encode(b"<html>not png</html>")
        ))
        .is_err());
    }
}
