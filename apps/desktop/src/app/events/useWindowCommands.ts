import { useEffect } from "react";
import { bridge, isTauri } from "../../bridge";
import { buildTezaLocalAttachmentUrl } from "../../utils/mediaCache";
import {
  collectAllOutboxEntries, collectRevocableAttachmentUrls, isRevocableBlobUrl,
} from "../../utils/outboxState";
import { buildScreenshotFileName } from "../../utils/screenshotEditor";
import type { PendingAttachment } from "../../types";
import { mergeComposerInsertText } from "../../utils/miniAppBridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { TransfersModel } from "../media/useTransfers";
import type { OutboxModel } from "../composer/useOutbox";
import type { PeopleModel } from "../contacts/usePeople";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { CaptureStateModel } from "../capture/useCaptureState";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { DraftsModel } from "../composer/useDrafts";
import type { StagingModel } from "../composer/useStaging";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { EditDraftModel } from "../composer/useEditDraft";
import type { AlertsModel } from "../notifications/useAlerts";
import type { WebAppSelectionModel } from "../webapps/useWebAppSelection";

interface Inputs {
  environment: Pick<EnvironmentModel, "theme" | "tRef">;
  account: Pick<AccountModel, "authed" | "myProfile" | "myProfileRef" | "authedRef">;
  lockState: Pick<LockStateModel, "effectiveLockedRef" | "effectiveLocked">;
  inbox: Pick<InboxModel, "selectedId" | "activeThread" | "selectedIdRef">;
  replies: Pick<RepliesModel, "setReplyFocusSeq" | "activeThreadRootId" | "activeThreadRootIdRef">;
  transfers: Pick<TransfersModel, "handleSendAttachmentRef">;
  outbox: Pick<OutboxModel, "pendingAttachmentsRef" | "outboxByThreadRef">;
  people: Pick<PeopleModel, "contactsOpen">;
  shareDialogs: Pick<ShareDialogsModel, "setForwardMessages" | "setForwardCaptureAttachment">;
  captureState: Pick<CaptureStateModel, "setCaptureHotkeys" | "screenshotEditorRef">;
  assistant: Pick<AssistantModel, "aiChatOpen">;
  webWindows: Pick<WebWindowsModel, "webAppHubOpen">;
  drafts: Pick<DraftsModel, "draftsSnapshotRef">;
  staging: Pick<StagingModel, "clearReconciledOutboxTracking" | "addPendingAttachments">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "chatPaneVisible">;
  editDraft: Pick<EditDraftModel, "setDraftForThread">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  webAppSelection: Pick<WebAppSelectionModel, "activeWebApp">;
}

