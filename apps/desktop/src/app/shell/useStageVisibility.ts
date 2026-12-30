import { useEffect, useLayoutEffect } from "react";
import { bridge } from "../../bridge";
import type { InboxModel } from "../conversation/useInbox";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ViewportModel } from "../conversation/useViewport";
import type { ScrollControlsModel } from "../conversation/useScrollControls";
import type { RailActionsModel } from "../sidebar/useRailActions";

interface Inputs {
  inbox: Pick<InboxModel, "selectedId" | "selectedIdRef" | "hasNewerHistoryRef">;
  shareDialogs: Pick<ShareDialogsModel, "setLanShareActiveCount">;
  viewport: Pick<ViewportModel,
    | "setShowScrollDown" | "setUnreadBelow" | "scrollContainerRef" | "stickToBottomRef"
    | "lastProgrammaticScrollAtRef" | "restoringChatStageScrollRef" | "chatStageVisibleRef"
    | "savedThreadScrollRef"
  >;
  scrollControls: Pick<ScrollControlsModel, "snapScrollToBottom">;
  railActions: Pick<RailActionsModel, "chatStageVisible" | "prevChatStageVisibleRef">;
}

export function useStageVisibility({
  inbox: { selectedId, selectedIdRef, hasNewerHistoryRef },
  shareDialogs: { setLanShareActiveCount },
  viewport: {
    setShowScrollDown, setUnreadBelow, scrollContainerRef, stickToBottomRef,
    lastProgrammaticScrollAtRef, restoringChatStageScrollRef, chatStageVisibleRef,
    savedThreadScrollRef,
  },
  scrollControls: { snapScrollToBottom },
  railActions: { chatStageVisible, prevChatStageVisibleRef },
}: Inputs) {
  useLayoutEffect(() => {
    const wasVisible = prevChatStageVisibleRef.current;
    prevChatStageVisibleRef.current = chatStageVisible;
    if (wasVisible || !chatStageVisible || !selectedId) return;

    restoringChatStageScrollRef.current = true;
    const targetTid = selectedId;
    const applyRestore = () => {
      if (!chatStageVisibleRef.current || selectedIdRef.current !== targetTid) return;
      const el = scrollContainerRef.current;
      if (!el) return;
      const saved = savedThreadScrollRef.current.get(targetTid);
      if (stickToBottomRef.current || !saved || saved.atBottom) {
        stickToBottomRef.current = true;
        snapScrollToBottom();
        setShowScrollDown(false);
        setUnreadBelow(0);
      } else {
        lastProgrammaticScrollAtRef.current = performance.now();
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - saved.distFromBottom);
        const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        setShowScrollDown(distFromBottom > 220 || hasNewerHistoryRef.current);
      }
    };

    applyRestore();
    let raf1 = 0;
    let raf2 = 0;
    const settleTimer = window.setTimeout(() => {
      applyRestore();
      restoringChatStageScrollRef.current = false;
    }, 120);
    raf1 = window.requestAnimationFrame(() => {
      applyRestore();
      raf2 = window.requestAnimationFrame(() => {
        applyRestore();
      });
    });
    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      window.clearTimeout(settleTimer);
      restoringChatStageScrollRef.current = false;
    };
  }, [chatStageVisible, selectedId, snapScrollToBottom]);

  useEffect(() => {
    let active = true;
    let unlistenLanShare: (() => void) | null = null;
    void bridge
      .lanShareGetStatus()
      .then((st) => {
        if (active) {
          setLanShareActiveCount(st.sessions.length);
        }
      })
      .catch(() => {});
    void bridge
      .onLanShareUpdated((st) => {
        if (active) {
          setLanShareActiveCount(st.sessions.length);
        }
      })
      .then((unsub) => {
        if (active) {
          unlistenLanShare = unsub;
        } else {
          unsub();
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      unlistenLanShare?.();
    };
  }, []);
}
