use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use zalo_core::data_dir::{self, StoragePaths};

pub const ERROR_CLASS_BUG: &str = "bug";
pub const ERROR_CLASS_PROTOCOL_DRIFT: &str = "protocol_drift";
pub const ERROR_CLASS_ENVIRONMENT: &str = "environment";
pub const ERROR_CLASS_STORAGE_FULL: &str = "storage_full";
pub const ERROR_CLASS_USER_CANCELLED: &str = "user_cancelled";

const MAX_ERROR_ENTRIES: usize = 200;
const MAX_MESSAGE_CHARS: usize = 400;
const MAX_LOCATION_CHARS: usize = 160;
const MAX_CODE_CHARS: usize = 48;
const MAX_COMPONENT_CHARS: usize = 48;
const MAX_FILE_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ErrorLogEntryDto {
    pub fingerprint: String,
    pub error_class: String,
    pub component: String,
    pub error_code: String,
    pub message: String,
    pub location: Option<String>,
    pub count: u64,
    pub first_ts_ms: i64,
    pub last_ts_ms: i64,
    pub app_version: String,
    pub os: String,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ErrorLogConfigDto {
    pub enabled: bool,
}

#[derive(Debug, Clone)]
pub struct ErrorLogState {
    file_path: PathBuf,
    config_path: PathBuf,
    enabled: bool,
    entries: HashMap<String, ErrorLogEntryDto>,
}

static GLOBAL_ERROR_LOG: OnceLock<Mutex<ErrorLogState>> = OnceLock::new();
static PANIC_HOOK_INSTALLED: OnceLock<()> = OnceLock::new();
static ERROR_LOG_ENABLED: AtomicBool = AtomicBool::new(false);

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn current_os_label() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

fn current_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    let mut chars = input.chars();
    let collected: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{collected}...")
    } else {
        collected
    }
}

fn normalize_error_class(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        ERROR_CLASS_BUG => ERROR_CLASS_BUG.to_string(),
        ERROR_CLASS_PROTOCOL_DRIFT => ERROR_CLASS_PROTOCOL_DRIFT.to_string(),
        ERROR_CLASS_ENVIRONMENT => ERROR_CLASS_ENVIRONMENT.to_string(),
        ERROR_CLASS_STORAGE_FULL => ERROR_CLASS_STORAGE_FULL.to_string(),
        ERROR_CLASS_USER_CANCELLED => ERROR_CLASS_USER_CANCELLED.to_string(),
        _ => ERROR_CLASS_BUG.to_string(),
    }
}

fn normalize_identifier(raw: &str, fallback: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':') {
                c
            } else {
                '_'
            }
        })
        .take(max_chars)
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn scan_user_path_segment_end(bytes: &[u8], start: usize, primary_sep: u8) -> usize {
    let mut scan = start;
    let max_look = (start + 64).min(bytes.len());
    while scan < max_look {
        let b = bytes[scan];
        if b == primary_sep {
            return scan;
        }
        if matches!(
            b,
            b'"' | b'\'' | b'\r' | b'\n' | b'\t' | b':' | b'=' | b',' | b';' | b'(' | b')'
                | b'[' | b']' | b'{' | b'}' | b'<' | b'>'
        ) {
            break;
        }
        scan += 1;
    }
    let mut end = start;
    while end < bytes.len()
        && !matches!(
            bytes[end],
            b'\\' | b'/' | b' ' | b'\t' | b'\r' | b'\n' | b'"' | b'\'' | b',' | b';' | b')'
                | b']' | b'}'
        )
    {
        end += 1;
    }
    end
}

