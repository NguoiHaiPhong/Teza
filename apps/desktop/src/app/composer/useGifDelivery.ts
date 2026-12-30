import { useCallback } from "react";
import { bridge } from "../../bridge";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import {
  ATTACHMENT_AUTO_RETRY_MAX, findOutboxEntry, generateStableClientId, isRetryableAttachmentError,
  markOutboxFailed, mergeOutboxIntoMessages, removeOutboxEntry, runAttachmentSendWithAutoRetry,
  shouldRegenerateAttachmentClientIdOnRetry, updateOutboxRetryState, upsertOutboxEntry,
} from "../../utils/outboxState";
import type { MessageDto, GifItem } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { TransfersModel } from "../media/useTransfers";
import type { OutboxModel } from "./useOutbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { CaptureStateModel } from "../capture/useCaptureState";
import type { ViewportModel } from "../conversation/useViewport";
import type { StagingModel } from "./useStaging";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";
import type { ReplyThreadsModel } from "./useReplyThreads";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  account: Pick<AccountModel, "myProfileRef" | "authedRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel,
    | "setThreads" | "setMessages" | "selectedIdRef" | "threadsRef" | "serverClockOffsetMsRef"
  >;
  replies: Pick<RepliesModel, "setReplyTo">;
  transfers: Pick<TransfersModel,
    | "setActiveAttachmentUploadIds" | "attachmentUploadQueueRef"
    | "activeAttachmentUploadIdsRef" | "handleSendGifRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef" | "reconciledOutboxIdsRef" | "outboxSeqRef">;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  captureState: Pick<CaptureStateModel, "setScreenshotEditor">;
  viewport: Pick<ViewportModel, "setUnreadDividerCount" | "setUnreadWatermarkTs" | "bottomRef">;
  staging: Pick<StagingModel, "nextOptimisticTs" | "commitOutbox">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
  replyThreads: Pick<ReplyThreadsModel, "persistLocalThreadLink">;
}

