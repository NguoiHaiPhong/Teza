//! Pure safety guards: rate limits, human takeover, anti-loop, trigger matching, and PII scrubbing.
use std::collections::{HashMap, HashSet, VecDeque};
use zalo_core::chat::strip_vi_accents;

use super::types::{BotConfig, BotGroupTrigger, BotPausedThread, BotReplyMode, BotRolePreset};

const ONE_HOUR_MS: i64 = 3_600_000;
const MAX_BOT_SENT_IDS: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TriggerDecision {
    Allow {
        role_id: String,
        reply_mode: BotReplyMode,
        needs_smart_gate: bool,
    },
    Skip(&'static str),
}

#[derive(Default)]
pub(crate) struct GuardState {
    thread_reply_ts: HashMap<String, VecDeque<i64>>,
    global_reply_ts: VecDeque<i64>,
    last_reply_ts: HashMap<String, i64>,
    human_takeover_until: HashMap<String, i64>,
    bot_sent_ids: VecDeque<String>,
    bot_sent_set: HashSet<String>,
    recent_sent_texts: HashMap<String, VecDeque<(i64, String)>>,
}

impl GuardState {
    // Reserve before starting a request. A timeout may still mean the server
    // accepted it, so it consumes capacity and cannot be retried immediately.
    pub fn reserve_delivery(&mut self, cfg: &BotConfig, thread_id: &str, now_ms: i64) -> Result<(), &'static str> {
        if self.is_human_takeover_active(thread_id, now_ms) { return Err("human_takeover"); }
        self.check_rate_limit(cfg, thread_id, now_ms)?;
        self.record_reservation(thread_id, now_ms);
        Ok(())
    }

    /// A burst shares one turn interval, but every actual send consumes one
    /// message in both hourly windows. Other threads may send during a pause.
    pub fn reserve_bubble(
        &mut self,
        cfg: &BotConfig,
        thread_id: &str,
        now_ms: i64,
    ) -> Result<(), &'static str> {
        if self.is_human_takeover_active(thread_id, now_ms) {
            return Err("human_takeover");
        }
        self.prune_old(now_ms);
        self.remaining_messages(cfg, thread_id)?;
        self.record_reservation(thread_id, now_ms);
        Ok(())
    }

    fn record_reservation(&mut self, thread_id: &str, now_ms: i64) {
        self.last_reply_ts.insert(thread_id.to_string(), now_ms);
        self.global_reply_ts.push_back(now_ms);
        self.thread_reply_ts
            .entry(thread_id.to_string())
            .or_default()
            .push_back(now_ms);
    }

    pub fn record_bot_sent(&mut self, thread_id: &str, msg_id: Option<&str>, text: &str, now_ms: i64) {
        if let Some(id) = msg_id.map(str::trim).filter(|s| !s.is_empty()) {
            if self.bot_sent_set.insert(id.to_string()) {
                self.bot_sent_ids.push_back(id.to_string());
                while self.bot_sent_ids.len() > MAX_BOT_SENT_IDS {
                    if let Some(old) = self.bot_sent_ids.pop_front() {
                        self.bot_sent_set.remove(&old);
                    }
                }
            }
        }
        let norm = normalize_loop_text(text);
        if !norm.is_empty() {
            let q = self
                .recent_sent_texts
                .entry(thread_id.to_string())
                .or_default();
            q.push_back((now_ms, norm));
            while q.len() > 8 {
                q.pop_front();
            }
        }
        self.prune_old(now_ms);
    }

    pub fn is_bot_sent_id(&self, msg_id: &str) -> bool {
        self.bot_sent_set.contains(msg_id)
    }

    pub fn mark_human_takeover(&mut self, thread_id: &str, mins: u64, now_ms: i64) {
        let until = now_ms.saturating_add((mins as i64).saturating_mul(60_000));
        self.human_takeover_until
            .insert(thread_id.to_string(), until);
    }

    pub fn clear_human_takeover(&mut self, thread_id: &str) {
        self.human_takeover_until.remove(thread_id);
    }

    pub fn is_human_takeover_active(&self, thread_id: &str, now_ms: i64) -> bool {
        self.human_takeover_until
            .get(thread_id)
            .is_some_and(|&until| until > now_ms)
    }

    pub fn paused_threads(&self, now_ms: i64) -> Vec<BotPausedThread> {
        let mut out: Vec<BotPausedThread> = self
            .human_takeover_until
            .iter()
            .filter(|(_, &until)| until > now_ms)
            .map(|(tid, &until)| BotPausedThread {
                thread_id: tid.clone(),
                until_ts: until,
            })
            .collect();
        out.sort_by_key(|p| p.until_ts);
        out
    }

    pub fn check_rate_limit(&mut self, cfg: &BotConfig, thread_id: &str, now_ms: i64) -> Result<(), &'static str> {
        self.prune_old(now_ms);
        if let Some(&last) = self.last_reply_ts.get(thread_id) {
            let min_gap = (cfg.min_interval_secs_per_thread as i64) * 1000;
            if now_ms.saturating_sub(last) < min_gap {
                return Err("min_interval");
            }
        }
        self.remaining_messages(cfg, thread_id).map(|_| ())
    }

    /// Call under the guard lock immediately after pruning or reserving.
    pub fn remaining_messages(
        &self,
        cfg: &BotConfig,
        thread_id: &str,
    ) -> Result<usize, &'static str> {
        if self.global_reply_ts.len() >= cfg.max_replies_per_hour_global as usize {
            return Err("global_hourly_cap");
        }
        let thread_count = self
            .thread_reply_ts
            .get(thread_id)
            .map(VecDeque::len)
            .unwrap_or(0);
        if thread_count >= cfg.max_replies_per_hour_per_thread as usize {
            return Err("thread_hourly_cap");
        }
        Ok(
            (cfg.max_replies_per_hour_global as usize - self.global_reply_ts.len())
                .min(cfg.max_replies_per_hour_per_thread as usize - thread_count),
        )
    }

    pub fn is_suspected_bot_loop(&self, thread_id: &str, incoming_text: &str, now_ms: i64) -> bool {
        let norm = normalize_loop_text(incoming_text);
        if norm.len() < 8 {
            return false;
        }
        if let Some(recent) = self.recent_sent_texts.get(thread_id) {
            if recent
                .iter()
                .any(|(ts, sent)| now_ms.saturating_sub(*ts) < 120_000 && sent == &norm)
            {
                return true;
            }
        }
        false
    }

    fn prune_old(&mut self, now_ms: i64) {
        let cutoff = now_ms.saturating_sub(ONE_HOUR_MS);
        while self.global_reply_ts.front().is_some_and(|&ts| ts < cutoff) {
            self.global_reply_ts.pop_front();
        }
        for q in self.thread_reply_ts.values_mut() {
            while q.front().is_some_and(|&ts| ts < cutoff) {
                q.pop_front();
            }
        }
        self.human_takeover_until.retain(|_, &mut until| until > now_ms);
    }
}

