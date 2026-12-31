//! Select only the AI service. Bot identity, messages and memory remain owned by
//! the assigned account. The full service configuration never crosses IPC.
use super::types::BotConfig;
use crate::{profiles::Profiles, AppState};
use zalo_core::ai::{ai_config_file, AiBackend, AiConfig};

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
) -> Result<AiConfig, String> {
    crate::commands::chat::ensure_not_passcode_locked(&state.passcode_locked)?;
    if bot.profile_key.is_empty() {
        return Err("Hãy chọn tài khoản Bot trước.".into());
    }
    let key = bot.ai_owner();
    if key != bot.profile_key {
        profiles.bot_ai_root(&bot.profile_key)?;
    }
    let root = profiles.bot_ai_root(key)?;
    let cfg = if profiles.is_current(key) {
        state.ai_config.lock().await.clone()
    } else {
        tokio::task::spawn_blocking(move || AiConfig::load_from_file(&ai_config_file(&root)))
            .await
            .map_err(|_| "Không đọc được cấu hình AI của tài khoản đã chọn.".to_string())?
    };
    configured(&cfg)?;
    Ok(cfg)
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
