// A running Tauri invoke cannot be unsent. Keep only the newest waiting
// request per search surface, even if the previous invoke outlives its effect.
export function createSearchQueue(delayMs = 80) {
  let running = false;
  let pending: (() => Promise<void>) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function drain() {
    if (running || timer !== undefined || !pending) return;
    const task = pending;
    pending = undefined;
    running = true;
    void task().finally(() => {
      running = false;
      drain();
    });
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    drain();
  }

  function schedule(task: () => Promise<void>) {
    clearTimeout(timer);
    pending = task;
    timer = setTimeout(flush, delayMs);
    return () => {
      if (pending !== task) return;
      clearTimeout(timer);
      pending = undefined;
      timer = undefined;
    };
  }

  return { schedule, flush };
}
