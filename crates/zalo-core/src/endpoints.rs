//! Single source of truth for verified Zalo Web/PC service endpoints.

pub const SERVICE_MAP_V3: &[(&str, &str)] = &[
    ("profile", "https://tt-profile-wpa.chat.zalo.me"),
    ("friend", "https://tt-friend-wpa.chat.zalo.me"),
    ("conversation", "https://tt-convers-wpa.chat.zalo.me"),
    ("chat", "https://tt-chat3-wpa.chat.zalo.me"),
    ("group", "https://tt-group-wpa.chat.zalo.me"),
    ("sticker", "https://tt-sticker-wpa.chat.zalo.me"),
    ("alias", "https://tt-alias-wpa.chat.zalo.me"),
    ("label", "https://label-wpa.chat.zalo.me"),
    ("reaction", "https://reaction.chat.zalo.me"),
    ("emoji_stt", "https://emoji-status.chat.zalo.me"),
    ("zcloud", "https://zcld.chat.zalo.me"),
    ("group_cloud_message", "https://tt-group-cm.api.zaloapp.com"),
    ("file", "https://tt-files-wpa.chat.zalo.me"),
    ("up_file", "https://tt-files-wpa.chat.zalo.me"),
    ("zcloud_up_file", "https://tt-files-wpa.chat.zalo.me"),
    ("group_board", "https://groupboard-wpa.chat.zalo.me"),
    ("friend_board", "https://friendboard-wpa.chat.zalo.me"),
    ("group_poll", "https://tt-group-wpa.chat.zalo.me"),
    ("boards", "https://board-wpa.chat.zalo.me"),
    ("voice_call", "https://voicecall-wpa.chat.zalo.me"),
    ("zfamily", "https://zfml.chat.zalo.me"),
    ("zimsg", "https://zimsg.chat.zalo.me"),
    ("consent", "https://consent.zalo.me"),
    ("aext", "https://aextra-wpa.chat.zalo.me"),
    ("maintenance", "https://maint.chat.zalo.me"),
    ("backuppcmobile", "https://bkpc2mb.zaloapp.com"),
];

/// Full set of Zalo PC 26.11.12 `zpw_service_map_v3` service keys, including
/// server-provisioned services (`media_store`, `chat_e2e`, `ai_features`, etc.)
/// that have no hardcoded fallback URL and are resolved from server config.
pub const KNOWN_SERVICE_MAP_KEYS: &[&str] = &[
    "profile",
    "friend",
    "conversation",
    "chat",
    "group",
    "sticker",
    "alias",
    "label",
    "reaction",
    "emoji_stt",
    "zcloud",
    "group_cloud_message",
    "file",
    "up_file",
    "zcloud_up_file",
    "group_board",
    "friend_board",
    "group_poll",
    "boards",
    "voice_call",
    "media_store",
    "media_store_send2me",
    "chat_e2e",
    "group_e2e",
    "sync_action",
    "push_act",
    "zfamily",
    "zimsg",
    "consent",
    "aext",
    "maintenance",
    "backuppcmobile",
    "ai_features",
    "banner",
    "quick_message",
];

pub const CONVERS_CTL: &str = "https://p5-ctl-chat.zaloapp.com";
pub const MSG_CHAT: &str = "https://p5-msg-chat.zaloapp.com";
pub const CLOUD_MSG_FALLBACK: &str = "https://tt-group-cm.api.zaloapp.com";
pub const REACTION_FALLBACK: &str = "https://reaction.api.zaloapp.com";
pub const VOICE_CALL_FALLBACK: &str = "https://voicecall-wpa.chat.zalo.me";
pub const AUTH: &str = "https://wpa.zaloapp.com";
pub const WPA_CHAT: &str = "https://wpa.chat.zalo.me";
pub const GROUP_BOARD: &str = "https://groupboard-wpa.chat.zalo.me";
pub const FRIEND_BOARD: &str = "https://friendboard-wpa.chat.zalo.me";
pub const BOARD: &str = "https://board-wpa.chat.zalo.me";
pub const REMINDER: &str = "https://reminder-wpa.chat.zalo.me";

/// Look up an authoritative service base URL by key.
pub fn service(key: &str) -> Option<&'static str> {
    let canonical = match key {
        "emoji_status" => "emoji_stt",
        "photo" => "up_file",
        "photo_original" => "zcloud_up_file",
        "groupboard" => "group_board",
        "board" => "boards",
        other => other,
    };
    SERVICE_MAP_V3
        .iter()
        .find(|(k, _)| *k == canonical)
        .map(|(_, v)| *v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_map_entries_are_official_https_and_aliases_resolve() {
        assert!(SERVICE_MAP_V3.iter().any(|(k, _)| *k == "emoji_stt"));
        assert!(!SERVICE_MAP_V3.iter().any(|(k, _)| *k == "emoji_status"));
        assert_eq!(service("emoji_status"), service("emoji_stt"));
        assert_eq!(service("up_file"), Some("https://tt-files-wpa.chat.zalo.me"));
        assert_eq!(service("photo"), service("up_file"));
        assert_eq!(
            service("zcloud_up_file"),
            Some("https://tt-files-wpa.chat.zalo.me")
        );
        assert_eq!(service("photo_original"), service("zcloud_up_file"));
        assert_eq!(
            service("group_board"),
            Some("https://groupboard-wpa.chat.zalo.me")
        );
        assert_eq!(service("groupboard"), service("group_board"));
        assert_eq!(
            service("friend_board"),
            Some("https://friendboard-wpa.chat.zalo.me")
        );
        assert_eq!(
            service("group_poll"),
            Some("https://tt-group-wpa.chat.zalo.me")
        );
        assert_eq!(service("boards"), Some("https://board-wpa.chat.zalo.me"));
        assert_eq!(service("zfamily"), Some("https://zfml.chat.zalo.me"));
        assert_eq!(service("zimsg"), Some("https://zimsg.chat.zalo.me"));
        assert_eq!(service("consent"), Some("https://consent.zalo.me"));
        assert_eq!(service("aext"), Some("https://aextra-wpa.chat.zalo.me"));
        assert_eq!(service("maintenance"), Some("https://maint.chat.zalo.me"));
        assert_eq!(
            service("backuppcmobile"),
            Some("https://bkpc2mb.zaloapp.com")
        );

        for (key, url) in SERVICE_MAP_V3 {
            assert!(
                crate::session::is_allowed_zalo_http_url(url),
                "SERVICE_MAP_V3 entry {key} has invalid URL: {url}"
            );
        }
        assert!(KNOWN_SERVICE_MAP_KEYS.contains(&"quick_message"));
    }
}
