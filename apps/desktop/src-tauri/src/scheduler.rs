//! Background scheduled-message delivery worker (Item #2).
//!
//! Sleeps efficiently until the earliest pending schedule timestamp (capped at 60s)
//! or until woken immediately via [`SchedulerHandle::notify_changed`]. Claims due
//! schedules atomically from SQLite so duplicate sends cannot occur, handles misfire
//! policies (`skip`, `ask`, `send_on_resume`), paces batch sends, and applies bounded
//! retry backoff on transient errors.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{Mutex, Notify, RwLock};
use tokio::task::JoinHandle;

use zalo_core::ai::{
    ai_chat_stream_session_with_backends, check_ai_relay_policy, AiBackend, AiCancelToken,
    AiOperation, AiStreamEvent,
};
use zalo_core::antigravity_acp::{AcpPermissionCallback, AcpPermissionPrompt};
use zalo_core::chat::messaging;
use zalo_core::chat::parser::format_thread_preview;
use zalo_core::chat::ThreadKind;
use zalo_core::media_vault::MediaVault;
use zalo_core::session::{Session, SessionError};
use zalo_core::store::{MessageStore, ScheduledMessageDto};

/// Directory under `<data_dir>` holding optional frozen snapshots of scheduled attachments.
const SCHEDULED_SNAPSHOTS_DIR: &str = "scheduled_snapshots";
/// Maximum wall-clock runtime for a single scheduled AI prompt job (5 minutes).
const SCHEDULED_AI_JOB_TIMEOUT_SECS: u64 = 300;
/// Maximum characters stored in `scheduled_messages.last_result`.
const MAX_AI_JOB_RESULT_CHARS: usize = 1_500;
static SNAPSHOT_SEQ: AtomicU64 = AtomicU64::new(1);

/// Upper bound on idle sleep between schedule checks when no sooner item exists.
pub const MAX_SCHEDULER_SLEEP_SECS: u64 = 60;
/// Maximum number of due schedules claimed in a single worker tick.
pub const SCHEDULE_BATCH_SIZE: usize = 10;
/// Minimum pacing interval between consecutive outgoing scheduled sends in a batch.
pub const SCHEDULE_PACING_MS: u64 = 1_500;
/// Maximum retry attempts before marking a schedule permanently `failed`.
pub const MAX_SCHEDULE_RETRIES: u32 = 2;
/// Fallback grace window (seconds) if an item carries a non-positive value.
pub const DEFAULT_MISFIRE_GRACE_SECS: i64 = 600;
/// Guard delay used if the store returns an error or an unexpected empty claim.
const ERROR_BACKOFF_SECS: u64 = 2;

/// Cloneable handle stored in `AppState` so IPC commands and Local API endpoints
/// can wake the background scheduler immediately on any schedule mutation.
#[derive(Debug, Clone)]
pub struct SchedulerHandle {
    notify: Arc<Notify>,
}

impl Default for SchedulerHandle {
    fn default() -> Self {
        Self::new()
    }
}

impl SchedulerHandle {
    pub fn new() -> Self {
        Self {
            notify: Arc::new(Notify::new()),
        }
    }

    #[allow(dead_code)]
    pub fn from_notify(notify: Arc<Notify>) -> Self {
        Self { notify }
    }

    pub fn notify_arc(&self) -> Arc<Notify> {
        self.notify.clone()
    }

    /// Wake the background scheduler task immediately so newly created, updated,
    /// rescheduled, or cancelled entries take effect without waiting for the 60s cap.
    pub fn notify_changed(&self) {
        self.notify.notify_one();
    }
}

/// Decision produced by [`classify_misfire`] for a claimed scheduled message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MisfireDecision {
    /// Within grace window, or policy is `send_on_resume` — send immediately.
    Proceed,
    /// Past grace window with policy `skip` — mark missed (and advance if recurring).
    Skip { advance_recurring: bool },
    /// Past grace window with policy `ask` — mark missed so user can 1-click "Gửi ngay".
    Ask,
}

/// Returns `true` for recurring schedule cadences (`daily`, `weekdays`, `weekly`, `monthly`).
pub fn is_recurring(recurrence: &str) -> bool {
    matches!(
        recurrence.trim().to_ascii_lowercase().as_str(),
        "daily" | "weekdays" | "weekly" | "monthly"
    )
}

