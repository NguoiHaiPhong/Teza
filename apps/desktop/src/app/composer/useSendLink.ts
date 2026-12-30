import { useCallback } from "react";
import { bridge } from "../../bridge";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import { splitOutgoingMessageChunks } from "../../utils/longMessage";
import { isRevocableBlobUrl, removeOutboxEntry } from "../../utils/outboxState";
import type { LinkPreviewDto, MessageDto, OutgoingMention, TextStyleSpanDto } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { TransfersModel } from "../media/useTransfers";
import type { OutboxModel } from "./useOutbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { ViewportModel } from "../conversation/useViewport";
import type { StagingModel } from "./useStaging";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { SendTextModel } from "./useSendText";

interface Inputs {
  account: Pick<AccountModel, "authedRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "setThreads" | "selectedId" | "setMessages" | "selectedIdRef">;
  replies: Pick<RepliesModel, "setReplyTo">;
  transfers: Pick<TransfersModel, "activeAttachmentUploadIdsRef">;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  viewport: Pick<ViewportModel, "setUnreadDividerCount" | "setUnreadWatermarkTs" | "bottomRef">;
  staging: Pick<StagingModel, "commitOutbox">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
  contactActions: Pick<ContactActionsModel, "removeLocalThreadLink">;
  sendText: Pick<SendTextModel, "sendSingleTextChunk" | "sendTextInternal">;
}

export function useSendLink({
  account: { authedRef },
  feedback: { showError },
  inbox: { setThreads, selectedId, setMessages, selectedIdRef },
  replies: { setReplyTo },
  transfers: { activeAttachmentUploadIdsRef },
  outbox: { outboxByThreadRef },
  details: { setDetailsRefreshTick },
  viewport: { setUnreadDividerCount, setUnreadWatermarkTs, bottomRef },
  staging: { commitOutbox },
  readReceipts: { completeMarkReadForThread },
  contactActions: { removeLocalThreadLink },
  sendText: { sendSingleTextChunk, sendTextInternal },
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

  const handleSendThreadReply = useCallback(
    async (
      text: string,
      quoteTarget: MessageDto | null,
      mentions?: OutgoingMention[],
      urgency?: number,
      textStyles?: TextStyleSpanDto[],
    ): Promise<boolean> => {
      if (!selectedId) return false;
      return await sendTextInternal(selectedId, text, quoteTarget, mentions, urgency, textStyles);
    },
    [selectedId, sendTextInternal],
  );

  const handleDiscardFailedMessage = useCallback(
    (msgId: string) => {
      if (activeAttachmentUploadIdsRef.current.has(msgId)) {
        return;
      }
      const { next, removed } = removeOutboxEntry(outboxByThreadRef.current, msgId);
      commitOutbox(next);
      if (isRevocableBlobUrl(removed?.attachment?.ownedPreviewUrl)) {
        URL.revokeObjectURL(removed.attachment.ownedPreviewUrl);
      }
      removeLocalThreadLink(msgId);
      setMessages((prev) => prev.filter((m) => m.msg_id !== msgId));
    },
    [commitOutbox, removeLocalThreadLink],
  );

  return {
    handleSendLink, handleSendThreadReply, handleDiscardFailedMessage,
  };
}

export type SendLinkModel = ReturnType<typeof useSendLink>;
