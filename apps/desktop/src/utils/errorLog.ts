import type { ErrorLogEntryDto } from "../types.ts";

export const TEZA_GITHUB_ISSUES_NEW_URL = "https://github.com/NguoiHaiPhong/Teza/issues/new";
const MAX_ISSUE_URL_BODY_CHARS = 3000;
const FRONTEND_DEDUP_COOLDOWN_MS = 5000;
const FRONTEND_MAX_PER_MINUTE = 30;

export function isReportableErrorEntry(entry: Pick<ErrorLogEntryDto, "error_class">): boolean {
  return entry.error_class === "bug" || entry.error_class === "protocol_drift";
}

export function summarizeErrorEntries(entries: ErrorLogEntryDto[]): {
  totalEntries: number;
  bugCount: number;
  protocolCount: number;
  envCount: number;
  totalOccurrences: number;
} {
  let bugCount = 0;
  let protocolCount = 0;
  let envCount = 0;
  let totalOccurrences = 0;
  for (const e of entries) {
    totalOccurrences += e.count || 0;
    if (e.error_class === "bug") {
      bugCount += 1;
    } else if (e.error_class === "protocol_drift") {
      protocolCount += 1;
    } else {
      envCount += 1;
    }
  }
  return {
    totalEntries: entries.length,
    bugCount,
    protocolCount,
    envCount,
    totalOccurrences,
  };
}

export function buildGitHubIssueUrl(reportBody: string, appVersion: string): string {
  const ver = (appVersion || "").trim().replace(/^v/i, "") || "unknown";
  const safeBody =
    reportBody.length > MAX_ISSUE_URL_BODY_CHARS
      ? `${reportBody.slice(0, MAX_ISSUE_URL_BODY_CHARS)}\n\n...(truncated — paste full copied report if needed)`
      : reportBody;
  const params = new URLSearchParams({
    title: `[Bug] Teza v${ver}: `,
    body: safeBody,
  });
  return `${TEZA_GITHUB_ISSUES_NEW_URL}?${params.toString()}`;
}

export function extractJsErrorLocation(stack: string | undefined | null): string | null {
  if (!stack || typeof stack !== "string") return null;
  for (const rawLine of stack.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Error:") || line.startsWith("TypeError:")) continue;
    const match = /([A-Za-z0-9_.-]+\.(?:tsx?|jsx?|mjs|js):\d+:\d+)/.exec(line);
    if (match) {
      return match[1];
    }
  }
  return null;
}

export interface FrontendErrorReporter {
  (input: {
    errorClass: "bug" | "protocol_drift" | "environment" | "storage_full";
    component: string;
    errorCode: string;
    message: string;
    location?: string | null;
  }): void;
}

let installed = false;

export function installFrontendErrorCapture(report: FrontendErrorReporter): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  const recentByKey = new Map<string, number>();
  let windowStart = Date.now();
  let windowCount = 0;

  const emit = (
    component: string,
    errorCode: string,
    rawMessage: string,
    location: string | null,
  ) => {
    const now = Date.now();
    if (now - windowStart >= 60_000) {
      windowStart = now;
      windowCount = 0;
    }
    if (windowCount >= FRONTEND_MAX_PER_MINUTE) return;
    const message = (rawMessage || "").trim();
    if (!message) return;
    if (message.includes("ResizeObserver loop")) return;
    const key = `${component}|${errorCode}|${location || message.slice(0, 64)}`;
    const prev = recentByKey.get(key);
    if (prev !== undefined && now - prev < FRONTEND_DEDUP_COOLDOWN_MS) return;
    recentByKey.set(key, now);
    if (recentByKey.size > 120) {
      const oldest = recentByKey.keys().next().value;
      if (oldest !== undefined) recentByKey.delete(oldest);
    }
    windowCount += 1;
    report({
      errorClass: "bug",
      component,
      errorCode,
      message,
      location,
    });
  };

  window.addEventListener("error", (ev) => {
    const errObj = ev.error as Error | undefined;
    const msg = errObj?.message || ev.message || "Uncaught error";
    const loc =
      extractJsErrorLocation(errObj?.stack) ||
      (ev.filename ? `${ev.filename.split("/").pop() || ev.filename}:${ev.lineno || 0}:${ev.colno || 0}` : null);
    emit("frontend_window", errObj?.name || "JS_ERROR", msg, loc);
  });

  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev.reason;
    if (reason instanceof Error) {
      emit(
        "frontend_promise",
        reason.name || "UNHANDLED_REJECTION",
        reason.message || String(reason),
        extractJsErrorLocation(reason.stack),
      );
      return;
    }
    let text: string;
    if (typeof reason === "string") {
      text = reason;
    } else {
      try {
        text = JSON.stringify(reason ?? "unknown") || String(reason ?? "unknown");
      } catch {
        text = String(reason ?? "unknown");
      }
    }
    emit("frontend_promise", "UNHANDLED_REJECTION", text || "unhandled rejection", null);
  });
}
