import type {
  MiniAppForwardedMessagePayload,
  MiniAppGroupBindingDto,
  MiniAppGroupBindingStatus,
  MiniAppInstallDto,
  MiniAppManifestDto,
  MiniAppPermissionDto,
  MiniAppRpcResponseDto,
  MiniAppSessionDto,
  ThemeMode,
  ThreadKind,
} from "../types.ts";

// ==================== Sandbox & PostMessage Protocol Constants ====================

/**
 * Strict iframe sandbox policy for Teza Mini Apps.
 * NEVER add `allow-same-origin`, `allow-top-navigation`, or `allow-popups`.
 */
export const MINIAPP_IFRAME_SANDBOX = "allow-scripts allow-forms";

export const MINIAPP_RPC_REQ_TYPE = "teza:rpc:req" as const;
export const MINIAPP_RPC_RES_TYPE = "teza:rpc:res" as const;
export const MINIAPP_EVENT_TYPE = "teza:event" as const;

export type MiniAppHostEventName =
  | "theme:changed"
  | "context:threadChanged"
  | "messages:forwarded"
  | "groupDb:changed";

export const FORBIDDEN_IFRAME_SANDBOX_TOKENS: readonly string[] = [
  "allow-same-origin",
  "allow-top-navigation",
  "allow-top-navigation-by-user-activation",
  "allow-top-navigation-to-custom-protocols",
  "allow-popups",
  "allow-popups-to-escape-sandbox",
  "allow-modals",
  "allow-pointer-lock",
];

const MAX_REQUEST_ID_LENGTH = 128;
const MAX_METHOD_LENGTH = 64;
const VALID_RPC_METHOD_RE = /^[a-z][a-zA-Z0-9_.:-]{1,63}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export interface ValidatedMiniAppRpcRequest {
  type: typeof MINIAPP_RPC_REQ_TYPE;
  channelToken: string;
  requestId: string;
  method: string;
  params: Record<string, unknown>;
}

export type MiniAppRpcValidationResult =
  | { ok: true; request: ValidatedMiniAppRpcRequest }
  | { ok: false; reason: string };

export interface MiniAppRpcResponseEnvelope {
  type: typeof MINIAPP_RPC_RES_TYPE;
  channelToken: string;
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: {
    code: string;
    message: string;
    permission?: string;
  };
}

export interface MiniAppHostEventEnvelope {
  type: typeof MINIAPP_EVENT_TYPE;
  channelToken: string;
  event: MiniAppHostEventName;
  payload: unknown;
}

export function assertSafeIframeSandbox(sandboxAttr: string): boolean {
  const tokens = sandboxAttr
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.includes("allow-scripts")) return false;
  for (const forbidden of FORBIDDEN_IFRAME_SANDBOX_TOKENS) {
    if (tokens.includes(forbidden)) return false;
  }
  return true;
}

function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function isTrustedMiniAppIframeSource(
  eventSource: unknown,
  iframeWindow: unknown,
): boolean {
  if (!eventSource || !iframeWindow) return false;
  return eventSource === iframeWindow;
}

export function validateMiniAppRpcRequest(
  raw: unknown,
  expectedChannelToken: string,
): MiniAppRpcValidationResult {
  if (!expectedChannelToken || typeof expectedChannelToken !== "string") {
    return { ok: false, reason: "missing_expected_token" };
  }
  if (!isPlainRecord(raw)) {
    return { ok: false, reason: "invalid_envelope" };
  }
  if (raw.type !== MINIAPP_RPC_REQ_TYPE) {
    return { ok: false, reason: "invalid_type" };
  }
  if (
    typeof raw.channelToken !== "string" ||
    !timingSafeEqualString(raw.channelToken, expectedChannelToken)
  ) {
    return { ok: false, reason: "invalid_channel_token" };
  }
  if (
    typeof raw.requestId !== "string" ||
    raw.requestId.trim().length === 0 ||
    raw.requestId.length > MAX_REQUEST_ID_LENGTH ||
    CONTROL_CHAR_RE.test(raw.requestId)
  ) {
    return { ok: false, reason: "invalid_request_id" };
  }
  if (
    typeof raw.method !== "string" ||
    raw.method.length > MAX_METHOD_LENGTH ||
    !VALID_RPC_METHOD_RE.test(raw.method)
  ) {
    return { ok: false, reason: "invalid_method" };
  }
  if (raw.params !== undefined && !isPlainRecord(raw.params)) {
    return { ok: false, reason: "invalid_params" };
  }

  return {
    ok: true,
    request: {
      type: MINIAPP_RPC_REQ_TYPE,
      channelToken: raw.channelToken,
      requestId: raw.requestId,
      method: raw.method,
      params: raw.params ? { ...raw.params } : {},
    },
  };
}

