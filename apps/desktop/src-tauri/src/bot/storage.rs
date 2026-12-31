//! Persistent atomic storage and strict sanitization for Bot config, memories, and activity logs.
use std::path::{Path, PathBuf};
use zalo_core::data_dir::write_private_atomic;

use super::types::{
    auto_adaptive_preset, default_role_presets, BotActivityEntry, BotConfig, BotContactProfile,
    BotMemoryStore, BotRolePreset, BotTopicMemory,
};

const BOT_DIR: &str = "bot";
const CONFIG_FILE: &str = "config.json";
const MAX_ACTIVITY_ENTRIES: usize = 120;
const MAX_ROLES: usize = 16;
const MAX_THREAD_RULES: usize = 500;
pub(crate) const MAX_CONTACTS: usize = 1500;
pub(crate) const MAX_TOPICS: usize = 500;

fn bot_dir(shared_root: &Path) -> PathBuf {
    shared_root.join(BOT_DIR)
}

fn safe_slot_token(key: &str) -> String {
    let clean: String = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    if clean.is_empty() {
        "default".to_string()
    } else {
        clean
    }
}

fn sanitize_short(raw: &str, max_chars: usize) -> String {
    raw.chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .collect::<String>()
        .trim()
        .chars()
        .take(max_chars)
        .collect()
}

pub(crate) fn sanitize_role(mut role: BotRolePreset) -> BotRolePreset {
    role.id = safe_slot_token(&role.id);
    role.name = sanitize_short(&role.name, 60);
    if role.name.is_empty() {
        role.name = role.id.clone();
    }
    role.instructions = sanitize_short(&role.instructions, 2000);
    role.knowledge_dir = sanitize_short(&role.knowledge_dir, 512);
    role.handoff_keywords = role
        .handoff_keywords
        .into_iter()
        .map(|k| sanitize_short(&k, 64))
        .filter(|k| !k.is_empty())
        .take(24)
        .collect();
    role
}

pub(crate) fn sanitize_config(mut cfg: BotConfig) -> BotConfig {
    cfg.profile_key = sanitize_short(&cfg.profile_key, 80);
    cfg.ai_source_key = sanitize_short(&cfg.ai_source_key, 80);
    cfg.bot_name = sanitize_short(&cfg.bot_name, 80);
    cfg.debounce_secs = cfg.debounce_secs.clamp(1, 30);
    cfg.min_delay_ms = cfg.min_delay_ms.clamp(300, 15_000);
    cfg.max_delay_ms = cfg.max_delay_ms.clamp(cfg.min_delay_ms, 30_000);
    cfg.human_takeover_mins = cfg.human_takeover_mins.clamp(1, 240);
    cfg.max_replies_per_hour_per_thread = cfg.max_replies_per_hour_per_thread.clamp(1, 120);
    cfg.max_replies_per_hour_global = cfg.max_replies_per_hour_global.clamp(1, 400);
    cfg.min_interval_secs_per_thread = cfg.min_interval_secs_per_thread.clamp(2, 300);
    cfg.memory_batch_interval = cfg.memory_batch_interval.clamp(5, 100);
    cfg.fast_model = sanitize_short(&cfg.fast_model, 120);
    cfg.smart_model = sanitize_short(&cfg.smart_model, 120);

    let mut roles: Vec<BotRolePreset> = cfg
        .roles
        .into_iter()
        .take(MAX_ROLES)
        .map(sanitize_role)
        .collect();
    if roles.is_empty() {
        roles = default_role_presets();
    } else if !roles.iter().any(|r| r.id == "auto_adaptive") && roles.len() < MAX_ROLES {
        roles.insert(0, auto_adaptive_preset());
    }
    let has_role = |id: &str| roles.iter().any(|r| r.id == id);
    let fallback_role = roles[0].id.clone();
    if !has_role(&cfg.default_dm_role_id) {
        cfg.default_dm_role_id = fallback_role.clone();
    }
    if !has_role(&cfg.default_group_role_id) {
        cfg.default_group_role_id = fallback_role.clone();
    }
    cfg.roles = roles;

    let mut rules = std::collections::HashMap::new();
    for (tid, mut rule) in cfg.thread_rules.into_iter().take(MAX_THREAD_RULES) {
        let clean_tid = sanitize_short(&tid, 128);
        if clean_tid.is_empty() {
            continue;
        }
        rule.thread_id = clean_tid.clone();
        rule.thread_title = sanitize_short(&rule.thread_title, 120);
        if !cfg.roles.iter().any(|r| r.id == rule.role_id) {
            rule.role_id = fallback_role.clone();
        }
        rule.custom_note = sanitize_short(&rule.custom_note, 600);
        rules.insert(clean_tid, rule);
    }
    cfg.thread_rules = rules;

    cfg.blacklist_thread_ids = cfg
        .blacklist_thread_ids
        .into_iter()
        .map(|s| sanitize_short(&s, 128))
        .filter(|s| !s.is_empty())
        .take(300)
        .collect();
    cfg.blacklist_sender_ids = cfg
        .blacklist_sender_ids
        .into_iter()
        .map(|s| sanitize_short(&s, 128))
        .filter(|s| !s.is_empty())
        .take(300)
        .collect();
    cfg
}

