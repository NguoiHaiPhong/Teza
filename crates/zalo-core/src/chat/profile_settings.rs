use std::collections::HashMap;
use std::time::Duration;

use anyhow::{anyhow, bail, Result};
use chrono::NaiveDate;
use serde_json::{json, Map, Value};

use crate::chat::groups::validate_group_avatar_bytes;
use crate::chat::parser::pick_str;
use crate::chat::threads::{
    build_user_profile_dto, clean_uid, ensure_not_expired, get_protocol_hosts, is_expired_err,
    post_form_protocol_hosts, protocol_service_hosts, unwrap_data_str, unwrap_json_field,
    value_as_i64,
};
use crate::chat::{UserProfileDto, ZaloPrivacySettingsDto};
use crate::endpoints;
use crate::session::Session;

const PROFILE_ME_V2_ENDPOINT: &str = "api/social/profile/me-v2";
const PROFILE_UPDATE_ENDPOINT: &str = "api/social/profile/update";
const PROFILE_STATUS_ENDPOINT: &str = "api/social/profile/status";
const PROFILE_PING_ENDPOINT: &str = "api/social/profile/ping";
const PROFILE_DEACTIVE_ENDPOINT: &str = "api/social/profile/deactive";
const PROFILE_UPAVATAR_ENDPOINT: &str = "api/profile/upavatar";
const SETTING_ME_ENDPOINT: &str = "api/setting/me";
const SETTING_UPDATE_ENDPOINT: &str = "api/setting/update";

const MAX_DISPLAY_NAME_CHARS: usize = 60;
const MAX_STATUS_CHARS: usize = 200;

pub const PRIVACY_SETTING_KEYS: &[&str] = &[
    "view_birthday",
    "show_online_status",
    "display_seen_status",
    "receive_message",
    "accept_stranger_call",
    "add_friend_via_phone",
    "add_friend_via_qr",
    "add_friend_via_group",
    "add_friend_via_contact",
    "display_on_recommend_friend",
    "setting_show_stranger_msg_directly",
];

pub fn validate_profile_update(name: &str, gender: i32, dob: &str) -> Result<(String, i32, String)> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        bail!("Tên hiển thị không được để trống");
    }
    if trimmed_name.chars().count() > MAX_DISPLAY_NAME_CHARS {
        bail!("Tên hiển thị tối đa {MAX_DISPLAY_NAME_CHARS} ký tự");
    }
    if !matches!(gender, 0 | 1) {
        bail!("Giới tính không hợp lệ (chỉ chấp nhận 0 = Nam, 1 = Nữ)");
    }
    let trimmed_dob = dob.trim();
    if trimmed_dob.len() != 10
        || NaiveDate::parse_from_str(trimmed_dob, "%Y-%m-%d").is_err()
    {
        bail!("Ngày sinh không hợp lệ, vui lòng nhập theo định dạng YYYY-MM-DD");
    }
    Ok((trimmed_name.to_string(), gender, trimmed_dob.to_string()))
}

pub fn build_profile_update_payload(name: &str, gender: i32, dob: &str) -> Result<Value> {
    let (clean_name, valid_gender, clean_dob) = validate_profile_update(name, gender, dob)?;
    Ok(json!({
        "name": clean_name,
        "gender": valid_gender,
        "dob": clean_dob,
        "language": "vi",
    }))
}

pub fn build_profile_status_payload(status: &str) -> Result<Value> {
    let trimmed = status.trim();
    if trimmed.chars().count() > MAX_STATUS_CHARS {
        bail!("Tiểu sử tối đa {MAX_STATUS_CHARS} ký tự");
    }
    Ok(json!({ "status": trimmed }))
}

pub fn build_active_status_payload(active: bool, imei: &str) -> Value {
    json!({
        "status": if active { 1 } else { 0 },
        "imei": imei,
    })
}

