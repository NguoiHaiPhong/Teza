import { useCallback, useEffect, useRef } from "react";
import { mergeSingleThreadDraft } from "../../utils/popoutWindow";
import { getDraftsStorageKey } from "../session/preferences";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { DraftsModel } from "./useDrafts";

interface Inputs {
  popoutThreadId: string | null;
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "myProfile" | "myProfileRef">;
  drafts: Pick<DraftsModel, "setDraftsByThread" | "draftsPersistTimerRef" | "draftsSnapshotRef">;
}

export function useDraftStorage({
  popoutThreadId,
  environment: { isPopoutMode },
  account: { myProfile, myProfileRef },
  drafts: { setDraftsByThread, draftsPersistTimerRef, draftsSnapshotRef },
}: Inputs) {
  const flushDraftsToStorage = useCallback(() => {
    if (draftsPersistTimerRef.current !== null) {
      window.clearTimeout(draftsPersistTimerRef.current);
      draftsPersistTimerRef.current = null;
    }
    try {
      const uid = myProfileRef.current?.uid;
      const key = getDraftsStorageKey(uid);
      if (isPopoutMode && popoutThreadId) {
        const merged = mergeSingleThreadDraft(
          localStorage.getItem(key),
          popoutThreadId,
          draftsSnapshotRef.current[popoutThreadId] ?? "",
        );
        localStorage.setItem(key, merged);
        return;
      }
      const entries = Object.entries(draftsSnapshotRef.current).slice(-80);
      localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
    } catch {
    }
  }, [isPopoutMode, popoutThreadId]);

  const loadedDraftsUidRef = useRef<string | null>(null);
  useEffect(() => {
    const uid = myProfile?.uid?.trim() || "";
    if (!uid || loadedDraftsUidRef.current === uid) return;
    loadedDraftsUidRef.current = uid;
    try {
      const scopedKey = getDraftsStorageKey(uid);
      const raw = localStorage.getItem(scopedKey);
      if (raw !== null) {
        const parsed = JSON.parse(raw) as Record<string, string>;
        if (parsed && typeof parsed === "object") {
          draftsSnapshotRef.current = parsed;
          setDraftsByThread(parsed);
          return;
        }
      }
      const legacy = localStorage.getItem("litechat.drafts");
      if (legacy) {
        const parsed = JSON.parse(legacy) as Record<string, string>;
        if (parsed && typeof parsed === "object") {
          draftsSnapshotRef.current = parsed;
          setDraftsByThread(parsed);
          localStorage.setItem(scopedKey, legacy);
          localStorage.removeItem("litechat.drafts");
          return;
        }
      }
    } catch {
    }
    draftsSnapshotRef.current = {};
    setDraftsByThread({});
  }, [myProfile?.uid]);

  return {
    flushDraftsToStorage, loadedDraftsUidRef,
  };
}

export type DraftStorageModel = ReturnType<typeof useDraftStorage>;
