import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { MessageDto } from "../types";
import type { TimelineEntry } from "../utils/albumLayout";
import {
  absorbHeightDeltaIntoTopSpacer,
  buildVirtualOffsets,
  computeAnchorScrollDelta,
  computeScrollTopForIndex,
  computeVirtualWindow,
  DEFAULT_VIRTUAL_OVERSCAN_PX,
  DEFAULT_VIRTUAL_REWINDOW_MARGIN_PX,
  findFirstVisibleIndex,
  shouldRecomputeVirtualWindow,
  type VirtualTimelineLayout,
  type VirtualTimelineWindow,
} from "../utils/virtualTimeline";

export interface TimelineEntryMeta {
  entry: TimelineEntry;
  key: string;
  firstMsg: MessageDto;
  lastMsg: MessageDto;
  firstIdx: number;
  lastIdx: number;
  showDate: boolean;
  showUnread: boolean;
  groupedWithPrev: boolean;
  groupedWithNext: boolean;
  dayKeyStr: string;
  firstMsgTs: number;
}

export interface VirtualizedTimelineHandle {
  handleScroll(relScrollTop: number, viewportHeight: number): void;
  handleViewportResize(viewportHeight: number): void;
  scrollToMsgId(
    msgId: string,
    viewportHeight: number,
    align?: "start" | "center" | "end",
  ): number | null;
  snapToBottom(viewportHeight: number): number;
  getFirstVisibleMeta(relScrollTop: number): { dayKeyStr: string; firstMsgTs: number } | null;
  getEntryOffsetByMsgId(msgId: string): number | null;
  getEntryIndexAtClientY(clientY: number, opts?: { strictRowBounds?: boolean }): number | null;
  getTotalHeight(): number;
  preparePrependAnchor(msgId: string, prevEntryOffset: number): void;
  commitScrollAnchor(relScrollTop: number, viewportHeight: number): void;
}

interface Props {
  threadId: string | null;
  timelineMeta: ReadonlyArray<TimelineEntryMeta>;
  timelineKeys: ReadonlyArray<string>;
  timelineEstimates: ReadonlyArray<number>;
  msgIdToEntryIndex: ReadonlyMap<string, number>;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  messagesContentRef: RefObject<HTMLDivElement | null>;
  bottomRef: RefObject<HTMLDivElement | null>;
  stickToBottomRef: RefObject<boolean>;
  lastProgrammaticScrollAtRef: RefObject<number>;
  renderEntry: (meta: TimelineEntryMeta, index: number) => ReactNode;
}

