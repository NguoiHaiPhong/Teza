import { Suspense } from "react";
import { bridge } from "../../bridge";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import { ForwardModal } from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { TransfersModel } from "../media/useTransfers";
import type { DetailsModel } from "../drawer/useDetails";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ActionsStateModel } from "./useActionsState";
import type { ViewportModel } from "../conversation/useViewport";
import type { AlertsModel } from "../notifications/useAlerts";
import type { ThreadFiltersModel } from "../sidebar/useThreadFilters";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "setThreads" | "selectedId" | "setMessages" | "selectedIdRef">;
  transfers: Pick<TransfersModel, "handleSendAttachmentRef">;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  shareDialogs: Pick<ShareDialogsModel,
    | "forwardMessages" | "setForwardMessages" | "forwardCaptureAttachment"
    | "setForwardCaptureAttachment"
  >;
  actionsState: Pick<ActionsStateModel, "setSelectMode" | "setSelectedMsgIds">;
  viewport: Pick<ViewportModel, "bottomRef">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  threadFilters: Pick<ThreadFiltersModel, "nonHiddenThreads">;
}

export function ForwardingDialog({
  environment: { tRef },
  feedback: { showError },
  lockState: { effectiveLocked },
  inbox: { setThreads, selectedId, setMessages, selectedIdRef },
  transfers: { handleSendAttachmentRef },
  details: { setDetailsRefreshTick },
  shareDialogs: {
    forwardMessages, setForwardMessages, forwardCaptureAttachment, setForwardCaptureAttachment,
  },
  actionsState: { setSelectMode, setSelectedMsgIds },
  viewport: { bottomRef },
  alerts: { showSocialNotice },
  threadFilters: { nonHiddenThreads },
}: Inputs) {
  return (
    <>
      {(forwardMessages.length > 0 || forwardCaptureAttachment !== null) && (
        <Suspense fallback={null}>
          <ForwardModal
            messages={forwardMessages}
            captureAttachment={forwardCaptureAttachment}
            threads={nonHiddenThreads}
            isLocked={effectiveLocked}
            onClose={() => {
              setForwardMessages([]);
              setForwardCaptureAttachment(null);
            }}
            onSendAttachmentTo={async (targetThreadIds, attachment, caption) => {
              try {
                let sentCount = 0;
                let lastErr: unknown = null;
                for (const targetThreadId of targetThreadIds) {
                  try {
                    const sent = await handleSendAttachmentRef.current(attachment, caption, {
                      threadId: targetThreadId,
                    });
                    if (sent) {
                      sentCount += 1;
                    }
                  } catch (err) {
                    lastErr = err;
                  }
                }
                if (sentCount === 0) {
                  throw lastErr ?? new Error("Gửi ảnh chụp màn hình thất bại");
                }
                showSocialNotice(
                  tRef.current("forwardSuccessToast", { count: sentCount }),
                  "success",
                );
                if (lastErr && sentCount < targetThreadIds.length) {
                  showError(lastErr);
                }
                return true;
              } catch (err) {
                showError(err);
                return false;
              }
            }}
            onForwardTo={async (targetThreadIds, msgs) => {
              try {
                let forwardedCount = 0;
                const succeededTargets = new Set<string>();
                let refreshedActive = false;
                let lastForwardErr: unknown = null;
                if (targetThreadIds.length > 1) {
                  for (const msg of msgs) {
                    if (msg.is_recalled) continue;
                    const srcTid = msg.thread_id || selectedIdRef.current || selectedId || "";
                    const batchSucceededTids = new Set<string>();
                    try {
                      const batchSent = await bridge.forwardMessageBatch(
                        srcTid,
                        msg.msg_id,
                        targetThreadIds,
                      );
                      for (const sent of batchSent) {
                        batchSucceededTids.add(sent.thread_id);
                        succeededTargets.add(sent.thread_id);
                        forwardedCount += 1;
                        setThreads((prev) => bumpThreadList(prev, sent, false));
                        if (sent.thread_id === selectedIdRef.current) {
                          setMessages((prev) => upsertMsg(prev, sent));
                          refreshedActive = true;
                        }
                      }
                    } catch (err) {
                      lastForwardErr = err;
                    }
                    const missingTargets = targetThreadIds.filter(
                      (tid) => !batchSucceededTids.has(tid),
                    );
                    for (const targetThreadId of missingTargets) {
                      try {
                        const sent = await bridge.forwardMessage(srcTid, msg.msg_id, targetThreadId, {
                          text: msg.text,
                          msgType: msg.msg_type,
                          attachmentUrl: msg.attachment_url,
                          attachmentName: msg.attachment_name,
                        });
                        succeededTargets.add(targetThreadId);
                        forwardedCount += 1;
                        setThreads((prev) => bumpThreadList(prev, sent, false));
                        if (targetThreadId === selectedIdRef.current) {
                          setMessages((prev) => upsertMsg(prev, sent));
                          refreshedActive = true;
                        }
                      } catch (err) {
                        lastForwardErr = err;
                      }
                    }
                  }
                } else {
                  for (const targetThreadId of targetThreadIds) {
                    let forwardedAnyForTarget = false;
                    for (const msg of msgs) {
                      if (msg.is_recalled) continue;
                      const sent = await bridge.forwardMessage(
                        msg.thread_id || selectedIdRef.current || selectedId || "",
                        msg.msg_id,
                        targetThreadId,
                        {
                          text: msg.text,
                          msgType: msg.msg_type,
                          attachmentUrl: msg.attachment_url,
                          attachmentName: msg.attachment_name,
                        },
                      );
                      forwardedAnyForTarget = true;
                      succeededTargets.add(targetThreadId);
                      forwardedCount += 1;
                      setThreads((prev) => bumpThreadList(prev, sent, false));
                      if (targetThreadId === selectedIdRef.current) {
                        setMessages((prev) => upsertMsg(prev, sent));
                      }
                    }
                    if (forwardedAnyForTarget && targetThreadId === selectedIdRef.current) {
                      refreshedActive = true;
                    }
                  }
                }
                if (forwardedCount === 0) {
                  throw lastForwardErr ?? new Error("Chuyển tiếp tin nhắn thất bại");
                }
                if (refreshedActive) {
                  setDetailsRefreshTick((n) => n + 1);
                  setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
                }
                setSelectMode(false);
                setSelectedMsgIds(new Set());
                showSocialNotice(
                  tRef.current("forwardSuccessToast", {
                    count: Math.max(1, succeededTargets.size),
                  }),
                  "success",
                );
                if (lastForwardErr && succeededTargets.size < targetThreadIds.length) {
                  showError(lastForwardErr);
                }
                return true;
              } catch (err) {
                showError(err);
                return false;
              }
            }}
          />
        </Suspense>
      )}
    </>
  );
}
