import { useCallback } from "react";
import { bridge } from "../../bridge";
import {
  dedupeOptimisticPollMessages, reconcileRecentlyMarkedReadThreads, upsertMsg,
} from "../../utils/threadState";
import { mergeOutboxIntoMessages } from "../../utils/outboxState";
import type { ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { FoldersStateModel } from "./useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "./useSidebarState";
import type { RepliesModel } from "../conversation/useReplies";
import type { OutboxModel } from "../composer/useOutbox";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { AlertsModel } from "../notifications/useAlerts";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  account: Pick<AccountModel, "setSyncing" | "authedRef" | "myProfileRef">;
  feedback: Pick<FeedbackModel, "showError">;
  foldersState: Pick<FoldersStateModel, "setCustomFolders">;
  lockState: Pick<LockStateModel, "setHasHiddenPin">;
  inbox: Pick<InboxModel,
    | "setThreads" | "setSelectedId" | "setMessages" | "setHasMoreHistory" | "selectedIdRef"
    | "messagesRef" | "threadsRef" | "serverClockOffsetMsRef" | "hasNewerHistoryRef"
    | "silentSyncInFlightRef" | "threadsListTimerRef" | "threadsListInFlightRef"
    | "threadsListQueuedRef" | "threadsListGenRef"
  >;
  sidebarState: Pick<SidebarStateModel, "setSidebarMutualEpoch" | "sidebarMutualCacheRef">;
  replies: Pick<RepliesModel, "setActiveThreadRootId">;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  viewport: Pick<ViewportModel,
    | "setUnreadBelow" | "setUnreadDividerCount" | "pendingMarkReadRef"
    | "recentlyMarkedReadRef"
  >;
  alerts: Pick<AlertsModel, "showSocialNotice">;
}

