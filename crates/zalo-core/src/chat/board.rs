//! Group Board (Notes, Full Reminders & RSVP) and 1-1 Reminder protocol calls
//! matching Zalo PC `26.11.12` on the `group_board` service domain.

use anyhow::Result;
use serde_json::{json, Value};

use crate::chat::parser::{clean_group_id, normalize_ts_ms, pick_str};
use crate::chat::threads::{
    build_reminder_repeat_rule, clean_uid, collect_id_list, ensure_not_expired,
    format_reminder_board_error, group_board_service_hosts, is_expired_err, obj, unwrap_data_str,
    unwrap_json_field, value_as_bool, value_as_i64,
};
use crate::chat::{
    BoardListDto, BoardTopicItemDto, GroupActionResultDto, ReminderRsvpListDto,
};
use crate::session::Session;

/// Default topic/note/reminder background color in Zalo PC `26.11.12` (`0xFF000000` signed).
pub const BOARD_DEFAULT_COLOR: i64 = -16_777_216;

/// Default reminder emoji used when none is provided.
pub const BOARD_DEFAULT_REMINDER_EMOJI: &str = "⏰";

/// Standard page size for Zalo board list endpoints.
pub const BOARD_PAGE_COUNT: u32 = 20;

const GROUP_BOARD_LIST_ENDPOINT: &str = "api/board/list";
const GROUP_BOARD_LIST_REMINDER_ENDPOINT: &str = "api/board/listReminder";
const GROUP_TOPIC_CREATE_V2_ENDPOINT: &str = "api/board/topic/createv2";
const GROUP_TOPIC_UPDATE_V2_ENDPOINT: &str = "api/board/topic/updatev2";
const GROUP_TOPIC_REMOVE_ENDPOINT: &str = "api/board/topic/remove";
const GROUP_REMINDER_DETAIL_ENDPOINT: &str = "api/board/topic/getReminder";
const GROUP_REMINDER_RSVP_UPDATE_ENDPOINT: &str = "api/board/topic/updateEventResponse";
const GROUP_REMINDER_RSVP_LIST_ENDPOINT: &str = "api/board/topic/listResponseEvent";
const ONEONE_BOARD_LIST_ENDPOINT: &str = "api/board/oneone/list";
const ONEONE_REMINDER_UPDATE_ENDPOINT: &str = "api/board/oneone/update";
const ONEONE_REMINDER_REMOVE_ENDPOINT: &str = "api/board/oneone/remove";

fn normalize_last_id_json(last_id: Option<&str>) -> Value {
    match last_id.map(str::trim).filter(|s| !s.is_empty() && *s != "0") {
        Some(raw) => json!(raw),
        None => json!(0),
    }
}

fn clean_oneone_uid(session: &Session, thread_id: &str) -> Result<String> {
    let trimmed = thread_id.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Mã hội thoại không hợp lệ");
    }
    let s2m = session.profile.send2me_id.trim();
    if !s2m.is_empty() && (trimmed == s2m || trimmed.eq_ignore_ascii_case("cloud")) {
        return Ok(s2m.to_string());
    }
    let uid = clean_uid(trimmed)
        .trim_start_matches(['u', 'U'])
        .trim()
        .to_string();
    if uid.is_empty() || uid == "0" {
        anyhow::bail!("Mã người dùng không hợp lệ");
    }
    Ok(uid)
}

fn clean_dedup_uids(raw: Option<&Value>) -> Vec<String> {
    let collected = collect_id_list(raw);
    let mut out = Vec::with_capacity(collected.len());
    for item in collected {
        let uid = clean_uid(&item);
        if !uid.is_empty() && uid != "0" && !out.iter().any(|x| x == &uid) {
            out.push(uid);
        }
    }
    out
}

fn check_board_error(resp: &Value, default_err: &str) -> Result<()> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let raw_msg = pick_str(resp, &["error_message", "message"]);
        let formatted = format_reminder_board_error(code, raw_msg.as_deref());
        if formatted.is_empty() {
            anyhow::bail!("{default_err} (mã {code})");
        }
        anyhow::bail!("{formatted}");
    }
    Ok(())
}

