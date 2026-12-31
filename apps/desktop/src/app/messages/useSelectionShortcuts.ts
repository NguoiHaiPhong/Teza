import { useEffect, useRef } from "react";
import { computeThreadRenderLimitForTarget } from "../../utils/threadState";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ActionsStateModel } from "./useActionsState";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";

interface Inputs {
  foldersState: Pick<FoldersStateModel, "folder">;
  inbox: Pick<InboxModel, "selectedIdRef">;
  sidebarState: Pick<SidebarStateModel,
    | "filterText" | "visibleThreadsRef" | "pendingSidebarScrollIdRef"
  >;
  shareDialogs: Pick<ShareDialogsModel, "forwardMessages">;
  actionsState: Pick<ActionsStateModel,
    | "selectMode" | "setSelectMode" | "setSelectedMsgIds" | "lastSelectAnchorMsgIdRef"
  >;
  layoutState: Pick<LayoutStateModel, "hasBlockingOverlayRef">;
  viewport: Pick<ViewportModel, "setThreadRenderLimit">;
}

export function useSelectionShortcuts({
  foldersState: { folder },
  inbox: { selectedIdRef },
  sidebarState: { filterText, visibleThreadsRef, pendingSidebarScrollIdRef },
  shareDialogs: { forwardMessages },
  actionsState: { selectMode, setSelectMode, setSelectedMsgIds, lastSelectAnchorMsgIdRef },
  layoutState: { hasBlockingOverlayRef },
  viewport: { setThreadRenderLimit },
}: Inputs) {
  const handleCopySelectedMessagesRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!selectMode || forwardMessages.length > 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || hasBlockingOverlayRef.current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        lastSelectAnchorMsgIdRef.current = null;
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "c"
      ) {
        const active = document.activeElement as HTMLElement | null;
        if (
          active &&
          (active.tagName === "INPUT" ||
            active.tagName === "TEXTAREA" ||
            active.isContentEditable)
        ) {
          return;
        }
        const nativeSelection = window.getSelection()?.toString() ?? "";
        if (nativeSelection.length > 0) return;
        e.preventDefault();
        handleCopySelectedMessagesRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectMode, forwardMessages.length]);

  useEffect(() => {
    setThreadRenderLimit(
      computeThreadRenderLimitForTarget(
        visibleThreadsRef.current,
        pendingSidebarScrollIdRef.current ?? selectedIdRef.current,
        100,
      ),
    );
  }, [folder, filterText]);

  return {
    handleCopySelectedMessagesRef,
  };
}

export type SelectionShortcutsModel = ReturnType<typeof useSelectionShortcuts>;
