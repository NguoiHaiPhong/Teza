// Desktop presence mirrors official Zalo PC (`online_configs`):
// - Auto-read (`canRead`) stops immediately on blur/hide/lock or after 60s idle
//   so unread messages are never marked "seen" while the user isn't looking.
// - Server presence (`profile/ping` every 60s while active) simply stops pinging
//   on brief blur (file picker, Alt-Tab, media viewer) and only calls
//   `profile/deactive` on explicit away (lock/hide) or after 3 minutes idle,
//   preventing false "Active 1m ago" drops during active conversations.
export const AUTO_READ_IDLE_MS = 60_000;
export const DESKTOP_IDLE_MS = AUTO_READ_IDLE_MS;
export const PRESENCE_PING_INTERVAL_MS = 60_000;
export const PRESENCE_DEACTIVE_IDLE_MS = 180_000;

export type PresenceEvent = "input" | "blur" | "hide" | "lock" | "tick" | "reconnect";

export function createDesktopPresence(
  send: (active: boolean) => Promise<unknown>,
  onReadStateChange: (canReadNow: boolean) => void,
) {
  let lastInput = -Infinity;
  let lastPingAt = -Infinity;
  let lastDeactiveAttemptAt = -Infinity;
  let readable: boolean | undefined;
  let serverActive: boolean | undefined;
  let inForeground = false;
  let explicitlyAway = false;
  let disposed = false;
  let sending = false;
  let retryState: boolean | undefined;
  let pending: boolean | undefined;

  // Serialize opposite transitions so a slow active ping can never overtake
  // a later deactivation (e.g. lock screen, minimize to tray, sleep resume).
  async function flush() {
    if (sending) return;
    sending = true;
    try {
      while (!disposed && pending !== undefined) {
        const next = pending;
        pending = undefined;
        try {
          await send(next);
          if (retryState === next) retryState = undefined;
        } catch {
          // Retry on a timer, never on every keystroke while offline.
          if (serverActive === next) retryState = next;
        }
      }
    } finally {
      sending = false;
    }
  }

  function queueReport(next: boolean, now: number) {
    serverActive = next;
    if (next) lastPingAt = now;
    else lastDeactiveAttemptAt = now;
    retryState = undefined;
    pending = next;
    void flush();
  }

  function recentForRead(now: number): boolean {
    return now >= lastInput && now - lastInput < AUTO_READ_IDLE_MS;
  }

  function recentForPresence(now: number): boolean {
    return now >= lastInput && now - lastInput < PRESENCE_DEACTIVE_IDLE_MS;
  }

  function update(event: PresenceEvent, foreground: boolean, now: number) {
    if (disposed) return;

    if (event === "lock" || event === "hide") {
      inForeground = false;
      explicitlyAway = true;
      lastInput = -Infinity;
    } else if (event === "blur" || !foreground) {
      inForeground = false;
      // Preserve lastInput across temporary blur so brief focus loss (file dialog,
      // Alt-Tab, media viewer) does not immediately force `profile/deactive`.
    } else if (event === "input") {
      inForeground = true;
      explicitlyAway = false;
      lastInput = now;
    } else {
      // "tick" or "reconnect" while foreground === true
      inForeground = true;
      if (explicitlyAway) {
        // Returning from lock/hide without real input must not auto-read yet.
      }
    }

    const nextReadable = inForeground && !explicitlyAway && recentForRead(now);
    if (readable !== nextReadable) {
      readable = nextReadable;
      onReadStateChange(nextReadable);
    }

    // Explicit away (lock PIN, hide/minimize to tray): deactivate immediately like Zalo PC.
    if (event === "lock" || event === "hide") {
      if (serverActive !== false) {
        queueReport(false, now);
      }
      return;
    }

    // Active foreground user (interacted within AUTO_READ_IDLE_MS):
    // ping on transition to active, on reconnect, or every 60s while actively interacting.
    if (inForeground && !explicitlyAway && recentForRead(now)) {
      const becameActive = serverActive !== true;
      const heartbeatDue = now - lastPingAt >= PRESENCE_PING_INTERVAL_MS;
      const retryDue =
        retryState === true && event === "tick" && now - lastPingAt >= 15_000;
      if (becameActive || event === "reconnect" || heartbeatDue || retryDue) {
        queueReport(true, now);
      }
      return;
    }

    // Background blur or foreground idle:
    // - Within 3 minutes of last real input: stop pinging (like Zalo PC's clearLastActionTimer),
    //   do NOT slam `profile/deactive` so the user stays smoothly online during brief switches.
    // - Once idle reaches 3 minutes (`PRESENCE_DEACTIVE_IDLE_MS`): send `profile/deactive` once.
    const idleExpired = !recentForPresence(now);
    if (idleExpired) {
      const needsDeactive = serverActive === true;
      const retryDue =
        retryState === false &&
        event === "tick" &&
        now - lastDeactiveAttemptAt >= 15_000;
      if (needsDeactive || retryDue) {
        queueReport(false, now);
      }
    }
  }

  function nextWakeDelayMs(now: number): number | null {
    if (disposed) return null;
    let earliest = Infinity;
    if (readable && recentForRead(now)) {
      earliest = Math.min(earliest, Math.max(0, AUTO_READ_IDLE_MS - (now - lastInput)));
    }
    if (serverActive === true && recentForPresence(now)) {
      earliest = Math.min(earliest, Math.max(0, PRESENCE_DEACTIVE_IDLE_MS - (now - lastInput)));
    }
    return Number.isFinite(earliest) ? earliest : null;
  }

  return {
    update,
    canRead: (now: number) =>
      !disposed && inForeground && !explicitlyAway && readable === true && recentForRead(now),
    remainingActiveMs: nextWakeDelayMs,
    dispose: () => {
      disposed = true;
    },
  };
}
