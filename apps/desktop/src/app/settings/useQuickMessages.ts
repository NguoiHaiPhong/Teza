import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { AccountModel } from "../session/useAccount";
import type { ShortcutsModel } from "../composer/useShortcuts";

interface Inputs {
  account: Pick<AccountModel, "authedRef">;
  shortcuts: Pick<ShortcutsModel, "setQuickMessages" | "setQuickMessagesLoading">;
}

export function useQuickMessages({
  account: { authedRef },
  shortcuts: { setQuickMessages, setQuickMessagesLoading },
}: Inputs) {
  const refreshQuickMessages = useCallback(async (force = false) => {
    if (!authedRef.current) return;
    setQuickMessagesLoading(true);
    try {
      const res = await bridge.quickMessagesList(force);
      if (!authedRef.current) return;
      setQuickMessages(res.items ?? []);
    } catch {
    } finally {
      setQuickMessagesLoading(false);
    }
  }, []);

  return {
    refreshQuickMessages,
  };
}

export type QuickMessagesModel = ReturnType<typeof useQuickMessages>;
