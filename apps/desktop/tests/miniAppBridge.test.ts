import test from "node:test";
import assert from "node:assert/strict";
import {
  MINIAPP_EVENT_TYPE,
  MINIAPP_IFRAME_SANDBOX,
  MINIAPP_RPC_REQ_TYPE,
  MINIAPP_RPC_RES_TYPE,
  MINIAPP_SIDEPANEL_MAX_WIDTH,
  MINIAPP_SIDEPANEL_MIN_WIDTH,
  UTF8_BOM,
  assertSafeIframeSandbox,
  buildMiniAppDemoSrcDoc,
  buildMiniAppForwardedMessagePayload,
  buildMiniAppHostEvent,
  buildMiniAppRpcResponse,
  buildMiniAppThemePayload,
  buildMiniAppThreadContextPayload,
  canTransitionGroupBinding,
  categorizeMiniAppPermission,
  clampMiniAppSidePanelWidth,
  compareSemver,
  detectPermissionEscalation,
  escapeCsvCell,
  escapeInlineScriptJson,
  filterPersonalMiniAppsForPanel,
  formatHubChallengeMessage,
  generateUtf8BomCsv,
  getGroupBindingStatusTone,
  getMissingSensitivePermissions,
  groupPermissionsByCategory,
  hasNetworkAccess,
  isMiniAppPermissionDeclared,
  isMiniAppPermissionGranted,
  isSensitiveMiniAppPermission,
  isStoreUpdateAvailable,
  isTrustedMiniAppIframeSource,
  isUserGroupAdmin,
  isValidMinisignPublicKey,
  isValidPngDataUrl,
  mergeComposerInsertText,
  normalizeGroupBindingStatus,
  normalizeStoreSourceUrl,
  partitionGroupBindings,
  resolveMiniAppRpcThreadId,
  sanitizeCsvFilename,
  sanitizePngFilename,
  sanitizeXlsxFilename,
  shouldCloseMiniAppSessionOnThreadChange,
  validateMiniAppRpcRequest,
} from "../src/utils/miniAppBridge.ts";
import type { MiniAppGroupBindingDto, MiniAppManifestDto } from "../src/types.ts";

test("MINIAPP_IFRAME_SANDBOX enforces opaque origin without dangerous tokens", () => {
  assert.equal(MINIAPP_IFRAME_SANDBOX, "allow-scripts allow-forms");
  assert.equal(assertSafeIframeSandbox(MINIAPP_IFRAME_SANDBOX), true);
  assert.equal(assertSafeIframeSandbox("allow-scripts allow-forms allow-same-origin"), false);
  assert.equal(assertSafeIframeSandbox("allow-scripts allow-top-navigation"), false);
  assert.equal(
    assertSafeIframeSandbox("allow-scripts allow-top-navigation-by-user-activation"),
    false,
  );
  assert.equal(assertSafeIframeSandbox("allow-scripts allow-popups"), false);
  assert.equal(assertSafeIframeSandbox("allow-forms"), false);
});

test("isTrustedMiniAppIframeSource enforces exact iframe contentWindow identity", () => {
  const winA = { id: "iframe-a" };
  const winB = { id: "iframe-b" };
  assert.equal(isTrustedMiniAppIframeSource(winA, winA), true);
  assert.equal(isTrustedMiniAppIframeSource(winA, winB), false);
  assert.equal(isTrustedMiniAppIframeSource(null, winA), false);
  assert.equal(isTrustedMiniAppIframeSource(winA, null), false);
});

