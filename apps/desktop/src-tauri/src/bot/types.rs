//! Data types and DTOs for the Multi-Role Autonomous Bot subsystem.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

fn default_true() -> bool {
    true
}
fn default_debounce_secs() -> u64 {
    2
}
fn default_min_delay_ms() -> u64 {
    1200
}
fn default_max_delay_ms() -> u64 {
    2500
}
fn default_takeover_mins() -> u64 {
    20
}
fn default_max_thread_hour() -> u32 {
    20
}
fn default_max_global_hour() -> u32 {
    80
}
fn default_min_interval_secs() -> u64 {
    8
}
fn default_memory_batch_interval() -> u32 {
    15
}
fn default_dm_role() -> String {
    "auto_adaptive".to_string()
}
fn default_group_role() -> String {
    "auto_adaptive".to_string()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub(crate) enum BotRoleKind {
    #[default]
    Auto,
    SalesCskh,
    TechAssistant,
    WebLookup,
    CasualFriend,
    Custom,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub(crate) enum BotReplyMode {
    Auto,
    #[default]
    Copilot,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub(crate) enum BotGroupTrigger {
    #[default]
    MentionOrReply,
    SmartQuestion,
    AllMessages,
    Off,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct BotRolePreset {
    pub id: String,
    pub name: String,
    pub kind: BotRoleKind,
    pub instructions: String,
    #[serde(default = "default_true")]
    pub allow_web_search: bool,
    #[serde(default = "default_true")]
    pub allow_image_ocr: bool,
    #[serde(default = "default_true")]
    pub allow_reactions: bool,
    pub knowledge_dir: String,
    pub handoff_keywords: Vec<String>,
}

impl Default for BotRolePreset {
    fn default() -> Self {
        Self {
            id: "custom".to_string(),
            name: "Trợ lý tùy chỉnh".to_string(),
            kind: BotRoleKind::Custom,
            instructions: String::new(),
            allow_web_search: true,
            allow_image_ocr: true,
            allow_reactions: true,
            knowledge_dir: String::new(),
            handoff_keywords: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct BotThreadRule {
    pub thread_id: String,
    pub thread_title: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub role_id: String,
    pub reply_mode: BotReplyMode,
    pub group_trigger: BotGroupTrigger,
    pub custom_note: String,
}

impl Default for BotThreadRule {
    fn default() -> Self {
        Self {
            thread_id: String::new(),
            thread_title: String::new(),
            enabled: true,
            role_id: default_group_role(),
            reply_mode: BotReplyMode::Copilot,
            group_trigger: BotGroupTrigger::MentionOrReply,
            custom_note: String::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct BotConfig {
    /// Empty means use the Bot owner's service. No provider secrets in this file.
    pub ai_source_key: String,
    pub web_search_enabled: bool,
    pub enabled: bool,
    pub emergency_stopped: bool,
    pub profile_key: String,
    pub bot_name: String,
    #[serde(default = "default_true")]
    pub default_dm_enabled: bool,
    #[serde(default = "default_dm_role")]
    pub default_dm_role_id: String,
    pub default_dm_mode: BotReplyMode,
    pub default_group_trigger: BotGroupTrigger,
    #[serde(default = "default_group_role")]
    pub default_group_role_id: String,
    pub default_group_mode: BotReplyMode,
    #[serde(default = "default_debounce_secs")]
    pub debounce_secs: u64,
    #[serde(default = "default_min_delay_ms")]
    pub min_delay_ms: u64,
    #[serde(default = "default_max_delay_ms")]
    pub max_delay_ms: u64,
    #[serde(default = "default_takeover_mins")]
    pub human_takeover_mins: u64,
    #[serde(default = "default_max_thread_hour")]
    pub max_replies_per_hour_per_thread: u32,
    #[serde(default = "default_max_global_hour")]
    pub max_replies_per_hour_global: u32,
    #[serde(default = "default_min_interval_secs")]
    pub min_interval_secs_per_thread: u64,
    pub fast_model: String,
    pub smart_model: String,
    #[serde(default = "default_memory_batch_interval")]
    pub memory_batch_interval: u32,
    pub roles: Vec<BotRolePreset>,
    pub thread_rules: HashMap<String, BotThreadRule>,
    pub blacklist_thread_ids: Vec<String>,
    /// Suppress direct replies and reactions. Group history and quotes remain visible to AI.
    pub blacklist_sender_ids: Vec<String>,
}

impl Default for BotConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            emergency_stopped: false,
            ai_source_key: String::new(),
            web_search_enabled: false,
            profile_key: String::new(),
            bot_name: String::new(),
            default_dm_enabled: true,
            default_dm_role_id: default_dm_role(),
            default_dm_mode: BotReplyMode::Copilot,
            default_group_trigger: BotGroupTrigger::MentionOrReply,
            default_group_role_id: default_group_role(),
            default_group_mode: BotReplyMode::Copilot,
            debounce_secs: default_debounce_secs(),
            min_delay_ms: default_min_delay_ms(),
            max_delay_ms: default_max_delay_ms(),
            human_takeover_mins: default_takeover_mins(),
            max_replies_per_hour_per_thread: default_max_thread_hour(),
            max_replies_per_hour_global: default_max_global_hour(),
            min_interval_secs_per_thread: default_min_interval_secs(),
            fast_model: String::new(),
            smart_model: String::new(),
            memory_batch_interval: default_memory_batch_interval(),
            roles: default_role_presets(),
            thread_rules: HashMap::new(),
            blacklist_thread_ids: Vec::new(),
            blacklist_sender_ids: Vec::new(),
        }
    }
}

pub(crate) fn auto_adaptive_preset() -> BotRolePreset {
    BotRolePreset {
        id: "auto_adaptive".to_string(),
        name: "Tự động linh hoạt (Đa năng)".to_string(),
        kind: BotRoleKind::Auto,
        instructions: "Đóng vai một bác học thông thái, am hiểu sâu rộng nhưng gần gũi, dí dỏm và nhắn tin tự nhiên như người thật (không lên mặt, không sách vở khô khan). Tự cảm nhận mục đích và không khí từng tin nhắn để chuyển nhịp mượt mà: (1) Hỏi mua hàng/giá/chính sách -> giải đáp lịch sự, rành mạch, tuyệt đối không bịa giá hay tồn kho; (2) Hỏi kỹ thuật/nghiệp vụ/Excel/ảnh lỗi -> phân tích sắc sảo, súc tích, đi thẳng giải pháp; (3) Hỏi tin tức/kiến thức/đời sống/tra cứu -> giải thích sáng rõ, thú vị, có dẫn nguồn khi tra web; (4) Mọi người trêu đùa/tán gẫu/cà khịa vui -> tung hứng hóm hỉnh, duyên dáng như một vị bác học vui tính trong nhóm, hoặc thả cảm xúc gọn khi hợp lý.".to_string(),
        allow_web_search: true,
        allow_image_ocr: true,
        allow_reactions: true,
        knowledge_dir: String::new(),
        handoff_keywords: vec![
            "hoàn tiền".into(),
            "khiếu nại".into(),
            "lừa đảo".into(),
            "gặp quản lý".into(),
            "gặp chủ shop".into(),
            "nói chuyện với người thật".into(),
            "sự cố khẩn".into(),
        ],
    }
}

pub(crate) fn default_role_presets() -> Vec<BotRolePreset> {
    vec![
        auto_adaptive_preset(),
        BotRolePreset {
            id: "sales_cskh".to_string(),
            name: "CSKH & Bán hàng".to_string(),
            kind: BotRoleKind::SalesCskh,
            instructions: "Trả lời lịch sự, thân thiện, rõ ràng về sản phẩm, giá cả và chính sách. Chỉ dùng thông tin có thật trong kho tài liệu hoặc hội thoại; tuyệt đối không tự bịa giá/tồn kho. Nếu khách khiếu nại, đòi hoàn tiền, trả giá sâu hoặc yêu cầu gặp quản lý, hãy chuyển cho người phụ trách (handoff).".to_string(),
            allow_web_search: true,
            allow_image_ocr: true,
            allow_reactions: true,
            knowledge_dir: String::new(),
            handoff_keywords: vec![
                "hoàn tiền".into(),
                "khiếu nại".into(),
                "lừa đảo".into(),
                "gặp quản lý".into(),
                "gặp chủ shop".into(),
                "nói chuyện với người thật".into(),
            ],
        },
        BotRolePreset {
            id: "tech_assistant".to_string(),
            name: "Trợ lý Kỹ thuật & Nghiệp vụ".to_string(),
            kind: BotRoleKind::TechAssistant,
            instructions: "Khi có câu hỏi kỹ thuật, quy trình hay xử lý lỗi/ảnh bảng biểu: trả lời sắc bén, gọn, đi thẳng giải pháp và ưu tiên kho tài liệu nội bộ. Khi đồng nghiệp trong nhóm đang đùa vui, thoải mái tung hứng hài hước ngắn gọn thay vì trả lời cứng nhắc.".to_string(),
            allow_web_search: true,
            allow_image_ocr: true,
            allow_reactions: true,
            knowledge_dir: String::new(),
            handoff_keywords: vec!["sự cố khẩn".into(), "dừng chuyền".into()],
        },
        BotRolePreset {
            id: "web_lookup".to_string(),
            name: "Tra cứu & Hỏi đáp Internet".to_string(),
            kind: BotRoleKind::WebLookup,
            instructions: "Tra cứu và tổng hợp thông tin nhanh, khách quan, cập nhật từ Internet như một người am hiểu. Tóm tắt gọn gàng, nêu rõ thời điểm/nguồn tham khảo khi có kết quả web.".to_string(),
            allow_web_search: true,
            allow_image_ocr: true,
            allow_reactions: false,
            knowledge_dir: String::new(),
            handoff_keywords: Vec::new(),
        },
        BotRolePreset {
            id: "casual_friend".to_string(),
            name: "Bạn tán gẫu vui vẻ".to_string(),
            kind: BotRoleKind::CasualFriend,
            instructions: "Nhắn tin duyên dáng, dí dỏm, bắt trend và tung hứng tự nhiên như một thành viên thật trong nhóm. Linh hoạt xưng hô theo từng người, đổi cách mở đầu đa dạng, không dùng giọng tổng đài. Nếu chỉ là câu cảm thán ngắn không cần đáp dài, chọn thả cảm xúc (react) hoặc bỏ qua (ignore).".to_string(),
            allow_web_search: true,
            allow_image_ocr: true,
            allow_reactions: true,
            knowledge_dir: String::new(),
            handoff_keywords: Vec::new(),
        },
    ]
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct BotContactProfile {
    pub sender_id: String,
    pub display_name: String,
    pub alias: String,
    pub addressing_style: String,
    pub tone: String,
    pub interests: String,
    pub notes: String,
    pub source: String,
    pub message_count: u32,
    pub updated_ts: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct BotTopicMemory {
    pub thread_id: String,
    pub thread_title: String,
    pub summary: String,
    pub open_items: String,
    pub facts: String,
    pub source: String,
    pub message_count: u32,
    pub updated_ts: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct BotMemoryStore {
    pub contacts: HashMap<String, BotContactProfile>,
    pub topics: HashMap<String, BotTopicMemory>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotPendingDraft {
    pub trigger_id: String,
    /// Last message observed at draft creation. Kept in memory for stale checks only.
    #[serde(skip)]
    pub observed_tail_id: String,
    #[serde(skip)]
    pub is_group: bool,
    /// Only exact confirmations from this delivery may be skipped on retry.
    #[serde(skip)]
    pub confirmed_ids: Vec<String>,
    #[serde(default)]
    pub delivery_note: String,
    pub sender_id: String,
    pub role_id: String,
    pub id: String,
    pub profile_key: String,
    pub epoch: u64,
    pub thread_id: String,
    pub thread_title: String,
    pub sender_name: String,
    pub trigger_preview: String,
    pub action: String,
    pub reply_text: String,
    pub quote_msg_id: Option<String>,
    pub emoji: Option<String>,
    pub role_name: String,
    pub created_ts: i64,
    pub used_web_search: bool,
    pub used_knowledge: bool,
    pub used_ocr: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotHandoffAlert {
    pub id: String,
    pub thread_id: String,
    pub thread_title: String,
    pub sender_name: String,
    pub reason: String,
    pub summary: String,
    pub created_ts: i64,
    pub resolved: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotActivityEntry {
    pub id: String,
    pub ts: i64,
    pub thread_id: String,
    pub thread_title: String,
    pub sender_name: String,
    pub role_name: String,
    pub action: String,
    pub status: String,
    pub preview: String,
    pub detail: String,
    pub latency_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotPausedThread {
    pub thread_id: String,
    pub until_ts: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotMemoryStats {
    pub contact_count: usize,
    pub topic_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotStatusSnapshot {
    pub restore_error: Option<String>,
    pub config: BotConfig,
    pub active_debounce_count: usize,
    pub in_flight_count: usize,
    pub pending_drafts: Vec<BotPendingDraft>,
    pub handoffs: Vec<BotHandoffAlert>,
    pub recent_activity: Vec<BotActivityEntry>,
    pub memory_stats: BotMemoryStats,
    pub paused_threads: Vec<BotPausedThread>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotProfileThreadOption {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub unread: i64,
    pub ts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotPrimarySeedCandidate {
    pub thread_id: String,
    pub title: String,
    pub alias: String,
    pub kind: String,
    pub last_ts: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotSeedFromPrimaryRequest {
    pub import_contact_directory: bool,
    pub style_thread_ids: Vec<String>,
    pub topic_thread_ids: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotSeedResult {
    pub contacts_imported: usize,
    pub styles_learned: usize,
    pub topics_seeded: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotSimulateRequest {
    pub role_id: String,
    pub sender_id: Option<String>,
    pub sender_name: String,
    pub thread_id: Option<String>,
    pub thread_title: String,
    pub is_group: bool,
    pub message_text: String,
    pub allow_web_search: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotSimulateResult {
    pub action: String,
    pub reply_text: String,
    pub emoji: Option<String>,
    pub handoff_reason: Option<String>,
    pub used_web_search: bool,
    pub web_sources: Vec<String>,
    pub knowledge_sources: Vec<String>,
    pub memory_used: bool,
    pub model_used: String,
    pub latency_ms: u64,
}
