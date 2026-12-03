//! `teza-app://` custom URI protocol parser, MIME resolver, HTML SDK bootstrap injector,
//! strict sandbox CSP builder, and asset resolver (`_sdk/*`, `builtin/*`, `app/*`, `_draft/*`).

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{anyhow, bail, Result};

use crate::miniapps::builtins;
use crate::miniapps::drafts::{validate_draft_id, DraftWorkspace};
use crate::miniapps::manifest::{validate_app_id, validate_relative_asset_path};
use crate::miniapps::package::MAX_SINGLE_FILE_BYTES;
use crate::miniapps::sdk_assets;

pub const TEZA_APP_SCHEME: &str = "teza-app";
pub const TEZA_APP_DEFAULT_SDK_ORIGIN: &str = "http://teza-app.localhost";
pub const TEZA_APP_DEFAULT_SDK_SCRIPT_URL: &str = "http://teza-app.localhost/_sdk/teza-sdk.js";

/// Strict Content-Security-Policy for HTML / JS / CSS Mini App documents.
///
/// Key invariants:
/// - `connect-src 'none'` (blocks direct fetch/XHR/WebSocket/EventSource/sendBeacon)
/// - `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`
/// - Zero external `http://` or `https://` origins (only `teza-app.localhost` / `teza-app:`)
/// - Zero `'unsafe-eval'`
pub const MINIAPP_HTML_CSP: &str = "default-src 'self' http://teza-app.localhost https://teza-app.localhost teza-app: data: blob:; script-src 'self' http://teza-app.localhost https://teza-app.localhost teza-app: 'unsafe-inline'; style-src 'self' http://teza-app.localhost https://teza-app.localhost teza-app: 'unsafe-inline'; img-src 'self' http://teza-app.localhost https://teza-app.localhost teza-app: data: blob:; font-src 'self' http://teza-app.localhost https://teza-app.localhost teza-app: data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; child-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";