export function useWindowCommands({
  environment: { theme, tRef },
  account: { authed, myProfile, myProfileRef, authedRef },
  lockState: { effectiveLockedRef, effectiveLocked },
  inbox: { selectedId, activeThread, selectedIdRef },
  replies: { setReplyFocusSeq, activeThreadRootId, activeThreadRootIdRef },
  transfers: { handleSendAttachmentRef },
  outbox: { pendingAttachmentsRef, outboxByThreadRef },
  people: { contactsOpen },
  shareDialogs: { setForwardMessages, setForwardCaptureAttachment },
  captureState: { setCaptureHotkeys, screenshotEditorRef },
  assistant: { aiChatOpen },
  webWindows: { webAppHubOpen },
  drafts: { draftsSnapshotRef },
  staging: { clearReconciledOutboxTracking, addPendingAttachments },
  responsiveLayout: { chatPaneVisible },
  editDraft: { setDraftForThread },
  alerts: { showSocialNotice },
  webAppSelection: { activeWebApp },
}: Inputs) {
  useEffect(() => {
    if (!isTauri()) return;
    const syncActiveCaptureChat = () => {
      if (!document.hasFocus()) return;
      const canSend =
        authed &&
        !effectiveLocked &&
        Boolean(selectedId) &&
        chatPaneVisible &&
        !aiChatOpen &&
        !contactsOpen &&
        !activeWebApp &&
        !webAppHubOpen;
      void bridge
        .captureSetActiveChat({
          threadId: canSend ? selectedId : null,
          threadTitle: canSend ? (activeThread?.title ?? "") : "",
          theme,
          rootMsgId: canSend ? activeThreadRootId : null,
          accountUid: authed && !effectiveLocked ? myProfile?.uid ?? null : null,
        })
        .catch(() => undefined);
    };
    syncActiveCaptureChat();
    window.addEventListener("focus", syncActiveCaptureChat);
    return () => {
      window.removeEventListener("focus", syncActiveCaptureChat);
    };
  }, [
    myProfile?.uid,
    activeThreadRootId,
    authed,
    effectiveLocked,
    selectedId,
    activeThread?.title,
    chatPaneVisible,
    aiChatOpen,
    contactsOpen,
    activeWebApp,
    webAppHubOpen,
    theme,
  ]);

  useEffect(() => {
    if (!isTauri()) return;
    const controller = new AbortController();
    const { signal } = controller;
    void bridge
      .onCaptureOverlayResult(signal, (ev) => {
        if (ev.action === "cancel") return;
        if (ev.action === "copy") {
          showSocialNotice(tRef.current("screenshotCopiedNotice"), "info");
          return;
        }
        if (ev.action === "save") {
          showSocialNotice(tRef.current("screenshotSavedNotice"), "success");
          return;
        }
        if (ev.action === "pin") {
          showSocialNotice(tRef.current("capturePinnedNotice"), "info");
          return;
        }

        const isCurrentCapture = () =>
          !signal.aborted &&
          authedRef.current &&
          !effectiveLockedRef.current &&
          Boolean(ev.account_uid) &&
          ev.account_uid === myProfileRef.current?.uid;
        if (!isCurrentCapture()) return;

        if (ev.action === "forward" && ev.file_path) {
          const filePath = ev.file_path;
          void buildTezaLocalAttachmentUrl(filePath)
            .catch(() => null)
            .then((previewUrl) => {
              if (!isCurrentCapture()) return;
              const attachment: PendingAttachment = {
                id: `capture-${ev.session_id}`,
                kind: "path",
                captureAccountEpoch: ev.account_epoch,
                path: filePath,
                fileName: ev.file_name || buildScreenshotFileName(new Date(), "jpg"),
                sizeBytes: ev.size_bytes ?? 0,
                isImage: true,
                previewUrl,
                skipNormalize: true,
              };
              setForwardMessages([]);
              setForwardCaptureAttachment({
                attachment,
                width: ev.width,
                height: ev.height,
              });
            });
          return;
        }

        const targetTid = ev.target_thread_id;
        if (!targetTid) return;

        if (ev.action === "ocr_insert") {
          const text = (ev.ocr_text ?? "").trim();
          if (!text) return;
          const draftKey = ev.root_msg_id ? `${targetTid}:thread:${ev.root_msg_id}` : targetTid;
          const cur = draftsSnapshotRef.current[draftKey] ?? "";
          setDraftForThread(draftKey, mergeComposerInsertText(cur, text, "append"));
          setReplyFocusSeq((n) => n + 1);
          showSocialNotice(tRef.current("miniAppComposerInsertedToast"), "info");
          return;
        }

        if ((ev.action === "attach" || ev.action === "send") && ev.file_path) {
          const filePath = ev.file_path;
          void buildTezaLocalAttachmentUrl(filePath)
            .catch(() => null)
            .then(async (previewUrl) => {
              if (!isCurrentCapture()) return;
              const attachment: PendingAttachment = {
                id: `capture-${ev.session_id}`,
                kind: "path",
                captureAccountEpoch: ev.account_epoch,
                path: filePath,
                fileName: ev.file_name || buildScreenshotFileName(new Date(), "jpg"),
                sizeBytes: ev.size_bytes ?? 0,
                isImage: true,
                previewUrl,
                skipNormalize: true,
              };
              if (ev.action === "attach") {
                if (selectedIdRef.current !== targetTid || activeThreadRootIdRef.current !== ev.root_msg_id) return;
                addPendingAttachments([attachment]);
                setReplyFocusSeq((n) => n + 1);
                return;
              }
              await handleSendAttachmentRef.current(attachment, ev.caption ?? "", {
                threadId: targetTid,
                rootMsgId: ev.root_msg_id ?? undefined,
              });
            });
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [addPendingAttachments, setDraftForThread, showSocialNotice]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    void bridge
      .captureGetHotkeys()
      .then((st) => {
        if (!disposed) {
          setCaptureHotkeys(st);
        }
      })
      .catch(() => undefined);
    void bridge
      .onCaptureHotkeysUpdated((st) => {
        if (!disposed) {
          setCaptureHotkeys(st);
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenFn = fn;
        }
      });
    return () => {
      disposed = true;
      unlistenFn?.();
    };
  }, []);

  useEffect(() => {
    return () => {
      for (const url of collectRevocableAttachmentUrls(pendingAttachmentsRef.current)) {
        URL.revokeObjectURL(url);
      }
      if (screenshotEditorRef.current?.revokeUrl) {
        URL.revokeObjectURL(screenshotEditorRef.current.revokeUrl);
      }
      for (const entry of collectAllOutboxEntries(outboxByThreadRef.current)) {
        if (isRevocableBlobUrl(entry.attachment?.ownedPreviewUrl)) {
          URL.revokeObjectURL(entry.attachment.ownedPreviewUrl);
        }
      }
      clearReconciledOutboxTracking();
      outboxByThreadRef.current = {};
    };
  }, []);
}
