import { useEffect, useLayoutEffect } from "react";
import { bridge, isTauri } from "../../bridge";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { DetailsModel } from "../drawer/useDetails";
import type { AssistantModel } from "../ai/useAssistant";

interface Inputs {
  foldersState: Pick<FoldersStateModel, "folderMenu" | "setFolderMenuConfirmDelete">;
  inbox: Pick<InboxModel, "selectedId">;
  sidebarState: Pick<SidebarStateModel,
    | "threadMenu" | "setThreadMenuTop" | "threadMenuFoldersExpanded" | "threadMenuTtlExpanded"
    | "threadMenuRef"
  >;
  details: Pick<DetailsModel,
    | "drawerOpen" | "setDrawerStack" | "setDrawerLimits" | "setDrawerMemberQuery"
    | "setDrawerContextMenu"
  >;
  assistant: Pick<AssistantModel, "aiChatOpen" | "pendingAiApprovals" | "setQuickApprovalNow">;
}

export function useWindowEffects({
  foldersState: { folderMenu, setFolderMenuConfirmDelete },
  inbox: { selectedId },
  sidebarState: {
    threadMenu, setThreadMenuTop, threadMenuFoldersExpanded, threadMenuTtlExpanded, threadMenuRef,
  },
  details: {
    drawerOpen, setDrawerStack, setDrawerLimits, setDrawerMemberQuery, setDrawerContextMenu,
  },
  assistant: { aiChatOpen, pendingAiApprovals, setQuickApprovalNow },
}: Inputs) {
  useEffect(() => {
    setDrawerLimits({ media: 18, files: 20, links: 25 });
    setDrawerMemberQuery("");
    setDrawerStack([]);
  }, [selectedId]);

  useEffect(() => {
    if (!drawerOpen || aiChatOpen) {
      setDrawerStack([]);
      setDrawerContextMenu(null);
    }
  }, [drawerOpen, aiChatOpen]);

  useEffect(() => {
    setFolderMenuConfirmDelete(false);
  }, [folderMenu]);

  useLayoutEffect(() => {
    if (!threadMenu) {
      setThreadMenuTop(null);
      return;
    }
    const el = threadMenuRef.current;
    const vh = window.innerHeight;
    if (!el) {
      setThreadMenuTop(Math.max(8, Math.min(threadMenu.y, vh - 220)));
      return;
    }
    const menuH = Math.min(el.scrollHeight || el.getBoundingClientRect().height || 260, vh - 16);
    const fitsBelow = threadMenu.y + menuH <= vh - 8;
    const top = fitsBelow
      ? Math.max(8, threadMenu.y)
      : Math.max(8, Math.min(threadMenu.y - menuH, vh - menuH - 8));
    setThreadMenuTop(top);
  }, [threadMenu, threadMenuFoldersExpanded, threadMenuTtlExpanded]);

  useEffect(() => {
    if (aiChatOpen || pendingAiApprovals.length === 0) return;
    setQuickApprovalNow(Date.now());
    const id = window.setInterval(() => setQuickApprovalNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [aiChatOpen, pendingAiApprovals.length]);

  useEffect(() => {
    if (!isTauri()) return;
    const onDocClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const target = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(target instanceof HTMLAnchorElement)) return;
      const href = target.getAttribute("href")?.trim() || "";
      if (!/^https?:\/\//i.test(href)) return;
      if (target.hasAttribute("download")) return;
      e.preventDefault();
      void bridge.openExternalUrl(href).catch(() => undefined);
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);
}