fn sanitize_snapshot_filename(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("attachment.bin");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "attachment.bin".to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

/// Create a managed disk-to-disk snapshot copy of `src_path` under
/// `<teza_data_root>/scheduled_snapshots/`, returning `(snapshot_path, original_display_name)`.
pub async fn create_attachment_snapshot(
    teza_data_root: &Path,
    src_path: &Path,
) -> Result<(PathBuf, String), String> {
    let meta = tokio::fs::metadata(src_path)
        .await
        .map_err(|e| format!("Không đọc được tệp nguồn để lưu bản sao cố định: {e}"))?;
    if !meta.is_file() {
        return Err("Đường dẫn tệp đính kèm không phải tệp hợp lệ".into());
    }
    if meta.len() == 0 {
        return Err("Tệp đính kèm rỗng (0 byte)".into());
    }
    let orig_name = src_path
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("attachment.bin")
        .to_string();
    let snap_dir = teza_data_root.join(SCHEDULED_SNAPSHOTS_DIR);
    zalo_core::data_dir::ensure_private_dir(&snap_dir)
        .map_err(|e| format!("Không tạo được thư mục bản sao lịch hẹn: {e}"))?;

    let seq = SNAPSHOT_SEQ.fetch_add(1, Ordering::Relaxed);
    let safe_orig = sanitize_snapshot_filename(&orig_name);
    let dst_name = format!(
        "snap-{}-{}-{seq}__{safe_orig}",
        now_epoch_ms(),
        std::process::id()
    );
    let dst_path = snap_dir.join(dst_name);
    tokio::fs::copy(src_path, &dst_path)
        .await
        .map_err(|e| format!("Không sao chép được tệp bản sao cố định: {e}"))?;
    Ok((dst_path, orig_name))
}

/// Remove a snapshot file ONLY if it physically resides inside `<teza_data_root>/scheduled_snapshots/`.
/// Never deletes user source files outside the managed snapshot directory.
pub async fn remove_attachment_snapshot_if_managed(teza_data_root: &Path, path_str: &str) {
    let trimmed = path_str.trim();
    if trimmed.is_empty() {
        return;
    }
    let snap_dir = teza_data_root.join(SCHEDULED_SNAPSHOTS_DIR);
    let Ok(snap_root) = std::fs::canonicalize(&snap_dir) else {
        return;
    };
    let Ok(target) = std::fs::canonicalize(Path::new(trimmed)) else {
        return;
    };
    if target.starts_with(&snap_root) && target != snap_root {
        let _ = tokio::fs::remove_file(target).await;
    }
}

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

pub(crate) fn build_scheduled_ai_prompt(item: &ScheduledMessageDto) -> String {
    let mut lines = vec![format!(
        "[Tác vụ AI tự động theo lịch — ID: {}]",
        item.id
    )];
    if !item.thread_id.trim().is_empty() {
        lines.push(format!(
            "Hội thoại mục tiêu: \"{}\" (thread_id: {}, loại: {})",
            item.thread_title, item.thread_id, item.thread_kind
        ));
    }
    if !item.attachment_path.trim().is_empty() {
        let name_hint = if !item.attachment_source_name.trim().is_empty() {
            format!(" (tên tệp gốc: {})", item.attachment_source_name.trim())
        } else {
            String::new()
        };
        lines.push(format!(
            "Tệp đính kèm tham chiếu: \"{}\"{name_hint}",
            item.attachment_path.trim()
        ));
    }
    lines.push(String::new());
    lines.push("Yêu cầu của người dùng:".to_string());
    lines.push(item.text.trim().to_string());
    lines.join("\n")
}

/// Resolve the effective grace window in seconds: honors explicit `0` (strict 0s grace)
/// and positive values, only falling back to [`DEFAULT_MISFIRE_GRACE_SECS`] if negative.
pub fn effective_misfire_grace_secs(raw_grace_secs: i64) -> i64 {
    if raw_grace_secs < 0 {
        DEFAULT_MISFIRE_GRACE_SECS
    } else {
        raw_grace_secs
    }
}

/// Evaluate misfire decision for a claimed [`ScheduledMessageDto`].
/// Always returns [`MisfireDecision::Proceed`] when `item.bypass_misfire == true` ("Gửi ngay"),
/// honors explicit `misfire_grace_secs == 0`, and measures lateness against canonical `item.send_at_ts`.
pub fn evaluate_misfire_decision(item: &ScheduledMessageDto, now_ms: i64) -> MisfireDecision {
    if item.bypass_misfire {
        return MisfireDecision::Proceed;
    }
    let grace_secs = effective_misfire_grace_secs(item.misfire_grace_secs);
    classify_misfire(
        item.send_at_ts,
        now_ms,
        &item.misfire_policy,
        grace_secs,
        &item.recurrence,
    )
}

/// Classify whether a due scheduled item should send now, be skipped, or ask the user.
pub fn classify_misfire(
    send_at_ts: i64,
    now_ms: i64,
    misfire_policy: &str,
    misfire_grace_secs: i64,
    recurrence: &str,
) -> MisfireDecision {
    let grace_ms = misfire_grace_secs.max(0).saturating_mul(1_000);
    let lateness_ms = now_ms.saturating_sub(send_at_ts);
    if lateness_ms <= grace_ms {
        return MisfireDecision::Proceed;
    }

    match misfire_policy.trim().to_ascii_lowercase().as_str() {
        "skip" => MisfireDecision::Skip {
            advance_recurring: is_recurring(recurrence),
        },
        "ask" => MisfireDecision::Ask,
        "send_on_resume" => MisfireDecision::Proceed,
        _ => MisfireDecision::Proceed,
    }
}

/// Retry backoff delay in milliseconds for a given 0-based `retry_count`:
/// - attempt 0 failure -> retry after 30 seconds
/// - attempt 1 failure -> retry after 120 seconds
/// - attempt 2+ failure -> `None` (mark permanently `failed`)
pub fn compute_retry_backoff_ms(retry_count: u32) -> Option<i64> {
    if retry_count >= MAX_SCHEDULE_RETRIES {
        return None;
    }
    match retry_count {
        0 => Some(30_000),
        1 => Some(120_000),
        _ => None,
    }
}

/// Compute the absolute epoch-ms timestamp for the next retry, or `None` when retries
/// are exhausted.
pub fn next_retry_ts(retry_count: u32, now_ms: i64) -> Option<i64> {
    compute_retry_backoff_ms(retry_count).map(|delay| now_ms.saturating_add(delay))
}

/// Compute how long the scheduler loop should sleep before checking again:
/// `min(next_ts - now_ms, 60s)` when a future schedule exists, `0` if already due,
/// or `60s` when no pending schedules exist.
pub fn compute_sleep_duration(next_pending_ts: Option<i64>, now_ms: i64) -> Duration {
    let max_sleep = Duration::from_secs(MAX_SCHEDULER_SLEEP_SECS);
    match next_pending_ts {
        None => max_sleep,
        Some(ts) if ts <= now_ms => Duration::ZERO,
        Some(ts) => Duration::from_millis((ts - now_ms) as u64).min(max_sleep),
    }
}

/// Compute anti-spam pacing delay before sending the `sent_index`-th message in a batch.
/// The first message (`sent_index == 0`) sends without extra delay; subsequent messages
/// wait `pacing_ms`.
pub fn compute_batch_pacing_delay(sent_index: usize, pacing_ms: u64) -> Duration {
    if sent_index == 0 || pacing_ms == 0 {
        Duration::ZERO
    } else {
        Duration::from_millis(pacing_ms)
    }
}

/// Parse persisted thread-kind strings (`"direct"`, `"group"`, `"cloud"`) into [`ThreadKind`].
pub fn parse_thread_kind(raw: &str) -> ThreadKind {
    match raw.trim().to_ascii_lowercase().as_str() {
        "group" => ThreadKind::Group,
        "cloud" => ThreadKind::Cloud,
        _ => ThreadKind::Direct,
    }
}

/// Returns `true` if `err` (or any error in its cause chain) is [`SessionError::Expired`].
pub fn is_expired_err(err: &anyhow::Error) -> bool {
    err.chain().any(|cause| {
        matches!(
            cause.downcast_ref::<SessionError>(),
            Some(SessionError::Expired { .. })
        )
    })
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn emit_schedule_updated(app: &AppHandle, updated: Option<&ScheduledMessageDto>) {
    if let Some(dto) = updated {
        let _ = app.emit("core://schedule-updated", dto);
    } else {
        let _ = app.emit("core://schedule-updated", serde_json::Value::Null);
    }
}

#[derive(Debug, PartialEq, Eq)]
enum ScheduleStepOutcome {
    NoNetworkAttempt,
    Attempted,
    Unauthenticated,
    AccountSwitched,
    SessionExpired { expected_uid: String, reason: String },
}

pub(crate) fn is_same_claimed_account(
    is_authenticated: bool,
    current_uid: &str,
    current_epoch: Option<u64>,
    claimed_uid: &str,
    claimed_epoch: Option<u64>,
) -> bool {
    if !is_authenticated || claimed_uid.trim().is_empty() || current_uid != claimed_uid {
        return false;
    }
    match claimed_epoch {
        Some(exp) => current_epoch == Some(exp),
        None => true,
    }
}

fn is_claimed_epoch_active(app: &AppHandle, claimed_epoch: Option<u64>) -> bool {
    match claimed_epoch {
        Some(exp) => {
            app.try_state::<crate::AppState>()
                .map(|st| st.account.current_epoch())
                == Some(exp)
        }
        None => true,
    }
}

async fn check_claimed_account_still_active(
    app: &AppHandle,
    sess_arc: &Arc<Mutex<Session>>,
    claimed_uid: &str,
    claimed_epoch: Option<u64>,
) -> bool {
    if !is_claimed_epoch_active(app, claimed_epoch) {
        return false;
    }
    let sess = sess_arc.lock().await;
    let current_epoch = app
        .try_state::<crate::AppState>()
        .map(|st| st.account.current_epoch());
    is_same_claimed_account(
        sess.is_authenticated(),
        &sess.profile.uid,
        current_epoch,
        claimed_uid,
        claimed_epoch,
    )
}

/// Spawn the background scheduled-message worker task.
///
/// On startup it recovers any crash-interrupted `'sending'` rows (when authenticated), then
/// loops using event-driven waits (`tokio::select!` on `sleep` vs `notify.notified()`) with
/// zero busy-waiting. When unauthenticated, it parks cleanly on `notify.notified()` without
/// claiming due schedules or burning retries.
pub fn spawn_scheduler(
    app: AppHandle,
    sess_arc: Arc<Mutex<Session>>,
    store_arc: Arc<Mutex<MessageStore>>,
    media_vault_arc: Arc<RwLock<Arc<MediaVault>>>,
    gdrive_arc: Arc<crate::GDriveRuntime>,
    notify: Arc<Notify>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        {
            let boot_epoch = app
                .try_state::<crate::AppState>()
                .map(|st| st.account.current_epoch());
            let is_authed = sess_arc.lock().await.is_authenticated();
            if is_authed && is_claimed_epoch_active(&app, boot_epoch) {
                let now = now_epoch_ms();
                let store = store_arc.lock().await;
                if is_claimed_epoch_active(&app, boot_epoch) {
                    let _ = store.recover_stuck_sending_schedules(now);
                }
            }
        }

        loop {
            // Register waiter before checking auth/SQLite so a `notify_changed()` racing with
            // the query (e.g. right after QR login) still wakes the loop immediately.
            let notified = notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();

            // #3: Never claim due schedules or burn retries while unauthenticated (QR login
            // calls `notify_changed()`, waking this task cleanly so `misfire_policy` evaluates
            // against canonical `send_at_ts`).
            let is_authed = {
                let sess = sess_arc.lock().await;
                sess.is_authenticated()
            };
            if !is_authed {
                notified.await;
                continue;
            }

            let now = now_epoch_ms();
            let next_ts_res = {
                let store = store_arc.lock().await;
                store.next_pending_schedule_ts()
            };

            let next_ts = match next_ts_res {
                Ok(ts) => ts,
                Err(err) => {
                    eprintln!("[teza][scheduler] failed to query next schedule: {err}");
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_secs(ERROR_BACKOFF_SECS)) => {}
                        _ = &mut notified => {}
                    }
                    continue;
                }
            };

            let sleep_dur = compute_sleep_duration(next_ts, now);
            if !sleep_dur.is_zero() {
                tokio::select! {
                    _ = tokio::time::sleep(sleep_dur) => {}
                    _ = &mut notified => {}
                }
                continue;
            }

            // Re-verify authentication and capture `(claimed_uid, claimed_epoch)` right before
            // atomically claiming due rows so an account switch can never hijack a claimed batch.
            let claimed_epoch = app
                .try_state::<crate::AppState>()
                .map(|st| st.account.current_epoch());
            let claimed_uid = {
                let sess = sess_arc.lock().await;
                if !sess.is_authenticated() || sess.profile.uid.trim().is_empty() {
                    continue;
                }
                sess.profile.uid.clone()
            };
            if !is_claimed_epoch_active(&app, claimed_epoch) {
                continue;
            }

            let claim_now = now_epoch_ms();
            let due_items = {
                let store = store_arc.lock().await;
                if !is_claimed_epoch_active(&app, claimed_epoch) {
                    continue;
                }
                match store.claim_due_scheduled_messages(claim_now, SCHEDULE_BATCH_SIZE) {
                    Ok(items) => items,
                    Err(err) => {
                        eprintln!("[teza][scheduler] failed to claim due schedules: {err}");
                        Vec::new()
                    }
                }
            };

            if due_items.is_empty() {
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(ERROR_BACKOFF_SECS)) => {}
                    _ = &mut notified => {}
                }
                continue;
            }

            let mut sent_in_batch: usize = 0;
            let mut iter = due_items.into_iter();
            while let Some(item) = iter.next() {
                match process_claimed_schedule(
                    &app,
                    &sess_arc,
                    &store_arc,
                    &media_vault_arc,
                    &gdrive_arc,
                    &claimed_uid,
                    claimed_epoch,
                    item,
                    sent_in_batch,
                )
                .await
                {
                    ScheduleStepOutcome::Attempted => {
                        sent_in_batch = sent_in_batch.saturating_add(1);
                    }
                    ScheduleStepOutcome::NoNetworkAttempt => {}
                    ScheduleStepOutcome::AccountSwitched => {
                        // Account changed or logged out mid-batch — break immediately without
                        // reverting remaining claimed rows against the newly bound account's store.
                        break;
                    }
                    ScheduleStepOutcome::Unauthenticated => {
                        // Revert any remaining claimed rows in this batch only if still on the
                        // claimed account epoch (never touch a swapped account's store).
                        if is_claimed_epoch_active(&app, claimed_epoch) {
                            let remaining: Vec<ScheduledMessageDto> = iter.collect();
                            if !remaining.is_empty() {
                                let store = store_arc.lock().await;
                                if is_claimed_epoch_active(&app, claimed_epoch) {
                                    for rem in remaining {
                                        let _ = store.revert_scheduled_message_to_pending(&rem.id);
                                    }
                                }
                            }
                        }
                        break;
                    }
                    ScheduleStepOutcome::SessionExpired {
                        expected_uid,
                        reason,
                    } => {
                        // Still same account & epoch? Revert any remaining claimed rows BEFORE
                        // `clear_expired_session_for_app` swaps `store_arc` to anonymous history.db.
                        let same_account = check_claimed_account_still_active(
                            &app,
                            &sess_arc,
                            &expected_uid,
                            claimed_epoch,
                        )
                        .await;
                        if same_account {
                            let remaining: Vec<ScheduledMessageDto> = iter.collect();
                            if !remaining.is_empty() {
                                let reverted: Vec<Option<ScheduledMessageDto>> = {
                                    let store = store_arc.lock().await;
                                    if !is_claimed_epoch_active(&app, claimed_epoch) {
                                        Vec::new()
                                    } else {
                                        remaining
                                            .into_iter()
                                            .map(|rem| {
                                                store
                                                    .revert_scheduled_message_to_pending(&rem.id)
                                                    .ok()
                                                    .flatten()
                                            })
                                            .collect()
                                    }
                                };
                                if is_claimed_epoch_active(&app, claimed_epoch) {
                                    for updated in reverted {
                                        if updated.is_some() {
                                            emit_schedule_updated(&app, updated.as_ref());
                                        }
                                    }
                                }
                            }
                            if check_claimed_account_still_active(
                                &app,
                                &sess_arc,
                                &expected_uid,
                                claimed_epoch,
                            )
                            .await
                            {
                                crate::clear_expired_session_for_app(&app, reason, true).await;
                            }
                        }
                        break;
                    }
                }
            }
        }
    })
}