test("validateMiniAppRpcRequest strictly checks channelToken, requestId, method, and params", () => {
  const token = "a".repeat(64);

  const valid = validateMiniAppRpcRequest(
    {
      type: MINIAPP_RPC_REQ_TYPE,
      channelToken: token,
      requestId: "req-42",
      method: "groupDb.put",
      params: { collection: "overtime", recordId: "r1", payload: { hours: 2 } },
    },
    token,
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.request.requestId, "req-42");
    assert.equal(valid.request.method, "groupDb.put");
    assert.deepEqual(valid.request.params, {
      collection: "overtime",
      recordId: "r1",
      payload: { hours: 2 },
    });
  }

  // Wrong channel token
  assert.deepEqual(
    validateMiniAppRpcRequest(
      {
        type: MINIAPP_RPC_REQ_TYPE,
        channelToken: "b".repeat(64),
        requestId: "req-1",
        method: "theme.get",
      },
      token,
    ),
    { ok: false, reason: "invalid_channel_token" },
  );

  // Wrong type
  assert.deepEqual(
    validateMiniAppRpcRequest(
      { type: "other", channelToken: token, requestId: "req-1", method: "theme.get" },
      token,
    ),
    { ok: false, reason: "invalid_type" },
  );

  // Control chars or empty requestId
  assert.deepEqual(
    validateMiniAppRpcRequest(
      { type: MINIAPP_RPC_REQ_TYPE, channelToken: token, requestId: "req\n1", method: "theme.get" },
      token,
    ),
    { ok: false, reason: "invalid_request_id" },
  );
  assert.deepEqual(
    validateMiniAppRpcRequest(
      { type: MINIAPP_RPC_REQ_TYPE, channelToken: token, requestId: "   ", method: "theme.get" },
      token,
    ),
    { ok: false, reason: "invalid_request_id" },
  );

  // Invalid method characters
  assert.deepEqual(
    validateMiniAppRpcRequest(
      { type: MINIAPP_RPC_REQ_TYPE, channelToken: token, requestId: "req-1", method: "../hack" },
      token,
    ),
    { ok: false, reason: "invalid_method" },
  );

  // Array params rejected
  assert.deepEqual(
    validateMiniAppRpcRequest(
      {
        type: MINIAPP_RPC_REQ_TYPE,
        channelToken: token,
        requestId: "req-1",
        method: "local.get",
        params: ["not-a-record"],
      },
      token,
    ),
    { ok: false, reason: "invalid_params" },
  );

  // Non-object envelope rejected
  assert.deepEqual(validateMiniAppRpcRequest(null, token), { ok: false, reason: "invalid_envelope" });
  assert.deepEqual(validateMiniAppRpcRequest([], token), { ok: false, reason: "invalid_envelope" });
});