pub(crate) fn sanitize_contact(mut c: BotContactProfile) -> BotContactProfile {
    c.sender_id = sanitize_short(&c.sender_id, 128);
    c.display_name = sanitize_short(&c.display_name, 100);
    c.alias = sanitize_short(&c.alias, 100);
    c.addressing_style = sanitize_short(&c.addressing_style, 120);
    c.tone = sanitize_short(&c.tone, 180);
    c.interests = sanitize_short(&c.interests, 240);
    c.notes = sanitize_short(&c.notes, 400);
    c.source = sanitize_short(&c.source, 32);
    if c.source.is_empty() {
        c.source = "manual".to_string();
    }
    c
}

pub(crate) fn sanitize_topic(mut t: BotTopicMemory) -> BotTopicMemory {
    t.thread_id = sanitize_short(&t.thread_id, 128);
    t.thread_title = sanitize_short(&t.thread_title, 120);
    t.summary = sanitize_short(&t.summary, 900);
    t.open_items = sanitize_short(&t.open_items, 500);
    t.facts = sanitize_short(&t.facts, 700);
    t.source = sanitize_short(&t.source, 32);
    if t.source.is_empty() {
        t.source = "manual".to_string();
    }
    t
}

pub(crate) fn load_config(shared_root: &Path) -> BotConfig {
    let path = bot_dir(shared_root).join(CONFIG_FILE);
    let Ok(bytes) = std::fs::read(&path) else {
        return BotConfig::default();
    };
    // Older builds used the foreground service implicitly. Require a fresh opt-in
    // before routing a running Bot to an account-specific service.
    let Ok(raw) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return BotConfig::default();
    };
    let legacy = raw.get("aiSourceKey").is_none();
    let mut cfg = serde_json::from_value::<BotConfig>(raw).map(sanitize_config).unwrap_or_default();
    if legacy { cfg.enabled = false; }
    cfg
}

