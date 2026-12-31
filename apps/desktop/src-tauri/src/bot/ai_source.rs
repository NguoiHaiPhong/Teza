//! Select only the AI service. Bot identity, messages and memory remain owned by
//! the assigned account. The full service configuration never crosses IPC.
use std::path::PathBuf;
use super::types::BotConfig;
use crate::{profiles::Profiles, AppState};
use zalo_core::ai::{ai_config_file, AiBackend, AiConfig};
use zalo_core::data_dir::StoragePaths;
use zalo_core::relay::RelayConfig;

#[derive(Clone)]
pub(crate) struct ResolvedAiService {
    pub config: AiConfig,
    pub root: PathBuf,
    pub relay: RelayConfig,
}

impl ResolvedAiService {
    pub(crate) fn same_provider(&self, other: &Self) -> bool {
        self.root == other.root && self.config == other.config
    }
}

impl BotConfig {
    pub(crate) fn ai_owner(&self) -> &str {
        if self.ai_source_key.is_empty() {
            &self.profile_key
        } else {
            &self.ai_source_key
        }
    }
}

pub(crate) fn configured(cfg: &AiConfig) -> Result<(), String> {
    if !cfg.enabled {
        return Err("Tài khoản cung cấp AI chưa bật Trợ lý AI. Hãy mở Cài đặt → Trợ lý AI.".into());
    }
    if cfg.backend == AiBackend::CloudApi && cfg.api_key.trim().is_empty() {
        return Err(
            "Tài khoản cung cấp AI chưa có khóa API. Hãy kiểm tra Cài đặt → Trợ lý AI.".into(),
        );
    }
    Ok(())
}

pub(crate) async fn resolve(
    state: &AppState,
    profiles: &Profiles,
    bot: &BotConfig,
) -> Result<ResolvedAiService, String> {
    crate::commands::chat::ensure_not_passcode_locked(&state.passcode_locked)?;
    if bot.profile_key.is_empty() {
        return Err("Hãy chọn tài khoản Bot trước.".into());
    }
    let key = bot.ai_owner();
    if key != bot.profile_key {
        profiles.bot_ai_root(&bot.profile_key)?;
    }
    let root = profiles.bot_ai_root(key)?;
    let (config, relay) = if profiles.is_current(key) {
        (
            state.ai_config.lock().await.clone(),
            state.relay_cfg.lock().await.clone(),
        )
    } else {
        let root_read = root.clone();
        tokio::task::spawn_blocking(move || {
            let ai_cfg = AiConfig::load_from_file(&ai_config_file(&root_read));
            let relay_cfg = StoragePaths::from_dir(root_read)
                .map(|p| RelayConfig::load_from_file(&p.relay_file()))
                .unwrap_or_default();
            (ai_cfg, relay_cfg)
        })
        .await
        .map_err(|_| "Không đọc được cấu hình AI của tài khoản đã chọn.".to_string())?
    };
    configured(&config)?;
    Ok(ResolvedAiService {
        config,
        root,
        relay,
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServiceStatus {
    profile_key: String,
    source_key: String,
    backend: Option<&'static str>,
    model: Option<String>,
    error: Option<String>,
}

impl ServiceStatus {
    pub(crate) fn describe(bot: &BotConfig, resolved: Result<ResolvedAiService, String>) -> Self {
        let (backend, model, error) = match resolved {
            Ok(svc) => (Some(svc.config.backend.as_str()), Some(svc.config.model), None),
            Err(reason) => (None, None, Some(reason)),
        };
        Self {
            profile_key: bot.profile_key.clone(),
            source_key: bot.ai_owner().to_owned(),
            backend,
            model,
            error,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_configs_use_bot_owner_until_explicitly_shared() {
        let mut bot: BotConfig = serde_json::from_str(r#"{"profileKey":"B"}"#).unwrap();
        assert_eq!(bot.ai_owner(), "B");
        bot.ai_source_key = "A".into();
        let dto = serde_json::to_value(&bot).unwrap();
        assert_eq!(dto["aiSourceKey"], "A");
        assert_eq!(bot.ai_owner(), "A");
        assert_eq!(bot.profile_key, "B");
        assert!(dto.get("apiKey").is_none());
    }

    #[test]
    fn service_summary_never_exposes_paths_or_credentials() {
        let cfg = AiConfig {
            api_key: "test-key".into(),
            antigravity_path: "local-path".into(),
            zeroclaw_token: "test-token".into(),
            model: "test-model".into(),
            ..Default::default()
        };
        let bot = BotConfig {
            profile_key: "B".into(),
            ai_source_key: "A".into(),
            ..Default::default()
        };
        let svc = ResolvedAiService {
            config: cfg,
            root: PathBuf::from("secret-root-path"),
            relay: RelayConfig::default(),
        };
        let json = serde_json::to_value(ServiceStatus::describe(&bot, Ok(svc))).unwrap();
        assert_eq!(json["profileKey"], "B");
        assert_eq!(json["sourceKey"], "A");
        assert_eq!(json["model"], "test-model");
        assert_eq!(json.as_object().unwrap().len(), 5);
        for private in ["test-key", "local-path", "test-token", "secret-root-path"] {
            assert!(!json.to_string().contains(private));
        }
    }

    #[test]
    fn unavailable_service_never_falls_back_to_another_provider() {
        let mut cfg = AiConfig {
            enabled: false,
            ..Default::default()
        };
        assert!(configured(&cfg).is_err());
        cfg.enabled = true;
        cfg.backend = AiBackend::CloudApi;
        cfg.api_key.clear();
        assert!(configured(&cfg).is_err());
        cfg.backend = AiBackend::Antigravity;
        assert!(configured(&cfg).is_ok());
    }
}
