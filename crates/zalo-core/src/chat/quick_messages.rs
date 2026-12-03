//! Zalo Quick Messages (`/shortcut`) CRUD protocol (`12025`, `12029`, `12026`, `12032`)
//! and persistent photo upload (`12036` -> `POST {file}/api/product/upload/photo`).

use anyhow::{anyhow, bail, Result};
use serde_json::{json, Map, Value};

use crate::chat::groups::validate_group_avatar_bytes;
use crate::chat::messaging::next_client_id;
use crate::chat::parser::{normalize_media_url, normalize_ts_ms, pick_str};
use crate::chat::threads::{
    ensure_not_expired, is_expired_err, protocol_service_hosts, unwrap_data_str, unwrap_json_field,
    value_as_i64,
};
use crate::chat::{QuickMessageItemDto, QuickMessageListDto, QuickMessageMediaItemDto};
use crate::session::Session;

pub const MAX_QUICK_MESSAGES: usize = 50;
pub const MAX_QUICK_MESSAGE_KEYWORD_CHARS: usize = 20;
pub const MAX_QUICK_MESSAGE_BODY_CHARS: usize = 2800;
pub const MAX_QUICK_MESSAGE_PHOTO_BYTES: usize = 10 * 1024 * 1024;

const QUICK_MESSAGE_LIST_ENDPOINT: &str = "api/quickmessage/list";
const QUICK_MESSAGE_CREATE_ENDPOINT: &str = "api/quickmessage/create";
const QUICK_MESSAGE_UPDATE_ENDPOINT: &str = "api/quickmessage/update";
const QUICK_MESSAGE_DELETE_ENDPOINT: &str = "api/quickmessage/delete";
const PRODUCT_UPLOAD_PHOTO_ENDPOINT: &str = "api/product/upload/photo";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QuickMessagesFetchOutcome {
    Updated(QuickMessageListDto),
    UpToDate,
}

/// Normalize and validate a quick-message shortcut keyword:
/// strips any leading `/`, trims whitespace, and enforces 1..=20 Unicode scalar values.
pub fn normalize_and_validate_keyword(raw: &str) -> Result<String> {
    let trimmed = raw.trim().trim_start_matches('/').trim();
    if trimmed.is_empty() {
        bail!("Từ khóa tin nhắn nhanh không được để trống");
    }
    if trimmed.chars().count() > MAX_QUICK_MESSAGE_KEYWORD_CHARS {
        bail!("Từ khóa tin nhắn nhanh tối đa {MAX_QUICK_MESSAGE_KEYWORD_CHARS} ký tự");
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        bail!("Từ khóa tin nhắn nhanh không được chứa khoảng trắng hoặc ký tự điều khiển");
    }
    Ok(trimmed.to_string())
}

/// Validate a quick-message body text (`<= 2800` chars, non-empty unless media is attached).
pub fn validate_quick_message_body(raw: &str, has_media: bool) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() && !has_media {
        bail!("Nội dung tin nhắn nhanh không được để trống khi không đính kèm ảnh");
    }
    if trimmed.chars().count() > MAX_QUICK_MESSAGE_BODY_CHARS {
        bail!("Nội dung tin nhắn nhanh tối đa {MAX_QUICK_MESSAGE_BODY_CHARS} ký tự");
    }
    Ok(trimmed.to_string())
}

fn quick_message_hosts(session: &Session) -> Result<Vec<String>> {
    let hosts = protocol_service_hosts(session, "quick_message");
    if hosts.is_empty() {
        bail!(
            "Chưa có địa chỉ máy chủ tin nhắn nhanh (quick_message). Vui lòng thử làm mới phiên đăng nhập."
        );
    }
    Ok(hosts)
}

