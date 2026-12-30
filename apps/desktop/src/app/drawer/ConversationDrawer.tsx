import { ChatInfoDrawer } from "../../components/ChatInfoDrawer";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { ViewerModel } from "../media/useViewer";
import type { DetailsModel } from "./useDetails";
import type { BackupStateModel } from "../sync/useBackupState";
import type { PeopleModel } from "../contacts/usePeople";
import type { MembershipModel } from "../groups/useMembership";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { PinsModel } from "../conversation/usePins";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { AssistantModel } from "../ai/useAssistant";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { PreferenceSyncModel } from "../settings/usePreferenceSync";
import type { TezaPeersModel } from "../presence/useTezaPeers";
import type { GroupDirectoryModel } from "../miniapps/useGroupDirectory";
import type { DirectorySyncModel } from "../presence/useDirectorySync";
import type { GroupExitModel } from "../groups/useGroupExit";
import type { ModerationModel } from "../groups/useModeration";
import type { ExpiryModel } from "../conversation/useExpiry";
import type { OwnProfileModel } from "../contacts/useOwnProfile";
import type { VisibleHistoryModel } from "../conversation/useVisibleHistory";
import type { LaunchMiniAppModel } from "../miniapps/useLaunchMiniApp";
import type { MiniAppNavigationModel } from "../miniapps/useMiniAppNavigation";
import type { GroupAppsModel } from "../miniapps/useGroupApps";
import type { AiBuilderModel } from "../miniapps/useAiBuilder";
import type { MiniAppTargetsModel } from "../miniapps/useMiniAppTargets";
import type { ArchiveActionsModel } from "../sidebar/useArchiveActions";
import type { ThreadActionsModel } from "../sidebar/useThreadActions";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { FileActionsModel } from "../media/useFileActions";
import type { LightboxModel } from "../media/useLightbox";
import type { VideoPipModel } from "../media/useVideoPip";
import type { DirectChatModel } from "../contacts/useDirectChat";
import type { StorageCleanupModel } from "./useStorageCleanup";
import type { MediaFiltersModel } from "./useMediaFilters";
import type { ContactAliasesModel } from "../contacts/useContactAliases";
import type { PermissionsModel } from "../groups/usePermissions";
import type { GroupCreationModel } from "../groups/useGroupCreation";
import type { GroupAdministrationModel } from "../groups/useGroupAdministration";
import type { GroupSettingsModel } from "../groups/useGroupSettings";

