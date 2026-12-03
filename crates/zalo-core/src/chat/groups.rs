//! Group creation and basic group administration protocol calls (`RFS-ADRENO/zca-js` wire format).

use anyhow::Result;
use serde_json::{json, Value};

use crate::chat::messaging::detect_image_dimensions;
use crate::chat::parser::{clean_group_id, normalize_avatar_url, normalize_ts_ms, pick_str};
use crate::chat::threads::{
    clean_uid, collect_id_list, ensure_not_expired, get_protocol_hosts, is_expired_err, obj,
    post_form_protocol_hosts, protocol_service_hosts, unwrap_data_str, unwrap_json_field,
    value_as_bool, value_as_i64,
};
use crate::chat::{
    CreateGroupResultDto, GroupActionResultDto, GroupBlockedMemberDto, GroupBlockedMembersListDto,
    GroupDeputyResultDto, GroupInvitationItemDto, GroupInvitesListDto, GroupLinkDetailDto,
    GroupLinkPreviewDto, GroupSettingsDto, PendingGroupMemberDto, PendingGroupMembersResultDto,
    PendingReviewItemResultDto, ReviewPendingMembersResultDto,
};
use crate::session::Session;

/// Maximum group name length enforced before sending to Zalo.
pub const MAX_GROUP_NAME_CHARS: usize = 100;

/// Maximum group avatar payload size (10 MiB).
pub const MAX_GROUP_AVATAR_BYTES: usize = 10 * 1024 * 1024;

/// Parse `setting` from a `getmg-v2` group info object into [`GroupSettingsDto`].
pub fn parse_group_settings_from_info(info: &Value) -> Option<GroupSettingsDto> {
    let setting_val = info
        .get("setting")
        .or_else(|| info.get("settings"))
        .and_then(unwrap_json_field)?;
    let map = setting_val.as_object()?;
    let flag = |key: &str| map.get(key).and_then(value_as_bool).unwrap_or(false);
    let num = |key: &str| map.get(key).and_then(value_as_i64).unwrap_or(0);
    let raw_blocked = map
        .get("blocked_members")
        .or_else(|| info.get("blocked_members"))
        .or_else(|| map.get("blockedMembers"));
    let blocked_members = clean_dedup_member_ids(&collect_id_list(raw_blocked), None);
    Some(GroupSettingsDto {
        block_name: flag("blockName"),
        sign_admin_msg: flag("signAdminMsg"),
        set_topic_only: flag("setTopicOnly"),
        enable_msg_history: flag("enableMsgHistory"),
        join_appr: flag("joinAppr"),
        lock_create_post: flag("lockCreatePost"),
        lock_create_poll: flag("lockCreatePoll"),
        lock_send_msg: flag("lockSendMsg"),
        lock_view_member: flag("lockViewMember"),
        bann_feature: num("bannFeature"),
        dirty_media: num("dirtyMedia"),
        ban_duration: num("banDuration"),
        blocked_members,
    })
}

/// Detect image MIME type strictly from magic bytes (JPEG, PNG, WebP, GIF only).
pub fn detect_allowed_group_avatar_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some("image/gif");
    }
    None
}

/// Validate avatar image size, magic bytes, and return `(mime, origin_width, origin_height)`.
pub fn validate_group_avatar_bytes(bytes: &[u8]) -> Result<(&'static str, u32, u32)> {
    if bytes.is_empty() {
        anyhow::bail!("Ảnh đại diện nhóm trống");
    }
    if bytes.len() > MAX_GROUP_AVATAR_BYTES {
        anyhow::bail!("Ảnh đại diện nhóm vượt quá giới hạn 10 MB");
    }
    let Some(mime) = detect_allowed_group_avatar_mime(bytes) else {
        anyhow::bail!("Chỉ hỗ trợ ảnh định dạng JPEG, PNG, WebP hoặc GIF");
    };
    let (w, h) = detect_image_dimensions(bytes)
        .filter(|&(w, h)| w > 0 && h > 0)
        .unwrap_or((1080, 1080));
    Ok((mime, w, h))
}

/// Trim and validate a group name (non-empty and at most 100 Unicode scalar values).
pub fn validate_group_name(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Tên nhóm không được để trống");
    }
    if trimmed.chars().count() > MAX_GROUP_NAME_CHARS {
        anyhow::bail!("Tên nhóm tối đa {MAX_GROUP_NAME_CHARS} ký tự");
    }
    Ok(trimmed.to_string())
}

/// Format `clientId` for `api/group/upavatar` matching `zca-js` `getFullTimeFromMillisecond`:
/// `g{clean_gid}{HH:MM DD/MM/YYYY}`.
pub fn format_avatar_client_id<Tz: chrono::TimeZone>(
    clean_gid: &str,
    dt: &chrono::DateTime<Tz>,
) -> String
where
    Tz::Offset: std::fmt::Display,
{
    format!("g{clean_gid}{}", dt.format("%H:%M %d/%m/%Y"))
}

fn check_group_error(resp: &Value, default_err: &str) -> Result<()> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code == 166 {
        anyhow::bail!("Bạn không có quyền quản trị để thực hiện thao tác này trong nhóm (mã 166).");
    }
    if code != 0 {
        let msg = pick_str(resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("{default_err} (mã {code})"));
        anyhow::bail!("{msg}");
    }
    Ok(())
}

