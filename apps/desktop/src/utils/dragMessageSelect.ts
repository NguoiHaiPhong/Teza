import type { MessageDto, ThreadKind } from "../types.ts";
import { DEFAULT_TIME_UNDOMSG_SECS } from "./uploadLimits.ts";
import {
  matchBlockedStickerRule,
  type BlockedStickerDisplayMode,
  type BlockedStickerRule,
} from "./blockedStickers.ts";
import type { TimelineEntry } from "./albumLayout.ts";

/** Minimum pointer travel (px) before a gutter or in-select-mode drag activates. */
export const DRAG_SELECT_DEADZONE_PX = 6;

/** Minimum total pointer travel (px) before a text-bubble drag can escalate to multi-select. */
export const TEXT_ESCALATION_DEADZONE_PX = 8;

/**
 * Minimum vertical pointer travel (px) required when escalating from inside a text bubble
 * to multi-message selection so sloppy horizontal text highlighting on 1-line messages
 * never accidentally switches into selectMode.
 */
export const TEXT_ESCALATION_MIN_VERTICAL_PX = 12;

/** Distance from scroll container top/bottom edge (px) where drag auto-scroll starts. */
export const AUTO_SCROLL_EDGE_PX = 48;

/** Maximum auto-scroll step per normalized 60fps frame (px). */
export const AUTO_SCROLL_MAX_PX_PER_FRAME = 20;

export type DragStartIntent = "ignore" | "gutter" | "text-escalation" | "in-select-mode";

export type DragPaintMode = "add" | "remove";

export interface EntrySelectabilityOptions {
  blockedStickerRules?: ReadonlyArray<BlockedStickerRule>;
  blockedStickerMode?: BlockedStickerDisplayMode;
}

/**
 * Returns the selectable message IDs contained in a single timeline entry (1 for normal
 * message rows, N for photo albums), filtering out unsent/failed optimistic rows and
 * hidden blocked stickers.
 */
export function getEntrySelectableMsgIds(
  entry: TimelineEntry,
  opts?: EntrySelectabilityOptions,
): string[] {
  const rules = opts?.blockedStickerRules ?? [];
  const mode = opts?.blockedStickerMode ?? "collapse";

  if (entry.kind === "album") {
    const out: string[] = [];
    for (const m of entry.messages) {
      if (m.send_status) continue;
      out.push(m.msg_id);
    }
    return out;
  }

  const m = entry.msg;
  if (m.send_status) return [];
  if (
    mode === "hide" &&
    !m.is_outgoing &&
    !m.is_recalled &&
    rules.length > 0 &&
    matchBlockedStickerRule(m, rules)
  ) {
    return [];
  }
  return [m.msg_id];
}

/**
 * True when an entry has at least one selectable message and every selectable message
 * in that entry is currently selected.
 */
export function isEntryFullySelected(
  entryMsgIds: ReadonlyArray<string>,
  selected: ReadonlySet<string>,
): boolean {
  if (entryMsgIds.length === 0) return false;
  for (const id of entryMsgIds) {
    if (!selected.has(id)) return false;
  }
  return true;
}

/**
 * Pure range-derivation for drag multi-selection.
 *
 * Always derives the next selection from `(baseSelection, mode, anchorIndex, currentIndex)`
 * so reversing drag direction shrinks the highlighted range smoothly without leaving
 * stale messages behind and without losing previously selected items outside the active sweep.
 */
export function computeDragSelectionSet(params: {
  baseSelection: ReadonlySet<string>;
  mode: DragPaintMode;
  anchorIndex: number;
  currentIndex: number;
  entrySelectableIds: ReadonlyArray<ReadonlyArray<string>>;
}): Set<string> {
  const { baseSelection, mode, anchorIndex, currentIndex, entrySelectableIds } = params;
  const next = new Set<string>(baseSelection);
  const count = entrySelectableIds.length;
  if (count === 0) return next;

  const start = Math.max(0, Math.min(anchorIndex, currentIndex));
  const end = Math.min(count - 1, Math.max(anchorIndex, currentIndex));
  if (start > end) return next;

  for (let i = start; i <= end; i++) {
    const ids = entrySelectableIds[i];
    if (!ids || ids.length === 0) continue;
    for (const id of ids) {
      if (mode === "add") {
        next.add(id);
      } else {
        next.delete(id);
      }
    }
  }
  return next;
}

/**
 * Pure Shift+Click contiguous range toggle across the flat ordered selectable message list.
 * If `targetMsgId` is currently unselected, selects `[anchor..target]`; if already selected,
 * deselects `[anchor..target]` (falling back to single-item toggle if anchor is missing).
 */
