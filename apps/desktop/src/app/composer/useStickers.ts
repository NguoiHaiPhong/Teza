import { useCallback } from "react";
import { bridge } from "../../bridge";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import type { StickerItem } from "../../types";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { ViewportModel } from "../conversation/useViewport";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "setThreads" | "setMessages" | "selectedIdRef">;
  replies: Pick<RepliesModel, "setReplyTo" | "setLocalThreadLinks">;
  viewport: Pick<ViewportModel, "setUnreadDividerCount" | "setUnreadWatermarkTs" | "bottomRef">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
}

export function useStickers({
  feedback: { showError },
  inbox: { setThreads, setMessages, selectedIdRef },
  replies: { setReplyTo, setLocalThreadLinks },
  viewport: { setUnreadDividerCount, setUnreadWatermarkTs, bottomRef },
  readReceipts: { completeMarkReadForThread },
}: Inputs) {
  const handleSendSticker = useCallback(
    async (sticker: StickerItem) => {
      const targetTid = selectedIdRef.current;
      if (!targetTid) return;
      setReplyTo(null);
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetTid);
      try {
        const sent = await bridge.sendSticker(targetTid, sticker);
        setThreads((prev) => bumpThreadList(prev, sent, false));
        if (selectedIdRef.current === targetTid) {
          setMessages((prev) => upsertMsg(prev, sent));
          setTimeout(() => {
            if (selectedIdRef.current === targetTid) {
              bottomRef.current?.scrollIntoView({ behavior: "smooth" });
            }
          }, 40);
        }
      } catch (err) {
        showError(err);
      }
    },
    [showError, completeMarkReadForThread],
  );

  const handleSendThreadSticker = useCallback(
    async (sticker: StickerItem, targetMsgId: string) => {
      const targetTid = selectedIdRef.current;
      if (!targetTid) return;
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetTid);
      try {
        const sent = await bridge.sendSticker(targetTid, sticker);
        if (targetMsgId && sent.msg_id) {
          setLocalThreadLinks((prev) => {
            const next = { ...prev, [sent.msg_id]: targetMsgId };
            try {
              localStorage.setItem("litechat.threadLinks", JSON.stringify(next));
            } catch {
            }
            return next;
          });
        }
        setThreads((prev) => bumpThreadList(prev, sent, false));
        if (selectedIdRef.current === targetTid) {
          setMessages((prev) => upsertMsg(prev, sent));
          setTimeout(() => {
            if (selectedIdRef.current === targetTid) {
              bottomRef.current?.scrollIntoView({ behavior: "smooth" });
            }
          }, 40);
        }
      } catch (err) {
        showError(err);
      }
    },
    [showError, completeMarkReadForThread],
  );

  return {
    handleSendSticker, handleSendThreadSticker,
  };
}

export type StickersModel = ReturnType<typeof useStickers>;
