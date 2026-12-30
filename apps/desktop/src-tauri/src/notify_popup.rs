use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tokio::sync::Mutex;

use crate::webview_memory;
use crate::{
    compute_notify_position_for_size, compute_notify_shake_offsets,
    compute_toast_stack_logical_size, NotifyToastPayload,
};

pub const NOTIFY_WINDOW_LABEL: &str = "teza-notify";
pub const NOTIFY_STACK_EVENT: &str = "core://notify-stack";
pub const NOTIFY_HANDOFF_EVENT: &str = "core://notify-handoff";
pub const MIN_POPUP_TOASTS: usize = 1;
pub const DEFAULT_POPUP_TOASTS: usize = 3;
pub const MAX_POPUP_TOASTS: usize = 5;
pub const MIN_TOAST_DURATION_MS: u64 = 2_500;
pub const MAX_TOAST_DURATION_MS: u64 = 15_000;
pub const WATCHDOG_GRACE_MS: u64 = 3_000;
pub const HOVER_RESUME_GRACE_MS: u64 = 1_200;
pub const HOVER_MAX_HOLD_MS: u64 = 15_000;
#[cfg(target_os = "windows")]
const MAIN_THREAD_OP_TIMEOUT_MS: u64 = 1_500;
const DESTROY_WAIT_TIMEOUT_MS: u64 = 400;
const DESTROY_POLL_INTERVAL_MS: u64 = 15;
const SHOW_TIMEOUT_ERR_MSG: &str = "notify popup show timed out on UI thread";

pub const WIN32_WS_EX_TOPMOST: isize = 0x0000_0008;
pub const WIN32_WS_EX_TOOLWINDOW: isize = 0x0000_0080;
pub const WIN32_WS_EX_APPWINDOW: isize = 0x0004_0000;
pub const WIN32_WS_EX_NOACTIVATE: isize = 0x0800_0000;
pub const WIN32_SW_HIDE: i32 = 0;
pub const WIN32_SW_SHOWNOACTIVATE: i32 = 4;
pub const WIN32_SWP_NOSIZE: u32 = 0x0001;
pub const WIN32_SWP_NOMOVE: u32 = 0x0002;
pub const WIN32_SWP_NOACTIVATE: u32 = 0x0010;
pub const WIN32_SWP_FRAMECHANGED: u32 = 0x0020;
pub const WIN32_SWP_SHOWWINDOW: u32 = 0x0040;
pub const WIN32_SWP_ASYNCWINDOWPOS: u32 = 0x4000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NotifyPopupItem {
    pub id: String,
    pub key: String,
    pub thread_id: String,
    pub title: String,
    pub body: String,
    pub avatar: String,
    pub theme: String,
    pub position: String,
    pub duration_ms: u64,
    pub count: u32,
    #[serde(default)]
    pub is_buzz: bool,
    #[serde(default)]
    pub buzz_streak: u32,
    #[serde(default)]
    pub full_screen_buzz: bool,
    #[serde(default)]
    pub buzz_pulse: u32,
    pub updated_at_ms: u64,
    pub expires_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub last_msg_id: Option<String>,
}

