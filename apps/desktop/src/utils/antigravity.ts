// Pure, zero-DOM helpers and shapes for Teza's Antigravity CLI (`agy acp`) integration.
// Shapes mirror `zalo-core::antigravity_acp` DTOs 1:1.

export const DEFAULT_ANTIGRAVITY_PATH = "agy";
export const ANTIGRAVITY_INSTALL_PS1_CMD = "irm https://antigravity.google/cli/install.ps1 | iex";
export const ANTIGRAVITY_AUTH_REQUIRED_MARKER = "[AGY_AUTH_REQUIRED]";

export type AntigravityEffortLevel = "" | "low" | "medium" | "high" | "xhigh" | "max";

export interface AntigravityModelOptionShape {
  value: string;
  name: string;
}

export interface AntigravityEffortOption {
  value: AntigravityEffortLevel;
  name: string;
}

export const ANTIGRAVITY_EFFORT_OPTIONS: readonly AntigravityEffortOption[] = [
  { value: "", name: "Default" },
  { value: "low", name: "Low" },
  { value: "medium", name: "Medium" },
  { value: "high", name: "High" },
  { value: "xhigh", name: "Extra High" },
  { value: "max", name: "Max" },
] as const;

export interface AntigravityAuthMethodShape {
  id: string;
  name: string;
  description: string;
}

export interface AntigravityProbeShape {
  available: boolean;
  supports_acp: boolean;
  needs_update: boolean;
  authenticated: boolean;
  version?: string | null;
  resolved_path?: string | null;
  tier_name?: string | null;
  auth_methods: AntigravityAuthMethodShape[];
  models: AntigravityModelOptionShape[];
  effort_levels: AntigravityModelOptionShape[];
  current_model?: string | null;
  current_effort?: string | null;
  error?: string | null;
}

export type AntigravityInstallStage =
  | "checking"
  | "downloading"
  | "verifying"
  | "installing"
  | "ready";

export interface AntigravityInstallProgressShape {
  stage: AntigravityInstallStage | string;
  downloaded_bytes: number;
  total_bytes?: number | null;
  version?: string | null;
}

export interface AntigravityInstallProgressLabels {
  preparing: string;
  checking: string;
  downloadingPrefix: string;
  verifying: string;
  installing: string;
  ready: string;
  fallback: string;
}

export const DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS: AntigravityInstallProgressLabels = {
  preparing: "Đang chuẩn bị cài đặt Antigravity CLI...",
  checking: "Đang tìm phiên bản Antigravity CLI mới nhất...",
  downloadingPrefix: "Đang tải Antigravity CLI",
  verifying: "Đang kiểm tra chữ ký SHA-512 của tệp tải về...",
  installing: "Đang cài đặt Antigravity CLI vào máy...",
  ready: "Cài đặt Antigravity CLI hoàn tất!",
  fallback: "Đang cài đặt Antigravity CLI...",
};

export type AntigravityReadinessState =
  | "unknown"
  | "not_installed"
  | "needs_update"
  | "needs_login"
  | "ready";

const STANDARD_FALLBACK_EFFORT_OPTIONS: readonly AntigravityModelOptionShape[] = [
  { value: "low", name: "Low" },
  { value: "medium", name: "Medium" },
  { value: "high", name: "High" },
  { value: "xhigh", name: "Extra High" },
];

const AUTH_REQUIRED_CODE_RE = /(?:^|[^0-9])-32000(?:[^0-9]|$)/;
const AUTH_MARKER_PREFIX_RE = /^(?:\s*\[AGY_AUTH_REQUIRED\]\s*(?:[:\-–—]\s*)?)+/i;
const AUTH_MARKER_INLINE_RE = /[ \t]*\[AGY_AUTH_REQUIRED\][ \t]*/gi;
const AUTH_MARKER_TEST_RE = /\[AGY_AUTH_REQUIRED\]/i;

