import type { BuiltInRailFolderId, ChatFolderDto, FolderFilter, ThreadDto } from "../types.ts";
import { isThreadCurrentlyMuted } from "./notifyPrefs.ts";
import { countFolderUnread, filterThreadsByFolder } from "./threadState.ts";

export interface CustomFoldersUnreadSummary {
  perFolder: Record<string, number>;
  uniqueUnreadMessages: number;
  foldersWithUnread: number;
}

export function resolveActiveCustomCategory(
  currentFolderKey: string,
  customFolders: readonly ChatFolderDto[],
): ChatFolderDto | null {
  if (!currentFolderKey.startsWith("custom:")) return null;
  const id = currentFolderKey.slice("custom:".length);
  return customFolders.find((cf) => cf.id === id) ?? null;
}

export function resolveClearCategoryTarget(
  lastBuiltInFolderKey: string,
  hiddenBuiltInFolders: readonly BuiltInRailFolderId[],
): FolderFilter {
  if (
    lastBuiltInFolderKey === "low_priority" &&
    !hiddenBuiltInFolders.includes("low_priority")
  ) {
    return "low_priority";
  }
  if (lastBuiltInFolderKey === "all" && !hiddenBuiltInFolders.includes("all")) {
    return "all";
  }
  if (lastBuiltInFolderKey === "cloud" && !hiddenBuiltInFolders.includes("cloud")) {
    return "cloud";
  }
  return "priority";
}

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

export function filterCustomFoldersByQuery(
  customFolders: readonly ChatFolderDto[],
  rawQuery: string,
): ChatFolderDto[] {
  const q = foldVietnameseForSearch(rawQuery);
  if (!q) return [...customFolders];
  return customFolders.filter((cf) => foldVietnameseForSearch(cf.name).includes(q));
}
