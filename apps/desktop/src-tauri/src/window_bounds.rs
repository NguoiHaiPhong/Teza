//! Persists and restores the main window's desktop position, size, and maximized state
//! across restarts (shared across profiles, ignoring Windows minimized sentinels and
//! clamping safely when an external monitor is disconnected).
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, Window};
use zalo_core::data_dir::write_private_atomic;

const STATE_FILE: &str = "window_state.json";
// Sanity check for persisted physical sizes. The actual minimum is logical
// and comes from the window configuration and the destination monitor.
const MIN_WIDTH: u32 = 480;
const MIN_HEIGHT: u32 = 480;
const MAX_DIMENSION: u32 = 16_384;
const MINIMIZED_SENTINEL_COORD: i32 = -16_000;
const SAVE_DEBOUNCE_MS: u64 = 500;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedWindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Clone, Copy, Debug)]
struct MonitorRect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
}

#[derive(Default)]
pub(crate) struct WindowBoundsTracker {
    latest: Mutex<Option<SavedWindowBounds>>,
    save_seq: AtomicU64,
}

fn state_path(shared_root: &Path) -> PathBuf {
    shared_root.join(STATE_FILE)
}

fn sanitize_bounds(raw: SavedWindowBounds) -> Option<SavedWindowBounds> {
    if raw.x <= MINIMIZED_SENTINEL_COORD || raw.y <= MINIMIZED_SENTINEL_COORD {
        return None;
    }
    if raw.width < MIN_WIDTH
        || raw.height < MIN_HEIGHT
        || raw.width > MAX_DIMENSION
        || raw.height > MAX_DIMENSION
    {
        return None;
    }
    Some(raw)
}

fn fit_to_monitors(
    mut bounds: SavedWindowBounds,
    monitors: &[MonitorRect],
    minimum: (f64, f64),
) -> SavedWindowBounds {
    let Some(primary) = monitors.first() else {
        return bounds;
    };
    let left = i64::from(bounds.x);
    let top = i64::from(bounds.y);
    let right = left + i64::from(bounds.width);
    let bottom = top + i64::from(bounds.height);
    // Prefer the monitor containing most of the window, provided its title bar
    // can still be reached. The first entry is the primary fallback.
    let visible = monitors
        .iter()
        .filter_map(|m| {
            let x = i64::from(m.x);
            let y = i64::from(m.y);
            let width = right.min(x + i64::from(m.width)) - left.max(x);
            let height = bottom.min(y + i64::from(m.height)) - top.max(y);
            (width >= 80 && height >= 40 && top >= y - 32).then_some((width * height, m))
        })
        .max_by_key(|(area, _)| *area);
    let monitor = visible.map_or(primary, |(_, m)| m);
    let min_width = (minimum.0 * monitor.scale).round() as u32;
    let min_height = (minimum.1 * monitor.scale).round() as u32;
    bounds.width = bounds.width.max(min_width).min(monitor.width);
    bounds.height = bounds.height.max(min_height).min(monitor.height);
    if visible.is_none() {
        bounds.x = monitor.x + ((monitor.width - bounds.width) / 2) as i32;
        bounds.y = monitor.y + ((monitor.height - bounds.height) / 2) as i32;
    } else if i64::from(bounds.width) != right - left || i64::from(bounds.height) != bottom - top {
        bounds.x = bounds
            .x
            .clamp(monitor.x, monitor.x + (monitor.width - bounds.width) as i32);
        bounds.y = bounds.y.clamp(
            monitor.y,
            monitor.y + (monitor.height - bounds.height) as i32,
        );
    }
    bounds
}

pub(crate) fn load_bounds(shared_root: &Path) -> Option<SavedWindowBounds> {
    let bytes = std::fs::read(state_path(shared_root)).ok()?;
    let parsed: SavedWindowBounds = serde_json::from_slice(&bytes).ok()?;
    sanitize_bounds(parsed)
}

fn persist_bounds(shared_root: &Path, bounds: &SavedWindowBounds) {
    if let Ok(bytes) = serde_json::to_vec_pretty(bounds) {
        let _ = write_private_atomic(&state_path(shared_root), &bytes);
    }
}

pub(crate) fn restore_main_window(app: &AppHandle, shared_root: &Path, start_hidden: bool) {
    let Some(saved) = load_bounds(shared_root) else {
        return;
    };
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    apply_bounds(&window, saved, start_hidden);
}

