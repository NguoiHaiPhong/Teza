export type Route = { key: string; epoch: number; thread: string };
export type Thread = {
  id: string; title: string; preview: string; ts: number;
  unread: number; pinned: boolean; muted: boolean;
};
export type Message = {
  id: string; ts: number; outgoing: boolean; sender: string; text: string;
  recalled: boolean; type: string; file: string | null; ttl: number;
};
export type Snapshot = { epoch: number; rows: Thread[] };
export type Page = { messages: Message[]; more: boolean };
export type Target = { key?: string; thread?: string; epoch?: number; step?: number };

export function routeId({ key, epoch, thread }: Route) {
  return JSON.stringify([key, epoch, thread]);
}

export function noticeRoute(target: Target, snapshot?: Snapshot | null): Route | undefined {
  if (!target.key || !target.thread || !snapshot || target.epoch !== snapshot.epoch) return;
  if (!snapshot.rows.some(row => row.id === target.thread)) return;
  return { key: target.key, thread: target.thread, epoch: snapshot.epoch };
}

export function cycle(keys: string[], current: string, step: number) {
  if (!keys.length) return "";
  const start = Math.max(0, keys.indexOf(current));
  return keys[(start + step + keys.length) % keys.length];
}

export function validMessages(messages: Message[], now: number) {
  return messages.filter(m => m.ttl <= 0 || m.ts + m.ttl > now);
}

/**
 * Merge a freshly fetched latest page into an already-paginated QuickChat history
 * so background account refreshes or quick sends update/append newest messages
 * without discarding older loaded pages.
 */
export function mergeLatestPage(existing: Message[], latest: Message[]): Message[] {
  if (!existing.length) return latest;
  if (!latest.length) return existing;
  const latestById = new Map<string, Message>();
  for (const m of latest) latestById.set(m.id, m);
  const cutoffTs = latest[0].ts;
  const keptOlder: Message[] = [];
  for (const m of existing) {
    if (latestById.has(m.id)) continue;
    // Keep loaded history older than the newest page window (and any older item
    // with equal ts not superseded in the latest slice).
    if (m.ts <= cutoffTs) {
      keptOlder.push(m);
    }
  }
  return [...keptOlder, ...latest];
}

// Lives only for the unlocked session. Never write worker data to the main profile's storage.
export class InboxMemory {
  last = new Map<string, Route>();
  drafts = new Map<string, string>();
  tab = "";
  merged?: Route;
  excluded = new Set<string>();
  pending = new Map<string, Promise<boolean>>();
  errors = new Set<string>();

  send(route: Route, submit: (destination: Route, text: string) => Promise<unknown>) {
    const destination = { ...route };
    const id = routeId(destination);
    const text = this.drafts.get(id);
    if (!text?.trim() || this.pending.has(id)) return;
    this.errors.delete(id);
    const task = Promise.resolve().then(() => submit(destination, text)).then(() => {
      if (this.drafts.get(id) === text) this.drafts.delete(id);
      return true;
    }, () => {
      this.errors.add(id);
      return false;
    }).finally(() => { this.pending.delete(id); });
    this.pending.set(id, task);
    return task;
  }

  remember(route: Route) {
    this.last.set(route.key, route);
  }
  restore(key: string, snapshot: Snapshot | undefined) {
    const route = this.last.get(key);
    return route && snapshot && snapshot.epoch === route.epoch &&
      snapshot.rows.some(r => r.id === route.thread) ? route : undefined;
  }
}
