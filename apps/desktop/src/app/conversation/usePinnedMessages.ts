import { useCallback, useMemo } from "react";
import { bridge } from "../../bridge";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "./useInbox";
import type { PinsModel } from "./usePins";

interface Inputs {
  account: Pick<AccountModel, "authedRef" | "myProfileRef">;
  inbox: Pick<InboxModel, "activeThread" | "selectedIdRef">;
  pins: Pick<PinsModel,
    | "pinnedMessages" | "setPinnedMessages" | "pinnedIdx" | "setPinnedListOpen"
    | "dismissedPinBannerByThread"
  >;
}

export function usePinnedMessages({
  account: { authedRef, myProfileRef },
  inbox: { activeThread, selectedIdRef },
  pins: {
    pinnedMessages, setPinnedMessages, pinnedIdx, setPinnedListOpen, dismissedPinBannerByThread,
  },
}: Inputs) {
  const refreshPinnedMessages = useCallback(async (tid: string) => {
    if (!authedRef.current) return;
    const originUid = myProfileRef.current?.uid ?? null;
    try {
      const list = await bridge.listPinnedMessages(tid);
      if (
        authedRef.current &&
        (myProfileRef.current?.uid ?? null) === originUid &&
        selectedIdRef.current === tid
      ) {
        setPinnedMessages(list);
        if (list.length === 0) {
          setPinnedListOpen(false);
        }
      }
    } catch {
    }
  }, []);

  const activePinnedIdx =
    pinnedMessages.length > 0 ? pinnedIdx % pinnedMessages.length : 0;
  const currentPinned =
    pinnedMessages.length > 0 ? pinnedMessages[activePinnedIdx] : null;
  const isPinBannerDismissed = useMemo(() => {
    if (!activeThread || pinnedMessages.length === 0) return false;
    const dismissedIds = dismissedPinBannerByThread[activeThread.id];
    if (!dismissedIds || dismissedIds.length === 0) return false;
    const dismissedSet = new Set(dismissedIds);
    return pinnedMessages.every((pm) => dismissedSet.has(pm.msg_id));
  }, [activeThread, pinnedMessages, dismissedPinBannerByThread]);

  return {
    refreshPinnedMessages, activePinnedIdx, currentPinned, isPinBannerDismissed,
  };
}

export type PinnedMessagesModel = ReturnType<typeof usePinnedMessages>;
