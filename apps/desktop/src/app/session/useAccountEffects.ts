import { useEffect } from "react";
import { bridge } from "../../bridge";
import { computeEffectiveInAppMaxVisible, trimNotifyStack } from "../../utils/notifyStack";
import { ttsPlayer } from "../../utils/ttsPlayer";
import type { AccountModel } from "./useAccount";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { AssistantModel } from "../ai/useAssistant";
import type { ToastsModel } from "../notifications/useToasts";
import type { ToastStackModel } from "../notifications/useToastStack";
import type { DirectorySyncModel } from "../presence/useDirectorySync";

interface Inputs {
  account: Pick<AccountModel,
    | "authed" | "bootstrappedAuthRef" | "bootstrappedMoreThreadsRef"
    | "bootstrappedMessagesRef" | "authedRef"
  >;
  foldersState: Pick<FoldersStateModel, "setCustomFolders">;
  lockState: Pick<LockStateModel, "setHasHiddenPin" | "isLocked">;
  inbox: Pick<InboxModel,
    | "setThreads" | "selectedId" | "setSelectedId" | "selectedIdRef" | "threadsListGenRef"
    | "threadsListTimerRef" | "threadsListQueuedRef" | "recentThreadPagesRef"
  >;
  assistant: Pick<AssistantModel, "aiChatOpen">;
  toasts: Pick<ToastsModel, "notifyPrefs" | "setInAppNotifyToasts" | "inAppToastsRef">;
  toastStack: Pick<ToastStackModel,
    | "scheduleInAppToastTick" | "clearAllInAppNotifyToasts" | "dismissInAppNotifyThread"
  >;
  directorySync: Pick<DirectorySyncModel, "refreshFriendRequestsCount">;
}

export function useAccountEffects({
  account: {
    authed, bootstrappedAuthRef, bootstrappedMoreThreadsRef, bootstrappedMessagesRef, authedRef,
  },
  foldersState: { setCustomFolders },
  lockState: { setHasHiddenPin, isLocked },
  inbox: {
    setThreads, selectedId, setSelectedId, selectedIdRef, threadsListGenRef,
    threadsListTimerRef, threadsListQueuedRef, recentThreadPagesRef,
  },
  assistant: { aiChatOpen },
  toasts: { notifyPrefs, setInAppNotifyToasts, inAppToastsRef },
  toastStack: { scheduleInAppToastTick, clearAllInAppNotifyToasts, dismissInAppNotifyThread },
  directorySync: { refreshFriendRequestsCount },
}: Inputs) {
  useEffect(() => {
    if (isLocked) {
      recentThreadPagesRef.current.clear();
      clearAllInAppNotifyToasts();
      ttsPlayer.stopAll();
    }
  }, [isLocked, clearAllInAppNotifyToasts]);

  useEffect(() => {
    if (!aiChatOpen && selectedId) {
      dismissInAppNotifyThread(selectedId);
      void bridge.dismissNotifyPopupThread(selectedId).catch(() => undefined);
    }
  }, [selectedId, aiChatOpen, dismissInAppNotifyThread]);

  useEffect(() => {
    const limit = computeEffectiveInAppMaxVisible(
      notifyPrefs.maxVisible,
      typeof window !== "undefined" ? window.innerHeight : 760,
    );
    const trimmed = trimNotifyStack(inAppToastsRef.current, limit);
    if (trimmed !== inAppToastsRef.current) {
      inAppToastsRef.current = trimmed;
      setInAppNotifyToasts(trimmed);
      scheduleInAppToastTick(trimmed);
    }
    void bridge.setNotifyPopupMaxVisible(notifyPrefs.maxVisible).catch(() => undefined);
  }, [notifyPrefs.maxVisible, scheduleInAppToastTick]);

  useEffect(() => {
    if (!authed) {
      bootstrappedAuthRef.current = false;
      bootstrappedMoreThreadsRef.current = false;
      bootstrappedMessagesRef.current = null;
      recentThreadPagesRef.current.clear();
      if (threadsListTimerRef.current !== null) {
        window.clearTimeout(threadsListTimerRef.current);
        threadsListTimerRef.current = null;
      }
      threadsListQueuedRef.current = false;
      threadsListGenRef.current += 1;
      return;
    }
    const initGen = ++threadsListGenRef.current;
    if (bootstrappedAuthRef.current) {
      bootstrappedAuthRef.current = false;
      const needsRemainingThreads = bootstrappedMoreThreadsRef.current;
      bootstrappedMoreThreadsRef.current = false;
      const timer = window.setTimeout(() => {
        if (needsRemainingThreads && initGen === threadsListGenRef.current) {
          void bridge
            .listThreads("all")
            .then((list) => {
              if (initGen !== threadsListGenRef.current) return;
              setThreads(list);
            })
            .catch(() => undefined);
        }
        void bridge
          .syncRemoteLabelFolders()
          .then((updated) => {
            if (authedRef.current) setCustomFolders(updated);
          })
          .catch(() => undefined);
        void refreshFriendRequestsCount();
      }, 260);
      return () => {
        window.clearTimeout(timer);
      };
    }
    void bridge.listThreads("all").then((list) => {
      if (initGen !== threadsListGenRef.current) return;
      setThreads(list);
      if (!selectedIdRef.current && list.length > 0) {
        const firstVisible =
          list.find((t) => !t.is_hidden && !t.is_archived && !t.is_low_priority) ??
          list.find((t) => !t.is_hidden && !t.is_archived) ??
          list.find((t) => !t.is_hidden);
        if (firstVisible) {
          setSelectedId(firstVisible.id);
        }
      }
    });
    void bridge
      .listChatFolders()
      .then(setCustomFolders)
      .catch(() => undefined);
    void bridge
      .syncRemoteLabelFolders()
      .then((updated) => {
        if (authedRef.current) setCustomFolders(updated);
      })
      .catch(() => undefined);
    void bridge
      .hasHiddenPin()
      .then(setHasHiddenPin)
      .catch(() => undefined);
    void refreshFriendRequestsCount();
  }, [authed, refreshFriendRequestsCount]);
}
