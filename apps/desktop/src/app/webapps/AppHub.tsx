import { Suspense } from "react";
import { bridge } from "../../bridge";
import { WebAppHub } from "../shell/lazyWindows";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "./useWebWindows";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { WebAppActionsModel } from "./useWebAppActions";
import type { MiniDirectoryModel } from "../miniapps/useMiniDirectory";
import type { LaunchMiniAppModel } from "../miniapps/useLaunchMiniApp";
import type { MiniAppNavigationModel } from "../miniapps/useMiniAppNavigation";
import type { GroupAppsModel } from "../miniapps/useGroupApps";
import type { AiBuilderModel } from "../miniapps/useAiBuilder";
import type { MiniAppTargetsModel } from "../miniapps/useMiniAppTargets";
import type { WorkspaceFallbackModel } from "../shell/useWorkspaceFallback";
import type { BackgroundBannerModel } from "../ai/useBackgroundBanner";
import type { CallSurfacesModel } from "../calls/useCallSurfaces";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "activeThread" | "selectedIdRef">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  assistant: Pick<AssistantModel, "aiConfig">;
  webWindows: Pick<WebWindowsModel, "webAppsCfg" | "lastOpenedWebAppId" | "setWebAppHubOpen">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniApps" | "miniAppsLoading" | "activeMiniAppSession" | "setMiniAppQuickBuilderCtx"
    | "setMiniAppPermModal"
  >;
  webAppActions: WebAppActionsModel;
  miniDirectory: Pick<MiniDirectoryModel, "activeGroupApprovedMiniApps">;
  launchMiniApp: Pick<LaunchMiniAppModel, "openMiniAppWithPermissionCheck">;
  miniAppNavigation: Pick<MiniAppNavigationModel,
    | "handleInstallLocalMiniApp" | "handleExportSkillMd" | "handleToggleMiniAppEnabled"
    | "handleUninstallMiniApp"
  >;
  groupApps: Pick<GroupAppsModel, "handleActivateGroupBuiltinFromHub">;
  aiBuilder: Pick<AiBuilderModel, "handleQuickBuildMiniAppWithAi" | "handleForkMiniAppWithAi">;
  miniAppTargets: Pick<MiniAppTargetsModel,
    | "miniAppGroupTargets" | "handleProbeGroupAdminRole" | "handleStoreAppInstalled"
  >;
  workspaceFallback: WorkspaceFallbackModel;
  backgroundBanner: BackgroundBannerModel;
  callSurfaces: Pick<CallSurfacesModel, "fallbackInlineCallBar">;
}

export function AppHub({
  feedback: { showError },
  inbox: { activeThread, selectedIdRef },
  layoutState: { setMobilePane },
  assistant: { aiConfig },
  webWindows: { webAppsCfg, lastOpenedWebAppId, setWebAppHubOpen },
  miniSessions: {
    miniApps, miniAppsLoading, activeMiniAppSession, setMiniAppQuickBuilderCtx, setMiniAppPermModal,
  },
  webAppActions: { handleWebAppsCfgChange, handleActivateWebApp, refreshMiniApps },
  miniDirectory: { activeGroupApprovedMiniApps },
  launchMiniApp: { openMiniAppWithPermissionCheck },
  miniAppNavigation: {
    handleInstallLocalMiniApp, handleExportSkillMd, handleToggleMiniAppEnabled,
    handleUninstallMiniApp,
  },
  groupApps: { handleActivateGroupBuiltinFromHub },
  aiBuilder: { handleQuickBuildMiniAppWithAi, handleForkMiniAppWithAi },
  miniAppTargets: { miniAppGroupTargets, handleProbeGroupAdminRole, handleStoreAppInstalled },
  workspaceFallback: { webAppStageFallback },
  backgroundBanner: { aiBackgroundBanner },
  callSurfaces: { fallbackInlineCallBar },
}: Inputs) {
  return (
    <Suspense fallback={webAppStageFallback}>
      <WebAppHub
        config={webAppsCfg}
        lastActiveId={lastOpenedWebAppId}
        topSlot={
          <>
            {fallbackInlineCallBar}
            {aiBackgroundBanner}
          </>
        }
        miniApps={miniApps}
        miniAppsLoading={miniAppsLoading}
        activeMiniAppId={activeMiniAppSession?.app_id ?? null}
        activeGroupId={activeThread?.kind === "group" ? activeThread.id : null}
        activeGroupTitle={activeThread?.kind === "group" ? activeThread.title : null}
        activeGroupApprovedAppIds={activeGroupApprovedMiniApps.map((b) => b.app_id)}
        groupTargets={miniAppGroupTargets}
        canBuildWithAi={Boolean(aiConfig?.enabled)}
        onChangeConfig={handleWebAppsCfgChange}
        onLaunch={handleActivateWebApp}
        onOpenExternal={(url) => void bridge.openExternalUrl(url).catch(showError)}
        onRefreshMiniApps={() => void refreshMiniApps()}
        onLaunchMiniApp={(appId, mode) =>
          void openMiniAppWithPermissionCheck({
            appId,
            mode,
            groupId:
              activeThread?.kind === "group" &&
              miniApps.find((m) => m.app_id === appId)?.scope === "group"
                ? activeThread.id
                : null,
          })
        }
        onActivateGroupBuiltinMiniApp={handleActivateGroupBuiltinFromHub}
        onToggleMiniAppEnabled={handleToggleMiniAppEnabled}
        onUninstallMiniApp={handleUninstallMiniApp}
        onInstallLocalMiniApp={handleInstallLocalMiniApp}
        onExportSkillMd={handleExportSkillMd}
        onInspectMiniAppPermissions={(manifest, sha256) =>
          setMiniAppPermModal({
            manifest,
            requestedPermissions: manifest.permissions,
            sha256,
            threadId: selectedIdRef.current || null,
            threadTitle: activeThread?.title ?? null,
          })
        }
        onProbeGroupAdminRole={handleProbeGroupAdminRole}
        onStoreAppInstalled={handleStoreAppInstalled}
        onBuildMiniAppWithAi={() => handleQuickBuildMiniAppWithAi()}
        onForkMiniAppWithAi={(app) =>
          handleForkMiniAppWithAi({
            appId: app.app_id,
            name: app.manifest.name,
            version: app.version,
            groupId:
              activeThread?.kind === "group" && app.scope === "group"
                ? activeThread.id
                : undefined,
            groupTitle:
              activeThread?.kind === "group" && app.scope === "group"
                ? activeThread.title
                : undefined,
          })
        }
        onOpenQuickBuilder={() =>
          setMiniAppQuickBuilderCtx({
            open: true,
            groupId: activeThread?.kind === "group" ? activeThread.id : null,
            groupTitle: activeThread?.kind === "group" ? activeThread.title : null,
          })
        }
        onCloseToChat={() => {
          setWebAppHubOpen(false);
          if (!selectedIdRef.current) {
            setMobilePane("list");
          }
        }}
      />
    </Suspense>
  );
}
