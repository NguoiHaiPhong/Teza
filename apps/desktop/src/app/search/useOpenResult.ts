import { useCallback, useRef } from "react";
import { bridge } from "../../bridge";
import { dedupeOptimisticPollMessages } from "../../utils/threadState";
import { mergeOutboxIntoMessages } from "../../utils/outboxState";
import type { SearchPreview } from "../../types";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { MessageNavigationModel } from "../conversation/useMessageNavigation";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel,
    | "selectedId" | "messages" | "setMessages" | "setHasMoreHistory" | "setHasNewerHistory"
    | "selectedIdRef" | "serverClockOffsetMsRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  viewport: Pick<ViewportModel,
    | "setShowScrollDown" | "pendingJumpRef" | "stickToBottomRef"
    | "lastProgrammaticScrollAtRef" | "cancelOlderHistoryRef"
  >;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps">;
  openThread: Pick<OpenThreadModel, "selectAndRevealThread">;
  messageNavigation: Pick<MessageNavigationModel, "deferJump">;
}

export function useOpenResult({
  feedback: { showError },
  inbox: {
    selectedId, messages, setMessages, setHasMoreHistory, setHasNewerHistory, selectedIdRef,
    serverClockOffsetMsRef,
  },
  outbox: { outboxByThreadRef },
  layoutState: { setMobilePane },
  viewport: {
    setShowScrollDown, pendingJumpRef, stickToBottomRef, lastProgrammaticScrollAtRef,
    cancelOlderHistoryRef,
  },
  responsiveLayout: { leaveWebApps },
  openThread: { selectAndRevealThread },
  messageNavigation: { deferJump },
}: Inputs) {
  const resultJumpSeqRef = useRef(0);

  const handleSelectSearchResult = useCallback(
    async (hit: SearchPreview, opts?: { preserveSearch?: boolean }) => {
      const seq = ++resultJumpSeqRef.current;
      const preserveSearch = Boolean(opts?.preserveSearch);
      leaveWebApps();
      setMobilePane("chat");
      if (hit.thread_id === selectedId) {
        selectAndRevealThread(hit.thread_id, {
          forceScroll: !preserveSearch,
          preserveSearch,
        });
        if (messages.some((m) => m.msg_id === hit.msg_id)) {
          deferJump(hit.msg_id, 40);
        } else {
          try {
            const around = await bridge.loadMessagesAround(hit.thread_id, hit.ts);
            if (resultJumpSeqRef.current !== seq || selectedIdRef.current !== hit.thread_id) return;
            cancelOlderHistoryRef.current?.();
            stickToBottomRef.current = false;
            lastProgrammaticScrollAtRef.current = performance.now();
            setMessages(
              mergeOutboxIntoMessages(
                hit.thread_id,
                dedupeOptimisticPollMessages(around.messages),
                outboxByThreadRef.current,
                serverClockOffsetMsRef.current,
              ),
            );
            setHasMoreHistory(Boolean(around.has_more));
            setHasNewerHistory(Boolean(around.has_newer));
            if (around.has_newer) {
              setShowScrollDown(true);
            }
            deferJump(hit.msg_id, 60);
          } catch (err) {
            if (resultJumpSeqRef.current === seq && selectedIdRef.current === hit.thread_id) {
              showError(err);
            }
          }
        }
      } else {
        pendingJumpRef.current = { threadId: hit.thread_id, msgId: hit.msg_id, ts: hit.ts };
        selectAndRevealThread(hit.thread_id, {
          forceScroll: !preserveSearch,
          preserveSearch,
        });
      }
    },
    [selectedId, messages, deferJump, showError, leaveWebApps, selectAndRevealThread],
  );

  return {
    handleSelectSearchResult,
  };
}

export type OpenResultModel = ReturnType<typeof useOpenResult>;