/// Ultra-strict CSP for non-HTML static assets (especially SVG files).
pub const MINIAPP_ASSET_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MiniAppProtocolRoute {
    Sdk {
        path: String,
    },
    Builtin {
        app_id: String,
        asset_path: String,
    },
    Installed {
        app_id: String,
        asset_path: String,
    },
    Draft {
        draft_id: String,
        asset_path: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedMiniAppRequest {
    pub route: MiniAppProtocolRoute,
    pub channel_token: Option<String>,
    pub sdk_origin: String,
}

/// Complete HTTP-style response emitted by `MiniAppProtocolResolver`.
#[derive(Debug, Clone)]
pub struct MiniAppProtocolResponse {
    pub status: u16,
    pub content_type: String,
    pub csp: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl MiniAppProtocolResponse {
    pub fn ok(content_type: &str, csp: &str, body: Vec<u8>) -> Self {
        let headers = vec![
            ("content-type".to_string(), content_type.to_string()),
            ("content-security-policy".to_string(), csp.to_string()),
            ("x-content-type-options".to_string(), "nosniff".to_string()),
            ("referrer-policy".to_string(), "no-referrer".to_string()),
            ("cache-control".to_string(), "no-store".to_string()),
        ];
        Self {
            status: 200,
            content_type: content_type.to_string(),
            csp: csp.to_string(),
            headers,
            body,
        }
    }

    pub fn error(status: u16, message: impl Into<String>) -> Self {
        let msg = message.into();
        let headers = vec![
            (
                "content-type".to_string(),
                "text/plain; charset=utf-8".to_string(),
            ),
            (
                "content-security-policy".to_string(),
                MINIAPP_ASSET_CSP.to_string(),
            ),
            ("x-content-type-options".to_string(), "nosniff".to_string()),
            ("referrer-policy".to_string(), "no-referrer".to_string()),
            ("cache-control".to_string(), "no-store".to_string()),
        ];
        Self {
            status,
            content_type: "text/plain; charset=utf-8".to_string(),
            csp: MINIAPP_ASSET_CSP.to_string(),
            headers,
            body: msg.into_bytes(),
        }
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    /// Converts directly into a `tauri::http::Response<Vec<u8>>` for `register_asynchronous_uri_scheme_protocol`.
    pub fn into_tauri_response(self) -> tauri::http::Response<Vec<u8>> {
        let mut builder = tauri::http::Response::builder().status(self.status);
        for (k, v) in &self.headers {
            builder = builder.header(k.as_str(), v.as_str());
        }
        builder.body(self.body).unwrap_or_else(|_| {
            tauri::http::Response::builder()
                .status(500)
                .header("content-type", "text/plain; charset=utf-8")
                .header("x-content-type-options", "nosniff")
                .body(b"Failed to build Mini App protocol response".to_vec())
                .expect("static 500 response")
        })
    }
}

/// Builds the strict CSP header value for a given content type.
pub fn build_strict_csp_header(is_html: bool) -> &'static str {
    if is_html {
        MINIAPP_HTML_CSP
    } else {
        MINIAPP_ASSET_CSP
    }
}

/// Resolves an HTTP `Content-Type` header from a Mini App asset path extension.
pub fn resolve_mime_type(path: &str) -> &'static str {
    let lower = path.trim().to_ascii_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".csv") {
        "text/csv; charset=utf-8"
    } else if lower.ends_with(".txt") || lower.ends_with(".md") {
        "text/plain; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

/// Parses a `teza-app://` (or Windows WebView2 `http(s)://teza-app.localhost/...`) URI
/// into a validated `ParsedMiniAppRequest`.
pub fn parse_teza_app_uri(raw_uri: &str) -> Result<ParsedMiniAppRequest> {
    let trimmed = raw_uri.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        bail!("URI teza-app rỗng hoặc vượt quá độ dài cho phép");
    }
    if trimmed.bytes().any(|b| b < 0x20 || b == 0x7F) {
        bail!("URI teza-app chứa ký tự điều khiển không hợp lệ");
    }

    let without_frag = trimmed.split('#').next().unwrap_or(trimmed);
    let (before_query, query_opt) = match without_frag.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (without_frag, None),
    };

    let (sdk_origin, raw_route_path) = if let Some(rest) =
        before_query.strip_prefix("http://teza-app.localhost")
    {
        if !rest.is_empty() && !rest.starts_with('/') {
            bail!("Host URI không hợp lệ (không khớp chính xác teza-app.localhost)");
        }
        ("http://teza-app.localhost".to_string(), rest.to_string())
    } else if let Some(rest) = before_query.strip_prefix("https://teza-app.localhost") {
        if !rest.is_empty() && !rest.starts_with('/') {
            bail!("Host URI không hợp lệ (không khớp chính xác teza-app.localhost)");
        }
        ("https://teza-app.localhost".to_string(), rest.to_string())
    } else if let Some(rest) = before_query.strip_prefix("teza-app://") {
        // Handle both `teza-app://localhost/_sdk/...` and `teza-app://_sdk/...`
        let trimmed_rest = rest.trim_start_matches('/');
        if let Some(after_local) = trimmed_rest.strip_prefix("localhost/") {
            (
                TEZA_APP_DEFAULT_SDK_ORIGIN.to_string(),
                format!("/{after_local}"),
            )
        } else if trimmed_rest == "localhost" {
            (TEZA_APP_DEFAULT_SDK_ORIGIN.to_string(), "/".to_string())
        } else {
            (
                TEZA_APP_DEFAULT_SDK_ORIGIN.to_string(),
                format!("/{trimmed_rest}"),
            )
        }
    } else {
        bail!("URI không thuộc giao thức hợp lệ teza-app:// hoặc teza-app.localhost");
    };

    let decoded_path = percent_decode_strict(&raw_route_path)?;
    if decoded_path.contains('\\') || decoded_path.contains('\0') {
        bail!("URI teza-app chứa ký tự đường dẫn không an toàn");
    }
    let clean_path = decoded_path.trim_start_matches('/');
    if clean_path.is_empty() {
        bail!("URI teza-app thiếu đường dẫn tài nguyên");
    }

    let route = parse_route_segments(clean_path)?;
    let channel_token = parse_channel_token_from_query(query_opt)?;

    Ok(ParsedMiniAppRequest {
        route,
        channel_token,
        sdk_origin,
    })
}

fn parse_route_segments(clean_path: &str) -> Result<MiniAppProtocolRoute> {
    let mut parts = clean_path.splitn(2, '/');
    let first = parts.next().unwrap_or("");
    let rest = parts.next().unwrap_or("");

    match first {
        "_sdk" => {
            let norm = validate_relative_asset_path(rest)?;
            Ok(MiniAppProtocolRoute::Sdk { path: norm })
        }
        "_draft" => {
            let (draft_id, asset_raw) = split_id_and_asset(rest)?;
            validate_draft_id(draft_id)?;
            let asset_path = validate_relative_asset_path(asset_raw)?;
            Ok(MiniAppProtocolRoute::Draft {
                draft_id: draft_id.to_string(),
                asset_path,
            })
        }
        "builtin" => {
            let (app_id, asset_raw) = split_id_and_asset(rest)?;
            validate_app_id(app_id)?;
            let asset_path = validate_relative_asset_path(asset_raw)?;
            Ok(MiniAppProtocolRoute::Builtin {
                app_id: app_id.to_string(),
                asset_path,
            })
        }
        "app" => {
            let (app_id, asset_raw) = split_id_and_asset(rest)?;
            validate_app_id(app_id)?;
            let asset_path = validate_relative_asset_path(asset_raw)?;
            Ok(MiniAppProtocolRoute::Installed {
                app_id: app_id.to_string(),
                asset_path,
            })
        }
        other => {
            // Shorthand `teza-app://<app_id>/<asset_path>` maps to Installed.
            validate_app_id(other)?;
            let asset_raw = if rest.is_empty() { "index.html" } else { rest };
            let asset_path = validate_relative_asset_path(asset_raw)?;
            Ok(MiniAppProtocolRoute::Installed {
                app_id: other.to_string(),
                asset_path,
            })
        }
    }
}

fn split_id_and_asset(rest: &str) -> Result<(&str, &str)> {
    let trimmed = rest.trim_start_matches('/');
    if trimmed.is_empty() {
        bail!("Thiếu mã ứng dụng hoặc mã bản nháp trong URI teza-app");
    }
    match trimmed.split_once('/') {
        Some((id, asset)) if !asset.is_empty() => Ok((id, asset)),
        Some((id, _)) => Ok((id, "index.html")),
        None => Ok((trimmed, "index.html")),
    }
}

fn parse_channel_token_from_query(query: Option<&str>) -> Result<Option<String>> {
    let Some(q) = query else {
        return Ok(None);
    };
    for pair in q.split('&') {
        if pair.is_empty() {
            continue;
        }
        if let Some((k, v)) = pair.split_once('=') {
            if k == "token" || k == "t" {
                let decoded = percent_decode_strict(v)?;
                if decoded.is_empty() {
                    return Ok(None);
                }
                if decoded.len() > 128
                    || !decoded
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                {
                    bail!("channelToken trong query không hợp lệ");
                }
                return Ok(Some(decoded));
            }
        }
    }
    Ok(None)
}

fn percent_decode_strict(input: &str) -> Result<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                bail!("Chuỗi percent-encoding bị cắt cụt trong URI");
            }
            let hi = (bytes[i + 1] as char)
                .to_digit(16)
                .ok_or_else(|| anyhow!("Ký tự hex không hợp lệ trong URI"))?;
            let lo = (bytes[i + 2] as char)
                .to_digit(16)
                .ok_or_else(|| anyhow!("Ký tự hex không hợp lệ trong URI"))?;
            let val = ((hi << 4) | lo) as u8;
            if val == 0 {
                bail!("URI chứa byte NUL (%00) bị cấm");
            }
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| anyhow!("URI không phải UTF-8 hợp lệ"))
}