pub fn parse_active_status_response(resp: &Value) -> Result<bool> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let msg = pick_str(resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("Không thể cập nhật trạng thái hoạt động (mã {code})"));
        bail!("{msg}");
    }
    let data = resp
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or_else(|| resp.clone());
    let status = data
        .get("status")
        .and_then(|v| {
            v.as_bool()
                .or_else(|| v.as_i64().map(|n| n != 0))
                .or_else(|| v.as_str().map(|s| matches!(s.trim().to_ascii_lowercase().as_str(), "1" | "true")))
        })
        .unwrap_or(true);
    Ok(status)
}

pub fn build_profile_upavatar_params(
    width: u32,
    height: u32,
    size_bytes: usize,
    client_id: i64,
) -> Value {
    let meta = json!({
        "origin": {
            "width": width,
            "height": height,
        },
        "processed": {
            "width": width,
            "height": height,
            "size": size_bytes,
        },
    });
    json!({
        "avatarSize": 160,
        "clientId": client_id,
        "language": "vi",
        "metaData": meta.to_string(),
    })
}

pub fn validate_privacy_setting_key(key: &str) -> Result<&'static str> {
    let trimmed = key.trim();
    PRIVACY_SETTING_KEYS
        .iter()
        .copied()
        .find(|&allowed| allowed == trimmed)
        .ok_or_else(|| anyhow!("Khóa cài đặt quyền riêng tư không được hỗ trợ: {trimmed}"))
}

pub fn build_privacy_settings_get_url(auth_host: &str, common_params: &str) -> String {
    format!(
        "{}/{}?{}",
        auth_host.trim_end_matches('/'),
        SETTING_ME_ENDPOINT,
        common_params
    )
}

pub fn build_privacy_settings_update_url(
    auth_host: &str,
    common_params: &str,
    encoded_params: &str,
) -> String {
    format!(
        "{}/{}?{}&params={}",
        auth_host.trim_end_matches('/'),
        SETTING_UPDATE_ENDPOINT,
        common_params,
        encoded_params
    )
}

pub fn build_privacy_setting_update_payload(key: &str, value: i32) -> Result<Value> {
    let allowed_key = validate_privacy_setting_key(key)?;
    let mut obj = Map::new();
    obj.insert(allowed_key.to_string(), json!(value));
    Ok(Value::Object(obj))
}

fn apply_privacy_map_to_dto(dto: &mut ZaloPrivacySettingsDto, map: &HashMap<String, i32>) {
    for (k, &v) in map {
        dto.raw.insert(k.clone(), v);
        match k.as_str() {
            "view_birthday" => dto.view_birthday = v,
            "show_online_status" => dto.show_online_status = v,
            "display_seen_status" => dto.display_seen_status = v,
            "receive_message" => dto.receive_message = v,
            "accept_stranger_call" => dto.accept_stranger_call = v,
            "add_friend_via_phone" => dto.add_friend_via_phone = v,
            "add_friend_via_qr" => dto.add_friend_via_qr = v,
            "add_friend_via_group" => dto.add_friend_via_group = v,
            "add_friend_via_contact" => dto.add_friend_via_contact = v,
            "display_on_recommend_friend" => dto.display_on_recommend_friend = v,
            "setting_show_stranger_msg_directly" => dto.setting_show_stranger_msg_directly = v,
            _ => {}
        }
    }
}

pub fn parse_privacy_settings_map(resp: &Value) -> Result<ZaloPrivacySettingsDto> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let msg = pick_str(resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("Không thể tải cài đặt quyền riêng tư (mã {code})"));
        bail!("{msg}");
    }
    let root = resp
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or_else(|| resp.clone());
    let mut raw_map = HashMap::new();
    if let Some(obj) = root.as_object() {
        for (k, v) in obj {
            if let Some(n) = value_as_i64(v) {
                raw_map.insert(k.clone(), n as i32);
            } else if let Some(b) = v.as_bool() {
                raw_map.insert(k.clone(), if b { 1 } else { 0 });
            }
        }
    }
    let mut dto = ZaloPrivacySettingsDto::default();
    apply_privacy_map_to_dto(&mut dto, &raw_map);
    Ok(dto)
}

