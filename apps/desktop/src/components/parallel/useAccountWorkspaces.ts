import { useEffect, useRef } from "react";
import { unified } from "../../domain/merged";
import { accountStep, workspaceRoute } from "../../domain/parallel";
import { useI18n } from "../../i18n";
import { profilesIpc, type ProfileRow } from "../../infrastructure/ipc/profiles";
import { openInbox, type useParallelLauncher } from "./launcher";

export function useAccountWorkspaces(
  parallel: ReturnType<typeof useParallelLauncher>,
  profiles: readonly ProfileRow[] | undefined,
  tab: string,
  warn: (message: string) => void,
) {
  const { t } = useI18n();
  const busy = useRef(false);
  const active = profiles?.find(p => p.active);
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
    if (!active?.coordinator) return;
    const stop = profilesIpc.onWorkspaceReturn(route => {
      switch (route.kind) {
        case "account": close(); break;
        case "unified": openInbox({ key: unified }); break;
        case "manage": openInbox({ manage: true }); break;
        case "add": openInbox({ addAccount: true }); break;
        case "bot": openInbox({ botStudio: true }); break;
      }
    });
    return () => { void stop.then(fn => fn()).catch(() => undefined); };
  }, [active?.coordinator, close]);
}
