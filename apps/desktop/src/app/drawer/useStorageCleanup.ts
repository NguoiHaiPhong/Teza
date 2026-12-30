import { useCallback, useEffect, useMemo } from "react";
import { bridge } from "../../bridge";
import { invalidateCachedMediaUrl } from "../../utils/mediaCache";
import { dedupeOptimisticPollMessages } from "../../utils/threadState";
import { isImeComposingEvent } from "../../utils/searchNormalize";
import { mergeOutboxIntoMessages } from "../../utils/outboxState";
import type { MessageDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { DetailsModel } from "./useDetails";
import type { PinnedMessagesModel } from "../conversation/usePinnedMessages";
import type { AlertsModel } from "../notifications/useAlerts";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel,
    | "setMessages" | "setHasMoreHistory" | "setHasNewerHistory" | "activeThread"
    | "selectedIdRef" | "messagesRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  details: Pick<DetailsModel,
    | "drawerOpen" | "setThreadDetails" | "threadDetails" | "drawerContextMenu"
    | "setDrawerContextMenu" | "setActiveThreadStorageUsage" | "setThreadCleanupOpen"
    | "threadCleanupDeleteMsgs" | "threadCleanupIncludePinned" | "threadCleanupKinds"
    | "setThreadCleanupBusy" | "threadCleanupBusy" | "invalidateDrawerThread"
    | "visitDrawerUrls"
  >;
  pinnedMessages: Pick<PinnedMessagesModel, "refreshPinnedMessages">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  threadSync: Pick<ThreadSyncModel, "scheduleRefreshLocalThreads">;
}

