const keys = { send: "teza.typing.send.v1", show: "teza.typing.show.v1" };
export type TypingPrefDirection = keyof typeof keys;

const listeners = new Set<() => void>();
const unsaved: Partial<Record<TypingPrefDirection, boolean>> = {};

export function typingEnabled(direction: TypingPrefDirection): boolean {
  if (unsaved[direction] !== undefined) return unsaved[direction];
  try {
    return localStorage.getItem(keys[direction]) !== "0";
  } catch {
    return true;
  }
}

export function setTypingEnabled(direction: TypingPrefDirection, enabled: boolean): void {
  try {
    localStorage.setItem(keys[direction], enabled ? "1" : "0");
    delete unsaved[direction];
  } catch {
    unsaved[direction] = enabled;
  }
  listeners.forEach((listener) => listener());
}

export function subscribeTypingPrefs(listener: () => void): () => void {
  listeners.add(listener);
  const sync = (event: StorageEvent) => {
    if (!event.key || event.key === keys.send || event.key === keys.show) listener();
  };
  window.addEventListener("storage", sync);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", sync);
  };
}