test("buildMiniAppRpcResponse and buildMiniAppHostEvent emit protocol-compliant envelopes", () => {
  const token = "tok-123";
  const okRes = buildMiniAppRpcResponse(token, "req-1", { ok: true, result: { count: 3 } });
  assert.deepEqual(okRes, {
    type: MINIAPP_RPC_RES_TYPE,
    channelToken: token,
    requestId: "req-1",
    ok: true,
    result: { count: 3 },
  });

  const errRes = buildMiniAppRpcResponse(token, "req-2", {
    ok: false,
    error: { code: "PERMISSION_REQUIRED", message: "Denied", permission: "group:db" },
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.error?.permission, "group:db");

  const ev = buildMiniAppHostEvent(token, "messages:forwarded", { msg_id: "m1", text: "Hello" });
  assert.deepEqual(ev, {
    type: MINIAPP_EVENT_TYPE,
    channelToken: token,
    event: "messages:forwarded",
    payload: { msg_id: "m1", text: "Hello" },
  });
});

test("CSV UTF-8 BOM generator escapes Vietnamese text, quotes, newlines, and spreadsheet formulas", () => {
  assert.equal(escapeCsvCell("Nguyễn Văn An"), "Nguyễn Văn An");
  assert.equal(escapeCsvCell('Ca tối, "gấp"'), '"Ca tối, ""gấp"""');
  assert.equal(escapeCsvCell("Dòng 1\nDòng 2"), '"Dòng 1\nDòng 2"');
  assert.equal(escapeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
  assert.equal(escapeCsvCell("-2.5"), "-2.5");
  assert.equal(escapeCsvCell("-SUM(A1:A5)"), "'-SUM(A1:A5)");
  assert.equal(escapeCsvCell("=1+1", { neutralizeFormulas: false }), "=1+1");

  const csv = generateUtf8BomCsv(
    ["Họ tên", "Ngày", "Số giờ", "Lý do"],
    [
      ["Nguyễn Văn An", "2026-12-03", 2.5, 'Triển khai "Mini Apps", gấp'],
      ["Trần Bình", "2026-12-03", 1.5, "=HYPERLINK(\"http://evil\")"],
    ],
  );
  assert.equal(csv.startsWith(UTF8_BOM), true);
  assert.ok(csv.includes('Nguyễn Văn An,2026-12-03,2.5,"Triển khai ""Mini Apps"", gấp"\r\n'));
  assert.ok(csv.includes('Trần Bình,2026-12-03,1.5,"\'=HYPERLINK(""http://evil"")"\r\n'));

  assert.equal(sanitizeCsvFilename("tang-ca-thang-12"), "tang-ca-thang-12.csv");
  assert.equal(sanitizeCsvFilename("../../evil\\report?.csv"), "report_.csv");
  assert.equal(sanitizeCsvFilename("   "), "teza-export.csv");

  assert.equal(
    sanitizeXlsxFilename("Manpower_control_daily_2026-12-03"),
    "Manpower_control_daily_2026-12-03.xlsx",
  );
  assert.equal(sanitizeXlsxFilename("../../evil\\manpower?.xlsx"), "manpower_.xlsx");
  assert.equal(sanitizeXlsxFilename("   "), "teza-export.xlsx");
});

test("permission categorization cleanly splits basic, sensitive, and network permissions", () => {
  assert.equal(categorizeMiniAppPermission("theme:read"), "basic");
  assert.equal(categorizeMiniAppPermission("storage:local"), "basic");
  assert.equal(categorizeMiniAppPermission("composer:insert"), "basic");
  assert.equal(categorizeMiniAppPermission("ui:toast"), "basic");
  assert.equal(categorizeMiniAppPermission("ui:export_csv"), "basic");
  assert.equal(categorizeMiniAppPermission("ui:export_xlsx"), "basic");
  assert.equal(isSensitiveMiniAppPermission("ui:export_xlsx"), false);
  assert.equal(categorizeMiniAppPermission("group:db"), "sensitive");
  assert.equal(categorizeMiniAppPermission("messages:read_recent"), "sensitive");
  assert.equal(categorizeMiniAppPermission("chat:post_summary"), "sensitive");
  assert.equal(categorizeMiniAppPermission("net:fetch"), "network");
  // Fail-closed for unknown permission
  assert.equal(categorizeMiniAppPermission("future:unknown"), "sensitive");
  assert.equal(isSensitiveMiniAppPermission("theme:read"), false);
  assert.equal(isSensitiveMiniAppPermission("net:fetch"), true);

  const grouped = groupPermissionsByCategory([
    "theme:read",
    "group:info",
    "group:db",
    "net:fetch",
    "ui:export_csv",
    "ui:export_xlsx",
    "group:db",
  ]);
  assert.deepEqual(grouped, {
    basic: ["theme:read", "ui:export_csv", "ui:export_xlsx"],
    sensitive: ["group:info", "group:db"],
    network: ["net:fetch"],
  });

  const manifest: MiniAppManifestDto = {
    schemaVersion: 1,
    id: "vn.teza.sample",
    name: "Sample",
    version: "1.0.0",
    author: "Teza",
    description: "Test",
    scope: "group",
    placements: ["side-panel"],
    entry: "index.html",
    permissions: [
      "theme:read",
      "group:info",
      "group:db",
      "messages:selection",
      "chat:post_summary",
      "net:fetch",
    ],
    networkAllowlist: ["https://api.company.internal"],
  };
  assert.equal(hasNetworkAccess(manifest), true);
  assert.equal(
    hasNetworkAccess({ permissions: ["theme:read"], networkAllowlist: [] }),
    false,
  );

  const missing = getMissingSensitivePermissions(
    manifest,
    [
      {
        app_id: manifest.id,
        thread_id: "",
        permission: "group:info",
        decision: "allow",
        updated_at: 1,
      },
      {
        app_id: manifest.id,
        thread_id: "g1",
        permission: "group:db",
        decision: "allow",
        updated_at: 2,
      },
    ],
    "g1",
  );
  assert.deepEqual(missing, ["net:fetch"]);
});

test("group approval state helpers and isUserGroupAdmin enforce accurate group roles", () => {
  assert.equal(normalizeGroupBindingStatus("approved"), "approved");
  assert.equal(normalizeGroupBindingStatus("rejected"), "rejected");
  assert.equal(normalizeGroupBindingStatus("revoked"), "revoked");
  assert.equal(normalizeGroupBindingStatus("unknown"), "pending");

  assert.equal(canTransitionGroupBinding("pending", "approved"), true);
  assert.equal(canTransitionGroupBinding("pending", "rejected"), true);
  assert.equal(canTransitionGroupBinding("approved", "rejected"), true);
  assert.equal(canTransitionGroupBinding("approved", "revoked"), true);
  assert.equal(canTransitionGroupBinding("rejected", "approved"), true);
  assert.equal(canTransitionGroupBinding("revoked", "approved"), true);
  assert.equal(canTransitionGroupBinding("approved", "approved"), false);
  assert.equal(canTransitionGroupBinding("approved", "pending"), false);

  assert.equal(getGroupBindingStatusTone("approved"), "success");
  assert.equal(getGroupBindingStatusTone("pending"), "warn");
  assert.equal(getGroupBindingStatusTone("rejected"), "danger");
  assert.equal(getGroupBindingStatusTone("revoked"), "danger");

  const mkBinding = (appId: string, status: "pending" | "approved" | "rejected"): MiniAppGroupBindingDto => ({
    group_id: "g1",
    app_id: appId,
    version: "1.0.0",
    sha256: "a".repeat(64),
    status,
    submitted_by: "u1",
    approved_by: status === "approved" ? "owner1" : "",
    reject_reason: status === "rejected" ? "Không phù hợp" : "",
    manifest: {
      schemaVersion: 1,
      id: appId,
      name: appId,
      version: "1.0.0",
      author: "Test",
      description: "",
      scope: "group",
      placements: ["side-panel"],
      entry: "index.html",
      permissions: [],
      networkAllowlist: [],
    },
    created_at: 1,
    updated_at: 1,
  });

  const parts = partitionGroupBindings([
    mkBinding("a1", "approved"),
    mkBinding("a2", "pending"),
    mkBinding("a3", "rejected"),
    mkBinding("a4", "pending"),
  ]);
  assert.equal(parts.active.length, 1);
  assert.equal(parts.pending.length, 2);
  assert.equal(parts.rejected.length, 1);

  assert.equal(isUserGroupAdmin("u-owner", "u-owner", ["u-adm"]), true);
  assert.equal(isUserGroupAdmin(" u-adm ", "u-owner", ["u-adm", "u-adm2"]), true);
  assert.equal(isUserGroupAdmin("u-member", "u-owner", ["u-adm"]), false);
  assert.equal(isUserGroupAdmin("", "", [""]), false);
  assert.equal(isUserGroupAdmin(null, "u-owner", ["u-adm"]), false);
});

test("mergeComposerInsertText and clampMiniAppSidePanelWidth behave predictably", () => {
  assert.equal(mergeComposerInsertText("", "Xin chào", "append"), "Xin chào");
  assert.equal(mergeComposerInsertText("Dòng 1", "Dòng 2", "append"), "Dòng 1\nDòng 2");
  assert.equal(mergeComposerInsertText("Dòng 1\n", "Dòng 2", "append"), "Dòng 1\nDòng 2");
  assert.equal(mergeComposerInsertText("Cũ", "Mới", "replace"), "Mới");

  assert.equal(clampMiniAppSidePanelWidth(100), MINIAPP_SIDEPANEL_MIN_WIDTH);
  assert.equal(clampMiniAppSidePanelWidth(9999), MINIAPP_SIDEPANEL_MAX_WIDTH);
  assert.equal(clampMiniAppSidePanelWidth(450.4), 450);
});

test("SDK host push payload builders match teza-sdk.js and builtins.rs contracts", () => {
  const darkTheme = buildMiniAppThemePayload("triforce", {
    "--accent": "#cfa13a",
    "--bg-stage": "#0b101b",
    "--text-primary": "#f5f5f5",
  });
  assert.equal(darkTheme.theme, "triforce");
  assert.equal(darkTheme.mode, "dark");
  assert.equal(darkTheme.isDark, true);
  assert.equal(darkTheme.vars["--accent"], "#cfa13a");
  assert.equal(darkTheme.tokens.accent, "#cfa13a");

  const lightTheme = buildMiniAppThemePayload("light", { "--accent": "#2e6da4" });
  assert.equal(lightTheme.theme, "light");
  assert.equal(lightTheme.mode, "light");
  assert.equal(lightTheme.isDark, false);

  const grpCtx = buildMiniAppThreadContextPayload({
    threadId: "g123",
    title: "Kỹ Thuật",
    kind: "group",
  });
  assert.deepEqual(grpCtx, {
    threadId: "g123",
    name: "Kỹ Thuật",
    isGroup: true,
    title: "Kỹ Thuật",
    kind: "group",
  });

  const dmCtx = buildMiniAppThreadContextPayload({
    threadId: "u42",
    title: "Minh",
    kind: "direct",
  });
  assert.equal(dmCtx?.isGroup, false);
  assert.equal(dmCtx?.name, "Minh");
  assert.equal(buildMiniAppThreadContextPayload(null), null);

  const fwd = buildMiniAppForwardedMessagePayload({
    msg_id: "m99",
    thread_id: "g123",
    sender_id: "u7",
    sender_name: "Nguyễn An",
    text: "Nhớ nộp báo cáo trước 17h",
    ts: 1700000000000,
    msg_type: "chat.text",
    attachment_name: null,
  });
  assert.deepEqual(fwd, {
    msgId: "m99",
    threadId: "g123",
    senderId: "u7",
    senderName: "Nguyễn An",
    text: "Nhớ nộp báo cáo trước 17h",
    ts: 1700000000000,
    msgType: "chat.text",
    attachmentName: null,
  });
});

test("permission gating blocks unconsented thread:context and undeclared messages:selection pushes", () => {
  const manifestWithBoth: MiniAppManifestDto = {
    schemaVersion: 1,
    id: "vn.teza.notes",
    name: "Notes",
    version: "1.0.0",
    author: "Teza",
    description: "",
    scope: "personal",
    placements: ["side-panel"],
    entry: "index.html",
    permissions: ["theme:read", "thread:context", "messages:selection"],
    networkAllowlist: [],
  };
  const manifestMinimal: MiniAppManifestDto = {
    ...manifestWithBoth,
    id: "vn.teza.calc",
    permissions: ["theme:read", "storage:local"],
  };

  assert.equal(isMiniAppPermissionDeclared(manifestWithBoth, "messages:selection"), true);
  assert.equal(isMiniAppPermissionDeclared(manifestMinimal, "messages:selection"), false);

  // Basic declared permission is granted; undeclared is never granted
  assert.equal(isMiniAppPermissionGranted(manifestMinimal, [], "theme:read"), true);
  assert.equal(isMiniAppPermissionGranted(manifestMinimal, [], "thread:context"), false);

  // Sensitive thread:context denied/prompted until explicitly allowed
  assert.equal(isMiniAppPermissionGranted(manifestWithBoth, [], "thread:context", "t1"), false);
  assert.equal(
    isMiniAppPermissionGranted(
      manifestWithBoth,
      [
        {
          app_id: manifestWithBoth.id,
          thread_id: "",
          permission: "thread:context",
          decision: "prompt",
          updated_at: 1,
        },
      ],
      "thread:context",
      "t1",
    ),
    false,
  );
  // Global allow works unless thread-specific deny overrides it
  assert.equal(
    isMiniAppPermissionGranted(
      manifestWithBoth,
      [
        {
          app_id: manifestWithBoth.id,
          thread_id: "",
          permission: "thread:context",
          decision: "allow",
          updated_at: 1,
        },
        {
          app_id: manifestWithBoth.id,
          thread_id: "t-secret",
          permission: "thread:context",
          decision: "deny",
          updated_at: 2,
        },
      ],
      "thread:context",
      "t-normal",
    ),
    true,
  );
  assert.equal(
    isMiniAppPermissionGranted(
      manifestWithBoth,
      [
        {
          app_id: manifestWithBoth.id,
          thread_id: "",
          permission: "thread:context",
          decision: "allow",
          updated_at: 1,
        },
        {
          app_id: manifestWithBoth.id,
          thread_id: "t-secret",
          permission: "thread:context",
          decision: "deny",
          updated_at: 2,
        },
      ],
      "thread:context",
      "t-secret",
    ),
    false,
  );
});

test("escapeInlineScriptJson and buildMiniAppDemoSrcDoc prevent script tag breakout", () => {
  const escaped = escapeInlineScriptJson("</script><!--<script>alert(1)</script>");
  assert.equal(escaped.includes("</script>"), false);
  assert.equal(escaped.includes("<!--"), false);
  assert.ok(escaped.includes("<\\/script>"));
  assert.ok(escaped.includes("<\\!--"));

  const srcDoc = buildMiniAppDemoSrcDoc({
    session_id: "s1",
    app_id: "evil</script><!--app",
    entry_url: "demo://miniapp/test",
    channel_token: "tok</script><!--123",
    is_sandbox_preview: true,
    manifest: {
      schemaVersion: 1,
      id: "evil.app",
      name: "<img src=x>",
      version: "1.0.0",
      author: "Test",
      description: "Desc",
      scope: "personal",
      placements: ["side-panel"],
      entry: "index.html",
      permissions: ["theme:read"],
      networkAllowlist: [],
    },
  });
  const scriptMatches = srcDoc.match(/<\/script>/gi) ?? [];
  assert.equal(scriptMatches.length, 1, "srcDoc must contain only the single closing </script> tag");
  assert.equal(srcDoc.includes("<!--"), false);
});

test("Store SemVer comparison and update availability handle release and prerelease versions", () => {
  assert.equal(compareSemver("1.0.0", "1.0.0"), 0);
  assert.ok(compareSemver("1.2.0", "1.1.9") > 0);
  assert.ok(compareSemver("2.0.0", "1.99.99") > 0);
  assert.ok(compareSemver("1.0.0", "1.0.0-beta.1") > 0);
  assert.ok(compareSemver("1.0.0-beta.2", "1.0.0-beta.1") > 0);
  assert.ok(compareSemver("1.0.0-alpha.1", "1.0.0-beta.1") < 0);

  assert.equal(isStoreUpdateAvailable("1.0.0", "1.0.1"), true);
  assert.equal(isStoreUpdateAvailable("1.1.0", "1.1.0"), false);
  assert.equal(isStoreUpdateAvailable("1.2.0", "1.1.9"), false);
  assert.equal(isStoreUpdateAvailable(null, "1.0.0"), false);
});

test("detectPermissionEscalation flags newly added sensitive permissions and networkAllowlist entries", () => {
  const base = {
    permissions: ["theme:read", "storage:local", "group:info"],
    networkAllowlist: ["https://api.company.com/"],
  };

  // Fresh install (no previous manifest) -> no escalation prompt
  assert.deepEqual(detectPermissionEscalation(null, base), {
    requiresReapproval: false,
    addedPermissions: [],
    addedSensitivePermissions: [],
    addedNetworkAllowlist: [],
  });

  // Adding only basic permissions + same allowlist (case/slash normalized) -> safe silent upgrade
  const basicUpgrade = detectPermissionEscalation(base, {
    permissions: [
      "theme:read",
      "storage:local",
      "group:info",
      "ui:toast",
      "ui:export_csv",
      "ui:export_xlsx",
    ],
    networkAllowlist: ["HTTPS://API.COMPANY.COM"],
  });
  assert.equal(basicUpgrade.requiresReapproval, false);
  assert.deepEqual(basicUpgrade.addedPermissions, ["ui:toast", "ui:export_csv", "ui:export_xlsx"]);
  assert.deepEqual(basicUpgrade.addedSensitivePermissions, []);
  assert.deepEqual(basicUpgrade.addedNetworkAllowlist, []);

  // Adding sensitive permission -> requires re-approval
  const sensUpgrade = detectPermissionEscalation(base, {
    permissions: ["theme:read", "storage:local", "group:info", "messages:read_recent"],
    networkAllowlist: ["https://api.company.com"],
  });
  assert.equal(sensUpgrade.requiresReapproval, true);
  assert.deepEqual(sensUpgrade.addedSensitivePermissions, ["messages:read_recent"]);
  assert.deepEqual(sensUpgrade.addedNetworkAllowlist, []);

  // Adding a new external network domain -> requires re-approval
  const netUpgrade = detectPermissionEscalation(base, {
    permissions: ["theme:read", "storage:local", "group:info", "net:fetch"],
    networkAllowlist: ["https://api.company.com", "https://analytics.external.example"],
  });
  assert.equal(netUpgrade.requiresReapproval, true);
  assert.deepEqual(netUpgrade.addedSensitivePermissions, ["net:fetch"]);
  assert.deepEqual(netUpgrade.addedNetworkAllowlist, ["https://analytics.external.example"]);
});

test("Store source URL, Minisign public key, and Hub challenge validators enforce hygiene", () => {
  assert.equal(
    normalizeStoreSourceUrl("https://store.company.vn/registry.json"),
    "https://store.company.vn/registry.json",
  );
  assert.equal(normalizeStoreSourceUrl("http://192.168.1.10:8080/reg.json"), "http://192.168.1.10:8080/reg.json");
  assert.equal(normalizeStoreSourceUrl("javascript:alert(1)"), null);
  assert.equal(normalizeStoreSourceUrl("file:///C:/Windows/win.ini"), null);
  assert.equal(normalizeStoreSourceUrl("   "), null);

  assert.equal(isValidMinisignPublicKey(""), true);
  assert.equal(
    isValidMinisignPublicKey("RWT1kTezaOfficialDemoPublicKeyPlaceholder0000000000000000"),
    true,
  );
  assert.equal(
    isValidMinisignPublicKey(
      "untrusted comment: company key\nRWT1kTezaOfficialDemoPublicKeyPlaceholder0000000000000000",
    ),
    true,
  );
  assert.equal(isValidMinisignPublicKey("not-a-minisign-key"), false);
  assert.equal(isValidMinisignPublicKey("RWshort"), false);

  assert.equal(formatHubChallengeMessage("  TEZA-VERIFY-9912  "), "TEZA-VERIFY-9912");
  assert.equal(formatHubChallengeMessage("   "), "");
});

test("Plan A group isolation: shouldCloseMiniAppSessionOnThreadChange and filterPersonalMiniAppsForPanel", () => {
  // Group-bound session stays open only in the same group and closes on switching group, DM, or null
  const groupSession = { group_id: "g-alpha" };
  assert.equal(
    shouldCloseMiniAppSessionOnThreadChange(groupSession, { id: "g-alpha", kind: "group" }),
    false,
  );
  assert.equal(
    shouldCloseMiniAppSessionOnThreadChange(groupSession, { id: "g-beta", kind: "group" }),
    true,
  );
  assert.equal(
    shouldCloseMiniAppSessionOnThreadChange(groupSession, { id: "g-alpha", kind: "direct" }),
    true,
  );
  assert.equal(shouldCloseMiniAppSessionOnThreadChange(groupSession, null), true);

  // Personal session (no group_id) stays open across thread switches
  assert.equal(
    shouldCloseMiniAppSessionOnThreadChange({ group_id: null }, { id: "u-1", kind: "direct" }),
    false,
  );
  assert.equal(shouldCloseMiniAppSessionOnThreadChange(null, { id: "g-beta", kind: "group" }), false);

  // filterPersonalMiniAppsForPanel excludes disabled, scope="group", and apps already in groupActiveApps
  const personalApps = [
    { app_id: "vn.teza.thread-notes", scope: "personal", enabled: true },
    { app_id: "vn.teza.quick-quote", scope: "personal", enabled: false },
    { app_id: "vn.teza.overtime-register", scope: "group", enabled: true },
    { app_id: "vn.teza.bulletin-board", scope: "group", enabled: true },
    { app_id: "vn.custom.hybrid", scope: "both", enabled: true },
  ] as Parameters<typeof filterPersonalMiniAppsForPanel>[0];
  const groupActive = [
    { app_id: "vn.custom.hybrid" },
    { app_id: "vn.teza.bulletin-board" },
  ] as Parameters<typeof filterPersonalMiniAppsForPanel>[1];

  const filtered = filterPersonalMiniAppsForPanel(personalApps, groupActive);
  assert.deepEqual(
    filtered.map((a) => a.app_id),
    ["vn.teza.thread-notes"],
  );
});

test("resolveMiniAppRpcThreadId isolates per-thread storage and prevents switch-race overwrites", () => {
  const authorized = new Set<string>(["thread-A", "thread-B"]);

  // Late blur/autosave flush for Thread A arriving after Host switched to Thread B
  assert.deepEqual(
    resolveMiniAppRpcThreadId(
      "local.set",
      { key: "memo", value: "Note A", perThread: true, threadId: "thread-A" },
      "thread-B",
      null,
      authorized,
    ),
    { ok: true, threadId: "thread-A" },
  );

  // Rejects unvisited/unauthorized threadId so a personal Mini App cannot probe arbitrary threads
  const rejected = resolveMiniAppRpcThreadId(
    "local.get",
    { key: "memo", perThread: true, threadId: "thread-SECRET" },
    "thread-B",
    null,
    authorized,
  );
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.equal(rejected.code, "THREAD_MISMATCH");
  }

  // Group-scoped Mini App stays strictly pinned to its bound group even if params.threadId differs
  const groupRejected = resolveMiniAppRpcThreadId(
    "local.set",
    { key: "memo", value: "x", perThread: true, threadId: "thread-A" },
    "group-9",
    "group-9",
    authorized,
  );
  assert.equal(groupRejected.ok, false);

  assert.deepEqual(
    resolveMiniAppRpcThreadId(
      "local.set",
      { key: "memo", value: "x", perThread: true, threadId: "group-9" },
      "group-9",
      "group-9",
      authorized,
    ),
    { ok: true, threadId: "group-9" },
  );

  // Without explicit threadId (or when perThread is false), defaults to current live activeThreadId
  assert.deepEqual(
    resolveMiniAppRpcThreadId(
      "local.get",
      { key: "tasks", perThread: true },
      "thread-B",
      null,
      authorized,
    ),
    { ok: true, threadId: "thread-B" },
  );
  assert.deepEqual(
    resolveMiniAppRpcThreadId(
      "context.getActiveThread",
      {},
      "thread-B",
      null,
      authorized,
    ),
    { ok: true, threadId: "thread-B" },
  );
});

test("PNG filename sanitization, data URL validation, and image RPC methods work cleanly", () => {
  assert.equal(sanitizePngFilename(""), "teza-export.png");
  assert.equal(sanitizePngFilename("../../Manpower:Daily*2026"), "Manpower_Daily_2026.png");
  assert.equal(sanitizePngFilename("Manpower_2026-12-16.PNG"), "Manpower_2026-12-16.PNG");

  assert.equal(isValidPngDataUrl("data:image/png;base64,iVBORw0KGgo="), true);
  assert.equal(isValidPngDataUrl("data:image/svg+xml;base64,PHN2Zz4="), false);
  assert.equal(isValidPngDataUrl("javascript:alert(1)"), false);
  assert.equal(isValidPngDataUrl(""), false);

  for (const method of ["ui.copyImage", "ui.exportImage", "chat.postImage"]) {
    const validated = validateMiniAppRpcRequest(
      {
        type: MINIAPP_RPC_REQ_TYPE,
        channelToken: "secret-tok-123",
        requestId: `req-${method}`,
        method,
        params: { imageDataUrl: "data:image/png;base64,iVBORw0KGgo=" },
      },
      "secret-tok-123",
    );
    assert.equal(validated.ok, true);
    if (validated.ok) {
      assert.equal(validated.request.method, method);
    }
    assert.deepEqual(
      resolveMiniAppRpcThreadId(method, {}, "thread-other", "group-ot", new Set()),
      { ok: true, threadId: "group-ot" },
    );
  }
});
