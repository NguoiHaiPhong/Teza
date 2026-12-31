import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { bridge, isTauri } from "../../bridge";
import {
  evaluateIncomingBuzzEffect, isBuzzMessage, playBuzzSound, recordIncomingBuzz, resetBuzzStreak,
} from "../../utils/buzz";
import { playMessageSound } from "../../utils/notify";
import { ttsPlayer } from "../../utils/ttsPlayer";
import {
  evaluateNotificationBurst, formatNotificationForSpeech, shouldSpeakIncomingNotification,
} from "../../utils/ttsText";
import { matchBlockedStickerRule } from "../../utils/blockedStickers";
import {
  formatNotificationContent, isMessageRecentForNotification, resolveNotificationThread, shouldNotifyMessage,
} from "../../utils/notifyPrefs";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import {
  isRevocableBlobUrl, mergeOutboxIntoMessages, reconcileOutboxWithIncomingMessage,
  type OutboxByThread,
} from "../../utils/outboxState";
import { messageMentionsCurrentUser } from "../../utils/chatNavigation";
import { onDesktopEvent } from "../../infrastructure/ipc/desktopEvents";
import { ownSubscriptions } from "../../infrastructure/ipc/subscriptions";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { OutboxModel } from "../composer/useOutbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { PreferencesModel } from "../settings/usePreferences";
import type { AssistantModel } from "../ai/useAssistant";
import type { ToastsModel } from "../notifications/useToasts";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { BuzzModel } from "../notifications/useBuzz";
import type { CallStateModel } from "../calls/useCallState";
import type { StagingModel } from "../composer/useStaging";
import type { TezaPeersModel } from "../presence/useTezaPeers";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { DirectorySyncModel } from "../presence/useDirectorySync";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";
import type { ReloadHistoryModel } from "../conversation/useReloadHistory";
import type { DesktopPopupModel } from "../notifications/useDesktopPopup";

interface Inputs {
  popoutThreadId: string | null;
  environment: Pick<EnvironmentModel, "isPopoutMode" | "themeRef" | "tRef" | "uiLangRef">;
  account: Pick<AccountModel, "myProfileRef" | "authedRef">;
  foldersState: Pick<FoldersStateModel, "customFoldersRef">;
  lockState: Pick<LockStateModel, "isLockedRef">;
  inbox: Pick<InboxModel,
    | "setThreads" | "setMessages" | "setTypingByThread" | "selectedIdRef" | "messagesRef"
    | "threadsRef" | "serverClockOffsetMsRef" | "hasNewerHistoryRef"
  >;
  replies: Pick<RepliesModel, "persistLocalThreadLinkRef">;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  layoutState: Pick<LayoutStateModel, "chatPaneVisibleRef">;
  viewport: Pick<ViewportModel,
    | "setShowScrollDown" | "setUnreadBelow" | "setLiveUnreadMentionIds"
    | "setUnreadDividerCount" | "bottomRef" | "scrollContainerRef" | "stickToBottomRef"
    | "lastProgrammaticScrollAtRef" | "pendingMarkReadRef" | "recentlyMarkedReadRef"
  >;
  preferences: Pick<PreferencesModel,
    | "blockedStickersCfgRef" | "ttsConfigRef" | "ttsBurstTrackerRef"
  >;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  toasts: Pick<ToastsModel, "notifyPrefsRef">;
  webWindows: Pick<WebWindowsModel, "hasActiveWebAppRef" | "webAppHubOpenRef">;
  buzz: Pick<BuzzModel,
    | "setBuzzShaking" | "setBuzzToast" | "setBuzzToastHovered" | "buzzStreaksRef"
    | "buzzShakeTimerRef" | "buzzToastTimerRef"
  >;
  callState: Pick<CallStateModel, "isInActiveCallRef">;
  staging: Pick<StagingModel, "commitOutbox" | "markOutboxReconciled">;
  tezaPeers: Pick<TezaPeersModel, "observeIncomingTezaMessages">;
  threadSync: Pick<ThreadSyncModel, "scheduleRefreshLocalThreads">;
  directorySync: Pick<DirectorySyncModel, "canReadHere" | "touchLivePeerActivityRef">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
  reloadHistory: ReloadHistoryModel;
  desktopPopup: DesktopPopupModel;
}

