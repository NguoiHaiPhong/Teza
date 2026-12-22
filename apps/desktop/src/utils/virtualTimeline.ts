import { computeAlbumMosaicLayout, type TimelineEntry } from "./albumLayout.ts";
import {
  isCallMessage,
  isContactCardMessage,
  isPollMessage,
  isReminderMessage,
} from "./richMessage.ts";

export const VIRTUALIZATION_MIN_ITEMS = 40;

export const DEFAULT_VIRTUAL_OVERSCAN_PX = 1400;

export const DEFAULT_VIRTUAL_REWINDOW_MARGIN_PX = 480;

export interface VirtualTimelineLayout {
  offsets: number[];
  heights: number[];
  totalHeight: number;
}

export interface VirtualTimelineWindow {
  virtualized: boolean;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeight: number;
}

export function getTimelineEntryKey(entry: TimelineEntry): string {
  return entry.kind === "album" ? `album:${entry.id}` : `msg:${entry.msg.msg_id}`;
}

export function estimateTimelineEntryHeight(
  entry: TimelineEntry,
  opts: { showDate: boolean; showUnread: boolean; isGroupIncoming: boolean },
): number {
  let height = 0;

  if (entry.kind === "album") {
    const layout = computeAlbumMosaicLayout(entry.messages.length);
    const rowMaxHeights = new Map<number, number>();
    for (const tile of layout.tiles) {
      const prev = rowMaxHeights.get(tile.rowStart) ?? 0;
      if (tile.heightPx > prev) {
        rowMaxHeights.set(tile.rowStart, tile.heightPx);
      }
    }
    let mosaicHeight = 0;
    for (const h of rowMaxHeights.values()) {
      mosaicHeight += h;
    }
    const gaps = Math.max(0, rowMaxHeights.size - 1) * 4;
    height = Math.max(180, mosaicHeight + gaps + 34);
  } else {
    const msg = entry.msg;
    const mt = (msg.msg_type || "").toLowerCase();
    if (msg.is_recalled) {
      height = 50;
    } else if (isContactCardMessage(msg)) {
      height = 148;
    } else if (isPollMessage(msg)) {
      height = 210;
    } else if (isReminderMessage(msg)) {
      height = 118;
    } else if (isCallMessage(msg)) {
      height = 84;
    } else if (mt.includes("sticker") || mt === "4" || mt === "13" || mt === "35" || mt === "36") {
      height = 138;
    } else if (
      mt.includes("photo") ||
      mt === "2" ||
      mt === "11" ||
      mt === "32" ||
      mt.includes("doodle") ||
      mt === "5" ||
      mt === "37" ||
      mt.includes("gif") ||
      mt === "7" ||
      mt === "49" ||
      mt.includes("video") ||
      mt === "18" ||
      mt === "44"
    ) {
      height = 248;
    } else if (mt.includes("voice") || mt === "3" || mt === "31") {
      height = 76;
    } else if (mt.includes("file") || mt === "19" || mt === "46") {
      height = /\.xml$/i.test((msg.attachment_name || "").trim()) ? 240 : 88;
    } else {
      const text = msg.text || "";
      const explicitLines = text.split(/\r?\n/);
      let wrappedLines = 0;
      for (const line of explicitLines) {
        wrappedLines += Math.max(1, Math.ceil(line.length / 46));
      }
      height = Math.min(460, 44 + Math.max(1, wrappedLines) * 21);
    }

    if (msg.quote) height += 48;
    if (msg.reactions && msg.reactions.length > 0) height += 26;
  }

  if (opts.showDate) height += 40;
  if (opts.showUnread) height += 48;
  if (opts.isGroupIncoming) height += 28;

  return Math.max(36, Math.round(height));
}