fn clean_dedup_member_ids(member_ids: &[String], exclude_self: Option<&str>) -> Vec<String> {
    let clean_self = exclude_self
        .map(clean_uid)
        .filter(|s| !s.is_empty() && s != "0");
    let mut out = Vec::new();
    for raw in member_ids {
        let uid = clean_uid(raw);
        if uid.is_empty() || uid == "0" {
            continue;
        }
        if clean_self.as_deref() == Some(uid.as_str()) {
            continue;
        }
        if !out.iter().any(|existing| existing == &uid) {
            out.push(uid);
        }
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GroupProtocolMethod {
    Get,
    PostForm,
}

const CREATE_GROUP_SPEC: (GroupProtocolMethod, &str) =
    (GroupProtocolMethod::Get, "api/group/create/v2");
const RENAME_GROUP_SPEC: (GroupProtocolMethod, &str) =
    (GroupProtocolMethod::PostForm, "api/group/updateinfo");

async fn send_group_protocol_request(
    session: &Session,
    spec: (GroupProtocolMethod, &str),
    body: &Value,
) -> Result<Value> {
    match spec.0 {
        GroupProtocolMethod::Get => get_protocol_hosts(session, "group", spec.1, body).await,
        GroupProtocolMethod::PostForm => {
            post_form_protocol_hosts(session, "group", spec.1, body).await
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn post_multipart_protocol_hosts(
    session: &Session,
    svc: &str,
    path: &str,
    query_body: &Value,
    field_name: &str,
    file_name: &str,
    mime: &str,
    bytes: &[u8],
) -> Result<Value> {
    let hosts = protocol_service_hosts(session, svc);
    let params = session.encoded_params(query_body)?;
    let clean_path = path.trim_start_matches('/');
    let mut last_err = anyhow::anyhow!("Không có máy chủ khả dụng cho {clean_path}");
    for host in &hosts {
        let url = format!(
            "{}/{}?{}&params={params}",
            host.trim_end_matches('/'),
            clean_path,
            session.common_params()
        );
        match session
            .post_multipart(&url, field_name, file_name, mime, bytes)
            .await
        {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() {
                    return Ok(dec);
                }
                last_err = anyhow::anyhow!("Phản hồi không hợp lệ từ máy chủ cho {clean_path}");
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

pub fn build_create_group_body(
    name: Option<&str>,
    clean_members: &[String],
    imei: &str,
    now_ms: i64,
) -> Value {
    let trimmed_name = name.map(str::trim).filter(|s| !s.is_empty());
    let (gname, name_changed) = match trimmed_name {
        Some(n) => (n.to_string(), 1_i64),
        None => (now_ms.to_string(), 0_i64),
    };
    let member_types = vec![-1_i64; clean_members.len()];
    obj(&[
        ("clientId", json!(now_ms)),
        ("gname", json!(gname)),
        ("gdesc", Value::Null),
        ("members", json!(clean_members)),
        ("memberTypes", json!(member_types)),
        ("nameChanged", json!(name_changed)),
        ("createLink", json!(1)),
        ("clientLang", json!("vi")),
        ("imei", json!(imei)),
        ("groupType", json!(1)),
        ("zsource", json!(601)),
    ])
}

pub fn parse_create_group_response(resp: &Value) -> Result<CreateGroupResultDto> {
    check_group_error(resp, "Không thể tạo nhóm")?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let group_id = pick_str(data, &["groupId", "group_id", "grid"])
        .map(|s| clean_group_id(&s).trim().to_string())
        .unwrap_or_default();
    let group_type = data
        .get("groupType")
        .or_else(|| data.get("group_type"))
        .and_then(value_as_i64)
        .unwrap_or(0);
    // Note: Zalo wire protocol spells this `sucessMembers` (single `c`).
    let raw_success = collect_id_list(
        data.get("sucessMembers")
            .or_else(|| data.get("successMembers"))
            .or_else(|| data.get("success_members")),
    );
    let success_members = clean_dedup_member_ids(&raw_success, None);
    let raw_error = collect_id_list(
        data.get("errorMembers")
            .or_else(|| data.get("error_members")),
    );
    let error_members = clean_dedup_member_ids(&raw_error, None);
    let message = pick_str(resp, &["error_message", "message"]).unwrap_or_default();

    Ok(CreateGroupResultDto {
        group_id,
        group_type,
        success_members,
        error_members,
        avatar_updated: false,
        avatar_warning: None,
        message,
    })
}

pub fn build_rename_group_body(clean_gid: &str, clean_name: &str, imei: &str) -> Value {
    obj(&[
        ("grid", json!(clean_gid)),
        ("gname", json!(clean_name)),
        ("imei", json!(imei)),
    ])
}

pub fn build_change_group_avatar_params(
    clean_gid: &str,
    client_id: &str,
    imei: &str,
    width: u32,
    height: u32,
) -> Value {
    obj(&[
        ("grid", json!(clean_gid)),
        ("avatarSize", json!(120)),
        ("clientId", json!(client_id)),
        ("imei", json!(imei)),
        ("originWidth", json!(width)),
        ("originHeight", json!(height)),
    ])
}

pub fn build_group_deputy_body(clean_gid: &str, clean_members: &[String], imei: &str) -> Value {
    obj(&[
        ("grid", json!(clean_gid)),
        ("members", json!(clean_members)),
        ("imei", json!(imei)),
    ])
}

pub fn parse_group_deputy_response(
    resp: &Value,
    clean_gid: &str,
    clean_members: &[String],
    default_err: &str,
) -> Result<GroupDeputyResultDto> {
    check_group_error(resp, default_err)?;
    let message = pick_str(resp, &["error_message", "message"]).unwrap_or_default();
    Ok(GroupDeputyResultDto {
        ok: true,
        group_id: clean_gid.to_string(),
        member_ids: clean_members.to_vec(),
        message,
    })
}

pub fn build_update_group_settings_body(
    clean_gid: &str,
    settings: &GroupSettingsDto,
    imei: &str,
) -> Value {
    let b = |v: bool| if v { 1_i64 } else { 0_i64 };
    obj(&[
        ("blockName", json!(b(settings.block_name))),
        ("signAdminMsg", json!(b(settings.sign_admin_msg))),
        ("setTopicOnly", json!(b(settings.set_topic_only))),
        ("enableMsgHistory", json!(b(settings.enable_msg_history))),
        ("joinAppr", json!(b(settings.join_appr))),
        ("lockCreatePost", json!(b(settings.lock_create_post))),
        ("lockCreatePoll", json!(b(settings.lock_create_poll))),
        ("lockSendMsg", json!(b(settings.lock_send_msg))),
        ("lockViewMember", json!(b(settings.lock_view_member))),
        ("bannFeature", json!(settings.bann_feature)),
        ("dirtyMedia", json!(settings.dirty_media)),
        ("banDuration", json!(settings.ban_duration)),
        ("blocked_members", json!(settings.blocked_members)),
        ("grid", json!(clean_gid)),
        ("imei", json!(imei)),
    ])
}

pub fn build_pending_group_members_body(clean_gid: &str, imei: &str) -> Value {
    obj(&[("grid", json!(clean_gid)), ("imei", json!(imei))])
}

pub fn parse_pending_group_members_response(
    resp: &Value,
    clean_gid: &str,
) -> Result<PendingGroupMembersResultDto> {
    check_group_error(resp, "Không thể tải danh sách thành viên chờ duyệt")?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let time = data.get("time").and_then(value_as_i64).unwrap_or(0);
    let users_owned = data.get("users").and_then(unwrap_json_field);
    let mut users = Vec::new();
    if let Some(arr) = users_owned.as_ref().and_then(Value::as_array) {
        for item in arr {
            let Some(uid) = pick_str(item, &["uid", "userId", "id"])
                .map(|s| clean_uid(&s))
                .filter(|s| !s.is_empty() && s != "0")
            else {
                continue;
            };
            if users.iter().any(|u: &PendingGroupMemberDto| u.uid == uid) {
                continue;
            }
            let display_name =
                pick_str(item, &["dpn", "displayName", "name", "display_name"])
                    .unwrap_or_else(|| uid.clone());
            let avatar = pick_str(item, &["avatar", "avt", "profile_avatar"])
                .map(|u| normalize_avatar_url(&u))
                .unwrap_or_default();
            users.push(PendingGroupMemberDto {
                uid,
                display_name,
                avatar,
            });
        }
    }
    Ok(PendingGroupMembersResultDto {
        group_id: clean_gid.to_string(),
        time,
        users,
    })
}

pub fn build_review_pending_members_body(
    clean_gid: &str,
    clean_members: &[String],
    approve: bool,
) -> Value {
    obj(&[
        ("grid", json!(clean_gid)),
        ("members", json!(clean_members)),
        ("isApprove", json!(if approve { 1 } else { 0 })),
    ])
}

pub fn map_pending_review_status(status: i64) -> (bool, String) {
    match status {
        0 => (true, "OK".to_string()),
        170 => (false, "Không còn trong danh sách chờ duyệt".to_string()),
        178 => (false, "Đã là thành viên nhóm".to_string()),
        166 => (false, "Không có quyền duyệt".to_string()),
        other => (false, format!("Thất bại (mã {other})")),
    }
}

pub fn parse_review_pending_members_response(
    resp: &Value,
    clean_gid: &str,
    requested_ids: &[String],
    approve: bool,
) -> Result<ReviewPendingMembersResultDto> {
    check_group_error(resp, "Không thể duyệt thành viên chờ")?;
    let status_map_owned = resp.get("data").and_then(unwrap_json_field).and_then(|d| {
        if let Some(inner) = d.get("data").and_then(unwrap_json_field) {
            if inner.is_object() {
                return Some(inner);
            }
        }
        d.is_object().then_some(d)
    });

    let clean_requested = clean_dedup_member_ids(requested_ids, None);
    let mut items: Vec<PendingReviewItemResultDto> = Vec::new();
    if let Some(map) = status_map_owned.as_ref().and_then(Value::as_object) {
        let mut by_clean_uid: Vec<(String, i64)> = Vec::new();
        for (raw_uid, raw_status) in map {
            let uid = clean_uid(raw_uid);
            if uid.is_empty() || uid == "0" {
                continue;
            }
            let is_valid_uid_key = clean_requested.iter().any(|req| req == &uid)
                || uid.bytes().all(|b| b.is_ascii_digit());
            if !is_valid_uid_key {
                continue;
            }
            if let Some(status) = value_as_i64(raw_status) {
                if !by_clean_uid.iter().any(|(k, _)| k == &uid) {
                    by_clean_uid.push((uid, status));
                }
            }
        }

        // Preserve requested order first.
        for req_uid in &clean_requested {
            if let Some((_, status)) = by_clean_uid.iter().find(|(k, _)| k == req_uid) {
                if !items.iter().any(|it| it.uid == *req_uid) {
                    let (ok, message) = map_pending_review_status(*status);
                    items.push(PendingReviewItemResultDto {
                        uid: req_uid.clone(),
                        status: *status,
                        ok,
                        message,
                    });
                }
            }
        }

        // Append any extra UIDs returned by server in deterministic order.
        let mut extras: Vec<(String, i64)> = by_clean_uid
            .into_iter()
            .filter(|(uid, _)| !items.iter().any(|it| it.uid == *uid))
            .collect();
        extras.sort_by(|a, b| a.0.cmp(&b.0));
        for (uid, status) in extras {
            let (ok, message) = map_pending_review_status(status);
            items.push(PendingReviewItemResultDto {
                uid,
                status,
                ok,
                message,
            });
        }
    }

    if items.is_empty() && !clean_requested.is_empty() {
        for req_uid in clean_requested {
            let (ok, message) = map_pending_review_status(0);
            items.push(PendingReviewItemResultDto {
                uid: req_uid,
                status: 0,
                ok,
                message,
            });
        }
    }

    let message = pick_str(resp, &["error_message", "message"]).unwrap_or_default();
    Ok(ReviewPendingMembersResultDto {
        group_id: clean_gid.to_string(),
        approved: approve,
        items,
        message,
    })
}

pub fn build_group_link_query_body(clean_gid: &str, imei: &str) -> Value {
    obj(&[("grid", json!(clean_gid)), ("imei", json!(imei))])
}

pub fn build_disable_group_link_body(clean_gid: &str) -> Value {
    obj(&[("grid", json!(clean_gid))])
}

pub fn parse_group_link_detail_response(
    resp: &Value,
    clean_gid: &str,
    default_err: &str,
) -> Result<GroupLinkDetailDto> {
    check_group_error(resp, default_err)?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let link = pick_str(data, &["link", "url", "groupLink"]).unwrap_or_default();
    let expiration_date = data
        .get("expiration_date")
        .or_else(|| data.get("expirationDate"))
        .and_then(value_as_i64)
        .unwrap_or(0);
    let enabled = data
        .get("enabled")
        .and_then(value_as_bool)
        .unwrap_or(!link.is_empty());
    Ok(GroupLinkDetailDto {
        group_id: clean_gid.to_string(),
        enabled,
        link,
        expiration_date,
    })
}

pub fn parse_group_action_response(
    resp: &Value,
    clean_gid: &str,
    default_err: &str,
) -> Result<GroupActionResultDto> {
    check_group_error(resp, default_err)?;
    let message = pick_str(resp, &["error_message", "message"]).unwrap_or_default();
    Ok(GroupActionResultDto {
        ok: true,
        group_id: clean_gid.to_string(),
        message,
    })
}

/// Create a new Zalo group (`GET /api/group/create/v2`) and optionally set its avatar.
pub async fn create_group(
    session: &Session,
    name: Option<&str>,
    member_ids: &[String],
    avatar_bytes: Option<&[u8]>,
) -> Result<CreateGroupResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let trimmed_name = match name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(n) => Some(validate_group_name(n)?),
        None => None,
    };
    let my_uid = (!session.profile.uid.trim().is_empty()).then_some(session.profile.uid.as_str());
    let clean_members = clean_dedup_member_ids(member_ids, my_uid);
    if clean_members.is_empty() {
        anyhow::bail!("Vui lòng chọn ít nhất 1 thành viên để tạo nhóm");
    }
    let now_ms = chrono::Utc::now().timestamp_millis();
    let body = build_create_group_body(
        trimmed_name.as_deref(),
        &clean_members,
        &session.imei,
        now_ms,
    );
    let resp = send_group_protocol_request(session, CREATE_GROUP_SPEC, &body).await?;
    let mut result = parse_create_group_response(&resp)?;

    if let Some(bytes) = avatar_bytes.filter(|b| !b.is_empty()) {
        if !result.group_id.is_empty() {
            match change_group_avatar_bytes(session, &result.group_id, bytes).await {
                Ok(_) => {
                    result.avatar_updated = true;
                }
                Err(e) => {
                    result.avatar_updated = false;
                    result.avatar_warning = Some(e.to_string());
                }
            }
        }
    }

    Ok(result)
}

/// Rename a Zalo group (`POST /api/group/updateinfo`).
pub async fn rename_group(
    session: &Session,
    group_id: &str,
    name: &str,
) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_name = validate_group_name(name)?;
    let body = build_rename_group_body(clean_gid, &clean_name, &session.imei);
    let resp = send_group_protocol_request(session, RENAME_GROUP_SPEC, &body).await?;
    parse_group_action_response(&resp, clean_gid, "Không thể đổi tên nhóm")
}

/// Upload and update a group's avatar (`POST {file}/api/group/upavatar` multipart `fileContent`).
pub async fn change_group_avatar_bytes(
    session: &Session,
    group_id: &str,
    bytes: &[u8],
) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let (mime, width, height) = validate_group_avatar_bytes(bytes)?;
    let client_id = format_avatar_client_id(clean_gid, &chrono::Local::now());
    let query_params =
        build_change_group_avatar_params(clean_gid, &client_id, &session.imei, width, height);
    let resp = post_multipart_protocol_hosts(
        session,
        "file",
        "api/group/upavatar",
        &query_params,
        "fileContent",
        "blob",
        mime,
        bytes,
    )
    .await?;
    parse_group_action_response(&resp, clean_gid, "Không thể cập nhật ảnh đại diện nhóm")
}

/// Promote members to group deputy (`GET /api/group/admins/add`).
pub async fn add_group_deputy(
    session: &Session,
    group_id: &str,
    member_ids: &[String],
) -> Result<GroupDeputyResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_members = clean_dedup_member_ids(member_ids, None);
    if clean_members.is_empty() {
        anyhow::bail!("Vui lòng chọn ít nhất 1 thành viên");
    }
    let body = build_group_deputy_body(clean_gid, &clean_members, &session.imei);
    let resp = get_protocol_hosts(session, "group", "api/group/admins/add", &body).await?;
    parse_group_deputy_response(&resp, clean_gid, &clean_members, "Không thể thêm phó nhóm")
}

/// Remove group deputy role from members (`GET /api/group/admins/remove`).
pub async fn remove_group_deputy(
    session: &Session,
    group_id: &str,
    member_ids: &[String],
) -> Result<GroupDeputyResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_members = clean_dedup_member_ids(member_ids, None);
    if clean_members.is_empty() {
        anyhow::bail!("Vui lòng chọn ít nhất 1 thành viên");
    }
    let body = build_group_deputy_body(clean_gid, &clean_members, &session.imei);
    let resp = get_protocol_hosts(session, "group", "api/group/admins/remove", &body).await?;
    parse_group_deputy_response(&resp, clean_gid, &clean_members, "Không thể gỡ quyền phó nhóm")
}

/// Update group moderation & permission settings (`GET /api/group/setting/update`).
pub async fn update_group_settings(
    session: &Session,
    group_id: &str,
    settings: &GroupSettingsDto,
) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let mut effective = settings.clone();
    if effective.blocked_members.is_empty()
        && effective.ban_duration == 0
        && effective.bann_feature == 0
        && effective.dirty_media == 0
    {
        if let Ok((info_map, _)) =
            crate::chat::threads::fetch_group_profiles(session, &[clean_gid.to_string()]).await
        {
            if let Some(existing) = info_map
                .get(clean_gid)
                .or_else(|| info_map.get(group_id))
                .and_then(parse_group_settings_from_info)
            {
                effective.bann_feature = existing.bann_feature;
                effective.dirty_media = existing.dirty_media;
                effective.ban_duration = existing.ban_duration;
                effective.blocked_members = existing.blocked_members;
            }
        }
    }
    let body = build_update_group_settings_body(clean_gid, &effective, &session.imei);
    let resp = get_protocol_hosts(session, "group", "api/group/setting/update", &body).await?;
    parse_group_action_response(&resp, clean_gid, "Không thể cập nhật cài đặt nhóm")
}

/// Fetch pending join-approval member list (`GET /api/group/pending-mems/list`).
pub async fn get_pending_group_members(
    session: &Session,
    group_id: &str,
) -> Result<PendingGroupMembersResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let body = build_pending_group_members_body(clean_gid, &session.imei);
    let resp = get_protocol_hosts(session, "group", "api/group/pending-mems/list", &body).await?;
    parse_pending_group_members_response(&resp, clean_gid)
}

