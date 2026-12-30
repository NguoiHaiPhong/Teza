import { useCallback, useEffect } from "react";
import { bridge } from "../../bridge";
import { applyOpenThreadSearchState } from "../../utils/threadState";
import type { ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "./useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { RepliesModel } from "./useReplies";
import type { PeopleModel } from "../contacts/usePeople";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { AssistantModel } from "../ai/useAssistant";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";

interface Inputs {
  popoutThreadId: string | null;
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authed">;
  feedback: Pick<FeedbackModel, "showError">;
  foldersState: Pick<FoldersStateModel,
    | "setFolder" | "folderUnreadOnlyRef" | "setUnreadFilterPreservedId" | "folderRef"
    | "customFoldersRef"
  >;
  lockState: Pick<LockStateModel, "isLocked">;
  inbox: Pick<InboxModel,
    | "setSelectedId" | "selectedIdRef" | "threadsRef" | "pendingOpenThreadIdRef"
    | "openThreadByIdRef"
  >;
  sidebarState: Pick<SidebarStateModel,
    | "setFilterText" | "filterTextRef" | "pendingSidebarScrollIdRef"
  >;
  replies: Pick<RepliesModel, "setReplyFocusSeq" | "setActiveThreadRootId">;
  people: Pick<PeopleModel, "setContactsOpen">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  assistant: Pick<AssistantModel, "setAiChatOpen">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps">;
}

export function useOpenThread({
  popoutThreadId,
  environment: { isPopoutMode },
  account: { authed },
  feedback: { showError },
  foldersState: {
    setFolder, folderUnreadOnlyRef, setUnreadFilterPreservedId, folderRef, customFoldersRef,
  },
  lockState: { isLocked },
  inbox: {
    setSelectedId, selectedIdRef, threadsRef, pendingOpenThreadIdRef, openThreadByIdRef,
  },
  sidebarState: { setFilterText, filterTextRef, pendingSidebarScrollIdRef },
  replies: { setReplyFocusSeq, setActiveThreadRootId },
  people: { setContactsOpen },
  layoutState: { setMobilePane },
  assistant: { setAiChatOpen },
  responsiveLayout: { leaveWebApps },
}: Inputs) {
  const selectAndRevealThread = useCallback(
    (
      tid: string,
      opts?: { forceScroll?: boolean; listOverride?: ThreadDto[]; preserveSearch?: boolean },
    ) => {
      const sourceThreads = opts?.listOverride ?? threadsRef.current;
      const preserveSearch = Boolean(opts?.preserveSearch);
      const next = applyOpenThreadSearchState(
        {
          filterText: filterTextRef.current,
          selectedId: selectedIdRef.current,
          folder: folderRef.current,
        },
        tid,
        sourceThreads,
        customFoldersRef.current,
      );
      if (next.clearedSearch && !preserveSearch) {
        filterTextRef.current = "";
        setFilterText("");
      }
      if (next.folder !== folderRef.current && !preserveSearch) {
        folderRef.current = next.folder;
        setFolder(next.folder);
        setUnreadFilterPreservedId(null);
      } else if (folderUnreadOnlyRef.current) {
        setUnreadFilterPreservedId(tid);
      }
      if (!preserveSearch && (opts?.forceScroll || next.shouldScrollSidebar)) {
        pendingSidebarScrollIdRef.current = tid;
      } else {
        pendingSidebarScrollIdRef.current = null;
      }
      setAiChatOpen(false);
      setContactsOpen(false);
      setSelectedId(tid);
      setMobilePane("chat");
      setReplyFocusSeq((n) => n + 1);
    },
    [],
  );

  const openThreadById = useCallback(
    (tid: string) => {
      if (isPopoutMode && popoutThreadId && tid !== popoutThreadId) {
        void bridge.focusMainWindowThread(tid).catch(showError);
        return;
      }
      leaveWebApps();
      selectAndRevealThread(tid, { forceScroll: true });
      setActiveThreadRootId(null);
      setMobilePane("chat");
    },
    [isPopoutMode, popoutThreadId, showError, leaveWebApps, selectAndRevealThread],
  );
  openThreadByIdRef.current = openThreadById;

  useEffect(() => {
    if (!authed || isLocked) return;
    const queued = pendingOpenThreadIdRef.current;
    if (queued) {
      pendingOpenThreadIdRef.current = null;
      openThreadById(queued);
    }
  }, [authed, isLocked, openThreadById]);

  return {
    selectAndRevealThread, openThreadById,
  };
}

export type OpenThreadModel = ReturnType<typeof useOpenThread>;