export function buildMiniAppRpcResponse(
  channelToken: string,
  requestId: string,
  response: MiniAppRpcResponseDto,
): MiniAppRpcResponseEnvelope {
  if (response.ok) {
    return {
      type: MINIAPP_RPC_RES_TYPE,
      channelToken,
      requestId,
      ok: true,
      result: response.result,
    };
  }
  return {
    type: MINIAPP_RPC_RES_TYPE,
    channelToken,
    requestId,
    ok: false,
    error: response.error ?? {
      code: "RPC_ERROR",
      message: "Mini App RPC failed.",
    },
  };
}

export function buildMiniAppHostEvent(
  channelToken: string,
  event: MiniAppHostEventName,
  payload: unknown,
): MiniAppHostEventEnvelope {
  return {
    type: MINIAPP_EVENT_TYPE,
    channelToken,
    event,
    payload,
  };
}

// ==================== CSV UTF-8 BOM Generator & Escaper ====================

export const UTF8_BOM = "\uFEFF";

const DANGEROUS_FORMULA_PREFIX_RE = /^[=+@\t\r]/;
const NEGATIVE_FORMULA_RE = /^-(?!\d+(?:\.\d+)?$)/;

export interface CsvExportOptions {
  /** Neutralizes leading spreadsheet formula triggers (`=`, `+`, `@`, non-numeric `-`). Default: true. */
  neutralizeFormulas?: boolean;
  lineEnding?: "\r\n" | "\n";
}

export function escapeCsvCell(value: unknown, opts?: Pick<CsvExportOptions, "neutralizeFormulas">): string {
  const neutralize = opts?.neutralizeFormulas ?? true;
  let str: string;
  if (value === null || value === undefined) {
    str = "";
  } else if (typeof value === "string") {
    str = value;
  } else if (typeof value === "number" || typeof value === "boolean") {
    str = String(value);
  } else {
    try {
      str = JSON.stringify(value);
    } catch {
      str = String(value);
    }
  }

  if (neutralize && str.length > 0 && (DANGEROUS_FORMULA_PREFIX_RE.test(str) || NEGATIVE_FORMULA_RE.test(str))) {
    str = `'${str}`;
  }

  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function generateUtf8BomCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
  opts?: CsvExportOptions,
): string {
  const eol = opts?.lineEnding ?? "\r\n";
  const lines: string[] = [];
  if (headers.length > 0) {
    lines.push(headers.map((h) => escapeCsvCell(h, opts)).join(","));
  }
  for (const row of rows) {
    const cells = Array.isArray(row) ? row : [];
    lines.push(cells.map((cell) => escapeCsvCell(cell, opts)).join(","));
  }
  return `${UTF8_BOM}${lines.join(eol)}${lines.length > 0 ? eol : ""}`;
}

export function sanitizeCsvFilename(rawFilename: string | null | undefined): string {
  const base = (rawFilename || "")
    .trim()
    .replace(/.*[\\/]/, "")
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "_")
    .replace(/^\.+/, "")
    .trim();
  if (!base) return "teza-export.csv";
  return /\.csv$/i.test(base) ? base : `${base}.csv`;
}

export function sanitizeXlsxFilename(rawFilename: string | null | undefined): string {
  const base = (rawFilename || "")
    .trim()
    .replace(/.*[\\/]/, "")
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "_")
    .replace(/^\.+/, "")
    .trim();
  if (!base) return "teza-export.xlsx";
  return /\.xlsx$/i.test(base) ? base : `${base}.xlsx`;
}

export function sanitizePngFilename(rawFilename: string | null | undefined): string {
  const base = (rawFilename || "")
    .trim()
    .replace(/.*[\\/]/, "")
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "_")
    .replace(/^\.+/, "")
    .trim();
  if (!base) return "teza-export.png";
  return /\.png$/i.test(base) ? base : `${base}.png`;
}

export function isValidPngDataUrl(raw: string | null | undefined): boolean {
  if (typeof raw !== "string") return false;
  return /^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/i.test(raw.trim());
}

// ==================== Permission Display Categorization ====================