interface Inputs {
  account: Pick<AccountModel, "myProfile">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "messages" | "activeThread">;
  sidebarState: Pick<SidebarStateModel, "threadTtlSavingId">;
  viewer: Pick<ViewerModel, "setMediaHubOpen" | "setMediaHubInitialThreadId">;
  details: Pick<DetailsModel,
    | "drawerOpen" | "setDrawerOpen" | "setDrawerStack" | "activeDrawerFrame"
    | "detailsLoading" | "detailsTab" | "setDetailsTab" | "drawerLimits" | "setDrawerLimits"
    | "drawerMemberQuery" | "setDrawerMemberQuery" | "drawerMediaQuery" | "setDrawerMediaQuery"
    | "drawerSenderFilter" | "setDrawerSenderFilter" | "drawerFileSubFilter"
    | "setDrawerFileSubFilter" | "setDrawerContextMenu" | "activeThreadStorageUsage"
    | "setThreadCleanupOpen" | "threadCleanupOpen" | "setThreadCleanupDeleteMsgs"
    | "threadCleanupDeleteMsgs" | "setThreadCleanupIncludePinned"
    | "threadCleanupIncludePinned" | "setThreadCleanupKinds" | "threadCleanupKinds"
    | "threadCleanupBusy" | "activeMediaStoreFilesEntry" | "activeMediaStoreLinksEntry"
    | "activeMediaStoreMediaEntry" | "currentMediaStoreEntry" | "handleLoadMoreMediaStore"
    | "refreshDrawerMedia" | "drawerMuteOpen" | "setDrawerMuteOpen" | "drawerTtlSectionRef"
    | "drawerWidth" | "setDrawerWidth" | "drawerMembersOpen" | "setDrawerMembersOpen"
    | "drawerSettingsOpen" | "setDrawerSettingsOpen" | "drawerIdCopied" | "setDrawerIdCopied"
    | "drawerDragCleanupRef" | "drawerIdCopiedTimerRef"
  >;
  backupState: Pick<BackupStateModel, "setPhoneSyncModalOpen">;
  people: Pick<PeopleModel,
    | "aliasEditing" | "setAliasEditing" | "aliasDraft" | "setAliasDraft" | "aliasSaving"
    | "presenceTickNow"
  >;
  membership: Pick<MembershipModel,
    | "kickTarget" | "setKickTarget" | "kickBusy" | "kickError" | "setKickError"
    | "kickBlockRejoin" | "setKickBlockRejoin" | "deputyBusyUid" | "boardRefreshTick"
    | "setAddMembersOpen"
  >;
  shareDialogs: Pick<ShareDialogsModel, "setCreateReminderOpen" | "setCreatePollOpen">;
  pins: Pick<PinsModel, "setDismissedPinBannerByThread">;
  layoutState: Pick<LayoutStateModel, "windowWidth">;
  preferences: Pick<PreferencesModel, "recalledDisplayMode">;
  assistant: Pick<AssistantModel, "aiChatOpen">;
  miniSessions: Pick<MiniSessionsModel,
    | "groupMiniAppOverview" | "groupMiniAppsLoading" | "setMiniAppQuickBuilderCtx"
  >;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
  preferenceSync: PreferenceSyncModel;
  tezaPeers: Pick<TezaPeersModel, "getTezaPeerStatus">;
  groupDirectory: GroupDirectoryModel;
  directorySync: Pick<DirectorySyncModel, "handleRelationshipChanged">;
  groupExit: Pick<GroupExitModel, "handleOpenLeaveGroupDialog">;
  moderation: Pick<ModerationModel, "handleOpenDeleteThreadDialog" | "handleConfirmKickMember">;
  expiry: Pick<ExpiryModel, "handleSetThreadTtl">;
  ownProfile: OwnProfileModel;
  visibleHistory: Pick<VisibleHistoryModel, "recalledCountInActiveChat">;
  launchMiniApp: Pick<LaunchMiniAppModel,
    | "launchMiniAppSessionNow" | "openMiniAppWithPermissionCheck"
  >;
  miniAppNavigation: Pick<MiniAppNavigationModel,
    | "handleSetGroupMiniAppDriver" | "handleSubmitGroupMiniAppLocal"
    | "handleInstallGroupBuiltinMiniApp"
  >;
  groupApps: Pick<GroupAppsModel, "handleReviewGroupMiniApp" | "handleRemoveGroupMiniApp">;
  aiBuilder: Pick<AiBuilderModel, "handleQuickBuildMiniAppWithAi" | "handleForkMiniAppWithAi">;
  miniAppTargets: Pick<MiniAppTargetsModel, "handlePostHubChallengeToGroup">;
  archiveActions: Pick<ArchiveActionsModel, "handleToggleArchive">;
  threadActions: Pick<ThreadActionsModel,
    | "handleTogglePin" | "handleToggleMute" | "formatMuteUntil" | "handleMarkRead"
    | "handleMarkUnread"
  >;
  contactActions: Pick<ContactActionsModel, "pushDrawerProfile">;
  fileActions: Pick<FileActionsModel, "handleSaveRemoteFile" | "handleOpenExternalUrl">;
  lightbox: Pick<LightboxModel, "openLightboxForUrl" | "openLightboxForVideo">;
  videoPip: Pick<VideoPipModel, "jumpToActiveThreadMsg">;
  directChat: Pick<DirectChatModel, "handleStartChatFromProfile">;
  storageCleanup: Pick<StorageCleanupModel, "formatLocalBytes" | "handleRunThreadCleanup">;
  mediaFilters: MediaFiltersModel;
  contactAliases: Pick<ContactAliasesModel,
    | "handleSaveAlias" | "handleAliasUpdatedExternal" | "displayActiveThreadDetails"
  >;
  permissions: Pick<PermissionsModel, "effectiveOnlineByUid" | "canManageActivePolls">;
  groupCreation: Pick<GroupCreationModel, "handleOpenMutualGroup" | "groupAdminLabels">;
  groupAdministration: Pick<GroupAdministrationModel,
    | "handleToggleGroupDeputy" | "handleRenameGroup" | "handleChangeGroupAvatar"
  >;
  groupSettings: Pick<GroupSettingsModel,
    | "handleUpdateGroupSettings" | "handleLoadPendingMembers" | "handleReviewPendingMembers"
    | "handleGetGroupLinkDetail" | "handleEnableGroupLink" | "handleDisableGroupLink"
    | "handleTransferGroupOwner" | "handleDisperseGroup" | "handleLoadGroupBlockedMembers"
    | "handleUnblockGroupMember"
  >;
}

