import { useOlderHistory } from "../../features/conversation";
import { useEffect } from "react";
import { type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { bridge, isTauri } from "../../bridge";
import { parseFolderTooLargeError } from "../../utils/mediaCache";
import type { PendingAttachment } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "./useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "./useViewport";
import type { AssistantModel } from "../ai/useAssistant";
import type { AlertsModel } from "../notifications/useAlerts";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  account: Pick<AccountModel, "authed" | "myProfile">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "isLockedRef">;
  inbox: Pick<InboxModel,
    | "selectedId" | "messages" | "setMessages" | "hasMoreHistory" | "setHasMoreHistory"
    | "selectedIdRef"
  >;
  outbox: Pick<OutboxModel, "outboxSeqRef">;
  shareDialogs: Pick<ShareDialogsModel,
    | "setLanShareModalOpen" | "setLanShareInitialMode" | "setLanShareInitialPaths"
  >;
  layoutState: Pick<LayoutStateModel, "setDragHover">;
  viewport: Pick<ViewportModel,
    | "virtualTimelineRef" | "scrollContainerRef" | "messagesContentRef" | "stickToBottomRef"
    | "lastProgrammaticScrollAtRef"
  >;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  alerts: Pick<AlertsModel, "addPendingAttachments">;
}

export function useWindowEvents({
  environment: { tRef },
  account: { authed, myProfile },
  feedback: { showError },
  lockState: { isLockedRef },
  inbox: {
    selectedId, messages, setMessages, hasMoreHistory, setHasMoreHistory, selectedIdRef,
  },
  outbox: { outboxSeqRef },
  shareDialogs: { setLanShareModalOpen, setLanShareInitialMode, setLanShareInitialPaths },
  layoutState: { setDragHover },
  viewport: {
    virtualTimelineRef, scrollContainerRef, messagesContentRef, stickToBottomRef,
    lastProgrammaticScrollAtRef,
  },
  assistant: { aiChatOpenRef },
  alerts: { addPendingAttachments },
}: Inputs) {
  useEffect(() => {
    if (!authed || !isTauri()) return;
    let active = true;
    let unlisten: UnlistenFn | undefined;
    void getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (!active) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragHover(true);
          return;
        }
        if (payload.type === "leave") {
          setDragHover(false);
          return;
        }
        if (payload.type !== "drop") return;
        setDragHover(false);
        const paths = payload.paths ?? [];
        if (paths.length === 0) return;
        const dropThreadId = selectedIdRef.current;
        if (!dropThreadId || isLockedRef.current || aiChatOpenRef.current) return;
        const staged: PendingAttachment[] = [];
        const oversizedFolders: Array<{
          folderPath: string;
          folderName: string;
          actualBytes: number;
          limitBytes: number;
        }> = [];
        let firstErr: unknown = null;
        for (const p of paths) {
          try {
            const meta = await bridge.inspectAttachmentPath(p);
            if (!active || selectedIdRef.current !== dropThreadId) return;
            staged.push({
              id: `path-${Date.now()}-${++outboxSeqRef.current}`,
              kind: "path",
              path: meta.path,
              fileName: meta.file_name,
              sizeBytes: meta.size_bytes,
              isImage: meta.is_image,
            });
          } catch (err) {
            const tooLarge = parseFolderTooLargeError(err);
            if (tooLarge) {
              oversizedFolders.push(tooLarge);
            } else if (firstErr === null) {
              firstErr = err;
            }
          }
        }
        if (!active || selectedIdRef.current !== dropThreadId) return;
        if (staged.length > 0) {
          addPendingAttachments(staged);
        }
        if (oversizedFolders.length > 0) {
          const first = oversizedFolders[0];
          const fmtBytes = (b: number) =>
            b >= 1024 * 1024 * 1024
              ? `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`
              : `${(b / (1024 * 1024)).toFixed(1)} MB`;
          showError(
            new Error(
              tRef.current("composerAttachFolderTooLargeLan", {
                name: first.folderName,
                size: fmtBytes(first.actualBytes),
                limit: fmtBytes(first.limitBytes),
              }),
            ),
          );
          setLanShareInitialPaths(oversizedFolders.map((f) => f.folderPath));
          setLanShareInitialMode("send");
          setLanShareModalOpen(true);
        } else if (firstErr !== null) {
          showError(firstErr);
        }
      })
      .then((fn) => {
        if (!active) {
          fn();
          return;
        }
        unlisten = fn;
      });
    return () => {
      active = false;
      setDragHover(false);
      unlisten?.();
    };
  }, [authed, showError, addPendingAttachments]);

  const { loadOlderMessages, loadingOlder, resetHistory } = useOlderHistory({
    selectedId, accountId: myProfile?.uid, authed, selectedIdRef, messages, hasMoreHistory,
    setHasMoreHistory, setMessages, showError, scrollContainerRef, messagesContentRef,
    lastProgrammaticScrollAtRef, virtualTimelineRef, stickToBottomRef,
  });

  return {
    loadOlderMessages, loadingOlder, resetHistory,
  };
}

export type WindowEventsModel = ReturnType<typeof useWindowEvents>;