async fn get_quick_message_hosts(session: &Session, path: &str, body: &Value) -> Result<Value> {
    let hosts = quick_message_hosts(session)?;
    let params = session.encoded_params(body)?;
    let common = session.common_params();
    let clean_path = path.trim_start_matches('/');
    let mut last_err = anyhow!("Không có máy chủ khả dụng cho {clean_path}");
    for host in &hosts {
        let url = format!(
            "{}/{}?{}&params={}",
            host.trim_end_matches('/'),
            clean_path,
            common,
            params
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let dec = unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                ensure_not_expired(&dec)?;
                if dec.is_object() {
                    return Ok(dec);
                }
                last_err = anyhow!("Phản hồi không hợp lệ từ máy chủ cho {clean_path}");
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

fn format_quick_message_api_error(resp: &Value, default_msg: &str) -> anyhow::Error {
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code == 820 {
        return anyhow!("Từ khóa tin nhắn nhanh đã tồn tại (mã 820). Vui lòng chọn phím tắt khác.");
    }
    if code == 212 {
        return anyhow!("Không tìm thấy mẫu tin nhắn nhanh (mã 212).");
    }
    if let Some(raw_msg) = pick_str(resp, &["error_message", "message"]) {
        if let Ok(parsed) = serde_json::from_str::<Value>(&raw_msg) {
            if let Some(vi) = pick_str(&parsed, &["vi", "en"]) {
                return anyhow!("{vi}");
            }
        }
        return anyhow!("{raw_msg}");
    }
    anyhow!("{default_msg} (mã {code})")
}

pub fn parse_quick_message_media_item(val: &Value) -> QuickMessageMediaItemDto {
    let media_type = val.get("type").and_then(value_as_i64).unwrap_or(0) as i32;
    let photo_id = val
        .get("photoId")
        .or_else(|| val.get("photo_id"))
        .and_then(value_as_i64)
        .filter(|&n| n > 0);
    let title = pick_str(val, &["title"]).unwrap_or_default();
    let width = val
        .get("width")
        .and_then(value_as_i64)
        .map(|n| n.max(0) as u32)
        .unwrap_or(0);
    let height = val
        .get("height")
        .and_then(value_as_i64)
        .map(|n| n.max(0) as u32)
        .unwrap_or(0);
    let thumb_url = pick_str(val, &["thumbUrl", "thumb_url", "previewThumb", "preview_thumb"])
        .map(|u| normalize_media_url(&u))
        .unwrap_or_default();
    let preview_thumb = pick_str(val, &["previewThumb", "preview_thumb", "thumbUrl", "thumb_url"])
        .map(|u| normalize_media_url(&u))
        .unwrap_or_else(|| thumb_url.clone());
    let normal_url = pick_str(val, &["normalUrl", "normal_url", "fileUrl", "rawUrl", "raw_url"])
        .map(|u| normalize_media_url(&u))
        .unwrap_or_default();
    let hd_url = pick_str(val, &["hdUrl", "hd_url", "rawUrl", "raw_url", "normalUrl", "normal_url"])
        .map(|u| normalize_media_url(&u))
        .unwrap_or_else(|| normal_url.clone());
    let raw_url = pick_str(val, &["rawUrl", "raw_url", "hdUrl", "hd_url", "normalUrl", "normal_url"])
        .map(|u| normalize_media_url(&u))
        .unwrap_or_else(|| {
            if !hd_url.is_empty() {
                hd_url.clone()
            } else {
                normal_url.clone()
            }
        });
    QuickMessageMediaItemDto {
        media_type,
        photo_id,
        title,
        width,
        height,
        preview_thumb,
        raw_url,
        thumb_url,
        normal_url,
        hd_url,
    }
}

pub fn parse_quick_message_item(val: &Value) -> Option<QuickMessageItemDto> {
    let id = val
        .get("id")
        .or_else(|| val.get("itemId"))
        .or_else(|| val.get("item_id"))
        .and_then(value_as_i64)?;
    let keyword = pick_str(val, &["keyword"])
        .map(|s| s.trim().trim_start_matches('/').trim().to_string())
        .unwrap_or_default();
    let message_obj = val.get("message").and_then(unwrap_json_field);
    let title = message_obj
        .as_ref()
        .and_then(|m| pick_str(m, &["title"]))
        .or_else(|| pick_str(val, &["title"]))
        .unwrap_or_default();
    let msg_type = val
        .get("type")
        .or_else(|| val.get("msgType"))
        .or_else(|| val.get("msg_type"))
        .and_then(value_as_i64)
        .unwrap_or(0) as i32;
    let created_time = val
        .get("createdTime")
        .or_else(|| val.get("created_time"))
        .and_then(value_as_i64)
        .map(normalize_ts_ms)
        .unwrap_or(0);
    let last_modified = val
        .get("lastModified")
        .or_else(|| val.get("last_modified"))
        .and_then(value_as_i64)
        .map(normalize_ts_ms)
        .unwrap_or(created_time);

    let mut media_items = Vec::new();
    if let Some(media_val) = val.get("media").and_then(unwrap_json_field) {
        if let Some(arr) = media_val.get("items").and_then(Value::as_array) {
            for m in arr {
                media_items.push(parse_quick_message_media_item(m));
            }
        } else if let Some(arr) = media_val.as_array() {
            for m in arr {
                media_items.push(parse_quick_message_media_item(m));
            }
        }
    }

    Some(QuickMessageItemDto {
        id,
        keyword,
        title,
        msg_type: if !media_items.is_empty() && msg_type == 0 {
            1
        } else {
            msg_type
        },
        created_time,
        last_modified,
        media_items,
    })
}

fn serialize_quick_message_media_payload(media_items: &[QuickMessageMediaItemDto]) -> Value {
    if media_items.is_empty() {
        return Value::Null;
    }
    let items: Vec<Value> = media_items
        .iter()
        .map(|m| {
            let mut obj = Map::new();
            obj.insert("type".to_string(), json!(m.media_type));
            if let Some(pid) = m.photo_id {
                obj.insert("photoId".to_string(), json!(pid));
            }
            obj.insert("title".to_string(), json!(m.title));
            obj.insert("width".to_string(), json!(m.width));
            obj.insert("height".to_string(), json!(m.height));
            obj.insert(
                "previewThumb".to_string(),
                json!(if m.preview_thumb.is_empty() {
                    &m.thumb_url
                } else {
                    &m.preview_thumb
                }),
            );
            obj.insert("rawUrl".to_string(), json!(m.raw_url));
            obj.insert("thumbUrl".to_string(), json!(m.thumb_url));
            obj.insert("normalUrl".to_string(), json!(m.normal_url));
            obj.insert("hdUrl".to_string(), json!(m.hd_url));
            Value::Object(obj)
        })
        .collect();
    json!({ "items": items })
}

/// Build the plaintext JSON payload for `GET /api/quickmessage/list` (`12025`).
pub fn build_quick_message_list_payload(version: i64, imei: &str) -> Value {
    json!({
        "version": version.max(0),
        "lang": 0,
        "imei": imei,
    })
}

/// Build the plaintext JSON payload for `GET /api/quickmessage/create` (`12029`).
pub fn build_quick_message_create_payload(
    keyword: &str,
    title: &str,
    media_items: &[QuickMessageMediaItemDto],
    imei: &str,
) -> Result<Value> {
    let clean_kw = normalize_and_validate_keyword(keyword)?;
    let has_media = !media_items.is_empty();
    let clean_title = validate_quick_message_body(title, has_media)?;
    let msg_type = if has_media { 1 } else { 0 };
    Ok(json!({
        "keyword": clean_kw,
        "message": {
            "title": clean_title,
            "params": "",
        },
        "media": serialize_quick_message_media_payload(media_items),
        "type": msg_type,
        "imei": imei,
    }))
}

/// Build the plaintext JSON payload for `GET /api/quickmessage/update` (`12026`, no `imei`).
pub fn build_quick_message_update_payload(
    item_id: i64,
    keyword: &str,
    title: &str,
    media_items: &[QuickMessageMediaItemDto],
) -> Result<Value> {
    if item_id <= 0 {
        bail!("Mã tin nhắn nhanh không hợp lệ");
    }
    let clean_kw = normalize_and_validate_keyword(keyword)?;
    let has_media = !media_items.is_empty();
    let clean_title = validate_quick_message_body(title, has_media)?;
    let msg_type = if has_media { 1 } else { 0 };
    Ok(json!({
        "itemId": item_id,
        "keyword": clean_kw,
        "message": {
            "title": clean_title,
            "params": "",
        },
        "media": serialize_quick_message_media_payload(media_items),
        "type": msg_type,
    }))
}

/// Build the plaintext JSON payload for `GET /api/quickmessage/delete` (`12032`).
pub fn build_quick_message_delete_payload(item_ids: &[i64]) -> Result<Value> {
    let clean_ids: Vec<i64> = item_ids.iter().copied().filter(|&id| id > 0).collect();
    if clean_ids.is_empty() {
        bail!("Chưa chọn mẫu tin nhắn nhanh cần xóa");
    }
    Ok(json!({ "itemIds": clean_ids }))
}

/// Parse the response from `GET /api/quickmessage/list` (`12025`):
/// - `error_code == 212` => empty list (`items: []`, `version: 0`)
/// - `error_code == 265 | 266` => `UpToDate` (keep local cache)
pub fn parse_quick_message_list_response(resp: &Value) -> Result<QuickMessagesFetchOutcome> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code == 212 {
        return Ok(QuickMessagesFetchOutcome::Updated(QuickMessageListDto {
            version: 0,
            items: Vec::new(),
        }));
    }
    if code == 265 || code == 266 {
        return Ok(QuickMessagesFetchOutcome::UpToDate);
    }
    if code != 0 {
        return Err(format_quick_message_api_error(
            resp,
            "Không thể tải danh sách tin nhắn nhanh",
        ));
    }
    let data = resp
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or_else(|| resp.clone());
    let version = data.get("version").and_then(value_as_i64).unwrap_or(0);
    let mut items = Vec::new();
    if let Some(arr) = data.get("items").and_then(Value::as_array) {
        for raw in arr {
            if let Some(item) = parse_quick_message_item(raw) {
                items.push(item);
            }
        }
    }
    Ok(QuickMessagesFetchOutcome::Updated(QuickMessageListDto {
        version,
        items,
    }))
}

/// Parse create/update response `{ data: { item, version } }`.
pub fn parse_quick_message_mutation_response(
    resp: &Value,
    fallback_keyword: &str,
    fallback_title: &str,
    fallback_media: &[QuickMessageMediaItemDto],
) -> Result<(QuickMessageItemDto, Option<i64>)> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        return Err(format_quick_message_api_error(
            resp,
            "Không thể lưu mẫu tin nhắn nhanh",
        ));
    }
    let data = resp
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or_else(|| resp.clone());
    let version = data.get("version").and_then(value_as_i64);
    let item_val = data
        .get("item")
        .and_then(unwrap_json_field)
        .or_else(|| {
            data.get("items")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first().cloned())
        })
        .unwrap_or_else(|| data.clone());
    let mut item = parse_quick_message_item(&item_val)
        .ok_or_else(|| anyhow!("Phản hồi máy chủ thiếu thông tin mẫu tin nhắn nhanh"))?;
    if item.keyword.is_empty() {
        item.keyword = fallback_keyword.to_string();
    }
    if item.title.is_empty() && !fallback_title.is_empty() {
        item.title = fallback_title.to_string();
    }
    if item.media_items.is_empty() && !fallback_media.is_empty() {
        item.media_items = fallback_media.to_vec();
        item.msg_type = 1;
    }
    Ok((item, version))
}

