import { useCallback } from "react";
import { bridge } from "../../bridge";
import { saveWebAppsConfig, type WebAppItem, type WebAppsConfig } from "../../utils/webApps";
import type { FeedbackModel } from "../shell/useFeedback";
import type { PeopleModel } from "../contacts/usePeople";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "./useWebWindows";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  people: Pick<PeopleModel, "setContactsOpen">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  assistant: Pick<AssistantModel, "setAiChatOpen">;
  webWindows: Pick<WebWindowsModel,
    | "setWebAppsCfg" | "webAppsCfg" | "activeWebAppId" | "setActiveWebAppId"
    | "setLastOpenedWebAppId" | "setWebAppHubOpen"
  >;
  miniSessions: Pick<MiniSessionsModel, "setMiniApps" | "setMiniAppsLoading" | "setMiniAppFullMode">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
}

export function useWebAppActions({
  feedback: { showError },
  people: { setContactsOpen },
  layoutState: { setMobilePane },
  assistant: { setAiChatOpen },
  webWindows: {
    setWebAppsCfg, webAppsCfg, activeWebAppId, setActiveWebAppId, setLastOpenedWebAppId,
    setWebAppHubOpen,
  },
  miniSessions: { setMiniApps, setMiniAppsLoading, setMiniAppFullMode },
  responsiveLayout: { layout },
}: Inputs) {
  const handleWebAppsCfgChange = useCallback(
    (next: WebAppsConfig) => {
      const prevMap = new Map(webAppsCfg.items.map((x) => [x.id, x]));
      const nextMap = new Map(next.items.map((x) => [x.id, x]));
      const removedIds: string[] = [];
      for (const [id, prevItem] of prevMap) {
        const nextItem = nextMap.get(id);
        if (!nextItem) {
          removedIds.push(id);
          void bridge.webappClose(id);
        } else if (nextItem.url !== prevItem.url || nextItem.openMode !== prevItem.openMode) {
          void bridge.webappClose(id);
        }
      }
      if (removedIds.length > 0) {
        for (const removedId of removedIds) {
          void bridge
            .listWebAppAccounts(removedId)
            .then((accounts) =>
              Promise.allSettled(
                accounts.map((acc) => bridge.deleteWebAppAccount(acc.id)),
              ),
            )
            .catch(() => undefined);
        }
      }
      const nextActiveItem = activeWebAppId ? nextMap.get(activeWebAppId) : undefined;
      if (!next.enabled) {
        setActiveWebAppId(null);
        setLastOpenedWebAppId(null);
        void bridge.webappHideAll();
      } else {
        if (
          activeWebAppId &&
          (!nextActiveItem || nextActiveItem.openMode !== "embedded")
        ) {
          setActiveWebAppId(null);
          void bridge.webappHideAll();
        }
        setLastOpenedWebAppId((prev) => {
          if (!prev) return null;
          const nextLastItem = nextMap.get(prev);
          const prevLastItem = prevMap.get(prev);
          if (
            !nextLastItem ||
            nextLastItem.openMode !== "embedded" ||
            (prevLastItem && nextLastItem.url !== prevLastItem.url)
          ) {
            return null;
          }
          return prev;
        });
      }
      saveWebAppsConfig(next);
      setWebAppsCfg(next);
    },
    [webAppsCfg, activeWebAppId],
  );

  const handleActivateWebApp = useCallback(
    (item: WebAppItem) => {
      if (item.openMode === "external") {
        void bridge.openExternalUrl(item.url).catch(showError);
        return;
      }
      setAiChatOpen(false);
      setContactsOpen(false);
      setWebAppHubOpen(false);
      setMiniAppFullMode(false);
      setActiveWebAppId(item.id);
      setLastOpenedWebAppId(item.id);
      if (layout.mode === "single") setMobilePane("chat");
    },
    [layout.mode, showError],
  );

  const refreshMiniApps = useCallback(async () => {
    setMiniAppsLoading(true);
    try {
      const list = await bridge.miniappListInstalled();
      setMiniApps(Array.isArray(list) ? list : []);
    } catch (err) {
      showError(err);
    } finally {
      setMiniAppsLoading(false);
    }
  }, [showError]);

  return {
    handleWebAppsCfgChange, handleActivateWebApp, refreshMiniApps,
  };
}

export type WebAppActionsModel = ReturnType<typeof useWebAppActions>;
