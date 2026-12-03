//! `Teza.net.fetch` request validator enforcing manifest `networkAllowlist`,
//! HTTP method/header/body/timeout limits, and strict SSRF protections.

use std::collections::BTreeMap;
use std::net::IpAddr;

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};

use crate::miniapps::manifest::{
    parse_http_url, validate_ip_policy, validate_network_allowlist_entry,
    validate_target_host_policy, MiniAppManifest, MiniAppPermission, ParsedHttpUrl,
};

pub const NET_PROXY_MAX_REQUEST_BODY_BYTES: usize = 512 * 1024;
pub const NET_PROXY_MAX_RESPONSE_BODY_BYTES: usize = 2 * 1024 * 1024;
pub const NET_PROXY_MAX_HEADERS: usize = 32;
pub const NET_PROXY_MAX_HEADER_NAME_BYTES: usize = 64;
pub const NET_PROXY_MAX_HEADER_VALUE_BYTES: usize = 4096;
pub const NET_PROXY_DEFAULT_TIMEOUT_MS: u64 = 15_000;
pub const NET_PROXY_MAX_TIMEOUT_MS: u64 = 30_000;

const ALLOWED_METHODS: &[&str] = &["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];

/// Headers that Mini Apps are never permitted to spoof on outbound proxied requests.
const FORBIDDEN_REQUEST_HEADERS: &[&str] = &[
    "host",
    "cookie",
    "set-cookie",
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "content-length",
    "origin",
    "referer",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-real-ip",
    "forwarded",
];

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetFetchRequest {
    pub url: String,
    #[serde(default = "default_get_method")]
    pub method: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

fn default_get_method() -> String {
    "GET".to_string()
}

#[derive(Debug, Clone, Copy)]
pub struct NetProxyPolicyOptions {
    pub allow_private_network_entries: bool,
    pub max_request_body_bytes: usize,
    pub max_response_body_bytes: usize,
    pub max_timeout_ms: u64,
}

impl Default for NetProxyPolicyOptions {
    fn default() -> Self {
        Self {
            allow_private_network_entries: false,
            max_request_body_bytes: NET_PROXY_MAX_REQUEST_BODY_BYTES,
            max_response_body_bytes: NET_PROXY_MAX_RESPONSE_BODY_BYTES,
            max_timeout_ms: NET_PROXY_MAX_TIMEOUT_MS,
        }
    }
}

/// Sanitized, policy-approved outbound HTTP request ready for execution by the host HTTP/relay client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedNetFetchRequest {
    pub url: String,
    pub parsed_url: ParsedHttpUrl,
    pub method: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
    pub timeout_ms: u64,
    pub max_response_bytes: usize,
}

/// Validates a `Teza.net.fetch` call strictly against the Mini App manifest and SSRF rules.
pub fn validate_net_fetch_request(
    manifest: &MiniAppManifest,
    req: &NetFetchRequest,
    options: NetProxyPolicyOptions,
) -> Result<ValidatedNetFetchRequest> {
    if !manifest.has_permission(MiniAppPermission::NetFetch) {
        bail!("Mini App '{}' không có quyền 'net:fetch'", manifest.id);
    }
    if manifest.network_allowlist.is_empty() {
        bail!(
            "Mini App '{}' chưa khai báo domain nào trong networkAllowlist",
            manifest.id
        );
    }

    let method = req.method.trim().to_ascii_uppercase();
    if !ALLOWED_METHODS.contains(&method.as_str()) {
        bail!("Phương thức HTTP không được phép trong Teza.net.fetch: '{method}'");
    }

    let parsed_url = validate_url_against_manifest(manifest, &req.url, options.allow_private_network_entries)?;

    if req.headers.len() > NET_PROXY_MAX_HEADERS {
        bail!("Số lượng HTTP header vượt quá giới hạn tối đa {NET_PROXY_MAX_HEADERS}");
    }
    let mut sanitized_headers = Vec::with_capacity(req.headers.len());
    for (raw_name, raw_value) in &req.headers {
        let name = raw_name.trim();
        if name.is_empty() || name.len() > NET_PROXY_MAX_HEADER_NAME_BYTES {
            bail!("Tên HTTP header rỗng hoặc quá dài: '{name}'");
        }
        if !is_valid_http_header_name(name) {
            bail!("Tên HTTP header chứa ký tự không hợp lệ: '{name}'");
        }
        let lower_name = name.to_ascii_lowercase();
        if FORBIDDEN_REQUEST_HEADERS.contains(&lower_name.as_str())
            || lower_name.starts_with("sec-")
            || lower_name.starts_with("proxy-")
        {
            bail!("HTTP header bị cấm trong Teza.net.fetch: '{name}'");
        }

        if raw_value.len() > NET_PROXY_MAX_HEADER_VALUE_BYTES {
            bail!("Giá trị HTTP header '{name}' vượt quá giới hạn {NET_PROXY_MAX_HEADER_VALUE_BYTES} bytes");
        }
        if raw_value
            .bytes()
            .any(|b| b == b'\r' || b == b'\n' || b == 0 || (b < 0x20 && b != b'\t') || b == 0x7F)
        {
            bail!("Giá trị HTTP header '{name}' chứa ký tự điều khiển / CRLF không hợp lệ");
        }
        sanitized_headers.push((name.to_string(), raw_value.trim().to_string()));
    }

    let body = match &req.body {
        Some(b) if !b.is_empty() => {
            if method == "GET" || method == "HEAD" {
                bail!("Phương thức {method} không được phép gửi request body");
            }
            if b.len() > options.max_request_body_bytes {
                bail!(
                    "Request body vượt quá giới hạn tối đa {} bytes",
                    options.max_request_body_bytes
                );
            }
            Some(b.as_bytes().to_vec())
        }
        _ => None,
    };

    let timeout_ms = req
        .timeout_ms
        .unwrap_or(NET_PROXY_DEFAULT_TIMEOUT_MS)
        .clamp(1_000, options.max_timeout_ms);

    Ok(ValidatedNetFetchRequest {
        url: req.url.trim().to_string(),
        parsed_url,
        method,
        headers: sanitized_headers,
        body,
        timeout_ms,
        max_response_bytes: options.max_response_body_bytes,
    })
}

/// Validates both initial request URLs and any HTTP redirect targets against the manifest allowlist + SSRF rules.
pub fn validate_url_against_manifest(
    manifest: &MiniAppManifest,
    raw_url: &str,
    allow_private: bool,
) -> Result<ParsedHttpUrl> {
    let parsed_url = parse_http_url(raw_url)?;
    validate_target_host_policy(&parsed_url.host, allow_private)?;

    let mut matched = false;
    for pattern_str in &manifest.network_allowlist {
        let pattern = validate_network_allowlist_entry(pattern_str, allow_private)?;
        if pattern.matches_url(&parsed_url) {
            matched = true;
            break;
        }
    }
    if !matched {
        bail!(
            "URL '{}' không nằm trong danh sách networkAllowlist của Mini App '{}'",
            raw_url.trim(),
            manifest.id
        );
    }

    Ok(parsed_url)
}

/// Validates a DNS-resolved IP address right before opening a TCP socket to block DNS-rebinding SSRF.
pub fn validate_resolved_ip_for_net_fetch(ip: IpAddr, allow_private: bool) -> Result<()> {
    validate_ip_policy(ip, allow_private)
}

fn is_valid_http_header_name(name: &str) -> bool {
    name.bytes().all(|b| {
        b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'!' | b'#' | b'$' | b'%' | b'&' | b'\'' | b'*' | b'+' | b'-' | b'.' | b'^' | b'_' | b'`' | b'|' | b'~'
            )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::manifest::MiniAppManifest;

    fn manifest_with_net(allowlist: &[&str]) -> MiniAppManifest {
        let list_json = serde_json::to_string(allowlist).unwrap();
        let raw = format!(
            r#"{{
                "schemaVersion": 1,
                "id": "vn.teza.net-client",
                "name": "Net Client",
                "version": "1.0.0",
                "scope": "personal",
                "placements": ["side-panel"],
                "entry": "index.html",
                "permissions": ["theme:read", "net:fetch"],
                "networkAllowlist": {list_json}
            }}"#
        );
        MiniAppManifest::parse_and_validate(&raw).unwrap()
    }

    #[test]
    fn enforces_allowlist_wildcard_ports_paths_and_methods() {
        let m = manifest_with_net(&[
            "https://api.example.com/v1/",
            "https://*.partner.example.org",
        ]);

        // Matching URLs succeed.
        let ok1 = validate_net_fetch_request(
            &m,
            &NetFetchRequest {
                url: "https://api.example.com/v1/rates?ccy=VND".into(),
                method: "get".into(),
                headers: BTreeMap::from([("Accept".into(), "application/json".into())]),
                body: None,
                timeout_ms: Some(5_000),
            },
            NetProxyPolicyOptions::default(),
        )
        .unwrap();
        assert_eq!(ok1.method, "GET");
        assert_eq!(ok1.timeout_ms, 5_000);

        let ok2 = validate_net_fetch_request(
            &m,
            &NetFetchRequest {
                url: "https://hr.partner.example.org/overtime".into(),
                method: "POST".into(),
                headers: BTreeMap::from([("Content-Type".into(), "application/json".into())]),
                body: Some(r#"{"hours":2}"#.into()),
                timeout_ms: Some(999_999),
            },
            NetProxyPolicyOptions::default(),
        )
        .unwrap();
        assert_eq!(ok2.timeout_ms, NET_PROXY_MAX_TIMEOUT_MS);

        // Non-matching path, path traversal, scheme, port, host, or suffix spoofing rejected.
        for bad_url in [
            "https://api.example.com/v1/../admin",
            "https://api.example.com/v1/%2e%2e/admin",
            "https://api.example.com/v2/rates",
            "http://api.example.com/v1/rates",
            "https://api.example.com:8443/v1/rates",
            "https://evil-partner.example.org/x",
            "https://partner.example.org/x",
            "https://other.example.com/v1/rates",
            "http://127.1:8080/v1/rates",
            "http://127.0.1/v1/rates",
        ] {
            assert!(
                validate_url_against_manifest(&m, bad_url, false).is_err(),
                "expected reject for {bad_url}"
            );
        }

        // Disallowed method & GET with body rejected.
        assert!(validate_net_fetch_request(
            &m,
            &NetFetchRequest {
                url: "https://api.example.com/v1/test".into(),
                method: "TRACE".into(),
                headers: BTreeMap::new(),
                body: None,
                timeout_ms: None,
            },
            NetProxyPolicyOptions::default(),
        )
        .is_err());

        assert!(validate_net_fetch_request(
            &m,
            &NetFetchRequest {
                url: "https://api.example.com/v1/test".into(),
                method: "GET".into(),
                headers: BTreeMap::new(),
                body: Some("disallowed".into()),
                timeout_ms: None,
            },
            NetProxyPolicyOptions::default(),
        )
        .is_err());
    }

    #[test]
    fn blocks_forbidden_headers_crlf_oversized_body_and_ssrf_ips() {
        let m = manifest_with_net(&["https://api.example.com"]);

        for bad_header in ["Cookie", "Host", "Sec-Fetch-Mode", "Proxy-Authorization", "X-Forwarded-For"] {
            assert!(
                validate_net_fetch_request(
                    &m,
                    &NetFetchRequest {
                        url: "https://api.example.com/ok".into(),
                        method: "GET".into(),
                        headers: BTreeMap::from([(bad_header.into(), "val".into())]),
                        body: None,
                        timeout_ms: None,
                    },
                    NetProxyPolicyOptions::default(),
                )
                .is_err(),
                "expected forbidden header {bad_header}"
            );
        }

        // CRLF header injection
        assert!(validate_net_fetch_request(
            &m,
            &NetFetchRequest {
                url: "https://api.example.com/ok".into(),
                method: "GET".into(),
                headers: BTreeMap::from([("X-Custom".into(), "ok\r\nX-Injected: 1".into())]),
                body: None,
                timeout_ms: None,
            },
            NetProxyPolicyOptions::default(),
        )
        .is_err());

        // Oversized body (> 512 KiB)
        assert!(validate_net_fetch_request(
            &m,
            &NetFetchRequest {
                url: "https://api.example.com/upload".into(),
                method: "POST".into(),
                headers: BTreeMap::new(),
                body: Some("A".repeat(NET_PROXY_MAX_REQUEST_BODY_BYTES + 1)),
                timeout_ms: None,
            },
            NetProxyPolicyOptions::default(),
        )
        .is_err());

        // DNS-rebinding resolved IP checks
        assert!(validate_resolved_ip_for_net_fetch("93.184.216.34".parse().unwrap(), false).is_ok());
        for bad_ip in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "::1",
            "fe80::1",
            "fc00::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
        ] {
            assert!(
                validate_resolved_ip_for_net_fetch(bad_ip.parse().unwrap(), false).is_err(),
                "expected SSRF block for {bad_ip}"
            );
        }
    }
}
