import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ANTIGRAVITY_AUTH_REQUIRED_MARKER,
  ANTIGRAVITY_EFFORT_OPTIONS,
  ANTIGRAVITY_INSTALL_PS1_CMD,
  DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS,
  DEFAULT_ANTIGRAVITY_PATH,
  describeAntigravityInstallProgress,
  deriveAntigravityReadiness,
  isAntigravityAuthRequiredError,
  mergeAntigravityEffortOptions,
  mergeAntigravityModelOptions,
  normalizeAntigravityEffort,
  pickDefaultAntigravityAuthMethod,
  stripAntigravityAuthMarker,
  type AntigravityAuthMethodShape,
  type AntigravityModelOptionShape,
  type AntigravityProbeShape,
} from "../src/utils/antigravity.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIB = 1024 * 1024;

function makeProbe(overrides: Partial<AntigravityProbeShape> = {}): AntigravityProbeShape {
  return {
    available: true,
    supports_acp: true,
    needs_update: false,
    authenticated: true,
    version: "1.5.21",
    resolved_path: "C:\\Users\\Test\\AppData\\Local\\agy\\bin\\agy.exe",
    tier_name: "Pro",
    auth_methods: [
      { id: "oauth-personal", name: "Personal Google", description: "Sign in with Google" },
    ],
    models: [{ value: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }],
    effort_levels: [
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ],
    current_model: "claude-sonnet-4-5",
    current_effort: "high",
    error: null,
    ...overrides,
  };
}

test("antigravity constants and effort options match CLI wire contract", () => {
  assert.equal(DEFAULT_ANTIGRAVITY_PATH, "agy");
  assert.equal(
    ANTIGRAVITY_INSTALL_PS1_CMD,
    "irm https://antigravity.google/cli/install.ps1 | iex",
  );
  assert.equal(ANTIGRAVITY_AUTH_REQUIRED_MARKER, "[AGY_AUTH_REQUIRED]");

  assert.deepEqual(
    ANTIGRAVITY_EFFORT_OPTIONS.map((opt) => opt.value),
    ["", "low", "medium", "high", "xhigh", "max"],
  );
  for (const opt of ANTIGRAVITY_EFFORT_OPTIONS) {
    assert.ok(opt.name.trim().length > 0, `effort option "${opt.value}" should have a label`);
  }
});

test("deriveAntigravityReadiness resolves unknown, not_installed, needs_update, needs_login, and ready", () => {
  assert.equal(deriveAntigravityReadiness(null), "unknown");
  assert.equal(deriveAntigravityReadiness(undefined), "unknown");

  assert.equal(
    deriveAntigravityReadiness(
      makeProbe({
        available: false,
        supports_acp: false,
        needs_update: false,
        authenticated: false,
      }),
    ),
    "not_installed",
  );

  // Not installed takes precedence even if needs_update/authenticated flags are true
  assert.equal(
    deriveAntigravityReadiness(
      makeProbe({
        available: false,
        supports_acp: true,
        needs_update: true,
        authenticated: true,
      }),
    ),
    "not_installed",
  );

  // Installed CLI requiring update (explicit needs_update or missing ACP support)
  assert.equal(
    deriveAntigravityReadiness(
      makeProbe({
        available: true,
        supports_acp: false,
        needs_update: true,
        authenticated: false,
      }),
    ),
    "needs_update",
  );
  assert.equal(
    deriveAntigravityReadiness(
      makeProbe({
        available: true,
        supports_acp: false,
        needs_update: false,
        authenticated: false,
      }),
    ),
    "needs_update",
  );
  assert.equal(
    deriveAntigravityReadiness(
      makeProbe({
        available: true,
        supports_acp: true,
        needs_update: true,
        authenticated: true,
      }),
    ),
    "needs_update",
  );

  // Installed and ACP-capable, but unauthenticated
  assert.equal(
    deriveAntigravityReadiness(
      makeProbe({
        available: true,
        supports_acp: true,
        needs_update: false,
        authenticated: false,
      }),
    ),
    "needs_login",
  );

  // Fully ready
  assert.equal(deriveAntigravityReadiness(makeProbe()), "ready");
});

