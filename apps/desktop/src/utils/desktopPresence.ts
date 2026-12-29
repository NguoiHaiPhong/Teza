// Desktop presence is separate from the WebSocket connection. An idle PC
// must keep receiving messages without telling the server someone is reading.
export const DESKTOP_IDLE_MS = 60_000;
const HEARTBEAT_MS = 45_000;

export type PresenceEvent = "input" | "blur" | "tick" | "reconnect";

export function createDesktopPresence(
  send: (active: boolean) => Promise<unknown>,
  onChange: (active: boolean) => void,
) {
  let lastInput = -Infinity;
  let lastReport = -Infinity;
  let active: boolean | undefined;
  let disposed = false;
  let sending = false;
  let retry = false;
  let pending: boolean | undefined;

  // Serialize opposite transitions. A slow response to a ping must not arrive
  // after a later deactivation, including when Windows resumes from sleep.
  async function flush() {
    if (sending) return;
    sending = true;
    try {
      while (!disposed && pending !== undefined) {
        const next = pending;
        pending = undefined;
        try {
          await send(next);
        } catch {
          // Retry on a timer, never on every keystroke while offline.
          if (active === next) retry = true;
        }
      }
    } finally {
      sending = false;
    }
  }

  function recent(now: number) {
    return now >= lastInput && now - lastInput < DESKTOP_IDLE_MS;
  }

  function update(event: PresenceEvent, foreground: boolean, now: number) {
    if (disposed) return;
    if (event === "blur" || !foreground) lastInput = -Infinity;
    else if (event === "input") lastInput = now;
    const next = foreground && recent(now);
    const changed = active !== next;
    active = next;
    if (changed) onChange(next);
    const retryDue = retry && event === "tick" && now - lastReport >= 15_000;
    if (changed || event === "reconnect" || retryDue || (next && now - lastReport >= HEARTBEAT_MS)) {
      lastReport = now;
      retry = false;
      pending = next;
      void flush();
    }
  }

  return {
    update,
    canRead: (now: number) => !disposed && active === true && recent(now),
    remainingActiveMs: (now: number) =>
      active && !disposed ? Math.max(0, DESKTOP_IDLE_MS - (now - lastInput)) : null,
    dispose: () => { disposed = true; },
  };
}
