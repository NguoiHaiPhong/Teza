import { Suspense } from "react";
import { bridge } from "../../bridge";
import type { PendingAttachment } from "../../types";
import { DownloadOverlay, ScreenshotEditorModal } from "../shell/lazyWindows";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { TransfersModel } from "../media/useTransfers";
import type { OutboxModel } from "../composer/useOutbox";
import type { CaptureStateModel } from "./useCaptureState";
import type { DraftsModel } from "../composer/useDrafts";
import type { StagingModel } from "../composer/useStaging";
import type { EditDraftModel } from "../composer/useEditDraft";
import type { AlertsModel } from "../notifications/useAlerts";
import type { AttachmentDeliveryModel } from "../composer/useAttachmentDelivery";
import type { GifDeliveryModel } from "../composer/useGifDelivery";
import type { ScreenshotActionsModel } from "./useScreenshotActions";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "selectedId">;
  replies: Pick<RepliesModel, "activeThreadRootIdRef">;
  transfers: Pick<TransfersModel, "activeDownloads" | "completedDownload" | "setCompletedDownload">;
  outbox: Pick<OutboxModel, "pendingAttachmentsRef" | "outboxSeqRef">;
  captureState: Pick<CaptureStateModel,
    | "capturingScreen" | "hideWindowOnCapture" | "setHideWindowOnCapture" | "screenshotEditor"
  >;
  drafts: Pick<DraftsModel, "draftsSnapshotRef">;
  staging: Pick<StagingModel, "replacePendingAttachments" | "removePendingAttachment">;
  editDraft: EditDraftModel;
  alerts: Pick<AlertsModel, "addPendingAttachments">;
  attachmentDelivery: AttachmentDeliveryModel;
  gifDelivery: Pick<GifDeliveryModel, "closeScreenshotEditor">;
  screenshotActions: Pick<ScreenshotActionsModel,
    | "handleCaptureScreen" | "handleCaptureScreenRegion"
  >;
}

export function CaptureDialogs({
  feedback: { showError },
  lockState: { effectiveLocked },
  inbox: { selectedId },
  replies: { activeThreadRootIdRef },
  transfers: { activeDownloads, completedDownload, setCompletedDownload },
  outbox: { pendingAttachmentsRef, outboxSeqRef },
  captureState: {
    capturingScreen, hideWindowOnCapture, setHideWindowOnCapture, screenshotEditor,
  },
  drafts: { draftsSnapshotRef },
  staging: { replacePendingAttachments, removePendingAttachment },
  editDraft: { setDraftForThread },
  alerts: { addPendingAttachments },
  attachmentDelivery: { handleSendAttachment },
  gifDelivery: { closeScreenshotEditor },
  screenshotActions: { handleCaptureScreen, handleCaptureScreenRegion },
}: Inputs) {
  return (
    <>
      {screenshotEditor && (
        <Suspense fallback={null}>
          <ScreenshotEditorModal
            open
            isLocked={effectiveLocked}
            sourceUrl={screenshotEditor.sourceUrl}
            initialMode={screenshotEditor.initialMode}
            monitors={screenshotEditor.monitors}
            activeMonitorIndex={screenshotEditor.activeMonitorIndex}
            hideWindowOnCapture={hideWindowOnCapture}
            capturing={capturingScreen}
            canRecapture={screenshotEditor.canRecapture}
            onToggleHideWindow={(val) => {
              setHideWindowOnCapture(val);
              try {
                localStorage.setItem("teza.screenshotHideWindow", val ? "1" : "0");
              } catch {
              }
            }}
            onRecapture={(opts) => {
              void handleCaptureScreen({
                monitorIndex: opts.monitorIndex,
                captureAll: opts.captureAll,
              });
            }}
            onRecaptureRegion={() => {
              void handleCaptureScreenRegion({ hideWindow: hideWindowOnCapture });
            }}
            onClose={closeScreenshotEditor}
            onAttach={(att, cap) => {
              const editId = screenshotEditor.editingAttachmentId;
              const isEditingExisting =
                screenshotEditor.initialMode === "annotate" && !screenshotEditor.canRecapture;
              const withId: PendingAttachment = {
                ...att,
                id:
                  isEditingExisting && editId
                    ? editId
                    : att.id ?? `raw-${Date.now()}-${++outboxSeqRef.current}`,
              };
              if (isEditingExisting) {
                const cur = pendingAttachmentsRef.current;
                const matchIdx = editId ? cur.findIndex((item) => item.id === editId) : -1;
                if (matchIdx >= 0) {
                  replacePendingAttachments(cur.map((item, i) => (i === matchIdx ? withId : item)));
                } else if (!editId) {
                  replacePendingAttachments([...cur.filter((item) => item.memeTarget), withId]);
                } else {
                  const added = addPendingAttachments([withId]);
                  if (!added) return false;
                }
              } else {
                const added = addPendingAttachments([withId]);
                if (!added) return false;
              }
              const draftKey =
                selectedId && activeThreadRootIdRef.current
                  ? `${selectedId}:thread:${activeThreadRootIdRef.current}`
                  : selectedId;
              if (draftKey && cap.trim()) {
                const existing = draftsSnapshotRef.current[draftKey] ?? "";
                const nextDraft = existing.trim() ? `${existing}\n${cap}` : cap;
                setDraftForThread(draftKey, nextDraft);
              }
              return true;
            }}
            onSend={async (att, cap) => {
              const sent = await handleSendAttachment(att, cap, {
                rootMsgId: activeThreadRootIdRef.current ?? undefined,
              });
              const isEditingExisting =
                screenshotEditor.initialMode === "annotate" && !screenshotEditor.canRecapture;
              if (sent && isEditingExisting) {
                const editId = screenshotEditor.editingAttachmentId;
                if (editId) {
                  const idx = pendingAttachmentsRef.current.findIndex((item) => item.id === editId);
                  if (idx >= 0) {
                    removePendingAttachment(idx);
                  }
                } else {
                  replacePendingAttachments(pendingAttachmentsRef.current.filter((item) => item.memeTarget));
                }
              }
              return sent;
            }}
            onError={showError}
          />
        </Suspense>
      )}

      {!effectiveLocked && (activeDownloads.length > 0 || completedDownload !== null) && (
        <Suspense fallback={null}>
          <DownloadOverlay
            isLocked={effectiveLocked}
            activeDownloads={activeDownloads}
            completedDownload={completedDownload}
            onDismissCompleted={() => setCompletedDownload(null)}
            onOpenFile={(path) => bridge.openSavedFile(path)}
            onRevealFile={(path) => bridge.revealSavedFile(path)}
            onError={showError}
          />
        </Suspense>
      )}
    </>
  );
}
