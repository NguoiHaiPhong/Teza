//! Standalone Teza Mini Apps sandbox runtime, SDK assets, built-ins, AI draft linter,
//! `.teza-app` packer/unpacker, `teza-app://` protocol resolver, `net_proxy`, and zero-server
//! Group Storage Drivers (`SharedFolderDriver` & `ZaloNativeDriver`).

// Public APIs are wired into Tauri commands and MCP bridge during the integration wave.
#![allow(dead_code)]

pub mod builtins;
pub mod drafts;
pub mod drivers;
pub mod hub_driver;
pub mod manifest;
pub mod net_proxy;
pub mod package;
pub mod protocol;
pub mod sdk_assets;
pub mod store_client;
pub mod xlsx_export;

#[allow(unused_imports)]
pub use builtins::{
    get_builtin_asset, get_builtin_miniapp, list_builtin_miniapps, pack_builtin_miniapp,
    BuiltinMiniApp, BUILTIN_ID_BILL_SPLIT, BUILTIN_ID_BULLETIN_BOARD,
    BUILTIN_ID_OVERTIME_REGISTER, BUILTIN_ID_QUICK_QUOTE, BUILTIN_ID_THREAD_NOTES,
    BUILTIN_MINIAPPS,
};
#[allow(unused_imports)]
pub use drafts::{
    bump_patch_semver, suggest_custom_app_id, validate_draft_file_map, validate_draft_id,
    DraftSummary, DraftValidationIssue, DraftValidationReport, DraftWorkspace, DraftWriteResult,
    ForkDraftOptions, ForkDraftResult, ValidationSeverity, MAX_DRAFT_FILES,
    MAX_DRAFT_SINGLE_FILE_BYTES, MAX_DRAFT_TOTAL_BYTES,
};
#[allow(unused_imports)]
pub use drivers::{
    encode_zalo_approval_message, encode_zalo_event_message,
    parse_and_verify_zalo_approval_message, parse_zalo_event_message, reduce_group_db_events,
    GroupAdminRoleSet, GroupApprovalRecord, GroupDbEvent, GroupDbFilter, GroupDbOperation,
    GroupDbRecord, GroupDriverKind, GroupStorageDriver, PendingGroupPackage, SharedFolderDriver,
    ZaloNativeDriver, ZALO_APPROVE_PREFIX, ZALO_EVENT_PREFIX,
};
#[allow(unused_imports)]
pub use manifest::{
    check_allowed_asset_extension, is_always_blocked_ip, is_internal_tauri_or_localhost_host,
    is_non_public_ip, parse_http_url, parse_ip_literal, validate_app_id, validate_ip_policy,
    validate_network_allowlist_entry, validate_relative_asset_path, validate_semver,
    validate_target_host_policy, ManifestValidationOptions, MiniAppManifest, MiniAppPermission,
    MiniAppPlacement, MiniAppScope, ParsedHttpOriginPattern, ParsedHttpUrl,
    FORBIDDEN_ASSET_EXTENSIONS, MINIAPP_SCHEMA_VERSION,
};
#[allow(unused_imports)]
pub use net_proxy::{
    validate_net_fetch_request, validate_resolved_ip_for_net_fetch, validate_url_against_manifest,
    NetFetchRequest, NetProxyPolicyOptions, ValidatedNetFetchRequest,
    NET_PROXY_DEFAULT_TIMEOUT_MS, NET_PROXY_MAX_HEADERS, NET_PROXY_MAX_REQUEST_BODY_BYTES,
    NET_PROXY_MAX_RESPONSE_BODY_BYTES, NET_PROXY_MAX_TIMEOUT_MS,
};
#[allow(unused_imports)]
pub use package::{
    build_stored_zip_bytes, build_teza_app_zip_bytes, build_teza_app_zip_bytes_with_options,
    crc32_ieee, inflate_raw_bounded, load_local_miniapp_package, load_miniapp_from_dir,
    load_miniapp_from_dir_with_options, pack_draft_to_teza_app, parse_teza_app_zip_bytes,
    parse_teza_app_zip_bytes_with_options, sha256_bytes, sha256_file, sha256_hex,
    unpack_teza_app_bytes_to_dir, unpack_teza_app_to_dir, validate_package_file_map,
    verify_sha256_hex, PackedMiniApp, PackedMiniAppInfo, Sha256Hasher, UnpackedMiniAppSummary,
    MAX_PACKAGE_ARCHIVE_BYTES, MAX_PACKAGE_FILES, MAX_PACKAGE_UNCOMPRESSED_BYTES,
    MAX_SINGLE_FILE_BYTES,
};
#[allow(unused_imports)]
pub use protocol::{
    build_strict_csp_header, inject_html_bootstrap, parse_teza_app_uri, resolve_mime_type,
    MiniAppProtocolResolver, MiniAppProtocolResponse, MiniAppProtocolRoute, ParsedMiniAppRequest,
    MINIAPP_ASSET_CSP, MINIAPP_HTML_CSP, TEZA_APP_DEFAULT_SDK_ORIGIN,
    TEZA_APP_DEFAULT_SDK_SCRIPT_URL, TEZA_APP_SCHEME,
};
#[allow(unused_imports)]
pub use sdk_assets::{
    get_sdk_asset, SDK_SPEC_MARKDOWN, SKILL_MD_CONTENT, TEZA_SDK_JS, TEZA_UI_CSS,
};
#[allow(unused_imports)]
pub use xlsx_export::{
    build_manpower_daily_xlsx, build_simple_table_xlsx, build_xlsx_from_rpc_params,
    iso_date_to_excel_serial_and_weekday, parse_manpower_daily_input, sanitize_excel_string,
    sanitize_xlsx_filename, ManpowerDailyRowInput, ManpowerDailySheetInput, ManpowerRowSpec,
    MANPOWER_ROW_SPECS,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::UNIX_EPOCH;

    fn unique_temp_dir(label: &str) -> PathBuf {
        let mut dir = std::env::temp_dir();
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        dir.push(format!(
            "teza-miniapp-int-{label}-{}-{nanos}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn every_builtin_miniapp_passes_static_security_linter_with_zero_errors_and_zero_warnings() {
        for app in BUILTIN_MINIAPPS {
            let files = app.to_file_map();
            let report = validate_draft_file_map(app.id, &files);
            assert!(
                report.valid && report.errors.is_empty(),
                "builtin '{}' failed linter errors: {:?}",
                app.id,
                report.errors
            );
            assert!(
                report.warnings.is_empty(),
                "builtin '{}' produced linter warnings: {:?}",
                app.id,
                report.warnings
            );
        }
    }

    #[test]
    fn end_to_end_draft_to_pack_approve_unpack_and_protocol_serve() {
        let root = unique_temp_dir("e2e");
        let data_dir = root.join("data");
        let nas_dir = root.join("nas");
        let drafts = DraftWorkspace::from_data_dir(&data_dir);

        // 1. Author a valid group draft inside isolated `ai_workspace/miniapps/ot-custom`.
        drafts
            .write_draft_file(
                "ot-custom",
                "manifest.json",
                r#"{
                    "schemaVersion": 1,
                    "id": "vn.teza.ot-custom",
                    "name": "Tăng ca tùy biến",
                    "version": "1.0.0",
                    "author": "AI Builder",
                    "description": "Mẫu tăng ca tạo từ vùng nháp AI.",
                    "scope": "group",
                    "placements": ["side-panel", "full"],
                    "entry": "index.html",
                    "icon": "icon.svg",
                    "permissions": ["theme:read", "group:info", "group:db", "ui:export_csv"],
                    "networkAllowlist": []
                }"#,
            )
            .unwrap();
        drafts
            .write_draft_file(
                "ot-custom",
                "icon.svg",
                r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#2563EB"/></svg>"##,
            )
            .unwrap();
        drafts
            .write_draft_file(
                "ot-custom",
                "index.html",
                r#"<!doctype html><html><head><link rel="stylesheet" href="teza-app://_sdk/teza-ui.css"></head><body><div class="tz-card">OK</div><script src="app.js" defer></script></body></html>"#,
            )
            .unwrap();
        drafts
            .write_draft_file(
                "ot-custom",
                "app.js",
                "Teza.group.getInfo().then(function(){ return Teza.groupDb.list('entries'); });",
            )
            .unwrap();

        let lint = drafts.validate_draft("ot-custom").unwrap();
        assert!(lint.valid, "{:?}", lint.errors);
        assert!(lint.warnings.is_empty(), "{:?}", lint.warnings);

        // 2. Preview draft via `teza-app://_draft/ot-custom/index.html`.
        let resolver = MiniAppProtocolResolver::from_data_dir(&data_dir);
        let preview_resp = resolver.resolve_request(
            "http://teza-app.localhost/_draft/ot-custom/index.html?token=preview_tok_001",
            None,
        );
        assert_eq!(preview_resp.status, 200);
        let preview_html = String::from_utf8(preview_resp.body).unwrap();
        assert!(preview_html.contains("window.__TEZA_CHANNEL_TOKEN__=\"preview_tok_001\""));
        assert!(preview_html.contains("http://teza-app.localhost/_sdk/teza-ui.css"));

        // 3. Pack draft to `.teza-app`, submit to SharedFolderDriver, approve as Admin, unpack, and serve.
        let pkg_out = root.join("ot-custom.teza-app");
        let packed_info = pack_draft_to_teza_app(&drafts.draft_dir("ot-custom").unwrap(), &pkg_out).unwrap();
        let pkg_bytes = fs::read(&pkg_out).unwrap();

        let shared = SharedFolderDriver::new(&nas_dir);
        let pending = shared
            .submit_pending_package("g_hr", &pkg_bytes, "u_member", 10_000)
            .unwrap();
        assert_eq!(pending.sha256, packed_info.sha256);

        let admins = GroupAdminRoleSet {
            creator_id: "u_boss".into(),
            admin_ids: vec![],
        };
        let approved = shared
            .approve_pending_package(
                "g_hr",
                "vn.teza.ot-custom",
                "1.0.0",
                &pending.sha256,
                "u_boss",
                &admins,
                11_000,
            )
            .unwrap();
        assert_eq!(approved.sha256, packed_info.sha256);

        // Unpack verified package into installed directory and serve via protocol resolver.
        let install_dest = resolver.installed_apps_dir().join("vn.teza.ot-custom");
        let unpacked =
            unpack_teza_app_to_dir(&pkg_out, &install_dest, Some(&approved.sha256)).unwrap();
        assert_eq!(unpacked.manifest.id, "vn.teza.ot-custom");

        let live_resp = resolver.resolve_request(
            "http://teza-app.localhost/app/vn.teza.ot-custom/index.html?token=live_tok_777",
            None,
        );
        assert_eq!(live_resp.status, 200);
        assert_eq!(live_resp.header("x-content-type-options"), Some("nosniff"));
        assert!(live_resp
            .header("content-security-policy")
            .unwrap()
            .contains("connect-src 'none'"));
        let live_html = String::from_utf8(live_resp.body).unwrap();
        assert!(live_html.contains("window.__TEZA_CHANNEL_TOKEN__=\"live_tok_777\""));

        let _ = fs::remove_dir_all(&root);
    }
}
