import { useCallback } from "react";
import {
  computeEffectiveInAppMaxVisible, extendNotifyStackAfterHover, markNotifyItemLeaving,
  mergeNotifyStack, nextNotifyTickDelayMs, NOTIFY_FLUSH_MS, NOTIFY_HOVER_MAX_MS,
  removeNotifyThreadImmediate, tickNotifyStack, type NotifyStackItem,
} from "../../utils/notifyStack";
import type { NotifyToastPayload } from "../../types";
import type { LockStateModel } from "../security/useLockState";
import type { ToastsModel } from "./useToasts";

interface Inputs {
  lockState: Pick<LockStateModel, "isLockedRef">;
  toasts: Pick<ToastsModel,
    | "setInAppNotifyToasts" | "setInAppToastHovered" | "notifyPrefsRef" | "inAppToastsRef"
    | "inAppToastHoveredRef" | "inAppToastPendingRef" | "inAppToastFlushTimerRef"
    | "inAppToastTickTimerRef" | "inAppToastHoverGuardRef"
  >;
}

export function useToastStack({
  lockState: { isLockedRef },
  toasts: {
    setInAppNotifyToasts, setInAppToastHovered, notifyPrefsRef, inAppToastsRef, inAppToastHoveredRef,
    inAppToastPendingRef, inAppToastFlushTimerRef, inAppToastTickTimerRef, inAppToastHoverGuardRef,
  },
}: Inputs) {
  const clearInAppToastTimers = useCallback(() => {
    if (inAppToastFlushTimerRef.current !== null) {
      window.clearTimeout(inAppToastFlushTimerRef.current);
      inAppToastFlushTimerRef.current = null;
    }
    if (inAppToastTickTimerRef.current !== null) {
      window.clearTimeout(inAppToastTickTimerRef.current);
      inAppToastTickTimerRef.current = null;
    }
    if (inAppToastHoverGuardRef.current !== null) {
      window.clearTimeout(inAppToastHoverGuardRef.current);
      inAppToastHoverGuardRef.current = null;
    }
  }, []);

  const scheduleInAppToastTick = useCallback((items: readonly NotifyStackItem[]) => {
    if (inAppToastTickTimerRef.current !== null) {
      window.clearTimeout(inAppToastTickTimerRef.current);
      inAppToastTickTimerRef.current = null;
    }
    const delay = nextNotifyTickDelayMs(items, Date.now(), inAppToastHoveredRef.current);
    if (delay === null) return;
    inAppToastTickTimerRef.current = window.setTimeout(() => {
      inAppToastTickTimerRef.current = null;
      const now = Date.now();
      const { next, changed } = tickNotifyStack(
        inAppToastsRef.current,
        now,
        inAppToastHoveredRef.current,
      );
      if (changed) {
        inAppToastsRef.current = next;
        setInAppNotifyToasts(next);
      }
      scheduleInAppToastTick(next);
    }, delay);
  }, []);

  const clearAllInAppNotifyToasts = useCallback(() => {
    inAppToastPendingRef.current = [];
    clearInAppToastTimers();
    inAppToastHoveredRef.current = false;
    setInAppToastHovered(false);
    if (inAppToastsRef.current.length > 0) {
      inAppToastsRef.current = [];
      setInAppNotifyToasts([]);
    }
  }, [clearInAppToastTimers]);

  const enqueueInAppNotifyToast = useCallback(
    (payload: NotifyToastPayload) => {
      if (isLockedRef.current) return;
      inAppToastPendingRef.current.push(payload);
      if (inAppToastFlushTimerRef.current !== null) return;
      inAppToastFlushTimerRef.current = window.setTimeout(() => {
        inAppToastFlushTimerRef.current = null;
        const batch = inAppToastPendingRef.current;
        inAppToastPendingRef.current = [];
        if (batch.length === 0 || isLockedRef.current) return;
        const limit = computeEffectiveInAppMaxVisible(
          notifyPrefsRef.current.maxVisible,
          typeof window !== "undefined" ? window.innerHeight : 760,
        );
        const next = mergeNotifyStack(inAppToastsRef.current, batch, Date.now(), limit);
        inAppToastsRef.current = next;
        setInAppNotifyToasts(next);
        scheduleInAppToastTick(next);
      }, NOTIFY_FLUSH_MS);
    },
    [scheduleInAppToastTick],
  );

  const dismissInAppNotifyToast = useCallback(
    (idOrKey: string) => {
      const next = markNotifyItemLeaving(inAppToastsRef.current, idOrKey, Date.now());
      if (next !== inAppToastsRef.current) {
        inAppToastsRef.current = next;
        setInAppNotifyToasts(next);
      }
      scheduleInAppToastTick(next);
    },
    [scheduleInAppToastTick],
  );

  const dismissInAppNotifyThread = useCallback(
    (threadId: string) => {
      const tid = threadId.trim();
      if (!tid) return;
      if (inAppToastPendingRef.current.length > 0) {
        inAppToastPendingRef.current = inAppToastPendingRef.current.filter(
          (item) => item.thread_id !== tid,
        );
      }
      const next = removeNotifyThreadImmediate(inAppToastsRef.current, tid);
      if (next !== inAppToastsRef.current) {
        inAppToastsRef.current = next;
        setInAppNotifyToasts(next);
        scheduleInAppToastTick(next);
      }
    },
    [scheduleInAppToastTick],
  );

  const handleInAppNotifyHoverChange = useCallback(
    (nextHovered: boolean) => {
      if (inAppToastHoverGuardRef.current !== null) {
        window.clearTimeout(inAppToastHoverGuardRef.current);
        inAppToastHoverGuardRef.current = null;
      }
      if (nextHovered) {
        inAppToastHoverGuardRef.current = window.setTimeout(() => {
          inAppToastHoverGuardRef.current = null;
          handleInAppNotifyHoverChange(false);
        }, NOTIFY_HOVER_MAX_MS);
      }
      if (inAppToastHoveredRef.current === nextHovered) return;
      inAppToastHoveredRef.current = nextHovered;
      setInAppToastHovered(nextHovered);
      if (!nextHovered) {
        const extended = extendNotifyStackAfterHover(inAppToastsRef.current, Date.now());
        if (extended !== inAppToastsRef.current) {
          inAppToastsRef.current = extended;
          setInAppNotifyToasts(extended);
        }
        scheduleInAppToastTick(extended);
      } else {
        scheduleInAppToastTick(inAppToastsRef.current);
      }
    },
    [scheduleInAppToastTick],
  );

  return {
    clearInAppToastTimers, scheduleInAppToastTick, clearAllInAppNotifyToasts,
    enqueueInAppNotifyToast, dismissInAppNotifyToast, dismissInAppNotifyThread,
    handleInAppNotifyHoverChange,
  };
}

export type ToastStackModel = ReturnType<typeof useToastStack>;
