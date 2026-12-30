import { useEffect, useState } from "react";
import type { Target } from "../../domain/parallel";
import { InboxMemory } from "../../domain/parallel";

const openEvent = "teza-open-parallel";
export function openInbox(target: Target = {}) {
  window.dispatchEvent(new CustomEvent(openEvent, { detail: target }));
}

export function useParallelLauncher(enabled: boolean, uid?: string) {
  const [target, setTarget] = useState<Target | null>(null);
  const [memory, setMemory] = useState(() => new InboxMemory());
  useEffect(() => {
    setTarget(null);
    setMemory(new InboxMemory());
    if (!enabled) return;
    function show(event: Event) { setTarget((event as CustomEvent<Target>).detail); }
    function key(event: KeyboardEvent) {
      if (event.key !== "Tab" || !event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      if (document.querySelector("dialog[open]:not([data-parallel])")) return;
      event.preventDefault();
      event.stopPropagation();
      setTarget({ step: event.shiftKey ? -1 : 1 });
    }
    window.addEventListener(openEvent, show);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener(openEvent, show);
      window.removeEventListener("keydown", key, true);
    };
  }, [enabled, uid]);
  return { memory, target: enabled ? target : null, close: () => setTarget(null) };
}