pub(crate) fn apply_bounds(window: &WebviewWindow, saved: SavedWindowBounds, start_hidden: bool) {
    let Some(saved) = sanitize_bounds(saved) else {
        return;
    };
    let app = window.app_handle();
    let min_size = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .map(|w| {
            (
                w.min_width.unwrap_or_default(),
                w.min_height.unwrap_or_default(),
            )
        })
        .unwrap_or_default();
    let primary = window.primary_monitor().ok().flatten();
    let mut displays = window.available_monitors().unwrap_or_default();
    if let Some(primary) = primary {
        displays.retain(|m| m.position() != primary.position());
        displays.insert(0, primary);
    }
    let monitors: Vec<_> = displays
        .iter()
        .map(|m| {
            let area = m.work_area();
            MonitorRect {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width,
                height: area.size.height,
                scale: m.scale_factor(),
            }
        })
        .collect();
    let adjusted = fit_to_monitors(saved.clone(), &monitors, min_size);
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }
    // Move before sizing so the new monitor's DPI is in effect.
    let _ = window.set_position(PhysicalPosition::new(adjusted.x, adjusted.y));
    let _ = window.set_size(PhysicalSize::new(adjusted.width, adjusted.height));
    if let Some(tracker) = app.try_state::<WindowBoundsTracker>() {
        tracker.save_seq.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut guard) = tracker.latest.lock() {
            *guard = Some(adjusted.clone());
        }
    }
    if adjusted != saved {
        if let Some(st) = app.try_state::<crate::AppState>() {
            persist_bounds(&st.shared_root, &adjusted);
        }
    }
    if adjusted.maximized && !start_hidden {
        let _ = window.maximize();
    }
}

pub(crate) fn last_normal(app: &AppHandle) -> Option<SavedWindowBounds> {
    let tracker = app.try_state::<WindowBoundsTracker>()?;
    let snapshot = tracker.latest.lock().ok()?.clone();
    snapshot
}

// After a successful handoff a hidden process must not flush stale bounds
// over the visible profile's newer changes on debounce or exit.
pub(crate) fn relinquish(app: &AppHandle) {
    if let Some(tracker) = app.try_state::<WindowBoundsTracker>() {
        tracker.save_seq.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut guard) = tracker.latest.lock() {
            *guard = None;
        }
    }
}

fn capture_from_window(
    window: &Window,
    previous: Option<&SavedWindowBounds>,
) -> Option<SavedWindowBounds> {
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return None;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        // Keep the last normal (unmaximized) position & size so unmaximizing restores cleanly.
        if let Some(prev) = previous {
            return Some(SavedWindowBounds {
                maximized: true,
                ..prev.clone()
            });
        }
        let pos = window.outer_position().ok()?;
        let size = window.inner_size().ok()?;
        return sanitize_bounds(SavedWindowBounds {
            x: pos.x.max(0),
            y: pos.y.max(0),
            width: size.width,
            height: size.height,
            maximized: true,
        });
    }
    let pos = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    sanitize_bounds(SavedWindowBounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized: false,
    })
}

pub(crate) fn schedule_save_from_window(window: &Window) {
    let app = window.app_handle();
    let Some(tracker) = app.try_state::<WindowBoundsTracker>() else {
        return;
    };
    let next = {
        let Ok(mut guard) = tracker.latest.lock() else {
            return;
        };
        let Some(captured) = capture_from_window(window, guard.as_ref()) else {
            return;
        };
        if guard.as_ref() == Some(&captured) {
            return;
        }
        *guard = Some(captured.clone());
        captured
    };
    let seq = tracker.save_seq.fetch_add(1, Ordering::AcqRel) + 1;
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(SAVE_DEBOUNCE_MS)).await;
        let Some(tracker) = app_clone.try_state::<WindowBoundsTracker>() else {
            return;
        };
        if tracker.save_seq.load(Ordering::Acquire) != seq {
            return;
        }
        if let Some(st) = app_clone.try_state::<crate::AppState>() {
            let root = st.shared_root.clone();
            let _ = tokio::task::spawn_blocking(move || persist_bounds(&root, &next)).await;
        }
    });
}