async fn get_board_across_hosts(
    session: &Session,
    path: &str,
    body: &Value,
) -> Result<Value> {
    let hosts = group_board_service_hosts(session);
    let params = session.encoded_params(body)?;
    let clean_path = path.trim_start_matches('/');
    let mut last_err: Option<anyhow::Error> = None;
    for host in &hosts {
        let url = format!(
            "{}/{}?{}&params={params}",
            host.trim_end_matches('/'),
            clean_path,
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() {
                    return Ok(dec);
                }
                last_err = Some(anyhow::anyhow!(
                    "Phản hồi không hợp lệ từ máy chủ cho {clean_path}"
                ));
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err
        .unwrap_or_else(|| anyhow::anyhow!("Không có máy chủ khả dụng cho {clean_path}")))
}

async fn post_board_across_hosts(
    session: &Session,
    path: &str,
    body: &Value,
) -> Result<Value> {
    let hosts = group_board_service_hosts(session);
    let params = session.encoded_params(body)?;
    let clean_path = path.trim_start_matches('/');
    let mut last_err: Option<anyhow::Error> = None;
    for host in &hosts {
        let url = format!(
            "{}/{}?{}",
            host.trim_end_matches('/'),
            clean_path,
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() {
                    return Ok(dec);
                }
                last_err = Some(anyhow::anyhow!(
                    "Phản hồi không hợp lệ từ máy chủ cho {clean_path}"
                ));
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err
        .unwrap_or_else(|| anyhow::anyhow!("Không có máy chủ khả dụng cho {clean_path}")))
}

/// Build encrypted params for `GET {group_board}/api/board/list` (`12140`).
pub fn build_group_board_list_body(
    clean_gid: &str,
    board_type: i32,
    page: u32,
    last_id: Option<&str>,
    last_type: i32,
    imei: &str,
) -> Value {
    obj(&[
        ("group_id", json!(clean_gid)),
        ("board_type", json!(board_type)),
        ("page", json!(page.max(1))),
        ("count", json!(BOARD_PAGE_COUNT)),
        ("last_id", normalize_last_id_json(last_id)),
        ("last_type", json!(last_type)),
        ("imei", json!(imei)),
    ])
}

/// Build encrypted params for `GET {group_board}/api/board/listReminder` (`12425`).
/// Note: Zalo PC wraps inner fields inside `objectData` JSON string + top-level `imei`.
pub fn build_group_reminder_list_body(
    clean_gid: &str,
    page: u32,
    last_id: Option<&str>,
    imei: &str,
) -> Value {
    let inner = json!({
        "group_id": clean_gid,
        "board_type": 1,
        "page": page.max(1),
        "count": BOARD_PAGE_COUNT,
        "last_id": normalize_last_id_json(last_id),
        "last_type": 0,
    })
    .to_string();
    obj(&[("objectData", json!(inner)), ("imei", json!(imei))])
}

/// Build encrypted params for `GET {group_board}/api/board/oneone/list` (`12432`).
/// Note: Uses `group_board` domain (NOT `friend_board`) and wraps inner fields in `objectData`.
pub fn build_oneone_board_list_body(
    peer_uid: &str,
    page: u32,
    last_id: Option<&str>,
) -> Value {
    let inner = json!({
        "uid": peer_uid,
        "board_type": 1,
        "page": page.max(1),
        "count": BOARD_PAGE_COUNT,
        "last_id": normalize_last_id_json(last_id),
        "last_type": 0,
    })
    .to_string();
    obj(&[("objectData", json!(inner))])
}

/// Build encrypted params for creating a group note via `POST {group_board}/api/board/topic/createv2` (`12007`).
/// Both notes (`startTime: -1`, `emoji: ""`) and reminders (`startTime > 0`) use `type: 0` (`TEXT_TOPIC`).
pub fn build_create_group_note_body(
    clean_gid: &str,
    clean_title: &str,
    pin: bool,
    imei: &str,
) -> Value {
    let inner_params = json!({ "title": clean_title }).to_string();
    obj(&[
        ("grid", json!(clean_gid)),
        ("type", json!(0)),
        ("color", json!(BOARD_DEFAULT_COLOR)),
        ("emoji", json!("")),
        ("startTime", json!(-1)),
        ("duration", json!(-1)),
        ("params", json!(inner_params)),
        ("pinAct", json!(if pin { 1 } else { 0 })),
        ("repeat", json!(0)),
        ("src", json!(1)),
        ("imei", json!(imei)),
    ])
}

/// Build encrypted params for updating a group note via `POST {group_board}/api/board/topic/updatev2` (`12008`).
pub fn build_update_group_note_body(
    clean_gid: &str,
    topic_id: &str,
    clean_title: &str,
    pin: bool,
    imei: &str,
) -> Value {
    let inner_params = json!({ "title": clean_title }).to_string();
    obj(&[
        ("grid", json!(clean_gid)),
        ("topicId", json!(topic_id)),
        ("type", json!(0)),
        ("color", json!(BOARD_DEFAULT_COLOR)),
        ("emoji", json!("")),
        ("startTime", json!(-1)),
        ("duration", json!(-1)),
        ("params", json!(inner_params)),
        ("pinAct", json!(if pin { 1 } else { 2 })),
        ("repeat", json!(0)),
        ("imei", json!(imei)),
    ])
}

/// Build encrypted params for updating a group reminder via `POST {group_board}/api/board/topic/updatev2` (`12008`).
#[allow(clippy::too_many_arguments)]
pub fn build_update_group_reminder_body(
    clean_gid: &str,
    topic_id: &str,
    clean_title: &str,
    start_time_ms: i64,
    repeat: i32,
    emoji: Option<&str>,
    pin: bool,
    imei: &str,
) -> Value {
    let normalized_start = normalize_ts_ms(start_time_ms);
    let clamped_repeat = repeat.clamp(0, 4);
    let clean_emoji = emoji
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(BOARD_DEFAULT_REMINDER_EMOJI);
    let inner_params = json!({ "title": clean_title }).to_string();
    obj(&[
        ("grid", json!(clean_gid)),
        ("topicId", json!(topic_id)),
        ("type", json!(0)),
        ("color", json!(BOARD_DEFAULT_COLOR)),
        ("emoji", json!(clean_emoji)),
        ("startTime", json!(normalized_start)),
        ("duration", json!(-1)),
        ("params", json!(inner_params)),
        ("pinAct", json!(if pin { 1 } else { 2 })),
        ("repeat", json!(clamped_repeat)),
        ("repeatRule", json!(build_reminder_repeat_rule(clamped_repeat))),
        ("imei", json!(imei)),
    ])
}

/// Build encrypted params for updating a 1-1 reminder via `POST {group_board}/api/board/oneone/update` (`12430`).
/// Wrapped inside `objectData` with `params` as a JSON object `{ "title": ... }`.
#[allow(clippy::too_many_arguments)]
pub fn build_update_oneone_reminder_body(
    creator_uid: &str,
    to_uid: &str,
    reminder_id: &str,
    clean_title: &str,
    start_time_ms: i64,
    repeat: i32,
    emoji: Option<&str>,
) -> Value {
    let normalized_start = normalize_ts_ms(start_time_ms);
    let clamped_repeat = repeat.clamp(0, 4);
    let clean_emoji = emoji
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(BOARD_DEFAULT_REMINDER_EMOJI);
    let inner = json!({
        "creatorUid": creator_uid,
        "toUid": to_uid,
        "type": 0,
        "color": BOARD_DEFAULT_COLOR,
        "emoji": clean_emoji,
        "startTime": normalized_start,
        "duration": -1,
        "params": { "title": clean_title },
        "needPin": false,
        "reminderId": reminder_id,
        "repeat": clamped_repeat,
        "repeatRule": build_reminder_repeat_rule(clamped_repeat),
    })
    .to_string();
    obj(&[("objectData", json!(inner))])
}

/// Build encrypted params for removing a group topic via `POST {group_board}/api/board/topic/remove` (`12143`).
pub fn build_remove_group_topic_body(clean_gid: &str, topic_id: &str, imei: &str) -> Value {
    obj(&[
        ("grid", json!(clean_gid)),
        ("topicId", json!(topic_id)),
        ("imei", json!(imei)),
    ])
}

/// Build encrypted params for removing a 1-1 reminder via `POST {group_board}/api/board/oneone/remove` (`12431`).
/// CRITICAL: Flat payload `{ uid, reminderId }` — NOT wrapped in `objectData`!
pub fn build_remove_oneone_reminder_body(peer_uid: &str, reminder_id: &str) -> Value {
    obj(&[("uid", json!(peer_uid)), ("reminderId", json!(reminder_id))])
}

/// Build encrypted params for `GET {group_board}/api/board/topic/getReminder` (`12088`).
pub fn build_get_reminder_detail_body(event_id: &str, imei: &str) -> Value {
    obj(&[("eventId", json!(event_id)), ("imei", json!(imei))])
}

/// Build encrypted params for `POST {group_board}/api/board/topic/updateEventResponse` (`12087`).
pub fn build_update_event_response_body(
    clean_gid: &str,
    event_id: &str,
    accept: bool,
    imei: &str,
) -> Value {
    obj(&[
        ("grid", json!(clean_gid)),
        ("type", json!(if accept { 1 } else { 2 })),
        ("eventId", json!(event_id)),
        ("imei", json!(imei)),
    ])
}

/// Build encrypted params for `GET {group_board}/api/board/topic/listResponseEvent` (`12086`).
pub fn build_list_response_event_body(event_id: &str) -> Value {
    obj(&[("eventId", json!(event_id))])
}

fn normalize_board_ts(raw: i64) -> i64 {
    if raw > 0 {
        normalize_ts_ms(raw)
    } else {
        raw
    }
}

fn extract_rsvp_from_node(node: &Value) -> (Vec<String>, Vec<String>, i32, bool) {
    let resp_mem = node
        .get("responseMem")
        .or_else(|| node.get("response_mem"))
        .and_then(unwrap_json_field);
    let list_resp_mem = node
        .get("listRespMem")
        .or_else(|| node.get("list_resp_mem"))
        .and_then(unwrap_json_field);

    let accept_from_list = list_resp_mem.as_ref().and_then(|m| {
        let arr = m
            .get("acceptMember")
            .or_else(|| m.get("accept_member"))
            .or_else(|| m.get("acceptMembers"))
            .or_else(|| m.get("accept_members"))?;
        arr.is_array().then(|| clean_dedup_uids(Some(arr)))
    });
    let reject_from_list = list_resp_mem.as_ref().and_then(|m| {
        let arr = m
            .get("rejectMember")
            .or_else(|| m.get("reject_member"))
            .or_else(|| m.get("rejectMembers"))
            .or_else(|| m.get("reject_members"))?;
        arr.is_array().then(|| clean_dedup_uids(Some(arr)))
    });

    let accept_from_resp = resp_mem.as_ref().and_then(|m| {
        let v = m
            .get("acceptMember")
            .or_else(|| m.get("accept_member"))
            .or_else(|| m.get("acceptMembers"))
            .or_else(|| m.get("accept_members"))?;
        v.is_array().then(|| clean_dedup_uids(Some(v)))
    });
    let reject_from_resp = resp_mem.as_ref().and_then(|m| {
        let v = m
            .get("rejectMember")
            .or_else(|| m.get("reject_member"))
            .or_else(|| m.get("rejectMembers"))
            .or_else(|| m.get("reject_members"))?;
        v.is_array().then(|| clean_dedup_uids(Some(v)))
    });

    let accept_top = node
        .get("acceptMember")
        .or_else(|| node.get("accept_member"))
        .or_else(|| node.get("acceptMembers"))
        .or_else(|| node.get("accept_members"))
        .filter(|v| v.is_array())
        .map(|v| clean_dedup_uids(Some(v)));
    let reject_top = node
        .get("rejectMember")
        .or_else(|| node.get("reject_member"))
        .or_else(|| node.get("rejectMembers"))
        .or_else(|| node.get("reject_members"))
        .filter(|v| v.is_array())
        .map(|v| clean_dedup_uids(Some(v)));

    let accept_members = accept_from_list
        .or(accept_from_resp)
        .or(accept_top)
        .unwrap_or_default();
    let reject_members = reject_from_list
        .or(reject_from_resp)
        .or(reject_top)
        .unwrap_or_default();

    let my_response = resp_mem
        .as_ref()
        .and_then(|m| {
            m.get("myResp")
                .or_else(|| m.get("my_resp"))
                .or_else(|| m.get("myResponse"))
                .or_else(|| m.get("my_response"))
                .and_then(value_as_i64)
        })
        .or_else(|| {
            node.get("myResp")
                .or_else(|| node.get("my_resp"))
                .or_else(|| node.get("myResponse"))
                .or_else(|| node.get("my_response"))
                .and_then(value_as_i64)
        })
        .unwrap_or(0) as i32;

    let has_nonzero_count_only = accept_members.is_empty()
        && reject_members.is_empty()
        && resp_mem.as_ref().is_some_and(|m| {
            let ac = m
                .get("acceptMember")
                .or_else(|| m.get("accept_member"))
                .and_then(value_as_i64)
                .unwrap_or(0);
            let rc = m
                .get("rejectMember")
                .or_else(|| m.get("reject_member"))
                .and_then(value_as_i64)
                .unwrap_or(0);
            ac > 0 || rc > 0
        });

    (accept_members, reject_members, my_response, has_nonzero_count_only)
}

/// Parse a single Zalo board/reminder entry into [`BoardTopicItemDto`].
pub fn parse_board_topic_item(
    raw: &Value,
    default_group_id: &str,
    board_type_hint: Option<i32>,
    is_one_on_one: bool,
) -> Option<BoardTopicItemDto> {
    let entry_board_type = raw
        .get("boardType")
        .or_else(|| raw.get("board_type"))
        .and_then(value_as_i64)
        .map(|v| v as i32);
    let inner_owned = raw
        .get("data")
        .or_else(|| raw.get("groupTopic"))
        .or_else(|| raw.get("topic"))
        .and_then(unwrap_json_field);
    let node = inner_owned
        .as_ref()
        .filter(|v| v.is_object())
        .unwrap_or(raw);
    if !node.is_object() {
        return None;
    }

    let id = pick_str(
        node,
        &[
            "topicId",
            "reminderId",
            "eventId",
            "poll_id",
            "pollId",
            "id",
        ],
    )
    .or_else(|| pick_str(raw, &["topicId", "reminderId", "eventId", "id"]))?;
    if id.is_empty() || id == "0" {
        return None;
    }

    let group_id = if is_one_on_one {
        pick_str(node, &["toUid", "to_uid", "uid"])
            .map(|s| clean_uid(&s))
            .filter(|s| !s.is_empty() && s != "0")
            .unwrap_or_else(|| default_group_id.to_string())
    } else {
        pick_str(node, &["groupId", "group_id", "grid"])
            .map(|s| clean_group_id(&s).trim().to_string())
            .filter(|s| !s.is_empty() && s != "0")
            .unwrap_or_else(|| default_group_id.to_string())
    };

    let params_owned = node.get("params").and_then(unwrap_json_field);
    let params_obj = params_owned.as_ref().filter(|v| v.is_object());

    let title = params_obj
        .and_then(|p| pick_str(p, &["title", "linkCaption", "msg", "question"]))
        .or_else(|| pick_str(node, &["question", "title", "msg", "content"]))
        .unwrap_or_default();

    let extra = params_obj
        .and_then(|p| p.get("extra"))
        .or_else(|| node.get("extra"))
        .map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        })
        .unwrap_or_default();

    let topic_type = node
        .get("type")
        .or_else(|| node.get("topicType"))
        .or_else(|| node.get("topic_type"))
        .and_then(value_as_i64)
        .unwrap_or(0) as i32;

    let start_time = node
        .get("startTime")
        .or_else(|| node.get("start_time"))
        .or_else(|| node.get("remindTime"))
        .and_then(value_as_i64)
        .map(normalize_board_ts)
        .unwrap_or(-1);

    let duration = node
        .get("duration")
        .and_then(value_as_i64)
        .unwrap_or(-1);

    let repeat = node
        .get("repeat")
        .or_else(|| node.get("repeatMode"))
        .and_then(value_as_i64)
        .unwrap_or(0) as i32;

    let repeat_rule = pick_str(node, &["repeatRule", "repeat_rule"]).unwrap_or_default();
    let emoji = pick_str(node, &["emoji"]).unwrap_or_default();
    let color = node
        .get("color")
        .and_then(value_as_i64)
        .unwrap_or(BOARD_DEFAULT_COLOR);

    let effective_board_type = entry_board_type.or(board_type_hint);
    let is_poll = effective_board_type == Some(3)
        || node.get("poll_id").is_some()
        || node.get("pollId").is_some()
        || node.get("question").is_some();
    let is_pin = effective_board_type == Some(2) || topic_type == 2;

    let kind = if is_one_on_one {
        "reminder".to_string()
    } else if is_poll {
        "poll".to_string()
    } else if is_pin {
        "pin".to_string()
    } else if start_time > 0 {
        "reminder".to_string()
    } else {
        "note".to_string()
    };

    let is_pinned = node
        .get("isPin")
        .or_else(|| node.get("is_pin"))
        .or_else(|| node.get("isPinned"))
        .or_else(|| node.get("is_pinned"))
        .or_else(|| node.get("needPin"))
        .and_then(value_as_bool)
        .or_else(|| {
            node.get("pinAct")
                .and_then(value_as_i64)
                .map(|v| v == 1)
        })
        .unwrap_or(is_pin);

    let creator_id = pick_str(
        node,
        &["creatorId", "creatorUid", "creator_id", "creator"],
    )
    .map(|s| clean_uid(&s))
    .unwrap_or_default();

    let editor_id = pick_str(
        node,
        &["editorId", "editorUid", "editor_id", "editor"],
    )
    .map(|s| clean_uid(&s))
    .unwrap_or_default();

    let create_time = node
        .get("createTime")
        .or_else(|| node.get("create_time"))
        .or_else(|| node.get("created_time"))
        .and_then(value_as_i64)
        .map(normalize_board_ts)
        .unwrap_or(0);

    let edit_time = node
        .get("editTime")
        .or_else(|| node.get("edit_time"))
        .and_then(value_as_i64)
        .map(normalize_board_ts)
        .unwrap_or(0);

    let (accept_members, reject_members, my_response, _) = extract_rsvp_from_node(node);

    Some(BoardTopicItemDto {
        id,
        group_id,
        kind,
        topic_type,
        title,
        extra,
        emoji,
        color,
        start_time,
        duration,
        repeat,
        repeat_rule,
        is_pinned,
        creator_id,
        editor_id,
        create_time,
        edit_time,
        accept_members,
        reject_members,
        my_response,
        is_one_on_one,
    })
}