export type MiniAppPermissionCategory = "basic" | "sensitive" | "network";

export const BASIC_MINIAPP_PERMISSIONS: ReadonlySet<string> = new Set([
  "theme:read",
  "storage:local",
  "composer:insert",
  "ui:toast",
  "ui:export_csv",
  "ui:export_xlsx",
]);

export const NETWORK_MINIAPP_PERMISSIONS: ReadonlySet<string> = new Set(["net:fetch"]);

export const SENSITIVE_MINIAPP_PERMISSIONS: ReadonlySet<string> = new Set([
  "thread:context",
  "group:info",
  "group:db",
  "messages:selection",
  "messages:read_recent",
  "chat:post_summary",
]);

export function categorizeMiniAppPermission(permission: string): MiniAppPermissionCategory {
  const normalized = (permission || "").trim().toLowerCase();
  if (BASIC_MINIAPP_PERMISSIONS.has(normalized)) return "basic";
  if (NETWORK_MINIAPP_PERMISSIONS.has(normalized)) return "network";
  // Fail-closed: unknown permissions are treated as sensitive so users must review them.
  return "sensitive";
}

export function isSensitiveMiniAppPermission(permission: string): boolean {
  return categorizeMiniAppPermission(permission) !== "basic";
}

export interface CategorizedMiniAppPermissions {
  basic: string[];
  sensitive: string[];
  network: string[];
}

export function groupPermissionsByCategory(
  permissions: readonly string[] | null | undefined,
): CategorizedMiniAppPermissions {
  const out: CategorizedMiniAppPermissions = {
    basic: [],
    sensitive: [],
    network: [],
  };
  if (!Array.isArray(permissions)) return out;
  const seen = new Set<string>();
  for (const raw of permissions) {
    if (typeof raw !== "string") continue;
    const perm = raw.trim();
    if (!perm || seen.has(perm)) continue;
    seen.add(perm);
    const cat = categorizeMiniAppPermission(perm);
    out[cat].push(perm);
  }
  return out;
}

export function hasNetworkAccess(
  manifest: Pick<MiniAppManifestDto, "permissions" | "networkAllowlist"> | null | undefined,
): boolean {
  if (!manifest) return false;
  const hasAllowlist =
    Array.isArray(manifest.networkAllowlist) &&
    manifest.networkAllowlist.some((d) => typeof d === "string" && d.trim().length > 0);
  const hasPerm =
    Array.isArray(manifest.permissions) &&
    manifest.permissions.some((p) => categorizeMiniAppPermission(p) === "network");
  return hasAllowlist || hasPerm;
}

export function isMiniAppPermissionDeclared(
  manifest: Pick<MiniAppManifestDto, "permissions"> | null | undefined,
  permission: string,
): boolean {
  if (!manifest || !Array.isArray(manifest.permissions)) return false;
  const target = (permission || "").trim().toLowerCase();
  if (!target) return false;
  return manifest.permissions.some(
    (p) => typeof p === "string" && p.trim().toLowerCase() === target,
  );
}

export function isMiniAppPermissionGranted(
  manifest: Pick<MiniAppManifestDto, "permissions"> | null | undefined,
  decisions: readonly MiniAppPermissionDto[] | null | undefined,
  permission: string,
  threadId?: string | null,
): boolean {
  if (!isMiniAppPermissionDeclared(manifest, permission)) return false;
  if (!isSensitiveMiniAppPermission(permission)) return true;
  if (!Array.isArray(decisions)) return false;
  const target = permission.trim().toLowerCase();
  const tid = (threadId ?? "").trim();
  const exact = tid
    ? decisions.find(
        (d) => d.permission.trim().toLowerCase() === target && d.thread_id.trim() === tid,
      )
    : undefined;
  const global = decisions.find(
    (d) => d.permission.trim().toLowerCase() === target && d.thread_id.trim() === "",
  );
  const effective = exact ?? global;
  return effective?.decision === "allow";
}

