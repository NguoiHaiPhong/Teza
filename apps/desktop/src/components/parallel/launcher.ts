import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Target } from "../../domain/parallel";
import { mediaCache } from "./mediaCache";
import { InboxMemory } from "../../domain/parallel";
import { isImeComposingEvent } from "../../utils/searchNormalize";

const openEvent = "teza-open-parallel";
export function openInbox(target: Target = {}) {
  window.dispatchEvent(new CustomEvent(openEvent, { detail: target }));
}

export function isParallelShortcutBlocked(hasBlockingOverlay?: boolean): boolean {
  if (document.querySelector('dialog[open]:not([data-parallel]), [role="dialog"][aria-modal="true"]')) {
    return true;
  }
  const parallelOpen = Boolean(document.querySelector('[data-parallel="open"]'));
  return !parallelOpen && Boolean(hasBlockingOverlay);
}

export function useParallelLauncher(
  enabled: boolean,
  uid?: string,
  hasBlockingOverlayRef?: RefObject<boolean>,
) {
  const navigate = useRef<((target: Target) => boolean) | null>(null);
  const onStep = useRef<((step: number) => void) | null>(null);
  const sessionKey = enabled ? (uid ?? "__session__") : "";
  const [state, setState] = useState<{
    sessionKey: string;
    target: Target | null;
    memory: InboxMemory;
  }>(() => ({ sessionKey, target: null, memory: new InboxMemory() }));

  useEffect(() => {
    const transfers = state.memory.transfers;
    return () => {
      transfers.cancelAll();
      mediaCache.clear();
    };
  }, [state.memory, sessionKey]);

  const effective =
    state.sessionKey === sessionKey
      ? state
      : { sessionKey, target: null, memory: new InboxMemory() };

  useEffect(() => {
    setState((prev) =>
      prev.sessionKey === sessionKey
        ? prev
        : { sessionKey, target: null, memory: new InboxMemory() },
    );
    if (!enabled) return;
    function show(event: Event) {
      const nextTarget = (event as CustomEvent<Target>).detail;
      if (navigate.current?.(nextTarget)) return;
      setState((prev) =>
        prev.sessionKey === sessionKey
          ? { ...prev, target: nextTarget }
          : { sessionKey, target: nextTarget, memory: new InboxMemory() },
      );
    }
    function key(event: KeyboardEvent) {
      if (
        event.key !== "Tab" ||
        !event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        isImeComposingEvent(event)
      ) {
        return;
      }
      if (isParallelShortcutBlocked(hasBlockingOverlayRef?.current)) return;
      event.preventDefault();
      event.stopPropagation();
      onStep.current?.(event.shiftKey ? -1 : 1);
    }
    window.addEventListener(openEvent, show);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener(openEvent, show);
      window.removeEventListener("keydown", key, true);
    };
  }, [enabled, sessionKey, hasBlockingOverlayRef]);

  return {
    onStep,
    navigate,
    memory: effective.memory,
    target: enabled ? effective.target : null,
    close: useCallback(() => setState((prev) => prev.target ? { ...prev, target: null } : prev), []),
  };
}
