import { useCallback, useEffect, useRef } from "react";
import {
  resolveAppRailFolderClick, resolveCloudDirectOpenThreadId,
} from "../../utils/folderUnreadFilter";
import type { FolderFilter } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { FoldersStateModel } from "./useFoldersState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "./useSidebarState";
import type { PeopleModel } from "../contacts/usePeople";
import type { ViewportModel } from "../conversation/useViewport";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { FolderSelectionModel } from "./useFolderSelection";
import type { ScrollControlsModel } from "../conversation/useScrollControls";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { ConversationStatusModel } from "../conversation/useConversationStatus";
import type { WebAppSelectionModel } from "../webapps/useWebAppSelection";

interface Inputs {
  parallelOpen?: boolean;
  account: Pick<AccountModel, "authed">;
  foldersState: Pick<FoldersStateModel,
    | "folder" | "setFolder" | "folderUnreadOnly" | "setFolderUnreadOnly"
    | "setUnreadFilterPreservedId" | "lastBuiltInFolderRef" | "folderRef"
    | "hiddenBuiltInFoldersRef"
  >;
  inbox: Pick<InboxModel, "selectedId" | "threadsRef">;
  sidebarState: Pick<SidebarStateModel, "sidebarListRef">;
  people: Pick<PeopleModel, "contactsOpen" | "setContactsOpen">;
  viewport: Pick<ViewportModel, "messagesContentRef" | "stickToBottomRef" | "chatStageVisibleRef">;
  assistant: Pick<AssistantModel, "aiChatOpen" | "setAiChatOpen">;
  webWindows: Pick<WebWindowsModel, "webAppHubOpen">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps" | "chatPaneVisible">;
  folderSelection: FolderSelectionModel;
  scrollControls: Pick<ScrollControlsModel, "snapScrollToBottom">;
  openThread: Pick<OpenThreadModel, "openThreadById">;
  conversationStatus: Pick<ConversationStatusModel, "hasActiveThread">;
  webAppSelection: Pick<WebAppSelectionModel,
    | "activeWebApp" | "webAppHubVisible" | "miniAppFullVisible"
  >;
}

export function useRailActions({
  parallelOpen = false,
  account: { authed },
  foldersState: {
    folder, setFolder, folderUnreadOnly, setFolderUnreadOnly, setUnreadFilterPreservedId,
    lastBuiltInFolderRef, folderRef, hiddenBuiltInFoldersRef,
  },
  inbox: { selectedId, threadsRef },
  sidebarState: { sidebarListRef },
  people: { contactsOpen, setContactsOpen },
  viewport: { messagesContentRef, stickToBottomRef, chatStageVisibleRef },
  assistant: { aiChatOpen, setAiChatOpen },
  webWindows: { webAppHubOpen },
  responsiveLayout: { leaveWebApps, chatPaneVisible },
  folderSelection: { prevFolderKeyRef },
  scrollControls: { snapScrollToBottom },
  openThread: { openThreadById },
  conversationStatus: { hasActiveThread },
  webAppSelection: { activeWebApp, webAppHubVisible, miniAppFullVisible },
}: Inputs) {
  const handleRailFolderClick = useCallback(
    (targetFolderKey: string) => {
      if (targetFolderKey === "cloud") {
        const cloudId = resolveCloudDirectOpenThreadId(threadsRef.current);
        if (folderRef.current === "cloud") {
          const fallbackFolder: FolderFilter =
            lastBuiltInFolderRef.current !== "cloud" &&
            (lastBuiltInFolderRef.current === "priority" ||
              !hiddenBuiltInFoldersRef.current.includes(lastBuiltInFolderRef.current))
              ? lastBuiltInFolderRef.current
              : "priority";
          prevFolderKeyRef.current = fallbackFolder;
          folderRef.current = fallbackFolder;
          setFolder(fallbackFolder);
          setFolderUnreadOnly(false);
          setUnreadFilterPreservedId(null);
        }
        openThreadById(cloudId);
        return;
      }
      const overlayOpen = Boolean(
        parallelOpen ||
          activeWebApp ||
          webAppHubVisible ||
          miniAppFullVisible ||
          aiChatOpen ||
          contactsOpen,
      );
      const res = resolveAppRailFolderClick({
        targetFolderKey,
        currentFolderKey: folder,
        overlayOpen,
        currentUnreadOnly: folderUnreadOnly,
      });
      leaveWebApps();
      if (aiChatOpen) setAiChatOpen(false);
      if (contactsOpen) setContactsOpen(false);
      prevFolderKeyRef.current = res.nextFolderKey;
      setFolder(res.nextFolderKey);
      setFolderUnreadOnly(res.nextUnreadOnly);
      setUnreadFilterPreservedId(null);
      if (res.shouldScrollToTop) {
        sidebarListRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      }
    },
    [
      parallelOpen,
      activeWebApp,
      webAppHubVisible,
      miniAppFullVisible,
      aiChatOpen,
      contactsOpen,
      folder,
      folderUnreadOnly,
      leaveWebApps,
      openThreadById,
    ],
  );

  const chatStageVisible = Boolean(
    authed &&
      selectedId &&
      hasActiveThread &&
      !parallelOpen &&
      !aiChatOpen &&
      !contactsOpen &&
      !activeWebApp &&
      !webAppHubOpen &&
      !miniAppFullVisible &&
      chatPaneVisible,
  );
  chatStageVisibleRef.current = chatStageVisible;

  useEffect(() => {
    if (!chatStageVisible) return;
    const contentEl = messagesContentRef.current;
    if (!contentEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        snapScrollToBottom();
      }
    });
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [chatStageVisible, selectedId, snapScrollToBottom]);

  const prevChatStageVisibleRef = useRef(chatStageVisible);

  return {
    handleRailFolderClick, chatStageVisible, prevChatStageVisibleRef,
  };
}

export type RailActionsModel = ReturnType<typeof useRailActions>;
