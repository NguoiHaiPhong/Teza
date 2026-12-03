import test from "node:test";
import assert from "node:assert/strict";
import { dictionaries, translateKey } from "../src/i18n/core.ts";
import { en } from "../src/i18n/en.ts";
import { ko } from "../src/i18n/ko.ts";
import { vi, type TranslationKey } from "../src/i18n/vi.ts";
import {
  DIRECT_HISTORY_BANNER_MAX_MESSAGES,
  formatBackupFileSize,
  MIN_BACKUP_PASSPHRASE_LEN,
  shouldShowDirectHistoryRestoreBanner,
  validateBackupPassphrase,
} from "../src/utils/historyRestore.ts";
import {
  SETTINGS_SEARCH_INDEX,
  searchSettingsEntries,
} from "../src/utils/settingsSearch.ts";

// ==================== A6-1: Direct History Restore Banner ====================

test("shouldShowDirectHistoryRestoreBanner shows only for direct threads with <=5 loaded messages and no older pages", () => {
  const emptyDismissed = new Set<string>();

  // Visible for direct thread at boundary message counts: 0, 1, 5
  assert.equal(DIRECT_HISTORY_BANNER_MAX_MESSAGES, 5);
  for (const messageCount of [0, 1, 5]) {
    assert.equal(
      shouldShowDirectHistoryRestoreBanner({
        threadKind: "direct",
        hasMoreMessages: false,
        isLoadingMessages: false,
        messageCount,
        dismissedThreadIds: emptyDismissed,
        threadId: "u-1001",
      }),
      true,
      `expected banner visible for direct thread with messageCount=${messageCount}`,
    );
  }

  // Hidden once messageCount exceeds 5 (e.g. 6, 50) or invalid (<0, NaN)
  for (const messageCount of [6, 50, -1, Number.NaN]) {
    assert.equal(
      shouldShowDirectHistoryRestoreBanner({
        threadKind: "direct",
        hasMoreMessages: false,
        isLoadingMessages: false,
        messageCount,
        dismissedThreadIds: emptyDismissed,
        threadId: "u-1001",
      }),
      false,
      `expected banner hidden for messageCount=${messageCount}`,
    );
  }

  // Hidden for group, cloud, null, and undefined thread kinds
  for (const threadKind of ["group", "cloud", null, undefined] as const) {
    assert.equal(
      shouldShowDirectHistoryRestoreBanner({
        threadKind,
        hasMoreMessages: false,
        isLoadingMessages: false,
        messageCount: 0,
        dismissedThreadIds: emptyDismissed,
        threadId: "t-2002",
      }),
      false,
      `expected banner hidden for threadKind=${String(threadKind)}`,
    );
  }

  // Hidden while loading or when older history pages exist
  assert.equal(
    shouldShowDirectHistoryRestoreBanner({
      threadKind: "direct",
      hasMoreMessages: true,
      isLoadingMessages: false,
      messageCount: 2,
      dismissedThreadIds: emptyDismissed,
      threadId: "u-1001",
    }),
    false,
  );
  assert.equal(
    shouldShowDirectHistoryRestoreBanner({
      threadKind: "direct",
      hasMoreMessages: false,
      isLoadingMessages: true,
      messageCount: 0,
      dismissedThreadIds: emptyDismissed,
      threadId: "u-1001",
    }),
    false,
  );

  // Hidden when threadId is missing or dismissed for this thread, but visible for other threads
  const dismissed = new Set<string>(["u-1001"]);
  assert.equal(
    shouldShowDirectHistoryRestoreBanner({
      threadKind: "direct",
      hasMoreMessages: false,
      isLoadingMessages: false,
      messageCount: 1,
      dismissedThreadIds: dismissed,
      threadId: "u-1001",
    }),
    false,
  );
  assert.equal(
    shouldShowDirectHistoryRestoreBanner({
      threadKind: "direct",
      hasMoreMessages: false,
      isLoadingMessages: false,
      messageCount: 1,
      dismissedThreadIds: dismissed,
      threadId: "u-1002",
    }),
    true,
  );
  for (const threadId of [null, undefined, "", "   "]) {
    assert.equal(
      shouldShowDirectHistoryRestoreBanner({
        threadKind: "direct",
        hasMoreMessages: false,
        isLoadingMessages: false,
        messageCount: 0,
        dismissedThreadIds: emptyDismissed,
        threadId,
      }),
      false,
    );
  }
});