/// Upload a persistent quick-message photo (`<= 10 MB`) via chunked
/// `POST {file}/api/product/upload/photo` (`12036`, `featureId: 1`).
pub async fn upload_quick_message_photo(
    session: &Session,
    file_name: &str,
    bytes: &[u8],
) -> Result<QuickMessageMediaItemDto> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    if bytes.is_empty() {
        bail!("Tệp ảnh trống");
    }
    if bytes.len() > MAX_QUICK_MESSAGE_PHOTO_BYTES {
        bail!("Ảnh đính kèm tin nhắn nhanh vượt quá giới hạn 10 MB");
    }
    let (mime, width, height) = validate_group_avatar_bytes(bytes)?;
    let safe_name = {
        let trimmed = file_name.trim();
        if trimmed.is_empty() {
            match mime {
                "image/png" => "quick_message.png",
                "image/webp" => "quick_message.webp",
                "image/gif" => "quick_message.gif",
                _ => "quick_message.jpg",
            }
        } else {
            trimmed
        }
    };

    let mut hosts = protocol_service_hosts(session, "file");
    for extra in protocol_service_hosts(session, "up_file") {
        if !hosts.iter().any(|h| h == &extra) {
            hosts.push(extra);
        }
    }
    if hosts.is_empty() {
        bail!("Không có máy chủ tệp khả dụng để tải ảnh tin nhắn nhanh");
    }

    let chunk_size = session
        .sharefile_limits()
        .effective_chunk_size()
        .max(256 * 1024);
    let total_size = bytes.len() as u64;
    let total_chunk = bytes.len().div_ceil(chunk_size).max(1) as u64;
    let client_id = next_client_id();
    let common = session.common_params();
    let send2me_id = session.profile.send2me_id.trim();

    let mut last_err = anyhow!("Không thể tải ảnh tin nhắn nhanh lên máy chủ");
    for host in &hosts {
        let mut final_data: Option<Value> = None;
        let mut host_failed = false;
        for chunk_idx in 0..total_chunk {
            let start = (chunk_idx as usize) * chunk_size;
            let end = (start + chunk_size).min(bytes.len());
            let chunk_bytes = &bytes[start..end];
            let mut body = Map::new();
            body.insert("totalChunk".to_string(), json!(total_chunk));
            body.insert("fileName".to_string(), json!(safe_name));
            body.insert("clientId".to_string(), json!(client_id));
            body.insert("totalSize".to_string(), json!(total_size));
            body.insert("imei".to_string(), json!(session.imei));
            body.insert("chunkId".to_string(), json!(chunk_idx + 1));
            body.insert("featureId".to_string(), json!(1));
            if !send2me_id.is_empty() {
                body.insert("toid".to_string(), json!(send2me_id));
            }
            let encoded = session.encoded_params(&Value::Object(body))?;
            let url = format!(
                "{}/{}?{}&params={}",
                host.trim_end_matches('/'),
                PRODUCT_UPLOAD_PHOTO_ENDPOINT,
                common,
                encoded
            );
            match session
                .post_multipart(&url, "chunkContent", safe_name, mime, chunk_bytes)
                .await
            {
                Ok(raw) => {
                    let dec =
                        unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                    ensure_not_expired(&dec)?;
                    let code = dec.get("error_code").and_then(value_as_i64).unwrap_or(0);
                    if code != 0 {
                        let msg = pick_str(&dec, &["error_message", "message"]).unwrap_or_else(
                            || format!("Tải ảnh tin nhắn nhanh thất bại (mã {code})"),
                        );
                        last_err = anyhow!("{msg}");
                        host_failed = true;
                        break;
                    }
                    if chunk_idx + 1 == total_chunk {
                        final_data = Some(
                            dec.get("data")
                                .and_then(unwrap_json_field)
                                .unwrap_or(dec),
                        );
                    }
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(e) => {
                    last_err = e;
                    host_failed = true;
                    break;
                }
            }
        }
        if !host_failed {
            if let Some(data) = final_data {
                let mut item = parse_quick_message_media_item(&data);
                if item.width == 0 {
                    item.width = width;
                }
                if item.height == 0 {
                    item.height = height;
                }
                item.media_type = 0;
                if item.normal_url.is_empty() && item.hd_url.is_empty() && item.raw_url.is_empty() {
                    last_err = anyhow!("Máy chủ không trả về đường dẫn ảnh sau khi tải lên");
                    continue;
                }
                return Ok(item);
            }
        }
    }
    Err(last_err)
}

