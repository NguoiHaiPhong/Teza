import { Suspense } from "react";
import { MiniAppSidePanel } from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { MiniDirectoryModel } from "./useMiniDirectory";
import type { LaunchMiniAppModel } from "./useLaunchMiniApp";
import type { MiniPanelModel } from "./useMiniPanel";
import type { WorkspaceFallbackModel } from "../shell/useWorkspaceFallback";
import type { CallSurfacesModel } from "../calls/useCallSurfaces";

interface Inputs {
  environment: Pick<EnvironmentModel, "theme">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "activeThread">;
  webWindows: Pick<WebWindowsModel, "setWebAppHubOpen">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniApps" | "setMiniAppFullMode" | "activeMiniAppSession" | "miniAppSessionLoading"
    | "miniAppSessionError" | "activeMiniAppPermissions" | "forwardedToMiniApp"
    | "groupDbUpdateForMiniApp"
  >;
  miniDirectory: Pick<MiniDirectoryModel, "activeGroupApprovedMiniApps">;
  launchMiniApp: Pick<LaunchMiniAppModel,
    | "openMiniAppWithPermissionCheck" | "handleCloseMiniAppSidePanel"
  >;
  miniPanel: Pick<MiniPanelModel,
    | "handleForwardedMiniAppConsumed" | "handleReloadMiniAppSession"
    | "handleSetMiniAppPermission" | "handleMiniAppPermissionRequired"
  >;
  workspaceFallback: WorkspaceFallbackModel;
  callSurfaces: Pick<CallSurfacesModel, "fallbackInlineCallBar">;
}

export function FullMiniApp({
  environment: { theme },
  feedback: { showError },
  lockState: { effectiveLocked },
  inbox: { activeThread },
  webWindows: { setWebAppHubOpen },
  miniSessions: {
    miniApps, setMiniAppFullMode, activeMiniAppSession, miniAppSessionLoading, miniAppSessionError,
    activeMiniAppPermissions, forwardedToMiniApp, groupDbUpdateForMiniApp,
  },
  miniDirectory: { activeGroupApprovedMiniApps },
  launchMiniApp: { openMiniAppWithPermissionCheck, handleCloseMiniAppSidePanel },
  miniPanel: {
    handleForwardedMiniAppConsumed, handleReloadMiniAppSession, handleSetMiniAppPermission,
    handleMiniAppPermissionRequired,
  },
  workspaceFallback: { webAppStageFallback },
  callSurfaces: { fallbackInlineCallBar },
}: Inputs) {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {fallbackInlineCallBar}
      <Suspense fallback={webAppStageFallback}>
        <MiniAppSidePanel
        open
        fullMode
        isLocked={effectiveLocked}
        theme={theme}
        activeThread={
          activeThread
            ? {
                threadId: activeThread.id,
                title: activeThread.title,
                kind: activeThread.kind,
              }
            : null
        }
        personalApps={miniApps}
        groupActiveApps={activeGroupApprovedMiniApps}
        session={activeMiniAppSession}
        loading={miniAppSessionLoading}
        error={miniAppSessionError}
        permissions={activeMiniAppPermissions}
        forwardedEvent={forwardedToMiniApp}
        groupDbEvent={groupDbUpdateForMiniApp}
        onSelectApp={(appId, opts) =>
          void openMiniAppWithPermissionCheck({
            appId,
            mode: "full",
            groupId: opts?.groupId ?? null,
          })
        }
        onReloadSession={handleReloadMiniAppSession}
        onToggleFullMode={() => setMiniAppFullMode(false)}
        onOpenHub={() => {
          setMiniAppFullMode(false);
          setWebAppHubOpen(true);
        }}
        onClose={handleCloseMiniAppSidePanel}
        onForwardedConsumed={handleForwardedMiniAppConsumed}
        onSetPermission={handleSetMiniAppPermission}
        onPermissionRequired={handleMiniAppPermissionRequired}
        onRpcError={showError}
      />
      </Suspense>
    </div>
  );
}