impl NotifyPopupItem {
    pub fn to_payload(&self) -> NotifyToastPayload {
        NotifyToastPayload {
            thread_id: self.thread_id.clone(),
            title: self.title.clone(),
            body: self.body.clone(),
            avatar: self.avatar.clone(),
            theme: self.theme.clone(),
            position: self.position.clone(),
            duration_ms: self.duration_ms,
            is_buzz: self.is_buzz,
            buzz_streak: self.buzz_streak,
            full_screen_buzz: self.full_screen_buzz,
            msg_id: self.last_msg_id.clone(),
            max_visible: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct NotifyPopupStackState {
    pub position: String,
    pub theme: String,
    pub items: Vec<NotifyPopupItem>,
}

pub fn apply_non_activating_popup_ex_style(ex_style: isize) -> isize {
    (ex_style | WIN32_WS_EX_NOACTIVATE | WIN32_WS_EX_TOOLWINDOW | WIN32_WS_EX_TOPMOST)
        & !WIN32_WS_EX_APPWINDOW
}

pub fn popup_frame_sync_swp_flags() -> u32 {
    WIN32_SWP_NOACTIVATE | WIN32_SWP_NOSIZE | WIN32_SWP_FRAMECHANGED
}

pub fn popup_reveal_swp_flags() -> u32 {
    WIN32_SWP_NOACTIVATE | WIN32_SWP_SHOWWINDOW | WIN32_SWP_NOSIZE
}

pub fn popup_hide_swp_flags() -> u32 {
    WIN32_SWP_NOACTIVATE | WIN32_SWP_NOMOVE | WIN32_SWP_NOSIZE
}

pub fn popup_force_hide_async_swp_flags() -> u32 {
    popup_hide_swp_flags() | WIN32_SWP_ASYNCWINDOWPOS
}

pub fn should_recreate_popup_after_show_error(reused_existing: bool, err: &str) -> bool {
    reused_existing && !err.contains(SHOW_TIMEOUT_ERR_MSG)
}

pub fn clamp_toast_duration_ms(duration_ms: u64) -> u64 {
    duration_ms.clamp(MIN_TOAST_DURATION_MS, MAX_TOAST_DURATION_MS)
}

pub fn clamp_max_visible(max_visible: Option<usize>) -> usize {
    max_visible
        .unwrap_or(DEFAULT_POPUP_TOASTS)
        .clamp(MIN_POPUP_TOASTS, MAX_POPUP_TOASTS)
}

pub fn trim_stack_to_limit(items: &mut Vec<NotifyPopupItem>, max_items: usize) -> bool {
    let limit = max_items.clamp(MIN_POPUP_TOASTS, MAX_POPUP_TOASTS);
    let before = items.len();
    while items.len() > limit {
        let mut drop_idx = 0usize;
        for i in 1..items.len() {
            if items[i].updated_at_ms < items[drop_idx].updated_at_ms {
                drop_idx = i;
            }
        }
        items.remove(drop_idx);
    }
    items.len() != before
}

pub fn trim_stack_to_work_area_height(
    items: &mut Vec<NotifyPopupItem>,
    work_h: u32,
    scale: f64,
) -> bool {
    if items.len() <= 1 || work_h == 0 {
        return false;
    }
    let max_logical_h = ((work_h as f64) / scale.max(0.5)) * 0.85;
    let before = items.len();
    while items.len() > 1 {
        let bodies: Vec<&str> = items.iter().map(|i| i.body.as_str()).collect();
        let (_, logical_h) = compute_toast_stack_logical_size(&bodies);
        if logical_h <= max_logical_h {
            break;
        }
        let mut drop_idx = 0usize;
        for i in 1..items.len() {
            if items[i].updated_at_ms < items[drop_idx].updated_at_ms {
                drop_idx = i;
            }
        }
        items.remove(drop_idx);
    }
    items.len() != before
}

pub fn compute_watchdog_duration_ms(clamped_duration_ms: u64) -> u64 {
    clamped_duration_ms.saturating_add(WATCHDOG_GRACE_MS)
}

pub fn should_shake_popup(payload: &NotifyToastPayload) -> bool {
    payload.is_buzz && !payload.full_screen_buzz && payload.buzz_streak < 3
}

pub fn compute_physical_toast_size(
    logical_w: f64,
    logical_h: f64,
    work_w: u32,
    work_h: u32,
    scale: f64,
) -> (u32, u32) {
    let safe_scale = scale.max(0.5);
    let pw = ((logical_w * safe_scale).round() as u32).clamp(1, work_w.max(1));
    let ph = ((logical_h * safe_scale).round() as u32).clamp(1, work_h.max(1));
    (pw, ph)
}

pub fn should_destroy_after_hide(hide_succeeded: bool, visible_after_hide: Option<bool>) -> bool {
    !hide_succeeded || visible_after_hide.unwrap_or(true)
}

pub fn notify_item_key(thread_id: &str) -> String {
    let trimmed = thread_id.trim();
    if trimmed.is_empty() {
        "__locked__".to_string()
    } else {
        trimmed.to_string()
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_msg_id(msg_id: Option<&str>) -> Option<String> {
    msg_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

pub fn merge_stack_item(
    items: &mut Vec<NotifyPopupItem>,
    next_seq: &mut u64,
    payload: NotifyToastPayload,
    now_ms: u64,
    max_items: usize,
) {
    let limit = max_items.clamp(MIN_POPUP_TOASTS, MAX_POPUP_TOASTS);
    let key = notify_item_key(&payload.thread_id);
    let duration_ms = clamp_toast_duration_ms(payload.duration_ms);
    let msg_id = normalize_msg_id(payload.msg_id.as_deref());
    let expires_at_ms = now_ms.saturating_add(duration_ms);

    if let Some(existing) = items.iter_mut().find(|item| item.key == key) {
        let same_msg = msg_id.is_some() && existing.last_msg_id == msg_id;
        existing.thread_id = payload.thread_id;
        existing.title = payload.title;
        existing.body = payload.body;
        existing.avatar = payload.avatar;
        existing.theme = payload.theme;
        existing.position = payload.position;
        existing.duration_ms = duration_ms;
        if !same_msg {
            existing.count = existing.count.saturating_add(1);
        }
        existing.is_buzz = payload.is_buzz || existing.is_buzz;
        if payload.is_buzz {
            existing.buzz_streak = existing.buzz_streak.max(payload.buzz_streak.max(1));
            existing.buzz_pulse = existing.buzz_pulse.saturating_add(1);
        }
        existing.full_screen_buzz = payload.full_screen_buzz;
        existing.updated_at_ms = now_ms;
        existing.expires_at_ms = expires_at_ms;
        if msg_id.is_some() {
            existing.last_msg_id = msg_id;
        }
    } else {
        *next_seq = next_seq.saturating_add(1);
        let id = format!("{key}@{now_ms}#{}", *next_seq);
        items.push(NotifyPopupItem {
            id,
            key,
            thread_id: payload.thread_id,
            title: payload.title,
            body: payload.body,
            avatar: payload.avatar,
            theme: payload.theme,
            position: payload.position,
            duration_ms,
            count: 1,
            is_buzz: payload.is_buzz,
            buzz_streak: if payload.is_buzz {
                payload.buzz_streak.max(1)
            } else {
                payload.buzz_streak
            },
            full_screen_buzz: payload.full_screen_buzz,
            buzz_pulse: if payload.is_buzz { 1 } else { 0 },
            updated_at_ms: now_ms,
            expires_at_ms,
            last_msg_id: msg_id,
        });
    }

    trim_stack_to_limit(items, limit);
}

pub fn prune_expired_items(items: &mut Vec<NotifyPopupItem>, now_ms: u64) -> bool {
    let before = items.len();
    items.retain(|item| item.expires_at_ms > now_ms);
    items.len() != before
}

pub fn extend_items_after_hover(items: &mut [NotifyPopupItem], now_ms: u64, grace_ms: u64) {
    let floor = now_ms.saturating_add(grace_ms);
    for item in items.iter_mut() {
        if item.expires_at_ms < floor {
            item.expires_at_ms = floor;
        }
    }
}

pub fn next_expiry_delay_ms(
    items: &[NotifyPopupItem],
    now_ms: u64,
    hovering: bool,
    hover_started_at_ms: Option<u64>,
) -> Option<u64> {
    if items.is_empty() {
        return None;
    }
    if hovering {
        let started = hover_started_at_ms.unwrap_or(now_ms);
        let cap = started.saturating_add(HOVER_MAX_HOLD_MS);
        return Some(cap.saturating_sub(now_ms));
    }
    let earliest = items.iter().map(|i| i.expires_at_ms).min()?;
    Some(earliest.saturating_sub(now_ms))
}

pub fn latest_expiry_delay_ms(items: &[NotifyPopupItem], now_ms: u64) -> Option<u64> {
    let latest = items.iter().map(|i| i.expires_at_ms).max()?;
    Some(latest.saturating_sub(now_ms))
}

#[derive(Debug, Clone)]
struct PopupStackInternal {
    items: Vec<NotifyPopupItem>,
    position: String,
    theme: String,
    max_visible: usize,
    hovering: bool,
    hover_started_at_ms: Option<u64>,
    next_item_seq: u64,
}

impl Default for PopupStackInternal {
    fn default() -> Self {
        Self {
            items: Vec::new(),
            position: "bottom-right".to_string(),
            theme: "zalo-light".to_string(),
            max_visible: DEFAULT_POPUP_TOASTS,
            hovering: false,
            hover_started_at_ms: None,
            next_item_seq: 0,
        }
    }
}

impl PopupStackInternal {
    fn snapshot(&self) -> NotifyPopupStackState {
        NotifyPopupStackState {
            position: self.position.clone(),
            theme: self.theme.clone(),
            items: self.items.clone(),
        }
    }

    fn clear(&mut self) {
        self.items.clear();
        self.hovering = false;
        self.hover_started_at_ms = None;
    }
}

struct ShownPopupMeta {
    generation: u64,
    work_x: i32,
    work_y: i32,
    work_w: u32,
    work_h: u32,
    scale: f64,
    px: i32,
    py: i32,
    actual_w: u32,
    actual_h: u32,
}

#[derive(Debug, Clone)]
pub struct NotifyPopupController {
    op_lock: Arc<Mutex<()>>,
    generation: Arc<AtomicU64>,
    stack: Arc<Mutex<PopupStackInternal>>,
    active_window_id: Arc<AtomicU64>,
}

impl Default for NotifyPopupController {
    fn default() -> Self {
        Self::new()
    }
}

impl NotifyPopupController {
    pub fn new() -> Self {
        Self {
            op_lock: Arc::new(Mutex::new(())),
            generation: Arc::new(AtomicU64::new(0)),
            stack: Arc::new(Mutex::new(PopupStackInternal::default())),
            active_window_id: Arc::new(AtomicU64::new(0)),
        }
    }

    fn begin_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn current_generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    fn is_generation_current(&self, expected_gen: u64) -> bool {
        self.current_generation() == expected_gen
    }

    fn next_window_instance_id(&self) -> u64 {
        self.active_window_id.fetch_add(1, Ordering::SeqCst) + 1
    }

    async fn clear_stack(&self) {
        self.stack.lock().await.clear();
    }

    async fn invalidate_and_clear_stack(&self) -> u64 {
        let next_gen = self.begin_generation();
        self.clear_stack().await;
        next_gen
    }

    #[cfg(test)]
    async fn stage_pending(&self, payload: NotifyToastPayload) {
        let mut st = self.stack.lock().await;
        st.clear();
        st.position = payload.position.clone();
        st.theme = payload.theme.clone();
        let now_ms = now_epoch_ms();
        let mut seq = st.next_item_seq;
        merge_stack_item(&mut st.items, &mut seq, payload, now_ms, MAX_POPUP_TOASTS);
        st.next_item_seq = seq;
    }

    #[cfg(test)]
    async fn clear_pending_if_generation(&self, expected_gen: u64) -> bool {
        let mut st = self.stack.lock().await;
        if self.is_generation_current(expected_gen) {
            st.clear();
            true
        } else {
            false
        }
    }

    #[cfg(test)]
    async fn serialized_hide_if_generation<F>(&self, expected_gen: u64, hide_fn: F) -> bool
    where
        F: FnOnce(),
    {
        self.serialized_hide_if_generation_async(expected_gen, || async move {
            hide_fn();
        })
        .await
    }

    async fn serialized_hide_if_generation_async<F, Fut>(
        &self,
        expected_gen: u64,
        hide_fn: F,
    ) -> bool
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = ()>,
    {
        let _op = self.op_lock.lock().await;
        if !self.is_generation_current(expected_gen) {
            return false;
        }
        self.clear_stack().await;
        hide_fn().await;
        true
    }

    #[cfg(test)]
    async fn serialized_dismiss<F>(&self, hide_fn: F) -> u64
    where
        F: FnOnce(),
    {
        self.serialized_dismiss_async(|| async move {
            hide_fn();
        })
        .await
    }

    async fn serialized_dismiss_async<F, Fut>(&self, hide_fn: F) -> u64
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = ()>,
    {
        let _op = self.op_lock.lock().await;
        let next_gen = self.invalidate_and_clear_stack().await;
        hide_fn().await;
        next_gen
    }

    pub async fn get_current(&self) -> Option<NotifyToastPayload> {
        let st = self.stack.lock().await;
        st.items.last().map(NotifyPopupItem::to_payload)
    }

    pub async fn get_stack(&self) -> NotifyPopupStackState {
        self.stack.lock().await.snapshot()
    }

    async fn sync_window_for_stack_locked(
        &self,
        app: &AppHandle,
        generation: u64,
        snapshot: &NotifyPopupStackState,
    ) -> Result<Option<ShownPopupMeta>, String> {
        if snapshot.items.is_empty() {
            hide_or_destroy_window(app).await;
            return Ok(None);
        }

        let target_mon = app
            .get_window("main")
            .filter(|m| m.is_visible().unwrap_or(false) && !m.is_minimized().unwrap_or(false))
            .and_then(|m| m.current_monitor().ok().flatten())
            .or_else(|| app.primary_monitor().ok().flatten());

        let (work_x, work_y, work_w, work_h, scale) = target_mon
            .map(|mon| {
                let work = mon.work_area();
                (
                    work.position.x,
                    work.position.y,
                    work.size.width,
                    work.size.height,
                    mon.scale_factor().max(0.5),
                )
            })
            .unwrap_or((0, 0, 1920, 1040, 1.0));

        let mut effective_snapshot = snapshot.clone();
        if trim_stack_to_work_area_height(&mut effective_snapshot.items, work_h, scale) {
            let mut st = self.stack.lock().await;
            st.items = effective_snapshot.items.clone();
        }
        let bodies: Vec<&str> = effective_snapshot
            .items
            .iter()
            .map(|i| i.body.as_str())
            .collect();
        let (logical_w, logical_h) = compute_toast_stack_logical_size(&bodies);
        let (pw, ph) = compute_physical_toast_size(logical_w, logical_h, work_w, work_h, scale);
        let (est_x, est_y) = compute_notify_position_for_size(
            work_x,
            work_y,
            work_w,
            work_h,
            pw,
            ph,
            scale,
            &effective_snapshot.position,
        );

        let mut attempt: u8 = 0;
        let (px, py, actual_w, actual_h) = loop {
            let (win, reused_existing) =
                if let Some(existing) = app.get_webview_window(NOTIFY_WINDOW_LABEL) {
                    (existing, true)
                } else {
                    let built = match self.build_popup_window(
                        app,
                        logical_w,
                        logical_h,
                        est_x,
                        est_y,
                        scale,
                    ) {
                        Ok(w) => w,
                        Err(err) => {
                            self.invalidate_and_clear_stack().await;
                            return Err(err);
                        }
                    };
                    (built, false)
                };

            if !self.is_generation_current(generation) {
                return Ok(None);
            }

            let _ = win.set_shadow(false);
            webview_memory::set_window_low_memory(&win, false);
            let _ = win.set_focusable(false);
            let _ = win.set_position(PhysicalPosition::new(est_x, est_y));
            let _ = win.set_size(PhysicalSize::new(pw, ph));
            let (actual_w, actual_h) = win
                .outer_size()
                .ok()
                .filter(|s| s.width > 0 && s.height > 0)
                .map(|s| (s.width, s.height))
                .unwrap_or((pw, ph));
            let (px, py) = compute_notify_position_for_size(
                work_x,
                work_y,
                work_w,
                work_h,
                actual_w,
                actual_h,
                scale,
                &snapshot.position,
            );
            let _ = win.set_position(PhysicalPosition::new(px, py));
            #[cfg(not(target_os = "windows"))]
            let _ = win.set_always_on_top(true);
            let _ = win.set_ignore_cursor_events(false);

            if !self.is_generation_current(generation) {
                return Ok(None);
            }

            let _ = app.emit_to(NOTIFY_WINDOW_LABEL, NOTIFY_STACK_EVENT, &effective_snapshot);
            match show_popup_window(&win, px, py, self.generation.clone(), generation).await {
                Ok(()) => break (px, py, actual_w, actual_h),
                Err(err) => {
                    if attempt == 0 && should_recreate_popup_after_show_error(reused_existing, &err)
                    {
                        attempt = 1;
                        let _ = self.next_window_instance_id();
                        force_destroy_webview_window_async(app, &win).await;
                        if !self.is_generation_current(generation) {
                            return Ok(None);
                        }
                        continue;
                    }
                    self.invalidate_and_clear_stack().await;
                    force_destroy_webview_window_async(app, &win).await;
                    return Err(err);
                }
            }
        };

        Ok(Some(ShownPopupMeta {
            generation,
            work_x,
            work_y,
            work_w,
            work_h,
            scale,
            px,
            py,
            actual_w,
            actual_h,
        }))
    }

    fn spawn_expiry_timers(
        &self,
        app: &AppHandle,
        generation: u64,
        next_delay_ms: Option<u64>,
        watchdog_delay_ms: Option<u64>,
    ) {
        if let Some(delay_ms) = next_delay_ms {
            let ctrl_tick = self.clone();
            let app_tick = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                ctrl_tick.handle_expiry_tick(&app_tick, generation).await;
            });
        }
        if let Some(wd_ms) = watchdog_delay_ms {
            let ctrl_wd = self.clone();
            let app_wd = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(wd_ms)).await;
                let _ = ctrl_wd
                    .serialized_hide_if_generation_async(generation, || async {
                        watchdog_ensure_hidden_or_destroyed(&app_wd).await;
                    })
                    .await;
            });
        }
    }

    async fn compute_timer_delays(&self, now_ms: u64) -> (Option<u64>, Option<u64>) {
        let st = self.stack.lock().await;
        if st.items.is_empty() {
            return (None, None);
        }
        let next_ms = next_expiry_delay_ms(&st.items, now_ms, st.hovering, st.hover_started_at_ms);
        let wd_ms = if st.hovering {
            None
        } else {
            latest_expiry_delay_ms(&st.items, now_ms).map(compute_watchdog_duration_ms)
        };
        (next_ms, wd_ms)
    }

    async fn handle_expiry_tick(&self, app: &AppHandle, expected_gen: u64) {
        let (next_gen, next_delay, wd_delay) = {
            let _op = self.op_lock.lock().await;
            if !self.is_generation_current(expected_gen) {
                return;
            }
            let now_ms = now_epoch_ms();
            let snapshot = {
                let mut st = self.stack.lock().await;
                if st.hovering {
                    let started = st.hover_started_at_ms.unwrap_or(now_ms);
                    if now_ms.saturating_sub(started) < HOVER_MAX_HOLD_MS {
                        let remaining = started
                            .saturating_add(HOVER_MAX_HOLD_MS)
                            .saturating_sub(now_ms)
                            .max(50);
                        let gen_next = self.begin_generation();
                        drop(st);
                        self.spawn_expiry_timers(app, gen_next, Some(remaining), None);
                        return;
                    }
                    st.hovering = false;
                    st.hover_started_at_ms = None;
                }
                prune_expired_items(&mut st.items, now_ms);
                if st.items.is_empty() {
                    st.clear();
                }
                st.snapshot()
            };

            if snapshot.items.is_empty() {
                hide_or_destroy_window(app).await;
                return;
            }

            let next_gen = self.begin_generation();
            let _ = self
                .sync_window_for_stack_locked(app, next_gen, &snapshot)
                .await;
            let (next_delay, wd_delay) = self.compute_timer_delays(now_ms).await;
            (next_gen, next_delay, wd_delay)
        };
        self.spawn_expiry_timers(app, next_gen, next_delay, wd_delay);
    }

    pub async fn show_popup(
        &self,
        app: &AppHandle,
        payload: NotifyToastPayload,
    ) -> Result<(), String> {
        let should_shake = should_shake_popup(&payload);
        let (meta, next_delay, wd_delay) = {
            let _op = self.op_lock.lock().await;
            let generation = self.begin_generation();
            let now_ms = now_epoch_ms();

            let snapshot = {
                let mut st = self.stack.lock().await;
                st.position = payload.position.clone();
                st.theme = payload.theme.clone();
                if let Some(limit) = payload.max_visible {
                    st.max_visible = clamp_max_visible(Some(limit));
                }
                let max_visible = st.max_visible;
                let mut seq = st.next_item_seq;
                merge_stack_item(&mut st.items, &mut seq, payload, now_ms, max_visible);
                st.next_item_seq = seq;
                st.snapshot()
            };

            let meta = self
                .sync_window_for_stack_locked(app, generation, &snapshot)
                .await?;
            let (next_delay, wd_delay) = self.compute_timer_delays(now_ms).await;
            (meta, next_delay, wd_delay)
        };

        let Some(meta) = meta else {
            return Ok(());
        };

        if should_shake {
            let ctrl_shake = self.clone();
            let app_shake = app.clone();
            let max_x = meta.work_x + (meta.work_w as i32 - meta.actual_w as i32).max(0);
            let max_y = meta.work_y + (meta.work_h as i32 - meta.actual_h as i32).max(0);
            let offsets = compute_notify_shake_offsets(meta.scale);
            let shake_gen = meta.generation;
            let base_x = meta.px;
            let base_y = meta.py;
            let min_x = meta.work_x;
            let min_y = meta.work_y;
            tauri::async_runtime::spawn(async move {
                for (dx, dy) in offsets {
                    if !ctrl_shake.is_generation_current(shake_gen) {
                        return;
                    }
                    if let Ok(_op) = ctrl_shake.op_lock.try_lock() {
                        if !ctrl_shake.is_generation_current(shake_gen) {
                            return;
                        }
                        if let Some(w) = app_shake.get_webview_window(NOTIFY_WINDOW_LABEL) {
                            if !w.is_visible().unwrap_or(false) {
                                return;
                            }
                            let sx = (base_x + dx).clamp(min_x, max_x);
                            let sy = (base_y + dy).clamp(min_y, max_y);
                            let _ = w.set_position(PhysicalPosition::new(sx, sy));
                        } else {
                            return;
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(28)).await;
                }
                let _op = ctrl_shake.op_lock.lock().await;
                if !ctrl_shake.is_generation_current(shake_gen) {
                    return;
                }
                if let Some(w) = app_shake.get_webview_window(NOTIFY_WINDOW_LABEL) {
                    if w.is_visible().unwrap_or(false) {
                        let _ = w.set_position(PhysicalPosition::new(base_x, base_y));
                    }
                }
            });
        }

        self.spawn_expiry_timers(app, meta.generation, next_delay, wd_delay);
        Ok(())
    }

    pub async fn dismiss_popup(
        &self,
        app: &AppHandle,
        item_id: Option<String>,
    ) -> Result<(), String> {
        let Some(target_id) = item_id.filter(|s| !s.trim().is_empty()) else {
            let _ = self
                .serialized_dismiss_async(|| async {
                    hide_or_destroy_window(app).await;
                })
                .await;
            return Ok(());
        };

        let (next_gen, next_delay, wd_delay) = {
            let _op = self.op_lock.lock().await;
            let next_gen = self.begin_generation();
            let now_ms = now_epoch_ms();
            let snapshot = {
                let mut st = self.stack.lock().await;
                st.items
                    .retain(|item| item.id != target_id && item.key != target_id);
                if st.items.is_empty() {
                    st.clear();
                }
                st.snapshot()
            };

            if snapshot.items.is_empty() {
                hide_or_destroy_window(app).await;
                return Ok(());
            }

            let _ = self
                .sync_window_for_stack_locked(app, next_gen, &snapshot)
                .await;
            let (next_delay, wd_delay) = self.compute_timer_delays(now_ms).await;
            (next_gen, next_delay, wd_delay)
        };
        self.spawn_expiry_timers(app, next_gen, next_delay, wd_delay);
        Ok(())
    }

    pub async fn dismiss_thread(&self, app: &AppHandle, thread_id: String) -> Result<(), String> {
        let tid = thread_id.trim().to_string();
        if tid.is_empty() {
            return Ok(());
        }
        let (next_gen, next_delay, wd_delay) = {
            let _op = self.op_lock.lock().await;
            let now_ms = now_epoch_ms();
            let (removed, snapshot) = {
                let mut st = self.stack.lock().await;
                let before = st.items.len();
                st.items
                    .retain(|item| item.thread_id != tid && item.key != tid);
                let removed = st.items.len() != before;
                if st.items.is_empty() {
                    st.clear();
                }
                (removed, st.snapshot())
            };
            if !removed {
                return Ok(());
            }
            let next_gen = self.begin_generation();
            if snapshot.items.is_empty() {
                hide_or_destroy_window(app).await;
                return Ok(());
            }
            let _ = self
                .sync_window_for_stack_locked(app, next_gen, &snapshot)
                .await;
            let (next_delay, wd_delay) = self.compute_timer_delays(now_ms).await;
            (next_gen, next_delay, wd_delay)
        };
        self.spawn_expiry_timers(app, next_gen, next_delay, wd_delay);
        Ok(())
    }

    pub async fn set_max_visible(
        &self,
        app: &AppHandle,
        max_visible: usize,
    ) -> Result<(), String> {
        let clamped = clamp_max_visible(Some(max_visible));
        let (next_gen, next_delay, wd_delay) = {
            let _op = self.op_lock.lock().await;
            let now_ms = now_epoch_ms();
            let (trimmed, snapshot) = {
                let mut st = self.stack.lock().await;
                st.max_visible = clamped;
                let trimmed = trim_stack_to_limit(&mut st.items, clamped);
                (trimmed, st.snapshot())
            };
            if !trimmed {
                return Ok(());
            }
            let next_gen = self.begin_generation();
            let _ = self
                .sync_window_for_stack_locked(app, next_gen, &snapshot)
                .await;
            let (next_delay, wd_delay) = self.compute_timer_delays(now_ms).await;
            (next_gen, next_delay, wd_delay)
        };
        self.spawn_expiry_timers(app, next_gen, next_delay, wd_delay);
        Ok(())
    }

    pub async fn set_hover(&self, app: &AppHandle, hovering: bool) -> Result<(), String> {
        let (next_gen, next_delay, wd_delay) = {
            let _op = self.op_lock.lock().await;
            let now_ms = now_epoch_ms();
            let changed = {
                let mut st = self.stack.lock().await;
                if st.items.is_empty() || st.hovering == hovering {
                    false
                } else {
                    st.hovering = hovering;
                    if hovering {
                        st.hover_started_at_ms = Some(now_ms);
                    } else {
                        st.hover_started_at_ms = None;
                        extend_items_after_hover(&mut st.items, now_ms, HOVER_RESUME_GRACE_MS);
                    }
                    true
                }
            };
            if !changed {
                return Ok(());
            }
            let next_gen = self.begin_generation();
            let (next_delay, wd_delay) = self.compute_timer_delays(now_ms).await;
            (next_gen, next_delay, wd_delay)
        };
        self.spawn_expiry_timers(app, next_gen, next_delay, wd_delay);
        Ok(())
    }

    pub async fn click_popup(
        &self,
        app: &AppHandle,
        thread_id: String,
        item_id: Option<String>,
    ) -> Result<(), String> {
        let handoff: Vec<NotifyToastPayload> = {
            let _op = self.op_lock.lock().await;
            let _ = self.begin_generation();
            let now_ms = now_epoch_ms();
            let remaining = {
                let mut st = self.stack.lock().await;
                let clicked_id = item_id.as_deref().unwrap_or("");
                let out: Vec<NotifyToastPayload> = st
                    .items
                    .iter()
                    .filter(|item| {
                        let same_id = !clicked_id.is_empty() && item.id == clicked_id;
                        let same_thread = !thread_id.is_empty() && item.thread_id == thread_id;
                        !same_id && !same_thread && item.expires_at_ms > now_ms
                    })
                    .map(|item| {
                        let mut p = item.to_payload();
                        p.duration_ms = item
                            .expires_at_ms
                            .saturating_sub(now_ms)
                            .clamp(MIN_TOAST_DURATION_MS, MAX_TOAST_DURATION_MS);
                        p
                    })
                    .collect();
                st.clear();
                out
            };
            hide_or_destroy_window(app).await;
            remaining
        };

        if let Some(main_win) = app.get_window("main") {
            let _ = main_win.show();
            let _ = main_win.unminimize();
            let _ = main_win.set_focus();
        }
        webview_memory::apply_main_window_active_memory_profile(app);
        let _ = app.emit_to("main", "core://open-thread", thread_id);
        if !handoff.is_empty() {
            let _ = app.emit_to("main", NOTIFY_HANDOFF_EVENT, &handoff);
        }
        Ok(())
    }

    fn build_popup_window(
        &self,
        app: &AppHandle,
        logical_w: f64,
        logical_h: f64,
        est_x: i32,
        est_y: i32,
        scale: f64,
    ) -> Result<WebviewWindow, String> {
        let window_id = self.next_window_instance_id();
        let built = WebviewWindowBuilder::new(
            app,
            NOTIFY_WINDOW_LABEL,
            WebviewUrl::App("index.html?view=notify".into()),
        )
        .title("Teza Notification")
        .inner_size(logical_w, logical_h)
        .position(est_x as f64 / scale, est_y as f64 / scale)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .build()
        .map_err(|err| err.to_string())?;
        #[cfg(target_os = "windows")]
        win32::ensure_non_activating_style(&built);
        attach_close_cleanup_handler(
            &built,
            window_id,
            self.active_window_id.clone(),
            self.generation.clone(),
            self.stack.clone(),
        );
        Ok(built)
    }

    pub async fn force_close_popup(&self, app: &AppHandle) {
        let _ = self
            .serialized_dismiss_async(|| async {
                force_destroy_window_async(app).await;
            })
            .await;
    }
}

pub async fn force_hide_or_destroy(app: &AppHandle, ctrl: &NotifyPopupController) {
    ctrl.force_close_popup(app).await;
}

#[allow(dead_code)]
pub fn force_destroy_sync(app: &AppHandle, ctrl: &NotifyPopupController) {
    ctrl.begin_generation();
    if let Ok(mut st) = ctrl.stack.try_lock() {
        st.clear();
    }
    force_destroy_window(app);
}

fn attach_close_cleanup_handler(
    win: &WebviewWindow,
    my_window_id: u64,
    active_window_id: Arc<AtomicU64>,
    gen_ev: Arc<AtomicU64>,
    stack_ev: Arc<Mutex<PopupStackInternal>>,
) {
    win.on_window_event(move |event| {
        if !matches!(
            event,
            WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
        ) {
            return;
        }
        if active_window_id.load(Ordering::SeqCst) != my_window_id {
            return;
        }
        let next_gen = gen_ev.fetch_add(1, Ordering::SeqCst) + 1;
        if let Ok(mut guard) = stack_ev.try_lock() {
            if active_window_id.load(Ordering::SeqCst) == my_window_id
                && gen_ev.load(Ordering::SeqCst) == next_gen
            {
                guard.clear();
            }
        } else {
            let stack_clear = stack_ev.clone();
            let gen_clear = gen_ev.clone();
            let active_id_clear = active_window_id.clone();
            tauri::async_runtime::spawn(async move {
                let mut guard = stack_clear.lock().await;
                if active_id_clear.load(Ordering::SeqCst) == my_window_id
                    && gen_clear.load(Ordering::SeqCst) == next_gen
                {
                    guard.clear();
                }
            });
        }
    });
}

#[cfg(target_os = "windows")]
mod win32 {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use tauri::WebviewWindow;

    use super::{
        apply_non_activating_popup_ex_style, popup_force_hide_async_swp_flags,
        popup_frame_sync_swp_flags, popup_hide_swp_flags, popup_reveal_swp_flags,
        MAIN_THREAD_OP_TIMEOUT_MS, SHOW_TIMEOUT_ERR_MSG, WIN32_SW_HIDE, WIN32_SW_SHOWNOACTIVATE,
    };

    const GWL_EXSTYLE: i32 = -20;
    const HWND_TOPMOST: *mut c_void = -1isize as *mut c_void;
    const HWND_NOTOPMOST: *mut c_void = -2isize as *mut c_void;

    #[link(name = "user32")]
    extern "system" {
        #[cfg(target_pointer_width = "64")]
        fn GetWindowLongPtrW(hwnd: *mut c_void, index: i32) -> isize;
        #[cfg(target_pointer_width = "64")]
        fn SetWindowLongPtrW(hwnd: *mut c_void, index: i32, new_long: isize) -> isize;
        #[cfg(target_pointer_width = "32")]
        fn GetWindowLongW(hwnd: *mut c_void, index: i32) -> i32;
        #[cfg(target_pointer_width = "32")]
        fn SetWindowLongW(hwnd: *mut c_void, index: i32, new_long: i32) -> i32;

        fn ShowWindow(hwnd: *mut c_void, cmd_show: i32) -> i32;
        fn ShowWindowAsync(hwnd: *mut c_void, cmd_show: i32) -> i32;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        fn IsWindow(hwnd: *mut c_void) -> i32;
        fn IsWindowVisible(hwnd: *mut c_void) -> i32;
    }

    unsafe fn get_ex_style(hwnd: *mut c_void) -> isize {
        #[cfg(target_pointer_width = "64")]
        {
            GetWindowLongPtrW(hwnd, GWL_EXSTYLE)
        }
        #[cfg(target_pointer_width = "32")]
        {
            GetWindowLongW(hwnd, GWL_EXSTYLE) as isize
        }
    }

    unsafe fn set_ex_style(hwnd: *mut c_void, ex_style: isize) {
        #[cfg(target_pointer_width = "64")]
        {
            let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style);
        }
        #[cfg(target_pointer_width = "32")]
        {
            let _ = SetWindowLongW(hwnd, GWL_EXSTYLE, ex_style as i32);
        }
    }

    unsafe fn apply_ex_style_if_needed(hwnd: *mut c_void) {
        let cur_ex = get_ex_style(hwnd);
        let next_ex = apply_non_activating_popup_ex_style(cur_ex);
        if next_ex != cur_ex {
            set_ex_style(hwnd, next_ex);
        }
    }

    pub(super) fn ensure_non_activating_style(win: &WebviewWindow) {
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        let hwnd_raw = hwnd.0 as usize;
        let _ = win.run_on_main_thread(move || {
            let hwnd_ptr = hwnd_raw as *mut c_void;
            unsafe {
                if IsWindow(hwnd_ptr) != 0 {
                    apply_ex_style_if_needed(hwnd_ptr);
                    let _ = SetWindowPos(
                        hwnd_ptr,
                        HWND_TOPMOST,
                        0,
                        0,
                        0,
                        0,
                        popup_hide_swp_flags() | super::WIN32_SWP_FRAMECHANGED,
                    );
                }
            }
        });
    }

    pub(super) async fn show_popup_no_activate(
        win: &WebviewWindow,
        px: i32,
        py: i32,
        gen_counter: Arc<AtomicU64>,
        expected_gen: u64,
    ) -> Result<(), String> {
        let hwnd = win.hwnd().map_err(|e| e.to_string())?;
        let hwnd_raw = hwnd.0 as usize;
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        win.run_on_main_thread(move || {
            if gen_counter.load(Ordering::SeqCst) != expected_gen {
                let _ = tx.send(Ok(()));
                return;
            }
            let hwnd_ptr = hwnd_raw as *mut c_void;
            let res = unsafe {
                if IsWindow(hwnd_ptr) == 0 {
                    Err("notify popup HWND is no longer valid".to_string())
                } else {
                    apply_ex_style_if_needed(hwnd_ptr);
                    let _ = SetWindowPos(
                        hwnd_ptr,
                        HWND_TOPMOST,
                        px,
                        py,
                        0,
                        0,
                        popup_frame_sync_swp_flags(),
                    );
                    let _ = ShowWindow(hwnd_ptr, WIN32_SW_SHOWNOACTIVATE);
                    let _ = SetWindowPos(
                        hwnd_ptr,
                        HWND_TOPMOST,
                        px,
                        py,
                        0,
                        0,
                        popup_reveal_swp_flags(),
                    );
                    if IsWindowVisible(hwnd_ptr) != 0 {
                        Ok(())
                    } else {
                        Err("notify popup window failed to become visible".to_string())
                    }
                }
            };
            let _ = tx.send(res);
        })
        .map_err(|e| e.to_string())?;

        match tokio::time::timeout(Duration::from_millis(MAIN_THREAD_OP_TIMEOUT_MS), rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("notify popup show channel closed".to_string()),
            Err(_) => Err(SHOW_TIMEOUT_ERR_MSG.to_string()),
        }
    }

    pub(super) async fn hide_popup_no_activate(win: &WebviewWindow) -> (bool, Option<bool>) {
        let Ok(hwnd) = win.hwnd() else {
            return (false, None);
        };
        let hwnd_raw = hwnd.0 as usize;
        let (tx, rx) = tokio::sync::oneshot::channel::<(bool, Option<bool>)>();
        if win
            .run_on_main_thread(move || {
                let hwnd_ptr = hwnd_raw as *mut c_void;
                let result = unsafe {
                    if IsWindow(hwnd_ptr) == 0 {
                        (true, Some(false))
                    } else {
                        apply_ex_style_if_needed(hwnd_ptr);
                        let _ = SetWindowPos(
                            hwnd_ptr,
                            HWND_NOTOPMOST,
                            0,
                            0,
                            0,
                            0,
                            popup_hide_swp_flags(),
                        );
                        let _ = ShowWindow(hwnd_ptr, WIN32_SW_HIDE);
                        (true, Some(IsWindowVisible(hwnd_ptr) != 0))
                    }
                };
                let _ = tx.send(result);
            })
            .is_err()
        {
            return (false, None);
        }

        match tokio::time::timeout(Duration::from_millis(MAIN_THREAD_OP_TIMEOUT_MS), rx).await {
            Ok(Ok(res)) => res,
            _ => (false, None),
        }
    }

    pub(super) fn force_hide_sync(win: &WebviewWindow) {
        if let Ok(hwnd) = win.hwnd() {
            let hwnd_ptr = hwnd.0;
            unsafe {
                if IsWindow(hwnd_ptr) != 0 {
                    let _ = SetWindowPos(
                        hwnd_ptr,
                        HWND_NOTOPMOST,
                        0,
                        0,
                        0,
                        0,
                        popup_force_hide_async_swp_flags(),
                    );
                    let _ = ShowWindowAsync(hwnd_ptr, WIN32_SW_HIDE);
                }
            }
        }
    }
}

async fn destroy_and_await_removed(app: &AppHandle, w: &WebviewWindow) {
    let _ = w.destroy();
    let deadline = tokio::time::Instant::now() + Duration::from_millis(DESTROY_WAIT_TIMEOUT_MS);
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    if app
        .run_on_main_thread(move || {
            let _ = tx.send(());
        })
        .is_ok()
    {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        let _ = tokio::time::timeout(remaining, rx).await;
    }
    while app.get_webview_window(NOTIFY_WINDOW_LABEL).is_some() {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        tokio::time::sleep(remaining.min(Duration::from_millis(DESTROY_POLL_INTERVAL_MS))).await;
    }
}

async fn show_popup_window(
    win: &WebviewWindow,
    px: i32,
    py: i32,
    gen_counter: Arc<AtomicU64>,
    expected_gen: u64,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        win32::show_popup_no_activate(win, px, py, gen_counter, expected_gen).await
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (px, py, gen_counter, expected_gen);
        win.show().map_err(|e| e.to_string())
    }
}