export function buildMiniAppThemePayload(
  theme: ThemeMode,
  vars: Record<string, string> = {},
): {
  theme: ThemeMode;
  mode: "light" | "dark";
  isDark: boolean;
  vars: Record<string, string>;
  tokens: {
    accent: string;
    bgStage: string;
    bgSidebar: string;
    bgSurface: string;
    textPrimary: string;
    textSecondary: string;
    borderSubtle: string;
    dangerBg: string;
    dangerText: string;
  };
} {
  const isDark = theme !== "light" && theme !== "zalo-light";
  return {
    theme,
    mode: isDark ? "dark" : "light",
    isDark,
    vars: { ...vars },
    tokens: {
      accent: vars["--accent"] ?? "",
      bgStage: vars["--bg-stage"] ?? "",
      bgSidebar: vars["--bg-sidebar"] ?? "",
      bgSurface: vars["--bg-surface"] ?? "",
      textPrimary: vars["--text-primary"] ?? "",
      textSecondary: vars["--text-secondary"] ?? "",
      borderSubtle: vars["--border-subtle"] ?? "",
      dangerBg: vars["--danger-bg"] ?? "",
      dangerText: vars["--danger-text"] ?? "",
    },
  };
}

export interface MiniAppSdkThreadContextPayload {
  threadId: string;
  name: string;
  isGroup: boolean;
  title: string;
  kind: ThreadKind;
}

export function buildMiniAppThreadContextPayload(
  thread: { threadId: string; title: string; kind: ThreadKind } | null,
): MiniAppSdkThreadContextPayload | null {
  if (!thread) return null;
  return {
    threadId: thread.threadId,
    name: thread.title,
    isGroup: thread.kind === "group",
    title: thread.title,
    kind: thread.kind,
  };
}

export interface MiniAppSdkForwardedMessagePayload {
  msgId: string;
  threadId: string;
  senderId: string;
  senderName: string;
  text: string;
  ts: number;
  msgType?: string;
  attachmentName?: string | null;
}

export function buildMiniAppForwardedMessagePayload(
  msg: MiniAppForwardedMessagePayload,
): MiniAppSdkForwardedMessagePayload {
  return {
    msgId: msg.msg_id,
    threadId: msg.thread_id,
    senderId: msg.sender_id,
    senderName: msg.sender_name,
    text: msg.text,
    ts: msg.ts,
    msgType: msg.msg_type,
    attachmentName: msg.attachment_name ?? null,
  };
}

export function escapeInlineScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/<\//g, "<\\/")
    .replace(/<!--/g, "<\\!--")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function getMissingSensitivePermissions(
  manifest: Pick<MiniAppManifestDto, "permissions" | "networkAllowlist">,
  decisions: readonly MiniAppPermissionDto[],
  threadId?: string | null,
): string[] {
  const tid = (threadId ?? "").trim();
  const missing: string[] = [];
  const seen = new Set<string>();
  const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];

  for (const raw of perms) {
    const perm = (raw || "").trim();
    if (!perm || seen.has(perm)) continue;
    seen.add(perm);
    if (!isSensitiveMiniAppPermission(perm)) continue;
    // chat:post_summary always prompts per call via MiniAppPostSummaryModal; messages:selection is explicit user action.
    if (perm === "chat:post_summary" || perm === "messages:selection") continue;

    const exact = tid
      ? decisions.find((d) => d.permission === perm && d.thread_id === tid)
      : undefined;
    const global = decisions.find((d) => d.permission === perm && d.thread_id === "");
    const effective = exact ?? global;
    if (!effective || effective.decision !== "allow") {
      missing.push(perm);
    }
  }
  return missing;
}

// ==================== Group Approval State & Admin Helpers ====================

export function normalizeGroupBindingStatus(raw: unknown): MiniAppGroupBindingStatus {
  switch (raw) {
    case "approved":
    case "rejected":
    case "revoked":
    case "pending":
      return raw;
    default:
      return "pending";
  }
}

export interface PartitionedGroupBindings {
  active: MiniAppGroupBindingDto[];
  pending: MiniAppGroupBindingDto[];
  rejected: MiniAppGroupBindingDto[];
}

export function partitionGroupBindings(
  bindings: readonly MiniAppGroupBindingDto[] | null | undefined,
): PartitionedGroupBindings {
  const active: MiniAppGroupBindingDto[] = [];
  const pending: MiniAppGroupBindingDto[] = [];
  const rejected: MiniAppGroupBindingDto[] = [];
  if (!Array.isArray(bindings)) {
    return { active, pending, rejected };
  }
  for (const item of bindings) {
    if (!item) continue;
    const status = normalizeGroupBindingStatus(item.status);
    if (status === "approved") active.push(item);
    else if (status === "rejected" || status === "revoked") rejected.push(item);
    else pending.push(item);
  }
  return { active, pending, rejected };
}