// ==================== A6-1: Passphrase Validation & Formatting ====================

test("validateBackupPassphrase enforces empty, minimum 8-char length, and optional confirmation match", () => {
  assert.equal(MIN_BACKUP_PASSPHRASE_LEN, 8);

  // Empty / whitespace-only
  assert.equal(validateBackupPassphrase(""), "empty");
  assert.equal(validateBackupPassphrase("   "), "empty");
  assert.equal(validateBackupPassphrase("", "", true), "empty");

  // Shorter than 8 characters
  assert.equal(validateBackupPassphrase("1234567"), "too_short");
  assert.equal(validateBackupPassphrase("abc"), "too_short");
  assert.equal(validateBackupPassphrase("mật khẩu".slice(0, 7), "mật khẩu".slice(0, 7), true), "too_short");
  // Surrogate-pair emoji counts by Unicode code points (7 emojis < 8)
  assert.equal(validateBackupPassphrase("🔐🔐🔐🔐🔐🔐🔐"), "too_short");

  // Mismatch when requireConfirm = true
  assert.equal(validateBackupPassphrase("secret123", "secret124", true), "mismatch");
  assert.equal(validateBackupPassphrase("secret123", "", true), "mismatch");
  assert.equal(validateBackupPassphrase("secret123", undefined, true), "mismatch");

  // Valid without confirm (import mode)
  assert.equal(validateBackupPassphrase("12345678"), null);
  assert.equal(validateBackupPassphrase("my strong backup pass", undefined, false), null);
  assert.equal(validateBackupPassphrase("🔐🔐🔐🔐🔐🔐🔐🔐"), null);

  // Valid with confirm (export mode)
  assert.equal(validateBackupPassphrase("TezaBackup#2026", "TezaBackup#2026", true), null);
});

test("formatBackupFileSize formats byte counts cleanly", () => {
  assert.equal(formatBackupFileSize(0), "0 B");
  assert.equal(formatBackupFileSize(-10), "0 B");
  assert.equal(formatBackupFileSize(512), "512 B");
  assert.equal(formatBackupFileSize(2048), "2.0 KB");
  assert.equal(formatBackupFileSize(3 * 1024 * 1024), "3.0 MB");
  assert.equal(formatBackupFileSize(1.5 * 1024 * 1024 * 1024), "1.50 GB");
});

// ==================== A6-1: Settings Search & 3-Language i18n Parity ====================

test("SETTINGS_SEARCH_INDEX includes storage-local-backup and discovers .tezabak across vi, en, and ko", () => {
  const entry = SETTINGS_SEARCH_INDEX.find((item) => item.id === "storage-local-backup");
  assert.ok(entry, "storage-local-backup must be indexed in SETTINGS_SEARCH_INDEX");
  assert.equal(entry.tab, "storage");
  assert.equal(entry.titleKey, "storageLocalBackupHeading");

  const tVi = (k: TranslationKey) => vi[k];
  const tEn = (k: TranslationKey) => en[k];
  const tKo = (k: TranslationKey) => ko[k];

  const tezabakHits = searchSettingsEntries("tezabak", tVi);
  assert.equal(tezabakHits[0]?.entry.id, "storage-local-backup");
  assert.equal(tezabakHits[0]?.entry.tab, "storage");

  const viHits = searchSettingsEntries("sao luu cuc bo", tVi);
  assert.equal(viHits[0]?.entry.id, "storage-local-backup");

  const enHits = searchSettingsEntries("local backup", tEn);
  assert.equal(enHits[0]?.entry.id, "storage-local-backup");

  const koHits = searchSettingsEntries("로컬 백업", tKo);
  assert.equal(koHits[0]?.entry.id, "storage-local-backup");
});

