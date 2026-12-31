import { useEffect, useMemo, useRef, useState } from "react";
import { unified } from "../../domain/merged";
import { accountStep, workspaceRoute, type Snapshot } from "../../domain/parallel";
import { useI18n } from "../../i18n";
import {
  profilesIpc,
  type ProfileRow,
  type WorkspaceBotBadge,
  type WorkspaceChrome,
} from "../../infrastructure/ipc/profiles";
import { openInbox, type useParallelLauncher } from "./launcher";

export function useAccountWorkspaces(
  parallel: ReturnType<typeof useParallelLauncher>,
  profiles: readonly ProfileRow[] | undefined,
  tab: string,
  warn: (message: string) => void,
  chromeSource?: {
    snapshots: Record<string, Snapshot | null>;
    primaryUnreadCount: number;
    bot: WorkspaceBotBadge;
  },
): WorkspaceChrome | null {
  const { t } = useI18n();
  const busy = useRef(false);
  const [workerChrome, setWorkerChrome] = useState<WorkspaceChrome | null>(null);
  const active = profiles?.find(p => p.active);
  const isCoordinator = active?.coordinator === true;
  const isWorker = active?.coordinator === false;
  const { close, navigate, onStep } = parallel;

  useEffect(() => {
    onStep.current = step => {
      const next = accountStep(profiles ?? [], parallel.target ? tab : undefined, step);
      if (!next) return;
      if (next.primary) close();
      else openInbox({ key: next.key });
    };
    navigate.current = target => {
      // Preview builds have no per-profile processes.
      if (active?.coordinator === undefined) return false;
      if (target.key === active.key && !target.thread) {
        close();
        return true;
      }
      const route = workspaceRoute(target, active.key, !active.coordinator, unified);
      if (!route) return false;
      if (!busy.current) {
        busy.current = true;
        void profilesIpc.openWorkspace(route)
          .catch(() => warn(t("workspaceUnavailable")))
          .finally(() => { busy.current = false; });
      }
      return true;
    };
    return () => {
      navigate.current = null;
      onStep.current = null;
    };
  }, [active, close, navigate, onStep, parallel.target, profiles, t, tab, warn]);

  useEffect(() => {
    if (!isCoordinator) return;
    const stop = profilesIpc.onWorkspaceReturn(route => {
      switch (route.kind) {
        case "account": close(); break;
        case "unified": openInbox({ key: unified }); break;
        case "manage": openInbox({ manage: true }); break;
        case "add": openInbox({ addAccount: true }); break;
        case "bot": openInbox({ botStudio: true, botTab: route.tab }); break;
      }
    });
    return () => { void stop.then(fn => fn()).catch(() => undefined); };
  }, [isCoordinator, close]);

  const chromeSnapshots = chromeSource?.snapshots;
  const chromePrimaryUnread = chromeSource?.primaryUnreadCount ?? 0;
  const chromeBot = chromeSource?.bot;
  const chromePayload = useMemo<WorkspaceChrome | null>(() => {
    if (!isCoordinator || !chromeSnapshots || !chromeBot || !profiles || profiles.length < 2) return null;
    const unreadByKey: Record<string, number> = {};
    for (const p of profiles) {
      const snap = chromeSnapshots[p.key];
      const snapCount = snap
        ? snap.rows.reduce((sum, r) => sum + (r.muted ? 0 : r.unread), 0)
        : 0;
      unreadByKey[p.key] = p.active ? (snap ? snapCount : chromePrimaryUnread) : snapCount;
    }
    return { unreadByKey, bot: chromeBot };
  }, [isCoordinator, chromeSnapshots, chromePrimaryUnread, chromeBot, profiles]);

  const lastChromeJson = useRef("");
  useEffect(() => {
    if (!chromePayload || !profilesIpc.available()) return;
    const serialized = JSON.stringify(chromePayload);
    if (serialized === lastChromeJson.current) return;
    lastChromeJson.current = serialized;
    void profilesIpc.syncWorkspaceChrome(chromePayload).catch(() => undefined);
  }, [chromePayload]);

  useEffect(() => {
    if (!isWorker || !profilesIpc.available()) {
      setWorkerChrome(null);
      return;
    }
    let alive = true;
    void profilesIpc
      .getWorkspaceChrome()
      .then((initial) => {
        if (alive && initial) setWorkerChrome(initial);
      })
      .catch(() => undefined);
    const stop = profilesIpc.onWorkspaceChrome((next) => {
      if (alive) setWorkerChrome(next);
    });
    return () => {
      alive = false;
      void stop.then(fn => fn()).catch(() => undefined);
    };
  }, [isWorker]);

  return isWorker ? workerChrome : null;
}
