//! Persists and restores the main window's desktop position, size, and maximized state
//! across restarts (shared across profiles, ignoring Windows minimized sentinels and
//! clamping safely when an external monitor is disconnected).
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Window};
use zalo_core::data_dir::write_private_atomic;

const STATE_FILE: &str = "window_state.json";
const MIN_WIDTH: u32 = 640;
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

fn clamp_to_monitors(bounds: SavedWindowBounds, monitors: &[MonitorRect]) -> SavedWindowBounds {
    if monitors.is_empty() {
        return bounds;
    }
    // Consider visible if at least an 80x48 titlebar strip lies inside any connected monitor.
    let bx1 = bounds.x as i64;
    let by1 = bounds.y as i64;
    let bx2 = bx1 + bounds.width as i64;
    let visible = monitors.iter().any(|m| {
        let mx1 = m.x as i64;
        let my1 = m.y as i64;
        let mx2 = mx1 + m.width as i64;
        let my2 = my1 + m.height as i64;
        let overlap_w = bx2.min(mx2) - bx1.max(mx1);
        let overlap_h = (by1 + 96).min(my2) - by1.max(my1);
        overlap_w >= 80 && overlap_h >= 40 && by1 >= my1 - 32
    });
    if visible {
        return bounds;
    }
    let primary = monitors[0];
    let width = bounds.width.min(primary.width).max(MIN_WIDTH.min(primary.width));
    let height = bounds.height.min(primary.height).max(MIN_HEIGHT.min(primary.height));
    let x = primary.x + ((primary.width.saturating_sub(width)) / 2) as i32;
    let y = primary.y + ((primary.height.saturating_sub(height)) / 2) as i32;
    SavedWindowBounds {
        x,
        y,
        width,
        height,
        maximized: bounds.maximized,
    }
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
    let monitors: Vec<MonitorRect> = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let p = m.position();
            let s = m.size();
            MonitorRect {
                x: p.x,
                y: p.y,
                width: s.width,
                height: s.height,
            }
        })
        .collect();
    let adjusted = clamp_to_monitors(saved, &monitors);
    if let Some(tracker) = app.try_state::<WindowBoundsTracker>() {
        if let Ok(mut guard) = tracker.latest.lock() {
            *guard = Some(adjusted.clone());
        }
    }
    let _ = window.set_size(PhysicalSize::new(adjusted.width, adjusted.height));
    let _ = window.set_position(PhysicalPosition::new(adjusted.x, adjusted.y));
    if adjusted.maximized && !start_hidden {
        let _ = window.maximize();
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
        }];
        let stranded = SavedWindowBounds {
            x: 2400,
            y: 100,
            width: 1200,
            height: 800,
            maximized: false,
        };
        let clamped = clamp_to_monitors(stranded, &primary);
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
            },
        ];
        let on_second = SavedWindowBounds {
            x: 2100,
            y: 120,
            width: 1200,
            height: 800,
            maximized: false,
        };
        assert_eq!(clamp_to_monitors(on_second.clone(), &dual), on_second);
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