fn redact_user_paths(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let lower_bytes = lower.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        if i + 7 <= lower_bytes.len() && &lower_bytes[i..i + 7] == b"\\users\\" {
            out.push_str(&input[i..i + 7]);
            i = scan_user_path_segment_end(bytes, i + 7, b'\\');
            out.push_str("<user>");
            continue;
        }
        if i + 7 <= lower_bytes.len() && &lower_bytes[i..i + 7] == b"/users/" {
            out.push_str(&input[i..i + 7]);
            i = scan_user_path_segment_end(bytes, i + 7, b'/');
            out.push_str("<user>");
            continue;
        }
        if i + 6 <= lower_bytes.len() && &lower_bytes[i..i + 6] == b"/home/" {
            out.push_str(&input[i..i + 6]);
            i = scan_user_path_segment_end(bytes, i + 6, b'/');
            out.push_str("<user>");
            continue;
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_url_queries(input: &str) -> String {
    let schemes = ["http://", "https://", "ws://", "wss://", "teza-media://"];
    let mut out = String::with_capacity(input.len());
    let mut remaining = input;
    while !remaining.is_empty() {
        let lower = remaining.to_ascii_lowercase();
        let pos_opt = schemes
            .iter()
            .filter_map(|scheme| lower.find(scheme))
            .min();
        let Some(pos) = pos_opt else {
            out.push_str(remaining);
            break;
        };
        if !remaining.is_char_boundary(pos) {
            out.push_str(remaining);
            break;
        }
        out.push_str(&remaining[..pos]);
        let url_tail = &remaining[pos..];
        let url_end = url_tail
            .find([' ', '\t', '"', '\'', ')', ']', '}', '>', ',', ';'])
            .unwrap_or(url_tail.len());
        let url_slice = &url_tail[..url_end];
        if let Some(q_pos) = url_slice.find(['?', '#']) {
            out.push_str(&url_slice[..q_pos]);
            out.push_str("?<redacted>");
        } else {
            out.push_str(url_slice);
        }
        remaining = &url_tail[url_end..];
    }
    out
}

fn find_quoted_value_end(s: &str, quote: u8) -> usize {
    let bytes = s.as_bytes();
    let mut i = 1usize;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if bytes[i] == quote {
            return i + 1;
        }
        i += 1;
    }
    bytes.len()
}

fn redact_secret_kv_pairs(input: &str) -> String {
    let sensitive_keys: &[(&str, bool)] = &[
        ("authorization:", true),
        ("\"authorization\":", false),
        ("cookie:", true),
        ("\"cookie\":", false),
        ("set-cookie:", true),
        ("\"set-cookie\":", false),
        ("bearer ", false),
        ("zpw_sek=", false),
        ("\"zpw_sek\":", false),
        ("zpw_sek:", false),
        ("access_token=", false),
        ("\"access_token\":", false),
        ("access_token:", false),
        ("refresh_token=", false),
        ("\"refresh_token\":", false),
        ("refresh_token:", false),
        ("token=", false),
        ("\"token\":", false),
        ("token:", false),
        ("api_key=", false),
        ("\"api_key\":", false),
        ("api_key:", false),
        ("apikey=", false),
        ("\"apikey\":", false),
        ("apikey:", false),
        ("secret=", false),
        ("\"secret\":", false),
        ("secret:", false),
        ("password=", false),
        ("\"password\":", false),
        ("password:", false),
        ("imei=", false),
        ("\"imei\":", false),
        ("imei:", false),
    ];
    let mut out = String::with_capacity(input.len());
    let mut remaining = input;
    while !remaining.is_empty() {
        let lower = remaining.to_ascii_lowercase();
        let mut earliest: Option<(usize, usize, bool)> = None;
        for &(key, is_header) in sensitive_keys {
            if let Some(pos) = lower.find(key) {
                if earliest.is_none_or(|(best, best_len, _)| {
                    pos < best || (pos == best && key.len() > best_len)
                }) {
                    earliest = Some((pos, key.len(), is_header));
                }
            }
        }
        let Some((pos, key_len, is_header)) = earliest else {
            out.push_str(remaining);
            break;
        };
        let end_key = pos + key_len;
        if end_key > remaining.len() || !remaining.is_char_boundary(pos) || !remaining.is_char_boundary(end_key) {
            out.push_str(remaining);
            break;
        }
        out.push_str(&remaining[..end_key]);
        let after_key = &remaining[end_key..];
        let ws_len = after_key
            .bytes()
            .take_while(|&b| b == b' ' || b == b'\t')
            .count();
        if ws_len > 0 {
            out.push_str(&after_key[..ws_len]);
        }
        let value_part = &after_key[ws_len..];
        let first_byte = value_part.as_bytes().first().copied();
        if matches!(first_byte, Some(b'"' | b'\'')) {
            let q = first_byte.unwrap();
            let skip = find_quoted_value_end(value_part, q);
            out.push(q as char);
            out.push_str("<redacted>");
            out.push(q as char);
            remaining = &value_part[skip..];
        } else {
            out.push_str("<redacted>");
            let skip = if is_header {
                value_part
                    .find(['"', '\'', ')', ']', '}'])
                    .unwrap_or(value_part.len())
            } else {
                value_part
                    .find([' ', '\t', ',', ';', '&', ')', ']', '}', '"', '\''])
                    .unwrap_or(value_part.len())
            };
            remaining = &value_part[skip..];
        }
    }
    out
}

fn redact_emails(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for (idx, part) in input.split(' ').enumerate() {
        if idx > 0 {
            out.push(' ');
        }
        let cleaned = part.trim_matches(|c: char| {
            matches!(
                c,
                ',' | ';' | ')' | '(' | '<' | '>' | '"' | '\'' | '.' | '?' | '!' | ':'
            )
        });
        let looks_like_email = if let Some((local, domain)) = cleaned.split_once('@') {
            !local.is_empty()
                && domain.contains('.')
                && !domain.contains('@')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
        } else {
            false
        };
        if looks_like_email {
            out.push_str("<email>");
        } else {
            out.push_str(part);
        }
    }
    out
}

fn redact_long_ids_and_hashes(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i].is_ascii_alphanumeric() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_alphanumeric() {
                i += 1;
            }
            let len = i - start;
            let slice = &chars[start..i];
            let all_digits = slice.iter().all(|c| c.is_ascii_digit());
            let all_hex = slice.iter().all(|c| c.is_ascii_hexdigit());
            if all_digits && len >= 10 {
                out.push_str("<id>");
            } else if all_hex && len >= 32 {
                out.push_str("<hash>");
            } else {
                for &c in slice {
                    out.push(c);
                }
            }
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

pub fn sanitize_error_text(raw: &str, max_chars: usize) -> String {
    let flat: String = raw
        .chars()
        .map(|c| if c == '\r' || c == '\n' || c == '\t' { ' ' } else { c })
        .filter(|c| !c.is_control())
        .collect();
    let collapsed = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    let s1 = redact_user_paths(&collapsed);
    let s2 = redact_url_queries(&s1);
    let s3 = redact_secret_kv_pairs(&s2);
    let s4 = redact_emails(&s3);
    let s5 = redact_long_ids_and_hashes(&s4);
    truncate_chars(&s5, max_chars)
}

pub fn compute_error_fingerprint(
    component: &str,
    error_class: &str,
    error_code: &str,
    location: Option<&str>,
    sanitized_message: &str,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(component.as_bytes());
    hasher.update(b"|");
    hasher.update(error_class.as_bytes());
    hasher.update(b"|");
    hasher.update(error_code.as_bytes());
    hasher.update(b"|");
    if let Some(loc) = location.filter(|s| !s.is_empty()) {
        hasher.update(loc.as_bytes());
    } else {
        let head = truncate_chars(sanitized_message, 80);
        hasher.update(head.as_bytes());
    }
    let digest = hasher.finalize();
    digest[..8].iter().map(|b| format!("{b:02x}")).collect()
}

pub fn error_log_file_path(paths: &StoragePaths) -> PathBuf {
    paths.root.join("diagnostics").join("error_log.json")
}

pub fn error_log_config_path(paths: &StoragePaths) -> PathBuf {
    paths.root.join("diagnostics").join("config.json")
}

fn load_config_from_disk(path: &PathBuf) -> ErrorLogConfigDto {
    let Ok(bytes) = std::fs::read(path) else {
        return ErrorLogConfigDto::default();
    };
    serde_json::from_slice::<ErrorLogConfigDto>(&bytes).unwrap_or_default()
}

fn persist_config_to_disk(path: &PathBuf, cfg: &ErrorLogConfigDto) {
    if let Some(parent) = path.parent() {
        let _ = data_dir::ensure_private_dir(parent);
    }
    if let Ok(encoded) = serde_json::to_vec(cfg) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, &encoded).is_ok() && std::fs::rename(&tmp, path).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

fn load_entries_from_disk(path: &PathBuf) -> HashMap<String, ErrorLogEntryDto> {
    let Ok(bytes) = std::fs::read(path) else {
        return HashMap::new();
    };
    if bytes.len() > MAX_FILE_BYTES * 2 {
        return HashMap::new();
    }
    let Ok(list) = serde_json::from_slice::<Vec<ErrorLogEntryDto>>(&bytes) else {
        return HashMap::new();
    };
    list.into_iter()
        .take(MAX_ERROR_ENTRIES)
        .map(|e| (e.fingerprint.clone(), e))
        .collect()
}

fn sorted_entries(map: &HashMap<String, ErrorLogEntryDto>) -> Vec<ErrorLogEntryDto> {
    let mut list: Vec<ErrorLogEntryDto> = map.values().cloned().collect();
    list.sort_by(|a, b| b.last_ts_ms.cmp(&a.last_ts_ms).then_with(|| b.count.cmp(&a.count)));
    list
}

fn trim_entries(map: &mut HashMap<String, ErrorLogEntryDto>) {
    if map.len() <= MAX_ERROR_ENTRIES {
        return;
    }
    let list = sorted_entries(map);
    map.clear();
    for entry in list.into_iter().take(MAX_ERROR_ENTRIES) {
        map.insert(entry.fingerprint.clone(), entry);
    }
}

fn persist_entries_to_disk(state: &ErrorLogState) {
    if let Some(parent) = state.file_path.parent() {
        let _ = data_dir::ensure_private_dir(parent);
    }
    let mut list = sorted_entries(&state.entries);
    let mut encoded = serde_json::to_vec(&list).unwrap_or_default();
    while encoded.len() > MAX_FILE_BYTES && !list.is_empty() {
        list.pop();
        encoded = serde_json::to_vec(&list).unwrap_or_default();
    }
    let tmp = state.file_path.with_extension("json.tmp");
    if std::fs::write(&tmp, &encoded).is_ok() && std::fs::rename(&tmp, &state.file_path).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

pub fn init_global(paths: &StoragePaths) {
    let path = error_log_file_path(paths);
    let config_path = error_log_config_path(paths);
    let _ = GLOBAL_ERROR_LOG.get_or_init(|| {
        let cfg = load_config_from_disk(&config_path);
        ERROR_LOG_ENABLED.store(cfg.enabled, Ordering::Release);
        let entries = load_entries_from_disk(&path);
        Mutex::new(ErrorLogState {
            file_path: path,
            config_path,
            enabled: cfg.enabled,
            entries,
        })
    });
}

pub fn get_config_global() -> ErrorLogConfigDto {
    let Some(lock) = GLOBAL_ERROR_LOG.get() else {
        return ErrorLogConfigDto::default();
    };
    let Ok(state) = lock.lock() else {
        return ErrorLogConfigDto::default();
    };
    ErrorLogConfigDto {
        enabled: state.enabled,
    }
}

pub fn set_config_global(enabled: bool) -> ErrorLogConfigDto {
    let cfg = ErrorLogConfigDto { enabled };
    ERROR_LOG_ENABLED.store(enabled, Ordering::Release);
    if let Some(lock) = GLOBAL_ERROR_LOG.get() {
        if let Ok(mut state) = lock.lock() {
            state.enabled = enabled;
            persist_config_to_disk(&state.config_path, &cfg);
        }
    }
    cfg
}

pub fn install_panic_hook(paths: &StoragePaths) {
    init_global(paths);
    if PANIC_HOOK_INSTALLED.set(()).is_err() {
        return;
    }
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let raw_msg = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "panic payload".to_string()
        };
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()));
        record_global(
            ERROR_CLASS_BUG,
            "rust_panic",
            "PANIC",
            &raw_msg,
            location.as_deref(),
        );
        prev_hook(info);
    }));
}