test("isAntigravityAuthRequiredError detects sentinel marker, -32000, and authentication required case-insensitively", () => {
  // Sentinel marker variants
  assert.equal(
    isAntigravityAuthRequiredError("[AGY_AUTH_REQUIRED] Vui lòng đăng nhập Antigravity."),
    true,
  );
  assert.equal(isAntigravityAuthRequiredError("Error: [agy_auth_required] login needed"), true);
  assert.equal(
    isAntigravityAuthRequiredError(new Error("[Agy_Auth_Required] Session expired")),
    true,
  );

  // JSON-RPC -32000 variants
  assert.equal(isAntigravityAuthRequiredError("-32000"), true);
  assert.equal(isAntigravityAuthRequiredError(-32000), true);
  assert.equal(isAntigravityAuthRequiredError("JSON-RPC error -32000: unauthorized"), true);
  assert.equal(isAntigravityAuthRequiredError("RPC failed (-32000)"), true);
  assert.equal(isAntigravityAuthRequiredError('{"code":-32000,"message":"Auth"}'), true);
  assert.equal(isAntigravityAuthRequiredError({ code: -32000, message: "denied" }), true);
  assert.equal(
    isAntigravityAuthRequiredError({ error: { code: -32000, message: "need login" } }),
    true,
  );

  // Phrase variants
  assert.equal(isAntigravityAuthRequiredError("Authentication required"), true);
  assert.equal(
    isAntigravityAuthRequiredError("session/new failed: AUTHENTICATION REQUIRED by server"),
    true,
  );
  assert.equal(
    isAntigravityAuthRequiredError({ message: "Antigravity: authentication required" }),
    true,
  );

  // Non-auth errors & boundary negatives
  assert.equal(isAntigravityAuthRequiredError(null), false);
  assert.equal(isAntigravityAuthRequiredError(undefined), false);
  assert.equal(isAntigravityAuthRequiredError(""), false);
  assert.equal(isAntigravityAuthRequiredError("Network timeout after 60s"), false);
  assert.equal(isAntigravityAuthRequiredError("JSON-RPC error -32001: internal error"), false);
  assert.equal(isAntigravityAuthRequiredError("Error code -320001"), false);
  assert.equal(isAntigravityAuthRequiredError("Ticket 2026-32000 failed"), false);
  assert.equal(isAntigravityAuthRequiredError(500), false);
  assert.equal(isAntigravityAuthRequiredError(false), false);
  assert.equal(isAntigravityAuthRequiredError({}), false);

  // Circular object should never throw
  const circular: Record<string, unknown> = { message: "unrelated" };
  circular.error = circular;
  assert.equal(isAntigravityAuthRequiredError(circular), false);
});

test("stripAntigravityAuthMarker removes sentinel prefixes cleanly for user-facing display", () => {
  assert.equal(
    stripAntigravityAuthMarker("[AGY_AUTH_REQUIRED] Vui lòng đăng nhập Antigravity."),
    "Vui lòng đăng nhập Antigravity.",
  );
  assert.equal(
    stripAntigravityAuthMarker("  [agy_auth_required]:  Sign in to continue.  "),
    "Sign in to continue.",
  );
  assert.equal(
    stripAntigravityAuthMarker("[AGY_AUTH_REQUIRED] - Authentication expired"),
    "Authentication expired",
  );
  assert.equal(
    stripAntigravityAuthMarker("[AGY_AUTH_REQUIRED] — Cần đăng nhập lại"),
    "Cần đăng nhập lại",
  );
  assert.equal(
    stripAntigravityAuthMarker("[AGY_AUTH_REQUIRED] [AGY_AUTH_REQUIRED]: Re-authenticate"),
    "Re-authenticate",
  );
  assert.equal(
    stripAntigravityAuthMarker("Antigravity ACP: [AGY_AUTH_REQUIRED] Chưa đăng nhập."),
    "Antigravity ACP: Chưa đăng nhập.",
  );
  assert.equal(stripAntigravityAuthMarker("[AGY_AUTH_REQUIRED]"), "");
  assert.equal(stripAntigravityAuthMarker("   "), "");
  assert.equal(stripAntigravityAuthMarker("Line 1\nLine 2"), "Line 1\nLine 2");
  assert.equal(
    stripAntigravityAuthMarker(null as unknown as string),
    "",
  );
});

test("normalizeAntigravityEffort normalizes valid effort levels and defaults invalid values to empty string", () => {
  assert.equal(normalizeAntigravityEffort(""), "");
  assert.equal(normalizeAntigravityEffort("   "), "");
  assert.equal(normalizeAntigravityEffort(null), "");
  assert.equal(normalizeAntigravityEffort(undefined), "");

  assert.equal(normalizeAntigravityEffort("low"), "low");
  assert.equal(normalizeAntigravityEffort("  LOW "), "low");
  assert.equal(normalizeAntigravityEffort("Medium"), "medium");
  assert.equal(normalizeAntigravityEffort("HIGH"), "high");
  assert.equal(normalizeAntigravityEffort(" xhigh\t"), "xhigh");
  assert.equal(normalizeAntigravityEffort("Max"), "max");

  assert.equal(normalizeAntigravityEffort("default"), "");
  assert.equal(normalizeAntigravityEffort("ultra"), "");
  assert.equal(normalizeAntigravityEffort("extra_high"), "");
});