/// Process a single atomically-claimed scheduled item.
#[allow(clippy::too_many_arguments)]
async fn process_claimed_schedule(
    app: &AppHandle,
    sess_arc: &Arc<Mutex<Session>>,
    store_arc: &Arc<Mutex<MessageStore>>,
    media_vault_arc: &Arc<RwLock<Arc<MediaVault>>>,
    gdrive_arc: &Arc<crate::GDriveRuntime>,
    claimed_uid: &str,
    claimed_epoch: Option<u64>,
    item: ScheduledMessageDto,
    sent_in_batch: usize,
) -> ScheduleStepOutcome {
    let now = now_epoch_ms();
    match evaluate_misfire_decision(&item, now) {
        MisfireDecision::Ask => {
            if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await
            {
                return ScheduleStepOutcome::AccountSwitched;
            }
            let updated = {
                let store = store_arc.lock().await;
                if !is_claimed_epoch_active(app, claimed_epoch) {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                store
                    .mark_scheduled_message_missed(
                        &item.id,
                        "Đã quá giờ hẹn gửi — nhấn \"Gửi ngay\" để gửi bù",
                        now,
                    )
                    .ok()
                    .flatten()
            };
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            emit_schedule_updated(app, updated.as_ref());
            return ScheduleStepOutcome::NoNetworkAttempt;
        }
        MisfireDecision::Skip { .. } => {
            // `mark_scheduled_message_missed` atomically rolls `skip` + recurring
            // schedules forward to the next occurrence (status = "pending"), and marks
            // one-off schedules as "missed".
            if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await
            {
                return ScheduleStepOutcome::AccountSwitched;
            }
            let updated = {
                let store = store_arc.lock().await;
                if !is_claimed_epoch_active(app, claimed_epoch) {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                store
                    .mark_scheduled_message_missed(
                        &item.id,
                        "Đã bỏ qua vì quá thời gian trễ cho phép",
                        now,
                    )
                    .ok()
                    .flatten()
            };
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            emit_schedule_updated(app, updated.as_ref());
            return ScheduleStepOutcome::NoNetworkAttempt;
        }
        MisfireDecision::Proceed => {}
    }

    // Pace consecutive sends within a batch to respect anti-spam limits.
    let pacing = compute_batch_pacing_delay(sent_in_batch, SCHEDULE_PACING_MS);
    if !pacing.is_zero() {
        tokio::time::sleep(pacing).await;
    }

    if !is_claimed_epoch_active(app, claimed_epoch) {
        return ScheduleStepOutcome::AccountSwitched;
    }

    let sess_snapshot = {
        let sess = sess_arc.lock().await;
        sess.clone_shallow()
    };

    if !is_claimed_epoch_active(app, claimed_epoch) {
        return ScheduleStepOutcome::AccountSwitched;
    }

    if !sess_snapshot.is_authenticated() {
        let updated = {
            let store = store_arc.lock().await;
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            store
                .revert_scheduled_message_to_pending(&item.id)
                .ok()
                .flatten()
        };
        if updated.is_some() && is_claimed_epoch_active(app, claimed_epoch) {
            emit_schedule_updated(app, updated.as_ref());
        }
        return ScheduleStepOutcome::Unauthenticated;
    }

    if sess_snapshot.profile.uid != claimed_uid {
        eprintln!(
            "[teza][scheduler] account switched before sending schedule {}; aborting batch",
            item.id
        );
        return ScheduleStepOutcome::AccountSwitched;
    }

    if item.task_kind.eq_ignore_ascii_case("ai_prompt") {
        return process_scheduled_ai_job(
            app,
            sess_arc,
            store_arc,
            media_vault_arc,
            gdrive_arc,
            &sess_snapshot,
            claimed_uid,
            claimed_epoch,
            item,
        )
        .await;
    }

    let kind = if item.thread_kind.trim().is_empty() {
        let store = store_arc.lock().await;
        if !is_claimed_epoch_active(app, claimed_epoch) {
            return ScheduleStepOutcome::AccountSwitched;
        }
        store
            .get_thread_kind(&item.thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct)
    } else {
        parse_thread_kind(&item.thread_kind)
    };

    let att_trimmed = item.attachment_path.trim();
    let text_trimmed = item.text.trim();
    let display_att_name = item.attachment_source_name.trim();

    let send_result = if !att_trimmed.is_empty() {
        let att_path = Path::new(att_trimmed);
        match tokio::fs::metadata(att_path).await {
            Ok(meta) if meta.is_file() => {
                if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch)
                    .await
                {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                if !display_att_name.is_empty() {
                    messaging::send_attachment_file_named(
                        &sess_snapshot,
                        &item.thread_id,
                        kind,
                        att_path,
                        display_att_name,
                        text_trimmed,
                        None,
                    )
                    .await
                } else {
                    messaging::send_attachment_file(
                        &sess_snapshot,
                        &item.thread_id,
                        kind,
                        att_path,
                        text_trimmed,
                    )
                    .await
                }
            }
            _ => {
                if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch)
                    .await
                {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                // Missing local attachment will not recover on automatic retry.
                let updated = {
                    let store = store_arc.lock().await;
                    if !is_claimed_epoch_active(app, claimed_epoch) {
                        return ScheduleStepOutcome::AccountSwitched;
                    }
                    store
                        .fail_or_retry_scheduled_message(
                            &item.id,
                            "Tệp đính kèm không còn tồn tại trên máy",
                            None,
                            now_epoch_ms(),
                        )
                        .ok()
                        .flatten()
                };
                if !is_claimed_epoch_active(app, claimed_epoch) {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                emit_schedule_updated(app, updated.as_ref());
                return ScheduleStepOutcome::NoNetworkAttempt;
            }
        }
    } else {
        if text_trimmed.is_empty() {
            if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await
            {
                return ScheduleStepOutcome::AccountSwitched;
            }
            let updated = {
                let store = store_arc.lock().await;
                if !is_claimed_epoch_active(app, claimed_epoch) {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                store
                    .fail_or_retry_scheduled_message(
                        &item.id,
                        "Nội dung tin nhắn hẹn giờ trống",
                        None,
                        now_epoch_ms(),
                    )
                    .ok()
                    .flatten()
            };
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            emit_schedule_updated(app, updated.as_ref());
            return ScheduleStepOutcome::NoNetworkAttempt;
        }
        if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await {
            return ScheduleStepOutcome::AccountSwitched;
        }
        messaging::send_text(&sess_snapshot, &item.thread_id, kind, text_trimmed).await
    };

    // #6: Re-check that the active account UID and epoch have not changed mid-send before mutating
    // `store_arc`, ingesting into `media_vault`, emitting UI events, or clearing session.
    if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await {
        eprintln!(
            "[teza][scheduler] account switched mid-send for schedule {}; aborting DB/UI updates",
            item.id
        );
        return ScheduleStepOutcome::AccountSwitched;
    }

    let finish_now = now_epoch_ms();
    match send_result {
        Ok(msg) => {
            let fallback_title = Some(item.thread_title.trim()).filter(|s| !s.is_empty());
            let updated_sched = {
                let mut store = store_arc.lock().await;
                if !is_claimed_epoch_active(app, claimed_epoch) {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                let _ = store.upsert_message(&msg);
                let preview = format_thread_preview(&msg.text, true, "", false);
                let _ = store.update_thread_preview_with_fallback_kind_and_meta(
                    &msg.thread_id,
                    &preview,
                    msg.ts,
                    false,
                    true,
                    Some(kind),
                    fallback_title,
                    None,
                );
                store
                    .complete_scheduled_message(&item.id, finish_now)
                    .ok()
                    .flatten()
            };
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            let _ = app.emit("core://message-new", &msg);
            let _ = app.emit("core://threads-updated", ());
            emit_schedule_updated(app, updated_sched.as_ref());

            // Non-image Zalo `asyncfile/msg` does not carry `desc`; dispatch companion caption text
            // separately and persist/emit it so SQLite, GDrive, and the UI stay consistent.
            if !att_trimmed.is_empty() && msg.msg_type == "chat.file" && !text_trimmed.is_empty() {
                if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch)
                    .await
                {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                if let Ok(caption_msg) =
                    messaging::send_text(&sess_snapshot, &item.thread_id, kind, text_trimmed).await
                {
                    if !check_claimed_account_still_active(
                        app,
                        sess_arc,
                        claimed_uid,
                        claimed_epoch,
                    )
                    .await
                    {
                        return ScheduleStepOutcome::AccountSwitched;
                    }
                    {
                        let mut store = store_arc.lock().await;
                        if !is_claimed_epoch_active(app, claimed_epoch) {
                            return ScheduleStepOutcome::AccountSwitched;
                        }
                        let _ = store.upsert_message(&caption_msg);
                        let cap_preview =
                            format_thread_preview(&caption_msg.text, true, "", false);
                        let _ = store.update_thread_preview_with_fallback_kind_and_meta(
                            &caption_msg.thread_id,
                            &cap_preview,
                            caption_msg.ts,
                            false,
                            true,
                            Some(kind),
                            fallback_title,
                            None,
                        );
                    }
                    if !is_claimed_epoch_active(app, claimed_epoch) {
                        return ScheduleStepOutcome::AccountSwitched;
                    }
                    let _ = app.emit("core://message-new", &caption_msg);
                    let _ = app.emit("core://threads-updated", ());
                }
            }

            // #31: Ingest sent attachment into MediaVault (capped at 100 MiB to avoid duplicating
            // huge files locally) and notify Google Drive sync.
            if !att_trimmed.is_empty() {
                let src_path = PathBuf::from(att_trimmed);
                let src_size = tokio::fs::metadata(&src_path)
                    .await
                    .map(|m| m.len())
                    .unwrap_or(0);
                if crate::commands::media::should_auto_ingest_outgoing_attachment(src_size) {
                    if !check_claimed_account_still_active(
                        app,
                        sess_arc,
                        claimed_uid,
                        claimed_epoch,
                    )
                    .await
                    {
                        return ScheduleStepOutcome::AccountSwitched;
                    }
                    let file_name = src_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .filter(|n| !n.trim().is_empty())
                        .unwrap_or("attachment.bin")
                        .to_string();
                    let media_kind = crate::infer_media_kind_for_attachment(&file_name, &msg.msg_type);
                    let mime = crate::infer_mime_from_filename_and_bytes(&file_name, None);
                    let url_opt = msg.attachment_url.clone();
                    let tid = msg.thread_id.clone();
                    let mid = msg.msg_id.clone();
                    let orig_name = msg.attachment_name.clone().or(Some(file_name));
                    let vault = media_vault_arc.read().await.clone();
                    let store_ingest = store_arc.clone();
                    let gdrive_ingest = gdrive_arc.clone();
                    let sess_ingest = sess_arc.clone();
                    let app_ingest = app.clone();
                    let claimed_uid_ingest = claimed_uid.to_string();
                    tokio::spawn(async move {
                        if !check_claimed_account_still_active(
                            &app_ingest,
                            &sess_ingest,
                            &claimed_uid_ingest,
                            claimed_epoch,
                        )
                        .await
                        {
                            return;
                        }
                        let _ = vault
                            .ingest_local_file(
                                &store_ingest,
                                &src_path,
                                media_kind,
                                mime,
                                url_opt.as_deref(),
                                Some((tid.as_str(), mid.as_str())),
                                orig_name.as_deref(),
                            )
                            .await;
                        if is_claimed_epoch_active(&app_ingest, claimed_epoch) {
                            gdrive_ingest.notify_sync();
                        }
                    });
                }
            }
            // Clean up managed snapshot copy once a one-off schedule completes.
            if item.snapshot_attachment && !is_recurring(&item.recurrence) && !att_trimmed.is_empty()
            {
                let data_root = app.state::<crate::AppState>().paths.root.clone();
                let snap_path_owned = att_trimmed.to_string();
                tokio::spawn(async move {
                    // Brief delay so best-effort MediaVault ingest finishes reading if active.
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    remove_attachment_snapshot_if_managed(&data_root, &snap_path_owned).await;
                });
            }
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            gdrive_arc.notify_sync();
            ScheduleStepOutcome::Attempted
        }
        Err(err) => {
            if is_expired_err(&err) {
                // #5: Revert schedule back to 'pending' WITHOUT incrementing retry_count,
                // BEFORE `clear_expired_session_for_app` swaps `store_arc` to anonymous DB.
                let updated = {
                    let store = store_arc.lock().await;
                    if !is_claimed_epoch_active(app, claimed_epoch) {
                        return ScheduleStepOutcome::AccountSwitched;
                    }
                    store
                        .revert_scheduled_message_to_pending(&item.id)
                        .ok()
                        .flatten()
                };
                if !is_claimed_epoch_active(app, claimed_epoch) {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                emit_schedule_updated(app, updated.as_ref());
                return ScheduleStepOutcome::SessionExpired {
                    expected_uid: claimed_uid.to_string(),
                    reason: "Phiên đăng nhập đã hết hạn. Vui lòng quét lại mã QR.".to_string(),
                };
            }
            let err_text = format!("Gửi tin nhắn hẹn giờ thất bại: {err}");
            let retry_at = next_retry_ts(item.retry_count, finish_now);
            let updated = {
                let store = store_arc.lock().await;
                if !is_claimed_epoch_active(app, claimed_epoch) {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                store
                    .fail_or_retry_scheduled_message(&item.id, &err_text, retry_at, finish_now)
                    .ok()
                    .flatten()
            };
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            emit_schedule_updated(app, updated.as_ref());
            ScheduleStepOutcome::Attempted
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn process_scheduled_ai_job(
    app: &AppHandle,
    sess_arc: &Arc<Mutex<Session>>,
    store_arc: &Arc<Mutex<MessageStore>>,
    media_vault_arc: &Arc<RwLock<Arc<MediaVault>>>,
    gdrive_arc: &Arc<crate::GDriveRuntime>,
    sess_snapshot: &Session,
    claimed_uid: &str,
    claimed_epoch: Option<u64>,
    item: ScheduledMessageDto,
) -> ScheduleStepOutcome {
    let state = app.state::<crate::AppState>();
    let cfg = state.ai_config.lock().await.clone();
    let finish_now = now_epoch_ms();

    if !cfg.enabled {
        if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await {
            return ScheduleStepOutcome::AccountSwitched;
        }
        let updated = {
            let store = store_arc.lock().await;
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            store
                .fail_or_retry_scheduled_message(
                    &item.id,
                    "Trợ lý AI đang tắt trong Cài đặt — không thể chạy tác vụ AI theo lịch",
                    None,
                    finish_now,
                )
                .ok()
                .flatten()
        };
        if !is_claimed_epoch_active(app, claimed_epoch) {
            return ScheduleStepOutcome::AccountSwitched;
        }
        emit_schedule_updated(app, updated.as_ref());
        return ScheduleStepOutcome::NoNetworkAttempt;
    }

    let relay = state.relay_cfg.lock().await.clone();
    if let Err(err) = check_ai_relay_policy(&cfg, &relay, AiOperation::Chat) {
        if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await {
            return ScheduleStepOutcome::AccountSwitched;
        }
        let updated = {
            let store = store_arc.lock().await;
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            store
                .fail_or_retry_scheduled_message(
                    &item.id,
                    &format!("Tác vụ AI bị chặn bởi chính sách Relay: {err}"),
                    None,
                    finish_now,
                )
                .ok()
                .flatten()
        };
        if !is_claimed_epoch_active(app, claimed_epoch) {
            return ScheduleStepOutcome::AccountSwitched;
        }
        emit_schedule_updated(app, updated.as_ref());
        return ScheduleStepOutcome::NoNetworkAttempt;
    }

    let att_trimmed = item.attachment_path.trim();
    if !att_trimmed.is_empty() {
        let exists = tokio::fs::metadata(Path::new(att_trimmed))
            .await
            .is_ok_and(|m| m.is_file());
        if !exists {
            if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await
            {
                return ScheduleStepOutcome::AccountSwitched;
            }
            let updated = {
                let store = store_arc.lock().await;
                if !is_claimed_epoch_active(app, claimed_epoch) {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                store
                    .fail_or_retry_scheduled_message(
                        &item.id,
                        "Tệp đính kèm tham chiếu cho tác vụ AI không còn tồn tại trên máy",
                        None,
                        finish_now,
                    )
                    .ok()
                    .flatten()
            };
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            emit_schedule_updated(app, updated.as_ref());
            return ScheduleStepOutcome::NoNetworkAttempt;
        }
    }

    if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await {
        return ScheduleStepOutcome::AccountSwitched;
    }

    let sid = format!("sched-ai-{}", item.id);
    let prompt_full = build_scheduled_ai_prompt(&item);
    let cancel_token = AiCancelToken::new();

    let mcp_bridge_cfg = if matches!(cfg.backend, AiBackend::Zeroclaw | AiBackend::Antigravity) {
        state.mcp_bridge.endpoint_config_for_session(&cfg, &sid).await
    } else {
        None
    };

    let permission_cb: Option<AcpPermissionCallback> = if cfg.backend == AiBackend::Antigravity {
        let bridge = state.mcp_bridge.clone();
        Some(Arc::new(move |prompt: AcpPermissionPrompt| {
            let bridge = bridge.clone();
            Box::pin(async move {
                let risk = crate::commands::ai::classify_antigravity_permission_risk(
                    &prompt.kind,
                    &prompt.tool_name,
                );
                let grant_key = format!("agy_sys:{}:{}", prompt.kind, prompt.tool_name);
                let decision = bridge
                    .request_external_approval(
                        &prompt.session_id,
                        &prompt.tool_name,
                        &grant_key,
                        "system",
                        risk,
                        prompt.title,
                        prompt.summary,
                        prompt.details,
                    )
                    .await;
                crate::commands::ai::map_external_approval_decision(decision)
            })
        }))
    } else {
        None
    };

    let app_for_ev = app.clone();
    let sid_for_ev = sid.clone();
    let ai_fut = ai_chat_stream_session_with_backends(
        &cfg,
        &relay,
        Some(&state.paths.root),
        Some(&state.zeroclaw_acp),
        Some(&state.antigravity_acp),
        &sid,
        &[],
        &prompt_full,
        Some(&cancel_token),
        mcp_bridge_cfg.as_ref(),
        permission_cb,
        move |ev| {
            if !is_claimed_epoch_active(&app_for_ev, claimed_epoch) {
                return;
            }
            if let AiStreamEvent::ToolCall {
                tool_call_id,
                tool_name,
                status,
                summary,
            } = ev
            {
                let _ = app_for_ev.emit(
                    "core://ai-tool-activity",
                    serde_json::json!({
                        "session_id": sid_for_ev,
                        "tool_call_id": tool_call_id,
                        "tool_name": tool_name,
                        "status": status,
                        "summary": summary,
                    }),
                );
            }
        },
    );

    let ai_res = {
        tokio::pin!(ai_fut);
        tokio::select! {
            res = &mut ai_fut => res,
            _ = tokio::time::sleep(Duration::from_secs(SCHEDULED_AI_JOB_TIMEOUT_SECS)) => {
                cancel_token.cancel();
                state.mcp_bridge.cancel_session_approvals(&sid, true).await;
                let _ = state.zeroclaw_acp.cancel_session(&sid).await;
                let _ = state.antigravity_acp.cancel_session(&sid).await;
                let _ = tokio::time::timeout(Duration::from_millis(500), &mut ai_fut).await;
                Err(anyhow::anyhow!(
                    "Tác vụ AI theo lịch vượt quá giới hạn thời gian ({SCHEDULED_AI_JOB_TIMEOUT_SECS}s)"
                ))
            }
        }
    };

    // Always shut down ephemeral scheduled ACP subprocesses and cancel any dangling approvals/grants
    // across every exit path (success, error, timeout, or account switch).
    state.mcp_bridge.cancel_session_approvals(&sid, true).await;
    state.zeroclaw_acp.shutdown_session(&sid).await;
    state.antigravity_acp.shutdown_session(&sid).await;

    if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await {
        eprintln!(
            "[teza][scheduler] account switched mid-AI-job for schedule {}; aborting DB/UI updates",
            item.id
        );
        return ScheduleStepOutcome::AccountSwitched;
    }

    let done_now = now_epoch_ms();
    match ai_res {
        Ok(reply) => {
            let reply_text = reply.text.trim();
            // For Cloud API backends (which do not have MCP tool-calling), if a target `thread_id`
            // was chosen, automatically deliver the generated reply (and optional attachment) there.
            if cfg.backend == AiBackend::CloudApi && !item.thread_id.trim().is_empty() {
                let kind = if item.thread_kind.trim().is_empty() {
                    let store = store_arc.lock().await;
                    if !is_claimed_epoch_active(app, claimed_epoch) {
                        return ScheduleStepOutcome::AccountSwitched;
                    }
                    store
                        .get_thread_kind(&item.thread_id)
                        .ok()
                        .flatten()
                        .unwrap_or(ThreadKind::Direct)
                } else {
                    parse_thread_kind(&item.thread_kind)
                };
                if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch)
                    .await
                {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                let delivery_res = if !att_trimmed.is_empty() {
                    let display_att_name = item.attachment_source_name.trim();
                    let att_path = Path::new(att_trimmed);
                    if !display_att_name.is_empty() {
                        messaging::send_attachment_file_named(
                            sess_snapshot,
                            &item.thread_id,
                            kind,
                            att_path,
                            display_att_name,
                            reply_text,
                            None,
                        )
                        .await
                    } else {
                        messaging::send_attachment_file(
                            sess_snapshot,
                            &item.thread_id,
                            kind,
                            att_path,
                            reply_text,
                        )
                        .await
                    }
                } else if !reply_text.is_empty() {
                    messaging::send_text(sess_snapshot, &item.thread_id, kind, reply_text).await
                } else {
                    Err(anyhow::anyhow!("Trợ lý AI trả về nội dung trống"))
                };

                if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch)
                    .await
                {
                    eprintln!(
                        "[teza][scheduler] account switched mid-Cloud-AI delivery for schedule {}; aborting DB/UI updates",
                        item.id
                    );
                    return ScheduleStepOutcome::AccountSwitched;
                }

                match delivery_res {
                    Ok(msg) => {
                        let fallback_title =
                            Some(item.thread_title.trim()).filter(|s| !s.is_empty());
                        {
                            let mut store = store_arc.lock().await;
                            if !is_claimed_epoch_active(app, claimed_epoch) {
                                return ScheduleStepOutcome::AccountSwitched;
                            }
                            let _ = store.upsert_message(&msg);
                            let preview = format_thread_preview(&msg.text, true, "", false);
                            let _ = store.update_thread_preview_with_fallback_kind_and_meta(
                                &msg.thread_id,
                                &preview,
                                msg.ts,
                                false,
                                true,
                                Some(kind),
                                fallback_title,
                                None,
                            );
                        }
                        if !is_claimed_epoch_active(app, claimed_epoch) {
                            return ScheduleStepOutcome::AccountSwitched;
                        }
                        let _ = app.emit("core://message-new", &msg);
                        let _ = app.emit("core://threads-updated", ());

                        if !att_trimmed.is_empty()
                            && msg.msg_type == "chat.file"
                            && !reply_text.is_empty()
                        {
                            if !check_claimed_account_still_active(
                                app,
                                sess_arc,
                                claimed_uid,
                                claimed_epoch,
                            )
                            .await
                            {
                                return ScheduleStepOutcome::AccountSwitched;
                            }
                            if let Ok(cap_msg) = messaging::send_text(
                                sess_snapshot,
                                &item.thread_id,
                                kind,
                                reply_text,
                            )
                            .await
                            {
                                if !check_claimed_account_still_active(
                                    app,
                                    sess_arc,
                                    claimed_uid,
                                    claimed_epoch,
                                )
                                .await
                                {
                                    return ScheduleStepOutcome::AccountSwitched;
                                }
                                {
                                    let mut store = store_arc.lock().await;
                                    if !is_claimed_epoch_active(app, claimed_epoch) {
                                        return ScheduleStepOutcome::AccountSwitched;
                                    }
                                    let _ = store.upsert_message(&cap_msg);
                                    let preview =
                                        format_thread_preview(&cap_msg.text, true, "", false);
                                    let _ = store.update_thread_preview_with_fallback_kind_and_meta(
                                        &cap_msg.thread_id,
                                        &preview,
                                        cap_msg.ts,
                                        false,
                                        true,
                                        Some(kind),
                                        fallback_title,
                                        None,
                                    );
                                }
                                if !is_claimed_epoch_active(app, claimed_epoch) {
                                    return ScheduleStepOutcome::AccountSwitched;
                                }
                                let _ = app.emit("core://message-new", &cap_msg);
                                let _ = app.emit("core://threads-updated", ());
                            }
                        }

                        if !att_trimmed.is_empty() {
                            let src_path = PathBuf::from(att_trimmed);
                            let src_size = tokio::fs::metadata(&src_path)
                                .await
                                .map(|m| m.len())
                                .unwrap_or(0);
                            if crate::commands::media::should_auto_ingest_outgoing_attachment(
                                src_size,
                            ) {
                                if !check_claimed_account_still_active(
                                    app,
                                    sess_arc,
                                    claimed_uid,
                                    claimed_epoch,
                                )
                                .await
                                {
                                    return ScheduleStepOutcome::AccountSwitched;
                                }
                                let file_name = item
                                    .attachment_source_name
                                    .trim()
                                    .to_string();
                                let effective_name = if file_name.is_empty() {
                                    src_path
                                        .file_name()
                                        .and_then(|n| n.to_str())
                                        .unwrap_or("attachment.bin")
                                        .to_string()
                                } else {
                                    file_name
                                };
                                let media_kind = crate::infer_media_kind_for_attachment(
                                    &effective_name,
                                    &msg.msg_type,
                                );
                                let mime =
                                    crate::infer_mime_from_filename_and_bytes(&effective_name, None);
                                let vault = media_vault_arc.read().await.clone();
                                let store_ingest = store_arc.clone();
                                let gdrive_ingest = gdrive_arc.clone();
                                let sess_ingest = sess_arc.clone();
                                let app_ingest = app.clone();
                                let claimed_uid_ingest = claimed_uid.to_string();
                                let tid = msg.thread_id.clone();
                                let mid = msg.msg_id.clone();
                                let url_opt = msg.attachment_url.clone();
                                let orig_name = msg.attachment_name.clone().or(Some(effective_name));
                                tokio::spawn(async move {
                                    if !check_claimed_account_still_active(
                                        &app_ingest,
                                        &sess_ingest,
                                        &claimed_uid_ingest,
                                        claimed_epoch,
                                    )
                                    .await
                                    {
                                        return;
                                    }
                                    let _ = vault
                                        .ingest_local_file(
                                            &store_ingest,
                                            &src_path,
                                            media_kind,
                                            mime,
                                            url_opt.as_deref(),
                                            Some((tid.as_str(), mid.as_str())),
                                            orig_name.as_deref(),
                                        )
                                        .await;
                                    if is_claimed_epoch_active(&app_ingest, claimed_epoch) {
                                        gdrive_ingest.notify_sync();
                                    }
                                });
                            }
                        }
                    }
                    Err(err) => {
                        if is_expired_err(&err) {
                            let updated = {
                                let store = store_arc.lock().await;
                                if !is_claimed_epoch_active(app, claimed_epoch) {
                                    return ScheduleStepOutcome::AccountSwitched;
                                }
                                store
                                    .revert_scheduled_message_to_pending(&item.id)
                                    .ok()
                                    .flatten()
                            };
                            if !is_claimed_epoch_active(app, claimed_epoch) {
                                return ScheduleStepOutcome::AccountSwitched;
                            }
                            emit_schedule_updated(app, updated.as_ref());
                            return ScheduleStepOutcome::SessionExpired {
                                expected_uid: claimed_uid.to_string(),
                                reason: "Phiên đăng nhập đã hết hạn. Vui lòng quét lại mã QR."
                                    .to_string(),
                            };
                        }
                        let err_text =
                            format!("Tác vụ AI đã tạo nội dung nhưng gửi tin thất bại: {err}");
                        let retry_at = next_retry_ts(item.retry_count, done_now);
                        let updated = {
                            let store = store_arc.lock().await;
                            if !is_claimed_epoch_active(app, claimed_epoch) {
                                return ScheduleStepOutcome::AccountSwitched;
                            }
                            store
                                .fail_or_retry_scheduled_message(
                                    &item.id, &err_text, retry_at, done_now,
                                )
                                .ok()
                                .flatten()
                        };
                        if !is_claimed_epoch_active(app, claimed_epoch) {
                            return ScheduleStepOutcome::AccountSwitched;
                        }
                        emit_schedule_updated(app, updated.as_ref());
                        return ScheduleStepOutcome::Attempted;
                    }
                }
            }

            if !check_claimed_account_still_active(app, sess_arc, claimed_uid, claimed_epoch).await
            {
                return ScheduleStepOutcome::AccountSwitched;
            }
            let summary = if reply_text.is_empty() {
                "Đã hoàn tất tác vụ AI.".to_string()
            } else {
                truncate_chars(reply_text, MAX_AI_JOB_RESULT_CHARS)
            };
            let updated_sched = {
                let store = store_arc.lock().await;
                if !is_claimed_epoch_active(app, claimed_epoch) {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                store
                    .complete_scheduled_message_with_result(&item.id, done_now, Some(&summary))
                    .ok()
                    .flatten()
            };
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            emit_schedule_updated(app, updated_sched.as_ref());
            if item.snapshot_attachment && !is_recurring(&item.recurrence) && !att_trimmed.is_empty()
            {
                let data_root = state.paths.root.clone();
                let snap_path_owned = att_trimmed.to_string();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    remove_attachment_snapshot_if_managed(&data_root, &snap_path_owned).await;
                });
            }
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            gdrive_arc.notify_sync();
            ScheduleStepOutcome::Attempted
        }
        Err(err) => {
            let err_text = format!("Chạy tác vụ AI theo lịch thất bại: {err}");
            let retry_at = next_retry_ts(item.retry_count, done_now);
            let updated = {
                let store = store_arc.lock().await;
                if !is_claimed_epoch_active(app, claimed_epoch) {
                    return ScheduleStepOutcome::AccountSwitched;
                }
                store
                    .fail_or_retry_scheduled_message(&item.id, &err_text, retry_at, done_now)
                    .ok()
                    .flatten()
            };
            if !is_claimed_epoch_active(app, claimed_epoch) {
                return ScheduleStepOutcome::AccountSwitched;
            }
            emit_schedule_updated(app, updated.as_ref());
            ScheduleStepOutcome::Attempted
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_misfire_respects_grace_window_and_all_policies() {
        let send_at = 1_700_000_000_000_i64;
        let grace = 600_i64; // 10 minutes = 600_000 ms

        // Exactly at scheduled time and exactly on grace boundary -> Proceed regardless of policy
        assert_eq!(
            classify_misfire(send_at, send_at, "skip", grace, "once"),
            MisfireDecision::Proceed
        );
        assert_eq!(
            classify_misfire(send_at, send_at + 600_000, "ask", grace, "daily"),
            MisfireDecision::Proceed
        );

        // Past grace window (600_001 ms late)
        let late = send_at + 600_001;
        assert_eq!(
            classify_misfire(send_at, late, "skip", grace, "once"),
            MisfireDecision::Skip {
                advance_recurring: false
            }
        );
        assert_eq!(
            classify_misfire(send_at, late, "skip", grace, "daily"),
            MisfireDecision::Skip {
                advance_recurring: true
            }
        );
        assert_eq!(
            classify_misfire(send_at, late, "SKIP", grace, "weekly"),
            MisfireDecision::Skip {
                advance_recurring: true
            }
        );
        assert_eq!(
            classify_misfire(send_at, late, "skip", grace, "monthly"),
            MisfireDecision::Skip {
                advance_recurring: true
            }
        );
        assert_eq!(
            classify_misfire(send_at, late, "ask", grace, "once"),
            MisfireDecision::Ask
        );
        assert_eq!(
            classify_misfire(send_at, late, "ask", grace, "daily"),
            MisfireDecision::Ask
        );
        assert_eq!(
            classify_misfire(send_at, late, "send_on_resume", grace, "once"),
            MisfireDecision::Proceed
        );
        assert_eq!(
            classify_misfire(send_at, late, "unknown_policy", grace, "once"),
            MisfireDecision::Proceed
        );
    }

    #[test]
    fn retry_backoff_follows_30s_120s_then_exhausted() {
        let now = 1_700_000_000_000_i64;
        assert_eq!(compute_retry_backoff_ms(0), Some(30_000));
        assert_eq!(compute_retry_backoff_ms(1), Some(120_000));
        assert_eq!(compute_retry_backoff_ms(2), None);
        assert_eq!(compute_retry_backoff_ms(99), None);

        assert_eq!(next_retry_ts(0, now), Some(now + 30_000));
        assert_eq!(next_retry_ts(1, now), Some(now + 120_000));
        assert_eq!(next_retry_ts(2, now), None);
    }

    #[test]
    fn sleep_duration_and_batch_pacing_behave_accurately() {
        let now = 1_700_000_000_000_i64;
        assert_eq!(
            compute_sleep_duration(None, now),
            Duration::from_secs(MAX_SCHEDULER_SLEEP_SECS)
        );
        assert_eq!(compute_sleep_duration(Some(now), now), Duration::ZERO);
        assert_eq!(
            compute_sleep_duration(Some(now - 5_000), now),
            Duration::ZERO
        );
        assert_eq!(
            compute_sleep_duration(Some(now + 12_345), now),
            Duration::from_millis(12_345)
        );
        assert_eq!(
            compute_sleep_duration(Some(now + 300_000), now),
            Duration::from_secs(MAX_SCHEDULER_SLEEP_SECS)
        );

        // Batch pacing: first item immediate, subsequent items paced
        assert_eq!(
            compute_batch_pacing_delay(0, SCHEDULE_PACING_MS),
            Duration::ZERO
        );
        assert_eq!(
            compute_batch_pacing_delay(1, SCHEDULE_PACING_MS),
            Duration::from_millis(SCHEDULE_PACING_MS)
        );
        assert_eq!(
            compute_batch_pacing_delay(5, SCHEDULE_PACING_MS),
            Duration::from_millis(SCHEDULE_PACING_MS)
        );
        assert_eq!(compute_batch_pacing_delay(2, 0), Duration::ZERO);
    }

    #[test]
    fn expired_error_detection_handles_wrapped_session_errors() {
        let direct = anyhow::Error::new(SessionError::Expired { code: 401 });
        assert!(is_expired_err(&direct));

        let wrapped = direct.context("outer context");
        assert!(is_expired_err(&wrapped));

        let other = anyhow::anyhow!("network timeout");
        assert!(!is_expired_err(&other));
    }

    #[test]
    fn scheduler_handle_notify_wakes_waiter_immediately() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let handle = SchedulerHandle::new();
            let notify = handle.notify_arc();
            handle.notify_changed();
            let woke = tokio::time::timeout(Duration::from_millis(200), notify.notified()).await;
            assert!(woke.is_ok(), "stored notify permit should wake immediately");
        });
    }

    #[test]
    fn evaluate_misfire_respects_bypass_and_explicit_zero_grace_secs() {
        let send_at = 1_700_000_000_000_i64;
        let base_item = ScheduledMessageDto {
            id: "sched_1".into(),
            thread_id: "u_1".into(),
            thread_title: "User 1".into(),
            thread_kind: "direct".into(),
            task_kind: "message".into(),
            text: "Hello".into(),
            attachment_path: String::new(),
            snapshot_attachment: false,
            attachment_source_name: String::new(),
            send_at_ts: send_at,
            next_attempt_ts: Some(send_at + 120_000),
            bypass_misfire: false,
            anchor_day: Some(15),
            recurrence: "daily".into(),
            misfire_policy: "ask".into(),
            misfire_grace_secs: 0,
            status: "sending".into(),
            retry_count: 1,
            last_error: String::new(),
            last_result: String::new(),
            created_at: send_at - 60_000,
            updated_at: send_at,
            sent_at_ts: 0,
        };

        // Explicit 0s grace must be honored (NOT overridden to 600s!):
        // even 1ms late triggers Ask (and lateness is measured against canonical send_at_ts).
        assert_eq!(effective_misfire_grace_secs(0), 0);
        assert_eq!(effective_misfire_grace_secs(-1), DEFAULT_MISFIRE_GRACE_SECS);
        assert_eq!(effective_misfire_grace_secs(30), 30);

        assert_eq!(
            evaluate_misfire_decision(&base_item, send_at),
            MisfireDecision::Proceed
        );
        assert_eq!(
            evaluate_misfire_decision(&base_item, send_at + 1),
            MisfireDecision::Ask
        );

        let mut skip_zero = base_item.clone();
        skip_zero.misfire_policy = "skip".into();
        assert_eq!(
            evaluate_misfire_decision(&skip_zero, send_at + 1),
            MisfireDecision::Skip {
                advance_recurring: true
            }
        );

        // bypass_misfire == true ("Gửi ngay") must ALWAYS Proceed regardless of lateness/policy.
        let mut send_now_item = base_item.clone();
        send_now_item.bypass_misfire = true;
        assert_eq!(
            evaluate_misfire_decision(&send_now_item, send_at + 86_400_000),
            MisfireDecision::Proceed
        );

        let mut send_now_skip = skip_zero;
        send_now_skip.bypass_misfire = true;
        assert_eq!(
            evaluate_misfire_decision(&send_now_skip, send_at + 86_400_000),
            MisfireDecision::Proceed
        );
    }

    #[test]
    fn weekdays_recurrence_snapshot_lifecycle_and_ai_prompt_builder() {
        assert!(is_recurring("weekdays"));
        assert!(is_recurring("WEEKDAYS"));
        assert!(!is_recurring("once"));
        assert_eq!(
            classify_misfire(1_700_000_000_000, 1_700_000_700_000, "skip", 600, "weekdays"),
            MisfireDecision::Skip {
                advance_recurring: true
            }
        );

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let root = std::env::temp_dir().join(format!(
                "teza-sched-snap-test-{}-{}",
                std::process::id(),
                now_epoch_ms()
            ));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(&root).unwrap();
            let orig = root.join("Manpower control daily.xlsx");
            std::fs::write(&orig, b"report-v1").unwrap();

            let (snap_path, display_name) =
                create_attachment_snapshot(&root, &orig).await.unwrap();
            assert_eq!(display_name, "Manpower control daily.xlsx");
            assert!(snap_path.is_file());
            assert_eq!(std::fs::read(&snap_path).unwrap(), b"report-v1");

            // Updating original leaves snapshot frozen.
            std::fs::write(&orig, b"report-v2").unwrap();
            assert_eq!(std::fs::read(&snap_path).unwrap(), b"report-v1");

            // Safety: remove_attachment_snapshot_if_managed NEVER deletes user source file outside scheduled_snapshots.
            remove_attachment_snapshot_if_managed(&root, &orig.to_string_lossy()).await;
            assert!(orig.is_file());

            // Managed snapshot IS removed cleanly.
            remove_attachment_snapshot_if_managed(&root, &snap_path.to_string_lossy()).await;
            assert!(!snap_path.exists());

            let _ = std::fs::remove_dir_all(&root);
        });

        let ai_item = ScheduledMessageDto {
            id: "sched_ai_1".into(),
            thread_id: "grp_ops".into(),
            thread_title: "Nhóm Vận Hành".into(),
            thread_kind: "group".into(),
            task_kind: "ai_prompt".into(),
            text: "Đọc file Excel và gửi tóm tắt sáng".into(),
            attachment_path: r"J:\reports\daily.xlsx".into(),
            snapshot_attachment: false,
            attachment_source_name: "daily.xlsx".into(),
            send_at_ts: 1_700_000_000_000,
            next_attempt_ts: None,
            bypass_misfire: false,
            anchor_day: None,
            recurrence: "weekdays".into(),
            misfire_policy: "ask".into(),
            misfire_grace_secs: 600,
            status: "pending".into(),
            retry_count: 0,
            last_error: String::new(),
            last_result: String::new(),
            created_at: 1_700_000_000_000,
            updated_at: 1_700_000_000_000,
            sent_at_ts: 0,
        };
        let prompt = build_scheduled_ai_prompt(&ai_item);
        assert!(prompt.contains("sched_ai_1"));
        assert!(prompt.contains("grp_ops"));
        assert!(prompt.contains("daily.xlsx"));
        assert!(prompt.contains("Đọc file Excel và gửi tóm tắt sáng"));
    }

    #[test]
    fn claimed_account_guard_rejects_uid_or_epoch_switch_and_logout() {
        // Matching authenticated UID + epoch passes.
        assert!(is_same_claimed_account(true, "uid_a", Some(7), "uid_a", Some(7)));

        // Switching to a different account UID fails even if epoch somehow matched.
        assert!(!is_same_claimed_account(true, "uid_b", Some(7), "uid_a", Some(7)));

        // Re-login / logout+login bumps epoch — must reject even if same UID re-authenticates.
        assert!(!is_same_claimed_account(true, "uid_a", Some(8), "uid_a", Some(7)));

        // Missing current epoch when an expected epoch was captured must reject.
        assert!(!is_same_claimed_account(true, "uid_a", None, "uid_a", Some(7)));

        // Logged out session must reject.
        assert!(!is_same_claimed_account(false, "uid_a", Some(7), "uid_a", Some(7)));

        // Empty claimed UID must never match.
        assert!(!is_same_claimed_account(true, "", Some(7), "", Some(7)));
        assert!(!is_same_claimed_account(true, "   ", Some(7), "   ", Some(7)));

        // When no epoch was available (e.g. headless unit harness), UID + auth still enforced.
        assert!(is_same_claimed_account(true, "uid_a", None, "uid_a", None));
        assert!(!is_same_claimed_account(true, "uid_b", None, "uid_a", None));
    }
}
