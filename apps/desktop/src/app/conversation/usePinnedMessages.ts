import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { InboxModel } from "./useInbox";
import type { PinsModel } from "./usePins";

interface Inputs {
  inbox: Pick<InboxModel, "selectedIdRef">;
  pins: Pick<PinsModel, "setPinnedMessages" | "setPinnedListOpen">;
}

export function usePinnedMessages({
  inbox: { selectedIdRef },
  pins: { setPinnedMessages, setPinnedListOpen },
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

  return {
    refreshPinnedMessages,
  };
}

export type PinnedMessagesModel = ReturnType<typeof usePinnedMessages>;
