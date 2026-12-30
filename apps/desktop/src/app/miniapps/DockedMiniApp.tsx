import { Suspense } from "react";
import { MiniAppSidePanel } from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { MiniDirectoryModel } from "./useMiniDirectory";
import type { LaunchMiniAppModel } from "./useLaunchMiniApp";
import type { MiniPanelModel } from "./useMiniPanel";

interface Inputs {
  environment: Pick<EnvironmentModel, "theme">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "activeThread">;
  assistant: Pick<AssistantModel, "aiChatOpen">;
  webWindows: Pick<WebWindowsModel, "setWebAppHubOpen">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniApps" | "miniAppSidePanelOpen" | "miniAppFullMode" | "setMiniAppFullMode"
    | "activeMiniAppSession" | "miniAppSessionLoading" | "miniAppSessionError"
    | "activeMiniAppPermissions" | "forwardedToMiniApp" | "groupDbUpdateForMiniApp"
  >;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
  miniDirectory: Pick<MiniDirectoryModel, "activeGroupApprovedMiniApps">;
  launchMiniApp: Pick<LaunchMiniAppModel,
    | "openMiniAppWithPermissionCheck" | "handleCloseMiniAppSidePanel"
  >;
  miniPanel: Pick<MiniPanelModel,
    | "handleForwardedMiniAppConsumed" | "handleReloadMiniAppSession"
    | "handleSetMiniAppPermission" | "handleMiniAppPermissionRequired"
  >;
}

export function DockedMiniApp({
  environment: { theme },
  feedback: { showError },
  lockState: { effectiveLocked },
  inbox: { activeThread },
  assistant: { aiChatOpen },
  webWindows: { setWebAppHubOpen },
  miniSessions: {
    miniApps, miniAppSidePanelOpen, miniAppFullMode, setMiniAppFullMode, activeMiniAppSession,
    miniAppSessionLoading, miniAppSessionError, activeMiniAppPermissions, forwardedToMiniApp,
    groupDbUpdateForMiniApp,
  },
  responsiveLayout: { layout },
  miniDirectory: { activeGroupApprovedMiniApps },
  launchMiniApp: { openMiniAppWithPermissionCheck, handleCloseMiniAppSidePanel },
  miniPanel: {
    handleForwardedMiniAppConsumed, handleReloadMiniAppSession, handleSetMiniAppPermission,
    handleMiniAppPermissionRequired,
  },
}: Inputs) {
  return (
    <>
      {miniAppSidePanelOpen && !miniAppFullMode && !aiChatOpen && (() => {
        const panelNode = (
          <Suspense fallback={null}>
            <MiniAppSidePanel
              open
              fullMode={false}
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
                  mode: "side-panel",
                  groupId: opts?.groupId ?? null,
                })
              }
              onReloadSession={handleReloadMiniAppSession}
              onToggleFullMode={() => setMiniAppFullMode(true)}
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
        );
        if (layout.autoCompactDrawer) {
          return (
            <>
              <div
                className="fixed inset-x-0 top-9 bottom-0 z-30 bg-black/40"
                onClick={handleCloseMiniAppSidePanel}
              />
              <div className="miniapp-compact-overlay teza-anim-slide-right fixed top-9 bottom-0 right-0 z-40 flex w-[min(420px,100vw)] overflow-hidden shadow-2xl">
                {panelNode}
              </div>
            </>
          );
        }
        return panelNode;
      })()}
    </>
  );
}