export function canTransitionGroupBinding(
  from: MiniAppGroupBindingStatus,
  to: MiniAppGroupBindingStatus,
): boolean {
  if (from === to) return false;
  if (to === "pending") return false;
  if (from === "pending") return to === "approved" || to === "rejected";
  if (from === "approved") return to === "rejected" || to === "revoked";
  if (from === "rejected" || from === "revoked") return to === "approved";
  return false;
}

export function getGroupBindingStatusTone(
  status: MiniAppGroupBindingStatus,
): "success" | "warn" | "danger" {
  if (status === "approved") return "success";
  if (status === "rejected" || status === "revoked") return "danger";
  return "warn";
}

export function isUserGroupAdmin(
  myUid: string | null | undefined,
  creatorId: string | null | undefined,
  adminIds: readonly string[] | null | undefined,
): boolean {
  const uid = typeof myUid === "string" ? myUid.trim() : "";
  if (!uid) return false;
  const creator = typeof creatorId === "string" ? creatorId.trim() : "";
  if (creator && uid === creator) return true;
  if (!Array.isArray(adminIds)) return false;
  return adminIds.some((id) => typeof id === "string" && id.trim() === uid);
}

// ==================== Composer, Layout & Store Helpers ====================

export function mergeComposerInsertText(
  currentDraft: string,
  insertText: string,
  mode: "append" | "replace" = "append",
): string {
  if (mode === "replace") return insertText;
  if (!insertText) return currentDraft;
  if (!currentDraft) return insertText;
  const needsGap = !/[\s\n]$/.test(currentDraft) && !/^[\s\n]/.test(insertText);
  return needsGap ? `${currentDraft}\n${insertText}` : `${currentDraft}${insertText}`;
}

export const MINIAPP_SIDEPANEL_MIN_WIDTH = 320;
export const MINIAPP_SIDEPANEL_MAX_WIDTH = 680;
export const MINIAPP_SIDEPANEL_DEFAULT_WIDTH = 420;
export const MINIAPP_SIDEPANEL_WIDTH_KEY = "teza.miniapps.sidepanel_width.v1";
export const MINIAPP_STORE_URL_STORAGE_KEY = "teza.miniapps.store_url.v1";

export function clampMiniAppSidePanelWidth(width: number): number {
  if (!Number.isFinite(width)) return MINIAPP_SIDEPANEL_DEFAULT_WIDTH;
  return Math.min(
    MINIAPP_SIDEPANEL_MAX_WIDTH,
    Math.max(MINIAPP_SIDEPANEL_MIN_WIDTH, Math.round(width)),
  );
}

export function loadCustomMiniAppStoreUrl(): string {
  try {
    if (typeof localStorage === "undefined") return "";
    return (localStorage.getItem(MINIAPP_STORE_URL_STORAGE_KEY) ?? "").trim();
  } catch {
    return "";
  }
}

export function saveCustomMiniAppStoreUrl(url: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    const clean = url.trim();
    if (!clean) {
      localStorage.removeItem(MINIAPP_STORE_URL_STORAGE_KEY);
    } else {
      localStorage.setItem(MINIAPP_STORE_URL_STORAGE_KEY, clean);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function shortSha256(hash: string | null | undefined, length = 12): string {
  const clean = (hash || "").trim();
  if (!clean) return "";
  return clean.length > length ? `${clean.slice(0, length)}…` : clean;
}

// ==================== Store Version & Permission Escalation Helpers (Phase 3) ====================

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string | null | undefined): ParsedSemver | null {
  const trimmed = (raw || "").trim().replace(/^v/i, "");
  if (!trimmed) return null;
  const noBuild = trimmed.split("+")[0] ?? "";
  const dashIdx = noBuild.indexOf("-");
  const core = dashIdx >= 0 ? noBuild.slice(0, dashIdx) : noBuild;
  const pre = dashIdx >= 0 ? noBuild.slice(dashIdx + 1) : "";
  const parts = core.split(".");
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => (/^(0|[1-9]\d*)$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isSafeInteger(n) || n < 0)) return null;
  const prerelease = pre ? pre.split(".").filter(Boolean) : [];
  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2],
    prerelease,
  };
}

