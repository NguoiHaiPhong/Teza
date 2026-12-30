import { useCallback, useMemo } from "react";
import { bridge } from "../../bridge";
import type { InboxModel } from "./useInbox";
import type { PinsModel } from "./usePins";

interface Inputs {
  inbox: Pick<InboxModel, "activeThread" | "selectedIdRef">;
  pins: Pick<PinsModel,
    | "pinnedMessages" | "setPinnedMessages" | "pinnedIdx" | "setPinnedListOpen"
    | "dismissedPinBannerByThread"
  >;
}

export function usePinnedMessages({
  inbox: { activeThread, selectedIdRef },
  pins: {
    pinnedMessages, setPinnedMessages, pinnedIdx, setPinnedListOpen, dismissedPinBannerByThread,
  },
}: Inputs) {
  const refreshPinnedMessages = useCallback(async (tid: string) => {
    try {
      const list = await bridge.listPinnedMessages(tid);
      if (selectedIdRef.current === tid) {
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