export function useThreadSync({
  environment: { tRef },
  account: { setSyncing, authedRef, myProfileRef },
  feedback: { showError },
  foldersState: { setCustomFolders },
  lockState: { setHasHiddenPin },
  inbox: {
    setThreads, setSelectedId, setMessages, setHasMoreHistory, selectedIdRef, messagesRef,
    threadsRef, serverClockOffsetMsRef, hasNewerHistoryRef, silentSyncInFlightRef,
    threadsListTimerRef, threadsListInFlightRef, threadsListQueuedRef, threadsListGenRef,
  },
  sidebarState: { setSidebarMutualEpoch, sidebarMutualCacheRef },
  replies: { setActiveThreadRootId },
  outbox: { outboxByThreadRef },
  layoutState: { setMobilePane },
  viewport: {
    setUnreadBelow, setUnreadDividerCount, pendingMarkReadRef, recentlyMarkedReadRef,
  },
  alerts: { showSocialNotice },
}: Inputs) {
  const scheduleRefreshLocalThreads = useCallback((immediate = false) => {
    const run = () => {
      if (!authedRef.current) return;
      if (threadsListInFlightRef.current) {
        threadsListQueuedRef.current = true;
        return;
      }
      threadsListInFlightRef.current = true;
      threadsListQueuedRef.current = false;
      const gen = ++threadsListGenRef.current;
      const originUid = myProfileRef.current?.uid ?? null;
      void bridge
        .listThreads("all")
        .then((list) => {
          if (
            !authedRef.current ||
            (myProfileRef.current?.uid ?? null) !== originUid ||
            gen !== threadsListGenRef.current
          ) {
            return;
          }
          const reconciled = reconcileRecentlyMarkedReadThreads(
            list,
            recentlyMarkedReadRef.current,
          );
          threadsRef.current = reconciled;
          setThreads(reconciled);
          if (!selectedIdRef.current && reconciled.length > 0) {
            const firstVisible =
              reconciled.find((t) => !t.is_hidden && !t.is_archived && !t.is_low_priority) ??
              reconciled.find((t) => !t.is_hidden && !t.is_archived) ??
              reconciled.find((t) => !t.is_hidden);
            if (firstVisible) {
              setSelectedId(firstVisible.id);
            }
          }
        })
        .catch(() => undefined)
        .finally(() => {
          threadsListInFlightRef.current = false;
          if (threadsListQueuedRef.current && authedRef.current) {
            threadsListQueuedRef.current = false;
            scheduleRefreshLocalThreads(false);
          } else {
            threadsListQueuedRef.current = false;
          }
        });
    };
    if (immediate) {
      if (threadsListTimerRef.current !== null) {
        window.clearTimeout(threadsListTimerRef.current);
        threadsListTimerRef.current = null;
      }
      run();
      return;
    }
    if (threadsListTimerRef.current !== null) return;
    threadsListTimerRef.current = window.setTimeout(() => {
      threadsListTimerRef.current = null;
      run();
    }, 80);
  }, []);

  const healSelectedThreadIfBehindPreview = useCallback((list: ThreadDto[]) => {
    const curTid = selectedIdRef.current;
    if (!curTid || hasNewerHistoryRef.current) return;
    const synced = list.find((item) => item.id === curTid);
    if (!synced || synced.last_ts <= 0) return;
    const newestLoadedTs = messagesRef.current.reduce(
      (best, m) => (m.thread_id === curTid && m.ts > best ? m.ts : best),
      0,
    );
    if (synced.last_ts <= newestLoadedTs) return;
    void bridge
      .loadMessages(curTid, undefined, true)
      .then((page) => {
        if (selectedIdRef.current !== curTid || hasNewerHistoryRef.current) return;
        const cleanMessages = dedupeOptimisticPollMessages(page.messages);
        if (cleanMessages.length > 0) {
          setMessages((prevMsgs) => {
            let next = prevMsgs;
            for (const m of cleanMessages) {
              next = upsertMsg(next, m, serverClockOffsetMsRef.current);
            }
            return mergeOutboxIntoMessages(
              curTid,
              next,
              outboxByThreadRef.current,
              serverClockOffsetMsRef.current,
            );
          });
        }
        if (page.has_more) {
          setHasMoreHistory((prev) => prev || page.has_more);
        }
      })
      .catch(() => undefined);
  }, []);

  const syncRemoteThreads = useCallback(async (notify = false) => {
    if (!authedRef.current) return;
    const originUid = myProfileRef.current?.uid ?? null;
    const isSameSession = () =>
      authedRef.current && (myProfileRef.current?.uid ?? null) === originUid;
    setSyncing(true);
    if (notify) {
      showSocialNotice(tRef.current("syncThreadsStartedToast"), "info");
    }
    try {
      const prevThreads = threadsRef.current;
      const rawList = await bridge.syncThreads("all");
      if (!isSameSession()) return;
      const list = reconcileRecentlyMarkedReadThreads(rawList, recentlyMarkedReadRef.current);
      sidebarMutualCacheRef.current.clear();
      setSidebarMutualEpoch((n) => n + 1);
      threadsListGenRef.current += 1;
      threadsRef.current = list;
      setThreads(list);
      void bridge
        .autodeleteGetConvers(true)
        .then((ttlMap) => {
          if (!isSameSession() || !ttlMap) return;
          setThreads((prev) => {
            let changed = false;
            const next = prev.map((th) => {
              const nextTtl = ttlMap[th.id] ?? 0;
              if ((th.ttl_ms ?? 0) === nextTtl) return th;
              changed = true;
              return { ...th, ttl_ms: nextTtl };
            });
            return changed ? next : prev;
          });
        })
        .catch(() => undefined);
      void bridge
        .hasHiddenPin()
        .then((hasPin) => {
          if (isSameSession()) setHasHiddenPin(hasPin);
        })
        .catch(() => undefined);
      void bridge
        .syncRemoteLabelFolders()
        .then((updated) => {
          if (isSameSession()) setCustomFolders(updated);
        })
        .catch(() => undefined);
      const curTid = selectedIdRef.current;
      if (curTid) {
        const wasVisible = prevThreads.some((t) => t.id === curTid && !t.is_hidden);
        const nowHidden = list.some((t) => t.id === curTid && Boolean(t.is_hidden));
        if (wasVisible && nowHidden) {
          setSelectedId(null);
          setActiveThreadRootId(null);
          setMobilePane("list");
        }
      }
      if (curTid && pendingMarkReadRef.current === curTid) {
        const synced = list.find((t) => t.id === curTid);
        if (synced && synced.unread_count === 0) {
          pendingMarkReadRef.current = null;
          setUnreadDividerCount(0);
          setUnreadBelow(0);
        }
      }
      healSelectedThreadIfBehindPreview(list);
      if (!selectedIdRef.current && list.length > 0) {
        const firstVisible =
          list.find((t) => !t.is_hidden && !t.is_archived && !t.is_low_priority) ??
          list.find((t) => !t.is_hidden && !t.is_archived) ??
          list.find((t) => !t.is_hidden);
        if (firstVisible) {
          setSelectedId(firstVisible.id);
        }
      }
      if (notify) {
        showSocialNotice(tRef.current("syncThreadsDoneToast", { count: list.length }), "success");
      }
    } catch (err) {
      if (isSameSession()) showError(err);
    } finally {
      setSyncing(false);
    }
  }, [healSelectedThreadIfBehindPreview, showError, showSocialNotice]);

  const refreshThreadsSilently = useCallback(async () => {
    if (!authedRef.current || silentSyncInFlightRef.current) return;
    const originUid = myProfileRef.current?.uid ?? null;
    const isSameSession = () =>
      authedRef.current && (myProfileRef.current?.uid ?? null) === originUid;
    silentSyncInFlightRef.current = true;
    try {
      const prevThreads = threadsRef.current;
      const rawList = await bridge.syncThreads("all");
      if (!isSameSession()) return;
      const list = reconcileRecentlyMarkedReadThreads(rawList, recentlyMarkedReadRef.current);
      sidebarMutualCacheRef.current.clear();
      setSidebarMutualEpoch((n) => n + 1);
      threadsListGenRef.current += 1;
      threadsRef.current = list;
      setThreads(list);
      void bridge
        .autodeleteGetConvers(true)
        .then((ttlMap) => {
          if (!isSameSession() || !ttlMap) return;
          setThreads((prev) => {
            let changed = false;
            const next = prev.map((th) => {
              const nextTtl = ttlMap[th.id] ?? 0;
              if ((th.ttl_ms ?? 0) === nextTtl) return th;
              changed = true;
              return { ...th, ttl_ms: nextTtl };
            });
            return changed ? next : prev;
          });
        })
        .catch(() => undefined);
      void bridge
        .hasHiddenPin()
        .then((hasPin) => {
          if (isSameSession()) setHasHiddenPin(hasPin);
        })
        .catch(() => undefined);
      void bridge
        .syncRemoteLabelFolders()
        .then((updated) => {
          if (isSameSession()) setCustomFolders(updated);
        })
        .catch(() => undefined);
      const curTid = selectedIdRef.current;
      if (curTid) {
        const wasVisible = prevThreads.some((t) => t.id === curTid && !t.is_hidden);
        const nowHidden = list.some((t) => t.id === curTid && Boolean(t.is_hidden));
        if (wasVisible && nowHidden) {
          setSelectedId(null);
          setActiveThreadRootId(null);
          setMobilePane("list");
        }
      }
      if (curTid && pendingMarkReadRef.current === curTid) {
        const synced = list.find((item) => item.id === curTid);
        if (synced && synced.unread_count === 0) {
          pendingMarkReadRef.current = null;
          setUnreadDividerCount(0);
          setUnreadBelow(0);
        }
      }
      healSelectedThreadIfBehindPreview(list);
    } catch {
    } finally {
      silentSyncInFlightRef.current = false;
    }
  }, [healSelectedThreadIfBehindPreview]);

  return {
    scheduleRefreshLocalThreads, syncRemoteThreads, refreshThreadsSilently,
  };
}

export type ThreadSyncModel = ReturnType<typeof useThreadSync>;
