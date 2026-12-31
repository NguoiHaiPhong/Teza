// One instance per activation, even if the user goes straight back to the same thread.
export function createConversationLifetime(clock: Pick<Window,
  "clearTimeout" | "cancelAnimationFrame" | "requestAnimationFrame" | "setTimeout"
> = window) {
  let closed = false;
  const timers = new Set<number>();
  const frames = new Set<number>();

  return {
    get closed() { return closed; },
    after(fn: () => void, ms: number) {
      if (closed) return;
      const id = clock.setTimeout(() => {
        timers.delete(id);
        if (!closed) fn();
      }, ms);
      timers.add(id);
    },
    frame(fn: () => void) {
      if (closed) return;
      const id = clock.requestAnimationFrame(() => {
        frames.delete(id);
        if (!closed) fn();
      });
      frames.add(id);
    },
    close() {
      closed = true;
      timers.forEach((id) => clock.clearTimeout(id));
      frames.forEach((id) => clock.cancelAnimationFrame(id));
      timers.clear();
      frames.clear();
    },
  };
}