pub fn merge_privacy_settings(dto: &mut ZaloPrivacySettingsDto, updates: &HashMap<String, i32>) {
    apply_privacy_map_to_dto(dto, updates);
}

pub fn parse_self_profile_me_v2_response(
    dec: &Value,
    fallback_uid: &str,
    fallback_display_name: &str,
    fallback_avatar: &str,
) -> Result<UserProfileDto> {
    ensure_not_expired(dec)?;
    let code = dec.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let msg = pick_str(dec, &["error_message", "message"])
            .unwrap_or_else(|| format!("Không thể tải hồ sơ cá nhân (mã {code})"));
        bail!("{msg}");
    }
    let data = dec
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or_else(|| dec.clone());
    let profile_node = data
        .get("profile")
        .and_then(unwrap_json_field)
        .filter(|v| v.is_object())
        .unwrap_or(data);
    let uid = pick_str(&profile_node, &["userId", "uid", "id"])
        .map(|s| clean_uid(&s))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| clean_uid(fallback_uid));
    let known = HashMap::new();
    let mut dto = build_user_profile_dto(
        &uid,
        Some(&profile_node),
        &uid,
        fallback_display_name,
        fallback_avatar,
        &known,
    );
    dto.is_self = true;
    Ok(dto)
}

pub async fn fetch_self_profile_me_v2(session: &Session) -> Result<UserProfileDto> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let body = json!({
        "avatar_size": 240,
        "imei": session.imei,
    });
    let encoded = session.encoded_params(&body)?;
    let common = session.common_params();
    let mut hosts = protocol_service_hosts(session, "profile");
    for extra in [
        "https://profile-wpa.zaloapp.com",
        "https://tt-profile-wpa.chat.zalo.me",
    ] {
        if !hosts.iter().any(|h| h == extra) {
            hosts.push(extra.to_string());
        }
    }

    let mut last_err = anyhow!("Không thể tải thông tin tài khoản (me-v2)");
    for host in &hosts {
        let url = format!(
            "{}/{}?{}&params={}&os=8",
            host.trim_end_matches('/'),
            PROFILE_ME_V2_ENDPOINT,
            common,
            encoded
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                match parse_self_profile_me_v2_response(
                    &dec,
                    &session.profile.uid,
                    &session.profile.display_name,
                    &session.profile.avatar,
                ) {
                    Ok(dto) => return Ok(dto),
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(e) => last_err = e,
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

pub async fn update_self_profile(
    session: &Session,
    name: &str,
    gender: i32,
    dob: &str,
) -> Result<()> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let payload = build_profile_update_payload(name, gender, dob)?;
    let resp =
        post_form_protocol_hosts(session, "profile", PROFILE_UPDATE_ENDPOINT, &payload).await?;
    ensure_not_expired(&resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let msg = pick_str(&resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("Không thể cập nhật thông tin cá nhân (mã {code})"));
        bail!("{msg}");
    }
    Ok(())
}

pub async fn update_active_status(session: &Session, active: bool) -> Result<bool> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let endpoint = if active {
        PROFILE_PING_ENDPOINT
    } else {
        PROFILE_DEACTIVE_ENDPOINT
    };
    let payload = build_active_status_payload(active, &session.imei);
    let resp = get_protocol_hosts(session, "profile", endpoint, &payload).await?;
    parse_active_status_response(&resp)
}

pub async fn ping_active_status(session: &Session) -> Result<bool> {
    update_active_status(session, true).await
}

pub async fn deactivate_active_status(session: &Session) -> Result<bool> {
    update_active_status(session, false).await
}

pub async fn update_self_status(session: &Session, status: &str) -> Result<()> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let payload = build_profile_status_payload(status)?;
    let resp =
        post_form_protocol_hosts(session, "profile", PROFILE_STATUS_ENDPOINT, &payload).await?;
    ensure_not_expired(&resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let msg = pick_str(&resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("Không thể cập nhật tiểu sử (mã {code})"));
        bail!("{msg}");
    }
    Ok(())
}