/// Approve or reject pending group join requests (`GET /api/group/pending-mems/review`).
pub async fn review_pending_members(
    session: &Session,
    group_id: &str,
    member_ids: &[String],
    approve: bool,
) -> Result<ReviewPendingMembersResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_members = clean_dedup_member_ids(member_ids, None);
    if clean_members.is_empty() {
        anyhow::bail!("Vui lòng chọn ít nhất 1 thành viên");
    }
    let body = build_review_pending_members_body(clean_gid, &clean_members, approve);
    let resp = get_protocol_hosts(session, "group", "api/group/pending-mems/review", &body).await?;
    parse_review_pending_members_response(&resp, clean_gid, &clean_members, approve)
}

/// Fetch group invite link status and URL (`GET /api/group/link/detail`).
pub async fn get_group_link_detail(
    session: &Session,
    group_id: &str,
) -> Result<GroupLinkDetailDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let body = build_group_link_query_body(clean_gid, &session.imei);
    let resp = get_protocol_hosts(session, "group", "api/group/link/detail", &body).await?;
    parse_group_link_detail_response(&resp, clean_gid, "Không thể lấy liên kết tham gia nhóm")
}

/// Enable or regenerate group invite link (`GET /api/group/link/new`).
pub async fn enable_group_link(session: &Session, group_id: &str) -> Result<GroupLinkDetailDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let body = build_group_link_query_body(clean_gid, &session.imei);
    let resp = get_protocol_hosts(session, "group", "api/group/link/new", &body).await?;
    parse_group_link_detail_response(&resp, clean_gid, "Không thể tạo liên kết tham gia nhóm")
}

/// Disable group invite link (`GET /api/group/link/disable`).
pub async fn disable_group_link(
    session: &Session,
    group_id: &str,
) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let body = build_disable_group_link_body(clean_gid);
    let resp = get_protocol_hosts(session, "group", "api/group/link/disable", &body).await?;
    parse_group_action_response(&resp, clean_gid, "Không thể tắt liên kết tham gia nhóm")
}

/// Build encrypted params for `GET {group}/api/group/inv-box/list` (`12170`).
pub fn build_group_invites_list_body(page: u32, last_group_id: Option<&str>) -> Value {
    let last_gid = last_group_id
        .map(clean_group_id)
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "0")
        .map(|s| json!(s))
        .unwrap_or(Value::Null);
    obj(&[
        ("mpage", json!(1)),
        ("page", json!(page)),
        ("invPerPage", json!(20)),
        ("mcount", json!(10)),
        ("lastGroupId", last_gid),
        ("avatar_size", json!(160)),
        ("member_avatar_size", json!(160)),
    ])
}

/// Build encrypted params for `GET {group}/api/group/inv-box/join` (`12172`).
pub fn build_accept_group_invite_body(clean_gid: &str) -> Value {
    obj(&[("grid", json!(clean_gid)), ("lang", json!("vi"))])
}

/// Build encrypted params for `GET {group}/api/group/inv-box/mdel-inv` (`12171`).
pub fn build_reject_group_invites_body(clean_gids: &[String], block: bool) -> Result<Value> {
    let inv_items: Vec<Value> = clean_gids.iter().map(|gid| json!({ "grid": gid })).collect();
    let invitations_json = serde_json::to_string(&inv_items)?;
    Ok(obj(&[
        ("invitations", json!(invitations_json)),
        ("block", json!(if block { 1 } else { 0 })),
    ]))
}