fn parse_board_items_collection(
    resp: &Value,
    default_group_id: &str,
    board_type_hint: Option<i32>,
    is_one_on_one: bool,
    default_err: &str,
) -> Result<BoardListDto> {
    check_board_error(resp, default_err)?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);

    let (arr_opt, container_obj) = if let Some(arr) = data.as_array() {
        (Some(arr.clone()), None)
    } else if data.is_object() {
        let arr = data
            .get("items")
            .or_else(|| data.get("list"))
            .or_else(|| data.get("reminders"))
            .or_else(|| data.get("topics"))
            .or_else(|| data.get("data"))
            .and_then(unwrap_json_field)
            .and_then(|v| v.as_array().cloned());
        (arr, Some(data))
    } else {
        (None, None)
    };

    let mut items: Vec<BoardTopicItemDto> = Vec::new();
    let mut last_board_type: i32 = board_type_hint.unwrap_or(0);
    if let Some(arr) = arr_opt {
        for raw_entry in &arr {
            if let Some(bt) = raw_entry
                .get("boardType")
                .or_else(|| raw_entry.get("board_type"))
                .and_then(value_as_i64)
            {
                last_board_type = bt as i32;
            }
            if let Some(parsed) =
                parse_board_topic_item(raw_entry, default_group_id, board_type_hint, is_one_on_one)
            {
                if !items.iter().any(|existing| existing.id == parsed.id) {
                    items.push(parsed);
                }
            }
        }
    }

    let explicit_has_more = container_obj.and_then(|obj| {
        obj.get("hasMore")
            .or_else(|| obj.get("has_more"))
            .and_then(value_as_bool)
    });
    let has_more = explicit_has_more.unwrap_or(items.len() >= BOARD_PAGE_COUNT as usize);
    let last_id = container_obj
        .and_then(|obj| pick_str(obj, &["lastId", "last_id"]))
        .filter(|s| !s.is_empty() && s != "0")
        .or_else(|| items.last().map(|it| it.id.clone()))
        .unwrap_or_default();
    let last_type = container_obj
        .and_then(|obj| {
            obj.get("lastType")
                .or_else(|| obj.get("last_type"))
                .and_then(value_as_i64)
                .map(|v| v as i32)
        })
        .unwrap_or(last_board_type);

    Ok(BoardListDto {
        items,
        has_more,
        last_id,
        last_type,
    })
}

