import { useCallback } from "react";
import { bridge } from "../../bridge";
import {
  ATTACHMENT_AUTO_RETRY_MAX, generateStableClientId, isRetryableAttachmentSendError,
  runAttachmentSendWithAutoRetry, shouldRegenerateAttachmentClientIdOnRetry,
} from "../../utils/outboxState";
import { decodeBase64DataUrl } from "../../utils/imageNormalize";
import { mergeComposerInsertText, sanitizePngFilename } from "../../utils/miniAppBridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { DraftsModel } from "../composer/useDrafts";
import type { EditDraftModel } from "../composer/useEditDraft";
import type { AlertsModel } from "../notifications/useAlerts";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "selectedIdRef" | "serverClockOffsetMsRef">;
  replies: Pick<RepliesModel, "setReplyFocusSeq">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniAppPostSummaryReq" | "setMiniAppPostSummaryReq" | "miniAppPostSummarySending"
    | "setMiniAppPostSummarySending"
  >;
  drafts: Pick<DraftsModel, "draftsSnapshotRef">;
  editDraft: Pick<EditDraftModel, "setDraftForThread">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
}

export function usePostSummary({
  environment: { tRef },
  feedback: { showError },
  inbox: { selectedIdRef, serverClockOffsetMsRef },
  replies: { setReplyFocusSeq },
  miniSessions: {
    miniAppPostSummaryReq, setMiniAppPostSummaryReq, miniAppPostSummarySending,
    setMiniAppPostSummarySending,
  },
  drafts: { draftsSnapshotRef },
  editDraft: { setDraftForThread },
  alerts: { showSocialNotice },
}: Inputs) {
  const handleConfirmPostSummarySend = useCallback(
    async (finalText: string) => {
      if (!miniAppPostSummaryReq || miniAppPostSummarySending) return;
      const targetTid = miniAppPostSummaryReq.thread_id || selectedIdRef.current;
      if (!targetTid) return;
      setMiniAppPostSummarySending(true);
      try {
        if (miniAppPostSummaryReq.image_data_url) {
          const decoded = decodeBase64DataUrl(miniAppPostSummaryReq.image_data_url);
          if (!decoded || decoded.bytes.byteLength === 0) {
            throw new Error(tRef.current("miniAppPostImageInvalidError"));
          }
          const safeName = sanitizePngFilename(miniAppPostSummaryReq.image_filename);
          let activeClientId = generateStableClientId(
            Date.now() + serverClockOffsetMsRef.current,
          );
          const stagedUploadRef: { stageId: string | null } = { stageId: null };
          try {
            await runAttachmentSendWithAutoRetry(
              (attempt) =>
                bridge.sendRawAttachment(
                  targetTid,
                  safeName,
                  decoded.bytes,
                  finalText,
                  miniAppPostSummaryReq.image_data_url,
                  attempt,
                  undefined,
                  activeClientId,
                  stagedUploadRef,
                ),
              {
                maxRetries: ATTACHMENT_AUTO_RETRY_MAX,
                isRetryable: (err) => isRetryableAttachmentSendError(err),
                onBeforeRetry: (_retryNum, _retryMax, err) => {
                  if (shouldRegenerateAttachmentClientIdOnRetry(err)) {
                    activeClientId = generateStableClientId(
                      Date.now() + serverClockOffsetMsRef.current,
                    );
                  }
                },
              },
            );
          } finally {
            if (stagedUploadRef.stageId) {
              void bridge.abortStagedRawUpload(stagedUploadRef.stageId);
            }
          }
          setMiniAppPostSummaryReq(null);
          showSocialNotice(tRef.current("miniAppPostImageSentToast"), "info");
        } else {
          await bridge.sendText(targetTid, finalText);
          setMiniAppPostSummaryReq(null);
          showSocialNotice(tRef.current("miniAppPostSummarySentToast"), "info");
        }
      } catch (err) {
        showError(err);
      } finally {
        setMiniAppPostSummarySending(false);
      }
    },
    [miniAppPostSummaryReq, miniAppPostSummarySending, showError, showSocialNotice],
  );

  const handleInsertPostSummaryToComposer = useCallback(
    (finalText: string) => {
      if (!miniAppPostSummaryReq) return;
      const targetTid = miniAppPostSummaryReq.thread_id || selectedIdRef.current;
      if (targetTid) {
        const cur = draftsSnapshotRef.current[targetTid] ?? "";
        setDraftForThread(targetTid, mergeComposerInsertText(cur, finalText, "append"));
        setReplyFocusSeq((n) => n + 1);
      }
      setMiniAppPostSummaryReq(null);
      showSocialNotice(tRef.current("miniAppComposerInsertedToast"), "info");
    },
    [miniAppPostSummaryReq, setDraftForThread, showSocialNotice],
  );

  return {
    handleConfirmPostSummarySend, handleInsertPostSummaryToComposer,
  };
}

export type PostSummaryModel = ReturnType<typeof usePostSummary>;