/// Fetch quick-message templates from Zalo (`GET /api/quickmessage/list`, cmd `12025`).
pub async fn fetch_quick_messages(
    session: &Session,
    version: i64,
) -> Result<QuickMessagesFetchOutcome> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let body = build_quick_message_list_payload(version, &session.imei);
    let resp = get_quick_message_hosts(session, QUICK_MESSAGE_LIST_ENDPOINT, &body).await?;
    parse_quick_message_list_response(&resp)
}

/// Create a quick-message template (`GET /api/quickmessage/create`, cmd `12029`).
pub async fn create_quick_message(
    session: &Session,
    keyword: &str,
    title: &str,
    media_items: &[QuickMessageMediaItemDto],
) -> Result<(QuickMessageItemDto, Option<i64>)> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let clean_kw = normalize_and_validate_keyword(keyword)?;
    let clean_title = validate_quick_message_body(title, !media_items.is_empty())?;
    let body = build_quick_message_create_payload(&clean_kw, &clean_title, media_items, &session.imei)?;
    let resp = get_quick_message_hosts(session, QUICK_MESSAGE_CREATE_ENDPOINT, &body).await?;
    parse_quick_message_mutation_response(&resp, &clean_kw, &clean_title, media_items)
}

/// Update an existing quick-message template (`GET /api/quickmessage/update`, cmd `12026`).
pub async fn update_quick_message(
    session: &Session,
    item_id: i64,
    keyword: &str,
    title: &str,
    media_items: &[QuickMessageMediaItemDto],
) -> Result<(QuickMessageItemDto, Option<i64>)> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let clean_kw = normalize_and_validate_keyword(keyword)?;
    let clean_title = validate_quick_message_body(title, !media_items.is_empty())?;
    let body = build_quick_message_update_payload(item_id, &clean_kw, &clean_title, media_items)?;
    let resp = get_quick_message_hosts(session, QUICK_MESSAGE_UPDATE_ENDPOINT, &body).await?;
    parse_quick_message_mutation_response(&resp, &clean_kw, &clean_title, media_items)
}