/// Parse response from `GET {group_board}/api/board/list` (`12140`).
pub fn parse_group_board_list_response(
    resp: &Value,
    clean_gid: &str,
    requested_board_type: i32,
) -> Result<BoardListDto> {
    let hint = (requested_board_type > 0).then_some(requested_board_type);
    parse_board_items_collection(
        resp,
        clean_gid,
        hint,
        false,
        "Không thể tải bảng tin nhóm",
    )
}

/// Parse response from `GET {group_board}/api/board/listReminder` (`12425`).
pub fn parse_group_reminder_list_response(resp: &Value, clean_gid: &str) -> Result<BoardListDto> {
    parse_board_items_collection(
        resp,
        clean_gid,
        Some(1),
        false,
        "Không thể tải danh sách nhắc hẹn nhóm",
    )
}

/// Parse response from `GET {group_board}/api/board/oneone/list` (`12432`).
/// Zalo returns `{ "error_code": -1, "error_message": "" }` for 1-1 chats that
/// do not yet have any reminders — treat that sentinel as an empty list while
/// still propagating session-expiry (`600`, etc.) and real non-zero errors.
pub fn parse_oneone_board_list_response(resp: &Value, peer_uid: &str) -> Result<BoardListDto> {
    ensure_not_expired(resp)?;
    if resp.get("error_code").and_then(value_as_i64) == Some(-1)
        && pick_str(resp, &["error_message", "message"]).is_none()
    {
        return Ok(BoardListDto::default());
    }
    parse_board_items_collection(
        resp,
        peer_uid,
        Some(1),
        true,
        "Không thể tải danh sách nhắc hẹn 1-1",
    )
}

/// Merge two [`BoardListDto`] results, deduplicating by `id` while preserving richer fields.
pub fn merge_board_lists(mut primary: BoardListDto, extra: BoardListDto) -> BoardListDto {
    for item in extra.items {
        if let Some(existing) = primary.items.iter_mut().find(|x| x.id == item.id) {
            if existing.accept_members.is_empty() && !item.accept_members.is_empty() {
                existing.accept_members = item.accept_members;
            }
            if existing.reject_members.is_empty() && !item.reject_members.is_empty() {
                existing.reject_members = item.reject_members;
            }
            if existing.my_response == 0 && item.my_response != 0 {
                existing.my_response = item.my_response;
            }
            if existing.repeat_rule.is_empty() && !item.repeat_rule.is_empty() {
                existing.repeat_rule = item.repeat_rule;
            }
        } else {
            primary.items.push(item);
        }
    }
    primary.has_more = primary.has_more || extra.has_more;
    if primary.last_id.is_empty() {
        primary.last_id = extra.last_id;
    }
    primary
}

/// Parse create/update response from `topic/createv2`, `topic/updatev2`, `oneone/update`, or `getReminder`.
pub fn parse_board_topic_mutation_response(
    resp: &Value,
    fallback: BoardTopicItemDto,
    default_err: &str,
) -> Result<BoardTopicItemDto> {
    check_board_error(resp, default_err)?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    if let Some(mut parsed) = parse_board_topic_item(
        data,
        &fallback.group_id,
        Some(1),
        fallback.is_one_on_one,
    ) {
        if parsed.title.is_empty() {
            parsed.title = fallback.title;
        }
        if parsed.group_id.is_empty() {
            parsed.group_id = fallback.group_id;
        }
        if parsed.emoji.is_empty() && !fallback.emoji.is_empty() {
            parsed.emoji = fallback.emoji;
        }
        if parsed.start_time <= 0 && fallback.start_time > 0 {
            parsed.start_time = fallback.start_time;
            parsed.kind = "reminder".to_string();
        }
        if parsed.creator_id.is_empty() {
            parsed.creator_id = fallback.creator_id;
        }
        if parsed.repeat == 0 && fallback.repeat != 0 {
            parsed.repeat = fallback.repeat;
        }
        if parsed.repeat_rule.is_empty() && !fallback.repeat_rule.is_empty() {
            parsed.repeat_rule = fallback.repeat_rule;
        }
        return Ok(parsed);
    }
    Ok(fallback)
}

/// Parse response from `GET {group_board}/api/board/topic/getReminder` (`12088`).
/// Returns `(item, needs_rsvp_list_fetch)` where `needs_rsvp_list_fetch` is `true` when
/// `responseMem` reported numeric RSVP counts without member UID arrays.
pub fn parse_get_reminder_detail_response(
    resp: &Value,
    event_id: &str,
) -> Result<(BoardTopicItemDto, bool)> {
    check_board_error(resp, "Không thể tải chi tiết nhắc hẹn")?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let (_, _, _, needs_rsvp_fetch) = extract_rsvp_from_node(data);
    let mut item = parse_board_topic_item(data, "", Some(1), false).unwrap_or(BoardTopicItemDto {
        id: event_id.to_string(),
        kind: "reminder".to_string(),
        ..Default::default()
    });
    if item.id.is_empty() {
        item.id = event_id.to_string();
    }
    item.kind = "reminder".to_string();
    Ok((item, needs_rsvp_fetch))
}

