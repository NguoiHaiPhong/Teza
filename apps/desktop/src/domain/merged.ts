import type { Route, Snapshot, Thread } from "./parallel.ts";

export const unified = "@all";
export type InboxRow = { route: Route; row: Thread };
const sorted = new WeakMap<Snapshot, Thread[]>();

function recent(snapshot: Snapshot) {
  const cached = sorted.get(snapshot);
  if (cached) return cached;
  // Do not change the pinned order used on the individual account tab.
  const rows = [...snapshot.rows].sort((a, b) => b.ts - a.ts);
  sorted.set(snapshot, rows);
  return rows;
}

function normalize(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
}

export function inboxRows(
  snapshots: Record<string, Snapshot | null>, keys: string[], merged: boolean,
  limit: number, unread: boolean, search: string,
): InboxRow[] {
  const needle = normalize(search.trim());
  const sources = keys.flatMap(key => {
    const snapshot = snapshots[key];
    if (!snapshot) return [];
    const rows = merged ? recent(snapshot) : snapshot.rows;
    return [{ key, rows, epoch: snapshot.epoch, next: 0 }];
  });
  // Only advance the winning list. Ties keep the stable order of profile slots.
  const result: InboxRow[] = [];
  while (result.length < limit) {
    let winner: typeof sources[number] | undefined;
    for (const source of sources) {
      while (source.next < source.rows.length) {
        const row = source.rows[source.next];
        if ((!unread || row.unread > 0) && (!needle || normalize(row.title).includes(needle))) break;
        source.next++;
      }
      if (source.next === source.rows.length) continue;
      if (!winner || source.rows[source.next].ts > winner.rows[winner.next].ts) winner = source;
    }
    if (!winner) break;
    const row = winner.rows[winner.next++];
    result.push({ route: { key: winner.key, epoch: winner.epoch, thread: row.id }, row });
  }
  return result;
}

// A conversation can move below the rendered window without changing its owner.
// Explicit filters may hide it, but must never select an unrelated recipient.
export function selectedRow(
  choice: Route | undefined, snapshots: Record<string, Snapshot | null>,
  keys: string[], unread: boolean, search: string,
): Thread | undefined {
  if (!choice || !keys.includes(choice.key)) return;
  const snapshot = snapshots[choice.key];
  if (!snapshot || snapshot.epoch !== choice.epoch) return;
  const row = snapshot.rows.find(r => r.id === choice.thread);
  if (!row || (unread && !row.unread)) return;
  const needle = normalize(search.trim());
  return !needle || normalize(row.title).includes(needle) ? row : undefined;
}