pub async fn upload_self_avatar(
    session: &Session,
    file_name: &str,
    bytes: &[u8],
) -> Result<UserProfileDto> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let (mime, width, height) = validate_group_avatar_bytes(bytes)?;
    let safe_name = {
        let trimmed = file_name.trim();
        if trimmed.is_empty() {
            match mime {
                "image/png" => "avatar.png",
                "image/webp" => "avatar.webp",
                "image/gif" => "avatar.gif",
                _ => "avatar.jpg",
            }
        } else {
            trimmed
        }
    };
    let client_id = chrono::Utc::now().timestamp_millis();
    let params_val = build_profile_upavatar_params(width, height, bytes.len(), client_id);
    let encoded = session.encoded_params(&params_val)?;
    let common = session.common_params();

    let mut hosts = protocol_service_hosts(session, "file");
    for extra in protocol_service_hosts(session, "up_file") {
        if !hosts.iter().any(|h| h == &extra) {
            hosts.push(extra);
        }
    }
    if hosts.is_empty() {
        bail!("Không có máy chủ tải ảnh khả dụng để cập nhật ảnh đại diện");
    }

    let mut last_err = anyhow!("Không thể tải lên ảnh đại diện");
    let mut uploaded = false;
    for host in &hosts {
        let url = format!(
            "{}/{}?{}&params={}",
            host.trim_end_matches('/'),
            PROFILE_UPAVATAR_ENDPOINT,
            common,
            encoded
        );
        match session
            .post_multipart(&url, "fileContent", safe_name, mime, bytes)
            .await
        {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                let code = dec.get("error_code").and_then(value_as_i64).unwrap_or(0);
                if code == 0 {
                    uploaded = true;
                    break;
                }
                let msg = pick_str(&dec, &["error_message", "message"])
                    .unwrap_or_else(|| format!("Tải ảnh đại diện thất bại (mã {code})"));
                last_err = anyhow!("{msg}");
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = e,
        }
    }
    if !uploaded {
        return Err(last_err);
    }

    tokio::time::sleep(Duration::from_millis(500)).await;
    fetch_self_profile_me_v2(session).await
}

fn privacy_auth_hosts(session: &Session) -> Vec<String> {
    let mut hosts = Vec::new();
    let primary = endpoints::AUTH.trim_end_matches('/');
    hosts.push(primary.to_string());
    let sess_auth = session.domains.auth.trim().trim_end_matches('/');
    if !sess_auth.is_empty() && !hosts.iter().any(|h| h == sess_auth) {
        hosts.push(sess_auth.to_string());
    }
    hosts
}