/// Parse response from `GET {group_board}/api/board/topic/listResponseEvent` (`12086`).
pub fn parse_reminder_rsvp_list_response(
    resp: &Value,
    event_id: &str,
) -> Result<ReminderRsvpListDto> {
    check_board_error(resp, "Không thể tải danh sách phản hồi nhắc hẹn")?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let accept_members = clean_dedup_uids(
        data.get("acceptMember")
            .or_else(|| data.get("accept_member"))
            .or_else(|| data.get("acceptMembers"))
            .or_else(|| data.get("accept_members")),
    );
    let reject_members = clean_dedup_uids(
        data.get("rejectMember")
            .or_else(|| data.get("reject_member"))
            .or_else(|| data.get("rejectMembers"))
            .or_else(|| data.get("reject_members")),
    );
    Ok(ReminderRsvpListDto {
        event_id: event_id.to_string(),
        accept_members,
        reject_members,
    })
}

/// Fetch group board items (`GET {group_board}/api/board/list`, `12140`).
pub async fn list_group_board(
    session: &Session,
    group_id: &str,
    board_type: i32,
    page: u32,
    last_id: Option<&str>,
    last_type: i32,
) -> Result<BoardListDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let body = build_group_board_list_body(
        clean_gid,
        board_type,
        page,
        last_id,
        last_type,
        &session.imei,
    );
    let resp = get_board_across_hosts(session, GROUP_BOARD_LIST_ENDPOINT, &body).await?;
    parse_group_board_list_response(&resp, clean_gid, board_type)
}

/// Fetch group reminders via dedicated Zalo PC endpoint (`GET {group_board}/api/board/listReminder`, `12425`).
pub async fn list_group_reminders(
    session: &Session,
    group_id: &str,
    page: u32,
    last_id: Option<&str>,
) -> Result<BoardListDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let body = build_group_reminder_list_body(clean_gid, page, last_id, &session.imei);
    let resp = get_board_across_hosts(session, GROUP_BOARD_LIST_REMINDER_ENDPOINT, &body).await?;
    parse_group_reminder_list_response(&resp, clean_gid)
}

/// Fetch 1-1 reminders (`GET {group_board}/api/board/oneone/list`, `12432`).
pub async fn list_oneone_reminders(
    session: &Session,
    thread_id: &str,
    page: u32,
    last_id: Option<&str>,
) -> Result<BoardListDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let peer_uid = clean_oneone_uid(session, thread_id)?;
    let body = build_oneone_board_list_body(&peer_uid, page, last_id);
    let resp = get_board_across_hosts(session, ONEONE_BOARD_LIST_ENDPOINT, &body).await?;
    parse_oneone_board_list_response(&resp, &peer_uid)
}

/// Unified board list entry point for both Group chats and 1-1 chats.
/// For Group `board_type == 0 | 1` on page 1, merges `/api/board/list` with `/api/board/listReminder`
/// so both group notes and reminders (including `NEW_REMINDER_API` items) are returned seamlessly.
pub async fn list_board(
    session: &Session,
    thread_id: &str,
    is_group: bool,
    board_type: i32,
    page: u32,
    last_id: Option<&str>,
    last_type: i32,
) -> Result<BoardListDto> {
    if !is_group {
        return list_oneone_reminders(session, thread_id, page, last_id).await;
    }
    let effective_page = page.max(1);
    if effective_page == 1 && matches!(board_type, 0 | 1) {
        let (board_res, rem_res) = tokio::join!(
            list_group_board(session, thread_id, board_type, 1, last_id, last_type),
            list_group_reminders(session, thread_id, 1, None),
        );
        match (board_res, rem_res) {
            (Ok(board), Ok(reminders)) => Ok(merge_board_lists(board, reminders)),
            (Ok(board), Err(_)) => Ok(board),
            (Err(_), Ok(reminders)) if !reminders.items.is_empty() => Ok(reminders),
            (Err(e), _) => Err(e),
        }
    } else {
        list_group_board(session, thread_id, board_type, effective_page, last_id, last_type).await
    }
}

/// Create a group note (`POST {group_board}/api/board/topic/createv2`, `12007`, `type: 0, startTime: -1`).
pub async fn create_group_note(
    session: &Session,
    group_id: &str,
    title: &str,
    pin: bool,
) -> Result<BoardTopicItemDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_title = title.trim();
    if clean_title.is_empty() {
        anyhow::bail!("Nội dung ghi chú không được để trống");
    }
    let body = build_create_group_note_body(clean_gid, clean_title, pin, &session.imei);
    let resp = post_board_across_hosts(session, GROUP_TOPIC_CREATE_V2_ENDPOINT, &body).await?;
    let now_ms = crate::session::server_now_ms();
    let fallback = BoardTopicItemDto {
        id: String::new(),
        group_id: clean_gid.to_string(),
        kind: "note".to_string(),
        topic_type: 0,
        title: clean_title.to_string(),
        color: BOARD_DEFAULT_COLOR,
        start_time: -1,
        duration: -1,
        is_pinned: pin,
        creator_id: clean_uid(&session.profile.uid),
        editor_id: clean_uid(&session.profile.uid),
        create_time: now_ms,
        edit_time: now_ms,
        ..Default::default()
    };
    parse_board_topic_mutation_response(&resp, fallback, "Không thể tạo ghi chú nhóm")
}

/// Update a group note (`POST {group_board}/api/board/topic/updatev2`, `12008`, `type: 0, startTime: -1`).
pub async fn update_group_note(
    session: &Session,
    group_id: &str,
    topic_id: &str,
    title: &str,
    pin: bool,
) -> Result<BoardTopicItemDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_topic_id = topic_id.trim();
    if clean_topic_id.is_empty() {
        anyhow::bail!("Mã ghi chú không hợp lệ");
    }
    let clean_title = title.trim();
    if clean_title.is_empty() {
        anyhow::bail!("Nội dung ghi chú không được để trống");
    }
    let body =
        build_update_group_note_body(clean_gid, clean_topic_id, clean_title, pin, &session.imei);
    let resp = post_board_across_hosts(session, GROUP_TOPIC_UPDATE_V2_ENDPOINT, &body).await?;
    let now_ms = crate::session::server_now_ms();
    let fallback = BoardTopicItemDto {
        id: clean_topic_id.to_string(),
        group_id: clean_gid.to_string(),
        kind: "note".to_string(),
        topic_type: 0,
        title: clean_title.to_string(),
        color: BOARD_DEFAULT_COLOR,
        start_time: -1,
        duration: -1,
        is_pinned: pin,
        editor_id: clean_uid(&session.profile.uid),
        edit_time: now_ms,
        ..Default::default()
    };
    parse_board_topic_mutation_response(&resp, fallback, "Không thể cập nhật ghi chú nhóm")
}