export function ConversationDrawer({
  account: { myProfile },
  feedback: { showError },
  lockState: { effectiveLocked },
  inbox: { messages, activeThread },
  sidebarState: { threadTtlSavingId },
  viewer: { setMediaHubOpen, setMediaHubInitialThreadId },
  details: {
    drawerOpen, setDrawerOpen, setDrawerStack, activeDrawerFrame, detailsLoading, detailsTab,
    setDetailsTab, drawerLimits, setDrawerLimits, drawerMemberQuery, setDrawerMemberQuery,
    drawerMediaQuery, setDrawerMediaQuery, drawerSenderFilter, setDrawerSenderFilter,
    drawerFileSubFilter, setDrawerFileSubFilter, setDrawerContextMenu, activeThreadStorageUsage,
    setThreadCleanupOpen, threadCleanupOpen, setThreadCleanupDeleteMsgs, threadCleanupDeleteMsgs,
    setThreadCleanupIncludePinned, threadCleanupIncludePinned, setThreadCleanupKinds,
    threadCleanupKinds, threadCleanupBusy, activeMediaStoreFilesEntry, activeMediaStoreLinksEntry,
    activeMediaStoreMediaEntry, currentMediaStoreEntry, handleLoadMoreMediaStore, refreshDrawerMedia,
    drawerMuteOpen, setDrawerMuteOpen, drawerTtlSectionRef, drawerWidth, setDrawerWidth,
    drawerMembersOpen, setDrawerMembersOpen, drawerSettingsOpen, setDrawerSettingsOpen,
    drawerIdCopied, setDrawerIdCopied, drawerDragCleanupRef, drawerIdCopiedTimerRef,
  },
  backupState: { setPhoneSyncModalOpen },
  people: {
    aliasEditing, setAliasEditing, aliasDraft, setAliasDraft, aliasSaving, presenceTickNow,
  },
  membership: {
    kickTarget, setKickTarget, kickBusy, kickError, setKickError, kickBlockRejoin,
    setKickBlockRejoin, deputyBusyUid, boardRefreshTick, setAddMembersOpen,
  },
  shareDialogs: { setCreateReminderOpen, setCreatePollOpen },
  pins: { setDismissedPinBannerByThread },
  layoutState: { windowWidth },
  preferences: { recalledDisplayMode },
  assistant: { aiChatOpen },
  miniSessions: { groupMiniAppOverview, groupMiniAppsLoading, setMiniAppQuickBuilderCtx },
  responsiveLayout: { layout },
  preferenceSync: { handleRecalledDisplayModeChange },
  tezaPeers: { getTezaPeerStatus },
  groupDirectory: { refreshGroupMiniApps },
  directorySync: { handleRelationshipChanged },
  groupExit: { handleOpenLeaveGroupDialog },
  moderation: { handleOpenDeleteThreadDialog, handleConfirmKickMember },
  expiry: { handleSetThreadTtl },
  ownProfile: { handleSelfProfileUpdated },
  visibleHistory: { recalledCountInActiveChat },
  launchMiniApp: { launchMiniAppSessionNow, openMiniAppWithPermissionCheck },
  miniAppNavigation: {
    handleSetGroupMiniAppDriver, handleSubmitGroupMiniAppLocal, handleInstallGroupBuiltinMiniApp,
  },
  groupApps: { handleReviewGroupMiniApp, handleRemoveGroupMiniApp },
  aiBuilder: { handleQuickBuildMiniAppWithAi, handleForkMiniAppWithAi },
  miniAppTargets: { handlePostHubChallengeToGroup },
  archiveActions: { handleToggleArchive },
  threadActions: {
    handleTogglePin, handleToggleMute, formatMuteUntil, handleMarkRead, handleMarkUnread,
  },
  contactActions: { pushDrawerProfile },
  fileActions: { handleSaveRemoteFile, handleOpenExternalUrl },
  lightbox: { openLightboxForUrl, openLightboxForVideo },
  videoPip: { jumpToActiveThreadMsg },
  directChat: { handleStartChatFromProfile },
  storageCleanup: { formatLocalBytes, handleRunThreadCleanup },
  mediaFilters: { drawerSenderOptions, drawerMediaItems, drawerFileItems, drawerLinkItems },
  contactAliases: { handleSaveAlias, handleAliasUpdatedExternal, displayActiveThreadDetails },
  permissions: { effectiveOnlineByUid, canManageActivePolls },
  groupCreation: { handleOpenMutualGroup, groupAdminLabels },
  groupAdministration: {
    handleToggleGroupDeputy, handleRenameGroup, handleChangeGroupAvatar,
  },
  groupSettings: {
    handleUpdateGroupSettings, handleLoadPendingMembers, handleReviewPendingMembers,
    handleGetGroupLinkDetail, handleEnableGroupLink, handleDisableGroupLink,
    handleTransferGroupOwner, handleDisperseGroup, handleLoadGroupBlockedMembers,
    handleUnblockGroupMember,
  },
}: Inputs) {
  return (
    <ChatInfoDrawer
      drawerOpen={drawerOpen}
      activeThread={activeThread}
      aiChatOpen={aiChatOpen}
      drawerWidth={drawerWidth}
      setDrawerWidth={setDrawerWidth}
      windowWidth={windowWidth}
      layout={layout}
      drawerDragCleanupRef={drawerDragCleanupRef}
      setDrawerOpen={setDrawerOpen}
      activeDrawerFrame={activeDrawerFrame}
      setDrawerStack={setDrawerStack}
      effectiveLocked={effectiveLocked}
      getTezaPeerStatus={getTezaPeerStatus}
      handleStartChatFromProfile={handleStartChatFromProfile}
      handleOpenMutualGroup={handleOpenMutualGroup}
      openLightboxForUrl={openLightboxForUrl}
      openLightboxForVideo={openLightboxForVideo}
      handleRelationshipChanged={handleRelationshipChanged}
      handleSelfProfileUpdated={handleSelfProfileUpdated}
      handleAliasUpdatedExternal={handleAliasUpdatedExternal}
      onlineByUid={effectiveOnlineByUid}
      presenceTickNow={presenceTickNow}
      myProfile={myProfile}
      aliasEditing={aliasEditing}
      setAliasEditing={setAliasEditing}
      aliasDraft={aliasDraft}
      setAliasDraft={setAliasDraft}
      aliasSaving={aliasSaving}
      handleSaveAlias={handleSaveAlias}
      drawerIdCopied={drawerIdCopied}
      setDrawerIdCopied={setDrawerIdCopied}
      drawerIdCopiedTimerRef={drawerIdCopiedTimerRef}
      activeThreadDetails={displayActiveThreadDetails}
      detailsLoading={detailsLoading}
      drawerMuteOpen={drawerMuteOpen}
      setDrawerMuteOpen={setDrawerMuteOpen}
      handleToggleMute={handleToggleMute}
      formatMuteUntil={formatMuteUntil}
      handleTogglePin={handleTogglePin}
      handleMarkRead={handleMarkRead}
      handleMarkUnread={handleMarkUnread}
      handleToggleArchive={handleToggleArchive}
      drawerTtlSectionRef={drawerTtlSectionRef}
      threadTtlSavingId={threadTtlSavingId}
      handleSetThreadTtl={handleSetThreadTtl}
      recalledDisplayMode={recalledDisplayMode}
      recalledCountInActiveChat={recalledCountInActiveChat}
      handleRecalledDisplayModeChange={handleRecalledDisplayModeChange}
      activeThreadStorageUsage={activeThreadStorageUsage}
      formatLocalBytes={formatLocalBytes}
      threadCleanupOpen={threadCleanupOpen}
      setThreadCleanupOpen={setThreadCleanupOpen}
      threadCleanupKinds={threadCleanupKinds}
      setThreadCleanupKinds={setThreadCleanupKinds}
      threadCleanupDeleteMsgs={threadCleanupDeleteMsgs}
      setThreadCleanupDeleteMsgs={setThreadCleanupDeleteMsgs}
      threadCleanupIncludePinned={threadCleanupIncludePinned}
      setThreadCleanupIncludePinned={setThreadCleanupIncludePinned}
      threadCleanupBusy={threadCleanupBusy}
      handleRunThreadCleanup={handleRunThreadCleanup}
      setMediaHubInitialThreadId={setMediaHubInitialThreadId}
      setMediaHubOpen={setMediaHubOpen}
      setPhoneSyncModalOpen={setPhoneSyncModalOpen}
      detailsTab={detailsTab}
      setDetailsTab={setDetailsTab}
      drawerMediaQuery={drawerMediaQuery}
      setDrawerMediaQuery={setDrawerMediaQuery}
      drawerSenderFilter={drawerSenderFilter}
      setDrawerSenderFilter={setDrawerSenderFilter}
      drawerSenderOptions={drawerSenderOptions}
      drawerFileSubFilter={drawerFileSubFilter}
      setDrawerFileSubFilter={setDrawerFileSubFilter}
      drawerMediaItems={drawerMediaItems}
      drawerFileItems={drawerFileItems}
      drawerLinkItems={drawerLinkItems}
      drawerLimits={drawerLimits}
      setDrawerLimits={setDrawerLimits}
      activeMediaStoreMediaEntry={activeMediaStoreMediaEntry}
      activeMediaStoreFilesEntry={activeMediaStoreFilesEntry}
      activeMediaStoreLinksEntry={activeMediaStoreLinksEntry}
      currentMediaStoreEntry={currentMediaStoreEntry}
      handleLoadMoreMediaStore={handleLoadMoreMediaStore}
      refreshDrawerMedia={refreshDrawerMedia}
      setDrawerContextMenu={setDrawerContextMenu}
      jumpToActiveThreadMsg={jumpToActiveThreadMsg}
      handleOpenExternalUrl={handleOpenExternalUrl}
      handleSaveRemoteFile={handleSaveRemoteFile}
      messages={messages}
      boardRefreshTick={boardRefreshTick}
      canManageActivePolls={canManageActivePolls}
      setCreateReminderOpen={setCreateReminderOpen}
      setCreatePollOpen={setCreatePollOpen}
      pushDrawerProfile={pushDrawerProfile}
      drawerMembersOpen={drawerMembersOpen}
      setDrawerMembersOpen={setDrawerMembersOpen}
      drawerMemberQuery={drawerMemberQuery}
      setDrawerMemberQuery={setDrawerMemberQuery}
      setAddMembersOpen={setAddMembersOpen}
      deputyBusyUid={deputyBusyUid}
      handleToggleGroupDeputy={handleToggleGroupDeputy}
      kickTarget={kickTarget}
      setKickTarget={setKickTarget}
      kickBusy={kickBusy}
      kickError={kickError}
      setKickError={setKickError}
      kickBlockRejoin={kickBlockRejoin}
      setKickBlockRejoin={setKickBlockRejoin}
      handleConfirmKickMember={handleConfirmKickMember}
      drawerSettingsOpen={drawerSettingsOpen}
      setDrawerSettingsOpen={setDrawerSettingsOpen}
      handleRenameGroup={handleRenameGroup}
      handleChangeGroupAvatar={handleChangeGroupAvatar}
      handleUpdateGroupSettings={handleUpdateGroupSettings}
      handleLoadPendingMembers={handleLoadPendingMembers}
      handleReviewPendingMembers={handleReviewPendingMembers}
      handleGetGroupLinkDetail={handleGetGroupLinkDetail}
      handleEnableGroupLink={handleEnableGroupLink}
      handleDisableGroupLink={handleDisableGroupLink}
      groupAdminLabels={groupAdminLabels}
      groupMiniAppOverview={groupMiniAppOverview}
      groupMiniAppsLoading={groupMiniAppsLoading}
      refreshGroupMiniApps={refreshGroupMiniApps}
      openMiniAppWithPermissionCheck={openMiniAppWithPermissionCheck}
      launchMiniAppSessionNow={launchMiniAppSessionNow}
      handleSetGroupMiniAppDriver={handleSetGroupMiniAppDriver}
      handleSubmitGroupMiniAppLocal={handleSubmitGroupMiniAppLocal}
      handleInstallGroupBuiltinMiniApp={handleInstallGroupBuiltinMiniApp}
      handleReviewGroupMiniApp={handleReviewGroupMiniApp}
      handleRemoveGroupMiniApp={handleRemoveGroupMiniApp}
      handleQuickBuildMiniAppWithAi={handleQuickBuildMiniAppWithAi}
      handleForkMiniAppWithAi={handleForkMiniAppWithAi}
      setMiniAppQuickBuilderCtx={setMiniAppQuickBuilderCtx}
      handlePostHubChallengeToGroup={handlePostHubChallengeToGroup}
      handleTransferGroupOwner={handleTransferGroupOwner}
      handleDisperseGroup={handleDisperseGroup}
      handleLoadGroupBlockedMembers={handleLoadGroupBlockedMembers}
      handleUnblockGroupMember={handleUnblockGroupMember}
      setDismissedPinBannerByThread={setDismissedPinBannerByThread}
      handleOpenDeleteThreadDialog={handleOpenDeleteThreadDialog}
      handleOpenLeaveGroupDialog={handleOpenLeaveGroupDialog}
      showError={showError}
    />
  );
}
