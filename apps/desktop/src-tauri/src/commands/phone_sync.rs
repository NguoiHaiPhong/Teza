//! Phone-to-PC Message Sync V2 (`transfer_sync2`) orchestrator and auto-detected
//! local Zalo PC media relinker Tauri commands.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{broadcast, Mutex};
use tokio::task::JoinHandle;

use zalo_core::chat::parser::normalize_ts_ms;
use zalo_core::chat::{ThreadDto, ThreadKind};
use zalo_core::session::Session;
use zalo_core::socket::WsCommandSender;
use zalo_core::sync2::{
    build_sync2_dispose_frame, build_sync2_request_frame, build_sync2_wakeup_frame,
    decode_sync2_batch_payloads, decode_sync2_conversation_chunk, decode_sync2_message_chunk,
    download_sync2_batch_bytes, fetch_global_uids_from_noise, fetch_group_global_id_map,
    fetch_noise_uids_from_global, generate_sync_id, sync2_conv_type_to_thread_kind,
    sync2_message_to_dto, Sync2Conversation, Sync2KeyPair, Sync2MobileStatus, Sync2PartitionQuery,
    Sync2Session, DEFAULT_SYNC2_BATCH_SIZE, SYNC2_BATCH_TYPE_METADATA_EMBEDDED,
    SYNC2_REASON_ERROR, SYNC2_REASON_SYNC_SUCCESS, SYNC2_REASON_USER_CANCEL,
};
use zalo_core::sync2_media::{
    detect_local_zalo_media_dirs, relink_local_media_into_vault, DetectedZaloMediaDirDto,
    LocalMediaRelinkProgressDto,
};

use crate::delta::{emit_core_delta, CoreDeltaOp};
use crate::file_dialog;
use crate::runtime::{chrono_now_ms, main_window_hwnd, AppState};

/// Validity window for `transfer_after_login` `temp_key` (10 minutes, matching Zalo PC 26.11.12).
const TEMP_KEY_TTL_MS: i64 = 10 * 60 * 1000;
/// Maximum partitions grouped into a single Sync V2 `cmd 590` message session.
const SYNC2_MESSAGE_PARTITIONS_PER_SESSION: usize = 30;
/// First high-priority batch size so recent chats appear rapidly.
const SYNC2_FIRST_PRIORITY_PARTITIONS: usize = 10;
/// Maximum messages persisted per SQLite transaction chunk so live chat locks stay tiny.
const SYNC2_SQLITE_CHUNK_SIZE: usize = 500;
/// Maximum wait for phone user confirmation (`WaitingConfirm`) in seconds.
const SYNC2_CONFIRM_TIMEOUT_SECS: u64 = 180;
/// Idle threshold before sending `cmd 592` mobile wake-up ping.
const SYNC2_IDLE_WAKEUP_SECS: u64 = 30;
/// Hard inactivity timeout during active batch transfer.
const SYNC2_TRANSFER_IDLE_TIMEOUT_SECS: u64 = 120;

