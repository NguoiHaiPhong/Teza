import type { FolderFilter, ThreadDto } from "../types.ts";

export type RailFolderTarget =
  | { kind: "builtin"; folder: FolderFilter }
  | { kind: "custom"; folderId: string };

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

export function resolveCloudDirectOpenThreadId<
  T extends Pick<ThreadDto, "id" | "kind">,
>(threads: readonly T[]): string {
  return threads.find((t) => t.kind === "cloud")?.id || "cloud-me";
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
