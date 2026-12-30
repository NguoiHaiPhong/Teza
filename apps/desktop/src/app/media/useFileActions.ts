import { useCallback } from "react";
import { bridge, isTauri } from "../../bridge";
import { normalizeMediaRequestUrl } from "../../utils/mediaCache";
import { validateZaloGroupInviteUrl } from "../../utils/qrSvg";
import { applyDownloadProgress } from "../../utils/downloadState";
import type { MessageDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { TransfersModel } from "./useTransfers";
import type { MembershipModel } from "../groups/useMembership";
import type { AlertsModel } from "../notifications/useAlerts";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "setMessages">;
  transfers: Pick<TransfersModel,
    | "setActiveDownloads" | "setCompletedDownload" | "downloadSeqRef"
    | "handledDoneDownloadIdsRef"
  >;
  membership: Pick<MembershipModel, "setJoinGroupLinkOpen" | "setJoinGroupInitialLink">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
}

export function useFileActions({
  environment: { tRef },
  feedback: { showError },
  inbox: { setMessages },
  transfers: {
    setActiveDownloads, setCompletedDownload, downloadSeqRef, handledDoneDownloadIdsRef,
  },
  membership: { setJoinGroupLinkOpen, setJoinGroupInitialLink },
  alerts: { showSocialNotice },
}: Inputs) {
  const handleSaveRemoteFile = useCallback(
    (url: string, suggestedName: string, opts?: { threadId?: string; msgId?: string; previewOnly?: boolean }) => {
      const downloadId = `dl-${Date.now()}-${++downloadSeqRef.current}`;
      if (isTauri()) {
        setActiveDownloads((prev) =>
          applyDownloadProgress(prev, {
            id: downloadId,
            file_name: suggestedName.trim() || "download",
            stage: "downloading",
            downloaded_bytes: 0,
            total_bytes: null,
            saved_path: null,
            can_open_directly: false,
            error: null,
          }),
        );
      }
      void bridge
        .saveRemoteFile(url, suggestedName, downloadId, opts)
        .then((res) => {
          setActiveDownloads((prev) => prev.filter((item) => item.id !== downloadId));
          if (res && !handledDoneDownloadIdsRef.current.has(downloadId)) {
            if (handledDoneDownloadIdsRef.current.size > 200) {
              handledDoneDownloadIdsRef.current.clear();
            }
            handledDoneDownloadIdsRef.current.add(downloadId);
            setCompletedDownload(res);
          }
          if (res?.path && opts?.msgId && !opts.previewOnly) {
            const savedPath = res.path;
            const targetMsgId = opts.msgId;
            setMessages((prev) =>
              prev.map((m) => (m.msg_id === targetMsgId ? { ...m, saved_path: savedPath } : m)),
            );
          }
        })
        .catch((err) => {
          setActiveDownloads((prev) => prev.filter((item) => item.id !== downloadId));
          showError(err);
        });
    },
    [showError],
  );

  const handleOpenSavedMessageFile = useCallback(
    (msg: MessageDto) => {
      void bridge
        .openMessageSavedFile(msg.thread_id, msg.msg_id)
        .then((res) => {
          if (res.status === "missing") {
            setMessages((prev) =>
              prev.map((m) => (m.msg_id === msg.msg_id ? { ...m, saved_path: null } : m)),
            );
            const url = normalizeMediaRequestUrl(msg.attachment_url);
            if (url) {
              handleSaveRemoteFile(url, msg.attachment_name || "download", {
                threadId: msg.thread_id,
                msgId: msg.msg_id,
              });
            }
          } else if (res.status === "revealed_unsafe") {
            showSocialNotice(tRef.current("savedFileExecutableRevealedNotice"), "info");
          }
        })
        .catch(showError);
    },
    [handleSaveRemoteFile, showError, showSocialNotice],
  );

  const handleRevealSavedMessageFile = useCallback(
    (msg: MessageDto) => {
      void bridge
        .revealMessageSavedFile(msg.thread_id, msg.msg_id)
        .then((res) => {
          if (res.status === "missing") {
            setMessages((prev) =>
              prev.map((m) => (m.msg_id === msg.msg_id ? { ...m, saved_path: null } : m)),
            );
            const url = normalizeMediaRequestUrl(msg.attachment_url);
            if (url) {
              handleSaveRemoteFile(url, msg.attachment_name || "download", {
                threadId: msg.thread_id,
                msgId: msg.msg_id,
              });
            }
          }
        })
        .catch(showError);
    },
    [handleSaveRemoteFile, showError],
  );

  const handleOpenGroupInviteLink = useCallback((url: string) => {
    const clean = validateZaloGroupInviteUrl(url);
    if (!clean) return;
    setJoinGroupInitialLink(clean);
    setJoinGroupLinkOpen(true);
  }, []);

  const handleOpenExternalUrl = useCallback(
    (url: string) => {
      const inviteLink = validateZaloGroupInviteUrl(url);
      if (inviteLink) {
        setJoinGroupInitialLink(inviteLink);
        setJoinGroupLinkOpen(true);
        return;
      }
      void bridge.openExternalUrl(url).catch(showError);
    },
    [showError],
  );

  return {
    handleSaveRemoteFile, handleOpenSavedMessageFile, handleRevealSavedMessageFile,
    handleOpenGroupInviteLink, handleOpenExternalUrl,
  };
}

export type FileActionsModel = ReturnType<typeof useFileActions>;
