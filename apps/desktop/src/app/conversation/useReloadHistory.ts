import { useCallback, useRef } from "react";
import { bridge } from "../../bridge";
import { dedupeOptimisticPollMessages } from "../../utils/threadState";
import { mergeOutboxIntoMessages } from "../../utils/outboxState";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "./useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { ViewportModel } from "./useViewport";
import type { ScrollControlsModel } from "./useScrollControls";
import type { ReadReceiptsModel } from "./useReadReceipts";

interface Inputs {
  account: Pick<AccountModel, "authedRef" | "myProfileRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel,
    | "setMessages" | "setHasMoreHistory" | "setHasNewerHistory" | "selectedIdRef"
    | "serverClockOffsetMsRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  viewport: Pick<ViewportModel,
    | "setShowScrollDown" | "setUnreadBelow" | "loadingLatestHistoryRef" | "stickToBottomRef"
    | "cancelOlderHistoryRef"
  >;
  scrollControls: Pick<ScrollControlsModel, "snapScrollToBottom">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
}

export function useReloadHistory({
  account: { authedRef, myProfileRef },
  feedback: { showError },
  inbox: {
    setMessages, setHasMoreHistory, setHasNewerHistory, selectedIdRef, serverClockOffsetMsRef,
  },
  outbox: { outboxByThreadRef },
  viewport: {
    setShowScrollDown, setUnreadBelow, loadingLatestHistoryRef, stickToBottomRef,
    cancelOlderHistoryRef,
  },
  scrollControls: { snapScrollToBottom },
  readReceipts: { completeMarkReadForThread },
}: Inputs) {
  const reloadSeqRef = useRef(0);

  const reloadLatestMessages = useCallback(
    async (tid: string) => {
      if (!tid || !authedRef.current) return;
      const seq = ++reloadSeqRef.current;
      const originUid = myProfileRef.current?.uid ?? null;
      loadingLatestHistoryRef.current = true;
      try {
        const page = await bridge.loadMessages(tid, undefined, false);
        if (
          reloadSeqRef.current !== seq ||
          !authedRef.current ||
          (myProfileRef.current?.uid ?? null) !== originUid ||
          selectedIdRef.current !== tid
        ) {
          return;
        }
        cancelOlderHistoryRef.current?.();
        setMessages(
          mergeOutboxIntoMessages(
            tid,
            dedupeOptimisticPollMessages(page.messages),
            outboxByThreadRef.current,
            serverClockOffsetMsRef.current,
          ),
        );
        setHasMoreHistory(page.has_more);
        setHasNewerHistory(false);
        setUnreadBelow(0);
        setShowScrollDown(false);
        stickToBottomRef.current = true;
        window.requestAnimationFrame(() => {
          if (reloadSeqRef.current === seq && selectedIdRef.current === tid) {
            snapScrollToBottom();
          }
        });
        completeMarkReadForThread(tid);
      } catch (err) {
        if (
          reloadSeqRef.current === seq &&
          authedRef.current &&
          selectedIdRef.current === tid
        ) {
          showError(err);
        }
      } finally {
        if (reloadSeqRef.current === seq) {
          loadingLatestHistoryRef.current = false;
        }
      }
    },
    [completeMarkReadForThread, showError, snapScrollToBottom],
  );

  return {
    reloadLatestMessages,
  };
}

export type ReloadHistoryModel = ReturnType<typeof useReloadHistory>;
