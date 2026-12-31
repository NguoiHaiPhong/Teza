import { useCallback } from "react";
import { bridge } from "../../bridge";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import { splitOutgoingMessageChunks } from "../../utils/longMessage";
import type { LinkPreviewDto, OutgoingMention, TextStyleSpanDto } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { DetailsModel } from "../drawer/useDetails";
import type { ViewportModel } from "../conversation/useViewport";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";
import type { SendTextModel } from "./useSendText";

interface Inputs {
  account: Pick<AccountModel, "authedRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "setThreads" | "setMessages" | "selectedIdRef">;
  replies: Pick<RepliesModel, "setReplyTo">;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  viewport: Pick<ViewportModel, "setUnreadDividerCount" | "setUnreadWatermarkTs" | "bottomRef">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
  sendText: Pick<SendTextModel, "sendSingleTextChunk">;
}

export function useSendLink({
  account: { authedRef },
  feedback: { showError },
  inbox: { setThreads, setMessages, selectedIdRef },
  replies: { setReplyTo },
  details: { setDetailsRefreshTick },
  viewport: { setUnreadDividerCount, setUnreadWatermarkTs, bottomRef },
  readReceipts: { completeMarkReadForThread },
  sendText: { sendSingleTextChunk },
}: Inputs) {
  const handleSendLink = useCallback(
    async (
      text: string,
      preview: LinkPreviewDto,
      mentions?: OutgoingMention[],
      urgency?: number,
      textStyles?: TextStyleSpanDto[],
    ): Promise<boolean> => {
      const targetThreadId = selectedIdRef.current;
      if (!targetThreadId) return false;
      setReplyTo(null);
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);
      try {
        const chunks = splitOutgoingMessageChunks({
          text,
          mentions,
          styles: textStyles,
        });
        const first = chunks[0] ?? {
          text,
          mentions: mentions ?? [],
          styles: textStyles ?? [],
        };
        const msg = await bridge.sendLinkMessage(
          targetThreadId,
          first.text,
          preview,
          first.mentions.length > 0 ? first.mentions : undefined,
          urgency,
          first.styles.length > 0 ? first.styles : undefined,
        );
        if (!authedRef.current) return false;
        if (selectedIdRef.current === targetThreadId) {
          setMessages((prev) => upsertMsg(prev, msg));
          setDetailsRefreshTick((n) => n + 1);
          setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
        }
        setThreads((prev) => bumpThreadList(prev, msg, false));
        for (let i = 1; i < chunks.length; i += 1) {
          const rest = chunks[i];
          await sendSingleTextChunk(
            targetThreadId,
            rest.text,
            null,
            rest.mentions.length > 0 ? rest.mentions : undefined,
            0,
            rest.styles.length > 0 ? rest.styles : undefined,
          );
        }
        return true;
      } catch (err) {
        showError(err);
        return false;
      }
    },
    [completeMarkReadForThread, sendSingleTextChunk, showError],
  );

  return {
    handleSendLink,
  };
}

export type SendLinkModel = ReturnType<typeof useSendLink>;
