import type { FolderFilter, ThreadDto } from "../types.ts";

export type RailFolderTarget =
  | { kind: "builtin"; folder: FolderFilter }
  | { kind: "custom"; folderId: string };

/**
 * Returns `true` when the given built-in or custom folder supports clicking the
 * already-active left Rail button again to toggle an unread-only filter.
 *
 * Applies to `priority`, `low_priority`, `all`, and custom folders (`custom:*`),
 * explicitly excluding `cloud` and the archived view.
 */
export function supportsRailUnreadFilter(
  folder: FolderFilter,
  activeCustomFolderId: string | null,
  showArchived: boolean,
): boolean {
  if (showArchived) return false;
  if (activeCustomFolderId) return true;
  return folder === "priority" || folder === "low_priority" || folder === "all";
}

export interface RailFolderClickInput {
  target: RailFolderTarget;
  currentFolder: FolderFilter;
  currentCustomFolderId: string | null;
  showArchived: boolean;
  /** True when a non-chat view (e.g., WebAppHub or AI Chat) is currently open over chat. */
  overlayOpen: boolean;
  currentUnreadOnly: boolean;
}

export interface RailFolderClickResult {
  nextFolder: FolderFilter;
  nextCustomFolderId: string | null;
  nextShowArchived: boolean;
  nextUnreadOnly: boolean;
  shouldScrollToTop: boolean;
}

/**
 * Pure state transition for clicking any left Rail folder tab:
 * - Clicking an inactive folder (or any folder while WebAppHub / AI Chat is open,
 *   or while viewing Archived) switches to that folder with `unreadOnly = false`.
 * - Clicking an already-active supported folder (`priority`, `low_priority`, `all`,
 *   or `custom:*`) toggles `unreadOnly` (`false -> true -> false`).
 * - Clicking `cloud` always keeps `unreadOnly = false`.
 */
export function resolveRailFolderClick(
  input: RailFolderClickInput,
): RailFolderClickResult {
  const {
    target,
    currentFolder,
    currentCustomFolderId,
    showArchived,
    overlayOpen,
    currentUnreadOnly,
  } = input;

  if (target.kind === "custom") {
    const isAlreadyActive =
      !overlayOpen && !showArchived && currentCustomFolderId === target.folderId;
    return {
      nextFolder: currentFolder,
      nextCustomFolderId: target.folderId,
      nextShowArchived: false,
      nextUnreadOnly: isAlreadyActive ? !currentUnreadOnly : false,
      shouldScrollToTop: true,
    };
  }

  const targetFolder = target.folder;
  const isAlreadyActive =
    !overlayOpen &&
    !showArchived &&
    currentCustomFolderId === null &&
    currentFolder === targetFolder;
  const canFilterUnread = supportsRailUnreadFilter(targetFolder, null, false);

  return {
    nextFolder: targetFolder,
    nextCustomFolderId: null,
    nextShowArchived: false,
    nextUnreadOnly: isAlreadyActive && canFilterUnread ? !currentUnreadOnly : false,
    shouldScrollToTop: true,
  };
}

/**
 * Filter a folder's visible thread list when `unreadOnly` is active, preserving
 * the currently selected thread (`selectedId`) in place even after it becomes read
 * so reading a conversation does not abruptly vanish it from the sidebar.
 */
export function applyFolderUnreadFilter<
  T extends Pick<ThreadDto, "id" | "unread_count">,
>(
  threads: readonly T[],
  unreadOnly: boolean,
  selectedId: string | null,
): T[] {
  if (!unreadOnly) {
    return threads as T[];
  }
  return threads.filter((t) => t.unread_count > 0 || (selectedId !== null && t.id === selectedId));
}

/**
 * Count truly unread threads in a folder (independent of `selectedId` preservation).
 */
export function countUnreadThreadsInFolder<
  T extends Pick<ThreadDto, "unread_count">,
>(threads: readonly T[]): number {
  let count = 0;
  for (const t of threads) {
    if (t.unread_count > 0) count += 1;
  }
  return count;
}

export interface ParsedAppFolderKey {
  folder: FolderFilter;
  customFolderId: string | null;
  showArchived: boolean;
}

/**
 * Parse `App.tsx`'s single `folder` string key (`"priority" | "low_priority" |
 * "all" | "cloud" | "archived" | "custom:<id>"`) into normalized state.
 */
export function parseAppFolderKey(folderKey: string): ParsedAppFolderKey {
  if (folderKey === "archived") {
    return { folder: "priority", customFolderId: null, showArchived: true };
  }
  if (folderKey.startsWith("custom:")) {
    const id = folderKey.slice("custom:".length);
    return { folder: "priority", customFolderId: id || null, showArchived: false };
  }
  if (
    folderKey === "low_priority" ||
    folderKey === "all" ||
    folderKey === "cloud" ||
    folderKey === "priority"
  ) {
    return { folder: folderKey, customFolderId: null, showArchived: false };
  }
  return { folder: "priority", customFolderId: null, showArchived: false };
}

export function supportsFolderKeyUnreadFilter(folderKey: string): boolean {
  const parsed = parseAppFolderKey(folderKey);
  return supportsRailUnreadFilter(
    parsed.folder,
    parsed.customFolderId,
    parsed.showArchived,
  );
}

export interface AppRailFolderClickInput {
  targetFolderKey: string;
  currentFolderKey: string;
  overlayOpen: boolean;
  currentUnreadOnly: boolean;
}

export interface AppRailFolderClickResult {
  nextFolderKey: string;
  nextUnreadOnly: boolean;
  shouldScrollToTop: boolean;
}

export function resolveAppRailFolderClick(
  input: AppRailFolderClickInput,
): AppRailFolderClickResult {
  const cur = parseAppFolderKey(input.currentFolderKey);
  const tgt = parseAppFolderKey(input.targetFolderKey);
  if (tgt.showArchived) {
    return {
      nextFolderKey: "archived",
      nextUnreadOnly: false,
      shouldScrollToTop: true,
    };
  }
  const target: RailFolderTarget = tgt.customFolderId
    ? { kind: "custom", folderId: tgt.customFolderId }
    : { kind: "builtin", folder: tgt.folder };
  const res = resolveRailFolderClick({
    target,
    currentFolder: cur.folder,
    currentCustomFolderId: cur.customFolderId,
    showArchived: cur.showArchived,
    overlayOpen: input.overlayOpen,
    currentUnreadOnly: input.currentUnreadOnly,
  });
  return {
    nextFolderKey: res.nextCustomFolderId
      ? `custom:${res.nextCustomFolderId}`
      : res.nextFolder,
    nextUnreadOnly: res.nextUnreadOnly,
    shouldScrollToTop: res.shouldScrollToTop,
  };
}
