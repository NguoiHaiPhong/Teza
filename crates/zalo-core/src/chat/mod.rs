//! Domain models for Telegram-style folders, threads, messages, and Zalo chat/sync APIs.

pub mod autodelete;
pub mod board;
pub mod groups;
pub mod messaging;
pub mod parser;
pub mod profile_settings;
pub mod quick_messages;
pub mod stickers;
pub mod threads;

pub use stickers::{StickerCategoryDto, StickerPackDetailDto, StickerPersonalizedStateDto};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ThreadKind {
    #[default]
    Direct,
    Group,
    Cloud,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FolderFilter {
    All,
    Priority,
    LowPriority,
    Unread,
    Direct,
    Group,
    Cloud,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ThreadDto {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub original_name: String,
    #[serde(default)]
    pub alias: String,
    pub avatar: String,
    pub kind: ThreadKind,
    pub last_preview: String,
    pub last_ts: i64,
    pub unread_count: u32,
    pub is_pinned: bool,
    pub is_muted: bool,
    #[serde(default)]
    pub last_read_in_ts: i64,
    #[serde(default)]
    pub peer_read_ts: i64,
    #[serde(default)]
    pub muted_until_ts: i64,
    #[serde(default)]
    pub is_archived: bool,
    #[serde(default)]
    pub is_hidden: bool,
    #[serde(default)]
    pub is_low_priority: bool,
    #[serde(default)]
    pub ttl_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ContactFriendDto {
    pub uid: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub zalo_name: String,
    #[serde(default)]
    pub alias: String,
    #[serde(default)]
    pub avatar: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub is_close_friend: bool,
    #[serde(default)]
    pub is_blocked: bool,
    #[serde(default)]
    pub is_online: bool,
    #[serde(default)]
    pub last_online_ts: i64,
    #[serde(default)]
    pub last_action_ts: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct FriendOnlineStatusDto {
    pub uid: String,
    #[serde(default)]
    pub is_online: bool,
    #[serde(default)]
    pub last_online_ts: i64,
    #[serde(default)]
    pub status: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupInvitationItemDto {
    pub group_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub avatar: String,
    #[serde(default)]
    pub creator_id: String,
    #[serde(default)]
    pub total_members: u32,
    #[serde(default)]
    pub inviter_id: String,
    #[serde(default)]
    pub inviter_name: String,
    #[serde(default)]
    pub inviter_avatar: String,
    #[serde(default)]
    pub expired_ts: i64,
    #[serde(default)]
    pub invite_type: i32,
    #[serde(default)]
    pub is_pending_review: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupInvitesListDto {
    #[serde(default)]
    pub invitations: Vec<GroupInvitationItemDto>,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub total: u32,
    #[serde(default)]
    pub last_group_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct BlockedUserDto {
    pub uid: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub avatar: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PresenceUpdatedDto {
    pub uid: String,
    #[serde(default)]
    pub is_online: bool,
    #[serde(default)]
    pub last_online_ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ThreadMemberDto {
    pub id: String,
    pub name: String,
    pub avatar: String,
    pub role: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupSettingsDto {
    #[serde(default)]
    pub block_name: bool,
    #[serde(default)]
    pub sign_admin_msg: bool,
    #[serde(default)]
    pub set_topic_only: bool,
    #[serde(default)]
    pub enable_msg_history: bool,
    #[serde(default)]
    pub join_appr: bool,
    #[serde(default)]
    pub lock_create_post: bool,
    #[serde(default)]
    pub lock_create_poll: bool,
    #[serde(default)]
    pub lock_send_msg: bool,
    #[serde(default)]
    pub lock_view_member: bool,
    #[serde(default)]
    pub bann_feature: i64,
    #[serde(default)]
    pub dirty_media: i64,
    #[serde(default)]
    pub ban_duration: i64,
    #[serde(default)]
    pub blocked_members: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupDetailsResult {
    pub total_members: Option<u32>,
    pub members: Vec<ThreadMemberDto>,
    #[serde(default)]
    pub creator_id: String,
    #[serde(default)]
    pub admin_ids: Vec<String>,
    #[serde(default)]
    pub settings: Option<GroupSettingsDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThreadDetailsDto {
    pub thread_id: String,
    pub total_members: Option<u32>,
    pub members: Vec<ThreadMemberDto>,
    pub media_items: Vec<MessageDto>,
    pub file_items: Vec<MessageDto>,
    #[serde(default)]
    pub link_items: Vec<MessageDto>,
    #[serde(default)]
    pub creator_id: String,
    #[serde(default)]
    pub admin_ids: Vec<String>,
    #[serde(default)]
    pub settings: Option<GroupSettingsDto>,
}

fn default_folder_icon() -> String {
    "folder".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChatFolderDto {
    pub id: String,
    pub name: String,
    #[serde(default = "default_folder_icon")]
    pub icon: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub thread_ids: Vec<String>,
    #[serde(default)]
    pub excluded_thread_ids: Vec<String>,
    #[serde(default)]
    pub include_kinds: Vec<ThreadKind>,
    #[serde(default)]
    pub only_unread: bool,
    #[serde(default)]
    pub exclude_muted: bool,
    #[serde(default)]
    pub position: i64,
    #[serde(default)]
    pub remote_label_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MutualGroupDto {
    pub id: String,
    pub title: String,
    pub avatar: String,
    pub total_members: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserProfileDto {
    pub uid: String,
    pub display_name: String,
    #[serde(rename = "account_name", alias = "zalo_name")]
    pub zalo_name: String,
    pub avatar: String,
    pub cover: String,
    pub status: String,
    pub gender: Option<u8>,
    pub sdob: String,
    pub phone_number: String,
    pub is_friend: Option<bool>,
    #[serde(default)]
    pub is_blocked: Option<bool>,
    pub is_self: bool,
    #[serde(default)]
    pub mutual_groups: Vec<MutualGroupDto>,
    #[serde(default)]
    pub local_message_count: u64,
    #[serde(default)]
    pub local_media_count: u64,
    #[serde(default)]
    pub last_interaction_ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReactionSummary {
    pub emoji: String,
    pub count: u32,
    pub me: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AddGroupMembersResultDto {
    #[serde(default)]
    pub added: Vec<String>,
    #[serde(default)]
    pub pending: Vec<String>,
    #[serde(default)]
    pub failed: Vec<String>,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FriendRequestItemDto {
    pub user_id: String,
    pub display_name: String,
    pub account_name: String,
    pub avatar: String,
    pub message: String,
    pub created_ts: i64,
    pub direction: String,
    pub is_seen: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct FriendRequestsListDto {
    #[serde(default)]
    pub received: Vec<FriendRequestItemDto>,
    #[serde(default)]
    pub sent: Vec<FriendRequestItemDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FriendActionResultDto {
    pub ok: bool,
    pub user_id: String,
    pub action: String,
    #[serde(default)]
    pub already_friends: bool,
    #[serde(default)]
    pub auto_accepted: bool,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LeaveGroupResultDto {
    pub group_id: String,
    pub left: bool,
    #[serde(default)]
    pub member_error: Vec<String>,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct KickGroupMembersResultDto {
    pub group_id: String,
    #[serde(default)]
    pub removed: Vec<String>,
    #[serde(default)]
    pub failed: Vec<String>,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CreateGroupResultDto {
    pub group_id: String,
    #[serde(default)]
    pub group_type: i64,
    #[serde(default)]
    pub success_members: Vec<String>,
    #[serde(default)]
    pub error_members: Vec<String>,
    #[serde(default)]
    pub avatar_updated: bool,
    #[serde(default)]
    pub avatar_warning: Option<String>,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupActionResultDto {
    pub ok: bool,
    pub group_id: String,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupDeputyResultDto {
    pub ok: bool,
    pub group_id: String,
    #[serde(default)]
    pub member_ids: Vec<String>,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PendingGroupMemberDto {
    pub uid: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub avatar: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PendingGroupMembersResultDto {
    pub group_id: String,
    #[serde(default)]
    pub time: i64,
    #[serde(default)]
    pub users: Vec<PendingGroupMemberDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PendingReviewItemResultDto {
    pub uid: String,
    pub status: i64,
    pub ok: bool,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReviewPendingMembersResultDto {
    pub group_id: String,
    pub approved: bool,
    #[serde(default)]
    pub items: Vec<PendingReviewItemResultDto>,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupLinkDetailDto {
    pub group_id: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub link: String,
    #[serde(default)]
    pub expiration_date: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupBlockedMemberDto {
    pub uid: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub avatar: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupBlockedMembersListDto {
    #[serde(default)]
    pub members: Vec<GroupBlockedMemberDto>,
    #[serde(default)]
    pub has_more: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupLinkPreviewDto {
    pub group_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub avatar: String,
    #[serde(default)]
    pub desc: String,
    #[serde(default)]
    pub creator_id: String,
    #[serde(default)]
    pub total_members: u32,
    #[serde(default)]
    pub has_more_members: bool,
    #[serde(default)]
    pub is_member: bool,
    #[serde(default)]
    pub link: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct BoardTopicItemDto {
    pub id: String,
    #[serde(default)]
    pub group_id: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub topic_type: i32,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub extra: String,
    #[serde(default)]
    pub emoji: String,
    #[serde(default)]
    pub color: i64,
    #[serde(default)]
    pub start_time: i64,
    #[serde(default)]
    pub duration: i64,
    #[serde(default)]
    pub repeat: i32,
    #[serde(default)]
    pub repeat_rule: String,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default)]
    pub creator_id: String,
    #[serde(default)]
    pub editor_id: String,
    #[serde(default)]
    pub create_time: i64,
    #[serde(default)]
    pub edit_time: i64,
    #[serde(default)]
    pub accept_members: Vec<String>,
    #[serde(default)]
    pub reject_members: Vec<String>,
    #[serde(default)]
    pub my_response: i32,
    #[serde(default)]
    pub is_one_on_one: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct BoardListDto {
    #[serde(default)]
    pub items: Vec<BoardTopicItemDto>,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub last_id: String,
    #[serde(default)]
    pub last_type: i32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReminderRsvpListDto {
    pub event_id: String,
    #[serde(default)]
    pub accept_members: Vec<String>,
    #[serde(default)]
    pub reject_members: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct BoardUpdatedDto {
    pub thread_id: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub action: String,
    #[serde(default)]
    pub topic_id: Option<String>,
}

fn is_zero_u8(v: &u8) -> bool {
    *v == 0
}

fn default_one_u32() -> u32 {
    1
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PollOptionDto {
    pub id: i64,
    pub content: String,
    #[serde(default)]
    pub votes: u32,
    #[serde(default)]
    pub voted: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub voters: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PollDto {
    pub poll_id: i64,
    pub question: String,
    #[serde(default)]
    pub options: Vec<PollOptionDto>,
    #[serde(default)]
    pub allow_multi: bool,
    #[serde(default)]
    pub allow_add_option: bool,
    #[serde(default)]
    pub is_anonymous: bool,
    #[serde(default)]
    pub expired_time: i64,
    #[serde(default)]
    pub closed: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuoteRef {
    pub msg_id: String,
    pub sender_name: String,
    pub snippet: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub msg_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MessageMention {
    pub uid: String,
    pub pos: usize,
    pub len: usize,
    #[serde(rename = "type", default)]
    pub kind: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReactionActorSummary {
    pub actor_id: String,
    pub emoji: String,
    #[serde(default = "default_one_u32")]
    pub count: u32,
    #[serde(default)]
    pub me: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct LinkPreviewDto {
    pub href: String,
    #[serde(default)]
    pub src: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub desc: String,
    #[serde(default)]
    pub thumb: String,
    #[serde(default)]
    pub media_json: String,
    #[serde(default)]
    pub link_type: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TypingEventDto {
    pub thread_id: String,
    pub sender_id: String,
    pub ts: i64,
    pub is_pc: bool,
    pub action: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PhotoAlbumBundle {
    pub group_layout_id: String,
    pub total_item_in_group: u32,
    pub id_in_group: u32,
    #[serde(default)]
    pub is_group_layout: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct MediaStoreItemDto {
    pub id: String,
    #[serde(default)]
    pub global_msg_id: String,
    #[serde(default)]
    pub client_msg_id: String,
    #[serde(default)]
    pub thread_id: String,
    #[serde(default)]
    pub owner_id: String,
    pub media_type: String,
    #[serde(default)]
    pub sub_type: i64,
    #[serde(default)]
    pub src_url: String,
    #[serde(default)]
    pub thumb_url: String,
    #[serde(default)]
    pub file_name: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub file_size: u64,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub ts: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct MediaStorePageDto {
    pub items: Vec<MediaStoreItemDto>,
    pub has_more: bool,
    pub last_id: Option<String>,
}

pub const MAX_TEXT_STYLE_SPANS: usize = 512;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TextStyleSpanDto {
    pub start: usize,
    pub len: usize,
    pub st: String,
}

fn sanitize_single_style_token(raw: &str) -> Option<String> {
    let tok = raw.trim();
    match tok {
        "b" | "i" | "u" | "s" | "lst_1" | "lst_2" | "br" => Some(tok.to_string()),
        _ => {
            if let Some(rest) = tok.strip_prefix("f_") {
                if !rest.is_empty()
                    && !rest.starts_with('0')
                    && rest.bytes().all(|b| b.is_ascii_digit())
                {
                    if let Ok(px) = rest.parse::<u16>() {
                        if (10..=48).contains(&px) {
                            return Some(format!("f_{px}"));
                        }
                    }
                }
                None
            } else if let Some(rest) = tok.strip_prefix("c_").or_else(|| tok.strip_prefix("C_")) {
                if rest.len() == 6 && rest.bytes().all(|b| b.is_ascii_hexdigit()) {
                    Some(format!("c_{}", rest.to_ascii_lowercase()))
                } else {
                    None
                }
            } else if let Some(rest) = tok.strip_prefix("ind_") {
                if !rest.is_empty()
                    && !rest.starts_with('0')
                    && rest.bytes().all(|b| b.is_ascii_digit())
                {
                    if let Ok(level) = rest.parse::<u16>() {
                        if (10..=50).contains(&level) {
                            return Some(format!("ind_{level}"));
                        }
                    }
                }
                None
            } else {
                None
            }
        }
    }
}

/// Sanitize Zalo PC 26.11.12 rich-text style spans against a strict token allowlist
/// and clamp UTF-16 `start`/`len` offsets safely to `text_utf16_len` (capped at 512 spans).
pub fn sanitize_text_styles(
    styles: &[TextStyleSpanDto],
    text_utf16_len: usize,
) -> Vec<TextStyleSpanDto> {
    if text_utf16_len == 0 || styles.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(styles.len().min(MAX_TEXT_STYLE_SPANS));
    for span in styles {
        if out.len() >= MAX_TEXT_STYLE_SPANS {
            break;
        }
        if span.start >= text_utf16_len || span.len == 0 {
            continue;
        }
        let clamped_len = span.len.min(text_utf16_len - span.start);
        if clamped_len == 0 {
            continue;
        }
        let mut clean_tokens: Vec<String> = Vec::new();
        for part in span.st.split(',') {
            if let Some(valid) = sanitize_single_style_token(part) {
                if !clean_tokens.iter().any(|existing| existing == &valid) {
                    clean_tokens.push(valid);
                }
            }
        }
        if clean_tokens.is_empty() {
            continue;
        }
        out.push(TextStyleSpanDto {
            start: span.start,
            len: clamped_len,
            st: clean_tokens.join(","),
        });
    }
    out
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MessageDto {
    pub msg_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli_msg_id: Option<String>,
    pub thread_id: String,
    pub sender_id: String,
    pub sender_name: String,
    pub text: String,
    pub msg_type: String,
    pub ts: i64,
    pub is_outgoing: bool,
    pub is_recalled: bool,
    pub is_pinned: bool,
    pub quote: Option<QuoteRef>,
    pub reactions: Vec<ReactionSummary>,
    pub attachment_url: Option<String>,
    pub attachment_name: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mentions: Vec<MessageMention>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_layout_id: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero_u8")]
    pub urgency: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb_url: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reaction_actors: Vec<ReactionActorSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_styles: Option<Vec<TextStyleSpanDto>>,
    #[serde(default)]
    pub ttl_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_path: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuickMessageMediaItemDto {
    #[serde(rename = "type", default)]
    pub media_type: i32,
    #[serde(default)]
    pub photo_id: Option<i64>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub preview_thumb: String,
    #[serde(default)]
    pub raw_url: String,
    #[serde(default)]
    pub thumb_url: String,
    #[serde(default)]
    pub normal_url: String,
    #[serde(default)]
    pub hd_url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuickMessageItemDto {
    pub id: i64,
    pub keyword: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub msg_type: i32,
    #[serde(default)]
    pub created_time: i64,
    #[serde(default)]
    pub last_modified: i64,
    #[serde(default)]
    pub media_items: Vec<QuickMessageMediaItemDto>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuickMessageListDto {
    #[serde(default)]
    pub version: i64,
    #[serde(default)]
    pub items: Vec<QuickMessageItemDto>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ZaloPrivacySettingsDto {
    #[serde(default)]
    pub view_birthday: i32,
    #[serde(default)]
    pub show_online_status: i32,
    #[serde(default)]
    pub display_seen_status: i32,
    #[serde(default)]
    pub receive_message: i32,
    #[serde(default)]
    pub accept_stranger_call: i32,
    #[serde(default)]
    pub add_friend_via_phone: i32,
    #[serde(default)]
    pub add_friend_via_qr: i32,
    #[serde(default)]
    pub add_friend_via_group: i32,
    #[serde(default)]
    pub add_friend_via_contact: i32,
    #[serde(default)]
    pub display_on_recommend_friend: i32,
    #[serde(default)]
    pub setting_show_stranger_msg_directly: i32,
    #[serde(default)]
    pub raw: std::collections::HashMap<String, i32>,
}

/// Result summary returned by `history_preload_convers` (`10053` last-msgs + `12009` last-seen).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PreloadConversResultDto {
    pub updated_threads: usize,
    pub inserted_messages: usize,
    pub updated_seen_threads: usize,
}

const HANGUL_S_BASE: u32 = 0xAC00;
const HANGUL_L_BASE: u32 = 0x1100;
const HANGUL_V_BASE: u32 = 0x1161;
const HANGUL_T_BASE: u32 = 0x11A7;
const HANGUL_L_COUNT: u32 = 19;
const HANGUL_V_COUNT: u32 = 21;
const HANGUL_T_COUNT: u32 = 28;
const HANGUL_N_COUNT: u32 = HANGUL_V_COUNT * HANGUL_T_COUNT; // 588
const HANGUL_S_COUNT: u32 = HANGUL_L_COUNT * HANGUL_N_COUNT; // 11_172
const HANGUL_S_END: u32 = HANGUL_S_BASE + HANGUL_S_COUNT - 1; // 0xD7A3

const KOREAN_CHOSEONG: [char; 19] = [
    'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ',
    'ㅍ', 'ㅎ',
];

#[inline]
fn is_korean_choseong_char(ch: char) -> bool {
    KOREAN_CHOSEONG.contains(&ch)
}

/// Canonical Unicode Hangul Jamo composition pass (NFD -> NFC).
///
/// Composes `L` (`U+1100..=U+1112`) + `V` (`U+1161..=U+1175`) + optional `T`
/// (`U+11A8..=U+11C2`), as well as precomposed `LV` + `T`, into precomposed
/// Hangul syllables (`U+AC00..=U+D7A3`) without touching any other script.
pub fn compose_hangul_nfc(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let cp = ch as u32;
        if (HANGUL_V_BASE..HANGUL_V_BASE + HANGUL_V_COUNT).contains(&cp) {
            if let Some(prev) = out.chars().next_back() {
                let prev_cp = prev as u32;
                if (HANGUL_L_BASE..HANGUL_L_BASE + HANGUL_L_COUNT).contains(&prev_cp) {
                    let l_idx = prev_cp - HANGUL_L_BASE;
                    let v_idx = cp - HANGUL_V_BASE;
                    let composed = HANGUL_S_BASE + (l_idx * HANGUL_V_COUNT + v_idx) * HANGUL_T_COUNT;
                    if let Some(syllable) = char::from_u32(composed) {
                        out.pop();
                        out.push(syllable);
                        continue;
                    }
                }
            }
        } else if (HANGUL_T_BASE + 1..HANGUL_T_BASE + HANGUL_T_COUNT).contains(&cp) {
            if let Some(prev) = out.chars().next_back() {
                let prev_cp = prev as u32;
                if (HANGUL_S_BASE..=HANGUL_S_END).contains(&prev_cp)
                    && (prev_cp - HANGUL_S_BASE).is_multiple_of(HANGUL_T_COUNT)
                {
                    let t_idx = cp - HANGUL_T_BASE;
                    if let Some(syllable) = char::from_u32(prev_cp + t_idx) {
                        out.pop();
                        out.push(syllable);
                        continue;
                    }
                }
            }
        }
        out.push(ch);
    }
    out
}

/// Returns `true` if `s` contains Hangul (Syllables, Jamo, or Compatibility Jamo),
/// CJK Unified Ideographs, or Japanese Hiragana/Katakana.
pub fn contains_cjk_or_hangul(s: &str) -> bool {
    s.chars().any(|ch| {
        let cp = ch as u32;
        (HANGUL_S_BASE..=HANGUL_S_END).contains(&cp)
            || (0x1100..=0x11FF).contains(&cp)
            || (0x3130..=0x318F).contains(&cp)
            || (0x4E00..=0x9FFF).contains(&cp)
            || (0x3400..=0x4DBF).contains(&cp)
            || (0x3040..=0x30FF).contains(&cp)
    })
}

/// Maps each Hangul syllable (`U+AC00..=U+D7A3`, composing NFD Jamo first) to its
/// compatibility initial consonant (`ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ`),
/// preserving non-Hangul characters in place.
pub fn extract_korean_choseong(s: &str) -> String {
    let composed = compose_hangul_nfc(s);
    let mut out = String::with_capacity(composed.len());
    for ch in composed.chars() {
        let cp = ch as u32;
        if (HANGUL_S_BASE..=HANGUL_S_END).contains(&cp) {
            let cho_idx = ((cp - HANGUL_S_BASE) / HANGUL_N_COUNT) as usize;
            out.push(KOREAN_CHOSEONG[cho_idx]);
        } else if (HANGUL_L_BASE..HANGUL_L_BASE + HANGUL_L_COUNT).contains(&cp) {
            out.push(KOREAN_CHOSEONG[(cp - HANGUL_L_BASE) as usize]);
        } else {
            out.push(ch);
        }
    }
    out
}

/// Returns `true` when `s` has at least one non-whitespace character and every
/// non-whitespace character is a Korean compatibility choseong consonant.
pub fn is_korean_choseong_query(s: &str) -> bool {
    let mut has_choseong = false;
    for ch in s.chars() {
        if ch.is_whitespace() {
            continue;
        }
        if !is_korean_choseong_char(ch) {
            return false;
        }
        has_choseong = true;
    }
    has_choseong
}

/// Compose NFD Hangul to NFC, strip Latin/Vietnamese diacritics (both NFC and NFD
/// combining marks `U+0300..=U+036F`), and lowercase for accent-insensitive search (`Ctrl+K`).
pub fn strip_vi_accents(input: &str) -> String {
    let composed = compose_hangul_nfc(input);
    let mut out = String::with_capacity(composed.len());
    for ch in composed.chars() {
        // Strip Latin combining diacritical marks (NFD Vietnamese/Latin) without touching Hangul/CJK.
        if ('\u{0300}'..='\u{036F}').contains(&ch) {
            continue;
        }
        let mapped = match ch {
            'à' | 'á' | 'ạ' | 'ả' | 'ã' | 'â' | 'ầ' | 'ấ' | 'ậ' | 'ẩ' | 'ẫ' | 'ă' | 'ằ' | 'ắ'
            | 'ặ' | 'ẳ' | 'ẵ' | 'ä' | 'å' | 'ā' | 'À' | 'Á' | 'Ạ' | 'Ả' | 'Ã' | 'Â' | 'Ầ' | 'Ấ'
            | 'Ậ' | 'Ẩ' | 'Ẫ' | 'Ă' | 'Ằ' | 'Ắ' | 'Ặ' | 'Ẳ' | 'Ẵ' | 'Ä' | 'Å' | 'Ā' => 'a',
            'ç' | 'Ç' => 'c',
            'è' | 'é' | 'ẹ' | 'ẻ' | 'ẽ' | 'ê' | 'ề' | 'ế' | 'ệ' | 'ể' | 'ễ' | 'ë' | 'ē' | 'È'
            | 'É' | 'Ẹ' | 'Ẻ' | 'Ẽ' | 'Ê' | 'Ề' | 'Ế' | 'Ệ' | 'Ể' | 'Ễ' | 'Ë' | 'Ē' => 'e',
            'ì' | 'í' | 'ị' | 'ỉ' | 'ĩ' | 'î' | 'ï' | 'ī' | 'Ì' | 'Í' | 'Ị' | 'Ỉ' | 'Ĩ' | 'Î'
            | 'Ï' | 'Ī' => 'i',
            'ñ' | 'Ñ' => 'n',
            'ò' | 'ó' | 'ọ' | 'ỏ' | 'õ' | 'ô' | 'ồ' | 'ố' | 'ộ' | 'ổ' | 'ỗ' | 'ơ' | 'ờ' | 'ớ'
            | 'ợ' | 'ở' | 'ỡ' | 'ö' | 'ø' | 'ō' | 'Ò' | 'Ó' | 'Ọ' | 'Ỏ' | 'Õ' | 'Ô' | 'Ồ' | 'Ố'
            | 'Ộ' | 'Ổ' | 'Ỗ' | 'Ơ' | 'Ờ' | 'Ớ' | 'Ợ' | 'Ở' | 'Ỡ' | 'Ö' | 'Ø' | 'Ō' => 'o',
            'ù' | 'ú' | 'ụ' | 'ủ' | 'ũ' | 'ư' | 'ừ' | 'ứ' | 'ự' | 'ử' | 'ữ' | 'û' | 'ü' | 'ū'
            | 'Ù' | 'Ú' | 'Ụ' | 'Ủ' | 'Ũ' | 'Ư' | 'Ừ' | 'Ứ' | 'Ự' | 'Ử' | 'Ữ' | 'Û' | 'Ü' | 'Ū' => {
                'u'
            }
            'ỳ' | 'ý' | 'ỵ' | 'ỷ' | 'ỹ' | 'ÿ' | 'Ỳ' | 'Ý' | 'Ỵ' | 'Ỷ' | 'Ỹ' | 'Ÿ' => 'y',
            'đ' | 'Đ' => 'd',
            other => other,
        };
        for lc in mapped.to_lowercase() {
            out.push(lc);
        }
    }
    out
}

/// Formats an epoch timestamp (seconds or milliseconds) into a local-time,
/// filename-safe `YYYY-MM-DD_HH-MM-SS` string. Falls back to the current local
/// clock when `ts_ms <= 0` or out of representable range.
pub fn format_local_filename_timestamp(ts_ms: i64) -> String {
    let norm_ms = parser::normalize_ts_ms(ts_ms);
    let dt = if norm_ms > 0 {
        chrono::DateTime::<chrono::Utc>::from_timestamp_millis(norm_ms)
            .map(|utc| utc.with_timezone(&chrono::Local))
            .unwrap_or_else(chrono::Local::now)
    } else {
        chrono::Local::now()
    };
    dt.format("%Y-%m-%d_%H-%M-%S").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_profile_dto_serializes_account_name_and_accepts_legacy_alias() {
        let dto = UserProfileDto {
            uid: "u-1".into(),
            display_name: "Alice".into(),
            zalo_name: "alice_handle".into(),
            avatar: String::new(),
            cover: String::new(),
            status: String::new(),
            gender: Some(1),
            sdob: String::new(),
            phone_number: String::new(),
            is_friend: Some(true),
            is_blocked: Some(false),
            is_self: false,
            mutual_groups: Vec::new(),
            local_message_count: 0,
            local_media_count: 0,
            last_interaction_ts: 0,
        };
        let json_str = serde_json::to_string(&dto).unwrap();
        assert!(json_str.contains("\"account_name\":\"alice_handle\""));
        assert!(!json_str.contains("\"zalo_name\""));

        let from_new: UserProfileDto = serde_json::from_str(&json_str).unwrap();
        assert_eq!(from_new.zalo_name, "alice_handle");

        let legacy_json = json_str.replace("\"account_name\"", "\"zalo_name\"");
        let from_legacy: UserProfileDto = serde_json::from_str(&legacy_json).unwrap();
        assert_eq!(from_legacy.zalo_name, "alice_handle");
        assert_eq!(from_legacy.is_blocked, Some(false));
    }

    #[test]
    fn thread_details_and_social_dtos_roundtrip_with_defaults() {
        let minimal_details = r#"{
            "thread_id": "grp-1",
            "total_members": 3,
            "members": [],
            "media_items": [],
            "file_items": []
        }"#;
        let parsed: ThreadDetailsDto = serde_json::from_str(minimal_details).unwrap();
        assert_eq!(parsed.creator_id, "");
        assert!(parsed.admin_ids.is_empty());
        assert_eq!(parsed.settings, None);

        let settings = GroupSettingsDto {
            join_appr: true,
            lock_send_msg: true,
            ..Default::default()
        };
        let encoded_settings = serde_json::to_string(&settings).unwrap();
        let decoded_settings: GroupSettingsDto = serde_json::from_str(&encoded_settings).unwrap();
        assert_eq!(decoded_settings, settings);

        let minimal_settings: GroupSettingsDto = serde_json::from_str("{}").unwrap();
        assert_eq!(minimal_settings, GroupSettingsDto::default());

        let create_res = CreateGroupResultDto {
            group_id: "9001".into(),
            group_type: 1,
            success_members: vec!["111".into()],
            error_members: vec![],
            avatar_updated: false,
            avatar_warning: Some("warning".into()),
            message: String::new(),
        };
        assert_eq!(
            serde_json::from_str::<CreateGroupResultDto>(
                &serde_json::to_string(&create_res).unwrap()
            )
            .unwrap(),
            create_res
        );

        let link_detail = GroupLinkDetailDto {
            group_id: "9001".into(),
            enabled: true,
            link: "https://zalo.me/g/abc123".into(),
            expiration_date: 1_800_000_000,
        };
        assert_eq!(
            serde_json::from_str::<GroupLinkDetailDto>(
                &serde_json::to_string(&link_detail).unwrap()
            )
            .unwrap(),
            link_detail
        );

        let action = FriendActionResultDto {
            ok: true,
            user_id: "u-9".into(),
            action: "send_request".into(),
            already_friends: false,
            auto_accepted: true,
            message: "auto".into(),
        };
        let encoded = serde_json::to_string(&action).unwrap();
        let decoded: FriendActionResultDto = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, action);
    }

    #[test]
    fn compose_hangul_nfc_composes_nfd_jamo_and_lv_plus_t_without_corrupting_other_scripts() {
        // "한글" decomposed as NFD Jamo: ᄒ (1112) ᅡ (1161) ᆫ (11AB) ᄀ (1100) ᅳ (1173) ᆯ (11AF)
        let nfd_hangul = "\u{1112}\u{1161}\u{11AB}\u{1100}\u{1173}\u{11AF}";
        assert_eq!(compose_hangul_nfc(nfd_hangul), "한글");

        // Precomposed LV ("하" = U+D558) + T (U+11AB) -> "한" (U+D55C)
        assert_eq!(compose_hangul_nfc("\u{D558}\u{11AB}"), "한");

        // Already-composed LVT ("한") + stray T (U+11AB) must NOT double-compose
        assert_eq!(compose_hangul_nfc("한\u{11AB}"), "한\u{11AB}");

        // Boundary syllables: first "가" (L=0,V=0) and last "힣" (L=18,V=20,T=27)
        assert_eq!(compose_hangul_nfc("\u{1100}\u{1161}"), "가");
        assert_eq!(compose_hangul_nfc("\u{1112}\u{1175}\u{11C2}"), "힣");

        // Mixed Korean NFD + Vietnamese + ASCII + emoji preserved cleanly
        let mixed = "Hello \u{1112}\u{116C}\u{110B}\u{1174}\u{1109}\u{1175}\u{11AF} Nguyễn 🎉";
        assert_eq!(compose_hangul_nfc(mixed), "Hello 회의실 Nguyễn 🎉");
    }

    #[test]
    fn strip_vi_accents_handles_nfc_and_nfd_vietnamese_and_preserves_nfc_hangul() {
        // NFC Vietnamese
        assert_eq!(strip_vi_accents("Nguyễn Văn Minh — Đà Nẵng"), "nguyen van minh — da nang");
        // NFD Vietnamese (e + combining circumflex + combining dot below; a + combining acute)
        let nfd_vi = "Nguy\u{0065}\u{0302}\u{0303}n Va\u{0306}n \u{0110}u\u{031B}\u{0301}c";
        assert_eq!(strip_vi_accents(nfd_vi), "nguyen van duc");
        // NFD Hangul normalizes to identical NFC Hangul without decomposing syllables
        let nfd_ko = "\u{1100}\u{1175}\u{11B7}\u{1106}\u{1175}\u{11AB}\u{1109}\u{116E}";
        assert_eq!(strip_vi_accents(nfd_ko), "김민수");
        assert_eq!(strip_vi_accents("김민수"), "김민수");
        assert_ne!(strip_vi_accents("안"), strip_vi_accents("아"));
        // Mixed Korean NFD + Vietnamese NFD + English uppercase
        let mixed = "Team \u{1112}\u{116C}\u{110B}\u{1174} Ba\u{0301}o Ca\u{0301}o";
        assert_eq!(strip_vi_accents(mixed), "team 회의 bao cao");
    }

    #[test]
    fn contains_cjk_or_hangul_detects_hangul_cjk_and_kana_ranges() {
        assert!(contains_cjk_or_hangul("김부장님")); // Hangul Syllables
        assert!(contains_cjk_or_hangul("\u{1112}\u{1161}\u{11AB}")); // Hangul Jamo
        assert!(contains_cjk_or_hangul("ㅎㅇ")); // Compatibility Jamo
        assert!(contains_cjk_or_hangul("会議室")); // CJK Unified
        assert!(contains_cjk_or_hangul("こんにちは")); // Hiragana
        assert!(contains_cjk_or_hangul("カタカナ")); // Katakana
        assert!(contains_cjk_or_hangul("abc 한글 123"));

        assert!(!contains_cjk_or_hangul(""));
        assert!(!contains_cjk_or_hangul("Nguyễn Văn Minh 12345"));
        assert!(!contains_cjk_or_hangul("hello world!?"));
    }

    #[test]
    fn korean_choseong_extraction_and_query_detection() {
        assert_eq!(extract_korean_choseong("김민수"), "ㄱㅁㅅ");
        assert_eq!(extract_korean_choseong("회의실"), "ㅎㅇㅅ");
        assert_eq!(extract_korean_choseong("회의실에서 만나요"), "ㅎㅇㅅㅇㅅ ㅁㄴㅇ");
        assert_eq!(extract_korean_choseong("김민수 부장님"), "ㄱㅁㅅ ㅂㅈㄴ");
        // NFD Hangul input also composes and extracts identical choseong
        let nfd_hoeuishil = "\u{1112}\u{116C}\u{110B}\u{1174}\u{1109}\u{1175}\u{11AF}";
        assert_eq!(extract_korean_choseong(nfd_hoeuishil), "ㅎㅇㅅ");
        // Verify all 19 choseong initials in order
        assert_eq!(
            extract_korean_choseong("가까나다따라마바빠사싸아자짜차카타파하"),
            "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"
        );
        // Non-Hangul text passes through untouched
        assert_eq!(extract_korean_choseong("Nguyễn 123"), "Nguyễn 123");

        assert!(is_korean_choseong_query("ㄱㅁㅅ"));
        assert!(is_korean_choseong_query("ㅎㅇ"));
        assert!(is_korean_choseong_query("ㄱㅁㅅ ㅂㅈ"));
        assert!(is_korean_choseong_query("ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"));

        assert!(!is_korean_choseong_query(""));
        assert!(!is_korean_choseong_query("   \t\n"));
        assert!(!is_korean_choseong_query("김민수"));
        assert!(!is_korean_choseong_query("ㄱㅁ1"));
        assert!(!is_korean_choseong_query("ㅏㅓㅗㅜ")); // vowels, not choseong
        assert!(!is_korean_choseong_query("ㄳ")); // compound jongseong, not choseong
        assert!(!is_korean_choseong_query("hello"));
    }

    #[test]
    fn format_local_filename_timestamp_formats_seconds_ms_and_fallback() {
        let from_ms = format_local_filename_timestamp(1_764_430_205_000);
        let from_secs = format_local_filename_timestamp(1_764_430_205);
        assert_eq!(from_ms, from_secs);
        assert_eq!(from_ms.len(), 19);
        assert_eq!(&from_ms[4..5], "-");
        assert_eq!(&from_ms[7..8], "-");
        assert_eq!(&from_ms[10..11], "_");
        assert_eq!(&from_ms[13..14], "-");
        assert_eq!(&from_ms[16..17], "-");
        assert_eq!(format_local_filename_timestamp(0).len(), 19);
    }

    #[test]
    fn sanitize_text_styles_validates_tokens_clamps_utf16_and_caps_512() {
        // 1. Valid tokens, case-normalized hex color, deduplication, and XSS/invalid stripping
        let text = "Hello 😀 World"; // UTF-16 len: 6 ("Hello ") + 2 ("😀") + 6 (" World") = 14
        let utf16_len = text.encode_utf16().count();
        assert_eq!(utf16_len, 14);

        let input = vec![
            TextStyleSpanDto {
                start: 0,
                len: 5,
                st: "b, i, b, u, s, c_DB342E, c_db342e, f_18, ind_20, lst_1, br".into(),
            },
            // XSS & out-of-range tokens mixed with one valid token
            TextStyleSpanDto {
                start: 6,
                len: 20, // clamps to 14 - 6 = 8
                st: "<script>alert(1)</script>,javascript:void(0),f_9,f_49,f_014,c_fff,c_gggggg,c_123456;color:red,ind_5,ind_60,lst_3,lst_2,f_10,f_48,ind_10,ind_50".into(),
            },
            // Only invalid tokens -> dropped
            TextStyleSpanDto {
                start: 0,
                len: 3,
                st: "expression(alert(1)),url(https://evil.test),color:red".into(),
            },
            // Zero length -> dropped
            TextStyleSpanDto {
                start: 2,
                len: 0,
                st: "b".into(),
            },
            // Start >= text_utf16_len -> dropped
            TextStyleSpanDto {
                start: 14,
                len: 1,
                st: "b".into(),
            },
            TextStyleSpanDto {
                start: 999,
                len: 5,
                st: "i".into(),
            },
        ];

        let sanitized = sanitize_text_styles(&input, utf16_len);
        assert_eq!(sanitized.len(), 2);
        assert_eq!(
            sanitized[0],
            TextStyleSpanDto {
                start: 0,
                len: 5,
                st: "b,i,u,s,c_db342e,f_18,ind_20,lst_1,br".into(),
            }
        );
        assert_eq!(
            sanitized[1],
            TextStyleSpanDto {
                start: 6,
                len: 8,
                st: "lst_2,f_10,f_48,ind_10,ind_50".into(),
            }
        );

        // 2. Empty text always returns empty
        assert!(sanitize_text_styles(&input, 0).is_empty());

        // 3. Hard cap at 512 spans
        let many: Vec<TextStyleSpanDto> = (0..600)
            .map(|i| TextStyleSpanDto {
                start: i % 10,
                len: 1,
                st: "b".into(),
            })
            .collect();
        let capped = sanitize_text_styles(&many, 20);
        assert_eq!(capped.len(), MAX_TEXT_STYLE_SPANS);

        // 4. MessageDto omits text_styles when None and roundtrips when Some
        let plain_dto = MessageDto {
            msg_id: "m1".into(),
            text: "hi".into(),
            ..Default::default()
        };
        let plain_json = serde_json::to_string(&plain_dto).unwrap();
        assert!(!plain_json.contains("text_styles"));

        let styled_dto = MessageDto {
            msg_id: "m2".into(),
            text: "hi".into(),
            text_styles: Some(vec![TextStyleSpanDto {
                start: 0,
                len: 2,
                st: "b,c_db342e".into(),
            }]),
            ..Default::default()
        };
        let styled_json = serde_json::to_string(&styled_dto).unwrap();
        assert!(styled_json.contains("\"text_styles\""));
        let decoded: MessageDto = serde_json::from_str(&styled_json).unwrap();
        assert_eq!(decoded.text_styles, styled_dto.text_styles);
    }
}
