import { useEffect, useRef } from "react";
import { bridge } from "../../bridge";
import { isValidHiddenPin } from "../../utils/threadState";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { RepliesModel } from "../conversation/useReplies";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { DirectorySyncModel } from "./useDirectorySync";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  lockState: Pick<LockStateModel,
    | "hasHiddenPin" | "setHasHiddenPin" | "setHiddenPinSearchMatched"
    | "setHiddenListUnlocked" | "effectiveLocked"
  >;
  inbox: Pick<InboxModel, "setThreads" | "setSelectedId" | "selectedIdRef" | "threadsRef">;
  sidebarState: Pick<SidebarStateModel, "filterText">;
  replies: Pick<RepliesModel, "setActiveThreadRootId">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  directorySync: Pick<DirectorySyncModel, "updateDesktopPresence">;
}

export function useActivitySync({
  account: { authed },
  lockState: {
    hasHiddenPin, setHasHiddenPin, setHiddenPinSearchMatched, setHiddenListUnlocked, effectiveLocked,
  },
  inbox: { setThreads, setSelectedId, selectedIdRef, threadsRef },
  sidebarState: { filterText },
  replies: { setActiveThreadRootId },
  layoutState: { setMobilePane },
  directorySync: { updateDesktopPresence },
}: Inputs) {
  const presenceLockedRef = useRef(effectiveLocked);
  useEffect(() => {
    if (presenceLockedRef.current === effectiveLocked) return;
    presenceLockedRef.current = effectiveLocked;
    updateDesktopPresence(effectiveLocked ? "lock" : "input");
  }, [effectiveLocked, updateDesktopPresence]);

  useEffect(() => {
    const q = filterText.trim();
    if (!authed || !hasHiddenPin || !isValidHiddenPin(q)) {
      setHiddenPinSearchMatched(false);
      return;
    }
    let cancelled = false;
    void bridge
      .verifyHiddenPin(q)
      .then((matched) => {
        if (!cancelled) setHiddenPinSearchMatched(matched);
      })
      .catch(() => {
        if (!cancelled) setHiddenPinSearchMatched(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authed, hasHiddenPin, filterText]);

  useEffect(() => {
    if (!effectiveLocked) return;
    setHiddenPinSearchMatched(false);
    setHiddenListUnlocked(false);
    const curId = selectedIdRef.current;
    if (curId) {
      const cur = threadsRef.current.find((t) => t.id === curId);
      if (cur?.is_hidden) {
        setSelectedId(null);
      }
    }
  }, [effectiveLocked]);

  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    let unlistenPin: (() => void) | null = null;
    let unlistenHidden: (() => void) | null = null;
    void bridge
      .onHiddenPinChanged((nextHasPin) => {
        if (cancelled) return;
        setHasHiddenPin(nextHasPin);
        if (!nextHasPin) {
          setHiddenPinSearchMatched(false);
          setHiddenListUnlocked(false);
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenPin = fn;
        }
      });
    void bridge
      .onThreadsHidden((hiddenIds) => {
        if (cancelled || hiddenIds.length === 0) return;
        const hiddenSet = new Set(hiddenIds);
        setThreads((prev) =>
          prev.map((t) => (hiddenSet.has(t.id) ? { ...t, is_hidden: true } : t)),
        );
        const curTid = selectedIdRef.current;
        if (curTid && hiddenSet.has(curTid)) {
          setSelectedId(null);
          setActiveThreadRootId(null);
          setMobilePane("list");
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenHidden = fn;
        }
      });
    return () => {
      cancelled = true;
      unlistenPin?.();
      unlistenHidden?.();
    };
  }, [authed]);
}