/// Parse response from `GET {group}/api/group/inv-box/list` (`12170`) into [`GroupInvitesListDto`].
/// Zalo PC `26.11.12` marks `type == 1` (`PENDING_REVIEW`) as pending admin review.
pub fn parse_group_invites_response(resp: &Value) -> Result<GroupInvitesListDto> {
    check_group_error(resp, "Không thể tải danh sách lời mời vào nhóm")?;
    let data_owned = resp.get("data").and_then(unwrap_json_field).map(|d| {
        if let Some(inner) = d.get("data").and_then(unwrap_json_field) {
            if inner.is_object() {
                return inner;
            }
        }
        d
    });
    let data = data_owned.as_ref().unwrap_or(resp);
    let has_more = data
        .get("hasMore")
        .or_else(|| data.get("has_more"))
        .and_then(value_as_bool)
        .unwrap_or(false);

    let inv_node = data
        .get("invitations")
        .or_else(|| data.get("items"))
        .or_else(|| data.get("list"))
        .and_then(unwrap_json_field);

    let mut invitations = Vec::new();
    if let Some(arr) = inv_node.as_ref().and_then(Value::as_array) {
        for item in arr {
            let group_info_owned = item
                .get("groupInfo")
                .or_else(|| item.get("group_info"))
                .and_then(unwrap_json_field);
            let group_info = group_info_owned.as_ref().unwrap_or(item);
            let inviter_info_owned = item
                .get("inviterInfo")
                .or_else(|| item.get("inviter_info"))
                .and_then(unwrap_json_field);
            let creator_info_owned = item
                .get("grCreatorInfo")
                .or_else(|| item.get("creatorInfo"))
                .and_then(unwrap_json_field);

            let Some(group_id) = pick_str(group_info, &["groupId", "grid", "group_id", "id"])
                .or_else(|| pick_str(item, &["groupId", "grid", "group_id"]))
                .map(|s| clean_group_id(&s).trim().to_string())
                .filter(|s| !s.is_empty() && s != "0")
            else {
                continue;
            };
            if invitations
                .iter()
                .any(|existing: &GroupInvitationItemDto| existing.group_id == group_id)
            {
                continue;
            }

            let name = pick_str(group_info, &["name", "groupName", "displayName"])
                .or_else(|| pick_str(item, &["name", "groupName", "displayName"]))
                .unwrap_or_else(|| format!("Nhóm {group_id}"));
            let avatar = pick_str(
                group_info,
                &["fullAvt", "avt", "avatar", "groupAvatar", "thumb"],
            )
            .or_else(|| pick_str(item, &["fullAvt", "avt", "avatar"]))
            .map(|u| normalize_avatar_url(&u))
            .unwrap_or_default();
            let creator_id = pick_str(group_info, &["creatorId", "creator_id"])
                .or_else(|| {
                    creator_info_owned
                        .as_ref()
                        .and_then(|c| pick_str(c, &["id", "userId", "uid"]))
                })
                .or_else(|| pick_str(item, &["creatorId", "creator_id"]))
                .map(|s| clean_uid(&s))
                .unwrap_or_default();
            let total_members = group_info
                .get("totalMember")
                .or_else(|| group_info.get("totalMembers"))
                .or_else(|| group_info.get("total_members"))
                .or_else(|| item.get("totalMember"))
                .and_then(value_as_i64)
                .map(|n| n.max(0) as u32)
                .unwrap_or_else(|| {
                    group_info
                        .get("currentMems")
                        .and_then(Value::as_array)
                        .map(|a| a.len() as u32)
                        .unwrap_or(0)
                });
            let inviter_id = inviter_info_owned
                .as_ref()
                .and_then(|inv| pick_str(inv, &["id", "userId", "uid"]))
                .or_else(|| pick_str(item, &["inviterId", "inviter_id", "fromUid", "from_uid"]))
                .map(|s| clean_uid(&s))
                .unwrap_or_default();
            let inviter_name = inviter_info_owned
                .as_ref()
                .and_then(|inv| pick_str(inv, &["dName", "displayName", "zaloName", "name"]))
                .or_else(|| pick_str(item, &["inviterName", "inviter_name"]))
                .unwrap_or_else(|| inviter_id.clone());
            let inviter_avatar = inviter_info_owned
                .as_ref()
                .and_then(|inv| pick_str(inv, &["avatar", "avt", "profile_avatar"]))
                .or_else(|| pick_str(item, &["inviterAvatar", "inviter_avatar"]))
                .map(|u| normalize_avatar_url(&u))
                .unwrap_or_default();
            let expired_ts = item
                .get("expiredTs")
                .or_else(|| item.get("expired_ts"))
                .or_else(|| item.get("expiredTime"))
                .and_then(value_as_i64)
                .map(normalize_ts_ms)
                .unwrap_or(0);

            let raw_type = item
                .get("type")
                .or_else(|| item.get("inviteType"))
                .or_else(|| item.get("invite_type"));
            let (invite_type, is_pending_review) = match raw_type {
                Some(Value::String(s)) => {
                    let trimmed = s.trim();
                    if let Ok(n) = trimmed.parse::<i32>() {
                        (n, n == 1)
                    } else if trimmed.eq_ignore_ascii_case("pending_review") {
                        (1, true)
                    } else {
                        (0, false)
                    }
                }
                Some(v) => {
                    let n = value_as_i64(v).unwrap_or(0) as i32;
                    (n, n == 1)
                }
                None => (0, false),
            };

            invitations.push(GroupInvitationItemDto {
                group_id,
                name,
                avatar,
                creator_id,
                total_members,
                inviter_id,
                inviter_name,
                inviter_avatar,
                expired_ts,
                invite_type,
                is_pending_review,
            });
        }
    }

    let total = data
        .get("total")
        .and_then(value_as_i64)
        .map(|n| n.max(0) as u32)
        .unwrap_or_else(|| invitations.len() as u32);
    let last_group_id = pick_str(data, &["lastGroupId", "last_group_id"])
        .map(|s| clean_group_id(&s).trim().to_string())
        .filter(|s| !s.is_empty() && s != "0")
        .or_else(|| invitations.last().map(|it| it.group_id.clone()));

    Ok(GroupInvitesListDto {
        invitations,
        has_more,
        total,
        last_group_id,
    })
}

/// Fetch received group invitations (`GET {group}/api/group/inv-box/list`, cmd `12170`).
pub async fn fetch_group_invites(
    session: &Session,
    page: u32,
    last_group_id: Option<&str>,
) -> Result<GroupInvitesListDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let body = build_group_invites_list_body(page, last_group_id);
    let resp = get_protocol_hosts(session, "group", "api/group/inv-box/list", &body).await?;
    parse_group_invites_response(&resp)
}

/// Accept a group invitation from the invitation box (`GET {group}/api/group/inv-box/join`, cmd `12172`).
pub async fn accept_group_invite(
    session: &Session,
    group_id: &str,
) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let body = build_accept_group_invite_body(clean_gid);
    let resp = get_protocol_hosts(session, "group", "api/group/inv-box/join", &body).await?;
    parse_group_action_response(&resp, clean_gid, "Không thể tham gia nhóm từ lời mời")
}

/// Reject (and optionally block) one or more group invitations (`GET {group}/api/group/inv-box/mdel-inv`, cmd `12171`).
pub async fn reject_group_invites(
    session: &Session,
    group_ids: &[String],
    block: bool,
) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let mut clean_gids: Vec<String> = Vec::with_capacity(group_ids.len());
    for raw in group_ids {
        let gid = clean_group_id(raw).trim().to_string();
        if !gid.is_empty() && gid != "0" && !clean_gids.iter().any(|x| x == &gid) {
            clean_gids.push(gid);
        }
    }
    if clean_gids.is_empty() {
        anyhow::bail!("Vui lòng chọn ít nhất 1 lời mời nhóm");
    }
    let body = build_reject_group_invites_body(&clean_gids, block)?;
    let resp = get_protocol_hosts(session, "group", "api/group/inv-box/mdel-inv", &body).await?;
    let first_gid = clean_gids.first().map(String::as_str).unwrap_or("");
    parse_group_action_response(&resp, first_gid, "Không thể từ chối lời mời vào nhóm")
}

const CHANGE_OWNER_SPEC: (GroupProtocolMethod, &str) =
    (GroupProtocolMethod::PostForm, "api/group/change-owner");
const DISPERSE_GROUP_SPEC: (GroupProtocolMethod, &str) =
    (GroupProtocolMethod::PostForm, "api/group/disperse");
const BLOCKED_MEMBERS_LIST_SPEC: (GroupProtocolMethod, &str) =
    (GroupProtocolMethod::Get, "api/group/blockedmems/list");
const BLOCKED_MEMBERS_ADD_SPEC: (GroupProtocolMethod, &str) =
    (GroupProtocolMethod::Get, "api/group/blockedmems/add");
const BLOCKED_MEMBERS_REMOVE_SPEC: (GroupProtocolMethod, &str) =
    (GroupProtocolMethod::Get, "api/group/blockedmems/remove");
const GROUP_LINK_GINFO_SPEC: (GroupProtocolMethod, &str) =
    (GroupProtocolMethod::Get, "api/group/link/ginfo");
const GROUP_LINK_JOIN_SPEC: (GroupProtocolMethod, &str) =
    (GroupProtocolMethod::Get, "api/group/link/join");

/// Build encrypted params for `POST {group}/api/group/change-owner` (`10063`).
pub fn build_change_group_owner_body(
    clean_gid: &str,
    clean_new_owner_id: &str,
    imei: &str,
) -> Value {
    obj(&[
        ("grid", json!(clean_gid)),
        ("newAdminId", json!(clean_new_owner_id)),
        ("imei", json!(imei)),
        ("language", json!("vi")),
    ])
}

/// Build encrypted params for `POST {group}/api/group/disperse` (`11832`).
pub fn build_disperse_group_body(clean_gid: &str, imei: &str) -> Value {
    obj(&[("imei", json!(imei)), ("grid", json!(clean_gid))])
}

/// Build encrypted params for `GET {group}/api/group/blockedmems/list` (`11811`).
pub fn build_blocked_group_members_list_body(clean_gid: &str, page: u32, imei: &str) -> Value {
    obj(&[
        ("grid", json!(clean_gid)),
        ("page", json!(page.max(1))),
        ("count", json!(50)),
        ("imei", json!(imei)),
    ])
}

/// Build encrypted params for `GET {group}/api/group/blockedmems/{add,remove}` (`11812`, `11813`).
pub fn build_blocked_group_members_mutate_body(
    clean_gid: &str,
    clean_members: &[String],
) -> Value {
    obj(&[("grid", json!(clean_gid)), ("members", json!(clean_members))])
}

/// Validate and trim a Zalo group invite link (`https?://(zaloapp.com|zalo.me)/g/<code>`).
pub fn validate_group_invite_link(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Liên kết mời nhóm không được để trống");
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| anyhow::anyhow!("Liên kết mời nhóm không hợp lệ"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        anyhow::bail!("Liên kết mời nhóm phải bắt đầu bằng http:// hoặc https://");
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.port().is_some() {
        anyhow::bail!("Liên kết mời nhóm không hợp lệ");
    }
    let host = parsed
        .host_str()
        .map(|h| h.to_ascii_lowercase())
        .unwrap_or_default();
    if host != "zalo.me" && host != "zaloapp.com" {
        anyhow::bail!("Chỉ hỗ trợ liên kết nhóm từ zalo.me hoặc zaloapp.com");
    }
    let rest = parsed
        .path()
        .strip_prefix("/g/")
        .ok_or_else(|| anyhow::anyhow!("Liên kết mời nhóm không đúng định dạng /g/..."))?;
    let code = rest.trim_end_matches('/');
    if code.is_empty()
        || code.len() > 128
        || code.contains('/')
        || !code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        anyhow::bail!("Mã liên kết mời nhóm không hợp lệ");
    }
    Ok(trimmed.to_string())
}

/// Build encrypted params for `GET {group}/api/group/link/ginfo` (`11824`).
pub fn build_group_link_info_body(clean_link: &str) -> Value {
    obj(&[
        ("link", json!(clean_link)),
        ("avatar_size", json!(160)),
        ("member_avatar_size", json!(160)),
        ("mpage", json!(1)),
    ])
}

/// Build encrypted params for `GET {group}/api/group/link/join` (`11825`).
pub fn build_join_group_by_link_body(clean_link: &str) -> Value {
    obj(&[("link", json!(clean_link)), ("clientLang", json!("vi"))])
}

