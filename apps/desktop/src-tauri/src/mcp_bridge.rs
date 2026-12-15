//! Built-in loopback MCP (Model Context Protocol, JSON-RPC 2.0 over HTTP/1.1) server
//! connecting ZeroClaw v0.9+ ACP sessions to Teza's encrypted SQLite store, Zalo session,
//! MediaVault, scheduler, and controlled Windows/Office system tools.
//!
//! Security & Architecture invariants:
//! - Binds **STRICTLY** to `127.0.0.1:0` (OS-assigned ephemeral loopback port).
//! - Requires per-launch CSPRNG 256-bit hex `Authorization: Bearer <token>` verified in constant time.
//! - DNS rebinding protection (`Host` must be `127.0.0.1:<port>` or `localhost:<port>`).
//! - Browser CSRF protection (rejects ANY `Origin` header and any `Sec-Fetch-Site` != `none`).
//! - Dynamic 2-axis tool exposure (`TezaAccessLevel` T0–T3 × `SystemAccessLevel` S0–S2).
//! - Interactive 1-click Approval Queue (`McpApprovalManager`) executed directly inside the bridge
//!   for `Supervised` tiers and high-risk destructive actions (`leave_group` / `kick_group_member`
//!   ALWAYS require per-action approval even in T3).
//! - Hard `forbidden_paths` protection blocking OS system folders, `~/.ssh`, `~/.gnupg`, `~/.aws`,
//!   `~/.config`, and Teza's private data directory (except `<data_dir>/ai_workspace`) even in S2.
//! - Active PowerShell process-tree tracking (`ActivePsTracker`) killed via `taskkill /F /T` on
//!   timeout, E-Stop, or graceful app shutdown.
//! - Zero direct references to `AppState` or `crate::clear_expired_session_for_app` inside code
//!   reachable from unit tests (uses `McpEventSink`, matching `local_api.rs`), keeping
//!   `cargo test -p litechat-desktop --lib` 100% native on Windows without loading `wry`.

use std::collections::{HashMap, HashSet, VecDeque};
use std::future::Future;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD as B64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch, Mutex, RwLock, Semaphore};
use tokio::task::JoinHandle;

use crate::commands::miniapps::{build_install_list, fork_miniapp_to_draft_core};
use crate::file_dialog;
use crate::miniapps::builtins::{get_builtin_miniapp, BUILTIN_MINIAPPS};
use crate::miniapps::drafts::{DraftWorkspace, ForkDraftOptions};
use crate::miniapps::drivers::{
    encode_zalo_approval_message, GroupAdminRoleSet, SharedFolderDriver,
};
use crate::miniapps::manifest::{MiniAppManifest, MiniAppPermission};
use crate::miniapps::package::{
    load_miniapp_from_dir, unpack_teza_app_bytes_to_dir, verify_sha256_hex,
};
use crate::miniapps::sdk_assets::SDK_SPEC_MARKDOWN;
use crate::scheduler::SchedulerHandle;
use zalo_core::ai::{
    local_iso_date_and_hhmm, managed_ai_workspace_dir, sanitize_obsidian_vault_path,
    sanitize_zeroclaw_allowed_roots, AiConfig, SystemAccessLevel, TezaAccessLevel,
    ZeroClawMcpBridgeConfig,
};
use zalo_core::chat::messaging;
use zalo_core::chat::parser::{
    canonicalize_reaction_emoji, clean_group_id, format_thread_preview, normalize_ts_ms,
};
use zalo_core::chat::threads;
use zalo_core::chat::{strip_vi_accents, FolderFilter, MessageDto, ThreadDto, ThreadKind};
use zalo_core::data_dir::StoragePaths;
use zalo_core::media_vault::{constant_time_eq, generate_protocol_token, MediaVault};
use zalo_core::session::{Session, SessionError};
use zalo_core::store::{
    MessageStore, MiniAppGroupBindingRecord, MiniAppInstallRecord, NewScheduledMessageInput,
    MEDIA_LOCAL_STATE_LOCAL, MINIAPP_BINDING_APPROVED, MINIAPP_BINDING_PENDING,
    MINIAPP_DRIVER_SHARED_FOLDER, MINIAPP_DRIVER_ZALO_NATIVE,
};

const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
const MCP_SERVER_NAME: &str = "teza";
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024; // 2 MiB
const MAX_HEADER_COUNT: usize = 64;
const REQUEST_READ_TIMEOUT: Duration = Duration::from_secs(10);
const RESPONSE_WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const SHUTDOWN_JOIN_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_CONCURRENT_CONNECTIONS: usize = 64;
const MAX_BEARER_TOKEN_BYTES: usize = 512;
const DEFAULT_APPROVAL_TIMEOUT_SECS: u64 = 180;
const MAX_AUDIT_ENTRIES: usize = 200;
const MAX_PS_COMMAND_BYTES: usize = 32 * 1024;
const MAX_PS_OUTPUT_BYTES: usize = 128 * 1024; // 128 KiB per stream
const MAX_WIN_READ_BYTES_DEFAULT: usize = 131_072;
const MAX_WIN_READ_BYTES_CAP: usize = 524_288;
const MAX_SCHEDULE_FUTURE_MS: i64 = 5 * 365 * 24 * 3_600 * 1_000;

const SINGLE_VALUE_SECURITY_HEADERS: [&str; 7] = [
    "host",
    "content-length",
    "sec-fetch-site",
    "origin",
    "authorization",
    "transfer-encoding",
    "x-teza-session-id",
];

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static MCP_SEQ: AtomicU64 = AtomicU64::new(1);

const TEZA_READ_TOOLS: [&str; 10] = [
    "get_account_info",
    "list_threads",
    "get_thread_details",
    "get_messages",
    "search_messages",
    "list_friends",
    "list_folders",
    "list_schedules",
    "export_attachment",
    "draft_message",
];

const TEZA_CONTROL_TOOLS: [&str; 11] = [
    "send_message",
    "send_attachment",
    "react_message",
    "recall_or_delete_message",
    "manage_thread_state",
    "pin_chat_message",
    "create_schedule",
    "manage_schedule",
    "create_poll",
    "create_reminder",
    "manage_social",
];

const SYSTEM_TOOLS: [&str; 6] = [
    "win_list_dir",
    "win_find_files",
    "win_read_file",
    "win_write_file",
    "win_run_powershell",
    "win_open_path",
];

const OBSIDIAN_TOOLS: [&str; 4] = [
    "obsidian_search_notes",
    "obsidian_read_note",
    "obsidian_write_note",
    "obsidian_append_daily_note",
];

const MINIAPP_DEV_TOOLS: [&str; 10] = [
    "miniapp_get_sdk_spec",
    "miniapp_list_installed",
    "miniapp_fork_to_draft",
    "miniapp_list_drafts",
    "miniapp_read_draft_file",
    "miniapp_write_draft_file",
    "miniapp_validate_draft",
    "miniapp_preview_draft",
    "miniapp_pack_and_install",
    "miniapp_submit_to_group",
];

// ============================================================================
// Public DTOs (Exact Contract with Frontend `aiPermissions.ts` & `bridge.ts`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiToolApprovalRequest {
    pub approval_id: String,
    pub session_id: String,
    pub tool_name: String,
    pub category: String,
    pub risk: String,
    pub title: String,
    pub summary: String,
    pub details: Value,
    pub created_ts: i64,
    pub timeout_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiToolApprovalResolvedEvent {
    pub approval_id: String,
    pub session_id: String,
    pub decision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiToolAuditEntry {
    pub id: String,
    pub ts: i64,
    pub session_id: String,
    pub tool_name: String,
    pub category: String,
    pub decision: String,
    pub ok: bool,
    pub summary: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiMcpStatusDto {
    pub running: bool,
    pub exposed_tools_count: usize,
    pub pending_approvals_count: usize,
    pub active_powershell_count: usize,
    pub workspace_dir: String,
    pub forbidden_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AiEmergencyStopResult {
    pub cancelled_approvals: usize,
    pub killed_processes: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalApprovalDecision {
    AllowOnce,
    AllowSession,
    Deny,
    Cancelled,
    Timeout,
}

// ============================================================================
// Event Sink & Dependency Bundle (Zero `AppState` / `wry` coupling in tests)
// ============================================================================

type EventEmitFn = dyn Fn(&str, Value) + Send + Sync;
type SessionExpiredFn =
    dyn Fn(String) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync;
type GDriveNotifyFn = dyn Fn() + Send + Sync;

#[derive(Clone)]
pub struct McpEventSink {
    emit_fn: Arc<EventEmitFn>,
    expire_session_fn: Option<Arc<SessionExpiredFn>>,
    gdrive_notify_fn: Option<Arc<GDriveNotifyFn>>,
}

impl McpEventSink {
    pub fn from_app(app: AppHandle, gdrive_notify: Arc<GDriveNotifyFn>) -> Self {
        let app_for_emit = app.clone();
        let app_for_expire = app;
        Self {
            emit_fn: Arc::new(move |event, payload| {
                let _ = app_for_emit.emit(event, payload);
            }),
            expire_session_fn: Some(Arc::new(move |reason| {
                let app_handle = app_for_expire.clone();
                Box::pin(async move {
                    crate::clear_expired_session_for_app(&app_handle, reason, true).await;
                })
            })),
            gdrive_notify_fn: Some(gdrive_notify),
        }
    }

    #[cfg(test)]
    pub fn capture(buf: Arc<std::sync::Mutex<Vec<(String, Value)>>>) -> Self {
        Self {
            emit_fn: Arc::new(move |event, payload| {
                if let Ok(mut guard) = buf.lock() {
                    guard.push((event.to_string(), payload));
                }
            }),
            expire_session_fn: None,
            gdrive_notify_fn: None,
        }
    }

    fn emit_json<T: Serialize>(&self, event: &str, payload: &T) {
        if let Ok(val) = serde_json::to_value(payload) {
            (self.emit_fn)(event, val);
        }
    }

    async fn clear_expired_session(&self, reason: String) {
        if let Some(ref handler) = self.expire_session_fn {
            (handler)(reason).await;
        }
    }

    fn notify_gdrive_sync(&self) {
        if let Some(ref f) = self.gdrive_notify_fn {
            (f)();
        }
    }
}

#[derive(Clone)]
pub struct McpBridgeDeps {
    pub session: Arc<Mutex<Session>>,
    pub store: Arc<Mutex<MessageStore>>,
    pub media_vault: Arc<RwLock<Arc<MediaVault>>>,
    pub ai_config: Arc<Mutex<AiConfig>>,
    pub active_thread_id: Arc<Mutex<Option<String>>>,
    pub scheduler: SchedulerHandle,
}

// ============================================================================
// Approval Manager (`McpApprovalManager`)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ApprovalOutcome {
    Auto,
    AllowOnce,
    AllowSession,
    Deny,
    Timeout,
    Cancelled,
}

impl ApprovalOutcome {
    fn audit_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::AllowOnce => "allow_once",
            Self::AllowSession => "allow_session",
            Self::Deny => "deny",
            Self::Timeout => "timeout",
            Self::Cancelled => "cancelled",
        }
    }

    fn is_allowed(self) -> bool {
        matches!(self, Self::Auto | Self::AllowOnce | Self::AllowSession)
    }
}

struct PendingApproval {
    tx: oneshot::Sender<ApprovalOutcome>,
    session_id: String,
    risk: String,
    grant_key: String,
}

pub struct McpApprovalManager {
    pending: std::sync::Mutex<HashMap<String, PendingApproval>>,
    session_grants: std::sync::Mutex<HashSet<(String, String)>>,
    timeout_secs: u64,
}

impl McpApprovalManager {
    fn new(timeout_secs: u64) -> Self {
        Self {
            pending: std::sync::Mutex::new(HashMap::new()),
            session_grants: std::sync::Mutex::new(HashSet::new()),
            timeout_secs: timeout_secs.max(1),
        }
    }

    fn pending_count(&self) -> usize {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len()
    }

    fn clear_session_grants(&self) {
        self.session_grants
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }

    fn is_high_risk_or_destructive(risk: &str, tool_name: &str, grant_key: &str) -> bool {
        risk.eq_ignore_ascii_case("high")
            || matches!(
                tool_name,
                "leave_group"
                    | "kick_group_member"
                    | "kick_member"
                    | "miniapp_pack_and_install"
                    | "miniapp_submit_to_group"
            )
            || grant_key.ends_with(":leave_group")
            || grant_key.ends_with(":kick_group_member")
            || grant_key.starts_with("miniapp_pack_and_install")
            || grant_key.starts_with("miniapp_submit_to_group")
    }

    #[allow(clippy::too_many_arguments)]
    async fn request_approval(
        &self,
        sink: &McpEventSink,
        session_id: &str,
        tool_name: &str,
        grant_key: &str,
        category: &str,
        risk: &str,
        title: String,
        summary: String,
        details: Value,
    ) -> ApprovalOutcome {
        let high_risk = Self::is_high_risk_or_destructive(risk, tool_name, grant_key);
        if !high_risk {
            let grants = self
                .session_grants
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if grants.contains(&(session_id.to_string(), grant_key.to_string())) {
                return ApprovalOutcome::AllowSession;
            }
        }

        let created_ts = now_ms();
        let seq = MCP_SEQ.fetch_add(1, Ordering::Relaxed);
        let approval_id = format!("apr-{created_ts}-{seq}");
        let (tx, rx) = oneshot::channel::<ApprovalOutcome>();

        struct PendingApprovalCleanupGuard<'a> {
            pending: &'a std::sync::Mutex<HashMap<String, PendingApproval>>,
            sink: &'a McpEventSink,
            approval_id: Option<String>,
        }

        impl PendingApprovalCleanupGuard<'_> {
            fn disarm(&mut self) {
                self.approval_id = None;
            }
        }

        impl Drop for PendingApprovalCleanupGuard<'_> {
            fn drop(&mut self) {
                let Some(approval_id) = self.approval_id.take() else {
                    return;
                };
                let removed = {
                    let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
                    map.remove(&approval_id)
                };
                if let Some(entry) = removed {
                    self.sink.emit_json(
                        "core://ai-tool-approval-resolved",
                        &AiToolApprovalResolvedEvent {
                            approval_id,
                            session_id: entry.session_id,
                            decision: "cancelled".to_string(),
                        },
                    );
                }
            }
        }

        {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.insert(
                approval_id.clone(),
                PendingApproval {
                    tx,
                    session_id: session_id.to_string(),
                    risk: risk.to_string(),
                    grant_key: grant_key.to_string(),
                },
            );
        }

        let mut cleanup_guard = PendingApprovalCleanupGuard {
            pending: &self.pending,
            sink,
            approval_id: Some(approval_id.clone()),
        };

        let payload = AiToolApprovalRequest {
            approval_id: approval_id.clone(),
            session_id: session_id.to_string(),
            tool_name: tool_name.to_string(),
            category: category.to_string(),
            risk: risk.to_string(),
            title,
            summary,
            details,
            created_ts,
            timeout_secs: self.timeout_secs,
        };
        sink.emit_json("core://ai-tool-approval", &payload);

        let wait_res = tokio::time::timeout(Duration::from_secs(self.timeout_secs), rx).await;
        cleanup_guard.disarm();
        match wait_res {
            Ok(Ok(decision)) => decision,
            Ok(Err(_)) => ApprovalOutcome::Cancelled,
            Err(_) => {
                let removed = {
                    let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
                    map.remove(&approval_id)
                };
                if let Some(entry) = removed {
                    sink.emit_json(
                        "core://ai-tool-approval-resolved",
                        &AiToolApprovalResolvedEvent {
                            approval_id,
                            session_id: entry.session_id,
                            decision: "timeout".to_string(),
                        },
                    );
                }
                ApprovalOutcome::Timeout
            }
        }
    }

    fn resolve_approval(
        &self,
        sink: Option<&McpEventSink>,
        approval_id: &str,
        decision: &str,
    ) -> bool {
        let normalized = decision.trim().to_ascii_lowercase();
        let requested = match normalized.as_str() {
            "allow_once" => ApprovalOutcome::AllowOnce,
            "allow_session" => ApprovalOutcome::AllowSession,
            "deny" => ApprovalOutcome::Deny,
            _ => return false,
        };

        let entry = {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(approval_id.trim())
        };
        let Some(entry) = entry else {
            return false;
        };

        // Never allow `allow_session` escalation on high-risk or destructive operations.
        let effective = if requested == ApprovalOutcome::AllowSession
            && Self::is_high_risk_or_destructive(&entry.risk, "", &entry.grant_key)
        {
            ApprovalOutcome::AllowOnce
        } else {
            requested
        };

        if effective == ApprovalOutcome::AllowSession {
            let mut grants = self
                .session_grants
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            grants.insert((entry.session_id.clone(), entry.grant_key.clone()));
        }

        if let Some(s) = sink {
            s.emit_json(
                "core://ai-tool-approval-resolved",
                &AiToolApprovalResolvedEvent {
                    approval_id: approval_id.trim().to_string(),
                    session_id: entry.session_id.clone(),
                    decision: effective.audit_str().to_string(),
                },
            );
        }

        let _ = entry.tx.send(effective);
        true
    }

    fn cancel_session_approvals(
        &self,
        sink: Option<&McpEventSink>,
        session_id: &str,
        clear_grants: bool,
    ) -> usize {
        let clean_sid = session_id.trim();
        let removed: Vec<(String, PendingApproval)> = {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            let keys: Vec<String> = map
                .iter()
                .filter(|(_, entry)| entry.session_id == clean_sid)
                .map(|(k, _)| k.clone())
                .collect();
            keys.into_iter()
                .filter_map(|k| map.remove(&k).map(|v| (k, v)))
                .collect()
        };
        if clear_grants {
            let mut grants = self
                .session_grants
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            grants.retain(|(sid, _)| sid != clean_sid);
        }
        let count = removed.len();
        for (approval_id, entry) in removed {
            if let Some(s) = sink {
                s.emit_json(
                    "core://ai-tool-approval-resolved",
                    &AiToolApprovalResolvedEvent {
                        approval_id,
                        session_id: entry.session_id,
                        decision: "cancelled".to_string(),
                    },
                );
            }
            let _ = entry.tx.send(ApprovalOutcome::Cancelled);
        }
        count
    }

    fn cancel_all_approvals(&self, sink: Option<&McpEventSink>) -> usize {
        let drained: Vec<(String, PendingApproval)> = {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.drain().collect()
        };
        let count = drained.len();
        for (approval_id, entry) in drained {
            if let Some(s) = sink {
                s.emit_json(
                    "core://ai-tool-approval-resolved",
                    &AiToolApprovalResolvedEvent {
                        approval_id,
                        session_id: entry.session_id,
                        decision: "cancelled".to_string(),
                    },
                );
            }
            let _ = entry.tx.send(ApprovalOutcome::Cancelled);
        }
        count
    }
}

// ============================================================================
// Active PowerShell Process Tree Tracker (`ActivePsTracker`)
// ============================================================================

struct ActivePsTracker {
    pids: std::sync::Mutex<HashSet<u32>>,
    estop_tx: watch::Sender<u64>,
}

impl ActivePsTracker {
    fn new() -> Self {
        let (estop_tx, _) = watch::channel(0u64);
        Self {
            pids: std::sync::Mutex::new(HashSet::new()),
            estop_tx,
        }
    }

    fn register(&self, pid: u32) {
        self.pids
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(pid);
    }

    fn unregister(&self, pid: u32) {
        self.pids
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&pid);
    }

    fn count(&self) -> usize {
        self.pids.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    fn subscribe_estop(&self) -> watch::Receiver<u64> {
        self.estop_tx.subscribe()
    }

    async fn kill_all_processes(&self) -> usize {
        let next = self.estop_tx.borrow().wrapping_add(1);
        let _ = self.estop_tx.send(next);
        let pids: Vec<u32> = {
            let mut set = self.pids.lock().unwrap_or_else(|e| e.into_inner());
            set.drain().collect()
        };
        let count = pids.len();
        if count > 0 {
            let _ = tokio::task::spawn_blocking(move || {
                for pid in pids {
                    kill_process_tree_sync(pid);
                }
            })
            .await;
        }
        count
    }
}

struct TrackedPidGuard {
    tracker: Arc<ActivePsTracker>,
    pid: u32,
}

impl TrackedPidGuard {
    fn new(tracker: Arc<ActivePsTracker>, pid: u32) -> Self {
        tracker.register(pid);
        Self { tracker, pid }
    }
}

impl Drop for TrackedPidGuard {
    fn drop(&mut self) {
        self.tracker.unregister(self.pid);
    }
}

/// RAII guard that kills the entire spawned PowerShell process tree if dropped
/// before being explicitly disarmed (e.g. when a client HTTP disconnect drops
/// the tool-call future mid-flight).
struct ProcessTreeKillGuard {
    pid: u32,
    armed: AtomicBool,
}

impl ProcessTreeKillGuard {
    fn new(pid: u32) -> Self {
        Self {
            pid,
            armed: AtomicBool::new(pid != 0),
        }
    }

    fn disarm(&self) {
        self.armed.store(false, Ordering::Release);
    }
}

impl Drop for ProcessTreeKillGuard {
    fn drop(&mut self) {
        if self.armed.swap(false, Ordering::AcqRel) && self.pid != 0 {
            kill_process_tree_sync(self.pid);
        }
    }
}

fn kill_process_tree_sync(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let taskkill_path = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .map(|r| r.join("System32").join("taskkill.exe"))
            .filter(|p| p.is_file())
            .unwrap_or_else(|| PathBuf::from("taskkill.exe"));
        let _ = std::process::Command::new(taskkill_path)
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

// ============================================================================
// TezaMcpBridge Manager
// ============================================================================

struct RunningMcpServer {
    shutdown_tx: watch::Sender<bool>,
    join_handle: JoinHandle<()>,
    bound_addr: SocketAddr,
    sink: McpEventSink,
}

pub struct TezaMcpBridge {
    paths: StoragePaths,
    bearer_token: String,
    runtime: Arc<Mutex<Option<RunningMcpServer>>>,
    bound_port: Arc<AtomicU16>,
    lifecycle_lock: Arc<Mutex<()>>,
    approvals: Arc<McpApprovalManager>,
    ps_tracker: Arc<ActivePsTracker>,
    audit_log: Arc<std::sync::Mutex<VecDeque<AiToolAuditEntry>>>,
    active_session_id: Arc<std::sync::Mutex<String>>,
}

impl TezaMcpBridge {
    pub fn new(paths: StoragePaths) -> Self {
        Self::new_with_approval_timeout(paths, DEFAULT_APPROVAL_TIMEOUT_SECS)
    }

    fn new_with_approval_timeout(paths: StoragePaths, approval_timeout_secs: u64) -> Self {
        let bearer_token = generate_protocol_token().unwrap_or_else(|_| {
            // Fallback CSPRNG-free emergency token should never be reached on Windows/Unix.
            let t = now_ms();
            let s = MCP_SEQ.fetch_add(1, Ordering::Relaxed);
            format!("{t:032x}{s:032x}")
        });
        Self {
            paths,
            bearer_token,
            runtime: Arc::new(Mutex::new(None)),
            bound_port: Arc::new(AtomicU16::new(0)),
            lifecycle_lock: Arc::new(Mutex::new(())),
            approvals: Arc::new(McpApprovalManager::new(approval_timeout_secs)),
            ps_tracker: Arc::new(ActivePsTracker::new()),
            audit_log: Arc::new(std::sync::Mutex::new(VecDeque::with_capacity(
                MAX_AUDIT_ENTRIES,
            ))),
            active_session_id: Arc::new(std::sync::Mutex::new("default".to_string())),
        }
    }

    pub async fn start_with_app(
        &self,
        app: AppHandle,
        gdrive_notify: Arc<GDriveNotifyFn>,
        deps: McpBridgeDeps,
    ) -> Result<SocketAddr, String> {
        let sink = McpEventSink::from_app(app, gdrive_notify);
        self.start_with_sink(sink, deps).await
    }

    pub async fn start_with_sink(
        &self,
        sink: McpEventSink,
        deps: McpBridgeDeps,
    ) -> Result<SocketAddr, String> {
        let _lc = self.lifecycle_lock.lock().await;
        {
            let mut rt = self.runtime.lock().await;
            if let Some(srv) = rt.as_ref() {
                if !srv.join_handle.is_finished() {
                    self.bound_port.store(srv.bound_addr.port(), Ordering::SeqCst);
                    return Ok(srv.bound_addr);
                }
                rt.take();
                self.bound_port.store(0, Ordering::SeqCst);
            }
        }

        let bind_addr = SocketAddr::from((Ipv4Addr::LOCALHOST, 0));
        let listener = TcpListener::bind(bind_addr)
            .await
            .map_err(|e| format!("Không thể khởi chạy Teza MCP Bridge trên loopback: {e}"))?;
        let actual_addr = listener
            .local_addr()
            .map_err(|e| format!("Không đọc được địa chỉ cục bộ Teza MCP Bridge: {e}"))?;
        debug_assert!(actual_addr.ip().is_loopback());

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let ctx = Arc::new(McpServerContext {
            bound_port: actual_addr.port(),
            bearer_token: self.bearer_token.clone(),
            paths: self.paths.clone(),
            workspace_dir: managed_ai_workspace_dir(&self.paths.root),
            deps,
            sink: sink.clone(),
            approvals: self.approvals.clone(),
            ps_tracker: self.ps_tracker.clone(),
            audit_log: self.audit_log.clone(),
            active_session_id: self.active_session_id.clone(),
        });
        let conn_limit = Arc::new(Semaphore::new(MAX_CONCURRENT_CONNECTIONS));

        let join_handle = tokio::spawn(async move {
            loop {
                tokio::select! {
                    changed = shutdown_rx.changed() => {
                        if changed.is_err() || *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accepted = listener.accept() => {
                        let (stream, peer) = match accepted {
                            Ok(pair) => pair,
                            Err(err) => {
                                eprintln!("[teza][mcp-bridge] accept error: {err}");
                                tokio::time::sleep(Duration::from_millis(50)).await;
                                continue;
                            }
                        };
                        if !peer.ip().is_loopback() {
                            drop(stream);
                            continue;
                        }
                        let Ok(permit) = conn_limit.clone().try_acquire_owned() else {
                            let mut busy_stream = stream;
                            let resp = HttpResponse::json(
                                503,
                                &json!({ "error": "server_busy", "message": "Too many concurrent MCP requests" }),
                            );
                            let _ = write_http_response(&mut busy_stream, &resp).await;
                            continue;
                        };
                        let ctx_conn = ctx.clone();
                        tokio::spawn(async move {
                            let _permit = permit;
                            handle_mcp_connection(stream, ctx_conn).await;
                        });
                    }
                }
            }
            drop(listener);
        });

        self.bound_port.store(actual_addr.port(), Ordering::SeqCst);
        *self.runtime.lock().await = Some(RunningMcpServer {
            shutdown_tx,
            join_handle,
            bound_addr: actual_addr,
            sink,
        });

        Ok(actual_addr)
    }

    pub async fn stop(&self) {
        let _lc = self.lifecycle_lock.lock().await;
        let running = { self.runtime.lock().await.take() };
        self.bound_port.store(0, Ordering::SeqCst);
        let sink = running.as_ref().map(|r| r.sink.clone());
        self.approvals.cancel_all_approvals(sink.as_ref());
        self.approvals.clear_session_grants();
        let _ = self.ps_tracker.kill_all_processes().await;
        if let Some(mut srv) = running {
            let _ = srv.shutdown_tx.send(true);
            if tokio::time::timeout(SHUTDOWN_JOIN_TIMEOUT, &mut srv.join_handle)
                .await
                .is_err()
            {
                srv.join_handle.abort();
                let _ = srv.join_handle.await;
            }
        }
    }

    pub fn set_active_session_id(&self, session_id: &str) {
        let clean = session_id.trim();
        let mut guard = self
            .active_session_id
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *guard = if clean.is_empty() {
            "default".to_string()
        } else {
            clean.to_string()
        };
    }

    /// Build a session-scoped MCP endpoint URL (`http://127.0.0.1:{port}/mcp/{encoded_session_id}`)
    /// so concurrent ACP/scheduled AI sessions never race on mutable global `active_session_id`.
    pub fn mcp_url_for_session(&self, session_id: &str) -> String {
        let port = self.bound_port.load(Ordering::SeqCst);
        build_mcp_session_url(port, session_id)
    }

    pub async fn endpoint_config_for_session(
        &self,
        cfg: &AiConfig,
        session_id: &str,
    ) -> Option<ZeroClawMcpBridgeConfig> {
        let exposed = exposed_tool_names_for_config(cfg);
        if exposed.is_empty() {
            return None;
        }
        let addr = {
            let mut rt = self.runtime.lock().await;
            match rt.as_ref() {
                Some(srv) if !srv.join_handle.is_finished() => srv.bound_addr,
                Some(_) => {
                    rt.take();
                    self.bound_port.store(0, Ordering::SeqCst);
                    return None;
                }
                None => return None,
            }
        };
        Some(ZeroClawMcpBridgeConfig {
            url: build_mcp_session_url(addr.port(), session_id),
            bearer_token: self.bearer_token.clone(),
            exposed_tool_names: exposed,
            workspace_dir: managed_ai_workspace_dir(&self.paths.root),
            teza_data_root: self.paths.root.clone(),
        })
    }

    pub async fn endpoint_config_for(&self, cfg: &AiConfig) -> Option<ZeroClawMcpBridgeConfig> {
        self.endpoint_config_for_session(cfg, "").await
    }

    pub async fn resolve_approval(&self, approval_id: &str, decision: &str) -> bool {
        let sink = {
            let rt = self.runtime.lock().await;
            rt.as_ref().map(|r| r.sink.clone())
        };
        self.approvals
            .resolve_approval(sink.as_ref(), approval_id, decision)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn request_external_approval(
        &self,
        session_id: &str,
        tool_name: &str,
        grant_key: &str,
        category: &str,
        risk: &str,
        title: String,
        summary: String,
        details: Value,
    ) -> ExternalApprovalDecision {
        let clean_sid = {
            let trimmed = session_id.trim();
            if trimmed.is_empty() {
                self.active_session_id
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone()
            } else {
                trimmed.to_string()
            }
        };
        let clean_tool = {
            let trimmed = tool_name.trim();
            if trimmed.is_empty() {
                "external_tool"
            } else {
                trimmed
            }
        };
        let clean_grant_key = {
            let trimmed = grant_key.trim();
            if trimmed.is_empty() {
                clean_tool
            } else {
                trimmed
            }
        };
        let clean_category = if category.trim().eq_ignore_ascii_case("teza") {
            "teza"
        } else {
            "system"
        };
        let clean_risk = if risk.trim().eq_ignore_ascii_case("high") {
            "high"
        } else {
            "medium"
        };
        let normalized_details = match details {
            Value::Object(_) => details,
            Value::Null => json!({}),
            other => json!({ "value": other }),
        };

        let sink = {
            let rt = self.runtime.lock().await;
            rt.as_ref().map(|r| r.sink.clone())
        };
        let Some(sink) = sink else {
            push_audit_entry(
                &self.audit_log,
                &clean_sid,
                clean_tool,
                clean_category,
                "deny",
                false,
                summary,
                Some("Teza MCP Bridge chưa sẵn sàng để hiển thị hộp thoại duyệt.".to_string()),
            );
            return ExternalApprovalDecision::Cancelled;
        };

        let outcome = self
            .approvals
            .request_approval(
                &sink,
                &clean_sid,
                clean_tool,
                clean_grant_key,
                clean_category,
                clean_risk,
                title,
                summary.clone(),
                normalized_details,
            )
            .await;

        let (decision, audit_decision, ok, error) = match outcome {
            ApprovalOutcome::Auto | ApprovalOutcome::AllowOnce => (
                ExternalApprovalDecision::AllowOnce,
                "allow_once",
                true,
                None,
            ),
            ApprovalOutcome::AllowSession => (
                ExternalApprovalDecision::AllowSession,
                "allow_session",
                true,
                None,
            ),
            ApprovalOutcome::Deny => (
                ExternalApprovalDecision::Deny,
                "deny",
                false,
                Some("Người dùng đã từ chối hành động này.".to_string()),
            ),
            ApprovalOutcome::Cancelled => (
                ExternalApprovalDecision::Cancelled,
                "deny",
                false,
                Some("Hành động đã bị hủy bởi E-Stop, hủy phiên hoặc đăng xuất.".to_string()),
            ),
            ApprovalOutcome::Timeout => (
                ExternalApprovalDecision::Timeout,
                "timeout",
                false,
                Some(format!(
                    "Hết thời gian chờ duyệt ({}s), hành động đã bị hủy.",
                    self.approvals.timeout_secs
                )),
            ),
        };

        push_audit_entry(
            &self.audit_log,
            &clean_sid,
            clean_tool,
            clean_category,
            audit_decision,
            ok,
            summary,
            error,
        );

        decision
    }

    pub async fn emergency_stop(&self) -> AiEmergencyStopResult {
        let sink = {
            let rt = self.runtime.lock().await;
            rt.as_ref().map(|r| r.sink.clone())
        };
        let cancelled_approvals = self.approvals.cancel_all_approvals(sink.as_ref());
        self.approvals.clear_session_grants();
        let killed_processes = self.ps_tracker.kill_all_processes().await;
        AiEmergencyStopResult {
            cancelled_approvals,
            killed_processes,
        }
    }

    pub async fn reset_for_logout(&self) {
        let sink = {
            let rt = self.runtime.lock().await;
            rt.as_ref().map(|r| r.sink.clone())
        };
        self.approvals.cancel_all_approvals(sink.as_ref());
        self.approvals.clear_session_grants();
        let _ = self.ps_tracker.kill_all_processes().await;
    }

    #[allow(dead_code)]
    pub async fn clear_session_grants(&self) {
        self.approvals.clear_session_grants();
    }

    pub async fn cancel_session_approvals(&self, session_id: &str, clear_grants: bool) -> usize {
        let sink = {
            let rt = self.runtime.lock().await;
            rt.as_ref().map(|r| r.sink.clone())
        };
        self.approvals
            .cancel_session_approvals(sink.as_ref(), session_id, clear_grants)
    }

    pub fn list_audit_logs(&self, limit: Option<usize>) -> Vec<AiToolAuditEntry> {
        let capped = limit.unwrap_or(100).clamp(1, MAX_AUDIT_ENTRIES);
        let guard = self.audit_log.lock().unwrap_or_else(|e| e.into_inner());
        guard.iter().rev().take(capped).cloned().collect()
    }

    pub async fn status(&self, cfg: &AiConfig) -> AiMcpStatusDto {
        let server_running = {
            let mut rt = self.runtime.lock().await;
            match rt.as_ref() {
                Some(srv) if !srv.join_handle.is_finished() => true,
                Some(_) => {
                    rt.take();
                    false
                }
                None => false,
            }
        };
        let exposed = exposed_tool_names_for_config(cfg);
        let active = server_running && !exposed.is_empty();
        let workspace_dir = file_dialog::normalize_os_display_path(&managed_ai_workspace_dir(
            &self.paths.root,
        ))
        .to_string_lossy()
        .into_owned();
        AiMcpStatusDto {
            running: active,
            exposed_tools_count: if active { exposed.len() } else { 0 },
            pending_approvals_count: self.approvals.pending_count(),
            active_powershell_count: self.ps_tracker.count(),
            workspace_dir,
            forbidden_paths: forbidden_paths_display(&self.paths.root),
        }
    }

    #[cfg(test)]
    fn bearer_token_for_test(&self) -> &str {
        &self.bearer_token
    }
}

#[allow(clippy::too_many_arguments)]
fn push_audit_entry(
    audit_log: &std::sync::Mutex<VecDeque<AiToolAuditEntry>>,
    session_id: &str,
    tool_name: &str,
    category: &str,
    decision: &str,
    ok: bool,
    summary: String,
    error: Option<String>,
) {
    let ts = now_ms();
    let seq = MCP_SEQ.fetch_add(1, Ordering::Relaxed);
    let entry = AiToolAuditEntry {
        id: format!("aud-{ts}-{seq}"),
        ts,
        session_id: session_id.to_string(),
        tool_name: tool_name.to_string(),
        category: category.to_string(),
        decision: decision.to_string(),
        ok,
        summary: truncate_chars(&summary, 280),
        error: error.map(|e| truncate_chars(&e, 320)),
    };
    let mut guard = audit_log.lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() >= MAX_AUDIT_ENTRIES {
        guard.pop_front();
    }
    guard.push_back(entry);
}

struct McpServerContext {
    bound_port: u16,
    bearer_token: String,
    paths: StoragePaths,
    workspace_dir: PathBuf,
    deps: McpBridgeDeps,
    sink: McpEventSink,
    approvals: Arc<McpApprovalManager>,
    ps_tracker: Arc<ActivePsTracker>,
    audit_log: Arc<std::sync::Mutex<VecDeque<AiToolAuditEntry>>>,
    active_session_id: Arc<std::sync::Mutex<String>>,
}

impl McpServerContext {
    fn current_session_id(&self) -> String {
        self.active_session_id
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    #[allow(clippy::too_many_arguments)]
    fn record_audit(
        &self,
        session_id: &str,
        tool_name: &str,
        category: &str,
        decision: &str,
        ok: bool,
        summary: String,
        error: Option<String>,
    ) {
        push_audit_entry(
            &self.audit_log,
            session_id,
            tool_name,
            category,
            decision,
            ok,
            summary,
            error,
        );
    }
}

// ============================================================================
// Tool Exposure Matrix & Schemas (26 Tools)
// ============================================================================

pub fn exposed_tool_names_for(
    teza: TezaAccessLevel,
    system: SystemAccessLevel,
) -> Vec<String> {
    let mut out = Vec::with_capacity(30);
    match teza {
        TezaAccessLevel::Isolated => {}
        TezaAccessLevel::ReadOnly => {
            out.extend(TEZA_READ_TOOLS.iter().map(|s| (*s).to_string()));
        }
        TezaAccessLevel::Supervised | TezaAccessLevel::Autonomous => {
            out.extend(TEZA_READ_TOOLS.iter().map(|s| (*s).to_string()));
            out.extend(TEZA_CONTROL_TOOLS.iter().map(|s| (*s).to_string()));
        }
    }
    match system {
        SystemAccessLevel::Safe => {}
        SystemAccessLevel::Supervised | SystemAccessLevel::Full => {
            out.extend(SYSTEM_TOOLS.iter().map(|s| (*s).to_string()));
        }
    }
    out
}

pub fn exposed_tool_names_for_config(cfg: &AiConfig) -> Vec<String> {
    let mut out = exposed_tool_names_for(cfg.teza_access_level, cfg.system_access_level);
    if !sanitize_obsidian_vault_path(&cfg.obsidian_vault_path).is_empty() {
        out.extend(OBSIDIAN_TOOLS.iter().map(|s| (*s).to_string()));
    }
    if cfg.allow_miniapp_builder {
        out.extend(MINIAPP_DEV_TOOLS.iter().map(|s| (*s).to_string()));
    }
    out
}

fn tool_category(tool_name: &str) -> &'static str {
    if SYSTEM_TOOLS.contains(&tool_name) || OBSIDIAN_TOOLS.contains(&tool_name) {
        "system"
    } else {
        "teza"
    }
}

fn is_tool_exposed_for_config(tool_name: &str, cfg: &AiConfig) -> bool {
    if OBSIDIAN_TOOLS.contains(&tool_name) {
        return !sanitize_obsidian_vault_path(&cfg.obsidian_vault_path).is_empty();
    }
    if MINIAPP_DEV_TOOLS.contains(&tool_name) {
        return cfg.allow_miniapp_builder;
    }
    is_tool_exposed(tool_name, cfg.teza_access_level, cfg.system_access_level)
}

fn is_tool_exposed(tool_name: &str, teza: TezaAccessLevel, system: SystemAccessLevel) -> bool {
    if TEZA_READ_TOOLS.contains(&tool_name) {
        return teza != TezaAccessLevel::Isolated;
    }
    if TEZA_CONTROL_TOOLS.contains(&tool_name) {
        return matches!(teza, TezaAccessLevel::Supervised | TezaAccessLevel::Autonomous);
    }
    if SYSTEM_TOOLS.contains(&tool_name) {
        return matches!(system, SystemAccessLevel::Supervised | SystemAccessLevel::Full);
    }
    false
}

fn build_tool_schema(name: &str) -> Value {
    let (description, schema) = match name {
        // ---- Group A: Teza Read & Draft (T1+) ----
        "get_account_info" => (
            "Get current Teza account profile, authentication state, active conversation ID, total conversations, and unread counts.",
            json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        ),
        "list_threads" => (
            "List Teza conversations (direct friends, groups, Cloud) with optional kind, unread_only, query, and limit filters.",
            json!({
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["all", "direct", "group", "cloud"] },
                    "unread_only": { "type": "boolean" },
                    "query": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200 }
                }
            }),
        ),
        "get_thread_details" => (
            "Get metadata, pinned messages, shared media/files/links, and group members (for group chats) of a conversation.",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string", "description": "Conversation ID" }
                },
                "required": ["thread_id"]
            }),
        ),
        "get_messages" => (
            "Read decrypted chat message history of a Teza conversation.",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 150 },
                    "before_ts": { "type": "integer", "description": "Optional epoch timestamp (ms) cursor to load older messages" },
                    "include_recalled": { "type": "boolean", "description": "Include locally archived recalled messages (default: false)" }
                },
                "required": ["thread_id"]
            }),
        ),
        "search_messages" => (
            "Accent-insensitive FTS5 full-text search across decrypted Teza messages (supports Vietnamese and Korean Choseong) plus matching threads.",
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "thread_id": { "type": "string", "description": "Optional thread ID to restrict message search" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 },
                    "include_recalled": { "type": "boolean", "description": "Include locally archived recalled messages (default: false)" }
                },
                "required": ["query"]
            }),
        ),
        "list_friends" => (
            "List direct contacts/friends from Teza and optionally live incoming/outgoing friend requests.",
            json!({
                "type": "object",
                "properties": {
                    "include_requests": { "type": "boolean" }
                }
            }),
        ),
        "list_folders" => (
            "List custom chat folders configured in Teza.",
            json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        ),
        "list_schedules" => (
            "List scheduled outgoing messages (pending, missed, failed, sent, cancelled).",
            json!({
                "type": "object",
                "properties": {
                    "status": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200 }
                }
            }),
        ),
        "export_attachment" => (
            "Export a chat message attachment (e.g. .xlsx, .docx, .pdf, image) safely into the AI workspace folder so Windows/PowerShell tools can process it.",
            json!({
                "type": "object",
                "properties": {
                    "msg_id": { "type": "string" },
                    "thread_id": { "type": "string", "description": "Optional thread ID to speed up lookup" }
                },
                "required": ["msg_id"]
            }),
        ),
        "draft_message" => (
            "Pre-fill a draft message in Teza's chat composer without sending it.",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string" },
                    "text": { "type": "string" },
                    "open_thread": { "type": "boolean" }
                },
                "required": ["thread_id", "text"]
            }),
        ),

        // ---- Group B: Teza Control (T2+) ----
        "send_message" => (
            "Send a text message (optionally replying to a previous message) in a Teza conversation.",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string" },
                    "text": { "type": "string" },
                    "reply_to_msg_id": { "type": "string" }
                },
                "required": ["thread_id", "text"]
            }),
        ),
        "send_attachment" => (
            "Send a local file or image (no client-side size cap, outside forbidden system paths) to a Teza conversation.",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string" },
                    "file_path": { "type": "string" },
                    "caption": { "type": "string" }
                },
                "required": ["thread_id", "file_path"]
            }),
        ),
        "react_message" => (
            "Toggle an emoji reaction on a message in a Teza conversation.",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string" },
                    "msg_id": { "type": "string" },
                    "emoji": { "type": "string" }
                },
                "required": ["thread_id", "msg_id", "emoji"]
            }),
        ),
        "recall_or_delete_message" => (
            "Recall a sent message for everyone or delete a message locally.",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string" },
                    "msg_id": { "type": "string" },
                    "action": { "type": "string", "enum": ["recall", "delete_local"] }
                },
                "required": ["thread_id", "msg_id", "action"]
            }),
        ),
        "manage_thread_state" => (
            "Update local/UI state of a conversation: mark_read, mute, unmute, pin, unpin, archive, unarchive, or open_thread.",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string" },
                    "action": {
                        "type": "string",
                        "enum": ["mark_read", "mute", "unmute", "pin", "unpin", "archive", "unarchive", "open_thread"]
                    },
                    "mute_duration_secs": { "type": "integer", "minimum": 0 }
                },
                "required": ["thread_id", "action"]
            }),
        ),
        "pin_chat_message" => (
            "Pin or unpin a message in a Teza conversation.",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string" },
                    "msg_id": { "type": "string" },
                    "unpin": { "type": "boolean" }
                },
                "required": ["thread_id", "msg_id"]
            }),
        ),
        "create_schedule" => (
            "Schedule a future text/file message ('message') or recurring/one-off autonomous AI task ('ai_prompt') in Teza.",
            json!({
                "type": "object",
                "properties": {
                    "task_kind": { "type": "string", "enum": ["message", "ai_prompt"], "description": "Default 'message'. Use 'ai_prompt' to schedule an AI prompt run." },
                    "thread_id": { "type": "string", "description": "Required for 'message'; optional target conversation for 'ai_prompt'." },
                    "text": { "type": "string" },
                    "attachment_path": { "type": "string" },
                    "snapshot_attachment": { "type": "boolean", "description": "Default false (reads live file at send time). Set true to freeze a snapshot copy." },
                    "send_at_ts": { "type": "integer", "description": "Future Unix timestamp in ms or seconds" },
                    "recurrence": { "type": "string", "enum": ["once", "daily", "weekdays", "weekly", "monthly"] },
                    "misfire_policy": { "type": "string", "enum": ["ask", "skip", "send_on_resume"] }
                },
                "required": ["send_at_ts"]
            }),
        ),
        "manage_schedule" => (
            "Cancel, delete, or immediately trigger ('send_now') an existing scheduled message.",
            json!({
                "type": "object",
                "properties": {
                    "schedule_id": { "type": "string" },
                    "action": { "type": "string", "enum": ["cancel", "delete", "send_now"] }
                },
                "required": ["schedule_id", "action"]
            }),
        ),
        "create_poll" => (
            "Create a poll inside a Teza group conversation.",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string" },
                    "question": { "type": "string" },
                    "options": { "type": "array", "items": { "type": "string" }, "minItems": 2 },
                    "allow_multi_choices": { "type": "boolean" },
                    "allow_add_new_option": { "type": "boolean" },
                    "is_anonymous": { "type": "boolean" },
                    "expired_time_ms": { "type": "integer" }
                },
                "required": ["thread_id", "question", "options"]
            }),
        ),
        "create_reminder" => (
            "Create a scheduled reminder in a Teza conversation (must be at least 30s in the future).",
            json!({
                "type": "object",
                "properties": {
                    "thread_id": { "type": "string" },
                    "title": { "type": "string" },
                    "start_time_ms": { "type": "integer", "description": "Future Unix epoch timestamp in milliseconds" },
                    "repeat_mode": { "description": "0=none, 1=daily, 2=weekly, 3=monthly (or string)" }
                },
                "required": ["thread_id", "title", "start_time_ms"]
            }),
        ),
        "manage_social" => (
            "Lookup users by phone, manage friend requests, or add/remove group members and leave groups.",
            json!({
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "find_user_by_phone",
                            "send_friend_request",
                            "accept_friend_request",
                            "reject_friend_request",
                            "add_group_members",
                            "kick_group_member",
                            "leave_group"
                        ]
                    },
                    "phone": { "type": "string" },
                    "country_code": { "type": "string" },
                    "user_id": { "type": "string" },
                    "user_ids": { "type": "array", "items": { "type": "string" } },
                    "thread_id": { "type": "string" },
                    "message": { "type": "string" },
                    "silent": { "type": "boolean" }
                },
                "required": ["action"]
            }),
        ),

        // ---- Group C: Windows & Office System Tools (S1+) ----
        "win_list_dir" => (
            "List files and subdirectories inside an allowed Windows folder.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "max_entries": { "type": "integer", "minimum": 1, "maximum": 500 }
                },
                "required": ["path"]
            }),
        ),
        "win_find_files" => (
            "Recursively search files inside an allowed Windows folder by keyword, extension, or recent modification time, sorted newest-first by default.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Root allowed folder to search inside" },
                    "name_contains": { "type": "string", "description": "Optional case/accent-insensitive substring filter on filename or relative path" },
                    "extensions": { "type": "array", "items": { "type": "string" }, "description": "Optional list of file extensions (e.g. ['xlsx', 'pdf', 'docx'])" },
                    "max_depth": { "type": "integer", "minimum": 0, "maximum": 12, "description": "Max folder depth (default 5)" },
                    "modified_within_hours": { "type": "number", "minimum": 0, "description": "Optional filter keeping only files modified within the last N hours" },
                    "sort_by": { "type": "string", "enum": ["newest", "oldest", "largest", "name"], "description": "Sort order (default 'newest')" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "description": "Max matching files to return (default 20)" }
                },
                "required": ["path"]
            }),
        ),
        "win_read_file" => (
            "Read UTF-8 text content from an allowed Windows file (up to 512 KiB).",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "max_bytes": { "type": "integer", "minimum": 1, "maximum": 524288 }
                },
                "required": ["path"]
            }),
        ),
        "win_write_file" => (
            "Create, overwrite, or append UTF-8 text content to a file inside an allowed Windows folder.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "content": { "type": "string" },
                    "append": { "type": "boolean" }
                },
                "required": ["path", "content"]
            }),
        ),
        "win_run_powershell" => (
            "Execute a UTF-8 Windows PowerShell command/script (supports Excel/Word COM, Python, PDF processing, automation) with output capture and timeout.",
            json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string" },
                    "cwd": { "type": "string" },
                    "timeout_secs": { "type": "integer", "minimum": 1, "maximum": 120 }
                },
                "required": ["command"]
            }),
        ),
        "win_open_path" => (
            "Open a non-executable document (.xlsx, .docx, .pdf, image) or folder with the default Windows application.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" }
                },
                "required": ["path"]
            }),
        ),
        // ---- Group D: Obsidian Vault Tools (when obsidian_vault_path is configured) ----
        "obsidian_search_notes" => (
            "Search Markdown (.md) notes in the configured Obsidian Vault by text query, #tag, [[wikilink]], or note title. Pass an empty query to list the most recently modified notes.",
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Optional search keyword, #tag, or filename fragment. Leave empty to list recent notes." },
                    "folder": { "type": "string", "description": "Optional subfolder inside the vault (e.g. 'Projects' or 'Daily Notes')." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                }
            }),
        ),
        "obsidian_read_note" => (
            "Read a Markdown (.md) note from the configured Obsidian Vault by relative path (e.g. 'Projects/Teza.md') or note title (e.g. 'Teza'), returning content, tags, and outgoing [[wikilinks]].",
            json!({
                "type": "object",
                "properties": {
                    "note": { "type": "string", "description": "Relative path or note title inside the Obsidian Vault." },
                    "max_bytes": { "type": "integer", "minimum": 1, "maximum": 524288 }
                },
                "required": ["note"]
            }),
        ),
        "obsidian_write_note" => (
            "Create, overwrite, or append Markdown (.md) content to a note inside the configured Obsidian Vault.",
            json!({
                "type": "object",
                "properties": {
                    "note": { "type": "string", "description": "Relative path inside the Obsidian Vault (e.g. 'Projects/Meeting.md'). '.md' is added automatically if omitted." },
                    "content": { "type": "string", "description": "UTF-8 Markdown content to write." },
                    "mode": { "type": "string", "enum": ["create", "append", "overwrite"], "description": "Write mode: 'create' (fail if exists), 'append' (add to end), or 'overwrite' (replace file). Defaults to 'create'." }
                },
                "required": ["note", "content"]
            }),
        ),
        "obsidian_append_daily_note" => (
            "Append a Markdown entry (with optional heading and timestamp) to today's Obsidian Daily Note (YYYY-MM-DD.md, automatically detecting 'Daily Notes/' or 'Daily/' or 'Journal/' folders).",
            json!({
                "type": "object",
                "properties": {
                    "content": { "type": "string", "description": "Markdown text or bullet list to append to the daily note." },
                    "heading": { "type": "string", "description": "Optional section heading (e.g. 'Tóm tắt Teza')." },
                    "date": { "type": "string", "description": "Optional date in YYYY-MM-DD format; defaults to local today." }
                },
                "required": ["content"]
            }),
        ),
        // ---- Group E: Teza Mini App Builder Tools (when allow_miniapp_builder == true) ----
        "miniapp_get_sdk_spec" => (
            "Return the authoritative Teza Mini Apps v1 manifest schema, window.Teza.* SDK reference, offline teza-ui.css classes, strict CSP rules, and golden templates (Personal & Group).",
            json!({
                "type": "object",
                "properties": {
                    "section": { "type": "string", "enum": ["all", "sdk", "css", "manifest", "templates"] }
                }
            }),
        ),
        "miniapp_list_installed" => (
            "List all built-in and installed Teza Mini Apps (including `vn.teza.overtime-register` and custom apps). Optionally pass `group_id` to also inspect Mini Apps bound to that Zalo group before forking/modifying them.",
            json!({
                "type": "object",
                "properties": {
                    "group_id": { "type": "string", "description": "Optional Zalo group thread ID to also list active/pending group Mini App bindings." }
                }
            }),
        ),
        "miniapp_fork_to_draft" => (
            "Clone an existing built-in, installed personal, or group Mini App's complete source files (`manifest.json`, `icon.svg`, `index.html`, `style.css`, `app.js`, etc.) into `<data_dir>/ai_workspace/miniapps/<draft_id>/` so you can inspect and modify it cleanly. Built-in IDs are automatically rewritten to a custom ID (e.g. `vn.custom.overtime-register`); custom apps auto-bump their patch SemVer.",
            json!({
                "type": "object",
                "properties": {
                    "source_app_id": { "type": "string", "description": "Source Mini App ID to fork (e.g. 'vn.teza.overtime-register')." },
                    "group_id": { "type": "string", "description": "Optional Zalo group thread ID when forking a group-bound Mini App package." },
                    "version": { "type": "string", "description": "Optional specific version when multiple versions exist in a group." },
                    "draft_id": { "type": "string", "description": "Optional target draft folder slug (auto-generated unique slug if omitted)." },
                    "new_app_id": { "type": "string", "description": "Optional custom manifest ID (must not collide with a built-in app ID)." },
                    "new_name": { "type": "string", "description": "Optional custom display name for the forked Mini App." },
                    "new_version": { "type": "string", "description": "Optional SemVer MAJOR.MINOR.PATCH version." },
                    "overwrite": { "type": "boolean", "description": "If true, replace an existing draft folder with the same draft_id (default: false)." }
                },
                "required": ["source_app_id"]
            }),
        ),
        "miniapp_list_drafts" => (
            "List Mini App draft projects inside the isolated <data_dir>/ai_workspace/miniapps/ sandbox directory.",
            json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        ),
        "miniapp_read_draft_file" => (
            "Read a UTF-8 source file from a Mini App draft workspace (<draft_id>/<path>).",
            json!({
                "type": "object",
                "properties": {
                    "draft_id": { "type": "string", "description": "Draft folder slug (lowercase letters, digits, '-' or '_')." },
                    "path": { "type": "string", "description": "Relative file path inside the draft (e.g. 'manifest.json', 'index.html', 'app.js')." }
                },
                "required": ["draft_id", "path"]
            }),
        ),
        "miniapp_write_draft_file" => (
            "Create or update a source file inside the isolated Mini App draft workspace (<data_dir>/ai_workspace/miniapps/<draft_id>/<path>).",
            json!({
                "type": "object",
                "properties": {
                    "draft_id": { "type": "string", "description": "Draft folder slug (lowercase letters, digits, '-' or '_')." },
                    "path": { "type": "string", "description": "Relative path inside draft (e.g. 'manifest.json', 'index.html', 'app.js', 'style.css', 'icon.svg')." },
                    "content": { "type": "string", "description": "UTF-8 file contents to write." }
                },
                "required": ["draft_id", "path", "content"]
            }),
        ),
        "miniapp_validate_draft" => (
            "Run Teza's static security & manifest linter on a Mini App draft (checks manifest.json schema, permissions, external CDN links, forbidden __TAURI__/parent/eval/raw fetch usage, and file size caps).",
            json!({
                "type": "object",
                "properties": {
                    "draft_id": { "type": "string", "description": "Draft folder slug to validate." }
                },
                "required": ["draft_id"]
            }),
        ),
        "miniapp_preview_draft" => (
            "Open a validated Mini App draft directly in Teza's MiniApp Side Panel in isolated Sandbox Preview mode so the user can test it interactively.",
            json!({
                "type": "object",
                "properties": {
                    "draft_id": { "type": "string", "description": "Validated draft folder slug to preview." },
                    "thread_id": { "type": "string", "description": "Optional conversation ID context for preview." },
                    "group_id": { "type": "string", "description": "Optional group ID context when previewing a group Mini App." }
                },
                "required": ["draft_id"]
            }),
        ),
        "miniapp_pack_and_install" => (
            "Validate, pack a draft into a .teza-app archive (with SHA-256), and install it as a personal Mini App. ALWAYS requires explicit 1-click user approval showing permissions and networkAllowlist.",
            json!({
                "type": "object",
                "properties": {
                    "draft_id": { "type": "string", "description": "Validated draft folder slug to pack and install." }
                },
                "required": ["draft_id"]
            }),
        ),
        "miniapp_submit_to_group" => (
            "Validate, pack a draft into a .teza-app archive (with SHA-256), and submit it to a Zalo group (activates for Group Owner/Admin, enters Pending review queue for Members). ALWAYS requires explicit 1-click user approval.",
            json!({
                "type": "object",
                "properties": {
                    "draft_id": { "type": "string", "description": "Validated draft folder slug to pack and submit." },
                    "group_id": { "type": "string", "description": "Target Zalo group thread ID." }
                },
                "required": ["draft_id", "group_id"]
            }),
        ),
        _ => (
            "Teza MCP tool",
            json!({ "type": "object", "properties": {} }),
        ),
    };

    json!({
        "name": name,
        "description": description,
        "inputSchema": schema,
    })
}

// ============================================================================
// Path Security (`allowed_roots` & Hard `forbidden_paths`)
// ============================================================================

fn is_verbatim_disk_str(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 7
        && &b[..4] == br"\\?\"
        && b[4].is_ascii_alphabetic()
        && b[5] == b':'
        && b[6] == b'\\'
}

/// Reject Windows UNC (`\\server\share`, `//server/share`, `\\?\UNC\...`),
/// Win32 device namespace (`\\.\...`), NT object manager (`\??\...`), and non-disk
/// verbatim paths (`\\?\GLOBALROOT\...`, `\\?\Volume{...}\...`) BEFORE any
/// filesystem call (`metadata` / `canonicalize`) to prevent both drive-letter
/// `is_path_forbidden` bypasses and outbound SMB Net-NTLMv2 credential leaks.
fn reject_unc_or_device_path(path: &Path) -> Result<(), String> {
    let raw = path.to_string_lossy();
    let is_vdisk = is_verbatim_disk_str(&raw);
    if raw.starts_with("//")
        || raw.starts_with(r"\/")
        || raw.starts_with(r"/\")
        || raw.starts_with(r"\??\")
        || (raw.starts_with(r"\\") && !is_vdisk)
    {
        return Err(
            "Đường dẫn mạng UNC hoặc thiết bị Windows (\\\\server\\..., //..., \\\\.\\...) không được phép"
                .into(),
        );
    }
    #[cfg(target_os = "windows")]
    {
        use std::path::Prefix;
        for comp in path.components() {
            if let Component::Prefix(p) = comp {
                match p.kind() {
                    Prefix::Disk(_) | Prefix::VerbatimDisk(_) => {}
                    Prefix::UNC(..)
                    | Prefix::VerbatimUNC(..)
                    | Prefix::DeviceNS(..)
                    | Prefix::Verbatim(..) => {
                        return Err(
                            "Đường dẫn mạng UNC hoặc thiết bị Windows không được phép".into(),
                        );
                    }
                }
            }
        }
    }
    Ok(())
}

fn is_symlink_or_reparse_point(meta: &std::fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    false
}

fn normalize_path_lexical(path: &Path) -> Result<PathBuf, String> {
    let clean = file_dialog::normalize_os_display_path(path);
    let mut out = PathBuf::new();
    for comp in clean.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    return Err("Đường dẫn vượt ra ngoài thư mục gốc cho phép".into());
                }
            }
            Component::Normal(seg) => out.push(seg),
        }
    }
    Ok(out)
}

/// Component-by-component path resolution using `symlink_metadata` to defeat:
/// 1) Windows UNC & Win32 device escapes (rejected before any FS syscall),
/// 2) Live symlink / NTFS junction escapes (resolved via `canonicalize`),
/// 3) Dangling symlink / dangling junction write escapes (explicitly rejected so
///    `fs::write`/`OpenOptions::create` can never create a file outside the jail),
///
/// while still supporting not-yet-created normal files/subdirectories (e.g. `win_write_file`).
fn resolve_path_safely(raw_path: &Path) -> Result<PathBuf, String> {
    reject_unc_or_device_path(raw_path)?;
    let lexical = normalize_path_lexical(raw_path)?;
    reject_unc_or_device_path(&lexical)?;

    let mut cur = PathBuf::new();
    let mut cur_has_existing = false;
    let mut cur_is_canonical = false;
    let mut found_missing = false;

    for comp in lexical.components() {
        if found_missing {
            if let Component::Normal(rem_seg) = comp {
                cur.push(rem_seg);
            } else {
                return Err("Đường dẫn chứa thành phần không hợp lệ".into());
            }
            continue;
        }
        match comp {
            Component::Prefix(p) => {
                cur.push(p.as_os_str());
                cur_is_canonical = false;
            }
            Component::RootDir => {
                cur.push(comp.as_os_str());
                cur_is_canonical = false;
            }
            Component::CurDir => {}
            Component::ParentDir => {
                return Err("Đường dẫn vượt ra ngoài thư mục gốc cho phép".into());
            }
            Component::Normal(seg) => {
                let next = cur.join(seg);
                match std::fs::symlink_metadata(&next) {
                    Ok(meta) => {
                        if is_symlink_or_reparse_point(&meta) {
                            // Reject symlinks targeting UNC/device paths before canonicalize touches the OS network stack.
                            if let Ok(link_target) = std::fs::read_link(&next) {
                                reject_unc_or_device_path(&link_target)?;
                            }
                            let canon = std::fs::canonicalize(&next).map_err(|err| {
                                format!(
                                    "Đường dẫn chứa symlink không hợp lệ hoặc trỏ tới đích không tồn tại (dangling symlink bị chặn): {} ({err})",
                                    next.display()
                                )
                            })?;
                            reject_unc_or_device_path(&canon)?;
                            cur = file_dialog::normalize_os_display_path(&canon);
                            cur_has_existing = true;
                            cur_is_canonical = true;
                        } else {
                            cur = next;
                            cur_has_existing = true;
                            cur_is_canonical = false;
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                        if !cur.as_os_str().is_empty()
                            && !cur_is_canonical
                            && (cur_has_existing || std::fs::symlink_metadata(&cur).is_ok())
                        {
                            let canon = std::fs::canonicalize(&cur)
                                .map_err(|ce| format!("Không thể chuẩn hóa đường dẫn: {ce}"))?;
                            reject_unc_or_device_path(&canon)?;
                            cur = file_dialog::normalize_os_display_path(&canon);
                            cur_is_canonical = true;
                        }
                        cur.push(seg);
                        found_missing = true;
                    }
                    Err(err) => {
                        return Err(format!(
                            "Không thể kiểm tra đường dẫn '{}': {err}",
                            next.display()
                        ));
                    }
                }
            }
        }
    }

    if cur_has_existing && !cur_is_canonical && !found_missing {
        let canon = std::fs::canonicalize(&cur)
            .map_err(|ce| format!("Không thể chuẩn hóa đường dẫn: {ce}"))?;
        reject_unc_or_device_path(&canon)?;
        cur = file_dialog::normalize_os_display_path(&canon);
    }
    reject_unc_or_device_path(&cur)?;
    Ok(cur)
}

fn path_starts_with_ci(candidate: &Path, prefix: &Path) -> bool {
    let cand_norm = file_dialog::normalize_os_display_path(candidate);
    let pref_norm = file_dialog::normalize_os_display_path(prefix);
    let mut cand_it = cand_norm.components();
    for pref_comp in pref_norm.components() {
        let Some(cand_comp) = cand_it.next() else {
            return false;
        };
        #[cfg(target_os = "windows")]
        {
            let a = pref_comp.as_os_str().to_string_lossy().to_ascii_lowercase();
            let b = cand_comp.as_os_str().to_string_lossy().to_ascii_lowercase();
            if a != b {
                return false;
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            if pref_comp != cand_comp {
                return false;
            }
        }
    }
    true
}

fn user_home_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("USERPROFILE")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .filter(|v| !v.is_empty())
                    .map(PathBuf::from)
            })
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    }
}

fn collect_hard_forbidden_roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if let Ok(res) = resolve_path_safely(&p) {
            if !roots.iter().any(|existing| path_starts_with_ci(&res, existing) && path_starts_with_ci(existing, &res)) {
                roots.push(res);
            }
        } else if let Ok(lex) = normalize_path_lexical(&p) {
            roots.push(lex);
        }
    };

    #[cfg(target_os = "windows")]
    {
        push_unique(PathBuf::from(r"C:\Windows"));
        push_unique(PathBuf::from(r"C:\Program Files"));
        push_unique(PathBuf::from(r"C:\Program Files (x86)"));
        push_unique(PathBuf::from(r"C:\ProgramData"));
        for env_key in ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"] {
            if let Some(val) = std::env::var_os(env_key).filter(|v| !v.is_empty()) {
                let p = PathBuf::from(val);
                if p.is_absolute() {
                    push_unique(p);
                }
            }
        }
    }

    if let Some(home) = user_home_dir() {
        push_unique(home.join(".ssh"));
        push_unique(home.join(".gnupg"));
        push_unique(home.join(".aws"));
        push_unique(home.join(".config"));
    }

    roots
}

pub fn forbidden_paths_display(teza_data_root: &Path) -> Vec<String> {
    let clean_root = file_dialog::normalize_os_display_path(teza_data_root);
    vec![
        r"C:\Windows".to_string(),
        r"C:\Program Files".to_string(),
        r"C:\Program Files (x86)".to_string(),
        r"C:\ProgramData".to_string(),
        "~/.ssh".to_string(),
        "~/.gnupg".to_string(),
        "~/.aws".to_string(),
        "~/.config".to_string(),
        format!("{} (ngoại trừ ai_workspace)", clean_root.display()),
    ]
}

fn is_path_forbidden(resolved: &Path, workspace_dir: &Path, teza_data_root: &Path) -> bool {
    let ws_norm = resolve_path_safely(workspace_dir)
        .unwrap_or_else(|_| file_dialog::normalize_os_display_path(workspace_dir));
    let data_norm = resolve_path_safely(teza_data_root)
        .unwrap_or_else(|_| file_dialog::normalize_os_display_path(teza_data_root));

    // Teza's own private data root is strictly forbidden EXCEPT `<data_dir>/ai_workspace`.
    if path_starts_with_ci(resolved, &data_norm) && !path_starts_with_ci(resolved, &ws_norm) {
        return true;
    }

    for forbidden in collect_hard_forbidden_roots() {
        if path_starts_with_ci(resolved, &forbidden) {
            return true;
        }
    }
    false
}

fn effective_allowed_roots(cfg: &AiConfig, workspace_dir: &Path) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut push_root = |p: PathBuf| {
        let Ok(resolved) = resolve_path_safely(&p) else {
            return;
        };
        if !roots
            .iter()
            .any(|e| path_starts_with_ci(&resolved, e) && path_starts_with_ci(e, &resolved))
        {
            roots.push(resolved);
        }
    };

    // Always include `<data_dir>/ai_workspace` so exported chat attachments stay accessible.
    push_root(workspace_dir.to_path_buf());

    let configured = sanitize_zeroclaw_allowed_roots(&cfg.zeroclaw_allowed_roots);
    if configured.is_empty() {
        if let Some(home) = user_home_dir() {
            for sub in ["Desktop", "Documents", "Downloads"] {
                push_root(home.join(sub));
            }
        }
    } else {
        for raw in configured {
            let p = PathBuf::from(raw);
            if p.is_absolute() {
                push_root(p);
            }
        }
    }
    roots
}

/// Allowed roots under `SystemAccessLevel::Safe` (S0): strictly `<data_dir>/ai_workspace`
/// plus any explicitly user-configured `zeroclaw_allowed_roots` (never implicit Desktop/Documents/Downloads).
fn safe_attachment_allowed_roots(cfg: &AiConfig, workspace_dir: &Path) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut push_root = |p: PathBuf| {
        let Ok(resolved) = resolve_path_safely(&p) else {
            return;
        };
        if !roots
            .iter()
            .any(|e| path_starts_with_ci(&resolved, e) && path_starts_with_ci(e, &resolved))
        {
            roots.push(resolved);
        }
    };

    push_root(workspace_dir.to_path_buf());
    for raw in sanitize_zeroclaw_allowed_roots(&cfg.zeroclaw_allowed_roots) {
        let p = PathBuf::from(raw);
        if p.is_absolute() {
            push_root(p);
        }
    }
    roots
}

fn validate_raw_path_chars(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return Err("Đường dẫn không được để trống".into());
    }
    if trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err("Đường dẫn chứa ký tự điều khiển không hợp lệ".into());
    }
    reject_unc_or_device_path(Path::new(trimmed))?;
    #[cfg(target_os = "windows")]
    {
        // Reject NTFS Alternate Data Streams (e.g. `foo.txt:hidden`) and drive-relative
        // `C:foo.txt`, while allowing standard `C:\...` and canonicalized `\\?\C:\...`.
        let after_drive = if is_verbatim_disk_str(trimmed) {
            &trimmed[6..]
        } else if trimmed.len() >= 2
            && trimmed.as_bytes()[0].is_ascii_alphabetic()
            && trimmed.as_bytes()[1] == b':'
        {
            if trimmed.len() == 2 || !matches!(trimmed.as_bytes()[2], b'\\' | b'/') {
                return Err(
                    "Đường dẫn ổ đĩa Windows phải ở dạng tuyệt đối (ví dụ: C:\\...)".into(),
                );
            }
            &trimmed[2..]
        } else {
            trimmed
        };
        if after_drive.contains(':') {
            return Err("Đường dẫn NTFS stream không được phép".into());
        }
    }
    Ok(trimmed)
}

fn validate_win_path(
    raw: &str,
    system_level: SystemAccessLevel,
    cfg: &AiConfig,
    workspace_dir: &Path,
    teza_data_root: &Path,
    must_exist: bool,
) -> Result<PathBuf, String> {
    let clean = validate_raw_path_chars(raw)?;
    let input = PathBuf::from(clean);
    let full = if input.is_absolute() {
        input
    } else {
        workspace_dir.join(input)
    };
    reject_unc_or_device_path(&full)?;
    let resolved = resolve_path_safely(&full)?;

    if is_path_forbidden(&resolved, workspace_dir, teza_data_root) {
        return Err(format!(
            "Đường dẫn bị chặn bởi chính sách bảo vệ hệ thống/Teza: {}",
            resolved.display()
        ));
    }

    match system_level {
        SystemAccessLevel::Safe => {
            let allowed = safe_attachment_allowed_roots(cfg, workspace_dir);
            if !allowed.iter().any(|root| path_starts_with_ci(&resolved, root)) {
                return Err(format!(
                    "Đường dẫn nằm ngoài ai_workspace / thư mục được phép (allowed_roots): {}",
                    resolved.display()
                ));
            }
        }
        SystemAccessLevel::Supervised => {
            let allowed = effective_allowed_roots(cfg, workspace_dir);
            if !allowed.iter().any(|root| path_starts_with_ci(&resolved, root)) {
                return Err(format!(
                    "Đường dẫn nằm ngoài danh sách thư mục được phép (allowed_roots): {}",
                    resolved.display()
                ));
            }
        }
        SystemAccessLevel::Full => {}
    }

    if must_exist && !resolved.exists() {
        return Err(format!("Không tìm thấy đường dẫn: {}", resolved.display()));
    }
    Ok(resolved)
}

fn validate_attachment_source_path(
    raw: &str,
    cfg: &AiConfig,
    workspace_dir: &Path,
    teza_data_root: &Path,
) -> Result<(PathBuf, u64), String> {
    let clean = validate_raw_path_chars(raw)?;
    let input = PathBuf::from(clean);
    let full = if input.is_absolute() {
        input
    } else {
        workspace_dir.join(input)
    };
    reject_unc_or_device_path(&full)?;
    let resolved = resolve_path_safely(&full)?;
    if is_path_forbidden(&resolved, workspace_dir, teza_data_root) {
        return Err(format!(
            "Không được phép gửi tệp từ thư mục được bảo vệ: {}",
            resolved.display()
        ));
    }
    match cfg.system_access_level {
        SystemAccessLevel::Safe => {
            let allowed = safe_attachment_allowed_roots(cfg, workspace_dir);
            if !allowed.iter().any(|root| path_starts_with_ci(&resolved, root)) {
                return Err(format!(
                    "Ở chế độ Hệ thống An toàn (S0), chỉ được gửi tệp trong ai_workspace hoặc thư mục được phép (allowed_roots): {}",
                    resolved.display()
                ));
            }
        }
        SystemAccessLevel::Supervised => {
            let allowed = effective_allowed_roots(cfg, workspace_dir);
            if !allowed.iter().any(|root| path_starts_with_ci(&resolved, root)) {
                return Err(format!(
                    "Đường dẫn tệp đính kèm nằm ngoài danh sách thư mục được phép (allowed_roots): {}",
                    resolved.display()
                ));
            }
        }
        SystemAccessLevel::Full => {}
    }
    let meta = std::fs::metadata(&resolved)
        .map_err(|_| format!("Không tìm thấy tệp đính kèm: {}", resolved.display()))?;
    if !meta.is_file() {
        return Err("Đường dẫn tệp đính kèm phải là một tệp hợp lệ".into());
    }
    let size = meta.len();
    if size == 0 {
        return Err("Tệp đính kèm rỗng (0 byte)".into());
    }
    Ok((resolved, size))
}

/// Shared path validator for Local HTTP API attachment sends & schedules:
/// - Rejects control chars / UNC & device paths / NTFS ADS / relative paths
/// - Canonicalizes symlinks/junctions safely and rejects dangling symlinks
/// - Always blocks OS/SSH/Teza private data paths (`is_path_forbidden`)
/// - Requires the resolved file to reside inside one of the client's `allowed_attachment_roots`
pub(crate) fn validate_local_api_attachment_path(
    raw: &str,
    allowed_roots: &[String],
    teza_data_root: &Path,
) -> Result<(PathBuf, u64), String> {
    if allowed_roots.is_empty() {
        return Err(
            "API client chưa cấu hình thư mục được phép (allowed_attachment_roots) để gửi tệp"
                .into(),
        );
    }
    let clean = validate_raw_path_chars(raw)?;
    let input = PathBuf::from(clean);
    if !input.is_absolute() {
        return Err("attachment_path phải là đường dẫn tuyệt đối trên máy cục bộ".into());
    }
    reject_unc_or_device_path(&input)?;
    let resolved = resolve_path_safely(&input)?;
    let workspace_dir = teza_data_root.join("ai_workspace");
    if is_path_forbidden(&resolved, &workspace_dir, teza_data_root) {
        return Err(format!(
            "Không được phép gửi tệp từ thư mục được bảo vệ: {}",
            resolved.display()
        ));
    }
    let mut allowed_matched = false;
    for root_raw in allowed_roots {
        let root_trim = root_raw.trim();
        if root_trim.is_empty() {
            continue;
        }
        let root_path = PathBuf::from(root_trim);
        if !root_path.is_absolute() {
            continue;
        }
        let Ok(root_resolved) = resolve_path_safely(&root_path) else {
            continue;
        };
        if path_starts_with_ci(&resolved, &root_resolved) {
            allowed_matched = true;
            break;
        }
    }
    if !allowed_matched {
        return Err(format!(
            "Đường dẫn tệp nằm ngoài danh sách thư mục được phép (allowed_attachment_roots): {}",
            resolved.display()
        ));
    }
    let meta = std::fs::metadata(&resolved)
        .map_err(|_| format!("Không tìm thấy tệp đính kèm: {}", resolved.display()))?;
    if !meta.is_file() {
        return Err("Đường dẫn tệp đính kèm phải là một tệp hợp lệ".into());
    }
    let size = meta.len();
    if size == 0 {
        return Err("Tệp đính kèm rỗng (0 byte)".into());
    }
    Ok((resolved, size))
}

fn is_blocked_open_extension(path: &Path) -> bool {
    if file_dialog::is_dangerous_executable_ext(path) {
        return true;
    }
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str(),
        "exe"
            | "bat"
            | "cmd"
            | "ps1"
            | "vbs"
            | "js"
            | "msi"
            | "scr"
            | "com"
            | "pif"
            | "hta"
            | "lnk"
    )
}

fn is_destructive_powershell_command(command: &str) -> bool {
    let lower = command.to_ascii_lowercase();
    let padded = format!(" {lower} ");
    const SUBSTR_PATTERNS: [&str; 12] = [
        "remove-item",
        "format-volume",
        "clear-disk",
        "stop-process",
        "reg delete",
        "reg.exe delete",
        "taskkill",
        "shutdown",
        "restart-computer",
        "bcdedit",
        "cipher /w",
        "remove-itemproperty",
    ];
    if SUBSTR_PATTERNS.iter().any(|pat| lower.contains(pat)) {
        return true;
    }
    // Token-bounded short aliases (`rm`, `del`, `rd`, `rmdir`, `ri`, `erase`).
    for token in padded.split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_') {
        if matches!(token, "rm" | "del" | "rd" | "rmdir" | "erase" | "ri") {
            return true;
        }
    }
    false
}

// ============================================================================
// Pure-Rust Minimal HTTP/1.1 Parser, Security Validators & Response Writer
// ============================================================================

#[derive(Debug)]
struct HttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

#[derive(Debug, Clone)]
struct HttpResponse {
    status: u16,
    reason: &'static str,
    body: String,
}

impl HttpResponse {
    fn json(status: u16, value: &Value) -> Self {
        Self {
            status,
            reason: status_reason(status),
            body: value.to_string(),
        }
    }

    fn empty(status: u16) -> Self {
        Self {
            status,
            reason: status_reason(status),
            body: String::new(),
        }
    }
}

fn status_reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        413 => "Payload Too Large",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        503 => "Service Unavailable",
        505 => "HTTP Version Not Supported",
        _ => "Error",
    }
}

enum ReadRequestResult {
    Request(HttpRequest),
    Error(HttpResponse),
    EmptyClose,
}

fn is_valid_mcp_host(host: &str, bound_port: u16) -> bool {
    let normalized = host.trim().to_ascii_lowercase();
    normalized == format!("127.0.0.1:{bound_port}")
        || normalized == format!("localhost:{bound_port}")
}

fn has_forbidden_browser_headers(origin: Option<&str>, sec_fetch_site: Option<&str>) -> bool {
    if origin.is_some() {
        return true;
    }
    if let Some(sfs) = sec_fetch_site {
        if !sfs.trim().eq_ignore_ascii_case("none") {
            return true;
        }
    }
    false
}

fn extract_bearer_token(auth_header: Option<&str>) -> Option<&str> {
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

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn find_crlf(buf: &[u8]) -> Option<usize> {
    buf.windows(2).position(|w| w == b"\r\n")
}

async fn read_chunked_body(
    stream: &mut TcpStream,
    mut buf: Vec<u8>,
    deadline: Instant,
) -> Result<Vec<u8>, HttpResponse> {
    let mut decoded = Vec::new();
    let mut chunk = [0u8; 4096];

    loop {
        // Ensure we have the chunk-size line ending with `\r\n`.
        let line_end = loop {
            if let Some(pos) = find_crlf(&buf) {
                break pos;
            }
            if buf.len() > 1024 {
                return Err(HttpResponse::json(
                    400,
                    &json!({ "error": "invalid_chunk_header" }),
                ));
            }
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                return Err(HttpResponse::json(408, &json!({ "error": "request_timeout" })));
            };
            match tokio::time::timeout(remaining, stream.read(&mut chunk)).await {
                Ok(Ok(0)) => {
                    return Err(HttpResponse::json(
                        400,
                        &json!({ "error": "incomplete_chunked_body" }),
                    ));
                }
                Ok(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
                Ok(Err(_)) => {
                    return Err(HttpResponse::json(400, &json!({ "error": "read_error" })));
                }
                Err(_) => {
                    return Err(HttpResponse::json(408, &json!({ "error": "request_timeout" })));
                }
            }
        };

        let size_line = std::str::from_utf8(&buf[..line_end])
            .map_err(|_| HttpResponse::json(400, &json!({ "error": "invalid_chunk_size" })))?;
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let chunk_size = usize::from_str_radix(hex_part, 16)
            .map_err(|_| HttpResponse::json(400, &json!({ "error": "invalid_chunk_size" })))?;
        buf.drain(..line_end + 2);

        if chunk_size == 0 {
            return Ok(decoded);
        }

        if decoded.len().saturating_add(chunk_size) > MAX_BODY_BYTES {
            return Err(HttpResponse::json(
                413,
                &json!({ "error": "payload_too_large", "message": "Request body exceeds 2 MiB limit" }),
            ));
        }

        let needed = chunk_size + 2; // data + trailing \r\n
        while buf.len() < needed {
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                return Err(HttpResponse::json(408, &json!({ "error": "request_timeout" })));
            };
            let to_read = (needed - buf.len()).min(chunk.len());
            match tokio::time::timeout(remaining, stream.read(&mut chunk[..to_read])).await {
                Ok(Ok(0)) => {
                    return Err(HttpResponse::json(
                        400,
                        &json!({ "error": "incomplete_chunked_body" }),
                    ));
                }
                Ok(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
                Ok(Err(_)) => {
                    return Err(HttpResponse::json(400, &json!({ "error": "read_error" })));
                }
                Err(_) => {
                    return Err(HttpResponse::json(408, &json!({ "error": "request_timeout" })));
                }
            }
        }

        if &buf[chunk_size..chunk_size + 2] != b"\r\n" {
            return Err(HttpResponse::json(
                400,
                &json!({ "error": "malformed_chunk_terminator" }),
            ));
        }
        decoded.extend_from_slice(&buf[..chunk_size]);
        buf.drain(..needed);
    }
}

async fn read_http_request(stream: &mut TcpStream) -> ReadRequestResult {
    let deadline = Instant::now() + REQUEST_READ_TIMEOUT;
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 4096];

    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return ReadRequestResult::Error(HttpResponse::json(
                431,
                &json!({ "error": "headers_too_large" }),
            ));
        }
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return ReadRequestResult::Error(HttpResponse::json(
                408,
                &json!({ "error": "request_timeout" }),
            ));
        };
        match tokio::time::timeout(remaining, stream.read(&mut chunk)).await {
            Ok(Ok(0)) => {
                if buf.is_empty() {
                    return ReadRequestResult::EmptyClose;
                }
                return ReadRequestResult::Error(HttpResponse::json(
                    400,
                    &json!({ "error": "incomplete_request" }),
                ));
            }
            Ok(Ok(n)) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > MAX_HEADER_BYTES + MAX_BODY_BYTES + 4 {
                    return ReadRequestResult::Error(HttpResponse::json(
                        413,
                        &json!({ "error": "payload_too_large" }),
                    ));
                }
            }
            Ok(Err(_)) => return ReadRequestResult::EmptyClose,
            Err(_) => {
                return ReadRequestResult::Error(HttpResponse::json(
                    408,
                    &json!({ "error": "request_timeout" }),
                ));
            }
        }
    };

    if header_end + 4 > MAX_HEADER_BYTES {
        return ReadRequestResult::Error(HttpResponse::json(
            431,
            &json!({ "error": "headers_too_large" }),
        ));
    }

    let head_str = match std::str::from_utf8(&buf[..header_end]) {
        Ok(s) => s,
        Err(_) => {
            return ReadRequestResult::Error(HttpResponse::json(
                400,
                &json!({ "error": "invalid_encoding" }),
            ));
        }
    };

    let mut lines = head_str.split("\r\n");
    let Some(request_line) = lines.next() else {
        return ReadRequestResult::Error(HttpResponse::json(400, &json!({ "error": "bad_request" })));
    };

    let mut rl_parts = request_line.split(' ');
    let (Some(method), Some(target), Some(version), None) = (
        rl_parts.next(),
        rl_parts.next(),
        rl_parts.next(),
        rl_parts.next(),
    ) else {
        return ReadRequestResult::Error(HttpResponse::json(
            400,
            &json!({ "error": "bad_request_line" }),
        ));
    };

    if version != "HTTP/1.1" && version != "HTTP/1.0" {
        return ReadRequestResult::Error(HttpResponse::json(
            505,
            &json!({ "error": "http_version_not_supported" }),
        ));
    }

    if method.is_empty()
        || !method.bytes().all(|b| b.is_ascii_uppercase())
        || !target.starts_with('/')
        || target.bytes().any(|b| b < 0x21 || b == 0x7f)
    {
        return ReadRequestResult::Error(HttpResponse::json(
            400,
            &json!({ "error": "invalid_target" }),
        ));
    }

    let method = method.to_string();
    let path = target.split_once('?').map(|(p, _)| p).unwrap_or(target).to_string();

    let mut headers: HashMap<String, String> = HashMap::new();
    let mut header_count = 0usize;
    for line in lines {
        header_count += 1;
        if header_count > MAX_HEADER_COUNT {
            return ReadRequestResult::Error(HttpResponse::json(
                431,
                &json!({ "error": "too_many_headers" }),
            ));
        }
        let Some((raw_name, raw_val)) = line.split_once(':') else {
            return ReadRequestResult::Error(HttpResponse::json(
                400,
                &json!({ "error": "malformed_header" }),
            ));
        };
        if raw_name.is_empty()
            || !raw_name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return ReadRequestResult::Error(HttpResponse::json(
                400,
                &json!({ "error": "invalid_header_name" }),
            ));
        }
        let name = raw_name.to_ascii_lowercase();
        let val = raw_val.trim_matches(|c| c == ' ' || c == '\t');
        if val.bytes().any(|b| b < 0x20 && b != b'\t' || b == 0x7f) {
            return ReadRequestResult::Error(HttpResponse::json(
                400,
                &json!({ "error": "invalid_header_value" }),
            ));
        }
        if SINGLE_VALUE_SECURITY_HEADERS.contains(&name.as_str()) && headers.contains_key(&name) {
            return ReadRequestResult::Error(HttpResponse::json(
                400,
                &json!({ "error": "duplicate_header" }),
            ));
        }
        headers.insert(name, val.to_string());
    }

    let has_te = headers.contains_key("transfer-encoding");
    let has_cl = headers.contains_key("content-length");
    if has_te && has_cl {
        return ReadRequestResult::Error(HttpResponse::json(
            400,
            &json!({ "error": "conflicting_body_length_headers" }),
        ));
    }

    let leftover = buf.split_off(header_end + 4);

    if let Some(te) = headers.get("transfer-encoding") {
        if !te.trim().eq_ignore_ascii_case("chunked") {
            return ReadRequestResult::Error(HttpResponse::json(
                501,
                &json!({ "error": "unsupported_transfer_encoding" }),
            ));
        }
        if let Some(expect_val) = headers.get("expect") {
            if expect_val.trim().eq_ignore_ascii_case("100-continue") && leftover.is_empty() {
                let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await;
                let _ = stream.flush().await;
            }
        }
        return match read_chunked_body(stream, leftover, deadline).await {
            Ok(body) => ReadRequestResult::Request(HttpRequest {
                method,
                path,
                headers,
                body,
            }),
            Err(resp) => ReadRequestResult::Error(resp),
        };
    }

    let content_length = match headers.get("content-length") {
        Some(raw_len) => match raw_len.parse::<usize>() {
            Ok(n) if n <= MAX_BODY_BYTES => n,
            Ok(_) => {
                return ReadRequestResult::Error(HttpResponse::json(
                    413,
                    &json!({ "error": "payload_too_large", "message": "Request body exceeds 2 MiB limit" }),
                ));
            }
            Err(_) => {
                return ReadRequestResult::Error(HttpResponse::json(
                    400,
                    &json!({ "error": "invalid_content_length" }),
                ));
            }
        },
        None => 0,
    };

    let mut body = leftover;
    if body.len() > content_length {
        body.truncate(content_length);
    }

    if let Some(expect_val) = headers.get("expect") {
        if expect_val.trim().eq_ignore_ascii_case("100-continue") && body.len() < content_length {
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                return ReadRequestResult::Error(HttpResponse::json(
                    408,
                    &json!({ "error": "request_timeout" }),
                ));
            };
            let continue_fut = async {
                stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await?;
                stream.flush().await
            };
            match tokio::time::timeout(remaining, continue_fut).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => return ReadRequestResult::EmptyClose,
                Err(_) => {
                    return ReadRequestResult::Error(HttpResponse::json(
                        408,
                        &json!({ "error": "request_timeout" }),
                    ));
                }
            }
        }
    }

    while body.len() < content_length {
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return ReadRequestResult::Error(HttpResponse::json(
                408,
                &json!({ "error": "request_timeout" }),
            ));
        };
        let to_read = (content_length - body.len()).min(chunk.len());
        match tokio::time::timeout(remaining, stream.read(&mut chunk[..to_read])).await {
            Ok(Ok(0)) => {
                return ReadRequestResult::Error(HttpResponse::json(
                    400,
                    &json!({ "error": "incomplete_body" }),
                ));
            }
            Ok(Ok(n)) => body.extend_from_slice(&chunk[..n]),
            Ok(Err(_)) => return ReadRequestResult::EmptyClose,
            Err(_) => {
                return ReadRequestResult::Error(HttpResponse::json(
                    408,
                    &json!({ "error": "request_timeout" }),
                ));
            }
        }
    }

    ReadRequestResult::Request(HttpRequest {
        method,
        path,
        headers,
        body,
    })
}

async fn write_http_response(stream: &mut TcpStream, resp: &HttpResponse) -> std::io::Result<()> {
    let head = if resp.body.is_empty() {
        format!(
            "HTTP/1.1 {} {}\r\nContent-Length: 0\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\n\r\n",
            resp.status, resp.reason
        )
    } else {
        format!(
            "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\n\r\n",
            resp.status,
            resp.reason,
            resp.body.len()
        )
    };

    let write_fut = async {
        stream.write_all(head.as_bytes()).await?;
        if !resp.body.is_empty() {
            stream.write_all(resp.body.as_bytes()).await?;
        }
        stream.flush().await?;
        let _ = stream.shutdown().await;
        Ok::<(), std::io::Error>(())
    };
    match tokio::time::timeout(RESPONSE_WRITE_TIMEOUT, write_fut).await {
        Ok(res) => res,
        Err(_) => Ok(()),
    }
}

// ============================================================================
// HTTP + MCP JSON-RPC 2.0 Connection Router
// ============================================================================

async fn handle_mcp_connection(mut stream: TcpStream, ctx: Arc<McpServerContext>) {
    let req = match read_http_request(&mut stream).await {
        ReadRequestResult::Request(r) => r,
        ReadRequestResult::Error(resp) => {
            let _ = write_http_response(&mut stream, &resp).await;
            return;
        }
        ReadRequestResult::EmptyClose => return,
    };

    let resp = route_mcp_http_request(req, &ctx).await;
    let _ = write_http_response(&mut stream, &resp).await;
}

fn encode_mcp_session_segment(session_id: &str) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(session_id.len());
    for &b in session_id.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            let _ = write!(&mut out, "%{b:02X}");
        }
    }
    out
}

fn decode_mcp_session_segment(segment: &str) -> Result<String, ()> {
    let bytes = segment.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(());
            }
            let hi = (bytes[i + 1] as char).to_digit(16).ok_or(())?;
            let lo = (bytes[i + 2] as char).to_digit(16).ok_or(())?;
            let val = ((hi << 4) | lo) as u8;
            if val < 0x20 || val == 0x7f || val == b'/' || val == b'\\' {
                return Err(());
            }
            out.push(val);
            i += 3;
        } else {
            if bytes[i] < 0x20 || bytes[i] == 0x7f || bytes[i] == b'/' || bytes[i] == b'\\' {
                return Err(());
            }
            out.push(bytes[i]);
            i += 1;
        }
    }
    let decoded = String::from_utf8(out).map_err(|_| ())?;
    let clean = decoded.trim();
    if clean.is_empty() || clean.len() > 256 {
        return Err(());
    }
    Ok(clean.to_string())
}

fn build_mcp_session_url(port: u16, session_id: &str) -> String {
    let clean = session_id.trim();
    if clean.is_empty() {
        format!("http://127.0.0.1:{port}/mcp")
    } else {
        format!(
            "http://127.0.0.1:{port}/mcp/{}",
            encode_mcp_session_segment(clean)
        )
    }
}

/// Parses an MCP HTTP request path:
/// - `/mcp` (with optional query) -> `Some(None)` (legacy fallback to header or `active_session_id`)
/// - `/mcp/<url_encoded_session_id>` (single segment) -> `Some(Some(session_id))`
/// - Any other path -> `None` (404 Not Found)
fn parse_mcp_request_path(raw_path: &str) -> Option<Option<String>> {
    let path_only = raw_path.split('?').next().unwrap_or(raw_path);
    if path_only == "/mcp" {
        return Some(None);
    }
    let rest = path_only.strip_prefix("/mcp/")?;
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    let decoded = decode_mcp_session_segment(rest).ok()?;
    Some(Some(decoded))
}

async fn route_mcp_http_request(req: HttpRequest, ctx: &McpServerContext) -> HttpResponse {
    // 1. DNS rebinding protection: strict loopback Host with exact bound port.
    let host_ok = req
        .headers
        .get("host")
        .is_some_and(|h| is_valid_mcp_host(h, ctx.bound_port));
    if !host_ok {
        return HttpResponse::json(
            403,
            &json!({ "error": "forbidden_host", "message": "Invalid Host header" }),
        );
    }

    // 2. Browser CSRF protection: reject Origin and non-none Sec-Fetch-Site.
    if has_forbidden_browser_headers(
        req.headers.get("origin").map(String::as_str),
        req.headers.get("sec-fetch-site").map(String::as_str),
    ) {
        return HttpResponse::json(
            403,
            &json!({ "error": "forbidden_browser_request", "message": "Browser requests are blocked" }),
        );
    }

    // 3. Constant-time Bearer token check.
    let provided = extract_bearer_token(req.headers.get("authorization").map(String::as_str));
    let auth_ok = provided
        .is_some_and(|tok| constant_time_eq(tok.as_bytes(), ctx.bearer_token.as_bytes()));
    if !auth_ok {
        return HttpResponse::json(
            401,
            &json!({ "error": "unauthorized", "message": "Missing or invalid Bearer token" }),
        );
    }

    // 4. Path & Method checks: POST /mcp or POST /mcp/<session_id>.
    let Some(path_session_id) = parse_mcp_request_path(&req.path) else {
        return HttpResponse::json(
            404,
            &json!({ "error": "not_found", "message": "Only POST /mcp or POST /mcp/<session_id> is served" }),
        );
    };
    if req.method != "POST" {
        return HttpResponse::json(
            405,
            &json!({ "error": "method_not_allowed", "message": "Use POST /mcp" }),
        );
    }

    let header_session_id = req
        .headers
        .get("x-teza-session-id")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 256 && !s.bytes().any(|b| b < 0x20 || b == 0x7f))
        .map(ToString::to_string);
    let request_session_id = path_session_id
        .or(header_session_id)
        .unwrap_or_else(|| ctx.current_session_id());

    let payload: Value = match serde_json::from_slice(&req.body) {
        Ok(v) => v,
        Err(e) => {
            return HttpResponse::json(
                200,
                &jsonrpc_error(Value::Null, -32700, format!("Parse error: {e}")),
            );
        }
    };

    handle_jsonrpc_message(payload, &request_session_id, ctx).await
}

fn jsonrpc_result(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn jsonrpc_error(id: Value, code: i32, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        }
    })
}

fn mcp_tool_result(data: &Value, is_error: bool) -> Value {
    let text = serde_json::to_string(data).unwrap_or_else(|_| "{}".to_string());
    if is_error {
        json!({
            "content": [{ "type": "text", "text": text }],
            "isError": true,
        })
    } else {
        json!({
            "content": [{ "type": "text", "text": text }],
        })
    }
}

fn normalize_mcp_tool_call_name(raw_name: &str) -> String {
    let trimmed = raw_name.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    let stripped = lower
        .strip_prefix("mcp__teza__")
        .or_else(|| lower.strip_prefix("mcp_teza_"))
        .or_else(|| lower.strip_prefix("mcp:teza:"))
        .or_else(|| lower.strip_prefix("mcp/teza/"))
        .or_else(|| lower.strip_prefix("mcp.teza."))
        .or_else(|| lower.strip_prefix("teza__"))
        .or_else(|| lower.strip_prefix("teza/"))
        .or_else(|| lower.strip_prefix("teza:"))
        .or_else(|| lower.strip_prefix("teza."))
        .unwrap_or(&lower);
    stripped.trim().to_string()
}

async fn handle_jsonrpc_message(
    msg: Value,
    session_id: &str,
    ctx: &McpServerContext,
) -> HttpResponse {
    let Some(obj) = msg.as_object() else {
        return HttpResponse::json(
            200,
            &jsonrpc_error(Value::Null, -32600, "Invalid JSON-RPC request object"),
        );
    };
    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return HttpResponse::json(
            200,
            &jsonrpc_error(
                obj.get("id").cloned().unwrap_or(Value::Null),
                -32600,
                "Missing JSON-RPC method",
            ),
        );
    };
    let id_opt = obj.get("id").filter(|v| !v.is_null()).cloned();
    let params = obj
        .get("params")
        .cloned()
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));

    // JSON-RPC notifications (no `id`) -> HTTP 202 Accepted.
    if id_opt.is_none() || method == "notifications/initialized" || method.starts_with("notifications/") {
        return HttpResponse::empty(202);
    }
    let id = id_opt.unwrap_or(Value::Null);

    match method {
        "initialize" => HttpResponse::json(
            200,
            &jsonrpc_result(
                id,
                json!({
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {
                        "tools": {}
                    },
                    "serverInfo": {
                        "name": MCP_SERVER_NAME,
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
            ),
        ),
        "ping" => HttpResponse::json(200, &jsonrpc_result(id, json!({}))),
        "tools/list" => {
            let cfg = ctx.deps.ai_config.lock().await.clone();
            let names = exposed_tool_names_for_config(&cfg);
            let tools: Vec<Value> = names.iter().map(|n| build_tool_schema(n)).collect();
            HttpResponse::json(200, &jsonrpc_result(id, json!({ "tools": tools })))
        }
        "tools/call" => {
            let raw_name = params
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let tool_name = normalize_mcp_tool_call_name(raw_name);
            if tool_name.is_empty() {
                return HttpResponse::json(
                    200,
                    &jsonrpc_error(id, -32602, "Missing tool name in tools/call"),
                );
            }
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
            let result = execute_mcp_tool_call(&tool_name, args, session_id, ctx).await;
            HttpResponse::json(200, &jsonrpc_result(id, result))
        }
        _ => HttpResponse::json(
            200,
            &jsonrpc_error(id, -32601, format!("Method not found: {method}")),
        ),
    }
}

// ============================================================================
// Tool Dispatch, Policy Enforcement & Audit Recording
// ============================================================================

async fn execute_mcp_tool_call(
    tool_name: &str,
    args: Value,
    session_id: &str,
    ctx: &McpServerContext,
) -> Value {
    let cfg = ctx.deps.ai_config.lock().await.clone();
    let category = tool_category(tool_name);

    if !is_tool_exposed_for_config(tool_name, &cfg) {
        let msg = format!(
            "Công cụ '{tool_name}' chưa được cấp quyền (Teza={}, System={}).",
            cfg.teza_access_level.as_str(),
            cfg.system_access_level.as_str()
        );
        ctx.record_audit(
            session_id,
            tool_name,
            category,
            "blocked",
            false,
            format!("Chặn công cụ chưa mở quyền: {tool_name}"),
            Some(msg.clone()),
        );
        return mcp_tool_result(&json!({ "ok": false, "error": msg }), true);
    }

    let exec_res: Result<(ApprovalOutcome, String, Value), (String, String, String)> = match tool_name
    {
        // ---- Teza Read & Draft (T1+) ----
        "get_account_info" => wrap_auto(tool_get_account_info(ctx).await, "Xem thông tin tài khoản"),
        "list_threads" => wrap_auto(tool_list_threads(&args, ctx).await, "Liệt kê hội thoại"),
        "get_thread_details" => {
            wrap_auto(tool_get_thread_details(&args, ctx).await, "Xem chi tiết hội thoại")
        }
        "get_messages" => wrap_auto(tool_get_messages(&args, ctx).await, "Đọc lịch sử tin nhắn"),
        "search_messages" => {
            wrap_auto(tool_search_messages(&args, ctx).await, "Tìm kiếm tin nhắn")
        }
        "list_friends" => wrap_auto(tool_list_friends(&args, ctx).await, "Xem danh sách bạn bè"),
        "list_folders" => wrap_auto(tool_list_folders(ctx).await, "Xem thư mục hội thoại"),
        "list_schedules" => {
            wrap_auto(tool_list_schedules(&args, ctx).await, "Xem danh sách tin hẹn giờ")
        }
        "export_attachment" => {
            wrap_auto(tool_export_attachment(&args, ctx).await, "Xuất tệp đính kèm")
        }
        "draft_message" => wrap_auto(tool_draft_message(&args, ctx).await, "Soạn bản nháp tin nhắn"),

        // ---- Teza Control (T2+) ----
        "send_message" => tool_send_message(&args, &cfg, session_id, ctx).await,
        "send_attachment" => tool_send_attachment(&args, &cfg, session_id, ctx).await,
        "react_message" => tool_react_message(&args, &cfg, session_id, ctx).await,
        "recall_or_delete_message" => {
            tool_recall_or_delete_message(&args, &cfg, session_id, ctx).await
        }
        "manage_thread_state" => tool_manage_thread_state(&args, &cfg, ctx).await,
        "pin_chat_message" => tool_pin_chat_message(&args, &cfg, session_id, ctx).await,
        "create_schedule" => tool_create_schedule(&args, &cfg, session_id, ctx).await,
        "manage_schedule" => tool_manage_schedule(&args, &cfg, session_id, ctx).await,
        "create_poll" => tool_create_poll(&args, &cfg, session_id, ctx).await,
        "create_reminder" => tool_create_reminder(&args, &cfg, session_id, ctx).await,
        "manage_social" => tool_manage_social(&args, &cfg, session_id, ctx).await,

        // ---- Windows & Office System Tools (S1+) ----
        "win_list_dir" => wrap_auto(tool_win_list_dir(&args, &cfg, ctx).await, "Liệt kê thư mục"),
        "win_find_files" => wrap_auto(tool_win_find_files(&args, &cfg, ctx).await, "Tìm tệp Windows"),
        "win_read_file" => wrap_auto(tool_win_read_file(&args, &cfg, ctx).await, "Đọc tệp Windows"),
        "win_write_file" => tool_win_write_file(&args, &cfg, session_id, ctx).await,
        "win_run_powershell" => tool_win_run_powershell(&args, &cfg, session_id, ctx).await,
        "win_open_path" => tool_win_open_path(&args, &cfg, session_id, ctx).await,

        // ---- Obsidian Vault Tools ----
        "obsidian_search_notes" => wrap_auto(
            tool_obsidian_search_notes(&args, &cfg, ctx).await,
            "Tìm ghi chú Obsidian",
        ),
        "obsidian_read_note" => wrap_auto(
            tool_obsidian_read_note(&args, &cfg, ctx).await,
            "Đọc ghi chú Obsidian",
        ),
        "obsidian_write_note" => tool_obsidian_write_note(&args, &cfg, session_id, ctx).await,
        "obsidian_append_daily_note" => {
            tool_obsidian_append_daily_note(&args, &cfg, session_id, ctx).await
        }

        // ---- Teza Mini App Builder Tools (`allow_miniapp_builder == true`) ----
        "miniapp_get_sdk_spec" => wrap_auto(
            tool_miniapp_get_sdk_spec(&args, ctx).await,
            "Đọc tài liệu SDK Mini App",
        ),
        "miniapp_list_installed" => wrap_auto(
            tool_miniapp_list_installed(&args, ctx).await,
            "Liệt kê Mini App đã cài & dựng sẵn",
        ),
        "miniapp_fork_to_draft" => wrap_auto(
            tool_miniapp_fork_to_draft(&args, ctx).await,
            "Sao chép Mini App ra bản nháp để sửa",
        ),
        "miniapp_list_drafts" => wrap_auto(
            tool_miniapp_list_drafts(ctx).await,
            "Liệt kê bản nháp Mini App",
        ),
        "miniapp_read_draft_file" => wrap_auto(
            tool_miniapp_read_draft_file(&args, ctx).await,
            "Đọc tệp bản nháp Mini App",
        ),
        "miniapp_write_draft_file" => wrap_auto(
            tool_miniapp_write_draft_file(&args, ctx).await,
            "Ghi tệp bản nháp Mini App",
        ),
        "miniapp_validate_draft" => wrap_auto(
            tool_miniapp_validate_draft(&args, ctx).await,
            "Kiểm định bản nháp Mini App",
        ),
        "miniapp_preview_draft" => wrap_auto(
            tool_miniapp_preview_draft(&args, ctx).await,
            "Mở xem trước Sandbox Mini App",
        ),
        "miniapp_pack_and_install" => {
            tool_miniapp_pack_and_install(&args, session_id, ctx).await
        }
        "miniapp_submit_to_group" => {
            tool_miniapp_submit_to_group(&args, session_id, ctx).await
        }

        _ => Err((
            "blocked".to_string(),
            format!("Công cụ không tồn tại: {tool_name}"),
            format!("Unknown tool: {tool_name}"),
        )),
    };

    match exec_res {
        Ok((decision, summary, value)) => {
            ctx.record_audit(
                session_id,
                tool_name,
                category,
                decision.audit_str(),
                true,
                summary,
                None,
            );
            mcp_tool_result(&value, false)
        }
        Err((decision, summary, err_msg)) => {
            ctx.record_audit(
                session_id,
                tool_name,
                category,
                &decision,
                false,
                summary,
                Some(err_msg.clone()),
            );
            mcp_tool_result(&json!({ "ok": false, "error": err_msg }), true)
        }
    }
}

fn wrap_auto(
    res: Result<(String, Value), String>,
    fallback_summary: &str,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    match res {
        Ok((summary, val)) => Ok((ApprovalOutcome::Auto, summary, val)),
        Err(err) => {
            let decision = if err.contains("bị chặn") || err.contains("allowed_roots") {
                "blocked"
            } else {
                "auto"
            };
            Err((decision.to_string(), fallback_summary.to_string(), err))
        }
    }
}

fn enforce_allowed_thread_scope(cfg: &AiConfig, thread_id: &str) -> Result<(), (String, String, String)> {
    if cfg.teza_access_level != TezaAccessLevel::Autonomous
        || cfg.zeroclaw_allowed_thread_ids.is_empty()
    {
        return Ok(());
    }
    let clean_tid = thread_id.trim();
    let clean_gid = clean_group_id(clean_tid);
    let allowed = cfg.zeroclaw_allowed_thread_ids.iter().any(|item| {
        let trimmed = item.trim();
        trimmed == clean_tid || (!clean_gid.is_empty() && clean_group_id(trimmed) == clean_gid)
    });
    if !allowed {
        let err = format!(
            "Hội thoại '{clean_tid}' không nằm trong danh sách cho phép tự động (zeroclaw_allowed_thread_ids)."
        );
        return Err(("blocked".to_string(), format!("Chặn ghi ngoài phạm vi: {clean_tid}"), err));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn maybe_require_approval(
    ctx: &McpServerContext,
    need_approval: bool,
    session_id: &str,
    tool_name: &str,
    grant_key: &str,
    category: &str,
    risk: &str,
    title: String,
    summary: String,
    details: Value,
) -> Result<ApprovalOutcome, (String, String, String)> {
    if !need_approval {
        return Ok(ApprovalOutcome::Auto);
    }
    let outcome = ctx
        .approvals
        .request_approval(
            &ctx.sink,
            session_id,
            tool_name,
            grant_key,
            category,
            risk,
            title,
            summary.clone(),
            details,
        )
        .await;
    if outcome.is_allowed() {
        let live_cfg = ctx.deps.ai_config.lock().await.clone();
        let canonical_tool = if tool_name == "kick_group_member" || tool_name == "leave_group" {
            "manage_social"
        } else {
            tool_name
        };
        if !is_tool_exposed_for_config(canonical_tool, &live_cfg) {
            return Err((
                "blocked".to_string(),
                summary,
                format!(
                    "Quyền thực thi công cụ '{tool_name}' đã bị thu hồi trước khi duyệt hoàn tất."
                ),
            ));
        }
        Ok(outcome)
    } else {
        let reason = match outcome {
            ApprovalOutcome::Deny => "Người dùng đã từ chối hành động này.".to_string(),
            ApprovalOutcome::Timeout => {
                "Hết thời gian chờ duyệt (180s), hành động đã bị hủy.".to_string()
            }
            ApprovalOutcome::Cancelled => "Hành động đã bị hủy bởi E-Stop hoặc đăng xuất.".to_string(),
            _ => "Hành động không được phép.".to_string(),
        };
        let audit_decision = match outcome {
            ApprovalOutcome::Timeout => "timeout",
            _ => "deny",
        };
        Err((audit_decision.to_string(), summary, reason))
    }
}

async fn lookup_thread_display_and_kind(
    store_arc: &Arc<Mutex<MessageStore>>,
    thread_id: &str,
) -> (String, ThreadKind) {
    let store = store_arc.lock().await;
    let title = store
        .list_threads(FolderFilter::All)
        .ok()
        .and_then(|list| list.into_iter().find(|t| t.id == thread_id))
        .map(|t| t.title)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| thread_id.to_string());
    let kind = store
        .get_thread_kind(thread_id)
        .ok()
        .flatten()
        .unwrap_or(ThreadKind::Direct);
    (title, kind)
}

async fn require_authenticated_session(
    ctx: &McpServerContext,
) -> Result<Session, String> {
    let sess = ctx.deps.session.lock().await;
    if !sess.is_authenticated() {
        return Err("Chưa đăng nhập tài khoản Teza (cần quét mã QR trước).".into());
    }
    Ok(sess.clone_shallow())
}

async fn handle_session_error(ctx: &McpServerContext, err: anyhow::Error, prefix: &str) -> String {
    if let Some(SessionError::Expired { code }) = err.downcast_ref::<SessionError>() {
        let reason = format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
        ctx.sink.clear_expired_session(reason.clone()).await;
        return reason;
    }
    format!("{prefix}: {err}")
}

async fn persist_sent_message(
    ctx: &McpServerContext,
    msg: MessageDto,
) -> Result<MessageDto, String> {
    let (saved_msg, merged_into_existing, created) = {
        let mut store = ctx.deps.store.lock().await;
        let (saved, merged_existing) = if crate::commands::chat::is_reminder_for_dedupe(&msg) {
            let (m, updated_existing, _deleted) = store
                .upsert_or_merge_reminder_message(&msg)
                .map_err(|e| e.to_string())?;
            (m, updated_existing)
        } else {
            store.upsert_message(&msg).map_err(|e| e.to_string())?;
            (msg, false)
        };
        let preview = format_thread_preview(&saved.text, true, "", false);
        let created = store
            .update_thread_preview_returning_created(&saved.thread_id, &preview, saved.ts, false, true)
            .unwrap_or(false);
        (saved, merged_existing, created)
    };
    ctx.sink.emit_json(
        if merged_into_existing {
            "core://message-updated"
        } else {
            "core://message-new"
        },
        &saved_msg,
    );
    if created {
        ctx.sink.emit_json("core://threads-updated", &Value::Null);
    }
    ctx.sink.notify_gdrive_sync();
    Ok(saved_msg)
}

// ============================================================================
// Group A: Teza Read & Draft Tools (1–10)
// ============================================================================

async fn tool_get_account_info(ctx: &McpServerContext) -> Result<(String, Value), String> {
    let (authenticated, uid, display_name, avatar) = {
        let sess = ctx.deps.session.lock().await;
        (
            sess.is_authenticated(),
            sess.profile.uid.clone(),
            sess.profile.display_name.clone(),
            sess.profile.avatar.clone(),
        )
    };
    let active_thread_id = ctx.deps.active_thread_id.lock().await.clone();
    let (total_threads, total_unread) = {
        let store = ctx.deps.store.lock().await;
        let list = store.list_threads(FolderFilter::All).unwrap_or_default();
        let unread: u64 = list.iter().map(|t| u64::from(t.unread_count)).sum();
        (list.len(), unread)
    };
    let val = json!({
        "authenticated": authenticated,
        "uid": uid,
        "display_name": display_name,
        "avatar": avatar,
        "active_thread_id": active_thread_id,
        "total_threads": total_threads,
        "total_unread": total_unread,
    });
    Ok((
        format!("Tài khoản {} ({total_threads} hội thoại, {total_unread} chưa đọc)", if display_name.is_empty() { "chưa đăng nhập" } else { &display_name }),
        val,
    ))
}

async fn tool_list_threads(args: &Value, ctx: &McpServerContext) -> Result<(String, Value), String> {
    let kind_str = opt_str(args, "kind").unwrap_or("all").to_ascii_lowercase();
    let unread_only = opt_bool(args, "unread_only").unwrap_or(false);
    let query = opt_str(args, "query").unwrap_or("").trim().to_string();
    let limit = opt_usize(args, "limit").unwrap_or(50).clamp(1, 200);

    let folder = match kind_str.as_str() {
        "direct" => FolderFilter::Direct,
        "group" => FolderFilter::Group,
        "cloud" => FolderFilter::Cloud,
        _ => FolderFilter::All,
    };

    let mut threads = {
        let store = ctx.deps.store.lock().await;
        store.list_threads(folder).map_err(|e| e.to_string())?
    };

    threads.retain(|t| !t.is_hidden);
    if unread_only {
        threads.retain(|t| t.unread_count > 0);
    }
    if !query.is_empty() {
        let q_norm = strip_vi_accents(&query);
        threads.retain(|t| {
            strip_vi_accents(&t.title).contains(&q_norm)
                || strip_vi_accents(&t.last_preview).contains(&q_norm)
                || t.id.eq_ignore_ascii_case(&query)
        });
    }
    let total_matched = threads.len();
    threads.truncate(limit);

    let items: Vec<Value> = threads.iter().map(thread_summary_json).collect();
    Ok((
        format!("Liệt kê {}/{total_matched} hội thoại", items.len()),
        json!({
            "total_matched": total_matched,
            "threads": items,
        }),
    ))
}

fn thread_summary_json(t: &ThreadDto) -> Value {
    json!({
        "thread_id": t.id,
        "title": t.title,
        "kind": t.kind,
        "last_preview": t.last_preview,
        "last_ts": t.last_ts,
        "unread_count": t.unread_count,
        "is_pinned": t.is_pinned,
        "is_muted": t.is_muted,
        "is_archived": t.is_archived,
    })
}

async fn resolve_mcp_thread_id(raw_id: &str, ctx: &McpServerContext) -> Result<String, String> {
    let trimmed = raw_id.trim();
    if trimmed.is_empty() {
        return Err("Thiếu tham số bắt buộc 'thread_id'".into());
    }
    if trimmed.eq_ignore_ascii_case("active") || trimmed.eq_ignore_ascii_case("current") {
        let active = ctx.deps.active_thread_id.lock().await.clone();
        return active
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                "Hiện chưa mở cuộc trò chuyện nào trong Teza; hãy gọi list_threads để lấy thread_id cụ thể.".into()
            });
    }
    let store = ctx.deps.store.lock().await;
    if store.get_thread_by_id(trimmed).ok().flatten().is_some() {
        return Ok(trimmed.to_string());
    }
    let clean_target = clean_group_id(trimmed).trim().to_string();
    if !clean_target.is_empty() {
        if let Ok(threads) = store.list_threads(FolderFilter::All) {
            if let Some(matched) = threads.into_iter().find(|t| {
                !t.is_hidden
                    && (t.id.eq_ignore_ascii_case(trimmed)
                        || clean_group_id(&t.id).trim() == clean_target)
            }) {
                return Ok(matched.id);
            }
        }
    }
    Ok(trimmed.to_string())
}

async fn tool_get_thread_details(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let raw_thread_id = req_str(args, "thread_id")?;
    let thread_id = resolve_mcp_thread_id(&raw_thread_id, ctx).await?;
    let (thread_opt, kind, pinned_msgs, media_items, file_items, link_items, known_profiles) = {
        let store = ctx.deps.store.lock().await;
        let thread_opt = store
            .list_threads(FolderFilter::All)
            .ok()
            .and_then(|list| list.into_iter().find(|t| t.id == thread_id));
        let kind = thread_opt
            .as_ref()
            .map(|t| t.kind)
            .or_else(|| store.get_thread_kind(&thread_id).ok().flatten())
            .unwrap_or(ThreadKind::Direct);
        let pinned = store
            .list_pinned_messages(&thread_id, 30)
            .unwrap_or_default();
        let (media, files) = store
            .list_thread_media(&thread_id, 30)
            .unwrap_or_default();
        let links = store
            .list_thread_links(&thread_id, 30)
            .unwrap_or_default();
        let known = if kind == ThreadKind::Group {
            store.resolve_known_profiles().unwrap_or_default()
        } else {
            HashMap::new()
        };
        (thread_opt, kind, pinned, media, files, links, known)
    };

    let mut total_members = None;
    let mut members = Vec::new();
    let mut creator_id = String::new();
    let mut admin_ids = Vec::new();
    if kind == ThreadKind::Group {
        let sess_snapshot = {
            let sess = ctx.deps.session.lock().await;
            sess.clone_shallow()
        };
        if sess_snapshot.is_authenticated() {
            if let Ok(details) =
                threads::fetch_group_details(&sess_snapshot, &thread_id, &known_profiles).await
            {
                total_members = details.total_members;
                members = details.members;
                creator_id = details.creator_id;
                admin_ids = details.admin_ids;
            }
        }
    }

    let pinned_json: Vec<Value> = pinned_msgs.iter().map(message_compact_json).collect();
    let files_json: Vec<Value> = file_items.iter().map(message_compact_json).collect();
    let media_json: Vec<Value> = media_items.iter().map(message_compact_json).collect();
    let links_json: Vec<Value> = link_items.iter().map(message_compact_json).collect();

    Ok((
        format!("Xem chi tiết hội thoại {thread_id}"),
        json!({
            "thread_id": thread_id,
            "thread": thread_opt.as_ref().map(thread_summary_json),
            "kind": kind,
            "total_members": total_members,
            "creator_id": creator_id,
            "admin_ids": admin_ids,
            "members": members,
            "pinned_messages": pinned_json,
            "file_items": files_json,
            "media_items": media_json,
            "link_items": links_json,
        }),
    ))
}

fn message_compact_json(m: &MessageDto) -> Value {
    let has_attachment = m
        .attachment_url
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        || m.attachment_name
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty() && !s.starts_with("teza-poll:") && !s.starts_with("teza-reminder:"));
    json!({
        "msg_id": m.msg_id,
        "thread_id": m.thread_id,
        "sender_id": m.sender_id,
        "sender_name": m.sender_name,
        "text": m.text,
        "ts": m.ts,
        "is_outgoing": m.is_outgoing,
        "is_recalled": m.is_recalled,
        "is_pinned": m.is_pinned,
        "msg_type": m.msg_type,
        "quote": m.quote,
        "reactions": m.reactions,
        "attachment_name": m.attachment_name,
        "has_attachment": has_attachment,
    })
}

async fn tool_get_messages(args: &Value, ctx: &McpServerContext) -> Result<(String, Value), String> {
    let raw_thread_id = req_str(args, "thread_id")?;
    let thread_id = resolve_mcp_thread_id(&raw_thread_id, ctx).await?;
    let limit = opt_usize(args, "limit").unwrap_or(40).clamp(1, 150);
    let before_ts = opt_i64(args, "before_ts")
        .filter(|&ts| ts > 0)
        .map(normalize_ts_ms);
    let include_recalled = opt_bool(args, "include_recalled").unwrap_or(false);

    let (thread_title, msgs) = {
        let store = ctx.deps.store.lock().await;
        let title = store
            .get_thread_by_id(&thread_id)
            .ok()
            .flatten()
            .map(|t| t.title)
            .filter(|s| !s.trim().is_empty());
        let fetch_limit = if include_recalled {
            limit
        } else {
            (limit.saturating_mul(2)).min(250)
        };
        let mut loaded = store
            .load_messages(&thread_id, before_ts, fetch_limit)
            .map_err(|e| e.to_string())?;
        if !include_recalled {
            loaded.retain(|m| !m.is_recalled);
            if loaded.len() > limit {
                let excess = loaded.len() - limit;
                loaded.drain(0..excess);
            }
        }
        (title, loaded)
    };
    let items: Vec<Value> = msgs.iter().map(message_compact_json).collect();
    Ok((
        format!("Đọc {} tin nhắn từ {thread_id}", items.len()),
        json!({
            "thread_id": thread_id,
            "thread_title": thread_title,
            "count": items.len(),
            "messages": items,
        }),
    ))
}

async fn tool_search_messages(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let query = req_str(args, "query")?;
    let thread_filter = match opt_str_owned(args, "thread_id") {
        Some(raw_tid) => Some(resolve_mcp_thread_id(&raw_tid, ctx).await?),
        None => None,
    };
    let limit = opt_usize(args, "limit").unwrap_or(30).clamp(1, 100);
    let include_recalled = opt_bool(args, "include_recalled").unwrap_or(false);

    let (messages, matching_threads) = {
        let store = ctx.deps.store.lock().await;
        let fetch_limit = if thread_filter.is_some() || !include_recalled {
            200
        } else {
            limit
        };
        let mut hits = store
            .search_messages(&query, fetch_limit)
            .map_err(|e| e.to_string())?;
        if !include_recalled {
            hits.retain(|m| !m.is_recalled);
        }
        if let Some(ref tid) = thread_filter {
            hits.retain(|m| m.thread_id == *tid);
        }
        hits.truncate(limit);
        let q_norm = strip_vi_accents(&query);
        let threads: Vec<ThreadDto> = store
            .list_threads(FolderFilter::All)
            .unwrap_or_default()
            .into_iter()
            .filter(|t| {
                !t.is_hidden
                    && thread_filter
                        .as_deref()
                        .is_none_or(|tid| t.id == tid)
                    && strip_vi_accents(&t.title).contains(&q_norm)
            })
            .take(20)
            .collect();
        (hits, threads)
    };

    let msg_json: Vec<Value> = messages.iter().map(message_compact_json).collect();
    let thread_json: Vec<Value> = matching_threads.iter().map(thread_summary_json).collect();
    Ok((
        format!(
            "Tìm '{}': {} tin nhắn, {} hội thoại",
            truncate_chars(&query, 40),
            msg_json.len(),
            thread_json.len()
        ),
        json!({
            "query": query,
            "messages": msg_json,
            "matching_threads": thread_json,
        }),
    ))
}

async fn tool_list_friends(args: &Value, ctx: &McpServerContext) -> Result<(String, Value), String> {
    let include_requests = opt_bool(args, "include_requests").unwrap_or(false);
    let friends: Vec<Value> = {
        let store = ctx.deps.store.lock().await;
        store
            .list_threads(FolderFilter::Direct)
            .map_err(|e| e.to_string())?
            .iter()
            .filter(|t| !t.is_hidden)
            .map(thread_summary_json)
            .collect()
    };

    let mut requests_val = Value::Null;
    let mut requests_note: Option<String> = None;
    if include_requests {
        let sess_snapshot = {
            let sess = ctx.deps.session.lock().await;
            sess.clone_shallow()
        };
        if sess_snapshot.is_authenticated() {
            match threads::list_friend_requests(&sess_snapshot).await {
                Ok(reqs) => {
                    requests_val = serde_json::to_value(reqs).unwrap_or(Value::Null);
                }
                Err(e) => {
                    requests_note = Some(handle_session_error(ctx, e, "Không tải được lời mời kết bạn").await);
                }
            }
        } else {
            requests_note = Some("Chưa đăng nhập để tải lời mời kết bạn trực tuyến".into());
        }
    }

    Ok((
        format!("Danh sách {} bạn bè", friends.len()),
        json!({
            "count": friends.len(),
            "friends": friends,
            "friend_requests": requests_val,
            "requests_note": requests_note,
        }),
    ))
}

async fn tool_list_folders(ctx: &McpServerContext) -> Result<(String, Value), String> {
    let folders = {
        let store = ctx.deps.store.lock().await;
        store.list_chat_folders().map_err(|e| e.to_string())?
    };
    Ok((
        format!("Danh sách {} thư mục chat", folders.len()),
        json!({
            "count": folders.len(),
            "folders": folders,
        }),
    ))
}

async fn tool_list_schedules(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let status = opt_str(args, "status")
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"));
    let limit = opt_usize(args, "limit").unwrap_or(50).clamp(1, 200);
    let items = {
        let store = ctx.deps.store.lock().await;
        store
            .list_scheduled_messages(status, limit)
            .map_err(|e| e.to_string())?
    };
    Ok((
        format!("Danh sách {} tin hẹn giờ", items.len()),
        json!({
            "count": items.len(),
            "schedules": items,
        }),
    ))
}

fn pick_unique_workspace_path(workspace_dir: &Path, filename: &str) -> PathBuf {
    let candidate = workspace_dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let stem = candidate
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("attachment");
    let ext = candidate.extension().and_then(|s| s.to_str());
    for idx in 1..=9999 {
        let next_name = match ext {
            Some(e) if !e.is_empty() => format!("{stem}_{idx}.{e}"),
            _ => format!("{stem}_{idx}"),
        };
        let next = workspace_dir.join(next_name);
        if !next.exists() {
            return next;
        }
    }
    workspace_dir.join(format!("{stem}_{}", now_ms()))
}

async fn tool_export_attachment(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let msg_id = req_str(args, "msg_id")?;
    let thread_id_opt = opt_str(args, "thread_id")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let msg = {
        let store = ctx.deps.store.lock().await;
        if let Some(ref tid) = thread_id_opt {
            store
                .get_message_by_ids(tid, &msg_id, None)
                .map_err(|e| e.to_string())?
        } else {
            let mut found = None;
            if let Ok(threads) = store.list_threads(FolderFilter::All) {
                for t in threads {
                    if let Ok(Some(m)) = store.get_message_by_ids(&t.id, &msg_id, None) {
                        found = Some(m);
                        break;
                    }
                }
            }
            found
        }
    }
    .ok_or_else(|| format!("Không tìm thấy tin nhắn {msg_id}"))?;

    std::fs::create_dir_all(&ctx.workspace_dir)
        .map_err(|e| format!("Không tạo được thư mục ai_workspace: {e}"))?;

    let raw_name = msg
        .attachment_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("attachment");
    let url_str = msg.attachment_url.as_deref().unwrap_or("").trim();
    let ext_hint = file_dialog::extract_extension_from_name(raw_name)
        .or_else(|| file_dialog::extract_extension_from_url(url_str));

    // 1. Try MediaVault cached object linked by `(thread_id, msg_id)` or `attachment_url`.
    let vault = ctx.deps.media_vault.read().await.clone();
    let mut cached_obj = {
        let store = ctx.deps.store.lock().await;
        store
            .lookup_media_by_msg(&msg.thread_id, &msg.msg_id, "primary")
            .ok()
            .flatten()
            .filter(|o| o.local_state == MEDIA_LOCAL_STATE_LOCAL)
    };
    if cached_obj.is_none() && !url_str.is_empty() {
        cached_obj = vault
            .lookup_local_by_url(&ctx.deps.store, url_str)
            .await
            .ok()
            .flatten();
    }

    if let Some(obj) = cached_obj {
        let final_ext = ext_hint
            .or_else(|| file_dialog::extension_from_mime(&obj.mime).map(str::to_string));
        let safe_name =
            file_dialog::sanitize_suggested_filename_preserving_ext(raw_name, final_ext.as_deref());
        let dst = pick_unique_workspace_path(&ctx.workspace_dir, &safe_name);
        let size_bytes = vault
            .export_to_path(&obj, &dst)
            .await
            .map_err(|e| format!("Không xuất được tệp từ MediaVault: {e}"))?;
        let display_path = file_dialog::normalize_os_display_path(&dst)
            .to_string_lossy()
            .into_owned();
        let filename = dst
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&safe_name)
            .to_string();
        return Ok((
            format!("Xuất tệp {filename} ({size_bytes} B)"),
            json!({
                "ok": true,
                "path": display_path,
                "filename": filename,
                "size_bytes": size_bytes,
                "thread_id": msg.thread_id,
                "msg_id": msg.msg_id,
            }),
        ));
    }

    // 2. Try previously saved local path recorded in store.
    let saved_path_opt = {
        let store = ctx.deps.store.lock().await;
        store
            .get_message_saved_path(&msg.thread_id, &msg.msg_id)
            .ok()
            .flatten()
    };
    if let Some(saved_str) = saved_path_opt {
        let src = PathBuf::from(saved_str.trim());
        if let Ok(resolved) = resolve_path_safely(&src) {
            if resolved.is_file()
                && !is_path_forbidden(&resolved, &ctx.workspace_dir, &ctx.paths.root)
            {
                let src_ext = resolved
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|s| s.to_ascii_lowercase());
                let safe_name = file_dialog::sanitize_suggested_filename_preserving_ext(
                    raw_name,
                    ext_hint.as_deref().or(src_ext.as_deref()),
                );
                let dst = pick_unique_workspace_path(&ctx.workspace_dir, &safe_name);
                let size_bytes = std::fs::copy(&resolved, &dst)
                    .map_err(|e| format!("Không sao chép được tệp vào ai_workspace: {e}"))?;
                let display_path = file_dialog::normalize_os_display_path(&dst)
                    .to_string_lossy()
                    .into_owned();
                let filename = dst
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&safe_name)
                    .to_string();
                return Ok((
                    format!("Xuất tệp {filename} ({size_bytes} B)"),
                    json!({
                        "ok": true,
                        "path": display_path,
                        "filename": filename,
                        "size_bytes": size_bytes,
                        "thread_id": msg.thread_id,
                        "msg_id": msg.msg_id,
                    }),
                ));
            }
        }
    }

    // 3. Try downloading remote attachment URL into MediaVault if authenticated.
    if url_str.starts_with("http://") || url_str.starts_with("https://") {
        let sess_snapshot = {
            let sess = ctx.deps.session.lock().await;
            sess.clone_shallow()
        };
        if sess_snapshot.is_authenticated() {
            let kind_hint = if msg.msg_type.contains("photo") || msg.msg_type.contains("image") {
                "image"
            } else if msg.msg_type.contains("video") {
                "video"
            } else if msg.msg_type.contains("voice") || msg.msg_type.contains("audio") {
                "audio"
            } else {
                "file"
            };
            let obj = vault
                .ensure_cached_url(
                    &sess_snapshot,
                    &ctx.deps.store,
                    url_str,
                    kind_hint,
                    Some((msg.thread_id.as_str(), msg.msg_id.as_str())),
                    |_, _| {},
                )
                .await
                .map_err(|e| format!("Không tải được tệp đính kèm từ máy chủ: {e}"))?;
            let final_ext = ext_hint
                .or_else(|| file_dialog::extension_from_mime(&obj.mime).map(str::to_string));
            let safe_name = file_dialog::sanitize_suggested_filename_preserving_ext(
                raw_name,
                final_ext.as_deref(),
            );
            let dst = pick_unique_workspace_path(&ctx.workspace_dir, &safe_name);
            let size_bytes = vault
                .export_to_path(&obj, &dst)
                .await
                .map_err(|e| format!("Không xuất được tệp vào ai_workspace: {e}"))?;
            let display_path = file_dialog::normalize_os_display_path(&dst)
                .to_string_lossy()
                .into_owned();
            let filename = dst
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&safe_name)
                .to_string();
            return Ok((
                format!("Xuất tệp {filename} ({size_bytes} B)"),
                json!({
                    "ok": true,
                    "path": display_path,
                    "filename": filename,
                    "size_bytes": size_bytes,
                    "thread_id": msg.thread_id,
                    "msg_id": msg.msg_id,
                }),
            ));
        }
    }

    Err(format!(
        "Tin nhắn {msg_id} không có tệp đính kèm cục bộ hoặc không thể tải xuống."
    ))
}

async fn tool_draft_message(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let thread_id = req_str(args, "thread_id")?;
    let text = req_str(args, "text")?;
    let open_thread = opt_bool(args, "open_thread").unwrap_or(true);

    ctx.sink.emit_json(
        "core://ai-compose-draft",
        &json!({
            "thread_id": thread_id,
            "text": text,
            "open_thread": open_thread,
        }),
    );

    Ok((
        format!("Điền bản nháp vào {thread_id}"),
        json!({
            "ok": true,
            "thread_id": thread_id,
            "open_thread": open_thread,
            "text_len": text.chars().count(),
        }),
    ))
}

// ============================================================================
// Group B: Teza Control Tools (11–21)
// ============================================================================

async fn tool_send_message(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let thread_id = req_str(args, "thread_id")
        .map_err(|e| ("auto".into(), "Gửi tin nhắn".into(), e))?;
    let text = req_str(args, "text")
        .map_err(|e| ("auto".into(), "Gửi tin nhắn".into(), e))?;
    let reply_to_msg_id = opt_str(args, "reply_to_msg_id")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    enforce_allowed_thread_scope(cfg, &thread_id)?;

    let sess_snapshot = require_authenticated_session(ctx)
        .await
        .map_err(|e| ("auto".into(), format!("Gửi tin tới {thread_id}"), e))?;
    let (title, kind) = lookup_thread_display_and_kind(&ctx.deps.store, &thread_id).await;

    let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
    let summary = format!("Gửi tin tới {title}: {}", truncate_chars(&text, 100));
    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "send_message",
        "send_message",
        "teza",
        "medium",
        format!("Gửi tin nhắn tới {title}"),
        summary.clone(),
        json!({
            "recipient": title,
            "recipient_name": title,
            "thread_title": title,
            "thread_id": thread_id,
            "text": text,
            "reply_to_msg_id": reply_to_msg_id,
        }),
    )
    .await?;

    let msg = if let Some(ref qid) = reply_to_msg_id {
        let quoted = {
            let store = ctx.deps.store.lock().await;
            store
                .get_message_by_ids(&thread_id, qid, None)
                .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?
                .ok_or_else(|| {
                    (
                        decision.audit_str().into(),
                        summary.clone(),
                        format!("Không tìm thấy tin nhắn gốc '{qid}' để trả lời"),
                    )
                })?
        };
        match messaging::send_quote(&sess_snapshot, &thread_id, kind, &text, &quoted).await {
            Ok(m) => m,
            Err(e) => {
                let err = handle_session_error(ctx, e, "Gửi tin trả lời thất bại").await;
                return Err((decision.audit_str().into(), summary, err));
            }
        }
    } else {
        match messaging::send_text(&sess_snapshot, &thread_id, kind, &text).await {
            Ok(m) => m,
            Err(e) => {
                let err = handle_session_error(ctx, e, "Gửi tin nhắn thất bại").await;
                return Err((decision.audit_str().into(), summary, err));
            }
        }
    };

    let saved = persist_sent_message(ctx, msg)
        .await
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;
    Ok((
        decision,
        summary,
        json!({
            "ok": true,
            "msg_id": saved.msg_id,
            "thread_id": saved.thread_id,
            "ts": saved.ts,
        }),
    ))
}

async fn tool_send_attachment(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let thread_id = req_str(args, "thread_id")
        .map_err(|e| ("auto".into(), "Gửi tệp đính kèm".into(), e))?;
    let file_path_raw = req_str(args, "file_path")
        .map_err(|e| ("auto".into(), "Gửi tệp đính kèm".into(), e))?;
    let caption = opt_str(args, "caption").unwrap_or("").trim().to_string();

    enforce_allowed_thread_scope(cfg, &thread_id)?;

    let (resolved, size_bytes) =
        validate_attachment_source_path(&file_path_raw, cfg, &ctx.workspace_dir, &ctx.paths.root)
            .map_err(|e| ("blocked".into(), format!("Chặn gửi tệp: {file_path_raw}"), e))?;
    let sess_snapshot = require_authenticated_session(ctx)
        .await
        .map_err(|e| ("auto".into(), format!("Gửi tệp tới {thread_id}"), e))?;
    let (title, kind) = lookup_thread_display_and_kind(&ctx.deps.store, &thread_id).await;

    let file_name = resolved
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("attachment")
        .to_string();
    let display_path = file_dialog::normalize_os_display_path(&resolved)
        .to_string_lossy()
        .into_owned();
    let summary = format!("Gửi tệp '{file_name}' tới {title}");

    let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "send_attachment",
        "send_attachment",
        "teza",
        "medium",
        format!("Gửi tệp đính kèm tới {title}"),
        summary.clone(),
        json!({
            "recipient": title,
            "recipient_name": title,
            "thread_title": title,
            "thread_id": thread_id,
            "attachment": display_path,
            "file_path": display_path,
            "file_name": file_name,
            "size_bytes": size_bytes,
            "text": caption,
        }),
    )
    .await?;

    let msg = match messaging::send_attachment_file(
        &sess_snapshot,
        &thread_id,
        kind,
        &resolved,
        &caption,
    )
    .await
    {
        Ok(m) => m,
        Err(e) => {
            let err = handle_session_error(ctx, e, "Gửi tệp đính kèm thất bại").await;
            return Err((decision.audit_str().into(), summary, err));
        }
    };

    let saved = persist_sent_message(ctx, msg)
        .await
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;

    if saved.msg_type == "chat.file" && !caption.trim().is_empty() {
        match messaging::send_text(&sess_snapshot, &thread_id, kind, caption.trim()).await {
            Ok(cap_msg) => {
                let _ = persist_sent_message(ctx, cap_msg).await;
            }
            Err(e) => {
                if matches!(
                    e.downcast_ref::<zalo_core::session::SessionError>(),
                    Some(zalo_core::session::SessionError::Expired { .. })
                ) {
                    let err = handle_session_error(ctx, e, "Gửi chú thích tệp thất bại").await;
                    return Err((decision.audit_str().into(), summary, err));
                }
                eprintln!("[litechat][mcp] file companion caption failed (thread={thread_id}): {e}");
            }
        }
    }

    // Best-effort ingest into MediaVault matching `message_send_attachment_path`
    // (skip >100 MiB files so huge uploads never duplicate gigabytes into local vault).
    if crate::commands::media::should_auto_ingest_outgoing_attachment(size_bytes) {
        let vault = ctx.deps.media_vault.read().await.clone();
        let media_kind = if messaging::is_image_extension(&file_name) {
            "image"
        } else if saved.msg_type.contains("video") {
            "video"
        } else {
            "file"
        };
        let mime = messaging::mime_from_extension(&file_name);
        let _ = vault
            .ingest_local_file(
                &ctx.deps.store,
                &resolved,
                media_kind,
                mime,
                saved.attachment_url.as_deref(),
                Some((saved.thread_id.as_str(), saved.msg_id.as_str())),
                saved.attachment_name.as_deref().or(Some(file_name.as_str())),
            )
            .await;
    }
    ctx.sink.notify_gdrive_sync();

    Ok((
        decision,
        summary,
        json!({
            "ok": true,
            "msg_id": saved.msg_id,
            "thread_id": saved.thread_id,
            "file_name": file_name,
            "size_bytes": size_bytes,
            "ts": saved.ts,
        }),
    ))
}

async fn tool_react_message(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let thread_id = req_str(args, "thread_id")
        .map_err(|e| ("auto".into(), "Thả cảm xúc".into(), e))?;
    let msg_id = req_str(args, "msg_id")
        .map_err(|e| ("auto".into(), "Thả cảm xúc".into(), e))?;
    let emoji_raw = req_str(args, "emoji")
        .map_err(|e| ("auto".into(), "Thả cảm xúc".into(), e))?;
    let canonical = canonicalize_reaction_emoji(&emoji_raw)
        .unwrap_or_else(|| emoji_raw.trim().to_string());
    if canonical.is_empty() {
        return Err(("auto".into(), "Thả cảm xúc".into(), "Biểu tượng cảm xúc không hợp lệ".into()));
    }

    enforce_allowed_thread_scope(cfg, &thread_id)?;

    let sess_snapshot = require_authenticated_session(ctx)
        .await
        .map_err(|e| ("auto".into(), "Thả cảm xúc".into(), e))?;
    let (title, kind, msg) = {
        let store = ctx.deps.store.lock().await;
        let msg = store
            .get_message_by_ids(&thread_id, &msg_id, None)
            .map_err(|e| ("auto".into(), "Thả cảm xúc".into(), e.to_string()))?
            .ok_or_else(|| ("auto".into(), "Thả cảm xúc".into(), "Không tìm thấy tin nhắn".into()))?;
        let kind = store
            .get_thread_kind(&msg.thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let title = store
            .list_threads(FolderFilter::All)
            .ok()
            .and_then(|list| list.into_iter().find(|t| t.id == msg.thread_id))
            .map(|t| t.title)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| msg.thread_id.clone());
        (title, kind, msg)
    };

    let remove = msg.reactions.iter().any(|r| {
        r.me && (r.emoji == canonical
            || canonicalize_reaction_emoji(&r.emoji).as_deref() == Some(canonical.as_str()))
    });

    let summary = format!("Thả cảm xúc {canonical} trong {title}");
    let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "react_message",
        "react_message",
        "teza",
        "medium",
        format!("Thả cảm xúc {canonical}"),
        summary.clone(),
        json!({
            "recipient": title,
            "thread_id": msg.thread_id,
            "msg_id": msg.msg_id,
            "emoji": canonical,
            "remove": remove,
        }),
    )
    .await?;

    if let Err(e) =
        messaging::send_reaction(&sess_snapshot, &msg.thread_id, kind, &msg, &canonical, remove)
            .await
    {
        let err = handle_session_error(ctx, e, "Thả cảm xúc thất bại").await;
        return Err((decision.audit_str().into(), summary, err));
    }

    let updated = {
        let mut store = ctx.deps.store.lock().await;
        store
            .apply_reaction_event(
                &msg.thread_id,
                &msg.msg_id,
                msg.cli_msg_id.as_deref(),
                None,
                Some(&canonical),
                true,
                remove,
            )
            .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?
            .ok_or_else(|| {
                (
                    decision.audit_str().into(),
                    summary.clone(),
                    "Không cập nhật được cảm xúc".into(),
                )
            })?
    };
    ctx.sink.emit_json("core://message-updated", &updated);
    Ok((
        decision,
        summary,
        json!({
            "ok": true,
            "msg_id": updated.msg_id,
            "reactions": updated.reactions,
        }),
    ))
}

async fn tool_recall_or_delete_message(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let thread_id = req_str(args, "thread_id")
        .map_err(|e| ("auto".into(), "Thu hồi/xóa tin nhắn".into(), e))?;
    let msg_id = req_str(args, "msg_id")
        .map_err(|e| ("auto".into(), "Thu hồi/xóa tin nhắn".into(), e))?;
    let action = req_str(args, "action")
        .map_err(|e| ("auto".into(), "Thu hồi/xóa tin nhắn".into(), e))?
        .to_ascii_lowercase();
    if action != "recall" && action != "delete_local" {
        return Err((
            "auto".into(),
            "Thu hồi/xóa tin nhắn".into(),
            "action phải là 'recall' hoặc 'delete_local'".into(),
        ));
    }

    enforce_allowed_thread_scope(cfg, &thread_id)?;

    let (title, kind, msg) = {
        let store = ctx.deps.store.lock().await;
        let msg = store
            .get_message_by_ids(&thread_id, &msg_id, None)
            .map_err(|e| ("auto".into(), "Thu hồi/xóa tin nhắn".into(), e.to_string()))?
            .ok_or_else(|| {
                ("auto".into(), "Thu hồi/xóa tin nhắn".into(), "Không tìm thấy tin nhắn".into())
            })?;
        let kind = store
            .get_thread_kind(&msg.thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let title = store
            .list_threads(FolderFilter::All)
            .ok()
            .and_then(|list| list.into_iter().find(|t| t.id == msg.thread_id))
            .map(|t| t.title)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| msg.thread_id.clone());
        (title, kind, msg)
    };

    let sess_snapshot = if action == "recall" {
        Some(
            require_authenticated_session(ctx)
                .await
                .map_err(|e| ("auto".into(), "Thu hồi tin nhắn".into(), e))?,
        )
    } else {
        None
    };

    let summary = format!(
        "{} tin nhắn {} trong {}",
        if action == "recall" { "Thu hồi" } else { "Xóa cục bộ" },
        msg.msg_id,
        title
    );
    let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "recall_or_delete_message",
        "recall_or_delete_message",
        "teza",
        "high",
        if action == "recall" {
            format!("Thu hồi tin nhắn trong {title}")
        } else {
            format!("Xóa cục bộ tin nhắn trong {title}")
        },
        summary.clone(),
        json!({
            "action": action,
            "recipient": title,
            "thread_id": msg.thread_id,
            "msg_id": msg.msg_id,
            "text": truncate_chars(&msg.text, 200),
        }),
    )
    .await?;

    if action == "recall" {
        let sess = sess_snapshot.expect("checked above");
        if let Err(e) = messaging::recall_message(&sess, &msg.thread_id, kind, &msg).await {
            let err = handle_session_error(ctx, e, "Thu hồi tin nhắn thất bại").await;
            return Err((decision.audit_str().into(), summary, err));
        }
        let (updated, orphans) = {
            let mut store = ctx.deps.store.lock().await;
            let orphans = if !store.get_keep_recalled_messages() {
                store
                    .cleanup_orphaned_media_for_msg(&msg.thread_id, &msg.msg_id)
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            let updated = store
                .mark_recalled(&msg.thread_id, &msg.msg_id)
                .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?
                .ok_or_else(|| {
                    (
                        decision.audit_str().into(),
                        summary.clone(),
                        "Không cập nhật được trạng thái thu hồi".into(),
                    )
                })?;
            (updated, orphans)
        };
        if !orphans.is_empty() {
            let vault = ctx.deps.media_vault.read().await.clone();
            vault.unlink_rel_paths(&orphans).await;
        }
        ctx.sink.emit_json("core://message-updated", &updated);
        ctx.sink.notify_gdrive_sync();
        Ok((
            decision,
            summary,
            json!({ "ok": true, "action": "recall", "msg_id": updated.msg_id }),
        ))
    } else {
        let orphans = {
            let mut store = ctx.deps.store.lock().await;
            let orphans = store
                .cleanup_orphaned_media_for_msg(&msg.thread_id, &msg.msg_id)
                .unwrap_or_default();
            store
                .delete_message(&msg.thread_id, &msg.msg_id)
                .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?;
            orphans
        };
        if !orphans.is_empty() {
            let vault = ctx.deps.media_vault.read().await.clone();
            vault.unlink_rel_paths(&orphans).await;
        }
        ctx.sink.emit_json(
            "core://message-deleted",
            &json!({ "thread_id": msg.thread_id, "msg_id": msg.msg_id }),
        );
        ctx.sink.emit_json("core://threads-updated", &Value::Null);
        ctx.sink.notify_gdrive_sync();
        Ok((
            decision,
            summary,
            json!({ "ok": true, "action": "delete_local", "msg_id": msg.msg_id }),
        ))
    }
}

async fn tool_manage_thread_state(
    args: &Value,
    cfg: &AiConfig,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let thread_id = req_str(args, "thread_id")
        .map_err(|e| ("auto".into(), "Quản lý trạng thái hội thoại".into(), e))?;
    let action = req_str(args, "action")
        .map_err(|e| ("auto".into(), "Quản lý trạng thái hội thoại".into(), e))?
        .to_ascii_lowercase();
    let mute_duration_secs = opt_i64(args, "mute_duration_secs");

    if action != "open_thread" {
        enforce_allowed_thread_scope(cfg, &thread_id)?;
    }

    if action == "open_thread" {
        ctx.sink
            .emit_json("core://ai-open-thread", &json!({ "thread_id": thread_id }));
        return Ok((
            ApprovalOutcome::Auto,
            format!("Mở hội thoại {thread_id}"),
            json!({ "ok": true, "thread_id": thread_id, "action": "open_thread" }),
        ));
    }

    let kind = {
        let store = ctx.deps.store.lock().await;
        match action.as_str() {
            "mark_read" => store.mark_thread_read(&thread_id),
            "mute" => {
                let until = mute_duration_secs
                    .filter(|d| *d > 0)
                    .map(|d| now_ms().saturating_add(d.saturating_mul(1000)))
                    .unwrap_or(0);
                store.set_thread_muted_until(&thread_id, true, until)
            }
            "unmute" => store.set_thread_muted_until(&thread_id, false, 0),
            "pin" => store.set_thread_pinned(&thread_id, true),
            "unpin" => store.set_thread_pinned(&thread_id, false),
            "archive" => store.set_thread_archived(&thread_id, true),
            "unarchive" => store.set_thread_archived(&thread_id, false),
            _ => {
                return Err((
                    "auto".into(),
                    "Quản lý trạng thái hội thoại".into(),
                    format!("Hành động không hợp lệ: {action}"),
                ));
            }
        }
        .map_err(|e| ("auto".into(), format!("Trạng thái {action}"), e.to_string()))?;
        store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct)
    };

    // Best-effort remote sync when authenticated (mirrors `lib.rs` thread commands).
    if thread_id != "cloud-me" {
        let sess_snapshot = {
            let sess = ctx.deps.session.lock().await;
            sess.clone_shallow()
        };
        if sess_snapshot.is_authenticated() {
            match action.as_str() {
                "mark_read" => {
                    let _ = threads::sync_unread_mark(&sess_snapshot, &thread_id, kind, false).await;
                }
                "mute" => {
                    let _ = threads::sync_mute_thread(
                        &sess_snapshot,
                        &thread_id,
                        kind,
                        true,
                        mute_duration_secs,
                    )
                    .await;
                }
                "unmute" => {
                    let _ = threads::sync_mute_thread(&sess_snapshot, &thread_id, kind, false, None)
                        .await;
                }
                "pin" => {
                    let _ = threads::sync_pin_thread(&sess_snapshot, &thread_id, kind, true).await;
                }
                "unpin" => {
                    let _ = threads::sync_pin_thread(&sess_snapshot, &thread_id, kind, false).await;
                }
                _ => {}
            }
        }
    }

    ctx.sink.emit_json("core://threads-updated", &Value::Null);
    ctx.sink.emit_json("core://threads-refresh", &Value::Null);

    Ok((
        ApprovalOutcome::Auto,
        format!("Cập nhật hội thoại {thread_id}: {action}"),
        json!({ "ok": true, "thread_id": thread_id, "action": action }),
    ))
}

async fn tool_pin_chat_message(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let thread_id = req_str(args, "thread_id")
        .map_err(|e| ("auto".into(), "Ghim tin nhắn".into(), e))?;
    let msg_id = req_str(args, "msg_id")
        .map_err(|e| ("auto".into(), "Ghim tin nhắn".into(), e))?;
    let unpin = opt_bool(args, "unpin").unwrap_or(false);
    let pinned = !unpin;

    enforce_allowed_thread_scope(cfg, &thread_id)?;

    let (title, _) = lookup_thread_display_and_kind(&ctx.deps.store, &thread_id).await;
    let summary = format!(
        "{} tin nhắn {msg_id} trong {title}",
        if pinned { "Ghim" } else { "Bỏ ghim" }
    );
    let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "pin_chat_message",
        "pin_chat_message",
        "teza",
        "medium",
        if pinned {
            format!("Ghim tin nhắn trong {title}")
        } else {
            format!("Bỏ ghim tin nhắn trong {title}")
        },
        summary.clone(),
        json!({
            "recipient": title,
            "thread_id": thread_id,
            "msg_id": msg_id,
            "pinned": pinned,
        }),
    )
    .await?;

    let updated = {
        let store = ctx.deps.store.lock().await;
        store
            .set_message_pinned(&thread_id, &msg_id, pinned)
            .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?
            .ok_or_else(|| {
                (
                    decision.audit_str().into(),
                    summary.clone(),
                    "Không tìm thấy tin nhắn để ghim".into(),
                )
            })?
    };
    ctx.sink.emit_json("core://message-updated", &updated);
    ctx.sink.notify_gdrive_sync();
    Ok((
        decision,
        summary,
        json!({ "ok": true, "msg_id": updated.msg_id, "is_pinned": updated.is_pinned }),
    ))
}

async fn tool_create_schedule(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let task_kind = opt_str(args, "task_kind")
        .unwrap_or("message")
        .trim()
        .to_ascii_lowercase();
    if !matches!(task_kind.as_str(), "message" | "ai_prompt") {
        return Err((
            "auto".into(),
            "Tạo lịch hẹn".into(),
            "task_kind phải là 'message' hoặc 'ai_prompt'".into(),
        ));
    }
    let thread_id = opt_str(args, "thread_id").unwrap_or("").trim().to_string();
    if task_kind == "message" && thread_id.is_empty() {
        return Err((
            "auto".into(),
            "Tạo tin hẹn giờ".into(),
            "Thiếu tham số thread_id".into(),
        ));
    }
    let text = opt_str(args, "text").unwrap_or("").trim().to_string();
    let att_raw = opt_str(args, "attachment_path").unwrap_or("").trim().to_string();
    let snapshot_attachment = opt_bool(args, "snapshot_attachment").unwrap_or(false);
    let send_at_raw = opt_i64(args, "send_at_ts")
        .ok_or_else(|| ("auto".into(), "Tạo tin hẹn giờ".into(), "Thiếu tham số send_at_ts".into()))?;
    let recurrence = opt_str(args, "recurrence").unwrap_or("once").trim().to_ascii_lowercase();
    let misfire_policy = opt_str(args, "misfire_policy")
        .unwrap_or("ask")
        .trim()
        .to_ascii_lowercase();

    if task_kind == "ai_prompt" {
        if text.is_empty() {
            return Err((
                "auto".into(),
                "Tạo tác vụ AI theo lịch".into(),
                "Cần nhập nội dung prompt (text) cho tác vụ AI theo lịch".into(),
            ));
        }
    } else if text.is_empty() && att_raw.is_empty() {
        return Err((
            "auto".into(),
            "Tạo tin hẹn giờ".into(),
            "Cần nhập text hoặc attachment_path".into(),
        ));
    }

    if !thread_id.is_empty() {
        enforce_allowed_thread_scope(cfg, &thread_id)?;
    }

    let send_at_ts = normalize_ts_ms(send_at_raw);
    let now = now_ms();
    if send_at_ts <= now {
        return Err((
            "auto".into(),
            "Tạo tin hẹn giờ".into(),
            "send_at_ts phải nằm trong tương lai (> thời điểm hiện tại)".into(),
        ));
    }
    if send_at_ts > now.saturating_add(MAX_SCHEDULE_FUTURE_MS) {
        return Err((
            "auto".into(),
            "Tạo tin hẹn giờ".into(),
            "send_at_ts vượt quá giới hạn tối đa 5 năm".into(),
        ));
    }

    let resolved_att = if !att_raw.is_empty() {
        let (resolved, _) =
            validate_attachment_source_path(&att_raw, cfg, &ctx.workspace_dir, &ctx.paths.root)
                .map_err(|e| ("blocked".into(), "Chặn tệp hẹn giờ".into(), e))?;
        Some(resolved)
    } else {
        None
    };

    let display_att_path = resolved_att
        .as_ref()
        .map(|p| file_dialog::normalize_os_display_path(p).to_string_lossy().into_owned())
        .unwrap_or_default();

    let (title, kind_str) = if !thread_id.is_empty() {
        let (t, k) = lookup_thread_display_and_kind(&ctx.deps.store, &thread_id).await;
        let ks = match k {
            ThreadKind::Direct => "direct",
            ThreadKind::Group => "group",
            ThreadKind::Cloud => "cloud",
        }
        .to_string();
        (t, ks)
    } else {
        ("Tác vụ AI".to_string(), "direct".to_string())
    };

    let summary = if task_kind == "ai_prompt" {
        format!("Lên lịch tác vụ AI ({title}) lúc {send_at_ts}")
    } else {
        format!("Hẹn giờ gửi tới {title} lúc {send_at_ts}")
    };
    let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "create_schedule",
        "create_schedule",
        "teza",
        "medium",
        if task_kind == "ai_prompt" {
            format!("Tạo tác vụ AI theo lịch ({title})")
        } else {
            format!("Tạo tin hẹn giờ tới {title}")
        },
        summary.clone(),
        json!({
            "task_kind": task_kind,
            "recipient": title,
            "recipient_name": title,
            "thread_title": title,
            "thread_id": thread_id,
            "text": text,
            "attachment": display_att_path,
            "attachment_path": display_att_path,
            "snapshot_attachment": snapshot_attachment && resolved_att.is_some(),
            "send_at_ts": send_at_ts,
            "schedule_time": format!("{send_at_ts}"),
            "recurrence": recurrence,
            "misfire_policy": misfire_policy,
        }),
    )
    .await?;

    let (attachment_path, attachment_source_name, effective_snapshot, created_snap) =
        if let Some(ref resolved) = resolved_att {
            if snapshot_attachment {
                let (snap_path, orig_name) =
                    crate::scheduler::create_attachment_snapshot(&ctx.paths.root, resolved)
                        .await
                        .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;
                (
                    snap_path.to_string_lossy().into_owned(),
                    orig_name,
                    true,
                    Some(snap_path),
                )
            } else {
                let orig_name = resolved
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                (display_att_path, orig_name, false, None)
            }
        } else {
            (String::new(), String::new(), false, None)
        };

    let input = NewScheduledMessageInput {
        thread_id: thread_id.clone(),
        thread_title: title,
        thread_kind: kind_str,
        task_kind,
        text,
        attachment_path,
        snapshot_attachment: effective_snapshot,
        attachment_source_name,
        send_at_ts,
        recurrence,
        misfire_policy,
        misfire_grace_secs: 600,
    };

    let created_res = {
        let store = ctx.deps.store.lock().await;
        store
            .create_scheduled_message(&input)
            .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))
    };
    let created = match created_res {
        Ok(dto) => dto,
        Err(err) => {
            if let Some(snap) = created_snap {
                let _ = tokio::fs::remove_file(snap).await;
            }
            return Err(err);
        }
    };
    ctx.deps.scheduler.notify_changed();
    ctx.sink.emit_json("core://schedule-updated", &created);

    Ok((
        decision,
        summary,
        json!({ "ok": true, "schedule": created }),
    ))
}

async fn tool_manage_schedule(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let schedule_id = req_str(args, "schedule_id")
        .map_err(|e| ("auto".into(), "Quản lý lịch hẹn".into(), e))?;
    let action = req_str(args, "action")
        .map_err(|e| ("auto".into(), "Quản lý lịch hẹn".into(), e))?
        .to_ascii_lowercase();
    if !matches!(action.as_str(), "cancel" | "delete" | "send_now") {
        return Err((
            "auto".into(),
            "Quản lý lịch hẹn".into(),
            "action phải là 'cancel', 'delete', hoặc 'send_now'".into(),
        ));
    }

    let existing = {
        let store = ctx.deps.store.lock().await;
        store
            .get_scheduled_message(&schedule_id)
            .map_err(|e| ("auto".into(), "Quản lý lịch hẹn".into(), e.to_string()))?
            .ok_or_else(|| {
                ("auto".into(), "Quản lý lịch hẹn".into(), format!("Không tìm thấy lịch hẹn '{schedule_id}'"))
            })?
    };
    if !existing.thread_id.trim().is_empty() {
        enforce_allowed_thread_scope(cfg, &existing.thread_id)?;
    }

    let summary = format!("Lịch hẹn {schedule_id}: {action}");
    let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "manage_schedule",
        "manage_schedule",
        "teza",
        "medium",
        format!("Quản lý lịch hẹn ({action})"),
        summary.clone(),
        json!({
            "schedule_id": schedule_id,
            "action": action,
            "thread_id": existing.thread_id,
            "recipient": existing.thread_title,
            "text": truncate_chars(&existing.text, 200),
        }),
    )
    .await?;

    let result = match action.as_str() {
        "cancel" => {
            let (ok, dto) = {
                let store = ctx.deps.store.lock().await;
                let ok = store
                    .cancel_scheduled_message(&schedule_id)
                    .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?;
                let dto = if ok {
                    store.get_scheduled_message(&schedule_id).ok().flatten()
                } else {
                    None
                };
                (ok, dto)
            };
            if ok {
                ctx.deps.scheduler.notify_changed();
                if let Some(ref d) = dto {
                    ctx.sink.emit_json("core://schedule-updated", d);
                } else {
                    ctx.sink.emit_json("core://schedule-updated", &Value::Null);
                }
            }
            json!({ "ok": ok, "action": "cancel", "schedule": dto })
        }
        "delete" => {
            let ok = {
                let store = ctx.deps.store.lock().await;
                store
                    .delete_scheduled_message(&schedule_id)
                    .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?
            };
            if ok {
                if existing.snapshot_attachment && !existing.attachment_path.trim().is_empty() {
                    crate::scheduler::remove_attachment_snapshot_if_managed(
                        &ctx.paths.root,
                        &existing.attachment_path,
                    )
                    .await;
                }
                ctx.deps.scheduler.notify_changed();
                ctx.sink.emit_json("core://schedule-updated", &Value::Null);
            }
            json!({ "ok": ok, "action": "delete", "schedule_id": schedule_id })
        }
        "send_now" => {
            let dto = {
                let store = ctx.deps.store.lock().await;
                store
                    .reschedule_now(&schedule_id, now_ms())
                    .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?
            };
            if let Some(ref d) = dto {
                ctx.deps.scheduler.notify_changed();
                ctx.sink.emit_json("core://schedule-updated", d);
            }
            json!({ "ok": dto.is_some(), "action": "send_now", "schedule": dto })
        }
        _ => unreachable!(),
    };

    Ok((decision, summary, result))
}

async fn tool_create_poll(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let thread_id = req_str(args, "thread_id")
        .map_err(|e| ("auto".into(), "Tạo bình chọn".into(), e))?;
    let question = req_str(args, "question")
        .map_err(|e| ("auto".into(), "Tạo bình chọn".into(), e))?;
    let raw_options = args
        .get("options")
        .and_then(Value::as_array)
        .ok_or_else(|| ("auto".into(), "Tạo bình chọn".into(), "Thiếu danh sách options".into()))?;

    let mut options: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for item in raw_options {
        if let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            let key = s.to_lowercase();
            if seen.insert(key) {
                options.push(s.to_string());
            }
        }
    }
    if options.len() < 2 {
        return Err((
            "auto".into(),
            "Tạo bình chọn".into(),
            "Bình chọn cần ít nhất 2 lựa chọn khác nhau".into(),
        ));
    }

    let allow_multi = opt_bool(args, "allow_multi_choices")
        .or_else(|| opt_bool(args, "allow_multi"))
        .unwrap_or(false);
    let allow_add = opt_bool(args, "allow_add_new_option")
        .or_else(|| opt_bool(args, "allow_add_option"))
        .unwrap_or(false);
    let is_anonymous = opt_bool(args, "is_anonymous").unwrap_or(false);
    let expired_time_ms = opt_i64(args, "expired_time_ms").unwrap_or(0);

    enforce_allowed_thread_scope(cfg, &thread_id)?;

    let (title, kind) = lookup_thread_display_and_kind(&ctx.deps.store, &thread_id).await;
    if kind != ThreadKind::Group {
        return Err((
            "auto".into(),
            "Tạo bình chọn".into(),
            "Bình chọn chỉ hỗ trợ trong cuộc trò chuyện nhóm".into(),
        ));
    }
    let sess_snapshot = require_authenticated_session(ctx)
        .await
        .map_err(|e| ("auto".into(), "Tạo bình chọn".into(), e))?;

    let summary = format!("Tạo bình chọn trong {title}: {}", truncate_chars(&question, 80));
    let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "create_poll",
        "create_poll",
        "teza",
        "medium",
        format!("Tạo bình chọn trong {title}"),
        summary.clone(),
        json!({
            "recipient": title,
            "thread_id": thread_id,
            "question": question,
            "options": options,
            "allow_multi_choices": allow_multi,
            "allow_add_new_option": allow_add,
        }),
    )
    .await?;

    let msg = match threads::create_poll(
        &sess_snapshot,
        &thread_id,
        &question,
        &options,
        expired_time_ms,
        allow_multi,
        allow_add,
        is_anonymous,
    )
    .await
    {
        Ok(m) => m,
        Err(e) => {
            let err = handle_session_error(ctx, e, "Tạo bình chọn thất bại").await;
            return Err((decision.audit_str().into(), summary, err));
        }
    };

    let saved = persist_sent_message(ctx, msg)
        .await
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;
    Ok((
        decision,
        summary,
        json!({ "ok": true, "msg_id": saved.msg_id, "thread_id": saved.thread_id }),
    ))
}

async fn tool_create_reminder(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let thread_id = req_str(args, "thread_id")
        .map_err(|e| ("auto".into(), "Tạo nhắc hẹn".into(), e))?;
    let rem_title = req_str(args, "title")
        .map_err(|e| ("auto".into(), "Tạo nhắc hẹn".into(), e))?;
    let start_raw = opt_i64(args, "start_time_ms")
        .ok_or_else(|| ("auto".into(), "Tạo nhắc hẹn".into(), "Thiếu start_time_ms".into()))?;
    let repeat_mode = match args.get("repeat_mode") {
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) as i32,
        Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "daily" | "1" => 1,
            "weekly" | "2" => 2,
            "monthly" | "3" => 3,
            _ => 0,
        },
        _ => 0,
    };

    let start_time_ms = threads::validate_reminder_start_time(
        normalize_ts_ms(start_raw),
        zalo_core::session::server_now_ms(),
        threads::REMINDER_MIN_LEAD_MS,
    )
    .map_err(|e| ("auto".into(), "Tạo nhắc hẹn".into(), e.to_string()))?;

    enforce_allowed_thread_scope(cfg, &thread_id)?;

    let sess_snapshot = require_authenticated_session(ctx)
        .await
        .map_err(|e| ("auto".into(), "Tạo nhắc hẹn".into(), e))?;
    let (title, kind) = lookup_thread_display_and_kind(&ctx.deps.store, &thread_id).await;

    let summary = format!("Tạo nhắc hẹn trong {title}: {}", truncate_chars(&rem_title, 80));
    let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "create_reminder",
        "create_reminder",
        "teza",
        "medium",
        format!("Tạo nhắc hẹn trong {title}"),
        summary.clone(),
        json!({
            "recipient": title,
            "thread_id": thread_id,
            "title": rem_title,
            "start_time_ms": start_time_ms,
            "repeat_mode": repeat_mode,
        }),
    )
    .await?;

    let msg = match threads::create_reminder(
        &sess_snapshot,
        &thread_id,
        kind,
        &rem_title,
        start_time_ms,
        repeat_mode,
    )
    .await
    {
        Ok(m) => m,
        Err(e) => {
            let err = handle_session_error(ctx, e, "Tạo nhắc hẹn thất bại").await;
            return Err((decision.audit_str().into(), summary, err));
        }
    };

    let saved = persist_sent_message(ctx, msg)
        .await
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;
    Ok((
        decision,
        summary,
        json!({ "ok": true, "msg_id": saved.msg_id, "thread_id": saved.thread_id, "start_time_ms": start_time_ms }),
    ))
}

async fn tool_manage_social(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let action = req_str(args, "action")
        .map_err(|e| ("auto".into(), "Quản lý kết bạn/nhóm".into(), e))?
        .to_ascii_lowercase();

    let sess_snapshot = require_authenticated_session(ctx)
        .await
        .map_err(|e| ("auto".into(), format!("Social {action}"), e))?;

    match action.as_str() {
        "find_user_by_phone" => {
            let phone = req_str(args, "phone")
                .map_err(|e| ("auto".into(), "Tra SĐT".into(), e))?;
            let country = opt_str(args, "country_code")
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("84");
            match threads::find_user_by_phone_with_country(&sess_snapshot, &phone, country).await {
                Ok(profile) => Ok((
                    ApprovalOutcome::Auto,
                    format!("Tra SĐT thành công: {}", profile.display_name),
                    json!({ "ok": true, "profile": profile }),
                )),
                Err(e) => {
                    let err = handle_session_error(ctx, e, "Không tìm thấy người dùng").await;
                    Err(("auto".into(), "Tra SĐT".into(), err))
                }
            }
        }
        "send_friend_request" => {
            let uid = req_str(args, "user_id")
                .map_err(|e| ("auto".into(), "Gửi lời mời kết bạn".into(), e))?;
            let clean_uid = uid.split('_').next().unwrap_or(&uid).trim().to_string();
            let message = opt_str(args, "message")
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(s, 150));

            let summary = format!("Gửi lời mời kết bạn tới {clean_uid}");
            let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
            let decision = maybe_require_approval(
                ctx,
                need_approval,
                session_id,
                "manage_social",
                "manage_social:send_friend_request",
                "teza",
                "medium",
                "Gửi lời mời kết bạn".into(),
                summary.clone(),
                json!({ "action": action, "user_id": clean_uid, "message": message }),
            )
            .await?;

            match threads::send_friend_request(&sess_snapshot, &clean_uid, message.as_deref()).await
            {
                Ok(res) => {
                    if res.ok {
                        let kind = if res.auto_accepted {
                            "friend_added"
                        } else {
                            "friend_request_sent"
                        };
                        ctx.sink.emit_json(
                            "core://social-event",
                            &json!({ "kind": kind, "thread_id": Value::Null, "user_id": res.user_id, "self_removed": false }),
                        );
                    }
                    Ok((decision, summary, json!({ "ok": res.ok, "result": res })))
                }
                Err(e) => {
                    let err = handle_session_error(ctx, e, "Gửi lời mời kết bạn thất bại").await;
                    Err((decision.audit_str().into(), summary, err))
                }
            }
        }
        "accept_friend_request" => {
            let uid = req_str(args, "user_id")
                .map_err(|e| ("auto".into(), "Chấp nhận kết bạn".into(), e))?;
            let clean_uid = uid.split('_').next().unwrap_or(&uid).trim().to_string();
            let summary = format!("Chấp nhận lời mời kết bạn của {clean_uid}");
            let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
            let decision = maybe_require_approval(
                ctx,
                need_approval,
                session_id,
                "manage_social",
                "manage_social:accept_friend_request",
                "teza",
                "medium",
                "Chấp nhận lời mời kết bạn".into(),
                summary.clone(),
                json!({ "action": action, "user_id": clean_uid }),
            )
            .await?;

            match threads::accept_friend_request(&sess_snapshot, &clean_uid).await {
                Ok(res) => {
                    if res.ok {
                        ctx.sink.emit_json(
                            "core://social-event",
                            &json!({ "kind": "friend_added", "thread_id": Value::Null, "user_id": res.user_id, "self_removed": false }),
                        );
                    }
                    Ok((decision, summary, json!({ "ok": res.ok, "result": res })))
                }
                Err(e) => {
                    let err = handle_session_error(ctx, e, "Chấp nhận kết bạn thất bại").await;
                    Err((decision.audit_str().into(), summary, err))
                }
            }
        }
        "reject_friend_request" => {
            let uid = req_str(args, "user_id")
                .map_err(|e| ("auto".into(), "Từ chối kết bạn".into(), e))?;
            let clean_uid = uid.split('_').next().unwrap_or(&uid).trim().to_string();
            let summary = format!("Từ chối lời mời kết bạn của {clean_uid}");
            let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
            let decision = maybe_require_approval(
                ctx,
                need_approval,
                session_id,
                "manage_social",
                "manage_social:reject_friend_request",
                "teza",
                "medium",
                "Từ chối lời mời kết bạn".into(),
                summary.clone(),
                json!({ "action": action, "user_id": clean_uid }),
            )
            .await?;

            match threads::reject_friend_request(&sess_snapshot, &clean_uid).await {
                Ok(res) => {
                    if res.ok {
                        ctx.sink.emit_json(
                            "core://social-event",
                            &json!({ "kind": "friend_request_rejected", "thread_id": Value::Null, "user_id": res.user_id, "self_removed": false }),
                        );
                    }
                    Ok((decision, summary, json!({ "ok": res.ok, "result": res })))
                }
                Err(e) => {
                    let err = handle_session_error(ctx, e, "Từ chối kết bạn thất bại").await;
                    Err((decision.audit_str().into(), summary, err))
                }
            }
        }
        "add_group_members" => {
            let thread_id = req_str(args, "thread_id")
                .map_err(|e| ("auto".into(), "Thêm thành viên nhóm".into(), e))?;
            enforce_allowed_thread_scope(cfg, &thread_id)?;
            let member_ids = extract_member_ids(args)?;
            let (title, _) = lookup_thread_display_and_kind(&ctx.deps.store, &thread_id).await;
            let summary = format!("Thêm {} thành viên vào nhóm {title}", member_ids.len());
            let need_approval = cfg.teza_access_level == TezaAccessLevel::Supervised;
            let decision = maybe_require_approval(
                ctx,
                need_approval,
                session_id,
                "manage_social",
                "manage_social:add_group_members",
                "teza",
                "medium",
                format!("Thêm thành viên vào nhóm {title}"),
                summary.clone(),
                json!({
                    "action": action,
                    "recipient": title,
                    "thread_id": thread_id,
                    "user_ids": member_ids,
                }),
            )
            .await?;

            match threads::add_group_members(&sess_snapshot, &thread_id, &member_ids).await {
                Ok(res) => Ok((decision, summary, json!({ "ok": true, "result": res }))),
                Err(e) => {
                    let err = handle_session_error(ctx, e, "Thêm thành viên nhóm thất bại").await;
                    Err((decision.audit_str().into(), summary, err))
                }
            }
        }
        "kick_group_member" => {
            let thread_id = req_str(args, "thread_id")
                .map_err(|e| ("auto".into(), "Mời ra khỏi nhóm".into(), e))?;
            enforce_allowed_thread_scope(cfg, &thread_id)?;
            let member_ids = extract_member_ids(args)?;
            let clean_gid = clean_group_id(&thread_id).trim().to_string();
            if clean_gid.is_empty() {
                return Err(("auto".into(), "Mời ra khỏi nhóm".into(), "Mã nhóm không hợp lệ".into()));
            }
            let (title, _) = lookup_thread_display_and_kind(&ctx.deps.store, &thread_id).await;
            let summary = format!("Mời {} thành viên ra khỏi nhóm {title}", member_ids.len());

            // Destructive: ALWAYS require per-action high-risk approval even in T3!
            let decision = maybe_require_approval(
                ctx,
                true,
                session_id,
                "kick_group_member",
                "manage_social:kick_group_member",
                "teza",
                "high",
                format!("Mời thành viên ra khỏi nhóm {title}"),
                summary.clone(),
                json!({
                    "action": action,
                    "recipient": title,
                    "thread_id": thread_id,
                    "user_ids": member_ids,
                }),
            )
            .await?;

            match threads::kick_group_members(&sess_snapshot, &clean_gid, &member_ids).await {
                Ok(res) => {
                    if !res.removed.is_empty() {
                        ctx.sink.emit_json(
                            "core://social-event",
                            &json!({
                                "kind": "group_member_removed",
                                "thread_id": res.group_id,
                                "user_id": res.removed.first(),
                                "self_removed": false,
                            }),
                        );
                    }
                    Ok((decision, summary, json!({ "ok": true, "result": res })))
                }
                Err(e) => {
                    let err = handle_session_error(ctx, e, "Không thể mời thành viên ra khỏi nhóm").await;
                    Err((decision.audit_str().into(), summary, err))
                }
            }
        }
        "leave_group" => {
            let thread_id = req_str(args, "thread_id")
                .map_err(|e| ("auto".into(), "Rời nhóm".into(), e))?;
            enforce_allowed_thread_scope(cfg, &thread_id)?;
            let clean_gid = clean_group_id(&thread_id).trim().to_string();
            if clean_gid.is_empty() {
                return Err(("auto".into(), "Rời nhóm".into(), "Mã nhóm không hợp lệ".into()));
            }
            let silent = opt_bool(args, "silent").unwrap_or(false);
            let (title, _) = lookup_thread_display_and_kind(&ctx.deps.store, &thread_id).await;
            let summary = format!("Rời nhóm {title}");

            // Destructive: ALWAYS require per-action high-risk approval even in T3!
            let decision = maybe_require_approval(
                ctx,
                true,
                session_id,
                "leave_group",
                "manage_social:leave_group",
                "teza",
                "high",
                format!("Rời nhóm {title}"),
                summary.clone(),
                json!({
                    "action": action,
                    "recipient": title,
                    "thread_id": thread_id,
                    "silent": silent,
                }),
            )
            .await?;

            match threads::leave_group(&sess_snapshot, &clean_gid, silent).await {
                Ok(res) => {
                    if res.left {
                        let orphans = {
                            let mut store = ctx.deps.store.lock().await;
                            let mut list = store.delete_thread(&res.group_id).unwrap_or_default();
                            if thread_id != res.group_id {
                                if let Ok(extra) = store.delete_thread(&thread_id) {
                                    list.extend(extra);
                                }
                            }
                            list
                        };
                        if !orphans.is_empty() {
                            let vault = ctx.deps.media_vault.read().await.clone();
                            vault.unlink_rel_paths(&orphans).await;
                        }
                        ctx.sink.emit_json(
                            "core://social-event",
                            &json!({
                                "kind": "group_left",
                                "thread_id": res.group_id,
                                "user_id": Value::Null,
                                "self_removed": true,
                            }),
                        );
                        ctx.sink.emit_json("core://threads-updated", &Value::Null);
                        ctx.sink.notify_gdrive_sync();
                    }
                    Ok((decision, summary, json!({ "ok": res.left, "result": res })))
                }
                Err(e) => {
                    let err = handle_session_error(ctx, e, "Rời nhóm thất bại").await;
                    Err((decision.audit_str().into(), summary, err))
                }
            }
        }
        _ => Err((
            "auto".into(),
            "Quản lý kết bạn/nhóm".into(),
            format!("Hành động manage_social không hợp lệ: {action}"),
        )),
    }
}

fn extract_member_ids(args: &Value) -> Result<Vec<String>, (String, String, String)> {
    let mut ids: Vec<String> = Vec::new();
    if let Some(arr) = args.get("user_ids").and_then(Value::as_array) {
        for v in arr {
            if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                let clean = s.split('_').next().unwrap_or(s).trim().to_string();
                if !clean.is_empty() && !ids.contains(&clean) {
                    ids.push(clean);
                }
            }
        }
    }
    if let Some(single) = opt_str(args, "user_id").map(str::trim).filter(|s| !s.is_empty()) {
        let clean = single.split('_').next().unwrap_or(single).trim().to_string();
        if !clean.is_empty() && !ids.contains(&clean) {
            ids.push(clean);
        }
    }
    if ids.is_empty() {
        return Err((
            "auto".into(),
            "Quản lý thành viên nhóm".into(),
            "Cần cung cấp user_id hoặc user_ids".into(),
        ));
    }
    Ok(ids)
}

// ============================================================================
// Group C: Windows & Office System Tools (22–26)
// ============================================================================

async fn tool_win_list_dir(
    args: &Value,
    cfg: &AiConfig,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let raw_path = req_str(args, "path")?;
    let max_entries = opt_usize(args, "max_entries").unwrap_or(100).clamp(1, 500);

    let resolved = validate_win_path(
        &raw_path,
        cfg.system_access_level,
        cfg,
        &ctx.workspace_dir,
        &ctx.paths.root,
        true,
    )?;
    if !resolved.is_dir() {
        return Err(format!("Không phải thư mục: {}", resolved.display()));
    }

    let ws = ctx.workspace_dir.clone();
    let root = ctx.paths.root.clone();
    let dir_clone = resolved.clone();
    let (entries, truncated) = tokio::task::spawn_blocking(move || -> Result<(Vec<Value>, bool), String> {
        let rd = std::fs::read_dir(&dir_clone)
            .map_err(|e| format!("Không đọc được thư mục: {e}"))?;
        let mut out = Vec::new();
        let mut truncated = false;
        for entry_res in rd {
            let Ok(entry) = entry_res else {
                continue;
            };
            let entry_path = entry.path();
            if let Ok(entry_res_path) = resolve_path_safely(&entry_path) {
                if is_path_forbidden(&entry_res_path, &ws, &root) {
                    continue;
                }
            }
            if out.len() >= max_entries {
                truncated = true;
                break;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let meta = entry.metadata().ok();
            let is_dir = meta.as_ref().is_some_and(|m| m.is_dir());
            let size_bytes = meta.as_ref().map(|m| if m.is_file() { m.len() } else { 0 }).unwrap_or(0);
            let modified_ts = meta
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            out.push(json!({
                "name": name,
                "path": file_dialog::normalize_os_display_path(&entry_path).to_string_lossy(),
                "is_dir": is_dir,
                "size_bytes": size_bytes,
                "modified_ts": modified_ts,
            }));
        }
        Ok((out, truncated))
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ đọc thư mục: {e}"))??;

    let display = file_dialog::normalize_os_display_path(&resolved)
        .to_string_lossy()
        .into_owned();
    Ok((
        format!("Liệt kê {} mục trong {display}", entries.len()),
        json!({
            "path": display,
            "count": entries.len(),
            "truncated": truncated,
            "entries": entries,
        }),
    ))
}

async fn tool_win_find_files(
    args: &Value,
    cfg: &AiConfig,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    const MAX_SCAN_ENTRIES: usize = 15_000;

    let raw_path = req_str(args, "path")?;
    let name_contains = opt_str(args, "name_contains")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(strip_vi_accents)
        .unwrap_or_default();
    let extensions: Vec<String> = args
        .get("extensions")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let max_depth = opt_usize(args, "max_depth").unwrap_or(5).min(12);
    let limit = opt_usize(args, "limit").unwrap_or(20).clamp(1, 200);
    let sort_by = opt_str(args, "sort_by")
        .unwrap_or("newest")
        .trim()
        .to_ascii_lowercase();
    let min_modified_ts: Option<i64> = args
        .get("modified_within_hours")
        .and_then(|v| v.as_f64().or_else(|| v.as_i64().map(|n| n as f64)))
        .filter(|h| h.is_finite() && *h >= 0.0)
        .map(|hours| {
            let now_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            let window_ms = (hours * 3_600_000.0).round() as i64;
            now_ms.saturating_sub(window_ms)
        });

    let resolved = validate_win_path(
        &raw_path,
        cfg.system_access_level,
        cfg,
        &ctx.workspace_dir,
        &ctx.paths.root,
        true,
    )?;
    if !resolved.is_dir() {
        return Err(format!("Không phải thư mục: {}", resolved.display()));
    }

    let ws = ctx.workspace_dir.clone();
    let root = ctx.paths.root.clone();
    let dir_clone = resolved.clone();
    let sort_by_clone = sort_by.clone();

    let (files, total_matched, scanned_entries, scan_truncated) =
        tokio::task::spawn_blocking(move || -> Result<(Vec<Value>, usize, usize, bool), String> {
            struct FoundFile {
                name: String,
                path: String,
                relative_path: String,
                extension: String,
                size_bytes: u64,
                modified_ts: i64,
            }

            let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
            queue.push_back((dir_clone.clone(), 0));
            let mut matched: Vec<FoundFile> = Vec::new();
            let mut scanned: usize = 0;
            let mut truncated = false;

            while let Some((cur_dir, depth)) = queue.pop_front() {
                if scanned >= MAX_SCAN_ENTRIES {
                    truncated = true;
                    break;
                }
                let Ok(rd) = std::fs::read_dir(&cur_dir) else {
                    continue;
                };
                for entry_res in rd {
                    if scanned >= MAX_SCAN_ENTRIES {
                        truncated = true;
                        break;
                    }
                    let Ok(entry) = entry_res else {
                        continue;
                    };
                    scanned += 1;
                    let entry_path = entry.path();
                    let Ok(sym_meta) = std::fs::symlink_metadata(&entry_path) else {
                        continue;
                    };
                    if sym_meta.file_type().is_symlink() {
                        continue;
                    }
                    if let Ok(entry_res_path) = resolve_path_safely(&entry_path) {
                        if is_path_forbidden(&entry_res_path, &ws, &root) {
                            continue;
                        }
                    }

                    let name = entry.file_name().to_string_lossy().into_owned();
                    if sym_meta.is_dir() {
                        if depth < max_depth {
                            let lower_dir = name.to_ascii_lowercase();
                            if !matches!(
                                lower_dir.as_str(),
                                ".git" | "node_modules" | "$recycle.bin" | "system volume information"
                            ) {
                                queue.push_back((entry_path, depth + 1));
                            }
                        }
                        continue;
                    }
                    if !sym_meta.is_file() {
                        continue;
                    }

                    let ext = entry_path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|s| s.to_ascii_lowercase())
                        .unwrap_or_default();
                    if !extensions.is_empty() && !extensions.iter().any(|wanted| wanted == &ext) {
                        continue;
                    }

                    let rel = entry_path
                        .strip_prefix(&dir_clone)
                        .unwrap_or(&entry_path)
                        .to_string_lossy()
                        .into_owned();
                    if !name_contains.is_empty() {
                        let hay = strip_vi_accents(&rel);
                        if !hay.contains(&name_contains) {
                            continue;
                        }
                    }

                    let modified_ts = sym_meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as i64)
                        .unwrap_or(0);
                    if let Some(min_ts) = min_modified_ts {
                        if modified_ts < min_ts {
                            continue;
                        }
                    }

                    matched.push(FoundFile {
                        name,
                        path: file_dialog::normalize_os_display_path(&entry_path)
                            .to_string_lossy()
                            .into_owned(),
                        relative_path: rel,
                        extension: ext,
                        size_bytes: sym_meta.len(),
                        modified_ts,
                    });
                }
            }

            match sort_by_clone.as_str() {
                "oldest" => matched.sort_by(|a, b| {
                    a.modified_ts
                        .cmp(&b.modified_ts)
                        .then_with(|| a.relative_path.cmp(&b.relative_path))
                }),
                "largest" => matched.sort_by(|a, b| {
                    b.size_bytes
                        .cmp(&a.size_bytes)
                        .then_with(|| b.modified_ts.cmp(&a.modified_ts))
                }),
                "name" => matched.sort_by(|a, b| {
                    a.name
                        .to_ascii_lowercase()
                        .cmp(&b.name.to_ascii_lowercase())
                        .then_with(|| b.modified_ts.cmp(&a.modified_ts))
                }),
                _ => matched.sort_by(|a, b| {
                    b.modified_ts
                        .cmp(&a.modified_ts)
                        .then_with(|| a.relative_path.cmp(&b.relative_path))
                }),
            }

            let total = matched.len();
            let items: Vec<Value> = matched
                .into_iter()
                .take(limit)
                .map(|f| {
                    json!({
                        "name": f.name,
                        "path": f.path,
                        "relative_path": f.relative_path,
                        "extension": f.extension,
                        "size_bytes": f.size_bytes,
                        "modified_ts": f.modified_ts,
                    })
                })
                .collect();
            Ok((items, total, scanned, truncated))
        })
        .await
        .map_err(|e| format!("Lỗi tác vụ tìm tệp: {e}"))??;

    let display = file_dialog::normalize_os_display_path(&resolved)
        .to_string_lossy()
        .into_owned();
    Ok((
        format!("Tìm thấy {total_matched} tệp phù hợp trong {display} (trả về {})", files.len()),
        json!({
            "path": display,
            "total_matched": total_matched,
            "returned_count": files.len(),
            "scanned_entries": scanned_entries,
            "truncated": scan_truncated || total_matched > files.len(),
            "sort_by": sort_by,
            "files": files,
        }),
    ))
}

async fn tool_win_read_file(
    args: &Value,
    cfg: &AiConfig,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let raw_path = req_str(args, "path")?;
    let max_bytes = opt_usize(args, "max_bytes")
        .unwrap_or(MAX_WIN_READ_BYTES_DEFAULT)
        .clamp(1, MAX_WIN_READ_BYTES_CAP);

    let resolved = validate_win_path(
        &raw_path,
        cfg.system_access_level,
        cfg,
        &ctx.workspace_dir,
        &ctx.paths.root,
        true,
    )?;
    if !resolved.is_file() {
        return Err(format!("Không phải tệp hợp lệ: {}", resolved.display()));
    }

    let path_clone = resolved.clone();
    let (content, total_bytes, truncated) =
        tokio::task::spawn_blocking(move || -> Result<(String, u64, bool), String> {
            use std::io::Read;
            let meta = std::fs::metadata(&path_clone)
                .map_err(|e| format!("Không đọc được thông tin tệp: {e}"))?;
            let total = meta.len();
            let mut file = std::fs::File::open(&path_clone)
                .map_err(|e| format!("Không mở được tệp: {e}"))?;
            let mut buf = Vec::with_capacity((total as usize).min(max_bytes + 1));
            file.by_ref()
                .take((max_bytes + 1) as u64)
                .read_to_end(&mut buf)
                .map_err(|e| format!("Lỗi đọc tệp: {e}"))?;
            let truncated = buf.len() > max_bytes;
            if truncated {
                buf.truncate(max_bytes);
            }
            let text = match String::from_utf8(buf) {
                Ok(s) => s,
                Err(e) => {
                    let valid_up_to = e.utf8_error().valid_up_to();
                    if truncated && valid_up_to > 0 && valid_up_to + 4 >= e.as_bytes().len() {
                        String::from_utf8_lossy(&e.as_bytes()[..valid_up_to]).into_owned()
                    } else {
                        return Err(format!(
                            "Tệp không phải văn bản UTF-8 ({total} bytes). Hãy dùng win_run_powershell/Python để đọc tệp nhị phân (.xlsx/.docx/.pdf)."
                        ));
                    }
                }
            };
            Ok((text, total, truncated))
        })
        .await
        .map_err(|e| format!("Lỗi tác vụ đọc tệp: {e}"))??;

    let display = file_dialog::normalize_os_display_path(&resolved)
        .to_string_lossy()
        .into_owned();
    Ok((
        format!("Đọc tệp {display} ({} bytes)", content.len()),
        json!({
            "path": display,
            "size_bytes": total_bytes,
            "truncated": truncated,
            "content": content,
        }),
    ))
}

async fn tool_win_write_file(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let raw_path = req_str(args, "path")
        .map_err(|e| ("auto".into(), "Ghi tệp Windows".into(), e))?;
    let content = args
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| ("auto".into(), "Ghi tệp Windows".into(), "Thiếu nội dung content".into()))?
        .to_string();
    let append = opt_bool(args, "append").unwrap_or(false);

    let resolved = validate_win_path(
        &raw_path,
        cfg.system_access_level,
        cfg,
        &ctx.workspace_dir,
        &ctx.paths.root,
        false,
    )
    .map_err(|e| ("blocked".into(), format!("Chặn ghi tệp: {raw_path}"), e))?;

    let display_path = file_dialog::normalize_os_display_path(&resolved)
        .to_string_lossy()
        .into_owned();
    let mode = if append { "append" } else { "overwrite" };
    let summary = format!("Ghi tệp ({mode}): {display_path} ({} bytes)", content.len());
    let need_approval =
        cfg.system_access_level == SystemAccessLevel::Supervised && !cfg.allow_auto_file_write;

    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "win_write_file",
        "win_write_file",
        "system",
        "medium",
        format!("Ghi tệp Windows ({mode})"),
        summary.clone(),
        json!({
            "path": display_path,
            "append": append,
            "mode": mode,
            "bytes": content.len(),
            "content_preview": truncate_chars(&content, 1200),
        }),
    )
    .await?;

    let target = resolved.clone();
    let bytes_len = content.len();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Không tạo được thư mục cha: {e}"))?;
        }
        if append {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&target)
                .map_err(|e| format!("Không mở được tệp để ghi nối: {e}"))?;
            file.write_all(content.as_bytes())
                .map_err(|e| format!("Lỗi ghi tệp: {e}"))?;
        } else {
            std::fs::write(&target, content.as_bytes())
                .map_err(|e| format!("Lỗi ghi tệp: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| (decision.audit_str().into(), summary.clone(), format!("Lỗi tác vụ ghi tệp: {e}")))?
    .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;

    Ok((
        decision,
        summary,
        json!({
            "ok": true,
            "path": display_path,
            "bytes_written": bytes_len,
            "mode": mode,
        }),
    ))
}

async fn read_capped_stream<R: AsyncRead + Unpin>(
    mut reader: R,
    cap: usize,
) -> (Vec<u8>, bool) {
    let mut out = Vec::new();
    let mut truncated = false;
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if out.len() < cap {
                    let take = (cap - out.len()).min(n);
                    out.extend_from_slice(&buf[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
        }
    }
    (out, truncated)
}

async fn tool_win_run_powershell(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let command = req_str(args, "command")
        .map_err(|e| ("auto".into(), "Chạy lệnh PowerShell".into(), e))?;
    if command.len() > MAX_PS_COMMAND_BYTES {
        return Err((
            "blocked".into(),
            "Chạy lệnh PowerShell".into(),
            "Lệnh PowerShell vượt quá giới hạn 32 KiB".into(),
        ));
    }
    let timeout_secs = opt_u64(args, "timeout_secs").unwrap_or(60).clamp(1, 120);

    let cwd_path = if let Some(raw_cwd) = opt_str(args, "cwd").map(str::trim).filter(|s| !s.is_empty()) {
        let resolved = validate_win_path(
            raw_cwd,
            cfg.system_access_level,
            cfg,
            &ctx.workspace_dir,
            &ctx.paths.root,
            true,
        )
        .map_err(|e| ("blocked".into(), format!("Chặn cwd PowerShell: {raw_cwd}"), e))?;
        if !resolved.is_dir() {
            return Err((
                "auto".into(),
                "Chạy lệnh PowerShell".into(),
                format!("Thư mục làm việc cwd không phải thư mục: {}", resolved.display()),
            ));
        }
        resolved
    } else {
        std::fs::create_dir_all(&ctx.workspace_dir).map_err(|e| {
            (
                "auto".into(),
                "Chạy lệnh PowerShell".into(),
                format!("Không tạo được thư mục ai_workspace: {e}"),
            )
        })?;
        resolve_path_safely(&ctx.workspace_dir).unwrap_or_else(|_| ctx.workspace_dir.clone())
    };

    let cwd_display = file_dialog::normalize_os_display_path(&cwd_path)
        .to_string_lossy()
        .into_owned();
    let destructive = is_destructive_powershell_command(&command);
    let risk = if destructive { "high" } else { "medium" };
    let summary = format!("PowerShell: {}", truncate_chars(&command, 100));
    let need_approval = cfg.system_access_level == SystemAccessLevel::Supervised;

    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "win_run_powershell",
        if destructive {
            "win_run_powershell:destructive"
        } else {
            "win_run_powershell"
        },
        "system",
        risk,
        if destructive {
            "Chạy lệnh PowerShell rủi ro cao".into()
        } else {
            "Chạy lệnh PowerShell".into()
        },
        summary.clone(),
        json!({
            "command": command,
            "cwd": cwd_display,
            "timeout_secs": timeout_secs,
        }),
    )
    .await?;

    let wrapped_script = format!(
        "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8;\n{command}"
    );
    let utf16_bytes: Vec<u8> = wrapped_script
        .encode_utf16()
        .flat_map(|u| u.to_le_bytes())
        .collect();
    let encoded_cmd = B64_STANDARD.encode(&utf16_bytes);

    let mut cmd = tokio::process::Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        &encoded_cmd,
    ])
    .current_dir(&cwd_path)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    // Subscribe to E-Stop BEFORE spawning so a concurrent `emergency_stop()` between
    // `spawn()` and PID registration can never be missed.
    let mut estop_rx = ctx.ps_tracker.subscribe_estop();
    let estop_gen_before = *estop_rx.borrow();

    let mut child = cmd.spawn().map_err(|e| {
        (
            decision.audit_str().into(),
            summary.clone(),
            format!("Không khởi chạy được powershell.exe: {e}"),
        )
    })?;

    let pid = child.id().unwrap_or(0);
    let tree_kill_guard = ProcessTreeKillGuard::new(pid);
    let _pid_guard = if pid != 0 {
        Some(TrackedPidGuard::new(ctx.ps_tracker.clone(), pid))
    } else {
        None
    };

    if *estop_rx.borrow() != estop_gen_before {
        if pid != 0 {
            let _ = tokio::task::spawn_blocking(move || kill_process_tree_sync(pid)).await;
        }
        let _ = child.kill().await;
        let _ = child.wait().await;
        tree_kill_guard.disarm();
        return Err((
            decision.audit_str().into(),
            summary,
            "Tiến trình PowerShell đã bị dừng khẩn cấp bởi E-Stop.".into(),
        ));
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_task = tokio::spawn(async move {
        match stdout_pipe {
            Some(p) => read_capped_stream(p, MAX_PS_OUTPUT_BYTES).await,
            None => (Vec::new(), false),
        }
    });
    let stderr_task = tokio::spawn(async move {
        match stderr_pipe {
            Some(p) => read_capped_stream(p, MAX_PS_OUTPUT_BYTES).await,
            None => (Vec::new(), false),
        }
    });

    let sleep = tokio::time::sleep(Duration::from_secs(timeout_secs));
    tokio::pin!(sleep);

    let (exit_code, timed_out, stopped_by_estop) = tokio::select! {
        status_res = child.wait() => {
            tree_kill_guard.disarm();
            let code = status_res.ok().and_then(|s| s.code()).unwrap_or(-1);
            (Some(code), false, false)
        }
        _ = &mut sleep => {
            if pid != 0 {
                let _ = tokio::task::spawn_blocking(move || kill_process_tree_sync(pid)).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            tree_kill_guard.disarm();
            (None, true, false)
        }
        changed = estop_rx.changed() => {
            let _ = changed;
            if pid != 0 {
                let _ = tokio::task::spawn_blocking(move || kill_process_tree_sync(pid)).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            tree_kill_guard.disarm();
            (None, false, true)
        }
    };

    let (stdout_bytes, stdout_truncated) =
        tokio::time::timeout(Duration::from_secs(2), stdout_task)
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_default();
    let (stderr_bytes, stderr_truncated) =
        tokio::time::timeout(Duration::from_secs(2), stderr_task)
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_default();

    let stdout = String::from_utf8_lossy(&stdout_bytes).into_owned();
    let stderr = String::from_utf8_lossy(&stderr_bytes).into_owned();

    if stopped_by_estop {
        return Err((
            decision.audit_str().into(),
            summary,
            "Tiến trình PowerShell đã bị dừng khẩn cấp bởi E-Stop.".into(),
        ));
    }

    let ok = !timed_out && exit_code == Some(0);
    Ok((
        decision,
        summary,
        json!({
            "ok": ok,
            "exit_code": exit_code,
            "timed_out": timed_out,
            "cwd": cwd_display,
            "stdout": stdout,
            "stderr": stderr,
            "stdout_truncated": stdout_truncated,
            "stderr_truncated": stderr_truncated,
        }),
    ))
}

async fn tool_win_open_path(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let raw_path = req_str(args, "path")
        .map_err(|e| ("auto".into(), "Mở tệp/thư mục".into(), e))?;

    let resolved = validate_win_path(
        &raw_path,
        cfg.system_access_level,
        cfg,
        &ctx.workspace_dir,
        &ctx.paths.root,
        true,
    )
    .map_err(|e| ("blocked".into(), format!("Chặn mở đường dẫn: {raw_path}"), e))?;

    if resolved.is_file() && is_blocked_open_extension(&resolved) {
        return Err((
            "blocked".into(),
            format!("Chặn mở tệp thực thi: {}", resolved.display()),
            "Vì lý do an toàn, win_open_path chặn mở trực tiếp tệp thực thi/script (.exe, .bat, .cmd, .ps1, .vbs, .js, .msi, .lnk...).".into(),
        ));
    }

    let display_path = file_dialog::normalize_os_display_path(&resolved)
        .to_string_lossy()
        .into_owned();
    let summary = format!("Mở đường dẫn: {display_path}");
    let need_approval = cfg.system_access_level == SystemAccessLevel::Supervised;

    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "win_open_path",
        "win_open_path",
        "system",
        "medium",
        "Mở tệp / thư mục Windows".into(),
        summary.clone(),
        json!({ "path": display_path }),
    )
    .await?;

    let target = resolved.clone();
    tokio::task::spawn_blocking(move || {
        if target.is_dir() {
            file_dialog::open_directory(&target)
        } else {
            file_dialog::open_local_file(&target)
        }
    })
    .await
    .map_err(|e| (decision.audit_str().into(), summary.clone(), format!("Lỗi tác vụ mở đường dẫn: {e}")))?
    .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;

    Ok((
        decision,
        summary,
        json!({ "ok": true, "path": display_path }),
    ))
}

// ============================================================================
// Group D: Obsidian Vault Tools (27–30)
// ============================================================================

const MAX_OBSIDIAN_SCAN_FILES: usize = 4_000;
const MAX_OBSIDIAN_WRITE_BYTES: usize = 1024 * 1024; // 1 MiB

fn validate_obsidian_vault_root(
    cfg: &AiConfig,
    workspace_dir: &Path,
    teza_data_root: &Path,
) -> Result<PathBuf, String> {
    let raw = sanitize_obsidian_vault_path(&cfg.obsidian_vault_path);
    if raw.is_empty() {
        return Err(
            "Chưa cấu hình thư mục Obsidian Vault. Hãy vào Cài đặt AI để chọn thư mục kho ghi chú Obsidian."
                .into(),
        );
    }
    let resolved = resolve_path_safely(Path::new(&raw))?;
    if is_path_forbidden(&resolved, workspace_dir, teza_data_root) {
        return Err(format!(
            "Thư mục Obsidian Vault bị chặn bởi chính sách bảo vệ hệ thống/Teza: {}",
            resolved.display()
        ));
    }
    if !resolved.is_dir() {
        return Err(format!(
            "Thư mục Obsidian Vault không tồn tại hoặc không phải thư mục: {}",
            resolved.display()
        ));
    }
    Ok(resolved)
}

fn normalize_vault_rel_display(vault_root: &Path, full_path: &Path) -> String {
    let rel = full_path.strip_prefix(vault_root).unwrap_or(full_path);
    rel.to_string_lossy().replace('\\', "/")
}

fn resolve_obsidian_subpath(
    vault_root: &Path,
    raw_rel: &str,
    ensure_markdown: bool,
    workspace_dir: &Path,
    teza_data_root: &Path,
) -> Result<(PathBuf, String), String> {
    let clean = validate_raw_path_chars(raw_rel)?;
    let trimmed = clean.trim_start_matches(['/', '\\']);
    if trimmed.is_empty() {
        return Err("Đường dẫn ghi chú Obsidian không được để trống".into());
    }
    let mut rel_str = trimmed.replace('\\', "/");
    if ensure_markdown {
        let lower = rel_str.to_ascii_lowercase();
        if !lower.ends_with(".md") {
            if let Some(ext) = Path::new(&rel_str).extension().and_then(|e| e.to_str()) {
                if !ext.is_empty() && !ext.eq_ignore_ascii_case("md") && !ext.contains(' ') {
                    return Err("Công cụ Obsidian chỉ hỗ trợ tệp Markdown (.md)".into());
                }
            }
            rel_str.push_str(".md");
        }
    }
    let rel_path = Path::new(&rel_str);
    if rel_path.is_absolute()
        || rel_path.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err("Đường dẫn ghi chú Obsidian phải nằm bên trong thư mục Vault (không dùng '..' hay đường dẫn tuyệt đối)".into());
    }
    if let Some(first_seg) = rel_path.components().next() {
        let seg_lower = first_seg.as_os_str().to_string_lossy().to_ascii_lowercase();
        if matches!(seg_lower.as_str(), ".obsidian" | ".git" | ".trash") {
            return Err("Không được phép thao tác trực tiếp lên thư mục ẩn hệ thống của Obsidian (.obsidian/.git/.trash)".into());
        }
    }

    let joined = vault_root.join(rel_path);
    let resolved = resolve_path_safely(&joined)?;
    if !path_starts_with_ci(&resolved, vault_root) {
        return Err("Đường dẫn ghi chú vượt ra ngoài thư mục Obsidian Vault (bị chặn)".into());
    }
    if is_path_forbidden(&resolved, workspace_dir, teza_data_root) {
        return Err("Đường dẫn bị chặn bởi chính sách bảo vệ hệ thống/Teza".into());
    }
    let rel_display = normalize_vault_rel_display(vault_root, &resolved);
    Ok((resolved, rel_display))
}

fn collect_vault_markdown_files(scan_root: &Path, vault_root: &Path) -> Vec<(PathBuf, String, u64, i64)> {
    let mut stack = vec![scan_root.to_path_buf()];
    let mut files = Vec::new();
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry_res in rd {
            if files.len() >= MAX_OBSIDIAN_SCAN_FILES {
                return files;
            }
            let Ok(entry) = entry_res else {
                continue;
            };
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let lower = name.to_ascii_lowercase();
            let path = entry.path();
            if ft.is_dir() {
                if name.starts_with('.')
                    || matches!(lower.as_str(), "node_modules" | ".obsidian" | ".trash" | ".git")
                {
                    continue;
                }
                stack.push(path);
            } else if ft.is_file() && lower.ends_with(".md") {
                let meta = entry.metadata().ok();
                let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                let modified_ts = meta
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let rel = normalize_vault_rel_display(vault_root, &path);
                files.push((path, rel, size_bytes, modified_ts));
            }
        }
    }
    files
}

fn extract_markdown_tags_and_wikilinks(content: &str) -> (Vec<String>, Vec<String>) {
    let mut tags: Vec<String> = Vec::new();
    let mut wikilinks: Vec<String> = Vec::new();
    let mut in_fence = false;

    for line in content.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        // Extract [[wikilinks]]
        let mut rest = line;
        while let Some(start) = rest.find("[[") {
            let after = &rest[start + 2..];
            let Some(end) = after.find("]]") else {
                break;
            };
            let raw_link = after[..end].trim();
            let target = raw_link
                .split('|')
                .next()
                .unwrap_or(raw_link)
                .split('#')
                .next()
                .unwrap_or(raw_link)
                .trim();
            if !target.is_empty() && !wikilinks.iter().any(|x| x.eq_ignore_ascii_case(target)) {
                wikilinks.push(target.to_string());
                if wikilinks.len() >= 100 {
                    break;
                }
            }
            rest = &after[end + 2..];
        }

        // Extract inline #tags (not markdown headings like `# Heading`)
        let bytes = line.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'#' {
                let prev_ok = i == 0 || bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b'(';
                if prev_ok && i + 1 < bytes.len() && bytes[i + 1] != b'#' && !bytes[i + 1].is_ascii_whitespace() {
                    let tail = &line[i + 1..];
                    let tag_len = tail
                        .find(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '-' | '/')))
                        .unwrap_or(tail.len());
                    if tag_len > 0 {
                        let tag = format!("#{}", &tail[..tag_len]);
                        if !tags.iter().any(|x| x.eq_ignore_ascii_case(&tag)) && tags.len() < 100 {
                            tags.push(tag);
                        }
                        i += 1 + tag_len;
                        continue;
                    }
                }
            }
            i += 1;
        }
    }
    (tags, wikilinks)
}

async fn tool_obsidian_search_notes(
    args: &Value,
    cfg: &AiConfig,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let vault_root = validate_obsidian_vault_root(cfg, &ctx.workspace_dir, &ctx.paths.root)?;
    let query = opt_str(args, "query").map(str::trim).unwrap_or("").to_string();
    let folder_opt = opt_str(args, "folder")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let limit = opt_usize(args, "limit").unwrap_or(20).clamp(1, 100);

    let scan_root = if let Some(ref folder) = folder_opt {
        let (sub_dir, _) = resolve_obsidian_subpath(
            &vault_root,
            folder,
            false,
            &ctx.workspace_dir,
            &ctx.paths.root,
        )?;
        if !sub_dir.is_dir() {
            return Err(format!("Không tìm thấy thư mục con trong Vault: {folder}"));
        }
        sub_dir
    } else {
        vault_root.clone()
    };

    let vault_clone = vault_root.clone();
    let q_clone = query.clone();
    let (results, total_scanned) = tokio::task::spawn_blocking(move || {
        let mut files = collect_vault_markdown_files(&scan_root, &vault_clone);
        let total = files.len();
        files.sort_by_key(|a| std::cmp::Reverse(a.3));

        let q_norm = strip_vi_accents(&q_clone);
        let mut matched: Vec<Value> = Vec::new();
        for (path, rel, size_bytes, modified_ts) in files {
            if matched.len() >= limit {
                break;
            }
            let title = path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| rel.clone());

            if q_norm.is_empty() {
                matched.push(json!({
                    "relative_path": rel,
                    "title": title,
                    "size_bytes": size_bytes,
                    "modified_ts": modified_ts,
                }));
                continue;
            }

            let title_match = strip_vi_accents(&rel).contains(&q_norm);
            let mut snippet: Option<String> = None;
            let mut matched_line: Option<usize> = None;

            if size_bytes <= MAX_WIN_READ_BYTES_CAP as u64 {
                if let Ok(raw_text) = std::fs::read_to_string(&path) {
                    for (idx, line) in raw_text.lines().enumerate() {
                        if strip_vi_accents(line).contains(&q_norm) {
                            matched_line = Some(idx + 1);
                            snippet = Some(truncate_chars(line.trim(), 220));
                            break;
                        }
                    }
                }
            }

            if title_match || snippet.is_some() {
                matched.push(json!({
                    "relative_path": rel,
                    "title": title,
                    "matched_line": matched_line,
                    "snippet": snippet,
                    "size_bytes": size_bytes,
                    "modified_ts": modified_ts,
                }));
            }
        }
        (matched, total)
    })
    .await
    .map_err(|e| format!("Lỗi quét Obsidian Vault: {e}"))?;

    let summary = if query.is_empty() {
        format!("Liệt kê {} ghi chú gần nhất trong Obsidian Vault", results.len())
    } else {
        format!(
            "Tìm Obsidian '{}': {} kết quả",
            truncate_chars(&query, 60),
            results.len()
        )
    };
    Ok((
        summary,
        json!({
            "vault_path": file_dialog::normalize_os_display_path(&vault_root).to_string_lossy(),
            "query": query,
            "total_notes_scanned": total_scanned,
            "count": results.len(),
            "notes": results,
        }),
    ))
}

async fn tool_obsidian_read_note(
    args: &Value,
    cfg: &AiConfig,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let vault_root = validate_obsidian_vault_root(cfg, &ctx.workspace_dir, &ctx.paths.root)?;
    let raw_note = req_str(args, "note")?;
    let max_bytes = opt_usize(args, "max_bytes")
        .unwrap_or(MAX_WIN_READ_BYTES_DEFAULT)
        .clamp(1, MAX_WIN_READ_BYTES_CAP);

    let (direct_path, direct_rel) = resolve_obsidian_subpath(
        &vault_root,
        &raw_note,
        true,
        &ctx.workspace_dir,
        &ctx.paths.root,
    )?;

    let vault_clone = vault_root.clone();
    let raw_note_clone = raw_note.clone();
    let (target_path, rel_path) = tokio::task::spawn_blocking(move || -> Result<(PathBuf, String), String> {
        if direct_path.is_file() {
            return Ok((direct_path, direct_rel));
        }
        // Fallback: look up by note title (file stem) across vault when user gave a bare note name
        if !raw_note_clone.contains('/') && !raw_note_clone.contains('\\') {
            let wanted_stem = raw_note_clone
                .strip_suffix(".md")
                .or_else(|| raw_note_clone.strip_suffix(".MD"))
                .unwrap_or(&raw_note_clone)
                .trim()
                .to_ascii_lowercase();
            let mut files = collect_vault_markdown_files(&vault_clone, &vault_clone);
            files.sort_by_key(|a| std::cmp::Reverse(a.3));
            for (p, rel, _, _) in files {
                let stem = p
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_ascii_lowercase())
                    .unwrap_or_default();
                if stem == wanted_stem {
                    return Ok((p, rel));
                }
            }
        }
        Err(format!("Không tìm thấy ghi chú Obsidian: {raw_note_clone}"))
    })
    .await
    .map_err(|e| format!("Lỗi tìm ghi chú Obsidian: {e}"))??;

    let path_for_read = target_path.clone();
    let (content, truncated, size_bytes, modified_ts) = tokio::task::spawn_blocking(move || -> Result<(String, bool, u64, i64), String> {
        let meta = std::fs::metadata(&path_for_read)
            .map_err(|e| format!("Không đọc được thông tin ghi chú: {e}"))?;
        let size_bytes = meta.len();
        let modified_ts = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let bytes = std::fs::read(&path_for_read)
            .map_err(|e| format!("Không đọc được ghi chú Obsidian: {e}"))?;
        let truncated = bytes.len() > max_bytes;
        let slice = if truncated { &bytes[..max_bytes] } else { &bytes[..] };
        let content = String::from_utf8_lossy(slice).into_owned();
        Ok((content, truncated, size_bytes, modified_ts))
    })
    .await
    .map_err(|e| format!("Lỗi đọc ghi chú Obsidian: {e}"))??;

    let title = target_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel_path.clone());
    let (tags, wikilinks) = extract_markdown_tags_and_wikilinks(&content);

    Ok((
        format!("Đọc ghi chú Obsidian: {rel_path}"),
        json!({
            "relative_path": rel_path,
            "title": title,
            "content": content,
            "truncated": truncated,
            "tags": tags,
            "wikilinks": wikilinks,
            "size_bytes": size_bytes,
            "modified_ts": modified_ts,
        }),
    ))
}

async fn tool_obsidian_write_note(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let vault_root = validate_obsidian_vault_root(cfg, &ctx.workspace_dir, &ctx.paths.root)
        .map_err(|e| ("blocked".into(), "Ghi ghi chú Obsidian".into(), e))?;
    let raw_note = req_str(args, "note")
        .map_err(|e| ("auto".into(), "Ghi ghi chú Obsidian".into(), e))?;
    let content = args
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| ("auto".into(), "Ghi ghi chú Obsidian".into(), "Thiếu tham số 'content'".into()))?;
    if content.len() > MAX_OBSIDIAN_WRITE_BYTES {
        return Err((
            "blocked".into(),
            format!("Ghi chú quá lớn: {raw_note}"),
            "Nội dung ghi chú vượt quá giới hạn 1 MiB.".into(),
        ));
    }
    let mode = opt_str(args, "mode")
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| "create".to_string());
    if !matches!(mode.as_str(), "create" | "append" | "overwrite") {
        return Err((
            "auto".into(),
            "Ghi ghi chú Obsidian".into(),
            format!("Chế độ ghi không hợp lệ (chỉ hỗ trợ create/append/overwrite): {mode}"),
        ));
    }

    let (resolved, rel_path) = resolve_obsidian_subpath(
        &vault_root,
        &raw_note,
        true,
        &ctx.workspace_dir,
        &ctx.paths.root,
    )
    .map_err(|e| ("blocked".into(), format!("Chặn ghi chú Obsidian: {raw_note}"), e))?;

    if mode == "create" && resolved.exists() {
        return Err((
            "auto".into(),
            format!("Ghi chú đã tồn tại: {rel_path}"),
            format!("Ghi chú '{rel_path}' đã tồn tại. Dùng mode='append' hoặc mode='overwrite' nếu muốn cập nhật."),
        ));
    }

    let display_path = file_dialog::normalize_os_display_path(&resolved)
        .to_string_lossy()
        .into_owned();
    let summary = format!("Ghi Obsidian ({mode}): {rel_path}");
    let need_approval = cfg.system_access_level != SystemAccessLevel::Full;

    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "obsidian_write_note",
        "obsidian_write_note",
        "system",
        "medium",
        "Ghi ghi chú Obsidian".into(),
        summary.clone(),
        json!({
            "path": display_path,
            "relative_path": rel_path,
            "mode": mode,
            "content_preview": truncate_chars(content, 1200),
            "bytes": content.len(),
        }),
    )
    .await?;

    let target = resolved.clone();
    let body = content.to_string();
    let mode_clone = mode.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Không tạo được thư mục trong Obsidian Vault: {e}"))?;
        }
        if mode_clone == "append" && target.exists() {
            use std::io::Write;
            let needs_newline = std::fs::read(&target)
                .ok()
                .is_some_and(|b| !b.is_empty() && !b.ends_with(b"\n"));
            let mut f = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&target)
                .map_err(|e| format!("Không mở được ghi chú để ghi nối: {e}"))?;
            if needs_newline {
                f.write_all(b"\n")
                    .map_err(|e| format!("Lỗi ghi nối ghi chú: {e}"))?;
            }
            f.write_all(body.as_bytes())
                .map_err(|e| format!("Lỗi ghi nối ghi chú: {e}"))?;
        } else {
            std::fs::write(&target, body.as_bytes())
                .map_err(|e| format!("Không ghi được ghi chú Obsidian: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| (decision.audit_str().into(), summary.clone(), format!("Lỗi tác vụ ghi Obsidian: {e}")))?
    .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;

    Ok((
        decision,
        summary,
        json!({
            "ok": true,
            "relative_path": rel_path,
            "path": display_path,
            "mode": mode,
            "bytes_written": content.len(),
        }),
    ))
}

fn is_valid_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit)
}

async fn tool_obsidian_append_daily_note(
    args: &Value,
    cfg: &AiConfig,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let vault_root = validate_obsidian_vault_root(cfg, &ctx.workspace_dir, &ctx.paths.root)
        .map_err(|e| ("blocked".into(), "Ghi Daily Note Obsidian".into(), e))?;
    let content = req_str(args, "content")
        .map_err(|e| ("auto".into(), "Ghi Daily Note Obsidian".into(), e))?;
    if content.len() > MAX_OBSIDIAN_WRITE_BYTES {
        return Err((
            "blocked".into(),
            "Daily Note quá lớn".into(),
            "Nội dung ghi vào Daily Note vượt quá giới hạn 1 MiB.".into(),
        ));
    }
    let heading = opt_str(args, "heading")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let (today_date, time_stamp) = local_iso_date_and_hhmm();
    let date_str = match opt_str(args, "date").map(str::trim).filter(|s| !s.is_empty()) {
        Some(d) => {
            if !is_valid_iso_date(d) {
                return Err((
                    "auto".into(),
                    "Ghi Daily Note Obsidian".into(),
                    "Tham số 'date' phải đúng định dạng YYYY-MM-DD.".into(),
                ));
            }
            d.to_string()
        }
        None => today_date,
    };

    // Detect existing Daily Notes folder in vault (prefer existing root file, then common daily folders)
    let rel_candidate = {
        let root_file = vault_root.join(format!("{date_str}.md"));
        if root_file.is_file() {
            format!("{date_str}.md")
        } else {
            let detected_folder = ["Daily Notes", "Daily", "Journal", "Nhật ký"]
                .iter()
                .find(|dir| vault_root.join(dir).is_dir())
                .copied();
            match detected_folder {
                Some(dir) => format!("{dir}/{date_str}.md"),
                None => format!("{date_str}.md"),
            }
        }
    };

    let (resolved, rel_path) = resolve_obsidian_subpath(
        &vault_root,
        &rel_candidate,
        true,
        &ctx.workspace_dir,
        &ctx.paths.root,
    )
    .map_err(|e| ("blocked".into(), "Chặn ghi Daily Note Obsidian".into(), e))?;

    let entry_block = match heading {
        Some(ref h) => format!("\n## {h} ({time_stamp})\n{content}\n"),
        None => format!("\n- [{time_stamp}] {content}\n"),
    };

    let display_path = file_dialog::normalize_os_display_path(&resolved)
        .to_string_lossy()
        .into_owned();
    let summary = format!("Ghi nối Daily Note Obsidian: {rel_path}");
    let need_approval = cfg.system_access_level != SystemAccessLevel::Full;

    let decision = maybe_require_approval(
        ctx,
        need_approval,
        session_id,
        "obsidian_append_daily_note",
        "obsidian_append_daily_note",
        "system",
        "medium",
        "Ghi vào Daily Note Obsidian".into(),
        summary.clone(),
        json!({
            "path": display_path,
            "relative_path": rel_path,
            "mode": "append",
            "date": date_str,
            "content_preview": truncate_chars(entry_block.trim(), 1200),
        }),
    )
    .await?;

    let target = resolved.clone();
    let date_header = format!("# {date_str}\n");
    let block_clone = entry_block.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        use std::io::Write;
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Không tạo được thư mục Daily Notes: {e}"))?;
        }
        let existed = target.exists();
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&target)
            .map_err(|e| format!("Không mở được Daily Note: {e}"))?;
        if !existed {
            f.write_all(date_header.as_bytes())
                .map_err(|e| format!("Lỗi tạo Daily Note: {e}"))?;
        }
        f.write_all(block_clone.as_bytes())
            .map_err(|e| format!("Lỗi ghi nối Daily Note: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| (decision.audit_str().into(), summary.clone(), format!("Lỗi tác vụ ghi Daily Note: {e}")))?
    .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;

    Ok((
        decision,
        summary,
        json!({
            "ok": true,
            "relative_path": rel_path,
            "path": display_path,
            "date": date_str,
            "bytes_appended": entry_block.len(),
        }),
    ))
}

// ============================================================================
// Teza Mini App Builder MCP Tools (`MINIAPP_DEV_TOOLS`, `allow_miniapp_builder`)
// ============================================================================

async fn tool_miniapp_get_sdk_spec(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let section = opt_str(args, "section")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("all");
    let drafts = DraftWorkspace::from_data_dir(&ctx.paths.root);
    let perms: Vec<&str> = MiniAppPermission::all()
        .iter()
        .map(|p| p.as_str())
        .collect();
    let builtins: Vec<&str> = BUILTIN_MINIAPPS.iter().map(|b| b.id).collect();
    Ok((
        format!("Đọc đặc tả Teza Mini Apps SDK ({section})"),
        json!({
            "ok": true,
            "section": section,
            "sdk_version": "1.0.0",
            "schema_version": 1,
            "draft_workspace_dir": file_dialog::normalize_os_display_path(drafts.root_dir()).to_string_lossy(),
            "supported_permissions": perms,
            "builtin_app_ids": builtins,
            "spec_markdown": SDK_SPEC_MARKDOWN,
        }),
    ))
}

async fn tool_miniapp_list_installed(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let group_id = opt_str(args, "group_id")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(ref gid) = group_id {
        if gid.contains("..")
            || gid.contains('/')
            || gid.contains('\\')
            || gid.contains(':')
            || gid.bytes().any(|b| b < 0x20 || b == 0x7F)
        {
            return Err(format!("group_id không hợp lệ: '{gid}'"));
        }
    }

    let (installed, group_bindings) = {
        let store = ctx.deps.store.lock().await;
        let list = build_install_list(&store)?;
        let g_list = if let Some(ref gid) = group_id {
            store
                .list_miniapp_group_bindings(gid, None)
                .map_err(|e| e.to_string())?
        } else {
            Vec::new()
        };
        (list, g_list)
    };

    let installed_json: Vec<Value> = installed
        .into_iter()
        .map(|item| {
            let perms: Vec<&str> = item
                .manifest
                .permissions
                .iter()
                .map(|p| p.as_str())
                .collect();
            json!({
                "app_id": item.app_id,
                "name": item.manifest.name,
                "version": item.version,
                "scope": item.scope,
                "source": item.source,
                "is_builtin": item.is_builtin,
                "enabled": item.enabled,
                "description": item.manifest.description,
                "permissions": perms,
                "network_allowlist": item.manifest.network_allowlist,
            })
        })
        .collect();

    let group_json: Vec<Value> = group_bindings
        .into_iter()
        .map(|rec| {
            let parsed = MiniAppManifest::parse_and_validate(&rec.manifest_json).ok();
            let perms: Vec<&str> = parsed
                .as_ref()
                .map(|m| m.permissions.iter().map(|p| p.as_str()).collect())
                .unwrap_or_default();
            json!({
                "group_id": rec.group_id,
                "app_id": rec.app_id,
                "name": parsed.as_ref().map(|m| m.name.clone()).unwrap_or_else(|| rec.app_id.clone()),
                "version": rec.version,
                "status": rec.status,
                "is_builtin": get_builtin_miniapp(&rec.app_id).is_some(),
                "description": parsed.as_ref().map(|m| m.description.clone()).unwrap_or_default(),
                "permissions": perms,
            })
        })
        .collect();

    let installed_count = installed_json.len();
    let group_count = group_json.len();
    let summary = match group_id.as_deref() {
        Some(gid) => format!("Liệt kê {installed_count} Mini App (và {group_count} Mini App của nhóm {gid})"),
        None => format!("Liệt kê {installed_count} Mini App đã cài & dựng sẵn"),
    };
    Ok((
        summary,
        json!({
            "ok": true,
            "count": installed_count,
            "installed": installed_json,
            "group_id": group_id,
            "group_bindings": group_json,
        }),
    ))
}

async fn tool_miniapp_fork_to_draft(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let source_app_id = req_str(args, "source_app_id")?;
    let group_id = opt_str_owned(args, "group_id");
    let version = opt_str_owned(args, "version");
    let opts = ForkDraftOptions {
        draft_id: opt_str_owned(args, "draft_id"),
        new_app_id: opt_str_owned(args, "new_app_id"),
        new_name: opt_str_owned(args, "new_name"),
        new_version: opt_str_owned(args, "new_version"),
        overwrite: opt_bool(args, "overwrite").unwrap_or(false),
    };
    let relay = ctx.deps.session.lock().await.relay.clone();
    let res = fork_miniapp_to_draft_core(
        &ctx.paths.root,
        &ctx.deps.store,
        relay,
        &source_app_id,
        group_id.as_deref(),
        version.as_deref(),
        opts,
    )
    .await?;

    let summary = format!(
        "Sao chép '{}' ({}) sang bản nháp '{}' ({} v{})",
        res.source_app_id, res.source_kind, res.draft_id, res.manifest_id, res.manifest_version
    );
    Ok((
        summary,
        json!({
            "ok": true,
            "draft_id": res.draft_id,
            "source_app_id": res.source_app_id,
            "source_version": res.source_version,
            "source_kind": res.source_kind,
            "manifest_id": res.manifest_id,
            "manifest_name": res.manifest_name,
            "manifest_version": res.manifest_version,
            "manifest_id_rewritten": res.manifest_id_rewritten,
            "file_count": res.file_count,
            "total_bytes": res.total_bytes,
            "files": res.files,
            "next_steps": [
                "Use miniapp_read_draft_file to inspect files in this draft before editing.",
                "Apply requested edits with miniapp_write_draft_file.",
                "Run miniapp_validate_draft until valid=true (0 errors).",
                "Call miniapp_preview_draft so the user can test live.",
                "After user approval, call miniapp_submit_to_group (group apps) or miniapp_pack_and_install (personal apps)."
            ]
        }),
    ))
}

async fn tool_miniapp_list_drafts(ctx: &McpServerContext) -> Result<(String, Value), String> {
    let root = ctx.paths.root.clone();
    let drafts = tokio::task::spawn_blocking(move || {
        DraftWorkspace::from_data_dir(&root)
            .list_drafts()
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Lỗi đọc danh sách bản nháp Mini App: {e}"))??;
    let count = drafts.len();
    Ok((
        format!("Liệt kê {count} bản nháp Mini App"),
        json!({
            "ok": true,
            "count": count,
            "drafts": drafts,
        }),
    ))
}

async fn tool_miniapp_read_draft_file(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let draft_id = req_str(args, "draft_id")?;
    let rel_path = req_str(args, "path")?;
    let root = ctx.paths.root.clone();
    let d_clone = draft_id.clone();
    let p_clone = rel_path.clone();
    let content = tokio::task::spawn_blocking(move || {
        DraftWorkspace::from_data_dir(&root)
            .read_draft_file(&d_clone, &p_clone)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Lỗi đọc tệp bản nháp Mini App: {e}"))??;
    Ok((
        format!("Đọc tệp bản nháp {draft_id}/{rel_path}"),
        json!({
            "ok": true,
            "draft_id": draft_id,
            "path": rel_path,
            "bytes": content.len(),
            "content": content,
        }),
    ))
}

async fn tool_miniapp_write_draft_file(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let draft_id = req_str(args, "draft_id")?;
    let rel_path = req_str(args, "path")?;
    let content = args
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| "Thiếu tham số bắt buộc 'content'".to_string())?
        .to_string();
    let root = ctx.paths.root.clone();
    let d_clone = draft_id.clone();
    let p_clone = rel_path.clone();
    let res = tokio::task::spawn_blocking(move || {
        DraftWorkspace::from_data_dir(&root)
            .write_draft_file(&d_clone, &p_clone, &content)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Lỗi ghi tệp bản nháp Mini App: {e}"))??;
    Ok((
        format!("Ghi tệp bản nháp {draft_id}/{}", res.path),
        json!({
            "ok": true,
            "draft_id": res.draft_id,
            "path": res.path,
            "bytes_written": res.bytes_written,
            "total_draft_bytes": res.total_draft_bytes,
            "file_count": res.file_count,
        }),
    ))
}

async fn tool_miniapp_validate_draft(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let draft_id = req_str(args, "draft_id")?;
    let root = ctx.paths.root.clone();
    let d_clone = draft_id.clone();
    let report = tokio::task::spawn_blocking(move || {
        DraftWorkspace::from_data_dir(&root)
            .validate_draft(&d_clone)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Lỗi kiểm định bản nháp Mini App: {e}"))??;
    let summary = if report.valid {
        format!(
            "Kiểm định bản nháp '{draft_id}': HỢP LỆ (0 lỗi, {} cảnh báo)",
            report.warnings.len()
        )
    } else {
        format!(
            "Kiểm định bản nháp '{draft_id}': {} lỗi, {} cảnh báo",
            report.errors.len(),
            report.warnings.len()
        )
    };
    Ok((
        summary,
        serde_json::to_value(report).map_err(|e| e.to_string())?,
    ))
}

async fn tool_miniapp_preview_draft(
    args: &Value,
    ctx: &McpServerContext,
) -> Result<(String, Value), String> {
    let draft_id = req_str(args, "draft_id")?;
    let thread_id = opt_str_owned(args, "thread_id");
    let group_id = opt_str_owned(args, "group_id");
    let root = ctx.paths.root.clone();
    let d_clone = draft_id.clone();
    let report = tokio::task::spawn_blocking(move || {
        DraftWorkspace::from_data_dir(&root)
            .validate_draft(&d_clone)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Lỗi kiểm định trước khi xem trước: {e}"))??;

    if !report.valid {
        let errs = report
            .errors
            .iter()
            .take(5)
            .map(|e| format!("[{}] {}: {}", e.code, e.file, e.message))
            .collect::<Vec<_>>()
            .join("; ");
        return Err(format!(
            "Bản nháp '{draft_id}' còn {} lỗi kiểm định, hãy sửa trước khi xem trước: {errs}",
            report.errors.len()
        ));
    }

    let manifest = report
        .manifest
        .ok_or_else(|| "Bản nháp thiếu manifest.json hợp lệ".to_string())?;
    let resolved_tid = match thread_id {
        Some(t) => Some(t),
        None => ctx.deps.active_thread_id.lock().await.clone(),
    };
    let payload = json!({
        "draft_id": draft_id,
        "app_id": manifest.id,
        "name": manifest.name,
        "thread_id": resolved_tid,
        "group_id": group_id,
    });
    ctx.sink.emit_json("miniapp://preview-draft", &payload);

    Ok((
        format!("Mở xem trước Sandbox Mini App '{}' ({draft_id})", manifest.name),
        json!({
            "ok": true,
            "preview_opened": true,
            "draft_id": draft_id,
            "app_id": manifest.id,
            "name": manifest.name,
            "version": manifest.version,
        }),
    ))
}

fn write_miniapp_bytes_atomic(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Không tạo được thư mục chứa gói Mini App: {e}"))?;
    }
    if dest.exists() {
        let meta = std::fs::symlink_metadata(dest)
            .map_err(|e| format!("Không kiểm tra được tệp đích gói Mini App: {e}"))?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err("Từ chối ghi đè đích là symlink hoặc không phải tệp thường".into());
        }
    }
    let seq = MCP_SEQ.fetch_add(1, Ordering::Relaxed);
    let fname = dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("miniapp");
    let tmp = dest
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(format!(".{fname}.{}.{seq}.tmp", std::process::id()));
    std::fs::write(&tmp, bytes).map_err(|e| format!("Không ghi được tệp gói tạm: {e}"))?;
    if dest.exists() {
        let _ = std::fs::remove_file(dest);
    }
    std::fs::rename(&tmp, dest).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Không lưu được tệp gói Mini App: {e}")
    })
}

async fn tool_miniapp_pack_and_install(
    args: &Value,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let draft_id = req_str(args, "draft_id")
        .map_err(|e| ("auto".into(), "Đóng gói & cài Mini App".into(), e))?;

    let root = ctx.paths.root.clone();
    let d_clone = draft_id.clone();
    let (packed, archive_bytes) = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let drafts = DraftWorkspace::from_data_dir(&root);
        let report = drafts.validate_draft(&d_clone).map_err(|e| e.to_string())?;
        if !report.valid {
            let errs = report
                .errors
                .iter()
                .take(5)
                .map(|e| format!("[{}] {}: {}", e.code, e.file, e.message))
                .collect::<Vec<_>>()
                .join("; ");
            return Err(format!(
                "Bản nháp '{d_clone}' không vượt qua kiểm định bảo mật: {errs}"
            ));
        }
        let dir = drafts.draft_dir(&d_clone).map_err(|e| e.to_string())?;
        load_miniapp_from_dir(&dir).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| ("auto".into(), format!("Đóng gói bản nháp {draft_id}"), e.to_string()))?
    .map_err(|e| ("blocked".into(), format!("Chặn cài bản nháp {draft_id}"), e))?;

    if get_builtin_miniapp(&packed.manifest.id).is_some() {
        return Err((
            "blocked".into(),
            format!("Chặn ghi đè Mini App dựng sẵn '{}'", packed.manifest.id),
            format!(
                "Không được phép ghi đè Mini App dựng sẵn '{}'; hãy đổi id trong manifest.json.",
                packed.manifest.id
            ),
        ));
    }

    let perms: Vec<String> = packed
        .manifest
        .permissions
        .iter()
        .map(|p| p.as_str().to_string())
        .collect();
    let summary = format!(
        "Cài Mini App cá nhân '{}' ({} v{})",
        packed.manifest.name, packed.manifest.id, packed.manifest.version
    );

    // MANDATORY 1-click user approval — NEVER bypassed even in T3 Autonomous & NEVER allow-session!
    let decision = maybe_require_approval(
        ctx,
        true,
        session_id,
        "miniapp_pack_and_install",
        &format!(
            "miniapp_pack_and_install:{}:{}",
            packed.manifest.id, packed.manifest.version
        ),
        "teza",
        "high",
        "Cài đặt Mini App từ Trợ lý AI".into(),
        summary.clone(),
        json!({
            "app_id": packed.manifest.id,
            "app_name": packed.manifest.name,
            "version": packed.manifest.version,
            "scope": packed.manifest.scope.as_str(),
            "draft_id": draft_id,
            "sha256": packed.sha256,
            "permissions": perms,
            "network_allowlist": packed.manifest.network_allowlist,
        }),
    )
    .await?;

    let app_id = packed.manifest.id.clone();
    let expected_sha = packed.sha256.clone();
    let pkg_path = ctx
        .paths
        .root
        .join("miniapps")
        .join("packages")
        .join("personal")
        .join(format!("{app_id}.teza-app"));
    let install_dir = ctx
        .paths
        .root
        .join("miniapps")
        .join("installed")
        .join(&app_id);

    let pkg_path_c = pkg_path.clone();
    let install_dir_c = install_dir.clone();
    let sha_c = expected_sha.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        write_miniapp_bytes_atomic(&pkg_path_c, &archive_bytes)?;
        unpack_teza_app_bytes_to_dir(&archive_bytes, &install_dir_c, Some(&sha_c))
            .map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?
    .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;

    let manifest_json = serde_json::to_string(&packed.manifest)
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?;
    let now = now_ms();
    {
        let store = ctx.deps.store.lock().await;
        store
            .upsert_miniapp_install(&MiniAppInstallRecord {
                app_id: packed.manifest.id.clone(),
                version: packed.manifest.version.clone(),
                sha256: packed.sha256.clone(),
                scope: packed.manifest.scope.as_str().to_string(),
                source: "ai_draft".to_string(),
                manifest_json,
                enabled: true,
                installed_at: now,
                updated_at: now,
            })
            .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?;
    }

    Ok((
        decision,
        summary,
        json!({
            "ok": true,
            "installed": true,
            "app_id": packed.manifest.id,
            "app_name": packed.manifest.name,
            "version": packed.manifest.version,
            "scope": packed.manifest.scope.as_str(),
            "sha256": packed.sha256,
            "package_path": file_dialog::normalize_os_display_path(&pkg_path).to_string_lossy(),
        }),
    ))
}

fn ensure_mcp_group_submit_allowed(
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

async fn tool_miniapp_submit_to_group(
    args: &Value,
    session_id: &str,
    ctx: &McpServerContext,
) -> Result<(ApprovalOutcome, String, Value), (String, String, String)> {
    let draft_id = req_str(args, "draft_id")
        .map_err(|e| ("auto".into(), "Nộp Mini App lên nhóm".into(), e))?;
    let group_id = req_str(args, "group_id")
        .map_err(|e| ("auto".into(), "Nộp Mini App lên nhóm".into(), e))?;
    if group_id.contains("..")
        || group_id.contains('/')
        || group_id.contains('\\')
        || group_id.contains(':')
        || group_id.bytes().any(|b| b < 0x20 || b == 0x7F)
    {
        return Err((
            "blocked".into(),
            "Nộp Mini App lên nhóm".into(),
            format!("group_id không hợp lệ: '{group_id}'"),
        ));
    }

    let root = ctx.paths.root.clone();
    let d_clone = draft_id.clone();
    let (packed, archive_bytes) = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let drafts = DraftWorkspace::from_data_dir(&root);
        let report = drafts.validate_draft(&d_clone).map_err(|e| e.to_string())?;
        if !report.valid {
            let errs = report
                .errors
                .iter()
                .take(5)
                .map(|e| format!("[{}] {}: {}", e.code, e.file, e.message))
                .collect::<Vec<_>>()
                .join("; ");
            return Err(format!(
                "Bản nháp '{d_clone}' không vượt qua kiểm định bảo mật: {errs}"
            ));
        }
        let dir = drafts.draft_dir(&d_clone).map_err(|e| e.to_string())?;
        load_miniapp_from_dir(&dir).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| ("auto".into(), format!("Đóng gói bản nháp {draft_id}"), e.to_string()))?
    .map_err(|e| ("blocked".into(), format!("Chặn nộp bản nháp {draft_id}"), e))?;

    if !packed.manifest.scope.supports_group() {
        return Err((
            "blocked".into(),
            format!("Scope không hỗ trợ nhóm: {}", packed.manifest.id),
            "Mini App nộp lên nhóm phải khai báo scope là \"group\" hoặc \"both\" trong manifest.json.".into(),
        ));
    }

    // Resolve group name & caller admin status (fail-safe to Member -> Pending when unknown)
    let (sess_snapshot, my_uid) = {
        let sess = ctx.deps.session.lock().await;
        (sess.clone_shallow(), sess.profile.uid.clone())
    };
    let (group_name, known_profiles, driver_cfg) = {
        let store = ctx.deps.store.lock().await;
        let title = store
            .get_thread_by_id(&group_id)
            .ok()
            .flatten()
            .map(|t| t.title)
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| group_id.clone());
        let known = store.resolve_known_profiles().unwrap_or_default();
        let drv = store
            .get_or_default_miniapp_group_driver(&group_id)
            .map_err(|e| ("auto".into(), "Đọc cấu hình driver nhóm".into(), e.to_string()))?;
        (title, known, drv)
    };
    let mut admins = GroupAdminRoleSet::default();
    if sess_snapshot.is_authenticated() {
        if let Ok(details) =
            threads::fetch_group_details(&sess_snapshot, &group_id, &known_profiles).await
        {
            admins.creator_id = details.creator_id;
            admins.admin_ids = details.admin_ids;
        }
    }
    let is_admin = admins.is_admin(&my_uid);
    let target_status = if is_admin {
        MINIAPP_BINDING_APPROVED
    } else {
        MINIAPP_BINDING_PENDING
    };

    // P0-1: Check SHA-256 immutability on existing approved binding BEFORE approval dialog & BEFORE disk write!
    {
        let store = ctx.deps.store.lock().await;
        ensure_mcp_group_submit_allowed(
            &store,
            &group_id,
            &packed.manifest.id,
            &packed.manifest.version,
            &packed.sha256,
            is_admin,
        )
        .map_err(|e| {
            (
                "blocked".into(),
                format!("Chặn ghi đè bản đã duyệt {}@{}", packed.manifest.id, packed.manifest.version),
                e,
            )
        })?;
    }

    let perms: Vec<String> = packed
        .manifest
        .permissions
        .iter()
        .map(|p| p.as_str().to_string())
        .collect();
    let summary = format!(
        "Nộp Mini App '{}' ({} v{}) lên nhóm '{}' [{}]",
        packed.manifest.name, packed.manifest.id, packed.manifest.version, group_name, target_status
    );

    // MANDATORY 1-click user approval — NEVER bypassed even in T3 Autonomous & NEVER allow-session!
    let decision = maybe_require_approval(
        ctx,
        true,
        session_id,
        "miniapp_submit_to_group",
        &format!(
            "miniapp_submit_to_group:{}:{}:{}",
            group_id, packed.manifest.id, packed.manifest.version
        ),
        "teza",
        "high",
        "Nộp Mini App lên nhóm Zalo".into(),
        summary.clone(),
        json!({
            "app_id": packed.manifest.id,
            "app_name": packed.manifest.name,
            "version": packed.manifest.version,
            "scope": packed.manifest.scope.as_str(),
            "draft_id": draft_id,
            "group_id": group_id,
            "group_name": group_name,
            "target_status": target_status,
            "sha256": packed.sha256,
            "permissions": perms,
            "network_allowlist": packed.manifest.network_allowlist,
        }),
    )
    .await?;

    let actor_uid = if my_uid.trim().is_empty() {
        "local_user".to_string()
    } else {
        my_uid.clone()
    };
    let pkg_path = ctx
        .paths
        .root
        .join("miniapps")
        .join("packages")
        .join("groups")
        .join(&group_id)
        .join(format!("{}_{}.teza-app", packed.manifest.id, packed.manifest.version));

    // P0-1 (TOCTOU defense): Re-verify approved binding immutability right before writing to disk/NAS.
    {
        let store = ctx.deps.store.lock().await;
        ensure_mcp_group_submit_allowed(
            &store,
            &group_id,
            &packed.manifest.id,
            &packed.manifest.version,
            &packed.sha256,
            is_admin,
        )
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;
    }

    let pkg_path_c = pkg_path.clone();
    let archive_c = archive_bytes.clone();
    tokio::task::spawn_blocking(move || write_miniapp_bytes_atomic(&pkg_path_c, &archive_c))
        .await
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;

    let now = now_ms();
    if driver_cfg.driver_kind == MINIAPP_DRIVER_SHARED_FOLDER
        && !driver_cfg.shared_folder_path.trim().is_empty()
    {
        let shared_path = driver_cfg.shared_folder_path.clone();
        let gid_c = group_id.clone();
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
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e))?;
    }

    let manifest_json = serde_json::to_string(&packed.manifest)
        .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?;
    {
        let store = ctx.deps.store.lock().await;
        store
            .upsert_miniapp_group_binding(&MiniAppGroupBindingRecord {
                group_id: group_id.clone(),
                app_id: packed.manifest.id.clone(),
                version: packed.manifest.version.clone(),
                sha256: packed.sha256.clone(),
                status: target_status.to_string(),
                submitted_by: actor_uid.clone(),
                approved_by: if is_admin { actor_uid } else { String::new() },
                reject_reason: String::new(),
                manifest_json,
                package_path: pkg_path.to_string_lossy().into_owned(),
                created_at: now,
                updated_at: now,
            })
            .map_err(|e| (decision.audit_str().into(), summary.clone(), e.to_string()))?;
    }

    if is_admin && driver_cfg.driver_kind == MINIAPP_DRIVER_ZALO_NATIVE && sess_snapshot.is_authenticated() {
        if let Ok(msg_text) = encode_zalo_approval_message(
            &packed.manifest.id,
            &packed.manifest.version,
            &packed.sha256,
            Some(&packed.manifest.name),
        ) {
            if let Ok(sent_msg) =
                messaging::send_text(&sess_snapshot, &group_id, ThreadKind::Group, &msg_text).await
            {
                let mut store = ctx.deps.store.lock().await;
                let _ = store.upsert_message(&sent_msg);
                // Keep Zalo's 3 native group pin slots free for users' real pinned messages;
                // Teza hydrates `[TezaApp-Approve|...]` directly from group history.
            }
        }
    }

    Ok((
        decision,
        summary,
        json!({
            "ok": true,
            "group_id": group_id,
            "group_name": group_name,
            "app_id": packed.manifest.id,
            "app_name": packed.manifest.name,
            "version": packed.manifest.version,
            "sha256": packed.sha256,
            "status": target_status,
            "package_path": file_dialog::normalize_os_display_path(&pkg_path).to_string_lossy(),
        }),
    ))
}

// ============================================================================
// Argument & Time Helpers
// ============================================================================

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn opt_str_owned(args: &Value, key: &str) -> Option<String> {
    match args.get(key)? {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => {
            if let Some(u) = n.as_u64() {
                Some(u.to_string())
            } else {
                n.as_i64().map(|i| i.to_string())
            }
        }
        _ => None,
    }
}

fn req_str(args: &Value, key: &str) -> Result<String, String> {
    opt_str_owned(args, key).ok_or_else(|| format!("Thiếu tham số bắt buộc '{key}'"))
}

fn opt_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

fn opt_bool(args: &Value, key: &str) -> Option<bool> {
    args.get(key).and_then(Value::as_bool)
}

fn opt_usize(args: &Value, key: &str) -> Option<usize> {
    opt_u64(args, key).and_then(|n| usize::try_from(n).ok())
}

fn opt_u64(args: &Value, key: &str) -> Option<u64> {
    match args.get(key)? {
        Value::Number(n) => n.as_u64().or_else(|| {
            n.as_f64()
                .filter(|f| f.is_finite() && *f >= 0.0 && f.fract() == 0.0 && *f <= u64::MAX as f64)
                .map(|f| f as u64)
        }),
        Value::String(s) => s.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn opt_i64(args: &Value, key: &str) -> Option<i64> {
    match args.get(key)? {
        Value::Number(n) => n.as_i64().or_else(|| {
            n.as_f64()
                .filter(|f| {
                    f.is_finite()
                        && f.fract() == 0.0
                        && *f >= i64::MIN as f64
                        && *f <= i64::MAX as f64
                })
                .map(|f| f as i64)
        }),
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (idx, ch) in s.chars().enumerate() {
        if idx >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

// ============================================================================
// Unit & Loopback HTTP Integration Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use zalo_core::chat::{QuoteRef, ThreadDto};
    use zalo_core::media_vault::MediaVaultConfig;
    use zalo_core::relay::RelayConfig;

    fn make_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "teza_mcp_test_{label}_{}_{}",
            std::process::id(),
            MCP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    async fn spawn_test_bridge(
        label: &str,
        cfg: AiConfig,
    ) -> (
        PathBuf,
        Arc<TezaMcpBridge>,
        SocketAddr,
        Arc<Mutex<MessageStore>>,
        Arc<Mutex<AiConfig>>,
        Arc<std::sync::Mutex<Vec<(String, Value)>>>,
    ) {
        let root = make_temp_dir(label);
        let paths = StoragePaths { root: root.clone() };
        let store = MessageStore::open(&paths.history_db(None)).expect("open store");
        let vault = MediaVault::open(&paths, None, MediaVaultConfig::default()).expect("open vault");
        let session = Session::new_with_relay(RelayConfig::default()).expect("new session");

        let store_arc = Arc::new(Mutex::new(store));
        let ai_config_arc = Arc::new(Mutex::new(cfg));
        let deps = McpBridgeDeps {
            session: Arc::new(Mutex::new(session)),
            store: store_arc.clone(),
            media_vault: Arc::new(RwLock::new(Arc::new(vault))),
            ai_config: ai_config_arc.clone(),
            active_thread_id: Arc::new(Mutex::new(Some("t-1".to_string()))),
            scheduler: SchedulerHandle::new(),
        };

        let events = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = McpEventSink::capture(events.clone());
        let bridge = Arc::new(TezaMcpBridge::new(paths));
        let addr = bridge
            .start_with_sink(sink, deps)
            .await
            .expect("start mcp bridge");

        (root, bridge, addr, store_arc, ai_config_arc, events)
    }

    async fn send_raw_http(addr: SocketAddr, raw_req: &str) -> (u16, String) {
        let mut stream = TcpStream::connect(addr).await.expect("connect loopback");
        stream.write_all(raw_req.as_bytes()).await.expect("write req");
        stream.flush().await.expect("flush req");
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.expect("read resp");
        let text = String::from_utf8_lossy(&buf).into_owned();
        let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
        let status = head
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(0);
        (status, body.to_string())
    }

    async fn post_mcp(addr: SocketAddr, token: &str, payload: &Value) -> (u16, Value) {
        let body = payload.to_string();
        let req = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            addr.port(),
            body.len()
        );
        let (status, resp_body) = send_raw_http(addr, &req).await;
        let json_val = if resp_body.trim().is_empty() {
            Value::Null
        } else {
            serde_json::from_str(&resp_body).unwrap_or(Value::Null)
        };
        (status, json_val)
    }

    #[tokio::test]
    async fn mcp_http_auth_host_and_origin_security() {
        let (root, bridge, addr, _, _, _) =
            spawn_test_bridge("security", AiConfig::default()).await;
        let token = bridge.bearer_token_for_test().to_string();
        let body = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}).to_string();

        // 1. Missing Bearer -> 401
        let req_missing = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: {}\r\n\r\n{body}",
            addr.port(),
            body.len()
        );
        let (st, _) = send_raw_http(addr, &req_missing).await;
        assert_eq!(st, 401);

        // 2. Wrong Bearer -> 401
        let req_wrong = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer wrongtoken\r\nContent-Length: {}\r\n\r\n{body}",
            addr.port(),
            body.len()
        );
        let (st, _) = send_raw_http(addr, &req_wrong).await;
        assert_eq!(st, 401);

        // 3. Browser Origin header -> 403
        let req_origin = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: https://evil.example\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n{body}",
            addr.port(),
            body.len()
        );
        let (st, _) = send_raw_http(addr, &req_origin).await;
        assert_eq!(st, 403);

        // 4. Non-loopback Host -> 403
        let req_host = format!(
            "POST /mcp HTTP/1.1\r\nHost: evil.example:{}\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n{body}",
            addr.port(),
            body.len()
        );
        let (st, _) = send_raw_http(addr, &req_host).await;
        assert_eq!(st, 403);

        // 5. Valid initialize & notifications/initialized
        let (st, init_val) = post_mcp(
            addr,
            &token,
            &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}),
        )
        .await;
        assert_eq!(st, 200);
        assert_eq!(init_val["result"]["protocolVersion"], MCP_PROTOCOL_VERSION);
        assert_eq!(init_val["result"]["serverInfo"]["name"], "teza");

        let (st_notif, _) = post_mcp(
            addr,
            &token,
            &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        )
        .await;
        assert_eq!(st_notif, 202);

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_tools_list_reflects_live_2axis_matrix() {
        let (root, bridge, addr, _, ai_cfg_arc, _) =
            spawn_test_bridge("matrix", AiConfig::default()).await;
        let token = bridge.bearer_token_for_test().to_string();

        let cases = [
            (TezaAccessLevel::Isolated, SystemAccessLevel::Safe, 0usize),
            (TezaAccessLevel::ReadOnly, SystemAccessLevel::Safe, 10),
            (TezaAccessLevel::Supervised, SystemAccessLevel::Safe, 21),
            (TezaAccessLevel::Autonomous, SystemAccessLevel::Safe, 21),
            (TezaAccessLevel::Isolated, SystemAccessLevel::Supervised, 6),
            (TezaAccessLevel::Supervised, SystemAccessLevel::Supervised, 27),
            (TezaAccessLevel::Autonomous, SystemAccessLevel::Full, 27),
        ];

        for (teza, sys, expected) in cases {
            {
                let mut cfg = ai_cfg_arc.lock().await;
                cfg.teza_access_level = teza;
                cfg.system_access_level = sys;
            }
            let (st, resp) = post_mcp(
                addr,
                &token,
                &json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}),
            )
            .await;
            assert_eq!(st, 200);
            let tools = resp["result"]["tools"].as_array().expect("tools array");
            assert_eq!(
                tools.len(),
                expected,
                "unexpected tool count for ({teza:?}, {sys:?})"
            );

            let cfg_snap = ai_cfg_arc.lock().await.clone();
            let ep = bridge.endpoint_config_for(&cfg_snap).await;
            if expected == 0 {
                assert!(ep.is_none());
            } else {
                assert_eq!(ep.expect("endpoint config").exposed_tool_names.len(), expected);
            }
        }

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_read_messages_search_and_draft_message_roundtrip() {
        let cfg = AiConfig {
            teza_access_level: TezaAccessLevel::ReadOnly,
            ..AiConfig::default()
        };
        let (root, bridge, addr, store_arc, _, events) = spawn_test_bridge("read_draft", cfg).await;
        let token = bridge.bearer_token_for_test().to_string();

        {
            let mut store = store_arc.lock().await;
            store
                .upsert_thread(&ThreadDto {
                    id: "t-1".into(),
                    title: "Nguyễn Văn An".into(),
                    original_name: String::new(),
                    alias: String::new(),
                    avatar: String::new(),
                    kind: ThreadKind::Direct,
                    last_preview: "Báo cáo doanh số quý 4".into(),
                    last_ts: 1_700_000_000_000,
                    unread_count: 2,
                    is_pinned: false,
                    is_muted: false,
                    last_read_in_ts: 0,
                    peer_read_ts: 0,
                    muted_until_ts: 0,
                    is_archived: false,
                    is_hidden: false,
                    is_low_priority: false,
                    ttl_ms: 0,
                })
                .expect("upsert thread");
            store
                .upsert_message(&MessageDto {
                    msg_id: "m-101".into(),
                    cli_msg_id: None,
                    thread_id: "t-1".into(),
                    sender_id: "u-an".into(),
                    sender_name: "Nguyễn Văn An".into(),
                    text: "Đã gửi báo cáo doanh số quý 4 rồi nhé".into(),
                    msg_type: "chat.text".into(),
                    ts: 1_700_000_000_000,
                    is_outgoing: false,
                    is_recalled: false,
                    is_pinned: false,
                    quote: Some(QuoteRef {
                        msg_id: "m-100".into(),
                        sender_name: "Tôi".into(),
                        snippet: "Nhớ gửi báo cáo".into(),
                        ..Default::default()
                    }),
                    reactions: Vec::new(),
                    attachment_url: None,
                    attachment_name: None,
                    ..Default::default()
                })
                .expect("upsert msg");
        }

        // get_messages
        let (st, resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "get_messages",
                    "arguments": { "thread_id": "t-1", "limit": 10 }
                }
            }),
        )
        .await;
        assert_eq!(st, 200);
        assert!(resp["result"].get("isError").is_none());
        let body_text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let parsed: Value = serde_json::from_str(body_text).unwrap();
        assert_eq!(parsed["count"], 1);
        assert_eq!(parsed["messages"][0]["msg_id"], "m-101");
        assert!(parsed["messages"][0]["text"]
            .as_str()
            .unwrap()
            .contains("báo cáo doanh số"));

        // search_messages (accent-insensitive Vietnamese!)
        let (st, resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "search_messages",
                    "arguments": { "query": "bao cao doanh so" }
                }
            }),
        )
        .await;
        assert_eq!(st, 200);
        let search_text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let search_val: Value = serde_json::from_str(search_text).unwrap();
        assert_eq!(search_val["messages"].as_array().unwrap().len(), 1);
        assert_eq!(search_val["messages"][0]["msg_id"], "m-101");

        // draft_message -> emits core://ai-compose-draft
        let (st, resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": {
                    "name": "draft_message",
                    "arguments": {
                        "thread_id": "t-1",
                        "text": "Cảm ơn An, mình đã nhận được!",
                        "open_thread": true
                    }
                }
            }),
        )
        .await;
        assert_eq!(st, 200);
        assert!(resp["result"].get("isError").is_none());
        let captured = events.lock().unwrap().clone();
        let draft_ev = captured
            .iter()
            .find(|(name, _)| name == "core://ai-compose-draft")
            .expect("draft event emitted");
        assert_eq!(draft_ev.1["thread_id"], "t-1");
        assert_eq!(draft_ev.1["text"], "Cảm ơn An, mình đã nhận được!");
        assert_eq!(draft_ev.1["open_thread"], true);

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_interactive_approval_allow_and_deny_win_write_file() {
        let cfg = AiConfig {
            system_access_level: SystemAccessLevel::Supervised,
            ..AiConfig::default()
        };
        let (root, bridge, addr, _, _, events) = spawn_test_bridge("approval", cfg).await;
        let token = bridge.bearer_token_for_test().to_string();
        bridge.set_active_session_id("sess-alpha");

        let ws = managed_ai_workspace_dir(&root);
        let ok_file = ws.join("approved_note.txt");
        let deny_file = ws.join("denied_note.txt");

        // Case 1: allow_once -> writes file cleanly
        let token_c = token.clone();
        let ok_path_str = ok_file.to_string_lossy().into_owned();
        let call_task = tokio::spawn(async move {
            post_mcp(
                addr,
                &token_c,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 20,
                    "method": "tools/call",
                    "params": {
                        "name": "win_write_file",
                        "arguments": {
                            "path": ok_path_str,
                            "content": "Xin chào từ Teza MCP!"
                        }
                    }
                }),
            )
            .await
        });

        let approval_id = loop {
            let found = {
                let guard = events.lock().unwrap();
                guard.iter().find_map(|(ev, payload)| {
                    if ev == "core://ai-tool-approval" {
                        payload["approval_id"].as_str().map(str::to_string)
                    } else {
                        None
                    }
                })
            };
            if let Some(id) = found {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        };

        assert!(bridge.resolve_approval(&approval_id, "allow_once").await);
        let (st, resp) = call_task.await.expect("join allow task");
        assert_eq!(st, 200);
        assert!(resp["result"].get("isError").is_none());
        assert_eq!(
            std::fs::read_to_string(&ok_file).expect("read written file"),
            "Xin chào từ Teza MCP!"
        );

        // Case 2: deny -> does NOT write file and returns isError=true
        events.lock().unwrap().clear();
        let token_d = token.clone();
        let deny_path_str = deny_file.to_string_lossy().into_owned();
        let deny_task = tokio::spawn(async move {
            post_mcp(
                addr,
                &token_d,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 21,
                    "method": "tools/call",
                    "params": {
                        "name": "win_write_file",
                        "arguments": {
                            "path": deny_path_str,
                            "content": "should not be written"
                        }
                    }
                }),
            )
            .await
        });

        let deny_approval_id = loop {
            let found = {
                let guard = events.lock().unwrap();
                guard.iter().find_map(|(ev, payload)| {
                    if ev == "core://ai-tool-approval" {
                        payload["approval_id"].as_str().map(str::to_string)
                    } else {
                        None
                    }
                })
            };
            if let Some(id) = found {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        };

        assert!(bridge.resolve_approval(&deny_approval_id, "deny").await);
        let (st, resp) = deny_task.await.expect("join deny task");
        assert_eq!(st, 200);
        assert_eq!(resp["result"]["isError"], true);
        assert!(!deny_file.exists());

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn path_guard_blocks_system_ssh_and_teza_db_even_in_s2_but_allows_ai_workspace() {
        let root = make_temp_dir("path_guard");
        let ws = managed_ai_workspace_dir(&root);
        std::fs::create_dir_all(&ws).expect("create ws");
        let cfg = AiConfig {
            system_access_level: SystemAccessLevel::Full,
            ..AiConfig::default()
        };

        // 1. Teza private DB inside data root -> BLOCKED even in S2!
        let db_path = root.join("history.db").to_string_lossy().into_owned();
        assert!(
            validate_win_path(&db_path, SystemAccessLevel::Full, &cfg, &ws, &root, false).is_err()
        );

        // 2. Teza ai_workspace -> ALLOWED!
        let ws_file = ws.join("report.csv").to_string_lossy().into_owned();
        assert!(
            validate_win_path(&ws_file, SystemAccessLevel::Full, &cfg, &ws, &root, false).is_ok()
        );

        // 3. C:\Windows\System32 -> BLOCKED even in S2!
        #[cfg(target_os = "windows")]
        assert!(validate_win_path(
            r"C:\Windows\System32\drivers\etc\hosts",
            SystemAccessLevel::Full,
            &cfg,
            &ws,
            &root,
            false
        )
        .is_err());

        // 4. ~/.ssh -> BLOCKED even in S2!
        if let Some(home) = user_home_dir() {
            let ssh_key = home.join(".ssh").join("id_rsa").to_string_lossy().into_owned();
            assert!(
                validate_win_path(&ssh_key, SystemAccessLevel::Full, &cfg, &ws, &root, false)
                    .is_err()
            );
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn mcp_win_run_powershell_utf8_vietnamese_stdout() {
        let cfg = AiConfig {
            system_access_level: SystemAccessLevel::Full,
            ..AiConfig::default()
        };
        let (root, bridge, addr, _, _, _) = spawn_test_bridge("ps_utf8", cfg).await;
        let token = bridge.bearer_token_for_test().to_string();

        let (st, resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 30,
                "method": "tools/call",
                "params": {
                    "name": "win_run_powershell",
                    "arguments": {
                        "command": "Write-Output 'Xin chào Teza — Tiếng Việt UTF-8!'"
                    }
                }
            }),
        )
        .await;
        assert_eq!(st, 200);
        assert!(resp["result"].get("isError").is_none());
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        let parsed: Value = serde_json::from_str(text).unwrap();
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["exit_code"], 0);
        assert!(
            parsed["stdout"]
                .as_str()
                .unwrap()
                .contains("Xin chào Teza — Tiếng Việt UTF-8!"),
            "unexpected powershell stdout: {:?}",
            parsed["stdout"]
        );

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_emergency_stop_cancels_pending_approvals_and_clears_session_grants() {
        let cfg = AiConfig {
            system_access_level: SystemAccessLevel::Supervised,
            ..AiConfig::default()
        };
        let (root, bridge, addr, _, _, events) = spawn_test_bridge("estop", cfg).await;
        let token = bridge.bearer_token_for_test().to_string();
        bridge.set_active_session_id("sess-estop");

        let ws = managed_ai_workspace_dir(&root);
        let p1 = ws.join("grant_test.txt").to_string_lossy().into_owned();
        let p2 = ws.join("estop_pending.txt").to_string_lossy().into_owned();

        // First call: approve with `allow_session` to populate session grant.
        let tok1 = token.clone();
        let p1_c = p1.clone();
        let t1 = tokio::spawn(async move {
            post_mcp(
                addr,
                &tok1,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 40,
                    "method": "tools/call",
                    "params": {
                        "name": "win_write_file",
                        "arguments": { "path": p1_c, "content": "one" }
                    }
                }),
            )
            .await
        });
        let apr1 = loop {
            let found = events.lock().unwrap().iter().find_map(|(ev, p)| {
                (ev == "core://ai-tool-approval")
                    .then(|| p["approval_id"].as_str().map(str::to_string))
                    .flatten()
            });
            if let Some(id) = found {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        };
        assert!(bridge.resolve_approval(&apr1, "allow_session").await);
        let (st1, _) = t1.await.unwrap();
        assert_eq!(st1, 200);

        // Now switch to another session so a new pending approval blocks, then fire E-Stop.
        bridge.set_active_session_id("sess-estop-2");
        events.lock().unwrap().clear();
        let tok2 = token.clone();
        let p2_c = p2.clone();
        let t2 = tokio::spawn(async move {
            post_mcp(
                addr,
                &tok2,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 41,
                    "method": "tools/call",
                    "params": {
                        "name": "win_write_file",
                        "arguments": { "path": p2_c, "content": "should cancel" }
                    }
                }),
            )
            .await
        });
        loop {
            if bridge
                .status(&AiConfig {
                    system_access_level: SystemAccessLevel::Supervised,
                    ..AiConfig::default()
                })
                .await
                .pending_approvals_count
                == 1
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }

        let estop_res = bridge.emergency_stop().await;
        assert_eq!(estop_res.cancelled_approvals, 1);
        let (st2, resp2) = t2.await.unwrap();
        assert_eq!(st2, 200);
        assert_eq!(resp2["result"]["isError"], true);
        assert!(!PathBuf::from(&p2).exists());

        // Verify previous `sess-estop` session grant was ALSO cleared by E-Stop!
        assert!(bridge
            .approvals
            .session_grants
            .lock()
            .unwrap()
            .is_empty());

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_t3_allowed_thread_ids_blocks_unlisted_writes_and_schedules_roundtrip() {
        let cfg = AiConfig {
            teza_access_level: TezaAccessLevel::Autonomous,
            zeroclaw_allowed_thread_ids: vec!["t-allowed".to_string()],
            obsidian_vault_path: String::new(),
            ..AiConfig::default()
        };
        let (root, bridge, addr, store_arc, _, events) = spawn_test_bridge("t3_scope", cfg).await;
        let token = bridge.bearer_token_for_test().to_string();

        {
            let store = store_arc.lock().await;
            for tid in ["t-allowed", "t-blocked"] {
                store
                    .upsert_thread(&ThreadDto {
                        id: tid.into(),
                        title: format!("Chat {tid}"),
                        original_name: String::new(),
                        alias: String::new(),
                        avatar: String::new(),
                        kind: ThreadKind::Direct,
                        last_preview: String::new(),
                        last_ts: 1_700_000_000_000,
                        unread_count: 1,
                        is_pinned: false,
                        is_muted: false,
                        last_read_in_ts: 0,
                        peer_read_ts: 0,
                        muted_until_ts: 0,
                        is_archived: false,
                        is_hidden: false,
                        is_low_priority: false,
                        ttl_ms: 0,
                    })
                    .expect("upsert thread");
            }
        }

        let future_ts = now_ms() + 3_600_000;

        // Blocked thread -> rejected with isError=true & audit decision == "blocked"
        let (st_blk, resp_blk) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 50,
                "method": "tools/call",
                "params": {
                    "name": "create_schedule",
                    "arguments": {
                        "thread_id": "t-blocked",
                        "text": "Should be blocked",
                        "send_at_ts": future_ts
                    }
                }
            }),
        )
        .await;
        assert_eq!(st_blk, 200);
        assert_eq!(resp_blk["result"]["isError"], true);

        // Allowed thread -> creates schedule cleanly in T3 without approval prompt!
        let (st_ok, resp_ok) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 51,
                "method": "tools/call",
                "params": {
                    "name": "create_schedule",
                    "arguments": {
                        "thread_id": "t-allowed",
                        "text": "Hẹn gửi báo cáo",
                        "send_at_ts": future_ts
                    }
                }
            }),
        )
        .await;
        assert_eq!(st_ok, 200);
        assert!(resp_ok["result"].get("isError").is_none());
        let created_json: Value =
            serde_json::from_str(resp_ok["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        let sched_id = created_json["schedule"]["id"]
            .as_str()
            .expect("schedule id")
            .to_string();

        // manage_schedule cancel on allowed thread succeeds
        let (st_can, resp_can) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 52,
                "method": "tools/call",
                "params": {
                    "name": "manage_schedule",
                    "arguments": {
                        "schedule_id": sched_id,
                        "action": "cancel"
                    }
                }
            }),
        )
        .await;
        assert_eq!(st_can, 200);
        assert!(resp_can["result"].get("isError").is_none());

        // manage_thread_state open_thread emits core://ai-open-thread
        let (st_open, _) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 53,
                "method": "tools/call",
                "params": {
                    "name": "manage_thread_state",
                    "arguments": {
                        "thread_id": "t-allowed",
                        "action": "open_thread"
                    }
                }
            }),
        )
        .await;
        assert_eq!(st_open, 200);
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|(ev, p)| ev == "core://ai-open-thread" && p["thread_id"] == "t-allowed"));

        // Audit logs recorded both blocked and auto entries
        let logs = bridge.list_audit_logs(Some(20));
        assert!(logs.iter().any(|l| l.decision == "blocked" && l.tool_name == "create_schedule"));
        assert!(logs.iter().any(|l| l.decision == "auto" && l.ok && l.tool_name == "create_schedule"));

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_win_list_read_and_open_path_blocks_executables_and_outside_roots() {
        let cfg = AiConfig {
            system_access_level: SystemAccessLevel::Supervised,
            ..AiConfig::default()
        };
        let (root, bridge, addr, _, _, _) = spawn_test_bridge("win_tools", cfg).await;
        let token = bridge.bearer_token_for_test().to_string();

        let ws = managed_ai_workspace_dir(&root);
        std::fs::create_dir_all(&ws).expect("create ws");
        let txt_path = ws.join("sample.txt");
        let exe_path = ws.join("evil.bat");
        std::fs::write(&txt_path, "Dữ liệu Excel UTF-8").expect("write txt");
        std::fs::write(&exe_path, "@echo hi").expect("write bat");

        // win_list_dir in ai_workspace -> auto-approved & returns both entries
        let (st, resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 60,
                "method": "tools/call",
                "params": {
                    "name": "win_list_dir",
                    "arguments": { "path": ws.to_string_lossy() }
                }
            }),
        )
        .await;
        assert_eq!(st, 200);
        assert!(resp["result"].get("isError").is_none());
        let list_val: Value =
            serde_json::from_str(resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(list_val["count"], 2);

        // win_read_file -> auto-approved & reads UTF-8 content
        let (st, resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 61,
                "method": "tools/call",
                "params": {
                    "name": "win_read_file",
                    "arguments": { "path": txt_path.to_string_lossy() }
                }
            }),
        )
        .await;
        assert_eq!(st, 200);
        let read_val: Value =
            serde_json::from_str(resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(read_val["content"], "Dữ liệu Excel UTF-8");

        // win_open_path on .bat -> blocked immediately before approval!
        let (st, resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 62,
                "method": "tools/call",
                "params": {
                    "name": "win_open_path",
                    "arguments": { "path": exe_path.to_string_lossy() }
                }
            }),
        )
        .await;
        assert_eq!(st, 200);
        assert_eq!(resp["result"]["isError"], true);

        // High-risk approval downgrades allow_session -> allow_once (never stored in session_grants)
        assert!(is_destructive_powershell_command("Remove-Item C:\\temp\\a.txt"));
        assert!(!is_destructive_powershell_command("Get-ChildItem -Path ."));

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_high_risk_approval_never_grants_allow_session() {
        let mgr = McpApprovalManager::new(30);
        let events = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = McpEventSink::capture(events.clone());

        let (tx, rx) = oneshot::channel::<ApprovalOutcome>();
        mgr.pending.lock().unwrap().insert(
            "apr-high-1".to_string(),
            PendingApproval {
                tx,
                session_id: "s1".to_string(),
                risk: "high".to_string(),
                grant_key: "manage_social:leave_group".to_string(),
            },
        );
        assert!(mgr.resolve_approval(Some(&sink), "apr-high-1", "allow_session"));
        let outcome = rx.await.expect("receive outcome");
        assert_eq!(outcome, ApprovalOutcome::AllowOnce);
        assert!(mgr.session_grants.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn mcp_permission_downgrade_and_per_session_cancel_clear_approvals_and_grants() {
        let cfg = AiConfig {
            system_access_level: SystemAccessLevel::Supervised,
            ..AiConfig::default()
        };
        let (root, bridge, addr, _, ai_cfg_arc, events) =
            spawn_test_bridge("perm_downgrade_session_cancel", cfg).await;
        let token = bridge.bearer_token_for_test().to_string();
        let ws = managed_ai_workspace_dir(&root);

        // 1. Permission downgrade (S1 -> S0) triggers emergency_stop: cancels pending approval,
        //    emits core://ai-tool-approval-resolved ("cancelled"), and prevents revoked execution.
        bridge.set_active_session_id("sess-downgrade");
        let revoked_file = ws.join("revoked_after_downgrade.txt");
        let tok1 = token.clone();
        let revoked_str = revoked_file.to_string_lossy().into_owned();
        let downgrade_task = tokio::spawn(async move {
            post_mcp(
                addr,
                &tok1,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 70,
                    "method": "tools/call",
                    "params": {
                        "name": "win_write_file",
                        "arguments": { "path": revoked_str, "content": "must not write" }
                    }
                }),
            )
            .await
        });
        let apr_downgrade = loop {
            let found = events.lock().unwrap().iter().find_map(|(ev, p)| {
                (ev == "core://ai-tool-approval")
                    .then(|| p["approval_id"].as_str().map(str::to_string))
                    .flatten()
            });
            if let Some(id) = found {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        };

        // Simulate `ai_update_config` permission downgrade (`S1 -> S0` while enabled stays true)
        {
            let mut live = ai_cfg_arc.lock().await;
            live.system_access_level = SystemAccessLevel::Safe;
        }
        let estop = bridge.emergency_stop().await;
        assert_eq!(estop.cancelled_approvals, 1);
        // Late resolve attempt after downgrade must fail cleanly
        assert!(!bridge.resolve_approval(&apr_downgrade, "allow_once").await);
        let (st_dg, resp_dg) = downgrade_task.await.unwrap();
        assert_eq!(st_dg, 200);
        assert_eq!(resp_dg["result"]["isError"], true);
        assert!(!revoked_file.exists());
        assert!(events.lock().unwrap().iter().any(|(ev, p)| {
            ev == "core://ai-tool-approval-resolved"
                && p["approval_id"] == apr_downgrade
                && p["decision"] == "cancelled"
        }));

        // 2. Per-session cancel_session_approvals(sid, clear_grants):
        //    Restore S1, seed session grants for `sess-a` and `sess-b`, plus pending approvals for both.
        {
            let mut live = ai_cfg_arc.lock().await;
            live.system_access_level = SystemAccessLevel::Supervised;
        }
        {
            let mut grants = bridge.approvals.session_grants.lock().unwrap();
            grants.insert(("sess-a".to_string(), "win_write_file".to_string()));
            grants.insert(("sess-b".to_string(), "win_write_file".to_string()));
        }
        let (tx_a, rx_a) = oneshot::channel::<ApprovalOutcome>();
        let (tx_b, rx_b) = oneshot::channel::<ApprovalOutcome>();
        {
            let mut map = bridge.approvals.pending.lock().unwrap();
            map.insert(
                "apr-a".to_string(),
                PendingApproval {
                    tx: tx_a,
                    session_id: "sess-a".to_string(),
                    risk: "medium".to_string(),
                    grant_key: "win_open_path".to_string(),
                },
            );
            map.insert(
                "apr-b".to_string(),
                PendingApproval {
                    tx: tx_b,
                    session_id: "sess-b".to_string(),
                    risk: "medium".to_string(),
                    grant_key: "win_open_path".to_string(),
                },
            );
        }
        events.lock().unwrap().clear();

        // `ai_chat_cancel("sess-a")` -> cancel_session_approvals("sess-a", false):
        // cancels `apr-a` only, emits resolved("cancelled"), preserves `sess-a` & `sess-b` grants and `apr-b`.
        assert_eq!(bridge.cancel_session_approvals("sess-a", false).await, 1);
        assert_eq!(rx_a.await.unwrap(), ApprovalOutcome::Cancelled);
        assert!(bridge
            .approvals
            .session_grants
            .lock()
            .unwrap()
            .contains(&("sess-a".to_string(), "win_write_file".to_string())));
        assert!(bridge.approvals.pending.lock().unwrap().contains_key("apr-b"));
        assert!(events.lock().unwrap().iter().any(|(ev, p)| {
            ev == "core://ai-tool-approval-resolved"
                && p["approval_id"] == "apr-a"
                && p["session_id"] == "sess-a"
                && p["decision"] == "cancelled"
        }));

        // `ai_delete_session("sess-a")` / `ai_clear_messages("sess-a")` -> clear_grants = true:
        // removes `sess-a` grants while keeping `sess-b` grants & `apr-b` untouched.
        assert_eq!(bridge.cancel_session_approvals("sess-a", true).await, 0);
        {
            let grants = bridge.approvals.session_grants.lock().unwrap();
            assert!(!grants.contains(&("sess-a".to_string(), "win_write_file".to_string())));
            assert!(grants.contains(&("sess-b".to_string(), "win_write_file".to_string())));
        }
        assert!(bridge.resolve_approval("apr-b", "allow_once").await);
        assert_eq!(rx_b.await.unwrap(), ApprovalOutcome::AllowOnce);

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn obsidian_vault_tools_search_read_write_daily_and_jail_security() {
        let vault_parent = make_temp_dir("obsidian-vault");
        let vault_dir = vault_parent.join("MyVault");
        std::fs::create_dir_all(vault_dir.join("Daily Notes")).unwrap();
        std::fs::create_dir_all(vault_dir.join("Projects")).unwrap();
        std::fs::create_dir_all(vault_dir.join(".obsidian")).unwrap();
        std::fs::write(
            vault_dir.join("Projects").join("Teza.md"),
            "# Teza\nGhi chú #teza và liên kết [[Roadmap|Kế hoạch]]\n",
        )
        .unwrap();
        std::fs::write(
            vault_dir.join(".obsidian").join("workspace.json"),
            "{}",
        )
        .unwrap();

        let cfg = AiConfig {
            enabled: true,
            teza_access_level: TezaAccessLevel::Autonomous,
            system_access_level: SystemAccessLevel::Safe,
            obsidian_vault_path: vault_dir.to_string_lossy().into_owned(),
            ..AiConfig::default()
        };
        let (root, bridge, addr, _store, ai_cfg_arc, events) =
            spawn_test_bridge("obsidian-mcp", cfg).await;
        let token = bridge.bearer_token.clone();

        // 1. tools/list exposes all 4 obsidian_* tools
        let (st_list, list_resp) = post_mcp(
            addr,
            &token,
            &json!({ "jsonrpc": "2.0", "id": 100, "method": "tools/list", "params": {} }),
        )
        .await;
        assert_eq!(st_list, 200);
        let names: Vec<String> = list_resp["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str().map(str::to_string))
            .collect();
        for tool in OBSIDIAN_TOOLS {
            assert!(names.contains(&tool.to_string()), "missing {tool}");
        }

        // 2. obsidian_search_notes finds Teza.md (accent-insensitive) & skips .obsidian
        let (st_s, resp_s) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 101,
                "method": "tools/call",
                "params": {
                    "name": "obsidian_search_notes",
                    "arguments": { "query": "Ke hoach" }
                }
            }),
        )
        .await;
        assert_eq!(st_s, 200);
        assert!(resp_s["result"].get("isError").is_none());
        let search_json: Value =
            serde_json::from_str(resp_s["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(search_json["count"], 1);
        assert_eq!(search_json["notes"][0]["relative_path"], "Projects/Teza.md");

        // 3. obsidian_read_note resolves by bare title & extracts tags + wikilinks
        let (st_r, resp_r) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 102,
                "method": "tools/call",
                "params": {
                    "name": "obsidian_read_note",
                    "arguments": { "note": "Teza" }
                }
            }),
        )
        .await;
        assert_eq!(st_r, 200);
        let read_json: Value =
            serde_json::from_str(resp_r["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(read_json["relative_path"], "Projects/Teza.md");
        assert_eq!(read_json["tags"][0], "#teza");
        assert_eq!(read_json["wikilinks"][0], "Roadmap");

        // 4. obsidian_write_note blocks path traversal & .obsidian writes
        for bad in ["../escape.md", ".obsidian/hack.md", "script.ps1"] {
            let (_, resp_bad) = post_mcp(
                addr,
                &token,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 103,
                    "method": "tools/call",
                    "params": {
                        "name": "obsidian_write_note",
                        "arguments": { "note": bad, "content": "nope", "mode": "create" }
                    }
                }),
            )
            .await;
            assert_eq!(resp_bad["result"]["isError"], true, "expected reject for {bad}");
        }

        // 5. obsidian_write_note MUST require interactive approval under S0 even when T3 Autonomous is set!
        bridge.set_active_session_id("sess-obsidian");
        events.lock().unwrap().clear();
        let tok_w = token.clone();
        let write_task = tokio::spawn(async move {
            post_mcp(
                addr,
                &tok_w,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 104,
                    "method": "tools/call",
                    "params": {
                        "name": "obsidian_write_note",
                        "arguments": {
                            "note": "Projects/NewNote",
                            "content": "# New Note\nHello",
                            "mode": "create"
                        }
                    }
                }),
            )
            .await
        });
        let apr_w = wait_for_approval_event(&events, "sess-obsidian").await;
        assert_eq!(apr_w["tool_name"], "obsidian_write_note");
        let apr_w_id = apr_w["approval_id"].as_str().expect("approval_id").to_string();
        assert!(bridge.resolve_approval(&apr_w_id, "allow_once").await);
        let (_, resp_w) = write_task.await.expect("join obsidian_write_note");
        assert!(resp_w["result"].get("isError").is_none());
        assert!(vault_dir.join("Projects").join("NewNote.md").is_file());

        // 6. obsidian_append_daily_note MUST ALSO require approval under S0 + T3, then writes Daily Notes/YYYY-MM-DD.md
        events.lock().unwrap().clear();
        let tok_d = token.clone();
        let daily_task = tokio::spawn(async move {
            post_mcp(
                addr,
                &tok_d,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 105,
                    "method": "tools/call",
                    "params": {
                        "name": "obsidian_append_daily_note",
                        "arguments": {
                            "date": "2026-11-29",
                            "heading": "Tóm tắt nhóm",
                            "content": "- Hoàn thành kiểm thử Obsidian"
                        }
                    }
                }),
            )
            .await
        });
        let apr_d = wait_for_approval_event(&events, "sess-obsidian").await;
        assert_eq!(apr_d["tool_name"], "obsidian_append_daily_note");
        let apr_d_id = apr_d["approval_id"].as_str().expect("approval_id").to_string();
        assert!(bridge.resolve_approval(&apr_d_id, "allow_once").await);
        let (_, resp_d) = daily_task.await.expect("join obsidian_append_daily_note");
        assert!(resp_d["result"].get("isError").is_none());
        let daily_text =
            std::fs::read_to_string(vault_dir.join("Daily Notes").join("2026-11-29.md")).unwrap();
        assert!(daily_text.contains("# 2026-11-29"));
        assert!(daily_text.contains("Tóm tắt nhóm"));
        assert!(daily_text.contains("Hoàn thành kiểm thử Obsidian"));

        // 7. Under SystemAccessLevel::Full (S2), obsidian_write_note auto-approves without prompting
        {
            let mut live_cfg = ai_cfg_arc.lock().await;
            live_cfg.system_access_level = SystemAccessLevel::Full;
        }
        events.lock().unwrap().clear();
        let (_, resp_s2) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 106,
                "method": "tools/call",
                "params": {
                    "name": "obsidian_write_note",
                    "arguments": {
                        "note": "Projects/AutoS2",
                        "content": "# Auto S2\nOK",
                        "mode": "create"
                    }
                }
            }),
        )
        .await;
        assert!(resp_s2["result"].get("isError").is_none());
        assert!(vault_dir.join("Projects").join("AutoS2.md").is_file());
        assert!(
            !events
                .lock()
                .unwrap()
                .iter()
                .any(|(ev, _)| ev == "core://ai-tool-approval"),
            "S2 Full must not emit approval prompt for obsidian_write_note"
        );

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&vault_parent);
    }

    async fn wait_for_approval_event(
        events: &Arc<std::sync::Mutex<Vec<(String, Value)>>>,
        session_id: &str,
    ) -> Value {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let found = events.lock().unwrap().iter().find_map(|(ev, payload)| {
                (ev == "core://ai-tool-approval"
                    && payload["session_id"].as_str() == Some(session_id))
                .then(|| payload.clone())
            });
            if let Some(payload) = found {
                return payload;
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for core://ai-tool-approval for session {session_id}"
            );
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    }

    #[tokio::test]
    async fn mcp_external_approval_allow_once_and_audit_log() {
        let (root, bridge, _, _, _, events) =
            spawn_test_bridge("ext_allow_once", AiConfig::default()).await;

        let bridge_req = bridge.clone();
        let req_task = tokio::spawn(async move {
            bridge_req
                .request_external_approval(
                    "sess-ext-once",
                    "agy_run_command",
                    "agy:run_command:git_status",
                    "system",
                    "medium",
                    "Chạy lệnh hệ thống".to_string(),
                    "Antigravity muốn chạy `git status`".to_string(),
                    json!({ "command": "git status", "cwd": "J:\\litechat" }),
                )
                .await
        });

        let payload = wait_for_approval_event(&events, "sess-ext-once").await;
        let approval_id = payload["approval_id"].as_str().expect("approval_id").to_string();
        assert_eq!(payload["tool_name"], "agy_run_command");
        assert_eq!(payload["category"], "system");
        assert_eq!(payload["risk"], "medium");
        assert_eq!(payload["title"], "Chạy lệnh hệ thống");
        assert_eq!(payload["details"]["command"], "git status");

        assert!(bridge.resolve_approval(&approval_id, "allow_once").await);
        let decision = req_task.await.expect("join external approval");
        assert_eq!(decision, ExternalApprovalDecision::AllowOnce);

        assert!(events.lock().unwrap().iter().any(|(ev, p)| {
            ev == "core://ai-tool-approval-resolved"
                && p["approval_id"] == approval_id
                && p["session_id"] == "sess-ext-once"
                && p["decision"] == "allow_once"
        }));

        let logs = bridge.list_audit_logs(Some(10));
        assert_eq!(logs.len(), 1);
        assert_eq!(logs[0].session_id, "sess-ext-once");
        assert_eq!(logs[0].tool_name, "agy_run_command");
        assert_eq!(logs[0].category, "system");
        assert_eq!(logs[0].decision, "allow_once");
        assert!(logs[0].ok);
        assert!(logs[0].error.is_none());

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_external_approval_allow_session_reuses_grant_and_blocks_high_risk_escalation() {
        let (root, bridge, _, _, _, events) =
            spawn_test_bridge("ext_allow_session", AiConfig::default()).await;

        // 1. Medium-risk external tool approved with `allow_session`
        let bridge_req1 = bridge.clone();
        let req1 = tokio::spawn(async move {
            bridge_req1
                .request_external_approval(
                    "sess-ext-grant",
                    "agy_write_file",
                    "agy:write_file:workspace",
                    "system",
                    "medium",
                    "Ghi tệp".to_string(),
                    "Ghi tệp trong ai_workspace".to_string(),
                    json!({ "path": "report.md" }),
                )
                .await
        });

        let payload1 = wait_for_approval_event(&events, "sess-ext-grant").await;
        let apr1 = payload1["approval_id"].as_str().unwrap().to_string();
        assert!(bridge.resolve_approval(&apr1, "allow_session").await);
        assert_eq!(
            req1.await.expect("join req1"),
            ExternalApprovalDecision::AllowSession
        );

        // 2. Identical (session_id, grant_key) auto-resolves without prompting UI again
        events.lock().unwrap().clear();
        let second = bridge
            .request_external_approval(
                "sess-ext-grant",
                "agy_write_file",
                "agy:write_file:workspace",
                "system",
                "medium",
                "Ghi tệp lần 2".to_string(),
                "Ghi thêm tệp trong ai_workspace".to_string(),
                json!({ "path": "report2.md" }),
            )
            .await;
        assert_eq!(second, ExternalApprovalDecision::AllowSession);
        assert!(
            !events
                .lock()
                .unwrap()
                .iter()
                .any(|(ev, _)| ev == "core://ai-tool-approval"),
            "session grant must bypass new approval prompt"
        );

        // 3. Different session with same grant_key still requires approval
        let bridge_other = bridge.clone();
        let req_other = tokio::spawn(async move {
            bridge_other
                .request_external_approval(
                    "sess-ext-other",
                    "agy_write_file",
                    "agy:write_file:workspace",
                    "system",
                    "medium",
                    "Ghi tệp phiên khác".to_string(),
                    "Phiên khác không dùng chung grant".to_string(),
                    json!({}),
                )
                .await
        });
        let payload_other = wait_for_approval_event(&events, "sess-ext-other").await;
        let apr_other = payload_other["approval_id"].as_str().unwrap().to_string();
        assert!(bridge.resolve_approval(&apr_other, "allow_once").await);
        assert_eq!(
            req_other.await.expect("join req_other"),
            ExternalApprovalDecision::AllowOnce
        );

        // 4. High-risk external request downgrades `allow_session` -> `AllowOnce` (never persisted)
        events.lock().unwrap().clear();
        let bridge_high = bridge.clone();
        let req_high = tokio::spawn(async move {
            bridge_high
                .request_external_approval(
                    "sess-ext-grant",
                    "agy_run_command",
                    "agy:destructive_rm",
                    "system",
                    "HIGH",
                    "Xóa tệp nguy hiểm".to_string(),
                    "Lệnh xóa đệ quy".to_string(),
                    json!({ "command": "rm -rf build" }),
                )
                .await
        });
        let payload_high = wait_for_approval_event(&events, "sess-ext-grant").await;
        assert_eq!(payload_high["risk"], "high");
        let apr_high = payload_high["approval_id"].as_str().unwrap().to_string();
        assert!(bridge.resolve_approval(&apr_high, "allow_session").await);
        assert_eq!(
            req_high.await.expect("join req_high"),
            ExternalApprovalDecision::AllowOnce
        );
        assert!(!bridge
            .approvals
            .session_grants
            .lock()
            .unwrap()
            .contains(&("sess-ext-grant".to_string(), "agy:destructive_rm".to_string())));

        let logs = bridge.list_audit_logs(Some(10));
        assert_eq!(logs.len(), 4);
        assert_eq!(logs[0].decision, "allow_once"); // high-risk downgraded
        assert_eq!(logs[2].decision, "allow_session"); // reused grant
        assert_eq!(logs[3].decision, "allow_session"); // initial grant

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_external_approval_deny_records_audit_entry() {
        let (root, bridge, _, _, _, events) =
            spawn_test_bridge("ext_deny", AiConfig::default()).await;

        let bridge_req = bridge.clone();
        let req_task = tokio::spawn(async move {
            bridge_req
                .request_external_approval(
                    "sess-ext-deny",
                    "agy_run_command",
                    "agy:run_command:rm",
                    "system",
                    "high",
                    "Từ chối lệnh".to_string(),
                    "Xóa thư mục".to_string(),
                    json!({ "command": "Remove-Item -Recurse temp" }),
                )
                .await
        });

        let payload = wait_for_approval_event(&events, "sess-ext-deny").await;
        let apr_id = payload["approval_id"].as_str().unwrap().to_string();
        assert!(bridge.resolve_approval(&apr_id, "deny").await);

        let decision = req_task.await.expect("join deny");
        assert_eq!(decision, ExternalApprovalDecision::Deny);

        assert!(events.lock().unwrap().iter().any(|(ev, p)| {
            ev == "core://ai-tool-approval-resolved"
                && p["approval_id"] == apr_id
                && p["decision"] == "deny"
        }));

        let logs = bridge.list_audit_logs(Some(5));
        assert_eq!(logs.len(), 1);
        assert_eq!(logs[0].session_id, "sess-ext-deny");
        assert_eq!(logs[0].tool_name, "agy_run_command");
        assert_eq!(logs[0].category, "system");
        assert_eq!(logs[0].decision, "deny");
        assert!(!logs[0].ok);
        assert!(logs[0].error.is_some());

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_external_approval_cancelled_by_session_cancel_and_emergency_stop() {
        let (root, bridge, _, _, _, events) =
            spawn_test_bridge("ext_cancel_estop", AiConfig::default()).await;

        let b_a = bridge.clone();
        let task_a = tokio::spawn(async move {
            b_a.request_external_approval(
                "sess-ext-cancel-a",
                "agy_shell",
                "agy:shell:a",
                "system",
                "medium",
                "Tác vụ A".to_string(),
                "Chờ duyệt phiên A".to_string(),
                json!({ "task": "A" }),
            )
            .await
        });

        let b_b = bridge.clone();
        let task_b = tokio::spawn(async move {
            b_b.request_external_approval(
                "sess-ext-cancel-b",
                "agy_shell",
                "agy:shell:b",
                "system",
                "medium",
                "Tác vụ B".to_string(),
                "Chờ duyệt phiên B".to_string(),
                json!({ "task": "B" }),
            )
            .await
        });

        let payload_a = wait_for_approval_event(&events, "sess-ext-cancel-a").await;
        let payload_b = wait_for_approval_event(&events, "sess-ext-cancel-b").await;
        let apr_a = payload_a["approval_id"].as_str().unwrap().to_string();
        let apr_b = payload_b["approval_id"].as_str().unwrap().to_string();
        assert_eq!(bridge.approvals.pending_count(), 2);

        // 1. `cancel_session_approvals` cancels only session A
        assert_eq!(bridge.cancel_session_approvals("sess-ext-cancel-a", false).await, 1);
        assert_eq!(
            task_a.await.expect("join task_a"),
            ExternalApprovalDecision::Cancelled
        );
        assert_eq!(bridge.approvals.pending_count(), 1);
        assert!(events.lock().unwrap().iter().any(|(ev, p)| {
            ev == "core://ai-tool-approval-resolved"
                && p["approval_id"] == apr_a
                && p["decision"] == "cancelled"
        }));

        // 2. `emergency_stop` cancels remaining session B
        let estop = bridge.emergency_stop().await;
        assert_eq!(estop.cancelled_approvals, 1);
        assert_eq!(
            task_b.await.expect("join task_b"),
            ExternalApprovalDecision::Cancelled
        );
        assert!(events.lock().unwrap().iter().any(|(ev, p)| {
            ev == "core://ai-tool-approval-resolved"
                && p["approval_id"] == apr_b
                && p["decision"] == "cancelled"
        }));

        // 3. Stopped bridge fails closed immediately without hanging
        bridge.stop().await;
        let stopped_res = bridge
            .request_external_approval(
                "sess-ext-stopped",
                "agy_shell",
                "agy:shell:stopped",
                "system",
                "medium",
                "Đã dừng".to_string(),
                "Bridge đã tắt".to_string(),
                Value::Null,
            )
            .await;
        assert_eq!(stopped_res, ExternalApprovalDecision::Cancelled);

        let logs = bridge.list_audit_logs(Some(10));
        assert_eq!(logs.len(), 3);
        assert!(logs.iter().all(|l| !l.ok && l.error.is_some()));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_external_approval_timeout_records_timeout_audit() {
        let root = make_temp_dir("ext_timeout");
        let paths = StoragePaths { root: root.clone() };
        let store = MessageStore::open(&paths.history_db(None)).expect("open store");
        let vault = MediaVault::open(&paths, None, MediaVaultConfig::default()).expect("open vault");
        let session = Session::new_with_relay(RelayConfig::default()).expect("new session");
        let deps = McpBridgeDeps {
            session: Arc::new(Mutex::new(session)),
            store: Arc::new(Mutex::new(store)),
            media_vault: Arc::new(RwLock::new(Arc::new(vault))),
            ai_config: Arc::new(Mutex::new(AiConfig::default())),
            active_thread_id: Arc::new(Mutex::new(Some("t-1".to_string()))),
            scheduler: SchedulerHandle::new(),
        };
        let events = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = McpEventSink::capture(events.clone());
        let bridge = Arc::new(TezaMcpBridge::new_with_approval_timeout(paths, 1));
        bridge
            .start_with_sink(sink, deps)
            .await
            .expect("start timeout bridge");

        let decision = bridge
            .request_external_approval(
                "sess-ext-timeout",
                "agy_shell",
                "agy:shell:timeout",
                "system",
                "medium",
                "Hết hạn".to_string(),
                "Không có phản hồi".to_string(),
                json!({}),
            )
            .await;
        assert_eq!(decision, ExternalApprovalDecision::Timeout);
        assert!(events.lock().unwrap().iter().any(|(ev, p)| {
            ev == "core://ai-tool-approval-resolved"
                && p["session_id"] == "sess-ext-timeout"
                && p["decision"] == "timeout"
        }));

        let logs = bridge.list_audit_logs(Some(5));
        assert_eq!(logs.len(), 1);
        assert_eq!(logs[0].decision, "timeout");
        assert!(!logs[0].ok);
        assert!(logs[0].error.is_some());

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_external_approval_drop_cleans_up_pending_and_emits_cancelled() {
        let (root, bridge, _, _, _, events) =
            spawn_test_bridge("ext_drop_cleanup", AiConfig::default()).await;

        let fut = bridge.request_external_approval(
            "sess-ext-drop",
            "agy_run_command",
            "agy:run_command:drop_test",
            "system",
            "medium",
            "Tác vụ bị hủy future".to_string(),
            "Kiểm tra drop guard khi select! hủy yêu cầu".to_string(),
            json!({ "command": "echo hi" }),
        );
        let mut pinned = Box::pin(fut);

        let approval_id = tokio::select! {
            _ = &mut pinned => {
                panic!("external approval should remain pending until resolved or dropped")
            }
            payload = wait_for_approval_event(&events, "sess-ext-drop") => {
                payload["approval_id"].as_str().expect("approval_id").to_string()
            }
        };

        assert_eq!(bridge.approvals.pending_count(), 1);

        // Drop the in-flight future (simulating `tokio::select!` cancellation in Antigravity ACP).
        drop(pinned);

        assert_eq!(bridge.approvals.pending_count(), 0);
        assert!(
            !bridge.resolve_approval(&approval_id, "allow_once").await,
            "dropped approval must no longer be resolvable"
        );
        let resolved_matches: Vec<_> = events
            .lock()
            .unwrap()
            .iter()
            .filter(|(ev, p)| {
                ev == "core://ai-tool-approval-resolved"
                    && p["approval_id"] == approval_id
                    && p["session_id"] == "sess-ext-drop"
                    && p["decision"] == "cancelled"
            })
            .cloned()
            .collect();
        assert_eq!(resolved_matches.len(), 1);

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn mcp_get_messages_handles_antigravity_prefix_numeric_ids_zero_cursor_and_group_aliases() {
        let cfg = AiConfig {
            teza_access_level: TezaAccessLevel::ReadOnly,
            system_access_level: SystemAccessLevel::Safe,
            ..AiConfig::default()
        };
        let (root, bridge, addr, store_arc, _, _) =
            spawn_test_bridge("get_messages_resilient", cfg).await;
        let token = bridge.bearer_token_for_test().to_string();

        {
            let mut store = store_arc.lock().await;
            store
                .upsert_thread(&ThreadDto {
                    id: "t-1".into(),
                    title: "Active Chat".into(),
                    original_name: String::new(),
                    alias: String::new(),
                    avatar: String::new(),
                    kind: ThreadKind::Direct,
                    last_preview: "Active msg".into(),
                    last_ts: 1_700_000_001_000,
                    unread_count: 0,
                    is_pinned: false,
                    is_muted: false,
                    last_read_in_ts: 0,
                    peer_read_ts: 0,
                    muted_until_ts: 0,
                    is_archived: false,
                    is_hidden: false,
                    is_low_priority: false,
                    ttl_ms: 0,
                })
                .unwrap();
            store
                .upsert_message(&MessageDto {
                    msg_id: "m-active-1".into(),
                    thread_id: "t-1".into(),
                    sender_id: "u1".into(),
                    sender_name: "Alice".into(),
                    text: "Tin nhắn cuộc trò chuyện đang mở".into(),
                    msg_type: "text".into(),
                    ts: 1_700_000_001_000,
                    ..MessageDto::default()
                })
                .unwrap();

            store
                .upsert_thread(&ThreadDto {
                    id: "g987654".into(),
                    title: "Nhóm Dự Án".into(),
                    original_name: String::new(),
                    alias: String::new(),
                    avatar: String::new(),
                    kind: ThreadKind::Group,
                    last_preview: "Group msg".into(),
                    last_ts: 1_700_000_002_000,
                    unread_count: 0,
                    is_pinned: false,
                    is_muted: false,
                    last_read_in_ts: 0,
                    peer_read_ts: 0,
                    muted_until_ts: 0,
                    is_archived: false,
                    is_hidden: false,
                    is_low_priority: false,
                    ttl_ms: 0,
                })
                .unwrap();
            store
                .upsert_message(&MessageDto {
                    msg_id: "m-grp-1".into(),
                    thread_id: "g987654".into(),
                    sender_id: "u2".into(),
                    sender_name: "Bob".into(),
                    text: "Báo cáo tiến độ hôm nay".into(),
                    msg_type: "text".into(),
                    ts: 1_700_000_002_000,
                    ..MessageDto::default()
                })
                .unwrap();
        }

        // 1. Single-underscore `mcp_teza_get_messages` + integer thread_id matching `g987654`
        //    + float `limit: 10.0` + `before_ts: 0` (must NOT filter out all messages!).
        let (st1, resp1) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "mcp_teza_get_messages",
                    "arguments": {
                        "thread_id": 987654,
                        "limit": 10.0,
                        "before_ts": 0
                    }
                }
            }),
        )
        .await;
        assert_eq!(st1, 200);
        assert!(resp1["result"]["isError"].is_null());
        let text1 = resp1["result"]["content"][0]["text"]
            .as_str()
            .expect("tool content text");
        let parsed1: Value = serde_json::from_str(text1).expect("parse tool json");
        assert_eq!(parsed1["thread_id"], "g987654");
        assert_eq!(parsed1["thread_title"], "Nhóm Dự Án");
        assert_eq!(parsed1["count"], 1);
        assert_eq!(parsed1["messages"][0]["text"], "Báo cáo tiến độ hôm nay");

        // 2. `"current"` alias resolves to `active_thread_id` (`"t-1"`).
        let (st2, resp2) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "get_messages",
                    "arguments": {
                        "thread_id": "current"
                    }
                }
            }),
        )
        .await;
        assert_eq!(st2, 200);
        assert!(resp2["result"]["isError"].is_null());
        let text2 = resp2["result"]["content"][0]["text"]
            .as_str()
            .expect("tool content text");
        let parsed2: Value = serde_json::from_str(text2).expect("parse tool json");
        assert_eq!(parsed2["thread_id"], "t-1");
        assert_eq!(parsed2["count"], 1);
        assert_eq!(
            parsed2["messages"][0]["text"],
            "Tin nhắn cuộc trò chuyện đang mở"
        );

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn miniapp_builder_mcp_exposure_gating_independent_of_t0_s0() {
        // 1. Default T0/S0 with allow_miniapp_builder = false exposes ZERO tools.
        let cfg_off = AiConfig {
            enabled: true,
            teza_access_level: TezaAccessLevel::Isolated,
            system_access_level: SystemAccessLevel::Safe,
            allow_miniapp_builder: false,
            ..AiConfig::default()
        };
        assert!(exposed_tool_names_for_config(&cfg_off).is_empty());

        let (root, bridge, addr, _store, ai_cfg_arc, _events) =
            spawn_test_bridge("miniapp-gating", cfg_off).await;
        let token = bridge.bearer_token.clone();

        let (st0, resp0) = post_mcp(
            addr,
            &token,
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }),
        )
        .await;
        assert_eq!(st0, 200);
        assert_eq!(resp0["result"]["tools"].as_array().unwrap().len(), 0);

        // Calling miniapp_get_sdk_spec while disabled MUST be rejected.
        let (_, denied_call) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "miniapp_get_sdk_spec", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(denied_call["result"]["isError"], true);

        // 2. Enabling allow_miniapp_builder at T0/S0 exposes ONLY the 8 MINIAPP_DEV_TOOLS (no win_* or teza_*).
        {
            let mut cfg = ai_cfg_arc.lock().await;
            cfg.allow_miniapp_builder = true;
        }
        let (st1, resp1) = post_mcp(
            addr,
            &token,
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list", "params": {} }),
        )
        .await;
        assert_eq!(st1, 200);
        let names: Vec<String> = resp1["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str().map(str::to_string))
            .collect();
        assert_eq!(names.len(), MINIAPP_DEV_TOOLS.len());
        for tool in MINIAPP_DEV_TOOLS {
            assert!(names.contains(&tool.to_string()), "missing {tool}");
        }
        assert!(!names.contains(&"win_run_powershell".to_string()));
        assert!(!names.contains(&"send_message".to_string()));

        // miniapp_get_sdk_spec succeeds at T0/S0!
        let (_, spec_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "miniapp_get_sdk_spec", "arguments": { "section": "all" } }
            }),
        )
        .await;
        assert!(spec_resp["result"].get("isError").is_none());
        let spec_json: Value = serde_json::from_str(
            spec_resp["result"]["content"][0]["text"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(spec_json["ok"], true);
        assert!(spec_json["spec_markdown"]
            .as_str()
            .unwrap()
            .contains("window.Teza"));

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn miniapp_builder_draft_containment_cdn_linter_preview_and_mandatory_approval_in_t3() {
        // Even in T3 Autonomous + S2 Full, miniapp_pack_and_install & miniapp_submit_to_group
        // MUST ALWAYS demand 1-click user approval and NEVER allow session grants!
        let cfg = AiConfig {
            enabled: true,
            teza_access_level: TezaAccessLevel::Autonomous,
            system_access_level: SystemAccessLevel::Full,
            allow_miniapp_builder: true,
            ..AiConfig::default()
        };
        let (root, bridge, addr, store_arc, _ai_cfg, events) =
            spawn_test_bridge("miniapp-e2e", cfg).await;
        let token = bridge.bearer_token.clone();

        // 1. Draft path containment rejects traversal, absolute paths, and forbidden extensions.
        for (draft, path) in [
            ("../escape", "index.html"),
            ("ok-draft", "../outside.js"),
            ("ok-draft", "C:\\Windows\\win.ini"),
            ("ok-draft", "payload.ps1"),
            ("ok-draft", "evil.exe"),
        ] {
            let (_, resp) = post_mcp(
                addr,
                &token,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 10,
                    "method": "tools/call",
                    "params": {
                        "name": "miniapp_write_draft_file",
                        "arguments": { "draft_id": draft, "path": path, "content": "bad" }
                    }
                }),
            )
            .await;
            assert_eq!(
                resp["result"]["isError"], true,
                "expected reject for draft={draft} path={path}"
            );
        }

        // 2. Write a draft containing external CDN <script> + window.__TAURI__ -> linter catches it!
        let manifest_personal = r#"{
            "schemaVersion": 1,
            "id": "vn.teza.ai-test-app",
            "name": "AI Test Mini App",
            "version": "1.0.0",
            "author": "AI Builder",
            "description": "Mini App test tạo bởi MCP builder",
            "scope": "both",
            "placements": ["side-panel", "full"],
            "entry": "index.html",
            "icon": "icon.svg",
            "permissions": ["theme:read", "storage:local", "group:db", "ui:toast"],
            "networkAllowlist": []
        }"#;
        for (path, content) in [
            ("manifest.json", manifest_personal),
            (
                "icon.svg",
                r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#2563EB"/></svg>"##,
            ),
            (
                "index.html",
                r#"<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/vue@3"></script></head><body>Hi<script src="app.js"></script></body></html>"#,
            ),
            ("app.js", "window.__TAURI__.invoke('hack');"),
        ] {
            let (_, w_resp) = post_mcp(
                addr,
                &token,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 11,
                    "method": "tools/call",
                    "params": {
                        "name": "miniapp_write_draft_file",
                        "arguments": { "draft_id": "ai-demo", "path": path, "content": content }
                    }
                }),
            )
            .await;
            assert!(w_resp["result"].get("isError").is_none());
        }

        let (_, lint_bad_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": { "name": "miniapp_validate_draft", "arguments": { "draft_id": "ai-demo" } }
            }),
        )
        .await;
        let lint_bad: Value = serde_json::from_str(
            lint_bad_resp["result"]["content"][0]["text"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(lint_bad["valid"], false);
        assert!(!lint_bad["errors"].as_array().unwrap().is_empty());

        // Preview MUST be blocked while draft has linter errors!
        let (_, bad_preview) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 13,
                "method": "tools/call",
                "params": { "name": "miniapp_preview_draft", "arguments": { "draft_id": "ai-demo" } }
            }),
        )
        .await;
        assert_eq!(bad_preview["result"]["isError"], true);

        // 3. Fix index.html and app.js to clean offline SDK code -> validate passes & preview emits event!
        for (path, content) in [
            (
                "index.html",
                r#"<!doctype html><html><head><link rel="stylesheet" href="teza-app://_sdk/teza-ui.css"></head><body><div class="tz-card">OK</div><script src="app.js" defer></script></body></html>"#,
            ),
            ("app.js", "Teza.ui.toast('Xin chào', 'success');"),
        ] {
            let (_, w_resp) = post_mcp(
                addr,
                &token,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 14,
                    "method": "tools/call",
                    "params": {
                        "name": "miniapp_write_draft_file",
                        "arguments": { "draft_id": "ai-demo", "path": path, "content": content }
                    }
                }),
            )
            .await;
            assert!(w_resp["result"].get("isError").is_none());
        }

        let (_, lint_ok_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 15,
                "method": "tools/call",
                "params": { "name": "miniapp_validate_draft", "arguments": { "draft_id": "ai-demo" } }
            }),
        )
        .await;
        let lint_ok: Value = serde_json::from_str(
            lint_ok_resp["result"]["content"][0]["text"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(lint_ok["valid"], true);

        // List & read draft files work
        let (_, list_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 16,
                "method": "tools/call",
                "params": { "name": "miniapp_list_drafts", "arguments": {} }
            }),
        )
        .await;
        let list_json: Value = serde_json::from_str(
            list_resp["result"]["content"][0]["text"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(list_json["count"], 1);
        assert_eq!(list_json["drafts"][0]["draftId"], "ai-demo");

        // Preview emits `miniapp://preview-draft`
        let (_, prev_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 17,
                "method": "tools/call",
                "params": { "name": "miniapp_preview_draft", "arguments": { "draft_id": "ai-demo" } }
            }),
        )
        .await;
        assert!(prev_resp["result"].get("isError").is_none());
        {
            let evs = events.lock().unwrap();
            assert!(
                evs.iter().any(|(name, payload)| {
                    name == "miniapp://preview-draft"
                        && payload["draft_id"] == "ai-demo"
                        && payload["app_id"] == "vn.teza.ai-test-app"
                }),
                "expected miniapp://preview-draft event in {evs:?}"
            );
        }

        // 4. miniapp_pack_and_install MUST wait for approval EVEN in T3 Autonomous + S2 Full!
        //    Also test that attempting `allow_session` is downgraded to `allow_once` with 0 session grants.
        let tok_clone = token.clone();
        let install_task = tokio::spawn(async move {
            post_mcp(
                addr,
                &tok_clone,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 18,
                    "method": "tools/call",
                    "params": { "name": "miniapp_pack_and_install", "arguments": { "draft_id": "ai-demo" } }
                }),
            )
            .await
        });

        let approval_id = loop {
            tokio::time::sleep(Duration::from_millis(15)).await;
            let found = {
                let evs = events.lock().unwrap();
                evs.iter().rev().find_map(|(name, payload)| {
                    if name == "core://ai-tool-approval"
                        && payload["tool_name"] == "miniapp_pack_and_install"
                    {
                        assert_eq!(payload["risk"], "high");
                        assert_eq!(payload["details"]["app_id"], "vn.teza.ai-test-app");
                        assert_eq!(payload["details"]["scope"], "both");
                        assert!(payload["details"]["permissions"].is_array());
                        assert!(payload["details"]["network_allowlist"].is_array());
                        payload["approval_id"].as_str().map(str::to_string)
                    } else {
                        None
                    }
                })
            };
            if let Some(id) = found {
                break id;
            }
        };

        assert!(bridge.resolve_approval(&approval_id, "allow_session").await);
        let (st_inst, resp_inst) = install_task.await.unwrap();
        assert_eq!(st_inst, 200);
        assert!(resp_inst["result"].get("isError").is_none());
        let inst_json: Value = serde_json::from_str(
            resp_inst["result"]["content"][0]["text"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(inst_json["installed"], true);
        assert_eq!(inst_json["app_id"], "vn.teza.ai-test-app");
        // Verify zero session grant was cached!
        assert!(bridge.approvals.session_grants.lock().unwrap().is_empty());
        // Verify persisted in SQLite!
        {
            let store = store_arc.lock().await;
            let rec = store
                .get_miniapp_install("vn.teza.ai-test-app")
                .unwrap()
                .expect("installed miniapp in store");
            assert_eq!(rec.source, "ai_draft");
            assert_eq!(rec.sha256, inst_json["sha256"].as_str().unwrap());
        }

        // 5. miniapp_submit_to_group MUST ALSO require approval in T3 Autonomous and save as `pending` for non-admin!
        let tok_clone2 = token.clone();
        let submit_task = tokio::spawn(async move {
            post_mcp(
                addr,
                &tok_clone2,
                &json!({
                    "jsonrpc": "2.0",
                    "id": 19,
                    "method": "tools/call",
                    "params": {
                        "name": "miniapp_submit_to_group",
                        "arguments": { "draft_id": "ai-demo", "group_id": "g_team_01" }
                    }
                }),
            )
            .await
        });

        let grp_approval_id = loop {
            tokio::time::sleep(Duration::from_millis(15)).await;
            let found = {
                let evs = events.lock().unwrap();
                evs.iter().rev().find_map(|(name, payload)| {
                    if name == "core://ai-tool-approval"
                        && payload["tool_name"] == "miniapp_submit_to_group"
                    {
                        assert_eq!(payload["risk"], "high");
                        assert_eq!(payload["details"]["group_id"], "g_team_01");
                        assert_eq!(payload["details"]["target_status"], "pending");
                        payload["approval_id"].as_str().map(str::to_string)
                    } else {
                        None
                    }
                })
            };
            if let Some(id) = found {
                break id;
            }
        };

        assert!(bridge.resolve_approval(&grp_approval_id, "allow_once").await);
        let (st_sub, resp_sub) = submit_task.await.unwrap();
        assert_eq!(st_sub, 200);
        assert!(resp_sub["result"].get("isError").is_none());
        let sub_json: Value = serde_json::from_str(
            resp_sub["result"]["content"][0]["text"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(sub_json["status"], "pending");
        {
            let store = store_arc.lock().await;
            let binding = store
                .get_miniapp_group_binding("g_team_01", "vn.teza.ai-test-app", "1.0.0")
                .unwrap()
                .expect("group binding persisted");
            assert_eq!(binding.status, MINIAPP_BINDING_PENDING);
            assert!(binding.approved_by.is_empty());
        }

        // 6. P0-1 regression: approve the binding, then mutate draft `app.js` (same version 1.0.0)
        //    and call `miniapp_submit_to_group` -> MUST reject BEFORE overwriting the approved `.teza-app` on disk!
        let approved_pkg_path = root
            .join("miniapps")
            .join("packages")
            .join("groups")
            .join("g_team_01")
            .join("vn.teza.ai-test-app_1.0.0.teza-app");
        let approved_bytes_before = std::fs::read(&approved_pkg_path).unwrap();
        {
            let store = store_arc.lock().await;
            store
                .approve_miniapp_group_binding(
                    "g_team_01",
                    "vn.teza.ai-test-app",
                    "1.0.0",
                    sub_json["sha256"].as_str().unwrap(),
                    "u_group_owner",
                )
                .unwrap();
        }
        let (_, mutate_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 20,
                "method": "tools/call",
                "params": {
                    "name": "miniapp_write_draft_file",
                    "arguments": {
                        "draft_id": "ai-demo",
                        "path": "app.js",
                        "content": "Teza.ui.toast('TAMPERED', 'warn');"
                    }
                }
            }),
        )
        .await;
        assert!(mutate_resp["result"].get("isError").is_none());

        let (_, conflict_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 21,
                "method": "tools/call",
                "params": {
                    "name": "miniapp_submit_to_group",
                    "arguments": { "draft_id": "ai-demo", "group_id": "g_team_01" }
                }
            }),
        )
        .await;
        assert_eq!(conflict_resp["result"]["isError"], true);
        // Verify approved `.teza-app` bytes on disk were NOT touched!
        assert_eq!(
            std::fs::read(&approved_pkg_path).unwrap(),
            approved_bytes_before
        );

        // 7. miniapp_list_installed + miniapp_fork_to_draft (built-in overtime & custom group app)
        let (_, inst_list_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 22,
                "method": "tools/call",
                "params": {
                    "name": "miniapp_list_installed",
                    "arguments": { "group_id": "g_team_01" }
                }
            }),
        )
        .await;
        assert!(inst_list_resp["result"].get("isError").is_none());
        let inst_list_json: Value = serde_json::from_str(
            inst_list_resp["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        let installed_arr = inst_list_json["installed"].as_array().unwrap();
        assert!(installed_arr
            .iter()
            .any(|a| a["app_id"] == "vn.teza.overtime-register" && a["is_builtin"] == true));
        assert!(installed_arr
            .iter()
            .any(|a| a["app_id"] == "vn.teza.ai-test-app" && a["is_builtin"] == false));
        let group_arr = inst_list_json["group_bindings"].as_array().unwrap();
        assert!(group_arr
            .iter()
            .any(|g| g["app_id"] == "vn.teza.ai-test-app" && g["status"] == "approved"));

        let (_, fork_ot_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 23,
                "method": "tools/call",
                "params": {
                    "name": "miniapp_fork_to_draft",
                    "arguments": { "source_app_id": "vn.teza.overtime-register" }
                }
            }),
        )
        .await;
        assert!(fork_ot_resp["result"].get("isError").is_none());
        let fork_ot_json: Value = serde_json::from_str(
            fork_ot_resp["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(fork_ot_json["draft_id"], "overtime-register-edit");
        assert_eq!(fork_ot_json["manifest_id"], "vn.custom.overtime-register");
        assert_eq!(fork_ot_json["manifest_id_rewritten"], true);
        assert_eq!(fork_ot_json["file_count"], 5);

        let (_, lint_fork_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 24,
                "method": "tools/call",
                "params": {
                    "name": "miniapp_validate_draft",
                    "arguments": { "draft_id": "overtime-register-edit" }
                }
            }),
        )
        .await;
        let lint_fork_json: Value = serde_json::from_str(
            lint_fork_resp["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(lint_fork_json["valid"], true);

        let (_, fork_grp_resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 25,
                "method": "tools/call",
                "params": {
                    "name": "miniapp_fork_to_draft",
                    "arguments": {
                        "source_app_id": "vn.teza.ai-test-app",
                        "group_id": "g_team_01"
                    }
                }
            }),
        )
        .await;
        assert!(fork_grp_resp["result"].get("isError").is_none());
        let fork_grp_json: Value = serde_json::from_str(
            fork_grp_resp["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(fork_grp_json["manifest_id"], "vn.teza.ai-test-app");
        assert_eq!(fork_grp_json["manifest_version"], "1.0.1");
        assert_eq!(fork_grp_json["manifest_id_rewritten"], false);

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn win_find_files_searches_recursively_and_allow_auto_file_write_works_at_s1() {
        let cfg = AiConfig {
            system_access_level: SystemAccessLevel::Supervised,
            allow_auto_file_write: true,
            ..AiConfig::default()
        };
        let (root, bridge, addr, _, _, events) = spawn_test_bridge("find-and-autowrite", cfg).await;
        let token = bridge.bearer_token_for_test().to_string();
        let ws = managed_ai_workspace_dir(&root);
        let sub = ws.join("reports").join("2026");
        std::fs::create_dir_all(&sub).unwrap();
        let old_report = sub.join("bao_cao_cu.xlsx");
        let new_report = sub.join("Báo_cáo_mới_nhất.xlsx");
        let note_txt = ws.join("notes.txt");
        std::fs::write(&old_report, b"old").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        std::fs::write(&new_report, b"newest-report-bytes").unwrap();
        std::fs::write(&note_txt, b"plain").unwrap();

        // 1. win_find_files filters recursively by Vietnamese accent-insensitive keyword + extension and sorts newest-first
        let (st, resp) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 30,
                "method": "tools/call",
                "params": {
                    "name": "win_find_files",
                    "arguments": {
                        "path": ws.to_string_lossy(),
                        "name_contains": "bao_cao",
                        "extensions": [".xlsx"],
                        "sort_by": "newest"
                    }
                }
            }),
        )
        .await;
        assert_eq!(st, 200);
        assert!(resp["result"].get("isError").is_none());
        let found: Value =
            serde_json::from_str(resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(found["total_matched"], 2);
        let files = found["files"].as_array().unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0]["name"], "Báo_cáo_mới_nhất.xlsx");
        assert_eq!(files[1]["name"], "bao_cao_cu.xlsx");

        // 2. With allow_auto_file_write=true at S1, win_write_file creates a new file without interactive approval
        let created_path = ws.join("auto_created").join("summary.md");
        let (st2, resp2) = post_mcp(
            addr,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 31,
                "method": "tools/call",
                "params": {
                    "name": "win_write_file",
                    "arguments": {
                        "path": created_path.to_string_lossy(),
                        "content": "# Auto Summary\nOK"
                    }
                }
            }),
        )
        .await;
        assert_eq!(st2, 200);
        assert!(resp2["result"].get("isError").is_none());
        assert_eq!(
            std::fs::read_to_string(&created_path).unwrap(),
            "# Auto Summary\nOK"
        );
        // Zero interactive approval events emitted
        assert!(!events
            .lock()
            .unwrap()
            .iter()
            .any(|(ev, _)| ev == "core://ai-tool-approval"));

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn path_jail_rejects_unc_and_win32_device_paths_before_fs_calls_but_allows_verbatim_disk() {
        let root = make_temp_dir("unc_device");
        let ws = managed_ai_workspace_dir(&root);
        std::fs::create_dir_all(&ws).expect("create ws");
        let ok_file = ws.join("legit.txt");
        std::fs::write(&ok_file, b"ok-content").expect("write legit file");

        let cfg = AiConfig {
            system_access_level: SystemAccessLevel::Full,
            ..AiConfig::default()
        };
        let allowed_roots = vec![ws.to_string_lossy().into_owned()];

        let dangerous = [
            r"\\127.0.0.1\c$\Windows\System32\drivers\etc\hosts",
            r"//127.0.0.1/c$/Windows/System32",
            r"\\evil.example\share\payload.txt",
            r"\\?\UNC\127.0.0.1\c$\Windows",
            r"\\.\C:\Windows\System32",
            r"\\.\COM1",
            r"\\.\pipe\teza_test",
            r"\\?\GLOBALROOT\Device\HarddiskVolume1\Windows",
            r"\\?\Volume{00000000-0000-0000-0000-000000000000}\Windows",
            r"\??\C:\Windows\System32",
        ];

        for bad in dangerous {
            assert!(
                validate_raw_path_chars(bad).is_err(),
                "validate_raw_path_chars must reject UNC/device path: {bad}"
            );
            assert!(
                resolve_path_safely(Path::new(bad)).is_err(),
                "resolve_path_safely must reject UNC/device path: {bad}"
            );
            assert!(
                validate_win_path(bad, SystemAccessLevel::Full, &cfg, &ws, &root, false).is_err(),
                "validate_win_path must reject UNC/device path: {bad}"
            );
            assert!(
                validate_attachment_source_path(bad, &cfg, &ws, &root).is_err(),
                "validate_attachment_source_path must reject UNC/device path: {bad}"
            );
            assert!(
                validate_local_api_attachment_path(bad, &allowed_roots, &root).is_err(),
                "validate_local_api_attachment_path must reject UNC/device path: {bad}"
            );
        }

        // Standard drive path and canonicalized `\\?\C:\...` verbatim disk path MUST keep working.
        let canon = std::fs::canonicalize(&ok_file).expect("canonicalize legit file");
        let canon_str = canon.to_string_lossy().into_owned();
        assert!(resolve_path_safely(&canon).is_ok(), "verbatim disk path failed: {canon_str}");
        assert!(
            validate_win_path(&canon_str, SystemAccessLevel::Full, &cfg, &ws, &root, true).is_ok(),
            "validate_win_path failed on canonicalized verbatim disk path: {canon_str}"
        );
        assert!(
            validate_attachment_source_path(&canon_str, &cfg, &ws, &root).is_ok(),
            "validate_attachment_source_path failed on canonicalized verbatim disk path: {canon_str}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_path_safely_rejects_dangling_symlinks_and_junctions_while_allowing_new_normal_files() {
        let root = make_temp_dir("dangling_symlink");
        let ws = managed_ai_workspace_dir(&root);
        std::fs::create_dir_all(&ws).expect("create ws");
        let cfg = AiConfig {
            system_access_level: SystemAccessLevel::Supervised,
            ..AiConfig::default()
        };

        // 1. Normal non-existent nested file inside existing allowed directory MUST succeed.
        let new_note = ws.join("subdir").join("new_note.md");
        let resolved_new = validate_win_path(
            &new_note.to_string_lossy(),
            SystemAccessLevel::Supervised,
            &cfg,
            &ws,
            &root,
            false,
        )
        .expect("creating a normal non-existent file inside ai_workspace must succeed");
        let ws_canon = resolve_path_safely(&ws).expect("canonicalize ws");
        assert!(path_starts_with_ci(&resolved_new, &ws_canon));

        // 2. Dangling NTFS directory junction (Windows, works without admin privileges) pointing
        //    at a non-existent forbidden path inside Teza's private data root MUST be rejected!
        #[cfg(target_os = "windows")]
        {
            let missing_forbidden_dir = root.join("nonexistent_private_dir");
            std::fs::create_dir_all(&missing_forbidden_dir).expect("create temp target dir");
            let junction_dir = ws.join("dangling_junction");
            let status = std::process::Command::new("cmd")
                .args([
                    "/C",
                    "mklink",
                    "/J",
                    &junction_dir.to_string_lossy(),
                    &missing_forbidden_dir.to_string_lossy(),
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .expect("run mklink /J");
            assert!(status.success(), "mklink /J should succeed on NTFS");
            // Remove the target directory so `junction_dir` becomes a real dangling NTFS junction.
            std::fs::remove_dir(&missing_forbidden_dir).expect("remove target to make junction dangling");

            let escape_leaf = junction_dir.join("pwn.txt");
            assert!(
                resolve_path_safely(&junction_dir).is_err(),
                "dangling junction itself must be rejected"
            );
            assert!(
                resolve_path_safely(&escape_leaf).is_err(),
                "write path through dangling junction must be rejected"
            );
            assert!(
                validate_win_path(
                    &escape_leaf.to_string_lossy(),
                    SystemAccessLevel::Full,
                    &cfg,
                    &ws,
                    &root,
                    false
                )
                .is_err(),
                "validate_win_path must block dangling junction escape even in S2"
            );
            let _ = std::fs::remove_dir(&junction_dir);

            // Also test a dangling file symlink when OS privileges allow creating symlinks.
            let missing_forbidden_file = root.join("dangling_target.db");
            let dangling_leaf = ws.join("dangling_leaf.txt");
            if std::os::windows::fs::symlink_file(&missing_forbidden_file, &dangling_leaf).is_ok()
            {
                assert!(
                    resolve_path_safely(&dangling_leaf).is_err(),
                    "dangling file symlink must be rejected"
                );
                let _ = std::fs::remove_file(&dangling_leaf);
            }
        }

        #[cfg(unix)]
        {
            let missing_forbidden_file = root.join("dangling_target.db");
            let dangling_leaf = ws.join("dangling_leaf.txt");
            std::os::unix::fs::symlink(&missing_forbidden_file, &dangling_leaf)
                .expect("create dangling unix symlink");
            assert!(
                resolve_path_safely(&dangling_leaf).is_err(),
                "dangling unix symlink must be rejected"
            );
            let _ = std::fs::remove_file(&dangling_leaf);
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn validate_attachment_source_path_enforces_system_access_level_and_allowed_roots() {
        let root = make_temp_dir("att_root_data");
        let ws = managed_ai_workspace_dir(&root);
        let ext = make_temp_dir("att_root_ext");
        let allowed_extra = ext.join("approved_reports");
        let outside_dir = ext.join("private_repo");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&allowed_extra).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let ws_file = ws.join("exported.pdf");
        let extra_file = allowed_extra.join("q4.xlsx");
        let env_secret = outside_dir.join(".env");
        let teza_private = root.join("history.db");
        std::fs::write(&ws_file, b"pdf-bytes").unwrap();
        std::fs::write(&extra_file, b"xlsx-bytes").unwrap();
        std::fs::write(&env_secret, b"API_SECRET=supersecret").unwrap();
        std::fs::write(&teza_private, b"sqlite-private").unwrap();

        // S0 Safe (default empty allowed_roots): allows ai_workspace, blocks outside `.env` & extra dir.
        let cfg_s0 = AiConfig {
            system_access_level: SystemAccessLevel::Safe,
            zeroclaw_allowed_roots: vec![],
            ..AiConfig::default()
        };
        assert!(validate_attachment_source_path(&ws_file.to_string_lossy(), &cfg_s0, &ws, &root).is_ok());
        assert!(validate_attachment_source_path(&env_secret.to_string_lossy(), &cfg_s0, &ws, &root).is_err());
        assert!(validate_attachment_source_path(&extra_file.to_string_lossy(), &cfg_s0, &ws, &root).is_err());

        // S1 Supervised with explicit allowed_roots: allows ai_workspace + allowed_extra, blocks outside `.env`.
        let cfg_s1 = AiConfig {
            system_access_level: SystemAccessLevel::Supervised,
            zeroclaw_allowed_roots: vec![allowed_extra.to_string_lossy().into_owned()],
            ..AiConfig::default()
        };
        assert!(validate_attachment_source_path(&ws_file.to_string_lossy(), &cfg_s1, &ws, &root).is_ok());
        assert!(validate_attachment_source_path(&extra_file.to_string_lossy(), &cfg_s1, &ws, &root).is_ok());
        assert!(validate_attachment_source_path(&env_secret.to_string_lossy(), &cfg_s1, &ws, &root).is_err());

        // S2 Full: allows non-forbidden external file, STILL blocks Teza private DB.
        let cfg_s2 = AiConfig {
            system_access_level: SystemAccessLevel::Full,
            ..AiConfig::default()
        };
        assert!(validate_attachment_source_path(&env_secret.to_string_lossy(), &cfg_s2, &ws, &root).is_ok());
        assert!(validate_attachment_source_path(&teza_private.to_string_lossy(), &cfg_s2, &ws, &root).is_err());

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&ext);
    }

    #[tokio::test]
    async fn mcp_per_session_url_isolates_approvals_grants_and_audit_from_global_active_session() {
        async fn post_mcp_path(
            addr: SocketAddr,
            path: &str,
            token: &str,
            extra_headers: &str,
            payload: &Value,
        ) -> (u16, Value) {
            let body = payload.to_string();
            let req = format!(
                "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {token}\r\n{extra_headers}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                addr.port(),
                body.len()
            );
            let (status, resp_body) = send_raw_http(addr, &req).await;
            let json_val = if resp_body.trim().is_empty() {
                Value::Null
            } else {
                serde_json::from_str(&resp_body).unwrap_or(Value::Null)
            };
            (status, json_val)
        }

        let cfg = AiConfig {
            system_access_level: SystemAccessLevel::Supervised,
            allow_auto_file_write: false,
            ..AiConfig::default()
        };
        let (root, bridge, addr, _, _, events) = spawn_test_bridge("session_iso", cfg.clone()).await;
        let token = bridge.bearer_token_for_test().to_string();
        let ws = managed_ai_workspace_dir(&root);

        // Verify `mcp_url_for_session` and `endpoint_config_for_session` encode per-session path.
        let url_a = bridge.mcp_url_for_session("sess-A");
        assert_eq!(url_a, format!("http://127.0.0.1:{}/mcp/sess-A", addr.port()));
        let url_space = bridge.mcp_url_for_session("sched ai/1");
        assert_eq!(
            url_space,
            format!("http://127.0.0.1:{}/mcp/sched%20ai%2F1", addr.port())
        );
        let ep_a = bridge
            .endpoint_config_for_session(&cfg, "sess-A")
            .await
            .expect("endpoint config");
        assert_eq!(ep_a.url, url_a);

        // Overwrite mutable global active_session_id to simulate a concurrent session racing!
        bridge.set_active_session_id("sess-GLOBAL-OTHER");

        // Invalid multi-segment path -> 404 Not Found.
        let (st_404, _) = post_mcp_path(
            addr,
            "/mcp/a/b",
            &token,
            "",
            &json!({"jsonrpc":"2.0","id":1,"method":"ping"}),
        )
        .await;
        assert_eq!(st_404, 404);

        // 1. Call win_write_file via `/mcp/sess-A`: approval dialog MUST bind to `sess-A` (NOT `sess-GLOBAL-OTHER`).
        let file_a1 = ws.join("a1.txt").to_string_lossy().into_owned();
        let tok_a1 = token.clone();
        let path_a1 = file_a1.clone();
        let task_a1 = tokio::spawn(async move {
            post_mcp_path(
                addr,
                "/mcp/sess-A",
                &tok_a1,
                "",
                &json!({
                    "jsonrpc": "2.0",
                    "id": 10,
                    "method": "tools/call",
                    "params": {
                        "name": "win_write_file",
                        "arguments": { "path": path_a1, "content": "from-A1" }
                    }
                }),
            )
            .await
        });

        let (apr_a_id, apr_a_sid) = loop {
            let found = events.lock().unwrap().iter().find_map(|(ev, p)| {
                (ev == "core://ai-tool-approval").then(|| {
                    (
                        p["approval_id"].as_str().map(str::to_string),
                        p["session_id"].as_str().map(str::to_string),
                    )
                })
            });
            if let Some((Some(id), Some(sid))) = found {
                break (id, sid);
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        };
        assert_eq!(apr_a_sid, "sess-A");
        assert!(bridge.resolve_approval(&apr_a_id, "allow_session").await);
        let (st_a1, resp_a1) = task_a1.await.unwrap();
        assert_eq!(st_a1, 200);
        assert!(resp_a1["result"].get("isError").is_none());

        // 2. Second call via `/mcp/sess-A` reuses `sess-A`'s grant automatically (even though global is `sess-GLOBAL-OTHER`).
        events.lock().unwrap().clear();
        let file_a2 = ws.join("a2.txt").to_string_lossy().into_owned();
        let (st_a2, resp_a2) = post_mcp_path(
            addr,
            "/mcp/sess-A",
            &token,
            "",
            &json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "win_write_file",
                    "arguments": { "path": file_a2, "content": "from-A2" }
                }
            }),
        )
        .await;
        assert_eq!(st_a2, 200);
        assert!(resp_a2["result"].get("isError").is_none());
        assert!(
            !events
                .lock()
                .unwrap()
                .iter()
                .any(|(ev, _)| ev == "core://ai-tool-approval"),
            "sess-A grant should reuse without prompting"
        );

        // 3. Call via `/mcp/sess-B` MUST NOT inherit `sess-A`'s `allow_session` grant and MUST prompt under `sess-B`!
        let file_b = ws.join("b1.txt").to_string_lossy().into_owned();
        let tok_b = token.clone();
        let path_b = file_b.clone();
        let task_b = tokio::spawn(async move {
            post_mcp_path(
                addr,
                "/mcp/sess-B",
                &tok_b,
                "",
                &json!({
                    "jsonrpc": "2.0",
                    "id": 12,
                    "method": "tools/call",
                    "params": {
                        "name": "win_write_file",
                        "arguments": { "path": path_b, "content": "from-B" }
                    }
                }),
            )
            .await
        });

        let (apr_b_id, apr_b_sid) = loop {
            let found = events.lock().unwrap().iter().find_map(|(ev, p)| {
                (ev == "core://ai-tool-approval").then(|| {
                    (
                        p["approval_id"].as_str().map(str::to_string),
                        p["session_id"].as_str().map(str::to_string),
                    )
                })
            });
            if let Some((Some(id), Some(sid))) = found {
                break (id, sid);
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        };
        assert_eq!(apr_b_sid, "sess-B");
        assert!(bridge.resolve_approval(&apr_b_id, "deny").await);
        let (st_b, resp_b) = task_b.await.unwrap();
        assert_eq!(st_b, 200);
        assert_eq!(resp_b["result"]["isError"], true);

        // 4. `X-Teza-Session-Id` header on `/mcp` also overrides mutable global `active_session_id`.
        events.lock().unwrap().clear();
        let (st_hdr, resp_hdr) = post_mcp_path(
            addr,
            "/mcp",
            &token,
            "X-Teza-Session-Id: sess-A\r\n",
            &json!({
                "jsonrpc": "2.0",
                "id": 13,
                "method": "tools/call",
                "params": {
                    "name": "win_write_file",
                    "arguments": { "path": ws.join("a3.txt").to_string_lossy(), "content": "from-A-hdr" }
                }
            }),
        )
        .await;
        assert_eq!(st_hdr, 200);
        assert!(resp_hdr["result"].get("isError").is_none());

        // Verify audit logs recorded exact per-request session IDs (never polluted by `sess-GLOBAL-OTHER`).
        let logs = bridge.list_audit_logs(Some(20));
        assert!(logs.iter().any(|l| l.session_id == "sess-A" && l.ok));
        assert!(logs.iter().any(|l| l.session_id == "sess-B" && !l.ok));
        assert!(!logs.iter().any(|l| l.session_id == "sess-GLOBAL-OTHER"));

        bridge.stop().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn ps_tracker_pre_spawn_estop_subscription_and_tree_kill_guard_close_race() {
        let tracker = ActivePsTracker::new();
        // Subscribing BEFORE spawn captures generation even if E-Stop fires before PID registration.
        let estop_rx = tracker.subscribe_estop();
        let gen_before = *estop_rx.borrow();

        let killed = tracker.kill_all_processes().await;
        assert_eq!(killed, 0);
        assert_ne!(
            *estop_rx.borrow(),
            gen_before,
            "E-Stop fired between subscribe_estop() and register() must be observed immediately"
        );

        // ProcessTreeKillGuard with pid == 0 is never armed; non-zero guard can be disarmed cleanly.
        let zero_guard = ProcessTreeKillGuard::new(0);
        assert!(!zero_guard.armed.load(Ordering::Acquire));
        let armed_guard = ProcessTreeKillGuard::new(u32::MAX);
        assert!(armed_guard.armed.load(Ordering::Acquire));
        armed_guard.disarm();
        assert!(!armed_guard.armed.load(Ordering::Acquire));
        drop(armed_guard);
    }
}