#[derive(Debug, Clone)]
pub(crate) enum Sync2WsEvent {
    Status {
        sync_id: String,
        status: i64,
        from_device: i64,
    },
    UploadBatch {
        sync_id: String,
        idx: i64,
        is_last: bool,
        err: i64,
        error_code: i64,
        msg_url: String,
        batch_type: i64,
    },
    Error {
        sync_id: String,
        idx: i64,
        error_code: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhoneSyncStatusDto {
    pub active: bool,
    pub phase: String,
    pub conversations_total: usize,
    pub conversations_done: usize,
    pub messages_imported: usize,
    pub messages_skipped: usize,
    pub batches_done: usize,
    pub error_message: Option<String>,
    pub has_temp_key: bool,
    pub last_sync_ts: Option<i64>,
}

impl Default for PhoneSyncStatusDto {
    fn default() -> Self {
        Self {
            active: false,
            phase: "idle".to_string(),
            conversations_total: 0,
            conversations_done: 0,
            messages_imported: 0,
            messages_skipped: 0,
            batches_done: 0,
            error_message: None,
            has_temp_key: false,
            last_sync_ts: None,
        }
    }
}

#[derive(Debug, Default, Clone, Deserialize)]
pub struct PhoneSyncStartOptionsDto {
    pub max_conversations: Option<usize>,
    pub max_messages_per_conv: Option<usize>,
}

pub struct PhoneSyncRuntime {
    status: Mutex<PhoneSyncStatusDto>,
    task: Mutex<Option<JoinHandle<()>>>,
    cancel_flag: Arc<AtomicBool>,
    active_sync_id: Mutex<Option<String>>,
    ws_events: broadcast::Sender<Sync2WsEvent>,
    temp_key: Mutex<Option<(String, i64)>>,
    relink_running: Arc<AtomicBool>,
}

impl Default for PhoneSyncRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl PhoneSyncRuntime {
    pub fn new() -> Self {
        let (tx, _rx) = broadcast::channel(512);
        Self {
            status: Mutex::new(PhoneSyncStatusDto::default()),
            task: Mutex::new(None),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            active_sync_id: Mutex::new(None),
            ws_events: tx,
            temp_key: Mutex::new(None),
            relink_running: Arc::new(AtomicBool::new(false)),
        }
    }

    pub async fn record_temp_key(&self, key: String, now_ms: i64) {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return;
        }
        *self.temp_key.lock().await = Some((trimmed.to_string(), now_ms));
        let mut st = self.status.lock().await;
        st.has_temp_key = true;
    }

    pub async fn valid_temp_key(&self, now_ms: i64) -> Option<String> {
        let mut guard = self.temp_key.lock().await;
        if let Some((ref key, ts)) = *guard {
            if now_ms.saturating_sub(ts) <= TEMP_KEY_TTL_MS {
                return Some(key.clone());
            }
            *guard = None;
        }
        None
    }

    pub fn push_ws_event(&self, ev: Sync2WsEvent) {
        let _ = self.ws_events.send(ev);
    }

    pub async fn status_snapshot(&self) -> PhoneSyncStatusDto {
        let has_tk = self.valid_temp_key(chrono_now_ms()).await.is_some();
        let mut st = self.status.lock().await.clone();
        st.has_temp_key = has_tk;
        st
    }

    pub async fn cancel_active(
        &self,
        ws_cmd: Option<&WsCommandSender>,
        app: Option<&AppHandle>,
    ) -> PhoneSyncStatusDto {
        self.cancel_flag.store(true, Ordering::SeqCst);
        if let Some(handle) = self.task.lock().await.take() {
            handle.abort();
        }
        if let Some(sync_id) = self.active_sync_id.lock().await.take() {
            if let Some(cmd_tx) = ws_cmd {
                let req_id = format!("s2_cancel_{}", chrono_now_ms());
                let frame =
                    build_sync2_dispose_frame(&req_id, &sync_id, SYNC2_REASON_USER_CANCEL);
                let _ = cmd_tx.send_fire_and_forget(frame);
            }
        }
        let has_tk = self.valid_temp_key(chrono_now_ms()).await.is_some();
        let snapshot = {
            let mut st = self.status.lock().await;
            if st.active {
                st.active = false;
                st.phase = "cancelled".to_string();
                st.error_message = None;
            }
            st.has_temp_key = has_tk;
            st.clone()
        };
        if let Some(app_handle) = app {
            let _ = app_handle.emit("core://phone-sync-status", &snapshot);
        }
        snapshot
    }

    pub async fn clear_for_logout(
        &self,
        ws_cmd: Option<&WsCommandSender>,
        app: Option<&AppHandle>,
    ) {
        *self.temp_key.lock().await = None;
        let _ = self.cancel_active(ws_cmd, None).await;
        let reset = {
            let mut st = self.status.lock().await;
            *st = PhoneSyncStatusDto::default();
            st.clone()
        };
        if let Some(app_handle) = app {
            let _ = app_handle.emit("core://phone-sync-status", &reset);
        }
    }
}

async fn update_and_emit_status<F>(app: &AppHandle, rt: &PhoneSyncRuntime, mutate: F)
where
    F: FnOnce(&mut PhoneSyncStatusDto),
{
    let has_tk = rt.valid_temp_key(chrono_now_ms()).await.is_some();
    let snapshot = {
        let mut st = rt.status.lock().await;
        mutate(&mut st);
        st.has_temp_key = has_tk;
        st.clone()
    };
    let _ = app.emit("core://phone-sync-status", &snapshot);
}

fn send_dispose_best_effort(ws_cmd: &WsCommandSender, sync_id: &str, reason: i64) {
    let req_id = format!("s2_disp_{}", chrono_now_ms());
    let frame = build_sync2_dispose_frame(&req_id, sync_id, reason);
    let _ = ws_cmd.send_fire_and_forget(frame);
}

fn extract_ack_error_code(ack: &serde_json::Value) -> i64 {
    ack.get("error_code")
        .or_else(|| ack.pointer("/data/error_code"))
        .or_else(|| ack.pointer("/data/errorCode"))
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
        })
        .unwrap_or(0)
}

type BoxSync2PayloadFut =
    std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send>>;