export function useStorageCleanup({
  environment: { t },
  feedback: { showError },
  inbox: {
    setMessages, setHasMoreHistory, setHasNewerHistory, activeThread, selectedIdRef, messagesRef,
  },
  outbox: { outboxByThreadRef },
  details: {
    drawerOpen, setThreadDetails, threadDetails, drawerContextMenu, setDrawerContextMenu,
    setActiveThreadStorageUsage, setThreadCleanupOpen, threadCleanupDeleteMsgs,
    threadCleanupIncludePinned, threadCleanupKinds, setThreadCleanupBusy, threadCleanupBusy,
    invalidateDrawerThread, visitDrawerUrls,
  },
  pinnedMessages: { refreshPinnedMessages },
  alerts: { showSocialNotice },
  threadSync: { scheduleRefreshLocalThreads },
}: Inputs) {
  const activeThreadDetails = useMemo(
    () =>
      activeThread && threadDetails?.thread_id === activeThread.id ? threadDetails : null,
    [activeThread, threadDetails],
  );

  const formatLocalBytes = useCallback((bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }, []);

  const refreshActiveThreadStorageUsage = useCallback(
    async (tid?: string | null) => {
      const targetId = (tid ?? activeThread?.id ?? "").trim();
      if (!targetId) {
        setActiveThreadStorageUsage(null);
        return;
      }
      try {
        const usage = await bridge.mediaGetThreadStorageUsage(targetId);
        if (selectedIdRef.current === targetId) {
          setActiveThreadStorageUsage(usage);
        }
      } catch {
      }
    },
    [activeThread?.id],
  );

  useEffect(() => {
    if (!drawerOpen || !activeThread?.id) return;
    void refreshActiveThreadStorageUsage(activeThread.id);
  }, [drawerOpen, activeThread?.id, refreshActiveThreadStorageUsage]);

  useEffect(() => {
    if (!drawerContextMenu) return;
    const dismiss = () => setDrawerContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !isImeComposingEvent(e)) {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }
    };
    window.addEventListener("click", dismiss);
    window.addEventListener("contextmenu", dismiss);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", dismiss);
      window.removeEventListener("contextmenu", dismiss);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [drawerContextMenu]);

  const handleEvictDrawerItemLocal = useCallback(
    async (item: MessageDto) => {
      const tid = item.thread_id || selectedIdRef.current || "";
      if (!tid || !item.msg_id) return;
      try {
        const res = await bridge.mediaEvictMessagesLocal([[tid, item.msg_id]], false);
        if (res.removed_objects > 0) {
          invalidateCachedMediaUrl(item.attachment_url);
          invalidateCachedMediaUrl(item.thumb_url);
          showSocialNotice(
            t("drawerEvictDoneToast", { size: formatLocalBytes(res.freed_bytes) }),
            "success",
          );
        } else if (res.skipped_pinned > 0) {
          showSocialNotice(t("drawerEvictSkippedPinnedToast"), "info");
        } else if (res.skipped_shared > 0) {
          showSocialNotice(t("drawerEvictSkippedSharedToast"), "info");
        } else {
          showSocialNotice(t("drawerEvictNoneLocalToast"), "info");
        }
        void refreshActiveThreadStorageUsage(tid);
      } catch (err) {
        showError(err);
      }
    },
    [formatLocalBytes, refreshActiveThreadStorageUsage, showError, showSocialNotice, t],
  );

  const handleRunThreadCleanup = useCallback(async () => {
    const tid = activeThread?.id;
    if (!tid || threadCleanupBusy) return;
    const kinds: string[] = [];
    if (threadCleanupKinds.photo) kinds.push("photo");
    if (threadCleanupKinds.video) kinds.push("video");
    if (threadCleanupKinds.file) kinds.push("file");
    if (threadCleanupKinds.voice) kinds.push("voice");
    if (kinds.length === 0) return;

    const knownMediaUrls = new Set<string>();
    const collectUrl = (raw?: string | null) => {
      if (raw && raw.trim()) knownMediaUrls.add(raw);
    };
    for (const m of messagesRef.current) {
      if (m.thread_id === tid) {
        collectUrl(m.attachment_url);
        collectUrl(m.thumb_url);
      }
    }
    if (activeThreadDetails && activeThreadDetails.thread_id === tid) {
      for (const it of [
        ...activeThreadDetails.media_items,
        ...activeThreadDetails.file_items,
        ...activeThreadDetails.link_items,
      ]) {
        collectUrl(it.attachment_url);
        collectUrl(it.thumb_url);
      }
    }
    visitDrawerUrls(collectUrl, tid);

    setThreadCleanupBusy(true);
    try {
      const res = await bridge.mediaClearThreadLocal(tid, {
        kinds: kinds.length === 4 ? null : kinds,
        includePinned: threadCleanupIncludePinned,
        deleteMessages: threadCleanupDeleteMsgs,
      });
      setThreadCleanupOpen(false);
      if (res.removed_objects > 0 || res.removed_messages > 0) {
        for (const u of knownMediaUrls) {
          invalidateCachedMediaUrl(u);
        }
      }
      if (res.removed_messages > 0) {
        showSocialNotice(
          t("threadCleanupDoneWithMsgsToast", {
            msgs: res.removed_messages,
            count: res.removed_objects,
            size: formatLocalBytes(res.freed_bytes),
          }),
          "success",
        );
        scheduleRefreshLocalThreads(true);
        if (selectedIdRef.current === tid) {
          void bridge
            .loadMessages(tid, undefined, false)
            .then((page) => {
              if (selectedIdRef.current !== tid) return;
              setMessages(
                mergeOutboxIntoMessages(
                  tid,
                  dedupeOptimisticPollMessages(page.messages),
                  outboxByThreadRef.current,
                ),
              );
              setHasMoreHistory(Boolean(page.has_more));
              setHasNewerHistory(false);
            })
            .catch(() => {});
          void bridge
            .getThreadDetails(tid)
            .then((det) => {
              if (selectedIdRef.current === tid) setThreadDetails(det);
            })
            .catch(() => {});
          void refreshPinnedMessages(tid);
          invalidateDrawerThread(tid);
        }
      } else {
        showSocialNotice(
          t("threadCleanupDoneToast", {
            count: res.removed_objects,
            size: formatLocalBytes(res.freed_bytes),
          }),
          "success",
        );
      }
      void refreshActiveThreadStorageUsage(tid);
    } catch (err) {
      showError(err);
    } finally {
      setThreadCleanupBusy(false);
    }
  }, [
    activeThread?.id,
    activeThreadDetails,
    formatLocalBytes,
    refreshActiveThreadStorageUsage,
    refreshPinnedMessages,
    scheduleRefreshLocalThreads,
    showError,
    showSocialNotice,
    t,
    threadCleanupBusy,
    threadCleanupDeleteMsgs,
    threadCleanupIncludePinned,
    threadCleanupKinds,
    visitDrawerUrls,
    invalidateDrawerThread,
  ]);

  return {
    activeThreadDetails, formatLocalBytes, refreshActiveThreadStorageUsage,
    handleEvictDrawerItemLocal, handleRunThreadCleanup,
  };
}

export type StorageCleanupModel = ReturnType<typeof useStorageCleanup>;
