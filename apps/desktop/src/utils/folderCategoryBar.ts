import type { BuiltInRailFolderId, ChatFolderDto, ThreadDto } from "../types.ts";
import { isThreadCurrentlyMuted } from "./notifyPrefs.ts";
import { countFolderUnread, filterThreadsByFolder } from "./threadState.ts";

export type PrimarySidebarTabId = "priority" | "low_priority" | "all";

export type ActiveDropdownCategory =
  | { kind: "custom"; folder: ChatFolderDto }
  | { kind: "all" }
  | { kind: "cloud" }
  | null;

export interface CustomFoldersUnreadSummary {
  /** Non-muted unread message count per custom folder ID. */
  perFolder: Record<string, number>;
  /** Sum of non-muted unread messages across unique threads belonging to >= 1 custom folder. */
  uniqueUnreadMessages: number;
  /** Number of custom folders that currently have at least 1 unread message. */
  foldersWithUnread: number;
}

/**
 * Returns the 1-click primary tabs displayed on the left side of the conversation filter bar.
 * Always includes `priority`; includes `low_priority` unless hidden in Settings (falling back to
 * `all` when `low_priority` is hidden and `all` is visible).
 */
export function resolvePrimarySidebarTabs(
  hiddenBuiltInFolders: readonly BuiltInRailFolderId[],
): PrimarySidebarTabId[] {
  const tabs: PrimarySidebarTabId[] = ["priority"];
  if (!hiddenBuiltInFolders.includes("low_priority")) {
    tabs.push("low_priority");
  } else if (!hiddenBuiltInFolders.includes("all")) {
    tabs.push("all");
  }
  return tabs;
}

/**
 * Resolves whether the current `folder` selection belongs to the `Phân loại ▾` dropdown
 * (custom category, `all` when not shown as a primary tab, or `cloud`) so the trigger pill can
 * display the active category name with a 1-click clear button.
 */
export function resolveActiveDropdownCategory(
  currentFolderKey: string,
  customFolders: readonly ChatFolderDto[],
  primaryTabs: readonly PrimarySidebarTabId[],
): ActiveDropdownCategory {
  if (currentFolderKey.startsWith("custom:")) {
    const id = currentFolderKey.slice("custom:".length);
    const matched = customFolders.find((cf) => cf.id === id);
    return matched ? { kind: "custom", folder: matched } : null;
  }
  if (currentFolderKey === "all" && !primaryTabs.includes("all")) {
    return { kind: "all" };
  }
  if (currentFolderKey === "cloud") {
    return { kind: "cloud" };
  }
  return null;
}

/**
 * Computes per-folder unread counts and a deduplicated total across all custom categories
 * so a thread assigned to multiple categories is never double-counted on the dropdown trigger badge.
 */
export function summarizeCustomFoldersUnread(
  threads: ThreadDto[],
  customFolders: ChatFolderDto[],
  nowMs = Date.now(),
): CustomFoldersUnreadSummary {
  const perFolder: Record<string, number> = {};
  const seenThreadIds = new Set<string>();
  let uniqueUnreadMessages = 0;
  let foldersWithUnread = 0;

  for (const cf of customFolders) {
    const key = `custom:${cf.id}`;
    const count = countFolderUnread(threads, key, customFolders, nowMs);
    perFolder[cf.id] = count;
    if (count > 0) {
      foldersWithUnread += 1;
      const matched = filterThreadsByFolder(threads, key, customFolders, nowMs);
      for (const t of matched) {
        if (t.unread_count > 0 && !isThreadCurrentlyMuted(t, nowMs) && !seenThreadIds.has(t.id)) {
          seenThreadIds.add(t.id);
          uniqueUnreadMessages += t.unread_count;
        }
      }
    }
  }

  return { perFolder, uniqueUnreadMessages, foldersWithUnread };
}

function foldVietnameseForSearch(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .trim();
}

/**
 * Accent- and case-insensitive filter for custom conversation categories inside the dropdown.
 */
export function filterCustomFoldersByQuery(
  customFolders: readonly ChatFolderDto[],
  rawQuery: string,
): ChatFolderDto[] {
  const q = foldVietnameseForSearch(rawQuery);
  if (!q) return [...customFolders];
  return customFolders.filter((cf) => foldVietnameseForSearch(cf.name).includes(q));
}

/**
 * Resolves which folder key clicking the top-level "Messages" button on the slim left rail should
 * target:
 * - When returning from an overlay (Contacts / Teza AI / Mini Apps), `cloud`, or `archived`,
 *   restores the user's last active chat folder (validating that a custom folder still exists).
 * - Otherwise targets `currentFolderKey` so clicking Messages while already active can toggle the
 *   unread filter via `handleRailFolderClick`.
 */
export function resolveMessagesRailTarget(
  currentFolderKey: string,
  lastChatFolderKey: string,
  customFolders: readonly ChatFolderDto[],
  overlayOpen: boolean,
): string {
  const isValidChatFolder = (key: string): boolean => {
    if (!key || key === "cloud" || key === "archived") return false;
    if (key.startsWith("custom:")) {
      const id = key.slice("custom:".length);
      return customFolders.some((cf) => cf.id === id);
    }
    return key === "priority" || key === "low_priority" || key === "all";
  };

  if (overlayOpen || currentFolderKey === "cloud" || currentFolderKey === "archived") {
    return isValidChatFolder(lastChatFolderKey) ? lastChatFolderKey : "priority";
  }
  return isValidChatFolder(currentFolderKey) ? currentFolderKey : "priority";
}
