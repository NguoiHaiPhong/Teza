import { ThreadSidebar } from "../../components/ThreadSidebar";
import { getBirthdayScheduleTimestamp } from "../../utils/birthdays";
import { renderFolderIcon } from "./folders";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { FoldersStateModel } from "./useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "./useSidebarState";
import type { OutboxModel } from "../composer/useOutbox";
import type { BackupStateModel } from "../sync/useBackupState";
import type { PeopleModel } from "../contacts/usePeople";
import type { MembershipModel } from "../groups/useMembership";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { EditorsModel } from "../media/useEditors";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { PreferencesModel } from "../settings/usePreferences";
import type { AssistantModel } from "../ai/useAssistant";
import type { DraftsModel } from "../composer/useDrafts";
import type { CallStateModel } from "../calls/useCallState";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { FolderSelectionModel } from "./useFolderSelection";
import type { ThreadSyncModel } from "./useThreadSync";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { OpenResultModel } from "../search/useOpenResult";
import type { ThreadFiltersModel } from "./useThreadFilters";
import type { SidebarSearchModel } from "./useSidebarSearch";
import type { FolderActionsModel } from "./useFolderActions";
import type { RailActionsModel } from "./useRailActions";
import type { ArchiveActionsModel } from "./useArchiveActions";
import type { HiddenChatsModel } from "../security/useHiddenChats";
import type { ContactAliasesModel } from "../contacts/useContactAliases";
import type { BackgroundBannerModel } from "../ai/useBackgroundBanner";
import type { CallSurfacesModel } from "../calls/useCallSurfaces";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "syncing" | "myProfile">;
  feedback: Pick<FeedbackModel, "showError">;
  foldersState: Pick<FoldersStateModel,
    | "folder" | "setFolder" | "folderUnreadOnly" | "setFolderUnreadOnly"
    | "setUnreadFilterPreservedId" | "customFolders" | "setFolderModalOpen"
    | "setEditingFolder" | "setFolderMenu" | "categoryDropdownOpen" | "setCategoryDropdownOpen"
    | "lastBuiltInFolderRef" | "hiddenBuiltInFolders"
  >;
  lockState: Pick<LockStateModel,
    | "hasHiddenPin" | "hiddenPinSearchMatched" | "setHiddenListUnlocked" | "setHiddenPinModal"
  >;
  inbox: Pick<InboxModel, "threads" | "selectedId">;
  sidebarState: Pick<SidebarStateModel,
    | "filterText" | "setFilterText" | "setQuickSearchOpen" | "setThreadMenu"
    | "setThreadBatchSelectActive" | "threadBatchSelectSeed" | "muteTickNow"
    | "setSidebarWidth" | "sidebarWidth" | "sidebarListRef" | "sidebarSearchInputRef"
    | "sidebarDragCleanupRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThread">;
  backupState: Pick<BackupStateModel,
    | "setPhoneSyncModalOpen" | "setPhoneSyncPostLoginBanner" | "phoneRelinkProgress"
    | "phoneSyncPillDismissedKey" | "phoneSyncSawActive" | "phoneSyncStatus"
    | "setPhoneSyncPillDismissedKey" | "setPhoneSyncStatus"
  >;
  people: Pick<PeopleModel,
    | "setProfileUid" | "setFindUserOpen" | "setFindUserInitialPhone" | "setFriendRequestsOpen"
    | "pendingFriendRequestsCount" | "contactsOpen" | "showBirthdayReminders"
  >;
  membership: Pick<MembershipModel,
    | "setCreateGroupOpen" | "setJoinGroupLinkOpen" | "setJoinGroupInitialLink"
  >;
  scheduleState: Pick<ScheduleStateModel,
    | "setScheduledInitialSendAtTs" | "setScheduledInitialPromptContext"
    | "setScheduledModalOpen" | "setScheduledInitialThreadId"
  >;
  editors: Pick<EditorsModel, "setAiComposeModalState">;
  layoutState: Pick<LayoutStateModel, "mobilePane" | "setMobilePane">;
  viewport: Pick<ViewportModel, "setThreadRenderLimit" | "threadRenderLimit">;
  preferences: Pick<PreferencesModel, "recalledDisplayMode">;
  assistant: Pick<AssistantModel, "aiChatOpen">;
  drafts: Pick<DraftsModel, "draftsByThread">;
  callState: Pick<CallStateModel, "callState">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
  folderSelection: FolderSelectionModel;
  threadSync: Pick<ThreadSyncModel, "syncRemoteThreads">;
  openThread: Pick<OpenThreadModel, "selectAndRevealThread">;
  openResult: OpenResultModel;
  threadFilters: Pick<ThreadFiltersModel,
    | "hiddenThreads" | "canFilterCurrentFolderUnread" | "birthdaySummary"
    | "activeFolderUnreadCount" | "labelsByThreadId" | "isHiddenListVisible" | "visibleThreads"
  >;
  sidebarSearch: SidebarSearchModel;
  folderActions: Pick<FolderActionsModel, "archivedThreads" | "archivedUnread">;
  railActions: Pick<RailActionsModel, "handleRailFolderClick">;
  archiveActions: Pick<ArchiveActionsModel, "handleToggleArchive" | "handleBatchToggleArchive">;
  hiddenChats: Pick<HiddenChatsModel,
    | "handleRequestOpenHiddenThread" | "handleLockHiddenChatsAgain"
  >;
  contactAliases: Pick<ContactAliasesModel, "formatTypingForThread">;
  backgroundBanner: BackgroundBannerModel;
  callSurfaces: Pick<CallSurfacesModel, "sidebarPinnedCallCard">;
}

