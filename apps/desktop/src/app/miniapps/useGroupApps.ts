import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { AlertsModel } from "../notifications/useAlerts";
import type { GroupDirectoryModel } from "./useGroupDirectory";
import type { LaunchMiniAppModel } from "./useLaunchMiniApp";
import type { MiniAppNavigationModel } from "./useMiniAppNavigation";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "setSelectedId" | "threadsRef">;
  webWindows: Pick<WebWindowsModel, "setActiveWebAppId" | "setWebAppHubOpen">;
  miniSessions: Pick<MiniSessionsModel, "activeMiniAppSessionRef" | "miniAppsRef">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  groupDirectory: GroupDirectoryModel;
  launchMiniApp: Pick<LaunchMiniAppModel,
    | "openMiniAppWithPermissionCheck" | "handleCloseMiniAppSidePanel"
  >;
  miniAppNavigation: Pick<MiniAppNavigationModel, "handleInstallGroupBuiltinMiniApp">;
}

export function useGroupApps({
  environment: { tRef },
  feedback: { showError },
  inbox: { setSelectedId, threadsRef },
  webWindows: { setActiveWebAppId, setWebAppHubOpen },
  miniSessions: { activeMiniAppSessionRef, miniAppsRef },
  alerts: { showSocialNotice },
  groupDirectory: { refreshGroupMiniApps },
  launchMiniApp: { openMiniAppWithPermissionCheck, handleCloseMiniAppSidePanel },
  miniAppNavigation: { handleInstallGroupBuiltinMiniApp },
}: Inputs) {
  const handleActivateGroupBuiltinFromHub = useCallback(
    async (groupId: string, appId: string) => {
      try {
        const binding = await handleInstallGroupBuiltinMiniApp(groupId, appId);
        const targetGroup = threadsRef.current.find((th) => th.id === groupId);
        const appName =
          binding.manifest?.name ||
          miniAppsRef.current.find((m) => m.app_id === appId)?.manifest.name ||
          appId;
        if (binding.status === "approved") {
          setSelectedId(groupId);
          setWebAppHubOpen(false);
          setActiveWebAppId(null);
          showSocialNotice(
            tRef.current("miniAppGroupActivatedToast", {
              name: appName,
              group: targetGroup?.title || groupId,
            }),
            "info",
          );
          await openMiniAppWithPermissionCheck({
            appId: binding.app_id,
            mode: "side-panel",
            groupId: binding.group_id,
            manifestHint: binding.manifest,
            sha256Hint: binding.sha256,
          });
        } else {
          showSocialNotice(
            tRef.current("miniAppGroupPendingSubmittedNotice", { name: appName }),
            "info",
          );
        }
      } catch (err) {
        showError(err);
      }
    },
    [handleInstallGroupBuiltinMiniApp, openMiniAppWithPermissionCheck, showError, showSocialNotice],
  );

  const handleReviewGroupMiniApp = useCallback(
    async (
      groupId: string,
      appId: string,
      version: string,
      expectedSha256: string,
      approve: boolean,
      rejectReason?: string,
    ) => {
      await bridge.miniappGroupReview(
        groupId,
        appId,
        version,
        expectedSha256,
        approve,
        rejectReason ?? "",
      );
      await refreshGroupMiniApps(groupId);
    },
    [refreshGroupMiniApps],
  );

  const handleRemoveGroupMiniApp = useCallback(
    async (groupId: string, appId: string, version: string) => {
      await bridge.miniappGroupRemove(groupId, appId, version);
      if (
        activeMiniAppSessionRef.current?.app_id === appId &&
        activeMiniAppSessionRef.current?.group_id === groupId
      ) {
        handleCloseMiniAppSidePanel();
      }
      await refreshGroupMiniApps(groupId);
    },
    [handleCloseMiniAppSidePanel, refreshGroupMiniApps],
  );

  return {
    handleActivateGroupBuiltinFromHub, handleReviewGroupMiniApp, handleRemoveGroupMiniApp,
  };
}

export type GroupAppsModel = ReturnType<typeof useGroupApps>;
