import { useCallback } from "react";
import { bridge } from "../../bridge";
import { aiStreamStore } from "../../stores/aiStreamStore";
import { chatStore } from "../../stores/chatStore";
import { collectAllOutboxEntries, isRevocableBlobUrl } from "../../utils/outboxState";
import { ttsPlayer } from "../../utils/ttsPlayer";
import { DEFAULT_SHARE_FILE_LIMITS } from "../../utils/uploadLimits";
import { DEFAULT_CALL_STATE } from "../calls/initialState";
import type { AccountModel } from "./useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { RepliesModel } from "../conversation/useReplies";
import type { TransfersModel } from "../media/useTransfers";
import type { OutboxModel } from "../composer/useOutbox";
import type { ViewerModel } from "../media/useViewer";
import type { DetailsModel } from "../drawer/useDetails";
import type { BackupStateModel } from "../sync/useBackupState";
import type { PeopleModel } from "../contacts/usePeople";
import type { MembershipModel } from "../groups/useMembership";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { EditorsModel } from "../media/useEditors";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { PinsModel } from "../conversation/usePins";
import type { ViewportModel } from "../conversation/useViewport";
import type { TourStateModel } from "../guide/useTourState";
import type { AssistantModel } from "../ai/useAssistant";
import type { ShortcutsModel } from "../composer/useShortcuts";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { MessageQueryModel } from "../search/useMessageQuery";
import type { DraftsModel } from "../composer/useDrafts";
import type { BuzzModel } from "../notifications/useBuzz";
import type { CallStateModel } from "../calls/useCallState";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { StagingModel } from "../composer/useStaging";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { DraftStorageModel } from "../composer/useDraftStorage";
import type { VideoPipelineModel } from "../calls/useVideoPipeline";
import type { ToastStackModel } from "../notifications/useToastStack";

