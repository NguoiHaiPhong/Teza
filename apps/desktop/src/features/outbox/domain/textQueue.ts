// Sequence sends within each conversation. Independent conversations do not wait
// for each other. Reset invalidates pending work and results, even after re-login.
export function createTextQueue() {
  let generation = 0;
  const tails = new Map<string, Promise<void>>();
  return {
    reset() {
      generation++;
      tails.clear();
    },
    enqueue<T>(thread: string, job: {
      authorized(): boolean;
      send(): Promise<T>;
      sent(value: T): void;
      failed(reason: unknown): void;
    }) {
      const owner = generation;
      const active = () => generation === owner && job.authorized();
      const previous = tails.get(thread) ?? Promise.resolve();
      const task = previous.then(async () => {
        if (!active()) return;
        let value: T;
        try {
          value = await job.send();
        } catch (err) {
          if (active()) job.failed(err);
          return;
        }
        if (active()) job.sent(value);
      });
      // A callback exception must not block later work or trigger a second send.
      const release = () => {
        if (tails.get(thread) === tail) tails.delete(thread);
      };
      const tail = task.then(release, release);
      tails.set(thread, tail);
      return task;
    },
  };
}