export function ConversationList({
  environment: { isPopoutMode },
  account: { syncing, myProfile },
  feedback: { showError },
  foldersState: {
    folder, setFolder, folderUnreadOnly, setFolderUnreadOnly, setUnreadFilterPreservedId,
    customFolders, setFolderModalOpen, setEditingFolder, setFolderMenu, categoryDropdownOpen,
    setCategoryDropdownOpen, lastBuiltInFolderRef, hiddenBuiltInFolders,
  },
  lockState: {
    hasHiddenPin, hiddenPinSearchMatched, setHiddenListUnlocked, setHiddenPinModal,
  },
  inbox: { threads, selectedId },
  sidebarState: {
    filterText, setFilterText, setQuickSearchOpen, setThreadMenu, setThreadBatchSelectActive,
    threadBatchSelectSeed, muteTickNow, setSidebarWidth, sidebarWidth, sidebarListRef,
    sidebarSearchInputRef, sidebarDragCleanupRef,
  },
  outbox: { outboxByThread },
  backupState: {
    setPhoneSyncModalOpen, setPhoneSyncPostLoginBanner, phoneRelinkProgress,
    phoneSyncPillDismissedKey, phoneSyncSawActive, phoneSyncStatus, setPhoneSyncPillDismissedKey,
    setPhoneSyncStatus,
  },
  people: {
    setProfileUid, setFindUserOpen, setFindUserInitialPhone, setFriendRequestsOpen,
    pendingFriendRequestsCount, contactsOpen, showBirthdayReminders,
  },
  membership: { setCreateGroupOpen, setJoinGroupLinkOpen, setJoinGroupInitialLink },
  scheduleState: {
    setScheduledInitialSendAtTs, setScheduledInitialPromptContext, setScheduledModalOpen,
    setScheduledInitialThreadId,
  },
  editors: { setAiComposeModalState },
  layoutState: { mobilePane, setMobilePane },
  viewport: { setThreadRenderLimit, threadRenderLimit },
  preferences: { recalledDisplayMode },
  assistant: { aiChatOpen },
  drafts: { draftsByThread },
  callState: { callState },
  responsiveLayout: { layout },
  folderSelection: { prevFolderKeyRef },
  threadSync: { syncRemoteThreads },
  openThread: { selectAndRevealThread },
  openResult: { handleSelectSearchResult },
  threadFilters: {
    hiddenThreads, canFilterCurrentFolderUnread, birthdaySummary, activeFolderUnreadCount,
    labelsByThreadId, isHiddenListVisible, visibleThreads,
  },
  sidebarSearch: { sidebarMutualGroups },
  folderActions: { archivedThreads, archivedUnread },
  railActions: { handleRailFolderClick },
  archiveActions: { handleToggleArchive, handleBatchToggleArchive },
  hiddenChats: { handleRequestOpenHiddenThread, handleLockHiddenChatsAgain },
  contactAliases: { formatTypingForThread },
  backgroundBanner: { aiBackgroundBanner },
  callSurfaces: { sidebarPinnedCallCard },
}: Inputs) {
  return (
    <ThreadSidebar
      isPopoutMode={isPopoutMode}
      layout={layout}
      mobilePane={mobilePane}
      sidebarWidth={sidebarWidth}
      setSidebarWidth={setSidebarWidth}
      sidebarDragCleanupRef={sidebarDragCleanupRef}
      sidebarListRef={sidebarListRef}
      aiBackgroundBanner={aiBackgroundBanner}
      pinnedCallCard={sidebarPinnedCallCard}
      pinnedCallPartnerId={
        sidebarPinnedCallCard && callState.active ? callState.active.partner_id : null
      }
      isHiddenListVisible={isHiddenListVisible}
      folder={folder}
      setFolder={setFolder}
      folderUnreadOnly={folderUnreadOnly}
      setFolderUnreadOnly={setFolderUnreadOnly}
      canFilterCurrentFolderUnread={canFilterCurrentFolderUnread}
      activeFolderUnreadCount={activeFolderUnreadCount}
      customFolders={customFolders}
      threads={threads}
      visibleThreads={visibleThreads}
      archivedThreads={archivedThreads}
      archivedUnread={archivedUnread}
      hiddenThreads={hiddenThreads}
      hasHiddenPin={hasHiddenPin}
      hiddenPinSearchMatched={hiddenPinSearchMatched}
      hiddenBuiltInFolders={hiddenBuiltInFolders}
      lastBuiltInFolderRef={lastBuiltInFolderRef}
      prevFolderKeyRef={prevFolderKeyRef}
      categoryDropdownOpen={categoryDropdownOpen}
      setCategoryDropdownOpen={setCategoryDropdownOpen}
      renderFolderIcon={renderFolderIcon}
      handleRailFolderClick={handleRailFolderClick}
      setUnreadFilterPreservedId={setUnreadFilterPreservedId}
      setEditingFolder={setEditingFolder}
      setFolderModalOpen={setFolderModalOpen}
      setThreadMenu={setThreadMenu}
      setFolderMenu={setFolderMenu}
      filterText={filterText}
      setFilterText={setFilterText}
      searchInputRef={sidebarSearchInputRef}
      recalledDisplayMode={recalledDisplayMode}
      onSelectSearchMessage={(hit) =>
        void handleSelectSearchResult(hit, { preserveSearch: true })
      }
      setQuickSearchOpen={setQuickSearchOpen}
      setFindUserInitialPhone={setFindUserInitialPhone}
      setFindUserOpen={setFindUserOpen}
      setJoinGroupInitialLink={setJoinGroupInitialLink}
      setJoinGroupLinkOpen={setJoinGroupLinkOpen}
      setCreateGroupOpen={setCreateGroupOpen}
      setFriendRequestsOpen={setFriendRequestsOpen}
      pendingFriendRequestsCount={pendingFriendRequestsCount}
      syncing={syncing}
      syncRemoteThreads={syncRemoteThreads}
      handleLockHiddenChatsAgain={handleLockHiddenChatsAgain}
      setHiddenListUnlocked={setHiddenListUnlocked}
      setHiddenPinModal={setHiddenPinModal}
      aiChatOpen={aiChatOpen}
      contactsOpen={contactsOpen}
      onToggleArchive={handleToggleArchive}
      onBatchToggleArchive={handleBatchToggleArchive}
      batchSelectSeed={threadBatchSelectSeed}
      onBatchSelectModeChange={setThreadBatchSelectActive}
      selectedId={selectedId}
      outboxByThread={outboxByThread}
      draftsByThread={draftsByThread}
      labelsByThreadId={labelsByThreadId}
      muteTickNow={muteTickNow}
      threadRenderLimit={threadRenderLimit}
      setThreadRenderLimit={setThreadRenderLimit}
      sidebarMutualGroups={sidebarMutualGroups}
      formatTypingForThread={formatTypingForThread}
      handleRequestOpenHiddenThread={handleRequestOpenHiddenThread}
      selectAndRevealThread={selectAndRevealThread}
      setMobilePane={setMobilePane}
      setProfileUid={setProfileUid}
      phoneSyncStatus={phoneSyncStatus}
      phoneRelinkProgress={phoneRelinkProgress}
      phoneSyncSawActive={phoneSyncSawActive}
      phoneSyncPillDismissedKey={phoneSyncPillDismissedKey}
      setPhoneSyncPillDismissedKey={setPhoneSyncPillDismissedKey}
      setPhoneSyncPostLoginBanner={setPhoneSyncPostLoginBanner}
      setPhoneSyncModalOpen={setPhoneSyncModalOpen}
      setPhoneSyncStatus={setPhoneSyncStatus}
      birthdaySummary={birthdaySummary}
      showBirthdayReminders={showBirthdayReminders}
      onGreetBirthday={(th, mode) => {
        selectAndRevealThread(th.id);
        setAiComposeModalState({
          view: mode === "card" ? "card" : "text",
          action: "send",
          preset: "birthday",
          recipientName: th.title,
          targetName: th.title || th.id,
          targetThreadId: th.id,
          accountUid: myProfile?.uid,
        });
      }}
      onScheduleBirthday={(th, nextDate) => {
        setScheduledInitialThreadId(th.id);
        setScheduledInitialSendAtTs(getBirthdayScheduleTimestamp(nextDate, 8, 0));
        setScheduledInitialPromptContext({ recipientName: th.title, preset: "birthday" });
        setScheduledModalOpen(true);
      }}
      showError={showError}
    />
  );
}
