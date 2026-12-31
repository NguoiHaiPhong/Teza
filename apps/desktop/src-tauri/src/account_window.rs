//! Each live profile owns its own main webview, session, store and attachment grants.
//! Workers start without a window. Only the coordinator decides which one is visible.
use crate::{
    background::{emit_reply, Headless, Workers},
    parallel::{session_epoch, Query},
    profiles::Profiles,
};
use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow,
    WebviewWindowBuilder,
};
use tokio::sync::Mutex;

const PREFIX: &str = "teza-workspace:";
const FAILED: &str = "WORKSPACE_UNAVAILABLE";

#[derive(Default)]
pub(crate) struct Workspaces {
    visible: Mutex<Option<String>>,
    pending: std::sync::Mutex<Option<Destination>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Destination {
    pub epoch: u64,
    pub thread: String,
}

impl Workspaces {
    pub fn take_destination(&self, epoch: u64) -> Option<String> {
        self.pending
            .lock()
            .ok()?
            .take()
            .filter(|d| d.epoch == epoch)
            .map(|d| d.thread)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Route {
    Account {
        key: String,
        target: Option<Destination>,
    },
    Unified,
    Manage,
    Add,
    Bot,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Frame {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    maximized: bool,
}

fn frame(window: &WebviewWindow) -> Option<Frame> {
    Some(Frame {
        position: window.outer_position().ok()?,
        size: window.inner_size().ok()?,
        maximized: window.is_maximized().ok()?,
    })
}

fn show(window: &WebviewWindow, bounds: Option<Frame>) -> Result<(), String> {
    let _ = window.unminimize();
    if let Some(bounds) = bounds {
        if bounds.maximized {
            let _ = window.maximize();
        } else {
            let _ = window.unmaximize();
            let _ = window.set_position(bounds.position);
            let _ = window.set_size(bounds.size);
        }
    }
    window.show().map_err(|_| FAILED)?;
    let _ = window.set_focus();
    Ok(())
}

// Called through the private worker pipe, never directly through parallel_query.
pub(crate) fn present(
    app: &AppHandle,
    bounds: Option<Frame>,
    target: Option<Destination>,
) -> Result<(), String> {
    if app.try_state::<Headless>().is_none() {
        return Err(FAILED.into());
    }
    let window = match app.get_webview_window("main") {
        Some(window) => window,
        None => {
            let config = app.config().app.windows.first().ok_or(FAILED)?;
            WebviewWindowBuilder::from_config(app, config)
                .and_then(|builder| builder.visible(false).build())
                .map_err(|_| FAILED)?
        }
    };
    // Cold windows read this once after authentication. Warm windows receive
    // only a wake-up and consume the same pending value via profiles_destination.
    let pending = target.is_some();
    *app.state::<Workspaces>()
        .pending
        .lock()
        .map_err(|_| FAILED)? = target;
    show(&window, bounds)?;
    if pending {
        let _ = app.emit_to("main", "teza://workspace-thread", ());
    }
    Ok(())
}

pub(crate) fn conceal(app: &AppHandle) -> Result<(), String> {
    if app.try_state::<Headless>().is_none() {
        return Err(FAILED.into());
    }
    *app.state::<Workspaces>()
        .pending
        .lock()
        .map_err(|_| FAILED)? = None;
    if let Some(window) = app.get_webview_window("main") {
        crate::hide_all_webapp_children(app);
        window.hide().map_err(|_| FAILED)?;
    }
    Ok(())
}

async fn hide_worker(app: &AppHandle, key: &str) {
    if let Some(client) = app.state::<Workers>().client(key) {
        let _ = client.ask(Query::Conceal).await;
    }
}

async fn navigate(
    app: &AppHandle,
    from: Option<&str>,
    route: Route,
    bounds: Option<Frame>,
) -> Result<(), String> {
    let state = app.state::<Workspaces>();
    let mut visible = state.visible.lock().await;
    if visible.as_deref() != from {
        return Err(FAILED.into());
    }
    let main = app.get_webview_window("main").ok_or(FAILED)?;
    if let Route::Account { key, target } = &route {
        if !app.state::<Profiles>().is_current(key) {
            if Some(key.as_str()) == from {
                return Ok(());
            }
            let epoch = session_epoch(app).await?;
            let client = app.state::<Workers>().client(key).ok_or(FAILED)?;
            if client
                .ask(Query::Present {
                    bounds,
                    target: target.clone(),
                })
                .await
                .is_err()
                || session_epoch(app).await != Ok(epoch)
            {
                hide_worker(app, key).await;
                return Err(FAILED.into());
            }
            if let Some(old) = from {
                hide_worker(app, old).await;
            } else {
                crate::hide_all_webapp_children(app);
                if main.hide().is_err() {
                    hide_worker(app, key).await;
                    return Err(FAILED.into());
                }
            }
            *visible = Some(key.clone());
            return Ok(());
        }
    }
    show(&main, bounds)?;
    if let Some(old) = visible.take() {
        hide_worker(app, &old).await;
    }
    if session_epoch(app).await.is_ok() {
        let _ = app.emit_to("main", "teza://workspace-return", route);
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Return {
    route: Route,
    bounds: Option<Frame>,
}

#[tauri::command]
pub(crate) async fn profile_workspace_open(
    window: WebviewWindow,
    route: Route,
) -> Result<(), String> {
    let app = window.app_handle();
    if window.label() != "main" || !window.is_visible().unwrap_or(false) {
        return Err(FAILED.into());
    }
    let bounds = frame(&window);
    if app.try_state::<Headless>().is_some() {
        // Only the coordinator can request a specific conversation.
        if matches!(
            route,
            Route::Account {
                target: Some(_),
                ..
            }
        ) {
            return Err(FAILED.into());
        }
        let json = serde_json::to_string(&Return { route, bounds }).map_err(|_| FAILED)?;
        if json.len() > 1024 || !emit_reply(format!("{PREFIX}{json}")).await {
            return Err(FAILED.into());
        }
        return Ok(());
    }
    session_epoch(app).await?;
    navigate(app, None, route, bounds).await
}

pub(crate) fn accept(app: &AppHandle, key: &str, line: &str) -> bool {
    let Some(body) = line.strip_prefix(PREFIX) else {
        return false;
    };
    if body.len() <= 1024 {
        if let Ok(request) = serde_json::from_str::<Return>(body) {
            let app = app.clone();
            let key = key.to_owned();
            tauri::async_runtime::spawn(async move {
                if navigate(&app, Some(&key), request.route, request.bounds)
                    .await
                    .is_err()
                {
                    // If the requested profile is offline, retain a usable foreground window.
                    recover(&app, Some(&key)).await;
                }
            });
        }
    }
    true
}

async fn recover(app: &AppHandle, key: Option<&str>) {
    let state = app.state::<Workspaces>();
    let mut visible = state.visible.lock().await;
    let Some(old) = visible.as_deref() else {
        return;
    };
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    if let Some(key) = key {
        if old != key || show(&main, None).is_err() {
            return;
        }
    } else if !main.is_visible().unwrap_or(false) {
        return;
    }
    hide_worker(app, old).await;
    *visible = None;
}

pub(crate) fn restore(app: &AppHandle, key: Option<String>) {
    if app.try_state::<Headless>().is_some() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        recover(&app, key.as_deref()).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_pending_thread_is_consumed_once_and_never_crosses_sessions() {
        let state = Workspaces::default();
        for epoch in [8, 7] {
            *state.pending.lock().unwrap() = Some(Destination {
                thread: "dm".into(),
                epoch: 7,
            });
            assert_eq!(
                state.take_destination(epoch).as_deref(),
                (epoch == 7).then_some("dm")
            );
            assert_eq!(state.take_destination(7), None);
        }
    }

    #[test]
    fn return_pipe_only_accepts_known_routes_and_no_extra_data() {
        let parse = |s: &str| serde_json::from_str::<Return>(s).is_ok();
        assert!(parse(r#"{"route":{"kind":"account","key":"home"}}"#));
        assert!(parse(r#"{"route":{"kind":"unified"}}"#));
        assert!(!parse(r#"{"route":{"kind":"send"}}"#));
        assert!(!parse(
            r#"{"route":{"kind":"account","key":"a","path":"b"}}"#
        ));
        assert!(!parse(r#"{"route":{"kind":"manage"},"body":"x"}"#));
    }
}
