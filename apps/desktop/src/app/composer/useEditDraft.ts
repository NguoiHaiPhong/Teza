import { useCallback } from "react";
import type { MessageDto } from "../../types";
import type { RepliesModel } from "../conversation/useReplies";
import type { DraftsModel } from "./useDrafts";
import type { DraftStorageModel } from "./useDraftStorage";

interface Inputs {
  replies: Pick<RepliesModel, "setReplyTo" | "setReplyFocusSeq">;
  drafts: Pick<DraftsModel, "setDraftsByThread" | "draftsPersistTimerRef" | "draftsSnapshotRef">;
  draftStorage: Pick<DraftStorageModel, "flushDraftsToStorage">;
}

export function useEditDraft({
  replies: { setReplyTo, setReplyFocusSeq },
  drafts: { setDraftsByThread, draftsPersistTimerRef, draftsSnapshotRef },
  draftStorage: { flushDraftsToStorage },
}: Inputs) {
  const setDraftForThread = useCallback(
    (tid: string, val: string) => {
      setDraftsByThread((prev) => {
        const cur = prev[tid] ?? "";
        if (cur === val) return prev;
        const next = { ...prev };
        if (!val) {
          delete next[tid];
        } else {
          next[tid] = val;
        }
        draftsSnapshotRef.current = next;
        if (draftsPersistTimerRef.current !== null) {
          window.clearTimeout(draftsPersistTimerRef.current);
        }
        draftsPersistTimerRef.current = window.setTimeout(() => {
          draftsPersistTimerRef.current = null;
          flushDraftsToStorage();
        }, 1000);
        return next;
      });
    },
    [flushDraftsToStorage],
  );

  const handleReplyMessage = useCallback((target: MessageDto) => {
    setReplyTo(target);
    setReplyFocusSeq((n) => n + 1);
  }, []);

  return {
    setDraftForThread, handleReplyMessage,
  };
}

export type EditDraftModel = ReturnType<typeof useEditDraft>;
