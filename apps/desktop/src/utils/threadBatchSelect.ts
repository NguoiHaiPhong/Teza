import type { ThreadDto } from "../types";

/**
 * Determines whether a thread row can be checked in sidebar batch-archive mode.
 * - In the Archived view, any unlocked thread can be unarchived (including Cloud if previously archived).
 * - Outside the Archived view, Cloud ("Cloud của tôi") and locked hidden rows cannot be batch-archived.
 */
export function isThreadBatchSelectable(
  thread: Pick<ThreadDto, "kind" | "is_archived" | "is_hidden">,
  isLockedHiddenRow: boolean,
  inArchivedView: boolean,
): boolean {
  if (isLockedHiddenRow) return false;
  if (inArchivedView) return Boolean(thread.is_archived);
  if (thread.is_hidden) return false;
  return thread.kind !== "cloud";
}

/**
 * Toggles a thread in batch-selection mode, supporting Shift+Click contiguous range selection
 * across the currently visible selectable thread IDs.
 */
export function toggleThreadSelectionWithRange(
  currentIds: ReadonlySet<string>,
  visibleSelectableIds: readonly string[],
  targetId: string,
  anchorId: string | null,
  shiftKey: boolean,
): { nextIds: Set<string>; nextAnchor: string } {
  const next = new Set(currentIds);
  if (shiftKey && anchorId) {
    const startIdx = visibleSelectableIds.indexOf(anchorId);
    const endIdx = visibleSelectableIds.indexOf(targetId);
    if (startIdx >= 0 && endIdx >= 0) {
      const lo = Math.min(startIdx, endIdx);
      const hi = Math.max(startIdx, endIdx);
      const shouldSelect = !currentIds.has(targetId);
      for (let i = lo; i <= hi; i++) {
        const id = visibleSelectableIds[i];
        if (shouldSelect) {
          next.add(id);
        } else {
          next.delete(id);
        }
      }
      return { nextIds: next, nextAnchor: targetId };
    }
  }
  if (next.has(targetId)) {
    next.delete(targetId);
  } else {
    next.add(targetId);
  }
  return { nextIds: next, nextAnchor: targetId };
}

/**
 * Applies archive/unarchive state cleanly under 2A mutual exclusivity:
 * - Archiving clears `is_low_priority` so a thread is never in both Archived and Low Priority.
 * - Unarchiving also clears `is_low_priority` so the thread always returns directly to Priority.
 */
export function applyBatchArchiveToThreads(
  threads: readonly ThreadDto[],
  affectedIds: ReadonlySet<string>,
  archived: boolean,
): ThreadDto[] {
  if (affectedIds.size === 0) return [...threads];
  return threads.map((t) =>
    affectedIds.has(t.id) ? { ...t, is_archived: archived, is_low_priority: false } : t,
  );
}

/**
 * Applies low-priority state under 2A mutual exclusivity:
 * moving a thread to Low Priority always clears `is_archived`.
 */
export function applyLowPriorityToThreads(
  threads: readonly ThreadDto[],
  threadId: string,
  lowPriority: boolean,
): ThreadDto[] {
  return threads.map((t) =>
    t.id === threadId
      ? {
          ...t,
          is_low_priority: lowPriority,
          ...(lowPriority ? { is_archived: false } : {}),
        }
      : t,
  );
}
