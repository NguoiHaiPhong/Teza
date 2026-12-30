import { useCallback, useEffect, useRef } from "react";
import { bridge, isTauri } from "../../bridge";
import { type MemeDestination } from "../../utils/memeDraft";
import { type FeatureGuideActionId } from "../../utils/guidedTour";
import type { MemeStudioSession } from "../media/memeSession";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { RepliesModel } from "../conversation/useReplies";
import type { OutboxModel } from "../composer/useOutbox";
import type { ViewerModel } from "../media/useViewer";
import type { BackupStateModel } from "../sync/useBackupState";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { EditorsModel } from "../media/useEditors";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { TourStateModel } from "./useTourState";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { RelayStateModel } from "../session/useRelayState";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { AssistantNavigationModel } from "../ai/useAssistantNavigation";
import type { WebAppSelectionModel } from "../webapps/useWebAppSelection";

interface Inputs {
  environment: Pick<EnvironmentModel, "t" | "tRef">;
  account: Pick<AccountModel, "myProfile">;
  foldersState: Pick<FoldersStateModel, "setFolderModalOpen" | "setEditingFolder">;
  lockState: Pick<LockStateModel, "isLocked" | "setFocusPasscodeSettings">;
  inbox: Pick<InboxModel, "threads" | "selectedId" | "activeThread">;
  sidebarState: Pick<SidebarStateModel, "setQuickSearchOpen">;
  replies: Pick<RepliesModel, "replyGraphRef">;
  outbox: Pick<OutboxModel, "composerTarget">;
  viewer: Pick<ViewerModel, "setMediaHubOpen" | "setMediaHubInitialThreadId">;
  backupState: Pick<BackupStateModel, "setPhoneSyncModalOpen" | "setPhoneSyncPostLoginBanner">;
  shareDialogs: Pick<ShareDialogsModel,
    | "setLanShareModalOpen" | "setLanShareInitialMode" | "setLanShareInitialPaths"
  >;
  scheduleState: Pick<ScheduleStateModel, "setScheduledModalOpen" | "setScheduledInitialThreadId">;
  editors: Pick<EditorsModel, "setMemeStudio" | "memeStudioRef" | "setAiComposeModalState">;
  layoutState: Pick<LayoutStateModel, "mobilePane" | "setMobilePane">;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "setSettingsInitialTab">;
  tourState: Pick<TourStateModel, "setFeatureGuideOpen" | "setActiveTour">;
  assistant: Pick<AssistantModel, "aiChatOpen">;
  webWindows: Pick<WebWindowsModel, "webAppHubOpen">;
  relayState: Pick<RelayStateModel, "setFocusRelaySettings">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout" | "chatPaneVisible">;
  assistantNavigation: Pick<AssistantNavigationModel, "handleOpenAiChat">;
  webAppSelection: Pick<WebAppSelectionModel, "activeWebApp" | "miniAppFullVisible">;
}

