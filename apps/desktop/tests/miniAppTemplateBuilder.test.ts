import test from "node:test";
import assert from "node:assert/strict";
import {
  MINIAPP_TEMPLATE_IDS,
  buildMiniAppFromTemplate,
  computeTemplatePermissions,
  createDefaultTemplateConfig,
  deriveValidMiniAppId,
  getMiniAppTemplatePresets,
  sanitizeMiniAppId,
  validateTemplateConfig,
  type MiniAppTemplateConfig,
} from "../src/utils/miniAppTemplateBuilder.ts";

const VALID_APP_ID_RE = /^[a-z0-9][a-z0-9.-]{2,63}$/;
const VALID_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const RESERVED_IDS = new Set(["builtin", "app", "sdk", "draft", "localhost"]);

const FORBIDDEN_JS_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "innerHTML", pattern: /\binnerHTML\b/ },
  { label: "outerHTML", pattern: /\bouterHTML\b/ },
  { label: "insertAdjacentHTML", pattern: /\binsertAdjacentHTML\b/ },
  { label: "document.write", pattern: /\bdocument\.write\b/ },
  { label: "raw fetch(", pattern: /(?<![.\w$])fetch\s*\(/ },
  { label: "XMLHttpRequest", pattern: /\bXMLHttpRequest\b/ },
  { label: "WebSocket", pattern: /\bWebSocket\b/ },
  { label: "EventSource", pattern: /\bEventSource\b/ },
  { label: "__TAURI__", pattern: /__TAURI/ },
  { label: "window.parent", pattern: /\bwindow\.parent\b|\bparent\.postMessage\b/ },
  { label: "window.top", pattern: /\bwindow\.top\b|\btop\.postMessage\b/ },
  { label: "window.opener", pattern: /\bwindow\.opener\b/ },
  { label: "eval(", pattern: /(?<![.\w$])eval\s*\(/ },
  { label: "new Function(", pattern: /\bnew\s+Function\s*\(/ },
  { label: "localStorage/sessionStorage/cookie", pattern: /\blocalStorage\b|\bsessionStorage\b|\bdocument\.cookie\b/ },
  { label: "external http(s) URL", pattern: /https?:\/\//i },
];

test("all 5 workplace templates generate valid schema v1 manifests, offline HTML, and syntax-clean safe JS across vi/en/ko", () => {
  assert.deepEqual([...MINIAPP_TEMPLATE_IDS], [
    "overtime",
    "attendance",
    "lunch_order",
    "daily_report",
    "expense_request",
  ]);

  for (const locale of ["vi", "en", "ko"] as const) {
    const presets = getMiniAppTemplatePresets(locale);
    assert.equal(presets.length, 5);

    for (const templateId of MINIAPP_TEMPLATE_IDS) {
      const cfg = createDefaultTemplateConfig(templateId, { locale });
      assert.deepEqual(validateTemplateConfig(cfg), []);

      const built = buildMiniAppFromTemplate(cfg);
      assert.deepEqual(Object.keys(built.files).sort(), [
        "app.js",
        "icon.svg",
        "index.html",
        "manifest.json",
      ]);

      // Manifest schema v1 checks
      const parsedManifest = JSON.parse(built.files["manifest.json"]);
      assert.equal(parsedManifest.schemaVersion, 1);
      assert.ok(
        VALID_APP_ID_RE.test(parsedManifest.id),
        `Invalid app id for ${templateId}: ${parsedManifest.id}`,
      );
      assert.equal(parsedManifest.id.includes(".."), false);
      assert.equal(/[.-]$/.test(parsedManifest.id), false);
      assert.equal(RESERVED_IDS.has(parsedManifest.id), false);
      assert.ok(VALID_SEMVER_RE.test(parsedManifest.version));
      assert.equal(parsedManifest.entry, "index.html");
      assert.equal(parsedManifest.icon, "icon.svg");
      assert.deepEqual(parsedManifest.networkAllowlist, []);
      assert.equal(
        new Set(parsedManifest.permissions).size,
        parsedManifest.permissions.length,
        "manifest permissions must not contain duplicates",
      );

      // HTML offline & security checks
      const html = built.files["index.html"];
      assert.ok(html.includes('href="teza-app://_sdk/teza-ui.css"'));
      assert.ok(html.includes('<script src="app.js" defer></script>'));
      assert.equal(/https?:\/\//i.test(html), false, `${templateId} HTML must contain zero external URLs`);
      assert.equal(/\bon[a-z]+\s*=/i.test(html), false, `${templateId} HTML must contain zero inline event handlers`);

      // JS syntax & static security checks
      const js = built.files["app.js"];
      assert.doesNotThrow(
        () => new Function(js),
        `${templateId} (${locale}) generated app.js must parse cleanly with new Function()`,
      );
      for (const rule of FORBIDDEN_JS_PATTERNS) {
        assert.equal(
          rule.pattern.test(js),
          false,
          `${templateId} (${locale}) app.js must not match forbidden pattern: ${rule.label}`,
        );
      }

      // Group scope uses groupDb and never touches local storage API
      assert.ok(js.includes("Teza.groupDb.list("));
      assert.ok(js.includes("Teza.group.getInfo("));
      assert.equal(js.includes("Teza.local."), false);

      // Icon SVG check
      const svg = built.files["icon.svg"];
      assert.ok(svg.startsWith("<svg "));
      assert.ok(svg.includes("</svg>"));
    }
  }
});

test("personal scope vs group scope and feature toggles strictly match permissions and generated SDK calls", () => {
  const personalCfg: MiniAppTemplateConfig = {
    ...createDefaultTemplateConfig("daily_report", { scope: "personal", locale: "vi" }),
    title: "Nhật ký công việc cá nhân",
    enableApproval: false,
    enableCsvExport: false,
    enableChatSummary: false,
  };

  const personalBuilt = buildMiniAppFromTemplate(personalCfg);
  assert.equal(personalBuilt.manifest.scope, "personal");
  assert.deepEqual(personalBuilt.manifest.permissions, [
    "theme:read",
    "storage:local",
    "ui:toast",
  ]);
  assert.ok(personalBuilt.files["app.js"].includes("Teza.local.get("));
  assert.ok(personalBuilt.files["app.js"].includes("Teza.local.set("));
  assert.equal(personalBuilt.files["app.js"].includes("Teza.groupDb."), false);
  assert.equal(personalBuilt.files["app.js"].includes("Teza.group."), false);
  assert.equal(personalBuilt.files["app.js"].includes("Teza.ui.exportCsv("), false);
  assert.equal(personalBuilt.files["app.js"].includes("Teza.chat.postSummary("), false);
  assert.equal(personalBuilt.files["index.html"].includes('id="exportCsvBtn"'), false);
  assert.equal(personalBuilt.files["index.html"].includes('id="postSummaryBtn"'), false);
  assert.equal(personalBuilt.files["index.html"].includes('id="filterStatus"'), false);
  assert.doesNotThrow(() => new Function(personalBuilt.files["app.js"]));

  const groupAllFeatures = buildMiniAppFromTemplate({
    ...createDefaultTemplateConfig("expense_request", { scope: "group", locale: "en" }),
    enableApproval: true,
    enableCsvExport: true,
    enableChatSummary: true,
  });
  assert.deepEqual(
    groupAllFeatures.manifest.permissions,
    computeTemplatePermissions({
      scope: "group",
      enableCsvExport: true,
      enableChatSummary: true,
    }),
  );
  assert.ok(groupAllFeatures.manifest.permissions.includes("group:info"));
  assert.ok(groupAllFeatures.manifest.permissions.includes("group:db"));
  assert.ok(groupAllFeatures.manifest.permissions.includes("ui:export_csv"));
  assert.ok(groupAllFeatures.manifest.permissions.includes("chat:post_summary"));
  assert.ok(groupAllFeatures.files["app.js"].includes("Teza.ui.exportCsv("));
  assert.ok(groupAllFeatures.files["app.js"].includes("Teza.chat.postSummary("));
  assert.ok(groupAllFeatures.files["index.html"].includes('id="filterStatus"'));
  assert.doesNotThrow(() => new Function(groupAllFeatures.files["app.js"]));
});

test("custom fields, XSS title/description escaping, duplicate IDs, and Vietnamese diacritic app IDs sanitize cleanly", () => {
  const idFromVn = deriveValidMiniAppId("Đăng ký tăng ca Đêm — Phòng Kỹ thuật!!!", "overtime");
  assert.ok(VALID_APP_ID_RE.test(idFromVn));
  assert.equal(idFromVn, "local.form.dang-ky-tang-ca-dem-phong-ky-thuat");

  assert.ok(VALID_APP_ID_RE.test(deriveValidMiniAppId("!!!", "lunch_order")));
  assert.equal(sanitizeMiniAppId("localhost", "Test", "attendance"), "local.form.test");
  assert.equal(sanitizeMiniAppId("vn.acme.custom-form", "Ignored", "attendance"), "vn.acme.custom-form");

  const customCfg: MiniAppTemplateConfig = {
    templateId: "overtime",
    title: '<script>alert("xss")</script> Form & Test',
    description: 'Line 1 <img src=x onerror=alert(1)> "quoted"',
    scope: "group",
    enableApproval: true,
    enableCsvExport: true,
    enableChatSummary: true,
    accentColor: "javascript:alert(1)",
    fields: [
      { id: "dup", label: "Tên nhân viên", type: "text", required: true, placeholder: "Nguyễn Văn A" },
      { id: "dup", label: "Số lượng", type: "number", required: true },
      { id: "ngay", label: "Ngày", type: "date", required: true },
      { id: "gio", label: "Giờ", type: "time", required: false },
      { id: "ca", label: "Ca trực", type: "select", required: true, options: ["Sáng", "Chiều", "Đêm"] },
      { id: "ghi_chu", label: "Chi tiết", type: "textarea", required: false },
    ],
  };

  const built = buildMiniAppFromTemplate(customCfg);
  assert.equal(built.files["index.html"].includes("<script>alert"), false);
  assert.equal(built.files["index.html"].includes("<img src=x"), false);
  assert.ok(built.files["index.html"].includes("&lt;script&gt;"));
  assert.equal(built.files["icon.svg"].includes("javascript:"), false);
  assert.doesNotThrow(() => new Function(built.files["app.js"]));

  // Validation errors on broken configs
  assert.ok(
    validateTemplateConfig({ ...customCfg, title: "   " }).includes("TITLE_REQUIRED"),
  );
  assert.ok(
    validateTemplateConfig({ ...customCfg, fields: [] }).includes("FIELDS_REQUIRED"),
  );
  assert.ok(
    validateTemplateConfig({
      ...customCfg,
      fields: [{ id: "sel", label: "Pick", type: "select", required: true, options: [] }],
    }).includes("SELECT_OPTIONS_REQUIRED"),
  );
  assert.ok(
    validateTemplateConfig({ ...customCfg, version: "not-semver" }).includes("INVALID_VERSION"),
  );
});
