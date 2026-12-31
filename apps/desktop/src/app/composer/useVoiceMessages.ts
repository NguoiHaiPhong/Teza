import { useCallback } from "react";
import { bridge } from "../../bridge";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import type { VoiceRecordingResult } from "../../components/VoiceRecorderBar";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { DetailsModel } from "../drawer/useDetails";
import type { ViewportModel } from "../conversation/useViewport";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";

interface Inputs {
  inbox: Pick<InboxModel, "setThreads" | "setMessages" | "selectedIdRef">;
  replies: Pick<RepliesModel, "setReplyTo">;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  viewport: Pick<ViewportModel, "setUnreadDividerCount" | "setUnreadWatermarkTs" | "bottomRef">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
}

export function useVoiceMessages({
  inbox: { setThreads, setMessages, selectedIdRef },
  replies: { setReplyTo },
  details: { setDetailsRefreshTick },
  viewport: { setUnreadDividerCount, setUnreadWatermarkTs, bottomRef },
  readReceipts: { completeMarkReadForThread },
}: Inputs) {
  const handleSendVoice = useCallback(
    async (res: VoiceRecordingResult) => {
      const targetThreadId = selectedIdRef.current;
      if (!targetThreadId) {
        throw new Error("Thiếu mã hội thoại");
      }
      setReplyTo(null);
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);
      const sent = await bridge.sendVoiceMessage(
        targetThreadId,
        res.audioBase64,
        res.mimeType,
        res.durationMs,
      );
      if (selectedIdRef.current === targetThreadId) {
        setMessages((prev) => upsertMsg(prev, sent));
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
      }
      setThreads((prev) => bumpThreadList(prev, sent, false));
      setDetailsRefreshTick((n) => n + 1);
    },
    [completeMarkReadForThread],
  );

  return {
    handleSendVoice,
  };
}

export type VoiceMessagesModel = ReturnType<typeof useVoiceMessages>;
