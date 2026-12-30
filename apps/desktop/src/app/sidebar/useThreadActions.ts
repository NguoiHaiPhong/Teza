import { useCallback } from "react";
import { bridge } from "../../bridge";
import { isThreadCurrentlyMuted } from "../../utils/notifyPrefs";
import { applyThreadReadSync, compareThreads, filterThreadsByFolder } from "../../utils/threadState";
import type { ChatFolderDto, ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { FoldersStateModel } from "./useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { ScrollControlsModel } from "../conversation/useScrollControls";
import type { DirectorySyncModel } from "../presence/useDirectorySync";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authedRef">;
  feedback: Pick<FeedbackModel, "showError">;
  foldersState: Pick<FoldersStateModel, "customFolders" | "setCustomFolders">;
  lockState: Pick<LockStateModel, "isLockedRef">;
  inbox: Pick<InboxModel, "setThreads" | "selectedIdRef" | "threadsRef">;
  details: Pick<DetailsModel, "setDrawerMuteOpen">;
  layoutState: Pick<LayoutStateModel, "chatPaneVisibleRef">;
  viewport: Pick<ViewportModel,
    | "setUnreadBelow" | "setUnreadDividerCount" | "pendingMarkReadRef"
    | "recentlyMarkedReadRef" | "latestMsgSeenForThreadRef"
  >;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  webWindows: Pick<WebWindowsModel, "hasActiveWebAppRef" | "webAppHubOpenRef">;
  scrollControls: Pick<ScrollControlsModel, "scrollVirtualToMsgId">;
  directorySync: Pick<DirectorySyncModel, "canReadHere">;
}

