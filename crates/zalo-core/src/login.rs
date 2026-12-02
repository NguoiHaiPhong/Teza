//! Post-QR login handshake (`/api/login/getLoginInfo`, `/api/login/getServerInfo`).

use anyhow::{bail, Result};
use serde_json::{json, Map, Value};

use crate::param_cipher::ParamCipher;
use crate::session::{signed_query, truncate, urlencode, Session, SessionError, ZPW_TYPE, ZPW_VER};

fn flatten_query(body: &Value) -> String {
    let Some(obj) = body.as_object() else {
        return String::new();
    };
    let mut keys: Vec<&String> = obj.keys().collect();
    keys.sort();
    keys.into_iter()
        .map(|k| {
            let s = match &obj[k] {
                Value::String(st) => st.clone(),
                other => other.to_string(),
            };
            format!("{k}={}", urlencode(&s))
        })
        .collect::<Vec<_>>()
        .join("&")
}

fn build_login_info_url(host: &str, query: &str) -> String {
    format!("{}/api/login/getLoginInfo?{query}", host.trim_end_matches('/'))
}

fn build_server_info_params(imei: &str, computer_name: &str) -> Map<String, Value> {
    let mut params = Map::new();
    params.insert("imei".into(), json!(imei));
    params.insert("type".into(), json!(ZPW_TYPE));
    params.insert("client_version".into(), json!(ZPW_VER));
    params.insert("computer_name".into(), json!(computer_name));
    params.insert("sp_mtn".into(), json!(-1));
    params.insert("bkt".into(), json!(-1));
    params
}

fn build_server_info_url(host: &str, imei: &str, computer_name: &str) -> String {
    let params = build_server_info_params(imei, computer_name);
    let query = signed_query(&params, "getserverinfo");
    format!(
        "{}/api/login/getServerInfo?{query}",
        host.trim_end_matches('/')
    )
}

/// Call `/api/login/getLoginInfo` using `ParamCipher` (`tag = "getlogininfo"`)
/// and decrypt the response using `cipher.encrypt_key`.
pub async fn get_login_info(session: &Session) -> Result<Value> {
    let client_time = chrono::Utc::now().timestamp_millis();
    let mut payload = Map::new();
    payload.insert("imei".into(), json!(session.imei));
    payload.insert("computer_name".into(), json!(session.computer_name));
    payload.insert("language".into(), json!("vi"));
    payload.insert("ts".into(), json!(client_time));

    let cipher = ParamCipher::new(ZPW_TYPE, &session.imei, client_time)?;
    let body = cipher.build_body(ZPW_TYPE, ZPW_VER, &Value::Object(payload), "getlogininfo")?;
    let query = flatten_query(&body);

    let hosts = [session.domains.auth.as_str(), session.domains.wpa_chat.as_str()];
    let mut last_err = anyhow::anyhow!("getLoginInfo thất bại trên tất cả máy chủ");

    for host in hosts {
        if host.is_empty() {
            continue;
        }
        let url = build_login_info_url(host, &query);
        match session.get_json(&url).await {
            Ok(resp) => {
                let decrypted = match session
                    .maybe_decrypt_strict(resp, Some(cipher.encrypt_key.as_bytes()))
                {
                    Ok(v) => v,
                    Err(e) => {
                        eprintln!("[litechat][login] getLoginInfo {host} -> decrypt err={e}");
                        last_err = e;
                        continue;
                    }
                };
                let code = decrypted
                    .get("error_code")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                eprintln!("[litechat][login] getLoginInfo {host} -> error_code={code}");
                if code == 0 {
                    return Ok(decrypted);
                }
                if crate::session::is_session_expired_code(code) {
                    return Err(SessionError::Expired { code }.into());
                }
                let msg = decrypted
                    .get("error_message")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                last_err = anyhow::anyhow!("getLoginInfo lỗi {code}: {msg}");
            }
            Err(e) => {
                if matches!(
                    e.downcast_ref::<SessionError>(),
                    Some(SessionError::Expired { .. })
                ) {
                    return Err(e);
                }
                eprintln!("[litechat][login] getLoginInfo {host} -> err={e}");
                last_err = e;
            }
        }
    }
    Err(last_err)
}

/// Call `/api/login/getServerInfo` with `signkey` (`tag = "getserverinfo"`).
pub async fn get_server_info(session: &Session) -> Result<Value> {
    let hosts = [session.domains.auth.as_str(), session.domains.wpa_chat.as_str()];
    let mut last_err = anyhow::anyhow!("getServerInfo thất bại trên tất cả máy chủ");

    for host in hosts {
        if host.is_empty() {
            continue;
        }
        let url = build_server_info_url(host, &session.imei, &session.computer_name);
        match session.get_json(&url).await {
            Ok(resp) => {
                let code = resp.get("error_code").and_then(Value::as_i64).unwrap_or(0);
                eprintln!("[litechat][login] getServerInfo {host} -> error_code={code}");
                if code == 0 {
                    return Ok(resp);
                }
                if crate::session::is_session_expired_code(code) {
                    return Err(SessionError::Expired { code }.into());
                }
                let msg = resp
                    .get("error_message")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                last_err = anyhow::anyhow!("getServerInfo lỗi {code}: {msg}");
            }
            Err(e) => {
                if matches!(
                    e.downcast_ref::<SessionError>(),
                    Some(SessionError::Expired { .. })
                ) {
                    return Err(e);
                }
                eprintln!("[litechat][login] getServerInfo {host} -> err={e}");
                last_err = e;
            }
        }
    }
    Err(last_err)
}