pub(crate) fn flush_now_from_window(window: &Window) {
    let app = window.app_handle();
    let Some(tracker) = app.try_state::<WindowBoundsTracker>() else {
        return;
    };
    let snapshot = {
        let Ok(mut guard) = tracker.latest.lock() else {
            return;
        };
        if let Some(captured) = capture_from_window(window, guard.as_ref()) {
            *guard = Some(captured);
        }
        guard.clone()
    };
    if let (Some(bounds), Some(st)) = (snapshot, app.try_state::<crate::AppState>()) {
        tracker.save_seq.fetch_add(1, Ordering::AcqRel);
        persist_bounds(&st.shared_root, &bounds);
    }
}

pub(crate) fn flush_cached(app: &AppHandle) {
    let Some(tracker) = app.try_state::<WindowBoundsTracker>() else {
        return;
    };
    let snapshot = tracker.latest.lock().ok().and_then(|g| g.clone());
    if let (Some(bounds), Some(st)) = (snapshot, app.try_state::<crate::AppState>()) {
        persist_bounds(&st.shared_root, &bounds);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_minimized_sentinels_and_tiny_dimensions() {
        assert!(sanitize_bounds(SavedWindowBounds {
            x: -32000,
            y: -32000,
            width: 1200,
            height: 800,
            maximized: false,
        })
        .is_none());
        assert!(sanitize_bounds(SavedWindowBounds {
            x: 100,
            y: 100,
            width: 300,
            height: 200,
            maximized: false,
        })
        .is_none());
        assert!(sanitize_bounds(SavedWindowBounds {
            x: 120,
            y: 80,
            width: 1280,
            height: 820,
            maximized: true,
        })
        .is_some());
    }

    #[test]
    fn clamps_disconnected_monitor_back_onto_primary_screen() {
        let primary = [MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            scale: 1.0,
        }];
        let stranded = SavedWindowBounds {
            x: 2400,
            y: 100,
            width: 1200,
            height: 800,
            maximized: false,
        };
        let clamped = fit_to_monitors(stranded, &primary, (480., 520.));
        assert_eq!(clamped.x, 360);
        assert_eq!(clamped.y, 140);
        assert_eq!(clamped.width, 1200);
        assert_eq!(clamped.height, 800);

        // Visible secondary-monitor placement stays untouched.
        let dual = [
            primary[0],
            MonitorRect {
                x: 1920,
                y: 0,
                width: 1920,
                height: 1080,
                scale: 1.5,
            },
        ];
        let on_second = SavedWindowBounds {
            x: 2100,
            y: 120,
            width: 1200,
            height: 800,
            maximized: false,
        };
        assert_eq!(
            fit_to_monitors(on_second.clone(), &dual, (480., 520.)),
            on_second
        );
    }

    #[test]
    fn startup_and_handoff_agree_on_destination_dpi_and_work_area() {
        let primary = MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
            scale: 1.0,
        };
        let secondary = MonitorRect {
            x: -1920,
            scale: 1.5,
            ..primary
        };
        let screens = [primary, secondary];
        let fit = |b| fit_to_monitors(b, &screens, (480., 520.));
        let original = SavedWindowBounds {
            x: 120,
            y: 90,
            width: 1080,
            height: 710,
            maximized: false,
        };
        assert_eq!(fit(original.clone()), original);
        let scaled = fit(SavedWindowBounds {
            x: -1800,
            ..original.clone()
        });
        assert_eq!((scaled.width, scaled.height), (1080, 780));
        assert_eq!(fit(scaled.clone()), scaled);
        let narrow = SavedWindowBounds {
            width: 480,
            ..original.clone()
        };
        assert_eq!(fit(sanitize_bounds(narrow.clone()).unwrap()), narrow);
        let oversized = fit(SavedWindowBounds {
            width: 3000,
            height: 1200,
            maximized: true,
            ..original
        });
        assert_eq!(
            (oversized.x, oversized.y, oversized.width, oversized.height),
            (0, 0, 1920, 1040)
        );
        assert!(oversized.maximized);
    }

    #[test]
    fn roundtrips_window_bounds_on_disk() {
        let dir = std::env::temp_dir().join(format!("teza-winbounds-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let sample = SavedWindowBounds {
            x: 140,
            y: 90,
            width: 1360,
            height: 860,
            maximized: true,
        };
        persist_bounds(&dir, &sample);
        assert_eq!(load_bounds(&dir), Some(sample));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