/// Parse response from `GET {group}/api/group/blockedmems/list` (`11811`).
pub fn parse_blocked_group_members_response(resp: &Value) -> Result<GroupBlockedMembersListDto> {
    check_group_error(resp, "Không thể tải danh sách thành viên bị chặn")?;
    let data_owned = resp.get("data").and_then(unwrap_json_field).map(|d| {
        if let Some(inner) = d.get("data").and_then(unwrap_json_field) {
            if inner.is_object() {
                return inner;
            }
        }
        d
    });
    let data = data_owned.as_ref().unwrap_or(resp);
    let has_more = data
        .get("has_more")
        .or_else(|| data.get("hasMore"))
        .and_then(value_as_bool)
        .unwrap_or(false);
    let raw_list = data
        .get("blocked_members")
        .or_else(|| data.get("blockedMembers"))
        .or_else(|| data.get("members"))
        .or_else(|| data.get("users"))
        .or_else(|| data.get("items"))
        .and_then(unwrap_json_field);

    let mut members = Vec::new();
    if let Some(arr) = raw_list.as_ref().and_then(Value::as_array) {
        for item in arr {
            let (uid, display_name, avatar) = match item {
                Value::String(s) => {
                    let u = clean_uid(s);
                    (u.clone(), u, String::new())
                }
                Value::Number(n) => {
                    let u = n.to_string();
                    (u.clone(), u, String::new())
                }
                Value::Object(_) => {
                    let Some(u) = pick_str(item, &["id", "uid", "userId", "memberId"])
                        .map(|s| clean_uid(&s))
                        .filter(|s| !s.is_empty() && s != "0")
                    else {
                        continue;
                    };
                    let dpn = pick_str(
                        item,
                        &["dName", "dpn", "displayName", "display_name", "zaloName", "name"],
                    )
                    .unwrap_or_else(|| u.clone());
                    let avt = pick_str(item, &["avatar", "avt", "profile_avatar"])
                        .map(|s| normalize_avatar_url(&s))
                        .unwrap_or_default();
                    (u, dpn, avt)
                }
                _ => continue,
            };
            if uid.is_empty() || uid == "0" {
                continue;
            }
            if members.iter().any(|m: &GroupBlockedMemberDto| m.uid == uid) {
                continue;
            }
            members.push(GroupBlockedMemberDto {
                uid,
                display_name,
                avatar,
            });
        }
    }

    Ok(GroupBlockedMembersListDto { members, has_more })
}

/// Parse response from `GET {group}/api/group/link/ginfo` (`11824`).
pub fn parse_group_link_info_response(
    resp: &Value,
    clean_link: &str,
    my_uid: Option<&str>,
) -> Result<GroupLinkPreviewDto> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if matches!(code, 227 | 228) {
        anyhow::bail!("Liên kết mời không hợp lệ hoặc đã hết hạn");
    }
    check_group_error(resp, "Không thể xem thông tin nhóm từ liên kết")?;

    let data_owned = resp.get("data").and_then(unwrap_json_field).map(|d| {
        if let Some(inner) = d.get("data").and_then(unwrap_json_field) {
            if inner.is_object() {
                return inner;
            }
        }
        d
    });
    let data = data_owned.as_ref().unwrap_or(resp);
    let group_id = pick_str(data, &["groupId", "grid", "group_id", "id"])
        .map(|s| clean_group_id(&s).trim().to_string())
        .filter(|s| !s.is_empty() && s != "0")
        .unwrap_or_default();
    let name = pick_str(data, &["name", "groupName", "displayName"])
        .unwrap_or_else(|| format!("Nhóm {group_id}"));
    let avatar = pick_str(data, &["fullAvt", "avt", "avatar", "groupAvatar", "thumb"])
        .map(|u| normalize_avatar_url(&u))
        .unwrap_or_default();
    let desc = pick_str(data, &["desc", "description", "gdesc"]).unwrap_or_default();
    let creator_id = pick_str(data, &["creatorId", "creator_id"])
        .map(|s| clean_uid(&s))
        .unwrap_or_default();
    let current_mems_owned = data.get("currentMems").and_then(unwrap_json_field);
    let current_mems = current_mems_owned.as_ref().and_then(Value::as_array);
    let total_members = data
        .get("totalMember")
        .or_else(|| data.get("totalMembers"))
        .or_else(|| data.get("total_members"))
        .and_then(value_as_i64)
        .map(|n| n.max(0) as u32)
        .unwrap_or_else(|| current_mems.map(|a| a.len() as u32).unwrap_or(0));
    let has_more_members = data
        .get("hasMoreMember")
        .or_else(|| data.get("has_more_member"))
        .or_else(|| data.get("hasMoreMembers"))
        .or_else(|| data.get("has_more_members"))
        .and_then(value_as_bool)
        .unwrap_or(false);

    let explicit_is_member = data
        .get("isMember")
        .or_else(|| data.get("is_member"))
        .or_else(|| data.get("isJoined"))
        .and_then(value_as_bool);
    let is_member = explicit_is_member.unwrap_or_else(|| {
        let Some(clean_me) = my_uid
            .map(clean_uid)
            .filter(|s| !s.is_empty() && s != "0")
        else {
            return false;
        };
        if creator_id == clean_me {
            return true;
        }
        current_mems.is_some_and(|arr| {
            arr.iter().any(|entry| {
                pick_str(entry, &["id", "uid", "userId"])
                    .map(|s| clean_uid(&s))
                    .is_some_and(|uid| uid == clean_me)
            })
        })
    });
    let link = pick_str(data, &["link", "url"]).unwrap_or_else(|| clean_link.to_string());

    Ok(GroupLinkPreviewDto {
        group_id,
        name,
        avatar,
        desc,
        creator_id,
        total_members,
        has_more_members,
        is_member,
        link,
    })
}

/// Parse response from `GET {group}/api/group/link/join` (`11825`), mapping Zalo error codes
/// `0`, `240` (pending approval), `178` (already a member), and `227`/`228` (invalid/expired).
pub fn parse_join_group_by_link_response(resp: &Value) -> Result<GroupActionResultDto> {
    ensure_not_expired(resp)?;
    let data_owned = resp.get("data").and_then(unwrap_json_field);
    let data = data_owned.as_ref().unwrap_or(resp);
    let group_id = pick_str(data, &["groupId", "grid", "group_id", "id"])
        .map(|s| clean_group_id(&s).trim().to_string())
        .filter(|s| !s.is_empty() && s != "0")
        .unwrap_or_default();
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    match code {
        0 => Ok(GroupActionResultDto {
            ok: true,
            group_id,
            message: "Đã tham gia nhóm".to_string(),
        }),
        240 => Ok(GroupActionResultDto {
            ok: true,
            group_id,
            message: "Đã gửi yêu cầu tham gia, đang chờ trưởng/phó nhóm duyệt".to_string(),
        }),
        178 => Ok(GroupActionResultDto {
            ok: true,
            group_id,
            message: "Bạn đã là thành viên của nhóm này".to_string(),
        }),
        227 | 228 => Ok(GroupActionResultDto {
            ok: false,
            group_id,
            message: "Liên kết mời không hợp lệ hoặc đã hết hạn".to_string(),
        }),
        177 => Ok(GroupActionResultDto {
            ok: false,
            group_id,
            message: "Nhóm đã đạt giới hạn thành viên tối đa".to_string(),
        }),
        _ => {
            check_group_error(resp, "Không thể tham gia nhóm qua liên kết")?;
            Ok(GroupActionResultDto {
                ok: true,
                group_id,
                message: "Đã tham gia nhóm".to_string(),
            })
        }
    }
}

/// Transfer group ownership to another member (`POST {group}/api/group/change-owner`, `10063`).
pub async fn change_group_owner(
    session: &Session,
    group_id: &str,
    new_owner_id: &str,
) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_new_owner = clean_uid(new_owner_id);
    if clean_new_owner.is_empty() || clean_new_owner == "0" {
        anyhow::bail!("Mã người nhận quyền trưởng nhóm không hợp lệ");
    }
    let my_uid = clean_uid(&session.profile.uid);
    if !my_uid.is_empty() && clean_new_owner == my_uid {
        anyhow::bail!("Bạn đã là trưởng nhóm hiện tại");
    }
    let body = build_change_group_owner_body(clean_gid, &clean_new_owner, &session.imei);
    let resp = send_group_protocol_request(session, CHANGE_OWNER_SPEC, &body).await?;
    parse_group_action_response(&resp, clean_gid, "Không thể chuyển quyền trưởng nhóm")
}

/// Disperse (permanently dissolve) a group (`POST {group}/api/group/disperse`, `11832`).
pub async fn disperse_group(session: &Session, group_id: &str) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let body = build_disperse_group_body(clean_gid, &session.imei);
    let resp = send_group_protocol_request(session, DISPERSE_GROUP_SPEC, &body).await?;
    parse_group_action_response(&resp, clean_gid, "Không thể giải tán nhóm")
}

/// List blocked members of a group (`GET {group}/api/group/blockedmems/list`, `11811`).
pub async fn list_blocked_group_members(
    session: &Session,
    group_id: &str,
    page: u32,
) -> Result<GroupBlockedMembersListDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let body = build_blocked_group_members_list_body(clean_gid, page, &session.imei);
    let resp = send_group_protocol_request(session, BLOCKED_MEMBERS_LIST_SPEC, &body).await?;
    parse_blocked_group_members_response(&resp)
}

/// Add members to a group's blocked list (`GET {group}/api/group/blockedmems/add`, `11812`).
pub async fn add_blocked_group_members(
    session: &Session,
    group_id: &str,
    member_ids: &[String],
) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let my_uid = (!session.profile.uid.trim().is_empty()).then_some(session.profile.uid.as_str());
    let clean_members = clean_dedup_member_ids(member_ids, my_uid);
    if clean_members.is_empty() {
        anyhow::bail!("Vui lòng chọn ít nhất 1 thành viên");
    }
    let body = build_blocked_group_members_mutate_body(clean_gid, &clean_members);
    let resp = send_group_protocol_request(session, BLOCKED_MEMBERS_ADD_SPEC, &body).await?;
    parse_group_action_response(&resp, clean_gid, "Không thể chặn thành viên khỏi nhóm")
}

/// Remove members from a group's blocked list (`GET {group}/api/group/blockedmems/remove`, `11813`).
pub async fn remove_blocked_group_members(
    session: &Session,
    group_id: &str,
    member_ids: &[String],
) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_gid = clean_group_id(group_id).trim();
    if clean_gid.is_empty() || clean_gid == "0" {
        anyhow::bail!("Mã nhóm không hợp lệ");
    }
    let clean_members = clean_dedup_member_ids(member_ids, None);
    if clean_members.is_empty() {
        anyhow::bail!("Vui lòng chọn ít nhất 1 thành viên");
    }
    let body = build_blocked_group_members_mutate_body(clean_gid, &clean_members);
    let resp = send_group_protocol_request(session, BLOCKED_MEMBERS_REMOVE_SPEC, &body).await?;
    parse_group_action_response(&resp, clean_gid, "Không thể bỏ chặn thành viên khỏi nhóm")
}

