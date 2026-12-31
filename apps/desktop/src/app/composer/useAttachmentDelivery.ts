import { useCallback } from "react";
import { bridge } from "../../bridge";
import {
  matchesDraftReply, matchesMemeDestination, type DraftAttachment,
} from "../../utils/memeDraft";
import { buildTezaLocalAttachmentUrl } from "../../utils/mediaCache";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import {
  ATTACHMENT_AUTO_RETRY_MAX, findOutboxEntry, generateStableClientId, isRetryableAttachmentSendError,
  markOutboxFailed, mergeOutboxIntoMessages, removeOutboxEntry, runAttachmentSendWithAutoRetry,
  shouldRegenerateAttachmentClientIdOnRetry, updateOutboxRetryState, upsertOutboxEntry,
} from "../../utils/outboxState";
import { decodeBase64DataUrl, normalizePhotoBytesForUpload } from "../../utils/imageNormalize";
import { removeUploadProgress } from "../../utils/uploadLimits";
import {
  extractVideoMetaFromFile, extractVideoMetaFromUrl, isVideoFileName, type ExtractedVideoMeta,
} from "../../utils/videoMeta";
import type { MessageDto, PhotoAlbumBundle } from "../../types";
import { isUploadCancelledError, isRestrictedExtensionError } from "./uploadErrors";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { TransfersModel } from "../media/useTransfers";
import type { OutboxModel } from "./useOutbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { MembershipModel } from "../groups/useMembership";
import type { ViewportModel } from "../conversation/useViewport";
import type { StagingModel } from "./useStaging";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";
import type { ReplyThreadsModel } from "./useReplyThreads";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  account: Pick<AccountModel, "myProfileRef" | "authedRef">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLockedRef">;
  inbox: Pick<InboxModel,
    | "setThreads" | "setMessages" | "selectedIdRef" | "threadsRef" | "serverClockOffsetMsRef"
  >;
  replies: Pick<RepliesModel, "setReplyTo" | "replyGraphRef">;
  transfers: Pick<TransfersModel,
    | "setActiveUploads" | "cancelledUploadIdsRef" | "uploadSeqRef"
    | "setActiveAttachmentUploadIds" | "attachmentUploadQueueRef"
    | "activeAttachmentUploadIdsRef" | "handleSendAttachmentRef"
  >;
  outbox: Pick<OutboxModel,
    | "composerTargetRef" | "outboxByThreadRef" | "reconciledOutboxIdsRef" | "outboxSeqRef"
  >;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  membership: Pick<MembershipModel, "groupSendLockedRef">;
  viewport: Pick<ViewportModel, "setUnreadDividerCount" | "setUnreadWatermarkTs" | "bottomRef">;
  staging: Pick<StagingModel, "nextOptimisticTs" | "commitOutbox">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
  replyThreads: Pick<ReplyThreadsModel, "persistLocalThreadLink">;
}