pub fn record_global(
    error_class: &str,
    component: &str,
    error_code: &str,
    message: &str,
    location: Option<&str>,
) {
    if !ERROR_LOG_ENABLED.load(Ordering::Acquire) {
        return;
    }
    let Some(lock) = GLOBAL_ERROR_LOG.get() else {
        return;
    };
    let cls = normalize_error_class(error_class);
    let comp = normalize_identifier(component, "unknown", MAX_COMPONENT_CHARS);
    let code = normalize_identifier(error_code, "UNKNOWN", MAX_CODE_CHARS);
    let msg = sanitize_error_text(message, MAX_MESSAGE_CHARS);
    let loc = location
        .map(|l| sanitize_error_text(l, MAX_LOCATION_CHARS))
        .filter(|s| !s.is_empty());
    let fp = compute_error_fingerprint(&comp, &cls, &code, loc.as_deref(), &msg);
    let ts = now_ms();

    let Ok(mut state) = lock.lock() else {
        return;
    };
    if !state.enabled {
        return;
    }
    if let Some(existing) = state.entries.get_mut(&fp) {
        existing.count = existing.count.saturating_add(1);
        existing.last_ts_ms = ts;
        existing.app_version = current_app_version();
        if !msg.is_empty() {
            existing.message = msg;
        }
    } else {
        state.entries.insert(
            fp.clone(),
            ErrorLogEntryDto {
                fingerprint: fp,
                error_class: cls,
                component: comp,
                error_code: code,
                message: msg,
                location: loc,
                count: 1,
                first_ts_ms: ts,
                last_ts_ms: ts,
                app_version: current_app_version(),
                os: current_os_label(),
            },
        );
        trim_entries(&mut state.entries);
    }
    persist_entries_to_disk(&state);
}

