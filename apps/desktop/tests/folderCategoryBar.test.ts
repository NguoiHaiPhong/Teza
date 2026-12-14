import assert from "node:assert/strict";
import test from "node:test";
import {
  filterCustomFoldersByQuery,
  resolveActiveCustomCategory,
  resolveClearCategoryTarget,
  summarizeCustomFoldersUnread,
} from "../src/utils/folderCategoryBar.ts";
import { translateKey, type AppLang, type TranslationKey } from "../src/i18n/core.ts";
import type { ChatFolderDto, ThreadDto } from "../src/types.ts";

function makeThread(overrides: Partial<ThreadDto> & { id: string }): ThreadDto {
  return {
    title: overrides.id,
    avatar: "",
    kind: "direct",
    last_preview: "",
    last_ts: 1_700_000_000_000,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    ...overrides,
  };
}

function makeFolder(overrides: Partial<ChatFolderDto> & { id: string; name: string }): ChatFolderDto {
  return {
    icon: "folder",
    position: 0,
    include_kinds: [],
    thread_ids: [],
    excluded_thread_ids: [],
    only_unread: false,
    exclude_muted: false,
    ...overrides,
  };
}

test("resolveActiveCustomCategory only matches user-created custom categories and excludes built-in views", () => {
  const work = makeFolder({ id: "work", name: "Công việc" });
  const folders = [work];

  assert.deepEqual(resolveActiveCustomCategory("custom:work", folders), work);
  assert.equal(resolveActiveCustomCategory("custom:deleted", folders), null);
  assert.equal(resolveActiveCustomCategory("priority", folders), null);
  assert.equal(resolveActiveCustomCategory("low_priority", folders), null);
  assert.equal(resolveActiveCustomCategory("all", folders), null);
  assert.equal(resolveActiveCustomCategory("cloud", folders), null);
  assert.equal(resolveActiveCustomCategory("archived", folders), null);
});

test("resolveClearCategoryTarget restores the last visible built-in rail view and falls back to priority", () => {
  assert.equal(resolveClearCategoryTarget("priority", []), "priority");
  assert.equal(resolveClearCategoryTarget("low_priority", []), "low_priority");
  assert.equal(resolveClearCategoryTarget("all", []), "all");
  assert.equal(resolveClearCategoryTarget("cloud", []), "cloud");

  // Hidden built-in views fall back cleanly to priority
  assert.equal(resolveClearCategoryTarget("low_priority", ["low_priority"]), "priority");
  assert.equal(resolveClearCategoryTarget("all", ["all"]), "priority");
  assert.equal(resolveClearCategoryTarget("cloud", ["cloud"]), "priority");
  assert.equal(resolveClearCategoryTarget("custom:work", []), "priority");
});

test("summarizeCustomFoldersUnread deduplicates shared unread threads and excludes muted threads", () => {
  const now = 1_790_000_000_000;
  const threads: ThreadDto[] = [
    makeThread({ id: "t-shared", unread_count: 3 }),
    makeThread({ id: "t-only-b", unread_count: 2 }),
    makeThread({ id: "t-muted", unread_count: 5, is_muted: true }),
    makeThread({
      id: "t-expired-mute",
      unread_count: 4,
      is_muted: true,
      muted_until_ts: now - 60_000,
    }),
  ];
  const folders: ChatFolderDto[] = [
    makeFolder({ id: "f-a", name: "Dự án A", thread_ids: ["t-shared", "t-muted"] }),
    makeFolder({
      id: "f-b",
      name: "Dự án B",
      thread_ids: ["t-shared", "t-only-b", "t-expired-mute"],
    }),
  ];

  const summary = summarizeCustomFoldersUnread(threads, folders, now);
  assert.equal(summary.perFolder["f-a"], 3);
  assert.equal(summary.perFolder["f-b"], 9); // 3 + 2 + 4 (expired mute counts!)
  // Unique total: t-shared (3) + t-only-b (2) + t-expired-mute (4) = 9 (t-shared counted ONCE!)
  assert.equal(summary.uniqueUnreadMessages, 9);
  assert.equal(summary.foldersWithUnread, 2);
});

test("filterCustomFoldersByQuery supports Vietnamese accent-insensitive matching", () => {
  const folders = [
    makeFolder({ id: "1", name: "Công việc" }),
    makeFolder({ id: "2", name: "Dự án Đặc biệt" }),
    makeFolder({ id: "3", name: "Gia đình" }),
  ];

  assert.deepEqual(
    filterCustomFoldersByQuery(folders, "").map((f) => f.id),
    ["1", "2", "3"],
  );
  assert.deepEqual(
    filterCustomFoldersByQuery(folders, "cong viec").map((f) => f.id),
    ["1"],
  );
  assert.deepEqual(
    filterCustomFoldersByQuery(folders, "dac biet").map((f) => f.id),
    ["2"],
  );
  assert.deepEqual(
    filterCustomFoldersByQuery(folders, "gia dinh").map((f) => f.id),
    ["3"],
  );
  assert.deepEqual(filterCustomFoldersByQuery(folders, "khong ton tai"), []);
});

test("custom category dropdown i18n keys exist and are non-empty across vi, en, and ko", () => {
  const keys: TranslationKey[] = [
    "categoryDropdownLabel",
    "categoryDropdownTooltip",
    "categoryClearFilterTitle",
    "categoryDropdownSearchPlaceholder",
    "categoryDropdownUnreadOnly",
    "categoryDropdownCustomHeading",
    "categoryDropdownEmpty",
    "categoryDropdownNoSearchMatch",
    "categoryDropdownManageBtn",
  ];
  const langs: AppLang[] = ["vi", "en", "ko"];
  for (const lang of langs) {
    for (const key of keys) {
      const value = translateKey(lang, key);
      assert.ok(value && value.trim().length > 0, `missing i18n key ${lang}.${key}`);
    }
  }
});
