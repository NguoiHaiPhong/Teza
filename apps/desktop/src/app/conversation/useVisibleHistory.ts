import { useMemo } from "react";
import { matchBlockedStickerRule } from "../../utils/blockedStickers";
import {
  countHiddenRecalledMessages, countRecalledMessages, shouldIncludeRecalledInTimeline,
} from "../../utils/recalledDisplay";
import { findFirstUnreadMsgId } from "../../utils/threadState";
import { extractAvailableMessageDays, findUnreadMentionMessageIds } from "../../utils/chatNavigation";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "./useInbox";
import type { ViewportModel } from "./useViewport";
import type { PreferencesModel } from "../settings/usePreferences";

interface Inputs {
  account: Pick<AccountModel, "myProfile">;
  inbox: Pick<InboxModel, "messages" | "activeThread">;
  viewport: Pick<ViewportModel,
    | "liveUnreadMentionIds" | "visitedMentionIds" | "unreadDividerCount" | "unreadWatermarkTs"
    | "visibleMessagesRef"
  >;
  preferences: Pick<PreferencesModel, "blockedStickersCfg" | "recalledDisplayMode">;
}

export function useVisibleHistory({
  account: { myProfile },
  inbox: { messages, activeThread },
  viewport: {
    liveUnreadMentionIds, visitedMentionIds, unreadDividerCount, unreadWatermarkTs,
    visibleMessagesRef,
  },
  preferences: { blockedStickersCfg, recalledDisplayMode },
}: Inputs) {
  const visibleMessages = useMemo(() => {
    const hideBlocked =
      blockedStickersCfg.mode === "hide" && blockedStickersCfg.rules.length > 0;
    if (!hideBlocked && recalledDisplayMode !== "hide") {
      return messages;
    }
    return messages.filter((m) => {
      if (!shouldIncludeRecalledInTimeline(m, recalledDisplayMode)) return false;
      if (!hideBlocked) return true;
      return (
        m.is_outgoing ||
        m.is_recalled ||
        matchBlockedStickerRule(m, blockedStickersCfg.rules) === null
      );
    });
  }, [messages, blockedStickersCfg.mode, blockedStickersCfg.rules, recalledDisplayMode]);
  visibleMessagesRef.current = visibleMessages;

  const recalledCountInActiveChat = useMemo(
    () => countRecalledMessages(messages),
    [messages],
  );
  const hiddenRecalledCountInActiveChat = useMemo(
    () => countHiddenRecalledMessages(messages, recalledDisplayMode),
    [messages, recalledDisplayMode],
  );

  const firstUnreadMsgId = useMemo(
    () => findFirstUnreadMsgId(visibleMessages, unreadWatermarkTs, unreadDividerCount),
    [visibleMessages, unreadWatermarkTs, unreadDividerCount],
  );

  const availableMessageDays = useMemo(
    () => extractAvailableMessageDays(visibleMessages),
    [visibleMessages],
  );

  const unreadMentionIds = useMemo(
    () =>
      findUnreadMentionMessageIds(visibleMessages, {
        myUid: myProfile?.uid,
        myName: myProfile?.display_name,
        threadKind: activeThread?.kind,
        unreadWatermarkTs,
        unreadCount: unreadDividerCount,
        extraUnreadIds: liveUnreadMentionIds,
        visitedIds: visitedMentionIds,
      }),
    [
      visibleMessages,
      myProfile?.uid,
      myProfile?.display_name,
      activeThread?.kind,
      unreadWatermarkTs,
      unreadDividerCount,
      liveUnreadMentionIds,
      visitedMentionIds,
    ],
  );

  return {
    visibleMessages, recalledCountInActiveChat, hiddenRecalledCountInActiveChat, firstUnreadMsgId,
    availableMessageDays, unreadMentionIds,
  };
}

export type VisibleHistoryModel = ReturnType<typeof useVisibleHistory>;