export function useAttachmentDelivery({
  environment: { tRef },
  account: { myProfileRef, authedRef },
  feedback: { showError },
  lockState: { effectiveLockedRef },
  inbox: { setThreads, setMessages, selectedIdRef, threadsRef, serverClockOffsetMsRef },
  replies: { setReplyTo, replyGraphRef },
  transfers: {
    setActiveUploads, cancelledUploadIdsRef, uploadSeqRef, setActiveAttachmentUploadIds,
    attachmentUploadQueueRef, activeAttachmentUploadIdsRef, handleSendAttachmentRef,
  },
  outbox: { composerTargetRef, outboxByThreadRef, reconciledOutboxIdsRef, outboxSeqRef },
  details: { setDetailsRefreshTick },
  membership: { groupSendLockedRef },
  viewport: { setUnreadDividerCount, setUnreadWatermarkTs, bottomRef },
  staging: { nextOptimisticTs, commitOutbox },
  readReceipts: { completeMarkReadForThread },
  replyThreads: { persistLocalThreadLink },
}: Inputs) {
  const handleSendAttachment = useCallback(
    async (
      att: DraftAttachment,
      caption: string,
      opts?: {
        threadId?: string;
        rootMsgId?: string;
        clientId?: number;
        normalizedBytes?: Uint8Array;
        normalizedFileName?: string;
        album?: PhotoAlbumBundle | null;
      },
    ): Promise<MessageDto | false> => {
      const targetThreadId = opts?.threadId || selectedIdRef.current;
      if (!targetThreadId) return false;
      const { memeTarget } = att;
      if (memeTarget && (!authedRef.current || effectiveLockedRef.current || groupSendLockedRef.current ||
          !matchesMemeDestination(memeTarget, composerTargetRef.current) ||
          targetThreadId !== memeTarget.threadId ||
          !matchesDraftReply(memeTarget, opts?.rootMsgId ?? null, replyGraphRef.current?.repliesByRoot))) {
        return false;
      }
      if (!opts?.rootMsgId && (!opts?.threadId || opts.threadId === selectedIdRef.current)) {
        setReplyTo(null);
      }
      const cleanCaption = caption.trim();
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);

      const clientId =
        opts?.clientId ?? generateStableClientId(Date.now() + serverClockOffsetMsRef.current);
      const tempId = `opt-att-${Date.now()}-${++outboxSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
      const initialFileName = opts?.normalizedFileName || att.fileName;
      const isVideoAtt = !att.isImage && isVideoFileName(initialFileName);
      const ownedPreviewUrl =
        att.kind === "raw" && att.isImage ? URL.createObjectURL(att.file) : null;
      const optimistic: MessageDto = {
        msg_id: tempId,
        cli_msg_id: String(clientId),
        thread_id: targetThreadId,
        sender_id: myProfileRef.current?.uid || "me",
        sender_name: "Bạn",
        text: att.isImage
          ? cleanCaption || "[Hình ảnh]"
          : isVideoAtt
            ? cleanCaption || `[Video] ${initialFileName}`
            : cleanCaption
              ? `[Tập tin] ${initialFileName}\n${cleanCaption}`
              : `[Tập tin] ${initialFileName}`,
        msg_type: att.isImage ? "chat.photo" : isVideoAtt ? "chat.video" : "chat.file",
        ts: nextOptimisticTs(targetThreadId),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: ownedPreviewUrl,
        attachment_name: initialFileName,
        send_status: "sending",
        group_layout_id: opts?.album?.group_layout_id ?? null,
      };

      commitOutbox(
        upsertOutboxEntry(outboxByThreadRef.current, {
          msg: optimistic,
          clientId,
          attachment: {
            att,
            caption,
            ownedPreviewUrl,
            rootMsgId: opts?.rootMsgId,
            normalizedBytes: opts?.normalizedBytes,
            normalizedFileName: opts?.normalizedFileName,
            album: opts?.album ?? null,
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
          const uploadId = `up-${Date.now()}-${++uploadSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
          const stagedUploadRef: { stageId: string | null } = { stageId: null };
          let uploadSucceeded = false;
          activeAttachmentUploadIdsRef.current.add(tempId);
          setActiveAttachmentUploadIds((prev) => {
            const next = new Set(prev);
            next.add(tempId);
            return next;
          });
          try {
            let activeClientId = clientId;
            let cachedRawBytes: Uint8Array | null = opts?.normalizedBytes ?? null;
            let effectiveFileName = opts?.normalizedFileName || att.fileName;
            let extractedVideoMeta: ExtractedVideoMeta | null = null;
            if (isVideoAtt) {
              try {
                if (att.kind === "raw") {
                  extractedVideoMeta = await extractVideoMetaFromFile(att.file);
                } else if (att.kind === "path") {
                  const localUrl = await buildTezaLocalAttachmentUrl(att.path);
                  if (localUrl) {
                    extractedVideoMeta = await extractVideoMetaFromUrl(localUrl);
                  }
                }
              } catch {
                extractedVideoMeta = null;
              }
              if (
                !authedRef.current ||
                reconciledOutboxIdsRef.current.has(tempId) ||
                !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
              ) {
                return;
              }
            }
            if (att.kind === "raw" && !cachedRawBytes) {
              if (
                att.isImage &&
                !att.skipNormalize &&
                att.sizeBytes > 0 &&
                att.sizeBytes <= 25 * 1024 * 1024
              ) {
                const rawBytes = new Uint8Array(await att.file.arrayBuffer());
                const prepared = await normalizePhotoBytesForUpload(
                  rawBytes,
                  att.fileName,
                  att.file.type,
                );
                cachedRawBytes = prepared.bytes;
                effectiveFileName = prepared.fileName;
              } else {
                effectiveFileName = att.fileName;
              }
              if (
                !authedRef.current ||
                reconciledOutboxIdsRef.current.has(tempId) ||
                !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
              ) {
                return;
              }
              const curEntry = findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId);
              if (curEntry?.attachment && cachedRawBytes) {
                commitOutbox(
                  upsertOutboxEntry(outboxByThreadRef.current, {
                    ...curEntry,
                    msg: {
                      ...curEntry.msg,
                      attachment_name: effectiveFileName,
                    },
                    attachment: {
                      ...curEntry.attachment,
                      normalizedBytes: cachedRawBytes,
                      normalizedFileName: effectiveFileName,
                    },
                  }),
                );
              }
            } else if (
              att.kind === "path" &&
              att.isImage &&
              !att.skipNormalize &&
              !cachedRawBytes &&
              !/\.gif$/i.test(att.fileName) &&
              att.sizeBytes > 0 &&
              att.sizeBytes <= 25 * 1024 * 1024
            ) {
              try {
                const dataUrl = await bridge.readAttachmentImageDataUrl(att.path);
                const decoded = decodeBase64DataUrl(dataUrl);
                if (decoded && decoded.bytes.byteLength > 0) {
                  const prepared = await normalizePhotoBytesForUpload(
                    decoded.bytes,
                    att.fileName,
                    decoded.mimeType,
                  );
                  if (prepared.normalized) {
                    cachedRawBytes = prepared.bytes;
                    effectiveFileName = prepared.fileName;
                    const curEntry = findOutboxEntry(
                      outboxByThreadRef.current,
                      tempId,
                      targetThreadId,
                    );
                    if (curEntry?.attachment) {
                      commitOutbox(
                        upsertOutboxEntry(outboxByThreadRef.current, {
                          ...curEntry,
                          msg: {
                            ...curEntry.msg,
                            attachment_name: effectiveFileName,
                          },
                          attachment: {
                            ...curEntry.attachment,
                            normalizedBytes: cachedRawBytes,
                            normalizedFileName: effectiveFileName,
                          },
                        }),
                      );
                    }
                  }
                }
              } catch {
              }
              if (
                !authedRef.current ||
                reconciledOutboxIdsRef.current.has(tempId) ||
                !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
              ) {
                return;
              }
            }
            const msg = await runAttachmentSendWithAutoRetry(
              async (attempt) => {
                if (memeTarget && (!authedRef.current || effectiveLockedRef.current ||
                    composerTargetRef.current.accountUid !== memeTarget.accountUid)) {
                  throw new Error(tRef.current("sendErrorFallback"));
                }
                if (att.kind === "path" && !cachedRawBytes) {
                  if (isVideoAtt) {
                    return bridge.sendVideo(targetThreadId, att.path, caption, {
                      durationMs:
                        extractedVideoMeta && extractedVideoMeta.durationMs > 0
                          ? extractedVideoMeta.durationMs
                          : undefined,
                      width:
                        extractedVideoMeta && extractedVideoMeta.width > 0
                          ? extractedVideoMeta.width
                          : undefined,
                      height:
                        extractedVideoMeta && extractedVideoMeta.height > 0
                          ? extractedVideoMeta.height
                          : undefined,
                      thumbBase64: extractedVideoMeta?.thumbBase64 ?? null,
                      uploadId,
                      clientId: activeClientId,
                    });
                  }
                  return bridge.sendAttachmentPath(
                    targetThreadId,
                    att.path,
                    caption,
                    attempt,
                    uploadId,
                    activeClientId,
                    opts?.album ?? null,
                    att.captureAccountEpoch,
                  );
                }
                return bridge.sendRawAttachment(
                  targetThreadId,
                  effectiveFileName,
                  cachedRawBytes ?? (att.kind === "raw" ? att.file : new Uint8Array(0)),
                  caption,
                  ownedPreviewUrl,
                  attempt,
                  uploadId,
                  activeClientId,
                  stagedUploadRef,
                  opts?.album ?? null,
                  isVideoAtt ? extractedVideoMeta : null,
                );
              },
              {
                maxRetries: ATTACHMENT_AUTO_RETRY_MAX,
                isRetryable: (err) =>
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  !cancelledUploadIdsRef.current.has(uploadId) &&
                  !isUploadCancelledError(err) &&
                  !isRestrictedExtensionError(err) &&
                  isRetryableAttachmentSendError(err),
                shouldContinue: () =>
                  authedRef.current &&
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  !cancelledUploadIdsRef.current.has(uploadId) &&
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
            uploadSucceeded = true;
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
              if (ownedPreviewUrl && msg.attachment_url !== ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
            const removedRes = removeOutboxEntry(
              outboxByThreadRef.current,
              tempId,
              targetThreadId,
            );
            commitOutbox(removedRes.next);
            if (!removedRes.removed) {
              if (ownedPreviewUrl && msg.attachment_url !== ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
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
            if (ownedPreviewUrl && msg.attachment_url !== ownedPreviewUrl) {
              window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
            }
          } catch (err) {
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) => prev.filter((m) => m.msg_id !== tempId));
              }
              if (ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
            const wasCancelled =
              cancelledUploadIdsRef.current.has(uploadId) ||
              isUploadCancelledError(err);
            if (wasCancelled) {
              const removedRes = removeOutboxEntry(
                outboxByThreadRef.current,
                tempId,
                targetThreadId,
              );
              commitOutbox(removedRes.next);
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) => prev.filter((m) => m.msg_id !== tempId));
              }
              if (ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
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
            if (!uploadSucceeded && stagedUploadRef.stageId) {
              const sid = stagedUploadRef.stageId;
              stagedUploadRef.stageId = null;
              void bridge.abortStagedRawUpload(sid);
            }
            cancelledUploadIdsRef.current.delete(uploadId);
            setActiveUploads((prev) => removeUploadProgress(prev, uploadId));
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

  handleSendAttachmentRef.current = handleSendAttachment;

  return {
    handleSendAttachment,
  };
}

export type AttachmentDeliveryModel = ReturnType<typeof useAttachmentDelivery>;
