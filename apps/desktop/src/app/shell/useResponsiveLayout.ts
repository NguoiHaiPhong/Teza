import { useCallback, useEffect, useMemo, useRef } from "react";
import { bridge } from "../../bridge";
import { computeLayoutMode, resolveSingleModeTransition } from "../../utils/threadState";
import type { EnvironmentModel } from "./useEnvironment";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { LayoutStateModel } from "./useLayoutState";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  inbox: Pick<InboxModel, "selectedIdRef">;
  details: Pick<DetailsModel, "drawerOpen" | "setDrawerOpen">;
  people: Pick<PeopleModel, "setContactsOpen">;
  layoutState: Pick<LayoutStateModel,
    | "setWindowWidth" | "windowWidth" | "mobilePane" | "setMobilePane" | "chatPaneVisibleRef"
    | "progressiveEscStateRef"
  >;
  webWindows: Pick<WebWindowsModel, "setActiveWebAppId" | "setWebAppHubOpen">;
  miniSessions: Pick<MiniSessionsModel, "setMiniAppSidePanelOpen" | "setMiniAppFullMode">;
}

export function useResponsiveLayout({
  environment: { isPopoutMode },
  inbox: { selectedIdRef },
  details: { drawerOpen, setDrawerOpen },
  people: { setContactsOpen },
  layoutState: {
    setWindowWidth, windowWidth, mobilePane, setMobilePane, chatPaneVisibleRef,
    progressiveEscStateRef,
  },
  webWindows: { setActiveWebAppId, setWebAppHubOpen },
  miniSessions: { setMiniAppSidePanelOpen, setMiniAppFullMode },
}: Inputs) {
  const leaveWebApps = useCallback(() => {
    setActiveWebAppId(null);
    setWebAppHubOpen(false);
    setMiniAppFullMode(false);
    if (!selectedIdRef.current) {
      setMobilePane("list");
    }
    void bridge.webappHideAll();
  }, []);

  const layout = useMemo(
    () => computeLayoutMode(windowWidth, false),
    [windowWidth],
  );
  const layoutModeRef = useRef(layout.mode);
  layoutModeRef.current = layout.mode;
  progressiveEscStateRef.current.hasCompactDrawer = Boolean(drawerOpen && layout.autoCompactDrawer);
  const chatPaneVisible = isPopoutMode || !(layout.mode === "single" && mobilePane === "list");
  chatPaneVisibleRef.current = chatPaneVisible;
  const prevAutoCompactDrawerRef = useRef(layout.autoCompactDrawer);
  const prevLayoutModeRef = useRef(layout.mode);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!prevAutoCompactDrawerRef.current && layout.autoCompactDrawer) {
      setDrawerOpen(false);
    }
    prevAutoCompactDrawerRef.current = layout.autoCompactDrawer;
  }, [layout.autoCompactDrawer]);

  useEffect(() => {
    const transition = resolveSingleModeTransition(
      prevLayoutModeRef.current,
      layout.mode,
      Boolean(selectedIdRef.current),
    );
    prevLayoutModeRef.current = layout.mode;
    if (transition.nextMobilePane) {
      setMobilePane(transition.nextMobilePane);
    }
    if (transition.enteredSingleWithActiveChat) {
      setDrawerOpen(false);
      setContactsOpen(false);
      setMiniAppSidePanelOpen(false);
      setMiniAppFullMode(false);
    }
  }, [layout.mode]);

  return {
    leaveWebApps, layout, layoutModeRef, chatPaneVisible,
  };
}

export type ResponsiveLayoutModel = ReturnType<typeof useResponsiveLayout>;
