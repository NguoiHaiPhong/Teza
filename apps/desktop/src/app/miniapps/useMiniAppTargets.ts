import { useCallback, useMemo } from "react";
import { bridge } from "../../bridge";
import { computeGroupPermissions } from "../../utils/groupAdmin";
import type { MiniAppStoreCatalogItemDto, MiniAppStoreInstallResultDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { AlertsModel } from "../notifications/useAlerts";
import type { GroupDirectoryModel } from "./useGroupDirectory";
import type { WebAppActionsModel } from "../webapps/useWebAppActions";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  account: Pick<AccountModel, "myProfile">;
  inbox: Pick<InboxModel, "threads" | "selectedIdRef">;
  details: Pick<DetailsModel, "threadDetails">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  groupDirectory: GroupDirectoryModel;
  webAppActions: Pick<WebAppActionsModel, "refreshMiniApps">;
}

export function useMiniAppTargets({
  environment: { tRef },
  account: { myProfile },
  inbox: { threads, selectedIdRef },
  details: { threadDetails },
  alerts: { showSocialNotice },
  groupDirectory: { refreshGroupMiniApps },
  webAppActions: { refreshMiniApps },
}: Inputs) {
  const miniAppGroupTargets = useMemo(() => {
    const myUid = myProfile?.uid?.trim() || "";
    return threads
      .filter((th) => th.kind === "group")
      .map((th) => {
        let isAdmin: boolean | null = null;
        if (threadDetails && threadDetails.thread_id === th.id) {
          const perms = computeGroupPermissions(
            myUid,
            threadDetails.creator_id?.trim() || "",
            threadDetails.admin_ids ?? [],
            threadDetails.settings ?? null,
          );
          isAdmin = perms.isLeaderOrDeputy;
        }
        return {
          id: th.id,
          title: th.title || th.id,
          isAdmin,
        };
      });
  }, [threads, threadDetails, myProfile?.uid]);

  const handleProbeGroupAdminRole = useCallback(
    async (groupId: string): Promise<boolean | null> => {
      try {
        const details = await bridge.getThreadDetails(groupId);
        if (!details) return null;
        const myUid = myProfile?.uid?.trim() || "";
        const perms = computeGroupPermissions(
          myUid,
          details.creator_id?.trim() || "",
          details.admin_ids ?? [],
          details.settings ?? null,
        );
        return perms.isLeaderOrDeputy;
      } catch {
        return null;
      }
    },
    [myProfile?.uid],
  );

  const handleStoreAppInstalled = useCallback(
    async (
      result: MiniAppStoreInstallResultDto,
      item: MiniAppStoreCatalogItemDto,
      targetGroupId: string | null,
    ) => {
      await refreshMiniApps();
      if (targetGroupId) {
        if (selectedIdRef.current === targetGroupId) {
          await refreshGroupMiniApps(targetGroupId);
        }
        const isPending = result.group_binding?.status === "pending";
        showSocialNotice(
          isPending
            ? tRef.current("groupMiniAppSubmittedPendingNotice")
            : tRef.current("groupMiniAppActivatedNotice"),
          isPending ? "warn" : "info",
        );
      } else {
        showSocialNotice(
          tRef.current("miniAppInstalledToast", { name: item.name }),
          "info",
        );
      }
    },
    [refreshGroupMiniApps, refreshMiniApps, showSocialNotice],
  );

  const handleQuickBuilderCreated = useCallback(
    async (
      result: MiniAppStoreInstallResultDto,
      meta: { title: string; targetGroupId: string | null },
    ) => {
      await refreshMiniApps();
      if (meta.targetGroupId) {
        if (selectedIdRef.current === meta.targetGroupId) {
          await refreshGroupMiniApps(meta.targetGroupId);
        }
        const isPending = result.group_binding?.status === "pending";
        showSocialNotice(
          isPending
            ? tRef.current("groupMiniAppSubmittedPendingNotice")
            : tRef.current("miniAppBuilderCreatedGroupToast", { name: meta.title }),
          isPending ? "warn" : "info",
        );
      } else {
        showSocialNotice(
          tRef.current("miniAppBuilderCreatedPersonalToast", { name: meta.title }),
          "info",
        );
      }
    },
    [refreshGroupMiniApps, refreshMiniApps, showSocialNotice],
  );

  const handlePostHubChallengeToGroup = useCallback(
    async (groupId: string, challengeMessage: string) => {
      await bridge.sendText(groupId, challengeMessage);
    },
    [],
  );

  return {
    miniAppGroupTargets, handleProbeGroupAdminRole, handleStoreAppInstalled,
    handleQuickBuilderCreated, handlePostHubChallengeToGroup,
  };
}

export type MiniAppTargetsModel = ReturnType<typeof useMiniAppTargets>;