export function useGifDelivery({
  environment: { tRef },
  account: { myProfileRef, authedRef },
  feedback: { showError },
  inbox: { setThreads, setMessages, selectedIdRef, threadsRef, serverClockOffsetMsRef },
  replies: { setReplyTo },
  transfers: {
    setActiveAttachmentUploadIds, attachmentUploadQueueRef, activeAttachmentUploadIdsRef,
    handleSendGifRef,
  },
  outbox: { outboxByThreadRef, reconciledOutboxIdsRef, outboxSeqRef },
  details: { setDetailsRefreshTick },
  captureState: { setScreenshotEditor },
  viewport: { setUnreadDividerCount, setUnreadWatermarkTs, bottomRef },
  staging: { nextOptimisticTs, commitOutbox },
  readReceipts: { completeMarkReadForThread },
  replyThreads: { persistLocalThreadLink },
}: Inputs) {
  const handleSendGif = useCallback(
    async (
      gif: GifItem,
      opts?: { threadId?: string; rootMsgId?: string; clientId?: number },
    ): Promise<MessageDto | false> => {
      const targetThreadId = opts?.threadId || selectedIdRef.current;
      if (!targetThreadId) return false;
      setReplyTo(null);
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);

      const clientId =
        opts?.clientId ?? generateStableClientId(Date.now() + serverClockOffsetMsRef.current);
      const tempId = `opt-gif-${Date.now()}-${++outboxSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
      const optimistic: MessageDto = {
        msg_id: tempId,
        cli_msg_id: String(clientId),
        thread_id: targetThreadId,
        sender_id: myProfileRef.current?.uid || "me",
        sender_name: "Bạn",
        text: "[Ảnh GIF]",
        msg_type: "chat.gif",
        ts: nextOptimisticTs(targetThreadId),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: gif.preview_url || gif.url,
        attachment_name: `${gif.id || "teza-gif"}.gif`,
        send_status: "sending",
      };

      commitOutbox(
        upsertOutboxEntry(outboxByThreadRef.current, {
          msg: optimistic,
          clientId,
          gif: {
            item: gif,
            rootMsgId: opts?.rootMsgId,
          },
        }),
      );
      if (opts?.rootMsgId) {
        persistLocalThreadLink(tempId, opts.rootMsgId);
      }
      if (selectedIdRef.current === targetThreadId) {
        setMessages((prev) => upsertMsg(prev, optimistic));
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 24);
      }
      setThreads((prev) => bumpThreadList(prev, optimistic, false));

      const prevQueue = attachmentUploadQueueRef.current.get(targetThreadId) ?? Promise.resolve();
      const uploadTask = prevQueue
        .catch(() => undefined)
        .then(async () => {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          if (
            !authedRef.current ||
            reconciledOutboxIdsRef.current.has(tempId) ||
            !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
          ) {
            return;
          }
          activeAttachmentUploadIdsRef.current.add(tempId);
          setActiveAttachmentUploadIds((prev) => {
            const next = new Set(prev);
            next.add(tempId);
            return next;
          });
          try {
            let activeClientId = clientId;
            const msg = await runAttachmentSendWithAutoRetry(
              async (attempt) => bridge.sendGif(targetThreadId, gif, "", attempt, activeClientId),
              {
                maxRetries: ATTACHMENT_AUTO_RETRY_MAX,
                isRetryable: (err) =>
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  isRetryableAttachmentError(err),
                shouldContinue: () =>
                  authedRef.current &&
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  Boolean(findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)),
                onBeforeRetry: (retryNumber, retryMax, err) => {
                  if (shouldRegenerateAttachmentClientIdOnRetry(err)) {
                    activeClientId = generateStableClientId(
                      Date.now() + serverClockOffsetMsRef.current,
                    );
                    const curEntry = findOutboxEntry(
                      outboxByThreadRef.current,
                      tempId,
                      targetThreadId,
                    );
                    if (curEntry) {
                      commitOutbox(
                        upsertOutboxEntry(outboxByThreadRef.current, {
                          ...curEntry,
                          clientId: activeClientId,
                          msg: {
                            ...curEntry.msg,
                            cli_msg_id: String(activeClientId),
                          },
                        }),
                      );
                    }
                  }
                  const { next, updated } = updateOutboxRetryState(
                    outboxByThreadRef.current,
                    targetThreadId,
                    tempId,
                    retryNumber,
                    retryMax,
                  );
                  if (!updated) return;
                  commitOutbox(next);
                  if (selectedIdRef.current === targetThreadId) {
                    const retryMsg = updated.msg;
                    setMessages((prev) =>
                      prev.some((m) => m.msg_id === tempId)
                        ? prev.map((m) => (m.msg_id === tempId ? retryMsg : m))
                        : upsertMsg(prev, retryMsg),
                    );
                  }
                },
              },
            );
            if (!authedRef.current) return;
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) =>
                  mergeOutboxIntoMessages(
                    targetThreadId,
                    upsertMsg(
                      prev.filter((m) => m.msg_id !== tempId),
                      msg,
                    ),
                    outboxByThreadRef.current,
                  ),
                );
              }
              return;
            }
            const removedRes = removeOutboxEntry(
              outboxByThreadRef.current,
              tempId,
              targetThreadId,
            );
            commitOutbox(removedRes.next);
            if (!removedRes.removed) return;
            if (opts?.rootMsgId) {
              persistLocalThreadLink(msg.msg_id, opts.rootMsgId, tempId);
            }
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                mergeOutboxIntoMessages(
                  targetThreadId,
                  upsertMsg(
                    prev.filter((m) => m.msg_id !== tempId),
                    msg,
                  ),
                  outboxByThreadRef.current,
                ),
              );
              setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
            }
            setThreads((prev) => bumpThreadList(prev, msg, false));
            setDetailsRefreshTick((n) => n + 1);
          } catch (err) {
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
            if (!updated) return;
            commitOutbox(next);
            const failedMsg = updated.msg;
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                prev.some((m) => m.msg_id === tempId)
                  ? prev.map((m) => (m.msg_id === tempId ? failedMsg : m))
                  : upsertMsg(prev, failedMsg),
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
          } finally {
            activeAttachmentUploadIdsRef.current.delete(tempId);
            setActiveAttachmentUploadIds((prev) => {
              if (!prev.has(tempId)) return prev;
              const next = new Set(prev);
              next.delete(tempId);
              return next;
            });
          }
        })
        .finally(() => {
          if (attachmentUploadQueueRef.current.get(targetThreadId) === uploadTask) {
            attachmentUploadQueueRef.current.delete(targetThreadId);
          }
        });
      attachmentUploadQueueRef.current.set(targetThreadId, uploadTask);
      return optimistic;
    },
    [commitOutbox, completeMarkReadForThread, nextOptimisticTs, persistLocalThreadLink, showError],
  );

  handleSendGifRef.current = handleSendGif;

  const closeScreenshotEditor = useCallback(() => {
    setScreenshotEditor((prev) => {
      if (prev?.revokeUrl) {
        URL.revokeObjectURL(prev.revokeUrl);
      }
      return null;
    });
  }, []);

  return {
    handleSendGif, closeScreenshotEditor,
  };
}

export type GifDeliveryModel = ReturnType<typeof useGifDelivery>;