pub fn list_global() -> Vec<ErrorLogEntryDto> {
    let Some(lock) = GLOBAL_ERROR_LOG.get() else {
        return Vec::new();
    };
    let Ok(state) = lock.lock() else {
        return Vec::new();
    };
    sorted_entries(&state.entries)
}

pub fn clear_global() {
    let Some(lock) = GLOBAL_ERROR_LOG.get() else {
        return;
    };
    let Ok(mut state) = lock.lock() else {
        return;
    };
    state.entries.clear();
    let _ = std::fs::remove_file(&state.file_path);
}

pub fn build_markdown_report(entries: &[ErrorLogEntryDto], app_version: &str) -> String {
    let mut reportable: Vec<&ErrorLogEntryDto> = entries
        .iter()
        .filter(|e| e.error_class == ERROR_CLASS_BUG || e.error_class == ERROR_CLASS_PROTOCOL_DRIFT)
        .collect();
    if reportable.is_empty() {
        reportable = entries.iter().collect();
    }
    let mut lines = vec![
        format!("Teza version: v{}", app_version.trim().trim_start_matches('v')),
        format!("OS: {}", current_os_label()),
        format!("Recorded entries: {}", entries.len()),
        String::new(),
    ];
    if reportable.is_empty() {
        lines.push("No local diagnostic errors recorded.".to_string());
        return lines.join("\n");
    }
    lines.push("### Anonymized Error Summary".to_string());
    for entry in reportable.into_iter().take(25) {
        let loc_part = entry
            .location
            .as_deref()
            .map(|l| format!(" @ `{l}`"))
            .unwrap_or_default();
        lines.push(format!(
            "- `[{}]` `{}` / `{}` (x{}, `{}`): {}{}",
            entry.error_class,
            entry.component,
            entry.error_code,
            entry.count,
            entry.fingerprint,
            entry.message,
            loc_part
        ));
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_error_text_redacts_paths_queries_secrets_emails_and_long_ids() {
        let raw = "Failed C:\\Users\\NguyenVanA\\AppData\\Local\\Teza https://cdn.example.com/a.jpg?token=secret123#frag uid=1943001684283423421 bearer abc.def.ghi user@example.com code=112 hash=0123456789abcdef0123456789abcdef";
        let clean = sanitize_error_text(raw, 400);
        assert!(!clean.contains("NguyenVanA"));
        assert!(clean.contains("C:\\Users\\<user>"));
        assert!(!clean.contains("secret123"));
        assert!(clean.contains("https://cdn.example.com/a.jpg?<redacted>"));
        assert!(!clean.contains("1943001684283423421"));
        assert!(clean.contains("<id>"));
        assert!(!clean.contains("abc.def.ghi"));
        assert!(!clean.contains("user@example.com"));
        assert!(clean.contains("<email>"));
        assert!(clean.contains("code=112"));
        assert!(clean.contains("<hash>"));

        let hdr_raw = "request failed (url=\"https://cdn.zdn.vn/x.jpg?sig=topsecret\") {cookie: zpw_sek=aaa; sid=bbb} [Authorization: Basic dXNlcjpwYXNz]";
        let hdr_clean = sanitize_error_text(hdr_raw, 400);
        assert!(!hdr_clean.contains("topsecret"));
        assert!(hdr_clean.contains("https://cdn.zdn.vn/x.jpg?<redacted>"));
        assert!(!hdr_clean.contains("aaa"));
        assert!(!hdr_clean.contains("bbb"));
        assert!(!hdr_clean.contains("dXNlcjpwYXNz"));

        let quoted_json = r#"password="MySecret123" token='TokVal99' {"api_key": "KeyABC", "zpw_sek": "SekXYZ"} C:\Users\Nguyen Van A\AppData\Local\teza.db teza-media://localhost/m?t=ProtoSecret&u=1 wss://chat.zalo.me/ws?sid=WsSecret user@corp.vn."#;
        let q_clean = sanitize_error_text(quoted_json, 500);
        assert!(!q_clean.contains("MySecret123"));
        assert!(!q_clean.contains("TokVal99"));
        assert!(!q_clean.contains("KeyABC"));
        assert!(!q_clean.contains("SekXYZ"));
        assert!(!q_clean.contains("Nguyen Van A"));
        assert!(q_clean.contains(r"C:\Users\<user>\AppData\Local\teza.db"));
        assert!(!q_clean.contains("ProtoSecret"));
        assert!(q_clean.contains("teza-media://localhost/m?<redacted>"));
        assert!(!q_clean.contains("WsSecret"));
        assert!(q_clean.contains("wss://chat.zalo.me/ws?<redacted>"));
        assert!(!q_clean.contains("user@corp.vn"));
        assert!(q_clean.contains("<email>"));
    }

    #[test]
    fn fingerprint_is_stable_and_groups_identical_errors() {
        let fp1 = compute_error_fingerprint("adb_sync", "bug", "ADB_TAR_PARSE", Some("adb_sync.rs:150"), "invalid header");
        let fp2 = compute_error_fingerprint("adb_sync", "bug", "ADB_TAR_PARSE", Some("adb_sync.rs:150"), "invalid header 2");
        let fp3 = compute_error_fingerprint("adb_sync", "bug", "ADB_VAULT_WRITE", Some("adb_sync.rs:150"), "invalid header");
        assert_eq!(fp1, fp2);
        assert_ne!(fp1, fp3);
        assert_eq!(fp1.len(), 16);
    }

    #[test]
    fn markdown_report_prioritizes_bugs_over_environment_noise() {
        let entries = vec![
            ErrorLogEntryDto {
                fingerprint: "aaaa1111bbbb2222".to_string(),
                error_class: ERROR_CLASS_ENVIRONMENT.to_string(),
                component: "adb_sync".to_string(),
                error_code: "ADB_DISCONNECTED".to_string(),
                message: "cable unplugged".to_string(),
                location: None,
                count: 5,
                first_ts_ms: 1,
                last_ts_ms: 2,
                app_version: "0.14.35".to_string(),
                os: "windows-x86_64".to_string(),
            },
            ErrorLogEntryDto {
                fingerprint: "cccc3333dddd4444".to_string(),
                error_class: ERROR_CLASS_BUG.to_string(),
                component: "adb_sync".to_string(),
                error_code: "ADB_TAR_PARSE".to_string(),
                message: "invalid tar header".to_string(),
                location: Some("adb_sync.rs:120".to_string()),
                count: 2,
                first_ts_ms: 1,
                last_ts_ms: 3,
                app_version: "0.14.35".to_string(),
                os: "windows-x86_64".to_string(),
            },
        ];
        let report = build_markdown_report(&entries, "0.14.35");
        assert!(report.contains("ADB_TAR_PARSE"));
        assert!(!report.contains("ADB_DISCONNECTED"));
        assert!(report.contains("v0.14.35"));
    }
}