pub(crate) fn save_config(shared_root: &Path, cfg: &BotConfig) -> Result<BotConfig, String> {
    let clean = sanitize_config(cfg.clone());
    let dir = bot_dir(shared_root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec_pretty(&clean).map_err(|e| e.to_string())?;
    write_private_atomic(&dir.join(CONFIG_FILE), &bytes).map_err(|e| e.to_string())?;
    Ok(clean)
}

pub(crate) fn load_memory(shared_root: &Path, profile_key: &str) -> BotMemoryStore {
    let file = format!("memory_{}.json", safe_slot_token(profile_key));
    let path = bot_dir(shared_root).join(file);
    let Ok(bytes) = std::fs::read(&path) else {
        return BotMemoryStore::default();
    };
    serde_json::from_slice::<BotMemoryStore>(&bytes).unwrap_or_default()
}

pub(crate) fn save_memory(
    shared_root: &Path,
    profile_key: &str,
    mut bounded: BotMemoryStore,
) -> Result<BotMemoryStore, String> {
    while bounded.contacts.len() > MAX_CONTACTS {
        if let Some(oldest) = bounded
            .contacts
            .iter()
            .min_by_key(|(_, v)| v.updated_ts)
            .map(|(k, _)| k.clone())
        {
            bounded.contacts.remove(&oldest);
        } else {
            break;
        }
    }
    while bounded.topics.len() > MAX_TOPICS {
        if let Some(oldest) = bounded
            .topics
            .iter()
            .min_by_key(|(_, v)| v.updated_ts)
            .map(|(k, _)| k.clone())
        {
            bounded.topics.remove(&oldest);
        } else {
            break;
        }
    }
    let dir = bot_dir(shared_root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = format!("memory_{}.json", safe_slot_token(profile_key));
    let bytes = serde_json::to_vec_pretty(&bounded).map_err(|e| e.to_string())?;
    write_private_atomic(&dir.join(file), &bytes).map_err(|e| e.to_string())?;
    Ok(bounded)
}

pub(crate) fn load_activity(shared_root: &Path, profile_key: &str) -> Vec<BotActivityEntry> {
    let file = format!("activity_{}.json", safe_slot_token(profile_key));
    let path = bot_dir(shared_root).join(file);
    let Ok(bytes) = std::fs::read(&path) else {
        return Vec::new();
    };
    serde_json::from_slice::<Vec<BotActivityEntry>>(&bytes).unwrap_or_default()
}

pub(crate) fn save_activity(
    shared_root: &Path,
    profile_key: &str,
    entries: &[BotActivityEntry],
) -> Result<(), String> {
    let dir = bot_dir(shared_root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = format!("activity_{}.json", safe_slot_token(profile_key));
    let trimmed: Vec<&BotActivityEntry> = entries.iter().take(MAX_ACTIVITY_ENTRIES).collect();
    let bytes = serde_json::to_vec_pretty(&trimmed).map_err(|e| e.to_string())?;
    write_private_atomic(&dir.join(file), &bytes).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bot_config_and_memory_roundtrip_and_sanitize() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp = std::env::temp_dir().join(format!("teza-bot-store-{nanos}"));
        std::fs::create_dir_all(&temp).unwrap();

        let cfg = BotConfig {
            enabled: true,
            profile_key: "account-abc".into(),
            debounce_secs: 999, // clamped to 30
            min_delay_ms: 5000,
            max_delay_ms: 1000, // clamped >= min_delay_ms
            ..Default::default()
        };
        let saved = save_config(&temp, &cfg).unwrap();
        assert_eq!(saved.debounce_secs, 30);
        assert_eq!(saved.max_delay_ms, 5000);
        assert_eq!(load_config(&temp).profile_key, "account-abc");
        let mut legacy = serde_json::to_value(&saved).unwrap();
        legacy.as_object_mut().unwrap().remove("aiSourceKey");
        legacy["enabled"] = serde_json::json!(true);
        std::fs::write(bot_dir(&temp).join(CONFIG_FILE), legacy.to_string()).unwrap();
        let migrated = load_config(&temp);
        assert!(!migrated.enabled);
        assert_eq!(migrated.profile_key, saved.profile_key);

        let mut mem = BotMemoryStore::default();
        mem.contacts.insert(
            "u1".into(),
            sanitize_contact(BotContactProfile {
                sender_id: "u1".into(),
                display_name: "Anh Hùng".into(),
                tone: "Thân mật".into(),
                ..Default::default()
            }),
        );
        save_memory(&temp, "account-abc", mem).unwrap();
        let reloaded = load_memory(&temp, "account-abc");
        assert_eq!(reloaded.contacts.get("u1").unwrap().display_name, "Anh Hùng");

        std::fs::remove_dir_all(temp).unwrap();
    }
}
