import { useOlderHistory, createConversationLifetime } from "../../features/conversation";
import { useEffect } from "react";
import { resolveLocalQuoteTarget } from "../../utils/quoteJump.ts";
import { bridge } from "../../bridge";
import { matchBlockedStickerRule } from "../../utils/blockedStickers";
import { shouldIncludeRecalledInTimeline } from "../../utils/recalledDisplay";
import { dedupeOptimisticPollMessages, findFirstUnreadMsgId } from "../../utils/threadState";
import {
  getThreadPageCache, reconcileFreshThreadPage, saveThreadPageCache,
} from "../../utils/threadPageCache";
import { getOutboxMessages, mergeOutboxIntoMessages } from "../../utils/outboxState";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "./useInbox";
import type { RepliesModel } from "./useReplies";
import type { OutboxModel } from "../composer/useOutbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { PinsModel } from "./usePins";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "./useViewport";
import type { PreferencesModel } from "../settings/usePreferences";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MessageQueryModel } from "../search/useMessageQuery";
import type { StagingModel } from "../composer/useStaging";
import type { PinnedMessagesModel } from "./usePinnedMessages";
import type { ScrollControlsModel } from "./useScrollControls";
import type { ReadReceiptsModel } from "./useReadReceipts";
import type { MessageNavigationModel } from "./useMessageNavigation";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authed" | "myProfile" | "bootstrappedMessagesRef">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "isLocked" | "isLockedRef">;
  inbox: Pick<InboxModel,
    | "selectedId" | "messages" | "messagesRef" | "setMessages" | "hasMoreHistory" | "setHasMoreHistory"
    | "hasNewerHistory" | "setHasNewerHistory" | "selectedIdRef" | "threadsRef"
    | "serverClockOffsetMsRef" | "hasNewerHistoryRef" | "recentThreadPagesRef"
  >;
  replies: Pick<RepliesModel, "setReplyTo" | "setActiveThreadRootId">;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  details: Pick<DetailsModel, "setThreadDetails" | "detailsFetchKeyRef" | "detailsInFlightRef">;
  actionsState: Pick<ActionsStateModel, "setSelectMode" | "setSelectedMsgIds">;
  pins: Pick<PinsModel, "setPinnedMessages" | "setPinnedIdx" | "setPinnedListOpen">;
  layoutState: Pick<LayoutStateModel, "chatPaneVisibleRef">;
  viewport: Pick<ViewportModel,
    | "setLoadingMessages" | "setShowScrollDown" | "setUnreadBelow" | "setDatePickerOpen"
    | "setLiveUnreadMentionIds" | "setVisitedMentionIds" | "setUnreadDividerCount"
    | "setUnreadWatermarkTs" | "virtualTimelineRef" | "floatingDatePillRef"
    | "scrollContainerRef" | "messagesContentRef" | "stickToBottomRef"
    | "initialScrollReadyRef" | "lastProgrammaticScrollAtRef" | "savedThreadScrollRef"
    | "pendingJumpRef" | "pendingMarkReadRef" | "latestMsgSeenForThreadRef"
    | "prevSelectedIdForReadRef" | "threadSwitchAtRef" | "lastObservedScrollTopRef"
    | "lastObservedScrollHeightRef" | "cancelOlderHistoryRef"
  >;
  preferences: Pick<PreferencesModel, "blockedStickersCfgRef" | "recalledDisplayModeRef">;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  webWindows: Pick<WebWindowsModel, "hasActiveWebAppRef" | "webAppHubOpenRef">;
  messageQuery: Pick<MessageQueryModel,
    | "setInChatSearchOpen" | "setInChatSearchQuery" | "setInChatSelection"
  >;
  staging: Pick<StagingModel, "replacePendingAttachments">;
  pinnedMessages: Pick<PinnedMessagesModel, "refreshPinnedMessages">;
  scrollControls: ScrollControlsModel;
  readReceipts: ReadReceiptsModel;
  messageNavigation: Pick<MessageNavigationModel, "cancelJump" | "jumpToMsg">;
}