/// Remove a group topic (note/reminder) via `POST /api/board/topic/remove` (`12143`)
/// or a 1-1 reminder via `POST /api/board/oneone/remove` (`12431`).
pub async fn remove_board_topic(
    session: &Session,
    thread_id: &str,
    is_group: bool,
    topic_id: &str,
) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_topic_id = topic_id.trim();
    if clean_topic_id.is_empty() {
        anyhow::bail!("Mã mục bảng tin không hợp lệ");
    }
    if is_group {
        let clean_gid = clean_group_id(thread_id).trim();
        if clean_gid.is_empty() || clean_gid == "0" {
            anyhow::bail!("Mã nhóm không hợp lệ");
        }
        let body = build_remove_group_topic_body(clean_gid, clean_topic_id, &session.imei);
        let resp = post_board_across_hosts(session, GROUP_TOPIC_REMOVE_ENDPOINT, &body).await?;
        check_board_error(&resp, "Không thể xóa mục trên bảng tin nhóm")?;
        Ok(GroupActionResultDto {
            ok: true,
            group_id: clean_gid.to_string(),
            message: pick_str(&resp, &["error_message", "message"]).unwrap_or_default(),
        })
    } else {
        let peer_uid = clean_oneone_uid(session, thread_id)?;
        let body = build_remove_oneone_reminder_body(&peer_uid, clean_topic_id);
        let resp = post_board_across_hosts(session, ONEONE_REMINDER_REMOVE_ENDPOINT, &body).await?;
        check_board_error(&resp, "Không thể xóa nhắc hẹn 1-1")?;
        Ok(GroupActionResultDto {
            ok: true,
            group_id: peer_uid,
            message: pick_str(&resp, &["error_message", "message"]).unwrap_or_default(),
        })
    }
}

/// Update an existing Group reminder (`POST /api/board/topic/updatev2`, `12008`)
/// or 1-1 reminder (`POST /api/board/oneone/update`, `12430`).
#[allow(clippy::too_many_arguments)]
pub async fn update_reminder(
    session: &Session,
    thread_id: &str,
    is_group: bool,
    topic_id: &str,
    title: &str,
    start_time_ms: i64,
    repeat: i32,
    emoji: Option<&str>,
    pin: bool,
) -> Result<BoardTopicItemDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_topic_id = topic_id.trim();
    if clean_topic_id.is_empty() {
        anyhow::bail!("Mã nhắc hẹn không hợp lệ");
    }
    let clean_title = title.trim();
    if clean_title.is_empty() {
        anyhow::bail!("Nội dung nhắc hẹn không được để trống");
    }
    let normalized_start = normalize_ts_ms(start_time_ms);
    if normalized_start <= 0 {
        anyhow::bail!("Thời gian nhắc hẹn không hợp lệ");
    }
    let clamped_repeat = repeat.clamp(0, 4);
    let clean_emoji = emoji
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(BOARD_DEFAULT_REMINDER_EMOJI);
    let repeat_rule = build_reminder_repeat_rule(clamped_repeat).to_string();
    let now_ms = crate::session::server_now_ms();

    if is_group {
        let clean_gid = clean_group_id(thread_id).trim();
        if clean_gid.is_empty() || clean_gid == "0" {
            anyhow::bail!("Mã nhóm không hợp lệ");
        }
        let body = build_update_group_reminder_body(
            clean_gid,
            clean_topic_id,
            clean_title,
            normalized_start,
            clamped_repeat,
            Some(clean_emoji),
            pin,
            &session.imei,
        );
        let resp = post_board_across_hosts(session, GROUP_TOPIC_UPDATE_V2_ENDPOINT, &body).await?;
        let fallback = BoardTopicItemDto {
            id: clean_topic_id.to_string(),
            group_id: clean_gid.to_string(),
            kind: "reminder".to_string(),
            topic_type: 0,
            title: clean_title.to_string(),
            emoji: clean_emoji.to_string(),
            color: BOARD_DEFAULT_COLOR,
            start_time: normalized_start,
            duration: -1,
            repeat: clamped_repeat,
            repeat_rule,
            is_pinned: pin,
            editor_id: clean_uid(&session.profile.uid),
            edit_time: now_ms,
            is_one_on_one: false,
            ..Default::default()
        };
        parse_board_topic_mutation_response(&resp, fallback, "Không thể cập nhật nhắc hẹn nhóm")
    } else {
        let peer_uid = clean_oneone_uid(session, thread_id)?;
        let creator_uid = clean_uid(&session.profile.uid)
            .trim_start_matches(['u', 'U'])
            .trim()
            .to_string();
        if creator_uid.is_empty() {
            anyhow::bail!("Không xác định được tài khoản cập nhật nhắc hẹn");
        }
        let body = build_update_oneone_reminder_body(
            &creator_uid,
            &peer_uid,
            clean_topic_id,
            clean_title,
            normalized_start,
            clamped_repeat,
            Some(clean_emoji),
        );
        let resp = post_board_across_hosts(session, ONEONE_REMINDER_UPDATE_ENDPOINT, &body).await?;
        let fallback = BoardTopicItemDto {
            id: clean_topic_id.to_string(),
            group_id: peer_uid,
            kind: "reminder".to_string(),
            topic_type: 0,
            title: clean_title.to_string(),
            emoji: clean_emoji.to_string(),
            color: BOARD_DEFAULT_COLOR,
            start_time: normalized_start,
            duration: -1,
            repeat: clamped_repeat,
            repeat_rule,
            is_pinned: false,
            creator_id: creator_uid.clone(),
            editor_id: creator_uid,
            edit_time: now_ms,
            is_one_on_one: true,
            ..Default::default()
        };
        parse_board_topic_mutation_response(&resp, fallback, "Không thể cập nhật nhắc hẹn 1-1")
    }
}

/// Fetch reminder details (`GET {group_board}/api/board/topic/getReminder`, `12088`).
/// Populates `accept_members` / `reject_members` via `listResponseEvent` when server returns numeric counts only.
pub async fn get_reminder_detail(session: &Session, event_id: &str) -> Result<BoardTopicItemDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_event_id = event_id.trim();
    if clean_event_id.is_empty() {
        anyhow::bail!("Mã nhắc hẹn không hợp lệ");
    }
    let body = build_get_reminder_detail_body(clean_event_id, &session.imei);
    let resp = get_board_across_hosts(session, GROUP_REMINDER_DETAIL_ENDPOINT, &body).await?;
    let (mut item, needs_rsvp_fetch) = parse_get_reminder_detail_response(&resp, clean_event_id)?;
    if needs_rsvp_fetch {
        if let Ok(rsvp) = list_reminder_rsvp(session, clean_event_id).await {
            item.accept_members = rsvp.accept_members;
            item.reject_members = rsvp.reject_members;
        }
    }
    Ok(item)
}

/// Fetch reminder RSVP accept/reject member lists (`GET {group_board}/api/board/topic/listResponseEvent`, `12086`).
pub async fn list_reminder_rsvp(session: &Session, event_id: &str) -> Result<ReminderRsvpListDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_event_id = event_id.trim();
    if clean_event_id.is_empty() {
        anyhow::bail!("Mã nhắc hẹn không hợp lệ");
    }
    let body = build_list_response_event_body(clean_event_id);
    let resp = get_board_across_hosts(session, GROUP_REMINDER_RSVP_LIST_ENDPOINT, &body).await?;
    parse_reminder_rsvp_list_response(&resp, clean_event_id)
}

