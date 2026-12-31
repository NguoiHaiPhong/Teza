import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { MiniAppManifestDto } from "../../types";
import { getMissingSensitivePermissions } from "../../utils/miniAppBridge";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { MiniDirectoryModel } from "./useMiniDirectory";

interface Inputs {
  inbox: Pick<InboxModel, "selectedIdRef" | "threadsRef">;
  details: Pick<DetailsModel, "setDrawerOpen">;
  people: Pick<PeopleModel, "setContactsOpen">;
  assistant: Pick<AssistantModel, "setAiChatOpen">;
  webWindows: Pick<WebWindowsModel, "setActiveWebAppId" | "setWebAppHubOpen">;
  miniSessions: Pick<MiniSessionsModel,
    | "setMiniAppSidePanelOpen" | "setMiniAppFullMode" | "setActiveMiniAppSession"
    | "setMiniAppSessionLoading" | "setMiniAppSessionError" | "setForwardedToMiniApp"
    | "activeMiniAppSessionRef" | "miniAppsRef" | "groupMiniAppOverviewRef"
    | "setMiniAppPermModal"
  >;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
  miniDirectory: Pick<MiniDirectoryModel, "loadPermissionsForActiveSession">;
}

export function useLaunchMiniApp({
  inbox: { selectedIdRef, threadsRef },
  details: { setDrawerOpen },
  people: { setContactsOpen },
  assistant: { setAiChatOpen },
  webWindows: { setActiveWebAppId, setWebAppHubOpen },
  miniSessions: {
    setMiniAppSidePanelOpen, setMiniAppFullMode, setActiveMiniAppSession, setMiniAppSessionLoading,
    setMiniAppSessionError, setForwardedToMiniApp, activeMiniAppSessionRef, miniAppsRef,
    groupMiniAppOverviewRef, setMiniAppPermModal,
  },
  responsiveLayout: { layout },
  miniDirectory: { loadPermissionsForActiveSession },
}: Inputs) {
  const launchMiniAppSessionNow = useCallback(
    async (opts: {
      appId: string;
      mode?: "side-panel" | "full";
      groupId?: string | null;
      draftId?: string | null;
      sandboxPreview?: boolean;
    }) => {
      const targetTid = selectedIdRef.current || null;
      const openFull = opts.mode === "full";
      setActiveWebAppId(null);
      setWebAppHubOpen(false);
      setAiChatOpen(false);
      setContactsOpen(false);
      setMiniAppSidePanelOpen(true);
      setMiniAppFullMode(openFull);
      if (!openFull && layout.autoCompactDrawer) {
        setDrawerOpen(false);
      }
      setMiniAppSessionLoading(true);
      setMiniAppSessionError(null);

      const prev = activeMiniAppSessionRef.current;
      if (prev) {
        void bridge.miniappCloseSession(prev.session_id).catch(() => undefined);
      }
      try {
        const session = await bridge.miniappOpenSession({
          appId: opts.appId,
          threadId: targetTid,
          groupId: opts.groupId ?? null,
          draftId: opts.draftId ?? null,
          sandboxPreview: Boolean(opts.sandboxPreview),
        });
        setActiveMiniAppSession(session);
        void loadPermissionsForActiveSession(session.app_id, targetTid);
      } catch (err) {
        setActiveMiniAppSession(null);
        setMiniAppSessionError(err instanceof Error ? err.message : String(err));
      } finally {
        setMiniAppSessionLoading(false);
      }
    },
    [layout.autoCompactDrawer, loadPermissionsForActiveSession],
  );

  const openMiniAppWithPermissionCheck = useCallback(
    async (opts: {
      appId: string;
      mode?: "side-panel" | "full";
      groupId?: string | null;
      draftId?: string | null;
      sandboxPreview?: boolean;
      manifestHint?: MiniAppManifestDto;
      sha256Hint?: string;
    }) => {
      const targetTid = selectedIdRef.current || null;
      const installed = miniAppsRef.current.find((a) => a.app_id === opts.appId);
      const groupBinding = groupMiniAppOverviewRef.current?.bindings.find(
        (b) => b.app_id === opts.appId,
      );
      const manifest = opts.manifestHint ?? groupBinding?.manifest ?? installed?.manifest;
      const sha256 = opts.sha256Hint ?? groupBinding?.sha256 ?? installed?.sha256;

      if (manifest && !opts.sandboxPreview) {
        try {
          const existing = await bridge.miniappListPermissions(manifest.id, targetTid);
          const missing = getMissingSensitivePermissions(manifest, existing, targetTid);
          if (missing.length > 0) {
            const targetThread = targetTid
              ? threadsRef.current.find((th) => th.id === targetTid)
              : null;
            setMiniAppPermModal({
              manifest,
              requestedPermissions: missing,
              sha256,
              threadId: targetTid,
              threadTitle: targetThread?.title ?? null,
              onResolved: (allowed) => {
                if (allowed) {
                  void launchMiniAppSessionNow(opts);
                } else {
                  setForwardedToMiniApp((prev) =>
                    prev && prev.targetAppId === opts.appId ? null : prev,
                  );
                }
              },
            });
            return;
          }
        } catch {
        }
      }

      await launchMiniAppSessionNow(opts);
    },
    [launchMiniAppSessionNow],
  );

  const handleCloseMiniAppSidePanel = useCallback(() => {
    const prev = activeMiniAppSessionRef.current;
    if (prev) {
      void bridge.miniappCloseSession(prev.session_id).catch(() => undefined);
    }
    setActiveMiniAppSession(null);
    setMiniAppSessionError(null);
    setMiniAppFullMode(false);
    setMiniAppSidePanelOpen(false);
    setForwardedToMiniApp(null);
  }, []);

  return {
    launchMiniAppSessionNow, openMiniAppWithPermissionCheck, handleCloseMiniAppSidePanel,
  };
}

export type LaunchMiniAppModel = ReturnType<typeof useLaunchMiniApp>;