export function useThreadActions({
  environment: { isPopoutMode },
  account: { authedRef },
  feedback: { showError },
  foldersState: { customFolders, setCustomFolders },
  lockState: { isLockedRef },
  inbox: { setThreads, selectedIdRef, threadsRef },
  details: { setDrawerMuteOpen },
  layoutState: { chatPaneVisibleRef },
  viewport: {
    setUnreadBelow, setUnreadDividerCount, pendingMarkReadRef, recentlyMarkedReadRef,
    latestMsgSeenForThreadRef,
  },
  assistant: { aiChatOpenRef },
  webWindows: { hasActiveWebAppRef, webAppHubOpenRef },
  scrollControls: { scrollVirtualToMsgId },
  directorySync: { canReadHere },
}: Inputs) {
  const handleTogglePin = async (target: ThreadDto) => {
    const nextPinned = !target.is_pinned;
    try {
      await bridge.togglePin(target.id, nextPinned);
      setThreads((prev) =>
        prev.map((t) => (t.id === target.id ? { ...t, is_pinned: nextPinned } : t)).sort(compareThreads),
      );
    } catch (err) {
      showError(err);
    }
  };

  const handleToggleMute = async (target: ThreadDto, durationSecs?: number) => {
    const nextMuted = durationSecs !== undefined ? true : !isThreadCurrentlyMuted(target);
    try {
      const untilTs = await bridge.toggleMute(target.id, nextMuted, durationSecs);
      setThreads((prev) =>
        prev.map((t) =>
          t.id === target.id
            ? { ...t, is_muted: nextMuted, muted_until_ts: nextMuted ? untilTs : 0 }
            : t,
        ),
      );
      setDrawerMuteOpen(false);
    } catch (err) {
      showError(err);
    }
  };

  const formatMuteUntil = (ts?: number): string => {
    if (!ts || ts <= Date.now()) return "";
    return new Date(ts).toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const handleMarkRead = useCallback(
    async (target: ThreadDto) => {
      try {
        await bridge.markRead(target.id);
        recentlyMarkedReadRef.current.set(target.id, {
          markedAt: Date.now(),
          readUpToTs: Math.max(target.last_ts ?? 0, target.last_read_in_ts ?? 0),
        });
        if (pendingMarkReadRef.current === target.id) {
          pendingMarkReadRef.current = null;
        }
        if (selectedIdRef.current === target.id) {
          setUnreadDividerCount(0);
          setUnreadBelow(0);
          if (
            !isPopoutMode &&
            authedRef.current &&
            !isLockedRef.current &&
            !hasActiveWebAppRef.current &&
            !webAppHubOpenRef.current &&
            !aiChatOpenRef.current &&
            chatPaneVisibleRef.current
          ) {
            if (canReadHere()) void bridge.setActiveThread(target.id);
          }
        }
        threadsRef.current = applyThreadReadSync(threadsRef.current, target.id, false);
        setThreads((prev) => applyThreadReadSync(prev, target.id, false));
      } catch (err) {
        showError(err);
      }
    },
    [showError, scrollVirtualToMsgId],
  );

  const handleMarkUnread = async (target: ThreadDto) => {
    try {
      recentlyMarkedReadRef.current.delete(target.id);
      if (latestMsgSeenForThreadRef.current === target.id) {
        latestMsgSeenForThreadRef.current = null;
      }
      await bridge.markUnread(target.id);
      if (selectedIdRef.current === target.id) {
        pendingMarkReadRef.current = target.id;
      }
      setThreads((prev) =>
        prev
          .map((t) =>
            t.id === target.id
              ? {
                  ...t,
                  unread_count: Math.max(1, t.unread_count),
                  last_read_in_ts:
                    t.last_read_in_ts && t.last_ts
                      ? Math.min(t.last_read_in_ts, t.last_ts - 1)
                      : t.last_read_in_ts,
                }
              : t,
          )
          .sort(compareThreads),
      );
    } catch (err) {
      showError(err);
    }
  };

  const handleMarkFolderRead = useCallback(
    async (selection: string) => {
      const targets = filterThreadsByFolder(threadsRef.current, selection, customFolders).filter(
        (t) => t.unread_count > 0,
      );
      if (targets.length === 0) return;
      try {
        await Promise.all(targets.map((t) => bridge.markRead(t.id)));
        const markedAt = Date.now();
        for (const t of targets) {
          recentlyMarkedReadRef.current.set(t.id, {
            markedAt,
            readUpToTs: Math.max(t.last_ts ?? 0, t.last_read_in_ts ?? 0),
          });
        }
        const ids = new Set(targets.map((t) => t.id));
        const curTid = selectedIdRef.current;
        if (curTid && ids.has(curTid)) {
          if (pendingMarkReadRef.current === curTid) {
            pendingMarkReadRef.current = null;
          }
          setUnreadDividerCount(0);
          setUnreadBelow(0);
          if (
            !isPopoutMode &&
            authedRef.current &&
            !isLockedRef.current &&
            !hasActiveWebAppRef.current &&
            !webAppHubOpenRef.current &&
            !aiChatOpenRef.current &&
            chatPaneVisibleRef.current
          ) {
            if (canReadHere()) void bridge.setActiveThread(curTid);
          }
        }
        const applyAll = (list: ThreadDto[]) =>
          list.map((t) =>
            ids.has(t.id)
              ? {
                  ...t,
                  unread_count: 0,
                  last_read_in_ts: Math.max(t.last_read_in_ts ?? 0, t.last_ts),
                }
              : t,
          );
        threadsRef.current = applyAll(threadsRef.current);
        setThreads(applyAll);
      } catch (err) {
        showError(err);
      }
    },
    [customFolders, showError],
  );

  const handleToggleThreadInFolder = useCallback(
    async (targetFolder: ChatFolderDto, threadId: string) => {
      const exists = targetFolder.thread_ids.includes(threadId);
      const nextFolder: ChatFolderDto = {
        ...targetFolder,
        thread_ids: exists
          ? targetFolder.thread_ids.filter((id) => id !== threadId)
          : [...targetFolder.thread_ids, threadId],
      };
      try {
        const list = await bridge.saveChatFolder(nextFolder);
        setCustomFolders(list);
      } catch (err) {
        showError(err);
      }
    },
    [showError, scrollVirtualToMsgId],
  );

  return {
    handleTogglePin, handleToggleMute, formatMuteUntil, handleMarkRead, handleMarkUnread,
    handleMarkFolderRead, handleToggleThreadInFolder,
  };
}

export type ThreadActionsModel = ReturnType<typeof useThreadActions>;
