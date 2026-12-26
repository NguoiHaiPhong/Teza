use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Ignore small assets (avatars, thumbnails) for throughput EWMA so TCP/TLS RTT
/// doesn't falsely look like low bandwidth.
pub const MIN_THROUGHPUT_SAMPLE_BYTES: u64 = 48 * 1024;
/// Any transfer taking at least this long (even small) counts as high-latency/slow.
pub const EXTREME_LATENCY_THRESHOLD: Duration = Duration::from_secs(4);
/// Enter `Slow` when EWMA throughput drops below ~250 KB/s (~2 Mbps).
pub const SLOW_ENTER_BPS: f64 = 250.0 * 1024.0;
/// Exit `Slow` when EWMA throughput recovers above ~600 KB/s (~4.8 Mbps).
pub const SLOW_EXIT_BPS: f64 = 600.0 * 1024.0;
pub const EWMA_ALPHA: f64 = 0.35;
pub const SLOW_SAMPLES_TO_ENTER: u8 = 2;
pub const FAST_SAMPLES_TO_EXIT: u8 = 2;
pub const TIMEOUT_WINDOW: Duration = Duration::from_secs(60);
pub const TIMEOUTS_TO_ENTER: usize = 2;
/// Minimum duration to remain in `Slow` before recovering, preventing oscillation.
pub const MIN_SLOW_HOLD: Duration = Duration::from_secs(120);
/// Automatically recover to `Normal` if idle with zero timeouts for 5 minutes.
pub const IDLE_RECOVERY: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkSpeedTier {
    Normal,
    Slow,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetworkHealthDto {
    pub tier: NetworkSpeedTier,
    pub is_slow: bool,
    pub ewma_bytes_per_sec: Option<u64>,
    pub recent_timeouts: u32,
    pub reason: Option<String>,
    pub updated_at_ms: i64,
}

type ChangeListener = Arc<dyn Fn(NetworkHealthDto) + Send + Sync>;

#[derive(Debug)]
struct NetworkHealthState {
    tier: NetworkSpeedTier,
    ewma_bps: Option<f64>,
    consecutive_slow_samples: u8,
    consecutive_fast_samples: u8,
    recent_timeouts: VecDeque<Instant>,
    slow_entered_at: Option<Instant>,
    last_activity_at: Option<Instant>,
    reason: Option<String>,
    updated_at_ms: i64,
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl NetworkHealthState {
    fn new() -> Self {
        Self {
            tier: NetworkSpeedTier::Normal,
            ewma_bps: None,
            consecutive_slow_samples: 0,
            consecutive_fast_samples: 0,
            recent_timeouts: VecDeque::new(),
            slow_entered_at: None,
            last_activity_at: None,
            reason: None,
            updated_at_ms: now_unix_ms(),
        }
    }

    fn prune_timeouts(&mut self, now: Instant) {
        while let Some(&front) = self.recent_timeouts.front() {
            if now.saturating_duration_since(front) > TIMEOUT_WINDOW {
                self.recent_timeouts.pop_front();
            } else {
                break;
            }
        }
    }

    fn to_dto(&self) -> NetworkHealthDto {
        NetworkHealthDto {
            tier: self.tier,
            is_slow: self.tier == NetworkSpeedTier::Slow,
            ewma_bytes_per_sec: self.ewma_bps.map(|v| v.max(0.0).round() as u64),
            recent_timeouts: self.recent_timeouts.len() as u32,
            reason: self.reason.clone(),
            updated_at_ms: self.updated_at_ms,
        }
    }

    fn enter_slow(&mut self, now: Instant, reason: &str) -> bool {
        let changed = self.tier != NetworkSpeedTier::Slow;
        self.tier = NetworkSpeedTier::Slow;
        self.consecutive_fast_samples = 0;
        self.slow_entered_at = Some(now);
        self.reason = Some(reason.to_string());
        self.updated_at_ms = now_unix_ms();
        changed
    }

    fn exit_slow(&mut self) -> bool {
        let changed = self.tier != NetworkSpeedTier::Normal;
        self.tier = NetworkSpeedTier::Normal;
        self.consecutive_slow_samples = 0;
        self.consecutive_fast_samples = 0;
        self.slow_entered_at = None;
        self.reason = None;
        self.updated_at_ms = now_unix_ms();
        changed
    }

    fn maybe_idle_recover(&mut self, now: Instant) -> bool {
        self.prune_timeouts(now);
        if self.tier != NetworkSpeedTier::Slow {
            return false;
        }
        if !self.recent_timeouts.is_empty() {
            return false;
        }
        let ref_instant = self.last_activity_at.or(self.slow_entered_at);
        if ref_instant.is_some_and(|t| now.saturating_duration_since(t) >= IDLE_RECOVERY) {
            self.ewma_bps = None;
            return self.exit_slow();
        }
        false
    }

    fn record_download(&mut self, bytes: u64, elapsed: Duration, now: Instant) -> bool {
        self.prune_timeouts(now);

        if bytes < MIN_THROUGHPUT_SAMPLE_BYTES {
            if elapsed >= EXTREME_LATENCY_THRESHOLD {
                return self.record_timeout("high_latency", now);
            }
            return self.maybe_idle_recover(now);
        }

        self.last_activity_at = Some(now);
        let secs = elapsed.as_secs_f64().max(0.005);
        let sample_bps = (bytes as f64) / secs;
        let next_ewma = match self.ewma_bps {
            Some(prev) => EWMA_ALPHA * sample_bps + (1.0 - EWMA_ALPHA) * prev,
            None => sample_bps,
        };
        self.ewma_bps = Some(next_ewma);
        self.updated_at_ms = now_unix_ms();

        if sample_bps < SLOW_ENTER_BPS && next_ewma < SLOW_ENTER_BPS {
            self.consecutive_slow_samples = self.consecutive_slow_samples.saturating_add(1);
            self.consecutive_fast_samples = 0;
            if self.tier == NetworkSpeedTier::Normal
                && self.consecutive_slow_samples >= SLOW_SAMPLES_TO_ENTER
            {
                return self.enter_slow(now, "low_throughput");
            }
            if self.tier == NetworkSpeedTier::Slow {
                self.slow_entered_at = Some(now);
            }
            return false;
        }

        self.consecutive_slow_samples = 0;

        if self.tier == NetworkSpeedTier::Slow {
            let held_long_enough = self
                .slow_entered_at
                .is_none_or(|t| now.saturating_duration_since(t) >= MIN_SLOW_HOLD);
            if sample_bps >= SLOW_EXIT_BPS
                && next_ewma >= SLOW_EXIT_BPS
                && self.recent_timeouts.is_empty()
            {
                if held_long_enough {
                    self.consecutive_fast_samples =
                        self.consecutive_fast_samples.saturating_add(1);
                    if self.consecutive_fast_samples >= FAST_SAMPLES_TO_EXIT {
                        return self.exit_slow();
                    }
                }
            } else {
                self.consecutive_fast_samples = 0;
            }
        }

        false
    }

    fn record_timeout(&mut self, reason: &str, now: Instant) -> bool {
        self.prune_timeouts(now);
        self.recent_timeouts.push_back(now);
        self.last_activity_at = Some(now);
        self.consecutive_fast_samples = 0;
        self.updated_at_ms = now_unix_ms();

        if self.tier == NetworkSpeedTier::Slow {
            self.slow_entered_at = Some(now);
            self.reason = Some(reason.to_string());
            return false;
        }
        if self.recent_timeouts.len() >= TIMEOUTS_TO_ENTER {
            return self.enter_slow(now, reason);
        }
        false
    }
}

pub struct NetworkHealthMonitor {
    state: Mutex<NetworkHealthState>,
    listener: RwLock<Option<ChangeListener>>,
}

impl Default for NetworkHealthMonitor {
    fn default() -> Self {
        Self::new()
    }
}

impl NetworkHealthMonitor {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(NetworkHealthState::new()),
            listener: RwLock::new(None),
        }
    }

    pub fn set_change_listener(&self, cb: ChangeListener) {
        let mut guard = self.listener.write().unwrap_or_else(|e| e.into_inner());
        *guard = Some(cb);
    }

    fn notify_if_changed(&self, changed_dto: Option<NetworkHealthDto>) -> Option<NetworkHealthDto> {
        if let Some(ref dto) = changed_dto {
            let cb = self
                .listener
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            if let Some(listener) = cb {
                listener(dto.clone());
            }
        }
        changed_dto
    }

    pub fn record_download(&self, bytes: u64, elapsed: Duration) -> Option<NetworkHealthDto> {
        self.record_download_at(bytes, elapsed, Instant::now())
    }

    pub fn record_download_at(
        &self,
        bytes: u64,
        elapsed: Duration,
        now: Instant,
    ) -> Option<NetworkHealthDto> {
        let changed = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if st.record_download(bytes, elapsed, now) {
                Some(st.to_dto())
            } else {
                None
            }
        };
        self.notify_if_changed(changed)
    }

    pub fn record_timeout(&self, reason: &str) -> Option<NetworkHealthDto> {
        self.record_timeout_at(reason, Instant::now())
    }

    pub fn record_timeout_at(&self, reason: &str, now: Instant) -> Option<NetworkHealthDto> {
        let changed = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if st.record_timeout(reason, now) {
                Some(st.to_dto())
            } else {
                None
            }
        };
        self.notify_if_changed(changed)
    }

    pub fn is_slow(&self) -> bool {
        self.is_slow_at(Instant::now())
    }

    pub fn is_slow_at(&self, now: Instant) -> bool {
        let (slow, changed) = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let changed = if st.maybe_idle_recover(now) {
                Some(st.to_dto())
            } else {
                None
            };
            (st.tier == NetworkSpeedTier::Slow, changed)
        };
        let _ = self.notify_if_changed(changed);
        slow
    }

    pub fn snapshot(&self) -> NetworkHealthDto {
        self.snapshot_at(Instant::now())
    }

    pub fn snapshot_at(&self, now: Instant) -> NetworkHealthDto {
        let (dto, changed) = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let recovered = st.maybe_idle_recover(now);
            let dto = st.to_dto();
            (dto.clone(), recovered.then_some(dto))
        };
        let _ = self.notify_if_changed(changed);
        dto
    }
}