/// Submit RSVP response (`accept = true` => `type: 1`, `accept = false` => `type: 2`)
/// via `POST {group_board}/api/board/topic/updateEventResponse` (`12087`), then refresh RSVP lists.
pub async fn update_reminder_rsvp(
    session: &Session,
    group_id: &str,
    event_id: &str,
    accept: bool,
) -> Result<ReminderRsvpListDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_event_id = event_id.trim();
    if clean_event_id.is_empty() {
        anyhow::bail!("Mã nhắc hẹn không hợp lệ");
    }
    let body = build_update_event_response_body(clean_gid, clean_event_id, accept, &session.imei);
    let resp =
        post_board_across_hosts(session, GROUP_REMINDER_RSVP_UPDATE_ENDPOINT, &body).await?;
    check_board_error(&resp, "Không thể cập nhật phản hồi nhắc hẹn")?;

    let mut rsvp = match list_reminder_rsvp(session, clean_event_id).await {
        Ok(list) => list,
        Err(_) => parse_reminder_rsvp_list_response(&resp, clean_event_id).unwrap_or(
            ReminderRsvpListDto {
                event_id: clean_event_id.to_string(),
                accept_members: Vec::new(),
                reject_members: Vec::new(),
            },
        ),
    };
    let my_uid = clean_uid(&session.profile.uid);
    if !my_uid.is_empty() && my_uid != "0" {
        if accept {
            rsvp.reject_members.retain(|u| u != &my_uid);
            if !rsvp.accept_members.iter().any(|u| u == &my_uid) {
                rsvp.accept_members.push(my_uid);
            }
        } else {
            rsvp.accept_members.retain(|u| u != &my_uid);
            if !rsvp.reject_members.iter().any(|u| u == &my_uid) {
                rsvp.reject_members.push(my_uid);
            }
        }
    }
    Ok(rsvp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::SessionError;

    #[test]
    fn group_board_and_list_reminder_and_oneone_payload_shapes() {
        // Group board/list (12140): flat fields.
        let group_list = build_group_board_list_body("554433", 1, 0, None, 0, "imei-1");
        assert_eq!(
            group_list,
            json!({
                "group_id": "554433",
                "board_type": 1,
                "page": 1,
                "count": 20,
                "last_id": 0,
                "last_type": 0,
                "imei": "imei-1"
            })
        );

        // Group listReminder (12425): inner fields wrapped in `objectData` JSON string + top-level `imei`.
        let rem_list = build_group_reminder_list_body("554433", 2, Some("topic-9"), "imei-2");
        assert_eq!(rem_list["imei"], "imei-2");
        let rem_inner: Value =
            serde_json::from_str(rem_list["objectData"].as_str().unwrap()).unwrap();
        assert_eq!(
            rem_inner,
            json!({
                "group_id": "554433",
                "board_type": 1,
                "page": 2,
                "count": 20,
                "last_id": "topic-9",
                "last_type": 0
            })
        );

        // 1-1 oneone/list (12432): wrapped in `objectData`, no top-level `imei`.
        let oneone_list = build_oneone_board_list_body("10088", 1, None);
        assert!(oneone_list.get("imei").is_none());
        let oneone_inner: Value =
            serde_json::from_str(oneone_list["objectData"].as_str().unwrap()).unwrap();
        assert_eq!(
            oneone_inner,
            json!({
                "uid": "10088",
                "board_type": 1,
                "page": 1,
                "count": 20,
                "last_id": 0,
                "last_type": 0
            })
        );

        // 1-1 oneone/update (12430): wrapped in `objectData` with `params` as object `{ title }`.
        let oneone_upd = build_update_oneone_reminder_body(
            "999",
            "10088",
            "rem-77",
            "Đóng tiền điện",
            1_800_000_000,
            2,
            None,
        );
        let upd_inner: Value =
            serde_json::from_str(oneone_upd["objectData"].as_str().unwrap()).unwrap();
        assert_eq!(upd_inner["creatorUid"], "999");
        assert_eq!(upd_inner["toUid"], "10088");
        assert_eq!(upd_inner["type"], 0);
        assert_eq!(upd_inner["color"], -16_777_216);
        assert_eq!(upd_inner["emoji"], "⏰");
        assert_eq!(upd_inner["startTime"], 1_800_000_000_000_i64);
        assert_eq!(upd_inner["duration"], -1);
        assert_eq!(upd_inner["params"], json!({ "title": "Đóng tiền điện" }));
        assert_eq!(upd_inner["needPin"], false);
        assert_eq!(upd_inner["reminderId"], "rem-77");
        assert_eq!(upd_inner["repeat"], 2);

        // 1-1 oneone/remove (12431): FLAT `{ uid, reminderId }`, NOT wrapped in `objectData`!
        let oneone_rm = build_remove_oneone_reminder_body("10088", "rem-77");
        assert!(oneone_rm.get("objectData").is_none());
        assert_eq!(
            oneone_rm,
            json!({ "uid": "10088", "reminderId": "rem-77" })
        );
    }

    #[test]
    fn group_note_and_reminder_crud_and_rsvp_payloads() {
        // Group Note createv2 (12007): type=0, startTime=-1, emoji="", pinAct=1|0.
        let note_pin = build_create_group_note_body("554433", "Nội quy nhóm", true, "imei-n1");
        assert_eq!(note_pin["grid"], "554433");
        assert_eq!(note_pin["type"], 0);
        assert_eq!(note_pin["color"], -16_777_216);
        assert_eq!(note_pin["emoji"], "");
        assert_eq!(note_pin["startTime"], -1);
        assert_eq!(note_pin["duration"], -1);
        assert_eq!(note_pin["pinAct"], 1);
        assert_eq!(note_pin["repeat"], 0);
        assert_eq!(note_pin["src"], 1);
        assert_eq!(note_pin["imei"], "imei-n1");
        assert_eq!(
            serde_json::from_str::<Value>(note_pin["params"].as_str().unwrap()).unwrap(),
            json!({ "title": "Nội quy nhóm" })
        );

        let note_unpinned = build_create_group_note_body("554433", "Ghi chú", false, "imei-n1");
        assert_eq!(note_unpinned["pinAct"], 0);

        // Group Note updatev2 (12008): pinAct = 1 (pin) or 2 (unpin).
        let note_upd_pin =
            build_update_group_note_body("554433", "t-1", "Nội quy v2", true, "imei-n2");
        assert_eq!(note_upd_pin["topicId"], "t-1");
        assert_eq!(note_upd_pin["type"], 0);
        assert_eq!(note_upd_pin["startTime"], -1);
        assert_eq!(note_upd_pin["pinAct"], 1);

        let note_upd_unpin =
            build_update_group_note_body("554433", "t-1", "Nội quy v2", false, "imei-n2");
        assert_eq!(note_upd_unpin["pinAct"], 2);

        // Group Reminder updatev2 (12008): type=0, startTime > 0, emoji, repeat.
        let rem_upd = build_update_group_reminder_body(
            "554433",
            "ev-5",
            "Họp sprint",
            1_800_005_000_000,
            1,
            Some("📅"),
            true,
            "imei-r1",
        );
        assert_eq!(rem_upd["grid"], "554433");
        assert_eq!(rem_upd["topicId"], "ev-5");
        assert_eq!(rem_upd["type"], 0);
        assert_eq!(rem_upd["emoji"], "📅");
        assert_eq!(rem_upd["startTime"], 1_800_005_000_000_i64);
        assert_eq!(rem_upd["pinAct"], 1);
        assert_eq!(rem_upd["repeat"], 1);
        assert_eq!(rem_upd["repeatRule"], r#"["RRULE:FREQ=DAILY;INTERVAL=1;"]"#);

        // Group topic remove (12143), getReminder (12088), updateEventResponse (12087), listResponseEvent (12086).
        assert_eq!(
            build_remove_group_topic_body("554433", "t-1", "imei-rm"),
            json!({ "grid": "554433", "topicId": "t-1", "imei": "imei-rm" })
        );
        assert_eq!(
            build_get_reminder_detail_body("ev-5", "imei-dt"),
            json!({ "eventId": "ev-5", "imei": "imei-dt" })
        );
        assert_eq!(
            build_update_event_response_body("554433", "ev-5", true, "imei-rv"),
            json!({ "grid": "554433", "type": 1, "eventId": "ev-5", "imei": "imei-rv" })
        );
        assert_eq!(
            build_update_event_response_body("554433", "ev-5", false, "imei-rv"),
            json!({ "grid": "554433", "type": 2, "eventId": "ev-5", "imei": "imei-rv" })
        );
        assert_eq!(
            build_list_response_event_body("ev-5"),
            json!({ "eventId": "ev-5" })
        );
    }

    #[test]
    fn parses_group_board_notes_reminders_polls_and_oneone_string_arrays() {
        let board_resp = json!({
            "error_code": 0,
            "data": {
                "items": [
                    {
                        "boardType": 1,
                        "data": {
                            "id": "note-1",
                            "type": 0,
                            "color": -16777216,
                            "emoji": "",
                            "startTime": -1,
                            "duration": -1,
                            "params": "{\"title\":\"Lịch trực tuần này\",\"extra\":\"Chi tiết\"}",
                            "isPin": 1,
                            "creatorId": "100_0",
                            "editorId": "101_0",
                            "createTime": 1_760_000_000_i64,
                            "editTime": 1_760_001_000_i64
                        }
                    },
                    {
                        "boardType": 1,
                        "data": {
                            "id": "rem-2",
                            "type": 0,
                            "color": -16777216,
                            "emoji": "⏰",
                            "startTime": 1_800_000_000_i64,
                            "duration": -1,
                            "params": "{\"title\":\"Họp giao ban\"}",
                            "repeat": 2,
                            "repeatRule": "[\"RRULE:FREQ=WEEKLY;INTERVAL=1;\"]",
                            "creatorId": "100",
                            "responseMem": {
                                "acceptMember": ["100_0", "200"],
                                "rejectMember": ["300"],
                                "myResp": 1
                            }
                        }
                    },
                    {
                        "boardType": 3,
                        "data": {
                            "poll_id": 9988,
                            "question": "Trưa nay ăn gì?",
                            "creator": "200",
                            "created_time": 1_760_002_000_i64
                        }
                    }
                ]
            }
        });
        let list = parse_group_board_list_response(&board_resp, "554433", 0).unwrap();
        assert_eq!(list.items.len(), 3);
        assert!(!list.has_more);
        assert_eq!(list.last_id, "9988");

        assert_eq!(list.items[0].id, "note-1");
        assert_eq!(list.items[0].kind, "note");
        assert_eq!(list.items[0].title, "Lịch trực tuần này");
        assert_eq!(list.items[0].extra, "Chi tiết");
        assert!(list.items[0].is_pinned);
        assert_eq!(list.items[0].creator_id, "100");
        assert_eq!(list.items[0].editor_id, "101");
        assert_eq!(list.items[0].create_time, 1_760_000_000_000);
        assert_eq!(list.items[0].start_time, -1);

        assert_eq!(list.items[1].id, "rem-2");
        assert_eq!(list.items[1].kind, "reminder");
        assert_eq!(list.items[1].title, "Họp giao ban");
        assert_eq!(list.items[1].start_time, 1_800_000_000_000);
        assert_eq!(list.items[1].repeat, 2);
        assert_eq!(list.items[1].accept_members, vec!["100", "200"]);
        assert_eq!(list.items[1].reject_members, vec!["300"]);
        assert_eq!(list.items[1].my_response, 1);
        assert!(!list.items[1].is_one_on_one);

        assert_eq!(list.items[2].id, "9988");
        assert_eq!(list.items[2].kind, "poll");
        assert_eq!(list.items[2].title, "Trưa nay ăn gì?");

        // 1-1 oneone/list often returns JSON-stringified array in `data`.
        let oneone_resp = json!({
            "error_code": 0,
            "data": "[{\"reminderId\":\"oo-1\",\"toUid\":\"10088\",\"creatorUid\":\"999\",\"type\":0,\"emoji\":\"⏰\",\"startTime\":1800001000000,\"duration\":-1,\"params\":{\"title\":\"Gửi báo cáo\"},\"repeat\":1}]"
        });
        let oo_list = parse_oneone_board_list_response(&oneone_resp, "10088").unwrap();
        assert_eq!(oo_list.items.len(), 1);
        assert_eq!(oo_list.items[0].id, "oo-1");
        assert_eq!(oo_list.items[0].kind, "reminder");
        assert_eq!(oo_list.items[0].title, "Gửi báo cáo");
        assert_eq!(oo_list.items[0].group_id, "10088");
        assert_eq!(oo_list.items[0].creator_id, "999");
        assert!(oo_list.items[0].is_one_on_one);
    }

    #[test]
    fn parses_reminder_detail_rsvp_counts_vs_arrays_and_list_response_event() {
        // When `getReminder` returns numeric counts in `responseMem`, flag `needs_rsvp_fetch = true`.
        let detail_counts = json!({
            "error_code": 0,
            "data": {
                "id": "ev-99",
                "groupId": "g554433",
                "type": 0,
                "emoji": "⏰",
                "startTime": 1_800_009_000_000_i64,
                "params": "{\"title\":\"Review Q4\"}",
                "responseMem": {
                    "acceptMember": 3,
                    "rejectMember": 1,
                    "myResp": 2
                }
            }
        });
        let (item, needs_fetch) = parse_get_reminder_detail_response(&detail_counts, "ev-99").unwrap();
        assert_eq!(item.id, "ev-99");
        assert_eq!(item.group_id, "554433");
        assert_eq!(item.kind, "reminder");
        assert_eq!(item.title, "Review Q4");
        assert_eq!(item.my_response, 2);
        assert!(item.accept_members.is_empty());
        assert!(needs_fetch);

        let rsvp_resp = json!({
            "error_code": 0,
            "data": {
                "acceptMember": ["100_0", "200", "100"],
                "rejectMember": ["300_0"]
            }
        });
        let rsvp = parse_reminder_rsvp_list_response(&rsvp_resp, "ev-99").unwrap();
        assert_eq!(rsvp.event_id, "ev-99");
        assert_eq!(rsvp.accept_members, vec!["100", "200"]);
        assert_eq!(rsvp.reject_members, vec!["300"]);

        // Expired session propagates cleanly.
        let expired = parse_reminder_rsvp_list_response(&json!({ "error_code": 600 }), "ev-99")
            .unwrap_err();
        assert!(matches!(
            expired.downcast_ref::<SessionError>(),
            Some(SessionError::Expired { code: 600 })
        ));
    }

    #[test]
    fn oneone_board_list_maps_empty_minus_one_sentinel_and_preserves_expiry_and_errors() {
        // Zalo returns `{ "error_code": -1, "error_message": "" }` on 1-1 chats with no reminders yet.
        let empty_sentinel = parse_oneone_board_list_response(
            &json!({ "error_code": -1, "error_message": "" }),
            "10088",
        )
        .unwrap();
        assert_eq!(empty_sentinel, BoardListDto::default());

        let empty_sentinel_no_msg =
            parse_oneone_board_list_response(&json!({ "error_code": -1 }), "10088").unwrap();
        assert_eq!(empty_sentinel_no_msg, BoardListDto::default());

        // Non-empty error_message on `-1` still surfaces as an error.
        let real_minus_one = parse_oneone_board_list_response(
            &json!({ "error_code": -1, "error_message": "Service unavailable" }),
            "10088",
        )
        .unwrap_err();
        assert!(real_minus_one.to_string().contains("Service unavailable"));

        // Session expired (`600`) propagates as `SessionError::Expired`.
        let expired =
            parse_oneone_board_list_response(&json!({ "error_code": 600 }), "10088").unwrap_err();
        assert!(matches!(
            expired.downcast_ref::<SessionError>(),
            Some(SessionError::Expired { code: 600 })
        ));

        // Other non-zero Zalo errors still propagate.
        let blocked = parse_oneone_board_list_response(
            &json!({ "error_code": -20018, "error_message": "" }),
            "10088",
        )
        .unwrap_err();
        assert!(blocked.to_string().contains("-20018"));
    }
}
