import { useMemo } from "react";
import type { WebWindowsModel } from "./useWebWindows";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";

interface Inputs {
  webWindows: Pick<WebWindowsModel,
    | "webAppsCfg" | "activeWebAppId" | "webAppHubOpen" | "hasActiveWebAppRef"
  >;
  miniSessions: Pick<MiniSessionsModel, "miniAppSidePanelOpen" | "miniAppFullMode">;
}

export function useWebAppSelection({
  webWindows: { webAppsCfg, activeWebAppId, webAppHubOpen, hasActiveWebAppRef },
  miniSessions: { miniAppSidePanelOpen, miniAppFullMode },
}: Inputs) {
  const embeddedWebApps = useMemo(
    () => webAppsCfg.items.filter((x) => x.openMode === "embedded"),
    [webAppsCfg.items],
  );

  const activeWebApp = useMemo(
    () =>
      webAppsCfg.enabled && activeWebAppId
        ? webAppsCfg.items.find(
            (x) => x.id === activeWebAppId && x.openMode === "embedded",
          ) ?? null
        : null,
    [webAppsCfg, activeWebAppId],
  );
  hasActiveWebAppRef.current = Boolean(activeWebApp);

  const webAppHubVisible = Boolean(webAppHubOpen);
  const miniAppFullVisible = Boolean(miniAppSidePanelOpen && miniAppFullMode);

  return {
    embeddedWebApps, activeWebApp, webAppHubVisible, miniAppFullVisible,
  };
}

export type WebAppSelectionModel = ReturnType<typeof useWebAppSelection>;
