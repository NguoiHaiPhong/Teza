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
  buildMiniAppHostEvent,
  buildMiniAppRpcResponse,
  canTransitionGroupBinding,
  categorizeMiniAppPermission,
  clampMiniAppSidePanelWidth,
  escapeCsvCell,
  generateUtf8BomCsv,
  getGroupBindingStatusTone,
  getMissingSensitivePermissions,
  groupPermissionsByCategory,
  hasNetworkAccess,
  isSensitiveMiniAppPermission,
  isTrustedMiniAppIframeSource,
  isUserGroupAdmin,
  mergeComposerInsertText,
  normalizeGroupBindingStatus,
  partitionGroupBindings,
  sanitizeCsvFilename,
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
});

test("permission categorization cleanly splits basic, sensitive, and network permissions", () => {
  assert.equal(categorizeMiniAppPermission("theme:read"), "basic");
  assert.equal(categorizeMiniAppPermission("storage:local"), "basic");
  assert.equal(categorizeMiniAppPermission("composer:insert"), "basic");
  assert.equal(categorizeMiniAppPermission("ui:toast"), "basic");
  assert.equal(categorizeMiniAppPermission("ui:export_csv"), "basic");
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
    "group:db",
  ]);
  assert.deepEqual(grouped, {
    basic: ["theme:read", "ui:export_csv"],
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