export function useGuideActions({
  environment: { t, tRef },
  account: { myProfile },
  foldersState: { setFolderModalOpen, setEditingFolder },
  lockState: { isLocked, setFocusPasscodeSettings },
  inbox: { threads, selectedId, activeThread },
  sidebarState: { setQuickSearchOpen },
  replies: { replyGraphRef },
  outbox: { composerTarget },
  viewer: { setMediaHubOpen, setMediaHubInitialThreadId },
  backupState: { setPhoneSyncModalOpen, setPhoneSyncPostLoginBanner },
  shareDialogs: { setLanShareModalOpen, setLanShareInitialMode, setLanShareInitialPaths },
  scheduleState: { setScheduledModalOpen, setScheduledInitialThreadId },
  editors: { setMemeStudio, memeStudioRef, setAiComposeModalState },
  layoutState: { mobilePane, setMobilePane },
  preferences: { setSettingsOpen, setSettingsInitialTab },
  tourState: { setFeatureGuideOpen, setActiveTour },
  assistant: { aiChatOpen },
  webWindows: { webAppHubOpen },
  relayState: { setFocusRelaySettings },
  responsiveLayout: { layout, chatPaneVisible },
  assistantNavigation: { handleOpenAiChat },
  webAppSelection: { activeWebApp, miniAppFullVisible },
}: Inputs) {
  const handleFeatureGuideAction = useCallback(
    (actionId: FeatureGuideActionId) => {
      setFeatureGuideOpen(false);
      setActiveTour(null);
      switch (actionId) {
        case "open-ai-compose": {
          const targetThread = activeThread ?? threads.find((th) => th.kind === "cloud");
          const targetThreadId = targetThread?.id || "cloud-me";
          setAiComposeModalState({
            view: "text",
            action: "send",
            preset: "custom",
            recipientName: targetThread?.kind === "direct" ? targetThread.title : "",
            targetName: targetThread?.title || t("savedMessages"),
            targetThreadId,
            accountUid: myProfile?.uid,
          });
          break;
        }
        case "open-meme-studio": {
          const cloudId = threads.find((th) => th.kind === "cloud")?.id || "cloud-me";
          const targetThreadId = composerTarget.threadId || cloudId;
          const targetThreadObj = threads.find((th) => th.id === targetThreadId) ?? activeThread;
          const accountUid = composerTarget.accountUid || myProfile?.uid || (isTauri() ? "" : "demo");
          if (!accountUid) break;
          const target: MemeDestination = {
            accountUid,
            threadId: targetThreadId,
            rootMsgId: composerTarget.threadId ? (composerTarget.rootMsgId ?? null) : null,
          };
          const title = targetThreadObj?.title || t("savedMessages");
          const session: MemeStudioSession = {
            target,
            selection: {
              kind: "text",
              threadId: target.threadId,
              msgId: "blank",
              text: "",
              rawText: "",
            },
            destination: target.rootMsgId
              ? tRef.current("replyThreadTitle", {
                  title,
                  count: replyGraphRef.current?.repliesByRoot[target.rootMsgId]?.length ?? 0,
                })
              : title,
            source: { kind: "blank" },
          };
          memeStudioRef.current = session;
          setMemeStudio(session);
          break;
        }
        case "open-scheduled":
          setScheduledInitialThreadId(selectedId);
          setScheduledModalOpen(true);
          break;
        case "open-lan-share":
          setLanShareInitialPaths([]);
          setLanShareInitialMode("send");
          setLanShareModalOpen(true);
          break;
        case "open-phone-sync":
          setPhoneSyncPostLoginBanner(false);
          setPhoneSyncModalOpen(true);
          break;
        case "open-media-hub":
          setMediaHubInitialThreadId(null);
          setMediaHubOpen(true);
          break;
        case "open-folders":
          setEditingFolder(null);
          setFolderModalOpen(true);
          break;
        case "open-ai-chat":
          handleOpenAiChat();
          break;
        case "open-quick-search":
          setQuickSearchOpen(true);
          break;
        case "open-settings-shortcuts":
          setSettingsInitialTab("shortcuts");
          setSettingsOpen(true);
          break;
        case "open-settings-security":
          setFocusRelaySettings(false);
          setFocusPasscodeSettings(false);
          setSettingsInitialTab("security");
          setSettingsOpen(true);
          break;
        case "open-settings-ai":
          setSettingsInitialTab("ai");
          setSettingsOpen(true);
          break;
        case "open-settings-sync":
          setSettingsInitialTab("sync-backup");
          setSettingsOpen(true);
          break;
        case "open-settings-appearance":
          setSettingsInitialTab("appearance");
          setSettingsOpen(true);
          break;
      }
    },
    [
      activeThread,
      composerTarget,
      handleOpenAiChat,
      myProfile?.uid,
      selectedId,
      t,
      threads,
    ],
  );

  useEffect(() => {
    if (
      layout.mode === "single" &&
      mobilePane === "chat" &&
      !activeThread &&
      !aiChatOpen &&
      !activeWebApp &&
      !webAppHubOpen &&
      !miniAppFullVisible
    ) {
      setMobilePane("list");
    }
  }, [
    layout.mode,
    mobilePane,
    activeThread,
    aiChatOpen,
    activeWebApp,
    webAppHubOpen,
    miniAppFullVisible,
  ]);

  useEffect(() => {
    if (!activeWebApp) {
      void bridge.webappHideAll();
    }
  }, [activeWebApp]);

  const prevChatObscuredRef = useRef<boolean>(
    Boolean(
      isLocked ||
        activeWebApp ||
        webAppHubOpen ||
        miniAppFullVisible ||
        aiChatOpen ||
        !chatPaneVisible,
    ),
  );

  return {
    handleFeatureGuideAction, prevChatObscuredRef,
  };
}

export type GuideActionsModel = ReturnType<typeof useGuideActions>;