test("mergeAntigravityModelOptions dedupes by value, preserves order, and appends missing selectedModel", () => {
  const probeModels: AntigravityModelOptionShape[] = [
    { value: "model-alpha", name: "Model Alpha" },
    { value: " model-beta ", name: "  Model Beta  " },
    { value: "model-alpha", name: "Duplicate Alpha" },
    { value: "", name: "Blank Value" },
    { value: "   ", name: "Whitespace Value" },
    { value: "model-gamma", name: "   " },
  ];

  // Appends custom selected model when missing
  const withCustom = mergeAntigravityModelOptions(probeModels, "  custom-model-v2  ");
  assert.deepEqual(withCustom, [
    { value: "model-alpha", name: "Model Alpha" },
    { value: "model-beta", name: "Model Beta" },
    { value: "model-gamma", name: "model-gamma" },
    { value: "custom-model-v2", name: "custom-model-v2" },
  ]);

  // Preserves existing option label & position when selectedModel is already present
  const withExisting = mergeAntigravityModelOptions(probeModels, " model-beta ");
  assert.deepEqual(withExisting, [
    { value: "model-alpha", name: "Model Alpha" },
    { value: "model-beta", name: "Model Beta" },
    { value: "model-gamma", name: "model-gamma" },
  ]);

  // Empty / null probe models with and without selectedModel
  assert.deepEqual(mergeAntigravityModelOptions(null, "custom-only"), [
    { value: "custom-only", name: "custom-only" },
  ]);
  assert.deepEqual(mergeAntigravityModelOptions(undefined, "   "), []);
  assert.deepEqual(mergeAntigravityModelOptions([], null), []);

  // Does not mutate source option objects
  withCustom[0].name = "Mutated";
  assert.equal(probeModels[0].name, "Model Alpha");
});

test("mergeAntigravityEffortOptions returns probe options when non-empty and falls back to standard levels otherwise", () => {
  const standardExpected: AntigravityModelOptionShape[] = [
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" },
    { value: "xhigh", name: "Extra High" },
  ];

  assert.deepEqual(mergeAntigravityEffortOptions(null), standardExpected);
  assert.deepEqual(mergeAntigravityEffortOptions(undefined), standardExpected);
  assert.deepEqual(mergeAntigravityEffortOptions([]), standardExpected);
  assert.deepEqual(
    mergeAntigravityEffortOptions([{ value: "   ", name: "Empty" }]),
    standardExpected,
  );

  // Returned fallback array is a fresh copy
  const fallbackA = mergeAntigravityEffortOptions(null);
  fallbackA[0].name = "Changed";
  assert.deepEqual(mergeAntigravityEffortOptions(null), standardExpected);

  // Non-empty probe efforts are returned deduped and in order
  const probeEfforts: AntigravityModelOptionShape[] = [
    { value: "low", name: "Thấp" },
    { value: "max", name: "Tối đa" },
    { value: "low", name: "Duplicate Low" },
    { value: "high", name: "" },
  ];
  assert.deepEqual(mergeAntigravityEffortOptions(probeEfforts), [
    { value: "low", name: "Thấp" },
    { value: "max", name: "Tối đa" },
    { value: "high", name: "high" },
  ]);
});

