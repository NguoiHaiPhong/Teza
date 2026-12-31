import { useCallback, useEffect, useRef, useState } from "react";
import type { Snapshot } from "../../domain/parallel";
import { profilesIpc, type ProfileRow } from "../../infrastructure/ipc/profiles";
import { parallelIpc } from "../../infrastructure/ipc/parallel";
import { onDesktopEvent } from "../../infrastructure/ipc/desktopEvents";

export interface ProfilesStoreState {
  allProfiles?: ProfileRow[];
  profiles?: ProfileRow[];
  snapshots: Record<string, Snapshot | null>;
  listFailed: boolean;
  refresh: () => Promise<void>;
  refreshKey: (key: string) => Promise<void>;
}

export function useProfiles(options?: {
  enabled?: boolean;
  activeOpen?: boolean;
  sessionKey?: string;
}): ProfilesStoreState {
  const enabled = options?.enabled ?? true;
  const activeOpen = options?.activeOpen ?? true;
  const sessionKey = options?.sessionKey ?? "";

  const [allProfiles, setAllProfiles] = useState<ProfileRow[]>();
  const [profiles, setProfiles] = useState<ProfileRow[]>();
  const [snapshots, setSnapshots] = useState<Record<string, Snapshot | null>>({});
  const [listFailed, setListFailed] = useState(false);

  const activeOpenRef = useRef(activeOpen);
  activeOpenRef.current = activeOpen;

  const loadKeyRef = useRef<(key: string) => Promise<void>>(async () => undefined);
  const reloadAllRef = useRef<() => Promise<void>>(async () => undefined);

  const refresh = useCallback(() => reloadAllRef.current(), []);
  const refreshKey = useCallback((key: string) => loadKeyRef.current(key), []);

  useEffect(() => {
    if (!enabled) {
      setAllProfiles(undefined);
      setProfiles(undefined);
      setSnapshots({});
      setListFailed(false);
      return;
    }

    let alive = true;
    const running = new Map<string, Promise<void>>();
    const dirty = new Set<string>();
    const liveKeys = new Set<string>();
    let activeKey = "";
    let multiAccount = false;

    function shouldLoadSnapshots(): boolean {
      return activeOpenRef.current || multiAccount;
    }

    function load(key: string): Promise<void> {
      if (!alive || !liveKeys.has(key) || !shouldLoadSnapshots()) return Promise.resolve();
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
          setSnapshots((prev) => ({ ...prev, [key]: data }));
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
      if (!alive || !key || !liveKeys.has(key) || !shouldLoadSnapshots()) return;
      queue.add(key);
      timer ??= window.setTimeout(() => {
        timer = undefined;
        for (const k of queue) void load(k);
        queue.clear();
      }, 200);
    }

    let latestRequest = 0;
    async function reloadAll() {
      const request = ++latestRequest;
      try {
        const rows = await profilesIpc.list();
        if (!alive || request !== latestRequest) return;
        const live = rows.filter((p) => p.active || (p.background && p.signedIn));
        multiAccount = rows.length > 1;
        liveKeys.clear();
        for (const row of live) liveKeys.add(row.key);
        activeKey = live.find((p) => p.active)?.key ?? "";
        setListFailed(false);
        setAllProfiles(rows);
        setProfiles(live);
        setSnapshots((prev) => {
          let changed = false;
          const next: Record<string, Snapshot | null> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (liveKeys.has(k)) next[k] = v;
            else changed = true;
          }
          return changed ? next : prev;
        });
        if (shouldLoadSnapshots()) {
          for (const row of live) void load(row.key);
        }
      } catch {
        if (!alive || request !== latestRequest) return;
        liveKeys.clear();
        activeKey = "";
        multiAccount = false;
        setListFailed(true);
        setAllProfiles([]);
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
        profilesIpc.onStatus(() => { void reloadAll(); }),
        profilesIpc.onInboxChanged((slot) => {
          if (!liveKeys.has(slot)) {
            void reloadAll();
            return;
          }
          invalidate(slot);
        }),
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
      for (const sub of subscriptions) void sub.then((off) => off()).catch(() => undefined);
    };
  }, [enabled, sessionKey]);

  useEffect(() => {
    if (!enabled || !activeOpen) return;
    void reloadAllRef.current();
  }, [enabled, activeOpen]);

  return { allProfiles, profiles, snapshots, listFailed, refresh, refreshKey };
}
