use anyhow::{bail, Result};
use chrono::{
    DateTime, Datelike, Days, Duration as ChronoDuration, Local, NaiveDate, NaiveDateTime, TimeZone,
    Utc,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{generate_prefixed_id, sanitize_allowed_thread_ids, sched_aad, thread_aad, MessageStore};
use crate::chat::parser::normalize_ts_ms;
use crate::chat::{sanitize_text_styles, TextStyleSpanDto};

#[cfg(test)]
pub(super) const DAY_MS: i64 = 86_400_000;
#[cfg(test)]
pub(super) const WEEK_MS: i64 = 7 * DAY_MS;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduledMessageDto {
    pub id: String,
    pub thread_id: String,
    pub thread_title: String,
    pub thread_kind: String,
    #[serde(default = "default_sched_task_kind")]
    pub task_kind: String,
    pub text: String,
    #[serde(default)]
    pub attachment_path: String,
    #[serde(default)]
    pub snapshot_attachment: bool,
    #[serde(default)]
    pub attachment_source_name: String,
    pub send_at_ts: i64,
    #[serde(default)]
    pub next_attempt_ts: Option<i64>,
    #[serde(default)]
    pub bypass_misfire: bool,
    #[serde(default)]
    pub anchor_day: Option<u32>,
    pub recurrence: String,
    pub misfire_policy: String,
    pub misfire_grace_secs: i64,
    pub status: String,
    pub retry_count: u32,
    #[serde(default)]
    pub last_error: String,
    #[serde(default)]
    pub last_result: String,
    #[serde(default)]
    pub text_styles: Vec<TextStyleSpanDto>,
    #[serde(default)]
    pub batch_id: String,
    #[serde(default)]
    pub batch_label: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub sent_at_ts: i64,
}

fn default_sched_thread_kind() -> String {
    "direct".to_string()
}

fn default_sched_task_kind() -> String {
    "message".to_string()
}

fn default_sched_recurrence() -> String {
    "once".to_string()
}

fn default_sched_misfire_policy() -> String {
    "send_on_resume".to_string()
}

fn default_sched_misfire_grace_secs() -> i64 {
    600
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewScheduledMessageInput {
    #[serde(default)]
    pub thread_id: String,
    #[serde(default)]
    pub thread_title: String,
    #[serde(default = "default_sched_thread_kind")]
    pub thread_kind: String,
    #[serde(default = "default_sched_task_kind")]
    pub task_kind: String,
    pub text: String,
    #[serde(default)]
    pub attachment_path: String,
    #[serde(default)]
    pub snapshot_attachment: bool,
    #[serde(default)]
    pub attachment_source_name: String,
    pub send_at_ts: i64,
    #[serde(default = "default_sched_recurrence")]
    pub recurrence: String,
    #[serde(default = "default_sched_misfire_policy")]
    pub misfire_policy: String,
    #[serde(default = "default_sched_misfire_grace_secs")]
    pub misfire_grace_secs: i64,
    #[serde(default)]
    pub text_styles: Vec<TextStyleSpanDto>,
    #[serde(default)]
    pub batch_id: String,
    #[serde(default)]
    pub batch_label: String,
}

impl Default for NewScheduledMessageInput {
    fn default() -> Self {
        Self {
            thread_id: String::new(),
            thread_title: String::new(),
            thread_kind: default_sched_thread_kind(),
            task_kind: default_sched_task_kind(),
            text: String::new(),
            attachment_path: String::new(),
            snapshot_attachment: false,
            attachment_source_name: String::new(),
            send_at_ts: 0,
            recurrence: default_sched_recurrence(),
            misfire_policy: default_sched_misfire_policy(),
            misfire_grace_secs: default_sched_misfire_grace_secs(),
            text_styles: Vec::new(),
            batch_id: String::new(),
            batch_label: String::new(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateScheduledMessageInput {
    #[serde(default)]
    pub thread_title: Option<String>,
    #[serde(default)]
    pub thread_kind: Option<String>,
    #[serde(default)]
    pub task_kind: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub text_styles: Option<Vec<TextStyleSpanDto>>,
    #[serde(default)]
    pub attachment_path: Option<String>,
    #[serde(default)]
    pub snapshot_attachment: Option<bool>,
    #[serde(default)]
    pub attachment_source_name: Option<String>,
    #[serde(default)]
    pub send_at_ts: Option<i64>,
    #[serde(default)]
    pub recurrence: Option<String>,
    #[serde(default)]
    pub misfire_policy: Option<String>,
    #[serde(default)]
    pub misfire_grace_secs: Option<i64>,
}

fn days_in_month(year: i32, month: u32) -> Option<u32> {
    let next_month_first = if month == 12 {
        NaiveDate::from_ymd_opt(year.checked_add(1)?, 1, 1)?
    } else {
        NaiveDate::from_ymd_opt(year, month + 1, 1)?
    };
    next_month_first.pred_opt().map(|d| d.day())
}

fn add_months_with_anchor(
    base_year: i32,
    base_month: u32,
    months_to_add: u32,
    desired_day: u32,
) -> Option<NaiveDate> {
    let zero_based = (base_month.checked_sub(1)? as i64).checked_add(i64::from(months_to_add))?;
    let year_delta = zero_based.div_euclid(12);
    let target_month = (zero_based.rem_euclid(12) + 1) as u32;
    let target_year = base_year.checked_add(i32::try_from(year_delta).ok()?)?;
    let max_day = days_in_month(target_year, target_month)?;
    let clamped_day = desired_day.clamp(1, max_day);
    NaiveDate::from_ymd_opt(target_year, target_month, clamped_day)
}

pub(super) fn resolve_local_datetime_in_tz<Tz: TimeZone>(
    tz: &Tz,
    naive: NaiveDateTime,
) -> Option<DateTime<Tz>> {
    match tz.from_local_datetime(&naive) {
        chrono::LocalResult::Single(dt) | chrono::LocalResult::Ambiguous(dt, _) => {
            return Some(dt);
        }
        chrono::LocalResult::None => {}
    }
    for mins in 1..=240_i64 {
        let shifted = naive.checked_add_signed(ChronoDuration::minutes(mins))?;
        match tz.from_local_datetime(&shifted) {
            chrono::LocalResult::Single(dt) | chrono::LocalResult::Ambiguous(dt, _) => {
                return Some(dt);
            }
            chrono::LocalResult::None => {}
        }
    }
    None
}

pub(super) fn local_day_of_month(ts_ms: i64) -> Option<u32> {
    let ms = normalize_ts_ms(ts_ms);
    DateTime::<Utc>::from_timestamp_millis(ms).map(|dt| dt.with_timezone(&Local).day())
}

pub fn compute_next_occurrence_in_tz<Tz: TimeZone>(
    tz: &Tz,
    send_at_ts_ms: i64,
    anchor_day: Option<u32>,
    recurrence: &str,
    now_ms: i64,
) -> Option<i64> {
    let base_ms = normalize_ts_ms(send_at_ts_ms);
    let target_min = normalize_ts_ms(now_ms).max(base_ms);
    let base_local = DateTime::<Utc>::from_timestamp_millis(base_ms)?.with_timezone(tz);
    let target_local = DateTime::<Utc>::from_timestamp_millis(target_min)?.with_timezone(tz);
    let base_date = base_local.date_naive();
    let wall_time = base_local.time();

    match recurrence.trim().to_ascii_lowercase().as_str() {
        "daily" => {
            let day_diff = (target_local.date_naive() - base_date).num_days();
            let mut step_days = (day_diff - 1).max(1);
            loop {
                let cand_date = base_date.checked_add_days(Days::new(step_days as u64))?;
                let cand_dt = resolve_local_datetime_in_tz(tz, cand_date.and_time(wall_time))?;
                let cand_ms = cand_dt.timestamp_millis();
                if cand_ms > target_min {
                    return Some(cand_ms);
                }
                step_days = step_days.checked_add(1)?;
            }
        }
        "weekdays" => {
            let day_diff = (target_local.date_naive() - base_date).num_days();
            let mut step_days = (day_diff - 1).max(1);
            loop {
                let cand_date = base_date.checked_add_days(Days::new(step_days as u64))?;
                if !matches!(
                    cand_date.weekday(),
                    chrono::Weekday::Sat | chrono::Weekday::Sun
                ) {
                    let cand_dt = resolve_local_datetime_in_tz(tz, cand_date.and_time(wall_time))?;
                    let cand_ms = cand_dt.timestamp_millis();
                    if cand_ms > target_min {
                        return Some(cand_ms);
                    }
                }
                step_days = step_days.checked_add(1)?;
            }
        }
        "weekly" => {
            let day_diff = (target_local.date_naive() - base_date).num_days();
            let approx_weeks = day_diff.max(0) / 7;
            let mut step_weeks = (approx_weeks - 1).max(1);
            loop {
                let days = (step_weeks as u64).checked_mul(7)?;
                let cand_date = base_date.checked_add_days(Days::new(days))?;
                let cand_dt = resolve_local_datetime_in_tz(tz, cand_date.and_time(wall_time))?;
                let cand_ms = cand_dt.timestamp_millis();
                if cand_ms > target_min {
                    return Some(cand_ms);
                }
                step_weeks = step_weeks.checked_add(1)?;
            }
        }
        "monthly" => {
            let desired_day = anchor_day
                .filter(|&d| (1..=31).contains(&d))
                .unwrap_or_else(|| base_date.day());
            let approx_months = ((target_local.year() - base_local.year()) * 12
                + (target_local.month() as i32 - base_local.month() as i32))
                .max(1) as u32;
            let mut months = approx_months.saturating_sub(1).max(1);
            loop {
                let cand_date = add_months_with_anchor(
                    base_local.year(),
                    base_local.month(),
                    months,
                    desired_day,
                )?;
                let cand_dt = resolve_local_datetime_in_tz(tz, cand_date.and_time(wall_time))?;
                let cand_ms = cand_dt.timestamp_millis();
                if cand_ms > target_min {
                    return Some(cand_ms);
                }
                months = months.checked_add(1)?;
            }
        }
        _ => None,
    }
}

pub fn compute_next_occurrence_ts_with_anchor(
    send_at_ts_ms: i64,
    anchor_day: Option<u32>,
    recurrence: &str,
    now_ms: i64,
) -> Option<i64> {
    compute_next_occurrence_in_tz(&Local, send_at_ts_ms, anchor_day, recurrence, now_ms)
}

pub fn compute_next_occurrence_ts(
    send_at_ts_ms: i64,
    recurrence: &str,
    now_ms: i64,
) -> Option<i64> {
    compute_next_occurrence_ts_with_anchor(send_at_ts_ms, None, recurrence, now_ms)
}

fn normalize_sched_thread_kind(raw: &str) -> Result<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "direct" => Ok("direct"),
        "group" => Ok("group"),
        "cloud" => Ok("cloud"),
        other => bail!("Loại hội thoại không hợp lệ: {other}"),
    }
}

fn normalize_sched_task_kind(raw: &str) -> Result<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "message" => Ok("message"),
        "ai_prompt" => Ok("ai_prompt"),
        other => bail!("Loại lịch hẹn không hợp lệ: {other}"),
    }
}

fn normalize_sched_recurrence(raw: &str) -> Result<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "once" => Ok("once"),
        "daily" => Ok("daily"),
        "weekdays" => Ok("weekdays"),
        "weekly" => Ok("weekly"),
        "monthly" => Ok("monthly"),
        other => bail!("Chu kỳ lặp không hợp lệ: {other}"),
    }
}

