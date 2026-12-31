//! Activation is an asynchronous transaction. Only a check for the current
//! account, model choices and configuration generation may enable the Bot.
use super::{ai_source, ai_source::ResolvedAiService, prompt, storage, types::BotConfig, BotManager};
use crate::{profiles::Profiles, AppState};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use zalo_core::ai::{AiCancelToken, AiConfig};

const STALE: &str = "Cấu hình đã thay đổi. Hãy kiểm tra lại trước khi bật Bot.";
const CHECK: &str = "bot-ai-check";

fn models<'a>(bot: &'a BotConfig, service: &'a AiConfig) -> Vec<&'a str> {
    let fast = if bot.fast_model.is_empty() {
        service.model.as_str()
    } else {
        &bot.fast_model
    };
    let mut list = vec![fast];
    if !bot.smart_model.is_empty() && bot.smart_model != fast {
        list.push(&bot.smart_model);
    }
    list
}

fn valid_reply(text: &str) -> bool {
    let decision = prompt::parse_bot_decision(text);
    let cleaned = decision
        .reply_text
        .trim()
        .trim_end_matches(['.', '!', ',']);
    decision.action == "reply" && cleaned.eq_ignore_ascii_case("OK")
}

async fn probe(
    state: &AppState,
    service: &ResolvedAiService,
    bot: &BotConfig,
    cancel: &AiCancelToken,
) -> Result<(), String> {
    for (index, model) in models(bot, &service.config).into_iter().enumerate() {
        if cancel.is_cancelled() {
            return Err(STALE.into());
        }
        let slug = format!("bot-check-{}-{index}", super::memory::now_ms());
        let request = prompt::invoke_sandboxed_ai(
            state,
            service.clone(),
            "Chỉ trả về một đối tượng JSON, không dùng công cụ.".into(),
            r#"Kiểm tra kết nối. Trả về đúng {"action":"reply","replyText":"OK"}."#,
            (model, ""),
            &slug,
            cancel,
        );
        let response = tokio::time::timeout(Duration::from_secs(75), request).await;
        if response.is_err() {
            cancel.cancel();
        }
        // Always shut down the ephemeral probe ACP process (on success, error, or timeout).
        prompt::shutdown_bot_session(state, &slug).await;
        let label = if index == 0 { "nhanh" } else { "chuyên sâu" };
        match response {
            Ok(Ok((text, _))) if valid_reply(&text) => {}
            Ok(Ok(_)) => {
                return Err(format!(
                    "Mô hình {label} trả lời sai định dạng Bot. Hãy chọn lại mô hình."
                ))
            }
            Ok(Err(_)) => {
                return Err(format!(
                    "Không kết nối được mô hình {label}. Kiểm tra đăng nhập, hạn mức và cài đặt AI."
                ))
            }
            Err(_) => {
                return Err(format!(
                    "Mô hình {label} chưa trả lời sau 75 giây. Vui lòng thử lại."
                ));
            }
        }
    }
    Ok(())
}

impl BotManager {
    async fn verify_service(
        &self,
        state: &AppState,
        profiles: &Profiles,
        bot: &BotConfig,
        ticket: u64,
    ) -> Result<(), String> {
        let _single = self
            .check_lock
            .try_lock()
            .map_err(|_| "Đang kiểm tra AI. Hãy đợi kết quả.")?;
        let service = ai_source::resolve(state, profiles, bot).await?;
        let cancel = AiCancelToken::new();
        {
            let generation = self.generation.read().await;
            if *generation != ticket {
                return Err(STALE.into());
            }
            self.active_cancels
                .lock()
                .await
                .insert(CHECK.into(), cancel.clone());
        }
        let result = probe(state, &service, bot, &cancel).await;
        self.active_cancels.lock().await.remove(CHECK);
        result?;
        let latest = ai_source::resolve(state, profiles, bot).await?;
        if *self.generation.read().await != ticket || !latest.same_provider(&service) {
            return Err(STALE.into());
        }
        Ok(())
    }

    pub(crate) async fn apply_config(
        &self,
        state: &AppState,
        profiles: &Profiles,
        mut next: BotConfig,
        emergency: bool,
        restoring: bool,
    ) -> Result<BotConfig, String> {
        if emergency && next.emergency_stopped {
            return self
                .replace_config(&state.shared_root, next, true, None)
                .await;
        }
        let (ticket, prior) = {
            let generation = self.generation.read().await;
            (*generation, self.config.lock().await.clone())
        };
        if restoring && ticket != 0 {
            return Err(STALE.into());
        }
        let resume = emergency && prior.emergency_stopped && prior.enabled;
        if emergency {
            next = prior.clone();
            next.emergency_stopped = false;
        } else {
            next = storage::sanitize_config(next);
            if next.profile_key != prior.profile_key
                || next.ai_owner() != prior.ai_owner()
                || next.fast_model != prior.fast_model
                || next.smart_model != prior.smart_model
            {
                next.enabled = false;
            }
        }
        if resume || (next.enabled && !prior.enabled && !prior.emergency_stopped) {
            self.verify_service(state, profiles, &next, ticket).await?;
        }
        self.replace_config(&state.shared_root, next, emergency, Some(ticket))
            .await
    }
}

pub(crate) fn restore(app: &AppHandle) {
    let mgr = app.state::<BotManager>();
    if !mgr.restore_on_start {
        return;
    }
    let state = app.state::<AppState>();
    if state.passcode_locked.load(Ordering::Acquire) {
        mgr.restore_pending_unlock.store(true, Ordering::Release);
        return;
    }
    spawn_restore_task(app.clone());
}

pub(crate) fn on_passcode_unlocked(app: &AppHandle) {
    if let Some(mgr) = app.try_state::<BotManager>() {
        if mgr.restore_pending_unlock.swap(false, Ordering::AcqRel) {
            spawn_restore_task(app.clone());
        }
    }
}

fn spawn_restore_task(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mgr = app.state::<BotManager>();
        let mut saved = mgr.config.lock().await.clone();
        saved.enabled = true;
        let state = app.state::<AppState>();
        let profiles = app.state::<Profiles>();
        if let Err(error) = mgr
            .apply_config(&state, &profiles, saved, false, true)
            .await
        {
            let generation = mgr.generation.read().await;
            if *generation == 0 {
                *mgr.restore_error.lock().await = Some(error);
            }
        }
        let _ = app.emit_to("main", "teza://bot-status", "");
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_probe_the_effective_models_once_each() {
        let service = AiConfig {
            model: "default".into(),
            ..Default::default()
        };
        let mut bot = BotConfig::default();
        assert_eq!(models(&bot, &service), ["default"]);
        bot.smart_model = "default".into();
        assert_eq!(models(&bot, &service), ["default"]);
        bot.fast_model = "quick".into();
        assert_eq!(models(&bot, &service), ["quick", "default"]);
    }

    #[test]
    fn require_a_valid_bot_response() {
        assert!(valid_reply(r#"{"action":"reply","replyText":"OK"}"#));
        assert!(valid_reply(r#"{"action":"reply","replyText":"OK."}"#));
        for raw in [
            "OK",
            "{}",
            r#"{"action":"ignore","replyText":"OK"}"#,
            r#"{"action":"reply","replyText":"wrong"}"#,
        ] {
            assert!(!valid_reply(raw));
        }
    }
}