/// Injects the Teza channel token and frozen SDK `<script>` bootstrap into an HTML document,
/// and rewrites `teza-app://_sdk/` links to the active protocol origin (e.g. `http://teza-app.localhost/_sdk/`).
pub fn inject_html_bootstrap(html: &str, channel_token: &str, sdk_script_url: &str) -> String {
    let sdk_origin = sdk_script_url
        .strip_suffix("/_sdk/teza-sdk.js")
        .unwrap_or(TEZA_APP_DEFAULT_SDK_ORIGIN);

    // Rewrite `teza-app://_sdk/` references so `<link href="teza-app://_sdk/teza-ui.css">`
    // works identically on Windows WebView2 (`http://teza-app.localhost`) and macOS/Linux.
    let rewritten = html.replace("teza-app://_sdk/", &format!("{sdk_origin}/_sdk/"));

    let escaped_token = serde_json::to_string(channel_token)
        .unwrap_or_else(|_| "\"\"".to_string())
        .replace("</", "<\\/")
        .replace("<!--", "<\\!--");
    let escaped_src = sdk_script_url
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");

    let snippet = format!(
        "<script>window.__TEZA_CHANNEL_TOKEN__={escaped_token};</script><script src=\"{escaped_src}\"></script>"
    );

    if let Some(insert_pos) = find_head_open_tag_end(&rewritten) {
        let mut out = String::with_capacity(rewritten.len() + snippet.len() + 2);
        out.push_str(&rewritten[..insert_pos]);
        out.push('\n');
        out.push_str(&snippet);
        out.push_str(&rewritten[insert_pos..]);
        out
    } else {
        format!("{snippet}\n{rewritten}")
    }
}

