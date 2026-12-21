import test from "node:test";
import assert from "node:assert/strict";
import { translateKey } from "../src/i18n/core.ts";
import {
  buildGitHubIssueUrl,
  extractJsErrorLocation,
  isReportableErrorEntry,
  summarizeErrorEntries,
  TEZA_GITHUB_ISSUES_NEW_URL,
} from "../src/utils/errorLog.ts";
import type { ErrorLogEntryDto } from "../src/types.ts";

test("isReportableErrorEntry only flags bug and protocol_drift", () => {
  assert.equal(isReportableErrorEntry({ error_class: "bug" }), true);
  assert.equal(isReportableErrorEntry({ error_class: "protocol_drift" }), true);
  assert.equal(isReportableErrorEntry({ error_class: "environment" }), false);
  assert.equal(isReportableErrorEntry({ error_class: "storage_full" }), false);
  assert.equal(isReportableErrorEntry({ error_class: "user_cancelled" }), false);
});

test("summarizeErrorEntries counts bugs, protocol drift, environment noise, and total occurrences", () => {
  const sample: ErrorLogEntryDto[] = [
    {
      fingerprint: "a",
      error_class: "bug",
      component: "rust_panic",
      error_code: "PANIC",
      message: "boom",
      location: null,
      count: 2,
      first_ts_ms: 1,
      last_ts_ms: 2,
      app_version: "0.14.35",
      os: "windows-x86_64",
    },
    {
      fingerprint: "b",
      error_class: "protocol_drift",
      component: "upload",
      error_code: "ERR_112",
      message: "protocol 112",
      location: null,
      count: 3,
      first_ts_ms: 1,
      last_ts_ms: 3,
      app_version: "0.14.35",
      os: "windows-x86_64",
    },
    {
      fingerprint: "c",
      error_class: "environment",
      component: "adb_sync",
      error_code: "ADB_DISCONNECTED",
      message: "unplugged",
      location: null,
      count: 5,
      first_ts_ms: 1,
      last_ts_ms: 4,
      app_version: "0.14.35",
      os: "windows-x86_64",
    },
  ];
  assert.deepEqual(summarizeErrorEntries(sample), {
    totalEntries: 3,
    bugCount: 1,
    protocolCount: 1,
    envCount: 1,
    totalOccurrences: 10,
  });
});

test("buildGitHubIssueUrl targets Teza repo and truncates oversized bodies", () => {
  const shortUrl = buildGitHubIssueUrl("hello", "v0.14.35");
  assert.ok(shortUrl.startsWith(TEZA_GITHUB_ISSUES_NEW_URL));
  assert.ok(shortUrl.includes("Teza+v0.14.35"));

  const hugeUrl = buildGitHubIssueUrl("x".repeat(5000), "0.14.35");
  assert.ok(hugeUrl.includes("truncated"));
});

test("extractJsErrorLocation picks first file:line:col frame", () => {
  const stack = "TypeError: boom\n    at foo (http://localhost:1420/src/App.tsx:123:45)";
  assert.equal(extractJsErrorLocation(stack), "App.tsx:123:45");
  assert.equal(extractJsErrorLocation(""), null);
});

test("diagnostics error log i18n keys exist across vi, en, and ko", () => {
  for (const lang of ["vi", "en", "ko"] as const) {
    assert.ok(translateKey(lang, "diagErrorLogTitle").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogTesterBadge").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogEnableLabel").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogTesterHint").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogDisabledStatus").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogEmpty").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogSummary", { bugs: 1, env: 2, total: 3 }).includes("1"));
    assert.ok(translateKey(lang, "diagErrorLogCopyBtn").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogCopiedBtn").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogReportBtn").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogClearBtn").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogShowBtn").trim().length > 0);
    assert.ok(translateKey(lang, "diagErrorLogHideBtn").trim().length > 0);
  }
});