export function useOpenHistory({
  environment: { isPopoutMode },
  account: { authed, myProfile, bootstrappedMessagesRef },
  feedback: { showError },
  lockState: { isLocked, isLockedRef },
  inbox: {
    selectedId, messages, messagesRef, setMessages, hasMoreHistory, setHasMoreHistory, hasNewerHistory,
    setHasNewerHistory, selectedIdRef, threadsRef, serverClockOffsetMsRef, hasNewerHistoryRef,
    recentThreadPagesRef,
  },
  replies: { setReplyTo, setActiveThreadRootId },
  outbox: { outboxByThreadRef },
  details: { setThreadDetails, detailsFetchKeyRef, detailsInFlightRef },
  actionsState: { setSelectMode, setSelectedMsgIds },
  pins: { setPinnedMessages, setPinnedIdx, setPinnedListOpen },
  layoutState: { chatPaneVisibleRef },
  viewport: {
    setLoadingMessages, setShowScrollDown, setUnreadBelow, setDatePickerOpen,
    setLiveUnreadMentionIds, setVisitedMentionIds, setUnreadDividerCount, setUnreadWatermarkTs,
    virtualTimelineRef, floatingDatePillRef, scrollContainerRef, messagesContentRef,
    stickToBottomRef, initialScrollReadyRef, lastProgrammaticScrollAtRef, savedThreadScrollRef,
    pendingJumpRef, pendingMarkReadRef, latestMsgSeenForThreadRef, prevSelectedIdForReadRef,
    threadSwitchAtRef, lastObservedScrollTopRef, lastObservedScrollHeightRef, cancelOlderHistoryRef,
  },
  preferences: { blockedStickersCfgRef, recalledDisplayModeRef },
  assistant: { aiChatOpenRef },
  webWindows: { hasActiveWebAppRef, webAppHubOpenRef },
  messageQuery: { setInChatSearchOpen, setInChatSearchQuery, setInChatSelection },
  staging: { replacePendingAttachments },
  pinnedMessages: { refreshPinnedMessages },
  scrollControls: { snapScrollToBottom, scrollVirtualToMsgId },
  readReceipts: {
    isLatestMessageVisibleInViewport, completeMarkReadForThread, tryAutoMarkReadActiveThread,
  },
  messageNavigation: { cancelJump, jumpToMsg },
}: Inputs) {
  const { loadOlderMessages, loadingOlder, resetHistory } = useOlderHistory({
    selectedId, accountId: myProfile?.uid, authed, selectedIdRef, messages, messagesRef,
    hasMoreHistory, setHasMoreHistory, setMessages, showError, scrollContainerRef,
    messagesContentRef, lastProgrammaticScrollAtRef, virtualTimelineRef, stickToBottomRef,
  });
  cancelOlderHistoryRef.current = resetHistory;

  useEffect(() => {
    const prevTid = prevSelectedIdForReadRef.current;
    prevSelectedIdForReadRef.current = authed ? selectedId : null;
    if (
      authed &&
      prevTid &&
      prevTid !== selectedId &&
      pendingMarkReadRef.current === prevTid &&
      latestMsgSeenForThreadRef.current === prevTid
    ) {
      completeMarkReadForThread(prevTid);
    }
    latestMsgSeenForThreadRef.current = null;
    if (!authed || !selectedId) return;
    const lifetime = createConversationLifetime();
    threadSwitchAtRef.current = performance.now();
    cancelJump();
    initialScrollReadyRef.current = false;
    savedThreadScrollRef.current.delete(selectedId);
    lastObservedScrollTopRef.current = 0;
    lastObservedScrollHeightRef.current = 0;
    let detachUserWatch: (() => void) | null = null;

    const current = threadsRef.current.find((t) => t.id === selectedId);
    const initUnread = current?.unread_count ?? 0;
    const initWatermark = current?.last_read_in_ts ?? 0;
    const hasPendingJumpForSelected = Boolean(
      pendingJumpRef.current && pendingJumpRef.current.threadId === selectedId,
    );
    stickToBottomRef.current = initUnread === 0 && !hasPendingJumpForSelected;
    setUnreadDividerCount(initUnread);
    setUnreadWatermarkTs(initWatermark);
    const chatObscured = Boolean(
      isLockedRef.current ||
        hasActiveWebAppRef.current ||
        webAppHubOpenRef.current ||
        aiChatOpenRef.current ||
        !chatPaneVisibleRef.current,
    );
    if (initUnread === 0 && !chatObscured) {
      pendingMarkReadRef.current = null;
      completeMarkReadForThread(selectedId);
    } else if (initUnread === 0) {
      pendingMarkReadRef.current = null;
      if (!isPopoutMode) void bridge.setActiveThread(null);
    } else {
      pendingMarkReadRef.current = selectedId;
      if (!isPopoutMode) void bridge.setActiveThread(null);
    }
    setInChatSearchOpen(false);
    setInChatSearchQuery("");
    setInChatSelection(null);
    setSelectMode(false);
    setSelectedMsgIds(new Set());
    setPinnedMessages([]);
    setPinnedIdx(0);
    setPinnedListOpen(false);
    resetHistory();
    setReplyTo(null);
    setActiveThreadRootId(null);
    replacePendingAttachments([]);
    detailsFetchKeyRef.current = null;
    detailsInFlightRef.current = null;
    setThreadDetails(null);
    const bootHit =
      bootstrappedMessagesRef.current?.threadId === selectedId
        ? bootstrappedMessagesRef.current
        : null;
    if (bootHit) {
      bootstrappedMessagesRef.current = null;
    }
    const rawRecentHit =
      !bootHit &&
      !current?.is_hidden &&
      !isLockedRef.current &&
      !(pendingJumpRef.current && pendingJumpRef.current.threadId === selectedId)
        ? getThreadPageCache(recentThreadPagesRef.current, selectedId)
        : null;
    const recentHit = (() => {
      if (!rawRecentHit) return null;
      const curUnread = current?.unread_count ?? 0;
      const curLastTs = current?.last_ts ?? 0;
      if (curUnread > 0 && curLastTs > 0) {
        let cachedMaxTs = 0;
        for (const m of rawRecentHit.messages) {
          if (m.ts > cachedMaxTs) cachedMaxTs = m.ts;
        }
        if (cachedMaxTs < curLastTs) {
          return null;
        }
      }
      return rawRecentHit;
    })();
    const instantHit =
      bootHit && bootHit.messages.length > 0
        ? bootHit
        : recentHit && recentHit.messages.length > 0
          ? recentHit
          : null;
    const useInstantMessages = Boolean(instantHit);
    if (!useInstantMessages) {
      setMessages([]);
      setHasMoreHistory(false);
      setHasNewerHistory(false);
      setLoadingMessages(true);
    } else {
      if (recentHit) {
        setMessages(
          mergeOutboxIntoMessages(
            selectedId,
            recentHit.messages,
            outboxByThreadRef.current,
            serverClockOffsetMsRef.current,
          ),
        );
        setHasMoreHistory(recentHit.hasMore);
      }
      setHasNewerHistory(false);
      setLoadingMessages(false);
      const instantTid = selectedId;
      const runBackgroundRefresh = () => {
        if (lifetime.closed || selectedIdRef.current !== instantTid) return;
        void bridge
          .loadMessages(instantTid, undefined, true)
          .then((page) => {
            if (
              lifetime.closed ||
              selectedIdRef.current !== instantTid ||
              hasNewerHistoryRef.current
            ) {
              return;
            }
            const cleanMessages = dedupeOptimisticPollMessages(page.messages);
            setMessages((prevMsgs) => {
              const reconciled = reconcileFreshThreadPage(
                prevMsgs,
                cleanMessages,
                serverClockOffsetMsRef.current,
              );
              if (reconciled === prevMsgs) return prevMsgs;
              return mergeOutboxIntoMessages(
                instantTid,
                reconciled,
                outboxByThreadRef.current,
                serverClockOffsetMsRef.current,
              );
            });
            setHasMoreHistory((prev) =>
              cleanMessages.length === 0 ? false : prev || page.has_more,
            );
          })
          .catch(() => undefined);
      };
      if (bootHit) {
        lifetime.after(runBackgroundRefresh, 350);
      } else {
        runBackgroundRefresh();
      }
    }
    setShowScrollDown(false);
    setUnreadBelow(0);
    floatingDatePillRef.current?.clear();
    setDatePickerOpen(false);
    setLiveUnreadMentionIds(new Set());
    setVisitedMentionIds(new Set());
    void refreshPinnedMessages(selectedId);
    const initialLoadPromise = useInstantMessages
      ? Promise.resolve({
          messages: instantHit!.messages,
          has_more: instantHit!.hasMore,
        })
      : bridge.loadMessages(selectedId, undefined, true);
    void initialLoadPromise
      .then(async (page) => {
        if (lifetime.closed) return;
        const pending = pendingJumpRef.current;
        if (pending && pending.threadId === selectedId) {
          pendingJumpRef.current = null;
          stickToBottomRef.current = false;
          const localPendingMatch = resolveLocalQuoteTarget(
            page.messages,
            pending.msgId,
            pending.hint,
          );
          let resolvedTargetId = localPendingMatch?.msg_id || pending.msgId;
          if (!localPendingMatch) {
            let targetTs = pending.ts;
            if (targetTs === undefined) {
              const found = await bridge
                .getMessageById(selectedId, pending.msgId, pending.hint)
                .catch(() => null);
              if (lifetime.closed) return;
              if (found) {
                targetTs = found.ts;
                resolvedTargetId = found.msg_id || resolvedTargetId;
              }
            }
            if (targetTs !== undefined) {
              const around = await bridge.loadMessagesAround(selectedId, targetTs);
              if (lifetime.closed) return;
              setMessages(
                mergeOutboxIntoMessages(
                  selectedId,
                  dedupeOptimisticPollMessages(around.messages),
                  outboxByThreadRef.current,
                ),
              );
              setHasMoreHistory(Boolean(around.has_more));
              setHasNewerHistory(Boolean(around.has_newer));
              if (around.has_newer) {
                setShowScrollDown(true);
              }
            } else {
              setMessages(
                mergeOutboxIntoMessages(
                  selectedId,
                  dedupeOptimisticPollMessages(page.messages),
                  outboxByThreadRef.current,
                ),
              );
              setHasMoreHistory(page.has_more);
              setHasNewerHistory(false);
            }
          } else {
            setMessages(
              mergeOutboxIntoMessages(
                selectedId,
                dedupeOptimisticPollMessages(page.messages),
                outboxByThreadRef.current,
              ),
            );
            setHasMoreHistory(page.has_more);
            setHasNewerHistory(false);
          }
          lifetime.after(() => {
            if (lifetime.closed) return;
            void jumpToMsg(resolvedTargetId, false, pending.hint);
            initialScrollReadyRef.current = true;
          }, 60);
        } else {
          const cleanMessages = dedupeOptimisticPollMessages(page.messages);
          if (useInstantMessages) {
            setMessages((prevMsgs) => {
              const filtered = prevMsgs.filter((m) => m.thread_id === selectedId);
              const reconciled = reconcileFreshThreadPage(
                filtered,
                cleanMessages,
                serverClockOffsetMsRef.current,
              );
              if (reconciled === prevMsgs) return prevMsgs;
              return mergeOutboxIntoMessages(
                selectedId,
                reconciled,
                outboxByThreadRef.current,
                serverClockOffsetMsRef.current,
              );
            });
          } else {
            setMessages(
              mergeOutboxIntoMessages(selectedId, cleanMessages, outboxByThreadRef.current),
            );
          }
          setHasMoreHistory(page.has_more);
          const hideBlockedStickers =
            blockedStickersCfgRef.current.mode === "hide" &&
            blockedStickersCfgRef.current.rules.length > 0;
          const visibleForUnread =
            hideBlockedStickers || recalledDisplayModeRef.current === "hide"
              ? cleanMessages.filter((m) => {
                  if (!shouldIncludeRecalledInTimeline(m, recalledDisplayModeRef.current)) {
                    return false;
                  }
                  if (!hideBlockedStickers) return true;
                  return (
                    m.is_outgoing ||
                    m.is_recalled ||
                    matchBlockedStickerRule(m, blockedStickersCfgRef.current.rules) === null
                  );
                })
              : cleanMessages;
          const targetUnreadId = findFirstUnreadMsgId(visibleForUnread, initWatermark, initUnread);
          if (targetUnreadId) {
            stickToBottomRef.current = false;
            lifetime.frame(() => {
              if (lifetime.closed) return;
              lifetime.frame(() => {
                if (lifetime.closed) return;
                const syncVirtualAnchorNow = () => {
                  const scroller = scrollContainerRef.current;
                  if (!scroller) return;
                  const contentTop = messagesContentRef.current?.offsetTop ?? 0;
                  virtualTimelineRef.current?.commitScrollAnchor(
                    Math.max(0, scroller.scrollTop - contentTop),
                    scroller.clientHeight || 720,
                  );
                  lastObservedScrollTopRef.current = scroller.scrollTop;
                  lastObservedScrollHeightRef.current = scroller.scrollHeight;
                };
                const finalizeUnreadAlignment = () => {
                  if (lifetime.closed) return;
                  syncVirtualAnchorNow();
                  const scroller = scrollContainerRef.current;
                  initialScrollReadyRef.current = true;
                  const distFromBottom = scroller
                    ? Math.max(0, scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight)
                    : 0;
                  const latestVisible = isLatestMessageVisibleInViewport(
                    scroller,
                    visibleForUnread,
                  );
                  if (latestVisible) {
                    latestMsgSeenForThreadRef.current = selectedId;
                  }
                  if (!scroller || distFromBottom < 180 || latestVisible) {
                    stickToBottomRef.current = true;
                    tryAutoMarkReadActiveThread();
                  } else {
                    setShowScrollDown(true);
                    setUnreadBelow(initUnread);
                  }
                };
                lastProgrammaticScrollAtRef.current = performance.now();
                const unreadEl = document.getElementById("unread-divider");
                if (unreadEl) {
                  unreadEl.scrollIntoView({ block: "start" });
                  finalizeUnreadAlignment();
                } else if (scrollVirtualToMsgId(targetUnreadId, "start")) {
                  lifetime.frame(() => {
                    if (lifetime.closed) return;
                    lastProgrammaticScrollAtRef.current = performance.now();
                    document
                      .getElementById("unread-divider")
                      ?.scrollIntoView({ block: "start" });
                    finalizeUnreadAlignment();
                  });
                } else {
                  finalizeUnreadAlignment();
                }

                const el = scrollContainerRef.current;
                let userInteracted = false;
                const markUserInteracted = () => {
                  userInteracted = true;
                };
                if (el) {
                  el.addEventListener("wheel", markUserInteracted, { passive: true });
                  el.addEventListener("pointerdown", markUserInteracted, { passive: true });
                  detachUserWatch = () => {
                    el.removeEventListener("wheel", markUserInteracted);
                    el.removeEventListener("pointerdown", markUserInteracted);
                  };
                }
                lifetime.after(() => {
                  detachUserWatch?.();
                  detachUserWatch = null;
                  if (lifetime.closed || userInteracted || stickToBottomRef.current) return;
                  const divider = document.getElementById("unread-divider");
                  if (divider) {
                    lastProgrammaticScrollAtRef.current = performance.now();
                    divider.scrollIntoView({ block: "start" });
                    syncVirtualAnchorNow();
                    const scroller = scrollContainerRef.current;
                    const latestVisible = isLatestMessageVisibleInViewport(
                      scroller,
                      visibleForUnread,
                    );
                    if (latestVisible) {
                      latestMsgSeenForThreadRef.current = selectedId;
                      stickToBottomRef.current = true;
                      tryAutoMarkReadActiveThread();
                    }
                  }
                }, 150);
              });
            });
          } else {
            stickToBottomRef.current = true;
            lifetime.frame(() => {
              if (lifetime.closed) return;
              lifetime.frame(() => {
                if (lifetime.closed) return;
                if (stickToBottomRef.current) {
                  snapScrollToBottom();
                }
                initialScrollReadyRef.current = true;
                if (pendingMarkReadRef.current === selectedId) {
                  tryAutoMarkReadActiveThread();
                }
              });
            });
            lifetime.after(() => {
              if (lifetime.closed) return;
              initialScrollReadyRef.current = true;
              if (stickToBottomRef.current) {
                snapScrollToBottom();
              }
            }, 120);
            lifetime.after(() => {
              if (lifetime.closed) return;
              if (stickToBottomRef.current) {
                snapScrollToBottom();
              }
            }, 280);
          }
        }
      })
      .catch(() => {
        if (!lifetime.closed) {
          setMessages(getOutboxMessages(outboxByThreadRef.current, selectedId));
        }
      })
      .finally(() => {
        if (!lifetime.closed) setLoadingMessages(false);
      });
    return () => {
      lifetime.close();
      cancelJump();
      detachUserWatch?.();
      detachUserWatch = null;
    };
  }, [
    authed,
    selectedId,
    resetHistory,
    cancelJump,
    jumpToMsg,
    refreshPinnedMessages,
    completeMarkReadForThread,
    tryAutoMarkReadActiveThread,
    isLatestMessageVisibleInViewport,
    snapScrollToBottom,
    scrollVirtualToMsgId,
    replacePendingAttachments,
  ]);

  useEffect(() => {
    if (!authed || isLocked || !selectedId || hasNewerHistory || messages.length === 0) return;
    const cur = threadsRef.current.find((t) => t.id === selectedId);
    if (cur?.is_hidden) {
      recentThreadPagesRef.current.delete(selectedId);
      return;
    }
    saveThreadPageCache(recentThreadPagesRef.current, selectedId, messages, hasMoreHistory);
  }, [authed, isLocked, selectedId, messages, hasMoreHistory, hasNewerHistory]);

  return {
    loadOlderMessages, loadingOlder,
  };
}

export type OpenHistoryModel = ReturnType<typeof useOpenHistory>;