function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function extractErrorText(rawError: unknown, depth = 0): string {
  if (rawError === null || rawError === undefined || depth > 3) return "";
  if (typeof rawError === "string") return rawError;
  if (typeof rawError === "number") return Number.isFinite(rawError) ? String(rawError) : "";
  if (rawError instanceof Error) return rawError.message || String(rawError);
  if (typeof rawError === "object") {
    const record = rawError as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof record.code === "number" || typeof record.code === "string") {
      parts.push(String(record.code));
    }
    if (typeof record.message === "string" && record.message) {
      parts.push(record.message);
    }
    if (typeof record.error === "string" && record.error) {
      parts.push(record.error);
    } else if (record.error && typeof record.error === "object") {
      const nested = extractErrorText(record.error, depth + 1);
      if (nested) parts.push(nested);
    }
    if (parts.length > 0) return parts.join(" ");
    try {
      return JSON.stringify(rawError);
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * Derives the UI readiness state for Antigravity CLI from the latest probe result.
 */
export function deriveAntigravityReadiness(
  probe: AntigravityProbeShape | null | undefined,
): AntigravityReadinessState {
  if (!probe) return "unknown";
  if (!probe.available) return "not_installed";
  if (probe.needs_update || !probe.supports_acp) return "needs_update";
  if (!probe.authenticated) return "needs_login";
  return "ready";
}

/**
 * Detects Antigravity authentication-required errors from sentinel markers,
 * ACP JSON-RPC error code `-32000`, or `"authentication required"` text.
 */
export function isAntigravityAuthRequiredError(rawError: unknown): boolean {
  const text = extractErrorText(rawError);
  if (!text) return false;
  const lower = text.toLowerCase();
  if (lower.includes(ANTIGRAVITY_AUTH_REQUIRED_MARKER.toLowerCase())) {
    return true;
  }
  if (lower.includes("authentication required")) {
    return true;
  }
  return AUTH_REQUIRED_CODE_RE.test(text);
}

/**
 * Removes `[AGY_AUTH_REQUIRED]` sentinel prefixes/markers for clean user-facing error display.
 */
export function stripAntigravityAuthMarker(rawError: string): string {
  if (typeof rawError !== "string") return "";
  let cleaned = rawError.trim();
  if (!cleaned) return "";
  cleaned = cleaned.replace(AUTH_MARKER_PREFIX_RE, "");
  if (AUTH_MARKER_TEST_RE.test(cleaned)) {
    cleaned = cleaned.replace(AUTH_MARKER_INLINE_RE, " ");
  }
  return cleaned.trim();
}

/**
 * Normalizes a configured thinking effort value to a valid `AntigravityEffortLevel`.
 */
export function normalizeAntigravityEffort(
  raw: string | null | undefined,
): AntigravityEffortLevel {
  if (typeof raw !== "string") return "";
  switch (raw.trim().toLowerCase()) {
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
      return "high";
    case "xhigh":
      return "xhigh";
    case "max":
      return "max";
    default:
      return "";
  }
}

/**
 * Deduplicates probe model options by `value` while preserving order, and appends
 * a non-empty `selectedModel` if it is not already present in the probed list.
 */
export function mergeAntigravityModelOptions(
  probeModels: ReadonlyArray<AntigravityModelOptionShape> | null | undefined,
  selectedModel?: string | null,
): AntigravityModelOptionShape[] {
  const seen = new Set<string>();
  const out: AntigravityModelOptionShape[] = [];

  if (Array.isArray(probeModels)) {
    for (const item of probeModels) {
      if (!item || typeof item.value !== "string") continue;
      const value = item.value.trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      const cleanName = typeof item.name === "string" ? item.name.trim() : "";
      out.push({ value, name: cleanName || value });
    }
  }

  const cleanSelected = typeof selectedModel === "string" ? selectedModel.trim() : "";
  if (cleanSelected && !seen.has(cleanSelected)) {
    out.push({ value: cleanSelected, name: cleanSelected });
  }

  return out;
}

/**
 * Returns cleaned, deduplicated probe effort options when non-empty; otherwise
 * falls back to the standard `low` / `medium` / `high` / `xhigh` levels.
 */
export function mergeAntigravityEffortOptions(
  probeEfforts: ReadonlyArray<AntigravityModelOptionShape> | null | undefined,
): AntigravityModelOptionShape[] {
  const cleaned = mergeAntigravityModelOptions(probeEfforts);
  if (cleaned.length > 0) {
    return cleaned;
  }
  return STANDARD_FALLBACK_EFFORT_OPTIONS.map((item) => ({ ...item }));
}

/**
 * Formats an Antigravity CLI 1-click installer progress event into a human-readable
 * status string with MB and percentage progress, matching Teza's installer UX.
 */
export function describeAntigravityInstallProgress(
  progress: AntigravityInstallProgressShape | null | undefined,
  labels?: Partial<AntigravityInstallProgressLabels>,
): string {
  const merged: AntigravityInstallProgressLabels = {
    preparing: labels?.preparing || DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.preparing,
    checking: labels?.checking || DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.checking,
    downloadingPrefix:
      labels?.downloadingPrefix || DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.downloadingPrefix,
    verifying: labels?.verifying || DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.verifying,
    installing: labels?.installing || DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.installing,
    ready: labels?.ready || DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.ready,
    fallback: labels?.fallback || DEFAULT_ANTIGRAVITY_INSTALL_PROGRESS_LABELS.fallback,
  };

  if (!progress) return merged.preparing;

  const stage = typeof progress.stage === "string" ? progress.stage.trim().toLowerCase() : "";
  switch (stage) {
    case "checking":
      return merged.checking;
    case "downloading": {
      const safeDownloaded =
        Number.isFinite(progress.downloaded_bytes) && progress.downloaded_bytes > 0
          ? progress.downloaded_bytes
          : 0;
      const done = formatBytesMb(safeDownloaded);
      const versionTag = typeof progress.version === "string" ? progress.version.trim() : "";
      const totalBytes = progress.total_bytes;

      if (typeof totalBytes === "number" && Number.isFinite(totalBytes) && totalBytes > 0) {
        const total = formatBytesMb(totalBytes);
        const pct = Math.min(100, Math.max(0, Math.round((safeDownloaded / totalBytes) * 100)));
        return `${merged.downloadingPrefix}${versionTag ? ` (${versionTag})` : ""} — ${done} / ${total} (${pct}%)`;
      }

      return `${merged.downloadingPrefix}${versionTag ? ` (${versionTag})` : ""}... (${done})`;
    }
    case "verifying":
      return merged.verifying;
    case "installing":
      return merged.installing;
    case "ready":
      return merged.ready;
    default:
      return merged.fallback;
  }
}

/**
 * Chooses the default Antigravity OAuth method ID from advertised ACP auth methods:
 * prefers `"oauth-personal"`, then `"oauth-business"`, else the first valid method
 * or `"oauth-personal"` when none are available.
 */
export function pickDefaultAntigravityAuthMethod(
  methods: ReadonlyArray<AntigravityAuthMethodShape> | null | undefined,
): string {
  if (!Array.isArray(methods) || methods.length === 0) {
    return "oauth-personal";
  }

  let firstValid = "";
  let hasBusiness = false;

  for (const method of methods) {
    if (!method || typeof method.id !== "string") continue;
    const id = method.id.trim();
    if (!id) continue;
    if (!firstValid) {
      firstValid = id;
    }
    const lower = id.toLowerCase();
    if (lower === "oauth-personal") {
      return "oauth-personal";
    }
    if (lower === "oauth-business") {
      hasBusiness = true;
    }
  }

  if (hasBusiness) {
    return "oauth-business";
  }
  return firstValid || "oauth-personal";
}