fn normalize_sched_misfire_policy(raw: &str) -> Result<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "send_on_resume" => Ok("send_on_resume"),
        "skip" => Ok("skip"),
        "ask" => Ok("ask"),
        other => bail!("Chính sách xử lý lỡ hẹn không hợp lệ: {other}"),
    }
}

fn normalize_sched_status_token(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pending" => Some("pending"),
        "sending" => Some("sending"),
        "sent" => Some("sent"),
        "failed" => Some("failed"),
        "cancelled" => Some("cancelled"),
        "missed" => Some("missed"),
        _ => None,
    }
}

impl MessageStore {

    fn lookup_thread_title_and_kind(&self, thread_id: &str) -> Result<Option<(String, String)>> {
        let row: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT title, kind FROM threads WHERE id = ?1 LIMIT 1",
                params![thread_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((enc_title, kind)) = row else {
            return Ok(None);
        };
        let title = self
            .cipher
            .decrypt_or_legacy(&thread_aad(thread_id), &enc_title)
            .unwrap_or_else(|_| thread_id.to_string());
        Ok(Some((title, kind)))
    }

    const SCHEDULED_MSG_SELECT_COLS: &'static str = "id, thread_id, thread_title, thread_kind, text, attachment_path,
                    send_at_ts, recurrence, misfire_policy, misfire_grace_secs,
                    status, retry_count, last_error, created_at, updated_at, sent_at_ts,
                    next_attempt_ts, bypass_misfire, anchor_day,
                    task_kind, snapshot_attachment, attachment_source_name, last_result,
                    text_styles_json, batch_id, batch_label";

    fn decode_scheduled_message_row(
        &self,
        row: &rusqlite::Row<'_>,
    ) -> Result<ScheduledMessageDto> {
        let id: String = row.get(0)?;
        let thread_id: String = row.get(1)?;
        let enc_thread_title: String = row.get(2)?;
        let thread_kind: String = row.get(3)?;
        let enc_text: String = row.get(4)?;
        let enc_attachment_path: String = row.get(5)?;
        let send_at_ts: i64 = row.get(6)?;
        let recurrence: String = row.get(7)?;
        let misfire_policy: String = row.get(8)?;
        let misfire_grace_secs: i64 = row.get(9)?;
        let status: String = row.get(10)?;
        let retry_count: i64 = row.get(11)?;
        let enc_last_error: String = row.get(12)?;
        let created_at: i64 = row.get(13)?;
        let updated_at: i64 = row.get(14)?;
        let sent_at_ts: i64 = row.get(15)?;
        let next_attempt_ts: Option<i64> = row.get(16)?;
        let bypass_misfire: i64 = row.get(17)?;
        let raw_anchor_day: Option<i64> = row.get(18)?;
        let task_kind_raw: String = row.get(19)?;
        let snapshot_attachment: i64 = row.get(20)?;
        let enc_attachment_source_name: String = row.get(21)?;
        let enc_last_result: String = row.get(22)?;
        let enc_text_styles: String = row.get::<_, String>(23).unwrap_or_default();
        let batch_id: String = row.get::<_, String>(24).unwrap_or_default();
        let enc_batch_label: String = row.get::<_, String>(25).unwrap_or_default();
        let anchor_day = raw_anchor_day
            .and_then(|d| u32::try_from(d).ok())
            .filter(|&d| (1..=31).contains(&d))
            .or_else(|| local_day_of_month(send_at_ts));
        let task_kind = normalize_sched_task_kind(&task_kind_raw)
            .unwrap_or("message")
            .to_string();

        let aad = sched_aad(&id);
        let thread_title = self.cipher.decrypt_str(&aad, &enc_thread_title)?;
        let text = self.cipher.decrypt_str(&aad, &enc_text)?;
        let attachment_path = self.cipher.decrypt_str(&aad, &enc_attachment_path)?;
        let last_error = self.cipher.decrypt_str(&aad, &enc_last_error)?;
        let attachment_source_name = if enc_attachment_source_name.is_empty() {
            String::new()
        } else {
            self.cipher
                .decrypt_or_legacy(&aad, &enc_attachment_source_name)?
        };
        let last_result = if enc_last_result.is_empty() {
            String::new()
        } else {
            self.cipher.decrypt_or_legacy(&aad, &enc_last_result)?
        };
        let text_styles: Vec<TextStyleSpanDto> = if enc_text_styles.is_empty() {
            Vec::new()
        } else {
            let plain = self
                .cipher
                .decrypt_or_legacy(&aad, &enc_text_styles)
                .unwrap_or_default();
            serde_json::from_str::<Vec<TextStyleSpanDto>>(&plain)
                .map(|raw| sanitize_text_styles(&raw, text.encode_utf16().count()))
                .unwrap_or_default()
        };
        let batch_label = if enc_batch_label.is_empty() {
            String::new()
        } else {
            self.cipher
                .decrypt_or_legacy(&aad, &enc_batch_label)
                .unwrap_or_default()
        };

        Ok(ScheduledMessageDto {
            id,
            thread_id,
            thread_title,
            thread_kind,
            task_kind,
            text,
            attachment_path,
            snapshot_attachment: snapshot_attachment != 0,
            attachment_source_name,
            send_at_ts,
            next_attempt_ts,
            bypass_misfire: bypass_misfire != 0,
            anchor_day,
            recurrence,
            misfire_policy,
            misfire_grace_secs,
            status,
            retry_count: retry_count.max(0) as u32,
            last_error,
            last_result,
            text_styles,
            batch_id,
            batch_label,
            created_at,
            updated_at,
            sent_at_ts,
        })
    }

    pub fn create_scheduled_message(
        &self,
        input: &NewScheduledMessageInput,
    ) -> Result<ScheduledMessageDto> {
        let task_kind = normalize_sched_task_kind(&input.task_kind)?;
        let thread_id = input.thread_id.trim();
        if task_kind == "message" && thread_id.is_empty() {
            bail!("thread_id không được để trống");
        }
        if task_kind == "ai_prompt" {
            if input.text.trim().is_empty() {
                bail!("Cần nhập yêu cầu (prompt) cho tác vụ AI theo lịch");
            }
        } else if input.text.trim().is_empty() && input.attachment_path.trim().is_empty() {
            bail!("Cần nhập nội dung tin nhắn hoặc tệp đính kèm");
        }
        let send_at_ts = normalize_ts_ms(input.send_at_ts);
        if send_at_ts <= 0 {
            bail!("Thời gian gửi hẹn giờ không hợp lệ");
        }
        let anchor_day = local_day_of_month(send_at_ts);

        let thread_meta = if thread_id.is_empty() {
            None
        } else {
            self.lookup_thread_title_and_kind(thread_id)?
        };
        let thread_title = if !input.thread_title.trim().is_empty() {
            input.thread_title.trim().to_string()
        } else if let Some((ref t, _)) = thread_meta {
            if t.trim().is_empty() {
                thread_id.to_string()
            } else {
                t.clone()
            }
        } else if thread_id.is_empty() {
            "Tác vụ AI".to_string()
        } else {
            thread_id.to_string()
        };
        let thread_kind = if input.thread_kind.trim().is_empty() {
            match thread_meta.as_ref().map(|(_, k)| k.as_str()) {
                Some("group") => "group",
                Some("cloud") => "cloud",
                _ => "direct",
            }
        } else {
            normalize_sched_thread_kind(&input.thread_kind)?
        };
        let recurrence = normalize_sched_recurrence(&input.recurrence)?;
        let misfire_policy = normalize_sched_misfire_policy(&input.misfire_policy)?;
        let misfire_grace_secs = input.misfire_grace_secs.max(0);

        let id = generate_prefixed_id("sched")?;
        let now_ms = Utc::now().timestamp_millis();
        let attachment_path = input.attachment_path.trim().to_string();
        let snapshot_attachment = !attachment_path.is_empty() && input.snapshot_attachment;
        let attachment_source_name = if attachment_path.is_empty() {
            String::new()
        } else {
            input.attachment_source_name.trim().to_string()
        };
        let text_styles = if task_kind == "message" && !input.text_styles.is_empty() {
            sanitize_text_styles(&input.text_styles, input.text.encode_utf16().count())
        } else {
            Vec::new()
        };
        let batch_id = input.batch_id.trim().to_string();
        let batch_label = input.batch_label.trim().to_string();
        let aad = sched_aad(&id);
        let enc_title = self.cipher.encrypt_str(&aad, &thread_title)?;
        let enc_text = self.cipher.encrypt_str(&aad, &input.text)?;
        let enc_att = self.cipher.encrypt_str(&aad, &attachment_path)?;
        let enc_att_name = self.cipher.encrypt_str(&aad, &attachment_source_name)?;
        let enc_err = self.cipher.encrypt_str(&aad, "")?;
        let enc_res = self.cipher.encrypt_str(&aad, "")?;
        let enc_styles = if text_styles.is_empty() {
            String::new()
        } else {
            self.cipher
                .encrypt_str(&aad, &serde_json::to_string(&text_styles)?)?
        };
        let enc_batch_label = if batch_label.is_empty() {
            String::new()
        } else {
            self.cipher.encrypt_str(&aad, &batch_label)?
        };

        self.conn.execute(
            "INSERT INTO scheduled_messages (
                id, thread_id, thread_title, thread_kind, text, attachment_path,
                send_at_ts, next_attempt_ts, bypass_misfire, anchor_day,
                recurrence, misfire_policy, misfire_grace_secs,
                status, retry_count, last_error, created_at, updated_at, sent_at_ts,
                task_kind, snapshot_attachment, attachment_source_name, last_result,
                text_styles_json, batch_id, batch_label
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, 0, ?8, ?9, ?10, ?11, 'pending', 0, ?12, ?13, ?13, 0, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
            params![
                id,
                thread_id,
                enc_title,
                thread_kind,
                enc_text,
                enc_att,
                send_at_ts,
                anchor_day.map(i64::from),
                recurrence,
                misfire_policy,
                misfire_grace_secs,
                enc_err,
                now_ms,
                task_kind,
                snapshot_attachment as i64,
                enc_att_name,
                enc_res,
                enc_styles,
                batch_id,
                enc_batch_label,
            ],
        )?;

        Ok(ScheduledMessageDto {
            id,
            thread_id: thread_id.to_string(),
            thread_title,
            thread_kind: thread_kind.to_string(),
            task_kind: task_kind.to_string(),
            text: input.text.clone(),
            attachment_path,
            snapshot_attachment,
            attachment_source_name,
            send_at_ts,
            next_attempt_ts: None,
            bypass_misfire: false,
            anchor_day,
            recurrence: recurrence.to_string(),
            misfire_policy: misfire_policy.to_string(),
            misfire_grace_secs,
            status: "pending".to_string(),
            retry_count: 0,
            last_error: String::new(),
            last_result: String::new(),
            text_styles,
            batch_id,
            batch_label,
            created_at: now_ms,
            updated_at: now_ms,
            sent_at_ts: 0,
        })
    }

    pub fn update_scheduled_message(
        &self,
        id: &str,
        input: &UpdateScheduledMessageInput,
    ) -> Result<Option<ScheduledMessageDto>> {
        let Some(mut cur) = self.get_scheduled_message(id)? else {
            return Ok(None);
        };
        if cur.status == "sending" {
            bail!("Không thể sửa tin nhắn hẹn giờ đang trong quá trình gửi");
        }
        if cur.status == "sent" {
            bail!("Không thể sửa tin nhắn hẹn giờ đã gửi");
        }

        if let Some(ref title) = input.thread_title {
            let trimmed = title.trim();
            if !trimmed.is_empty() {
                cur.thread_title = trimmed.to_string();
            }
        }
        if let Some(ref kind) = input.thread_kind {
            cur.thread_kind = normalize_sched_thread_kind(kind)?.to_string();
        }
        if let Some(ref tk) = input.task_kind {
            cur.task_kind = normalize_sched_task_kind(tk)?.to_string();
        }
        if let Some(ref text) = input.text {
            cur.text = text.clone();
        }
        if let Some(ref styles) = input.text_styles {
            cur.text_styles = if cur.task_kind == "message" {
                sanitize_text_styles(styles, cur.text.encode_utf16().count())
            } else {
                Vec::new()
            };
        } else if cur.task_kind != "message" {
            cur.text_styles.clear();
        } else if !cur.text_styles.is_empty() {
            cur.text_styles = sanitize_text_styles(&cur.text_styles, cur.text.encode_utf16().count());
        }
        if let Some(ref att) = input.attachment_path {
            cur.attachment_path = att.trim().to_string();
            if cur.attachment_path.is_empty() {
                cur.snapshot_attachment = false;
                cur.attachment_source_name.clear();
            }
        }
        if let Some(snap) = input.snapshot_attachment {
            cur.snapshot_attachment = !cur.attachment_path.is_empty() && snap;
        }
        if let Some(ref src_name) = input.attachment_source_name {
            cur.attachment_source_name = if cur.attachment_path.is_empty() {
                String::new()
            } else {
                src_name.trim().to_string()
            };
        }
        if cur.task_kind == "ai_prompt" {
            if cur.text.trim().is_empty() {
                bail!("Cần nhập yêu cầu (prompt) cho tác vụ AI theo lịch");
            }
        } else {
            if cur.task_kind == "message" && cur.thread_id.trim().is_empty() {
                bail!("Vui lòng chọn người nhận cho tin nhắn hẹn giờ");
            }
            if cur.text.trim().is_empty() && cur.attachment_path.trim().is_empty() {
                bail!("Cần nhập nội dung tin nhắn hoặc tệp đính kèm");
            }
        }
        let mut send_at_changed = false;
        let mut recurrence_changed = false;
        if let Some(raw_ts) = input.send_at_ts {
            let send_at_ts = normalize_ts_ms(raw_ts);
            if send_at_ts <= 0 {
                bail!("Thời gian gửi hẹn giờ không hợp lệ");
            }
            if send_at_ts != cur.send_at_ts {
                send_at_changed = true;
            }
            cur.send_at_ts = send_at_ts;
            cur.anchor_day = local_day_of_month(send_at_ts);
            if cur.status != "pending" {
                cur.status = "pending".to_string();
                cur.retry_count = 0;
                cur.last_error.clear();
                cur.next_attempt_ts = None;
                cur.bypass_misfire = false;
            }
        }
        if let Some(ref rec) = input.recurrence {
            let normalized = normalize_sched_recurrence(rec)?;
            if normalized != cur.recurrence {
                recurrence_changed = true;
            }
            cur.recurrence = normalized.to_string();
        }
        if cur.status == "pending" && (send_at_changed || recurrence_changed) {
            cur.retry_count = 0;
            cur.last_error.clear();
            cur.next_attempt_ts = None;
            cur.bypass_misfire = false;
        }
        if let Some(ref policy) = input.misfire_policy {
            cur.misfire_policy = normalize_sched_misfire_policy(policy)?.to_string();
        }
        if let Some(grace) = input.misfire_grace_secs {
            cur.misfire_grace_secs = grace.max(0);
        }

        cur.updated_at = Utc::now().timestamp_millis();
        let aad = sched_aad(&cur.id);
        let enc_title = self.cipher.encrypt_str(&aad, &cur.thread_title)?;
        let enc_text = self.cipher.encrypt_str(&aad, &cur.text)?;
        let enc_att = self.cipher.encrypt_str(&aad, &cur.attachment_path)?;
        let enc_att_name = self.cipher.encrypt_str(&aad, &cur.attachment_source_name)?;
        let enc_err = self.cipher.encrypt_str(&aad, &cur.last_error)?;
        let enc_styles = if cur.text_styles.is_empty() {
            String::new()
        } else {
            self.cipher
                .encrypt_str(&aad, &serde_json::to_string(&cur.text_styles)?)?
        };

        let affected = self.conn.execute(
            "UPDATE scheduled_messages
             SET thread_title = ?2,
                 thread_kind = ?3,
                 text = ?4,
                 attachment_path = ?5,
                 send_at_ts = ?6,
                 next_attempt_ts = ?7,
                 bypass_misfire = ?8,
                 anchor_day = ?9,
                 recurrence = ?10,
                 misfire_policy = ?11,
                 misfire_grace_secs = ?12,
                 status = ?13,
                 retry_count = ?14,
                 last_error = ?15,
                 updated_at = ?16,
                 task_kind = ?17,
                 snapshot_attachment = ?18,
                 attachment_source_name = ?19,
                 text_styles_json = ?20
             WHERE id = ?1 AND status NOT IN ('sending', 'sent')",
            params![
                cur.id,
                enc_title,
                cur.thread_kind,
                enc_text,
                enc_att,
                cur.send_at_ts,
                cur.next_attempt_ts,
                cur.bypass_misfire as i64,
                cur.anchor_day.map(i64::from),
                cur.recurrence,
                cur.misfire_policy,
                cur.misfire_grace_secs,
                cur.status,
                i64::from(cur.retry_count),
                enc_err,
                cur.updated_at,
                cur.task_kind,
                cur.snapshot_attachment as i64,
                enc_att_name,
                enc_styles,
            ],
        )?;
        if affected == 0 {
            return Ok(None);
        }
        Ok(Some(cur))
    }

    pub fn list_scheduled_messages(
        &self,
        status_filter: Option<&str>,
        limit: usize,
    ) -> Result<Vec<ScheduledMessageDto>> {
        self.list_scheduled_messages_filtered(status_filter, None, limit)
    }

    pub fn list_scheduled_messages_filtered(
        &self,
        status_filter: Option<&str>,
        allowed_thread_ids: Option<&[String]>,
        limit: usize,
    ) -> Result<Vec<ScheduledMessageDto>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let safe_limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let statuses: Vec<&'static str> = match status_filter.map(str::trim) {
            None | Some("") | Some("all") => Vec::new(),
            Some(raw) => {
                let mut parsed = Vec::new();
                for part in raw.split(',') {
                    if let Some(st) = normalize_sched_status_token(part) {
                        if !parsed.contains(&st) {
                            parsed.push(st);
                        }
                    }
                }
                if parsed.is_empty() {
                    return Ok(Vec::new());
                }
                parsed
            }
        };
        let allowed_threads: Vec<String> = match allowed_thread_ids {
            Some(ids) => sanitize_allowed_thread_ids(ids),
            None => Vec::new(),
        };

