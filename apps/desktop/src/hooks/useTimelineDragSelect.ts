import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from "react";
import type { VirtualizedTimelineHandle } from "../components/VirtualizedTimelineRows";
import {
  computeDragSelectionSet,
  computeEdgeAutoScrollDelta,
  DRAG_SELECT_DEADZONE_PX,
  isEntryFullySelected,
  isPointOnScrollbar,
  setsEqual,
  shouldEscalateTextDrag,
  type DragPaintMode,
  type DragStartIntent,
} from "../utils/dragMessageSelect";

interface DragSession {
  intent: Exclude<DragStartIntent, "ignore">;
  startX: number;
  startY: number;
  lastClientX: number;
  lastClientY: number;
  active: boolean;
  wasInSelectMode: boolean;
  mode: DragPaintMode;
  anchorMsgId: string | null;
  startEntryIndex: number | null;
  baseSelection: Set<string>;
  lastAppliedSelection: Set<string>;
  lastCurrentMsgId: string | null;
}

export interface UseTimelineDragSelectOptions {
  enabled: boolean;
  selectMode: boolean;
  selectedMsgIds: ReadonlySet<string>;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  messagesContentRef: RefObject<HTMLDivElement | null>;
  virtualTimelineRef: RefObject<VirtualizedTimelineHandle | null>;
  stickToBottomRef: MutableRefObject<boolean>;
  entrySelectableIds: ReadonlyArray<ReadonlyArray<string>>;
  msgIdToEntryIndex: ReadonlyMap<string, number>;
  onSetSelectMode: (active: boolean) => void;
  onSetSelectedMsgIds: (next: Set<string>) => void;
  onUpdateLastAnchor: (msgId: string | null) => void;
}

const INTERACTIVE_SELECTOR =
  'a, button, input, textarea, select, audio, video, [contenteditable="true"], [data-no-drag-select="true"], [data-no-dblclick-reply="true"]';

const SELECT_MODE_IGNORED_SELECTOR =
  '[data-date-anchor] button, #unread-divider button, [data-no-drag-select="true"], [data-no-dblclick-reply="true"]';

