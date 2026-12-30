import { useCallback, useEffect } from "react";
import { bridge } from "../../bridge";
import { isImeComposingEvent } from "../../utils/searchNormalize";
import type { MiniAppPermissionDecision } from "../../types";
import { shouldCloseMiniAppSessionOnThreadChange } from "../../utils/miniAppBridge";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { MiniDirectoryModel } from "./useMiniDirectory";
import type { LaunchMiniAppModel } from "./useLaunchMiniApp";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "activeThread" | "selectedIdRef" | "threadsRef">;
  layoutState: Pick<LayoutStateModel, "hasBlockingOverlayRef">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniAppSidePanelOpen" | "miniAppFullMode" | "setForwardedToMiniApp"
    | "activeMiniAppSessionRef" | "miniAppPermModal" | "setMiniAppPermModal"
    | "miniAppPermModalBusy" | "setMiniAppPermModalBusy"
  >;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
  miniDirectory: Pick<MiniDirectoryModel, "loadPermissionsForActiveSession">;
  launchMiniApp: Pick<LaunchMiniAppModel, "launchMiniAppSessionNow" | "handleCloseMiniAppSidePanel">;
}

export function useMiniPanel({
  feedback: { showError },
  lockState: { effectiveLocked },
  inbox: { activeThread, selectedIdRef, threadsRef },
  layoutState: { hasBlockingOverlayRef },
  miniSessions: {
    miniAppSidePanelOpen, miniAppFullMode, setForwardedToMiniApp, activeMiniAppSessionRef,
    miniAppPermModal, setMiniAppPermModal, miniAppPermModalBusy, setMiniAppPermModalBusy,
  },
  responsiveLayout: { layout },
  miniDirectory: { loadPermissionsForActiveSession },
  launchMiniApp: { launchMiniAppSessionNow, handleCloseMiniAppSidePanel },
}: Inputs) {
  useEffect(() => {
    if (!miniAppSidePanelOpen || miniAppFullMode || !layout.autoCompactDrawer || effectiveLocked) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isImeComposingEvent(e)) return;
      if (hasBlockingOverlayRef.current || document.querySelector("[data-teza-floating-popup]")) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      handleCloseMiniAppSidePanel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    miniAppSidePanelOpen,
    miniAppFullMode,
    layout.autoCompactDrawer,
    effectiveLocked,
    handleCloseMiniAppSidePanel,
  ]);

  const handleForwardedMiniAppConsumed = useCallback((seq: number) => {
    setForwardedToMiniApp((prev) => (prev && prev.seq === seq ? null : prev));
  }, []);

  useEffect(() => {
    if (shouldCloseMiniAppSessionOnThreadChange(activeMiniAppSessionRef.current, activeThread)) {
      handleCloseMiniAppSidePanel();
      return;
    }
    const cur = activeMiniAppSessionRef.current;
    if (cur && activeThread?.id) {
      void loadPermissionsForActiveSession(cur.app_id, activeThread.id);
    }
  }, [
    activeThread?.id,
    activeThread?.kind,
    handleCloseMiniAppSidePanel,
    loadPermissionsForActiveSession,
  ]);

  const handleReloadMiniAppSession = useCallback(() => {
    const cur = activeMiniAppSessionRef.current;
    if (!cur) return;
    void launchMiniAppSessionNow({
      appId: cur.app_id,
      mode: miniAppFullMode ? "full" : "side-panel",
      groupId: cur.group_id ?? null,
      draftId: cur.draft_id ?? null,
      sandboxPreview: cur.is_sandbox_preview,
    });
  }, [launchMiniAppSessionNow, miniAppFullMode]);

  const handleSetMiniAppPermission = useCallback(
    async (
      appId: string,
      permission: string,
      decision: MiniAppPermissionDecision,
      threadId?: string | null,
    ) => {
      try {
        await bridge.miniappSetPermission(appId, permission, decision, threadId ?? null);
        await loadPermissionsForActiveSession(appId, selectedIdRef.current);
      } catch (err) {
        showError(err);
      }
    },
    [loadPermissionsForActiveSession, showError],
  );

  const handleMiniAppPermissionRequired = useCallback((permission: string) => {
    const cur = activeMiniAppSessionRef.current;
    if (!cur) return;
    const tid = selectedIdRef.current || null;
    const targetThread = tid ? threadsRef.current.find((th) => th.id === tid) : null;
    setMiniAppPermModal({
      manifest: cur.manifest,
      requestedPermissions: [permission],
      threadId: tid,
      threadTitle: targetThread?.title ?? null,
    });
  }, []);

  const handleResolveMiniAppPermModal = useCallback(
    async (decision: MiniAppPermissionDecision, scopeThread: boolean) => {
      if (!miniAppPermModal || miniAppPermModalBusy) return;
      setMiniAppPermModalBusy(true);
      const currentModal = miniAppPermModal;
      try {
        const tid = scopeThread ? currentModal.threadId ?? null : null;
        for (const perm of currentModal.requestedPermissions) {
          await bridge.miniappSetPermission(currentModal.manifest.id, perm, decision, tid);
        }
        if (activeMiniAppSessionRef.current?.app_id === currentModal.manifest.id) {
          await loadPermissionsForActiveSession(
            currentModal.manifest.id,
            selectedIdRef.current,
          );
        }
        setMiniAppPermModal(null);
        currentModal.onResolved?.(decision === "allow");
      } catch (err) {
        showError(err);
      } finally {
        setMiniAppPermModalBusy(false);
      }
    },
    [miniAppPermModal, miniAppPermModalBusy, loadPermissionsForActiveSession, showError],
  );

  return {
    handleForwardedMiniAppConsumed, handleReloadMiniAppSession, handleSetMiniAppPermission,
    handleMiniAppPermissionRequired, handleResolveMiniAppPermModal,
  };
}

export type MiniPanelModel = ReturnType<typeof useMiniPanel>;
