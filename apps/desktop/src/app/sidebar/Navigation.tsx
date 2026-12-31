import { Suspense } from "react";
import { bridge } from "../../bridge";
import { AppRail } from "../../components/AppRail";
import type { FolderFilter } from "../../types";
import { NavDrawer } from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { FoldersStateModel } from "./useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "./useSidebarState";
import type { ViewerModel } from "../media/useViewer";
import type { BackupStateModel } from "../sync/useBackupState";
import type { PeopleModel } from "../contacts/usePeople";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { TourStateModel } from "../guide/useTourState";
import type { AssistantModel } from "../ai/useAssistant";
import type { ToastsModel } from "../notifications/useToasts";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { VersionStateModel } from "../updates/useVersionState";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { AppUpdatesModel } from "../updates/useAppUpdates";
import type { SignInModel } from "../session/useSignIn";
import type { ResetSessionModel } from "../session/useResetSession";
import type { ScheduledItemsModel } from "../schedule/useScheduledItems";
import type { AssistantNavigationModel } from "../ai/useAssistantNavigation";
import type { ThreadSyncModel } from "./useThreadSync";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { FolderActionsModel } from "./useFolderActions";
import type { PasscodeActionsModel } from "../security/usePasscodeActions";
import type { WebAppSelectionModel } from "../webapps/useWebAppSelection";
import type { RailActionsModel } from "./useRailActions";
import type { GuidedTourModel } from "../guide/useGuidedTour";

interface Inputs {
  parallelOpen?: boolean;
  onCloseParallel?: () => void;
  environment: Pick<EnvironmentModel, "isPopoutMode" | "cycleTheme" | "theme">;
  account: Pick<AccountModel, "setAuthed" | "connStatus" | "syncing" | "myProfile">;
  feedback: Pick<FeedbackModel, "showError">;
  foldersState: Pick<FoldersStateModel,
    | "folder" | "setFolder" | "folderUnreadOnly" | "customFolders" | "setFolderModalOpen"
    | "setEditingFolder" | "setCategoryDropdownOpen" | "railDisplayMode"
  >;
  lockState: Pick<LockStateModel, "passcodeCfg" | "effectiveLocked">;
  inbox: Pick<InboxModel, "threads" | "selectedId" | "activeThread">;
  sidebarState: Pick<SidebarStateModel, "muteTickNow">;
  viewer: Pick<ViewerModel, "setMediaHubOpen" | "setMediaHubInitialThreadId">;
  backupState: Pick<BackupStateModel,
    | "setPhoneSyncModalOpen" | "setPhoneSyncPostLoginBanner" | "phoneRelinkProgress"
    | "phoneSyncStatus"
  >;
  people: Pick<PeopleModel,
    | "setProfileUid" | "setFindUserOpen" | "setFindUserInitialPhone" | "setFriendRequestsOpen"
    | "pendingFriendRequestsCount" | "pendingGroupInvitesCount" | "contactsOpen"
    | "setContactsOpen"
  >;
  shareDialogs: Pick<ShareDialogsModel,
    | "setLanShareModalOpen" | "setLanShareInitialMode" | "setLanShareInitialPaths"
    | "lanShareActiveCount"
  >;
  scheduleState: Pick<ScheduleStateModel, "setScheduledModalOpen" | "setScheduledInitialThreadId">;
  layoutState: Pick<LayoutStateModel,
    | "mobilePane" | "setMobilePane" | "navDrawerOpen" | "setNavDrawerOpen"
  >;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "setSettingsInitialTab">;
  tourState: Pick<TourStateModel, "setFeatureGuideOpen">;
  assistant: Pick<AssistantModel,
    | "aiConfig" | "aiChatOpen" | "setAiChatOpen" | "showTezaAiCard" | "aiIsStreaming"
    | "pendingAiApprovals" | "aiUnreadCompletedCount"
  >;
  toasts: Pick<ToastsModel, "notifyPrefs" | "setNotifyPrefs">;
  webWindows: Pick<WebWindowsModel,
    | "webAppsCfg" | "setActiveWebAppId" | "setWebAppHubOpen" | "webAppHubOpen"
  >;
  miniSessions: Pick<MiniSessionsModel, "miniApps" | "setMiniAppFullMode">;
  versionState: Pick<VersionStateModel, "appVersion" | "setUpdateModalOpen" | "availableUpdate">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps" | "layout">;
  appUpdates: Pick<AppUpdatesModel, "availableUpdateVersion" | "availableUpdateTag">;
  signIn: SignInModel;
  resetSession: ResetSessionModel;
  scheduledItems: Pick<ScheduledItemsModel, "pendingSchedulesCount" | "attentionScheduleCount">;
  assistantNavigation: Pick<AssistantNavigationModel, "handleOpenAiChat" | "handleOpenContacts">;
  threadSync: Pick<ThreadSyncModel, "syncRemoteThreads">;
  openThread: Pick<OpenThreadModel, "openThreadById">;
  folderActions: Pick<FolderActionsModel, "archivedThreads" | "visibleBuiltInFolders">;
  passcodeActions: Pick<PasscodeActionsModel, "handleLockAppOrSetup">;
  webAppSelection: Pick<WebAppSelectionModel,
    | "activeWebApp" | "webAppHubVisible" | "miniAppFullVisible"
  >;
  railActions: Pick<RailActionsModel, "handleRailFolderClick">;
  guidedTour: Pick<GuidedTourModel, "tourNavDrawerOpen">;
}