fn find_head_open_tag_end(html: &str) -> Option<usize> {
    let lower = html.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let Some(lt_rel) = lower[i..].find('<') else {
            break;
        };
        let pos = i + lt_rel;
        // Skip HTML comments (`<!-- ... -->`) so a commented `<head>` cannot trap injected SDK bootstrap.
        if lower[pos..].starts_with("<!--") {
            let end_rel = lower[pos + 4..].find("-->")?;
            i = pos + 4 + end_rel + 3;
            continue;
        }
        if lower[pos..].starts_with("<head") {
            let after = pos + 5;
            let next_b = bytes.get(after).copied();
            if matches!(
                next_b,
                Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\r') | Some(b'\n') | Some(b'/')
            ) {
                if let Some(gt_rel) = lower[after..].find('>') {
                    return Some(after + gt_rel + 1);
                }
            }
        }
        i = pos + 1;
    }
    None
}

/// Resolves and serves `teza-app://` protocol requests from embedded SDK, built-ins,
/// installed app directories, and isolated AI draft workspaces.
#[derive(Debug, Clone)]
pub struct MiniAppProtocolResolver {
    installed_apps_dir: PathBuf,
    drafts: DraftWorkspace,
}

impl MiniAppProtocolResolver {
    pub fn new(installed_apps_dir: impl Into<PathBuf>, drafts: DraftWorkspace) -> Self {
        Self {
            installed_apps_dir: installed_apps_dir.into(),
            drafts,
        }
    }

    pub fn from_data_dir(data_dir: &Path) -> Self {
        Self {
            installed_apps_dir: data_dir.join("miniapps").join("installed"),
            drafts: DraftWorkspace::from_data_dir(data_dir),
        }
    }

    pub fn installed_apps_dir(&self) -> &Path {
        &self.installed_apps_dir
    }

    pub fn drafts(&self) -> &DraftWorkspace {
        &self.drafts
    }