test("Phase 5 i18n keys have exact vi/en/ko parity and clean placeholder interpolation", () => {
  const phase5Keys: TranslationKey[] = [
    "historyRestoreBannerTitle",
    "historyRestoreBannerDesc",
    "historyRestoreGDriveBtn",
    "historyRestoreGDriveBusyBtn",
    "historyRestoreImportLocalBtn",
    "historyRestoreDismissTitle",
    "historyRestoreGDriveStartedToast",
    "historyRestoreGDriveDoneToast",
    "historyRestoreGDriveSetupToast",
    "historyRestoreGDriveRelayBlockedToast",
    "localBackupModalTitle",
    "localBackupModalSubtitle",
    "localBackupTabExport",
    "localBackupTabImport",
    "localBackupSecurityBadge",
    "localBackupSecurityNote",
    "localBackupScopeLabel",
    "localBackupScopeAll",
    "localBackupScopeAllDesc",
    "localBackupScopeThread",
    "localBackupScopeThreadDesc",
    "localBackupPassphraseLabel",
    "localBackupImportPassphraseLabel",
    "localBackupPassphrasePlaceholder",
    "localBackupConfirmPassphraseLabel",
    "localBackupConfirmPassphrasePlaceholder",
    "localBackupShowPassphrase",
    "localBackupHidePassphrase",
    "localBackupErrPassphraseEmpty",
    "localBackupErrPassphraseTooShort",
    "localBackupErrPassphraseMismatch",
    "localBackupExportBtn",
    "localBackupExportingBtn",
    "localBackupImportBtn",
    "localBackupImportingBtn",
    "localBackupImportInfoTitle",
    "localBackupImportInfoDesc",
    "localBackupExportSuccessTitle",
    "localBackupExportSuccessDetail",
    "localBackupImportSuccessTitle",
    "localBackupImportSuccessDetail",
    "localBackupCancelledInfo",
    "localBackupImportedToast",
    "storageLocalBackupHeading",
    "storageLocalBackupTitle",
    "storageLocalBackupDesc",
    "storageLocalBackupExportBtn",
    "storageLocalBackupImportBtn",
  ];

  for (const lang of ["vi", "en", "ko"] as const) {
    const dict = dictionaries[lang];
    for (const key of phase5Keys) {
      assert.equal(typeof dict[key], "string", `${lang}.${key} must be a string`);
      assert.ok(dict[key].trim().length > 0, `${lang}.${key} must be non-empty`);
    }

    assert.ok(translateKey(lang, "localBackupScopeThreadDesc", { title: "Alice" }).includes("Alice"));
    assert.ok(translateKey(lang, "localBackupErrPassphraseTooShort", { min: 8 }).includes("8"));
    const expSummary = translateKey(lang, "localBackupExportSuccessDetail", {
      threads: 12,
      messages: 345,
      size: "1.4 MB",
    });
    assert.ok(expSummary.includes("12") && expSummary.includes("345") && expSummary.includes("1.4 MB"));

    const impSummary = translateKey(lang, "localBackupImportSuccessDetail", {
      threads: 4,
      messages: 98,
      skipped: 15,
    });
    assert.ok(impSummary.includes("4") && impSummary.includes("98") && impSummary.includes("15"));

    const impToast = translateKey(lang, "localBackupImportedToast", {
      messages: 42,
      threads: 3,
    });
    assert.ok(impToast.includes("42") && impToast.includes("3"));

    assert.equal(translateKey(lang, "localBackupSecurityBadge"), "PBKDF2-HMAC-SHA256 600k + AES-256-GCM");
  }
});
