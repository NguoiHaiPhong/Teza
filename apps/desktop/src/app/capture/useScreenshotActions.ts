import { useCallback } from "react";
import { bridge } from "../../bridge";
import { canEditDraftImage } from "../../utils/memeDraft";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { OutboxModel } from "../composer/useOutbox";
import type { PeopleModel } from "../contacts/usePeople";
import type { CaptureStateModel } from "./useCaptureState";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";

interface Inputs {
  environment: Pick<EnvironmentModel, "t" | "themeRef">;
  account: Pick<AccountModel, "myProfileRef" | "authedRef">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLockedRef">;
  inbox: Pick<InboxModel, "activeThread" | "selectedIdRef">;
  replies: Pick<RepliesModel, "activeThreadRootIdRef">;
  outbox: Pick<OutboxModel, "pendingAttachmentsRef">;
  people: Pick<PeopleModel, "contactsOpenRef">;
  captureState: Pick<CaptureStateModel,
    | "setCapturingScreen" | "hideWindowOnCapture" | "setHideWindowOnCapture"
    | "setScreenshotEditor" | "capturingScreenRef"
  >;
  layoutState: Pick<LayoutStateModel, "chatPaneVisibleRef">;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  webWindows: Pick<WebWindowsModel, "hasActiveWebAppRef" | "webAppHubOpenRef">;
}

export function useScreenshotActions({
  environment: { t, themeRef },
  account: { myProfileRef, authedRef },
  feedback: { showError },
  lockState: { effectiveLockedRef },
  inbox: { activeThread, selectedIdRef },
  replies: { activeThreadRootIdRef },
  outbox: { pendingAttachmentsRef },
  people: { contactsOpenRef },
  captureState: {
    setCapturingScreen, hideWindowOnCapture, setHideWindowOnCapture, setScreenshotEditor,
    capturingScreenRef,
  },
  layoutState: { chatPaneVisibleRef },
  assistant: { aiChatOpenRef },
  webWindows: { hasActiveWebAppRef, webAppHubOpenRef },
}: Inputs) {
  const closeScreenshotEditor = useCallback(() => {
    setScreenshotEditor((prev) => {
      if (prev?.revokeUrl) {
        URL.revokeObjectURL(prev.revokeUrl);
      }
      return null;
    });
  }, []);

  const handleCaptureScreen = async (opts?: {
    hideWindow?: boolean;
    monitorIndex?: number | null;
    captureAll?: boolean;
  }) => {
    const capturedTid = selectedIdRef.current;
    if (!authedRef.current || !capturedTid || capturingScreenRef.current) {
      return;
    }
    capturingScreenRef.current = true;
    setCapturingScreen(true);
    try {
      const cap = await bridge.captureScreen({
        hideWindow: opts?.hideWindow ?? hideWindowOnCapture,
        monitorIndex: opts?.monitorIndex ?? null,
        captureAll: opts?.captureAll ?? false,
      });
      if (!authedRef.current || selectedIdRef.current !== capturedTid) {
        return;
      }
      setScreenshotEditor((prev) => {
        if (prev?.revokeUrl) {
          URL.revokeObjectURL(prev.revokeUrl);
        }
        return {
          sourceUrl: cap.data_url,
          initialMode: "crop",
          editingAttachmentId: null,
          monitors: cap.monitors,
          activeMonitorIndex: opts?.captureAll ? null : cap.active_monitor_index,
          canRecapture: true,
        };
      });
    } catch (err) {
      if (selectedIdRef.current === capturedTid) {
        showError(t("screenshotCaptureError", { err: String(err) }));
      }
    } finally {
      capturingScreenRef.current = false;
      setCapturingScreen(false);
    }
  };

  const handleCaptureScreenRegion = async (opts?: { hideWindow?: boolean }) => {
    if (capturingScreenRef.current) {
      return;
    }
    const hideWin = opts?.hideWindow ?? hideWindowOnCapture;
    if (opts?.hideWindow !== undefined) {
      setHideWindowOnCapture(hideWin);
      try {
        localStorage.setItem("teza.screenshotHideWindow", hideWin ? "1" : "0");
      } catch {
      }
    }
    const canSendToChat =
      authedRef.current &&
      !effectiveLockedRef.current &&
      Boolean(selectedIdRef.current) &&
      chatPaneVisibleRef.current &&
      !aiChatOpenRef.current &&
      !contactsOpenRef.current &&
      !hasActiveWebAppRef.current &&
      !webAppHubOpenRef.current;

    capturingScreenRef.current = true;
    setCapturingScreen(true);
    try {
      await bridge.captureOverlayStart({
        hideWindow: hideWin,
        accountUid: authedRef.current && !effectiveLockedRef.current ? myProfileRef.current?.uid ?? null : null,
        threadId: canSendToChat ? selectedIdRef.current : null,
        rootMsgId: canSendToChat ? activeThreadRootIdRef.current : null,
        threadTitle: canSendToChat ? activeThread?.title ?? "" : "",
        theme: themeRef.current,
      });
    } catch (err) {
      showError(t("screenshotCaptureError", { err: String(err) }));
    } finally {
      capturingScreenRef.current = false;
      setCapturingScreen(false);
    }
  };

  const handleEditPendingImage = useCallback(
    async (attachmentId?: string) => {
      const list = pendingAttachmentsRef.current;
      const target = attachmentId
        ? list.find((a) => a.id === attachmentId && canEditDraftImage(a))
        : list.find(canEditDraftImage);
      if (!target) return;

      let sourceUrl = "";
      let revokeUrl: string | undefined;
      if (target.kind === "raw") {
        const existingPreview = target.previewUrl;
        const objectUrl = existingPreview ? undefined : URL.createObjectURL(target.file);
        sourceUrl = existingPreview ?? objectUrl ?? "";
        revokeUrl = objectUrl;
      } else {
        try {
          sourceUrl = await bridge.readAttachmentImageDataUrl(target.path);
        } catch (err) {
          showError(err);
          return;
        }
      }
      if (!sourceUrl) return;
      setScreenshotEditor((prev) => {
        if (prev?.revokeUrl) {
          URL.revokeObjectURL(prev.revokeUrl);
        }
        return {
          sourceUrl,
          revokeUrl,
          initialMode: "annotate",
          editingAttachmentId: target.id ?? null,
          monitors: [],
          activeMonitorIndex: null,
          canRecapture: false,
        };
      });
    },
    [showError],
  );

  return {
    closeScreenshotEditor, handleCaptureScreen, handleCaptureScreenRegion, handleEditPendingImage,
  };
}

export type ScreenshotActionsModel = ReturnType<typeof useScreenshotActions>;
