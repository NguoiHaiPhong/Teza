import { useRef, useState } from "react";
import { loadWebAppsConfig, type WebAppsConfig } from "../../utils/webApps";

export function useWebWindows() {
  const [webAppsCfg, setWebAppsCfg] = useState<WebAppsConfig>(() => loadWebAppsConfig());
  const [activeWebAppId, setActiveWebAppId] = useState<string | null>(null);
  const [lastOpenedWebAppId, setLastOpenedWebAppId] = useState<string | null>(null);
  const [webAppHubOpen, setWebAppHubOpen] = useState<boolean>(false);

  const webAppInlineTopActiveRef = useRef(false);

  const hasActiveWebAppRef = useRef<boolean>(false);
  const webAppHubOpenRef = useRef<boolean>(false);

  return {
    setWebAppsCfg, webAppsCfg, activeWebAppId, setActiveWebAppId, lastOpenedWebAppId,
    setLastOpenedWebAppId, setWebAppHubOpen, webAppHubOpen, webAppInlineTopActiveRef,
    hasActiveWebAppRef, webAppHubOpenRef,
  };
}

export type WebWindowsModel = ReturnType<typeof useWebWindows>;
