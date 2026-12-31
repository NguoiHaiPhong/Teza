import { useCallback } from "react";
import {
  matchesDraftReply, matchesMemeDestination, type DraftAttachment,
} from "../../utils/memeDraft";
import {
  generateStableClientId, isDuplicateClientIdError, isRevocableBlobUrl, removeOutboxEntry,
  shouldRegenerateAttachmentClientIdOnRetry,
} from "../../utils/outboxState";
import type { MessageDto } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { TransfersModel } from "../media/useTransfers";
import type { OutboxModel } from "./useOutbox";
import type { MembershipModel } from "../groups/useMembership";
import type { StagingModel } from "./useStaging";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { SendTextModel } from "./useSendText";

interface Inputs {
  account: Pick<AccountModel, "authedRef">;
  lockState: Pick<LockStateModel, "effectiveLockedRef">;
  inbox: Pick<InboxModel, "setMessages" | "messagesRef" | "serverClockOffsetMsRef">;
  replies: Pick<RepliesModel, "replyGraphRef">;
  transfers: Pick<TransfersModel,
    | "activeAttachmentUploadIdsRef" | "handleSendAttachmentRef" | "handleSendGifRef"
  >;
  outbox: Pick<OutboxModel, "composerTargetRef" | "outboxByThreadRef">;
  membership: Pick<MembershipModel, "groupSendLockedRef">;
  staging: Pick<StagingModel, "commitOutbox">;
  contactActions: Pick<ContactActionsModel, "removeLocalThreadLink">;
  sendText: Pick<SendTextModel, "sendTextInternal">;
}

export function useRetrySend({
  account: { authedRef },
  lockState: { effectiveLockedRef },
  inbox: { setMessages, messagesRef, serverClockOffsetMsRef },
  replies: { replyGraphRef },
  transfers: { activeAttachmentUploadIdsRef, handleSendAttachmentRef, handleSendGifRef },
  outbox: { composerTargetRef, outboxByThreadRef },
  membership: { groupSendLockedRef },
  staging: { commitOutbox },
  contactActions: { removeLocalThreadLink },
  sendText: { sendTextInternal },
}: Inputs) {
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

  const handleRetryFailedMessage = useCallback(
    (failedMsg: MessageDto) => {
      if (activeAttachmentUploadIdsRef.current.has(failedMsg.msg_id)) {
        return;
      }
      const { next, removed } = removeOutboxEntry(
        outboxByThreadRef.current,
        failedMsg.msg_id,
        failedMsg.thread_id,
      );
      if (!removed) {
        return;
      }
      const retryAttachment: DraftAttachment | undefined = removed.attachment?.att;
      if (retryAttachment?.memeTarget && (
        !authedRef.current || effectiveLockedRef.current || groupSendLockedRef.current ||
        !matchesMemeDestination(retryAttachment.memeTarget, composerTargetRef.current) ||
        !matchesDraftReply(retryAttachment.memeTarget, removed.attachment?.rootMsgId ?? null, replyGraphRef.current?.repliesByRoot)
      )) return;
      commitOutbox(next);
      removeLocalThreadLink(failedMsg.msg_id);
      setMessages((prev) => prev.filter((m) => m.msg_id !== failedMsg.msg_id));

      const retryClientId = (
        removed.attachment
          ? shouldRegenerateAttachmentClientIdOnRetry(failedMsg.send_error, { manual: true })
          : isDuplicateClientIdError(failedMsg.send_error)
      )
        ? generateStableClientId(Date.now() + serverClockOffsetMsRef.current)
        : removed.clientId;

      if (removed.attachment) {
        const savedAtt = removed.attachment;
        void handleSendAttachmentRef.current(savedAtt.att, savedAtt.caption, {
          threadId: failedMsg.thread_id,
          rootMsgId: savedAtt.rootMsgId,
          clientId: retryClientId,
          normalizedBytes: savedAtt.normalizedBytes,
          normalizedFileName: savedAtt.normalizedFileName,
          album: savedAtt.album ?? null,
        });
        if (isRevocableBlobUrl(savedAtt.ownedPreviewUrl)) {
          URL.revokeObjectURL(savedAtt.ownedPreviewUrl);
        }
        return;
      }

      if (removed.gif) {
        const savedGif = removed.gif;
        void handleSendGifRef.current(savedGif.item, {
          threadId: failedMsg.thread_id,
          rootMsgId: savedGif.rootMsgId,
          clientId: retryClientId,
        });
        return;
      }

      const quoteTarget =
        removed.quoteTarget ??
        (failedMsg.quote
          ? messagesRef.current.find((m) => m.msg_id === failedMsg.quote?.msg_id) ?? {
              ...failedMsg,
              msg_id: failedMsg.quote.msg_id,
              sender_name: failedMsg.quote.sender_name,
              text: failedMsg.quote.snippet,
            }
          : null);
      void sendTextInternal(
        failedMsg.thread_id,
        failedMsg.text,
        quoteTarget,
        removed.mentions,
        removed.urgency ?? failedMsg.urgency,
        removed.textStyles ?? failedMsg.text_styles ?? undefined,
      );
    },
    [commitOutbox, removeLocalThreadLink, sendTextInternal],
  );

  return {
    handleDiscardFailedMessage, handleRetryFailedMessage,
  };
}

export type RetrySendModel = ReturnType<typeof useRetrySend>;
