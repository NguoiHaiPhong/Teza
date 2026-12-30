import { useCallback } from "react";
import { bridge } from "../../bridge";
import { buildInternetP2pChatMessage } from "../../utils/internetP2pCard";
import { buildLanShareChatMessage } from "../../utils/lanShareCard";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { ShareDialogsModel } from "./useShareDialogs";
import type { SendTextModel } from "./useSendText";
import type { PermissionsModel } from "../groups/usePermissions";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  feedback: Pick<FeedbackModel, "setToastError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "activeThread">;
  shareDialogs: Pick<ShareDialogsModel,
    | "setLanShareModalOpen" | "setLanShareInitialMode" | "setLanShareInitialPaths"
  >;
  sendText: Pick<SendTextModel, "sendTextInternal">;
  permissions: Pick<PermissionsModel, "activeThreadHasLanPeer">;
}

export function useSharing({
  environment: { t },
  feedback: { setToastError },
  lockState: { effectiveLocked },
  inbox: { activeThread },
  shareDialogs: { setLanShareModalOpen, setLanShareInitialMode, setLanShareInitialPaths },
  sendText: { sendTextInternal },
  permissions: { activeThreadHasLanPeer },
}: Inputs) {
  const handleQuickShareFromComposer = useCallback(async () => {
    if (effectiveLocked || !activeThread) return;
    const targetThread = activeThread;
    const targetHasLanPeer = activeThreadHasLanPeer;
    let picked: string[] = [];
    try {
      picked = await bridge.lanSharePickFiles();
    } catch (err) {
      setToastError(err instanceof Error ? err.message : String(err));
      return;
    }
    if (!picked.length) return;
    if (targetThread.kind === "direct") {
      try {
        if (targetHasLanPeer) {
          const sess = await bridge.lanShareCreateSend({
            paths: picked,
            ttl_secs: 1800,
          });
          const cardText = buildLanShareChatMessage({
            title: sess.title,
            totalFiles: sess.total_files,
            totalBytes: sess.total_bytes,
            url: sess.url,
            hasPin: sess.has_pin,
          });
          const sent = await sendTextInternal(targetThread.id, cardText, null);
          if (sent === false) {
            throw new Error(t("sendFailedPrefix"));
          }
        } else {
          const sess = await bridge.p2pCreateSend({
            paths: picked,
            ttl_secs: 1800,
          });
          const cardText = buildInternetP2pChatMessage({
            title: sess.title,
            totalFiles: sess.total_files,
            totalBytes: sess.total_bytes,
            ticket: sess.ticket,
            hasPin: sess.has_pin,
          });
          const sent = await sendTextInternal(targetThread.id, cardText, null);
          if (sent === false) {
            throw new Error(t("sendFailedPrefix"));
          }
        }
      } catch (err) {
        setToastError(err instanceof Error ? err.message : String(err));
        setLanShareInitialPaths(picked);
        setLanShareInitialMode("send");
        setLanShareModalOpen(true);
      }
      return;
    }
    setLanShareInitialPaths(picked);
    setLanShareInitialMode("send");
    setLanShareModalOpen(true);
  }, [activeThread, activeThreadHasLanPeer, effectiveLocked, sendTextInternal, t]);

  return {
    handleQuickShareFromComposer,
  };
}

export type SharingModel = ReturnType<typeof useSharing>;