/// Refresh server-provisioned domains and feature settings via `/api/login/getServerInfo`
/// without clearing existing authentication tokens or profile fields.
pub async fn refresh_server_info(session: &mut Session) -> Result<()> {
    let mut resp = get_server_info(session).await?;
    if let Some(d_str) = resp.get("data").and_then(Value::as_str) {
        if let Ok(parsed) = serde_json::from_str::<Value>(d_str.trim()) {
            resp["data"] = parsed;
        }
    }
    let data = resp
        .get("data")
        .filter(|d| !d.is_null())
        .unwrap_or(&resp);
    session.apply_login_config(data);
    Ok(())
}

fn build_logout_url(host: &str, common_params: &str, imei: &str, computer_name: &str, unix_secs: i64) -> String {
    format!(
        "{}/api/login/logOut?{common_params}&time={unix_secs}&client_version={ZPW_VER}&type={ZPW_TYPE}&imei={}&computer_name={}",
        host.trim_end_matches('/'),
        urlencode(imei),
        urlencode(computer_name),
    )
}

/// Notify Zalo's auth server to terminate the PC web session (`GET /api/login/logOut`, cmd `11135`).
/// Best-effort: returns `Ok(())` when any auth host acknowledges or when the session is already expired.
pub async fn logout(session: &Session) -> Result<()> {
    if !session.is_authenticated() {
        return Ok(());
    }
    let unix_secs = chrono::Utc::now().timestamp();
    let common = session.common_params();
    let hosts = [session.domains.auth.as_str(), session.domains.wpa_chat.as_str()];
    let mut last_err = anyhow::anyhow!("logOut thất bại trên tất cả máy chủ");

    for host in hosts {
        if host.is_empty() {
            continue;
        }
        let url = build_logout_url(host, &common, &session.imei, &session.computer_name, unix_secs);
        match session.get_json(&url).await {
            Ok(resp) => {
                let dec = session.maybe_decrypt(resp, session.session_key_bytes());
                let code = dec.get("error_code").and_then(Value::as_i64).unwrap_or(0);
                eprintln!("[litechat][login] logOut {host} -> error_code={code}");
                if code == 0 || crate::session::is_session_expired_code(code) {
                    return Ok(());
                }
                let msg = dec
                    .get("error_message")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                last_err = anyhow::anyhow!("logOut lỗi {code}: {msg}");
            }
            Err(e) => {
                eprintln!("[litechat][login] logOut {host} -> err={e}");
                last_err = e;
            }
        }
    }
    Err(last_err)
}

/// Complete authentication after QR confirmation or verify an existing session on startup.
pub async fn complete_login(session: &mut Session) -> Result<()> {
    let mut resp = get_login_info(session).await?;
    if let Some(d_str) = resp.get("data").and_then(Value::as_str) {
        if let Ok(parsed) = serde_json::from_str::<Value>(d_str.trim()) {
            resp["data"] = parsed;
        }
    }
    let data = resp
        .get("data")
        .filter(|d| !d.is_null())
        .unwrap_or(&resp);
    session.apply_login_config(data);
    if !session.is_authenticated() {
        bail!(
            "Đăng nhập chưa hoàn tất (thiếu zpw_sek hoặc zpw_enk): {}",
            truncate(&resp.to_string(), 160)
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto;

    #[test]
    fn get_login_info_url_omits_nretry_and_uses_ms_timestamp() {
        let now_ms = chrono::Utc::now().timestamp_millis();
        assert!(now_ms >= 1_000_000_000_000, "timestamp must be 13-digit ms");
        let url = build_login_info_url("https://wpa.zaloapp.com/", "params=abc&type=30");
        assert_eq!(
            url,
            "https://wpa.zaloapp.com/api/login/getLoginInfo?params=abc&type=30"
        );
        assert!(!url.contains("nretry="));
    }

    #[test]
    fn get_server_info_url_builds_sorted_params_and_exact_zalo_pc_signkey() {
        let imei = "11111111-2222-3333-4444-555555555555";
        let computer_name = "Teza-PC";
        let url = build_server_info_url("https://wpa.zaloapp.com/", imei, computer_name);
        let expected_sig = crypto::md5_hex(&format!(
            "zsecuregetserverinfo-1{ZPW_VER}{computer_name}{imei}-1{ZPW_TYPE}"
        ));
        assert!(url.starts_with("https://wpa.zaloapp.com/api/login/getServerInfo?"));
        assert!(url.contains(&format!("imei={imei}")));
        assert!(url.contains(&format!("type={ZPW_TYPE}")));
        assert!(url.contains(&format!("client_version={ZPW_VER}")));
        assert!(url.contains(&format!("computer_name={computer_name}")));
        assert!(url.contains("sp_mtn=-1"));
        assert!(url.contains("bkt=-1"));
        assert!(url.contains(&format!("signkey={expected_sig}")));
        assert!(!url.contains("nretry="));
    }

    #[test]
    fn build_logout_url_targets_api_login_logout_with_client_version_and_imei() {
        let url = build_logout_url(
            "https://wpa.zaloapp.com/",
            "zpw_ver=697&zpw_type=30",
            "imei-123",
            "Teza PC",
            1_770_000_000,
        );
        assert!(url.starts_with("https://wpa.zaloapp.com/api/login/logOut?zpw_ver=697&zpw_type=30"));
        assert!(url.contains("&time=1770000000"));
        assert!(url.contains(&format!("&client_version={ZPW_VER}")));
        assert!(url.contains(&format!("&type={ZPW_TYPE}")));
        assert!(url.contains("&imei=imei-123"));
        assert!(url.contains("&computer_name=Teza%20PC"));
    }
}