/// Delete one or more quick-message templates (`GET /api/quickmessage/delete`, cmd `12032`).
/// Returns `(deleted_ids, server_version)`.
pub async fn delete_quick_messages(
    session: &Session,
    item_ids: &[i64],
) -> Result<(Vec<i64>, Option<i64>)> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let body = build_quick_message_delete_payload(item_ids)?;
    let resp = get_quick_message_hosts(session, QUICK_MESSAGE_DELETE_ENDPOINT, &body).await?;
    ensure_not_expired(&resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 && code != 212 {
        return Err(format_quick_message_api_error(
            &resp,
            "Không thể xóa mẫu tin nhắn nhanh",
        ));
    }
    let data = resp
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or_else(|| resp.clone());
    let version = data.get("version").and_then(value_as_i64);
    let deleted = data
        .get("itemIds")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(value_as_i64)
                .filter(|&id| id > 0)
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| item_ids.iter().copied().filter(|&id| id > 0).collect());
    Ok((deleted, version))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyword_and_body_validation_enforces_zalo_limits() {
        assert_eq!(normalize_and_validate_keyword("  /chao  ").unwrap(), "chao");
        assert_eq!(
            normalize_and_validate_keyword(&"a".repeat(20)).unwrap(),
            "a".repeat(20)
        );
        assert!(normalize_and_validate_keyword("/").is_err());
        assert!(normalize_and_validate_keyword("   ").is_err());
        assert!(normalize_and_validate_keyword("hello world").is_err());
        assert!(normalize_and_validate_keyword(&"a".repeat(21)).is_err());

        assert_eq!(validate_quick_message_body("Xin chào", false).unwrap(), "Xin chào");
        assert!(validate_quick_message_body("   ", false).is_err());
        assert_eq!(validate_quick_message_body("   ", true).unwrap(), "");
        assert!(validate_quick_message_body(&"x".repeat(2801), false).is_err());
    }

    #[test]
    fn list_response_handles_212_empty_265_up_to_date_and_items() {
        let empty = parse_quick_message_list_response(&json!({ "error_code": 212 })).unwrap();
        assert_eq!(
            empty,
            QuickMessagesFetchOutcome::Updated(QuickMessageListDto {
                version: 0,
                items: vec![],
            })
        );

        let up_to_date = parse_quick_message_list_response(&json!({ "error_code": 265 })).unwrap();
        assert_eq!(up_to_date, QuickMessagesFetchOutcome::UpToDate);

        let ok = parse_quick_message_list_response(&json!({
            "error_code": 0,
            "data": {
                "version": 12,
                "items": [
                    {
                        "id": 101,
                        "keyword": "/hi",
                        "type": 1,
                        "createdTime": 1_770_000_000,
                        "lastModified": 1_770_000_100,
                        "message": { "title": "Chào bạn!", "params": "" },
                        "media": {
                            "items": [
                                {
                                    "type": 0,
                                    "photoId": 555,
                                    "title": "",
                                    "width": 640,
                                    "height": 480,
                                    "previewThumb": "https://f.zdn.vn/thumb.jpg",
                                    "rawUrl": "https://f.zdn.vn/hd.jpg",
                                    "thumbUrl": "https://f.zdn.vn/thumb.jpg",
                                    "normalUrl": "https://f.zdn.vn/normal.jpg",
                                    "hdUrl": "https://f.zdn.vn/hd.jpg"
                                }
                            ]
                        }
                    }
                ]
            }
        }))
        .unwrap();
        match ok {
            QuickMessagesFetchOutcome::Updated(list) => {
                assert_eq!(list.version, 12);
                assert_eq!(list.items.len(), 1);
                let item = &list.items[0];
                assert_eq!(item.id, 101);
                assert_eq!(item.keyword, "hi");
                assert_eq!(item.title, "Chào bạn!");
                assert_eq!(item.msg_type, 1);
                assert_eq!(item.created_time, 1_770_000_000_000);
                assert_eq!(item.media_items.len(), 1);
                assert_eq!(item.media_items[0].photo_id, Some(555));
                assert_eq!(item.media_items[0].width, 640);
            }
            other => panic!("expected Updated, got {other:?}"),
        }
    }

    #[test]
    fn duplicate_keyword_820_returns_friendly_error_and_update_omits_imei() {
        let err = parse_quick_message_mutation_response(
            &json!({ "error_code": 820, "error_message": "" }),
            "dup",
            "hello",
            &[],
        )
        .unwrap_err();
        assert!(err.to_string().contains("820"));

        let create_payload =
            build_quick_message_create_payload("/hello", "World", &[], "imei-1").unwrap();
        assert_eq!(create_payload["keyword"], "hello");
        assert_eq!(create_payload["type"], 0);
        assert_eq!(create_payload["imei"], "imei-1");
        assert!(create_payload["media"].is_null());

        let update_payload =
            build_quick_message_update_payload(42, "/hello", "Updated", &[]).unwrap();
        assert_eq!(update_payload["itemId"], 42);
        assert!(update_payload.get("imei").is_none());
    }
}
