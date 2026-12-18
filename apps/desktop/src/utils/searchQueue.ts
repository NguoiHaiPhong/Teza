// Coalesce pending edits per search surface. A new edit also asks the owner
// of any in-flight SQL statement to stop. Never run two requests in parallel.
export function createSearchQueue(delayMs = 80) {
  type Job = { controller: AbortController; task: (signal: AbortSignal) => Promise<void> };
  let running: Job | undefined;
  let pending: Job | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function drain() {
    if (running || timer !== undefined || !pending) return;
    const job = pending;
    pending = undefined;
    running = job;
    void job.task(job.controller.signal).finally(() => {
      running = undefined;
      drain();
    });
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    drain();
  }

  function schedule(task: Job["task"], query = "") {
    clearTimeout(timer);
    running?.controller.abort();
    const job = { controller: new AbortController(), task };
    pending = job;
    // One Latin letter can match most of the index. Preserve explicit
    // single-letter searches and Enter, and leave IMEs and numbers alone.
    timer = setTimeout(flush, /^\p{Script=Latin}$/u.test(query) ? Math.max(delayMs, 240) : delayMs);
    return () => {
      if (running === job) job.controller.abort();
      if (pending !== job) return;
      clearTimeout(timer);
      pending = undefined;
      timer = undefined;
    };
  }

  return { schedule, flush };
}
