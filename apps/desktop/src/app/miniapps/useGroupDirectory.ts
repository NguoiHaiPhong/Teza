import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { InboxModel } from "../conversation/useInbox";
import type { MiniSessionsModel } from "./useMiniSessions";

interface Inputs {
  inbox: Pick<InboxModel, "selectedIdRef">;
  miniSessions: Pick<MiniSessionsModel, "setGroupMiniAppOverview" | "setGroupMiniAppsLoading">;
}

export function useGroupDirectory({
  inbox: { selectedIdRef },
  miniSessions: { setGroupMiniAppOverview, setGroupMiniAppsLoading },
}: Inputs) {
  const refreshGroupMiniApps = useCallback(async (groupId: string) => {
    const gid = groupId.trim();
    if (!gid) {
      setGroupMiniAppOverview(null);
      return;
    }
    setGroupMiniAppsLoading(true);
    try {
      const overview = await bridge.miniappGroupList(gid);
      if (selectedIdRef.current === gid) {
        setGroupMiniAppOverview(overview);
      }
    } catch {
      if (selectedIdRef.current === gid) {
        setGroupMiniAppOverview(null);
      }
    } finally {
      setGroupMiniAppsLoading(false);
    }
  }, []);

  return {
    refreshGroupMiniApps,
  };
}

export type GroupDirectoryModel = ReturnType<typeof useGroupDirectory>;
