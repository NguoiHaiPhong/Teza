import { useCallback, useEffect } from "react";
import { bridge } from "../../bridge";
import { applyThreadReadSync, shouldAutoMarkReadOnFocus, upsertMsg } from "../../utils/threadState";
import { mergeOutboxIntoMessages } from "../../utils/outboxState";
import type { MessageDto, ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "./useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "./useViewport";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { DirectorySyncModel } from "../presence/useDirectorySync";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authedRef">;
  lockState: Pick<LockStateModel, "isLockedRef">;
  inbox: Pick<InboxModel,
    | "setThreads" | "setMessages" | "selectedIdRef" | "messagesRef" | "threadsRef"
    | "hasNewerHistoryRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  layoutState: Pick<LayoutStateModel, "chatPaneVisibleRef">;
  viewport: Pick<ViewportModel,
    | "setUnreadBelow" | "scrollContainerRef" | "initialScrollReadyRef" | "pendingMarkReadRef"
    | "recentlyMarkedReadRef" | "latestMsgSeenForThreadRef" | "visibleMessagesRef"
  >;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  webWindows: Pick<WebWindowsModel, "hasActiveWebAppRef" | "webAppHubOpenRef">;
  threadSync: Pick<ThreadSyncModel, "syncRemoteThreads">;
  directorySync: Pick<DirectorySyncModel, "canReadHere">;
}