    /// Resolves a `teza-app://` URI and produces a security-hardened `MiniAppProtocolResponse`.
    pub fn resolve_request(
        &self,
        uri: &str,
        fallback_channel_token: Option<&str>,
    ) -> MiniAppProtocolResponse {
        let parsed = match parse_teza_app_uri(uri) {
            Ok(p) => p,
            Err(e) => return MiniAppProtocolResponse::error(400, format!("Bad Request: {e}")),
        };

        let effective_token = parsed
            .channel_token
            .as_deref()
            .or(fallback_channel_token)
            .unwrap_or("");
        let sdk_script_url = format!("{}/_sdk/teza-sdk.js", parsed.sdk_origin);

        match parsed.route {
            MiniAppProtocolRoute::Sdk { path } => match sdk_assets::get_sdk_asset(&path) {
                Some((mime, bytes)) => {
                    MiniAppProtocolResponse::ok(mime, MINIAPP_HTML_CSP, bytes.to_vec())
                }
                None => MiniAppProtocolResponse::error(404, "SDK asset not found"),
            },

            MiniAppProtocolRoute::Builtin { app_id, asset_path } => {
                match builtins::get_builtin_asset(&app_id, &asset_path) {
                    Some(bytes) => build_asset_response(
                        &asset_path,
                        bytes.to_vec(),
                        effective_token,
                        &sdk_script_url,
                    ),
                    None => MiniAppProtocolResponse::error(404, "Built-in Mini App asset not found"),
                }
            }

            MiniAppProtocolRoute::Installed { app_id, asset_path } => {
                match read_installed_app_asset(&self.installed_apps_dir, &app_id, &asset_path) {
                    Ok(bytes) => build_asset_response(
                        &asset_path,
                        bytes,
                        effective_token,
                        &sdk_script_url,
                    ),
                    Err(e) => MiniAppProtocolResponse::error(404, format!("Asset not found: {e}")),
                }
            }

            MiniAppProtocolRoute::Draft {
                draft_id,
                asset_path,
            } => match self.drafts.read_draft_file_bytes(&draft_id, &asset_path) {
                Ok(bytes) => build_asset_response(
                    &asset_path,
                    bytes,
                    effective_token,
                    &sdk_script_url,
                ),
                Err(e) => MiniAppProtocolResponse::error(404, format!("Draft asset not found: {e}")),
            },
        }
    }
}

fn build_asset_response(
    asset_path: &str,
    raw_bytes: Vec<u8>,
    channel_token: &str,
    sdk_script_url: &str,
) -> MiniAppProtocolResponse {
    let mime = resolve_mime_type(asset_path);
    let is_html = mime.starts_with("text/html");
    let csp = build_strict_csp_header(is_html || mime.contains("javascript") || mime.starts_with("text/css"));

    if is_html {
        let html = String::from_utf8_lossy(&raw_bytes);
        let injected = inject_html_bootstrap(&html, channel_token, sdk_script_url);
        MiniAppProtocolResponse::ok(mime, MINIAPP_HTML_CSP, injected.into_bytes())
    } else {
        MiniAppProtocolResponse::ok(mime, csp, raw_bytes)
    }
}

