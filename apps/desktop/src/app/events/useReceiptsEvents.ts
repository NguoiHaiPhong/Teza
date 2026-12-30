import { useEffect } from "react";
import { bridge, isTauri } from "../../bridge";
import { applyThreadReadSync, bumpThreadList, upsertMsg } from "../../utils/threadState";
import { mergeOutboxIntoMessages } from "../../utils/outboxState";
import type { MessageDto } from "../../types";
import { onDesktopEvent } from "../../infrastructure/ipc/desktopEvents";
import { ownSubscriptions } from "../../infrastructure/ipc/subscriptions";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { ScrollControlsModel } from "../conversation/useScrollControls";
import type { DirectorySyncModel } from "../presence/useDirectorySync";
import type { GroupExitModel } from "../groups/useGroupExit";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authedRef">;
  lockState: Pick<LockStateModel, "isLockedRef">;
  inbox: Pick<InboxModel,
    | "setThreads" | "setMessages" | "setHasMoreHistory" | "selectedIdRef" | "threadsRef"
    | "serverClockOffsetMsRef" | "hasNewerHistoryRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  layoutState: Pick<LayoutStateModel, "chatPaneVisibleRef">;
  viewport: Pick<ViewportModel,
    | "setUnreadBelow" | "setUnreadDividerCount" | "scrollContainerRef" | "stickToBottomRef"
    | "pendingMarkReadRef" | "recentlyMarkedReadRef"
  >;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  webWindows: Pick<WebWindowsModel, "hasActiveWebAppRef" | "webAppHubOpenRef">;
  scrollControls: Pick<ScrollControlsModel, "snapScrollToBottom">;
  directorySync: Pick<DirectorySyncModel, "canReadHere">;
  groupExit: Pick<GroupExitModel, "removeThreadLocallyRef">;
  readReceipts: Pick<ReadReceiptsModel, "completeMarkReadForThread">;
}

export function useReceiptsEvents({
  environment: { isPopoutMode },
  account: { authedRef },
  lockState: { isLockedRef },
  inbox: {
    setThreads, setMessages, setHasMoreHistory, selectedIdRef, threadsRef, serverClockOffsetMsRef,
    hasNewerHistoryRef,
  },
  outbox: { outboxByThreadRef },
  layoutState: { chatPaneVisibleRef },
  viewport: {
    setUnreadBelow, setUnreadDividerCount, scrollContainerRef, stickToBottomRef, pendingMarkReadRef,
    recentlyMarkedReadRef,
  },
  assistant: { aiChatOpenRef },
  webWindows: { hasActiveWebAppRef, webAppHubOpenRef },
  scrollControls: { snapScrollToBottom },
  directorySync: { canReadHere },
  groupExit: { removeThreadLocallyRef },
  readReceipts: { completeMarkReadForThread },
}: Inputs) {
  useEffect(() => {
    if (!isTauri()) return;
    return ownSubscriptions([
      onDesktopEvent("core://thread-deleted", (ev) => {
        if (ev.payload?.thread_id) {
          removeThreadLocallyRef.current(ev.payload.thread_id);
        }
      }),
      onDesktopEvent("core://thread-read-synced", (ev) => {
        const { thread_id, is_unread } = ev.payload;
        if (is_unread) {
          recentlyMarkedReadRef.current.delete(thread_id);
        } else {
          const cur = threadsRef.current.find((t) => t.id === thread_id);
          recentlyMarkedReadRef.current.set(thread_id, {
            markedAt: Date.now(),
            readUpToTs: Math.max(cur?.last_ts ?? 0, cur?.last_read_in_ts ?? 0),
          });
        }
        threadsRef.current = applyThreadReadSync(threadsRef.current, thread_id, is_unread);
        setThreads((prev) => applyThreadReadSync(prev, thread_id, is_unread));
        if (thread_id === selectedIdRef.current) {
          if (!is_unread) {
            setUnreadDividerCount(0);
            setUnreadBelow(0);
            if (pendingMarkReadRef.current === thread_id) {
              pendingMarkReadRef.current = null;
            }
            const el = scrollContainerRef.current;
            const nearBottomOrFlat =
              Boolean(el && el.clientHeight > 0) &&
              (el!.scrollHeight <= el!.clientHeight + 1 ||
                el!.scrollHeight - el!.scrollTop - el!.clientHeight < 90);
            if (
              !isPopoutMode &&
              authedRef.current &&
              !isLockedRef.current &&
              !hasActiveWebAppRef.current &&
              !webAppHubOpenRef.current &&
              !aiChatOpenRef.current &&
              chatPaneVisibleRef.current &&
              canReadHere() &&
              nearBottomOrFlat
            ) {
              void bridge.setActiveThread(thread_id);
            }
          } else if (!isPopoutMode) {
            void bridge.setActiveThread(null);
          }
        }
      }),
      onDesktopEvent("core://thread-receipt", (ev) => {
        const { thread_id, peer_read_ts } = ev.payload;
        setThreads((prev) =>
          prev.map((t) =>
            t.id === thread_id
              ? { ...t, peer_read_ts: Math.max(t.peer_read_ts ?? 0, peer_read_ts) }
              : t,
          ),
        );
      }),
      onDesktopEvent("core://thread-messages-synced",
        (ev) => {
          if (ev.payload.thread_id !== selectedIdRef.current) return;
          if (hasNewerHistoryRef.current) {
            const newest = ev.payload.messages.reduce<MessageDto | null>(
              (best, m) => (!best || m.ts > best.ts ? m : best),
              null,
            );
            if (newest) {
              setThreads((prev) => bumpThreadList(prev, newest, false));
            }
            return;
          }
          const el = scrollContainerRef.current;
          const shouldStick =
            stickToBottomRef.current ||
            !el ||
            el.scrollHeight - el.scrollTop - el.clientHeight < 180;
          if (shouldStick) {
            stickToBottomRef.current = true;
          }
          setMessages((prev) => {
            let next = prev;
            for (const m of ev.payload.messages) {
              next = upsertMsg(next, m, serverClockOffsetMsRef.current);
            }
            return mergeOutboxIntoMessages(
              ev.payload.thread_id,
              next,
              outboxByThreadRef.current,
              serverClockOffsetMsRef.current,
            );
          });
          if (typeof ev.payload.has_more === "boolean") {
            setHasMoreHistory((prev) => prev || Boolean(ev.payload.has_more));
          }
          const newest = ev.payload.messages.reduce<MessageDto | null>(
            (best, m) => (!best || m.ts > best.ts ? m : best),
            null,
          );
          if (newest) {
            setThreads((prev) => bumpThreadList(prev, newest, false));
          }
          if (shouldStick) {
            window.requestAnimationFrame(() => {
              if (stickToBottomRef.current && selectedIdRef.current === ev.payload.thread_id) {
                snapScrollToBottom();
              }
            });
            if (
              pendingMarkReadRef.current !== ev.payload.thread_id &&
              canReadHere() &&
              !isLockedRef.current &&
              !hasActiveWebAppRef.current &&
              !webAppHubOpenRef.current &&
              !aiChatOpenRef.current &&
              chatPaneVisibleRef.current
            ) {
              completeMarkReadForThread(ev.payload.thread_id);
            }
          }
        },
      ),
    ]);
  }, [
    completeMarkReadForThread, canReadHere, snapScrollToBottom,
  ]);
}