export function useReadReceipts({
  environment: { isPopoutMode },
  account: { authedRef },
  lockState: { isLockedRef },
  inbox: {
    setThreads, setMessages, selectedIdRef, messagesRef, threadsRef, hasNewerHistoryRef,
  },
  outbox: { outboxByThreadRef },
  layoutState: { chatPaneVisibleRef },
  viewport: {
    setUnreadBelow, scrollContainerRef, initialScrollReadyRef, pendingMarkReadRef,
    recentlyMarkedReadRef, latestMsgSeenForThreadRef, visibleMessagesRef,
  },
  assistant: { aiChatOpenRef },
  webWindows: { hasActiveWebAppRef, webAppHubOpenRef },
  threadSync: { syncRemoteThreads },
  directorySync: { canReadHere },
}: Inputs) {
  const isLatestMessageVisibleInViewport = useCallback(
    (el: HTMLDivElement | null, msgs: MessageDto[]): boolean => {
      if (!el || el.clientHeight <= 0) return false;
      if (el.scrollHeight <= el.clientHeight + 2) return true;
      const distFromBottom = Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
      if (distFromBottom < 180) return true;
      const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
      if (!lastMsg) return false;
      const lastEl = document.getElementById(`msg-${lastMsg.msg_id}`);
      if (!lastEl) return false;
      const containerRect = el.getBoundingClientRect();
      const msgRect = lastEl.getBoundingClientRect();
      return msgRect.top < containerRect.bottom - 8 && msgRect.bottom > containerRect.top + 8;
    },
    [],
  );

  const completeMarkReadForThread = useCallback(
    (tid: string) => {
      if (!canReadHere()) return;
      if (pendingMarkReadRef.current === tid) {
        pendingMarkReadRef.current = null;
      }
      const curThread = threadsRef.current.find((t) => t.id === tid);
      let latestLoadedTs = 0;
      if (tid === selectedIdRef.current) {
        for (const m of messagesRef.current) {
          if (m.thread_id === tid && m.ts > latestLoadedTs) {
            latestLoadedTs = m.ts;
          }
        }
        setUnreadBelow(0);
      }
      const readUpToTs = Math.max(
        curThread?.last_ts ?? 0,
        curThread?.last_read_in_ts ?? 0,
        latestLoadedTs,
      );
      recentlyMarkedReadRef.current.set(tid, {
        markedAt: Date.now(),
        readUpToTs,
      });
      const applyReadWithTs = (list: ThreadDto[]) => {
        const synced = applyThreadReadSync(list, tid, false);
        if (readUpToTs <= 0) return synced;
        const idx = synced.findIndex((t) => t.id === tid);
        if (idx < 0 || (synced[idx].last_read_in_ts ?? 0) >= readUpToTs) return synced;
        const next = [...synced];
        next[idx] = { ...next[idx], last_read_in_ts: readUpToTs };
        return next;
      };
      threadsRef.current = applyReadWithTs(threadsRef.current);
      void bridge.markRead(tid);
      if (
        !isPopoutMode &&
        tid === selectedIdRef.current &&
        authedRef.current &&
        !isLockedRef.current &&
        !hasActiveWebAppRef.current &&
        !webAppHubOpenRef.current &&
        !aiChatOpenRef.current &&
        chatPaneVisibleRef.current
      ) {
        void bridge.setActiveThread(tid);
      }
      setThreads(applyReadWithTs);
    },
    [isPopoutMode, canReadHere],
  );

  const tryAutoMarkReadActiveThread = useCallback(
    (opts?: { fromUserScroll?: boolean }) => {
      const tid = selectedIdRef.current;
      if (!tid || aiChatOpenRef.current || hasNewerHistoryRef.current || !canReadHere()) return;
      const activeThreadUnread =
        threadsRef.current.find((t) => t.id === tid)?.unread_count ?? 0;
      const el = scrollContainerRef.current;
      const isMountedVisible = Boolean(el && el.clientHeight > 0);
      const isScrollable = isMountedVisible
        ? el!.scrollHeight > el!.clientHeight + 1
        : undefined;
      const distFromBottom = isMountedVisible
        ? Math.max(0, el!.scrollHeight - el!.scrollTop - el!.clientHeight)
        : null;
      const latestVisible = isMountedVisible
        ? isLatestMessageVisibleInViewport(el, visibleMessagesRef.current)
        : false;
      if (latestVisible && initialScrollReadyRef.current) {
        latestMsgSeenForThreadRef.current = tid;
      }
      if (
        shouldAutoMarkReadOnFocus({
          authed: authedRef.current,
          isLocked: isLockedRef.current,
          hasActiveWebApp: hasActiveWebAppRef.current,
          webAppHubOpen: webAppHubOpenRef.current,
          windowFocused: document.hasFocus(),
          visibilityState: document.visibilityState,
          selectedId: tid,
          pendingMarkReadId: pendingMarkReadRef.current,
          activeThreadUnread,
          distFromBottom,
          isScrollable,
          chatPaneVisible: chatPaneVisibleRef.current && !aiChatOpenRef.current,
          initialScrollReady: initialScrollReadyRef.current,
          nearBottomThresholdPx: 180,
          allowUnfocusedOnUserScroll: Boolean(opts?.fromUserScroll),
          latestMessageVisible: latestVisible,
        })
      ) {
        completeMarkReadForThread(tid);
      }
    },
    [completeMarkReadForThread, isLatestMessageVisibleInViewport, canReadHere],
  );

  useEffect(() => {
    let rafId = 0;
    let lastWakeCatchupAt = Date.now();
    const triggerWakeCatchup = (force: boolean) => {
      if (!authedRef.current || isLockedRef.current) return;
      const now = Date.now();
      if (!force && now - lastWakeCatchupAt < 60_000) return;
      lastWakeCatchupAt = now;
      if (!isPopoutMode) {
        void syncRemoteThreads();
      }
      const curTid = selectedIdRef.current;
      if (curTid && !hasNewerHistoryRef.current) {
        void bridge
          .loadMessages(curTid, undefined, true)
          .then((page) => {
            if (selectedIdRef.current !== curTid || hasNewerHistoryRef.current) return;
            setMessages((prevMsgs) => {
              let next = prevMsgs;
              for (const m of page.messages) {
                next = upsertMsg(next, m);
              }
              return mergeOutboxIntoMessages(curTid, next, outboxByThreadRef.current);
            });
          })
          .catch(() => undefined);
      }
    };
    const onFocusOrVisibility = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      const el = scrollContainerRef.current;
      if (document.visibilityState === "visible") {
        triggerWakeCatchup(false);
      }
      if (
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        (!el || el.clientHeight === 0)
      ) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          tryAutoMarkReadActiveThread();
        });
        return;
      }
      tryAutoMarkReadActiveThread();
    };
    const onOnline = () => {
      triggerWakeCatchup(true);
    };
    window.addEventListener("focus", onFocusOrVisibility);
    document.addEventListener("visibilitychange", onFocusOrVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener("focus", onFocusOrVisibility);
      document.removeEventListener("visibilitychange", onFocusOrVisibility);
      window.removeEventListener("online", onOnline);
    };
  }, [tryAutoMarkReadActiveThread, syncRemoteThreads]);

  return {
    isLatestMessageVisibleInViewport, completeMarkReadForThread, tryAutoMarkReadActiveThread,
  };
}

export type ReadReceiptsModel = ReturnType<typeof useReadReceipts>;
