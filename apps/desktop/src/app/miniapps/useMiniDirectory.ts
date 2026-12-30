import { useCallback, useEffect, useMemo } from "react";
import { bridge } from "../../bridge";
import { partitionGroupBindings } from "../../utils/miniAppBridge";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { GroupDirectoryModel } from "./useGroupDirectory";
import type { WebAppActionsModel } from "../webapps/useWebAppActions";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  inbox: Pick<InboxModel, "activeThread">;
  miniSessions: Pick<MiniSessionsModel,
    | "setActiveMiniAppPermissions" | "groupMiniAppOverview" | "setGroupMiniAppOverview"
  >;
  groupDirectory: GroupDirectoryModel;
  webAppActions: Pick<WebAppActionsModel, "refreshMiniApps">;
}

export function useMiniDirectory({
  account: { authed },
  inbox: { activeThread },
  miniSessions: {
    setActiveMiniAppPermissions, groupMiniAppOverview, setGroupMiniAppOverview,
  },
  groupDirectory: { refreshGroupMiniApps },
  webAppActions: { refreshMiniApps },
}: Inputs) {
  useEffect(() => {
    if (!authed) return;
    void refreshMiniApps();
  }, [authed, refreshMiniApps]);

  useEffect(() => {
    if (!authed || !activeThread || activeThread.kind !== "group") {
      setGroupMiniAppOverview(null);
      return;
    }
    void refreshGroupMiniApps(activeThread.id);
  }, [authed, activeThread?.id, activeThread?.kind, refreshGroupMiniApps]);

  const activeGroupApprovedMiniApps = useMemo(() => {
    if (!activeThread || activeThread.kind !== "group") return [];
    if (!groupMiniAppOverview || groupMiniAppOverview.group_id !== activeThread.id) return [];
    return partitionGroupBindings(groupMiniAppOverview.bindings).active;
  }, [activeThread, groupMiniAppOverview]);

  const loadPermissionsForActiveSession = useCallback(
    async (appId: string, threadId?: string | null) => {
      try {
        const list = await bridge.miniappListPermissions(appId, threadId ?? null);
        setActiveMiniAppPermissions(Array.isArray(list) ? list : []);
      } catch {
        setActiveMiniAppPermissions([]);
      }
    },
    [],
  );

  return {
    activeGroupApprovedMiniApps, loadPermissionsForActiveSession,
  };
}

export type MiniDirectoryModel = ReturnType<typeof useMiniDirectory>;
