import { useCallback } from "react";
import { bridge } from "../../bridge";
import { dedupeOptimisticPollMessages } from "../../utils/threadState";
import { mergeOutboxIntoMessages } from "../../utils/outboxState";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "./useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { ViewportModel } from "./useViewport";
import type { ScrollControlsModel } from "./useScrollControls";
import type { ReadReceiptsModel } from "./useReadReceipts";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel,
    | "setMessages" | "setHasMoreHistory" | "setHasNewerHistory" | "selectedIdRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  viewport: Pick<ViewportModel,
    | "setShowScrollDown" | "setUnreadBelow" | "loadingLatestHistoryRef" | "stickToBottomRef"
  >;
  scrollControls: Pick<ScrollControlsModel, "snapScrollToBottom">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
}

export function useReloadHistory({
  feedback: { showError },
  inbox: { setMessages, setHasMoreHistory, setHasNewerHistory, selectedIdRef },
  outbox: { outboxByThreadRef },
  viewport: { setShowScrollDown, setUnreadBelow, loadingLatestHistoryRef, stickToBottomRef },
  scrollControls: { snapScrollToBottom },
  readReceipts: { completeMarkReadForThread },
}: Inputs) {
  const reloadLatestMessages = useCallback(
    async (tid: string) => {
      if (!tid || loadingLatestHistoryRef.current) return;
      loadingLatestHistoryRef.current = true;
      try {
        const page = await bridge.loadMessages(tid, undefined, false);
        if (selectedIdRef.current !== tid) return;
        setMessages(
          mergeOutboxIntoMessages(
            tid,
            dedupeOptimisticPollMessages(page.messages),
            outboxByThreadRef.current,
          ),
        );
        setHasMoreHistory(page.has_more);
        setHasNewerHistory(false);
        setUnreadBelow(0);
        setShowScrollDown(false);
        stickToBottomRef.current = true;
        window.requestAnimationFrame(() => {
          if (selectedIdRef.current === tid) {
            snapScrollToBottom();
          }
        });
        completeMarkReadForThread(tid);
      } catch (err) {
        showError(err);
      } finally {
        loadingLatestHistoryRef.current = false;
      }
    },
    [completeMarkReadForThread, showError, snapScrollToBottom],
  );

  return {
    reloadLatestMessages,
  };
}

export type ReloadHistoryModel = ReturnType<typeof useReloadHistory>;