        let mut sql = format!(
            "SELECT {} FROM scheduled_messages",
            Self::SCHEDULED_MSG_SELECT_COLS
        );
        let mut clauses: Vec<String> = Vec::new();
        let mut bound: Vec<rusqlite::types::Value> =
            Vec::with_capacity(statuses.len() + allowed_threads.len() + 1);
        if !statuses.is_empty() {
            let placeholders = vec!["?"; statuses.len()].join(", ");
            clauses.push(format!("status IN ({placeholders})"));
            for st in &statuses {
                bound.push(rusqlite::types::Value::Text((*st).to_string()));
            }
        }
        if !allowed_threads.is_empty() {
            let placeholders = vec!["?"; allowed_threads.len()].join(", ");
            clauses.push(format!("thread_id IN ({placeholders})"));
            for tid in &allowed_threads {
                bound.push(rusqlite::types::Value::Text(tid.clone()));
            }
        }
        if !clauses.is_empty() {
            sql.push_str(" WHERE ");
            sql.push_str(&clauses.join(" AND "));
        }
        let only_active = !statuses.is_empty()
            && statuses.iter().all(|s| matches!(*s, "pending" | "sending"));
        let only_history = !statuses.is_empty()
            && statuses
                .iter()
                .all(|s| !matches!(*s, "pending" | "sending"));
        if only_active {
            sql.push_str(
                " ORDER BY COALESCE(next_attempt_ts, send_at_ts) ASC, send_at_ts ASC, created_at ASC, id ASC LIMIT ?",
            );
        } else if only_history {
            sql.push_str(" ORDER BY updated_at DESC, send_at_ts DESC, id DESC LIMIT ?");
        } else {
            sql.push_str(
                " ORDER BY CASE WHEN status IN ('pending', 'sending') THEN 0 ELSE 1 END ASC,
                           CASE WHEN status IN ('pending', 'sending') THEN COALESCE(next_attempt_ts, send_at_ts) ELSE -updated_at END ASC,
                           id ASC
                  LIMIT ?",
            );
        }
        bound.push(rusqlite::types::Value::Integer(safe_limit));

