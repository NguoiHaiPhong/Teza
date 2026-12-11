//! Sanitized dev-only diagnostic logger (`TEZA_DIAG_LOG`).
//!
//! Active ONLY in debug builds when `TEZA_DIAG_LOG` points to a local file path.
//! Deliberately strips private message text, cookies, tokens, and URL query strings so
//! live Zalo wire debugging never records sensitive user content.

#[cfg(debug_assertions)]
mod inner {
    use std::fs::OpenOptions;
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::{Mutex, OnceLock};

    use serde_json::{Map, Value};

    static LOG_PATH: OnceLock<Option<PathBuf>> = OnceLock::new();
    static LOG_LOCK: Mutex<()> = Mutex::new(());

    fn diag_path() -> Option<&'static PathBuf> {
        LOG_PATH
            .get_or_init(|| {
                std::env::var("TEZA_DIAG_LOG")
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .map(PathBuf::from)
            })
            .as_ref()
    }

    pub fn enabled() -> bool {
        diag_path().is_some()
    }

    pub fn log_line(category: &str, detail: &str) {
        let Some(path) = diag_path() else {
            return;
        };
        let ts_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
            let clean_detail = detail.replace(['\r', '\n'], " ");
            let _ = writeln!(f, "[{ts_ms}][{category}] {clean_detail}");
        }
    }

    pub fn sanitize_url_for_diag(raw: &str) -> String {
        let trimmed = raw.trim();
        if trimmed.starts_with("data:") {
            let head = trimmed.split(',').next().unwrap_or("data:");
            return format!("{head}(len={})", trimmed.len());
        }
        if let Ok(u) = tauri::Url::parse(trimmed) {
            let host = u.host_str().unwrap_or("?");
            let path = u.path();
            let tail = path
                .rsplit('/')
                .next()
                .map(|seg| {
                    if seg.len() > 24 {
                        let mut start = seg.len() - 24;
                        while start < seg.len() && !seg.is_char_boundary(start) {
                            start += 1;
                        }
                        format!("...{}", &seg[start..])
                    } else {
                        seg.to_string()
                    }
                })
                .unwrap_or_default();
            let has_q = u.query().is_some();
            return format!(
                "{}://{host}/.../{tail}{}",
                u.scheme(),
                if has_q { "?<q>" } else { "" }
            );
        }
        format!("<non-url:len={}>", trimmed.len())
    }

    const SAFE_TECH_KEYS: &[&str] = &[
        "cmd",
        "sub_cmd",
        "act_type",
        "actType",
        "act",
        "action",
        "actionType",
        "rType",
        "rIcon",
        "rCount",
        "count",
        "is_group",
        "isGroup",
        "type",
        "msgType",
        "subType",
        "msgId",
        "cliMsgId",
        "clientId",
        "actionId",
        "gMsgID",
        "gMsgId",
        "cMsgID",
        "cMsgId",
        "source",
        "error_code",
        "version",
        "hasPin",
    ];

    fn redact_value(val: &Value, key_hint: Option<&str>, depth: usize) -> Value {
        if depth > 4 {
            return Value::String("<depth>".into());
        }
        match val {
            Value::Null | Value::Bool(_) => val.clone(),
            Value::Number(_) => {
                if key_hint.is_some_and(|k| SAFE_TECH_KEYS.contains(&k)) {
                    val.clone()
                } else {
                    Value::String("<num>".into())
                }
            }
            Value::String(s) => {
                // If a JSON-encoded object/array string sits inside `data` or `content` or `params`,
                // parse and structurally redact it so we see the exact wire keys!
                let t = s.trim();
                if (t.starts_with('{') && t.ends_with('}'))
                    || (t.starts_with('[') && t.ends_with(']'))
                {
                    if let Ok(parsed) = serde_json::from_str::<Value>(t) {
                        return redact_value(&parsed, key_hint, depth + 1);
                    }
                }
                if key_hint.is_some_and(|k| SAFE_TECH_KEYS.contains(&k)) {
                    let safe: String = t.chars().take(48).collect();
                    Value::String(safe)
                } else {
                    Value::String(format!("<str:{}>", s.len()))
                }
            }
            Value::Array(arr) => {
                let sample: Vec<Value> = arr
                    .iter()
                    .take(4)
                    .map(|item| redact_value(item, key_hint, depth + 1))
                    .collect();
                if arr.len() > 4 {
                    let mut out = sample;
                    out.push(Value::String(format!("...(+{} more)", arr.len() - 4)));
                    Value::Array(out)
                } else {
                    Value::Array(sample)
                }
            }
            Value::Object(map) => {
                let mut out = Map::new();
                for (k, v) in map {
                    out.insert(k.clone(), redact_value(v, Some(k.as_str()), depth + 1));
                }
                Value::Object(out)
            }
        }
    }

    pub fn redact_json_structure(val: &Value) -> String {
        let redacted = redact_value(val, None, 0);
        serde_json::to_string(&redacted).unwrap_or_else(|_| "{}".into())
    }
}

#[cfg(not(debug_assertions))]
mod inner {
    use serde_json::Value;

    #[inline]
    pub fn enabled() -> bool {
        false
    }

    #[inline]
    pub fn log_line(_category: &str, _detail: &str) {}

    #[inline]
    pub fn sanitize_url_for_diag(_raw: &str) -> String {
        String::new()
    }

    #[inline]
    pub fn redact_json_structure(_val: &Value) -> String {
        String::new()
    }
}

pub(crate) use inner::{enabled, log_line, redact_json_structure, sanitize_url_for_diag};

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn redact_json_structure_truncates_multibyte_utf8_safely() {
        // Construct strings whose 48th byte falls inside a 3-byte Vietnamese UTF-8 codepoint (`ệ`).
        let boundary_str = format!("{}ệ_hậu_tố_tiếng_việt_rất_dài", "a".repeat(47));
        let long_vi = "Đồng bộ hội thoại tiếng Việt siêu dài vượt quá bốn mươi tám ký tự và byte";
        let payload = json!({
            "msgType": boundary_str,
            "source": long_vi,
            "content": "Tin nhắn riêng tư cần ẩn",
        });

        let out = redact_json_structure(&payload);
        let parsed: serde_json::Value = serde_json::from_str(&out).expect("valid redacted json");
        let msg_type = parsed["msgType"].as_str().expect("msgType string");
        let source = parsed["source"].as_str().expect("source string");
        assert_eq!(msg_type.chars().count(), 48);
        assert!(msg_type.ends_with('ệ'));
        assert_eq!(source.chars().count(), 48);
        assert!(parsed["content"].as_str().unwrap().starts_with("<str:"));
    }

    #[test]
    fn sanitize_url_for_diag_handles_multibyte_utf8_path_segments() {
        let out = sanitize_url_for_diag("https://cdn.example.com/files/báo_cáo_tài_chính_quý_4_2026.xlsx?token=secret");
        assert!(out.starts_with("https://cdn.example.com/.../"));
        assert!(out.ends_with("?<q>"));
        assert!(!out.contains("secret"));
    }
}