async fn hide_or_destroy_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(NOTIFY_WINDOW_LABEL) {
        let _ = w.set_focusable(false);
        #[cfg(target_os = "windows")]
        let (hide_ok, visible_after) = win32::hide_popup_no_activate(&w).await;
        #[cfg(not(target_os = "windows"))]
        let (hide_ok, visible_after) = {
            let _ = w.set_always_on_top(false);
            let hide_ok = w.hide().is_ok();
            let visible_after = w.is_visible().ok();
            (hide_ok, visible_after)
        };
        if should_destroy_after_hide(hide_ok, visible_after) {
            #[cfg(target_os = "windows")]
            if !hide_ok {
                win32::force_hide_sync(&w);
            }
            destroy_and_await_removed(app, &w).await;
        }
    }
}

async fn watchdog_ensure_hidden_or_destroyed(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(NOTIFY_WINDOW_LABEL) {
        let _ = w.set_focusable(false);
        if w.is_visible().unwrap_or(true) {
            #[cfg(target_os = "windows")]
            let (hide_ok, visible_after) = win32::hide_popup_no_activate(&w).await;
            #[cfg(not(target_os = "windows"))]
            let (hide_ok, visible_after) = {
                let _ = w.set_always_on_top(false);
                let hide_ok = w.hide().is_ok();
                let visible_after = w.is_visible().ok();
                (hide_ok, visible_after)
            };
            if should_destroy_after_hide(hide_ok, visible_after) {
                #[cfg(target_os = "windows")]
                if !hide_ok {
                    win32::force_hide_sync(&w);
                }
                destroy_and_await_removed(app, &w).await;
            }
        }
    }
}

