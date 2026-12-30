import { useCallback } from "react";
import type { InboxModel } from "./useInbox";
import type { ViewportModel } from "./useViewport";

interface Inputs {
  inbox: Pick<InboxModel, "selectedIdRef">;
  viewport: Pick<ViewportModel,
    | "virtualTimelineRef" | "scrollContainerRef" | "messagesContentRef" | "stickToBottomRef"
    | "lastProgrammaticScrollAtRef" | "savedThreadScrollRef" | "lastObservedScrollTopRef"
    | "lastObservedScrollHeightRef"
  >;
}

export function useScrollControls({
  inbox: { selectedIdRef },
  viewport: {
    virtualTimelineRef, scrollContainerRef, messagesContentRef, stickToBottomRef,
    lastProgrammaticScrollAtRef, savedThreadScrollRef, lastObservedScrollTopRef,
    lastObservedScrollHeightRef,
  },
}: Inputs) {
  const snapScrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    lastProgrammaticScrollAtRef.current = performance.now();
    const totalH = virtualTimelineRef.current?.snapToBottom(el.clientHeight || 720) ?? 0;
    el.scrollTop = Math.max(el.scrollHeight, totalH);
    lastObservedScrollTopRef.current = el.scrollTop;
    lastObservedScrollHeightRef.current = el.scrollHeight;
    if (selectedIdRef.current) {
      savedThreadScrollRef.current.set(selectedIdRef.current, {
        atBottom: true,
        distFromBottom: 0,
      });
    }
  }, []);

  const scrollVirtualToMsgId = useCallback(
    (targetId: string, align: "start" | "center" | "end" = "center"): boolean => {
      const el = scrollContainerRef.current;
      if (!el) return false;
      const targetTop = virtualTimelineRef.current?.scrollToMsgId(
        targetId,
        el.clientHeight || 720,
        align,
      );
      if (targetTop === null || targetTop === undefined) return false;
      stickToBottomRef.current = false;
      const contentTop = messagesContentRef.current?.offsetTop ?? 0;
      lastProgrammaticScrollAtRef.current = performance.now();
      el.scrollTop = contentTop + targetTop;
      lastObservedScrollTopRef.current = el.scrollTop;
      lastObservedScrollHeightRef.current = el.scrollHeight;
      return true;
    },
    [],
  );

  return {
    snapScrollToBottom, scrollVirtualToMsgId,
  };
}

export type ScrollControlsModel = ReturnType<typeof useScrollControls>;