export function Navigation({
  parallelOpen = false,
  onCloseParallel,
  environment: { isPopoutMode, cycleTheme, theme },
  account: { setAuthed, connStatus, syncing, myProfile },
  feedback: { showError },
  foldersState: {
    folder, setFolder, folderUnreadOnly, customFolders, setFolderModalOpen, setEditingFolder,
    setCategoryDropdownOpen, railDisplayMode,
  },
  lockState: { passcodeCfg, effectiveLocked },
  inbox: { threads, selectedId, activeThread },
  sidebarState: { muteTickNow },
  viewer: { setMediaHubOpen, setMediaHubInitialThreadId },
  backupState: {
    setPhoneSyncModalOpen, setPhoneSyncPostLoginBanner, phoneRelinkProgress, phoneSyncStatus,
  },
  people: {
    setProfileUid, setFindUserOpen, setFindUserInitialPhone, setFriendRequestsOpen,
    pendingFriendRequestsCount, pendingGroupInvitesCount, contactsOpen, setContactsOpen,
  },
  shareDialogs: {
    setLanShareModalOpen, setLanShareInitialMode, setLanShareInitialPaths, lanShareActiveCount,
  },
  scheduleState: { setScheduledModalOpen, setScheduledInitialThreadId },
  layoutState: { mobilePane, setMobilePane, navDrawerOpen, setNavDrawerOpen },
  preferences: { setSettingsOpen, setSettingsInitialTab },
  tourState: { setFeatureGuideOpen },
  assistant: {
    aiConfig, aiChatOpen, setAiChatOpen, showTezaAiCard, aiIsStreaming, pendingAiApprovals,
    aiUnreadCompletedCount,
  },
  toasts: { notifyPrefs, setNotifyPrefs },
  webWindows: { webAppsCfg, setActiveWebAppId, setWebAppHubOpen, webAppHubOpen },
  miniSessions: { miniApps, setMiniAppFullMode },
  versionState: { appVersion, setUpdateModalOpen, availableUpdate },
  responsiveLayout: { leaveWebApps, layout },
  appUpdates: { availableUpdateVersion, availableUpdateTag },
  signIn: { refreshQr },
  resetSession: { resetSessionUi },
  scheduledItems: { pendingSchedulesCount, attentionScheduleCount },
  assistantNavigation: { handleOpenAiChat, handleOpenContacts },
  threadSync: { syncRemoteThreads },
  openThread: { openThreadById },
  folderActions: { archivedThreads, visibleBuiltInFolders },
  passcodeActions: { handleLockAppOrSetup },
  webAppSelection: { activeWebApp, webAppHubVisible, miniAppFullVisible },
  railActions: { handleRailFolderClick },
  guidedTour: { tourNavDrawerOpen },
}: Inputs) {
  return (
    <>
      <Suspense fallback={null}>
        <NavDrawer
          open={navDrawerOpen || tourNavDrawerOpen}
          tourShowcase={tourNavDrawerOpen}
          isLocked={effectiveLocked}
          isNarrowMode={layout.mode === "single"}
          onClose={() => setNavDrawerOpen(false)}
          onOpenFeatureGuide={() => setFeatureGuideOpen(true)}
          myProfile={myProfile}
          connStatus={connStatus}
          theme={theme}
          notifyMaxVisible={notifyPrefs.maxVisible}
          onNotifyMaxVisibleChange={(maxVisible) =>
            setNotifyPrefs((prev) => ({ ...prev, maxVisible }))
          }
          appVersion={appVersion}
          availableUpdate={availableUpdate}
          archivedCount={archivedThreads.length}
          hasPasscode={passcodeCfg.enabled}
          aiEnabled={Boolean(aiConfig?.enabled)}
          pendingSchedulesCount={pendingSchedulesCount}
          attentionScheduleCount={attentionScheduleCount}
          onOpenMyProfile={() => {
            if (myProfile?.uid) setProfileUid(myProfile.uid);
          }}
          onOpenSavedMessages={() => {
            onCloseParallel?.();
            const cloudId = threads.find((t) => t.kind === "cloud")?.id || "cloud-me";
            openThreadById(cloudId);
          }}
          onOpenMediaHub={() => {
            setMediaHubInitialThreadId(null);
            setMediaHubOpen(true);
          }}
          onOpenContacts={() => {
            onCloseParallel?.();
            handleOpenContacts();
          }}
          onOpenAiChat={() => {
            onCloseParallel?.();
            handleOpenAiChat();
          }}
          onOpenScheduledMessages={() => {
            setScheduledInitialThreadId(selectedId);
            setScheduledModalOpen(true);
          }}
          onOpenArchived={() => {
            onCloseParallel?.();
            leaveWebApps();
            setContactsOpen(false);
            setFolder("archived");
          }}
          onOpenFindUser={() => {
            setFindUserInitialPhone("");
            setFindUserOpen(true);
          }}
          onOpenFriendRequests={() => setFriendRequestsOpen(true)}
          pendingFriendRequestsCount={pendingFriendRequestsCount}
          pendingGroupInvitesCount={pendingGroupInvitesCount}
          onOpenFolders={() => {
            setEditingFolder(null);
            setFolderModalOpen(true);
          }}
          syncing={syncing}
          onSyncThreads={() => void syncRemoteThreads(true)}
          onOpenPhoneSync={() => {
            setPhoneSyncPostLoginBanner(false);
            setPhoneSyncModalOpen(true);
          }}
          phoneSyncActive={Boolean(
            phoneSyncStatus?.active || (phoneRelinkProgress && !phoneRelinkProgress.done),
          )}
          phoneSyncHasFastKey={Boolean(phoneSyncStatus?.has_temp_key && !phoneSyncStatus?.active)}
          onOpenLanShare={() => {
            setLanShareInitialPaths([]);
            setLanShareInitialMode("send");
            setLanShareModalOpen(true);
          }}
          lanShareActiveCount={lanShareActiveCount}
          onLockApp={handleLockAppOrSetup}
          onOpenSettings={(tab) => {
            setSettingsInitialTab(tab || "notifications");
            setSettingsOpen(true);
          }}
          onCycleTheme={cycleTheme}
          onOpenUpdateModal={() => setUpdateModalOpen(true)}
          onLogout={() => {
            void bridge
              .logout()
              .then(() => {
                setAuthed(false);
                resetSessionUi();
                void refreshQr();
              })
              .catch(showError);
          }}
        />
      </Suspense>
      {!isPopoutMode && (
        <AppRail
          layoutMode={layout.mode}
          mobilePane={mobilePane}
          contactsOpen={contactsOpen}
          parallelOpen={parallelOpen}
          railDisplayMode={railDisplayMode}
          attentionScheduleCount={attentionScheduleCount}
          availableUpdate={Boolean(availableUpdate)}
          availableUpdateVersion={availableUpdateVersion}
          availableUpdateTag={availableUpdateTag}
          visibleBuiltInFolders={visibleBuiltInFolders}
          activeWebApp={Boolean(activeWebApp)}
          webAppHubVisible={webAppHubVisible}
          webAppHubOpen={webAppHubOpen}
          miniAppFullVisible={miniAppFullVisible}
          aiChatOpen={aiChatOpen}
          folder={folder}
          folderUnreadOnly={folderUnreadOnly}
          isCloudThreadActive={Boolean(activeThread?.kind === "cloud")}
          threads={threads}
          customFolders={customFolders}
          muteTickNow={muteTickNow}
          pendingFriendRequestsCount={pendingFriendRequestsCount}
          pendingGroupInvitesCount={pendingGroupInvitesCount}
          showTezaAiCard={showTezaAiCard}
          pendingAiApprovalsCount={pendingAiApprovals.length}
          aiIsStreaming={aiIsStreaming}
          aiUnreadCompletedCount={aiUnreadCompletedCount}
          miniApps={miniApps}
          webAppsEnabled={webAppsCfg.enabled}
          webAppsCount={webAppsCfg.items.length}
          passcodeEnabled={passcodeCfg.enabled}
          onOpenNavDrawer={() => setNavDrawerOpen(true)}
          onSelectFolder={(folderId) => {
            onCloseParallel?.();
            setCategoryDropdownOpen(false);
            handleRailFolderClick(folderId as FolderFilter);
          }}
          onOpenContacts={() => {
            onCloseParallel?.();
            handleOpenContacts();
          }}
          onOpenAiChat={() => {
            onCloseParallel?.();
            handleOpenAiChat();
          }}
          onOpenAppsHub={() => {
            onCloseParallel?.();
            if (activeWebApp) {
              void bridge.webappHideAll();
            }
            setAiChatOpen(false);
            setContactsOpen(false);
            setActiveWebAppId(null);
            setMiniAppFullMode(false);
            setWebAppHubOpen(true);
            if (layout.mode === "single") setMobilePane("chat");
          }}
          onLockApp={handleLockAppOrSetup}
          onOpenFeatureGuide={() => setFeatureGuideOpen(true)}
          onOpenUpdateModal={() => setUpdateModalOpen(true)}
          onOpenSettings={() => {
            setSettingsInitialTab("notifications");
            setSettingsOpen(true);
          }}
        />
      )}
    </>
  );
}