export function useNewMessageEvents({
  popoutThreadId,
  environment: { isPopoutMode, themeRef, tRef, uiLangRef },
  account: { myProfileRef, authedRef },
  foldersState: { customFoldersRef },
  lockState: { isLockedRef },
  inbox: {
    setThreads, setMessages, setTypingByThread, selectedIdRef, messagesRef, threadsRef,
    serverClockOffsetMsRef, hasNewerHistoryRef,
  },
  replies: { persistLocalThreadLinkRef },
  outbox: { outboxByThreadRef },
  details: { setDetailsRefreshTick },
  layoutState: { chatPaneVisibleRef },
  viewport: {
    setShowScrollDown, setUnreadBelow, setLiveUnreadMentionIds, setUnreadDividerCount, bottomRef,
    scrollContainerRef, stickToBottomRef, lastProgrammaticScrollAtRef, pendingMarkReadRef,
    recentlyMarkedReadRef,
  },
  preferences: { blockedStickersCfgRef, ttsConfigRef, ttsBurstTrackerRef },
  assistant: { aiChatOpenRef },
  toasts: { notifyPrefsRef },
  webWindows: { hasActiveWebAppRef, webAppHubOpenRef },
  buzz: {
    setBuzzShaking, setBuzzToast, setBuzzToastHovered, buzzStreaksRef, buzzShakeTimerRef,
    buzzToastTimerRef,
  },
  callState: { isInActiveCallRef },
  staging: { commitOutbox, markOutboxReconciled },
  tezaPeers: { observeIncomingTezaMessages },
  threadSync: { scheduleRefreshLocalThreads },
  directorySync: { canReadHere, touchLivePeerActivityRef },
  readReceipts: { completeMarkReadForThread },
  reloadHistory: { reloadLatestMessages },
  desktopPopup: { triggerNotifyPopup },
}: Inputs) {
  useEffect(() => {
    if (!isTauri()) return;
    return ownSubscriptions([
      onDesktopEvent("core://message-new", (ev) => {
        if (!authedRef.current) return;
        const msg = ev.payload;
        if (!msg.is_outgoing && msg.sender_id) {
          observeIncomingTezaMessages([msg]);
          if (msg.is_live !== false) {
            touchLivePeerActivityRef.current(msg.sender_id, msg.ts || Date.now());
          }
          setTypingByThread((prev) => {
            const list = prev[msg.thread_id];
            if (!list || list.length === 0) return prev;
            const kept = list.filter((e) => e.senderId !== msg.sender_id);
            if (kept.length === list.length) return prev;
            const next = { ...prev };
            if (kept.length === 0) delete next[msg.thread_id];
            else next[msg.thread_id] = kept;
            return next;
          });
        }
        if (msg.is_live === true && msg.ts > 1_000_000_000_000) {
          const sampleOffset = msg.ts - Date.now();
          const curOffset = serverClockOffsetMsRef.current;
          if (curOffset === 0 || Math.abs(sampleOffset - curOffset) <= 5_000) {
            serverClockOffsetMsRef.current = sampleOffset;
          }
        }
        let reconciledTempId: string | null = null;
        const alreadyInActiveMessages =
          msg.thread_id === selectedIdRef.current &&
          messagesRef.current.some((m) => m.msg_id === msg.msg_id);
        if (msg.is_outgoing && !alreadyInActiveMessages) {
          const threadOutbox = outboxByThreadRef.current[msg.thread_id];
          if (threadOutbox && threadOutbox.length > 0) {
            const rec = reconcileOutboxWithIncomingMessage(
              threadOutbox,
              msg,
              serverClockOffsetMsRef.current,
            );
            if (rec.matchedEntry) {
              reconciledTempId = rec.matchedEntry.msg.msg_id;
              markOutboxReconciled(reconciledTempId);
              const nextOutbox: OutboxByThread = { ...outboxByThreadRef.current };
              if (rec.entries.length === 0) {
                delete nextOutbox[msg.thread_id];
              } else {
                nextOutbox[msg.thread_id] = rec.entries;
              }
              commitOutbox(nextOutbox);
              const rootId =
                rec.matchedEntry.attachment?.rootMsgId ?? rec.matchedEntry.gif?.rootMsgId;
              if (rootId) {
                persistLocalThreadLinkRef.current(msg.msg_id, rootId, reconciledTempId);
              }
              const ownedUrl = rec.matchedEntry.attachment?.ownedPreviewUrl;
              if (isRevocableBlobUrl(ownedUrl) && msg.attachment_url !== ownedUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedUrl), 800);
              }
            }
          }
        }
        const matchedThread = threadsRef.current.find((t) => t.id === msg.thread_id);
        const hasThread = Boolean(matchedThread);
        const notificationThread = resolveNotificationThread(msg, matchedThread);
        const isActiveThread = msg.thread_id === selectedIdRef.current;
        const chatVisible =
          !isLockedRef.current &&
          !hasActiveWebAppRef.current &&
          !webAppHubOpenRef.current &&
          !aiChatOpenRef.current &&
          chatPaneVisibleRef.current;
        const el = isActiveThread && chatVisible ? scrollContainerRef.current : null;
        const nearBottom =
          isActiveThread &&
          chatVisible &&
          Boolean(el) &&
          (stickToBottomRef.current ||
            el!.scrollHeight - el!.scrollTop - el!.clientHeight < 140);
        const wasPendingMarkRead = pendingMarkReadRef.current === msg.thread_id;
        const isBlockedSticker =
          matchBlockedStickerRule(msg, blockedStickersCfgRef.current.rules) !== null;
        const readingLive =
          !msg.is_outgoing &&
          nearBottom &&
          canReadHere() &&
          !wasPendingMarkRead;
        const alreadyReadByWatermark =
          msg.is_live === false &&
          (matchedThread?.last_read_in_ts ?? 0) > 0 &&
          msg.ts <= (matchedThread?.last_read_in_ts ?? 0);
        const duplicateInActive =
          isActiveThread && messagesRef.current.some((m) => m.msg_id === msg.msg_id);
        const incUnread =
          !msg.is_outgoing &&
          !readingLive &&
          !isBlockedSticker &&
          !msg.suppress_unread &&
          !alreadyReadByWatermark &&
          !duplicateInActive;
        if (incUnread) {
          const recentRead = recentlyMarkedReadRef.current.get(msg.thread_id);
          if (recentRead && msg.ts > recentRead.readUpToTs) {
            recentlyMarkedReadRef.current.delete(msg.thread_id);
          }
        }
        if (!isBlockedSticker || !hasThread) {
          setThreads((prev) => bumpThreadList(prev, msg, incUnread));
        }
        if (!hasThread) {
          scheduleRefreshLocalThreads();
        }
        if (isActiveThread) {
          if (hasNewerHistoryRef.current) {
            if (msg.attachment_url) {
              setDetailsRefreshTick((n) => n + 1);
            }
            if (msg.is_outgoing) {
              void reloadLatestMessages(msg.thread_id);
            } else if (!isBlockedSticker && !msg.suppress_unread) {
              pendingMarkReadRef.current = msg.thread_id;
              if (!isPopoutMode) void bridge.setActiveThread(null);
              setUnreadBelow((n) => n + 1);
              setShowScrollDown(true);
            }
          } else {
            setMessages((prev) =>
              mergeOutboxIntoMessages(
                msg.thread_id,
                upsertMsg(
                  reconciledTempId ? prev.filter((m) => m.msg_id !== reconciledTempId) : prev,
                  msg,
                  serverClockOffsetMsRef.current,
                ),
                outboxByThreadRef.current,
                serverClockOffsetMsRef.current,
              ),
            );
            if (msg.attachment_url) {
              setDetailsRefreshTick((n) => n + 1);
            }
            if (!msg.is_outgoing) {
              if (readingLive) {
                completeMarkReadForThread(msg.thread_id);
              } else if (!isBlockedSticker && !msg.suppress_unread) {
                pendingMarkReadRef.current = msg.thread_id;
                if (!isPopoutMode) void bridge.setActiveThread(null);
              }
            } else if (wasPendingMarkRead) {
              pendingMarkReadRef.current = null;
              if (!isPopoutMode && canReadHere() && chatVisible) {
                void bridge.setActiveThread(msg.thread_id);
              }
            }
            if (msg.is_outgoing) {
              stickToBottomRef.current = true;
              setUnreadDividerCount(0);
              setUnreadBelow(0);
              setLiveUnreadMentionIds((prev) => (prev.size > 0 ? new Set() : prev));
            }
            if (
              (nearBottom &&
                !wasPendingMarkRead &&
                !(isBlockedSticker && blockedStickersCfgRef.current.mode === "hide")) ||
              msg.is_outgoing
            ) {
              setTimeout(() => {
                lastProgrammaticScrollAtRef.current = performance.now();
                bottomRef.current?.scrollIntoView({
                  behavior: document.visibilityState === "visible" ? "smooth" : "auto",
                });
              }, 40);
            } else if (!msg.is_outgoing && !isBlockedSticker && !msg.suppress_unread) {
              setUnreadBelow((n) => n + 1);
              setShowScrollDown(true);
              if (
                messageMentionsCurrentUser(msg, {
                  myUid: myProfileRef.current?.uid,
                  myName: myProfileRef.current?.display_name,
                })
              ) {
                setLiveUnreadMentionIds((prev) => {
                  if (prev.has(msg.msg_id)) return prev;
                  const next = new Set(prev);
                  next.add(msg.msg_id);
                  return next;
                });
              }
            }
          }
        }
        const isRecent = isMessageRecentForNotification(
          msg,
          Date.now(),
          serverClockOffsetMsRef.current,
        );
        const prefs = notifyPrefsRef.current;
        if (!isBuzzMessage(msg)) {
          resetBuzzStreak(buzzStreaksRef.current, msg.thread_id);
        }
        if (!msg.is_outgoing && isBuzzMessage(msg) && prefs.buzz && !notificationThread?.is_hidden) {
          if (isPopoutMode) {
            if (isRecent && msg.thread_id === popoutThreadId) {
              if (buzzShakeTimerRef.current !== null) {
                window.clearTimeout(buzzShakeTimerRef.current);
                buzzShakeTimerRef.current = null;
              }
              setBuzzShaking(false);
              window.requestAnimationFrame(() => setBuzzShaking(true));
              buzzShakeTimerRef.current = window.setTimeout(() => {
                buzzShakeTimerRef.current = null;
                setBuzzShaking(false);
              }, 1200);
            }
          } else if (isRecent) {
            const streak = recordIncomingBuzz(
              buzzStreaksRef.current,
              msg.thread_id,
              msg.msg_id,
              Date.now(),
            );
            if (!streak.isDuplicate) {
              const locked = isLockedRef.current;
              const desktopTauri = isTauri();
              const runBuzzAlert = (isWindowActive: boolean) => {
                const decision = evaluateIncomingBuzzEffect({
                  msg,
                  isRecent,
                  buzzEnabled: prefs.buzz,
                  isHiddenThread: Boolean(notificationThread?.is_hidden),
                  isLocked: locked,
                  isWindowActive,
                  streakShouldShakeScreen: streak.shouldShakeScreen,
                  isDesktopTauri: desktopTauri,
                });
                if (!decision.shouldTrigger) return;
                if (decision.shouldPlaySound) {
                  playBuzzSound(decision.intenseSound);
                }
                const senderName = msg.sender_name || notificationThread?.title || "Liên hệ";
                if (decision.shouldShowPopup) {
                  triggerNotifyPopup(
                    {
                      thread_id: decision.anonymizePopup ? "" : msg.thread_id,
                      title: decision.anonymizePopup
                        ? "Teza"
                        : notificationThread?.title || msg.sender_name || "Teza",
                      body: decision.anonymizePopup
                        ? streak.count >= 2
                          ? `⚡ BUZZ! (×${streak.count})`
                          : "⚡ BUZZ!"
                        : `${tRef.current("buzzSentByUser", { name: senderName })}${
                            streak.count >= 2 ? ` (×${streak.count})` : ""
                          }`,
                      avatar: decision.anonymizePopup ? "" : notificationThread?.avatar || "",
                      theme: themeRef.current,
                      position: prefs.position,
                      duration_ms: prefs.durationSec * 1000,
                      is_buzz: true,
                      buzz_streak: streak.count,
                      full_screen_buzz: decision.shouldShakeFullScreen,
                      msg_id: msg.msg_id,
                    },
                    { windowFocused: isWindowActive, forceDesktopPopup: true },
                  );
                }
                if (decision.shouldShowInAppToast) {
                  setBuzzToastHovered(false);
                  setBuzzToast({
                    threadId: msg.thread_id,
                    threadTitle: notificationThread?.title || msg.sender_name || msg.thread_id,
                    senderName,
                    streak: streak.count,
                    nonce: Date.now(),
                  });
                  if (buzzToastTimerRef.current !== null) {
                    window.clearTimeout(buzzToastTimerRef.current);
                  }
                  buzzToastTimerRef.current = window.setTimeout(() => {
                    buzzToastTimerRef.current = null;
                    setBuzzToastHovered(false);
                    setBuzzToast(null);
                  }, 5000);
                }
                if (buzzShakeTimerRef.current !== null) {
                  window.clearTimeout(buzzShakeTimerRef.current);
                  buzzShakeTimerRef.current = null;
                }
                if (decision.shouldShakeFullScreen) {
                  setBuzzShaking(false);
                  if (locked || !isWindowActive) {
                    void bridge.buzzShakeScreen().catch(() => undefined);
                  } else {
                    buzzShakeTimerRef.current = window.setTimeout(() => {
                      buzzShakeTimerRef.current = null;
                      void bridge.buzzShakeScreen().catch(() => undefined);
                    }, 60);
                  }
                } else if (decision.shouldShakeWindow) {
                  setBuzzShaking(false);
                  window.requestAnimationFrame(() => setBuzzShaking(true));
                  buzzShakeTimerRef.current = window.setTimeout(() => {
                    buzzShakeTimerRef.current = null;
                    setBuzzShaking(false);
                  }, 1200);
                }
                if (desktopTauri) {
                  void getCurrentWindow()
                    .requestUserAttention(2)
                    .catch(() => undefined);
                }
              };

              if (locked || document.visibilityState !== "visible") {
                runBuzzAlert(false);
              } else if (desktopTauri) {
                void getCurrentWindow()
                  .isFocused()
                  .then((focused) =>
                    runBuzzAlert(Boolean(focused) && document.visibilityState === "visible"),
                  )
                  .catch(() =>
                    runBuzzAlert(document.hasFocus() && document.visibilityState === "visible"),
                  );
              } else {
                runBuzzAlert(document.hasFocus());
              }
            }
          }
        } else if (isRecent && !isPopoutMode) {
          const windowFocused =
            document.hasFocus() && document.visibilityState === "visible";
          const { showPopup, playSound } = shouldNotifyMessage({
            msg,
            thread: notificationThread,
            isActiveThread: !aiChatOpenRef.current && msg.thread_id === selectedIdRef.current,
            windowFocused,
            prefs,
            myUid: myProfileRef.current?.uid ?? "",
            myName: myProfileRef.current?.display_name ?? "",
            blockedStickerRules: blockedStickersCfgRef.current.rules,
          });
          const locked = isLockedRef.current;
          if (playSound && !locked) {
            playMessageSound();
          }
          if (showPopup) {
            const { title, body } = formatNotificationContent({
              msg,
              thread: notificationThread,
              previewMode: locked ? "hidden" : prefs.previewMode,
            });
            triggerNotifyPopup(
              {
                thread_id: locked ? "" : msg.thread_id,
                title,
                body,
                avatar: locked ? "" : notificationThread?.avatar || "",
                theme: themeRef.current,
                position: prefs.position,
                duration_ms: prefs.durationSec * 1000,
                msg_id: msg.msg_id,
              },
              { windowFocused },
            );
          }
          const ttsCfg = ttsConfigRef.current;
          if (
            ttsCfg &&
            shouldSpeakIncomingNotification({
              ttsConfig: ttsCfg,
              msg,
              thread: notificationThread,
              folders: customFoldersRef.current,
              isActiveThread: !aiChatOpenRef.current && msg.thread_id === selectedIdRef.current,
              windowFocused: document.hasFocus() && document.visibilityState === "visible",
              isInActiveCall: isInActiveCallRef.current,
              locked,
              myUid: myProfileRef.current?.uid ?? "",
              myName: myProfileRef.current?.display_name ?? "",
            })
          ) {
            const burst = evaluateNotificationBurst(
              ttsBurstTrackerRef.current,
              msg.thread_id,
              notificationThread?.title || msg.sender_name || "",
              Date.now(),
              4500,
              uiLangRef.current,
            );
            if (burst.mode === "speak_summary") {
              ttsPlayer.enqueue({
                text: burst.text,
                label: notificationThread?.title || "Teza",
                priority: "normal",
              });
            } else if (burst.mode === "speak_single") {
              const spoken = formatNotificationForSpeech({
                msg,
                thread: notificationThread,
                previewMode: prefs.previewMode,
                locked,
                maxChars: ttsCfg.notify_read_max_chars,
                lang: uiLangRef.current,
              });
              if (spoken) {
                ttsPlayer.enqueue({
                  text: spoken,
                  label: notificationThread?.title || msg.sender_name || "Teza",
                  priority: "normal",
                });
              }
            }
          }
        }
      }),
    ]);
  }, [
    scheduleRefreshLocalThreads, completeMarkReadForThread, canReadHere, triggerNotifyPopup,
    reloadLatestMessages, observeIncomingTezaMessages,
  ]);
}