#[allow(clippy::too_many_arguments)]
async fn run_sync2_session<F>(
    app: &AppHandle,
    rt: &PhoneSyncRuntime,
    sess: &Session,
    ws_cmd: &WsCommandSender,
    ws_rx: &mut broadcast::Receiver<Sync2WsEvent>,
    ik: &Sync2KeyPair,
    temp_key: &str,
    device_name: &str,
    req_type: &str,
    priority: i32,
    queries: &[Sync2PartitionQuery],
    ussidx: u32,
    expected_epoch: u64,
    mut on_payloads: F,
) -> Result<(), String>
where
    F: FnMut(Vec<Vec<u8>>) -> BoxSync2PayloadFut,
{
    let is_still_valid = || {
        if rt.cancel_flag.load(Ordering::Acquire) {
            return false;
        }
        app.try_state::<AppState>()
            .is_some_and(|st| st.account.current_epoch() == expected_epoch)
    };
    if !is_still_valid() {
        return Err("CANCELLED".to_string());
    }

    let ek = Sync2KeyPair::generate().map_err(|e| format!("Lỗi tạo khóa Sync2: {e}"))?;
    let sync_id = generate_sync_id().map_err(|e| format!("Lỗi tạo mã phiên đồng bộ: {e}"))?;
    *rt.active_sync_id.lock().await = Some(sync_id.clone());

    let req_id = format!("s2_{ussidx}_{}", chrono_now_ms());
    let frame = build_sync2_request_frame(
        &req_id,
        &sync_id,
        0, // Full history sync
        &ik.public_key_b64(),
        &ek.public_key_b64(),
        temp_key,
        device_name,
        req_type,
        priority,
        queries,
        DEFAULT_SYNC2_BATCH_SIZE,
        ussidx,
    );

    let ack = ws_cmd
        .send_request(frame, req_id, Duration::from_secs(20))
        .await
        .map_err(|e| format!("Không gửi được yêu cầu đồng bộ tới Zalo: {e}"))?;

    let ack_code = extract_ack_error_code(&ack);
    if ack_code != 0 {
        *rt.active_sync_id.lock().await = None;
        if ack_code == 211 {
            return Err(
                "Phiên bản Zalo trên điện thoại chưa hỗ trợ đồng bộ lịch sử mới (mã 211). Vui lòng cập nhật Zalo trên điện thoại."
                    .to_string(),
            );
        }
        return Err(format!("Máy chủ Zalo từ chối yêu cầu đồng bộ (mã {ack_code})"));
    }

    let active_phase = if req_type == "conversation" {
        "syncing_conversations"
    } else {
        "syncing_messages"
    };

    let mut crypto_session: Option<Sync2Session> = None;
    let mut pending_msg_batches: BTreeMap<i64, Vec<u8>> = BTreeMap::new();
    let mut received_indices: HashSet<i64> = HashSet::new();
    let mut expected_total_batches: Option<usize> = None;
    let mut confirmed_or_transferring = false;
    let mut wakeups_sent: u8 = 0;
    let mut last_activity = tokio::time::Instant::now();
    let mut last_wakeup_at = tokio::time::Instant::now();

    loop {
        if !is_still_valid() {
            send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_USER_CANCEL);
            *rt.active_sync_id.lock().await = None;
            return Err("CANCELLED".to_string());
        }

        let elapsed = last_activity.elapsed().as_secs();
        if !confirmed_or_transferring && elapsed >= SYNC2_CONFIRM_TIMEOUT_SECS {
            send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_USER_CANCEL);
            *rt.active_sync_id.lock().await = None;
            return Err(
                "Quá thời gian chờ xác nhận trên điện thoại. Hãy mở Zalo trên điện thoại và thử lại."
                    .to_string(),
            );
        }
        if confirmed_or_transferring && elapsed >= SYNC2_TRANSFER_IDLE_TIMEOUT_SECS {
            send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_ERROR);
            *rt.active_sync_id.lock().await = None;
            return Err(
                "Điện thoại tạm dừng truyền dữ liệu quá lâu. Hãy mở sáng màn hình Zalo trên điện thoại rồi thử lại."
                    .to_string(),
            );
        }
        if confirmed_or_transferring
            && last_wakeup_at.elapsed().as_secs() >= SYNC2_IDLE_WAKEUP_SECS
            && elapsed >= SYNC2_IDLE_WAKEUP_SECS
            && wakeups_sent < 3
        {
            wakeups_sent += 1;
            last_wakeup_at = tokio::time::Instant::now();
            let wake_req = format!("s2_wake_{}_{}", wakeups_sent, chrono_now_ms());
            let _ = ws_cmd.send_fire_and_forget(build_sync2_wakeup_frame(&wake_req, &sync_id));
        }

        let recv_res = tokio::time::timeout(Duration::from_millis(500), ws_rx.recv()).await;
        let ev = match recv_res {
            Err(_) => continue,
            Ok(Ok(ev)) => ev,
            Ok(Err(broadcast::error::RecvError::Lagged(n))) => {
                eprintln!("[teza][sync2] ws_events lagged by {n} messages");
                continue;
            }
            Ok(Err(broadcast::error::RecvError::Closed)) => {
                *rt.active_sync_id.lock().await = None;
                return Err("Kênh sự kiện WebSocket đã đóng".to_string());
            }
        };

        match ev {
            Sync2WsEvent::Status {
                sync_id: ev_sid,
                status,
                from_device,
            } if ev_sid == sync_id => {
                let _ = from_device;
                last_activity = tokio::time::Instant::now();
                match Sync2MobileStatus::from_i64(status) {
                    Some(Sync2MobileStatus::WaitingConfirm) => {
                        update_and_emit_status(app, rt, |st| {
                            st.phase = "waiting_confirm".to_string();
                        })
                        .await;
                    }
                    Some(Sync2MobileStatus::Idle) => {
                        update_and_emit_status(app, rt, |st| {
                            st.phase = "paused_mobile_idle".to_string();
                        })
                        .await;
                        let wake_req = format!("s2_idle_wake_{}", chrono_now_ms());
                        let _ = ws_cmd
                            .send_fire_and_forget(build_sync2_wakeup_frame(&wake_req, &sync_id));
                    }
                    Some(
                        Sync2MobileStatus::Active
                        | Sync2MobileStatus::Confirmed
                        | Sync2MobileStatus::BypassConfirmed,
                    ) => {
                        confirmed_or_transferring = true;
                        update_and_emit_status(app, rt, |st| {
                            st.phase = active_phase.to_string();
                        })
                        .await;
                    }
                    Some(Sync2MobileStatus::UserReject) => {
                        *rt.active_sync_id.lock().await = None;
                        return Err("Bạn đã từ chối đồng bộ trên điện thoại.".to_string());
                    }
                    Some(Sync2MobileStatus::UserCancel) => {
                        *rt.active_sync_id.lock().await = None;
                        return Err("Quá trình đồng bộ đã bị hủy trên điện thoại.".to_string());
                    }
                    Some(Sync2MobileStatus::MasterDeviceBusy) => {
                        *rt.active_sync_id.lock().await = None;
                        return Err(
                            "Zalo trên điện thoại đang bận đồng bộ với thiết bị khác. Hãy thử lại sau."
                                .to_string(),
                        );
                    }
                    Some(Sync2MobileStatus::MasterDeviceLowStorage) => {
                        *rt.active_sync_id.lock().await = None;
                        return Err(
                            "Điện thoại không đủ dung lượng trống để đóng gói lịch sử đồng bộ."
                                .to_string(),
                        );
                    }
                    Some(Sync2MobileStatus::MasterDeviceLogout) => {
                        *rt.active_sync_id.lock().await = None;
                        return Err("Tài khoản Zalo trên điện thoại đã đăng xuất.".to_string());
                    }
                    None => {}
                }
            }
            Sync2WsEvent::Error {
                sync_id: ev_sid,
                idx,
                error_code,
            } if ev_sid == sync_id => {
                eprintln!("[teza][sync2] transfer_error idx={idx} code={error_code}");
                send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_ERROR);
                *rt.active_sync_id.lock().await = None;
                return Err(format!(
                    "Lỗi đồng bộ từ điện thoại (mã {error_code})"
                ));
            }
            Sync2WsEvent::UploadBatch {
                sync_id: ev_sid,
                idx,
                is_last,
                err,
                error_code,
                msg_url,
                batch_type,
            } if ev_sid == sync_id => {
                last_activity = tokio::time::Instant::now();
                confirmed_or_transferring = true;
                update_and_emit_status(app, rt, |st| {
                    st.phase = active_phase.to_string();
                })
                .await;

                if err != 0 || error_code != 0 {
                    send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_ERROR);
                    *rt.active_sync_id.lock().await = None;
                    return Err(format!(
                        "Gói đồng bộ #{idx} báo lỗi từ điện thoại (err={err}, code={error_code})"
                    ));
                }

                if is_last {
                    let expected = (idx.max(0) as usize).saturating_add(1);
                    expected_total_batches = Some(expected);
                }

                if !received_indices.insert(idx) {
                    // Duplicate batch notification
                    if expected_total_batches.is_some_and(|tot| received_indices.len() >= tot) {
                        send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_SYNC_SUCCESS);
                        *rt.active_sync_id.lock().await = None;
                        return Ok(());
                    }
                    continue;
                }

                if !msg_url.trim().is_empty() {
                    let raw_bytes = download_sync2_batch_bytes(sess, &msg_url)
                        .await
                        .map_err(|e| format!("Tải gói đồng bộ #{idx} thất bại: {e}"))?;

                    if !raw_bytes.is_empty() {
                        if batch_type == SYNC2_BATCH_TYPE_METADATA_EMBEDDED
                            || (crypto_session.is_none() && idx == 0)
                        {
                            let payloads = decode_sync2_batch_payloads(
                                &raw_bytes,
                                SYNC2_BATCH_TYPE_METADATA_EMBEDDED,
                                ik,
                                &ek,
                                &mut crypto_session,
                            )
                            .map_err(|e| format!("Giải mã gói đồng bộ #{idx} thất bại: {e}"))?;
                            on_payloads(payloads).await?;

                            // Drain any out-of-order message batches that arrived ahead of idx=0.
                            if crypto_session.is_some() && !pending_msg_batches.is_empty() {
                                let queued = std::mem::take(&mut pending_msg_batches);
                                for (q_idx, q_bytes) in queued {
                                    let q_payloads = decode_sync2_batch_payloads(
                                        &q_bytes,
                                        1,
                                        ik,
                                        &ek,
                                        &mut crypto_session,
                                    )
                                    .map_err(|e| {
                                        format!("Giải mã gói đồng bộ #{q_idx} thất bại: {e}")
                                    })?;
                                    on_payloads(q_payloads).await?;
                                }
                            }
                        } else if crypto_session.is_some() {
                            let payloads = decode_sync2_batch_payloads(
                                &raw_bytes,
                                batch_type,
                                ik,
                                &ek,
                                &mut crypto_session,
                            )
                            .map_err(|e| format!("Giải mã gói đồng bộ #{idx} thất bại: {e}"))?;
                            on_payloads(payloads).await?;
                        } else {
                            pending_msg_batches.insert(idx, raw_bytes);
                        }
                    }
                }

                update_and_emit_status(app, rt, |st| {
                    st.batches_done = st.batches_done.saturating_add(1);
                })
                .await;

                if expected_total_batches.is_some_and(|tot| received_indices.len() >= tot) {
                    send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_SYNC_SUCCESS);
                    *rt.active_sync_id.lock().await = None;
                    return Ok(());
                }
            }
            _ => {}
        }
    }
}