interface Inputs {
  account: Pick<AccountModel, "setMyProfile">;
  feedback: Pick<FeedbackModel, "setSocialNotice">;
  foldersState: Pick<FoldersStateModel,
    | "setFolder" | "setFolderUnreadOnly" | "setUnreadFilterPreservedId" | "setCustomFolders"
  >;
  lockState: Pick<LockStateModel,
    | "setHasHiddenPin" | "setHiddenPinSearchMatched" | "setHiddenListUnlocked"
    | "setHiddenPinModal" | "setIsLocked"
  >;
  inbox: Pick<InboxModel,
    | "setThreads" | "setSelectedId" | "setMessages" | "setHasNewerHistory"
    | "setTypingByThread" | "pendingOpenThreadIdRef"
    | "threadsListTimerRef" | "threadsListQueuedRef" | "threadsListGenRef"
  >;
  sidebarState: Pick<SidebarStateModel,
    | "setFilterText" | "setQuickSearchOpen" | "setThreadBatchSelectActive"
    | "setThreadBatchSelectSeed" | "pendingSidebarScrollIdRef"
    | "setThreadMenu" | "setSidebarMutualGroupsByUid" | "setThreadMenuFoldersExpanded"
    | "setThreadMenuTtlExpanded" | "setThreadTtlSavingId" | "sidebarMutualCacheRef"
  >;
  replies: Pick<RepliesModel, "setReplyTo" | "setActiveThreadRootId">;
  transfers: Pick<TransfersModel,
    | "setActiveDownloads" | "setCompletedDownload" | "setShareFileLimits" | "setActiveUploads"
    | "cancelledUploadIdsRef" | "setActiveAttachmentUploadIds" | "setBatchDownloadProgress"
    | "setSavingToCloud" | "activeAttachmentUploadIdsRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef" | "textQueue">;
  viewer: Pick<ViewerModel,
    | "setMediaHubOpen" | "setMediaHubInitialThreadId" | "setLightboxState"
    | "setFloatingMediaVideo"
  >;
  details: Pick<DetailsModel,
    | "setThreadDetails" | "setGroupMembersCache" | "detailsFetchKeyRef" | "detailsInFlightRef"
    | "setDrawerMediaQuery" | "setDrawerSenderFilter" | "setDrawerFileSubFilter"
    | "setDrawerContextMenu" | "setActiveThreadStorageUsage" | "setThreadCleanupOpen"
    | "resetDrawerCache"
  >;
  backupState: Pick<BackupStateModel,
    | "setPhoneSyncModalOpen" | "setPhoneSyncPostLoginBanner" | "setDismissedRestoreBannerIds"
    | "setGdriveRestoreBusy" | "setLocalBackupModalState" | "phoneSyncTempKeyPromptedUidRef"
    | "setPhoneRelinkProgress" | "setPhoneSyncPillDismissedKey" | "setPhoneSyncSawActive"
    | "setPhoneSyncStatus"
  >;
  people: Pick<PeopleModel,
    | "setAliasEditing" | "setAliasDraft" | "setAliasModalTarget" | "setGroupRenameModalTarget"
    | "setProfileUid" | "setFriendRequestsOpen" | "setPendingFriendRequestsCount"
    | "setPendingGroupInvitesCount" | "setContactsOpen" | "setOnlineByUid"
  >;
  membership: Pick<MembershipModel,
    | "setLeaveGroupTarget" | "setLeaveGroupSilent" | "setLeaveGroupBusy"
    | "setLeaveGroupError" | "setDeleteThreadTarget" | "setDeleteThreadBusy"
    | "setDeleteThreadError" | "setKickTarget" | "setKickBusy" | "setKickError"
    | "setKickBlockRejoin" | "setDeputyBusyUid" | "deputyBusyRef" | "setCreateGroupOpen"
    | "setJoinGroupLinkOpen" | "setJoinGroupInitialLink" | "recentlyLeftGroupIdsRef"
    | "recentlyLeftTimersRef"
  >;
  shareDialogs: Pick<ShareDialogsModel,
    | "setLanShareModalOpen" | "setLanShareInitialPaths" | "setQuickVietQrTransfer"
    | "setForwardMessages" | "setForwardCaptureAttachment"
  >;
  scheduleState: Pick<ScheduleStateModel,
    | "setSchedules" | "setScheduledModalOpen" | "setScheduledInitialThreadId"
    | "setScheduleAlertNotice"
  >;
  editors: Pick<EditorsModel, "closeMemeStudio">;
  actionsState: Pick<ActionsStateModel,
    | "setDeleteForEveryoneTarget" | "setDeleteForEveryoneBusy" | "setSelectMode"
    | "setSelectedMsgIds" | "pollRefreshTimersRef"
  >;
  pins: Pick<PinsModel,
    | "setPinnedIdx" | "setDismissedPinBannerByThread" | "setConfirmUnpinId"
    | "setPinnedFilterQuery"
  >;
  viewport: Pick<ViewportModel,
    | "setThreadRenderLimit" | "setShowScrollDown" | "setUnreadBelow" | "setUnreadDividerCount"
    | "setLiveUnreadMentionIds" | "pendingMarkReadRef" | "stickToBottomRef"
    | "recentlyMarkedReadRef" | "latestMsgSeenForThreadRef" | "prevSelectedIdForReadRef"
  >;
  tourState: Pick<TourStateModel, "setFeatureGuideOpen" | "setActiveTour">;
  assistant: Pick<AssistantModel,
    | "setAiChatOpen" | "setAiMessages" | "setAiSessions" | "setActiveAiSessionId"
    | "setAiIsStreaming" | "setAiError" | "setPendingAiApprovals" | "setAiEmergencyStopping"
    | "setAiDraftBySession" | "setAiUnreadCompletedCount" | "setAiBackgroundNotice"
    | "setQuickApprovalBusyId" | "aiIsStreamingRef" | "aiSendSeqRef" | "activeAiSessionIdRef"
    | "aiCancelRequestedRef" | "aiEmergencyStoppingRef" | "aiAutoProbeDoneRef"
    | "aiMsgFetchSeqRef" | "aiSessionsReqSeqRef"
  >;
  shortcuts: Pick<ShortcutsModel,
    | "setQuickMessages" | "setQuickMessagesLoading" | "setQuickMessagesModalOpen"
    | "setStickerStoreOpen" | "setStickerStoreInitialCateId"
  >;
  webWindows: Pick<WebWindowsModel, "setLastOpenedWebAppId">;
  miniSessions: Pick<MiniSessionsModel,
    | "setMiniAppSidePanelOpen" | "setMiniAppFullMode" | "setActiveMiniAppSession"
    | "setMiniAppSessionError" | "setForwardedToMiniApp" | "activeMiniAppSessionRef"
    | "setPendingAiMiniAppBuild" | "setEnablingMiniAppBuilder"
  >;
  messageQuery: Pick<MessageQueryModel,
    | "setInChatSearchOpen" | "setInChatSearchQuery" | "setInChatSearchSender"
    | "setInChatSearchFromDate" | "setInChatSearchToDate" | "setInChatSearchUrgentOnly"
    | "setInChatDeepResults"
  >;
  drafts: Pick<DraftsModel, "setDraftsByThread" | "draftsSnapshotRef" | "draftsPersistTimerRef">;
  buzz: Pick<BuzzModel,
    | "resetBuzzDispatch" | "setBuzzToast" | "setBuzzToastHovered" | "setBuzzShaking"
    | "buzzStreaksRef" | "buzzToastTimerRef" | "buzzShakeTimerRef"
  >;
  callState: Pick<CallStateModel,
    | "setCallState" | "setCallTelemetry" | "setCallActionBusy" | "setCallMuteBusy"
    | "setCallCameraBusy" | "setCallHangupBusy" | "setCallRecordingActive"
    | "setCallRecordingBusy" | "setCallCaptionState" | "setCallCaptionBusy"
    | "setCallCaptionsPanelOpen" | "setCallCaptionLines" | "setCallCaptionPartials"
    | "setCallCaptionPartnerName" | "setCallCaptionError" | "callCaptionCallIdRef"
    | "endedCallIdsRef" | "setActiveCallDevicesOpen" | "setCallNotice" | "setVideoOverlayMode"
    | "setLocalCameraStatus" | "setLocalCameraError" | "setHasRemoteVideoFrame"
    | "setRemoteVideoDims" | "remoteVideoRendererRef" | "lastVideoCallIdRef"
    | "lastPliRequestAtRef"
  >;
  languageTools: Pick<LanguageToolsModel, "resetTranslations">;
  staging: Pick<StagingModel,
    | "commitOutbox" | "clearReconciledOutboxTracking" | "replacePendingAttachments"
  >;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps">;
  draftStorage: Pick<DraftStorageModel, "loadedDraftsUidRef">;
  videoPipeline: Pick<VideoPipelineModel, "stopLocalCameraEncoder">;
  toastStack: Pick<ToastStackModel, "clearAllInAppNotifyToasts">;
}