fn normalize_loop_text(raw: &str) -> String {
    strip_vi_accents(raw)
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn evaluate_trigger(
    cfg: &BotConfig,
    guard: &mut GuardState,
    thread_id: &str,
    sender_id: &str,
    is_group: bool,
    is_cloud: bool,
    combined_text: &str,
    mentioned_bot: bool,
    replied_to_bot: bool,
    now_ms: i64,
) -> TriggerDecision {
    if !cfg.enabled || cfg.emergency_stopped {
        return TriggerDecision::Skip("bot_disabled");
    }
    if is_cloud {
        return TriggerDecision::Skip("cloud_thread");
    }
    if cfg.blacklist_thread_ids.iter().any(|id| id == thread_id) {
        return TriggerDecision::Skip("thread_blacklisted");
    }
    if !sender_id.is_empty() && cfg.blacklist_sender_ids.iter().any(|id| id == sender_id) {
        return TriggerDecision::Skip("sender_blacklisted");
    }
    if guard.is_human_takeover_active(thread_id, now_ms) {
        return TriggerDecision::Skip("human_takeover");
    }
    if guard.is_suspected_bot_loop(thread_id, combined_text, now_ms) {
        return TriggerDecision::Skip("suspected_bot_loop");
    }

    let (enabled, role_id, reply_mode, group_trigger) = if let Some(rule) = cfg.thread_rules.get(thread_id) {
        (rule.enabled, rule.role_id.clone(), rule.reply_mode, rule.group_trigger)
    } else if is_group {
        (
            cfg.default_group_trigger != BotGroupTrigger::Off,
            cfg.default_group_role_id.clone(),
            cfg.default_group_mode,
            cfg.default_group_trigger,
        )
    } else {
        (
            cfg.default_dm_enabled,
            cfg.default_dm_role_id.clone(),
            cfg.default_dm_mode,
            BotGroupTrigger::AllMessages,
        )
    };

    if !enabled {
        return TriggerDecision::Skip("thread_disabled");
    }

    let needs_smart_gate = if is_group {
        match group_trigger {
            BotGroupTrigger::Off => return TriggerDecision::Skip("group_off"),
            BotGroupTrigger::MentionOrReply => {
                if !mentioned_bot && !replied_to_bot {
                    return TriggerDecision::Skip("group_not_addressed");
                }
                false
            }
            BotGroupTrigger::SmartQuestion => {
                if mentioned_bot || replied_to_bot {
                    false
                } else if looks_like_question_or_help(combined_text) {
                    true
                } else {
                    return TriggerDecision::Skip("group_not_question");
                }
            }
            BotGroupTrigger::AllMessages => false,
        }
    } else {
        false
    };

    if let Err(reason) = guard.check_rate_limit(cfg, thread_id, now_ms) {
        return TriggerDecision::Skip(reason);
    }

    TriggerDecision::Allow {
        role_id,
        reply_mode,
        needs_smart_gate,
    }
}

fn normalize_token_phrase(raw: &str) -> String {
    strip_vi_accents(raw)
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn message_mentions_bot(text: &str, bot_name: &str) -> bool {
    let clean_name = bot_name.trim();
    if clean_name.is_empty() {
        return false;
    }
    let hay = strip_vi_accents(text).to_lowercase();
    let needle_raw = strip_vi_accents(clean_name).to_lowercase();
    if hay.contains(&format!("@{needle_raw}")) {
        return true;
    }
    let needle = normalize_token_phrase(clean_name);
    if needle.len() < 3 {
        return false;
    }
    let hay_tokens = normalize_token_phrase(text);
    if hay_tokens.is_empty() {
        return false;
    }
    format!(" {hay_tokens} ").contains(&format!(" {needle} "))
}

pub(crate) fn looks_like_question_or_help(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.contains('?') {
        return true;
    }
    let lower = normalize_token_phrase(trimmed);
    if lower.is_empty() {
        return false;
    }
    let padded = format!(" {lower} ");
    const CUES: &[&str] = &[
        " cho hoi ",
        " hoi chut ",
        " ai biet ",
        " lam sao ",
        " nhu the nao ",
        " the nao ",
        " ra sao ",
        " tai sao ",
        " vi sao ",
        " bao nhieu ",
        " gia bao nhieu ",
        " co ban ",
        " con hang ",
        " tu van ",
        " ho tro ",
        " bi loi ",
        " fix ",
        " tra cuu ",
        " kiem tra giup ",
        " huong dan ",
        " o dau ",
        " khi nao ",
        " bao gio ",
        " may gio ",
        " la gi ",
        " gi vay ",
        " gi the ",
        " sao vay ",
        " nen chon ",
        " duoc khong ",
        " duoc ko ",
        " phai khong ",
        " dung khong ",
        " bot oi ",
    ];
    if CUES.iter().any(|c| padded.contains(c)) {
        return true;
    }
    // Natural Vietnamese yes/no questions without a trailing '?' (e.g. "có đi mexico không", "đi ko").
    let words: Vec<&str> = lower.split_whitespace().collect();
    if words.len() >= 2 {
        if let Some(&last) = words.last() {
            if matches!(last, "khong" | "ko" | "khum" | "hong" | "hem" | "chua") {
                return true;
            }
        }
    }
    false
}

// Only exempt clear educational questions for the stock Auto preset. A real
// complaint, an incident or a user's own escalation rules always take priority.
fn general_policy_question(text: &str, keyword: &str, role: &BotRolePreset) -> bool {
    if role.id != "auto_adaptive"
        || role.kind != super::types::BotRoleKind::Auto
        || !matches!(keyword, "hoan tien" | "khieu nai" | "lua dao")
    {
        return false;
    }
    let informational = [
        "la gi",
        "khai niem",
        "dinh nghia",
        "phan biet",
        "phan tich",
        "cach phong tranh",
        "vi du ve",
        "giai thich",
        "so sanh",
    ];
    let personal = [
        "toi bi",
        "minh bi",
        "em bi",
        "cho toi",
        "cho minh",
        "cho em",
        "don hang",
        "ma don",
        "bi lua",
        "vua bi",
        "yeu cau",
        "doi hoan",
        "muon hoan",
        "khong nhan duoc",
        "da chuyen",
        "mat tien",
        "khan cap",
    ];
    let words = text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let words = format!(" {words} ");
    let has = |s: &&str| words.contains(&format!(" {s} "));
    informational.iter().any(has)
        && !personal.iter().any(has)
        && role.handoff_keywords == super::types::auto_adaptive_preset().handoff_keywords
}

pub(crate) fn detect_handoff_keyword(text: &str, role: &BotRolePreset) -> Option<String> {
    if role.handoff_keywords.is_empty() {
        return None;
    }
    let lower = strip_vi_accents(text).to_lowercase();
    for kw in &role.handoff_keywords {
        let norm_kw = strip_vi_accents(kw).to_lowercase();
        if !norm_kw.is_empty()
            && lower.contains(&norm_kw)
            && !general_policy_question(&lower, &norm_kw, role)
        {
            return Some(kw.clone());
        }
    }
    None
}

/// Construct external queries from public topics only. No substring from the
/// conversation, OCR text, contact memory or knowledge files is sent to search.
pub(crate) fn scrub_web_query(raw: &str) -> String {
    let input = strip_vi_accents(raw).to_lowercase();
    let tokens = input.split(|c: char| !c.is_alphanumeric()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
    let haystack = format!(" {tokens} ");
    let topics = [
        ("gia vang","giá vàng hôm nay"), ("ty gia","tỷ giá hôm nay"),
        ("thoi tiet","thời tiết hôm nay"), ("weather","weather today"),
        ("lich thi dau","lịch thi đấu hôm nay"), ("ket qua bong da","kết quả bóng đá"),
        ("gia xang","giá xăng hôm nay"), ("chung khoan","chứng khoán hôm nay"),
        ("bitcoin","giá bitcoin"), ("btc","giá bitcoin"), ("usd","tỷ giá USD"),
        ("luat moi","luật mới Việt Nam"), ("tin tuc","tin tức hôm nay"), ("news","latest news"),
    ];
    let Some((_, topic)) = topics.iter().find(|(key,_)| haystack.contains(&format!(" {key} "))) else {
        return String::new();
    };
    let region = [("ha noi","Hà Nội"), ("ho chi minh","TP Hồ Chí Minh"), ("hai phong","Hải Phòng"),
        ("da nang","Đà Nẵng"), ("can tho","Cần Thơ"), ("viet nam","Việt Nam")];
    if let Some((_, city)) = region.iter().find(|(key,_)| haystack.contains(&format!(" {key} "))) {
        format!("{topic} {city}")
    } else {
        topic.to_string()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn each_bubble_spends_both_quotas_and_resets_the_next_turn_interval() {
        let cfg = BotConfig {
            max_replies_per_hour_per_thread: 2,
            max_replies_per_hour_global: 3,
            min_interval_secs_per_thread: 8,
            ..Default::default()
        };
        let mut guard = GuardState::default();
        guard.reserve_delivery(&cfg, "a", 1_000).unwrap();
        assert_eq!(guard.remaining_messages(&cfg, "a"), Ok(1));
        guard.reserve_bubble(&cfg, "a", 2_000).unwrap();
        assert_eq!(
            guard.reserve_delivery(&cfg, "a", 9_000),
            Err("min_interval")
        );
        assert_eq!(
            guard.reserve_bubble(&cfg, "a", 10_000),
            Err("thread_hourly_cap")
        );
        guard.reserve_delivery(&cfg, "b", 11_000).unwrap();
        assert_eq!(
            guard.reserve_bubble(&cfg, "b", 12_000),
            Err("global_hourly_cap")
        );
        guard
            .reserve_delivery(&cfg, "a", ONE_HOUR_MS + 20_000)
            .unwrap();
        guard.mark_human_takeover("a", 1, ONE_HOUR_MS + 21_000);
        assert_eq!(
            guard.reserve_bubble(&cfg, "a", ONE_HOUR_MS + 22_000),
            Err("human_takeover")
        );
    }

    use super::*;

    #[test]
    fn auto_explains_general_concepts_but_respects_personal_and_custom_handoffs() {
        let mut role = crate::bot::types::auto_adaptive_preset();
        for msg in [
            "Chính sách hoàn tiền là gì?",
            "Định nghĩa khiếu nại",
            "Cách phòng tránh lừa đảo?",
        ] {
            assert!(detect_handoff_keyword(msg, &role).is_none(), "{msg}");
        }
        for msg in [
            "Hoàn tiền",
            "Tôi yêu cầu hoàn tiền",
            "Giải thích vì sao đơn hàng chưa hoàn tiền",
            "Tôi vừa bị lừa đảo, phải làm gì?",
            "Khiếu nại là gì, cho gặp quản lý",
            "Sự cố khẩn",
        ] {
            assert!(detect_handoff_keyword(msg, &role).is_some(), "{msg}");
        }
        role.handoff_keywords = vec!["hoàn tiền".into()];
        assert!(detect_handoff_keyword("Hoàn tiền là gì?", &role).is_some());
        let sales = crate::bot::types::default_role_presets()
            .into_iter()
            .find(|r| r.id == "sales_cskh")
            .unwrap();
        assert!(detect_handoff_keyword("Hoàn tiền là gì?", &sales).is_some());
    }

    #[test]
    fn guard_enforces_human_takeover_rate_limits_and_group_triggers() {
        let cfg = BotConfig {
            enabled: true,
            min_interval_secs_per_thread: 10,
            max_replies_per_hour_per_thread: 2,
            default_group_trigger: BotGroupTrigger::MentionOrReply,
            ..Default::default()
        };
        let mut guard = GuardState::default();
        let now = 1_700_000_000_000;

        // Group message without mention/reply is skipped.
        assert_eq!(
            evaluate_trigger(&cfg, &mut guard, "g1", "u1", true, false, "hello all", false, false, now),
            TriggerDecision::Skip("group_not_addressed")
        );
        // Mentioned group message is allowed.
        assert!(matches!(
            evaluate_trigger(&cfg, &mut guard, "g1", "u1", true, false, "@Bot ơi", true, false, now),
            TriggerDecision::Allow { .. }
        ));
        // Rate limit min_interval blocks immediate second reply.
        guard.reserve_delivery(&cfg, "g1", now).unwrap();
        guard.record_bot_sent("g1", Some("m1"), "Chào bạn nhé!", now);
        assert_eq!(
            evaluate_trigger(&cfg, &mut guard, "g1", "u1", true, false, "@Bot tiếp", true, false, now + 3_000),
            TriggerDecision::Skip("min_interval")
        );
        // Bot loop detection blocks echoed bot text.
        assert_eq!(
            evaluate_trigger(&cfg, &mut guard, "g1", "u2", false, false, "Chào bạn nhé!", false, false, now + 20_000),
            TriggerDecision::Skip("suspected_bot_loop")
        );
        // Human takeover silences thread for configured window.
        guard.mark_human_takeover("u1", 20, now);
        assert_eq!(
            evaluate_trigger(&cfg, &mut guard, "u1", "u1", false, false, "Em hỏi giá", false, false, now + 60_000),
            TriggerDecision::Skip("human_takeover")
        );
        assert!(matches!(
            evaluate_trigger(&cfg, &mut guard, "u1", "u1", false, false, "Em hỏi giá", false, false, now + 21 * 60_000),
            TriggerDecision::Allow { .. }
        ));
    }

    #[test]
    fn pending_send_reserves_global_capacity_and_takeover_blocks_delivery() {
        let cfg = BotConfig { max_replies_per_hour_global: 1, ..Default::default() };
        let mut g = GuardState::default();
        g.mark_human_takeover("x", 2, 100);
        assert_eq!(g.reserve_delivery(&cfg,"x",101), Err("human_takeover"));
        g.reserve_delivery(&cfg,"a",101).unwrap();
        assert_eq!(g.reserve_delivery(&cfg,"b",102), Err("global_hourly_cap"));
    }

    #[test]
    fn scrub_web_query_removes_pii_digits_and_emails() {
        let clean = scrub_web_query("giá vàng hôm nay gửi cho abc@gmail.com sdt 0912345678 stk 19034567890123");
        assert!(clean.contains("giá vàng hôm nay"));
        assert!(!clean.contains("gmail.com"));
        assert!(!clean.contains("0912345678"));
        assert!(!clean.contains("19034567890123"));
        assert_eq!(scrub_web_query("090 111 2222 OTP 654321 thời tiết Hải Phòng"),"thời tiết hôm nay Hải Phòng");
        assert!(scrub_web_query("Tìm trên mạng mã đơn riêng 654321").is_empty());
        assert!(!BotConfig::default().web_search_enabled);
    }

    #[test]
    fn multiword_bot_mentions_and_vietnamese_questions_without_mark_are_detected() {
        assert!(message_mentions_bot("@Long Vũ có đi không", "Long Vũ"));
        assert!(message_mentions_bot("Long Vũ có đi mexico không", "Long Vũ"));
        assert!(message_mentions_bot("long vu, coi giup cai nay", "Long Vũ"));
        assert!(!message_mentions_bot("alongvua nay di choi", "Long Vũ"));
        assert!(!message_mentions_bot("hôm nay trời đẹp quá", "Long Vũ"));

        assert!(looks_like_question_or_help("có đi mexico không"));
        assert!(looks_like_question_or_help("anh em chiều đi ko"));
        assert!(looks_like_question_or_help("file này gửi chưa"));
        assert!(looks_like_question_or_help("cái này là gì"));
        assert!(!looks_like_question_or_help("ok anh"));
        assert!(!looks_like_question_or_help("vâng ạ"));
        assert!(!looks_like_question_or_help("không"));
    }
}
