import { useCallback, useEffect, useState } from "react";
import type { Snapshot } from "../../domain/parallel";
import { profilesIpc, type ProfileRow } from "../../infrastructure/ipc/profiles";
import { parallelIpc } from "../../infrastructure/ipc/parallel";
import { onDesktopEvent } from "../../infrastructure/ipc/desktopEvents";

export function useProfiles() {
  const [profiles, setProfiles] = useState<ProfileRow[]>();
  const [snapshots, setSnapshots] = useState<Record<string, Snapshot | null>>({});
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(n => n + 1), []);
  useEffect(() => {
    let alive = true;
    const running = new Set<string>();
    const dirty = new Set<string>();
    async function load(key: string) {
      if (!alive) return;
      if (running.has(key)) { dirty.add(key); return; }
      running.add(key);
      do {
        dirty.delete(key);
        const data = await parallelIpc.list(key).catch(() => null);
        if (!alive) return;
        setSnapshots(prev => ({ ...prev, [key]: data }));
      } while (dirty.has(key));
      running.delete(key);
    }
    const subscriptions: Promise<() => void>[] = [];
    const queue = new Set<string>();
    let timer: number | undefined;
    function invalidate(key: string) {
      if (!alive) return;
      queue.add(key);
      timer ??= window.setTimeout(() => {
        timer = undefined;
        for (const k of queue) void load(k);
        queue.clear();
      }, 200);
    }
    const sent = (event: Event) => invalidate((event as CustomEvent<string>).detail);
    window.addEventListener("teza-inbox-sent", sent);
    void profilesIpc.list().then(rows => {
      if (!alive) return;
      const live = rows.filter(p => p.active || (p.background && p.signedIn));
      setProfiles(live);
      const current = live.find(p => p.active);
      if (profilesIpc.available() && current) {
        subscriptions.push(
          profilesIpc.onInboxChanged(invalidate),
          onDesktopEvent("core://message-new", () => invalidate(current.key)),
          onDesktopEvent("core://message-updated", () => invalidate(current.key)),
          onDesktopEvent("core://message-deleted", () => invalidate(current.key)),
          onDesktopEvent("core://message-recalled", () => invalidate(current.key)),
          onDesktopEvent("core://threads-updated", () => invalidate(current.key)),
          onDesktopEvent("core://thread-deleted", () => invalidate(current.key)),
          onDesktopEvent("core://thread-read-synced", () => invalidate(current.key)),
        );
        for (const sub of subscriptions) void sub.catch(() => undefined);
      }
      for (const row of live) void load(row.key);
    }).catch(() => { if (alive) { setProfiles([]); setSnapshots({}); } });
    return () => {
      alive = false;
      window.removeEventListener("teza-inbox-sent", sent);
      window.clearTimeout(timer);
      for (const sub of subscriptions) void sub.then(off => off()).catch(() => undefined);
    };
  }, [version]);
  return { profiles, snapshots, refresh };
}