export function useResetSession({
  account: { setMyProfile },
  feedback: { setSocialNotice },
  foldersState: {
    setFolder, setFolderUnreadOnly, setUnreadFilterPreservedId, setCustomFolders,
  },
  lockState: {
    setHasHiddenPin, setHiddenPinSearchMatched, setHiddenListUnlocked, setHiddenPinModal,
    setIsLocked,
  },
  inbox: {
    setThreads, setSelectedId, setMessages, setHasNewerHistory, setTypingByThread,
    pendingOpenThreadIdRef, threadsListTimerRef, threadsListQueuedRef, threadsListGenRef,
  },
  sidebarState: {
    setFilterText, setQuickSearchOpen, setThreadBatchSelectActive, setThreadBatchSelectSeed,
    pendingSidebarScrollIdRef, setThreadMenu, setSidebarMutualGroupsByUid,
    setThreadMenuFoldersExpanded, setThreadMenuTtlExpanded, setThreadTtlSavingId,
    sidebarMutualCacheRef,
  },
  replies: { setReplyTo, setActiveThreadRootId },
  transfers: {
    setActiveDownloads, setCompletedDownload, setShareFileLimits, setActiveUploads,
    cancelledUploadIdsRef, setActiveAttachmentUploadIds, setBatchDownloadProgress, setSavingToCloud,
    activeAttachmentUploadIdsRef,
  },
  outbox: { outboxByThreadRef, textQueue },
  viewer: {
    setMediaHubOpen, setMediaHubInitialThreadId, setLightboxState, setFloatingMediaVideo,
  },
  details: {
    setThreadDetails, setGroupMembersCache, detailsFetchKeyRef, detailsInFlightRef,
    setDrawerMediaQuery, setDrawerSenderFilter, setDrawerFileSubFilter, setDrawerContextMenu,
    setActiveThreadStorageUsage, setThreadCleanupOpen, resetDrawerCache,
  },
  backupState: {
    setPhoneSyncModalOpen, setPhoneSyncPostLoginBanner, setDismissedRestoreBannerIds,
    setGdriveRestoreBusy, setLocalBackupModalState, phoneSyncTempKeyPromptedUidRef,
    setPhoneRelinkProgress, setPhoneSyncPillDismissedKey, setPhoneSyncSawActive, setPhoneSyncStatus,
  },
  people: {
    setAliasEditing, setAliasDraft, setAliasModalTarget, setGroupRenameModalTarget, setProfileUid,
    setFriendRequestsOpen, setPendingFriendRequestsCount, setPendingGroupInvitesCount,
    setContactsOpen, setOnlineByUid,
  },
  membership: {
    setLeaveGroupTarget, setLeaveGroupSilent, setLeaveGroupBusy, setLeaveGroupError,
    setDeleteThreadTarget, setDeleteThreadBusy, setDeleteThreadError, setKickTarget, setKickBusy,
    setKickError, setKickBlockRejoin, setDeputyBusyUid, deputyBusyRef, setCreateGroupOpen,
    setJoinGroupLinkOpen, setJoinGroupInitialLink, recentlyLeftGroupIdsRef, recentlyLeftTimersRef,
  },
  shareDialogs: {
    setLanShareModalOpen, setLanShareInitialPaths, setQuickVietQrTransfer, setForwardMessages,
    setForwardCaptureAttachment,
  },
  scheduleState: {
    setSchedules, setScheduledModalOpen, setScheduledInitialThreadId, setScheduleAlertNotice,
  },
  editors: { closeMemeStudio },
  actionsState: {
    setDeleteForEveryoneTarget, setDeleteForEveryoneBusy, setSelectMode, setSelectedMsgIds,
    pollRefreshTimersRef,
  },
  pins: {
    setPinnedIdx, setDismissedPinBannerByThread, setConfirmUnpinId, setPinnedFilterQuery,
  },
  viewport: {
    setThreadRenderLimit, setShowScrollDown, setUnreadBelow, setUnreadDividerCount,
    setLiveUnreadMentionIds, pendingMarkReadRef, stickToBottomRef, recentlyMarkedReadRef,
    latestMsgSeenForThreadRef, prevSelectedIdForReadRef,
  },
  tourState: { setFeatureGuideOpen, setActiveTour },
  assistant: {
    setAiChatOpen, setAiMessages, setAiSessions, setActiveAiSessionId, setAiIsStreaming, setAiError,
    setPendingAiApprovals, setAiEmergencyStopping, setAiDraftBySession, setAiUnreadCompletedCount,
    setAiBackgroundNotice, setQuickApprovalBusyId, aiIsStreamingRef, aiSendSeqRef,
    activeAiSessionIdRef, aiCancelRequestedRef, aiEmergencyStoppingRef, aiAutoProbeDoneRef,
    aiMsgFetchSeqRef, aiSessionsReqSeqRef,
  },
  shortcuts: {
    setQuickMessages, setQuickMessagesLoading, setQuickMessagesModalOpen, setStickerStoreOpen,
    setStickerStoreInitialCateId,
  },
  webWindows: { setLastOpenedWebAppId },
  miniSessions: {
    setMiniAppSidePanelOpen, setMiniAppFullMode, setActiveMiniAppSession, setMiniAppSessionError,
    setForwardedToMiniApp, activeMiniAppSessionRef, setPendingAiMiniAppBuild,
    setEnablingMiniAppBuilder,
  },
  messageQuery: {
    setInChatSearchOpen, setInChatSearchQuery, setInChatSearchSender, setInChatSearchFromDate,
    setInChatSearchToDate, setInChatSearchUrgentOnly, setInChatDeepResults,
  },
  drafts: { setDraftsByThread, draftsSnapshotRef, draftsPersistTimerRef },
  buzz: {
    resetBuzzDispatch, setBuzzToast, setBuzzToastHovered, setBuzzShaking, buzzStreaksRef,
    buzzToastTimerRef, buzzShakeTimerRef,
  },
  callState: {
    setCallState, setCallTelemetry, setCallActionBusy, setCallMuteBusy, setCallCameraBusy,
    setCallHangupBusy, setCallRecordingActive, setCallRecordingBusy, setCallCaptionState,
    setCallCaptionBusy, setCallCaptionsPanelOpen, setCallCaptionLines, setCallCaptionPartials,
    setCallCaptionPartnerName, setCallCaptionError, callCaptionCallIdRef, endedCallIdsRef,
    setActiveCallDevicesOpen, setCallNotice, setVideoOverlayMode, setLocalCameraStatus,
    setLocalCameraError, setHasRemoteVideoFrame, setRemoteVideoDims, remoteVideoRendererRef,
    lastVideoCallIdRef, lastPliRequestAtRef,
  },
  languageTools: { resetTranslations },
  staging: { commitOutbox, clearReconciledOutboxTracking, replacePendingAttachments },
  responsiveLayout: { leaveWebApps },
  draftStorage: { loadedDraftsUidRef },
  videoPipeline: { stopLocalCameraEncoder },
  toastStack: { clearAllInAppNotifyToasts },
}: Inputs) {
  const resetSessionUi = useCallback(() => {
    closeMemeStudio();
    setFeatureGuideOpen(false);
    setActiveTour(null);
    setMyProfile(null);
    setProfileUid(null);
    setFriendRequestsOpen(false);
    setPendingFriendRequestsCount(0);
    setPendingGroupInvitesCount(0);
    setContactsOpen(false);
    setOnlineByUid({});
    setSidebarMutualGroupsByUid({});
    sidebarMutualCacheRef.current.clear();
    setSocialNotice(null);
    setDismissedRestoreBannerIds(new Set());
    setGdriveRestoreBusy(false);
    setLocalBackupModalState({ open: false, tab: "export" });
    setPhoneSyncModalOpen(false);
    setLanShareModalOpen(false);
    setLanShareInitialPaths([]);
    setQuickVietQrTransfer(null);
    setPhoneSyncPostLoginBanner(false);
    setPhoneSyncStatus(null);
    setPhoneRelinkProgress(null);
    setPhoneSyncSawActive(false);
    setPhoneSyncPillDismissedKey(null);
    phoneSyncTempKeyPromptedUidRef.current = null;
    setPendingAiMiniAppBuild(null);
    setEnablingMiniAppBuilder(false);
    setLeaveGroupTarget(null);
    setLeaveGroupSilent(false);
    setLeaveGroupBusy(false);
    setLeaveGroupError(null);
    setDeleteThreadTarget(null);
    setDeleteThreadBusy(false);
    setDeleteForEveryoneTarget(null);
    setDeleteForEveryoneBusy(false);
    setUnreadFilterPreservedId(null);
    setDeleteThreadError(null);
    setKickTarget(null);
    setKickBusy(false);
    setKickError(null);
    setKickBlockRejoin(false);
    deputyBusyRef.current = null;
    setDeputyBusyUid(null);
    setCreateGroupOpen(false);
    setJoinGroupLinkOpen(false);
    setJoinGroupInitialLink("");
    for (const timerId of recentlyLeftTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    recentlyLeftTimersRef.current.clear();
    recentlyLeftGroupIdsRef.current.clear();
    setForwardMessages([]);
    setForwardCaptureAttachment(null);
    setSelectMode(false);
    setSelectedMsgIds(new Set());
    setPinnedIdx(0);
    setThreadRenderLimit(100);
    resetTranslations();
    ttsPlayer.stopAll();
    clearAllInAppNotifyToasts();
    if (threadsListTimerRef.current !== null) {
      window.clearTimeout(threadsListTimerRef.current);
      threadsListTimerRef.current = null;
    }
    threadsListQueuedRef.current = false;
    threadsListGenRef.current += 1;
    stickToBottomRef.current = false;
    pendingMarkReadRef.current = null;
    setUnreadDividerCount(0);
    setLiveUnreadMentionIds(new Set());
    recentlyMarkedReadRef.current.clear();
    latestMsgSeenForThreadRef.current = null;
    prevSelectedIdForReadRef.current = null;
    setFilterText("");
    setQuickSearchOpen(false);
    setThreadBatchSelectActive(false);
    setThreadBatchSelectSeed(null);
    pendingSidebarScrollIdRef.current = null;
    chatStore.reset();
    setThreads([]);
    setCustomFolders([]);
    setFolder("priority");
    setFolderUnreadOnly(false);
    setTypingByThread({});
    setInChatSearchOpen(false);
    setInChatSearchQuery("");
    setInChatSearchSender("");
    setInChatSearchFromDate("");
    setInChatSearchToDate("");
    setInChatSearchUrgentOnly(false);
    setInChatDeepResults(null);
    setAliasEditing(false);
    setAliasDraft("");
    setAliasModalTarget(null);
    setGroupRenameModalTarget(null);
    setDrawerMediaQuery("");
    setDrawerSenderFilter("");
    setDrawerFileSubFilter("all");
    setDrawerContextMenu(null);
    setActiveThreadStorageUsage(null);
    setThreadCleanupOpen(false);
    setMediaHubOpen(false);
    setMediaHubInitialThreadId(null);
    setLightboxState(null);
    setFloatingMediaVideo(null);
    resetDrawerCache();
    setDismissedPinBannerByThread({});
    setConfirmUnpinId(null);
    setPinnedFilterQuery("");
    if (draftsPersistTimerRef.current !== null) {
      window.clearTimeout(draftsPersistTimerRef.current);
      draftsPersistTimerRef.current = null;
    }
    loadedDraftsUidRef.current = null;
    draftsSnapshotRef.current = {};
    setDraftsByThread({});
    setHasHiddenPin(false);
    setHiddenPinSearchMatched(false);
    setHiddenListUnlocked(false);
    setHiddenPinModal(null);
    setMessages([]);
    setSelectedId(null);
    setReplyTo(null);
    setActiveThreadRootId(null);
    replacePendingAttachments([]);
    for (const entry of collectAllOutboxEntries(outboxByThreadRef.current)) {
      if (isRevocableBlobUrl(entry.attachment?.ownedPreviewUrl)) {
        URL.revokeObjectURL(entry.attachment.ownedPreviewUrl);
      }
    }
    textQueue.reset();
    clearReconciledOutboxTracking();
    commitOutbox({});
    setThreadDetails(null);
    setGroupMembersCache({});
    detailsFetchKeyRef.current = null;
    detailsInFlightRef.current = null;
    setThreadMenu(null);
    setThreadMenuFoldersExpanded(false);
    setThreadMenuTtlExpanded(false);
    setQuickMessages([]);
    setQuickMessagesLoading(false);
    setQuickMessagesModalOpen(false);
    setStickerStoreOpen(false);
    setStickerStoreInitialCateId(null);
    setBatchDownloadProgress(null);
    setSavingToCloud(false);
    setThreadTtlSavingId(null);
    setShowScrollDown(false);
    setUnreadBelow(0);
    setActiveDownloads([]);
    setCompletedDownload(null);
    setCallState(DEFAULT_CALL_STATE);
    setCallTelemetry(null);
    setCallActionBusy(false);
    setCallMuteBusy(false);
    setCallCameraBusy(false);
    setCallHangupBusy(false);
    setCallRecordingActive(false);
    setCallRecordingBusy(false);
    setCallCaptionState({
      active: false,
      call_id: null,
      mode: "both",
      language: "vi",
      translate_enabled: false,
      translate_target: "vi",
      error: null,
    });
    setCallCaptionBusy(false);
    setCallCaptionsPanelOpen(false);
    setCallCaptionLines([]);
    setCallCaptionPartials({});
    setCallCaptionPartnerName("");
    setCallCaptionError(null);
    callCaptionCallIdRef.current = null;
    endedCallIdsRef.current.clear();
    setActiveCallDevicesOpen(false);
    setCallNotice(null);
    stopLocalCameraEncoder(true);
    remoteVideoRendererRef.current?.reset();
    lastVideoCallIdRef.current = null;
    lastPliRequestAtRef.current = 0;
    setVideoOverlayMode("expanded");
    for (const timerId of pollRefreshTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    pollRefreshTimersRef.current.clear();
    setLocalCameraStatus("idle");
    setLocalCameraError(null);
    setHasRemoteVideoFrame(false);
    setRemoteVideoDims(null);
    setIsLocked(false);
    setLastOpenedWebAppId(null);
    aiAutoProbeDoneRef.current = false;
    aiCancelRequestedRef.current = false;
    aiSendSeqRef.current += 1;
    aiIsStreamingRef.current = false;
    aiMsgFetchSeqRef.current += 1;
    aiSessionsReqSeqRef.current += 1;
    resetBuzzDispatch();
    setBuzzToast(null);
    setBuzzToastHovered(false);
    setBuzzShaking(false);
    buzzStreaksRef.current.clear();
    if (buzzToastTimerRef.current !== null) {
      window.clearTimeout(buzzToastTimerRef.current);
      buzzToastTimerRef.current = null;
    }
    if (buzzShakeTimerRef.current !== null) {
      window.clearTimeout(buzzShakeTimerRef.current);
      buzzShakeTimerRef.current = null;
    }
    const prevMiniApp = activeMiniAppSessionRef.current;
    if (prevMiniApp) {
      void bridge.miniappCloseSession(prevMiniApp.session_id).catch(() => undefined);
    }
    setActiveMiniAppSession(null);
    setMiniAppSessionError(null);
    setMiniAppFullMode(false);
    setMiniAppSidePanelOpen(false);
    setForwardedToMiniApp(null);
    activeAttachmentUploadIdsRef.current.clear();
    setActiveAttachmentUploadIds(new Set());
    setShareFileLimits(DEFAULT_SHARE_FILE_LIMITS);
    setActiveUploads([]);
    cancelledUploadIdsRef.current.clear();
    setAiChatOpen(false);
    setAiMessages([]);
    setAiSessions([]);
    activeAiSessionIdRef.current = "default";
    setActiveAiSessionId("default");
    try {
      localStorage.removeItem("teza.aiActiveSessionId");
    } catch {
    }
    aiStreamStore.reset();
    setAiIsStreaming(false);
    setAiError(null);
    setPendingAiApprovals([]);
    aiEmergencyStoppingRef.current = false;
    setAiEmergencyStopping(false);
    setAiDraftBySession({});
    setAiUnreadCompletedCount(0);
    setAiBackgroundNotice(null);
    setQuickApprovalBusyId(null);
    setSchedules([]);
    setScheduledModalOpen(false);
    setScheduledInitialThreadId(null);
    setScheduleAlertNotice(null);
    setHasNewerHistory(false);
    pendingOpenThreadIdRef.current = null;
    leaveWebApps();
  }, [
    stopLocalCameraEncoder, replacePendingAttachments, commitOutbox, leaveWebApps,
    closeMemeStudio, resetBuzzDispatch, clearAllInAppNotifyToasts, resetTranslations,
    resetDrawerCache, clearReconciledOutboxTracking, textQueue,
  ]);

  return {
    resetSessionUi,
  };
}

export type ResetSessionModel = ReturnType<typeof useResetSession>;
