import { Suspense } from "react";
import { bridge } from "../../bridge";
import { WebAppWorkspace } from "../shell/lazyWindows";
import type { FeedbackModel } from "../shell/useFeedback";
import type { WebWindowsModel } from "./useWebWindows";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { WebAppSelectionModel } from "./useWebAppSelection";
import type { SuspensionModel } from "./useSuspension";
import type { WebAppActionsModel } from "./useWebAppActions";
import type { WorkspaceFallbackModel } from "../shell/useWorkspaceFallback";
import type { TopBarModel } from "./useTopBar";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  webWindows: Pick<WebWindowsModel, "setActiveWebAppId" | "setWebAppHubOpen">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps">;
  webAppSelection: Pick<WebAppSelectionModel, "embeddedWebApps" | "activeWebApp">;
  suspension: SuspensionModel;
  webAppActions: Pick<WebAppActionsModel, "handleActivateWebApp">;
  workspaceFallback: WorkspaceFallbackModel;
  topBar: TopBarModel;
}

export function EmbeddedWorkspace({
  feedback: { showError },
  webWindows: { setActiveWebAppId, setWebAppHubOpen },
  responsiveLayout: { leaveWebApps },
  webAppSelection: { embeddedWebApps, activeWebApp },
  suspension: { webappSuspended },
  webAppActions: { handleActivateWebApp },
  workspaceFallback: { webAppStageFallback },
  topBar: { webAppTopSlot },
}: Inputs) {
  if (!activeWebApp) return null;
  return (
    <Suspense fallback={webAppStageFallback}>
      <WebAppWorkspace
        app={activeWebApp}
        suspended={webappSuspended}
        topSlot={webAppTopSlot}
        allEmbeddedApps={embeddedWebApps}
        onSelectApp={handleActivateWebApp}
        onBackToHub={() => {
          void bridge.webappHideAll();
          setActiveWebAppId(null);
          setWebAppHubOpen(true);
        }}
        onCloseToChat={leaveWebApps}
        onOpenExternal={(url) => void bridge.openExternalUrl(url).catch(showError)}
        onError={showError}
      />
    </Suspense>
  );
}
