import { useEffect, useSyncExternalStore } from "react";
import { subscribeTypingPrefs, typingEnabled } from "../../utils/typingPrefs.ts";
import type { InboxModel } from "./useInbox";
import type { DraftStorageModel } from "../composer/useDraftStorage";

interface Inputs {
  inbox: Pick<InboxModel, "setTypingByThread" | "typingByThread">;
  draftStorage: Pick<DraftStorageModel, "flushDraftsToStorage">;
}

export function useTyping({
  inbox: { setTypingByThread, typingByThread },
  draftStorage: { flushDraftsToStorage },
}: Inputs) {
  const sendTyping = useSyncExternalStore(subscribeTypingPrefs, () => typingEnabled("send"));
  const showTyping = useSyncExternalStore(subscribeTypingPrefs, () => typingEnabled("show"));
  useEffect(() => {
    if (!showTyping) setTypingByThread({});
  }, [showTyping]);

  const hasActiveTypers = Object.keys(typingByThread).length > 0;
  useEffect(() => {
    if (!hasActiveTypers) return;
    const timer = window.setInterval(() => {
      const cutoff = Date.now() - 10_000;
      setTypingByThread((prev) => {
        let changed = false;
        const next: Record<string, Array<{ senderId: string; ts: number }>> = {};
        for (const [tid, list] of Object.entries(prev)) {
          const kept = list.filter((e) => e.ts >= cutoff);
          if (kept.length !== list.length) changed = true;
          if (kept.length > 0) next[tid] = kept;
        }
        return changed ? next : prev;
      });
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [hasActiveTypers]);

  useEffect(() => {
    window.addEventListener("beforeunload", flushDraftsToStorage);
    return () => {
      window.removeEventListener("beforeunload", flushDraftsToStorage);
      flushDraftsToStorage();
    };
  }, [flushDraftsToStorage]);

  return {
    sendTyping, showTyping,
  };
}

export type TypingModel = ReturnType<typeof useTyping>;
