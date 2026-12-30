import type { ThreadDto } from "../../../types.ts";

type Contact = Pick<ThreadDto, "id" | "kind" | "avatar" | "title" | "alias">;

// Timeline lookups depend on identity, not the inbox order or unread counters.
// The projection omits previews so activity in other conversations can reuse it.
export function createDirectorySnapshot(read: () => readonly Contact[]) {
  let source: readonly Contact[] | undefined;
  let index = new Map<string, Contact>();
  let snapshot: readonly Contact[] = [];
  return () => {
    const threads = read();
    if (source === threads) return snapshot;
    source = threads;
    let count = 0;
    let changed = false;
    for (const thread of threads) {
      if (thread.kind !== "direct") continue;
      count++;
      const prev = index.get(thread.id);
      if (!prev || prev.title !== thread.title || prev.avatar !== thread.avatar || prev.alias !== thread.alias) {
        changed = true;
        break;
      }
    }
    if (changed || count !== index.size) {
      index = new Map();
      for (const { id, kind, avatar, title, alias } of threads) {
        if (kind === "direct") index.set(id, { id, kind, avatar, title, alias });
      }
      snapshot = Array.from(index.values());
    }
    return snapshot;
  };
}