static GLOBAL_NETWORK_HEALTH: OnceLock<NetworkHealthMonitor> = OnceLock::new();

pub fn global_network_health() -> &'static NetworkHealthMonitor {
    GLOBAL_NETWORK_HEALTH.get_or_init(NetworkHealthMonitor::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_small_fast_assets_for_throughput_detection() {
        let mon = NetworkHealthMonitor::new();
        let t0 = Instant::now();
        // 16 KB taking 300ms (~53 KB/s) should NOT enter slow because sample < 48 KB
        assert!(mon
            .record_download_at(16 * 1024, Duration::from_millis(300), t0)
            .is_none());
        assert!(mon
            .record_download_at(20 * 1024, Duration::from_millis(400), t0 + Duration::from_secs(1))
            .is_none());
        assert!(!mon.is_slow_at(t0 + Duration::from_secs(2)));
    }

    #[test]
    fn enters_slow_after_two_low_throughput_samples_and_recovers_with_hysteresis() {
        let mon = NetworkHealthMonitor::new();
        let t0 = Instant::now();

        // Sample 1: 200 KB in 2s = 100 KB/s (1 slow sample, not yet Slow)
        assert!(mon
            .record_download_at(200 * 1024, Duration::from_secs(2), t0)
            .is_none());
        assert!(!mon.is_slow_at(t0 + Duration::from_secs(2)));

        // Sample 2: 200 KB in 2s = 100 KB/s -> transitions to Slow
        let entered = mon.record_download_at(
            200 * 1024,
            Duration::from_secs(2),
            t0 + Duration::from_secs(5),
        );
        assert!(entered.is_some());
        assert_eq!(entered.unwrap().tier, NetworkSpeedTier::Slow);
        assert!(mon.is_slow_at(t0 + Duration::from_secs(6)));

        // Fast sample BEFORE MIN_SLOW_HOLD (120s) must NOT exit Slow
        assert!(mon
            .record_download_at(
                2 * 1024 * 1024,
                Duration::from_secs(1),
                t0 + Duration::from_secs(30),
            )
            .is_none());
        assert!(mon.is_slow_at(t0 + Duration::from_secs(31)));

        // After MIN_SLOW_HOLD, need 2 fast samples >= 600 KB/s to exit Slow
        let after_hold = t0 + Duration::from_secs(130);
        assert!(mon
            .record_download_at(2 * 1024 * 1024, Duration::from_secs(1), after_hold)
            .is_none());
        assert!(mon.is_slow_at(after_hold + Duration::from_secs(1)));

        let exited = mon.record_download_at(
            2 * 1024 * 1024,
            Duration::from_secs(1),
            after_hold + Duration::from_secs(5),
        );
        assert!(exited.is_some());
        assert_eq!(exited.unwrap().tier, NetworkSpeedTier::Normal);
        assert!(!mon.is_slow_at(after_hold + Duration::from_secs(6)));
    }

    #[test]
    fn enters_slow_on_two_timeouts_within_window_and_idle_recovers() {
        let mon = NetworkHealthMonitor::new();
        let t0 = Instant::now();

        assert!(mon.record_timeout_at("ws_timeout", t0).is_none());
        assert!(!mon.is_slow_at(t0 + Duration::from_secs(1)));

        let entered = mon.record_timeout_at("http_timeout", t0 + Duration::from_secs(20));
        assert!(entered.is_some());
        assert_eq!(entered.unwrap().tier, NetworkSpeedTier::Slow);

        // Still slow after 2 minutes idle
        assert!(mon.is_slow_at(t0 + Duration::from_secs(140)));

        // Automatically recovers after IDLE_RECOVERY (300s since last activity)
        assert!(!mon.is_slow_at(t0 + Duration::from_secs(330)));
        assert_eq!(
            mon.snapshot_at(t0 + Duration::from_secs(331)).tier,
            NetworkSpeedTier::Normal
        );
    }

    #[test]
    fn notifies_listener_only_on_tier_transitions() {
        let mon = NetworkHealthMonitor::new();
        let events = Arc::new(Mutex::new(Vec::<NetworkSpeedTier>::new()));
        let events_cb = Arc::clone(&events);
        mon.set_change_listener(Arc::new(move |dto| {
            events_cb.lock().unwrap().push(dto.tier);
        }));

        let t0 = Instant::now();
        mon.record_timeout_at("ws_timeout", t0);
        mon.record_timeout_at("ws_timeout", t0 + Duration::from_secs(5));
        mon.record_timeout_at("ws_timeout", t0 + Duration::from_secs(10));
        assert_eq!(*events.lock().unwrap(), vec![NetworkSpeedTier::Slow]);

        // Idle recovery emits Normal once
        assert!(!mon.is_slow_at(t0 + Duration::from_secs(320)));
        assert_eq!(
            *events.lock().unwrap(),
            vec![NetworkSpeedTier::Slow, NetworkSpeedTier::Normal]
        );
    }
}
