import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { MiniAppGroupDriverKind } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { AlertsModel } from "../notifications/useAlerts";
import type { GroupDirectoryModel } from "./useGroupDirectory";
import type { WebAppActionsModel } from "../webapps/useWebAppActions";
import type { LaunchMiniAppModel } from "./useLaunchMiniApp";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "selectedIdRef" | "threadsRef">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniAppSidePanelOpen" | "setForwardedToMiniApp" | "forwardedMiniAppSeqRef"
    | "activeMiniAppSessionRef" | "miniAppsRef" | "groupMiniAppOverviewRef"
  >;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  groupDirectory: GroupDirectoryModel;
  webAppActions: Pick<WebAppActionsModel, "refreshMiniApps">;
  launchMiniApp: Pick<LaunchMiniAppModel,
    | "openMiniAppWithPermissionCheck" | "handleCloseMiniAppSidePanel"
  >;
}

export function useMiniAppNavigation({
  environment: { tRef },
  feedback: { showError },
  inbox: { selectedIdRef, threadsRef },
  miniSessions: {
    miniAppSidePanelOpen, setForwardedToMiniApp, forwardedMiniAppSeqRef, activeMiniAppSessionRef,
    miniAppsRef, groupMiniAppOverviewRef,
  },
  alerts: { showSocialNotice },
  groupDirectory: { refreshGroupMiniApps },
  webAppActions: { refreshMiniApps },
  launchMiniApp: { openMiniAppWithPermissionCheck, handleCloseMiniAppSidePanel },
}: Inputs) {
  const handleOpenMiniAppFromCard = useCallback(
    (req: {
      appId: string;
      threadId: string;
      focusRecordId?: string;
      openComments?: boolean;
    }) => {
      const targetThread =
        threadsRef.current.find((th) => th.id === req.threadId) ??
        (selectedIdRef.current
          ? threadsRef.current.find((th) => th.id === selectedIdRef.current)
          : null);
      const groupId = targetThread?.kind === "group" ? targetThread.id : null;
      const curSession = activeMiniAppSessionRef.current;
      const alreadyOpenSameApp = Boolean(
        miniAppSidePanelOpen &&
          curSession &&
          curSession.app_id === req.appId &&
          (curSession.group_id ?? null) === groupId,
      );

      if (!alreadyOpenSameApp) {
        const installed = miniAppsRef.current.find((a) => a.app_id === req.appId);
        const groupBinding = groupMiniAppOverviewRef.current?.bindings.find(
          (b) => b.app_id === req.appId,
        );
        void openMiniAppWithPermissionCheck({
          appId: req.appId,
          mode: "side-panel",
          groupId,
          manifestHint: groupBinding?.manifest ?? installed?.manifest,
          sha256Hint: groupBinding?.sha256 ?? installed?.sha256,
        });
      }

      if (req.focusRecordId) {
        const seq = ++forwardedMiniAppSeqRef.current;
        setForwardedToMiniApp({
          seq,
          targetAppId: req.appId,
          targetGroupId: groupId,
          message: {
            msg_id: req.focusRecordId,
            thread_id: req.threadId,
            sender_id: "",
            sender_name: "",
            text: req.openComments ? "comments" : "post",
            ts: Date.now(),
            msg_type: "teza_bulletin_open",
            attachment_name: null,
          },
        });
      }
    },
    [miniAppSidePanelOpen, openMiniAppWithPermissionCheck],
  );

  const handleInstallLocalMiniApp = useCallback(async () => {
    try {
      const installed = await bridge.miniappInstallLocal(null);
      if (!installed) return;
      await refreshMiniApps();
      showSocialNotice(
        tRef.current("miniAppInstalledToast", { name: installed.manifest.name }),
        "info",
      );
    } catch (err) {
      showError(err);
    }
  }, [refreshMiniApps, showError, showSocialNotice]);

  const handleExportSkillMd = useCallback(async () => {
    try {
      const saved = await bridge.miniappExportSkillMd(null);
      if (!saved) return;
      showSocialNotice(
        tRef.current("miniAppSkillExportedToast", { path: saved.path || saved.file_name }),
        "info",
      );
    } catch (err) {
      showError(err);
    }
  }, [showError, showSocialNotice]);

  const handleToggleMiniAppEnabled = useCallback(
    async (appId: string, enabled: boolean) => {
      try {
        await bridge.miniappSetEnabled(appId, enabled);
        await refreshMiniApps();
        if (!enabled && activeMiniAppSessionRef.current?.app_id === appId) {
          handleCloseMiniAppSidePanel();
        }
      } catch (err) {
        showError(err);
      }
    },
    [handleCloseMiniAppSidePanel, refreshMiniApps, showError],
  );

  const handleUninstallMiniApp = useCallback(
    async (appId: string) => {
      try {
        const removed = await bridge.miniappUninstall(appId);
        if (removed) {
          if (activeMiniAppSessionRef.current?.app_id === appId) {
            handleCloseMiniAppSidePanel();
          }
          await refreshMiniApps();
        }
      } catch (err) {
        showError(err);
      }
    },
    [handleCloseMiniAppSidePanel, refreshMiniApps, showError],
  );

  const handleSetGroupMiniAppDriver = useCallback(
    async (
      groupId: string,
      driverKind: MiniAppGroupDriverKind,
      sharedFolderPath: string,
      hubUrl: string,
    ) => {
      await bridge.miniappGroupSetDriver(groupId, driverKind, sharedFolderPath, hubUrl);
      await refreshGroupMiniApps(groupId);
    },
    [refreshGroupMiniApps],
  );

  const handleSubmitGroupMiniAppLocal = useCallback(
    async (groupId: string) => {
      const binding = await bridge.miniappGroupSubmitLocal(groupId, null);
      if (binding) {
        await refreshGroupMiniApps(groupId);
      }
    },
    [refreshGroupMiniApps],
  );

  const handleInstallGroupBuiltinMiniApp = useCallback(
    async (groupId: string, appId = "vn.teza.overtime-register") => {
      const binding = await bridge.miniappGroupInstallBuiltin(groupId, appId);
      await refreshGroupMiniApps(groupId);
      return binding;
    },
    [refreshGroupMiniApps],
  );

  return {
    handleOpenMiniAppFromCard, handleInstallLocalMiniApp, handleExportSkillMd,
    handleToggleMiniAppEnabled, handleUninstallMiniApp, handleSetGroupMiniAppDriver,
    handleSubmitGroupMiniAppLocal, handleInstallGroupBuiltinMiniApp,
  };
}

export type MiniAppNavigationModel = ReturnType<typeof useMiniAppNavigation>;