export const VirtualizedTimelineRows = memo(
  forwardRef<VirtualizedTimelineHandle, Props>(function VirtualizedTimelineRows(
    {
      threadId,
      timelineMeta,
      timelineKeys,
      timelineEstimates,
      msgIdToEntryIndex,
      scrollContainerRef,
      messagesContentRef,
      bottomRef,
      stickToBottomRef,
      lastProgrammaticScrollAtRef,
      renderEntry,
    },
    ref,
  ) {
    const heightsCacheRef = useRef<Map<string, number>>(new Map());
    const observedNodesRef = useRef<Map<string, HTMLElement>>(new Map());
    const observerRef = useRef<ResizeObserver | null>(null);
    const topSpacerRef = useRef<HTMLDivElement | null>(null);
    const topSpacerBiasRef = useRef(0);
    const idleReconcileTimerRef = useRef<number | null>(null);
    const pendingLayoutRevRef = useRef(false);
    const pendingPrependRef = useRef<{ msgId: string; prevEntryOffset: number } | null>(null);
    const suppressAboveDeltaRef = useRef(false);

    const lastScrollTopRef = useRef(0);
    const lastViewportHeightRef = useRef(720);

    const [windowAnchor, setWindowAnchor] = useState<{
      threadId: string | null;
      scrollTop: number;
      viewportHeight: number;
      layoutRev: number;
    }>({
      threadId,
      scrollTop: 0,
      viewportHeight: 720,
      layoutRev: 0,
    });

    const prevThreadIdRef = useRef<string | null>(threadId);
    if (prevThreadIdRef.current !== threadId) {
      prevThreadIdRef.current = threadId;
      if (idleReconcileTimerRef.current !== null) {
        window.clearTimeout(idleReconcileTimerRef.current);
        idleReconcileTimerRef.current = null;
      }
      heightsCacheRef.current.clear();
      observedNodesRef.current.clear();
      topSpacerBiasRef.current = 0;
      pendingLayoutRevRef.current = false;
      pendingPrependRef.current = null;
      suppressAboveDeltaRef.current = false;
      lastScrollTopRef.current = 0;
    }

    const layout: VirtualTimelineLayout = useMemo(
      () => buildVirtualOffsets(timelineKeys, timelineEstimates, heightsCacheRef.current),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [timelineKeys, timelineEstimates, windowAnchor.layoutRev],
    );

    const layoutRef = useRef(layout);
    layoutRef.current = layout;

    const timelineMetaRef = useRef(timelineMeta);
    timelineMetaRef.current = timelineMeta;

    const msgIdToEntryIndexRef = useRef(msgIdToEntryIndex);
    msgIdToEntryIndexRef.current = msgIdToEntryIndex;

    const anchorScrollTop = windowAnchor.threadId === threadId ? windowAnchor.scrollTop : 0;
    const atTail = stickToBottomRef.current && !pendingPrependRef.current;
    let effectiveWindowScrollTop = atTail
      ? Math.max(0, layout.totalHeight - windowAnchor.viewportHeight)
      : anchorScrollTop;
    const pendingPrepend = pendingPrependRef.current;
    if (pendingPrepend) {
      const nextIdx = msgIdToEntryIndex.get(pendingPrepend.msgId);
      if (nextIdx !== undefined) {
        const nextOffset = layout.offsets[nextIdx] ?? 0;
        const prependDelta = computeAnchorScrollDelta(pendingPrepend.prevEntryOffset, nextOffset);
        if (Math.abs(prependDelta) >= 1) {
          topSpacerBiasRef.current = 0;
          effectiveWindowScrollTop = Math.max(0, anchorScrollTop + prependDelta);
          suppressAboveDeltaRef.current = true;
        }
      }
    }

    const win: VirtualTimelineWindow = useMemo(
      () =>
        computeVirtualWindow(
          layout,
          effectiveWindowScrollTop,
          windowAnchor.viewportHeight,
          DEFAULT_VIRTUAL_OVERSCAN_PX,
        ),
      [layout, effectiveWindowScrollTop, windowAnchor.viewportHeight],
    );

    const winRef = useRef(win);
    winRef.current = win;

    const scheduleIdleReconcile = useCallback((needsLayoutRev: boolean) => {
      if (needsLayoutRev) {
        pendingLayoutRevRef.current = true;
      }
      if (idleReconcileTimerRef.current !== null) {
        window.clearTimeout(idleReconcileTimerRef.current);
      }
      idleReconcileTimerRef.current = window.setTimeout(() => {
        idleReconcileTimerRef.current = null;
        const shouldBumpRev = pendingLayoutRevRef.current;
        pendingLayoutRevRef.current = false;
        const bias = topSpacerBiasRef.current;
        const scroller = scrollContainerRef.current;
        const curWin = winRef.current;
        if (Math.abs(bias) >= 1 && scroller && !stickToBottomRef.current) {
          topSpacerBiasRef.current = 0;
          if (topSpacerRef.current) {
            topSpacerRef.current.style.height = `${Math.max(0, Math.round(curWin.topSpacerPx))}px`;
          }
          lastProgrammaticScrollAtRef.current = performance.now();
          scroller.scrollTop = Math.max(0, scroller.scrollTop - bias);
          const contentTop = messagesContentRef.current?.offsetTop ?? 0;
          lastScrollTopRef.current = Math.max(0, scroller.scrollTop - contentTop);
        }
        if (shouldBumpRev) {
          const nextVh = Math.max(120, scroller?.clientHeight || lastViewportHeightRef.current);
          const contentTop = messagesContentRef.current?.offsetTop ?? 0;
          const nextTop = stickToBottomRef.current
            ? Math.max(0, layoutRef.current.totalHeight - nextVh)
            : scroller
              ? Math.max(0, scroller.scrollTop - contentTop)
              : lastScrollTopRef.current;
          lastScrollTopRef.current = nextTop;
          lastViewportHeightRef.current = nextVh;
          setWindowAnchor((prev) => ({
            threadId: prevThreadIdRef.current,
            scrollTop: nextTop,
            viewportHeight: nextVh,
            layoutRev: prev.layoutRev + 1,
          }));
        }
      }, 240);
    }, [scrollContainerRef, messagesContentRef, stickToBottomRef, lastProgrammaticScrollAtRef]);

    const applyAboveViewportDelta = useCallback(
      (aboveDelta: number, needsLayoutRev: boolean) => {
        if (Math.abs(aboveDelta) < 1 || stickToBottomRef.current) return;
        const scroller = scrollContainerRef.current;
        const curWin = winRef.current;
        const curSpacer = Math.max(0, curWin.topSpacerPx + topSpacerBiasRef.current);
        const { nextTopSpacerPx, scrollTopFallbackDelta } = absorbHeightDeltaIntoTopSpacer(
          curSpacer,
          aboveDelta,
        );
        topSpacerBiasRef.current = nextTopSpacerPx - curWin.topSpacerPx;
        if (topSpacerRef.current) {
          topSpacerRef.current.style.height = `${Math.max(0, Math.round(nextTopSpacerPx))}px`;
        }
        if (scroller && Math.abs(scrollTopFallbackDelta) >= 1) {
          lastProgrammaticScrollAtRef.current = performance.now();
          scroller.scrollTop = Math.max(0, scroller.scrollTop + scrollTopFallbackDelta);
        }
        scheduleIdleReconcile(needsLayoutRev);
      },
      [scrollContainerRef, stickToBottomRef, lastProgrammaticScrollAtRef, scheduleIdleReconcile],
    );

    useLayoutEffect(() => {
      const skipCompensation = suppressAboveDeltaRef.current;
      suppressAboveDeltaRef.current = false;
      const scroller = scrollContainerRef.current;
      const contentTop = messagesContentRef.current?.offsetTop ?? 0;
      const relTop = scroller ? Math.max(0, scroller.scrollTop - contentTop) : lastScrollTopRef.current;
      const curLayout = layoutRef.current;
      const curWin = winRef.current;
      const curBias = topSpacerBiasRef.current;
      let aboveDelta = 0;
      let anyMeasuredDiff = false;

      for (const [vkey, el] of observedNodesRef.current.entries()) {
        const measured = Math.round(el.offsetHeight);
        if (measured <= 0) continue;
        const vidx = Number(el.dataset.vidx ?? "-1");
        const prevH =
          heightsCacheRef.current.get(vkey) ??
          (vidx >= 0 ? curLayout.heights[vidx] : undefined) ??
          measured;
        const diff = measured - prevH;
        if (Math.abs(diff) > 0.5) {
          heightsCacheRef.current.set(vkey, measured);
          anyMeasuredDiff = true;
          if (
            !skipCompensation &&
            curWin.virtualized &&
            !stickToBottomRef.current &&
            vidx >= 0 &&
            (curLayout.offsets[vidx] ?? 0) + curBias + prevH <= relTop + 2
          ) {
            aboveDelta += diff;
          }
        }
      }

      if (
        stickToBottomRef.current &&
        scroller &&
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 2
      ) {
        lastProgrammaticScrollAtRef.current = performance.now();
        scroller.scrollTop = scroller.scrollHeight;
      }

      if (!skipCompensation && Math.abs(aboveDelta) >= 1) {
        applyAboveViewportDelta(aboveDelta, anyMeasuredDiff);
      } else if (anyMeasuredDiff) {
        scheduleIdleReconcile(true);
      }
    }, [
      win.startIndex,
      win.endIndex,
      win.topSpacerPx,
      win.totalHeight,
      windowAnchor.layoutRev,
      scrollContainerRef,
      messagesContentRef,
      stickToBottomRef,
      lastProgrammaticScrollAtRef,
      applyAboveViewportDelta,
      scheduleIdleReconcile,
    ]);

    useEffect(() => {
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver((entries) => {
        const scroller = scrollContainerRef.current;
        const contentTop = messagesContentRef.current?.offsetTop ?? 0;
        const relTop = scroller ? Math.max(0, scroller.scrollTop - contentTop) : lastScrollTopRef.current;
        const curLayout = layoutRef.current;
        const curWin = winRef.current;
        const curBias = topSpacerBiasRef.current;
        let changed = false;
        let aboveDelta = 0;

        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const vkey = el.dataset.vkey;
          if (!vkey) continue;
          const measured = Math.round(el.offsetHeight);
          if (measured <= 0) continue;
          const vidx = Number(el.dataset.vidx ?? "-1");
          const prevH =
            heightsCacheRef.current.get(vkey) ??
            (vidx >= 0 ? curLayout.heights[vidx] : undefined) ??
            measured;
          const diff = measured - prevH;
          if (Math.abs(diff) >= 1) {
            heightsCacheRef.current.set(vkey, measured);
            changed = true;
            if (
              !pendingPrependRef.current &&
              curWin.virtualized &&
              !stickToBottomRef.current &&
              vidx >= 0 &&
              (curLayout.offsets[vidx] ?? 0) + curBias + prevH <= relTop + 2
            ) {
              aboveDelta += diff;
            }
          }
        }

        if (Math.abs(aboveDelta) >= 1) {
          applyAboveViewportDelta(aboveDelta, changed);
        } else if (changed) {
          if (stickToBottomRef.current && scroller) {
            lastProgrammaticScrollAtRef.current = performance.now();
            scroller.scrollTop = scroller.scrollHeight;
          }
          scheduleIdleReconcile(true);
        }
      });

      observerRef.current = ro;
      for (const node of observedNodesRef.current.values()) {
        ro.observe(node);
      }
      return () => {
        ro.disconnect();
        observerRef.current = null;
        if (idleReconcileTimerRef.current !== null) {
          window.clearTimeout(idleReconcileTimerRef.current);
          idleReconcileTimerRef.current = null;
        }
      };
    }, [
      scrollContainerRef,
      messagesContentRef,
      stickToBottomRef,
      lastProgrammaticScrollAtRef,
      applyAboveViewportDelta,
      scheduleIdleReconcile,
    ]);

    const measureRowRef = useCallback((node: HTMLDivElement | null) => {
      if (!node) return;
      const vkey = node.dataset.vkey;
      if (!vkey) return;
      observedNodesRef.current.set(vkey, node);
      observerRef.current?.observe(node);
      return () => {
        observerRef.current?.unobserve(node);
        if (observedNodesRef.current.get(vkey) === node) {
          observedNodesRef.current.delete(vkey);
        }
      };
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        handleScroll(relScrollTop: number, viewportHeight: number) {
          const safeTop = Math.max(0, relScrollTop);
          const safeVh = Math.max(120, viewportHeight);
          lastScrollTopRef.current = safeTop;
          lastViewportHeightRef.current = safeVh;

          if (Math.abs(topSpacerBiasRef.current) >= 1) {
            scheduleIdleReconcile(false);
          }

          if (
            shouldRecomputeVirtualWindow(
              winRef.current,
              layoutRef.current,
              safeTop,
              safeVh,
              DEFAULT_VIRTUAL_REWINDOW_MARGIN_PX,
            )
          ) {
            setWindowAnchor((prev) => ({
              threadId: prevThreadIdRef.current,
              scrollTop: safeTop,
              viewportHeight: safeVh,
              layoutRev: prev.layoutRev + 1,
            }));
          }
        },
        handleViewportResize(viewportHeight: number) {
          const safeVh = Math.max(120, viewportHeight);
          if (Math.abs(safeVh - lastViewportHeightRef.current) < 2) return;
          lastViewportHeightRef.current = safeVh;
          if (
            shouldRecomputeVirtualWindow(
              winRef.current,
              layoutRef.current,
              lastScrollTopRef.current,
              safeVh,
              DEFAULT_VIRTUAL_REWINDOW_MARGIN_PX,
            )
          ) {
            setWindowAnchor((prev) => ({
              threadId: prevThreadIdRef.current,
              scrollTop: lastScrollTopRef.current,
              viewportHeight: safeVh,
              layoutRev: prev.layoutRev,
            }));
          }
        },
        scrollToMsgId(
          msgId: string,
          viewportHeight: number,
          align: "start" | "center" | "end" = "center",
        ) {
          const idx = msgIdToEntryIndexRef.current.get(msgId);
          if (idx === undefined) return null;
          if (idleReconcileTimerRef.current !== null) {
            window.clearTimeout(idleReconcileTimerRef.current);
            idleReconcileTimerRef.current = null;
          }
          pendingPrependRef.current = null;
          suppressAboveDeltaRef.current = false;
          topSpacerBiasRef.current = 0;
          const safeVh = Math.max(120, viewportHeight || lastViewportHeightRef.current);
          const targetTop = computeScrollTopForIndex(layoutRef.current, idx, safeVh, align);
          lastScrollTopRef.current = targetTop;
          lastViewportHeightRef.current = safeVh;
          setWindowAnchor((prev) => ({
            threadId: prevThreadIdRef.current,
            scrollTop: targetTop,
            viewportHeight: safeVh,
            layoutRev: prev.layoutRev,
          }));
          return targetTop;
        },
        snapToBottom(viewportHeight: number) {
          if (idleReconcileTimerRef.current !== null) {
            window.clearTimeout(idleReconcileTimerRef.current);
            idleReconcileTimerRef.current = null;
          }
          pendingPrependRef.current = null;
          suppressAboveDeltaRef.current = false;
          topSpacerBiasRef.current = 0;
          const safeVh = Math.max(120, viewportHeight || lastViewportHeightRef.current);
          const totalH = layoutRef.current.totalHeight;
          const bottomTop = Math.max(0, totalH - safeVh);
          lastScrollTopRef.current = bottomTop;
          lastViewportHeightRef.current = safeVh;
          setWindowAnchor((prev) =>
            prev.threadId === prevThreadIdRef.current &&
            Math.abs(prev.scrollTop - bottomTop) < 1 &&
            Math.abs(prev.viewportHeight - safeVh) < 1
              ? prev
              : {
                  threadId: prevThreadIdRef.current,
                  scrollTop: bottomTop,
                  viewportHeight: safeVh,
                  layoutRev: prev.layoutRev,
                },
          );
          return totalH;
        },
        getFirstVisibleMeta(relScrollTop: number) {
          const meta = timelineMetaRef.current;
          const curLayout = layoutRef.current;
          if (meta.length === 0 || curLayout.offsets.length !== meta.length) return null;
          const idx = findFirstVisibleIndex(
            curLayout.offsets,
            curLayout.heights,
            Math.max(0, relScrollTop - topSpacerBiasRef.current),
          );
          const picked = idx >= 0 ? meta[idx] : meta[0];
          return picked ? { dayKeyStr: picked.dayKeyStr, firstMsgTs: picked.firstMsgTs } : null;
        },
        getEntryOffsetByMsgId(msgId: string) {
          const idx = msgIdToEntryIndexRef.current.get(msgId);
          if (idx === undefined) return null;
          return layoutRef.current.offsets[idx] ?? null;
        },
        getEntryIndexAtClientY(clientY: number, opts?: { strictRowBounds?: boolean }) {
          const meta = timelineMetaRef.current;
          const total = meta.length;
          if (total === 0) return null;
          const strict = Boolean(opts?.strictRowBounds);
          const curWin = winRef.current;
          let firstMountedIdx: number | null = null;
          let firstMountedTop = Infinity;
          let lastMountedIdx: number | null = null;
          let lastMountedBottom = -Infinity;
          let nearestIdx: number | null = null;
          let nearestDist = Infinity;

          if (curWin.endIndex >= curWin.startIndex) {
            const start = Math.max(0, curWin.startIndex);
            const end = Math.min(total - 1, curWin.endIndex);
            for (let i = start; i <= end; i++) {
              const vkey = meta[i]?.key;
              if (!vkey) continue;
              const node = observedNodesRef.current.get(vkey);
              if (!node) continue;
              const rect = node.getBoundingClientRect();
              if (rect.height <= 0) continue;
              if (firstMountedIdx === null) {
                firstMountedIdx = i;
                firstMountedTop = rect.top;
              }
              lastMountedIdx = i;
              lastMountedBottom = rect.bottom;
              if (clientY >= rect.top && clientY <= rect.bottom) {
                return i;
              }
              if (!strict) {
                const dist =
                  clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
                if (dist < nearestDist) {
                  nearestDist = dist;
                  nearestIdx = i;
                }
              }
            }
          }

          if (
            firstMountedIdx !== null &&
            lastMountedIdx !== null &&
            clientY >= firstMountedTop &&
            clientY <= lastMountedBottom
          ) {
            return strict ? null : nearestIdx;
          }

          const scroller = scrollContainerRef.current;
          const curLayout = layoutRef.current;
          if (scroller && curLayout.offsets.length === total) {
            const scrollerRect = scroller.getBoundingClientRect();
            const contentTop = messagesContentRef.current?.offsetTop ?? 0;
            const contentY =
              scroller.scrollTop -
              contentTop +
              (clientY - scrollerRect.top) -
              topSpacerBiasRef.current;
            if (contentY <= 0) {
              return strict ? null : 0;
            }
            if (contentY >= curLayout.totalHeight) {
              return strict ? null : total - 1;
            }
            const idx = findFirstVisibleIndex(curLayout.offsets, curLayout.heights, contentY);
            if (idx >= 0 && idx < total) return idx;
          }

          if (strict) return null;
          if (firstMountedIdx !== null && clientY < firstMountedTop) return firstMountedIdx;
          if (lastMountedIdx !== null && clientY > lastMountedBottom) return lastMountedIdx;
          return nearestIdx;
        },
        getTotalHeight() {
          return layoutRef.current.totalHeight;
        },
        preparePrependAnchor(msgId: string, prevEntryOffset: number) {
          pendingPrependRef.current = { msgId, prevEntryOffset };
        },
        commitScrollAnchor(relScrollTop: number, viewportHeight: number) {
          pendingPrependRef.current = null;
          suppressAboveDeltaRef.current = false;
          const safeTop = Math.max(0, relScrollTop);
          const safeVh = Math.max(120, viewportHeight || lastViewportHeightRef.current);
          lastScrollTopRef.current = safeTop;
          lastViewportHeightRef.current = safeVh;
          setWindowAnchor((prev) =>
            prev.threadId === prevThreadIdRef.current &&
            Math.abs(prev.scrollTop - safeTop) < 1 &&
            Math.abs(prev.viewportHeight - safeVh) < 1
              ? prev
              : {
                  threadId: prevThreadIdRef.current,
                  scrollTop: safeTop,
                  viewportHeight: safeVh,
                  layoutRev: prev.layoutRev,
                },
          );
        },
      }),
      [scheduleIdleReconcile],
    );

    const renderedSlice =
      win.endIndex >= win.startIndex ? timelineMeta.slice(win.startIndex, win.endIndex + 1) : [];
    const effectiveTopSpacerPx = Math.max(0, Math.round(win.topSpacerPx + topSpacerBiasRef.current));

    return (
      <div
        ref={messagesContentRef}
        data-virtualized={String(win.virtualized)}
        data-virtual-rendered={String(renderedSlice.length)}
        data-virtual-total={String(timelineMeta.length)}
      >
        {win.virtualized && (
          <div
            ref={topSpacerRef}
            data-testid="virtual-spacer-top"
            aria-hidden="true"
            style={{ height: effectiveTopSpacerPx }}
          />
        )}
        {renderedSlice.map((meta, localOffset) => {
          const idx = win.startIndex + localOffset;
          return (
            <div key={meta.key} ref={measureRowRef} data-vkey={meta.key} data-vidx={idx}>
              {renderEntry(meta, idx)}
            </div>
          );
        })}
        {win.virtualized && win.bottomSpacerPx > 0 && (
          <div
            data-testid="virtual-spacer-bottom"
            aria-hidden="true"
            style={{ height: Math.max(0, Math.round(win.bottomSpacerPx)) }}
          />
        )}
        <div ref={bottomRef} />
      </div>
    );
  }),
);
