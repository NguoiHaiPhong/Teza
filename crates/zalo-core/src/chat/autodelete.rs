//! Zalo disappearing messages (auto-delete TTL) protocol (`12022` / `12023`).
//!
//! All TTL durations are expressed in **milliseconds** matching Zalo PC 26.11.12:
//! `0` (off), `3_600_000` (1h), `86_400_000` (1d), `604_800_000` (7d),
//! `1_209_600_000` (14d), `2_592_000_000` (30d).

use std::collections::HashMap;
use std::time::Duration;

use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};

use crate::chat::parser::{clean_group_id, pick_str};
use crate::chat::threads::{
    ensure_not_expired, get_protocol_hosts, is_expired_err, protocol_service_hosts,
    unwrap_data_str, unwrap_json_field, value_as_bool, value_as_i64,
};
use crate::chat::ThreadKind;
use crate::session::Session;

pub const TTL_OFF_MS: i64 = 0;
pub const TTL_1H_MS: i64 = 3_600_000;
pub const TTL_1D_MS: i64 = 86_400_000;
pub const TTL_7D_MS: i64 = 604_800_000;
pub const TTL_14D_MS: i64 = 1_209_600_000;
pub const TTL_30D_MS: i64 = 2_592_000_000;

pub const ALLOWED_TTL_MS: &[i64] = &[
    TTL_OFF_MS,
    TTL_1H_MS,
    TTL_1D_MS,
    TTL_7D_MS,
    TTL_14D_MS,
    TTL_30D_MS,
];

const GET_CONVERS_ENDPOINT: &str = "api/conv/autodelete/getConvers";
const UPDATE_CONVERS_ENDPOINT: &str = "api/conv/autodelete/updateConvers";

/// Validate a disappearing-message TTL preset in milliseconds.
pub fn validate_ttl_ms(ttl_ms: i64) -> Result<i64> {
    if ALLOWED_TTL_MS.contains(&ttl_ms) {
        Ok(ttl_ms)
    } else {
        bail!(
            "Thời gian tự xóa không hợp lệ ({ttl_ms} ms). Chỉ hỗ trợ: Tắt (0), 1 giờ, 1 ngày, 7 ngày, 14 ngày, 30 ngày"
        );
    }
}

/// Normalize a thread ID for Zalo's `autodelete/updateConvers` payload.
/// Group thread IDs must strip any `g`/`group_` prefix when `isGroup = 1`.
pub fn normalize_autodelete_thread_id(thread_id: &str, is_group: bool) -> Result<String> {
    let trimmed = thread_id.trim();
    if trimmed.is_empty() {
        bail!("Mã hội thoại không hợp lệ");
    }
    let normalized = if is_group {
        clean_group_id(trimmed).trim().to_string()
    } else {
        trimmed.to_string()
    };
    if normalized.is_empty() {
        bail!("Mã hội thoại không hợp lệ");
    }
    Ok(normalized)
}

/// Build the plaintext JSON payload encrypted into `params` for
/// `POST /api/conv/autodelete/updateConvers` (`12023`).
pub fn build_update_convers_payload(
    thread_id: &str,
    is_group: bool,
    ttl_ms: i64,
) -> Result<Value> {
    let valid_ttl = validate_ttl_ms(ttl_ms)?;
    let normalized_id = normalize_autodelete_thread_id(thread_id, is_group)?;
    Ok(json!({
        "threadId": normalized_id,
        "isGroup": if is_group { 1 } else { 0 },
        "ttl": valid_ttl,
        "clientLang": "vi",
    }))
}

/// Build the exact query-string URL for `POST /api/conv/autodelete/updateConvers` (`12023`).
/// Zalo PC sends AES `params` in the URL query string with an **empty POST body**.
pub fn build_update_convers_url(
    host: &str,
    common_params: &str,
    encoded_params: &str,
) -> String {
    format!(
        "{}/{}?{}&params={}",
        host.trim_end_matches('/'),
        UPDATE_CONVERS_ENDPOINT,
        common_params,
        encoded_params
    )
}

/// Parse `{ data: { convers: [{ destId, isGroup, ttl }] } }` from
/// `GET /api/conv/autodelete/getConvers` (`12022`).
pub fn parse_autodelete_convers_response(resp: &Value) -> Result<HashMap<String, i64>> {
    ensure_not_expired(resp)?;
    let code = resp.get("error_code").and_then(value_as_i64).unwrap_or(0);
    if code != 0 {
        let msg = pick_str(resp, &["error_message", "message"])
            .unwrap_or_else(|| format!("Không thể tải danh sách tin nhắn tự xóa (mã {code})"));
        bail!("{msg}");
    }
    let data_owned = resp
        .get("data")
        .and_then(unwrap_json_field)
        .unwrap_or_else(|| resp.clone());
    let mut map = HashMap::new();
    let Some(convers) = data_owned.get("convers").and_then(Value::as_array) else {
        return Ok(map);
    };
    for item in convers {
        let Some(raw_dest) = pick_str(item, &["destId", "dest_id", "threadId", "thread_id"]) else {
            continue;
        };
        let is_group = item
            .get("isGroup")
            .or_else(|| item.get("is_group"))
            .and_then(value_as_bool)
            .unwrap_or(false);
        let ttl = item
            .get("ttl")
            .and_then(value_as_i64)
            .unwrap_or(0)
            .max(0);
        if ttl <= 0 {
            continue;
        }
        let key = if is_group {
            clean_group_id(&raw_dest).trim().to_string()
        } else {
            raw_dest.trim().to_string()
        };
        if !key.is_empty() {
            map.insert(key, ttl);
        }
    }
    Ok(map)
}

