import assert from "node:assert/strict";
import test from "node:test";
import {
  filterCustomFoldersByQuery,
  resolveActiveDropdownCategory,
  resolveMessagesRailTarget,
  resolvePrimarySidebarTabs,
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

test("resolvePrimarySidebarTabs preserves Priority + Other by default and falls back to All when Low priority is hidden", () => {
  assert.deepEqual(resolvePrimarySidebarTabs([]), ["priority", "low_priority"]);
  assert.deepEqual(resolvePrimarySidebarTabs(["cloud"]), ["priority", "low_priority"]);
  assert.deepEqual(resolvePrimarySidebarTabs(["low_priority"]), ["priority", "all"]);
  assert.deepEqual(resolvePrimarySidebarTabs(["low_priority", "all"]), ["priority"]);
});

test("resolveActiveDropdownCategory identifies custom categories, All when in dropdown, and Cloud", () => {
  const work = makeFolder({ id: "work", name: "Công việc" });
  const folders = [work];

  assert.deepEqual(
    resolveActiveDropdownCategory("custom:work", folders, ["priority", "low_priority"]),
    { kind: "custom", folder: work },
  );
  assert.equal(
    resolveActiveDropdownCategory("custom:deleted", folders, ["priority", "low_priority"]),
    null,
  );
  assert.deepEqual(
    resolveActiveDropdownCategory("all", folders, ["priority", "low_priority"]),
    { kind: "all" },
  );
  // When `all` is promoted to a primary tab, it should not duplicate inside the dropdown active pill.
  assert.equal(resolveActiveDropdownCategory("all", folders, ["priority", "all"]), null);
  assert.deepEqual(
    resolveActiveDropdownCategory("cloud", folders, ["priority", "low_priority"]),
    { kind: "cloud" },
  );
  assert.equal(resolveActiveDropdownCategory("priority", folders, ["priority", "low_priority"]), null);
  assert.equal(
    resolveActiveDropdownCategory("low_priority", folders, ["priority", "low_priority"]),
    null,
  );
  assert.equal(resolveActiveDropdownCategory("archived", folders, ["priority", "low_priority"]), null);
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

test("resolveMessagesRailTarget restores last active chat category from overlays/cloud and falls back cleanly", () => {
  const folders = [makeFolder({ id: "work", name: "Công việc" })];

  // Returning from Contacts/AI/MiniApps restores the last active custom category
  assert.equal(resolveMessagesRailTarget("priority", "custom:work", folders, true), "custom:work");
  // Returning from Cloud restores last non-cloud category
  assert.equal(resolveMessagesRailTarget("cloud", "custom:work", folders, false), "custom:work");
  // Returning from Cloud when the old custom folder was deleted falls back to priority
  assert.equal(resolveMessagesRailTarget("cloud", "custom:deleted", folders, false), "priority");
  // Clicking Messages while already on a custom category preserves it so unread toggle works
  assert.equal(resolveMessagesRailTarget("custom:work", "priority", folders, false), "custom:work");
  // Returning from Archived restores last chat folder
  assert.equal(resolveMessagesRailTarget("archived", "low_priority", folders, false), "low_priority");
});

test("Option A category dropdown i18n keys exist and are non-empty across vi, en, and ko", () => {
  const keys: TranslationKey[] = [
    "folderLowPriorityShort",
    "railMessagesLabel",
    "categoryDropdownLabel",
    "categoryDropdownTooltip",
    "categoryClearFilterTitle",
    "categoryDropdownSearchPlaceholder",
    "categoryDropdownQuickViewsHeading",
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
