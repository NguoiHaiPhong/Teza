type SearchTask = (signal: AbortSignal) => Promise<void>;

interface QueuedSearchJob {
  controller: AbortController;
  task: SearchTask;
}

export interface SearchQueue {
  schedule: (task: SearchTask, query?: string) => () => void;
  flush: () => void;
}

export function createSearchQueue(delayMs = 100): SearchQueue {
  let running: QueuedSearchJob | undefined;
  let pending: QueuedSearchJob | undefined;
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
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    drain();
  }

  function schedule(task: SearchTask, query = "") {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    running?.controller.abort();
    const job: QueuedSearchJob = { controller: new AbortController(), task };
    pending = job;
    const effectiveDelay = /^\p{Script=Latin}$/u.test(query)
      ? Math.max(delayMs, 200)
      : delayMs;
    timer = setTimeout(flush, effectiveDelay);
    return () => {
      if (running === job) job.controller.abort();
      if (pending !== job) return;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending = undefined;
    };
  }

  return { schedule, flush };
}