/// Preview group metadata from an invite link (`GET {group}/api/group/link/ginfo`, `11824`).
pub async fn get_group_link_info(session: &Session, link: &str) -> Result<GroupLinkPreviewDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_link = validate_group_invite_link(link)?;
    let body = build_group_link_info_body(&clean_link);
    let resp = send_group_protocol_request(session, GROUP_LINK_GINFO_SPEC, &body).await?;
    let my_uid = (!session.profile.uid.trim().is_empty()).then_some(session.profile.uid.as_str());
    parse_group_link_info_response(&resp, &clean_link, my_uid)
}

/// Join a group using an invite link (`GET {group}/api/group/link/join`, `11825`).
pub async fn join_group_by_link(session: &Session, link: &str) -> Result<GroupActionResultDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_link = validate_group_invite_link(link)?;
    let body = build_join_group_by_link_body(&clean_link);
    let resp = send_group_protocol_request(session, GROUP_LINK_JOIN_SPEC, &body).await?;
    parse_join_group_by_link_response(&resp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::threads::build_group_details_from_info;
    use crate::session::SessionError;
    use chrono::TimeZone;
    use serde_json::Map;
    use std::collections::HashMap;

    #[test]
    fn parse_group_settings_handles_booleans_ints_strings_and_missing() {
        assert_eq!(parse_group_settings_from_info(&json!({})), None);
        assert_eq!(
            parse_group_settings_from_info(&json!({ "setting": null })),
            None
        );

        let info_ints = json!({
            "setting": {
                "blockName": 1,
                "signAdminMsg": 0,
                "setTopicOnly": 1,
                "enableMsgHistory": 1,
                "joinAppr": 1,
                "lockCreatePost": 0,
                "lockCreatePoll": 1,
                "lockSendMsg": 0,
                "lockViewMember": 1
            }
        });
        assert_eq!(
            parse_group_settings_from_info(&info_ints),
            Some(GroupSettingsDto {
                block_name: true,
                sign_admin_msg: false,
                set_topic_only: true,
                enable_msg_history: true,
                join_appr: true,
                lock_create_post: false,
                lock_create_poll: true,
                lock_send_msg: false,
                lock_view_member: true,
                ..Default::default()
            })
        );

        let info_bools = json!({
            "setting": {
                "blockName": false,
                "signAdminMsg": true,
                "setTopicOnly": "0",
                "enableMsgHistory": "true",
                "joinAppr": false,
                "lockCreatePost": true,
                "lockCreatePoll": false,
                "lockSendMsg": true,
                "lockViewMember": "0"
            }
        });
        assert_eq!(
            parse_group_settings_from_info(&info_bools),
            Some(GroupSettingsDto {
                block_name: false,
                sign_admin_msg: true,
                set_topic_only: false,
                enable_msg_history: true,
                join_appr: false,
                lock_create_post: true,
                lock_create_poll: false,
                lock_send_msg: true,
                lock_view_member: false,
                ..Default::default()
            })
        );

        // Also verify `build_group_details_from_info` wires `settings` cleanly.
        let details = build_group_details_from_info(
            &json!({
                "creatorId": "100",
                "adminIds": ["200"],
                "memVerList": ["100_0", "200_0"],
                "totalMember": 2,
                "setting": { "joinAppr": 1, "lockSendMsg": 1 }
            }),
            &Map::new(),
            "100",
            "Me",
            "",
            &HashMap::new(),
        );
        assert_eq!(
            details.settings,
            Some(GroupSettingsDto {
                join_appr: true,
                lock_send_msg: true,
                ..Default::default()
            })
        );
    }

    #[test]
    fn create_group_payload_and_response_parser_handle_sucess_members_typo() {
        let members = vec!["111".to_string(), "222".to_string()];
        let named = build_create_group_body(Some("  Nhóm Dự Án  "), &members, "imei-1", 1_700_000_000_000);
        assert_eq!(named["clientId"], 1_700_000_000_000_i64);
        assert_eq!(named["gname"], "Nhóm Dự Án");
        assert!(named["gdesc"].is_null());
        assert_eq!(named["members"], json!(["111", "222"]));
        assert_eq!(named["memberTypes"], json!([-1, -1]));
        assert!(named.get("membersTypes").is_none());
        assert_eq!(named["nameChanged"], 1);
        assert_eq!(named["createLink"], 1);
        assert_eq!(named["clientLang"], "vi");
        assert_eq!(named["imei"], "imei-1");
        assert_eq!(named["groupType"], 1);
        assert_eq!(named["zsource"], 601);
        assert_eq!(
            CREATE_GROUP_SPEC,
            (GroupProtocolMethod::Get, "api/group/create/v2")
        );

        let unnamed = build_create_group_body(Some("   "), &members, "imei-1", 1_700_000_000_123);
        assert_eq!(unnamed["gname"], "1700000000123");
        assert_eq!(unnamed["nameChanged"], 0);
        assert_eq!(unnamed["memberTypes"], json!([-1, -1]));
        assert!(unnamed.get("membersTypes").is_none());
        assert_eq!(unnamed["groupType"], 1);

        let resp_typo = json!({
            "error_code": 0,
            "error_message": "Successful.",
            "data": {
                "groupId": "g998877",
                "groupType": 1,
                "sucessMembers": ["111_0", "222"],
                "errorMembers": ["333_0"]
            }
        });
        let parsed = parse_create_group_response(&resp_typo).unwrap();
        assert_eq!(parsed.group_id, "998877");
        assert_eq!(parsed.group_type, 1);
        assert_eq!(parsed.success_members, vec!["111", "222"]);
        assert_eq!(parsed.error_members, vec!["333"]);
        assert!(!parsed.avatar_updated);
        assert_eq!(parsed.avatar_warning, None);

        // Fallback to correctly spelled `successMembers`.
        let resp_std = json!({
            "error_code": 0,
            "data": {
                "groupId": 554433,
                "groupType": 2,
                "successMembers": ["444"],
                "errorMembers": []
            }
        });
        let parsed_std = parse_create_group_response(&resp_std).unwrap();
        assert_eq!(parsed_std.group_id, "554433");
        assert_eq!(parsed_std.group_type, 2);
        assert_eq!(parsed_std.success_members, vec!["444"]);
        assert!(parsed_std.error_members.is_empty());
    }

    #[test]
    fn rename_group_validation_and_payload() {
        assert!(validate_group_name("").is_err());
        assert!(validate_group_name("   \t\n ").is_err());
        assert!(validate_group_name(&"a".repeat(101)).is_err());
        assert_eq!(validate_group_name(&"á".repeat(100)).unwrap().chars().count(), 100);

        let body = build_rename_group_body("12345", "Tên Mới", "imei-9");
        assert_eq!(
            body,
            json!({ "grid": "12345", "gname": "Tên Mới", "imei": "imei-9" })
        );
    }

    #[test]
    fn avatar_magic_validation_dimensions_and_client_id_format() {
        // Minimal valid 1x2 PNG header (24 bytes with IHDR).
        let mut png = Vec::new();
        png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        png.extend_from_slice(&[0, 0, 0, 13]); // IHDR length
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&320_u32.to_be_bytes());
        png.extend_from_slice(&240_u32.to_be_bytes());
        let (mime, w, h) = validate_group_avatar_bytes(&png).unwrap();
        assert_eq!(mime, "image/png");
        assert_eq!((w, h), (320, 240));

        // JPEG header without SOF marker falls back to (1080, 1080).
        let jpeg_min = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
        let (jmime, jw, jh) = validate_group_avatar_bytes(&jpeg_min).unwrap();
        assert_eq!(jmime, "image/jpeg");
        assert_eq!((jw, jh), (1080, 1080));

        // GIF89a 64x48.
        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&64_u16.to_le_bytes());
        gif.extend_from_slice(&48_u16.to_le_bytes());
        let (gmime, gw, gh) = validate_group_avatar_bytes(&gif).unwrap();
        assert_eq!(gmime, "image/gif");
        assert_eq!((gw, gh), (64, 48));

        // WebP header (12 bytes minimum -> fallback dims).
        let webp_min = b"RIFF\x00\x00\x00\x00WEBP";
        let (wmime, ww, wh) = validate_group_avatar_bytes(webp_min).unwrap();
        assert_eq!(wmime, "image/webp");
        assert_eq!((ww, wh), (1080, 1080));

        // Non-images & empty & oversized rejected.
        assert!(validate_group_avatar_bytes(&[]).is_err());
        assert!(validate_group_avatar_bytes(b"<svg xmlns='http://www.w3.org/2000/svg'/>").is_err());
        assert!(validate_group_avatar_bytes(b"%PDF-1.7").is_err());
        assert!(validate_group_avatar_bytes(b"hello world").is_err());

        // clientId format `g{clean_gid}{HH:MM DD/MM/YYYY}`.
        let dt = chrono::Utc.with_ymd_and_hms(2026, 12, 1, 9, 5, 33).unwrap();
        let client_id = format_avatar_client_id("778899", &dt);
        assert_eq!(client_id, "g77889909:05 01/12/2026");

        let params = build_change_group_avatar_params("778899", &client_id, "imei-a", 320, 240);
        assert_eq!(
            params,
            json!({
                "grid": "778899",
                "avatarSize": 120,
                "clientId": "g77889909:05 01/12/2026",
                "imei": "imei-a",
                "originWidth": 320,
                "originHeight": 240
            })
        );
    }

    #[test]
    fn deputy_and_settings_payloads_and_error_codes() {
        let deputy_body = build_group_deputy_body("555", &["101".into(), "102".into()], "imei-2");
        assert_eq!(
            deputy_body,
            json!({ "grid": "555", "members": ["101", "102"], "imei": "imei-2" })
        );

        let ok_deputy = parse_group_deputy_response(
            &json!({ "error_code": 0, "error_message": "OK" }),
            "555",
            &["101".into()],
            "err",
        )
        .unwrap();
        assert!(ok_deputy.ok);
        assert_eq!(ok_deputy.group_id, "555");
        assert_eq!(ok_deputy.member_ids, vec!["101"]);

        // Error 166 maps to friendly Vietnamese permission message.
        let err_166 = parse_group_action_response(
            &json!({ "error_code": 166, "error_message": "no permission" }),
            "555",
            "fallback",
        )
        .unwrap_err();
        assert!(err_166.to_string().contains("không có quyền quản trị"));
        assert!(err_166.to_string().contains("166"));

        // Session expired code 600 propagates as `SessionError::Expired`.
        let err_expired = parse_group_action_response(
            &json!({ "error_code": 600 }),
            "555",
            "fallback",
        )
        .unwrap_err();
        assert!(matches!(
            err_expired.downcast_ref::<SessionError>(),
            Some(SessionError::Expired { code: 600 })
        ));

        // Update settings payload must contain all 15 wire fields and preserve moderation fields.
        let settings = GroupSettingsDto {
            block_name: true,
            sign_admin_msg: false,
            set_topic_only: true,
            enable_msg_history: true,
            join_appr: true,
            lock_create_post: false,
            lock_create_poll: true,
            lock_send_msg: true,
            lock_view_member: false,
            bann_feature: 1,
            dirty_media: 1,
            ban_duration: 86400,
            blocked_members: vec!["555".into(), "666".into()],
        };
        let settings_body = build_update_group_settings_body("888", &settings, "imei-3");
        let obj_map = settings_body.as_object().unwrap();
        assert_eq!(obj_map.len(), 15);
        assert_eq!(settings_body["blockName"], 1);
        assert_eq!(settings_body["signAdminMsg"], 0);
        assert_eq!(settings_body["setTopicOnly"], 1);
        assert_eq!(settings_body["enableMsgHistory"], 1);
        assert_eq!(settings_body["joinAppr"], 1);
        assert_eq!(settings_body["lockCreatePost"], 0);
        assert_eq!(settings_body["lockCreatePoll"], 1);
        assert_eq!(settings_body["lockSendMsg"], 1);
        assert_eq!(settings_body["lockViewMember"], 0);
        assert_eq!(settings_body["bannFeature"], 1);
        assert_eq!(settings_body["dirtyMedia"], 1);
        assert_eq!(settings_body["banDuration"], 86400);
        assert_eq!(settings_body["blocked_members"], json!(["555", "666"]));
        assert_eq!(settings_body["grid"], "888");
        assert_eq!(settings_body["imei"], "imei-3");
    }

    #[test]
    fn pending_members_list_and_review_parsers_handle_status_codes() {
        let list_body = build_pending_group_members_body("777", "imei-4");
        assert_eq!(list_body, json!({ "grid": "777", "imei": "imei-4" }));

        let list_resp = json!({
            "error_code": 0,
            "data": {
                "time": 1_765_000_000_i64,
                "users": [
                    {
                        "uid": "1001_0",
                        "dpn": "Nguyễn An",
                        "avatar": "https://s120-ava-talk.zadn.vn/a.jpg"
                    },
                    {
                        "uid": "1002",
                        "displayName": "Trần Bình",
                        "avatar": "//s120-ava-talk.zadn.vn/default"
                    },
                    {
                        "uid": "1001",
                        "dpn": "Duplicate ignored"
                    }
                ]
            }
        });
        let list = parse_pending_group_members_response(&list_resp, "777").unwrap();
        assert_eq!(list.group_id, "777");
        assert_eq!(list.time, 1_765_000_000);
        assert_eq!(list.users.len(), 2);
        assert_eq!(list.users[0].uid, "1001");
        assert_eq!(list.users[0].display_name, "Nguyễn An");
        assert_eq!(list.users[0].avatar, "https://s120-ava-talk.zadn.vn/a.jpg");
        assert_eq!(list.users[1].uid, "1002");
        assert_eq!(list.users[1].display_name, "Trần Bình");
        assert_eq!(list.users[1].avatar, "");

        let review_body =
            build_review_pending_members_body("777", &["1001".into(), "1002".into()], true);
        assert_eq!(
            review_body,
            json!({ "grid": "777", "members": ["1001", "1002"], "isApprove": 1 })
        );
        let reject_body = build_review_pending_members_body("777", &["1001".into()], false);
        assert_eq!(reject_body["isApprove"], 0);

        let review_resp = json!({
            "error_code": 0,
            "data": {
                "1001": 0,
                "1002": 170,
                "1003": 178,
                "1004": 166
            }
        });
        let req_ids = vec![
            "1001".to_string(),
            "1002".to_string(),
            "1003".to_string(),
            "1004".to_string(),
        ];
        let reviewed =
            parse_review_pending_members_response(&review_resp, "777", &req_ids, true).unwrap();
        assert_eq!(reviewed.group_id, "777");
        assert!(reviewed.approved);
        assert_eq!(reviewed.items.len(), 4);
        assert!(reviewed.items[0].ok);
        assert_eq!(reviewed.items[0].status, 0);
        assert_eq!(reviewed.items[0].message, "OK");
        assert!(!reviewed.items[1].ok);
        assert_eq!(reviewed.items[1].status, 170);
        assert!(reviewed.items[1].message.contains("chờ duyệt"));
        assert!(!reviewed.items[2].ok);
        assert_eq!(reviewed.items[2].status, 178);
        assert!(reviewed.items[2].message.contains("thành viên nhóm"));
        assert!(!reviewed.items[3].ok);
        assert_eq!(reviewed.items[3].status, 166);
        assert!(reviewed.items[3].message.contains("quyền duyệt"));

        // Sibling numeric metadata keys (`time`, `error_code`, `ver`) must never bleed into `items`.
        let review_with_meta = json!({
            "error_code": 0,
            "data": {
                "time": 1_765_000_999_i64,
                "error_code": 0,
                "ver": 42,
                "1001_0": 0,
                "1002": 170
            }
        });
        let parsed_with_meta = parse_review_pending_members_response(
            &review_with_meta,
            "777",
            &["1001".to_string(), "1002".to_string()],
            true,
        )
        .unwrap();
        assert_eq!(parsed_with_meta.items.len(), 2);
        assert_eq!(parsed_with_meta.items[0].uid, "1001");
        assert!(parsed_with_meta.items[0].ok);
        assert_eq!(parsed_with_meta.items[1].uid, "1002");
        assert_eq!(parsed_with_meta.items[1].status, 170);

        // When `data` contains only metadata keys, synthesize OK for requested IDs without leaking metadata.
        let review_meta_only = json!({
            "error_code": 0,
            "data": {
                "time": 1_765_000_999_i64,
                "ver": 7
            }
        });
        let parsed_meta_only = parse_review_pending_members_response(
            &review_meta_only,
            "777",
            &["1001".to_string()],
            true,
        )
        .unwrap();
        assert_eq!(parsed_meta_only.items.len(), 1);
        assert_eq!(parsed_meta_only.items[0].uid, "1001");
        assert!(parsed_meta_only.items[0].ok);
    }

    #[test]
    fn group_link_payloads_and_response_parser() {
        assert_eq!(
            build_group_link_query_body("666", "imei-5"),
            json!({ "grid": "666", "imei": "imei-5" })
        );
        assert_eq!(build_disable_group_link_body("666"), json!({ "grid": "666" }));

        let enabled_resp = json!({
            "error_code": 0,
            "data": {
                "link": "https://zalo.me/g/teza123",
                "expiration_date": 1_800_000_000_i64,
                "enabled": 1
            }
        });
        let detail = parse_group_link_detail_response(&enabled_resp, "666", "err").unwrap();
        assert_eq!(detail.group_id, "666");
        assert!(detail.enabled);
        assert_eq!(detail.link, "https://zalo.me/g/teza123");
        assert_eq!(detail.expiration_date, 1_800_000_000);

        let disabled_resp = json!({
            "error_code": 0,
            "data": {
                "link": "",
                "expiration_date": 0,
                "enabled": 0
            }
        });
        let disabled = parse_group_link_detail_response(&disabled_resp, "666", "err").unwrap();
        assert!(!disabled.enabled);
        assert_eq!(disabled.link, "");
        assert_eq!(disabled.expiration_date, 0);

        let new_link_resp = json!({
            "error_code": 0,
            "data": {
                "link": "https://zalo.me/g/fresh999",
                "expiration_date": 1_800_001_000_i64
            }
        });
        let fresh = parse_group_link_detail_response(&new_link_resp, "666", "err").unwrap();
        assert!(fresh.enabled);
        assert_eq!(fresh.link, "https://zalo.me/g/fresh999");
    }

    #[test]
    fn group_invites_list_accept_reject_payloads_and_pending_review_parsing() {
        let list_body_0 = build_group_invites_list_body(0, None);
        assert_eq!(
            list_body_0,
            json!({
                "mpage": 1,
                "page": 0,
                "invPerPage": 20,
                "mcount": 10,
                "lastGroupId": null,
                "avatar_size": 160,
                "member_avatar_size": 160
            })
        );
        let list_body_1 = build_group_invites_list_body(1, Some("g998877"));
        assert_eq!(list_body_1["page"], 1);
        assert_eq!(list_body_1["lastGroupId"], "998877");

        assert_eq!(
            build_accept_group_invite_body("554433"),
            json!({ "grid": "554433", "lang": "vi" })
        );

        let reject_block =
            build_reject_group_invites_body(&["554433".into(), "667788".into()], true).unwrap();
        assert_eq!(reject_block["block"], 1);
        assert_eq!(
            reject_block["invitations"],
            r#"[{"grid":"554433"},{"grid":"667788"}]"#
        );
        let reject_no_block = build_reject_group_invites_body(&["554433".into()], false).unwrap();
        assert_eq!(reject_no_block["block"], 0);

        let resp = json!({
            "error_code": 0,
            "data": {
                "hasMore": true,
                "total": 12,
                "invitations": [
                    {
                        "type": 0,
                        "expiredTs": 1_800_000_000_i64,
                        "groupInfo": {
                            "groupId": "g112233",
                            "name": "Nhóm Kỹ Thuật",
                            "avt": "//s160-ava-grp-talk.zadn.vn/g1.jpg",
                            "creatorId": "5001",
                            "totalMember": 18
                        },
                        "inviterInfo": {
                            "id": "5002_0",
                            "dName": "Nguyễn Minh",
                            "avatar": "https://s160-ava-talk.zadn.vn/minh.jpg"
                        }
                    },
                    {
                        "type": 1,
                        "expiredTs": 1_800_000_500_000_i64,
                        "groupInfo": {
                            "groupId": "445566",
                            "name": "Cộng Đồng AI",
                            "avt": "",
                            "creatorId": "6001",
                            "totalMember": 250
                        },
                        "inviterInfo": {
                            "id": "6002",
                            "zaloName": "lan_ai",
                            "avatar": ""
                        }
                    }
                ]
            }
        });
        let parsed = parse_group_invites_response(&resp).unwrap();
        assert!(parsed.has_more);
        assert_eq!(parsed.total, 12);
        assert_eq!(parsed.last_group_id.as_deref(), Some("445566"));
        assert_eq!(parsed.invitations.len(), 2);

        assert_eq!(parsed.invitations[0].group_id, "112233");
        assert_eq!(parsed.invitations[0].name, "Nhóm Kỹ Thuật");
        assert_eq!(
            parsed.invitations[0].avatar,
            "https://s160-ava-grp-talk.zadn.vn/g1.jpg"
        );
        assert_eq!(parsed.invitations[0].creator_id, "5001");
        assert_eq!(parsed.invitations[0].total_members, 18);
        assert_eq!(parsed.invitations[0].inviter_id, "5002");
        assert_eq!(parsed.invitations[0].inviter_name, "Nguyễn Minh");
        assert_eq!(
            parsed.invitations[0].inviter_avatar,
            "https://s160-ava-talk.zadn.vn/minh.jpg"
        );
        assert_eq!(parsed.invitations[0].expired_ts, 1_800_000_000_000);
        assert_eq!(parsed.invitations[0].invite_type, 0);
        assert!(!parsed.invitations[0].is_pending_review);

        assert_eq!(parsed.invitations[1].group_id, "445566");
        assert_eq!(parsed.invitations[1].inviter_name, "lan_ai");
        assert_eq!(parsed.invitations[1].invite_type, 1);
        assert!(parsed.invitations[1].is_pending_review);
    }

    #[test]
    fn change_owner_and_disperse_payloads_and_specs() {
        assert_eq!(
            CHANGE_OWNER_SPEC,
            (GroupProtocolMethod::PostForm, "api/group/change-owner")
        );
        assert_eq!(
            DISPERSE_GROUP_SPEC,
            (GroupProtocolMethod::PostForm, "api/group/disperse")
        );

        let owner_body = build_change_group_owner_body("998877", "2002", "imei-owner");
        assert_eq!(
            owner_body,
            json!({
                "grid": "998877",
                "newAdminId": "2002",
                "imei": "imei-owner",
                "language": "vi"
            })
        );

        let disperse_body = build_disperse_group_body("998877", "imei-disperse");
        assert_eq!(
            disperse_body,
            json!({
                "imei": "imei-disperse",
                "grid": "998877"
            })
        );
    }

    #[test]
    fn blocked_members_list_add_remove_payloads_and_parser() {
        assert_eq!(
            BLOCKED_MEMBERS_LIST_SPEC,
            (GroupProtocolMethod::Get, "api/group/blockedmems/list")
        );
        assert_eq!(
            BLOCKED_MEMBERS_ADD_SPEC,
            (GroupProtocolMethod::Get, "api/group/blockedmems/add")
        );
        assert_eq!(
            BLOCKED_MEMBERS_REMOVE_SPEC,
            (GroupProtocolMethod::Get, "api/group/blockedmems/remove")
        );

        // Page 0 clamps to 1.
        let list_body_0 = build_blocked_group_members_list_body("554433", 0, "imei-blk");
        assert_eq!(
            list_body_0,
            json!({
                "grid": "554433",
                "page": 1,
                "count": 50,
                "imei": "imei-blk"
            })
        );
        let list_body_3 = build_blocked_group_members_list_body("554433", 3, "imei-blk");
        assert_eq!(list_body_3["page"], 3);

        let mutate_body =
            build_blocked_group_members_mutate_body("554433", &["101".into(), "102".into()]);
        assert_eq!(
            mutate_body,
            json!({
                "grid": "554433",
                "members": ["101", "102"]
            })
        );

        let resp = json!({
            "error_code": 0,
            "data": {
                "has_more": 1,
                "blocked_members": [
                    {
                        "id": "101_0",
                        "dName": "Nguyễn Spam",
                        "avatar": "//s120-ava-talk.zadn.vn/spam.jpg"
                    },
                    {
                        "uid": "102",
                        "displayName": "Trần Quảng Cáo",
                        "avatar": "https://s120-ava-talk.zadn.vn/default"
                    },
                    {
                        "id": "101",
                        "dName": "Duplicate"
                    },
                    "103_0"
                ]
            }
        });
        let parsed = parse_blocked_group_members_response(&resp).unwrap();
        assert!(parsed.has_more);
        assert_eq!(parsed.members.len(), 3);
        assert_eq!(parsed.members[0].uid, "101");
        assert_eq!(parsed.members[0].display_name, "Nguyễn Spam");
        assert_eq!(
            parsed.members[0].avatar,
            "https://s120-ava-talk.zadn.vn/spam.jpg"
        );
        assert_eq!(parsed.members[1].uid, "102");
        assert_eq!(parsed.members[1].display_name, "Trần Quảng Cáo");
        assert_eq!(parsed.members[1].avatar, "");
        assert_eq!(parsed.members[2].uid, "103");
        assert_eq!(parsed.members[2].display_name, "103");
    }

    #[test]
    fn group_invite_link_validation_preview_and_join_error_codes() {
        assert_eq!(
            GROUP_LINK_GINFO_SPEC,
            (GroupProtocolMethod::Get, "api/group/link/ginfo")
        );
        assert_eq!(
            GROUP_LINK_JOIN_SPEC,
            (GroupProtocolMethod::Get, "api/group/link/join")
        );

        assert_eq!(
            validate_group_invite_link("  https://zalo.me/g/teza_123-AB  ").unwrap(),
            "https://zalo.me/g/teza_123-AB"
        );
        assert_eq!(
            validate_group_invite_link("http://zaloapp.com/g/abc999").unwrap(),
            "http://zaloapp.com/g/abc999"
        );
        assert!(validate_group_invite_link("").is_err());
        assert!(validate_group_invite_link("https://evil.example/g/abc123").is_err());
        assert!(validate_group_invite_link("https://zalo.me/0912345678").is_err());
        assert!(validate_group_invite_link("https://zalo.me/g/").is_err());
        assert!(validate_group_invite_link("https://zalo.me/g/abc/extra").is_err());
        assert!(validate_group_invite_link("https://user:pass@zalo.me/g/abc").is_err());
        assert!(validate_group_invite_link("javascript:alert(1)").is_err());

        assert_eq!(
            build_group_link_info_body("https://zalo.me/g/teza123"),
            json!({
                "link": "https://zalo.me/g/teza123",
                "avatar_size": 160,
                "member_avatar_size": 160,
                "mpage": 1
            })
        );
        assert_eq!(
            build_join_group_by_link_body("https://zalo.me/g/teza123"),
            json!({
                "link": "https://zalo.me/g/teza123",
                "clientLang": "vi"
            })
        );

        let ginfo_resp = json!({
            "error_code": 0,
            "data": {
                "groupId": "g778899",
                "name": "Nhóm Công Nghệ",
                "fullAvt": "//s160-ava-grp-talk.zadn.vn/grp.jpg",
                "desc": "Thảo luận Rust & Tauri",
                "creatorId": "5001_0",
                "totalMember": 42,
                "hasMoreMember": 1,
                "currentMems": [
                    { "id": "5001", "dName": "Trưởng nhóm" },
                    { "id": "999_0", "dName": "Me" }
                ]
            }
        });
        let preview = parse_group_link_info_response(
            &ginfo_resp,
            "https://zalo.me/g/teza123",
            Some("999"),
        )
        .unwrap();
        assert_eq!(preview.group_id, "778899");
        assert_eq!(preview.name, "Nhóm Công Nghệ");
        assert_eq!(preview.avatar, "https://s160-ava-grp-talk.zadn.vn/grp.jpg");
        assert_eq!(preview.desc, "Thảo luận Rust & Tauri");
        assert_eq!(preview.creator_id, "5001");
        assert_eq!(preview.total_members, 42);
        assert!(preview.has_more_members);
        assert!(preview.is_member);
        assert_eq!(preview.link, "https://zalo.me/g/teza123");

        let ginfo_not_member = parse_group_link_info_response(
            &ginfo_resp,
            "https://zalo.me/g/teza123",
            Some("888"),
        )
        .unwrap();
        assert!(!ginfo_not_member.is_member);

        let ginfo_expired =
            parse_group_link_info_response(&json!({ "error_code": 227 }), "https://zalo.me/g/x", None)
                .unwrap_err();
        assert!(ginfo_expired.to_string().contains("không hợp lệ hoặc đã hết hạn"));

        // Join error code mapping: 0, 240, 178, 227, 228, and session expired 600.
        let join_ok = parse_join_group_by_link_response(&json!({
            "error_code": 0,
            "data": { "groupId": "g778899" }
        }))
        .unwrap();
        assert!(join_ok.ok);
        assert_eq!(join_ok.group_id, "778899");
        assert_eq!(join_ok.message, "Đã tham gia nhóm");

        let join_pending = parse_join_group_by_link_response(&json!({
            "error_code": 240,
            "data": { "groupId": "778899" }
        }))
        .unwrap();
        assert!(join_pending.ok);
        assert_eq!(
            join_pending.message,
            "Đã gửi yêu cầu tham gia, đang chờ trưởng/phó nhóm duyệt"
        );

        let join_already = parse_join_group_by_link_response(&json!({
            "error_code": 178,
            "data": { "groupId": "778899" }
        }))
        .unwrap();
        assert!(join_already.ok);
        assert_eq!(join_already.message, "Bạn đã là thành viên của nhóm này");

        let join_227 = parse_join_group_by_link_response(&json!({
            "error_code": 227
        }))
        .unwrap();
        assert!(!join_227.ok);
        assert_eq!(join_227.message, "Liên kết mời không hợp lệ hoặc đã hết hạn");

        let join_228 = parse_join_group_by_link_response(&json!({
            "error_code": 228
        }))
        .unwrap();
        assert!(!join_228.ok);
        assert_eq!(join_228.message, "Liên kết mời không hợp lệ hoặc đã hết hạn");

        let join_expired = parse_join_group_by_link_response(&json!({
            "error_code": 600
        }))
        .unwrap_err();
        assert!(matches!(
            join_expired.downcast_ref::<SessionError>(),
            Some(SessionError::Expired { code: 600 })
        ));
    }
}
