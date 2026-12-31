//! A foreground process owns exactly one profile for its entire lifetime.
//! Never swap a session under live tasks, queued IPC or open database handles.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State, WebviewWindow};
use zalo_core::data_dir::{write_private_atomic, StoragePaths};
use zalo_core::session::{AccountProfile, Session};

use crate::AppState;
const HOME: &str = "home";
const INDEX: &str = "teza-profiles.json";
const BAD: &str = "Danh sách tài khoản không hợp lệ. Dữ liệu gốc vẫn được giữ.";

fn default_true() -> bool {
    true
}

fn sanitize_label(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(40)
        .collect()
}

fn normalize_profile_avatar(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.ends_with("/default") {
        return String::new();
    }
    let normalized = if let Some(rest) = trimmed.strip_prefix("//") {
        format!("https://{rest}")
    } else if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        trimmed.to_string()
    } else {
        return String::new();
    };
    normalized.chars().take(512).collect()
}

#[derive(Clone, Serialize, Deserialize)]
struct Slot {
    #[serde(default)]
    rules: Rules,
    key: String,
    #[serde(default)]
    uid: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    avatar: String,
    #[serde(default)]
    label: String,
    #[serde(default = "default_true")]
    include_in_merged: bool,
    #[serde(default)]
    background: bool,
}
impl Slot {
    fn blank(key: String) -> Self {
        Self {
            key,
            rules: Rules::default(),
            uid: String::new(),
            name: String::new(),
            avatar: String::new(),
            label: String::new(),
            include_in_merged: true,
            background: false,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Index {
    #[serde(default)]
    reopen: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    destination: Option<String>,
    active: String,
    slots: Vec<Slot>,
}

impl Default for Index {
    fn default() -> Self {
        Self {
            reopen: 0,
            destination: None,
            active: HOME.into(),
            slots: vec![Slot::blank(HOME.into())],
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct Rules {
    direct: bool,
    group: bool,
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Serialize, Deserialize)]
struct Destination {
    key: String,
    uid: String,
    thread: String,
    expires: u64,
}
impl Destination {
    fn seal(&self) -> Result<String, String> {
        let json = serde_json::to_string(self).map_err(|e| e.to_string())?;
        zalo_core::dpapi::protect_secret(&json).map_err(|e| e.to_string())
    }
    fn resolve(sealed: &str, key: &str, uid: &str, at: u64) -> Option<String> {
        let json = zalo_core::dpapi::unprotect_secret(sealed).ok()?;
        let target: Self = serde_json::from_str(&json).ok()?;
        (target.key == key && target.uid == uid && target.expires >= at && !uid.is_empty())
            .then_some(target.thread)
    }
}

fn valid_key(key: &str) -> bool {
    key == HOME
        || key.strip_prefix("account-").is_some_and(|id| {
            id.len() == 32
                && id
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        })
}

impl Index {
    fn validate(&self) -> Result<(), String> {
        let mut keys = std::collections::HashSet::new();
        let mut uids = std::collections::HashSet::new();
        for slot in &self.slots {
            if !valid_key(&slot.key)
                || !keys.insert(slot.key.as_str())
                || (!slot.uid.is_empty() && !uids.insert(&slot.uid))
            {
                return Err(BAD.into());
            }
        }
        if !keys.contains(HOME) || !keys.contains(self.active.as_str()) {
            return Err(BAD.into());
        }
        Ok(())
    }
    fn bind(&mut self, profile: &AccountProfile) -> Result<(), String> {
        let uid = profile.uid.trim();
        if uid.is_empty() {
            return Err("Chưa xác định được tài khoản Zalo.".into());
        }
        if self
            .slots
            .iter()
            .any(|s| s.key != self.active && s.uid == uid)
        {
            return Err(
                "Tài khoản này đã có trong danh sách. Hãy chuyển sang hồ sơ tương ứng.".into(),
            );
        }
        let multi = self.slots.len() > 1;
        let slot = self
            .slots
            .iter_mut()
            .find(|s| s.key == self.active)
            .ok_or(BAD)?;
        if multi && !slot.uid.is_empty() && slot.uid != uid {
            return Err("Hồ sơ này thuộc tài khoản khác. Hãy chọn Thêm tài khoản.".into());
        }
        if slot.uid != uid {
            slot.background = false;
        }
        slot.uid = uid.into();
        slot.name = profile.display_name.trim().chars().take(100).collect();
        let avatar = normalize_profile_avatar(&profile.avatar);
        if !avatar.is_empty() {
            slot.avatar = avatar;
        }
        Ok(())
    }
    fn reorder(&mut self, keys: &[String]) -> Result<(), String> {
        if keys.len() != self.slots.len() {
            return Err("Danh sách sắp xếp tài khoản không khớp.".into());
        }
        let mut by_key: std::collections::HashMap<String, Slot> = self
            .slots
            .iter()
            .cloned()
            .map(|s| (s.key.clone(), s))
            .collect();
        let mut ordered = Vec::with_capacity(keys.len());
        for key in keys {
            let slot = by_key
                .remove(key)
                .ok_or_else(|| "Danh sách sắp xếp tài khoản không khớp.".to_string())?;
            ordered.push(slot);
        }
        self.slots = ordered;
        self.validate()
    }
    fn activate(&mut self, key: Option<&str>) -> Result<(), String> {
        if let Some(target) = key {
            if target == self.active || !self.slots.iter().any(|s| s.key == target) {
                return Err("Không thể chuyển đến hồ sơ này.".into());
            }
            self.active = target.into();
        } else {
            if let Some(blank) = self.slots.iter().find(|s| s.uid.is_empty()) {
                if blank.key == self.active {
                    return Err("Hãy đăng nhập bằng mã QR trong hồ sơ này.".into());
                }
                self.active = blank.key.clone();
            } else {
                let token =
                    zalo_core::media_vault::generate_protocol_token().map_err(|e| e.to_string())?;
                self.active = format!("account-{}", &token[..32]);
                self.slots.push(Slot::blank(self.active.clone()));
            }
        }
        self.validate()
    }
}

fn folder(base: &Path, key: &str) -> PathBuf {
    debug_assert!(valid_key(key));
    if key == HOME {
        base.to_owned()
    } else {
        base.join("profiles").join(key)
    }
}

pub(crate) struct Profiles {
    base: PathBuf,
    current: String,
    index: Mutex<Index>,
}

impl Profiles {
    pub(crate) fn base_dir(&self) -> &Path {
        &self.base
    }

    pub fn open(base: PathBuf) -> Result<Self, String> {
        let index: Index = match std::fs::read(base.join(INDEX)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| BAD)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Index::default(),
            Err(e) => return Err(e.to_string()),
        };
        index.validate()?;
        Ok(Self {
            base,
            current: index.active.clone(),
            index: Mutex::new(index),
        })
    }
    /// Never abort startup if `teza-profiles.json` was corrupted on disk.
    /// Quarantine the unreadable index file and fall back cleanly to the `home` profile.
    pub fn open_or_recover(base: PathBuf) -> Self {
        match Self::open(base.clone()) {
            Ok(profiles) => profiles,
            Err(err) => {
                let index_path = base.join(INDEX);
                if index_path.exists() {
                    let backup = base.join(format!("teza-profiles.corrupt-{}.json", now()));
                    let _ = std::fs::rename(&index_path, &backup);
                }
                eprintln!(
                    "[profiles] invalid account index ({err}); quarantined and fell back to home profile"
                );
                Self {
                    base,
                    current: HOME.into(),
                    index: Mutex::new(Index::default()),
                }
            }
        }
    }
    pub fn is_current(&self, key: &str) -> bool {
        self.current == key
    }
    pub(crate) fn current_key(&self) -> &str {
        &self.current
    }
    pub fn reopening(&self) -> bool {
        self.index
            .lock()
            .is_ok_and(|idx| idx.reopen > 0 && now().abs_diff(idx.reopen) < 120)
    }
    pub fn allows(&self, group: bool) -> bool {
        self.index.lock().is_ok_and(|idx| {
            idx.slots
                .iter()
                .find(|s| s.key == self.current)
                .is_some_and(|s| if group { s.rules.group } else { s.rules.direct })
        })
    }
    pub fn global_paths(&self) -> StoragePaths {
        StoragePaths {
            root: self.base.clone(),
        }
    }

    pub fn background_keys(&self) -> Vec<String> {
        let index = self.index.lock().unwrap_or_else(|e| e.into_inner());
        index
            .slots
            .iter()
            .filter(|s| {
                s.key != index.active
                    && s.background
                    && !s.uid.is_empty()
                    && folder(&self.base, &s.key).join("session.json").is_file()
            })
            .map(|s| s.key.clone())
            .collect()
    }

    pub fn use_background(&mut self, key: String) -> Option<String> {
        if !self.background_keys().contains(&key) {
            return None;
        }
        let index = self.index.lock().ok()?;
        let uid = index.slots.iter().find(|s| s.key == key)?.uid.clone();
        self.current = key;
        Some(uid)
    }

    /// Resolve a registered, signed-in profile for Bot AI. Never accept a path from IPC.
    pub(crate) fn bot_ai_root(&self, key: &str) -> Result<PathBuf, String> {
        let available = valid_key(key)
            && self.index.lock().map_err(|_| BAD)?.slots.iter().any(|slot| {
                slot.key == key && (!slot.uid.is_empty() || self.is_current(key))
            });
        if !available {
            return Err("Tài khoản không còn trong danh sách. Hãy chọn lại.".into());
        }
        let root = folder(&self.base, key);
        if !root.join("session.json").is_file() {
            return Err("Tài khoản đã đăng xuất. Hãy đăng nhập lại.".into());
        }
        if !self.is_current(key) && crate::commands::settings::is_passcode_enabled_on_disk(&root) {
            return Err("Tài khoản có mã khóa. Hãy chuyển sang tài khoản đó và mở khóa.".into());
        }
        Ok(root)
    }

    pub fn paths(&self) -> Result<StoragePaths, String> {
        StoragePaths::from_dir(folder(&self.base, &self.current)).map_err(|e| e.to_string())
    }
    pub fn configure(&self, config: &mut tauri::Config) {
        if self.current != HOME {
            let root = folder(&self.base, &self.current).join("webview");
            config.app.app_directories_override =
                Some(tauri::utils::config::AppDirectoriesOverride::Root(root));
        }
    }
    fn update(&self, change: impl FnOnce(&mut Index) -> Result<(), String>) -> Result<(), String> {
        let mut saved = self.index.lock().map_err(|_| BAD)?;
        if saved.active != self.current {
            return Err("Teza đang đổi tài khoản.".into());
        }
        let mut next = saved.clone();
        change(&mut next)?;
        next.validate()?;
        let bytes = serde_json::to_vec(&next).map_err(|e| e.to_string())?;
        write_private_atomic(&self.base.join(INDEX), &bytes).map_err(|e| e.to_string())?;
        *saved = next;
        Ok(())
    }
    pub fn validate_login(&self, profile: &AccountProfile) -> Result<(), String> {
        let saved = self.index.lock().map_err(|_| BAD)?;
        if saved.active != self.current {
            return Err("Teza đang đổi tài khoản.".into());
        }
        let mut preview = saved.clone();
        preview.bind(profile)?;
        preview.validate()
    }
    pub fn accept_login(&self, profile: &AccountProfile) -> Result<(), String> {
        self.update(|idx| idx.bind(profile))
    }
    pub fn sync_profile_meta(&self, profile: &AccountProfile) {
        if !self.base.join(INDEX).is_file() || profile.uid.trim().is_empty() {
            return;
        }
        let next_name: String = profile.display_name.trim().chars().take(100).collect();
        let next_avatar = normalize_profile_avatar(&profile.avatar);
        let _ = self.update(|idx| {
            let Some(slot) = idx.slots.iter_mut().find(|s| s.key == idx.active) else {
                return Ok(());
            };
            if !slot.uid.is_empty() && slot.uid != profile.uid.trim() {
                return Ok(());
            }
            if !next_name.is_empty() {
                slot.name = next_name;
            }
            if !next_avatar.is_empty() {
                slot.avatar = next_avatar;
            }
            Ok(())
        });
    }
    fn rows(
        &self,
        live: &Session,
        workers: &crate::background::Workers,
    ) -> Result<Vec<ProfileRow>, String> {
        // Drop the index guard before filesystem access or worker lookups.
        let idx = self.index.lock().map_err(|_| BAD)?.clone();
        Ok(idx
            .slots
            .iter()
            .map(|s| {
                let active = s.key == self.current;
                let signed_in = if active {
                    live.is_authenticated()
                } else {
                    folder(&self.base, &s.key).join("session.json").is_file()
                };
                let name = if active && signed_in {
                    live.profile.display_name.clone()
                } else {
                    s.name.clone()
                };
                let uid = if active && signed_in && !live.profile.uid.trim().is_empty() {
                    live.profile.uid.trim().to_string()
                } else {
                    s.uid.clone()
                };
                let avatar = if active && signed_in && !live.profile.avatar.trim().is_empty() {
                    live.profile.avatar.trim().to_string()
                } else {
                    s.avatar.clone()
                };
                ProfileRow {
                    key: s.key.clone(),
                    uid,
                    name,
                    avatar,
                    label: s.label.clone(),
                    include_in_merged: s.include_in_merged,
                    active,
                    signed_in,
                    home: s.key == HOME,
                    coordinator: s.key == idx.active,
                    background: s.background || (!active && s.key == idx.active),
                    connected: !active && (s.key == idx.active || workers.connected(&s.key)),
                    notice: workers.latest(&s.key),
                }
            })
            .collect())
    }
    fn forget(&self, key: &str) -> Result<(), String> {
        self.update(|idx| {
            if key == HOME || key == self.current || !idx.slots.iter().any(|s| s.key == key) {
                return Err("Hãy chuyển khỏi tài khoản này trước.".into());
            }
            if folder(&self.base, key)
                .join("session.json")
                .try_exists()
                .map_err(|e| e.to_string())?
            {
                return Err("Hãy đăng xuất tài khoản trước khi gỡ hồ sơ.".into());
            }
            idx.slots.retain(|s| s.key != key);
            Ok(())
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileRow {
    key: String,
    uid: String,
    name: String,
    avatar: String,
    label: String,
    include_in_merged: bool,
    active: bool,
    signed_in: bool,
    home: bool,
    coordinator: bool,
    background: bool,
    connected: bool,
    notice: u64,
}

fn allowed(label: &str, state: &AppState) -> Result<(), String> {
    if label != "main" {
        return Err("Chỉ có thể đổi tài khoản ở cửa sổ chính.".into());
    }
    crate::commands::chat::ensure_not_passcode_locked(&state.passcode_locked)
}

#[tauri::command]
pub(crate) async fn profiles_list(
    window: WebviewWindow,
    state: State<'_, AppState>,
    profiles: State<'_, Profiles>,
) -> Result<Vec<ProfileRow>, String> {
    allowed(window.label(), &state)?;
    let live = state.session.lock().await;
    profiles.rows(&live, &window.state::<crate::background::Workers>())
}

#[tauri::command]
pub(crate) async fn profiles_background(
    window: WebviewWindow,
    state: State<'_, AppState>,
    profiles: State<'_, Profiles>,
    enabled: bool,
    key: Option<String>,
) -> Result<(), String> {
    allowed(window.label(), &state)?;
    let target = key.unwrap_or_else(|| profiles.current.clone());
    if !valid_key(&target) {
        return Err("Hồ sơ tài khoản không hợp lệ.".into());
    }
    let is_current = profiles.is_current(&target);
    if is_current {
        let live = state.session.lock().await;
        allowed(window.label(), &state)?;
        if !live.is_authenticated() {
            return Err("Vui lòng đăng nhập trước.".into());
        }
        profiles.update(|idx| {
            idx.bind(&live.profile)?;
            let current = idx
                .slots
                .iter_mut()
                .find(|s| s.key == idx.active)
                .ok_or(BAD)?;
            current.background = enabled;
            Ok(())
        })?;
        return Ok(());
    }

    let base = profiles.base.clone();
    profiles.update(|idx| {
        let slot = idx
            .slots
            .iter_mut()
            .find(|s| s.key == target)
            .ok_or("Không tìm thấy hồ sơ tài khoản.")?;
        if enabled
            && (slot.uid.is_empty() || !folder(&base, &target).join("session.json").is_file())
        {
            return Err("Tài khoản này chưa đăng nhập nên chưa thể chạy nền.".into());
        }
        slot.background = enabled;
        Ok(())
    })?;

    if enabled {
        window
            .state::<crate::background::Workers>()
            .start(window.app_handle(), &profiles);
    } else {
        let app_handle = window.app_handle().clone();
        let stop_target = target.clone();
        let _ = tokio::task::spawn_blocking(move || {
            app_handle
                .state::<crate::background::Workers>()
                .stop_key(&stop_target);
        })
        .await;
    }
    let _ = window
        .app_handle()
        .emit("teza://background-inbox-dirty", &target);
    Ok(())
}

#[tauri::command]
pub(crate) async fn profiles_update_meta(
    window: WebviewWindow,
    state: State<'_, AppState>,
    profiles: State<'_, Profiles>,
    key: String,
    label: Option<String>,
    include_in_merged: Option<bool>,
) -> Result<(), String> {
    allowed(window.label(), &state)?;
    if !valid_key(&key) {
        return Err("Hồ sơ tài khoản không hợp lệ.".into());
    }
    let live = state.session.lock().await;
    allowed(window.label(), &state)?;
    profiles.update(|idx| {
        if key == idx.active && live.is_authenticated() {
            idx.bind(&live.profile)?;
        }
        let slot = idx
            .slots
            .iter_mut()
            .find(|s| s.key == key)
            .ok_or("Không tìm thấy hồ sơ tài khoản.")?;
        if let Some(next_label) = label {
            slot.label = sanitize_label(&next_label);
        }
        if let Some(include) = include_in_merged {
            slot.include_in_merged = include;
        }
        Ok(())
    })
}

#[tauri::command]
pub(crate) fn profiles_reorder(
    window: WebviewWindow,
    state: State<'_, AppState>,
    profiles: State<'_, Profiles>,
    keys: Vec<String>,
) -> Result<(), String> {
    allowed(window.label(), &state)?;
    profiles.update(|idx| idx.reorder(&keys))
}

#[tauri::command]
pub(crate) fn profiles_forget(
    window: WebviewWindow,
    state: State<'_, AppState>,
    profiles: State<'_, Profiles>,
    key: String,
) -> Result<(), String> {
    allowed(window.label(), &state)?;
    profiles.forget(&key)?;
    window.state::<crate::background::Workers>().stop_key(&key);
    Ok(())
}

#[tauri::command]
pub(crate) async fn profiles_destination(
    window: WebviewWindow,
    state: State<'_, AppState>,
    profiles: State<'_, Profiles>,
) -> Result<Option<String>, String> {
    allowed(window.label(), &state)?;
    if window.try_state::<crate::background::Headless>().is_some() {
        let epoch = crate::parallel::session_epoch(window.app_handle()).await?;
        return Ok(window.state::<crate::account_window::Workspaces>().take_destination(epoch));
    }
    let live = state.session.lock().await;
    if !live.is_authenticated()
        || profiles
            .index
            .lock()
            .map_err(|_| BAD)?
            .destination
            .is_none()
    {
        return Ok(None);
    }
    let mut target = None;
    profiles.update(|idx| {
        if let Some(sealed) = idx.destination.take() {
            target = Destination::resolve(
                &sealed,
                &profiles.current,
                live.profile.uid.trim(),
                now(),
            );
        }
        Ok(())
    })?;
    if let Some(id) = target {
        let store = state.store.lock().await;
        if store
            .get_thread_by_id(&id)
            .ok()
            .flatten()
            .is_some_and(|t| !t.is_hidden && !t.is_archived)
        {
            allowed(window.label(), &state)?;
            return Ok(Some(id));
        }
    }
    Ok(None)
}

#[tauri::command]
pub(crate) async fn profiles_activate(
    window: WebviewWindow,
    state: State<'_, AppState>,
    profiles: State<'_, Profiles>,
    key: Option<String>,
    notice: Option<u64>,
    rules: Option<Rules>,
) -> Result<(), String> {
    allowed(window.label(), &state)?;
    if state
        .call_mgr
        .get_state(true, false, &state.store)
        .await
        .phase
        != teza_call::CallPhase::Idle
    {
        return Err("Hãy kết thúc cuộc gọi trước khi đổi tài khoản.".into());
    }
    let live = state.session.lock().await;
    allowed(window.label(), &state)?;
    let thread = match notice {
        Some(n) => Some(
            window
                .state::<crate::background::Workers>()
                .target(key.as_deref().ok_or(BAD)?, n)
                .ok_or("Thông báo đã cũ. Hãy mở tài khoản từ menu.")?,
        ),
        None => None,
    };
    profiles.update(|idx| {
        if live.is_authenticated() {
            idx.bind(&live.profile)?;
            if let Some(prefs) = rules {
                idx.slots
                    .iter_mut()
                    .find(|s| s.key == idx.active)
                    .ok_or(BAD)?
                    .rules = prefs;
            }
        }
        idx.activate(key.as_deref())?;
        idx.reopen = now();
        idx.destination = if let Some(thread) = thread {
            let to = idx.slots.iter().find(|s| s.key == idx.active).ok_or(BAD)?;
            Some(
                Destination {
                    key: to.key.clone(),
                    uid: to.uid.clone(),
                    thread,
                    expires: now() + 180,
                }
                .seal()?,
            )
        } else {
            None
        };
        Ok(())
    })?;
    drop(live);
    state
        .qr_generation
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    state
        .allow_exit
        .store(true, std::sync::atomic::Ordering::SeqCst);
    window.app_handle().request_restart();
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn user(id: &str) -> AccountProfile {
        AccountProfile {
            uid: id.into(),
            display_name: format!("Name {id}"),
            ..Default::default()
        }
    }
    #[test]
    fn profile_legacy_layout_roundtrip_and_forget() {
        let temp =
            std::env::temp_dir().join(zalo_core::media_vault::generate_protocol_token().unwrap());
        std::fs::create_dir_all(&temp).unwrap();
        let a = Profiles::open(temp.clone()).unwrap();
        let home = a.paths().unwrap();
        assert_eq!(home.session_file(), temp.join("session.json"));
        std::fs::write(home.session_file(), b"untouched").unwrap();
        a.accept_login(&user("11")).unwrap();
        a.update(|idx| idx.activate(None)).unwrap();
        assert!(a.accept_login(&user("11")).is_err());
        let b = Profiles::open(temp.clone()).unwrap();
        let alt = b.paths().unwrap();
        assert_ne!(alt.history_db(Some("11")), home.history_db(Some("11")));
        assert_ne!(alt.session_file(), home.session_file());
        assert!(b.accept_login(&user("11")).is_err());
        b.accept_login(&user("22")).unwrap();
        assert!(b.accept_login(&user("33")).is_err());
        assert!(b.forget(&b.current).is_err());
        std::fs::write(alt.session_file(), b"other").unwrap();
        std::fs::write(alt.root.join("keep"), b"history").unwrap();
        b.update(|idx| idx.activate(Some(HOME))).unwrap();
        let again = Profiles::open(temp.clone()).unwrap();
        assert_eq!(again.current, HOME);
        assert_eq!(again.bot_ai_root(&b.current).unwrap(), alt.root);
        assert!(again.bot_ai_root("../home").is_err());
        std::fs::write(alt.root.join("passcode.json"), b"unreadable").unwrap();
        assert!(again.bot_ai_root(&b.current).is_err());
        std::fs::remove_file(alt.root.join("passcode.json")).unwrap();
        assert!(again.forget(&b.current).is_err());
        std::fs::remove_file(alt.session_file()).unwrap();
        assert!(again.bot_ai_root(&b.current).is_err());
        again.forget(&b.current).unwrap();
        assert_eq!(std::fs::read(alt.root.join("keep")).unwrap(), b"history");
        assert_eq!(std::fs::read(home.session_file()).unwrap(), b"untouched");
        assert_eq!(
            Profiles::open(temp.clone())
                .unwrap()
                .index
                .lock()
                .unwrap()
                .slots
                .len(),
            1
        );
        std::fs::remove_dir_all(temp).unwrap();
    }
    #[test]
    fn profile_rejects_unknown_or_duplicate_slots() {
        let mut idx = Index::default();
        assert!(idx.activate(Some("../bad")).is_err());
        idx.slots.push(Slot::blank("../bad".into()));
        assert!(idx.validate().is_err());
        idx.slots[1].key = HOME.into();
        assert!(idx.validate().is_err());
    }
    #[test]
    fn background_requires_opt_in_matching_session_and_an_inactive_slot() {
        let temp =
            std::env::temp_dir().join(zalo_core::media_vault::generate_protocol_token().unwrap());
        std::fs::create_dir_all(&temp).unwrap();
        let mut profiles = Profiles::open(temp.clone()).unwrap();
        profiles.accept_login(&user("1")).unwrap();
        assert!(profiles.use_background(HOME.into()).is_none());
        profiles.update(|idx| idx.activate(None)).unwrap();
        let b = Profiles::open(temp.clone()).unwrap();
        std::fs::write(temp.join("session.json"), b"session").unwrap();
        assert!(b.background_keys().is_empty());
        b.update(|idx| {
            idx.slots[0].background = true;
            Ok(())
        })
        .unwrap();
        assert_eq!(b.background_keys(), vec![HOME]);
        let mut worker = Profiles::open(temp.clone()).unwrap();
        assert!(worker.use_background("../".into()).is_none());
        assert_eq!(worker.use_background(HOME.into()).as_deref(), Some("1"));
        assert!(worker.accept_login(&user("2")).is_err());
        std::fs::remove_file(temp.join("session.json")).unwrap();
        assert!(b.background_keys().is_empty());
        std::fs::remove_dir_all(temp).unwrap();
    }
    #[test]
    fn notification_destination_requires_profile_uid_and_freshness() {
        let sealed = Destination {
            key: HOME.into(),
            uid: "1".into(),
            thread: "thread-A".into(),
            expires: 100,
        }
        .seal()
        .unwrap();
        assert_eq!(
            Destination::resolve(&sealed, HOME, "1", 90).as_deref(),
            Some("thread-A")
        );
        assert!(Destination::resolve(&sealed, "other", "1", 90).is_none());
        assert!(Destination::resolve(&sealed, HOME, "2", 90).is_none());
        assert!(Destination::resolve(&sealed, HOME, "1", 101).is_none());
    }

    #[test]
    fn profile_unfinished_qr_is_reused() {
        let mut idx = Index::default();
        idx.bind(&user("1")).unwrap();
        idx.activate(None).unwrap();
        let key = idx.active.clone();
        idx.activate(Some(HOME)).unwrap();
        idx.activate(None).unwrap();
        assert_eq!(idx.active, key);
        assert_eq!(idx.slots.len(), 2);
    }

    #[test]
    fn corrupt_profiles_index_recovers_to_home_preserving_session_and_validates_without_write() {
        let temp =
            std::env::temp_dir().join(zalo_core::media_vault::generate_protocol_token().unwrap());
        std::fs::create_dir_all(&temp).unwrap();
        std::fs::write(temp.join("session.json"), b"legacy-session").unwrap();
        std::fs::write(temp.join(INDEX), b"{not valid json").unwrap();

        let recovered = Profiles::open_or_recover(temp.clone());
        assert!(recovered.is_current(HOME));
        assert_eq!(
            std::fs::read(temp.join("session.json")).unwrap(),
            b"legacy-session"
        );
        assert!(!temp.join(INDEX).exists());
        let quarantined = std::fs::read_dir(&temp)
            .unwrap()
            .filter_map(Result::ok)
            .any(|e| e.file_name().to_string_lossy().starts_with("teza-profiles.corrupt-"));
        assert!(quarantined, "corrupt index should be quarantined aside");

        // validate_login checks binding without mutating disk.
        recovered.validate_login(&user("10")).unwrap();
        assert!(!temp.join(INDEX).exists());

        // Startup passcode disk check fails closed on corrupt passcode.json.
        assert!(!crate::commands::settings::is_passcode_enabled_on_disk(&temp));
        std::fs::write(temp.join("passcode.json"), b"{corrupt").unwrap();
        assert!(crate::commands::settings::is_passcode_enabled_on_disk(&temp));
        std::fs::write(
            temp.join("passcode.json"),
            r#"{"enabled":true,"salt":"abc","hash":"def"}"#,
        )
        .unwrap();
        assert!(crate::commands::settings::is_passcode_enabled_on_disk(&temp));
        std::fs::write(temp.join("passcode.json"), r#"{"enabled":false}"#).unwrap();
        assert!(!crate::commands::settings::is_passcode_enabled_on_disk(&temp));

        std::fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn profile_meta_avatar_merged_flag_and_reorder_validate_strictly() {
        let mut idx = Index::default();
        let mut u1 = user("101");
        u1.avatar = "https://s120-ava-talk.zadn.vn/a.jpg".into();
        idx.bind(&u1).unwrap();
        assert_eq!(idx.slots[0].avatar, "https://s120-ava-talk.zadn.vn/a.jpg");
        assert!(idx.slots[0].include_in_merged);

        idx.activate(None).unwrap();
        let second_key = idx.active.clone();
        let mut u2 = user("202");
        u2.avatar = "javascript:alert(1)".into();
        idx.bind(&u2).unwrap();
        assert_eq!(idx.slots[1].avatar, "");

        idx.slots[0].label = sanitize_label("  Shop CSKH \n\t 1  ");
        assert_eq!(idx.slots[0].label, "Shop CSKH  1");
        idx.slots[1].include_in_merged = false;

        // Reorder succeeds for valid exact permutation and rejects missing/duplicate keys.
        idx.reorder(&[second_key.clone(), HOME.into()]).unwrap();
        assert_eq!(idx.slots[0].key, second_key);
        assert_eq!(idx.slots[1].key, HOME);
        assert!(idx.reorder(&[HOME.into()]).is_err());
        assert!(idx.reorder(&[HOME.into(), HOME.into()]).is_err());
        assert!(idx.reorder(&[HOME.into(), "../bad".into()]).is_err());

        // Legacy index JSON without new fields deserializes with safe defaults.
        let legacy: Index = serde_json::from_str(
            r#"{"active":"home","slots":[{"key":"home","uid":"1","name":"Legacy"}]}"#,
        )
        .unwrap();
        assert_eq!(legacy.slots[0].avatar, "");
        assert_eq!(legacy.slots[0].label, "");
        assert!(legacy.slots[0].include_in_merged);
    }
}