fn read_installed_app_asset(
    installed_root: &Path,
    app_id: &str,
    rel_path: &str,
) -> Result<Vec<u8>> {
    validate_app_id(app_id)?;
    let norm = validate_relative_asset_path(rel_path)?;

    let app_root = installed_root.join(app_id);
    if !app_root.exists() {
        bail!("Mini App '{app_id}' chưa được cài đặt");
    }
    let root_meta = fs::symlink_metadata(&app_root)?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        bail!("Thư mục cài đặt Mini App không hợp lệ");
    }

    let mut target = app_root.clone();
    for seg in norm.split('/') {
        target.push(seg);
        let meta = fs::symlink_metadata(&target)
            .map_err(|_| anyhow!("Không tìm thấy tệp '{norm}'"))?;
        if meta.file_type().is_symlink() {
            bail!("Từ chối symlink trong Mini App đã cài: '{norm}'");
        }
    }

    let canon_root = fs::canonicalize(&app_root)?;
    let canon_target = fs::canonicalize(&target)?;
    if !canon_target.starts_with(&canon_root) {
        bail!("Đường dẫn tài nguyên vượt ra ngoài thư mục Mini App");
    }

    let meta = fs::metadata(&canon_target)?;
    if !meta.is_file() || meta.len() > MAX_SINGLE_FILE_BYTES {
        bail!("Tài nguyên không phải tệp thường hoặc vượt giới hạn dung lượng");
    }

    Ok(fs::read(&canon_target)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::builtins::BUILTIN_ID_THREAD_NOTES;

    fn unique_temp_dir(label: &str) -> PathBuf {
        let mut dir = std::env::temp_dir();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        dir.push(format!("teza-miniapp-proto-{label}-{}-{nanos}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_all_uri_forms_and_blocks_traversal() {
        let r1 = parse_teza_app_uri("http://teza-app.localhost/_sdk/teza-sdk.js").unwrap();
        assert_eq!(
            r1.route,
            MiniAppProtocolRoute::Sdk {
                path: "teza-sdk.js".into()
            }
        );

        let r2 = parse_teza_app_uri(
            "http://teza-app.localhost/builtin/vn.teza.thread-notes/index.html?token=abc12345_XYZ",
        )
        .unwrap();
        assert_eq!(
            r2.route,
            MiniAppProtocolRoute::Builtin {
                app_id: "vn.teza.thread-notes".into(),
                asset_path: "index.html".into()
            }
        );
        assert_eq!(r2.channel_token.as_deref(), Some("abc12345_XYZ"));

        let r3 = parse_teza_app_uri("teza-app://_draft/my-draft/assets/app.js?t=tok_999999").unwrap();
        assert_eq!(
            r3.route,
            MiniAppProtocolRoute::Draft {
                draft_id: "my-draft".into(),
                asset_path: "assets/app.js".into()
            }
        );
        assert_eq!(r3.channel_token.as_deref(), Some("tok_999999"));

        let r4 = parse_teza_app_uri("teza-app://localhost/app/vn.teza.custom/index.html").unwrap();
        assert_eq!(
            r4.route,
            MiniAppProtocolRoute::Installed {
                app_id: "vn.teza.custom".into(),
                asset_path: "index.html".into()
            }
        );

        // Traversal, host-prefix spoof & malformed URI rejections
        for bad in [
            "http://teza-app.localhostevil.com/index.html",
            "https://teza-app.localhost.attacker.example/index.html",
            "http://teza-app.localhost/_draft/my-draft/%2e%2e/secret.txt",
            "http://teza-app.localhost/builtin/vn.teza.thread-notes/../../etc/passwd",
            "http://evil.example/_sdk/teza-sdk.js",
            "teza-app://_draft/../escape/index.html",
            "http://teza-app.localhost/app/vn.teza.custom/a%00b.html",
        ] {
            assert!(parse_teza_app_uri(bad).is_err(), "expected URI reject: {bad}");
        }
    }

    #[test]
    fn html_bootstrap_injection_and_csp_headers_are_strict() {
        let raw_html = r#"<!doctype html><html><head><link rel="stylesheet" href="teza-app://_sdk/teza-ui.css"></head><body>Hi</body></html>"#;
        let injected = inject_html_bootstrap(
            raw_html,
            "tok_secret_123",
            TEZA_APP_DEFAULT_SDK_SCRIPT_URL,
        );
        assert!(injected.contains(
            r#"<script>window.__TEZA_CHANNEL_TOKEN__="tok_secret_123";</script><script src="http://teza-app.localhost/_sdk/teza-sdk.js"></script>"#
        ));
        assert!(injected.contains(r#"href="http://teza-app.localhost/_sdk/teza-ui.css""#));

        // Commented `<head>` must be skipped so injected bootstrap never lands inside an HTML comment (P0-2).
        let commented_head = r#"<!doctype html><!-- <head>fake</head> --><html><head><title>Real</title></head><body>Hi</body></html>"#;
        let injected_comment = inject_html_bootstrap(
            commented_head,
            "tok_real_head",
            TEZA_APP_DEFAULT_SDK_SCRIPT_URL,
        );
        let comment_end = injected_comment.find("-->").unwrap();
        let token_pos = injected_comment.find("window.__TEZA_CHANNEL_TOKEN__").unwrap();
        assert!(token_pos > comment_end, "bootstrap must be injected after HTML comment");

        // CSP locks down frames and workers in addition to connect-src (P0-2).
        assert!(MINIAPP_HTML_CSP.contains("connect-src 'none'"));
        assert!(MINIAPP_HTML_CSP.contains("frame-src 'none'"));
        assert!(MINIAPP_HTML_CSP.contains("worker-src 'none'"));

        // Script breakout attempt in token is safely escaped.
        let safe = inject_html_bootstrap(raw_html, "</script><script>alert(1)", TEZA_APP_DEFAULT_SDK_SCRIPT_URL);
        assert!(!safe.contains("</script><script>alert(1)"));
        assert!(safe.contains("<\\/script>"));
    }

    #[test]
    fn resolver_serves_sdk_builtin_installed_and_draft_with_strict_headers() {
        let data_dir = unique_temp_dir("resolver");
        let resolver = MiniAppProtocolResolver::from_data_dir(&data_dir);

        // 1. SDK asset
        let sdk_resp = resolver.resolve_request("http://teza-app.localhost/_sdk/teza-sdk.js", None);
        assert_eq!(sdk_resp.status, 200);
        assert_eq!(sdk_resp.header("x-content-type-options"), Some("nosniff"));
        let csp = sdk_resp.header("content-security-policy").unwrap();
        assert!(csp.contains("connect-src 'none'"));
        assert!(csp.contains("object-src 'none'"));

        // 2. Builtin HTML with injected token
        let builtin_resp = resolver.resolve_request(
            &format!("http://teza-app.localhost/builtin/{BUILTIN_ID_THREAD_NOTES}/index.html?token=session_tok_99"),
            None,
        );
        assert_eq!(builtin_resp.status, 200);
        assert!(builtin_resp.content_type.starts_with("text/html"));
        let body = String::from_utf8(builtin_resp.body).unwrap();
        assert!(body.contains("window.__TEZA_CHANNEL_TOKEN__=\"session_tok_99\""));
        assert!(body.contains("http://teza-app.localhost/_sdk/teza-sdk.js"));

        // 3. Installed app asset
        let inst_dir = resolver.installed_apps_dir().join("vn.teza.custom");
        fs::create_dir_all(&inst_dir).unwrap();
        fs::write(inst_dir.join("index.html"), "<html><head></head><body>Custom</body></html>").unwrap();
        let inst_resp = resolver.resolve_request(
            "http://teza-app.localhost/app/vn.teza.custom/index.html?token=inst_tok_42",
            None,
        );
        assert_eq!(inst_resp.status, 200);
        assert!(String::from_utf8(inst_resp.body).unwrap().contains("inst_tok_42"));

        // 4. Draft preview asset
        resolver
            .drafts()
            .write_draft_file("demo-draft", "index.html", "<html><head></head><body>Draft</body></html>")
            .unwrap();
        let draft_resp = resolver.resolve_request(
            "http://teza-app.localhost/_draft/demo-draft/index.html?token=draft_tok_77",
            None,
        );
        assert_eq!(draft_resp.status, 200);
        assert!(String::from_utf8(draft_resp.body).unwrap().contains("draft_tok_77"));

        // 5. SVG gets non-HTML ultra-strict CSP
        let svg_resp = resolver.resolve_request(
            &format!("http://teza-app.localhost/builtin/{BUILTIN_ID_THREAD_NOTES}/icon.svg"),
            None,
        );
        assert_eq!(svg_resp.status, 200);
        assert_eq!(svg_resp.content_type, "image/svg+xml");
        assert!(svg_resp
            .header("content-security-policy")
            .unwrap()
            .contains("default-src 'none'"));

        let _ = fs::remove_dir_all(&data_dir);
    }
}