/// Fetch active disappearing-message TTL settings across all conversations
/// (`GET {conversation}/api/conv/autodelete/getConvers`, cmd `12022`).
pub async fn get_autodelete_convers(session: &Session) -> Result<HashMap<String, i64>> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let resp = get_protocol_hosts(session, "conversation", GET_CONVERS_ENDPOINT, &json!({})).await?;
    parse_autodelete_convers_response(&resp)
}

/// Update disappearing-message TTL for a conversation
/// (`POST {conversation}/api/conv/autodelete/updateConvers?common&params=AES(...)` with empty body, cmd `12023`).
pub async fn update_autodelete_convers(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    ttl_ms: i64,
) -> Result<()> {
    if !session.is_authenticated() {
        bail!("Chưa đăng nhập");
    }
    let is_group = kind == ThreadKind::Group;
    let payload = build_update_convers_payload(thread_id, is_group, ttl_ms)?;
    let encoded = session.encoded_params(&payload)?;
    let common = session.common_params();
    let hosts = protocol_service_hosts(session, "conversation");
    if hosts.is_empty() {
        bail!("Không có máy chủ conversation khả dụng để cập nhật tin nhắn tự xóa");
    }

    let mut last_err = anyhow!("Không thể cập nhật thời gian tự xóa tin nhắn");
    for attempt in 0..3u32 {
        let mut should_retry_transient = false;
        for host in &hosts {
            let url = build_update_convers_url(host, &common, &encoded);
            match session.post_empty(&url).await {
                Ok(raw) => {
                    let dec =
                        unwrap_data_str(session.maybe_decrypt(raw, session.session_key_bytes()));
                    ensure_not_expired(&dec)?;
                    let code = dec.get("error_code").and_then(value_as_i64).unwrap_or(0);
                    if code == 0 {
                        return Ok(());
                    }
                    if matches!(code, 112 | 272) && attempt < 2 {
                        should_retry_transient = true;
                        last_err = anyhow!("Máy chủ đang bận khi cập nhật tin nhắn tự xóa (mã {code})");
                        break;
                    }
                    if code == 276 && !is_group {
                        bail!(
                            "Đối phương đang sử dụng phiên bản Zalo chưa hỗ trợ tin nhắn tự xóa (mã 276)"
                        );
                    }
                    let msg = pick_str(&dec, &["error_message", "message"]).unwrap_or_else(|| {
                        format!("Không thể cập nhật tin nhắn tự xóa (mã {code})")
                    });
                    bail!("{msg}");
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(e) => {
                    last_err = e;
                }
            }
        }
        if should_retry_transient {
            tokio::time::sleep(Duration::from_millis(800 * u64::from(attempt + 1))).await;
            continue;
        }
        break;
    }
    Err(last_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_ttl_ms_accepts_only_official_millisecond_presets() {
        for &valid in ALLOWED_TTL_MS {
            assert_eq!(validate_ttl_ms(valid).unwrap(), valid);
        }
        assert!(validate_ttl_ms(-1).is_err());
        assert!(validate_ttl_ms(60_000).is_err());
        assert!(validate_ttl_ms(86_400).is_err()); // seconds instead of ms must be rejected
        assert!(validate_ttl_ms(999_999_999).is_err());
    }

    #[test]
    fn build_update_convers_payload_and_url_use_query_params_and_bare_group_id() {
        let dm = build_update_convers_payload("123456789", false, TTL_1D_MS).unwrap();
        assert_eq!(dm["threadId"], "123456789");
        assert_eq!(dm["isGroup"], 0);
        assert_eq!(dm["ttl"], 86_400_000);
        assert_eq!(dm["clientLang"], "vi");

        let grp = build_update_convers_payload("g987654321", true, TTL_7D_MS).unwrap();
        assert_eq!(grp["threadId"], "987654321");
        assert_eq!(grp["isGroup"], 1);
        assert_eq!(grp["ttl"], 604_800_000);

        let url = build_update_convers_url(
            "https://tt-convers-wpa.chat.zalo.me/",
            "zpw_ver=697&zpw_type=30",
            "ENC_PAYLOAD",
        );
        assert_eq!(
            url,
            "https://tt-convers-wpa.chat.zalo.me/api/conv/autodelete/updateConvers?zpw_ver=697&zpw_type=30&params=ENC_PAYLOAD"
        );
    }

    #[test]
    fn parse_autodelete_convers_response_parses_dm_and_group_entries() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "convers": [
                    { "destId": "10001", "isGroup": 0, "ttl": 86_400_000 },
                    { "destId": "g20002", "isGroup": 1, "ttl": 604_800_000 },
                    { "destId": "30003", "isGroup": 0, "ttl": 0 }
                ]
            }
        });
        let map = parse_autodelete_convers_response(&resp).unwrap();
        assert_eq!(map.get("10001"), Some(&86_400_000));
        assert_eq!(map.get("20002"), Some(&604_800_000));
        assert!(!map.contains_key("30003"));
    }
}