fn force_destroy_webview_window(w: &WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        win32::force_hide_sync(w);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = w.set_always_on_top(false);
        let _ = w.hide();
    }
    let _ = w.destroy();
}

async fn force_destroy_webview_window_async(app: &AppHandle, w: &WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        win32::force_hide_sync(w);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = w.set_always_on_top(false);
        let _ = w.hide();
    }
    destroy_and_await_removed(app, w).await;
}

fn force_destroy_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(NOTIFY_WINDOW_LABEL) {
        force_destroy_webview_window(&w);
    }
}

async fn force_destroy_window_async(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(NOTIFY_WINDOW_LABEL) {
        force_destroy_webview_window_async(app, &w).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn sample_payload(
        thread_id: &str,
        duration_ms: u64,
        is_buzz: bool,
        buzz_streak: u32,
    ) -> NotifyToastPayload {
        NotifyToastPayload {
            thread_id: thread_id.to_string(),
            title: format!("Chat {thread_id}"),
            body: "Xin chào".to_string(),
            avatar: String::new(),
            theme: "triforce".to_string(),
            position: "bottom-right".to_string(),
            duration_ms,
            is_buzz,
            buzz_streak,
            full_screen_buzz: false,
            msg_id: None,
            max_visible: None,
        }
    }

    #[test]
    fn duration_clamping_and_watchdog_deadline_stay_within_bounds() {
        assert_eq!(clamp_toast_duration_ms(0), MIN_TOAST_DURATION_MS);
        assert_eq!(clamp_toast_duration_ms(1_200), MIN_TOAST_DURATION_MS);
        assert_eq!(clamp_toast_duration_ms(2_500), 2_500);
        assert_eq!(clamp_toast_duration_ms(5_000), 5_000);
        assert_eq!(clamp_toast_duration_ms(15_000), MAX_TOAST_DURATION_MS);
        assert_eq!(clamp_toast_duration_ms(99_999), MAX_TOAST_DURATION_MS);

        assert_eq!(
            compute_watchdog_duration_ms(clamp_toast_duration_ms(5_000)),
            5_000 + WATCHDOG_GRACE_MS
        );
        assert_eq!(compute_watchdog_duration_ms(u64::MAX), u64::MAX);
    }

    #[test]
    fn should_shake_popup_only_triggers_for_buzz_below_streak_three() {
        assert!(!should_shake_popup(&sample_payload("t1", 5000, false, 1)));
        assert!(should_shake_popup(&sample_payload("t1", 5000, true, 0)));
        assert!(should_shake_popup(&sample_payload("t1", 5000, true, 1)));
        assert!(should_shake_popup(&sample_payload("t1", 5000, true, 2)));
        assert!(!should_shake_popup(&sample_payload("t1", 5000, true, 3)));
        assert!(!should_shake_popup(&sample_payload("t1", 5000, true, 6)));

        let mut escalated = sample_payload("t1", 5000, true, 1);
        escalated.full_screen_buzz = true;
        assert!(!should_shake_popup(&escalated));
    }

    #[test]
    fn should_destroy_after_hide_escalates_on_error_or_stuck_visibility() {
        assert!(!should_destroy_after_hide(true, Some(false)));
        assert!(should_destroy_after_hide(true, Some(true)));
        assert!(should_destroy_after_hide(true, None));
        assert!(should_destroy_after_hide(false, Some(false)));
        assert!(should_destroy_after_hide(false, Some(true)));
        assert!(should_destroy_after_hide(false, None));
    }

    #[test]
    fn physical_toast_size_scales_and_clamps_to_work_area() {
        assert_eq!(
            compute_physical_toast_size(320.0, 72.0, 1920, 1040, 1.0),
            (320, 72)
        );
        assert_eq!(
            compute_physical_toast_size(320.0, 86.0, 1920, 1040, 1.25),
            (400, 108)
        );
        assert_eq!(
            compute_physical_toast_size(320.0, 86.0, 200, 60, 1.5),
            (200, 60)
        );
        assert_eq!(compute_physical_toast_size(320.0, 72.0, 0, 0, 0.1), (1, 1));
    }

    #[test]
    fn stack_merges_same_thread_caps_at_three_and_evicts_oldest() {
        let mut items = Vec::new();
        let mut seq = 0u64;

        let mut p1 = sample_payload("t1", 5000, false, 0);
        p1.msg_id = Some("m1".into());
        merge_stack_item(&mut items, &mut seq, p1, 1_000, DEFAULT_POPUP_TOASTS);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].count, 1);
        let stable_id = items[0].id.clone();

        // Duplicate msg_id does not bump count
        let mut p1_dup = sample_payload("t1", 5000, false, 0);
        p1_dup.msg_id = Some("m1".into());
        merge_stack_item(&mut items, &mut seq, p1_dup, 1_200, DEFAULT_POPUP_TOASTS);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].count, 1);
        assert_eq!(items[0].id, stable_id);

        // New message in same thread coalesces and bumps count
        let mut p1_next = sample_payload("t1", 5000, false, 0);
        p1_next.body = "Tin số 2".into();
        p1_next.msg_id = Some("m2".into());
        merge_stack_item(&mut items, &mut seq, p1_next, 1_500, DEFAULT_POPUP_TOASTS);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].count, 2);
        assert_eq!(items[0].body, "Tin số 2");
        assert_eq!(items[0].id, stable_id);

        // Add t2 and t3 -> stack has 3 items
        merge_stack_item(
            &mut items,
            &mut seq,
            sample_payload("t2", 5000, false, 0),
            2_000,
            DEFAULT_POPUP_TOASTS,
        );
        merge_stack_item(
            &mut items,
            &mut seq,
            sample_payload("t3", 5000, false, 0),
            3_000,
            DEFAULT_POPUP_TOASTS,
        );
        assert_eq!(items.len(), 3);

        // Update t1 so t2 becomes the oldest activity
        merge_stack_item(
            &mut items,
            &mut seq,
            sample_payload("t1", 5000, false, 0),
            3_500,
            DEFAULT_POPUP_TOASTS,
        );

        // Add t4 -> evicts t2 (oldest updated_at_ms = 2000)
        merge_stack_item(
            &mut items,
            &mut seq,
            sample_payload("t4", 5000, false, 0),
            4_000,
            DEFAULT_POPUP_TOASTS,
        );
        assert_eq!(items.len(), 3);
        let keys: Vec<&str> = items.iter().map(|i| i.key.as_str()).collect();
        assert_eq!(keys, vec!["t1", "t3", "t4"]);
    }

    #[test]
    fn stack_supports_up_to_five_and_trims_to_limit_or_small_work_area() {
        assert_eq!(clamp_max_visible(None), DEFAULT_POPUP_TOASTS);
        assert_eq!(clamp_max_visible(Some(0)), MIN_POPUP_TOASTS);
        assert_eq!(clamp_max_visible(Some(5)), MAX_POPUP_TOASTS);
        assert_eq!(clamp_max_visible(Some(9)), MAX_POPUP_TOASTS);

        let mut items = Vec::new();
        let mut seq = 0u64;
        for idx in 1..=6 {
            let mut p = sample_payload(&format!("t{idx}"), 5000, false, 0);
            p.body = "Tin nhắn khá dài vượt quá ba mươi tư ký tự để kiểm tra chiều cao".into();
            merge_stack_item(&mut items, &mut seq, p, idx * 1_000, MAX_POPUP_TOASTS);
        }
        assert_eq!(items.len(), 5);
        assert_eq!(items[0].thread_id, "t2");

        // Lowering limit to 2 keeps the 2 most recently updated cards
        assert!(trim_stack_to_limit(&mut items, 2));
        let keys: Vec<&str> = items.iter().map(|i| i.thread_id.as_str()).collect();
        assert_eq!(keys, vec!["t5", "t6"]);

        // Re-fill 5 tall cards and clamp against a short work area (300 logical px -> 85% = 255px -> fits 2)
        items.clear();
        for idx in 1..=5 {
            let mut p = sample_payload(&format!("s{idx}"), 5000, false, 0);
            p.body = "Tin nhắn khá dài vượt quá ba mươi tư ký tự để kiểm tra chiều cao".into();
            merge_stack_item(&mut items, &mut seq, p, idx * 1_000, MAX_POPUP_TOASTS);
        }
        assert!(trim_stack_to_work_area_height(&mut items, 300, 1.0));
        assert!(items.len() <= 3 && !items.is_empty());
    }

    #[test]
    fn stack_expiry_and_hover_grace_work_accurately() {
        let mut items = Vec::new();
        let mut seq = 0u64;
        merge_stack_item(
            &mut items,
            &mut seq,
            sample_payload("t1", 3000, false, 0),
            1_000,
            MAX_POPUP_TOASTS,
        );
        merge_stack_item(
            &mut items,
            &mut seq,
            sample_payload("t2", 5000, false, 0),
            2_000,
            MAX_POPUP_TOASTS,
        );

        // Earliest expires at 4_000, latest at 7_000
        assert_eq!(next_expiry_delay_ms(&items, 2_500, false, None), Some(1_500));
        assert_eq!(latest_expiry_delay_ms(&items, 2_500), Some(4_500));

        // While hovering, delay uses hover safety cap
        assert_eq!(
            next_expiry_delay_ms(&items, 3_500, true, Some(3_000)),
            Some(HOVER_MAX_HOLD_MS - 500)
        );

        // Leaving hover at 3_800 extends t1 (which expires at 4_000) to 3_800 + 1_200 = 5_000
        extend_items_after_hover(&mut items, 3_800, HOVER_RESUME_GRACE_MS);
        assert_eq!(items[0].expires_at_ms, 5_000);
        assert_eq!(items[1].expires_at_ms, 7_000);

        // At 5_000, t1 is pruned while t2 remains
        assert!(prune_expired_items(&mut items, 5_000));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].thread_id, "t2");
    }

    #[test]
    fn stack_logical_size_scales_for_one_two_and_three_cards() {
        let (w1, h1) = compute_toast_stack_logical_size(&["Chào bạn"]);
        assert_eq!(w1, 332.0);
        assert_eq!(h1, 76.0);

        let (w3, h3) = compute_toast_stack_logical_size(&[
            "Chào bạn",
            "Tin nhắn thứ hai ngắn gọn",
            "Đây là tin nhắn dài hơn ba mươi tư ký tự nên cần hai dòng",
        ]);
        assert_eq!(w3, 332.0);
        // 64 + 64 + 80 + 8*2 + 12 = 236
        assert_eq!(h3, 236.0);
    }

    #[test]
    fn controller_generation_state_machine_prevents_stale_hide_and_clears_pending() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let ctrl = NotifyPopupController::new();
            assert_eq!(ctrl.current_generation(), 0);
            assert!(ctrl.get_current().await.is_none());

            let g1 = ctrl.begin_generation();
            assert_eq!(g1, 1);
            ctrl.stage_pending(sample_payload("thread-1", 4000, false, 0))
                .await;
            assert_eq!(
                ctrl.get_current().await.map(|p| p.thread_id),
                Some("thread-1".to_string())
            );

            let g2 = ctrl.begin_generation();
            assert_eq!(g2, 2);
            ctrl.stage_pending(sample_payload("thread-2", 4000, false, 0))
                .await;

            let hide_calls = Arc::new(AtomicUsize::new(0));
            let c1 = hide_calls.clone();
            let ran_stale = ctrl
                .serialized_hide_if_generation(g1, move || {
                    c1.fetch_add(1, Ordering::SeqCst);
                })
                .await;
            assert!(!ran_stale);
            assert_eq!(hide_calls.load(Ordering::SeqCst), 0);
            assert_eq!(
                ctrl.get_current().await.map(|p| p.thread_id),
                Some("thread-2".to_string())
            );

            let c2 = hide_calls.clone();
            let ran_primary = ctrl
                .serialized_hide_if_generation(g2, move || {
                    c2.fetch_add(1, Ordering::SeqCst);
                })
                .await;
            assert!(ran_primary);
            assert_eq!(hide_calls.load(Ordering::SeqCst), 1);
            assert!(ctrl.get_current().await.is_none());
            assert_eq!(ctrl.current_generation(), g2);

            let c3 = hide_calls.clone();
            let ran_watchdog = ctrl
                .serialized_hide_if_generation(g2, move || {
                    c3.fetch_add(1, Ordering::SeqCst);
                })
                .await;
            assert!(ran_watchdog);
            assert_eq!(hide_calls.load(Ordering::SeqCst), 2);
        });
    }

    #[test]
    fn dismiss_invalidates_generation_and_blocks_pending_timers() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let ctrl = NotifyPopupController::new();
            let g1 = ctrl.begin_generation();
            ctrl.stage_pending(sample_payload("thread-a", 5000, true, 1))
                .await;

            let dismissed = Arc::new(AtomicUsize::new(0));
            let d1 = dismissed.clone();
            let g_after_dismiss = ctrl
                .serialized_dismiss(move || {
                    d1.fetch_add(1, Ordering::SeqCst);
                })
                .await;
            assert!(g_after_dismiss > g1);
            assert_eq!(dismissed.load(Ordering::SeqCst), 1);
            assert!(ctrl.get_current().await.is_none());
            assert!(!ctrl.is_generation_current(g1));

            let timer_ran = ctrl.serialized_hide_if_generation(g1, || {}).await;
            assert!(!timer_ran);

            let g_new = ctrl.begin_generation();
            ctrl.stage_pending(sample_payload("thread-b", 5000, false, 0))
                .await;
            assert!(!ctrl.clear_pending_if_generation(g1).await);
            assert_eq!(
                ctrl.get_current().await.map(|p| p.thread_id),
                Some("thread-b".to_string())
            );
            assert!(ctrl.clear_pending_if_generation(g_new).await);
            assert!(ctrl.get_current().await.is_none());
        });
    }

    #[test]
    fn serialized_operations_execute_without_overlapping_on_op_lock() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let ctrl = NotifyPopupController::new();
            let g1 = ctrl.begin_generation();
            ctrl.stage_pending(sample_payload("thread-race", 5000, false, 0))
                .await;

            let guard = ctrl.op_lock.lock().await;
            let ctrl_bg = ctrl.clone();
            let bg_task = tokio::spawn(async move { ctrl_bg.serialized_dismiss(|| {}).await });

            tokio::task::yield_now().await;
            assert!(ctrl.is_generation_current(g1));
            assert!(ctrl.get_current().await.is_some());

            drop(guard);
            let next_gen = bg_task.await.unwrap();
            assert_eq!(next_gen, g1 + 1);
            assert!(ctrl.get_current().await.is_none());
        });
    }

    #[test]
    fn window_instance_ids_are_strictly_monotonic() {
        let ctrl = NotifyPopupController::new();
        let id1 = ctrl.next_window_instance_id();
        let id2 = ctrl.next_window_instance_id();
        let id3 = ctrl.next_window_instance_id();
        assert_eq!((id1, id2, id3), (1, 2, 3));
    }

    #[test]
    fn non_activating_popup_ex_style_enforces_noactivate_toolwindow_topmost_and_clears_appwindow() {
        let ws_ex_windowedge: isize = 0x0000_0100;
        let ws_ex_acceptfiles: isize = 0x0000_0010;
        let ws_ex_layered: isize = 0x0008_0000;
        let initial = WIN32_WS_EX_APPWINDOW | ws_ex_windowedge | ws_ex_acceptfiles | ws_ex_layered;

        let updated = apply_non_activating_popup_ex_style(initial);
        assert_ne!(updated & WIN32_WS_EX_NOACTIVATE, 0, "must set WS_EX_NOACTIVATE");
        assert_ne!(updated & WIN32_WS_EX_TOOLWINDOW, 0, "must set WS_EX_TOOLWINDOW");
        assert_ne!(updated & WIN32_WS_EX_TOPMOST, 0, "must set WS_EX_TOPMOST");
        assert_eq!(updated & WIN32_WS_EX_APPWINDOW, 0, "must clear WS_EX_APPWINDOW");

        assert_ne!(updated & ws_ex_windowedge, 0);
        assert_ne!(updated & ws_ex_acceptfiles, 0);
        assert_ne!(updated & ws_ex_layered, 0);
        assert_eq!(apply_non_activating_popup_ex_style(updated), updated);
    }

    #[test]
    fn win32_show_and_hide_flags_never_activate_popup_window() {
        assert_eq!(WIN32_SW_SHOWNOACTIVATE, 4);
        assert_eq!(WIN32_SW_HIDE, 0);

        let frame_sync = popup_frame_sync_swp_flags();
        assert_ne!(frame_sync & WIN32_SWP_NOACTIVATE, 0);
        assert_ne!(frame_sync & WIN32_SWP_FRAMECHANGED, 0);
        assert_ne!(frame_sync & WIN32_SWP_NOSIZE, 0);

        let reveal = popup_reveal_swp_flags();
        assert_ne!(reveal & WIN32_SWP_NOACTIVATE, 0);
        assert_ne!(reveal & WIN32_SWP_SHOWWINDOW, 0);
        assert_ne!(reveal & WIN32_SWP_NOSIZE, 0);

        let hide = popup_hide_swp_flags();
        assert_ne!(hide & WIN32_SWP_NOACTIVATE, 0);
        assert_ne!(hide & WIN32_SWP_NOMOVE, 0);
        assert_ne!(hide & WIN32_SWP_NOSIZE, 0);
        assert_eq!(hide & WIN32_SWP_SHOWWINDOW, 0);
        assert_eq!(hide & WIN32_SWP_ASYNCWINDOWPOS, 0);

        assert_eq!(WIN32_SWP_ASYNCWINDOWPOS, 0x4000);
        let force_hide = popup_force_hide_async_swp_flags();
        assert_ne!(force_hide & WIN32_SWP_ASYNCWINDOWPOS, 0);
        assert_ne!(force_hide & WIN32_SWP_NOACTIVATE, 0);
        assert_ne!(force_hide & WIN32_SWP_NOMOVE, 0);
        assert_ne!(force_hide & WIN32_SWP_NOSIZE, 0);
        assert_eq!(force_hide & WIN32_SWP_SHOWWINDOW, 0);
    }

    #[test]
    fn show_error_retry_policy_recreates_only_on_non_timeout_reused_window_errors() {
        assert!(should_recreate_popup_after_show_error(
            true,
            "notify popup HWND is no longer valid"
        ));
        assert!(should_recreate_popup_after_show_error(
            true,
            "notify popup window failed to become visible"
        ));
        assert!(!should_recreate_popup_after_show_error(
            true,
            SHOW_TIMEOUT_ERR_MSG
        ));
        assert!(!should_recreate_popup_after_show_error(
            false,
            "notify popup HWND is no longer valid"
        ));
    }

    #[test]
    fn show_timeout_invalidation_bumps_generation_so_late_ui_closure_skips_reveal() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let ctrl = NotifyPopupController::new();
            let gen_at_show = ctrl.begin_generation();
            ctrl.stage_pending(sample_payload("thread-timeout", 4000, false, 0))
                .await;

            let gen_after_timeout = ctrl.invalidate_and_clear_stack().await;
            assert!(gen_after_timeout > gen_at_show);
            assert!(ctrl.get_current().await.is_none());

            assert!(!ctrl.is_generation_current(gen_at_show));
        });
    }

    #[test]
    fn async_serialized_hide_and_dismiss_respect_generation_and_op_lock() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let ctrl = NotifyPopupController::new();
            let g1 = ctrl.begin_generation();
            ctrl.stage_pending(sample_payload("thread-async-1", 4000, false, 0))
                .await;

            let calls = Arc::new(AtomicUsize::new(0));
            let c1 = calls.clone();
            let ran = ctrl
                .serialized_hide_if_generation_async(g1, move || async move {
                    tokio::task::yield_now().await;
                    c1.fetch_add(1, Ordering::SeqCst);
                })
                .await;
            assert!(ran);
            assert_eq!(calls.load(Ordering::SeqCst), 1);
            assert!(ctrl.get_current().await.is_none());

            let c2 = calls.clone();
            let g_after = ctrl
                .serialized_dismiss_async(move || async move {
                    tokio::task::yield_now().await;
                    c2.fetch_add(1, Ordering::SeqCst);
                })
                .await;
            assert!(g_after > g1);
            assert_eq!(calls.load(Ordering::SeqCst), 2);
            assert!(!ctrl.is_generation_current(g1));
        });
    }
}
