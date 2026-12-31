import { useRef, useState } from "react";

export function useDrafts() {
  const [draftsByThread, setDraftsByThread] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem("litechat.drafts");
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });

  const draftsPersistTimerRef = useRef<number | null>(null);
  const draftsSnapshotRef = useRef<Record<string, string>>(draftsByThread);
  const prevMessageMentionCandidatesRef = useRef<Array<{ id: string; name: string }>>([]);

  return {
    draftsByThread, setDraftsByThread, draftsPersistTimerRef, draftsSnapshotRef,
    prevMessageMentionCandidatesRef,
  };
}

export type DraftsModel = ReturnType<typeof useDrafts>;