/**
 * Compares two SemVer strings. Returns >0 if `a > b`, <0 if `a < b`, 0 if equal.
 * Falls back to lexicographic comparison if either version is non-SemVer.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return a.trim().localeCompare(b.trim(), undefined, { numeric: true });
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const na = /^\d+$/.test(ia) ? Number(ia) : null;
    const nb = /^\d+$/.test(ib) ? Number(ib) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na - nb;
    } else if (na !== null) {
      return -1;
    } else if (nb !== null) {
      return 1;
    } else if (ia !== ib) {
      return ia < ib ? -1 : 1;
    }
  }
  return 0;
}

export function isStoreUpdateAvailable(
  installedVersion: string | null | undefined,
  candidateVersion: string | null | undefined,
): boolean {
  const inst = (installedVersion || "").trim();
  const cand = (candidateVersion || "").trim();
  if (!inst || !cand) return false;
  return compareSemver(cand, inst) > 0;
}

export interface MiniAppPermissionEscalationReport {
  requiresReapproval: boolean;
  addedPermissions: string[];
  addedSensitivePermissions: string[];
  addedNetworkAllowlist: string[];
}

function normalizeAllowlistEntry(raw: string): string {
  return raw.trim().toLowerCase().replace(/\/+$/, "");
}

/**
 * Compares a previously installed Mini App manifest against a candidate Store update.
 * Flags `requiresReapproval = true` whenever ANY new sensitive/network permission or
 * ANY new `networkAllowlist` domain/origin is introduced.
 */
export function detectPermissionEscalation(
  previous: Pick<MiniAppManifestDto, "permissions" | "networkAllowlist"> | null | undefined,
  next: Pick<MiniAppManifestDto, "permissions" | "networkAllowlist"> | null | undefined,
): MiniAppPermissionEscalationReport {
  if (!previous || !next) {
    return {
      requiresReapproval: false,
      addedPermissions: [],
      addedSensitivePermissions: [],
      addedNetworkAllowlist: [],
    };
  }

  const prevPerms = new Set(
    (Array.isArray(previous.permissions) ? previous.permissions : [])
      .map((p) => (typeof p === "string" ? p.trim().toLowerCase() : ""))
      .filter(Boolean),
  );
  const addedPermissions: string[] = [];
  const addedSensitivePermissions: string[] = [];
  const seenNextPerms = new Set<string>();

  for (const raw of Array.isArray(next.permissions) ? next.permissions : []) {
    if (typeof raw !== "string") continue;
    const clean = raw.trim();
    const norm = clean.toLowerCase();
    if (!clean || seenNextPerms.has(norm)) continue;
    seenNextPerms.add(norm);
    if (!prevPerms.has(norm)) {
      addedPermissions.push(clean);
      if (isSensitiveMiniAppPermission(clean)) {
        addedSensitivePermissions.push(clean);
      }
    }
  }

  const prevAllow = new Set(
    (Array.isArray(previous.networkAllowlist) ? previous.networkAllowlist : [])
      .map((d) => (typeof d === "string" ? normalizeAllowlistEntry(d) : ""))
      .filter(Boolean),
  );
  const addedNetworkAllowlist: string[] = [];
  const seenNextAllow = new Set<string>();

  for (const raw of Array.isArray(next.networkAllowlist) ? next.networkAllowlist : []) {
    if (typeof raw !== "string") continue;
    const clean = raw.trim();
    const norm = normalizeAllowlistEntry(clean);
    if (!clean || seenNextAllow.has(norm)) continue;
    seenNextAllow.add(norm);
    if (!prevAllow.has(norm)) {
      addedNetworkAllowlist.push(clean);
    }
  }

  return {
    requiresReapproval: addedSensitivePermissions.length > 0 || addedNetworkAllowlist.length > 0,
    addedPermissions,
    addedSensitivePermissions,
    addedNetworkAllowlist,
  };
}

export function normalizeStoreSourceUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isValidMinisignPublicKey(raw: string | null | undefined): boolean {
  const trimmed = (raw || "").trim();
  if (!trimmed) return true;
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(trimmed)) return false;
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0 || lines.length > 2) return false;
  const keyLine = lines.length === 2 ? lines[1] : lines[0];
  return /^RW[A-Za-z0-9+/=]{40,120}$/.test(keyLine);
}

export function formatHubChallengeMessage(challengeCode: string): string {
  const clean = (challengeCode || "").trim();
  return clean ? clean : "";
}

/**
 * Generates a minimal offline interactive HTML preview when running outside Tauri
 * (browser dev mode) using the exact same `teza:rpc:req` + `channelToken` protocol.
 */