export function useTimelineDragSelect({
  enabled,
  selectMode,
  selectedMsgIds,
  scrollContainerRef,
  messagesContentRef,
  virtualTimelineRef,
  stickToBottomRef,
  entrySelectableIds,
  msgIdToEntryIndex,
  onSetSelectMode,
  onSetSelectedMsgIds,
  onUpdateLastAnchor,
}: UseTimelineDragSelectOptions) {
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const selectModeRef = useRef(selectMode);
  selectModeRef.current = selectMode;

  const selectedMsgIdsRef = useRef(selectedMsgIds);
  selectedMsgIdsRef.current = selectedMsgIds;

  const entrySelectableIdsRef = useRef(entrySelectableIds);
  entrySelectableIdsRef.current = entrySelectableIds;

  const msgIdToEntryIndexRef = useRef(msgIdToEntryIndex);
  msgIdToEntryIndexRef.current = msgIdToEntryIndex;

  const onSetSelectModeRef = useRef(onSetSelectMode);
  onSetSelectModeRef.current = onSetSelectMode;

  const onSetSelectedMsgIdsRef = useRef(onSetSelectedMsgIds);
  onSetSelectedMsgIdsRef.current = onSetSelectedMsgIds;

  const onUpdateLastAnchorRef = useRef(onUpdateLastAnchor);
  onUpdateLastAnchorRef.current = onUpdateLastAnchor;

  const sessionRef = useRef<DragSession | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const lastScrollTickTsRef = useRef<number>(0);
  const suppressNextClickRef = useRef(false);
  const suppressClickResetTimerRef = useRef<number | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) {
      window.cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
    lastScrollTickTsRef.current = 0;
  }, []);

  const applyDragAtClientY = useCallback(
    (session: DragSession, clientY: number) => {
      const vt = virtualTimelineRef.current;
      if (!vt) return;
      const currentIdx = vt.getEntryIndexAtClientY(clientY);
      if (currentIdx === null) return;

      const selectableByEntry = entrySelectableIdsRef.current;
      let anchorIdx: number | null = session.anchorMsgId
        ? (msgIdToEntryIndexRef.current.get(session.anchorMsgId) ?? null)
        : null;

      if (anchorIdx === null) {
        const curIds = selectableByEntry[currentIdx];
        if (!curIds || curIds.length === 0) return;
        session.anchorMsgId = curIds[0];
        anchorIdx = currentIdx;
      }

      const next = computeDragSelectionSet({
        baseSelection: session.baseSelection,
        mode: session.mode,
        anchorIndex: anchorIdx,
        currentIndex: currentIdx,
        entrySelectableIds: selectableByEntry,
      });

      const curIds = selectableByEntry[currentIdx];
      if (curIds && curIds.length > 0) {
        session.lastCurrentMsgId = curIds[curIds.length - 1];
      }

      if (!setsEqual(session.lastAppliedSelection, next)) {
        session.lastAppliedSelection = next;
        onSetSelectedMsgIdsRef.current(next);
      }
    },
    [virtualTimelineRef],
  );

  const runAutoScrollStep = useCallback(
    (now: number) => {
      autoScrollRafRef.current = null;
      const session = sessionRef.current;
      const scroller = scrollContainerRef.current;
      if (!session || !session.active || !scroller) {
        lastScrollTickTsRef.current = 0;
        return;
      }
      const rect = scroller.getBoundingClientRect();
      const dt = lastScrollTickTsRef.current > 0 ? now - lastScrollTickTsRef.current : 16.67;
      lastScrollTickTsRef.current = now;
      const delta = computeEdgeAutoScrollDelta(session.lastClientY, rect.top, rect.bottom, dt);
      if (delta === 0) {
        lastScrollTickTsRef.current = 0;
        return;
      }
      const prevTop = scroller.scrollTop;
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const nextTop = Math.max(0, Math.min(maxTop, prevTop + delta));
      if (nextTop !== prevTop) {
        if (delta < 0) {
          stickToBottomRef.current = false;
        }
        scroller.scrollTop = nextTop;
        applyDragAtClientY(session, session.lastClientY);
      }
      autoScrollRafRef.current = window.requestAnimationFrame(runAutoScrollStep);
    },
    [applyDragAtClientY, scrollContainerRef, stickToBottomRef],
  );

  const ensureAutoScrollLoop = useCallback(() => {
    const session = sessionRef.current;
    const scroller = scrollContainerRef.current;
    if (!session || !session.active || !scroller) {
      stopAutoScroll();
      return;
    }
    const rect = scroller.getBoundingClientRect();
    const delta = computeEdgeAutoScrollDelta(session.lastClientY, rect.top, rect.bottom, 16.67);
    if (delta === 0) {
      stopAutoScroll();
      return;
    }
    if (autoScrollRafRef.current === null) {
      lastScrollTickTsRef.current = 0;
      autoScrollRafRef.current = window.requestAnimationFrame(runAutoScrollStep);
    }
  }, [runAutoScrollStep, scrollContainerRef, stopAutoScroll]);

  const finishDrag = useCallback(
    (cancelled: boolean) => {
      stopAutoScroll();
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
      document.body.classList.remove("teza-drag-selecting");

      const session = sessionRef.current;
      sessionRef.current = null;
      if (!session || !session.active) return;

      suppressNextClickRef.current = true;
      if (suppressClickResetTimerRef.current !== null) {
        window.clearTimeout(suppressClickResetTimerRef.current);
      }
      suppressClickResetTimerRef.current = window.setTimeout(() => {
        suppressClickResetTimerRef.current = null;
        suppressNextClickRef.current = false;
      }, 160);

      if (cancelled) {
        onSetSelectedMsgIdsRef.current(new Set(session.baseSelection));
        if (!session.wasInSelectMode) {
          onSetSelectModeRef.current(false);
        }
        return;
      }

      if (session.lastCurrentMsgId) {
        onUpdateLastAnchorRef.current(session.lastCurrentMsgId);
      }
    },
    [stopAutoScroll],
  );

  useEffect(() => {
    if (!enabled && sessionRef.current) {
      finishDrag(true);
    }
  }, [enabled, finishDrag]);

  useEffect(() => {
    return () => {
      finishDrag(false);
      if (suppressClickResetTimerRef.current !== null) {
        window.clearTimeout(suppressClickResetTimerRef.current);
        suppressClickResetTimerRef.current = null;
      }
    };
  }, [finishDrag]);

  const handleTimelineMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!enabledRef.current) return;
      if (e.button !== 0 || e.altKey || e.metaKey || e.ctrlKey) return;
      if (selectModeRef.current && e.shiftKey) return;

      const scroller = scrollContainerRef.current;
      if (!scroller) return;
      const scrollerRect = scroller.getBoundingClientRect();
      if (
        isPointOnScrollbar(
          e.clientX,
          e.clientY,
          scrollerRect,
          scroller.clientWidth,
          scroller.clientHeight,
        )
      ) {
        return;
      }

      const target = e.target instanceof Element ? e.target : null;
      const contentEl = messagesContentRef.current;
      if (
        target !== scroller &&
        (!contentEl || !target || !contentEl.contains(target))
      ) {
        return;
      }

      const albumTileEl = target?.closest<HTMLElement>("[data-album-tile-msg-id]") ?? null;
      let intent: Exclude<DragStartIntent, "ignore">;

      if (selectModeRef.current) {
        if (target?.closest(SELECT_MODE_IGNORED_SELECTOR)) {
          return;
        }
        intent = "in-select-mode";
      } else {
        if (albumTileEl) {
          intent = "text-escalation";
        } else if (target?.closest(INTERACTIVE_SELECTOR)) {
          return;
        } else if (target?.closest(".selectable-text")) {
          intent = "text-escalation";
        } else {
          intent = "gutter";
        }
      }

      let startEntryIndex: number | null = null;
      const vidxNode = target?.closest<HTMLElement>("[data-vidx]");
      if (vidxNode?.dataset.vidx !== undefined) {
        const parsed = Number(vidxNode.dataset.vidx);
        if (Number.isInteger(parsed) && parsed >= 0) {
          startEntryIndex = parsed;
        }
      }
      if (startEntryIndex === null) {
        startEntryIndex =
          virtualTimelineRef.current?.getEntryIndexAtClientY(e.clientY, {
            strictRowBounds: intent === "text-escalation",
          }) ?? null;
      }

      const selectableByEntry = entrySelectableIdsRef.current;
      const startSelectableIds =
        startEntryIndex !== null ? (selectableByEntry[startEntryIndex] ?? []) : [];
      const anchorMsgId = startSelectableIds.length > 0 ? startSelectableIds[0] : null;

      const wasInSelectMode = selectModeRef.current;
      const baseSelection = wasInSelectMode
        ? new Set<string>(selectedMsgIdsRef.current)
        : new Set<string>();
      const mode: DragPaintMode =
        wasInSelectMode && isEntryFullySelected(startSelectableIds, baseSelection)
          ? "remove"
          : "add";

      // Clean up any stray previous drag session before starting a new one.
      if (sessionRef.current) {
        finishDrag(false);
      }

      const session: DragSession = {
        intent,
        startX: e.clientX,
        startY: e.clientY,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        active: false,
        wasInSelectMode,
        mode,
        anchorMsgId,
        startEntryIndex,
        baseSelection,
        lastAppliedSelection: new Set<string>(baseSelection),
        lastCurrentMsgId: anchorMsgId,
      };
      sessionRef.current = session;

      const onWindowMouseMove = (ev: MouseEvent) => {
        const cur = sessionRef.current;
        if (!cur) return;
        if ((ev.buttons & 1) === 0) {
          finishDrag(false);
          return;
        }
        cur.lastClientX = ev.clientX;
        cur.lastClientY = ev.clientY;

        if (!cur.active) {
          if (cur.intent === "text-escalation") {
            const strictCurrentIdx =
              virtualTimelineRef.current?.getEntryIndexAtClientY(ev.clientY, {
                strictRowBounds: true,
              }) ?? null;
            if (
              !shouldEscalateTextDrag({
                startX: cur.startX,
                startY: cur.startY,
                clientX: ev.clientX,
                clientY: ev.clientY,
                startEntryIndex: cur.startEntryIndex,
                currentEntryIndex: strictCurrentIdx,
              })
            ) {
              return;
            }
          } else {
            const dist = Math.hypot(ev.clientX - cur.startX, ev.clientY - cur.startY);
            if (dist < DRAG_SELECT_DEADZONE_PX) {
              return;
            }
          }

          cur.active = true;
          window.getSelection()?.removeAllRanges();
          document.body.classList.add("teza-drag-selecting");
          if (!selectModeRef.current) {
            onSetSelectModeRef.current(true);
          }
          applyDragAtClientY(cur, ev.clientY);
          ensureAutoScrollLoop();
          return;
        }

        applyDragAtClientY(cur, ev.clientY);
        ensureAutoScrollLoop();
      };

      const onWindowMouseUp = () => {
        finishDrag(false);
      };

      const onWindowBlur = () => {
        finishDrag(false);
      };

      const onWindowKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === "Escape" && sessionRef.current?.active) {
          ev.preventDefault();
          ev.stopPropagation();
          finishDrag(true);
        }
      };

      window.addEventListener("mousemove", onWindowMouseMove, true);
      window.addEventListener("mouseup", onWindowMouseUp, true);
      window.addEventListener("blur", onWindowBlur);
      window.addEventListener("keydown", onWindowKeyDown, true);
      cleanupListenersRef.current = () => {
        window.removeEventListener("mousemove", onWindowMouseMove, true);
        window.removeEventListener("mouseup", onWindowMouseUp, true);
        window.removeEventListener("blur", onWindowBlur);
        window.removeEventListener("keydown", onWindowKeyDown, true);
      };
    },
    [
      applyDragAtClientY,
      ensureAutoScrollLoop,
      finishDrag,
      messagesContentRef,
      scrollContainerRef,
      virtualTimelineRef,
    ],
  );

  const handleTimelineClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressNextClickRef.current) return;
    suppressNextClickRef.current = false;
    if (suppressClickResetTimerRef.current !== null) {
      window.clearTimeout(suppressClickResetTimerRef.current);
      suppressClickResetTimerRef.current = null;
    }
    e.preventDefault();
    e.stopPropagation();
  }, []);

  return {
    handleTimelineMouseDown,
    handleTimelineClickCapture,
  };
}
