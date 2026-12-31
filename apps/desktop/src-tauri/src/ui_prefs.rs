//! Shared appearance/UI preferences persisted under the root Teza data directory
//! so all signed-in accounts inherit the same theme, font size, density, and language.
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{State, WebviewWindow};
use zalo_core::data_dir::write_private_atomic;

use crate::profiles::Profiles;

const UI_PREFS_FILE: &str = "teza-ui-prefs.json";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct SharedUiPrefs {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub density: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_theme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lang: Option<String>,
}

fn sanitize_ui_prefs(raw: SharedUiPrefs) -> SharedUiPrefs {
    let font_size = raw
        .font_size
        .as_deref()
        .map(str::trim)
        .filter(|v| matches!(*v, "sm" | "md" | "lg" | "xl"))
        .map(str::to_string);
    let density = raw
        .density
        .as_deref()
        .map(str::trim)
        .filter(|v| matches!(*v, "comfortable" | "compact"))
        .map(str::to_string);
    let theme = raw
        .theme
        .as_deref()
        .map(str::trim)
        .filter(|v| {
            !v.is_empty()
                && v.len() <= 32
                && v.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        .map(str::to_string);
    let system_theme = raw
        .system_theme
        .as_deref()
        .map(str::trim)
        .filter(|v| {
            !v.is_empty()
                && v.len() <= 512
                && serde_json::from_str::<serde_json::Value>(v)
                    .map(|val| val.is_object())
                    .unwrap_or(false)
        })
        .map(str::to_string);
    let lang = raw
        .lang
        .as_deref()
        .map(str::trim)
        .filter(|v| matches!(*v, "vi" | "en" | "ko"))
        .map(str::to_string);
    SharedUiPrefs {
        font_size,
        density,
        theme,
        system_theme,
        lang,
    }
}

fn read_shared_ui_prefs(base: &Path) -> SharedUiPrefs {
    let path = base.join(UI_PREFS_FILE);
    let Ok(bytes) = std::fs::read(&path) else {
        return SharedUiPrefs::default();
    };
    serde_json::from_slice::<SharedUiPrefs>(&bytes)
        .map(sanitize_ui_prefs)
        .unwrap_or_default()
}

fn merge_and_save_shared_ui_prefs(
    base: &Path,
    patch: SharedUiPrefs,
) -> Result<SharedUiPrefs, String> {
    let clean = sanitize_ui_prefs(patch);
    let mut merged = read_shared_ui_prefs(base);
    if clean.font_size.is_some() {
        merged.font_size = clean.font_size;
    }
    if clean.density.is_some() {
        merged.density = clean.density;
    }
    if clean.theme.is_some() {
        merged.theme = clean.theme;
    }
    if clean.system_theme.is_some() {
        merged.system_theme = clean.system_theme;
    }
    if clean.lang.is_some() {
        merged.lang = clean.lang;
    }
    let bytes = serde_json::to_vec_pretty(&merged).map_err(|e| e.to_string())?;
    write_private_atomic(&base.join(UI_PREFS_FILE), &bytes).map_err(|e| e.to_string())?;
    Ok(merged)
}

#[tauri::command]
pub(crate) fn profiles_ui_prefs_get(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
) -> Result<SharedUiPrefs, String> {
    let label = window.label();
    if label != "main" && !label.starts_with("popout-") {
        return Err("Chỉ cửa sổ Teza mới được đọc tùy chọn giao diện.".into());
    }
    Ok(read_shared_ui_prefs(profiles.base_dir()))
}

#[tauri::command]
pub(crate) fn profiles_ui_prefs_set(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    patch: SharedUiPrefs,
) -> Result<SharedUiPrefs, String> {
    if window.label() != "main" {
        return Err("Chỉ cửa sổ chính mới được lưu tùy chọn giao diện.".into());
    }
    merge_and_save_shared_ui_prefs(profiles.base_dir(), patch)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_ui_prefs_roundtrip_merges_and_sanitizes() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp = std::env::temp_dir().join(format!(
            "teza-ui-prefs-test-{}-{nanos}",
            std::process::id(),
        ));
        std::fs::create_dir_all(&temp).unwrap();

        assert_eq!(read_shared_ui_prefs(&temp), SharedUiPrefs::default());

        let saved = merge_and_save_shared_ui_prefs(
            &temp,
            SharedUiPrefs {
                font_size: Some("lg".into()),
                density: Some("compact".into()),
                theme: Some("blue-slate".into()),
                system_theme: Some(
                    r#"{"enabled":false,"light":"zalo-light","dark":"blue-slate"}"#.into(),
                ),
                lang: Some("vi".into()),
            },
        )
        .unwrap();
        assert_eq!(saved.font_size.as_deref(), Some("lg"));
        assert_eq!(saved.theme.as_deref(), Some("blue-slate"));

        // Invalid fields in subsequent patches are ignored without erasing valid saved values.
        let updated = merge_and_save_shared_ui_prefs(
            &temp,
            SharedUiPrefs {
                font_size: Some("giant".into()),
                density: None,
                theme: Some("BAD THEME!".into()),
                system_theme: Some("not-json".into()),
                lang: Some("en".into()),
            },
        )
        .unwrap();
        assert_eq!(updated.font_size.as_deref(), Some("lg"));
        assert_eq!(updated.density.as_deref(), Some("compact"));
        assert_eq!(updated.theme.as_deref(), Some("blue-slate"));
        assert_eq!(updated.lang.as_deref(), Some("en"));
        assert_eq!(read_shared_ui_prefs(&temp), updated);

        std::fs::remove_dir_all(temp).unwrap();
    }
}