export function buildMiniAppDemoSrcDoc(session: MiniAppSessionDto): string {
  const safeName = session.manifest.name.replace(/[<>&"]/g, (ch) =>
    ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === "&" ? "&amp;" : "&quot;",
  );
  const safeDesc = session.manifest.description.replace(/[<>&"]/g, (ch) =>
    ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === "&" ? "&amp;" : "&quot;",
  );
  const tokenJson = escapeInlineScriptJson(session.channel_token);
  const appIdJson = escapeInlineScriptJson(session.app_id);

  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { color-scheme: dark; --bg: #0f1420; --card: #182032; --text: #eef2ff; --muted: #94a3b8; --accent: #cfa13a; --border: rgba(255,255,255,0.1); }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, Segoe UI, sans-serif; }
  body { margin: 0; padding: 14px; background: var(--bg); color: var(--text); font-size: 13px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 12px; margin-bottom: 10px; }
  .muted { color: var(--muted); font-size: 12px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  button { border: 0; border-radius: 8px; padding: 7px 12px; font-weight: 600; cursor: pointer; background: var(--accent); color: #111; }
  button.sec { background: rgba(255,255,255,0.08); color: var(--text); }
  textarea { width: 100%; min-height: 68px; border-radius: 8px; border: 1px solid var(--border); background: rgba(0,0,0,0.2); color: var(--text); padding: 8px; font-size: 12.5px; }
  #log { font-family: ui-monospace, monospace; font-size: 11.5px; white-space: pre-wrap; color: var(--muted); }
</style>
</head>
<body>
  <div class="card">
    <div style="font-weight:700;font-size:15px;">${safeName}</div>
    <div class="muted" style="margin-top:4px;">${safeDesc}</div>
    <div id="ctx" class="muted" style="margin-top:8px;">Sandbox Preview</div>
  </div>
  <div class="card">
    <textarea id="note" placeholder="Nhập nội dung thử nghiệm..."></textarea>
    <div class="row">
      <button id="btnInsert">Chèn vào ô soạn thảo</button>
      <button id="btnSummary" class="sec">Gửi tổng hợp vào nhóm</button>
      <button id="btnCsv" class="sec">Xuất CSV</button>
    </div>
  </div>
  <div class="card">
    <div style="font-weight:600;margin-bottom:4px;">Tin nhắn / Sự kiện nhận từ Teza</div>
    <div id="log">Đang chờ sự kiện...</div>
  </div>
<script>
  const TOKEN = ${tokenJson};
  const APP_ID = ${appIdJson};
  let seq = 0;
  const pending = new Map();
  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      const requestId = "req-" + (++seq);
      pending.set(requestId, { resolve, reject });
      window.parent.postMessage({ type: "teza:rpc:req", channelToken: TOKEN, requestId, method, params: params || {} }, "*");
    });
  }
  window.addEventListener("message", (ev) => {
    const data = ev.data;
    if (!data || data.channelToken !== TOKEN) return;
    if (data.type === "teza:rpc:res" && pending.has(data.requestId)) {
      const p = pending.get(data.requestId);
      pending.delete(data.requestId);
      if (data.ok) p.resolve(data.result); else p.reject(data.error);
    } else if (data.type === "teza:event") {
      if (data.event === "theme:changed" && data.payload && (data.payload.mode === "light" || data.payload.isDark === false)) {
        document.documentElement.style.setProperty("--bg", "#f8fafc");
        document.documentElement.style.setProperty("--card", "#ffffff");
        document.documentElement.style.setProperty("--text", "#0f172a");
        document.documentElement.style.setProperty("--muted", "#475569");
        document.documentElement.style.setProperty("--border", "rgba(15,23,42,0.12)");
      }
      if (data.event === "context:threadChanged" && data.payload) {
        document.getElementById("ctx").textContent = "Hội thoại: " + (data.payload.name || data.payload.title || data.payload.threadId || "—");
      }
      if (data.event === "messages:forwarded" && data.payload) {
        const p = data.payload;
        document.getElementById("log").textContent = "[Forwarded] " + (p.senderName || p.sender_name || "") + ": " + (p.text || "");
        const ta = document.getElementById("note");
        ta.value = (ta.value ? ta.value + "\\n" : "") + "- " + (p.text || "");
      }
    }
  });
  document.getElementById("btnInsert").onclick = () => {
    const val = document.getElementById("note").value.trim() || ("[" + APP_ID + "] Mẫu nội dung");
    rpc("composer.insertText", { text: val, mode: "append" });
  };
  document.getElementById("btnSummary").onclick = () => {
    const val = document.getElementById("note").value.trim() || ("Tổng hợp từ " + APP_ID);
    rpc("chat.postSummary", { text: val });
  };
  document.getElementById("btnCsv").onclick = () => {
    rpc("ui.exportCsv", { filename: APP_ID + ".csv", headers: ["Mục", "Nội dung"], rows: [["1", document.getElementById("note").value || "Mẫu"]] });
  };
  rpc("context.getActiveThread").then((th) => {
    if (th && th.title) document.getElementById("ctx").textContent = "Hội thoại: " + th.title;
  }).catch(() => {});
</script>
</body>
</html>`;
}

/**
 * Returns `true` when an active Mini App session is bound to a specific group (`session.group_id`)
 * and the user switches to a different group, a 1-on-1 conversation, or no active thread.
 * Ensures group-scoped Mini Apps are strictly isolated to the group they belong to.
 */
export function shouldCloseMiniAppSessionOnThreadChange(
  session: Pick<MiniAppSessionDto, "group_id"> | null | undefined,
  nextThread: { id: string; kind: ThreadKind } | null | undefined,
): boolean {
  const boundGroupId = (session?.group_id ?? "").trim();
  if (!boundGroupId) return false;
  const activeGroupId = nextThread && nextThread.kind === "group" ? nextThread.id.trim() : "";
  return boundGroupId !== activeGroupId;
}

/**
 * Filters installed personal Mini Apps for the side-panel switcher/picker:
 * - Only enabled apps
 * - Excludes `scope === "group"` apps (those are shown strictly inside groups that approved them)
 * - Excludes any app already active in `groupActiveApps` to prevent duplicate entries
 */
export function filterPersonalMiniAppsForPanel(
  personalApps: readonly MiniAppInstallDto[],
  groupActiveApps: readonly MiniAppGroupBindingDto[],
): MiniAppInstallDto[] {
  const activeGroupIds = new Set(groupActiveApps.map((b) => b.app_id));
  return personalApps.filter(
    (app) => app.enabled && app.scope !== "group" && !activeGroupIds.has(app.app_id),
  );
}

const MINIAPP_LOCAL_KV_METHODS = new Set([
  "local.get",
  "local:get",
  "local.set",
  "local:set",
  "local.delete",
  "local:delete",
  "local.list",
  "local:list",
]);

export type MiniAppRpcThreadIdResolution =
  | { ok: true; threadId: string }
  | { ok: false; code: "THREAD_MISMATCH"; message: string };

/**
 * Resolves the authoritative `threadId` to attach to a Mini App RPC call.
 *
 * When a personal Mini App calls `local.get`/`set`/`delete`/`list` with `{ perThread: true, threadId }`,
 * allows targeting a thread that is either currently active OR was already legitimately active and
 * granted `thread:context` in this same session. This prevents cross-thread corruption when a late
 * autosave/blur flush for Thread A arrives right after the user switches to Thread B, while still
 * blocking arbitrary unvisited thread IDs and keeping group-scoped apps strictly pinned to their group.
 */
export function resolveMiniAppRpcThreadId(
  method: string,
  params: Record<string, unknown> | null | undefined,
  activeThreadId: string | null | undefined,
  sessionGroupId: string | null | undefined,
  authorizedThreadIds: ReadonlySet<string>,
): MiniAppRpcThreadIdResolution {
  const boundGroup = (sessionGroupId ?? "").trim();
  const currentActive = (activeThreadId ?? "").trim();
  const methodNorm = method.trim();
  const perThread = Boolean(params && params.perThread === true);
  const requestedTid =
    params && typeof params.threadId === "string" ? params.threadId.trim() : "";

  if (MINIAPP_LOCAL_KV_METHODS.has(methodNorm) && perThread && requestedTid) {
    if (boundGroup) {
      if (requestedTid !== boundGroup) {
        return {
          ok: false,
          code: "THREAD_MISMATCH",
          message: "Mini App nhóm chỉ được truy cập dữ liệu của nhóm hiện tại",
        };
      }
      return { ok: true, threadId: boundGroup };
    }
    if (requestedTid === currentActive || authorizedThreadIds.has(requestedTid)) {
      return { ok: true, threadId: requestedTid };
    }
    return {
      ok: false,
      code: "THREAD_MISMATCH",
      message: "Hội thoại yêu cầu chưa được cấp ngữ cảnh trong phiên Mini App này",
    };
  }

  return { ok: true, threadId: boundGroup || currentActive };
}