export function buildVirtualOffsets(
  keys: ReadonlyArray<string>,
  estimatedHeights: ReadonlyArray<number>,
  measuredHeights: ReadonlyMap<string, number>,
): VirtualTimelineLayout {
  const n = keys.length;
  const offsets = new Array<number>(n);
  const heights = new Array<number>(n);
  let cursor = 0;
  for (let i = 0; i < n; i++) {
    offsets[i] = cursor;
    const measured = measuredHeights.get(keys[i]);
    const h =
      measured !== undefined && Number.isFinite(measured) && measured > 0
        ? measured
        : Math.max(24, estimatedHeights[i] ?? 64);
    heights[i] = h;
    cursor += h;
  }
  return { offsets, heights, totalHeight: cursor };
}

export function findFirstVisibleIndex(
  offsets: ReadonlyArray<number>,
  heights: ReadonlyArray<number>,
  scrollTop: number,
): number {
  const n = offsets.length;
  if (n === 0) return -1;
  if (scrollTop <= 0) return 0;

  let lo = 0;
  let hi = n - 1;
  let ans = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const bottom = offsets[mid] + heights[mid];
    if (bottom > scrollTop) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

export function computeVirtualWindow(
  layout: VirtualTimelineLayout,
  scrollTop: number,
  viewportHeight: number,
  overscanPx: number = DEFAULT_VIRTUAL_OVERSCAN_PX,
  minItems: number = VIRTUALIZATION_MIN_ITEMS,
): VirtualTimelineWindow {
  const n = layout.offsets.length;
  if (n === 0) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: -1,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeight: 0,
    };
  }
  if (n < minItems || viewportHeight <= 0) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: n - 1,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeight: layout.totalHeight,
    };
  }

  const safeScrollTop = Math.max(0, scrollTop);
  const windowTop = Math.max(0, safeScrollTop - Math.max(0, overscanPx));
  const windowBottom = safeScrollTop + viewportHeight + Math.max(0, overscanPx);

  const startIndex = Math.max(0, findFirstVisibleIndex(layout.offsets, layout.heights, windowTop));
  let endIndex = findFirstVisibleIndex(layout.offsets, layout.heights, windowBottom);
  if (endIndex < startIndex) endIndex = startIndex;
  if (endIndex >= n) endIndex = n - 1;

  const topSpacerPx = layout.offsets[startIndex] ?? 0;
  const renderedBottom = (layout.offsets[endIndex] ?? 0) + (layout.heights[endIndex] ?? 0);
  const bottomSpacerPx = Math.max(0, layout.totalHeight - renderedBottom);

  return {
    virtualized: true,
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeight: layout.totalHeight,
  };
}

export function computeScrollTopForIndex(
  layout: VirtualTimelineLayout,
  index: number,
  viewportHeight: number,
  align: "start" | "center" | "end" = "center",
): number {
  const n = layout.offsets.length;
  if (n === 0 || index < 0 || index >= n) return 0;
  const itemTop = layout.offsets[index];
  const itemHeight = layout.heights[index];
  const maxScroll = Math.max(0, layout.totalHeight - Math.max(0, viewportHeight));

  let target = itemTop;
  if (align === "center") {
    target = itemTop - Math.max(0, (viewportHeight - itemHeight) / 2);
  } else if (align === "end") {
    target = itemTop + itemHeight - viewportHeight;
  }
  return Math.max(0, Math.min(maxScroll, Math.round(target)));
}

export function computeAnchorScrollDelta(prevAnchorOffset: number, nextAnchorOffset: number): number {
  if (!Number.isFinite(prevAnchorOffset) || !Number.isFinite(nextAnchorOffset)) return 0;
  return nextAnchorOffset - prevAnchorOffset;
}