        let mut stmt = self.conn.prepare(&sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(bound))?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            out.push(self.decode_scheduled_message_row(row)?);
        }
        Ok(out)
    }

    pub fn get_scheduled_message(&self, id: &str) -> Result<Option<ScheduledMessageDto>> {
        let sql = format!(
            "SELECT {} FROM scheduled_messages WHERE id = ?1 LIMIT 1",
            Self::SCHEDULED_MSG_SELECT_COLS
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let mut rows = stmt.query(params![id])?;
        if let Some(row) = rows.next()? {
            Ok(Some(self.decode_scheduled_message_row(row)?))
        } else {
            Ok(None)
        }
    }

    pub fn cancel_scheduled_message(&self, id: &str) -> Result<bool> {
        let now_ms = Utc::now().timestamp_millis();
        let affected = self.conn.execute(
            "UPDATE scheduled_messages
             SET status = 'cancelled',
                 next_attempt_ts = NULL,
                 bypass_misfire = 0,
                 updated_at = ?2
             WHERE id = ?1 AND status IN ('pending', 'missed', 'failed')",
            params![id, now_ms],
        )?;
        Ok(affected > 0)
    }

    pub fn delete_scheduled_message(&self, id: &str) -> Result<bool> {
        let affected = self.conn.execute(
            "DELETE FROM scheduled_messages WHERE id = ?1 AND status != 'sending'",
            params![id],
        )?;
        Ok(affected > 0)
    }

    pub fn next_pending_schedule_ts(&self) -> Result<Option<i64>> {
        let next_ts: Option<i64> = self.conn.query_row(
            "SELECT MIN(COALESCE(next_attempt_ts, send_at_ts))
             FROM scheduled_messages
             WHERE status = 'pending'",
            [],
            |r| r.get(0),
        )?;
        Ok(next_ts)
    }

    pub fn recover_stuck_sending_schedules(&self, now_ms: i64) -> Result<usize> {
        let now_ms = normalize_ts_ms(now_ms);
        self.conn.execute_batch("BEGIN IMMEDIATE;")?;
        let res = (|| -> Result<usize> {
            let stuck: Vec<(String, i64)> = {
                let mut stmt = self.conn.prepare(
                    "SELECT id, retry_count FROM scheduled_messages WHERE status = 'sending'",
                )?;
                let out = stmt
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                out
            };
            let mut recovered = 0usize;
            for (id, retry_count) in stuck {
                let aad = sched_aad(&id);
                let next_retry = retry_count.max(0).saturating_add(1);
                if retry_count >= 2 {
                    let enc_err = self.cipher.encrypt_str(
                        &aad,
                        "Gián đoạn khi đang gửi (ứng dụng bị đóng đột ngột)",
                    )?;
                    recovered += self.conn.execute(
                        "UPDATE scheduled_messages
                         SET status = 'failed',
                             next_attempt_ts = NULL,
                             bypass_misfire = 0,
                             retry_count = ?2,
                             last_error = ?3,
                             updated_at = ?4
                         WHERE id = ?1 AND status = 'sending'",
                        params![id, next_retry, enc_err, now_ms],
                    )?;
                } else {
                    let enc_err = self.cipher.encrypt_str(
                        &aad,
                        "Khôi phục sau khi ứng dụng bị gián đoạn",
                    )?;
                    recovered += self.conn.execute(
                        "UPDATE scheduled_messages
                         SET status = 'pending',
                             next_attempt_ts = NULL,
                             bypass_misfire = 0,
                             retry_count = ?2,
                             last_error = ?3,
                             updated_at = ?4
                         WHERE id = ?1 AND status = 'sending'",
                        params![id, next_retry, enc_err, now_ms],
                    )?;
                }
            }
            Ok(recovered)
        })();
        match res {
            Ok(count) => {
                self.conn.execute_batch("COMMIT;")?;
                Ok(count)
            }
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn claim_due_scheduled_messages(
        &self,
        now_ms: i64,
        max_batch: usize,
    ) -> Result<Vec<ScheduledMessageDto>> {
        if max_batch == 0 {
            return Ok(Vec::new());
        }
        let now_ms = normalize_ts_ms(now_ms);
        let safe_limit = i64::try_from(max_batch).unwrap_or(i64::MAX);
        self.conn.execute_batch("BEGIN IMMEDIATE;")?;
        let res = (|| -> Result<Vec<ScheduledMessageDto>> {
            let candidates = {
                let sql = format!(
                    "SELECT {} FROM scheduled_messages
                     WHERE status = 'pending' AND COALESCE(next_attempt_ts, send_at_ts) <= ?1
                     ORDER BY COALESCE(next_attempt_ts, send_at_ts) ASC, id ASC
                     LIMIT ?2",
                    Self::SCHEDULED_MSG_SELECT_COLS
                );
                let mut stmt = self.conn.prepare(&sql)?;
                let mut rows = stmt.query(params![now_ms, safe_limit])?;
                let mut items = Vec::new();
                while let Some(row) = rows.next()? {
                    items.push(self.decode_scheduled_message_row(row)?);
                }
                items
            };

            let mut claimed = Vec::with_capacity(candidates.len());
            for mut item in candidates {
                let affected = self.conn.execute(
                    "UPDATE scheduled_messages
                     SET status = 'sending', updated_at = ?2
                     WHERE id = ?1 AND status = 'pending'",
                    params![item.id, now_ms],
                )?;
                if affected == 1 {
                    item.status = "sending".to_string();
                    item.updated_at = now_ms;
                    claimed.push(item);
                }
            }
            Ok(claimed)
        })();
        match res {
            Ok(claimed) => {
                self.conn.execute_batch("COMMIT;")?;
                Ok(claimed)
            }
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn complete_scheduled_message(
        &self,
        id: &str,
        now_ms: i64,
    ) -> Result<Option<ScheduledMessageDto>> {
        self.complete_scheduled_message_with_result(id, now_ms, None)
    }

    pub fn complete_scheduled_message_with_result(
        &self,
        id: &str,
        now_ms: i64,
        last_result: Option<&str>,
    ) -> Result<Option<ScheduledMessageDto>> {
        let now_ms = normalize_ts_ms(now_ms);
        self.conn.execute_batch("BEGIN IMMEDIATE;")?;
        let res = (|| -> Result<Option<ScheduledMessageDto>> {
            let Some(mut cur) = self.get_scheduled_message(id)? else {
                return Ok(None);
            };
            let aad = sched_aad(&cur.id);
            let enc_empty_err = self.cipher.encrypt_str(&aad, "")?;
            if let Some(res_text) = last_result {
                cur.last_result = res_text.trim().to_string();
            }
            let enc_last_result = self.cipher.encrypt_str(&aad, &cur.last_result)?;
            cur.last_error.clear();
            cur.updated_at = now_ms;
            cur.sent_at_ts = now_ms;
            cur.next_attempt_ts = None;
            cur.bypass_misfire = false;
            let anchor_day = cur
                .anchor_day
                .or_else(|| local_day_of_month(cur.send_at_ts));
            cur.anchor_day = anchor_day;

            if let Some(next_ts) = compute_next_occurrence_ts_with_anchor(
                cur.send_at_ts,
                anchor_day,
                &cur.recurrence,
                now_ms,
            ) {
                cur.send_at_ts = next_ts;
                cur.status = "pending".to_string();
                cur.retry_count = 0;
                self.conn.execute(
                    "UPDATE scheduled_messages
                     SET status = 'pending',
                         send_at_ts = ?2,
                         next_attempt_ts = NULL,
                         bypass_misfire = 0,
                         anchor_day = ?3,
                         retry_count = 0,
                         last_error = ?4,
                         last_result = ?5,
                         updated_at = ?6,
                         sent_at_ts = ?6
                     WHERE id = ?1",
                    params![
                        cur.id,
                        cur.send_at_ts,
                        anchor_day.map(i64::from),
                        enc_empty_err,
                        enc_last_result,
                        now_ms
                    ],
                )?;
            } else {
                cur.status = "sent".to_string();
                self.conn.execute(
                    "UPDATE scheduled_messages
                     SET status = 'sent',
                         next_attempt_ts = NULL,
                         bypass_misfire = 0,
                         last_error = ?2,
                         last_result = ?3,
                         updated_at = ?4,
                         sent_at_ts = ?4
                     WHERE id = ?1",
                    params![cur.id, enc_empty_err, enc_last_result, now_ms],
                )?;
            }
            Ok(Some(cur))
        })();
        match res {
            Ok(out) => {
                self.conn.execute_batch("COMMIT;")?;
                Ok(out)
            }
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn fail_or_retry_scheduled_message(
        &self,
        id: &str,
        error: &str,
        next_retry_ts: Option<i64>,
        now_ms: i64,
    ) -> Result<Option<ScheduledMessageDto>> {
        let now_ms = normalize_ts_ms(now_ms);
        let Some(mut cur) = self.get_scheduled_message(id)? else {
            return Ok(None);
        };
        let enc_err = self.cipher.encrypt_str(&sched_aad(&cur.id), error)?;
        cur.retry_count = cur.retry_count.saturating_add(1);
        cur.last_error = error.to_string();
        cur.updated_at = now_ms;

        if let Some(retry_ts) = next_retry_ts {
            let next_attempt = normalize_ts_ms(retry_ts);
            cur.next_attempt_ts = Some(next_attempt);
            cur.status = "pending".to_string();
            self.conn.execute(
                "UPDATE scheduled_messages
                 SET status = 'pending',
                     next_attempt_ts = ?2,
                     retry_count = ?3,
                     last_error = ?4,
                     updated_at = ?5
                 WHERE id = ?1",
                params![
                    cur.id,
                    next_attempt,
                    i64::from(cur.retry_count),
                    enc_err,
                    now_ms
                ],
            )?;
        } else {
            cur.status = "failed".to_string();
            cur.next_attempt_ts = None;
            cur.bypass_misfire = false;
            self.conn.execute(
                "UPDATE scheduled_messages
                 SET status = 'failed',
                     next_attempt_ts = NULL,
                     bypass_misfire = 0,
                     retry_count = ?2,
                     last_error = ?3,
                     updated_at = ?4
                 WHERE id = ?1",
                params![cur.id, i64::from(cur.retry_count), enc_err, now_ms],
            )?;
        }
        Ok(Some(cur))
    }

    pub fn revert_scheduled_message_to_pending(
        &self,
        id: &str,
    ) -> Result<Option<ScheduledMessageDto>> {
        let now_ms = Utc::now().timestamp_millis();
        let affected = self.conn.execute(
            "UPDATE scheduled_messages
             SET status = 'pending',
                 next_attempt_ts = NULL,
                 bypass_misfire = 0,
                 updated_at = ?2
             WHERE id = ?1 AND status = 'sending'",
            params![id, now_ms],
        )?;
        if affected == 0 {
            return Ok(None);
        }
        self.get_scheduled_message(id)
    }

    pub fn mark_scheduled_message_missed(
        &self,
        id: &str,
        reason: &str,
        now_ms: i64,
    ) -> Result<Option<ScheduledMessageDto>> {
        let now_ms = normalize_ts_ms(now_ms);
        let Some(mut cur) = self.get_scheduled_message(id)? else {
            return Ok(None);
        };
        let enc_reason = self.cipher.encrypt_str(&sched_aad(&cur.id), reason)?;
        cur.last_error = reason.to_string();
        cur.updated_at = now_ms;
        cur.next_attempt_ts = None;
        cur.bypass_misfire = false;
        let anchor_day = cur
            .anchor_day
            .or_else(|| local_day_of_month(cur.send_at_ts));
        cur.anchor_day = anchor_day;

        if cur.misfire_policy == "skip" {
            if let Some(next_ts) = compute_next_occurrence_ts_with_anchor(
                cur.send_at_ts,
                anchor_day,
                &cur.recurrence,
                now_ms,
            ) {
                cur.send_at_ts = next_ts;
                cur.status = "pending".to_string();
                cur.retry_count = 0;
                self.conn.execute(
                    "UPDATE scheduled_messages
                     SET status = 'pending',
                         send_at_ts = ?2,
                         next_attempt_ts = NULL,
                         bypass_misfire = 0,
                         anchor_day = ?3,
                         retry_count = 0,
                         last_error = ?4,
                         updated_at = ?5
                     WHERE id = ?1",
                    params![
                        cur.id,
                        cur.send_at_ts,
                        anchor_day.map(i64::from),
                        enc_reason,
                        now_ms
                    ],
                )?;
                return Ok(Some(cur));
            }
        }

        cur.status = "missed".to_string();
        self.conn.execute(
            "UPDATE scheduled_messages
             SET status = 'missed',
                 next_attempt_ts = NULL,
                 bypass_misfire = 0,
                 last_error = ?2,
                 updated_at = ?3
             WHERE id = ?1",
            params![cur.id, enc_reason, now_ms],
        )?;
        Ok(Some(cur))
    }

    pub fn reschedule_now(&self, id: &str, now_ms: i64) -> Result<Option<ScheduledMessageDto>> {
        let now_ms = normalize_ts_ms(now_ms);
        let Some(mut cur) = self.get_scheduled_message(id)? else {
            return Ok(None);
        };
        if cur.status == "sending" {
            bail!("Tin nhắn hẹn giờ này đang được gửi");
        }
        if cur.status == "sent" {
            bail!("Tin nhắn hẹn giờ này đã được gửi trước đó");
        }
        let enc_empty_err = self.cipher.encrypt_str(&sched_aad(&cur.id), "")?;
        cur.status = "pending".to_string();
        cur.next_attempt_ts = Some(now_ms);
        cur.bypass_misfire = true;
        cur.retry_count = 0;
        cur.last_error.clear();
        cur.updated_at = now_ms;

        let affected = self.conn.execute(
            "UPDATE scheduled_messages
             SET status = 'pending',
                 next_attempt_ts = ?2,
                 bypass_misfire = 1,
                 retry_count = 0,
                 last_error = ?3,
                 updated_at = ?2
             WHERE id = ?1 AND status NOT IN ('sending', 'sent')",
            params![cur.id, now_ms, enc_empty_err],
        )?;
        if affected == 0 {
            return Ok(None);
        }
        Ok(Some(cur))
    }

    pub fn cancel_scheduled_batch(&self, batch_id: &str) -> Result<usize> {
        let bid = batch_id.trim();
        if bid.is_empty() {
            return Ok(0);
        }
        let now_ms = Utc::now().timestamp_millis();
        let affected = self.conn.execute(
            "UPDATE scheduled_messages
             SET status = 'cancelled',
                 next_attempt_ts = NULL,
                 bypass_misfire = 0,
                 updated_at = ?2
             WHERE batch_id = ?1 AND status IN ('pending', 'failed', 'missed')",
            params![bid, now_ms],
        )?;
        Ok(affected)
    }

    pub fn delete_scheduled_batch(&self, batch_id: &str) -> Result<Vec<ScheduledMessageDto>> {
        let bid = batch_id.trim();
        if bid.is_empty() {
            return Ok(Vec::new());
        }
        let sql = format!(
            "SELECT {} FROM scheduled_messages WHERE batch_id = ?1 AND status != 'sending'",
            Self::SCHEDULED_MSG_SELECT_COLS
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params![bid], |r| {
                self.decode_scheduled_message_row(r).map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(
                        0,
                        rusqlite::types::Type::Text,
                        Box::new(std::io::Error::new(
                            std::io::ErrorKind::InvalidData,
                            e.to_string(),
                        )),
                    )
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        self.conn.execute(
            "DELETE FROM scheduled_messages WHERE batch_id = ?1 AND status != 'sending'",
            params![bid],
        )?;
        Ok(rows)
    }

    pub fn is_scheduled_attachment_path_referenced(&self, attachment_path: &str) -> Result<bool> {
        let p = attachment_path.trim();
        if p.is_empty() {
            return Ok(false);
        }
        // A completed one-shot keeps its path for display, but cannot be sent again.
        // Pending, sending, failed, missed and cancelled rows can still need the file.
        let in_use: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM scheduled_messages
                           WHERE status != 'sent' AND attachment_path = ?1)",
            params![p],
            |r| r.get(0),
        )?;
        if in_use {
            return Ok(true);
        }
        // Fallback scan covers legacy v4 AEAD-encrypted (`enc:v1:`) rows and Windows path casing.
        let mut stmt = self.conn.prepare(
            "SELECT id, attachment_path FROM scheduled_messages
             WHERE status != 'sent' AND attachment_path != ''",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let raw_att: String = row.get(1)?;
            let decoded = self.cipher.decrypt_str(&sched_aad(&id), &raw_att)?;
            if same_attachment_path(decoded.trim(), p) {
                return Ok(true);
            }
        }
        Ok(false)
    }

}

fn same_attachment_path(left: &str, right: &str) -> bool {
    if left == right {
        return true;
    }
    // Keep a shared file on ambiguous matches. Windows paths can contain
    // non-ASCII letters (e.g. Đơn.pdf) as well as either directory separator.
    #[cfg(windows)]
    {
        let normalize = |path: &str| path.replace('/', "\\").to_uppercase();
        normalize(left) == normalize(right)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn expand_schedule_recipient_template(
    text: &str,
    styles: &[TextStyleSpanDto],
    recipient_name: &str,
) -> (String, Vec<TextStyleSpanDto>) {
    let replacement = recipient_name.trim();
    if text.is_empty() || !text.contains('{') {
        return (
            text.to_string(),
            sanitize_text_styles(styles, text.encode_utf16().count()),
        );
    }
    let mut out = String::with_capacity(text.len() + 32);
    let mut edits: Vec<(usize, usize, usize)> = Vec::new();
    let mut utf16_pos = 0usize;
    let mut byte_idx = 0usize;
    let bytes = text.as_bytes();
    while byte_idx < bytes.len() {
        let rest = &text[byte_idx..];
        let matched_token = if rest.starts_with('{') {
            ["{tên}", "{Tên}", "{TÊN}", "{ten}", "{Ten}", "{TEN}", "{name}", "{Name}", "{NAME}"]
                .iter()
                .find(|tok| rest.starts_with(**tok))
                .copied()
        } else {
            None
        };
        if let Some(tok) = matched_token {
            let old_len_u16 = tok.encode_utf16().count();
            let new_len_u16 = replacement.encode_utf16().count();
            edits.push((utf16_pos, old_len_u16, new_len_u16));
            out.push_str(replacement);
            byte_idx += tok.len();
            utf16_pos += old_len_u16;
        } else if let Some(ch) = rest.chars().next() {
            out.push(ch);
            byte_idx += ch.len_utf8();
            utf16_pos += ch.len_utf16();
        } else {
            break;
        }
    }
    if edits.is_empty() {
        return (
            text.to_string(),
            sanitize_text_styles(styles, text.encode_utf16().count()),
        );
    }
    let mut adjusted: Vec<TextStyleSpanDto> = Vec::with_capacity(styles.len());
    for sp in styles {
        let old_start = sp.start;
        let old_end = sp.start.saturating_add(sp.len);
        let mut new_start = old_start as isize;
        let mut new_end = old_end as isize;
        for &(pos, old_len, new_len) in &edits {
            let delta = new_len as isize - old_len as isize;
            let edit_end = pos.saturating_add(old_len);
            if pos < old_start {
                if edit_end <= old_start {
                    new_start += delta;
                } else {
                    new_start = pos as isize + (old_start - pos).min(new_len) as isize;
                }
            }
            if pos < old_end {
                if edit_end <= old_end {
                    new_end += delta;
                } else {
                    new_end = pos as isize + (old_end - pos).min(new_len) as isize;
                }
            }
        }
        let s = new_start.max(0) as usize;
        let e = new_end.max(s as isize) as usize;
        if e > s {
            adjusted.push(TextStyleSpanDto {
                start: s,
                len: e - s,
                st: sp.st.clone(),
            });
        }
    }
    let final_styles = sanitize_text_styles(&adjusted, out.encode_utf16().count());
    (out, final_styles)
}

#[cfg(test)]
mod template_tests {
    use super::*;

    #[test]
    fn expand_schedule_recipient_template_shifts_utf16_styles_with_vietnamese_and_emoji() {
        let text = "🎉 Chúc {tên} sinh nhật vui vẻ!";
        let word_start = text.find("sinh").unwrap();
        let start_u16 = text[..word_start].encode_utf16().count();
        let len_u16 = "sinh nhật".encode_utf16().count();
        let styles = vec![TextStyleSpanDto {
            start: start_u16,
            len: len_u16,
            st: "b,c_db342e".into(),
        }];
        let (expanded, shifted) =
            expand_schedule_recipient_template(text, &styles, "Nguyễn Minh Anh");
        assert_eq!(expanded, "🎉 Chúc Nguyễn Minh Anh sinh nhật vui vẻ!");
        let expected_start = expanded[..expanded.find("sinh").unwrap()]
            .encode_utf16()
            .count();
        assert_eq!(shifted.len(), 1);
        assert_eq!(shifted[0].start, expected_start);
        assert_eq!(shifted[0].len, len_u16);
        assert_eq!(shifted[0].st, "b,c_db342e");
    }
}