export function computeShiftClickSelection(params: {
  currentSelection: ReadonlySet<string>;
  anchorMsgId: string | null;
  targetMsgId: string;
  orderedSelectableMsgIds: ReadonlyArray<string>;
}): Set<string> {
  const { currentSelection, anchorMsgId, targetMsgId, orderedSelectableMsgIds } = params;
  const next = new Set<string>(currentSelection);
  const targetIdx = orderedSelectableMsgIds.indexOf(targetMsgId);
  if (targetIdx < 0) return next;

  const anchorIdx = anchorMsgId ? orderedSelectableMsgIds.indexOf(anchorMsgId) : -1;
  const shouldSelect = !currentSelection.has(targetMsgId);
  if (anchorIdx < 0) {
    if (shouldSelect) next.add(targetMsgId);
    else next.delete(targetMsgId);
    return next;
  }

  const start = Math.min(anchorIdx, targetIdx);
  const end = Math.max(anchorIdx, targetIdx);
  for (let i = start; i <= end; i++) {
    const id = orderedSelectableMsgIds[i];
    if (shouldSelect) next.add(id);
    else next.delete(id);
  }
  return next;
}

/**
 * Determines whether a left-mouse drag that began inside selectable bubble text should
 * escalate into Telegram-style multi-message selection.
 */
export function shouldEscalateTextDrag(params: {
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  startEntryIndex: number | null;
  currentEntryIndex: number | null;
}): boolean {
  const { startX, startY, clientX, clientY, startEntryIndex, currentEntryIndex } = params;
  if (startEntryIndex === null || currentEntryIndex === null) return false;
  if (currentEntryIndex === startEntryIndex) return false;
  const dy = Math.abs(clientY - startY);
  if (dy < TEXT_ESCALATION_MIN_VERTICAL_PX) return false;
  const dist = Math.hypot(clientX - startX, dy);
  return dist >= TEXT_ESCALATION_DEADZONE_PX;
}

/**
 * Computes normalized vertical auto-scroll delta (px) when the pointer is within
 * `AUTO_SCROLL_EDGE_PX` of (or beyond) the scroll container's top/bottom edges.
 */
export function computeEdgeAutoScrollDelta(
  clientY: number,
  containerTop: number,
  containerBottom: number,
  dtMs: number = 16.67,
): number {
  if (containerBottom <= containerTop) return 0;
  const clampedDt = Math.max(4, Math.min(48, Number.isFinite(dtMs) ? dtMs : 16.67));
  const frameScale = clampedDt / 16.67;

  const distFromTop = clientY - containerTop;
  if (distFromTop < AUTO_SCROLL_EDGE_PX) {
    const penetration = Math.min(1.6, (AUTO_SCROLL_EDGE_PX - distFromTop) / AUTO_SCROLL_EDGE_PX);
    const speed = 3 + Math.min(1, penetration) * (AUTO_SCROLL_MAX_PX_PER_FRAME - 3);
    const boost = penetration > 1 ? 1 + (penetration - 1) * 0.6 : 1;
    return -Math.round(speed * boost * frameScale);
  }

  const distFromBottom = containerBottom - clientY;
  if (distFromBottom < AUTO_SCROLL_EDGE_PX) {
    const penetration = Math.min(
      1.6,
      (AUTO_SCROLL_EDGE_PX - distFromBottom) / AUTO_SCROLL_EDGE_PX,
    );
    const speed = 3 + Math.min(1, penetration) * (AUTO_SCROLL_MAX_PX_PER_FRAME - 3);
    const boost = penetration > 1 ? 1 + (penetration - 1) * 0.6 : 1;
    return Math.round(speed * boost * frameScale);
  }

  return 0;
}

/**
 * True when the pointer lies on the scroll container's native vertical or horizontal scrollbar
 * track so dragging the scrollbar never triggers drag multi-selection.
 */
export function isPointOnScrollbar(
  clientX: number,
  clientY: number,
  scrollerRect: { left: number; top: number },
  clientWidth: number,
  clientHeight: number,
): boolean {
  if (clientWidth > 0 && clientX >= scrollerRect.left + clientWidth) return true;
  if (clientHeight > 0 && clientY >= scrollerRect.top + clientHeight) return true;
  return false;
}

export function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

/**
 * Filters a list of selected messages down to those eligible for Zalo message recall
 * (outgoing, non-cloud, finalized, non-recalled, and within `timeUndoMsgSecs`).
 */
export function collectRecallableMessages(
  messages: ReadonlyArray<MessageDto>,
  threadKind: ThreadKind,
  timeUndoMsgSecs: number = DEFAULT_TIME_UNDOMSG_SECS,
  nowMs: number = Date.now(),
): MessageDto[] {
  if (threadKind === "cloud") return [];
  const windowMs =
    (timeUndoMsgSecs > 0 ? timeUndoMsgSecs : DEFAULT_TIME_UNDOMSG_SECS) * 1000;
  return messages.filter((msg) => {
    if (!msg.is_outgoing || msg.is_recalled || msg.send_status) return false;
    if (!msg.ts) return true;
    const msgMs = msg.ts > 1e12 ? msg.ts : msg.ts * 1000;
    return nowMs - msgMs <= windowMs;
  });
}