export function shouldRecomputeVirtualWindow(
  prev: VirtualTimelineWindow,
  layout: VirtualTimelineLayout,
  scrollTop: number,
  viewportHeight: number,
  minMarginPx: number = DEFAULT_VIRTUAL_REWINDOW_MARGIN_PX,
  minItems: number = VIRTUALIZATION_MIN_ITEMS,
): boolean {
  const n = layout.offsets.length;
  if (n === 0) return prev.endIndex >= prev.startIndex || prev.totalHeight !== 0;
  if (n < minItems || viewportHeight <= 0) {
    return prev.virtualized || prev.startIndex !== 0 || prev.endIndex !== n - 1;
  }
  if (!prev.virtualized) return true;
  if (prev.endIndex >= n || prev.startIndex < 0 || prev.startIndex > prev.endIndex) return true;
  if (Math.abs(prev.totalHeight - layout.totalHeight) > 0.5) return true;

  const safeScrollTop = Math.max(0, scrollTop);
  const margin = Math.max(0, minMarginPx);
  const renderedTop = layout.offsets[prev.startIndex] ?? 0;
  const renderedBottom = (layout.offsets[prev.endIndex] ?? 0) + (layout.heights[prev.endIndex] ?? 0);

  const topCovered = prev.startIndex === 0 || renderedTop <= Math.max(0, safeScrollTop - margin);
  const bottomCovered =
    prev.endIndex === n - 1 || renderedBottom >= safeScrollTop + viewportHeight + margin;

  return !(topCovered && bottomCovered);
}

export function absorbHeightDeltaIntoTopSpacer(
  topSpacerPx: number,
  heightDelta: number,
): { nextTopSpacerPx: number; scrollTopFallbackDelta: number } {
  if (!Number.isFinite(topSpacerPx) || !Number.isFinite(heightDelta) || Math.abs(heightDelta) < 0.5) {
    return { nextTopSpacerPx: Math.max(0, topSpacerPx || 0), scrollTopFallbackDelta: 0 };
  }
  const safeTop = Math.max(0, topSpacerPx);
  if (heightDelta > 0) {
    const absorbed = Math.min(safeTop, heightDelta);
    return {
      nextTopSpacerPx: safeTop - absorbed,
      scrollTopFallbackDelta: heightDelta - absorbed,
    };
  }
  if (safeTop > 0) {
    return {
      nextTopSpacerPx: safeTop - heightDelta,
      scrollTopFallbackDelta: 0,
    };
  }
  return {
    nextTopSpacerPx: 0,
    scrollTopFallbackDelta: heightDelta,
  };
}

export interface StickyBottomScrollParams {
  currentlySticky: boolean;
  prevScrollTop: number;
  prevScrollHeight: number;
  nextScrollTop: number;
  nextScrollHeight: number;
  clientHeight: number;
  msSinceProgrammaticScroll: number;
  msSinceUserScrollIntent: number;
  programmaticGuardMs?: number;
  detachThresholdPx?: number;
  reattachThresholdPx?: number;
}

export interface StickyBottomScrollDecision {
  nextSticky: boolean;
  shouldSnapToBottom: boolean;
}

export function resolveStickyBottomOnScroll(
  params: StickyBottomScrollParams,
): StickyBottomScrollDecision {
  const programmaticGuardMs = params.programmaticGuardMs ?? 180;
  const detachThresholdPx = params.detachThresholdPx ?? 120;
  const reattachThresholdPx = params.reattachThresholdPx ?? 40;
  const distFromBottom = Math.max(
    0,
    params.nextScrollHeight - params.nextScrollTop - params.clientHeight,
  );

  if (params.msSinceProgrammaticScroll <= programmaticGuardMs) {
    return {
      nextSticky: params.currentlySticky,
      shouldSnapToBottom: false,
    };
  }

  if (distFromBottom < reattachThresholdPx) {
    return {
      nextSticky: true,
      shouldSnapToBottom: false,
    };
  }

  if (distFromBottom > detachThresholdPx) {
    const movedUpward = params.nextScrollTop < params.prevScrollTop - 2;
    const contentGrew = params.nextScrollHeight > params.prevScrollHeight + 2;
    const recentUserIntent = params.msSinceUserScrollIntent <= 450;

    if (params.currentlySticky && !movedUpward && (contentGrew || !recentUserIntent)) {
      return {
        nextSticky: true,
        shouldSnapToBottom: true,
      };
    }

    return {
      nextSticky: false,
      shouldSnapToBottom: false,
    };
  }

  return {
    nextSticky: params.currentlySticky,
    shouldSnapToBottom: false,
  };
}
