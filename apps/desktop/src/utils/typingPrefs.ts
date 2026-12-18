// Device preferences shared by the main window and conversation popouts.
const keys = { send: "teza.typing.send.v1", show: "teza.typing.show.v1" };
type Direction = keyof typeof keys;
const listeners = new Set<() => void>();
const unsaved: Partial<Record<Direction, boolean>> = {};

export function typingEnabled(direction: Direction): boolean {
  if (unsaved[direction] !== undefined) return unsaved[direction];
  try {
    return localStorage.getItem(keys[direction]) !== "0";
  } catch {
    return false;
  }
}

export function setTypingEnabled(direction: Direction, enabled: boolean) {
  try {
    localStorage.setItem(keys[direction], enabled ? "1" : "0");
    delete unsaved[direction];
  } catch {
    // Honor a disabled switch in this window even when storage is unavailable.
    unsaved[direction] = enabled;
  }
  listeners.forEach((listener) => listener());
}

export function subscribeTypingPrefs(listener: () => void) {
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
