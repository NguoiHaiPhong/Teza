use tauri::{AppHandle, Emitter, Manager, Webview, WebviewWindow};

use crate::commands::webapp::WEBAPP_LABEL_PREFIX;
use crate::runtime::AppState;

pub(crate) fn set_webview_low_memory(webview: &Webview, low: bool) {
    #[cfg(target_os = "windows")]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;

        let level = if low {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        let _ = webview.with_webview(move |platform_wv| unsafe {
            if let Ok(core) = platform_wv.controller().CoreWebView2() {
                if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                    let _ = wv19.SetMemoryUsageTargetLevel(level);
                }
            }
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (webview, low);
    }
}

pub(crate) fn set_window_low_memory(window: &WebviewWindow, low: bool) {
    #[cfg(target_os = "windows")]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;

        let level = if low {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        let _ = window.with_webview(move |platform_wv| unsafe {
            if let Ok(core) = platform_wv.controller().CoreWebView2() {
                if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                    let _ = wv19.SetMemoryUsageTargetLevel(level);
                }
            }
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, low);
    }
}

#[cfg(windows)]
fn low_physical_memory() -> bool {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: status is a writable MEMORYSTATUSEX with the required size field.
    unsafe { GlobalMemoryStatusEx(&mut status) }.is_err()
        || status.dwMemoryLoad >= 90
        || status.ullAvailPhys < 1024 * 1024 * 1024
}

#[cfg(not(windows))]
fn low_physical_memory() -> bool {
    false
}

pub(crate) async fn sweep_sqlite_cache(st: &AppState) {
    let reader = st.account.store_reader.read().await.clone();
    let store = st.account.store.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let low = low_physical_memory();
        reader.trim_idle_search_cache(low);
        if low {
            if let Ok(store) = store.try_lock() {
                store.shrink_memory();
            }
        }
    })
    .await;
}

pub(crate) fn apply_tray_hidden_memory_profile(app: &AppHandle) {
    if let Some(main_wv) = app.get_webview("main") {
        set_webview_low_memory(&main_wv, true);
    }
    for (label, wv) in app.webviews() {
        if label.starts_with(WEBAPP_LABEL_PREFIX) {
            set_webview_low_memory(&wv, true);
        }
    }
    let _ = app.emit_to("main", "teza://memory-trim", ());

    let app_bg = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(st) = app_bg.try_state::<AppState>() else {
            return;
        };
        st.capture_overlay.destroy_idle_overlay_if_unused(&app_bg);
        st.local_ocr.unload_engine();
        {
            let mut cache = st.account.sticker_cache.lock().await;
            cache.trim_for_low_memory();
        }
        let store_arc = st.account.store.clone();
        let reader_arc = st.account.store_reader.read().await.clone();
        let _ = tokio::task::spawn_blocking(move || {
            reader_arc.shrink_memory();
            if let Ok(store) = store_arc.try_lock() {
                store.shrink_memory();
            }
        })
        .await;
    });
}

pub(crate) fn apply_main_window_active_memory_profile(app: &AppHandle) {
    if let Some(main_wv) = app.get_webview("main") {
        set_webview_low_memory(&main_wv, false);
    }
}
