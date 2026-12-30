import { useCallback, useMemo } from "react";
import { bridge } from "../../bridge";
import { buildInternetP2pChatMessage } from "../../utils/internetP2pCard";
import { buildLanShareChatMessage } from "../../utils/lanShareCard";
import { computeGroupPermissions } from "../../utils/groupAdmin";
import { buildComposerMentionMembers } from "../../utils/mentions";
import type { ThreadMemberDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { ShareDialogsModel } from "./useShareDialogs";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { SendTextModel } from "./useSendText";
import type { StorageCleanupModel } from "../drawer/useStorageCleanup";
import type { PermissionsModel } from "../groups/usePermissions";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang" | "t">;
  account: Pick<AccountModel, "myProfile">;
  feedback: Pick<FeedbackModel, "setToastError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "messages" | "activeThread">;
  shareDialogs: Pick<ShareDialogsModel,
    | "setLanShareModalOpen" | "setLanShareInitialMode" | "setLanShareInitialPaths"
  >;
  contactActions: Pick<ContactActionsModel, "directDirectory">;
  sendText: Pick<SendTextModel, "sendTextInternal">;
  storageCleanup: Pick<StorageCleanupModel, "activeThreadDetails">;
  permissions: Pick<PermissionsModel, "activeMentionMembers" | "activeThreadHasLanPeer">;
}

export function useSharing({
  environment: { lang, t },
  account: { myProfile },
  feedback: { setToastError },
  lockState: { effectiveLocked },
  inbox: { messages, activeThread },
  shareDialogs: { setLanShareModalOpen, setLanShareInitialMode, setLanShareInitialPaths },
  contactActions: { directDirectory },
  sendText: { sendTextInternal },
  storageCleanup: { activeThreadDetails },
  permissions: { activeMentionMembers, activeThreadHasLanPeer },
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

  const canQuickEditActiveGroupInfo = useMemo(() => {
    if (!activeThread || activeThread.kind !== "group" || !activeThreadDetails || effectiveLocked) {
      return false;
    }
    return computeGroupPermissions(
      myProfile?.uid?.trim() || "",
      activeThreadDetails.creator_id?.trim() || "",
      activeThreadDetails.admin_ids ?? [],
      activeThreadDetails.settings ?? null,
    ).canEditInfo;
  }, [activeThread, activeThreadDetails, effectiveLocked, myProfile?.uid]);

  const composerMentionMembers = useMemo<ThreadMemberDto[]>(
    () =>
      buildComposerMentionMembers({
        thread: activeThread,
        groupMembers: activeMentionMembers,
        messages,
        selfUid: myProfile?.uid,
        directDirectory,
        mentionAllRole: lang === "vi" ? "Mọi người" : lang === "ko" ? "모두" : "Everyone",
      }),
    [activeThread, activeMentionMembers, messages, myProfile?.uid, directDirectory, lang],
  );

  return {
    handleQuickShareFromComposer, canQuickEditActiveGroupInfo, composerMentionMembers,
  };
}

export type SharingModel = ReturnType<typeof useSharing>;