pub async fn get_privacy_settings(session: &Session) -> Result<ZaloPrivacySettingsDto> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let common = session.common_params();
    let hosts = privacy_auth_hosts(session);
    let mut last_err = anyhow!("Không thể tải cài đặt quyền riêng tư Zalo");
    for host in &hosts {
        let url = build_privacy_settings_get_url(host, &common);
        match session.get_json(&url).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                return parse_privacy_settings_map(&dec);
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

pub async fn update_privacy_setting(session: &Session, key: &str, value: i32) -> Result<()> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let payload = build_privacy_setting_update_payload(key, value)?;
    let encoded = session.encoded_params(&payload)?;
    let common = session.common_params();
    let hosts = privacy_auth_hosts(session);
    let mut last_err = anyhow!("Không thể cập nhật cài đặt quyền riêng tư Zalo");
    for host in &hosts {
        let url = build_privacy_settings_update_url(host, &common, &encoded);
        match session.get_json(&url).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                let code = dec.get("error_code").and_then(value_as_i64).unwrap_or(0);
                if code == 0 {
                    return Ok(());
                }
                let msg = pick_str(&dec, &["error_message", "message"]).unwrap_or_else(|| {
                    format!("Cập nhật cài đặt quyền riêng tư thất bại (mã {code})")
                });
                bail!("{msg}");
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_profile_update_checks_name_gender_and_iso_dob() {
        let p = build_profile_update_payload("  Nguyen Van A  ", 0, "1995-08-20").unwrap();
        assert_eq!(p["name"], "Nguyen Van A");
        assert_eq!(p["gender"], 0);
        assert_eq!(p["dob"], "1995-08-20");
        assert_eq!(p["language"], "vi");

        assert!(validate_profile_update("   ", 0, "1995-08-20").is_err());
        assert!(validate_profile_update("Alice", 2, "1995-08-20").is_err());
        assert!(validate_profile_update("Alice", 1, "20/08/1995").is_err());
        assert!(validate_profile_update("Alice", 1, "1995-02-30").is_err());
    }

    #[test]
    fn build_profile_upavatar_params_encodes_metadata_json_string() {
        let val = build_profile_upavatar_params(800, 600, 123_456, 1_770_000_000_000);
        assert_eq!(val["avatarSize"], 160);
        assert_eq!(val["clientId"], 1_770_000_000_000i64);
        assert_eq!(val["language"], "vi");
        let meta_str = val["metaData"].as_str().expect("metaData string");
        let meta: Value = serde_json::from_str(meta_str).unwrap();
        assert_eq!(meta["origin"]["width"], 800);
        assert_eq!(meta["origin"]["height"], 600);
        assert_eq!(meta["processed"]["width"], 800);
        assert_eq!(meta["processed"]["height"], 600);
        assert_eq!(meta["processed"]["size"], 123_456);
    }

    #[test]
    fn privacy_setting_allowlist_and_auth_domain_urls() {
        for &k in PRIVACY_SETTING_KEYS {
            assert_eq!(validate_privacy_setting_key(k).unwrap(), k);
            let payload = build_privacy_setting_update_payload(k, 1).unwrap();
            assert_eq!(payload[k], 1);
        }
        assert!(validate_privacy_setting_key("evil_unknown_key").is_err());
        assert!(validate_privacy_setting_key("setting_2FA_status").is_err());

        let get_url =
            build_privacy_settings_get_url(endpoints::AUTH, "zpw_ver=697&zpw_type=30");
        assert_eq!(
            get_url,
            "https://wpa.zaloapp.com/api/setting/me?zpw_ver=697&zpw_type=30"
        );
        assert!(!get_url.contains("params="));

        let upd_url = build_privacy_settings_update_url(
            endpoints::AUTH,
            "zpw_ver=697&zpw_type=30",
            "ENC_SET",
        );
        assert_eq!(
            upd_url,
            "https://wpa.zaloapp.com/api/setting/update?zpw_ver=697&zpw_type=30&params=ENC_SET"
        );
    }

    #[test]
    fn parse_and_merge_privacy_settings_populates_typed_fields_and_raw() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "view_birthday": 2,
                "show_online_status": 1,
                "display_seen_status": 0,
                "receive_message": 1,
                "accept_stranger_call": 4,
                "add_friend_via_phone": 1,
                "add_friend_via_qr": 1,
                "add_friend_via_group": 0,
                "add_friend_via_contact": 1,
                "display_on_recommend_friend": 0,
                "setting_show_stranger_msg_directly": 1,
                "extra_server_flag": 99
            }
        });
        let mut dto = parse_privacy_settings_map(&resp).unwrap();
        assert_eq!(dto.view_birthday, 2);
        assert_eq!(dto.show_online_status, 1);
        assert_eq!(dto.display_seen_status, 0);
        assert_eq!(dto.accept_stranger_call, 4);
        assert_eq!(dto.add_friend_via_group, 0);
        assert_eq!(dto.setting_show_stranger_msg_directly, 1);
        assert_eq!(dto.raw.get("extra_server_flag"), Some(&99));

        let mut delta = HashMap::new();
        delta.insert("show_online_status".to_string(), 0);
        merge_privacy_settings(&mut dto, &delta);
        assert_eq!(dto.show_online_status, 0);
        assert_eq!(dto.raw.get("show_online_status"), Some(&0));
    }

    #[test]
    fn parse_self_profile_me_v2_response_unwraps_nested_data_profile_and_flat_fallback() {
        let nested_resp = json!({
            "error_code": 0,
            "data": {
                "profile": {
                    "userId": "888777",
                    "displayName": "Nguyễn Minh",
                    "zaloName": "Minh Nguyen",
                    "gender": 1,
                    "dob": 808_419_600_i64,
                    "sdob": "**/**/****",
                    "avatar": "https://s120-ava-talk.zadn.vn/new_avatar.jpg",
                    "bgavatar": "https://cover-talk.zadn.vn/cover.jpg",
                    "status": "Đang làm việc"
                }
            }
        });
        let dto = parse_self_profile_me_v2_response(
            &nested_resp,
            "888777",
            "Stale Name",
            "https://s120-ava-talk.zadn.vn/stale.jpg",
        )
        .unwrap();
        assert!(dto.is_self);
        assert_eq!(dto.uid, "888777");
        assert_eq!(dto.display_name, "Nguyễn Minh");
        assert_eq!(dto.zalo_name, "Minh Nguyen");
        assert_eq!(dto.gender, Some(1));
        assert_eq!(dto.sdob, "15/08/1995");
        assert_eq!(dto.avatar, "https://s120-ava-talk.zadn.vn/new_avatar.jpg");
        assert_eq!(dto.cover, "https://cover-talk.zadn.vn/cover.jpg");
        assert_eq!(dto.status, "Đang làm việc");

        let flat_resp = json!({
            "error_code": 0,
            "data": {
                "userId": "999000",
                "displayName": "Flat User",
                "gender": 0,
                "sdob": "20/05/1990",
                "avatar": "https://s120-ava-talk.zadn.vn/flat.jpg",
                "status": "Hello"
            }
        });
        let flat_dto = parse_self_profile_me_v2_response(&flat_resp, "999000", "", "").unwrap();
        assert!(flat_dto.is_self);
        assert_eq!(flat_dto.uid, "999000");
        assert_eq!(flat_dto.display_name, "Flat User");
        assert_eq!(flat_dto.gender, Some(0));
        assert_eq!(flat_dto.sdob, "20/05/1990");
        assert_eq!(flat_dto.status, "Hello");

        let err_resp = json!({ "error_code": 500, "error_message": "Server busy" });
        assert!(parse_self_profile_me_v2_response(&err_resp, "888777", "", "").is_err());
    }

    #[test]
    fn active_status_payload_and_response_parser_work() {
        let ping_body = build_active_status_payload(true, "imei-123");
        assert_eq!(ping_body, json!({ "status": 1, "imei": "imei-123" }));

        let deactive_body = build_active_status_payload(false, "imei-123");
        assert_eq!(deactive_body, json!({ "status": 0, "imei": "imei-123" }));

        let ok_resp = json!({ "error_code": 0, "data": { "status": true } });
        assert!(parse_active_status_response(&ok_resp).unwrap());

        let false_resp = json!({ "error_code": 0, "data": { "status": false } });
        assert!(!parse_active_status_response(&false_resp).unwrap());

        let err_resp = json!({ "error_code": 112, "error_message": "Denied" });
        assert!(parse_active_status_response(&err_resp).is_err());
    }
}