test("describeAntigravityInstallProgress formats all stages, byte sizes, percentages, and custom labels", () => {
  assert.equal(
    describeAntigravityInstallProgress(null),
    DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.preparing,
  );
  assert.equal(
    describeAntigravityInstallProgress({ stage: "checking", downloaded_bytes: 0 }),
    DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.checking,
  );
  assert.equal(
    describeAntigravityInstallProgress({
      stage: "downloading",
      downloaded_bytes: 12.5 * MIB,
      total_bytes: 50 * MIB,
      version: "1.5.21",
    }),
    "Đang tải Antigravity CLI (1.5.21) — 12.5 MB / 50.0 MB (25%)",
  );
  assert.equal(
    describeAntigravityInstallProgress({
      stage: "downloading",
      downloaded_bytes: 5 * MIB,
      total_bytes: 20 * MIB,
      version: null,
    }),
    "Đang tải Antigravity CLI — 5.0 MB / 20.0 MB (25%)",
  );
  // Clamps percentage at 100% and handles negative/zero bytes cleanly
  assert.equal(
    describeAntigravityInstallProgress({
      stage: "downloading",
      downloaded_bytes: 60 * MIB,
      total_bytes: 50 * MIB,
    }),
    "Đang tải Antigravity CLI — 60.0 MB / 50.0 MB (100%)",
  );
  assert.equal(
    describeAntigravityInstallProgress({
      stage: "downloading",
      downloaded_bytes: -100,
      total_bytes: 10 * MIB,
    }),
    "Đang tải Antigravity CLI — 0 MB / 10.0 MB (0%)",
  );
  // Unknown total_bytes
  assert.equal(
    describeAntigravityInstallProgress({
      stage: "downloading",
      downloaded_bytes: 8.2 * MIB,
      total_bytes: null,
      version: "1.5.21",
    }),
    "Đang tải Antigravity CLI (1.5.21)... (8.2 MB)",
  );
  assert.equal(
    describeAntigravityInstallProgress({
      stage: "downloading",
      downloaded_bytes: 0,
      total_bytes: 0,
    }),
    "Đang tải Antigravity CLI... (0 MB)",
  );
  assert.equal(
    describeAntigravityInstallProgress({ stage: "verifying", downloaded_bytes: 50 * MIB }),
    DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.verifying,
  );
  assert.equal(
    describeAntigravityInstallProgress({ stage: "installing", downloaded_bytes: 50 * MIB }),
    DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.installing,
  );
  assert.equal(
    describeAntigravityInstallProgress({ stage: "ready", downloaded_bytes: 50 * MIB }),
    DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.ready,
  );
  assert.equal(
    describeAntigravityInstallProgress({ stage: "unknown_stage", downloaded_bytes: 0 }),
    DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.fallback,
  );
  // Case-insensitive / padded stage
  assert.equal(
    describeAntigravityInstallProgress({ stage: "  VERIFYING ", downloaded_bytes: 0 }),
    DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.verifying,
  );

  // Custom localized labels override (partial & full)
  assert.equal(
    describeAntigravityInstallProgress(
      {
        stage: "downloading",
        downloaded_bytes: 25 * MIB,
        total_bytes: 100 * MIB,
        version: "1.6.0",
      },
      { downloadingPrefix: "Downloading Antigravity CLI" },
    ),
    "Downloading Antigravity CLI (1.6.0) — 25.0 MB / 100.0 MB (25%)",
  );
  assert.equal(
    describeAntigravityInstallProgress(null, { preparing: "Preparing Antigravity CLI..." }),
    "Preparing Antigravity CLI...",
  );
  assert.equal(
    describeAntigravityInstallProgress(
      { stage: "ready", downloaded_bytes: 0 },
      { ready: "Installation complete!" },
    ),
    "Installation complete!",
  );
  // Undefined partial field safely falls back to default
  assert.equal(
    describeAntigravityInstallProgress(
      { stage: "checking", downloaded_bytes: 0 },
      { checking: undefined },
    ),
    DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.checking,
  );
});

test("pickDefaultAntigravityAuthMethod prefers oauth-personal, then oauth-business, else first available or oauth-personal", () => {
  const business: AntigravityAuthMethodShape = {
    id: "oauth-business",
    name: "Google Workspace",
    description: "Enterprise account",
  };
  const personal: AntigravityAuthMethodShape = {
    id: "oauth-personal",
    name: "Personal Google",
    description: "Personal account",
  };
  const customSso: AntigravityAuthMethodShape = {
    id: "custom-sso",
    name: "Custom SSO",
    description: "SSO login",
  };

  // Prefers oauth-personal regardless of order
  assert.equal(pickDefaultAntigravityAuthMethod([business, customSso, personal]), "oauth-personal");
  assert.equal(pickDefaultAntigravityAuthMethod([personal, business]), "oauth-personal");

  // Prefers oauth-business when personal is absent
  assert.equal(pickDefaultAntigravityAuthMethod([customSso, business]), "oauth-business");

  // Falls back to first non-empty available method
  assert.equal(
    pickDefaultAntigravityAuthMethod([
      { id: "   ", name: "Blank", description: "" },
      customSso,
      { id: "other-auth", name: "Other", description: "" },
    ]),
    "custom-sso",
  );

  // Falls back to oauth-personal on null / undefined / empty / blank-only
  assert.equal(pickDefaultAntigravityAuthMethod(null), "oauth-personal");
  assert.equal(pickDefaultAntigravityAuthMethod(undefined), "oauth-personal");
  assert.equal(pickDefaultAntigravityAuthMethod([]), "oauth-personal");
  assert.equal(
    pickDefaultAntigravityAuthMethod([{ id: "", name: "", description: "" }]),
    "oauth-personal",
  );
});

test("antigravity helper source is zero-DOM and free of forbidden legacy branding", () => {
  const source = readFileSync(join(__dirname, "../src/utils/antigravity.ts"), "utf8");
  assert.equal(/\b(window|document|navigator)\s*\./.test(source), false);
  const forbiddenBrandRe = new RegExp(
    [
      String.fromCharCode(79, 112, 101, 110, 67, 111, 100, 101),
      String.fromCharCode(76, 105, 116, 101, 67, 104, 97, 116),
      String.fromCharCode(90, 97, 108, 111, 76, 105, 116, 101),
    ].join("|"),
    "i",
  );
  assert.equal(forbiddenBrandRe.test(source), false);
});
