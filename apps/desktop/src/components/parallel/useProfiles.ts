import { useCallback, useEffect, useRef, useState } from "react";
import type { Snapshot } from "../../domain/parallel";
import { profilesIpc, type ProfileRow } from "../../infrastructure/ipc/profiles";
import { parallelIpc } from "../../infrastructure/ipc/parallel";
import { onDesktopEvent } from "../../infrastructure/ipc/desktopEvents";

export function useProfiles() {
  const [profiles, setProfiles] = useState<ProfileRow[]>();
  const [snapshots, setSnapshots] = useState<Record<string, Snapshot | null>>({});
  const [listFailed, setListFailed] = useState(false);

  const loadKeyRef = useRef<(key: string) => Promise<void>>(async () => undefined);
  const reloadAllRef = useRef<() => Promise<void>>(async () => undefined);

  const refresh = useCallback(() => {
    void reloadAllRef.current();
  }, []);

  const refreshKey = useCallback((key: string) => loadKeyRef.current(key), []);

  useEffect(() => {
    let alive = true;
    const running = new Map<string, Promise<void>>();
    const dirty = new Set<string>();
    const liveKeys = new Set<string>();
    let activeKey = "";

    function load(key: string): Promise<void> {
      if (!alive || !liveKeys.has(key)) return Promise.resolve();
      const inFlight = running.get(key);
      if (inFlight) {
        dirty.add(key);
        return inFlight;
      }
      const task = (async () => {
        do {
          dirty.delete(key);
          const data = await parallelIpc.list(key).catch(() => null);
          if (!alive || !liveKeys.has(key)) return;
          setSnapshots(prev => ({ ...prev, [key]: data }));
        } while (dirty.has(key));
      })().finally(() => {
        running.delete(key);
      });
      running.set(key, task);
      return task;
    }
    loadKeyRef.current = load;

    const queue = new Set<string>();
    let timer: number | undefined;
    function invalidate(key: string) {
      if (!alive || !key || !liveKeys.has(key)) return;
      queue.add(key);
      timer ??= window.setTimeout(() => {
        timer = undefined;
        for (const k of queue) void load(k);
        queue.clear();
      }, 200);
    }

    async function reloadAll() {
      try {
        const rows = await profilesIpc.list();
        if (!alive) return;
        const live = rows.filter(p => p.active || (p.background && p.signedIn));
        liveKeys.clear();
        for (const row of live) liveKeys.add(row.key);
        activeKey = live.find(p => p.active)?.key ?? "";
        setListFailed(false);
        setProfiles(live);
        setSnapshots(prev => {
          let changed = false;
          const next: Record<string, Snapshot | null> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (liveKeys.has(k)) next[k] = v;
            else changed = true;
          }
          return changed ? next : prev;
        });
        for (const row of live) void load(row.key);
      } catch {
        if (!alive) return;
        liveKeys.clear();
        activeKey = "";
        setListFailed(true);
        setProfiles([]);
        setSnapshots({});
      }
    }
    reloadAllRef.current = reloadAll;

    const subscriptions: Promise<() => void>[] = [];
    if (profilesIpc.available()) {
      const invalidateActive = () => {
        if (activeKey) invalidate(activeKey);
      };
      subscriptions.push(
        profilesIpc.onInboxChanged(invalidate),
        onDesktopEvent("core://message-new", invalidateActive),
        onDesktopEvent("core://message-updated", invalidateActive),
        onDesktopEvent("core://message-deleted", invalidateActive),
        onDesktopEvent("core://message-recalled", invalidateActive),
        onDesktopEvent("core://threads-updated", invalidateActive),
        onDesktopEvent("core://thread-deleted", invalidateActive),
        onDesktopEvent("core://thread-read-synced", invalidateActive),
      );
      for (const sub of subscriptions) void sub.catch(() => undefined);
    }
    const sent = (event: Event) => invalidate((event as CustomEvent<string>).detail);
    window.addEventListener("teza-inbox-sent", sent);
    void reloadAll();

    return () => {
      alive = false;
      loadKeyRef.current = async () => undefined;
      reloadAllRef.current = async () => undefined;
      window.removeEventListener("teza-inbox-sent", sent);
      window.clearTimeout(timer);
      for (const sub of subscriptions) void sub.then(off => off()).catch(() => undefined);
    };
  }, []);

  return { profiles, snapshots, listFailed, refresh, refreshKey };
}
