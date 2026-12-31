import { useCallback } from "react";
import { bridge } from "../../bridge";
import { makeTextEntry, deliverText, reconcileText } from "../../features/outbox";
import { bumpThreadList, extractFirstUrl, upsertMsg } from "../../utils/threadState";
import { splitOutgoingMessageChunks } from "../../utils/longMessage";
import { markOutboxFailed, removeOutboxEntry, upsertOutboxEntry } from "../../utils/outboxState";
import type { MessageDto, OutgoingMention, TextStyleSpanDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { OutboxModel } from "./useOutbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { ViewportModel } from "../conversation/useViewport";
import type { StagingModel } from "./useStaging";
import type { DirectorySyncModel } from "../presence/useDirectorySync";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang" | "tRef">;
  account: Pick<AccountModel, "myProfile" | "myProfileRef" | "authedRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel,
    | "setThreads" | "selectedId" | "setMessages" | "selectedIdRef" | "threadsRef"
    | "serverClockOffsetMsRef"
  >;
  replies: Pick<RepliesModel, "replyTo" | "setReplyTo">;
  outbox: Pick<OutboxModel,
    | "outboxByThreadRef" | "reconciledOutboxIdsRef" | "outboxSeqRef" | "textQueue"
  >;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  viewport: Pick<ViewportModel, "setUnreadDividerCount" | "setUnreadWatermarkTs" | "bottomRef">;
  staging: Pick<StagingModel, "nextOptimisticTs" | "commitOutbox">;
  directorySync: Pick<DirectorySyncModel, "updateDesktopPresence">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
}

export function useSendText({
  environment: { lang, tRef },
  account: { myProfile, myProfileRef, authedRef },
  feedback: { showError },
  inbox: {
    setThreads, selectedId, setMessages, selectedIdRef, threadsRef, serverClockOffsetMsRef,
  },
  replies: { replyTo, setReplyTo },
  outbox: { outboxByThreadRef, reconciledOutboxIdsRef, outboxSeqRef, textQueue },
  details: { setDetailsRefreshTick },
  viewport: { setUnreadDividerCount, setUnreadWatermarkTs, bottomRef },
  staging: { nextOptimisticTs, commitOutbox },
  directorySync: { updateDesktopPresence },
  readReceipts: { completeMarkReadForThread },
}: Inputs) {
  const sendSingleTextChunk = useCallback(
    async (
      targetThreadId: string,
      text: string,
      quoteTarget: MessageDto | null,
      mentions?: OutgoingMention[],
      urgency?: number,
      textStyles?: TextStyleSpanDto[],
    ): Promise<boolean> => {
      const senderId = myProfile?.uid;
      const authorized = () => authedRef.current && senderId === myProfileRef.current?.uid;
      if (!authorized()) return false;
      const tempId = `opt-${Date.now()}-${++outboxSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
      const entry = makeTextEntry({
        targetThreadId, tempId, text, quoteTarget, mentions, urgency, textStyles,
        timestamp: nextOptimisticTs(targetThreadId), senderId, lang,
      });
      commitOutbox(upsertOutboxEntry(outboxByThreadRef.current, entry));
      const scrollAfterSend = (delay: number) => setTimeout(() => {
        if (authorized() && selectedIdRef.current === targetThreadId) {
          bottomRef.current?.scrollIntoView({ behavior: "smooth" });
        }
      }, delay);
      if (selectedIdRef.current === targetThreadId) {
        setMessages((prev) => upsertMsg(prev, entry.msg, serverClockOffsetMsRef.current));
        scrollAfterSend(30);
      }
      void textQueue.enqueue(targetThreadId, {
        authorized,
        send: () => deliverText(bridge, entry),
        sent(msg) {
          commitOutbox(removeOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId).next);
          if (selectedIdRef.current === targetThreadId) {
            setMessages((prev) => reconcileText(
              prev, tempId, msg, outboxByThreadRef.current, serverClockOffsetMsRef.current,
            ));
            if (extractFirstUrl(msg.text)) setDetailsRefreshTick((n) => n + 1);
            scrollAfterSend(40);
          }
          setThreads((prev) => bumpThreadList(prev, msg, false));
        },
        failed(err) {
          if (reconciledOutboxIdsRef.current.has(tempId)) {
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) => prev.filter((m) => m.msg_id !== tempId));
            }
            return;
          }
          const errMsg = String(err);
          const { next, updated } = markOutboxFailed(
            outboxByThreadRef.current,
            targetThreadId,
            tempId,
            errMsg,
          );
          if (!updated) {
            return;
          }
          commitOutbox(next);
          const failedMsg = updated.msg;
          if (selectedIdRef.current === targetThreadId) {
            setMessages((prev) =>
              prev.some((m) => m.msg_id === tempId)
                ? prev.map((m) => (m.msg_id === tempId ? failedMsg : m))
                : upsertMsg(prev, failedMsg, serverClockOffsetMsRef.current),
            );
            showError(err);
          } else {
            const targetTitle = threadsRef.current.find((th) => th.id === targetThreadId)?.title;
            showError(
              targetTitle
                ? tRef.current("sendFailedInThreadToast", { title: targetTitle, error: errMsg })
                : err,
            );
          }
        },
      }).catch((err) => {
        if (authorized()) showError(err);
      });
      return true;
    },
    [textQueue, commitOutbox, lang, myProfile?.uid, nextOptimisticTs, showError],
  );

  const sendTextInternal = useCallback(
    async (
      targetThreadId: string,
      text: string,
      quoteTarget: MessageDto | null,
      mentions?: OutgoingMention[],
      urgency?: number,
      textStyles?: TextStyleSpanDto[],
    ): Promise<boolean> => {
      const normalizedUrgency = urgency === 1 || urgency === 2 ? urgency : 0;
      const chunks = splitOutgoingMessageChunks({
        text,
        mentions,
        styles: textStyles,
      });
      if (chunks.length === 0) return false;
      for (let i = 0; i < chunks.length; i += 1) {
        const ch = chunks[i];
        await sendSingleTextChunk(
          targetThreadId,
          ch.text,
          i === 0 ? quoteTarget : null,
          ch.mentions.length > 0 ? ch.mentions : undefined,
          i === 0 ? normalizedUrgency : 0,
          ch.styles.length > 0 ? ch.styles : undefined,
        );
      }
      return true;
    },
    [sendSingleTextChunk],
  );

  const handleSendText = async (
    text: string,
    mentions?: OutgoingMention[],
    urgency?: number,
    textStyles?: TextStyleSpanDto[],
  ): Promise<boolean> => {
    if (!selectedId) return false;
    updateDesktopPresence("input");
    const q = replyTo;
    setReplyTo(null);
    setUnreadDividerCount(0);
    setUnreadWatermarkTs(0);
    completeMarkReadForThread(selectedId);
    return await sendTextInternal(selectedId, text, q, mentions, urgency, textStyles);
  };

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

  return {
    sendSingleTextChunk, sendTextInternal, handleSendText, handleSendThreadReply,
  };
}

export type SendTextModel = ReturnType<typeof useSendText>;