async fn resolve_missing_global_uids(
    sess: &Session,
    needed: &[String],
    global_to_uid: &mut HashMap<String, String>,
    attempted: &mut HashSet<String>,
) {
    let mut to_fetch = Vec::new();
    for raw in needed {
        let g = raw.trim();
        if g.is_empty() || g == "0" || g == "-1" || global_to_uid.contains_key(g) {
            continue;
        }
        if attempted.insert(g.to_string()) {
            to_fetch.push(g.to_string());
        }
    }
    if to_fetch.is_empty() {
        return;
    }
    for chunk in to_fetch.chunks(50) {
        if let Ok(resolved) = fetch_noise_uids_from_global(sess, chunk).await {
            for (g, u) in resolved {
                global_to_uid.insert(g, u);
            }
        }
    }
}

async fn execute_phone_sync_v2(
    app: AppHandle,
    options: PhoneSyncStartOptionsDto,
    expected_epoch: u64,
) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let rt = state.account.phone_sync.clone();

    let result: Result<(), String> = async {
        let ws_cmd = state
            .account
            .ws_cmd_tx
            .lock()
            .await
            .clone()
            .ok_or_else(|| {
                "Kết nối WebSocket Zalo chưa sẵn sàng. Vui lòng đợi trạng thái Trực tuyến rồi thử lại."
                    .to_string()
            })?;

        let sess = {
            let guard = state.session.lock().await;
            if !guard.is_authenticated() {
                return Err("Bạn chưa đăng nhập tài khoản Zalo.".to_string());
            }
            guard.clone_shallow()
        };

        let my_uid = sess.profile.uid.clone();
        let send2me_id = sess.profile.send2me_id.clone();
        let device_name = if sess.computer_name.trim().is_empty() {
            "Teza Desktop".to_string()
        } else {
            sess.computer_name.clone()
        };

        let mut ws_rx = rt.ws_events.subscribe();
        let ik = Sync2KeyPair::generate().map_err(|e| format!("Lỗi tạo khóa danh tính Sync2: {e}"))?;
        let temp_key = rt.valid_temp_key(chrono_now_ms()).await.unwrap_or_default();

        // Pre-fetch self globalId, group globalId -> (clean_gid, name, avatar), and known names.
        let self_global_id = fetch_global_uids_from_noise(&sess, std::slice::from_ref(&my_uid))
            .await
            .ok()
            .and_then(|m| m.get(&my_uid).cloned());
        let group_global_map = fetch_group_global_id_map(&sess).await.unwrap_or_default();
        let known_names = {
            let reader = state.store_reader.read().await.clone();
            tokio::task::spawn_blocking(move || reader.resolve_known_titles().unwrap_or_default())
                .await
                .unwrap_or_default()
        };

        // Phase 1: Request conversation list from mobile.
        let collected_convs = Arc::new(Mutex::new(Vec::<Sync2Conversation>::new()));
        let convs_sink = collected_convs.clone();
        let conv_queries = vec![Sync2PartitionQuery {
            partition: String::new(),
            from: 0,
            to: 9_007_199_254_740_991,
            limit: 2_147_483_647,
        }];
        let mut ussidx: u32 = 1;
        run_sync2_session(
            &app,
            &rt,
            &sess,
            &ws_cmd,
            &mut ws_rx,
            &ik,
            &temp_key,
            &device_name,
            "conversation",
            0,
            &conv_queries,
            ussidx,
            expected_epoch,
            move |payloads| {
                let sink = convs_sink.clone();
                Box::pin(async move {
                    let mut parsed_items = Vec::new();
                    for raw in payloads {
                        if let Ok(chunk) = decode_sync2_conversation_chunk(&raw) {
                            parsed_items.extend(chunk.conversations);
                        }
                    }
                    if !parsed_items.is_empty() {
                        sink.lock().await.extend(parsed_items);
                    }
                    Ok(())
                })
            },
        )
        .await?;

        // Deduplicate & sort conversations newest-first.
        let mut dedup_convs: HashMap<(i32, String), Sync2Conversation> = HashMap::new();
        for c in collected_convs.lock().await.drain(..) {
            let cid = c.conv_id.trim().to_string();
            if cid.is_empty() {
                continue;
            }
            let key = (c.conv_type, cid.clone());
            dedup_convs
                .entry(key)
                .and_modify(|cur| {
                    if c.last_ts > cur.last_ts {
                        *cur = c.clone();
                    }
                })
                .or_insert(c);
        }
        let mut convs: Vec<Sync2Conversation> = dedup_convs.into_values().collect();
        convs.sort_by_key(|c| std::cmp::Reverse(c.last_ts));
        if let Some(cap) = options.max_conversations.filter(|&n| n > 0) {
            convs.truncate(cap);
        }

        update_and_emit_status(&app, &rt, |st| {
            st.conversations_total = convs.len();
            st.phase = "syncing_messages".to_string();
        })
        .await;

        if convs.is_empty() {
            return Ok(());
        }

        // Resolve direct globalIds -> local NoiseIDs.
        let global_to_uid = Arc::new(Mutex::new(HashMap::<String, String>::new()));
        let attempted_gids = Arc::new(Mutex::new(HashSet::<String>::new()));
        let direct_gids: Vec<String> = convs
            .iter()
            .filter(|c| c.conv_type != 2)
            .map(|c| c.conv_id.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        {
            let mut g2u = global_to_uid.lock().await;
            let mut att = attempted_gids.lock().await;
            resolve_missing_global_uids(&sess, &direct_gids, &mut g2u, &mut att).await;
        }

        // Map each Sync2Conversation to `(partition, local_thread_id)` and upsert stub threads.
        let mut conv_id_to_thread_id: HashMap<String, String> = HashMap::new();
        let mut stub_threads: Vec<ThreadDto> = Vec::new();
        let mut partition_items: Vec<(String, String)> = Vec::new();
        {
            let g2u = global_to_uid.lock().await;
            let store_guard = state.store.lock().await;
            for c in &convs {
                let cid = c.conv_id.trim();
                if cid.is_empty() {
                    continue;
                }
                if c.conv_type == 2 {
                    let (base_gid, title, avatar) = group_global_map
                        .get(cid)
                        .cloned()
                        .unwrap_or_else(|| (cid.to_string(), format!("Nhóm {cid}"), String::new()));
                    let local_tid = if store_guard.get_thread_kind(&base_gid).ok().flatten().is_some()
                    {
                        base_gid.clone()
                    } else {
                        let g_pref = format!("g{base_gid}");
                        if store_guard.get_thread_kind(&g_pref).ok().flatten().is_some() {
                            g_pref
                        } else {
                            base_gid.clone()
                        }
                    };
                    conv_id_to_thread_id.insert(cid.to_string(), local_tid.clone());
                    partition_items.push((format!("group/{cid}"), local_tid.clone()));
                    stub_threads.push(ThreadDto {
                        id: local_tid,
                        title: title.clone(),
                        original_name: title,
                        alias: String::new(),
                        avatar,
                        kind: ThreadKind::Group,
                        last_preview: String::new(),
                        last_ts: normalize_ts_ms(c.last_ts as i64),
                        ..Default::default()
                    });
                } else {
                    let local_tid = g2u
                        .get(cid)
                        .cloned()
                        .unwrap_or_else(|| cid.to_string());
                    let kind = sync2_conv_type_to_thread_kind(c.conv_type, &local_tid, &send2me_id);
                    let title = if kind == ThreadKind::Cloud {
                        "Cloud của tôi (Saved Messages)".to_string()
                    } else {
                        known_names
                            .get(&local_tid)
                            .cloned()
                            .unwrap_or_else(|| local_tid.clone())
                    };
                    conv_id_to_thread_id.insert(cid.to_string(), local_tid.clone());
                    partition_items.push((format!("oneone/{cid}"), local_tid.clone()));
                    stub_threads.push(ThreadDto {
                        id: local_tid,
                        title: title.clone(),
                        original_name: title,
                        alias: String::new(),
                        avatar: String::new(),
                        kind,
                        last_preview: String::new(),
                        last_ts: normalize_ts_ms(c.last_ts as i64),
                        ..Default::default()
                    });
                }
            }
        }

        if !stub_threads.is_empty() {
            let mut store = state.store.lock().await;
            let _ = store.import_sync2_messages_chunk(&stub_threads, &[]);
        }

        // Phase 2: Request historical messages in partition groups.
        let conv_map_arc = Arc::new(conv_id_to_thread_id);
        let known_names_arc = Arc::new(known_names);
        let msg_limit = options
            .max_messages_per_conv
            .filter(|&n| n > 0)
            .map(|n| n as i64)
            .unwrap_or(2_147_483_647);

        let mut offset = 0usize;
        let mut is_first_group = true;
        while offset < partition_items.len() {
            let batch_len = if is_first_group {
                SYNC2_FIRST_PRIORITY_PARTITIONS
            } else {
                SYNC2_MESSAGE_PARTITIONS_PER_SESSION
            };
            let end = (offset + batch_len).min(partition_items.len());
            let slice = &partition_items[offset..end];
            let queries: Vec<Sync2PartitionQuery> = slice
                .iter()
                .map(|(part, _)| Sync2PartitionQuery {
                    partition: part.clone(),
                    from: 0,
                    to: 9_007_199_254_740_991,
                    limit: msg_limit,
                })
                .collect();
            let priority = if is_first_group { 0 } else { 2 };
            ussidx = ussidx.saturating_add(1);

            let app_cb = app.clone();
            let rt_cb = rt.clone();
            let sess_cb = sess.clone_shallow();
            let my_uid_cb = my_uid.clone();
            let self_gid_cb = self_global_id.clone();
            let g2u_cb = global_to_uid.clone();
            let att_cb = attempted_gids.clone();
            let conv_map_cb = conv_map_arc.clone();
            let names_cb = known_names_arc.clone();
            let store_arc_cb = state.store.clone();

            run_sync2_session(
                &app,
                &rt,
                &sess,
                &ws_cmd,
                &mut ws_rx,
                &ik,
                &temp_key,
                &device_name,
                "message",
                priority,
                &queries,
                ussidx,
                expected_epoch,
                move |payloads| {
                    let app_i = app_cb.clone();
                    let rt_i = rt_cb.clone();
                    let sess_i = sess_cb.clone_shallow();
                    let my_uid_i = my_uid_cb.clone();
                    let self_gid_i = self_gid_cb.clone();
                    let g2u_i = g2u_cb.clone();
                    let att_i = att_cb.clone();
                    let conv_map_i = conv_map_cb.clone();
                    let names_i = names_cb.clone();
                    let store_i = store_arc_cb.clone();

                    Box::pin(async move {
                        let mut decoded_chunks = Vec::new();
                        let mut unknown_senders = Vec::new();
                        for raw in payloads {
                            if let Ok(chunk) = decode_sync2_message_chunk(&raw) {
                                for part in &chunk.partitions {
                                    for m in &part.messages {
                                        if !m.sender_id.trim().is_empty() {
                                            unknown_senders.push(m.sender_id.clone());
                                        }
                                        if let Some(ref md) = m.meta {
                                            if let Some(ref q) = md.quote {
                                                if !q.owner_id.trim().is_empty() {
                                                    unknown_senders.push(q.owner_id.clone());
                                                }
                                            }
                                            for mn in &md.mentions {
                                                if !mn.uid.trim().is_empty() {
                                                    unknown_senders.push(mn.uid.clone());
                                                }
                                            }
                                        }
                                    }
                                }
                                decoded_chunks.push(chunk);
                            }
                        }

                        if !unknown_senders.is_empty() {
                            let mut g2u_guard = g2u_i.lock().await;
                            let mut att_guard = att_i.lock().await;
                            resolve_missing_global_uids(
                                &sess_i,
                                &unknown_senders,
                                &mut g2u_guard,
                                &mut att_guard,
                            )
                            .await;
                        }

                        let g2u_snap = g2u_i.lock().await.clone();
                        let mut dtos = Vec::new();
                        for chunk in &decoded_chunks {
                            for part in &chunk.partitions {
                                let raw_pid = part.id.trim();
                                let cid = raw_pid
                                    .strip_prefix("oneone/")
                                    .or_else(|| raw_pid.strip_prefix("group/"))
                                    .unwrap_or(raw_pid);
                                let tid = conv_map_i
                                    .get(cid)
                                    .or_else(|| conv_map_i.get(raw_pid))
                                    .cloned()
                                    .or_else(|| g2u_snap.get(cid).cloned())
                                    .unwrap_or_else(|| cid.to_string());
                                if tid.is_empty() {
                                    continue;
                                }
                                for m in &part.messages {
                                    if let Some(dto) = sync2_message_to_dto(
                                        m,
                                        &tid,
                                        &my_uid_i,
                                        self_gid_i.as_deref(),
                                        &g2u_snap,
                                        &names_i,
                                    ) {
                                        dtos.push(dto);
                                    }
                                }
                            }
                        }

                        let mut total_ins = 0usize;
                        let mut total_skip = 0usize;
                        for msg_chunk in dtos.chunks(SYNC2_SQLITE_CHUNK_SIZE) {
                            if rt_i.cancel_flag.load(Ordering::Acquire) {
                                return Err("CANCELLED".to_string());
                            }
                            let stats = {
                                let mut store = store_i.lock().await;
                                store
                                    .import_sync2_messages_chunk(&[], msg_chunk)
                                    .map_err(|e| format!("Lỗi lưu lịch sử vào SQLite: {e}"))?
                            };
                            total_ins += stats.inserted_messages;
                            total_skip += stats.skipped_messages;
                            tokio::task::yield_now().await;
                        }

                        if total_ins > 0 || total_skip > 0 {
                            update_and_emit_status(&app_i, &rt_i, |st| {
                                st.messages_imported = st.messages_imported.saturating_add(total_ins);
                                st.messages_skipped = st.messages_skipped.saturating_add(total_skip);
                            })
                            .await;
                        }
                        Ok(())
                    })
                },
            )
            .await?;

            offset = end;
            is_first_group = false;
            update_and_emit_status(&app, &rt, |st| {
                st.conversations_done = offset;
            })
            .await;

            // Refresh thread list incrementally right after the first priority batch finishes!
            if offset <= SYNC2_FIRST_PRIORITY_PARTITIONS {
                if let Some(st_app) = app.try_state::<AppState>() {
                    if st_app.account.current_epoch() == expected_epoch {
                        emit_core_delta(&app, &st_app.account, vec![CoreDeltaOp::ThreadsInvalidate]);
                        let _ = app.emit("core://threads-updated", ());
                    }
                }
            }
        }

        Ok(())
    }
    .await;

    if let Some(st_app) = app.try_state::<AppState>() {
        if st_app.account.current_epoch() != expected_epoch {
            return;
        }
        match result {
            Ok(()) => {
                update_and_emit_status(&app, &rt, |st| {
                    st.active = false;
                    st.phase = "done".to_string();
                    st.error_message = None;
                    st.last_sync_ts = Some(chrono_now_ms());
                })
                .await;
                emit_core_delta(&app, &st_app.account, vec![CoreDeltaOp::ThreadsInvalidate]);
                let _ = app.emit("core://threads-updated", ());
            }
            Err(err) if err == "CANCELLED" => {
                update_and_emit_status(&app, &rt, |st| {
                    st.active = false;
                    st.phase = "cancelled".to_string();
                    st.error_message = None;
                })
                .await;
            }
            Err(err) => {
                eprintln!("[teza][sync2] phone sync failed: {err}");
                update_and_emit_status(&app, &rt, |st| {
                    st.active = false;
                    st.phase = "error".to_string();
                    st.error_message = Some(err);
                })
                .await;
                // Still refresh threads if some batches imported before failure
                let imported = rt.status.lock().await.messages_imported;
                if imported > 0 {
                    emit_core_delta(&app, &st_app.account, vec![CoreDeltaOp::ThreadsInvalidate]);
                    let _ = app.emit("core://threads-updated", ());
                }
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn phone_sync_get_status(
    state: State<'_, AppState>,
) -> Result<PhoneSyncStatusDto, String> {
    Ok(state.account.phone_sync.status_snapshot().await)
}

#[tauri::command]
pub(crate) async fn phone_sync_start(
    app: AppHandle,
    state: State<'_, AppState>,
    options: Option<PhoneSyncStartOptionsDto>,
) -> Result<PhoneSyncStatusDto, String> {
    {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Vui lòng đăng nhập Zalo trước khi đồng bộ lịch sử từ điện thoại.".into());
        }
    }
    if state.account.ws_cmd_tx.lock().await.is_none() {
        return Err(
            "Kết nối WebSocket Zalo chưa sẵn sàng. Vui lòng đợi biểu tượng trực tuyến rồi thử lại."
                .into(),
        );
    }

    let rt = state.account.phone_sync.clone();
    {
        let task_guard = rt.task.lock().await;
        if task_guard.as_ref().is_some_and(|h| !h.is_finished()) {
            return Ok(rt.status_snapshot().await);
        }
    }

    rt.cancel_flag.store(false, Ordering::SeqCst);
    *rt.active_sync_id.lock().await = None;

    let has_tk = rt.valid_temp_key(chrono_now_ms()).await.is_some();
    let initial = {
        let mut st = rt.status.lock().await;
        *st = PhoneSyncStatusDto {
            active: true,
            phase: "requesting".to_string(),
            conversations_total: 0,
            conversations_done: 0,
            messages_imported: 0,
            messages_skipped: 0,
            batches_done: 0,
            error_message: None,
            has_temp_key: has_tk,
            last_sync_ts: st.last_sync_ts,
        };
        st.clone()
    };
    let _ = app.emit("core://phone-sync-status", &initial);

    let expected_epoch = state.account.current_epoch();
    let opts = options.unwrap_or_default();
    let app_bg = app.clone();
    let handle = tokio::spawn(async move {
        execute_phone_sync_v2(app_bg, opts, expected_epoch).await;
    });
    *rt.task.lock().await = Some(handle);
    Ok(initial)
}

#[tauri::command]
pub(crate) async fn phone_sync_cancel(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<PhoneSyncStatusDto, String> {
    let ws_cmd = state.account.ws_cmd_tx.lock().await.clone();
    let snapshot = state
        .account
        .phone_sync
        .cancel_active(ws_cmd.as_ref(), Some(&app))
        .await;
    Ok(snapshot)
}

#[tauri::command]
pub(crate) async fn phone_sync_detect_media_dirs() -> Result<Vec<DetectedZaloMediaDirDto>, String> {
    tokio::task::spawn_blocking(detect_local_zalo_media_dirs)
        .await
        .map_err(|e| format!("Lỗi quét thư mục Zalo PC cục bộ: {e}"))
}

#[tauri::command]
pub(crate) async fn phone_sync_pick_media_dir(
    app: AppHandle,
) -> Result<Option<String>, String> {
    let owner_hwnd = main_window_hwnd(&app);
    let picked = tokio::task::spawn_blocking(move || {
        file_dialog::pick_directory_with_title(
            owner_hwnd,
            "Chọn thư mục ảnh/tệp Zalo PC (ZaloDownloads hoặc Zalo Received Files)",
        )
    })
    .await
    .map_err(|e| format!("Hộp thoại chọn thư mục lỗi: {e}"))??;
    Ok(picked.map(|p| {
        file_dialog::normalize_os_display_path(&p)
            .to_string_lossy()
            .into_owned()
    }))
}

#[tauri::command]
pub(crate) async fn phone_sync_relink_local_media(
    app: AppHandle,
    state: State<'_, AppState>,
    dirs: Vec<String>,
) -> Result<LocalMediaRelinkProgressDto, String> {
    let clean_dirs: Vec<PathBuf> = dirs
        .into_iter()
        .map(|s| PathBuf::from(s.trim()))
        .filter(|p| !p.as_os_str().is_empty() && p.is_dir())
        .collect();
    if clean_dirs.is_empty() {
        return Err("Chưa chọn thư mục ảnh/tệp cục bộ hợp lệ nào.".into());
    }

    let running_flag = state.account.phone_sync.relink_running.clone();
    if running_flag.swap(true, Ordering::SeqCst) {
        return Err("Đang thực hiện khớp ảnh/tệp cục bộ, vui lòng đợi hoàn tất.".into());
    }
    struct ResetFlag(Arc<AtomicBool>);
    impl Drop for ResetFlag {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _guard = ResetFlag(running_flag);

    let reader = state.store_reader.read().await.clone();
    let candidates = tokio::task::spawn_blocking(move || {
        reader.list_media_messages_for_relink(200_000)
    })
    .await
    .map_err(|e| format!("Lỗi đọc danh sách media lịch sử: {e}"))?
    .map_err(|e| e.to_string())?;

    let vault = state.media_vault.read().await.clone();
    let store = state.store.clone();
    let app_for_prog = app.clone();

    let final_prog = relink_local_media_into_vault(
        &store,
        &vault,
        clean_dirs,
        candidates,
        |prog| {
            let _ = app_for_prog.emit("core://phone-relink-progress", prog);
        },
    )
    .await
    .map_err(|e| e.to_string())?;

    if final_prog.relinked > 0 {
        state.gdrive.notify_sync();
    }
    Ok(final_prog)
}
