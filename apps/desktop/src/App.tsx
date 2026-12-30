import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo } from "react";
import { setTypingEnabled } from "./utils/typingPrefs.ts";
import {
  AlertCircle, ArrowLeft, AtSign, Blocks, Check, ChevronDown, ChevronUp, Clock, Cloud, Copy,
  Download, ExternalLink, EyeOff, Forward, Info, Languages, Loader2, Lock, MessageSquare, Pencil,
  Phone, Pin, PinOff, RefreshCw, RotateCcw, Search, Settings, Shield, Sparkles, Timer, Trash2,
  UploadCloud, UserCheck, Video, X, Zap,
} from "lucide-react";
import { bridge, isTauri } from "./bridge";
import {
  canEditDraftImage, createMemeAttachment, matchesDraftReply, matchesMemeDestination,
  type DraftAttachment,
} from "./utils/memeDraft";
import { BUZZ_COOLDOWN_MS, sendConfirmedBuzz } from "./utils/buzz";
import {
  buildTezaLocalAttachmentUrl, invalidateCachedMediaUrl, normalizeMediaRequestUrl,
} from "./utils/mediaCache";
import { formatTtlLabel } from "./utils/ttl";
import { playMessageSound } from "./utils/notify";
import { ttsPlayer } from "./utils/ttsPlayer";
import { TtsSpeakingPill } from "./components/TtsSpeakingPill";
import { isExplicitPointerClick, isPrimaryMouseDown } from "./components/notifyPopupInteraction";
import { matchBlockedStickerRule } from "./utils/blockedStickers";
import { formatTranslateProviderLabel } from "./utils/translateBatch";
import { formatNotificationContent, isThreadCurrentlyMuted } from "./utils/notifyPrefs";
import {
  bumpThreadList, compareThreads, formatDayLabel, formatThreadTime, withPinActivityPreview,
  upsertMsg,
} from "./utils/threadState";
import { isImeComposingEvent, matchesSearchQuery } from "./utils/searchNormalize";
import { formatDisplayNameWithOriginal, formatOnlinePresence } from "./utils/contactsHelpers";
import { extractCleanSelectionText } from "./utils/clipboard";
import { fileToBase64Payload, normalizeGroupMemberUid } from "./utils/groupAdmin";
import type {
  CreateGroupCandidate, CreateGroupLabels, CreateGroupSubmitResult,
} from "./components/CreateGroupModal";
import type { GroupAdminLabels, GroupAdminSettings } from "./components/GroupAdminPanel";
import {
  AiSummaryBanner, AiSummaryHeaderButton, AiUnreadSummaryButton,
} from "./components/AiSummarySlot";
import { AppContextMenus } from "./components/AppContextMenus";
import { AppRail } from "./components/AppRail";
import { AppToastBanners } from "./components/AppToastBanners";
import { ChatInfoDrawer } from "./components/ChatInfoDrawer";
import { Composer } from "./components/Composer";
import { EditAliasModal } from "./components/EditAliasModal";
import { EditGroupNameModal } from "./components/EditGroupNameModal";
import { ThreadSidebar } from "./components/ThreadSidebar";
import type { LightboxItem } from "./components/MediaLightbox";
import { MessageBubble } from "./components/MessageBubble";
import { PhotoAlbumBubble } from "./components/PhotoAlbumBubble";
import { PasscodeLockScreen, type PasscodeActiveCallBanner } from "./components/PasscodeLockScreen";
import { QrLoginModal } from "./components/QrLoginModal";
import { ThreadAvatar } from "./components/ThreadAvatar";
import { UpdateBanner } from "./components/UpdateBanner";
import { FloatingDatePill } from "./components/FloatingDatePill";
import { HiddenChatPinModal } from "./components/HiddenChatPinModal";
import {
  VirtualizedTimelineRows, type TimelineEntryMeta,
} from "./components/VirtualizedTimelineRows";
import { collectRecallableMessages } from "./utils/dragMessageSelect";
import { resolveStickyBottomOnScroll } from "./utils/virtualTimeline";
import { DEFAULT_PASSCODE_CONFIG, verifyPasscode } from "./utils/passcode";
import {
  ATTACHMENT_AUTO_RETRY_MAX, MAX_STAGED_ATTACHMENTS, collectAllOutboxEntries,
  collectRevocableAttachmentUrls, findOutboxEntry, generateStableClientId,
  isRetryableAttachmentError, isRetryableAttachmentSendError, isRevocableBlobUrl, markOutboxFailed,
  mergeOutboxIntoMessages, removeOutboxEntry, runAttachmentSendWithAutoRetry,
  shouldRegenerateAttachmentClientIdOnRetry, updateOutboxRetryState, upsertOutboxEntry,
} from "./utils/outboxState";
import { decodeBase64DataUrl, normalizePhotoBytesForUpload } from "./utils/imageNormalize";
import { removeUploadProgress } from "./utils/uploadLimits";
import { buildScreenshotFileName } from "./utils/screenshotEditor";
import {
  extractVideoMetaFromFile, extractVideoMetaFromUrl, isVideoFileName, type ExtractedVideoMeta,
} from "./utils/videoMeta";
import type { VoiceRecordingResult } from "./components/VoiceRecorderBar";
import { formatCornerBadgeCount } from "./utils/chatNavigation";
import { collectDownloadableBatchItems } from "./utils/batchSelect";
import type {
  FolderFilter, MediaHubItemDto, MessageDto, PendingAttachment, PhotoAlbumBundle, GifItem, ThreadDto,
  ThreadMemberDto,
} from "./types";
import { TezaPresenceProvider } from "./contexts/TezaPresenceContext";
import { DirectHistoryRestoreBanner } from "./components/DirectHistoryRestoreBanner";
import { getBirthdayScheduleTimestamp } from "./utils/birthdays";
import { markWhatsNewSeen } from "./utils/releaseNotes";
import {
  mergeComposerInsertText, shouldCloseMiniAppSessionOnThreadChange,
} from "./utils/miniAppBridge";
import { formatTezaAppPreview } from "./utils/tezaAppMessage";
import { isUploadCancelledError, isRestrictedExtensionError } from "./app/composer/uploadErrors";
import {
  ActiveCallBar, AddGroupMembersModal, AiChatPanel, CreateGroupModal, CreatePollModal,
  JoinGroupByLinkModal, CreateReminderModal, SendContactCardModal, SendBankAccountModal,
  LanShareModal, QuickVietQrModal, DownloadOverlay, FindUserModal, FolderEditorModal, ForwardModal,
  FriendRequestsModal, ContactsView, IncomingCallModal, MediaLightbox, MediaHubModal, PhoneSyncModal,
  MediaVideoPip, NavDrawer, QuickMessagesModal, QuickSearchModal, ReplyThreadPanel,
  ScheduledMessagesModal, ScreenshotEditorModal, SettingsModal, StickerStoreModal,
  LocalHistoryBackupModal, TranslateSettingsModal, AiTranslateSetupModal, MemeStudioModal,
  AiComposeModal, UpdateModal, WhatsNewModal, FeatureGuideModal, GuidedTourOverlay, UserProfileModal,
  VideoCallOverlay, CallCaptionsOverlay, MiniAppSidePanel, MiniAppPermissionModal,
  MiniAppPostSummaryModal, MiniAppQuickBuilderModal, WebAppHub, WebAppWorkspace,
} from "./app/shell/lazyWindows";
import type { MemeStudioSession } from "./app/media/memeSession";
import { renderFolderIcon } from "./app/sidebar/folders";
import { TRANSLATE_LANG_OPTIONS } from "./app/translation/languages";
import { useEnvironment } from "./app/shell/useEnvironment";
import { useAccount } from "./app/session/useAccount";
import { useFeedback } from "./app/shell/useFeedback";
import { useFoldersState } from "./app/sidebar/useFoldersState";
import { useLockState } from "./app/security/useLockState";
import { useInbox } from "./app/conversation/useInbox";
import { useSidebarState } from "./app/sidebar/useSidebarState";
import { useReplies } from "./app/conversation/useReplies";
import { useTransfers } from "./app/media/useTransfers";
import { useOutbox } from "./app/composer/useOutbox";
import { useViewer } from "./app/media/useViewer";
import { useDetails } from "./app/drawer/useDetails";
import { useBackupState } from "./app/sync/useBackupState";
import { usePeople } from "./app/contacts/usePeople";
import { useMembership } from "./app/groups/useMembership";
import { useShareDialogs } from "./app/composer/useShareDialogs";
import { useScheduleState } from "./app/schedule/useScheduleState";
import { useEditors } from "./app/media/useEditors";
import { useCaptureState } from "./app/capture/useCaptureState";
import { useActionsState } from "./app/messages/useActionsState";
import { usePins } from "./app/conversation/usePins";
import { useLayoutState } from "./app/shell/useLayoutState";
import { useViewport } from "./app/conversation/useViewport";
import { usePreferences } from "./app/settings/usePreferences";
import { useTourState } from "./app/guide/useTourState";
import { useAssistant } from "./app/ai/useAssistant";
import { useToasts } from "./app/notifications/useToasts";
import { useShortcuts } from "./app/composer/useShortcuts";
import { useWebWindows } from "./app/webapps/useWebWindows";
import { useMiniSessions } from "./app/miniapps/useMiniSessions";
import { useMessageQuery } from "./app/search/useMessageQuery";
import { useDrafts } from "./app/composer/useDrafts";
import { useBuzz } from "./app/notifications/useBuzz";
import { usePeerState } from "./app/presence/usePeerState";
import { useVersionState } from "./app/updates/useVersionState";
import { useRelayState } from "./app/session/useRelayState";
import { useCallState } from "./app/calls/useCallState";
import { useLanguageTools } from "./app/translation/useLanguageTools";
import { useDevices } from "./app/calls/useDevices";
import { useIncoming } from "./app/calls/useIncoming";
import { useOverlayState } from "./app/shell/useOverlayState";
import { useWindowEffects } from "./app/shell/useWindowEffects";
import { useStaging } from "./app/composer/useStaging";
import { useResponsiveLayout } from "./app/shell/useResponsiveLayout";
import { usePinnedMessages } from "./app/conversation/usePinnedMessages";
import { useWindowSync } from "./app/shell/useWindowSync";
import { usePreferenceSync } from "./app/settings/usePreferenceSync";
import { useDraftStorage } from "./app/composer/useDraftStorage";
import { useFolderSelection } from "./app/sidebar/useFolderSelection";
import { useTyping } from "./app/conversation/useTyping";
import { useEditDraft } from "./app/composer/useEditDraft";
import { useRelayPreferences } from "./app/session/useRelayPreferences";
import { useAppUpdates } from "./app/updates/useAppUpdates";
import { useBuzzCooldown } from "./app/notifications/useBuzzCooldown";
import { useTezaPeers } from "./app/presence/useTezaPeers";
import { useKeyboardShortcuts } from "./app/shell/useKeyboardShortcuts";
import { usePointerControls } from "./app/shell/usePointerControls";
import { useSelectionShortcuts } from "./app/messages/useSelectionShortcuts";
import { useAlerts } from "./app/notifications/useAlerts";
import { useToastStack } from "./app/notifications/useToastStack";
import { useVideoPipeline } from "./app/calls/useVideoPipeline";
import { useCallActions } from "./app/calls/useCallActions";
import { useScrollControls } from "./app/conversation/useScrollControls";
import { useDisposeResources } from "./app/shell/useDisposeResources";
import { useSignIn } from "./app/session/useSignIn";
import { useResetSession } from "./app/session/useResetSession";
import { useScheduledItems } from "./app/schedule/useScheduledItems";
import { useAssistantNavigation } from "./app/ai/useAssistantNavigation";
import { useSendPrompt } from "./app/ai/useSendPrompt";
import { useSessionActions } from "./app/ai/useSessionActions";
import { useAssistantTasks } from "./app/ai/useAssistantTasks";
import { useAssistantLifecycle } from "./app/ai/useAssistantLifecycle";
import { useGroupDirectory } from "./app/miniapps/useGroupDirectory";
import { useAssistantEvents } from "./app/ai/useAssistantEvents";
import { useCallLifecycle } from "./app/calls/useCallLifecycle";
import { useSpeech } from "./app/conversation/useSpeech";
import { useThreadSync } from "./app/sidebar/useThreadSync";
import { useDirectorySync } from "./app/presence/useDirectorySync";
import { useGroupExit } from "./app/groups/useGroupExit";
import { useModeration } from "./app/groups/useModeration";
import { useBootstrap } from "./app/session/useBootstrap";
import { useReadReceipts } from "./app/conversation/useReadReceipts";
import { useOpenThread } from "./app/conversation/useOpenThread";
import { useReloadHistory } from "./app/conversation/useReloadHistory";
import { useRestoreCloud } from "./app/sync/useRestoreCloud";
import { useDesktopPopup } from "./app/notifications/useDesktopPopup";
import { useSessionEvents } from "./app/events/useSessionEvents";
import { useNewMessageEvents } from "./app/events/useNewMessageEvents";
import { useMessageChangesEvents } from "./app/events/useMessageChangesEvents";
import { useThreadChangesEvents } from "./app/events/useThreadChangesEvents";
import { useReceiptsEvents } from "./app/events/useReceiptsEvents";
import { useConnectivityEvents } from "./app/events/useConnectivityEvents";
import { useMediaEvents } from "./app/events/useMediaEvents";
import { useAccountEffects } from "./app/session/useAccountEffects";
import { useQuickMessages } from "./app/settings/useQuickMessages";
import { useExpiry } from "./app/conversation/useExpiry";
import { useOwnProfile } from "./app/contacts/useOwnProfile";
import { useQuickInsert } from "./app/composer/useQuickInsert";
import { useConnectionEffects } from "./app/session/useConnectionEffects";
import { useActivitySync } from "./app/presence/useActivitySync";
import { useSocialEvents } from "./app/contacts/useSocialEvents";
import { useHistoryEvents } from "./app/events/useHistoryEvents";
import { useDialogEffects } from "./app/groups/useDialogEffects";
import { useDrawerLifecycle } from "./app/drawer/useDrawerLifecycle";
import { useMessageNavigation } from "./app/conversation/useMessageNavigation";
import { useWindowEvents } from "./app/conversation/useWindowEvents";
import { useOpenHistory } from "./app/conversation/useOpenHistory";
import { useOpenResult } from "./app/search/useOpenResult";
import { useThreadFilters } from "./app/sidebar/useThreadFilters";
import { useSidebarSearch } from "./app/sidebar/useSidebarSearch";
import { usePopout } from "./app/conversation/usePopout";
import { useConversationStatus } from "./app/conversation/useConversationStatus";
import { useSearchConversation } from "./app/search/useSearchConversation";
import { useVisibleHistory } from "./app/conversation/useVisibleHistory";
import { useDateNavigation } from "./app/conversation/useDateNavigation";
import { useFolderActions } from "./app/sidebar/useFolderActions";
import { usePasscodeActions } from "./app/security/usePasscodeActions";
import { useWebAppSelection } from "./app/webapps/useWebAppSelection";
import { useRailActions } from "./app/sidebar/useRailActions";
import { useStageVisibility } from "./app/shell/useStageVisibility";
import { useSuspension } from "./app/webapps/useSuspension";
import { useGuidedTour } from "./app/guide/useGuidedTour";
import { useGuideActions } from "./app/guide/useGuideActions";
import { useOverlayVisibility } from "./app/shell/useOverlayVisibility";
import { useWebAppActions } from "./app/webapps/useWebAppActions";
import { useMiniDirectory } from "./app/miniapps/useMiniDirectory";
import { useLaunchMiniApp } from "./app/miniapps/useLaunchMiniApp";
import { useMiniPanel } from "./app/miniapps/useMiniPanel";
import { useShareToMiniApp } from "./app/miniapps/useShareToMiniApp";
import { useMiniAppNavigation } from "./app/miniapps/useMiniAppNavigation";
import { useGroupApps } from "./app/miniapps/useGroupApps";
import { useAiBuilder } from "./app/miniapps/useAiBuilder";
import { useMiniAppTargets } from "./app/miniapps/useMiniAppTargets";
import { usePostSummary } from "./app/miniapps/usePostSummary";
import { useArchiveActions } from "./app/sidebar/useArchiveActions";
import { useHiddenChats } from "./app/security/useHiddenChats";
import { useThreadActions } from "./app/sidebar/useThreadActions";
import { useContactActions } from "./app/contacts/useContactActions";
import { useSendText } from "./app/composer/useSendText";
import { useSendLink } from "./app/composer/useSendLink";
import { useRetrySend } from "./app/composer/useRetrySend";
import { useFileActions } from "./app/media/useFileActions";
import { useLightbox } from "./app/media/useLightbox";
import { useVideoPip } from "./app/media/useVideoPip";
import { useReactions } from "./app/messages/useReactions";
import { useMessageActions } from "./app/messages/useMessageActions";
import { useDirectChat } from "./app/contacts/useDirectChat";
import { useStickers } from "./app/composer/useStickers";
import { useSelection } from "./app/messages/useSelection";
import { useBulkActions } from "./app/messages/useBulkActions";
import { usePollActions } from "./app/messages/usePollActions";
import { useStorageCleanup } from "./app/drawer/useStorageCleanup";
import { useMediaFilters } from "./app/drawer/useMediaFilters";
import { useContactAliases } from "./app/contacts/useContactAliases";
import { usePermissions } from "./app/groups/usePermissions";
import { useSharing } from "./app/composer/useSharing";
import { useMentions } from "./app/conversation/useMentions";
import { useTimelineLayout } from "./app/conversation/useTimelineLayout";
import { useTimelineSelection } from "./app/conversation/useTimelineSelection";
import { useMemeActions } from "./app/media/useMemeActions";

export interface AppProps {
  popoutThreadId?: string | null;
  popoutTitleHint?: string;
}

export default function App({
  popoutThreadId = null,
  popoutTitleHint = "",
}: AppProps = {}) {
  const environment = useEnvironment({ popoutThreadId });
  const {
    isPopoutMode, popoutAlwaysOnTop, lang, t, translateCode, cycleTheme, setFollowSystem, setTheme,
    systemTheme, theme, themeRef, tRef,
  } = environment;
  const account = useAccount({ environment });
  const {
    authChecking, authed, setAuthed, qrSvg, qrStatus, qrError, qrTimeoutSec, qrIssuedAtMs,
    qrRefreshing, connStatus, syncing, myProfile, myProfileRef, authedRef,
  } = account;
  const feedback = useFeedback();
  const { toastError, socialNotice, showError } = feedback;
  const foldersState = useFoldersState();
  const {
    folder, setFolder, folderUnreadOnly, setFolderUnreadOnly, setUnreadFilterPreservedId,
    deleteForEveryoneTarget, setDeleteForEveryoneTarget, customFolders, setCustomFolders,
    folderModalOpen, setFolderModalOpen, editingFolder, setEditingFolder, folderMenu, setFolderMenu,
    categoryDropdownOpen, setCategoryDropdownOpen, lastBuiltInFolderRef, folderMenuConfirmDelete,
    setFolderMenuConfirmDelete, hiddenBuiltInFolders, railDisplayMode, setRailDisplayMode,
    folderMenuRef,
  } = foldersState;
  const lockState = useLockState({ environment, account });
  const {
    hasHiddenPin, hiddenPinSearchMatched, setHiddenListUnlocked, hiddenPinModal, setHiddenPinModal,
    passcodeCfg, isLocked, setIsLocked, focusPasscodeSettings, setFocusPasscodeSettings,
    passcodeUnlockedSessionRef, effectiveLockedRef, lastActivityAtRef, effectiveLocked,
  } = lockState;
  const inbox = useInbox({ environment, popoutThreadId, popoutTitleHint });
  const {
    threads, setThreads, selectedId, messages, setMessages, hasMoreHistory, hasNewerHistory,
    activeThread, selectedIdRef, messagesRef, threadsRef, serverClockOffsetMsRef, hasNewerHistoryRef,
  } = inbox;
  const sidebarState = useSidebarState();
  const {
    filterText, setFilterText, quickSearchOpen, setQuickSearchOpen, setThreadMenu, threadMenu,
    threadMenuTop, setThreadBatchSelectActive, setThreadBatchSelectSeed, threadBatchSelectSeed,
    muteTickNow, setThreadMenuFoldersExpanded, threadMenuFoldersExpanded, setThreadMenuTtlExpanded,
    threadMenuTtlExpanded, threadTtlSavingId, setSidebarWidth, sidebarWidth, sidebarListRef,
    sidebarSearchInputRef, threadMenuRef, sidebarDragCleanupRef,
  } = sidebarState;
  const replies = useReplies();
  const {
    replyTo, setReplyTo, replyFocusSeq, setReplyFocusSeq, activeThreadRootId, setActiveThreadRootId,
    setLocalThreadLinks, persistLocalThreadLinkRef, replyGraphRef, activeThreadRootIdRef,
  } = replies;
  const transfers = useTransfers();
  const {
    activeDownloads, completedDownload, setCompletedDownload, shareFileLimits, activeUploads,
    setActiveUploads, cancelledUploadIdsRef, uploadSeqRef, activeAttachmentUploadIds,
    setActiveAttachmentUploadIds, batchDownloadProgress, savingToCloud, attachmentUploadQueueRef,
    activeAttachmentUploadIdsRef, handleSendAttachmentRef, handleSendGifRef,
  } = transfers;
  const outbox = useOutbox({ account, inbox, replies });
  const {
    outboxByThread, pendingAttachmentsRef, composerTarget, composerTargetRef, composerAttachments,
    outboxByThreadRef, reconciledOutboxIdsRef, outboxSeqRef,
  } = outbox;
  const viewer = useViewer();
  const {
    lightboxState, setLightboxState, floatingMediaVideo, setFloatingMediaVideo, mediaHubOpen,
    setMediaHubOpen, mediaHubInitialThreadId, setMediaHubInitialThreadId, standaloneMediaViewer,
    handleStandaloneMediaViewerChange,
  } = viewer;
  const details = useDetails({ account, inbox });
  const {
    drawerOpen, setDrawerOpen, setDrawerStack, activeDrawerFrame, setThreadDetails, threadDetails,
    groupMembersCache, setGroupMembersCache, detailsLoading, detailsTab, setDetailsTab, drawerLimits,
    setDrawerLimits, drawerMemberQuery, setDrawerMemberQuery, drawerMediaQuery, setDrawerMediaQuery,
    drawerSenderFilter, setDrawerSenderFilter, drawerFileSubFilter, setDrawerFileSubFilter,
    drawerContextMenu, setDrawerContextMenu, activeThreadStorageUsage, setThreadCleanupOpen,
    threadCleanupOpen, setThreadCleanupDeleteMsgs, threadCleanupDeleteMsgs,
    setThreadCleanupIncludePinned, threadCleanupIncludePinned, setThreadCleanupKinds,
    threadCleanupKinds, threadCleanupBusy, activeMediaStoreFilesEntry, activeMediaStoreLinksEntry,
    activeMediaStoreMediaEntry, currentMediaStoreEntry, handleLoadMoreMediaStore, refreshDrawerMedia,
    visitDrawerUrls, setDetailsRefreshTick, drawerMuteOpen, setDrawerMuteOpen, drawerTtlSectionRef,
    drawerWidth, setDrawerWidth, drawerMembersOpen, setDrawerMembersOpen, drawerSettingsOpen,
    setDrawerSettingsOpen, drawerIdCopied, setDrawerIdCopied, drawerDragCleanupRef,
    drawerIdCopiedTimerRef,
  } = details;
  const backupState = useBackupState({ account, lockState });
  const {
    phoneSyncModalOpen, setPhoneSyncModalOpen, phoneSyncPostLoginBanner, setPhoneSyncPostLoginBanner,
    setDismissedRestoreBannerIds, gdriveRestoreBusy, localBackupModalState, setLocalBackupModalState,
    phoneRelinkProgress, phoneSyncPillDismissedKey, phoneSyncSawActive, phoneSyncStatus,
    setPhoneSyncPillDismissedKey, setPhoneSyncStatus,
  } = backupState;
  const people = usePeople();
  const {
    aliasEditing, setAliasEditing, aliasDraft, setAliasDraft, aliasSaving, aliasModalTarget,
    setAliasModalTarget, groupRenameModalSaving, setGroupRenameModalSaving, groupRenameModalTarget,
    setGroupRenameModalTarget, profileUid, setProfileUid, profileInitial, setProfileInitial,
    findUserOpen, setFindUserOpen, findUserInitialPhone, setFindUserInitialPhone, friendRequestsOpen,
    setFriendRequestsOpen, pendingFriendRequestsCount, setPendingFriendRequestsCount,
    pendingGroupInvitesCount, setPendingGroupInvitesCount, contactsOpen, setContactsOpen,
    presenceTickNow, setShowBirthdayReminders, showBirthdayReminders, pendingFriendRequestsCountRef,
    contactsOpenRef,
  } = people;
  const membership = useMembership();
  const {
    leaveGroupTarget, setLeaveGroupTarget, leaveGroupSilent, setLeaveGroupSilent, leaveGroupBusy,
    leaveGroupError, setLeaveGroupError, deleteThreadTarget, setDeleteThreadTarget, deleteThreadBusy,
    deleteThreadError, setDeleteThreadError, kickTarget, setKickTarget, kickBusy, kickError,
    setKickError, kickBlockRejoin, setKickBlockRejoin, deputyBusyUid, setDeputyBusyUid,
    deputyBusyRef, createGroupOpen, setCreateGroupOpen, joinGroupLinkOpen, setJoinGroupLinkOpen,
    joinGroupInitialLink, setJoinGroupInitialLink, boardRefreshTick, setBoardRefreshTick,
    addMembersOpen, setAddMembersOpen, groupSendLockedRef,
  } = membership;
  const shareDialogs = useShareDialogs();
  const {
    createReminderOpen, setCreateReminderOpen, sendContactCardOpen, setSendContactCardOpen,
    sendBankAccountOpen, setSendBankAccountOpen, lanShareModalOpen, setLanShareModalOpen,
    lanShareInitialMode, setLanShareInitialMode, lanShareInitialPaths, setLanShareInitialPaths,
    lanShareActiveCount, quickVietQrTransfer, setQuickVietQrTransfer, createPollOpen,
    setCreatePollOpen, forwardMessages, setForwardMessages, forwardCaptureAttachment,
    setForwardCaptureAttachment,
  } = shareDialogs;
  const scheduleState = useScheduleState();
  const {
    scheduledInitialSendAtTs, setScheduledInitialSendAtTs, scheduledInitialPromptContext,
    setScheduledInitialPromptContext, schedules, schedulesLoading, scheduledModalOpen,
    setScheduledModalOpen, scheduledInitialThreadId, setScheduledInitialThreadId,
    scheduleAlertNotice,
  } = scheduleState;
  const editors = useEditors({ account });
  const {
    setMemeStudio, memeStudioRef, closeMemeStudio, aiComposeModalState, setAiComposeModalState,
  } = editors;
  const captureState = useCaptureState();
  const {
    capturingScreen, setCapturingScreen, captureHotkeys, setCaptureHotkeys, hideWindowOnCapture,
    setHideWindowOnCapture, screenshotEditor, setScreenshotEditor, capturingScreenRef,
    screenshotEditorRef, handleCaptureScreenRef,
  } = captureState;
  const actionsState = useActionsState();
  const {
    deleteForEveryoneBusy, selectMode, setSelectMode, selectedMsgIds, setSelectedMsgIds,
    bulkRecalling,
  } = actionsState;
  const pins = usePins();
  const {
    pinnedMessages, setPinnedIdx, pinnedListOpen, setPinnedListOpen, setDismissedPinBannerByThread,
    confirmUnpinId, setConfirmUnpinId, pinnedFilterQuery, setPinnedFilterQuery, pinnedBarRef,
  } = pins;
  const layoutState = useLayoutState({ environment, inbox });
  const {
    windowWidth, mobilePane, setMobilePane, dragHover, navDrawerOpen, setNavDrawerOpen, appShellRef,
    chatPaneVisibleRef, hasBlockingOverlayRef, setMainRtfModalOpen, setThreadRtfModalOpen,
  } = layoutState;
  const viewport = useViewport();
  const {
    setThreadRenderLimit, threadRenderLimit, loadingMessages, setShowScrollDown, showScrollDown,
    setUnreadBelow, unreadBelow, datePickerOpen, datePickerValue, setDatePickerValue, dateJumpBusy,
    setLiveUnreadMentionIds, setUnreadDividerCount, unreadDividerCount, setUnreadWatermarkTs,
    virtualTimelineRef, floatingDatePillRef, scrollRafRef, showScrollDownRef, bottomRef,
    scrollContainerRef, messagesContentRef, stickToBottomRef, initialScrollReadyRef,
    lastProgrammaticScrollAtRef, restoringChatStageScrollRef, chatStageVisibleRef,
    savedThreadScrollRef, visibleMessagesRef, lastUserScrollIntentAtRef, threadSwitchAtRef,
    lastObservedScrollTopRef, lastObservedScrollHeightRef,
  } = viewport;
  const preferences = usePreferences();
  const {
    fontSize, setFontSize, density, setDensity, setSettingsOpen, settingsOpen, setSettingsInitialTab,
    settingsInitialTab, blockedStickersCfg, recalledDisplayMode, sendOnEnter, setSendOnEnter,
    setStickerSuggestEnabled, stickerSuggestEnabled, closeToTray, setCloseToTray, ttsConfigRef,
  } = preferences;
  const tourState = useTourState();
  const { featureGuideOpen, setFeatureGuideOpen, activeTour, completedTourScenes } = tourState;
  const assistant = useAssistant();
  const {
    aiConfig, setAiConfig, aiChatOpen, setAiChatOpen, showTezaAiCard, aiMessages, aiSessions,
    activeAiSessionId, aiIsStreaming, aiError, setAiError, pendingAiApprovals, aiEmergencyStopping,
    aiDraftBySession, setAiDraftBySession, aiUnreadCompletedCount, aiBackgroundNotice,
    setAiBackgroundNotice, quickApprovalBusyId, setQuickApprovalBusyId, quickApprovalNow,
    aiChatOpenRef, aiConfigRef,
  } = assistant;
  const toasts = useToasts();
  const {
    notifyPrefs, setNotifyPrefs, inAppNotifyToasts, inAppToastHovered, testNotifySampleSeqRef,
  } = toasts;
  const shortcuts = useShortcuts();
  const {
    quickMessages, setQuickMessages, quickMessagesLoading, quickMessagesModalOpen,
    setQuickMessagesModalOpen, setStickerStoreOpen, stickerStoreOpen, setStickerStoreInitialCateId,
    stickerStoreInitialCateId,
  } = shortcuts;
  const webWindows = useWebWindows();
  const {
    webAppsCfg, setActiveWebAppId, lastOpenedWebAppId, setWebAppHubOpen, webAppHubOpen,
    webAppInlineTopActiveRef, hasActiveWebAppRef, webAppHubOpenRef,
  } = webWindows;
  const miniSessions = useMiniSessions({ people, webWindows });
  const {
    miniApps, miniAppsLoading, miniAppSidePanelOpen, setMiniAppSidePanelOpen, miniAppFullMode,
    setMiniAppFullMode, activeMiniAppSession, setActiveMiniAppSession, miniAppSessionLoading,
    miniAppSessionError, activeMiniAppPermissions, groupMiniAppOverview, groupMiniAppsLoading,
    forwardedToMiniApp, groupDbUpdateForMiniApp, miniAppQuickBuilderCtx, setMiniAppQuickBuilderCtx,
    activeMiniAppSessionRef, miniAppPermModal, setMiniAppPermModal, miniAppPermModalBusy,
    miniAppPostSummaryReq, setMiniAppPostSummaryReq, miniAppPostSummarySending,
    pendingAiMiniAppBuild, setPendingAiMiniAppBuild, enablingMiniAppBuilder,
  } = miniSessions;
  const messageQuery = useMessageQuery();
  const {
    inChatSearchOpen, setInChatSearchOpen, inChatSearchQuery, setInChatSearchQuery,
    inChatSearchSender, setInChatSearchSender, inChatSearchFromDate, setInChatSearchFromDate,
    inChatSearchToDate, setInChatSearchToDate, inChatSearchUrgentOnly, setInChatSearchUrgentOnly,
    inChatComposing, setInChatComposing, inChatSearchInputRef,
  } = messageQuery;
  const drafts = useDrafts();
  const { draftsByThread, draftsSnapshotRef } = drafts;
  const buzz = useBuzz();
  const {
    buzzShaking, buzzToast, buzzToastHovered, setBuzzToastHovered, setBuzzCooldownUntil,
    buzzSendingThreadRef, buzzTargetRef, setBuzzNow,
  } = buzz;
  const peerState = usePeerState();
  const { shareTezaPresence } = peerState;
  const versionState = useVersionState();
  const {
    appVersion, setUpdateModalOpen, updateModalOpen, setWhatsNewEntry, whatsNewEntry,
    availableUpdate, checkingUpdate, updateError, lastUpdateCheckAt, updateInstalling,
    updateInstallProgress, updateInstallError, updateInstallingRef, updateCheckFailuresRef,
  } = versionState;
  const relayState = useRelayState();
  const { relayCfg, focusRelaySettings, setFocusRelaySettings } = relayState;
  const callStateModel = useCallState();
  const {
    callState, callTelemetry, callActionBusy, callMuteBusy, callCameraBusy, callHangupBusy,
    callRecordingActive, callRecordingBusy, callCaptionState, callCaptionBusy, callCaptionsPanelOpen,
    setCallCaptionsPanelOpen, callCaptionLines, setCallCaptionLines, callCaptionPartials,
    setCallCaptionPartials, callCaptionPartnerName, callCaptionError, setVideoSystemPipActive,
    setActiveCallDevicesOpen, callNotice, setVideoOverlayMode, videoOverlayMode, localVideoStream,
    localCameraStatus, localCameraError, hasRemoteVideoFrame, remoteVideoDims,
  } = callStateModel;
  const languageTools = useLanguageTools({ account, feedback, inbox, assistant, relayState });
  const {
    activeThreadLang, aiTranslateSetupOpen, applyTranslationConfig, clearTranslationCache,
    draftTranslateResumeSeq, handleAiTranslateSetupReady, handleOpenDraftAiTranslateSetup,
    handleToggleThreadTranslate, handleTranslateSingle, pendingTranslateActionRef,
    setAiTranslateSetupOpen, setThreadAutoTranslate, setTranslateModalOpen, setTranslationsByMsg,
    threadTranslating, translateBatchMessages, translateCfg, translateModalOpen, translationsByMsg,
  } = languageTools;
  const devices = useDevices({ feedback });
  const {
    callDevices, callDevicesLoading, cameraDevices, handleSelectCallDevices,
    handleSelectCameraDevice, refreshCallDevices, refreshCameraDevices, selectedCameraId,
  } = devices;
  const incoming = useIncoming({ environment, account, lockState, callState: callStateModel });
  const {
    hasActiveVideoCall, showVideoOverlay, incomingCallModalOpen, incomingCallBarVisible,
    handleMinimizeIncomingCall, handleHideIncomingCallBar, handleExpandIncomingCall,
    handleMuteIncomingRingtone,
  } = incoming;
  const overlayState = useOverlayState({
    foldersState, lockState, sidebarState, replies, transfers, viewer, details, backupState, people,
    membership, shareDialogs, scheduleState, editors, captureState, actionsState, pins, layoutState,
    preferences, tourState, assistant, shortcuts, miniSessions, messageQuery, versionState,
    callState: callStateModel, languageTools, incoming,
});
  const { hasBlockingOverlay } = overlayState;
  useWindowEffects({ foldersState, inbox, sidebarState, details, assistant });
  const staging = useStaging({ inbox, outbox });
  const {
    nextOptimisticTs, commitOutbox, clearReconciledOutboxTracking, replacePendingAttachments,
    removePendingAttachment, removeComposerAttachment, clearComposerAttachments,
  } = staging;
  const responsiveLayout = useResponsiveLayout({ environment, inbox, details, people, layoutState, webWindows, miniSessions });
  const { leaveWebApps, layout, chatPaneVisible } = responsiveLayout;
  const pinnedMessagesModel = usePinnedMessages({ inbox, pins });
  useWindowSync({ environment, lockState, actionsState, layoutState, preferences });
  const preferenceSync = usePreferenceSync({
    environment, account, lockState, inbox, sidebarState, preferences, toasts, popoutThreadId,
    popoutTitleHint,
});
  const { handleRecalledDisplayModeChange } = preferenceSync;
  const draftStorage = useDraftStorage({ environment, account, drafts, popoutThreadId });
  const folderSelection = useFolderSelection({ foldersState, sidebarState });
  const { prevFolderKeyRef } = folderSelection;
  const typing = useTyping({ inbox, draftStorage });
  const { sendTyping, showTyping } = typing;
  const editDraft = useEditDraft({ drafts, draftStorage });
  const { setDraftForThread } = editDraft;
  const relayPreferences = useRelayPreferences({ relayState });
  const { applyRelaySummary } = relayPreferences;
  const appUpdates = useAppUpdates({ environment, versionState });
  const {
    checkForUpdates, handleStartAppUpdateInstall, availableUpdateVersion, availableUpdateTag,
    showUpdateBanner, handleDismissUpdateBanner,
  } = appUpdates;
  const buzzCooldown = useBuzzCooldown({ inbox, buzz });
  const { activeBuzzUntilRef, buzzCooldownSec } = buzzCooldown;
  const tezaPeers = useTezaPeers({ account, inbox, peerState });
  const { getTezaPeerStatus, handleToggleShareTezaPresence } = tezaPeers;
  const keyboardShortcuts = useKeyboardShortcuts({
    environment, account, foldersState, lockState, inbox, sidebarState, replies, details, people,
    captureState, pins, layoutState, preferences, tourState, assistant, webWindows, messageQuery,
    relayState, callState: callStateModel, responsiveLayout,
});
  usePointerControls({ environment, account, lockState, preferences, webWindows, keyboardShortcuts });
  const selectionShortcuts = useSelectionShortcuts({ foldersState, inbox, sidebarState, shareDialogs, actionsState, layoutState, viewport });
  const alerts = useAlerts({ environment, feedback, outbox, scheduleState, buzz, callState: callStateModel });
  const {
    dismissToastError, addPendingAttachments, dismissScheduleAlert, dismissCallNotice,
    dismissSocialNotice, showSocialNotice, dismissBuzzToast,
  } = alerts;
  const toastStack = useToastStack({ lockState, toasts });
  const {
    enqueueInAppNotifyToast, dismissInAppNotifyToast, dismissInAppNotifyThread,
    handleInAppNotifyHoverChange,
  } = toastStack;
  const videoPipeline = useVideoPipeline({ environment, feedback, lockState, callState: callStateModel, devices, alerts });
  const {
    handleRemoteCanvasChange, handleExpandVideoFromCard, handleReconnectCallAudio,
  } = videoPipeline;
  const callActions = useCallActions({ feedback, lockState, callState: callStateModel, devices, alerts, videoPipeline });
  const {
    handleStartVoiceCall, handleStartVideoCall, handleAnswerCall, handleDeclineCall,
    handleHangupCall, handleToggleCallMute, handleToggleCallRecording, handleStartCallCaptions,
    handleToggleCallCaptions, handleUpdateCallCaptionConfig, latestVideoCaptions,
    handleToggleCallCamera,
  } = callActions;
  const scrollControls = useScrollControls({ inbox, viewport });
  const { snapScrollToBottom } = scrollControls;
  useDisposeResources({
    feedback, inbox, sidebarState, details, membership, scheduleState, actionsState, toasts, buzz,
    callState: callStateModel, toastStack,
});
  const signIn = useSignIn({ environment, account });
  const { refreshQr } = signIn;
  const resetSession = useResetSession({
    account, feedback, foldersState, lockState, inbox, sidebarState, replies, transfers, outbox,
    viewer, details, backupState, people, membership, shareDialogs, scheduleState, editors,
    actionsState, pins, viewport, tourState, assistant, shortcuts, webWindows, miniSessions,
    messageQuery, drafts, buzz, callState: callStateModel, languageTools, staging, responsiveLayout,
    draftStorage, videoPipeline,
});
  const { resetSessionUi } = resetSession;
  const scheduledItems = useScheduledItems({ scheduleState });
  const { pendingSchedulesCount, attentionScheduleCount, refreshSchedules } = scheduledItems;
  const assistantNavigation = useAssistantNavigation({ replies, details, people, layoutState, assistant, responsiveLayout });
  const {
    handleToggleShowTezaAiCard, handleOpenAiChat, handleOpenContacts, handleAiInstallZeroClaw,
    handleAiListModels, handleAiQuickSwitchConfig, handleAntigravityLogin, handleInstallAntigravity,
    handleProbeAntigravity, handleSubscribeAntigravityProgress, handleSubscribeZeroClawProgress,
  } = assistantNavigation;
  const sendPrompt = useSendPrompt({ environment, lockState, preferences, assistant, webWindows, assistantNavigation });
  const { handleAiSend } = sendPrompt;
  const sessionActions = useSessionActions({ environment, feedback, assistant, alerts, assistantNavigation });
  const {
    handleAiSelectSession, handleAiCreateSession, handleAiRenameSession, handleAiDeleteSession,
    handleAiClearHistory, handleAiCancelStream, handleResolveAiApproval,
  } = sessionActions;
  const assistantTasks = useAssistantTasks({ environment, feedback, transfers, assistant, alerts, assistantNavigation });
  const {
    handleAiEmergencyStop, handleAiRunZeroClawCommand, handleSummarizeUnread, handleDismissSummary,
    handleCancelUpload,
  } = assistantTasks;
  useAssistantLifecycle({
    account, transfers, assistant, relayState, callState: callStateModel, languageTools, devices,
    scheduledItems, assistantNavigation, assistantTasks,
});
  const groupDirectory = useGroupDirectory({ inbox, miniSessions });
  const { refreshGroupMiniApps } = groupDirectory;
  const assistantEvents = useAssistantEvents({
    environment, account, feedback, lockState, inbox, replies, people, assistant, webWindows,
    miniSessions, drafts, editDraft, alerts, scheduledItems, groupDirectory, popoutThreadId,
});
  const callLifecycle = useCallLifecycle({
    environment, account, lockState, toasts, callState: callStateModel, devices, incoming,
    videoPipeline,
});
  const { incomingRingtoneActive } = callLifecycle;
  const speech = useSpeech({ environment });
  const { handleSpeakMessage } = speech;
  const threadSync = useThreadSync({
    environment, account, feedback, foldersState, lockState, inbox, sidebarState, replies, outbox,
    layoutState, viewport, alerts,
});
  const { scheduleRefreshLocalThreads, syncRemoteThreads, refreshThreadsSilently } = threadSync;
  const directorySync = useDirectorySync({ account, lockState, people, threadSync });
  const { handleRelationshipChanged } = directorySync;
  const groupExit = useGroupExit({
    environment, foldersState, inbox, replies, outbox, viewer, details, membership, shareDialogs,
    actionsState, pins, layoutState, viewport, messageQuery, drafts, buzz, languageTools, staging,
    draftStorage,
});
  const {
    removeGroupThreadLocally, markRecentlyLeftGroup, unmarkRecentlyLeftGroup,
    handleOpenLeaveGroupDialog,
  } = groupExit;
  const moderation = useModeration({ environment, details, membership, alerts, groupExit });
  const {
    handleConfirmLeaveGroup, handleOpenDeleteThreadDialog, handleConfirmDeleteThreadHistory,
    handleConfirmKickMember,
  } = moderation;
  useBootstrap({ environment, account, feedback, foldersState, lockState, inbox, signIn, threadSync, popoutThreadId });
  const readReceipts = useReadReceipts({
    environment, account, lockState, inbox, outbox, layoutState, viewport, assistant, webWindows,
    threadSync, directorySync,
});
  const {
    isLatestMessageVisibleInViewport, completeMarkReadForThread, tryAutoMarkReadActiveThread,
  } = readReceipts;
  const openThread = useOpenThread({
    environment, account, feedback, foldersState, lockState, inbox, sidebarState, replies, people,
    layoutState, assistant, responsiveLayout, popoutThreadId,
});
  const { selectAndRevealThread, openThreadById } = openThread;
  const reloadHistory = useReloadHistory({ feedback, inbox, outbox, viewport, scrollControls, readReceipts });
  const { reloadLatestMessages } = reloadHistory;
  const restoreCloud = useRestoreCloud({
    environment, feedback, inbox, backupState, preferences, relayState, alerts, threadSync,
    reloadHistory,
});
  const { handleRestoreHistoryFromGoogleDrive } = restoreCloud;
  const desktopPopup = useDesktopPopup({ lockState, toasts, webWindows, toastStack });
  const { triggerNotifyPopup } = desktopPopup;
  useSessionEvents({
    environment, account, lockState, inbox, outbox, details, editors, assistant, toasts, webWindows,
    buzz, toastStack, signIn, resetSession, assistantTasks, threadSync, directorySync,
});
  useNewMessageEvents({
    environment, account, foldersState, lockState, inbox, replies, outbox, details, layoutState,
    viewport, preferences, assistant, toasts, webWindows, buzz, callState: callStateModel, staging,
    tezaPeers, threadSync, directorySync, readReceipts, reloadHistory, desktopPopup, popoutThreadId,
});
  useMessageChangesEvents({ inbox, actionsState, pins, messageQuery, pinnedMessages: pinnedMessagesModel });
  useThreadChangesEvents({
    account, foldersState, inbox, miniSessions, pinnedMessages: pinnedMessagesModel, threadSync,
    directorySync, groupExit,
});
  useReceiptsEvents({
    environment, account, lockState, inbox, outbox, layoutState, viewport, assistant, webWindows,
    scrollControls, directorySync, groupExit, readReceipts,
});
  useConnectivityEvents({ environment, toasts, callState: callStateModel, relayPreferences, alerts, videoPipeline });
  useMediaEvents({
    environment, lockState, inbox, transfers, viewer, details, people, languageTools, tezaPeers,
    assistantEvents, openThread,
});
  useAccountEffects({ account, foldersState, lockState, inbox, assistant, toasts, toastStack, directorySync });
  const quickMessagesModel = useQuickMessages({ account, shortcuts });
  const { refreshQuickMessages } = quickMessagesModel;
  const expiry = useExpiry({ environment, account, feedback, inbox, sidebarState, alerts });
  const { handleSetThreadTtl } = expiry;
  const ownProfile = useOwnProfile({ account });
  const { handleSelfProfileUpdated } = ownProfile;
  const quickInsert = useQuickInsert({ feedback, inbox, details, drafts, editDraft, alerts });
  const { handleJumpToDrawerTtl, handleInsertQuickMessageFromModal } = quickInsert;
  useConnectionEffects({
    environment, account, inbox, people, layoutState, viewport, assistant, webWindows, directorySync,
    readReceipts, quickMessages: quickMessagesModel, expiry,
});
  useActivitySync({ account, lockState, inbox, sidebarState, replies, layoutState, directorySync });
  useSocialEvents({
    environment, account, inbox, sidebarState, details, people, membership, alerts, threadSync,
    directorySync, groupExit,
});
  useHistoryEvents({ environment, account, inbox, outbox, shortcuts, messageQuery, alerts, threadSync, ownProfile });
  useDialogEffects({ foldersState, lockState, inbox, details, membership, actionsState });
  useDrawerLifecycle({ account, lockState, inbox, sidebarState, details, pins });
  const messageNavigation = useMessageNavigation({
    environment, feedback, inbox, outbox, viewport, preferences, preferenceSync, alerts,
    scrollControls,
});
  const { deferJump, highlightedId, jumpToMsg } = messageNavigation;
  const windowEvents = useWindowEvents({
    environment, account, feedback, lockState, inbox, outbox, shareDialogs, layoutState, viewport,
    assistant, alerts,
});
  const { loadOlderMessages, loadingOlder } = windowEvents;
  useOpenHistory({
    environment, account, lockState, inbox, replies, outbox, details, actionsState, pins,
    layoutState, viewport, preferences, assistant, webWindows, messageQuery, staging,
    pinnedMessages: pinnedMessagesModel, scrollControls, readReceipts, messageNavigation,
    windowEvents,
});
  const openResult = useOpenResult({ feedback, inbox, outbox, layoutState, viewport, responsiveLayout, openThread, messageNavigation });
  const { handleSelectSearchResult } = openResult;
  const threadFilters = useThreadFilters({ account, foldersState, lockState, inbox, sidebarState, people });
  const {
    hiddenThreads, nonHiddenThreads, canFilterCurrentFolderUnread, birthdaySummary,
    activeFolderUnreadCount, labelsByThreadId, isHiddenListVisible, visibleThreads,
  } = threadFilters;
  const sidebarSearch = useSidebarSearch({ account, inbox, sidebarState, viewport, threadFilters });
  const { sidebarMutualGroups } = sidebarSearch;
  const popout = usePopout({ environment, feedback, inbox, popoutThreadId });
  const { handleOpenChatPopout, handleTogglePopoutAlwaysOnTop, handleFocusPopoutInMain } = popout;
  const conversationStatus = useConversationStatus({ account, inbox, backupState, viewport, relayState, callState: callStateModel });
  const { showDirectHistoryRestoreBanner, activeCallCheck } = conversationStatus;
  const searchConversation = useSearchConversation({ account, lockState, inbox, details, people, messageQuery, tezaPeers, messageNavigation });
  const {
    inChatRequest, inChatSearchBusy, inChatMatches, inChatMatchIdx, inChatActiveMatchId, stepInChat,
  } = searchConversation;
  const visibleHistory = useVisibleHistory({ account, inbox, viewport, preferences });
  const {
    visibleMessages, recalledCountInActiveChat, hiddenRecalledCountInActiveChat,
    availableMessageDays, unreadMentionIds,
  } = visibleHistory;
  const dateNavigation = useDateNavigation({ environment, feedback, inbox, outbox, viewport, messageNavigation, visibleHistory });
  const {
    updateFloatingDateFromScroll, openDatePickerForTs, handleCloseDatePicker, handleJumpToDate,
    handleJumpToNextUnreadMention,
  } = dateNavigation;
  const folderActions = useFolderActions({ foldersState, inbox, sidebarState });
  const {
    archivedThreads, archivedUnread, visibleBuiltInFolders, handleToggleBuiltInFolder,
  } = folderActions;
  const passcodeActions = usePasscodeActions({ environment, lockState, preferences, relayState });
  const { handleUpdatePasscode, handleLockAppOrSetup } = passcodeActions;
  const webAppSelection = useWebAppSelection({ webWindows, miniSessions });
  const { embeddedWebApps, activeWebApp, webAppHubVisible, miniAppFullVisible } = webAppSelection;
  const railActions = useRailActions({
    account, foldersState, inbox, sidebarState, people, viewport, assistant, webWindows,
    responsiveLayout, folderSelection, scrollControls, openThread, conversationStatus,
    webAppSelection,
});
  const { handleRailFolderClick, chatStageVisible } = railActions;
  useStageVisibility({ inbox, shareDialogs, viewport, scrollControls, railActions });
  const suspension = useSuspension({
    environment, account, foldersState, lockState, sidebarState, transfers, viewer, backupState,
    people, membership, shareDialogs, scheduleState, editors, captureState, layoutState, preferences,
    tourState, shortcuts, miniSessions, versionState, callState: callStateModel, languageTools,
    incoming, overlayState,
});
  const { webappSuspended } = suspension;
  const guidedTour = useGuidedTour({
    environment, account, lockState, inbox, sidebarState, people, layoutState, tourState, assistant,
    responsiveLayout, openThread,
});
  const {
    tourNavDrawerOpen, composerTourShowcase, handleCloseGuidedTour, handleCompleteTourScene,
    handleChangeGuidedTour, handleStartTourScene, handleSpotlightFeatureGuide,
  } = guidedTour;
  const guideActions = useGuideActions({
    environment, account, foldersState, lockState, inbox, sidebarState, replies, outbox, viewer,
    backupState, shareDialogs, scheduleState, editors, layoutState, preferences, tourState,
    assistant, webWindows, relayState, responsiveLayout, assistantNavigation, webAppSelection,
});
  const { handleFeatureGuideAction } = guideActions;
  useOverlayVisibility({
    environment, account, lockState, inbox, viewport, assistant, webWindows, responsiveLayout,
    directorySync, readReceipts, webAppSelection, guideActions,
});
  const webAppActions = useWebAppActions({ feedback, people, layoutState, assistant, webWindows, miniSessions, responsiveLayout });
  const { handleWebAppsCfgChange, handleActivateWebApp, refreshMiniApps } = webAppActions;
  const miniDirectory = useMiniDirectory({ account, inbox, miniSessions, groupDirectory, webAppActions });
  const { activeGroupApprovedMiniApps } = miniDirectory;
  const launchMiniApp = useLaunchMiniApp({ inbox, details, people, assistant, webWindows, miniSessions, responsiveLayout, miniDirectory });
  const {
    launchMiniAppSessionNow, openMiniAppWithPermissionCheck, handleCloseMiniAppSidePanel,
  } = launchMiniApp;
  const miniPanel = useMiniPanel({
    feedback, lockState, inbox, layoutState, miniSessions, responsiveLayout, miniDirectory,
    launchMiniApp,
});
  const {
    handleForwardedMiniAppConsumed, handleReloadMiniAppSession, handleSetMiniAppPermission,
    handleMiniAppPermissionRequired, handleResolveMiniAppPermModal,
  } = miniPanel;
  const shareToMiniApp = useShareToMiniApp({ environment, inbox, miniSessions, alerts, launchMiniApp });
  const { handleForwardMessageToMiniApp, handlePinMessageToBulletinBoard } = shareToMiniApp;
  const miniAppNavigation = useMiniAppNavigation({ environment, feedback, inbox, miniSessions, alerts, groupDirectory, webAppActions, launchMiniApp });
  const {
    handleOpenMiniAppFromCard, handleInstallLocalMiniApp, handleExportSkillMd,
    handleToggleMiniAppEnabled, handleUninstallMiniApp, handleSetGroupMiniAppDriver,
    handleSubmitGroupMiniAppLocal, handleInstallGroupBuiltinMiniApp,
  } = miniAppNavigation;
  const groupApps = useGroupApps({
    environment, feedback, inbox, webWindows, miniSessions, alerts, groupDirectory, launchMiniApp,
    miniAppNavigation,
});
  const {
    handleActivateGroupBuiltinFromHub, handleReviewGroupMiniApp, handleRemoveGroupMiniApp,
  } = groupApps;
  const aiBuilder = useAiBuilder({
    environment, feedback, layoutState, assistant, miniSessions, responsiveLayout, alerts,
    assistantNavigation,
});
  const {
    handleQuickBuildMiniAppWithAi, handleForkMiniAppWithAi, handleConfirmEnableAiMiniAppBuilder,
  } = aiBuilder;
  const miniAppTargets = useMiniAppTargets({ environment, account, inbox, details, alerts, groupDirectory, webAppActions });
  const {
    miniAppGroupTargets, handleProbeGroupAdminRole, handleStoreAppInstalled,
    handleQuickBuilderCreated, handlePostHubChallengeToGroup,
  } = miniAppTargets;
  const postSummary = usePostSummary({ environment, feedback, inbox, replies, miniSessions, drafts, editDraft, alerts });
  const { handleConfirmPostSummarySend, handleInsertPostSummaryToComposer } = postSummary;
  const archiveActions = useArchiveActions({ environment, feedback, foldersState, inbox, alerts });
  const { handleToggleArchive, handleBatchToggleArchive, handleToggleLowPriority } = archiveActions;
  const hiddenChats = useHiddenChats({
    environment, feedback, lockState, inbox, sidebarState, replies, layoutState, responsiveLayout,
    alerts, openThread, threadFilters,
});
  const {
    handleToggleHidden, handleRequestHideThread, handleRequestOpenHiddenThread,
    handleLockHiddenChatsAgain, handleSubmitSetupHiddenPin, handleSubmitChangeHiddenPin,
    handleSubmitUnlockHiddenPin, handleResetHiddenPin,
  } = hiddenChats;
  const threadActions = useThreadActions({
    environment, account, feedback, foldersState, lockState, inbox, details, layoutState, viewport,
    assistant, webWindows, scrollControls, directorySync,
});
  const {
    handleTogglePin, handleToggleMute, formatMuteUntil, handleMarkRead, handleMarkUnread,
    handleMarkFolderRead, handleToggleThreadInFolder,
  } = threadActions;
  const contactActions = useContactActions({
    account, inbox, replies, details, people, shareDialogs, assistant, languageTools,
    messageNavigation,
});
  const {
    handleReplyMessage, handleJumpToMsgVoid, pushDrawerProfile, handleOpenProfileModal,
    handleLookupContactCardPhone, aliasByUid, avatarByUserId, contactCardCandidates, orderedContacts,
    handleForwardSingle, handleHideTranslation,
  } = contactActions;
  const sendText = useSendText({
    environment, account, feedback, inbox, replies, outbox, details, viewport, staging,
    directorySync, readReceipts,
});
  const { sendTextInternal, handleSendText } = sendText;
  const sendLink = useSendLink({
    account, feedback, inbox, replies, transfers, outbox, details, viewport, staging, readReceipts,
    contactActions, sendText,
});
  const { handleSendLink, handleSendThreadReply, handleDiscardFailedMessage } = sendLink;
  const retrySend = useRetrySend({
    account, lockState, inbox, replies, transfers, outbox, membership, staging, contactActions,
    sendText,
});
  const { handleRetryFailedMessage } = retrySend;
  const fileActions = useFileActions({ environment, feedback, inbox, transfers, membership, alerts });
  const {
    handleSaveRemoteFile, handleOpenSavedMessageFile, handleRevealSavedMessageFile,
    handleOpenGroupInviteLink, handleOpenExternalUrl,
  } = fileActions;
  const lightbox = useLightbox({ account, lockState, inbox, viewer, preferences });
  const {
    openMediaLightbox, openLightboxForUrl, openLightboxForVideo, handleOpenMediaVideoPip,
  } = lightbox;
  const videoPip = useVideoPip({
    inbox, replies, people, layoutState, viewport, assistant, webWindows, miniSessions,
    responsiveLayout, assistantEvents, openThread, messageNavigation,
});
  const { jumpToActiveThreadMsg, handleJumpToPipMessage } = videoPip;
  const reactions = useReactions({ account, feedback, inbox, actionsState });
  const { handleReactMessage, handleTapReaction, handleRemoveReactions } = reactions;
  const messageActions = useMessageActions({
    feedback, foldersState, inbox, details, actionsState, pins, preferences,
    pinnedMessages: pinnedMessagesModel,
});
  const {
    handleRecallMessage, handleDeleteLocalMessage, handleDeleteForEveryone,
    handleConfirmDeleteForEveryone, handleTogglePinMessage, handleBlockSticker, handleUnblockSticker,
    handleBlockedStickerModeChange, handleClearBlockedStickers,
  } = messageActions;
  const directChat = useDirectChat({ feedback, inbox, people, layoutState, responsiveLayout, openThread });
  const {
    openDirectChatThread, handleStartChatFromProfile, handleStartChatFromFriendRequest,
    handleOpenContactCardChat,
  } = directChat;
  const stickers = useStickers({ feedback, inbox, replies, viewport, readReceipts });
  const { handleSendSticker, handleSendThreadSticker } = stickers;
  const selection = useSelection({ environment, feedback, inbox, actionsState, selectionShortcuts, alerts });
  const { handleToggleSelectMsg, handleStartSelect, handleCopySelectedMessages } = selection;
  const bulkActions = useBulkActions({
    environment, feedback, inbox, transfers, details, actionsState, pins, shortcuts,
    pinnedMessages: pinnedMessagesModel, alerts,
});
  const {
    handleBulkDeleteSelected, handleBulkRecallSelected, handleOpenStickerStore,
    handleOpenStickerPack, handleBatchDownloadSelected, handleSaveSelectedToCloud,
  } = bulkActions;
  const pollActions = usePollActions({ feedback, inbox });
  const { handleVotePoll, handleAddPollOption, handleLockPoll, handleRefreshPoll } = pollActions;
  const storageCleanup = useStorageCleanup({
    environment, feedback, inbox, outbox, details, pinnedMessages: pinnedMessagesModel, alerts,
    threadSync,
});
  const {
    activeThreadDetails, formatLocalBytes, refreshActiveThreadStorageUsage,
    handleEvictDrawerItemLocal, handleRunThreadCleanup,
  } = storageCleanup;
  const mediaFilters = useMediaFilters({ account, inbox, details, contactActions, storageCleanup });
  const { drawerSenderOptions, drawerMediaItems, drawerFileItems, drawerLinkItems } = mediaFilters;
  const contactAliases = useContactAliases({
    environment, feedback, inbox, details, people, typing, alerts, threadSync, contactActions,
    storageCleanup,
});
  const {
    formatTypingForThread, handleSaveAliasForUid, handleSaveAlias, handleAliasUpdatedExternal,
    displayActiveThreadDetails,
  } = contactAliases;
  const permissions = usePermissions({
    account, inbox, details, people, membership, peerState, tezaPeers, contactActions,
    storageCleanup, contactAliases,
});
  const {
    inChatSenderOptions, activeMentionMembers, effectiveOnlineByUid, canManageActivePolls,
    isGroupSendLocked, canCreateGroupPoll, canPinInActiveThread, activeThreadHasLanPeer,
  } = permissions;
  const sharing = useSharing({
    environment, account, feedback, lockState, inbox, shareDialogs, contactActions, sendText,
    storageCleanup, permissions,
});
  const {
    handleQuickShareFromComposer, canQuickEditActiveGroupInfo, composerMentionMembers,
  } = sharing;
  const mentions = useMentions({ account, inbox, pins, drafts, contactActions, permissions });
  const {
    messageMentionCandidates, activePinnedIdx, currentPinned, isPinBannerDismissed,
  } = mentions;
  const timelineLayout = useTimelineLayout({ inbox, replies, viewport, visibleHistory });
  const {
    replyGraph, msgIdToEntryIndex, timelineEstimates, timelineKeys, timelineMeta,
  } = timelineLayout;
  const timelineSelection = useTimelineSelection({
    account, lockState, inbox, replies, actionsState, viewport, preferences, overlayState,
    railActions, timelineLayout,
});
  const {
    handleTimelineClickCapture, handleTimelineMouseDown, activeThreadRootMsg,
  } = timelineSelection;
  const memeActions = useMemeActions({
    environment, account, lockState, inbox, replies, outbox, editors, layoutState, viewport,
    assistant, relayState,
});
  const {
    isCurrentMemeStudio, validateMemeStudio, handleOpenMeme, memeAiConfig, activeMemeStudio,
  } = memeActions;

  const handleOpenReplyThread = useCallback((target: MessageDto) => {
    const graph = replyGraphRef.current;
    if (!graph) {
      setActiveThreadRootId(target.msg_id);
      return;
    }
    const hasOwnReplies = (graph.repliesByRoot[target.msg_id]?.length ?? 0) > 0;
    const rootId =
      hasOwnReplies || !target.quote?.msg_id
        ? target.msg_id
        : graph.byId.has(target.quote.msg_id)
          ? graph.resolveRoot(target.quote.msg_id)
          : target.quote.msg_id;
    setActiveThreadRootId(rootId);
  }, []);

  const persistLocalThreadLink = useCallback((msgId: string, rootMsgId: string, replaceTempId?: string) => {
    setLocalThreadLinks((prev) => {
      const nextMap: Record<string, string> = { ...prev };
      if (replaceTempId && replaceTempId !== msgId) {
        delete nextMap[replaceTempId];
      }
      nextMap[msgId] = rootMsgId;
      const entries = Object.entries(nextMap).slice(-500);
      const next = Object.fromEntries(entries);
      try {
        localStorage.setItem("litechat.threadLinks", JSON.stringify(next));
      } catch {
      }
      return next;
    });
  }, []);

  persistLocalThreadLinkRef.current = persistLocalThreadLink;

  const handleSendAttachment = useCallback(
    async (
      att: DraftAttachment,
      caption: string,
      opts?: {
        threadId?: string;
        rootMsgId?: string;
        clientId?: number;
        normalizedBytes?: Uint8Array;
        normalizedFileName?: string;
        album?: PhotoAlbumBundle | null;
      },
    ): Promise<MessageDto | false> => {
      const targetThreadId = opts?.threadId || selectedIdRef.current;
      if (!targetThreadId) return false;
      const { memeTarget } = att;
      if (memeTarget && (!authedRef.current || effectiveLockedRef.current || groupSendLockedRef.current ||
          !matchesMemeDestination(memeTarget, composerTargetRef.current) ||
          targetThreadId !== memeTarget.threadId ||
          !matchesDraftReply(memeTarget, opts?.rootMsgId ?? null, replyGraphRef.current?.repliesByRoot))) {
        return false;
      }
      if (!opts?.rootMsgId && (!opts?.threadId || opts.threadId === selectedIdRef.current)) {
        setReplyTo(null);
      }
      const cleanCaption = caption.trim();
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);

      const clientId =
        opts?.clientId ?? generateStableClientId(Date.now() + serverClockOffsetMsRef.current);
      const tempId = `opt-att-${Date.now()}-${++outboxSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
      const initialFileName = opts?.normalizedFileName || att.fileName;
      const isVideoAtt = !att.isImage && isVideoFileName(initialFileName);
      const ownedPreviewUrl =
        att.kind === "raw" && att.isImage ? URL.createObjectURL(att.file) : null;
      const optimistic: MessageDto = {
        msg_id: tempId,
        cli_msg_id: String(clientId),
        thread_id: targetThreadId,
        sender_id: myProfileRef.current?.uid || "me",
        sender_name: "Bạn",
        text: att.isImage
          ? cleanCaption || "[Hình ảnh]"
          : isVideoAtt
            ? cleanCaption || `[Video] ${initialFileName}`
            : cleanCaption
              ? `[Tập tin] ${initialFileName}\n${cleanCaption}`
              : `[Tập tin] ${initialFileName}`,
        msg_type: att.isImage ? "chat.photo" : isVideoAtt ? "chat.video" : "chat.file",
        ts: nextOptimisticTs(targetThreadId),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: ownedPreviewUrl,
        attachment_name: initialFileName,
        send_status: "sending",
        group_layout_id: opts?.album?.group_layout_id ?? null,
      };

      commitOutbox(
        upsertOutboxEntry(outboxByThreadRef.current, {
          msg: optimistic,
          clientId,
          attachment: {
            att,
            caption,
            ownedPreviewUrl,
            rootMsgId: opts?.rootMsgId,
            normalizedBytes: opts?.normalizedBytes,
            normalizedFileName: opts?.normalizedFileName,
            album: opts?.album ?? null,
          },
        }),
      );

      if (opts?.rootMsgId) {
        persistLocalThreadLink(tempId, opts.rootMsgId);
      }
      if (selectedIdRef.current === targetThreadId) {
        setMessages((prev) => upsertMsg(prev, optimistic));
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 24);
      }
      setThreads((prev) => bumpThreadList(prev, optimistic, false));

      const prevQueue = attachmentUploadQueueRef.current.get(targetThreadId) ?? Promise.resolve();
      const uploadTask = prevQueue
        .catch(() => undefined)
        .then(async () => {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          if (
            !authedRef.current ||
            reconciledOutboxIdsRef.current.has(tempId) ||
            !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
          ) {
            return;
          }
          const uploadId = `up-${Date.now()}-${++uploadSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
          const stagedUploadRef: { stageId: string | null } = { stageId: null };
          let uploadSucceeded = false;
          activeAttachmentUploadIdsRef.current.add(tempId);
          setActiveAttachmentUploadIds((prev) => {
            const next = new Set(prev);
            next.add(tempId);
            return next;
          });
          try {
            let activeClientId = clientId;
            let cachedRawBytes: Uint8Array | null = opts?.normalizedBytes ?? null;
            let effectiveFileName = opts?.normalizedFileName || att.fileName;
            let extractedVideoMeta: ExtractedVideoMeta | null = null;
            if (isVideoAtt) {
              try {
                if (att.kind === "raw") {
                  extractedVideoMeta = await extractVideoMetaFromFile(att.file);
                } else if (att.kind === "path") {
                  const localUrl = await buildTezaLocalAttachmentUrl(att.path);
                  if (localUrl) {
                    extractedVideoMeta = await extractVideoMetaFromUrl(localUrl);
                  }
                }
              } catch {
                extractedVideoMeta = null;
              }
              if (
                !authedRef.current ||
                reconciledOutboxIdsRef.current.has(tempId) ||
                !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
              ) {
                return;
              }
            }
            if (att.kind === "raw" && !cachedRawBytes) {
              if (
                att.isImage &&
                !att.skipNormalize &&
                att.sizeBytes > 0 &&
                att.sizeBytes <= 25 * 1024 * 1024
              ) {
                const rawBytes = new Uint8Array(await att.file.arrayBuffer());
                const prepared = await normalizePhotoBytesForUpload(
                  rawBytes,
                  att.fileName,
                  att.file.type,
                );
                cachedRawBytes = prepared.bytes;
                effectiveFileName = prepared.fileName;
              } else {
                effectiveFileName = att.fileName;
              }
              if (
                !authedRef.current ||
                reconciledOutboxIdsRef.current.has(tempId) ||
                !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
              ) {
                return;
              }
              const curEntry = findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId);
              if (curEntry?.attachment && cachedRawBytes) {
                commitOutbox(
                  upsertOutboxEntry(outboxByThreadRef.current, {
                    ...curEntry,
                    msg: {
                      ...curEntry.msg,
                      attachment_name: effectiveFileName,
                    },
                    attachment: {
                      ...curEntry.attachment,
                      normalizedBytes: cachedRawBytes,
                      normalizedFileName: effectiveFileName,
                    },
                  }),
                );
              }
            } else if (
              att.kind === "path" &&
              att.isImage &&
              !att.skipNormalize &&
              !cachedRawBytes &&
              !/\.gif$/i.test(att.fileName) &&
              att.sizeBytes > 0 &&
              att.sizeBytes <= 25 * 1024 * 1024
            ) {
              try {
                const dataUrl = await bridge.readAttachmentImageDataUrl(att.path);
                const decoded = decodeBase64DataUrl(dataUrl);
                if (decoded && decoded.bytes.byteLength > 0) {
                  const prepared = await normalizePhotoBytesForUpload(
                    decoded.bytes,
                    att.fileName,
                    decoded.mimeType,
                  );
                  if (prepared.normalized) {
                    cachedRawBytes = prepared.bytes;
                    effectiveFileName = prepared.fileName;
                    const curEntry = findOutboxEntry(
                      outboxByThreadRef.current,
                      tempId,
                      targetThreadId,
                    );
                    if (curEntry?.attachment) {
                      commitOutbox(
                        upsertOutboxEntry(outboxByThreadRef.current, {
                          ...curEntry,
                          msg: {
                            ...curEntry.msg,
                            attachment_name: effectiveFileName,
                          },
                          attachment: {
                            ...curEntry.attachment,
                            normalizedBytes: cachedRawBytes,
                            normalizedFileName: effectiveFileName,
                          },
                        }),
                      );
                    }
                  }
                }
              } catch {
              }
              if (
                !authedRef.current ||
                reconciledOutboxIdsRef.current.has(tempId) ||
                !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
              ) {
                return;
              }
            }
            const msg = await runAttachmentSendWithAutoRetry(
              async (attempt) => {
                if (memeTarget && (!authedRef.current || effectiveLockedRef.current ||
                    composerTargetRef.current.accountUid !== memeTarget.accountUid)) {
                  throw new Error(tRef.current("sendErrorFallback"));
                }
                if (att.kind === "path" && !cachedRawBytes) {
                  if (isVideoAtt) {
                    return bridge.sendVideo(targetThreadId, att.path, caption, {
                      durationMs:
                        extractedVideoMeta && extractedVideoMeta.durationMs > 0
                          ? extractedVideoMeta.durationMs
                          : undefined,
                      width:
                        extractedVideoMeta && extractedVideoMeta.width > 0
                          ? extractedVideoMeta.width
                          : undefined,
                      height:
                        extractedVideoMeta && extractedVideoMeta.height > 0
                          ? extractedVideoMeta.height
                          : undefined,
                      thumbBase64: extractedVideoMeta?.thumbBase64 ?? null,
                      uploadId,
                      clientId: activeClientId,
                    });
                  }
                  return bridge.sendAttachmentPath(
                    targetThreadId,
                    att.path,
                    caption,
                    attempt,
                    uploadId,
                    activeClientId,
                    opts?.album ?? null,
                    att.captureAccountEpoch,
                  );
                }
                return bridge.sendRawAttachment(
                  targetThreadId,
                  effectiveFileName,
                  cachedRawBytes ?? (att.kind === "raw" ? att.file : new Uint8Array(0)),
                  caption,
                  ownedPreviewUrl,
                  attempt,
                  uploadId,
                  activeClientId,
                  stagedUploadRef,
                  opts?.album ?? null,
                  isVideoAtt ? extractedVideoMeta : null,
                );
              },
              {
                maxRetries: ATTACHMENT_AUTO_RETRY_MAX,
                isRetryable: (err) =>
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  !cancelledUploadIdsRef.current.has(uploadId) &&
                  !isUploadCancelledError(err) &&
                  !isRestrictedExtensionError(err) &&
                  isRetryableAttachmentSendError(err),
                shouldContinue: () =>
                  authedRef.current &&
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  !cancelledUploadIdsRef.current.has(uploadId) &&
                  Boolean(findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)),
                onBeforeRetry: (retryNumber, retryMax, err) => {
                  if (shouldRegenerateAttachmentClientIdOnRetry(err)) {
                    activeClientId = generateStableClientId(
                      Date.now() + serverClockOffsetMsRef.current,
                    );
                    const curEntry = findOutboxEntry(
                      outboxByThreadRef.current,
                      tempId,
                      targetThreadId,
                    );
                    if (curEntry) {
                      commitOutbox(
                        upsertOutboxEntry(outboxByThreadRef.current, {
                          ...curEntry,
                          clientId: activeClientId,
                          msg: {
                            ...curEntry.msg,
                            cli_msg_id: String(activeClientId),
                          },
                        }),
                      );
                    }
                  }
                  const { next, updated } = updateOutboxRetryState(
                    outboxByThreadRef.current,
                    targetThreadId,
                    tempId,
                    retryNumber,
                    retryMax,
                  );
                  if (!updated) return;
                  commitOutbox(next);
                  if (selectedIdRef.current === targetThreadId) {
                    const retryMsg = updated.msg;
                    setMessages((prev) =>
                      prev.some((m) => m.msg_id === tempId)
                        ? prev.map((m) => (m.msg_id === tempId ? retryMsg : m))
                        : upsertMsg(prev, retryMsg),
                    );
                  }
                },
              },
            );
            uploadSucceeded = true;
            if (!authedRef.current) return;
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) =>
                  mergeOutboxIntoMessages(
                    targetThreadId,
                    upsertMsg(
                      prev.filter((m) => m.msg_id !== tempId),
                      msg,
                    ),
                    outboxByThreadRef.current,
                  ),
                );
              }
              if (ownedPreviewUrl && msg.attachment_url !== ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
            const removedRes = removeOutboxEntry(
              outboxByThreadRef.current,
              tempId,
              targetThreadId,
            );
            commitOutbox(removedRes.next);
            if (!removedRes.removed) {
              if (ownedPreviewUrl && msg.attachment_url !== ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
            if (opts?.rootMsgId) {
              persistLocalThreadLink(msg.msg_id, opts.rootMsgId, tempId);
            }
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                mergeOutboxIntoMessages(
                  targetThreadId,
                  upsertMsg(
                    prev.filter((m) => m.msg_id !== tempId),
                    msg,
                  ),
                  outboxByThreadRef.current,
                ),
              );
              setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
            }
            setThreads((prev) => bumpThreadList(prev, msg, false));
            setDetailsRefreshTick((n) => n + 1);
            if (ownedPreviewUrl && msg.attachment_url !== ownedPreviewUrl) {
              window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
            }
          } catch (err) {
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) => prev.filter((m) => m.msg_id !== tempId));
              }
              if (ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
            const wasCancelled =
              cancelledUploadIdsRef.current.has(uploadId) ||
              isUploadCancelledError(err);
            if (wasCancelled) {
              const removedRes = removeOutboxEntry(
                outboxByThreadRef.current,
                tempId,
                targetThreadId,
              );
              commitOutbox(removedRes.next);
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) => prev.filter((m) => m.msg_id !== tempId));
              }
              if (ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
            const errMsg = String(err);
            const { next, updated } = markOutboxFailed(
              outboxByThreadRef.current,
              targetThreadId,
              tempId,
              errMsg,
            );
            if (!updated) {
              return;
            }
            commitOutbox(next);
            const failedMsg = updated.msg;
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                prev.some((m) => m.msg_id === tempId)
                  ? prev.map((m) => (m.msg_id === tempId ? failedMsg : m))
                  : upsertMsg(prev, failedMsg),
              );
              showError(err);
            } else {
              const targetTitle = threadsRef.current.find((th) => th.id === targetThreadId)?.title;
              showError(
                targetTitle
                  ? tRef.current("sendFailedInThreadToast", { title: targetTitle, error: errMsg })
                  : err,
              );
            }
          } finally {
            if (!uploadSucceeded && stagedUploadRef.stageId) {
              const sid = stagedUploadRef.stageId;
              stagedUploadRef.stageId = null;
              void bridge.abortStagedRawUpload(sid);
            }
            cancelledUploadIdsRef.current.delete(uploadId);
            setActiveUploads((prev) => removeUploadProgress(prev, uploadId));
            activeAttachmentUploadIdsRef.current.delete(tempId);
            setActiveAttachmentUploadIds((prev) => {
              if (!prev.has(tempId)) return prev;
              const next = new Set(prev);
              next.delete(tempId);
              return next;
            });
          }
        })
        .finally(() => {
          if (attachmentUploadQueueRef.current.get(targetThreadId) === uploadTask) {
            attachmentUploadQueueRef.current.delete(targetThreadId);
          }
        });
      attachmentUploadQueueRef.current.set(targetThreadId, uploadTask);

      return optimistic;
    },
    [commitOutbox, completeMarkReadForThread, nextOptimisticTs, persistLocalThreadLink, showError],
  );

  handleSendAttachmentRef.current = handleSendAttachment;

  const handleSendVoice = useCallback(
    async (res: VoiceRecordingResult) => {
      const targetThreadId = selectedIdRef.current;
      if (!targetThreadId) {
        throw new Error("Thiếu mã hội thoại");
      }
      setReplyTo(null);
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);
      const sent = await bridge.sendVoiceMessage(
        targetThreadId,
        res.audioBase64,
        res.mimeType,
        res.durationMs,
      );
      if (selectedIdRef.current === targetThreadId) {
        setMessages((prev) => upsertMsg(prev, sent));
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
      }
      setThreads((prev) => bumpThreadList(prev, sent, false));
      setDetailsRefreshTick((n) => n + 1);
    },
    [completeMarkReadForThread],
  );

  const draftTranslateConfig = useMemo(
    () => ({
      preferredProvider: translateCfg?.provider ?? "ai",
      hasDeeplKey: Boolean(translateCfg?.has_deepl_key),
      aiEnabled: Boolean(aiConfig?.enabled),
      relayEnabled: Boolean(relayCfg?.enabled),
      defaultTargetLang: lang === "en" ? "VI" : "EN",
    }),
    [translateCfg?.provider, translateCfg?.has_deepl_key, aiConfig?.enabled, relayCfg?.enabled, lang],
  );

  const handleSendGif = useCallback(
    async (
      gif: GifItem,
      opts?: { threadId?: string; rootMsgId?: string; clientId?: number },
    ): Promise<MessageDto | false> => {
      const targetThreadId = opts?.threadId || selectedIdRef.current;
      if (!targetThreadId) return false;
      setReplyTo(null);
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);

      const clientId =
        opts?.clientId ?? generateStableClientId(Date.now() + serverClockOffsetMsRef.current);
      const tempId = `opt-gif-${Date.now()}-${++outboxSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
      const optimistic: MessageDto = {
        msg_id: tempId,
        cli_msg_id: String(clientId),
        thread_id: targetThreadId,
        sender_id: myProfileRef.current?.uid || "me",
        sender_name: "Bạn",
        text: "[Ảnh GIF]",
        msg_type: "chat.gif",
        ts: nextOptimisticTs(targetThreadId),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: gif.preview_url || gif.url,
        attachment_name: `${gif.id || "teza-gif"}.gif`,
        send_status: "sending",
      };

      commitOutbox(
        upsertOutboxEntry(outboxByThreadRef.current, {
          msg: optimistic,
          clientId,
          gif: {
            item: gif,
            rootMsgId: opts?.rootMsgId,
          },
        }),
      );
      if (opts?.rootMsgId) {
        persistLocalThreadLink(tempId, opts.rootMsgId);
      }
      if (selectedIdRef.current === targetThreadId) {
        setMessages((prev) => upsertMsg(prev, optimistic));
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 24);
      }
      setThreads((prev) => bumpThreadList(prev, optimistic, false));

      const prevQueue = attachmentUploadQueueRef.current.get(targetThreadId) ?? Promise.resolve();
      const uploadTask = prevQueue
        .catch(() => undefined)
        .then(async () => {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          if (
            !authedRef.current ||
            reconciledOutboxIdsRef.current.has(tempId) ||
            !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
          ) {
            return;
          }
          activeAttachmentUploadIdsRef.current.add(tempId);
          setActiveAttachmentUploadIds((prev) => {
            const next = new Set(prev);
            next.add(tempId);
            return next;
          });
          try {
            let activeClientId = clientId;
            const msg = await runAttachmentSendWithAutoRetry(
              async (attempt) => bridge.sendGif(targetThreadId, gif, "", attempt, activeClientId),
              {
                maxRetries: ATTACHMENT_AUTO_RETRY_MAX,
                isRetryable: (err) =>
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  isRetryableAttachmentError(err),
                shouldContinue: () =>
                  authedRef.current &&
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  Boolean(findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)),
                onBeforeRetry: (retryNumber, retryMax, err) => {
                  if (shouldRegenerateAttachmentClientIdOnRetry(err)) {
                    activeClientId = generateStableClientId(
                      Date.now() + serverClockOffsetMsRef.current,
                    );
                    const curEntry = findOutboxEntry(
                      outboxByThreadRef.current,
                      tempId,
                      targetThreadId,
                    );
                    if (curEntry) {
                      commitOutbox(
                        upsertOutboxEntry(outboxByThreadRef.current, {
                          ...curEntry,
                          clientId: activeClientId,
                          msg: {
                            ...curEntry.msg,
                            cli_msg_id: String(activeClientId),
                          },
                        }),
                      );
                    }
                  }
                  const { next, updated } = updateOutboxRetryState(
                    outboxByThreadRef.current,
                    targetThreadId,
                    tempId,
                    retryNumber,
                    retryMax,
                  );
                  if (!updated) return;
                  commitOutbox(next);
                  if (selectedIdRef.current === targetThreadId) {
                    const retryMsg = updated.msg;
                    setMessages((prev) =>
                      prev.some((m) => m.msg_id === tempId)
                        ? prev.map((m) => (m.msg_id === tempId ? retryMsg : m))
                        : upsertMsg(prev, retryMsg),
                    );
                  }
                },
              },
            );
            if (!authedRef.current) return;
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) =>
                  mergeOutboxIntoMessages(
                    targetThreadId,
                    upsertMsg(
                      prev.filter((m) => m.msg_id !== tempId),
                      msg,
                    ),
                    outboxByThreadRef.current,
                  ),
                );
              }
              return;
            }
            const removedRes = removeOutboxEntry(
              outboxByThreadRef.current,
              tempId,
              targetThreadId,
            );
            commitOutbox(removedRes.next);
            if (!removedRes.removed) return;
            if (opts?.rootMsgId) {
              persistLocalThreadLink(msg.msg_id, opts.rootMsgId, tempId);
            }
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                mergeOutboxIntoMessages(
                  targetThreadId,
                  upsertMsg(
                    prev.filter((m) => m.msg_id !== tempId),
                    msg,
                  ),
                  outboxByThreadRef.current,
                ),
              );
              setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
            }
            setThreads((prev) => bumpThreadList(prev, msg, false));
            setDetailsRefreshTick((n) => n + 1);
          } catch (err) {
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) => prev.filter((m) => m.msg_id !== tempId));
              }
              return;
            }
            const errMsg = String(err);
            const { next, updated } = markOutboxFailed(
              outboxByThreadRef.current,
              targetThreadId,
              tempId,
              errMsg,
            );
            if (!updated) return;
            commitOutbox(next);
            const failedMsg = updated.msg;
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                prev.some((m) => m.msg_id === tempId)
                  ? prev.map((m) => (m.msg_id === tempId ? failedMsg : m))
                  : upsertMsg(prev, failedMsg),
              );
              showError(err);
            } else {
              const targetTitle = threadsRef.current.find((th) => th.id === targetThreadId)?.title;
              showError(
                targetTitle
                  ? tRef.current("sendFailedInThreadToast", { title: targetTitle, error: errMsg })
                  : err,
              );
            }
          } finally {
            activeAttachmentUploadIdsRef.current.delete(tempId);
            setActiveAttachmentUploadIds((prev) => {
              if (!prev.has(tempId)) return prev;
              const next = new Set(prev);
              next.delete(tempId);
              return next;
            });
          }
        })
        .finally(() => {
          if (attachmentUploadQueueRef.current.get(targetThreadId) === uploadTask) {
            attachmentUploadQueueRef.current.delete(targetThreadId);
          }
        });
      attachmentUploadQueueRef.current.set(targetThreadId, uploadTask);
      return optimistic;
    },
    [commitOutbox, completeMarkReadForThread, nextOptimisticTs, persistLocalThreadLink, showError],
  );

  handleSendGifRef.current = handleSendGif;

  const closeScreenshotEditor = useCallback(() => {
    setScreenshotEditor((prev) => {
      if (prev?.revokeUrl) {
        URL.revokeObjectURL(prev.revokeUrl);
      }
      return null;
    });
  }, []);

  const handleCaptureScreen = async (opts?: {
    hideWindow?: boolean;
    monitorIndex?: number | null;
    captureAll?: boolean;
  }) => {
    const capturedTid = selectedIdRef.current;
    if (!authedRef.current || !capturedTid || capturingScreenRef.current) {
      return;
    }
    capturingScreenRef.current = true;
    setCapturingScreen(true);
    try {
      const cap = await bridge.captureScreen({
        hideWindow: opts?.hideWindow ?? hideWindowOnCapture,
        monitorIndex: opts?.monitorIndex ?? null,
        captureAll: opts?.captureAll ?? false,
      });
      if (!authedRef.current || selectedIdRef.current !== capturedTid) {
        return;
      }
      setScreenshotEditor((prev) => {
        if (prev?.revokeUrl) {
          URL.revokeObjectURL(prev.revokeUrl);
        }
        return {
          sourceUrl: cap.data_url,
          initialMode: "crop",
          editingAttachmentId: null,
          monitors: cap.monitors,
          activeMonitorIndex: opts?.captureAll ? null : cap.active_monitor_index,
          canRecapture: true,
        };
      });
    } catch (err) {
      if (selectedIdRef.current === capturedTid) {
        showError(t("screenshotCaptureError", { err: String(err) }));
      }
    } finally {
      capturingScreenRef.current = false;
      setCapturingScreen(false);
    }
  };

  const handleCaptureScreenRegion = async (opts?: { hideWindow?: boolean }) => {
    if (capturingScreenRef.current) {
      return;
    }
    const hideWin = opts?.hideWindow ?? hideWindowOnCapture;
    if (opts?.hideWindow !== undefined) {
      setHideWindowOnCapture(hideWin);
      try {
        localStorage.setItem("teza.screenshotHideWindow", hideWin ? "1" : "0");
      } catch {
      }
    }
    const canSendToChat =
      authedRef.current &&
      !effectiveLockedRef.current &&
      Boolean(selectedIdRef.current) &&
      chatPaneVisibleRef.current &&
      !aiChatOpenRef.current &&
      !contactsOpenRef.current &&
      !hasActiveWebAppRef.current &&
      !webAppHubOpenRef.current;

    capturingScreenRef.current = true;
    setCapturingScreen(true);
    try {
      await bridge.captureOverlayStart({
        hideWindow: hideWin,
        accountUid: authedRef.current && !effectiveLockedRef.current ? myProfileRef.current?.uid ?? null : null,
        threadId: canSendToChat ? selectedIdRef.current : null,
        rootMsgId: canSendToChat ? activeThreadRootIdRef.current : null,
        threadTitle: canSendToChat ? activeThread?.title ?? "" : "",
        theme: themeRef.current,
      });
    } catch (err) {
      showError(t("screenshotCaptureError", { err: String(err) }));
    } finally {
      capturingScreenRef.current = false;
      setCapturingScreen(false);
    }
  };

  const handleEditPendingImage = useCallback(
    async (attachmentId?: string) => {
      const list = pendingAttachmentsRef.current;
      const target = attachmentId
        ? list.find((a) => a.id === attachmentId && canEditDraftImage(a))
        : list.find(canEditDraftImage);
      if (!target) return;

      let sourceUrl = "";
      let revokeUrl: string | undefined;
      if (target.kind === "raw") {
        const existingPreview = target.previewUrl;
        const objectUrl = existingPreview ? undefined : URL.createObjectURL(target.file);
        sourceUrl = existingPreview ?? objectUrl ?? "";
        revokeUrl = objectUrl;
      } else {
        try {
          sourceUrl = await bridge.readAttachmentImageDataUrl(target.path);
        } catch (err) {
          showError(err);
          return;
        }
      }
      if (!sourceUrl) return;
      setScreenshotEditor((prev) => {
        if (prev?.revokeUrl) {
          URL.revokeObjectURL(prev.revokeUrl);
        }
        return {
          sourceUrl,
          revokeUrl,
          initialMode: "annotate",
          editingAttachmentId: target.id ?? null,
          monitors: [],
          activeMonitorIndex: null,
          canRecapture: false,
        };
      });
    },
    [showError],
  );

  const handleOpenMutualGroup = useCallback(
    (group: { id: string; title: string; avatar: string }) => {
      const cleanId = group.id.trim();
      if (!cleanId) return;
      leaveWebApps();
      const existing = threadsRef.current.find((th) => th.id === cleanId);
      if (existing) {
        selectAndRevealThread(cleanId, { forceScroll: true });
        setMobilePane("chat");
        return;
      }
      const mutualMeta = profileInitial?.mutual_groups?.find((g) => g.id === cleanId);
      const stub: ThreadDto = {
        id: cleanId,
        title: group.title.trim() || mutualMeta?.title?.trim() || cleanId,
        avatar: group.avatar.trim() || mutualMeta?.avatar?.trim() || "",
        kind: "group",
        last_preview: "",
        last_ts: 0,
        unread_count: 0,
        is_pinned: false,
        is_muted: false,
      };
      const nextList = [stub, ...threadsRef.current].sort(compareThreads);
      threadsRef.current = nextList;
      setThreads((prev) =>
        prev.some((th) => th.id === cleanId) ? prev : [stub, ...prev].sort(compareThreads),
      );
      selectAndRevealThread(cleanId, { forceScroll: true, listOverride: nextList });
      setMobilePane("chat");
      void bridge
        .listThreads("all")
        .then((fresh) => {
          if (fresh.length > 0) {
            setThreads((prev) => {
              const hasGroup = fresh.some((th) => th.id === cleanId);
              if (hasGroup) return fresh;
              const existingStub = prev.find((th) => th.id === cleanId);
              return existingStub ? [existingStub, ...fresh].sort(compareThreads) : fresh;
            });
          }
        })
        .catch(() => undefined);
    },
    [leaveWebApps, profileInitial, selectAndRevealThread],
  );

  const createGroupCandidates = useMemo<CreateGroupCandidate[]>(() => {
    const selfUid = normalizeGroupMemberUid(myProfile?.uid);
    const seen = new Set<string>();
    const list: CreateGroupCandidate[] = [];
    for (const th of nonHiddenThreads) {
      if (th.kind !== "direct") continue;
      const cleanId = normalizeGroupMemberUid(th.id);
      if (!cleanId || (selfUid && cleanId === selfUid) || seen.has(cleanId)) continue;
      seen.add(cleanId);
      list.push({
        id: cleanId,
        title: th.title || cleanId,
        avatar: th.avatar || "",
      });
    }
    return list;
  }, [nonHiddenThreads, myProfile?.uid]);

  const createGroupLabels = useMemo<CreateGroupLabels>(
    () => ({
      title: t("createGroupTitle"),
      closeAria: t("createGroupCloseAria"),
      avatarPickerAria: t("createGroupAvatarPickerAria"),
      avatarChangeTitle: t("createGroupAvatarChangeTitle"),
      avatarRemoveAria: t("createGroupAvatarRemoveAria"),
      avatarPreviewAlt: t("createGroupAvatarPreviewAlt"),
      avatarErrorEmpty: t("createGroupAvatarErrorEmpty"),
      avatarErrorTooLarge: t("createGroupAvatarErrorTooLarge"),
      avatarErrorUnsupported: t("createGroupAvatarErrorUnsupported"),
      groupNameLabel: t("createGroupNameLabel"),
      groupNamePlaceholder: t("createGroupNamePlaceholder"),
      groupNameTooLongError: t("createGroupNameTooLongError"),
      defaultGroupTitle: t("createGroupDefaultTitle"),
      selectedCounter: t("createGroupSelectedCounter"),
      selectedEmptyHint: t("createGroupSelectedEmptyHint"),
      removeMemberAria: t("createGroupRemoveMemberAria"),
      searchPlaceholder: t("createGroupSearchPlaceholder"),
      clearSearchAria: t("createGroupClearSearchAria"),
      togglePhoneLookupBtn: t("createGroupTogglePhoneLookupBtn"),
      countryCodeAria: t("createGroupCountryCodeAria"),
      countryOverrideTitle: t("createGroupCountryOverrideTitle"),
      phonePlaceholder: t("createGroupPhonePlaceholder"),
      findPhoneBtn: t("createGroupFindPhoneBtn"),
      phoneCannotAddSelf: t("createGroupPhoneCannotAddSelf"),
      phoneAlreadyPicked: t("createGroupPhoneAlreadyPicked"),
      quickPhoneHint: t("createGroupQuickPhoneHint"),
      noCandidatesFound: t("createGroupNoCandidatesFound"),
      noCandidatesAvailable: t("createGroupNoCandidatesAvailable"),
      cancelBtn: t("createGroupCancelBtn"),
      closeBtn: t("createGroupCloseBtn"),
      createBtn: t("createGroupCreateBtn"),
      creatingBtn: t("createGroupCreatingBtn"),
      createdWithAvatarWarning: t("createGroupCreatedWithAvatarWarning"),
      createdSuccessNotice: t("createGroupCreatedSuccessNotice"),
    }),
    [t],
  );

  const groupAdminLabels = useMemo<GroupAdminLabels>(
    () => ({
      panelAriaLabel: t("groupAdminPanelAria"),
      renameGroupBtn: t("groupAdminRenameBtn"),
      changeAvatarBtn: t("groupAdminChangeAvatarBtn"),
      avatarInputAriaLabel: t("groupAdminAvatarInputAria"),
      renameInputPlaceholder: t("groupAdminRenamePlaceholder"),
      renameInputAriaLabel: t("groupAdminRenameInputAria"),
      renameSaveBtn: t("groupAdminRenameSaveBtn"),
      renameCancelBtn: t("groupAdminRenameCancelBtn"),
      renameEmptyError: t("groupAdminRenameEmptyError"),
      renameTooLongError: t("groupAdminRenameTooLongError"),
      renameSuccess: t("groupAdminRenameSuccess"),
      avatarUploading: t("groupAdminAvatarUploading"),
      avatarSuccess: t("groupAdminAvatarSuccess"),
      avatarEmptyError: t("groupAdminAvatarEmptyError"),
      avatarTooLargeError: t("groupAdminAvatarTooLargeError"),
      avatarUnsupportedTypeError: t("groupAdminAvatarUnsupportedTypeError"),
      settingsSectionTitle: t("groupAdminSettingsTitle"),
      settingsUnavailableHint: t("groupAdminSettingsUnavailableHint"),
      settingJoinAppr: t("groupAdminSettingJoinAppr"),
      settingLockSendMsg: t("groupAdminSettingLockSendMsg"),
      settingBlockName: t("groupAdminSettingBlockName"),
      settingEnableMsgHistory: t("groupAdminSettingEnableMsgHistory"),
      settingSignAdminMsg: t("groupAdminSettingSignAdminMsg"),
      settingLockCreatePoll: t("groupAdminSettingLockCreatePoll"),
      settingLockCreatePost: t("groupAdminSettingLockCreatePost"),
      settingSetTopicOnly: t("groupAdminSettingSetTopicOnly"),
      settingsSaveError: t("groupAdminSettingsSaveError"),
      noPermissionError: t("groupAdminNoPermissionError"),
      pendingSectionTitle: t("groupAdminPendingTitle"),
      pendingRefreshAriaLabel: t("groupAdminPendingRefreshAria"),
      pendingLoading: t("groupAdminPendingLoading"),
      pendingEmpty: t("groupAdminPendingEmpty"),
      pendingApproveAllBtn: t("groupAdminPendingApproveAllBtn"),
      pendingRejectAllBtn: t("groupAdminPendingRejectAllBtn"),
      pendingApproveBtn: t("groupAdminPendingApproveBtn"),
      pendingRejectBtn: t("groupAdminPendingRejectBtn"),
      pendingApproveUserAriaLabel: t("groupAdminPendingApproveUserAria"),
      pendingRejectUserAriaLabel: t("groupAdminPendingRejectUserAria"),
      pendingApprovedSummary: t("groupAdminPendingApprovedSummary"),
      pendingRejectedSummary: t("groupAdminPendingRejectedSummary"),
      pendingAlreadyHandledSummary: t("groupAdminPendingAlreadyHandledSummary"),
      pendingFailedSummary: t("groupAdminPendingFailedSummary"),
      pendingLoadError: t("groupAdminPendingLoadError"),
      linkSectionTitle: t("groupAdminLinkTitle"),
      linkRefreshAriaLabel: t("groupAdminLinkRefreshAria"),
      linkLoading: t("groupAdminLinkLoading"),
      linkDisabledStatus: t("groupAdminLinkDisabledStatus"),
      linkEnableBtn: t("groupAdminLinkEnableBtn"),
      linkCopyBtn: t("groupAdminLinkCopyBtn"),
      linkCopiedBtn: t("groupAdminLinkCopiedBtn"),
      linkRenewBtn: t("groupAdminLinkRenewBtn"),
      linkDisableBtn: t("groupAdminLinkDisableBtn"),
      linkUrlAriaLabel: t("groupAdminLinkUrlAria"),
      linkCopyError: t("groupAdminLinkCopyError"),
      linkLoadError: t("groupAdminLinkLoadError"),
      linkEnabledNotice: t("groupAdminLinkEnabledNotice"),
      linkRenewedNotice: t("groupAdminLinkRenewedNotice"),
      linkDisabledNotice: t("groupAdminLinkDisabledNotice"),
    }),
    [t],
  );

  const handleGroupCreated = useCallback(
    (result: CreateGroupSubmitResult, fallbackTitle: string) => {
      const gid = result.group_id.trim();
      const displayTitle = fallbackTitle.trim() || tRef.current("createGroupDefaultTitle");
      if (gid) {
        leaveWebApps();
        const existing = threadsRef.current.find((th) => th.id === gid);
        let nextList = threadsRef.current;
        if (!existing) {
          const stub: ThreadDto = {
            id: gid,
            title: displayTitle,
            avatar: "",
            kind: "group",
            last_preview: "",
            last_ts: Date.now(),
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
          };
          nextList = [stub, ...threadsRef.current].sort(compareThreads);
          threadsRef.current = nextList;
          setThreads((prev) =>
            prev.some((th) => th.id === gid) ? prev : [stub, ...prev].sort(compareThreads),
          );
        }
        selectAndRevealThread(gid, { forceScroll: true, listOverride: nextList });
        setMobilePane("chat");
        setDetailsRefreshTick((n) => n + 1);
        scheduleRefreshLocalThreads(true);
      }
      const warning = result.avatar_warning?.trim();
      if (warning) {
        showSocialNotice(
          tRef.current("groupCreatedAvatarWarn", { name: displayTitle, warning }),
          "warn",
        );
      } else {
        showSocialNotice(
          tRef.current("groupCreatedSuccess", { name: displayTitle }),
          "success",
        );
      }
    },
    [leaveWebApps, selectAndRevealThread, scheduleRefreshLocalThreads, showSocialNotice],
  );

  const handleToggleGroupDeputy = useCallback(
    async (groupId: string, member: ThreadMemberDto, promote: boolean) => {
      if (deputyBusyRef.current) return;
      deputyBusyRef.current = member.id;
      setDeputyBusyUid(member.id);
      try {
        const res = promote
          ? await bridge.groupAddDeputy(groupId, [member.id])
          : await bridge.groupRemoveDeputy(groupId, [member.id]);
        if (!res.ok) {
          showSocialNotice(
            res.message?.trim() || tRef.current("groupDeputyActionFailed"),
            "error",
          );
          return;
        }
        const normTarget = normalizeGroupMemberUid(member.id);
        setGroupMembersCache((prev) => {
          if (!(groupId in prev)) return prev;
          const next = { ...prev };
          delete next[groupId];
          return next;
        });
        setThreadDetails((prev) => {
          if (!prev || prev.thread_id !== groupId) return prev;
          const prevAdmins = prev.admin_ids ?? [];
          const nextAdmins = promote
            ? prevAdmins.some((id) => normalizeGroupMemberUid(id) === normTarget)
              ? prevAdmins
              : [...prevAdmins, member.id]
            : prevAdmins.filter((id) => normalizeGroupMemberUid(id) !== normTarget);
          const nextMembers = prev.members.map((m) =>
            normalizeGroupMemberUid(m.id) === normTarget
              ? { ...m, role: promote ? "Phó nhóm" : "Thành viên" }
              : m,
          );
          return {
            ...prev,
            admin_ids: nextAdmins,
            members: nextMembers,
          };
        });
        setDetailsRefreshTick((n) => n + 1);
        showSocialNotice(
          tRef.current(
            promote ? "groupPromoteDeputySuccess" : "groupDemoteDeputySuccess",
            { name: member.name },
          ),
          "success",
        );
      } catch (err) {
        const clean =
          String(err).replace(/^Error:\s*/i, "").trim() ||
          tRef.current("groupDeputyActionFailed");
        showSocialNotice(clean, "error");
      } finally {
        deputyBusyRef.current = null;
        setDeputyBusyUid(null);
      }
    },
    [showSocialNotice],
  );

  const handleRenameGroup = useCallback(
    async (groupId: string, nextName: string) => {
      const res = await bridge.groupRename(groupId, nextName);
      if (!res.ok) {
        throw new Error(res.message?.trim() || tRef.current("groupAdminSettingsSaveError"));
      }
      const cleanName = nextName.trim();
      threadsRef.current = threadsRef.current.map((th) =>
        th.id === groupId ? { ...th, title: cleanName } : th,
      );
      setThreads((prev) =>
        prev.map((th) => (th.id === groupId ? { ...th, title: cleanName } : th)),
      );
      setDetailsRefreshTick((n) => n + 1);
      scheduleRefreshLocalThreads(true);
      showSocialNotice(tRef.current("groupRenamedSuccess", { name: cleanName }), "success");
    },
    [scheduleRefreshLocalThreads, showSocialNotice],
  );

  const handleSaveGroupNameModal = useCallback(
    async (groupId: string, nextName: string) => {
      setGroupRenameModalSaving(true);
      try {
        await handleRenameGroup(groupId, nextName);
        setGroupRenameModalTarget(null);
      } finally {
        setGroupRenameModalSaving(false);
      }
    },
    [handleRenameGroup],
  );

  const handleChangeGroupAvatar = useCallback(
    async (groupId: string, file: File) => {
      const avatarBase64 = await fileToBase64Payload(file);
      if (!avatarBase64) {
        throw new Error(tRef.current("groupAdminAvatarEmptyError"));
      }
      const res = await bridge.groupChangeAvatar(groupId, avatarBase64);
      if (!res.ok) {
        throw new Error(res.message?.trim() || tRef.current("groupAdminSettingsSaveError"));
      }
      setDetailsRefreshTick((n) => n + 1);
      scheduleRefreshLocalThreads(true);
      showSocialNotice(tRef.current("groupAvatarUpdatedSuccess"), "success");
    },
    [scheduleRefreshLocalThreads, showSocialNotice],
  );

  const handleUpdateGroupSettings = useCallback(
    async (groupId: string, next: GroupAdminSettings) => {
      const res = await bridge.groupUpdateSettings(groupId, next);
      if (!res.ok) {
        throw new Error(res.message?.trim() || tRef.current("groupAdminSettingsSaveError"));
      }
      setThreadDetails((prev) =>
        prev && prev.thread_id === groupId ? { ...prev, settings: { ...next } } : prev,
      );
    },
    [],
  );

  const handleLoadPendingMembers = useCallback(
    (groupId: string) => bridge.groupListPendingMembers(groupId),
    [],
  );

  const handleReviewPendingMembers = useCallback(
    async (groupId: string, memberIds: string[], approve: boolean) => {
      const res = await bridge.groupReviewPendingMembers(groupId, memberIds, approve);
      const anyApproved =
        approve && res.items.some((item) => Boolean(item.ok) || item.status === 0);
      if (anyApproved) {
        setGroupMembersCache((prev) => {
          if (!(groupId in prev)) return prev;
          const next = { ...prev };
          delete next[groupId];
          return next;
        });
        setDetailsRefreshTick((n) => n + 1);
      }
      return res;
    },
    [],
  );

  const handleGetGroupLinkDetail = useCallback(
    (groupId: string) => bridge.groupGetLinkDetail(groupId),
    [],
  );

  const handleEnableGroupLink = useCallback(
    (groupId: string) => bridge.groupEnableLink(groupId),
    [],
  );

  const handleDisableGroupLink = useCallback(async (groupId: string) => {
    const res = await bridge.groupDisableLink(groupId);
    if (!res.ok) {
      throw new Error(res.message?.trim() || tRef.current("groupAdminLinkLoadError"));
    }
  }, []);

  const handleTransferGroupOwner = useCallback(
    async (groupId: string, newOwnerId: string) => {
      const res = await bridge.groupChangeOwner(groupId, newOwnerId);
      if (res && res.ok === false) {
        throw new Error(res.message?.trim() || "Không thể chuyển quyền trưởng nhóm");
      }
      setThreadDetails((prev) => {
        if (!prev || prev.thread_id !== groupId) return prev;
        return {
          ...prev,
          creator_id: newOwnerId,
          admin_ids: (prev.admin_ids ?? []).filter((id) => id !== newOwnerId),
        };
      });
      setDetailsRefreshTick((n) => n + 1);
      showSocialNotice(
        lang === "en"
          ? "Transferred group ownership."
          : lang === "ko"
            ? "그룹장 권한을 양도했습니다."
            : "Đã chuyển quyền trưởng nhóm.",
        "success",
      );
    },
    [lang, showSocialNotice],
  );

  const handleDisperseGroup = useCallback(
    async (groupId: string) => {
      const targetTitle =
        threadsRef.current.find((item) => item.id === groupId)?.title || groupId;
      markRecentlyLeftGroup(groupId);
      try {
        const res = await bridge.groupDisperse(groupId);
        if (res && res.ok === false) {
          unmarkRecentlyLeftGroup(groupId);
          throw new Error(res.message?.trim() || "Không thể giải tán nhóm");
        }
        removeGroupThreadLocally(groupId);
        showSocialNotice(
          lang === "en"
            ? `Dispersed group "${targetTitle}".`
            : lang === "ko"
              ? `"${targetTitle}" 그룹을 해산했습니다.`
              : `Đã giải tán nhóm "${targetTitle}".`,
          "success",
        );
      } catch (err) {
        unmarkRecentlyLeftGroup(groupId);
        throw err;
      }
    },
    [lang, markRecentlyLeftGroup, unmarkRecentlyLeftGroup, removeGroupThreadLocally, showSocialNotice],
  );

  const handleLoadGroupBlockedMembers = useCallback(
    (groupId: string, page?: number) => bridge.groupBlockedMembersList(groupId, page),
    [],
  );

  const handleUnblockGroupMember = useCallback(async (groupId: string, memberIds: string[]) => {
    const res = await bridge.groupBlockedMembersRemove(groupId, memberIds);
    if (res && res.ok === false) {
      throw new Error(res.message?.trim() || "Không thể bỏ chặn thành viên");
    }
  }, []);

  const handleReminderRsvp = useCallback(
    async (msg: MessageDto, eventId: string, accept: boolean) => {
      const rsvpList = await bridge.boardReminderRsvp(msg.thread_id, eventId, accept);
      setBoardRefreshTick((n) => n + 1);
      return rsvpList;
    },
    [],
  );

  handleCaptureScreenRef.current = (opts) => {
    void handleCaptureScreenRegion(opts);
  };

  useEffect(() => {
    if (!isTauri()) return;
    const syncActiveCaptureChat = () => {
      if (!document.hasFocus()) return;
      const canSend =
        authed &&
        !effectiveLocked &&
        Boolean(selectedId) &&
        chatPaneVisible &&
        !aiChatOpen &&
        !contactsOpen &&
        !activeWebApp &&
        !webAppHubOpen;
      void bridge
        .captureSetActiveChat({
          threadId: canSend ? selectedId : null,
          threadTitle: canSend ? (activeThread?.title ?? "") : "",
          theme,
          rootMsgId: canSend ? activeThreadRootId : null,
          accountUid: authed && !effectiveLocked ? myProfile?.uid ?? null : null,
        })
        .catch(() => undefined);
    };
    syncActiveCaptureChat();
    window.addEventListener("focus", syncActiveCaptureChat);
    return () => {
      window.removeEventListener("focus", syncActiveCaptureChat);
    };
  }, [
    myProfile?.uid,
    activeThreadRootId,
    authed,
    effectiveLocked,
    selectedId,
    activeThread?.title,
    chatPaneVisible,
    aiChatOpen,
    contactsOpen,
    activeWebApp,
    webAppHubOpen,
    theme,
  ]);

  useEffect(() => {
    if (!isTauri()) return;
    const controller = new AbortController();
    const { signal } = controller;
    void bridge
      .onCaptureOverlayResult(signal, (ev) => {
        if (ev.action === "cancel") return;
        if (ev.action === "copy") {
          showSocialNotice(tRef.current("screenshotCopiedNotice"), "info");
          return;
        }
        if (ev.action === "save") {
          showSocialNotice(tRef.current("screenshotSavedNotice"), "success");
          return;
        }
        if (ev.action === "pin") {
          showSocialNotice(tRef.current("capturePinnedNotice"), "info");
          return;
        }

        const isCurrentCapture = () =>
          !signal.aborted &&
          authedRef.current &&
          !effectiveLockedRef.current &&
          Boolean(ev.account_uid) &&
          ev.account_uid === myProfileRef.current?.uid;
        if (!isCurrentCapture()) return;

        if (ev.action === "forward" && ev.file_path) {
          const filePath = ev.file_path;
          void buildTezaLocalAttachmentUrl(filePath)
            .catch(() => null)
            .then((previewUrl) => {
              if (!isCurrentCapture()) return;
              const attachment: PendingAttachment = {
                id: `capture-${ev.session_id}`,
                kind: "path",
                captureAccountEpoch: ev.account_epoch,
                path: filePath,
                fileName: ev.file_name || buildScreenshotFileName(new Date(), "jpg"),
                sizeBytes: ev.size_bytes ?? 0,
                isImage: true,
                previewUrl,
                skipNormalize: true,
              };
              setForwardMessages([]);
              setForwardCaptureAttachment({
                attachment,
                width: ev.width,
                height: ev.height,
              });
            });
          return;
        }

        const targetTid = ev.target_thread_id;
        if (!targetTid) return;

        if (ev.action === "ocr_insert") {
          const text = (ev.ocr_text ?? "").trim();
          if (!text) return;
          const draftKey = ev.root_msg_id ? `${targetTid}:thread:${ev.root_msg_id}` : targetTid;
          const cur = draftsSnapshotRef.current[draftKey] ?? "";
          setDraftForThread(draftKey, mergeComposerInsertText(cur, text, "append"));
          setReplyFocusSeq((n) => n + 1);
          showSocialNotice(tRef.current("miniAppComposerInsertedToast"), "info");
          return;
        }

        if ((ev.action === "attach" || ev.action === "send") && ev.file_path) {
          const filePath = ev.file_path;
          void buildTezaLocalAttachmentUrl(filePath)
            .catch(() => null)
            .then(async (previewUrl) => {
              if (!isCurrentCapture()) return;
              const attachment: PendingAttachment = {
                id: `capture-${ev.session_id}`,
                kind: "path",
                captureAccountEpoch: ev.account_epoch,
                path: filePath,
                fileName: ev.file_name || buildScreenshotFileName(new Date(), "jpg"),
                sizeBytes: ev.size_bytes ?? 0,
                isImage: true,
                previewUrl,
                skipNormalize: true,
              };
              if (ev.action === "attach") {
                if (selectedIdRef.current !== targetTid || activeThreadRootIdRef.current !== ev.root_msg_id) return;
                addPendingAttachments([attachment]);
                setReplyFocusSeq((n) => n + 1);
                return;
              }
              await handleSendAttachmentRef.current(attachment, ev.caption ?? "", {
                threadId: targetTid,
                rootMsgId: ev.root_msg_id ?? undefined,
              });
            });
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [addPendingAttachments, setDraftForThread, showSocialNotice]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    void bridge
      .captureGetHotkeys()
      .then((st) => {
        if (!disposed) {
          setCaptureHotkeys(st);
        }
      })
      .catch(() => undefined);
    void bridge
      .onCaptureHotkeysUpdated((st) => {
        if (!disposed) {
          setCaptureHotkeys(st);
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenFn = fn;
        }
      });
    return () => {
      disposed = true;
      unlistenFn?.();
    };
  }, []);

  useEffect(() => {
    return () => {
      for (const url of collectRevocableAttachmentUrls(pendingAttachmentsRef.current)) {
        URL.revokeObjectURL(url);
      }
      if (screenshotEditorRef.current?.revokeUrl) {
        URL.revokeObjectURL(screenshotEditorRef.current.revokeUrl);
      }
      for (const entry of collectAllOutboxEntries(outboxByThreadRef.current)) {
        if (isRevocableBlobUrl(entry.attachment?.ownedPreviewUrl)) {
          URL.revokeObjectURL(entry.attachment.ownedPreviewUrl);
        }
      }
      clearReconciledOutboxTracking();
      outboxByThreadRef.current = {};
    };
  }, []);

  const handleSendThreadAttachment = useCallback(
    async (
      att: PendingAttachment,
      caption: string,
      rootMsgId: string,
      album?: PhotoAlbumBundle | null,
    ): Promise<boolean> => {
      if (composerTargetRef.current !== composerTarget || !matchesDraftReply(
        composerTarget, rootMsgId, replyGraphRef.current?.repliesByRoot,
      )) return false;
      const sent = await handleSendAttachment(att, caption, { threadId: composerTarget.threadId, rootMsgId, album });
      return Boolean(sent);
    },
    [handleSendAttachment, composerTarget],
  );

  const buzzSession = buzzSendingThreadRef.current;
  const buzzAvailable = Boolean(composerTarget.accountUid) && chatStageVisible &&
    !selectMode && !hasBlockingOverlay && !isGroupSendLocked &&
    !composerTarget.rootMsgId &&
    activeThread?.kind !== "cloud" && activeThread?.id === composerTarget.threadId &&
    (!popoutThreadId || popoutThreadId === composerTarget.threadId);
  const buzzTarget = useMemo(() => buzzAvailable ? { ...composerTarget } : null,
    [buzzAvailable, composerTarget, buzzSession]);
  useLayoutEffect(() => {
    buzzTargetRef.current = buzzTarget;
    return () => { buzzTargetRef.current = null; };
  }, [buzzTarget]);

  const handleSendBuzz = useCallback(async () => {
    if (!buzzTarget || buzzSession !== buzzSendingThreadRef.current) return;
    const targetTid = buzzTarget.threadId;
    if (buzzSession.has(targetTid) || activeBuzzUntilRef.current > Date.now()) return;
    const current = () => authedRef.current && !effectiveLockedRef.current && !groupSendLockedRef.current &&
      !hasBlockingOverlayRef.current && chatStageVisibleRef.current && selectedIdRef.current === targetTid &&
      composerTargetRef.current === composerTarget && document.visibilityState === "visible" && document.hasFocus()
        ? buzzTargetRef.current : null;
    if (current() !== buzzTarget) return;
    buzzSession.add(targetTid);
    const now = Date.now();
    const optimisticUntil = now + BUZZ_COOLDOWN_MS;
    setBuzzCooldownUntil((prev) => ({ ...prev, [targetTid]: optimisticUntil }));
    setBuzzNow(now);
    let sent = false;
    try {
      const msg = await sendConfirmedBuzz(buzzTarget, current, bridge.appGetPasscodeLocked, bridge.sendText);
      sent = Boolean(msg);
      if (!msg || buzzSession !== buzzSendingThreadRef.current || !authedRef.current ||
          composerTargetRef.current.accountUid !== buzzTarget.accountUid) return;
      const sentAt = Date.now();
      setBuzzCooldownUntil((prev) => ({ ...prev, [targetTid]: sentAt + BUZZ_COOLDOWN_MS }));
      setBuzzNow(sentAt);
      setThreads((prev) => bumpThreadList(prev, msg, false));
      if (selectedIdRef.current === targetTid) {
        setMessages((prev) => upsertMsg(prev, msg));
        setTimeout(() => {
          if (current() === buzzTarget) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
        }, 40);
      }
    } catch (err) {
      if (current() === buzzTarget) showError(err);
    } finally {
      buzzSession.delete(targetTid);
      if (!sent && buzzSession === buzzSendingThreadRef.current) {
        setBuzzCooldownUntil((prev) => {
          if (prev[targetTid] !== optimisticUntil) return prev;
          const next = { ...prev };
          delete next[targetTid];
          return next;
        });
      }
    }
  }, [buzzTarget, buzzSession, composerTarget, showError]);

  const webAppStageFallback = (
    <div
      className="relative z-10 flex min-w-0 flex-1 items-center justify-center"
      style={{ background: "var(--bg-stage)", color: "var(--text-secondary)" }}
    >
      <RefreshCw className="h-5 w-5 animate-spin opacity-60" />
    </div>
  );

  const passcodeActiveCallBanner = useMemo<PasscodeActiveCallBanner | null>(() => {
    const active = callState.active;
    if (!effectiveLocked || !active || callState.phase === "idle") return null;
    return {
      peerName: active.partner_name || active.partner_id,
      isVideo: active.call_type === "DirectVideo",
      muted: active.mic_muted,
      onToggleMute: () => void handleToggleCallMute(!active.mic_muted),
      onHangup: () => void handleHangupCall(),
    };
  }, [effectiveLocked, callState.active, callState.phase, handleToggleCallMute, handleHangupCall]);

  const aiBackgroundBanner = useMemo(() => {
    if (aiChatOpen || isLocked) return null;
    if (pendingAiApprovals.length > 0) {
      const req = pendingAiApprovals[0];
      const busy = quickApprovalBusyId === req.approval_id;
      const isHighRisk =
        req.risk === "high" ||
        req.tool_name === "win_run_powershell" ||
        req.tool_name === "win_write_file";
      const createdMs = req.created_ts > 1e12 ? req.created_ts : req.created_ts * 1000;
      const remSec =
        req.created_ts > 0 && req.timeout_secs > 0
          ? Math.max(0, Math.ceil((createdMs + req.timeout_secs * 1000 - quickApprovalNow) / 1000))
          : null;
      return (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
          style={{
            background: isHighRisk ? "var(--danger-bg)" : "rgba(245, 158, 11, 0.14)",
            borderBottom: isHighRisk
              ? "1px solid rgba(239, 68, 68, 0.42)"
              : "1px solid rgba(245, 158, 11, 0.35)",
            color: "var(--text-primary)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Shield
              className="h-4 w-4 shrink-0"
              style={{ color: isHighRisk ? "var(--danger-text)" : "var(--status-warn-text)" }}
            />
            <div className="min-w-0 flex-1">
              <span
                className="font-semibold"
                style={{ color: isHighRisk ? "var(--danger-text)" : undefined }}
              >
                {isHighRisk ? t("aiBgHighRiskNotice") : t("aiBgApprovalBannerPrefix")}
                {pendingAiApprovals.length > 1 ? ` (+${pendingAiApprovals.length - 1})` : ""}:{" "}
              </span>
              <span className="truncate font-medium">{req.title || req.tool_name}</span>
              {req.summary && <span className="ml-1.5 opacity-80">— {req.summary}</span>}
              {remSec !== null && (
                <span className="ml-1.5 font-mono text-[11px] opacity-75">({remSec}s)</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!isHighRisk && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (busy) return;
                  setQuickApprovalBusyId(req.approval_id);
                  void handleResolveAiApproval(req.approval_id, "allow_once").finally(() => {
                    setQuickApprovalBusyId((cur) => (cur === req.approval_id ? null : cur));
                  });
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11.5px] font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-55"
              >
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                <span>{t("aiApprovalAllowOnce")}</span>
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (busy) return;
                setQuickApprovalBusyId(req.approval_id);
                void handleResolveAiApproval(req.approval_id, "deny").finally(() => {
                  setQuickApprovalBusyId((cur) => (cur === req.approval_id ? null : cur));
                });
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-90 disabled:opacity-55"
              style={{
                background: "var(--danger-bg)",
                color: "var(--danger-text)",
                border: "1px solid rgba(239, 68, 68, 0.35)",
              }}
            >
              <X className="h-3 w-3" />
              <span>{t("aiApprovalDeny")}</span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenAiChat(req.session_id)}
              className={
                isHighRisk
                  ? "tf-btn rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                  : "hover-menu rounded-lg px-2 py-1 text-[11.5px] font-medium"
              }
              style={
                isHighRisk
                  ? undefined
                  : {
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--accent)",
                    }
              }
            >
              {isHighRisk ? t("aiBgInspectAndApproveBtn") : t("aiBgOpenAiBtn")}
            </button>
          </div>
        </div>
      );
    }
    if (aiBackgroundNotice) {
      return (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
          style={{
            background:
              aiBackgroundNotice.tone === "done"
                ? "rgba(16, 185, 129, 0.12)"
                : "var(--danger-bg)",
            borderBottom:
              aiBackgroundNotice.tone === "done"
                ? "1px solid rgba(16, 185, 129, 0.32)"
                : "1px solid rgba(239, 68, 68, 0.32)",
            color: "var(--text-primary)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {aiBackgroundNotice.tone === "done" ? (
              <Sparkles className="h-4 w-4 shrink-0" style={{ color: "var(--status-success-text)" }} />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" style={{ color: "var(--danger-text)" }} />
            )}
            <div className="min-w-0 flex-1 truncate">
              <span className="font-semibold">
                {aiBackgroundNotice.tone === "done"
                  ? t("aiBgCompletedTitle")
                  : t("aiBgErrorTitle")}
              </span>
              {aiBackgroundNotice.preview && (
                <span className="ml-1.5 opacity-80">· {aiBackgroundNotice.preview}</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleOpenAiChat(aiBackgroundNotice.sessionId)}
              className="tf-btn rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
            >
              {t("aiBgViewNowBtn")}
            </button>
            <button
              type="button"
              onClick={() => setAiBackgroundNotice(null)}
              className="hover-menu rounded-lg p-1"
              style={{ color: "var(--text-secondary)" }}
              title={t("close")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      );
    }
    return null;
  }, [
    aiChatOpen,
    isLocked,
    pendingAiApprovals,
    quickApprovalBusyId,
    quickApprovalNow,
    handleResolveAiApproval,
    handleOpenAiChat,
    aiBackgroundNotice,
    t,
  ]);

  const webAppInlineTopActive = Boolean(activeWebApp && !webappSuspended);
  webAppInlineTopActiveRef.current = webAppInlineTopActive;

  const threadSidebarVisibleForCall = Boolean(
    !isPopoutMode &&
      !activeWebApp &&
      !miniAppFullVisible &&
      !webAppHubOpen &&
      !contactsOpen &&
      (layout.mode !== "single" || mobilePane !== "chat"),
  );

  const hasNonIncomingActiveCall = Boolean(
    authed &&
      !isLocked &&
      callState.active &&
      callState.phase !== "idle" &&
      callState.phase !== "incoming_ringing",
  );

  const isVideoOverlayCurrentlyVisible = Boolean(
    showVideoOverlay && videoOverlayMode !== "minimized",
  );

  const activeCallThread = useMemo(() => {
    const partnerId = callState.active?.partner_id;
    if (!partnerId) return null;
    return threads.find((th) => th.id === partnerId) ?? null;
  }, [callState.active?.partner_id, threads]);

  const sidebarPinnedCallCard = useMemo(() => {
    if (!threadSidebarVisibleForCall || !callState.active) return null;
    const sidebarVariant = layout.mode === "compact" ? "sidebar-compact" : "sidebar";
    const resolvedDisplayTitle = activeCallThread
      ? formatDisplayNameWithOriginal(
          activeCallThread.title,
          activeCallThread.alias,
          activeCallThread.original_name,
        ).primary || activeCallThread.title
      : undefined;
    const resolvedAvatarUrl = activeCallThread?.avatar || undefined;
    const isSelectedThread = Boolean(
      !aiChatOpen &&
        !contactsOpen &&
        selectedId === callState.active.partner_id,
    );
    const unreadCount = activeCallThread?.is_hidden
      ? 0
      : (activeCallThread?.unread_count ?? 0);
    const threadMuted = activeCallThread
      ? isThreadCurrentlyMuted(activeCallThread, muteTickNow)
      : false;
    const handleCardContextMenu =
      activeCallThread && !activeCallThread.is_hidden
        ? (e: React.MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            setFolderMenu(null);
            setThreadMenu({ thread: activeCallThread, x: e.clientX, y: e.clientY });
          }
        : undefined;
    if (incomingCallBarVisible) {
      return (
        <Suspense fallback={null}>
          <IncomingCallModal
            mode="minimized"
            variant={sidebarVariant}
            active={callState.active}
            devices={callDevices}
            devicesLoading={callDevicesLoading}
            busy={callActionBusy}
            ringMuted
            displayTitle={resolvedDisplayTitle}
            avatarUrl={resolvedAvatarUrl}
            isSelectedThread={isSelectedThread}
            unreadCount={unreadCount}
            threadMuted={threadMuted}
            onContextMenu={handleCardContextMenu}
            onAnswer={(cid) => void handleAnswerCall(cid)}
            onDecline={(cid) => void handleDeclineCall(cid)}
            onMinimize={handleMinimizeIncomingCall}
            onExpand={handleExpandIncomingCall}
            onHideBar={handleHideIncomingCallBar}
            onMuteRingtone={handleMuteIncomingRingtone}
            onSelectThread={(partnerId) => openThreadById(partnerId)}
            onRefreshDevices={refreshCallDevices}
            onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
          />
        </Suspense>
      );
    }
    if (hasNonIncomingActiveCall) {
      return (
        <Suspense fallback={null}>
          <ActiveCallBar
            variant={sidebarVariant}
            videoOverlayVisible={isVideoOverlayCurrentlyVisible}
            active={callState.active}
            telemetry={callTelemetry}
            devices={callDevices}
            devicesLoading={callDevicesLoading}
            cameraDevices={cameraDevices}
            selectedCameraId={selectedCameraId}
            busy={callActionBusy}
            muteBusy={callMuteBusy}
            cameraBusy={callCameraBusy}
            hangupBusy={callHangupBusy}
            recordingActive={callRecordingActive}
            recordingBusy={callRecordingBusy}
            onToggleRecording={() => void handleToggleCallRecording()}
            captionsActive={callCaptionState.active}
            captionsBusy={callCaptionBusy}
            onToggleCaptions={() => void handleToggleCallCaptions()}
            localCameraStatus={localCameraStatus}
            displayTitle={resolvedDisplayTitle}
            avatarUrl={resolvedAvatarUrl}
            isSelectedThread={isSelectedThread}
            unreadCount={unreadCount}
            threadMuted={threadMuted}
            onContextMenu={handleCardContextMenu}
            onToggleMute={(nextMuted) => void handleToggleCallMute(nextMuted)}
            onToggleCamera={(nextEnabled) => void handleToggleCallCamera(nextEnabled)}
            onExpandVideo={handleExpandVideoFromCard}
            onCollapseVideo={() => setVideoOverlayMode("minimized")}
            onReconnectAudio={() => void handleReconnectCallAudio()}
            onHangup={() => void handleHangupCall()}
            onSelectThread={(partnerId) => openThreadById(partnerId)}
            onRefreshDevices={refreshCallDevices}
            onRefreshCameras={refreshCameraDevices}
            onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
            onSelectCamera={handleSelectCameraDevice}
            onDevicesPopoverChange={setActiveCallDevicesOpen}
          />
        </Suspense>
      );
    }
    return null;
  }, [
    threadSidebarVisibleForCall,
    layout.mode,
    callState.active,
    activeCallThread,
    aiChatOpen,
    contactsOpen,
    selectedId,
    muteTickNow,
    incomingCallBarVisible,
    hasNonIncomingActiveCall,
    isVideoOverlayCurrentlyVisible,
    callTelemetry,
    callDevices,
    callDevicesLoading,
    cameraDevices,
    selectedCameraId,
    callActionBusy,
    callMuteBusy,
    callCameraBusy,
    callHangupBusy,
    callRecordingActive,
    callRecordingBusy,
    handleToggleCallRecording,
    callCaptionState.active,
    callCaptionBusy,
    handleToggleCallCaptions,
    localCameraStatus,
    handleAnswerCall,
    handleDeclineCall,
    handleMinimizeIncomingCall,
    handleExpandIncomingCall,
    handleHideIncomingCallBar,
    handleMuteIncomingRingtone,
    handleToggleCallMute,
    handleToggleCallCamera,
    handleExpandVideoFromCard,
    handleReconnectCallAudio,
    handleHangupCall,
    openThreadById,
    refreshCallDevices,
    refreshCameraDevices,
    handleSelectCallDevices,
    handleSelectCameraDevice,
  ]);

  const fallbackInlineCallBar = useMemo(() => {
    if (threadSidebarVisibleForCall || webAppInlineTopActive || !callState.active) return null;
    if (incomingCallBarVisible) {
      return (
        <Suspense fallback={null}>
          <IncomingCallModal
            inline
            variant="inline"
            mode="minimized"
            active={callState.active}
            devices={callDevices}
            devicesLoading={callDevicesLoading}
            busy={callActionBusy}
            ringMuted
            onAnswer={(cid) => void handleAnswerCall(cid)}
            onDecline={(cid) => void handleDeclineCall(cid)}
            onMinimize={handleMinimizeIncomingCall}
            onExpand={handleExpandIncomingCall}
            onHideBar={handleHideIncomingCallBar}
            onMuteRingtone={handleMuteIncomingRingtone}
            onSelectThread={(partnerId) => openThreadById(partnerId)}
            onRefreshDevices={refreshCallDevices}
            onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
          />
        </Suspense>
      );
    }
    if (hasNonIncomingActiveCall && !isVideoOverlayCurrentlyVisible) {
      return (
        <Suspense fallback={null}>
          <ActiveCallBar
            inline
            variant="inline"
            videoOverlayVisible={isVideoOverlayCurrentlyVisible}
            active={callState.active}
            telemetry={callTelemetry}
            devices={callDevices}
            devicesLoading={callDevicesLoading}
            cameraDevices={cameraDevices}
            selectedCameraId={selectedCameraId}
            busy={callActionBusy}
            muteBusy={callMuteBusy}
            cameraBusy={callCameraBusy}
            hangupBusy={callHangupBusy}
            recordingActive={callRecordingActive}
            recordingBusy={callRecordingBusy}
            onToggleRecording={() => void handleToggleCallRecording()}
            captionsActive={callCaptionState.active}
            captionsBusy={callCaptionBusy}
            onToggleCaptions={() => void handleToggleCallCaptions()}
            localCameraStatus={localCameraStatus}
            onToggleMute={(nextMuted) => void handleToggleCallMute(nextMuted)}
            onToggleCamera={(nextEnabled) => void handleToggleCallCamera(nextEnabled)}
            onExpandVideo={handleExpandVideoFromCard}
            onCollapseVideo={() => setVideoOverlayMode("minimized")}
            onReconnectAudio={() => void handleReconnectCallAudio()}
            onHangup={() => void handleHangupCall()}
            onSelectThread={(partnerId) => openThreadById(partnerId)}
            onRefreshDevices={refreshCallDevices}
            onRefreshCameras={refreshCameraDevices}
            onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
            onSelectCamera={handleSelectCameraDevice}
            onDevicesPopoverChange={setActiveCallDevicesOpen}
          />
        </Suspense>
      );
    }
    return null;
  }, [
    threadSidebarVisibleForCall,
    webAppInlineTopActive,
    callState.active,
    incomingCallBarVisible,
    hasNonIncomingActiveCall,
    isVideoOverlayCurrentlyVisible,
    callTelemetry,
    callDevices,
    callDevicesLoading,
    cameraDevices,
    selectedCameraId,
    callActionBusy,
    callMuteBusy,
    callCameraBusy,
    callHangupBusy,
    callRecordingActive,
    callRecordingBusy,
    handleToggleCallRecording,
    callCaptionState.active,
    callCaptionBusy,
    handleToggleCallCaptions,
    localCameraStatus,
    handleAnswerCall,
    handleDeclineCall,
    handleMinimizeIncomingCall,
    handleExpandIncomingCall,
    handleHideIncomingCallBar,
    handleMuteIncomingRingtone,
    handleToggleCallMute,
    handleToggleCallCamera,
    handleExpandVideoFromCard,
    handleReconnectCallAudio,
    handleHangupCall,
    openThreadById,
    refreshCallDevices,
    refreshCameraDevices,
    handleSelectCallDevices,
    handleSelectCameraDevice,
  ]);

  const webAppTopSlot = useMemo(() => {
    if (!webAppInlineTopActive) return null;
    const showInlineCallBar = Boolean(
      hasNonIncomingActiveCall && !isVideoOverlayCurrentlyVisible,
    );
    const showInlineIncomingBar = Boolean(incomingCallBarVisible && callState.active);
    const hasInlineToast = Boolean(
      aiBackgroundBanner ||
        toastError ||
        (callNotice && !isLocked) ||
        (socialNotice && !isLocked) ||
        (scheduleAlertNotice && !isLocked),
    );
    if (!showInlineCallBar && !showInlineIncomingBar && !hasInlineToast) return null;
    return (
      <div
        className="flex shrink-0 flex-col gap-1.5 px-3 py-1.5"
        style={{
          background: "var(--bg-stage)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        {aiBackgroundBanner && <div className="-mx-3 -mt-1.5">{aiBackgroundBanner}</div>}
        {showInlineIncomingBar && callState.active && (
          <Suspense fallback={null}>
            <IncomingCallModal
              inline
              variant="inline"
              mode="minimized"
              active={callState.active}
              devices={callDevices}
              devicesLoading={callDevicesLoading}
              busy={callActionBusy}
              ringMuted
              onAnswer={(cid) => void handleAnswerCall(cid)}
              onDecline={(cid) => void handleDeclineCall(cid)}
              onMinimize={handleMinimizeIncomingCall}
              onExpand={handleExpandIncomingCall}
              onHideBar={handleHideIncomingCallBar}
              onMuteRingtone={handleMuteIncomingRingtone}
              onSelectThread={(partnerId) => openThreadById(partnerId)}
              onRefreshDevices={refreshCallDevices}
              onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
            />
          </Suspense>
        )}
        {showInlineCallBar && callState.active && (
          <Suspense fallback={null}>
            <ActiveCallBar
              inline
              variant="inline"
              active={callState.active}
              telemetry={callTelemetry}
              devices={callDevices}
              devicesLoading={callDevicesLoading}
              busy={callActionBusy}
              muteBusy={callMuteBusy}
              cameraBusy={callCameraBusy}
              hangupBusy={callHangupBusy}
              recordingActive={callRecordingActive}
              recordingBusy={callRecordingBusy}
              onToggleRecording={() => void handleToggleCallRecording()}
              captionsActive={callCaptionState.active}
              captionsBusy={callCaptionBusy}
              onToggleCaptions={() => void handleToggleCallCaptions()}
              localCameraStatus={localCameraStatus}
              onToggleMute={(nextMuted) => void handleToggleCallMute(nextMuted)}
              onToggleCamera={(nextEnabled) => void handleToggleCallCamera(nextEnabled)}
              onExpandVideo={handleExpandVideoFromCard}
              onReconnectAudio={() => void handleReconnectCallAudio()}
              onHangup={() => void handleHangupCall()}
              onSelectThread={(partnerId) => openThreadById(partnerId)}
              onRefreshDevices={refreshCallDevices}
              onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
              onDevicesPopoverChange={setActiveCallDevicesOpen}
            />
          </Suspense>
        )}
        {toastError && (
          <div
            role="alert"
            onClick={dismissToastError}
            title={t("notifyCloseTitle")}
            className="flex cursor-pointer items-center gap-2 rounded-xl bg-rose-600/95 px-3 py-1.5 text-xs text-white shadow transition hover:bg-rose-600"
          >
            <span className="min-w-0 flex-1 break-words">{toastError}</span>
            <X className="h-3.5 w-3.5 shrink-0 opacity-85" />
          </div>
        )}
        {callNotice && !isLocked && (
          <button
            type="button"
            onClick={dismissCallNotice}
            title={t("notifyCloseTitle")}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-1.5 text-left text-xs font-medium shadow transition hover:opacity-90"
            style={{
              background:
                callNotice.tone === "error"
                  ? "var(--danger-bg)"
                  : callNotice.tone === "warn"
                    ? "rgba(245, 158, 11, 0.16)"
                    : "var(--bg-panel-solid)",
              border:
                callNotice.tone === "warn"
                  ? "1px solid rgba(245, 158, 11, 0.45)"
                  : "1px solid var(--border-subtle)",
              color:
                callNotice.tone === "error"
                  ? "var(--danger-text)"
                  : callNotice.tone === "warn"
                    ? "var(--status-warn-text)"
                    : "var(--text-primary)",
            }}
          >
            {callState.active?.call_type === "DirectVideo" ? (
              <Video className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <Phone className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="min-w-0 flex-1 truncate">{callNotice.text}</span>
            <X className="h-3.5 w-3.5 shrink-0 opacity-70" />
          </button>
        )}
        {socialNotice && !isLocked && (
          <button
            type="button"
            onClick={dismissSocialNotice}
            title={t("notifyCloseTitle")}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-1.5 text-left text-xs font-medium shadow transition hover:opacity-90"
            style={{
              background:
                socialNotice.tone === "error" ? "var(--danger-bg)" : "var(--bg-panel-solid)",
              border:
                socialNotice.tone === "error"
                  ? "1px solid rgba(244, 63, 94, 0.45)"
                  : socialNotice.tone === "warn"
                    ? "1px solid rgba(245, 158, 11, 0.5)"
                    : socialNotice.tone === "success"
                      ? "1px solid rgba(16, 185, 129, 0.5)"
                      : "1px solid var(--border-subtle)",
              color: socialNotice.tone === "error" ? "var(--danger-text)" : "var(--text-primary)",
            }}
          >
            <UserCheck className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{socialNotice.text}</span>
            <X className="h-3.5 w-3.5 shrink-0 opacity-70" />
          </button>
        )}
        {scheduleAlertNotice && !isLocked && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-medium shadow"
            style={{
              background:
                scheduleAlertNotice.tone === "error"
                  ? "var(--danger-bg)"
                  : "rgba(245, 158, 11, 0.16)",
              border:
                scheduleAlertNotice.tone === "error"
                  ? "1px solid rgba(244, 63, 94, 0.45)"
                  : "1px solid rgba(245, 158, 11, 0.45)",
              color:
                scheduleAlertNotice.tone === "error"
                  ? "var(--danger-text)"
                  : "var(--status-warn-text)",
            }}
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{scheduleAlertNotice.text}</span>
            <button
              type="button"
              onClick={() => {
                dismissScheduleAlert();
                setScheduledInitialThreadId(null);
                setScheduledModalOpen(true);
              }}
              className="shrink-0 rounded-lg px-2 py-0.5 text-[11px] font-semibold underline-offset-2 hover:underline"
              style={{ background: "rgba(0,0,0,0.18)" }}
            >
              {t("schedReviewAttentionBtn")}
            </button>
            <button
              type="button"
              onClick={dismissScheduleAlert}
              className="shrink-0 rounded-md p-0.5 opacity-80 hover:opacity-100"
              title={t("notifyCloseTitle")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    );
  }, [
    webAppInlineTopActive,
    isLocked,
    callState.active,
    hasNonIncomingActiveCall,
    isVideoOverlayCurrentlyVisible,
    incomingCallBarVisible,
    callTelemetry,
    callDevices,
    callDevicesLoading,
    cameraDevices,
    selectedCameraId,
    callActionBusy,
    callMuteBusy,
    callCameraBusy,
    callHangupBusy,
    callRecordingActive,
    callRecordingBusy,
    handleToggleCallRecording,
    callCaptionState.active,
    callCaptionBusy,
    handleToggleCallCaptions,
    localCameraStatus,
    handleAnswerCall,
    handleDeclineCall,
    handleMinimizeIncomingCall,
    handleExpandIncomingCall,
    handleHideIncomingCallBar,
    handleMuteIncomingRingtone,
    handleToggleCallMute,
    handleToggleCallCamera,
    handleExpandVideoFromCard,
    handleReconnectCallAudio,
    handleHangupCall,
    openThreadById,
    refreshCallDevices,
    refreshCameraDevices,
    handleSelectCallDevices,
    handleSelectCameraDevice,
    toastError,
    dismissToastError,
    callNotice,
    dismissCallNotice,
    socialNotice,
    dismissSocialNotice,
    scheduleAlertNotice,
    dismissScheduleAlert,
    aiBackgroundBanner,
    t,
  ]);

  const renderTimelineEntry = useCallback(
    (meta: TimelineEntryMeta) => {
      if (!activeThread) return null;
      const {
        entry,
        firstMsg,
        lastMsg,
        showDate,
        showUnread,
        groupedWithPrev,
        groupedWithNext,
        dayKeyStr,
      } = meta;

      const dateDividerEl = showDate ? (
        <div
          data-no-copy="true"
          data-date-anchor={dayKeyStr}
          data-date-ts={String(firstMsg.ts)}
          className="my-2.5 flex select-none justify-center"
        >
          <button
            type="button"
            onClick={() => openDatePickerForTs(firstMsg.ts)}
            title={t("jumpToDateTitle")}
            className="rounded-full px-3 py-0.5 text-xs font-medium shadow-xs transition hover:opacity-85"
            style={{ background: "var(--pill-bg)", color: "var(--pill-text)" }}
          >
            {formatDayLabel(firstMsg.ts, lang)}
          </button>
        </div>
      ) : null;

      const unreadDividerEl = showUnread ? (
        <div
          id="unread-divider"
          data-no-copy="true"
          className="my-3 flex select-none items-center gap-3 rounded-xl px-3 py-1.5"
          style={{ background: "var(--unread-band-bg)" }}
        >
          <div
            className="h-[2px] flex-1 rounded-full"
            style={{
              background: "linear-gradient(90deg, transparent, var(--unread-line))",
            }}
          />
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-[12.5px] font-bold tracking-[0.01em] shadow-sm"
            style={{
              background: "var(--unread-pill-bg)",
              color: "var(--unread-pill-text)",
              border: "1px solid var(--unread-pill-border)",
            }}
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ background: "currentColor" }}
            />
            <span>{t("unreadDivider", { count: unreadDividerCount })}</span>
          </span>
          {aiConfig?.enabled && !relayCfg?.enabled && (
            <AiUnreadSummaryButton
              threadId={activeThread.id}
              onSummarize={(tid) => void handleSummarizeUnread(tid)}
            />
          )}
          <div
            className="h-[2px] flex-1 rounded-full"
            style={{
              background: "linear-gradient(90deg, var(--unread-line), transparent)",
            }}
          />
        </div>
      ) : null;

      if (entry.kind === "album") {
        const albumHighlight =
          highlightedId && entry.messages.some((m) => m.msg_id === highlightedId)
            ? highlightedId
            : inChatActiveMatchId &&
                entry.messages.some((m) => m.msg_id === inChatActiveMatchId)
              ? inChatActiveMatchId
              : null;
        return (
          <>
            {dateDividerEl}
            {unreadDividerEl}
            <PhotoAlbumBubble
              messages={entry.messages}
              threadKind={activeThread.kind}
              groupedWithPrev={groupedWithPrev}
              groupedWithNext={groupedWithNext}
              highlightedMsgId={albumHighlight}
              isSeen={
                lastMsg.is_outgoing &&
                !lastMsg.is_recalled &&
                !lastMsg.send_status &&
                (activeThread.kind === "cloud" ||
                  (activeThread.peer_read_ts ?? 0) >= lastMsg.ts)
              }
              senderAvatar={avatarByUserId.get(firstMsg.sender_id)}
              currentUserId={myProfile?.uid}
              peerId={activeThread.kind === "direct" ? activeThread.id : undefined}
              peerTitle={
                activeThread.kind === "direct"
                  ? formatDisplayNameWithOriginal(
                      activeThread.title,
                      activeThread.alias,
                      activeThread.original_name,
                    ).primary || activeThread.title
                  : undefined
              }
              peerAvatar={activeThread.kind === "direct" ? activeThread.avatar : undefined}
              mentionMembers={messageMentionCandidates}
              contactCardCandidates={contactCardCandidates}
              aliasByUid={aliasByUid}
              selectMode={selectMode}
              selectedMsgIds={selectedMsgIds}
              timeUndoMsgSecs={shareFileLimits.time_undomsg_secs}
              onToggleSelect={handleToggleSelectMsg}
              onStartSelect={handleStartSelect}
              onTogglePin={canPinInActiveThread ? handleTogglePinMessage : undefined}
              onReply={handleReplyMessage}
              onReact={handleReactMessage}
              onTapReaction={handleTapReaction}
              onRemoveReactions={handleRemoveReactions}
              onRecall={handleRecallMessage}
              onDeleteLocal={handleDeleteLocalMessage}
              onDeleteForEveryone={handleDeleteForEveryone}
              canDeleteForEveryone={activeThread.kind === "group" && canManageActivePolls}
              onOpenImage={openLightboxForUrl}
              onOpenProfile={handleOpenProfileModal}
              onForward={handleForwardSingle}
              onCreateMeme={handleOpenMeme}
              onSaveFile={handleSaveRemoteFile}
              onCopyError={showError}
            />
          </>
        );
      }

      const m = withPinActivityPreview(entry.msg, activeThread);
      return (
        <>
          {dateDividerEl}
          {unreadDividerEl}
          <MessageBubble
            msg={m}
            threadKind={activeThread.kind}
            groupedWithPrev={groupedWithPrev}
            groupedWithNext={groupedWithNext}
            highlighted={highlightedId === m.msg_id || inChatActiveMatchId === m.msg_id}
            isSeen={
              m.is_outgoing &&
              !m.is_recalled &&
              !m.send_status &&
              (activeThread.kind === "cloud" || (activeThread.peer_read_ts ?? 0) >= m.ts)
            }
            senderAvatar={avatarByUserId.get(m.sender_id)}
            peerId={activeThread.kind === "direct" ? activeThread.id : undefined}
            peerTitle={
              activeThread.kind === "direct"
                ? formatDisplayNameWithOriginal(
                    activeThread.title,
                    activeThread.alias,
                    activeThread.original_name,
                  ).primary || activeThread.title
                : undefined
            }
            peerAvatar={activeThread.kind === "direct" ? activeThread.avatar : undefined}
            translation={translationsByMsg[m.msg_id]}
            replaceWithTranslation={Boolean(activeThreadLang)}
            replyCount={replyGraph.repliesByRoot[m.msg_id]?.length ?? 0}
            quotedMessage={m.quote?.msg_id ? replyGraph.byId.get(m.quote.msg_id) ?? null : null}
            highlightQuery={inChatSearchOpen ? inChatSearchQuery : ""}
            selectMode={selectMode}
            selected={selectedMsgIds.has(m.msg_id)}
            onToggleSelect={handleToggleSelectMsg}
            onStartSelect={handleStartSelect}
            onTogglePin={canPinInActiveThread ? handleTogglePinMessage : undefined}
            onReply={handleReplyMessage}
            onReact={handleReactMessage}
            onTapReaction={handleTapReaction}
            onRemoveReactions={handleRemoveReactions}
            onRecall={handleRecallMessage}
            onDeleteLocal={handleDeleteLocalMessage}
            onDeleteForEveryone={handleDeleteForEveryone}
            canDeleteForEveryone={activeThread.kind === "group" && canManageActivePolls}
            timeUndoMsgSecs={shareFileLimits.time_undomsg_secs}
            onJumpToMsg={handleJumpToMsgVoid}
            onOpenImage={openLightboxForUrl}
            onOpenVideoPip={handleOpenMediaVideoPip}
            onOpenProfile={handleOpenProfileModal}
            onOpenContactCardChat={handleOpenContactCardChat}
            onLookupPhone={handleLookupContactCardPhone}
            contactCardCandidates={contactCardCandidates}
            mentionMembers={messageMentionCandidates}
            onForward={handleForwardSingle}
            onPinToBulletinBoard={handlePinMessageToBulletinBoard}
            onSendToMiniApp={handleForwardMessageToMiniApp}
            onOpenMiniAppCard={handleOpenMiniAppFromCard}
            onCreateMeme={handleOpenMeme}
            onTranslate={handleTranslateSingle}
            onSpeak={handleSpeakMessage}
            onHideTranslation={handleHideTranslation}
            onOpenThread={handleOpenReplyThread}
            onRetrySend={handleRetryFailedMessage}
            onDiscardFailed={handleDiscardFailedMessage}
            discardDisabled={activeAttachmentUploadIds.has(m.msg_id)}
            onSaveFile={handleSaveRemoteFile}
            onOpenSavedFile={handleOpenSavedMessageFile}
            onRevealSavedFile={handleRevealSavedMessageFile}
            onOpenExternal={handleOpenExternalUrl}
            onOpenGroupInviteLink={handleOpenGroupInviteLink}
            onReminderRsvp={handleReminderRsvp}
            onCopyError={showError}
            onShowNotice={showSocialNotice}
            onVotePoll={handleVotePoll}
            onAddPollOption={handleAddPollOption}
            onLockPoll={handleLockPoll}
            onRefreshPoll={handleRefreshPoll}
            currentUserId={myProfile?.uid}
            canManagePolls={canManageActivePolls}
            connectionStatus={connStatus}
            onStartVoiceCall={handleStartVoiceCall}
            callDisabledReason={activeCallCheck.disabledReason}
            blockedStickerRule={matchBlockedStickerRule(m, blockedStickersCfg.rules)}
            blockedStickerMode={blockedStickersCfg.mode}
            recalledDisplayMode={recalledDisplayMode}
            onBlockSticker={handleBlockSticker}
            onUnblockSticker={handleUnblockSticker}
            onOpenStickerPack={handleOpenStickerPack}
            aliasByUid={aliasByUid}
            onOpenQuickVietQr={setQuickVietQrTransfer}
          />
        </>
      );
    },
    [
      activeThread,
      handleOpenStickerPack,
      openDatePickerForTs,
      t,
      lang,
      unreadDividerCount,
      aiConfig?.enabled,
      relayCfg?.enabled,
      handleSummarizeUnread,
      highlightedId,
      inChatActiveMatchId,
      avatarByUserId,
      selectMode,
      selectedMsgIds,
      handleToggleSelectMsg,
      handleStartSelect,
      handleTogglePinMessage,
      handleReplyMessage,
      handleReactMessage,
      handleTapReaction,
      handleRemoveReactions,
      handleRecallMessage,
      handleDeleteLocalMessage,
      handleDeleteForEveryone,
      shareFileLimits.time_undomsg_secs,
      openLightboxForUrl,
      handleOpenProfileModal,
      handleForwardSingle,
      handleOpenMeme,
      handleOpenMiniAppFromCard,
      handleSaveRemoteFile,
      handleOpenSavedMessageFile,
      handleRevealSavedMessageFile,
      showError,
      showSocialNotice,
      translationsByMsg,
      activeThreadLang,
      replyGraph.byId,
      replyGraph.repliesByRoot,
      inChatSearchOpen,
      inChatSearchQuery,
      handleJumpToMsgVoid,
      handleOpenMediaVideoPip,
      handleOpenContactCardChat,
      handleLookupContactCardPhone,
      contactCardCandidates,
      messageMentionCandidates,
      handleTranslateSingle,
      handleHideTranslation,
      handleOpenReplyThread,
      handleRetryFailedMessage,
      handleDiscardFailedMessage,
      activeAttachmentUploadIds,
      handleOpenExternalUrl,
      handleOpenGroupInviteLink,
      handleReminderRsvp,
      handleVotePoll,
      handleAddPollOption,
      handleLockPoll,
      handleRefreshPoll,
      myProfile?.uid,
      canManageActivePolls,
      canPinInActiveThread,
      connStatus,
      handleStartVoiceCall,
      activeCallCheck.disabledReason,
      blockedStickersCfg.rules,
      blockedStickersCfg.mode,
      recalledDisplayMode,
      handleBlockSticker,
      handleUnblockSticker,
      aliasByUid,
    ],
  );

  const utilityModals = (
    <>
      {findUserOpen && (
        <Suspense fallback={null}>
          <FindUserModal
            open={findUserOpen}
            isLocked={effectiveLocked}
            initialPhone={findUserInitialPhone}
            threads={threads}
            onClose={() => {
              setFindUserOpen(false);
              setFindUserInitialPhone("");
            }}
            onOpenProfile={(profile) => {
              setProfileInitial(profile);
              setProfileUid(profile.uid);
            }}
            onStartChat={handleStartChatFromProfile}
            onSelectThread={(thread) => {
              selectAndRevealThread(thread.id);
              if (layout.mode === "single") setMobilePane("chat");
            }}
            onRequestUnlockHiddenThread={handleRequestOpenHiddenThread}
            onRelationshipChanged={handleRelationshipChanged}
          />
        </Suspense>
      )}

      {authed && friendRequestsOpen && (
        <Suspense fallback={null}>
          <FriendRequestsModal
            open={friendRequestsOpen}
            isLocked={effectiveLocked}
            onClose={() => setFriendRequestsOpen(false)}
            onOpenProfile={(uid) => {
              setProfileInitial(null);
              setProfileUid(uid);
            }}
            onStartChat={handleStartChatFromFriendRequest}
            onChanged={(receivedCount) => {
              const prevCount = pendingFriendRequestsCountRef.current;
              setPendingFriendRequestsCount(receivedCount);
              if (receivedCount < prevCount) {
                void refreshThreadsSilently();
              }
            }}
          />
        </Suspense>
      )}

      {authed && createGroupOpen && (
        <Suspense fallback={null}>
          <CreateGroupModal
            open={createGroupOpen}
            isLocked={effectiveLocked}
            myUid={myProfile?.uid}
            candidates={createGroupCandidates}
            defaultCountryCode={lang === "ko" ? "82" : "84"}
            onFindUserByPhone={(phone, countryCode) => bridge.findUserByPhone(phone, countryCode)}
            onCreateGroup={(payload) => bridge.groupCreate(payload)}
            onCreated={handleGroupCreated}
            onClose={() => setCreateGroupOpen(false)}
            labels={createGroupLabels}
          />
        </Suspense>
      )}

      {folderModalOpen && (
        <Suspense fallback={null}>
          <FolderEditorModal
            open={folderModalOpen}
            isLocked={effectiveLocked}
            folders={customFolders}
            threads={nonHiddenThreads}
            initialEditingFolder={editingFolder}
            onClose={() => {
              setFolderModalOpen(false);
              setEditingFolder(null);
            }}
            onSaveFolder={async (targetFolder) => {
              const updated = await bridge.saveChatFolder(targetFolder);
              setCustomFolders(updated);
            }}
            onDeleteFolder={async (folderId) => {
              const updated = await bridge.deleteChatFolder(folderId);
              setCustomFolders(updated);
              if (folder === `custom:${folderId}`) {
                setFolder("priority");
              }
            }}
            onReorderFolders={async (orderedIds) => {
              const updated = await bridge.reorderChatFolders(orderedIds);
              setCustomFolders(updated);
            }}
            onSyncRemoteLabels={async () => {
              const updated = await bridge.syncRemoteLabelFolders();
              setCustomFolders(updated);
              return updated.filter((f) => Boolean(f.remote_label_id)).length;
            }}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            authed={authed}
            isLocked={effectiveLocked}
            initialTab={settingsInitialTab}
            myProfile={myProfile}
            connStatus={connStatus}
            initialPhoneSyncStatus={phoneSyncStatus}
            initialPhoneRelinkProgress={phoneRelinkProgress}
            onOpenMyProfile={() => {
              if (myProfile?.uid) setProfileUid(myProfile.uid);
            }}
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
            theme={theme}
            systemTheme={systemTheme}
            onFollowSystemChange={setFollowSystem}
            onThemeChange={setTheme}
            fontSize={fontSize}
            onFontSizeChange={setFontSize}
            density={density}
            onDensityChange={setDensity}
            standaloneMediaViewer={standaloneMediaViewer}
            onStandaloneMediaViewerChange={handleStandaloneMediaViewerChange}
            showBirthdayReminders={showBirthdayReminders}
            onShowBirthdayRemindersChange={(next) => {
              setShowBirthdayReminders(next);
              try {
                localStorage.setItem("teza.showBirthdayReminders", next ? "1" : "0");
              } catch {
              }
            }}
            sendOnEnter={sendOnEnter}
            onSendOnEnterChange={setSendOnEnter}
            stickerSuggestEnabled={stickerSuggestEnabled}
            onStickerSuggestEnabledChange={setStickerSuggestEnabled}
            notifyPrefs={notifyPrefs}
            onNotifyPrefsChange={setNotifyPrefs}
            onTestSound={() => playMessageSound(true)}
            onTestNotification={() => {
              const candidates = nonHiddenThreads.filter((th) => th.kind !== "cloud");
              const pool = candidates.length > 0 ? candidates : nonHiddenThreads;
              const idx = testNotifySampleSeqRef.current;
              testNotifySampleSeqRef.current += 1;
              const sampleThread = pool.length > 0 ? pool[idx % pool.length] : undefined;
              const syntheticSlot = (idx % Math.max(1, notifyPrefs.maxVisible)) + 1;
              const fallbackThreadId = sampleThread?.id || `preview-thread-${syntheticSlot}`;
              const fallbackTitle = sampleThread?.title || `Teza #${syntheticSlot}`;
              const sampleMsg: MessageDto = {
                msg_id: `preview-${Date.now()}-${idx}`,
                thread_id: fallbackThreadId,
                sender_id: fallbackThreadId,
                sender_name: sampleThread?.kind === "group" ? "" : fallbackTitle,
                text: t("notifySampleText"),
                msg_type: "chat.text",
                ts: Date.now(),
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: null,
                reactions: [],
                attachment_url: null,
                attachment_name: null,
              };
              const { title, body } = formatNotificationContent({
                msg: sampleMsg,
                thread: sampleThread,
                previewMode: notifyPrefs.previewMode,
              });
              triggerNotifyPopup(
                {
                  thread_id: sampleMsg.thread_id,
                  title,
                  body,
                  avatar: sampleThread?.avatar || "",
                  theme,
                  position: notifyPrefs.position,
                  duration_ms: notifyPrefs.durationSec * 1000,
                  msg_id: sampleMsg.msg_id,
                },
                { forceDesktopPopup: true },
              );
            }}
            onTestInAppNotification={() => {
              const candidates = nonHiddenThreads.filter(
                (th) => th.kind !== "cloud" && th.id !== selectedId,
              );
              const pool = candidates.length > 0 ? candidates : nonHiddenThreads;
              const idx = testNotifySampleSeqRef.current;
              testNotifySampleSeqRef.current += 1;
              const sampleThread = pool.length > 0 ? pool[idx % pool.length] : undefined;
              const syntheticSlot = (idx % Math.max(1, notifyPrefs.maxVisible)) + 1;
              const fallbackThreadId = sampleThread?.id || `preview-inapp-${syntheticSlot}`;
              const fallbackTitle = sampleThread?.title || `Teza #${syntheticSlot}`;
              const sampleMsg: MessageDto = {
                msg_id: `preview-inapp-${Date.now()}-${idx}`,
                thread_id: fallbackThreadId,
                sender_id: fallbackThreadId,
                sender_name: sampleThread?.kind === "group" ? "" : fallbackTitle,
                text: t("notifySampleText"),
                msg_type: "chat.text",
                ts: Date.now(),
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: null,
                reactions: [],
                attachment_url: null,
                attachment_name: null,
              };
              const { title, body } = formatNotificationContent({
                msg: sampleMsg,
                thread: sampleThread,
                previewMode: notifyPrefs.previewMode,
              });
              enqueueInAppNotifyToast({
                thread_id: sampleMsg.thread_id,
                title,
                body,
                avatar: sampleThread?.avatar || "",
                theme,
                position: notifyPrefs.position,
                duration_ms: notifyPrefs.durationSec * 1000,
                msg_id: sampleMsg.msg_id,
              });
            }}
            closeToTray={closeToTray}
            onCloseToTrayChange={setCloseToTray}
            customFoldersCount={customFolders.length}
            customFolders={customFolders}
            onTtsConfigChange={(cfg) => {
              ttsConfigRef.current = cfg;
              ttsPlayer.setCachedConfig(cfg);
            }}
            hiddenBuiltInFolders={hiddenBuiltInFolders}
            onToggleBuiltInFolder={handleToggleBuiltInFolder}
            railDisplayMode={railDisplayMode}
            onRailDisplayModeChange={(mode) => {
              setRailDisplayMode(mode);
              localStorage.setItem("teza.railDisplayMode", mode);
            }}
            onOpenFoldersModal={() => {
              setEditingFolder(null);
              setFolderModalOpen(true);
            }}
            quickMessagesCount={quickMessages.length}
            onOpenQuickMessages={() => setQuickMessagesModalOpen(true)}
            webAppsCfg={webAppsCfg}
            onWebAppsCfgChange={handleWebAppsCfgChange}
            onOpenWebApp={handleActivateWebApp}
            passcodeCfg={passcodeCfg}
            onUpdatePasscode={handleUpdatePasscode}
            onLockNow={() => {
              if (passcodeCfg.enabled) setIsLocked(true);
            }}
            hasHiddenPin={hasHiddenPin}
            hiddenThreadsCount={hiddenThreads.length}
            onOpenHiddenChats={() => {
              if (hasHiddenPin) {
                setHiddenPinModal({ mode: "unlock", targetThread: null });
              } else {
                setHiddenListUnlocked(true);
              }
            }}
            onOpenSetupHiddenPin={() => setHiddenPinModal({ mode: "setup", targetThread: null })}
            onOpenChangeHiddenPin={() => setHiddenPinModal({ mode: "change" })}
            onResetHiddenPin={handleResetHiddenPin}
            translateCfg={translateCfg}
            onOpenTranslateModal={() => setTranslateModalOpen(true)}
            threads={nonHiddenThreads}
            aiConfig={aiConfig}
            onAiConfigChange={(cfg) => {
              aiConfigRef.current = cfg;
              setAiConfig(cfg);
            }}
            onOpenAiChat={handleOpenAiChat}
            onProbeAntigravity={handleProbeAntigravity}
            onInstallAntigravity={handleInstallAntigravity}
            onAntigravityLogin={handleAntigravityLogin}
            onSubscribeAntigravityInstallProgress={handleSubscribeAntigravityProgress}
            emergencyStopping={aiEmergencyStopping}
            onEmergencyStop={handleAiEmergencyStop}
            blockedStickersConfig={blockedStickersCfg}
            onBlockedStickerModeChange={handleBlockedStickerModeChange}
            onUnblockStickerRule={handleUnblockSticker}
            onClearBlockedStickers={handleClearBlockedStickers}
            recalledDisplayMode={recalledDisplayMode}
            onRecalledDisplayModeChange={handleRecalledDisplayModeChange}
            showTezaAiCard={showTezaAiCard}
            onToggleShowTezaAiCard={handleToggleShowTezaAiCard}
            relayCfg={relayCfg}
            onRelaySaved={(cfg) => {
              applyRelaySummary(cfg);
              updateCheckFailuresRef.current = 0;
              void checkForUpdates(true);
              if (!authed) {
                void refreshQr();
              }
            }}
            focusRelay={focusRelaySettings}
            focusPasscode={focusPasscodeSettings}
            callDevices={callDevices}
            callDevicesLoading={callDevicesLoading}
            onRefreshCallDevices={refreshCallDevices}
            onSelectCallDevices={handleSelectCallDevices}
            appVersion={appVersion}
            availableUpdate={availableUpdate}
            onOpenUpdateModal={() => setUpdateModalOpen(true)}
            onOpenLocalHistoryBackup={(tab) => setLocalBackupModalState({ open: true, tab })}
            onOpenMediaHub={(tid) => {
              setMediaHubInitialThreadId(tid ?? null);
              setMediaHubOpen(true);
            }}
            sendTyping={sendTyping}
            showTyping={showTyping}
            onToggleTyping={setTypingEnabled}
            shareTezaPresence={shareTezaPresence}
            onToggleShareTezaPresence={handleToggleShareTezaPresence}
            onClose={() => {
              setSettingsOpen(false);
              setFocusRelaySettings(false);
              setFocusPasscodeSettings(false);
            }}
          />
        </Suspense>
      )}

      {localBackupModalState.open && (
        <Suspense fallback={null}>
          <LocalHistoryBackupModal
            open={localBackupModalState.open}
            isLocked={effectiveLocked}
            initialTab={localBackupModalState.tab}
            activeThread={
              activeThread ? { id: activeThread.id, title: activeThread.title } : null
            }
            onClose={() => setLocalBackupModalState((prev) => ({ ...prev, open: false }))}
          />
        </Suspense>
      )}

      {updateModalOpen && (
        <Suspense fallback={null}>
          <UpdateModal
            open={updateModalOpen}
            isLocked={effectiveLocked}
            currentVersion={appVersion}
            availableUpdate={availableUpdate}
            checking={checkingUpdate}
            errorText={updateError}
            lastCheckedAt={lastUpdateCheckAt}
            installing={updateInstalling}
            progress={updateInstallProgress}
            error={updateInstallError}
            onInstall={handleStartAppUpdateInstall}
            onCheckNow={() => checkForUpdates(false)}
            onClose={() => {
              if (!updateInstallingRef.current) {
                setUpdateModalOpen(false);
              }
            }}
          />
        </Suspense>
      )}

      {whatsNewEntry && !effectiveLocked && (
        <Suspense fallback={null}>
          <WhatsNewModal
            entry={whatsNewEntry}
            isLocked={effectiveLocked}
            onClose={() => {
              markWhatsNewSeen(whatsNewEntry.version);
              setWhatsNewEntry(null);
            }}
          />
        </Suspense>
      )}

      {translateModalOpen && (
        <Suspense fallback={null}>
          <TranslateSettingsModal
            open={translateModalOpen}
            isLocked={effectiveLocked}
            config={translateCfg}
            aiConfig={aiConfig}
            relayEnabled={Boolean(relayCfg?.enabled)}
            onOpenAiTranslateSetup={() => {
              setTranslateModalOpen(false);
              pendingTranslateActionRef.current = null;
              setAiTranslateSetupOpen(true);
            }}
            onOpenAiSettings={() => {
              setTranslateModalOpen(false);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onClose={() => setTranslateModalOpen(false)}
            onSaved={applyTranslationConfig}
            onCacheCleared={clearTranslationCache}
          />
        </Suspense>
      )}
      {aiTranslateSetupOpen && (
        <Suspense fallback={null}>
          <AiTranslateSetupModal
            open={aiTranslateSetupOpen}
            isLocked={effectiveLocked}
            aiConfig={aiConfig}
            relayEnabled={Boolean(relayCfg?.enabled)}
            onProbeAntigravity={handleProbeAntigravity}
            onInstallAntigravity={handleInstallAntigravity}
            onAntigravityLogin={handleAntigravityLogin}
            onSubscribeAntigravityInstallProgress={handleSubscribeAntigravityProgress}
            onEnableAiConfig={handleAiQuickSwitchConfig}
            onReady={handleAiTranslateSetupReady}
            onOpenDeepLSettings={() => {
              pendingTranslateActionRef.current = null;
              setAiTranslateSetupOpen(false);
              setTranslateModalOpen(true);
            }}
            onOpenFullAiSettings={() => {
              pendingTranslateActionRef.current = null;
              setAiTranslateSetupOpen(false);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onClose={() => {
              pendingTranslateActionRef.current = null;
              setAiTranslateSetupOpen(false);
            }}
          />
        </Suspense>
      )}
      {authed && scheduledModalOpen && (
        <Suspense fallback={null}>
          <ScheduledMessagesModal
            open={scheduledModalOpen}
            isLocked={effectiveLocked}
            aiSetupOpen={aiTranslateSetupOpen || translateModalOpen || settingsOpen}
            threads={nonHiddenThreads}
            customFolders={customFolders}
            schedules={schedules}
            loading={schedulesLoading}
            initialThreadId={scheduledInitialThreadId}
            initialSendAtTs={scheduledInitialSendAtTs}
            initialPromptContext={scheduledInitialPromptContext}
            onClose={() => {
              setScheduledModalOpen(false);
              setScheduledInitialSendAtTs(null);
              setScheduledInitialPromptContext(null);
            }}
            onRefresh={refreshSchedules}
            onCreate={async (input) => {
              const created = await bridge.scheduleCreate(input);
              await refreshSchedules();
              return created;
            }}
            onCreateBatch={async (input) => {
              const created = await bridge.scheduleCreateBatch(input);
              await refreshSchedules();
              return created;
            }}
            onUpdate={async (id, input) => {
              const updated = await bridge.scheduleUpdate(id, input);
              await refreshSchedules();
              return updated;
            }}
            onCancel={async (id) => {
              const ok = await bridge.scheduleCancel(id);
              await refreshSchedules();
              return ok;
            }}
            onCancelBatch={async (batchId) => {
              const count = await bridge.scheduleCancelBatch(batchId);
              await refreshSchedules();
              return count;
            }}
            onDelete={async (id) => {
              const ok = await bridge.scheduleDelete(id);
              await refreshSchedules();
              return ok;
            }}
            onDeleteBatch={async (batchId) => {
              const count = await bridge.scheduleDeleteBatch(batchId);
              await refreshSchedules();
              return count;
            }}
            onSendNow={async (id) => {
              const updated = await bridge.scheduleSendNow(id);
              await refreshSchedules();
              return updated;
            }}
            onOpenAiSetup={() => {
              setAiComposeModalState(null);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
          />
        </Suspense>
      )}
      <HiddenChatPinModal
        open={Boolean(hiddenPinModal)}
        mode={hiddenPinModal?.mode ?? "setup"}
        targetThread={hiddenPinModal?.targetThread ?? null}
        onClose={() => setHiddenPinModal(null)}
        onSubmitSetup={handleSubmitSetupHiddenPin}
        onSubmitChange={handleSubmitChangeHiddenPin}
        onSubmitUnlock={handleSubmitUnlockHiddenPin}
      />
    </>
  );

  if (authChecking) {
    return (
      <div
        className="relative z-10 flex h-full w-full flex-col items-center justify-center gap-3 text-sm"
        style={{ background: "var(--bg-stage)", color: "var(--text-secondary)" }}
      >
        <RefreshCw className="h-6 w-6 animate-spin" style={{ color: "var(--accent)" }} />
        <span>{t("authCheckingSession")}</span>
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="relative z-10 flex h-full w-full flex-col">
        {showUpdateBanner && availableUpdate && (
          <UpdateBanner
            availableUpdate={availableUpdate}
            onOpenUpdateModal={() => setUpdateModalOpen(true)}
            onDismiss={handleDismissUpdateBanner}
          />
        )}
        <div className="min-h-0 flex-1">
          <QrLoginModal
            qrSvg={qrSvg}
            statusText={qrStatus}
            errorText={qrError}
            qrTimeoutSec={qrTimeoutSec}
            qrIssuedAtMs={qrIssuedAtMs}
            refreshing={qrRefreshing}
            relayCfg={relayCfg}
            onOpenRelaySettings={() => {
              setFocusRelaySettings(true);
              setSettingsOpen(true);
            }}
            onRefresh={() => void refreshQr()}
            onEnterDemo={() => setAuthed(true)}
          />
        </div>
        {utilityModals}
      </div>
    );
  }

  return (
    <TezaPresenceProvider getPeerStatus={getTezaPeerStatus}>
    <div className={`relative flex h-full w-full overflow-hidden ${buzzShaking ? "buzz-shaking" : ""}`}>
      <div ref={appShellRef} className="relative flex h-full w-full min-w-0 flex-1 flex-col overflow-hidden">
      {!isPopoutMode && showUpdateBanner && availableUpdate && (
        <UpdateBanner
          availableUpdate={availableUpdate}
          onOpenUpdateModal={() => setUpdateModalOpen(true)}
          onDismiss={handleDismissUpdateBanner}
        />
      )}
      <div className="relative flex min-h-0 w-full flex-1 overflow-hidden">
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
            const cloudId = threads.find((t) => t.kind === "cloud")?.id || "cloud-me";
            openThreadById(cloudId);
          }}
          onOpenMediaHub={() => {
            setMediaHubInitialThreadId(null);
            setMediaHubOpen(true);
          }}
          onOpenContacts={handleOpenContacts}
          onOpenAiChat={handleOpenAiChat}
          onOpenScheduledMessages={() => {
            setScheduledInitialThreadId(selectedId);
            setScheduledModalOpen(true);
          }}
          onOpenArchived={() => {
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
            setCategoryDropdownOpen(false);
            handleRailFolderClick(folderId as FolderFilter);
          }}
          onOpenContacts={handleOpenContacts}
          onOpenAiChat={handleOpenAiChat}
          onOpenAppsHub={() => {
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

      {!isPopoutMode && activeWebApp ? (
        <Suspense fallback={webAppStageFallback}>
          <WebAppWorkspace
            app={activeWebApp}
            suspended={webappSuspended}
            topSlot={webAppTopSlot}
            allEmbeddedApps={embeddedWebApps}
            onSelectApp={handleActivateWebApp}
            onBackToHub={() => {
              void bridge.webappHideAll();
              setActiveWebAppId(null);
              setWebAppHubOpen(true);
            }}
            onCloseToChat={leaveWebApps}
            onOpenExternal={(url) => void bridge.openExternalUrl(url).catch(showError)}
            onError={showError}
          />
        </Suspense>
      ) : miniAppFullVisible ? (
        <div className="flex min-w-0 flex-1 flex-col">
          {fallbackInlineCallBar}
          <Suspense fallback={webAppStageFallback}>
            <MiniAppSidePanel
            open
            fullMode
            isLocked={effectiveLocked}
            theme={theme}
            activeThread={
              activeThread
                ? {
                    threadId: activeThread.id,
                    title: activeThread.title,
                    kind: activeThread.kind,
                  }
                : null
            }
            personalApps={miniApps}
            groupActiveApps={activeGroupApprovedMiniApps}
            session={activeMiniAppSession}
            loading={miniAppSessionLoading}
            error={miniAppSessionError}
            permissions={activeMiniAppPermissions}
            forwardedEvent={forwardedToMiniApp}
            groupDbEvent={groupDbUpdateForMiniApp}
            onSelectApp={(appId, opts) =>
              void openMiniAppWithPermissionCheck({
                appId,
                mode: "full",
                groupId: opts?.groupId ?? null,
              })
            }
            onReloadSession={handleReloadMiniAppSession}
            onToggleFullMode={() => setMiniAppFullMode(false)}
            onOpenHub={() => {
              setMiniAppFullMode(false);
              setWebAppHubOpen(true);
            }}
            onClose={handleCloseMiniAppSidePanel}
            onForwardedConsumed={handleForwardedMiniAppConsumed}
            onSetPermission={handleSetMiniAppPermission}
            onPermissionRequired={handleMiniAppPermissionRequired}
            onRpcError={showError}
          />
          </Suspense>
        </div>
      ) : webAppHubOpen ? (
        <Suspense fallback={webAppStageFallback}>
          <WebAppHub
            config={webAppsCfg}
            lastActiveId={lastOpenedWebAppId}
            topSlot={
              <>
                {fallbackInlineCallBar}
                {aiBackgroundBanner}
              </>
            }
            miniApps={miniApps}
            miniAppsLoading={miniAppsLoading}
            activeMiniAppId={activeMiniAppSession?.app_id ?? null}
            activeGroupId={activeThread?.kind === "group" ? activeThread.id : null}
            activeGroupTitle={activeThread?.kind === "group" ? activeThread.title : null}
            activeGroupApprovedAppIds={activeGroupApprovedMiniApps.map((b) => b.app_id)}
            groupTargets={miniAppGroupTargets}
            canBuildWithAi={Boolean(aiConfig?.enabled)}
            onChangeConfig={handleWebAppsCfgChange}
            onLaunch={handleActivateWebApp}
            onOpenExternal={(url) => void bridge.openExternalUrl(url).catch(showError)}
            onRefreshMiniApps={() => void refreshMiniApps()}
            onLaunchMiniApp={(appId, mode) =>
              void openMiniAppWithPermissionCheck({
                appId,
                mode,
                groupId:
                  activeThread?.kind === "group" &&
                  miniApps.find((m) => m.app_id === appId)?.scope === "group"
                    ? activeThread.id
                    : null,
              })
            }
            onActivateGroupBuiltinMiniApp={handleActivateGroupBuiltinFromHub}
            onToggleMiniAppEnabled={handleToggleMiniAppEnabled}
            onUninstallMiniApp={handleUninstallMiniApp}
            onInstallLocalMiniApp={handleInstallLocalMiniApp}
            onExportSkillMd={handleExportSkillMd}
            onInspectMiniAppPermissions={(manifest, sha256) =>
              setMiniAppPermModal({
                manifest,
                requestedPermissions: manifest.permissions,
                sha256,
                threadId: selectedIdRef.current || null,
                threadTitle: activeThread?.title ?? null,
              })
            }
            onProbeGroupAdminRole={handleProbeGroupAdminRole}
            onStoreAppInstalled={handleStoreAppInstalled}
            onBuildMiniAppWithAi={() => handleQuickBuildMiniAppWithAi()}
            onForkMiniAppWithAi={(app) =>
              handleForkMiniAppWithAi({
                appId: app.app_id,
                name: app.manifest.name,
                version: app.version,
                groupId:
                  activeThread?.kind === "group" && app.scope === "group"
                    ? activeThread.id
                    : undefined,
                groupTitle:
                  activeThread?.kind === "group" && app.scope === "group"
                    ? activeThread.title
                    : undefined,
              })
            }
            onOpenQuickBuilder={() =>
              setMiniAppQuickBuilderCtx({
                open: true,
                groupId: activeThread?.kind === "group" ? activeThread.id : null,
                groupTitle: activeThread?.kind === "group" ? activeThread.title : null,
              })
            }
            onCloseToChat={() => {
              setWebAppHubOpen(false);
              if (!selectedIdRef.current) {
                setMobilePane("list");
              }
            }}
          />
        </Suspense>
      ) : contactsOpen ? (
        <div className="flex min-w-0 flex-1 flex-col">
          {fallbackInlineCallBar}
          <Suspense fallback={webAppStageFallback}>
            <ContactsView
            threads={threads}
            onlineByUid={effectiveOnlineByUid}
            pendingFriendRequestsCount={pendingFriendRequestsCount}
            onOpenChatWithUser={(uid, name, avatar) => {
              setContactsOpen(false);
              leaveWebApps();
              openDirectChatThread(uid, name || uid, avatar || "");
            }}
            onOpenThread={(threadId) => {
              setContactsOpen(false);
              openThreadById(threadId);
            }}
            onOpenProfile={(uid) => {
              setProfileInitial(null);
              setProfileUid(uid);
            }}
            onOpenFriendRequests={() => setFriendRequestsOpen(true)}
            onOpenFindUser={() => {
              setFindUserInitialPhone("");
              setFindUserOpen(true);
            }}
            onOpenCreateGroup={() => setCreateGroupOpen(true)}
            onOpenJoinGroupByLink={() => {
              setJoinGroupInitialLink("");
              setJoinGroupLinkOpen(true);
            }}
            onRefreshThreads={refreshThreadsSilently}
            onInvitesCountChanged={(count) => setPendingGroupInvitesCount(count)}
          />
          </Suspense>
        </div>
      ) : (
        <>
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

      <main
        className={`@container relative z-10 min-w-0 flex-1 flex-col ${
          !isPopoutMode && layout.mode === "single" && mobilePane === "list" ? "hidden" : "flex"
        }`}
      >
        {fallbackInlineCallBar}
        {buzzToast && (
          <div
            className="absolute left-1/2 top-16 z-40 -translate-x-1/2"
            onMouseEnter={() => setBuzzToastHovered(true)}
            onMouseLeave={() => setBuzzToastHovered(false)}
          >
            <div
              key={buzzToast.nonce}
              className={`${
                buzzToastHovered ? "" : "buzz-shaking"
              } flex items-center gap-1 rounded-full bg-amber-500 pl-4 pr-2 py-1.5 text-[13px] font-bold text-slate-950 shadow-2xl transition`}
            >
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => {
                  if (isPrimaryMouseDown(e)) e.preventDefault();
                }}
                onClick={(e) => {
                  if (!isExplicitPointerClick(e)) return;
                  const targetThreadId = buzzToast.threadId;
                  dismissBuzzToast();
                  selectAndRevealThread(targetThreadId, { forceScroll: true });
                  setMobilePane("chat");
                  setActiveThreadRootId(null);
                }}
                className="flex items-center gap-2 py-0.5 text-left transition hover:opacity-85"
              >
                <Zap className="h-4 w-4 shrink-0 fill-slate-950" />
                <span>
                  {t("buzzSentByUser", { name: buzzToast.senderName })}
                  {buzzToast.streak >= 2 ? ` (×${buzzToast.streak})` : ""} ({buzzToast.threadTitle})
                </span>
              </button>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => {
                  if (!isPrimaryMouseDown(e)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  dismissBuzzToast();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!isExplicitPointerClick(e)) return;
                  dismissBuzzToast();
                }}
                title={t("notifyCloseTitle")}
                aria-label={t("notifyCloseTitle")}
                className="ml-1 inline-flex shrink-0 items-center justify-center rounded-full p-1 text-slate-950/80 transition hover:bg-slate-950/15 hover:text-slate-950"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {dragHover && activeThread && !aiChatOpen && (
          <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-sky-400 bg-sky-950/75 text-white backdrop-blur-xs">
            <UploadCloud className="h-10 w-10 text-sky-300" />
            <div className="text-sm font-semibold">{t("dropFilesToAttachOverlay")}</div>
            <div className="text-xs text-sky-200/80">{t("dropFilesToAttachHint")}</div>
          </div>
        )}

        {isTauri() && connStatus === "reconnecting" && (
          <div
            className="flex shrink-0 items-center justify-center gap-2 bg-amber-500/20 px-3 py-1 text-xs font-medium"
            style={{ color: "var(--status-warn-text)" }}
          >
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            <span>{t("reconnectingServerBanner")}</span>
          </div>
        )}

        {aiBackgroundBanner}

        {aiChatOpen ? (
          <Suspense
            fallback={
              <div
                className="flex flex-1 items-center justify-center gap-2 text-sm"
                style={{ color: "var(--text-secondary)" }}
              >
                <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                <span>{t("loadingPanelLabel")}</span>
              </div>
            }
          >
            <AiChatPanel
              config={aiConfig}
              relayEnabled={Boolean(relayCfg?.enabled)}
              messages={aiMessages}
              sessions={aiSessions}
              activeSessionId={activeAiSessionId}
              isStreaming={aiIsStreaming}
              error={aiError}
              tezaAccessLevel={aiConfig?.teza_access_level}
              systemAccessLevel={aiConfig?.system_access_level}
              pendingApprovals={pendingAiApprovals}
              emergencyStopping={aiEmergencyStopping}
              draft={aiDraftBySession[activeAiSessionId] ?? ""}
              onDraftChange={(val) =>
                setAiDraftBySession((prev) => ({
                  ...prev,
                  [activeAiSessionId]: val,
                }))
              }
              onSend={(prompt) => void handleAiSend(prompt)}
              onCancelStream={handleAiCancelStream}
              onClearHistory={() => void handleAiClearHistory()}
              onSelectSession={(sessionId) => void handleAiSelectSession(sessionId)}
              onCreateSession={handleAiCreateSession}
              onRenameSession={handleAiRenameSession}
              onDeleteSession={handleAiDeleteSession}
              onRunCommand={handleAiRunZeroClawCommand}
              onOpenSettings={() => {
                setSettingsInitialTab("ai");
                setSettingsOpen(true);
              }}
              onClose={() => {
                setAiChatOpen(false);
                if (layout.mode === "single") setMobilePane("list");
              }}
              onQuickSwitchConfig={handleAiQuickSwitchConfig}
              onListModels={handleAiListModels}
              onInstallZeroClaw={handleAiInstallZeroClaw}
              onSubscribeInstallProgress={handleSubscribeZeroClawProgress}
              onProbeAntigravity={handleProbeAntigravity}
              onInstallAntigravity={handleInstallAntigravity}
              onAntigravityLogin={handleAntigravityLogin}
              onSubscribeAntigravityInstallProgress={handleSubscribeAntigravityProgress}
              onClearError={() => setAiError(null)}
              onResolveApproval={handleResolveAiApproval}
              onEmergencyStop={handleAiEmergencyStop}
            />
          </Suspense>
        ) : activeThread ? (
          activeThreadRootMsg ? (
            <Suspense fallback={null}>
            <ReplyThreadPanel
              threadTitle={activeThread.title}
              rootMessage={activeThreadRootMsg}
              replies={replyGraph.repliesByRoot[activeThreadRootMsg.msg_id] ?? []}
              threadKind={activeThread.kind}
              peerReadTs={activeThread.peer_read_ts}
              draft={draftsByThread[`${activeThread.id}:thread:${activeThreadRootMsg.msg_id}`] ?? ""}
              onDraftChange={(val, key) =>
                setDraftForThread(
                  key ?? `${activeThread.id}:thread:${activeThreadRootMsg.msg_id}`,
                  val,
                )
              }
              globalPasteFallback={!effectiveLocked && !hasBlockingOverlay}
              isLocked={effectiveLocked}
              pendingAttachments={composerAttachments}
              onAddPendingAttachments={addPendingAttachments}
              onRemovePendingAttachment={removeComposerAttachment}
              onClearPendingAttachments={clearComposerAttachments}
              onCaptureScreen={(opts) => void handleCaptureScreenRegion(opts)}
              capturingScreen={capturingScreen}
              captureHideHotkey={captureHotkeys.hide_hotkey}
              captureIncludeHotkey={captureHotkeys.include_hotkey}
              onEditPendingImage={(attId) => void handleEditPendingImage(attId)}
              shareFileLimits={shareFileLimits}
              activeUploads={activeUploads}
              onCancelUpload={handleCancelUpload}
              draftTranslateConfig={draftTranslateConfig}
              draftTranslateResumeSeq={draftTranslateResumeSeq}
              onOpenTranslateSettings={() => setTranslateModalOpen(true)}
              onOpenAiTranslateSetup={handleOpenDraftAiTranslateSetup}
              onOpenAiSettings={() => {
                setSettingsInitialTab("ai");
                setSettingsOpen(true);
              }}
              translationsByMsg={translationsByMsg}
              replaceWithTranslation={Boolean(activeThreadLang)}
              drawerOpen={drawerOpen}
              onToggleDrawer={() => setDrawerOpen((v) => !v)}
              onClose={() => setActiveThreadRootId(null)}
              onJumpToMsgInMainChat={(msgId, hint) => {
                setActiveThreadRootId(null);
                deferJump(msgId, 60, hint);
              }}
              onSendThreadReply={handleSendThreadReply}
              onSendThreadAttachment={handleSendThreadAttachment}
              onSendVoice={handleSendVoice}
              quickMessages={quickMessages}
              onSendLink={handleSendLink}
              onBuzz={undefined}
              buzzCooldownSec={buzzCooldownSec}
              sendOnEnter={sendOnEnter}
              stickerSuggestEnabled={stickerSuggestEnabled}
              hasBlockingOverlay={hasBlockingOverlay}
              getSenderAvatar={(uid) => avatarByUserId.get(uid)}
              onSaveFile={handleSaveRemoteFile}
              onOpenSavedFile={handleOpenSavedMessageFile}
              onRevealSavedFile={handleRevealSavedMessageFile}
              onOpenExternal={handleOpenExternalUrl}
              onRetrySend={handleRetryFailedMessage}
              onDiscardFailed={handleDiscardFailedMessage}
              activeUploadIds={activeAttachmentUploadIds}
              currentUserId={myProfile?.uid}
              canManagePolls={canManageActivePolls}
              onReact={handleReactMessage}
              onTapReaction={handleTapReaction}
              onRemoveReactions={handleRemoveReactions}
              onRecall={handleRecallMessage}
              onDeleteLocal={handleDeleteLocalMessage}
              onDeleteForEveryone={handleDeleteForEveryone}
              canDeleteForEveryone={activeThread.kind === "group" && canManageActivePolls}
              timeUndoMsgSecs={shareFileLimits.time_undomsg_secs}
              onVotePoll={handleVotePoll}
              onAddPollOption={handleAddPollOption}
              onLockPoll={handleLockPoll}
              onRefreshPoll={handleRefreshPoll}
              onReminderRsvp={handleReminderRsvp}
              onOpenImage={openLightboxForUrl}
              onOpenVideoPip={handleOpenMediaVideoPip}
              onOpenProfile={(uid) => setProfileUid(uid)}
              onLookupPhone={handleLookupContactCardPhone}
              onShowNotice={showSocialNotice}
              onForward={(target) => setForwardMessages([target])}
              onCreateMeme={handleOpenMeme}
              onTranslate={handleTranslateSingle}
              onSpeak={handleSpeakMessage}
              onHideTranslation={(msgId) =>
                setTranslationsByMsg((prev) => {
                  const next = { ...prev };
                  delete next[msgId];
                  return next;
                })
              }
              mentionMembers={composerMentionMembers}
              displayMentionMembers={messageMentionCandidates}
              onSendSticker={handleSendSticker}
              onSendThreadSticker={handleSendThreadSticker}
              onSendGif={handleSendGif}
              onTogglePin={canPinInActiveThread ? handleTogglePinMessage : undefined}
              blockedStickerRules={blockedStickersCfg.rules}
              blockedStickerMode={blockedStickersCfg.mode}
              recalledDisplayMode={recalledDisplayMode}
              onBlockSticker={handleBlockSticker}
              onRtfExpandedChange={setThreadRtfModalOpen}
              onUnblockSticker={handleUnblockSticker}
              aliasByUid={aliasByUid}
              peerId={activeThread.kind === "direct" ? activeThread.id : undefined}
              peerTitle={
                activeThread.kind === "direct"
                  ? formatDisplayNameWithOriginal(
                      activeThread.title,
                      activeThread.alias,
                      activeThread.original_name,
                    ).primary || activeThread.title
                  : undefined
              }
              peerAvatar={activeThread.kind === "direct" ? activeThread.avatar : undefined}
              contactCardCandidates={contactCardCandidates}
              onOpenContactCardChat={handleOpenContactCardChat}
              onOpenGroupInviteLink={handleOpenGroupInviteLink}
              onStartVoiceCall={(uid, name) => void handleStartVoiceCall(uid, name)}
              sendLockedReason={isGroupSendLocked ? t("groupSendLockedNotice") : null}
              onOpenQuickVietQr={setQuickVietQrTransfer}
              onOpenStickerPack={handleOpenStickerPack}
              onOpenStickerStore={handleOpenStickerStore}
              onError={showError}
            />
            </Suspense>
          ) : (
            <>
              <header
              className="@container flex h-14 shrink-0 items-center justify-between gap-2 px-4"
              style={{
                background: "var(--bg-sidebar)",
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                {!isPopoutMode && layout.mode === "single" && (
                  <button
                    type="button"
                    onClick={() => setMobilePane("list")}
                    title={t("backToConversationList")}
                    className="hover-menu -ml-1.5 shrink-0 rounded-lg p-1.5 transition"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                )}
                {(() => {
                  const activePresence =
                    activeThread.kind === "direct"
                      ? effectiveOnlineByUid[activeThread.id]
                      : undefined;
                  const activeIsOnline = Boolean(activePresence?.is_online);
                  const activePresenceLabel = activePresence
                    ? formatOnlinePresence(
                        activePresence.is_online,
                        activePresence.last_online_ts,
                        lang,
                        presenceTickNow,
                      )
                    : "";
                  const { primary: headerPrimaryTitle, secondary: headerOriginalTitle } =
                    formatDisplayNameWithOriginal(
                      activeThread.title,
                      activeThread.alias,
                      activeThread.original_name,
                    );
                  const activeTypingLabel = formatTypingForThread(activeThread);

                  return (
                    <>
                      {activeThread.kind === "direct" ? (
                        <button
                          type="button"
                          onClick={() => setProfileUid(activeThread.id)}
                          title={t("lookupProfile")}
                          className="relative shrink-0 rounded-full transition hover:opacity-85"
                        >
                          <ThreadAvatar
                            avatar={activeThread.avatar}
                            title={headerPrimaryTitle || activeThread.title}
                            kind={activeThread.kind}
                            size="sm"
                            userId={activeThread.id}
                          />
                          {activeIsOnline && (
                            <span
                              title={activePresenceLabel}
                              className="absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2"
                              style={{ ["--tw-ring-color" as string]: "var(--bg-sidebar)" }}
                            />
                          )}
                        </button>
                      ) : activeThread.kind === "group" ? (
                        <button
                          type="button"
                          onClick={() => setDrawerOpen((v) => !v)}
                          title={t("threadInfoTitle")}
                          className="shrink-0 rounded-full transition hover:opacity-85"
                        >
                          <ThreadAvatar
                            avatar={activeThread.avatar}
                            title={headerPrimaryTitle || activeThread.title}
                            kind={activeThread.kind}
                            size="sm"
                          />
                        </button>
                      ) : (
                        <ThreadAvatar
                          avatar={activeThread.avatar}
                          title={headerPrimaryTitle || activeThread.title}
                          kind={activeThread.kind}
                          size="sm"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <h2 className="chat-header-title min-w-0 truncate font-semibold">
                            {headerPrimaryTitle || activeThread.title}
                          </h2>
                          {headerOriginalTitle && (
                            <span
                              className="truncate text-[12.5px] font-normal"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              ({headerOriginalTitle})
                            </span>
                          )}
                          {activeThread.kind === "direct" && (
                            <button
                              type="button"
                              data-testid="chat-header-alias-btn"
                              onClick={() =>
                                setAliasModalTarget({
                                  uid: activeThread.id,
                                  title: activeThread.title,
                                  alias: activeThread.alias,
                                  originalName: activeThread.original_name,
                                  avatar: activeThread.avatar,
                                })
                              }
                              title={t("contactAliasEditBtn")}
                              aria-label={t("contactAliasEditBtn")}
                              className="hover-menu shrink-0 rounded-md p-1 opacity-60 transition hover:opacity-100"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {activeThread.kind === "group" && canQuickEditActiveGroupInfo && (
                            <button
                              type="button"
                              data-testid="chat-header-group-rename-btn"
                              onClick={() =>
                                setGroupRenameModalTarget({
                                  groupId: activeThread.id,
                                  title: activeThread.title,
                                  avatar: activeThread.avatar,
                                })
                              }
                              title={t("groupAdminRenameBtn")}
                              aria-label={t("groupAdminRenameBtn")}
                              className="hover-menu shrink-0 rounded-md p-1 opacity-60 transition hover:opacity-100"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {activeThread.is_hidden && (
                            <button
                              type="button"
                              onClick={() => void handleToggleHidden(activeThread, false)}
                              title={t("unhideThread")}
                              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-85"
                              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                            >
                              <EyeOff className="h-3 w-3" />
                              <span>{t("hiddenBadge")}</span>
                            </button>
                          )}
                          {activeThread.kind !== "cloud" && (activeThread.ttl_ms ?? 0) > 0 && (
                            <button
                              type="button"
                              data-testid="chat-header-ttl-badge"
                              onClick={handleJumpToDrawerTtl}
                              title={t("ttlHeaderBadgeTitle", {
                                duration: formatTtlLabel(activeThread.ttl_ms!, lang),
                              })}
                              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-85"
                              style={{
                                background: "var(--accent-soft)",
                                color: "var(--accent)",
                              }}
                            >
                              <Timer className="h-3 w-3 shrink-0" />
                              <span>{formatTtlLabel(activeThread.ttl_ms!, lang, true)}</span>
                            </button>
                          )}
                        </div>
                        <p
                          className={`flex items-center gap-1.5 text-[13px] ${activeTypingLabel ? "font-medium italic" : ""}`}
                          style={{
                            color: activeTypingLabel
                              ? "var(--accent)"
                              : activeThread.kind === "direct" && activeIsOnline
                                ? "var(--status-success-text)"
                                : "var(--text-secondary)",
                          }}
                        >
                          {activeTypingLabel ? (
                            activeTypingLabel
                          ) : activeThread.kind === "group" ? (
                            (() => {
                              const members =
                                activeThreadDetails?.members ??
                                groupMembersCache[activeThread.id] ??
                                [];
                              const cnt = activeThreadDetails?.total_members || members.length || 0;
                              let tezaPeerCnt = 0;
                              let tezaLanCnt = 0;
                              for (const m of members) {
                                const st = getTezaPeerStatus(m.id);
                                if (st) {
                                  tezaPeerCnt += 1;
                                  if (st.mode === "lan_online") tezaLanCnt += 1;
                                }
                              }
                              return (
                                <>
                                  <span>
                                    {cnt > 0
                                      ? t("groupMembersLine", { count: cnt })
                                      : t("groupChatLabel")}
                                  </span>
                                  {tezaPeerCnt > 0 && (
                                    <span
                                      className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-[1px] text-[10.5px] font-semibold"
                                      style={
                                        tezaLanCnt > 0
                                          ? {
                                              background: "rgba(16, 185, 129, 0.14)",
                                              color: "var(--status-success-text)",
                                            }
                                          : {
                                              background: "rgba(14, 165, 233, 0.14)",
                                              color: "var(--status-info-text)",
                                            }
                                      }
                                    >
                                      <span
                                        className={`inline-block h-1.5 w-1.5 rounded-full ${
                                          tezaLanCnt > 0 ? "bg-emerald-500" : "bg-sky-500"
                                        }`}
                                      />
                                      <span>{t("tezaMembersSummary", { count: tezaPeerCnt })}</span>
                                    </span>
                                  )}
                                </>
                              );
                            })()
                          ) : activeThread.kind === "cloud" ? (
                            t("myCloudShort")
                          ) : activePresenceLabel ? (
                            <>
                              {activeIsOnline && (
                                <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                              )}
                              <span className="truncate">{activePresenceLabel}</span>
                            </>
                          ) : (
                            t("directChatLabel")
                          )}
                        </p>
                      </div>
                    </>
                  );
                })()}
              </div>
              <div data-tour="chat-header-actions" className="flex shrink-0 items-center gap-0.5 @[560px]:gap-1 @[700px]:gap-1.5">
                {pinnedMessages.length > 0 && isPinBannerDismissed && (
                  <button
                    type="button"
                    data-testid="restore-pinned-banner-btn"
                    onClick={() => {
                      const tid = activeThread.id;
                      setDismissedPinBannerByThread((prev) => {
                        if (!prev[tid]) return prev;
                        const next = { ...prev };
                        delete next[tid];
                        return next;
                      });
                    }}
                    title={t("showPinnedMessagesCount", { count: pinnedMessages.length })}
                    aria-label={t("showPinnedMessagesCount", { count: pinnedMessages.length })}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold transition hover:opacity-85"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    <Pin className="h-3.5 w-3.5 shrink-0 rotate-45" />
                    <span className="tabular-nums">{pinnedMessages.length}</span>
                  </button>
                )}
                {activeThread.kind === "direct" &&
                  activeThread.id !== "cloud-me" &&
                  activeThread.id !== myProfile?.uid && (
                    <>
                      <button
                        type="button"
                        disabled={!activeCallCheck.allowed || callActionBusy}
                        onClick={() => void handleStartVoiceCall(activeThread.id, activeThread.title)}
                        title={
                          activeCallCheck.disabledReason === "relay_enabled"
                            ? t("callDisabledRelayTooltip")
                            : activeCallCheck.disabledReason === "busy"
                              ? t("callAlreadyActiveTooltip")
                              : t("callVoiceTitle")
                        }
                        className="shrink-0 rounded-lg p-2 transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
                        style={{
                          color: activeCallCheck.allowed
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                          background: activeCallCheck.allowed
                            ? "var(--accent-soft)"
                            : "transparent",
                        }}
                      >
                        <Phone className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={!activeCallCheck.allowed || callActionBusy}
                        onClick={() => void handleStartVideoCall(activeThread.id, activeThread.title)}
                        title={
                          activeCallCheck.disabledReason === "relay_enabled"
                            ? t("callDisabledRelayTooltip")
                            : activeCallCheck.disabledReason === "busy"
                              ? t("callAlreadyActiveTooltip")
                              : t("callVideoTitle")
                        }
                        aria-label={t("callVideoTitle")}
                        className="shrink-0 rounded-lg p-2 transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
                        style={{
                          color: activeCallCheck.allowed
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                          background: activeCallCheck.allowed
                            ? "var(--accent-soft)"
                            : "transparent",
                        }}
                      >
                        <Video className="h-4 w-4" />
                      </button>
                    </>
                  )}
                {activeThread.kind === "group" &&
                  activeGroupApprovedMiniApps.slice(0, 2).map((binding) => {
                    const isActivePill =
                      miniAppSidePanelOpen &&
                      activeMiniAppSession?.app_id === binding.app_id &&
                      activeMiniAppSession?.group_id === binding.group_id;
                    return (
                      <button
                        key={`hdr-ma-${binding.app_id}-${binding.version}`}
                        type="button"
                        data-testid={`chat-header-group-miniapp-${binding.app_id}`}
                        onClick={() => {
                          if (isActivePill) {
                            handleCloseMiniAppSidePanel();
                          } else {
                            void openMiniAppWithPermissionCheck({
                              appId: binding.app_id,
                              mode: "side-panel",
                              groupId: binding.group_id,
                              manifestHint: binding.manifest,
                              sha256Hint: binding.sha256,
                            });
                          }
                        }}
                        title={binding.manifest.name}
                        className="hidden shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-85 @[760px]:inline-flex"
                        style={{
                          background: isActivePill ? "var(--accent)" : "var(--accent-soft)",
                          color: isActivePill ? "var(--text-on-accent)" : "var(--accent)",
                        }}
                      >
                        <Blocks className="h-3 w-3 shrink-0" />
                        <span className="max-w-[120px] truncate">{binding.manifest.name}</span>
                      </button>
                    );
                  })}
                <button
                  type="button"
                  data-testid="chat-header-miniapps-toggle"
                  onClick={() => {
                    if (miniAppSidePanelOpen && !miniAppFullMode) {
                      handleCloseMiniAppSidePanel();
                    } else {
                      setMiniAppFullMode(false);
                      if (layout.autoCompactDrawer) setDrawerOpen(false);
                      const curSess = activeMiniAppSessionRef.current;
                      const staleGroupSession = shouldCloseMiniAppSessionOnThreadChange(
                        curSess,
                        activeThread,
                      );
                      if (staleGroupSession && curSess) {
                        void bridge.miniappCloseSession(curSess.session_id).catch(() => undefined);
                        setActiveMiniAppSession(null);
                      }
                      if (!curSess || staleGroupSession) {
                        const groupFirst = activeGroupApprovedMiniApps[0];
                        if (groupFirst) {
                          void openMiniAppWithPermissionCheck({
                            appId: groupFirst.app_id,
                            mode: "side-panel",
                            groupId: groupFirst.group_id,
                            manifestHint: groupFirst.manifest,
                            sha256Hint: groupFirst.sha256,
                          });
                        } else {
                          setMiniAppSidePanelOpen(true);
                        }
                      } else {
                        setMiniAppSidePanelOpen(true);
                      }
                    }
                  }}
                  title={t("miniAppSidePanelToggleTitle")}
                  aria-label={t("miniAppSidePanelToggleTitle")}
                  className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
                  style={{
                    color:
                      miniAppSidePanelOpen && !miniAppFullMode
                        ? "var(--accent)"
                        : "var(--text-secondary)",
                    background:
                      miniAppSidePanelOpen && !miniAppFullMode
                        ? "var(--accent-soft)"
                        : "transparent",
                  }}
                >
                  <Blocks className="h-4 w-4" />
                </button>
                {aiConfig?.enabled && !relayCfg?.enabled && (
                  <AiSummaryHeaderButton
                    threadId={activeThread.id}
                    unreadDividerCount={unreadDividerCount}
                    onSummarize={(tid) => void handleSummarizeUnread(tid)}
                  />
                )}
                <button
                  onClick={handleToggleThreadTranslate}
                  title={
                    activeThreadLang
                      ? t("autoTranslateOn", { lang: activeThreadLang })
                      : t("autoTranslateOff", { lang: translateCode })
                  }
                  className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
                  style={{
                    color: activeThreadLang ? "var(--accent)" : "var(--text-secondary)",
                    background: activeThreadLang ? "var(--accent-soft)" : "transparent",
                  }}
                >
                  <Languages className="h-4 w-4" />
                </button>
                <button
                  onClick={() => {
                    setInChatSearchOpen((v) => {
                      const next = !v;
                      if (next) setTimeout(() => inChatSearchInputRef.current?.focus(), 20);
                      return next;
                    });
                  }}
                  title={t("searchInChatTitle")}
                  className="shrink-0 rounded-lg p-2 hover:opacity-80"
                  style={{
                    color: inChatSearchOpen ? "var(--accent)" : "var(--text-secondary)",
                    background: inChatSearchOpen ? "var(--accent-soft)" : "transparent",
                  }}
                >
                  <Search className="h-4 w-4" />
                </button>
                {isPopoutMode ? (
                  <>
                    <button
                      type="button"
                      data-testid="popout-always-on-top-btn"
                      onClick={handleTogglePopoutAlwaysOnTop}
                      title={
                        popoutAlwaysOnTop
                          ? t("popoutUnpinOnTopTitle")
                          : t("popoutPinOnTopTitle")
                      }
                      aria-label={
                        popoutAlwaysOnTop
                          ? t("popoutUnpinOnTopTitle")
                          : t("popoutPinOnTopTitle")
                      }
                      aria-pressed={popoutAlwaysOnTop}
                      className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
                      style={{
                        color: popoutAlwaysOnTop ? "var(--accent)" : "var(--text-secondary)",
                        background: popoutAlwaysOnTop ? "var(--accent-soft)" : "transparent",
                      }}
                    >
                      {popoutAlwaysOnTop ? (
                        <PinOff className="h-4 w-4" />
                      ) : (
                        <Pin className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid="popout-open-in-main-btn"
                      onClick={handleFocusPopoutInMain}
                      title={t("popoutOpenInMainTitle")}
                      aria-label={t("popoutOpenInMainTitle")}
                      className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <MessageSquare className="h-4 w-4" />
                    </button>
                  </>
                ) : (
                  isTauri() && (
                    <button
                      type="button"
                      data-testid="chat-header-popout-btn"
                      onClick={() => handleOpenChatPopout(activeThread)}
                      title={t("openInNewWindowTitle")}
                      aria-label={t("openInNewWindowTitle")}
                      className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <ExternalLink className="h-4 w-4" />
                    </button>
                  )
                )}
                <button
                  onClick={() => {
                    if (activeThreadRootId) {
                      setActiveThreadRootId(null);
                      setDrawerOpen(true);
                    } else {
                      setDrawerOpen((v) => !v);
                    }
                  }}
                  title={t("threadInfoTitle")}
                  className="shrink-0 rounded-lg p-2 hover:opacity-80"
                  style={{
                    color: drawerOpen && !activeThreadRootId ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  <Info className="h-4 w-4" />
                </button>
              </div>
            </header>

            {currentPinned && !isPinBannerDismissed && (
              <div
                ref={pinnedBarRef}
                className="relative shrink-0 text-[13px]"
                style={{
                  background: "var(--bg-surface)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center justify-between gap-2 px-4 py-2">
                  <button
                    type="button"
                    onClick={() => void jumpToMsg(currentPinned.msg_id)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left transition hover:opacity-85"
                  >
                    <Pin
                      className="h-4 w-4 shrink-0 rotate-45"
                      style={{ color: "var(--accent)" }}
                    />
                    <div
                      className="min-w-0 flex-1 border-l-2 pl-2"
                      style={{ borderColor: "var(--accent)" }}
                    >
                      <div
                        className="flex items-center gap-1.5 text-xs font-semibold"
                        style={{ color: "var(--accent)" }}
                      >
                        <span>{t("pinnedBadgeTitle")}</span>
                        {pinnedMessages.length > 1 && (
                          <span className="tabular-nums">
                            ({activePinnedIdx + 1}/{pinnedMessages.length})
                          </span>
                        )}
                      </div>
                      <div className="truncate" style={{ color: "var(--text-primary)" }}>
                        {(() => {
                          const pSender =
                            (!currentPinned.is_outgoing && currentPinned.sender_id
                              ? aliasByUid.get(currentPinned.sender_id)
                              : undefined) || currentPinned.sender_name;
                          return pSender ? `${pSender}: ` : "";
                        })()}
                        {formatTezaAppPreview(currentPinned.text) ||
                          currentPinned.attachment_name ||
                          t("attachmentFallbackLabel")}
                      </div>
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {pinnedMessages.length > 1 && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            setPinnedIdx(
                              (i) => (i - 1 + pinnedMessages.length) % pinnedMessages.length,
                            )
                          }
                          title={
                            lang === "en"
                              ? "Previous pinned message"
                              : lang === "ko"
                                ? "이전 고정 메시지"
                                : "Tin ghim trước"
                          }
                          aria-label={
                            lang === "en"
                              ? "Previous pinned message"
                              : lang === "ko"
                                ? "이전 고정 메시지"
                                : "Tin ghim trước"
                          }
                          className="hover-menu rounded-lg p-1.5"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <ChevronUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPinnedIdx((i) => (i + 1) % pinnedMessages.length)}
                          title={t("pinnedNextTitle")}
                          aria-label={t("pinnedNextTitle")}
                          className="hover-menu rounded-lg p-1.5"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <ChevronDown className="h-4 w-4" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setPinnedListOpen((v) => !v)}
                      title={
                        pinnedListOpen
                          ? t("close")
                          : `${t("folderAll")} (${pinnedMessages.length})`
                      }
                      className="hover-menu rounded-lg px-2 py-1 text-xs font-medium"
                      style={{ color: "var(--accent)" }}
                    >
                      {pinnedListOpen ? t("close") : `${t("folderAll")} (${pinnedMessages.length})`}
                    </button>
                    <button
                      type="button"
                      data-testid="dismiss-pinned-banner-btn"
                      onClick={() => {
                        setPinnedListOpen(false);
                        setDismissedPinBannerByThread((prev) => ({
                          ...prev,
                          [activeThread.id]: pinnedMessages.map((pm) => pm.msg_id),
                        }));
                      }}
                      title={
                        lang === "en"
                          ? "Hide pinned banner"
                          : lang === "ko"
                            ? "고정 배너 숨기기"
                            : "Ẩn thanh tin ghim"
                      }
                      aria-label={
                        lang === "en"
                          ? "Hide pinned banner"
                          : lang === "ko"
                            ? "고정 배너 숨기기"
                            : "Ẩn thanh tin ghim"
                      }
                      className="hover-menu rounded-lg p-1.5"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {pinnedListOpen && (
                  <div
                    data-teza-floating-popup="true"
                    className="absolute inset-x-0 top-full z-30 flex max-h-[min(420px,60vh)] flex-col overflow-hidden shadow-2xl"
                    style={{
                      background: "var(--bg-panel-solid)",
                      borderBottom: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="shrink-0 space-y-2 px-3 pt-2 pb-1.5">
                      <div
                        className="flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <span>{t("pinnedListHeader", { count: pinnedMessages.length })}</span>
                        <span className="tabular-nums opacity-75">
                          {activePinnedIdx + 1}/{pinnedMessages.length}
                        </span>
                      </div>
                      {pinnedMessages.length > 5 && (
                        <div
                          className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs"
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <Search
                            className="h-3.5 w-3.5 shrink-0"
                            style={{ color: "var(--text-secondary)" }}
                          />
                          <input
                            value={pinnedFilterQuery}
                            onChange={(e) => setPinnedFilterQuery(e.target.value)}
                            placeholder={
                              lang === "en"
                                ? "Filter pinned messages..."
                                : lang === "ko"
                                  ? "고정 메시지 필터..."
                                  : "Lọc nhanh tin đã ghim..."
                            }
                            className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                          />
                          {pinnedFilterQuery && (
                            <button
                              type="button"
                              onClick={() => setPinnedFilterQuery("")}
                              title={t("clearSearchTitle")}
                              className="hover-menu rounded p-0.5"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-2.5">
                      {(() => {
                        const fq = pinnedFilterQuery.trim();
                        const indexed = pinnedMessages.map((pm, origIdx) => ({ pm, origIdx }));
                        const filteredPins = fq
                          ? indexed.filter(({ pm }) => {
                              const senderAlias =
                                !pm.is_outgoing && pm.sender_id
                                  ? aliasByUid.get(pm.sender_id) || ""
                                  : "";
                              return matchesSearchQuery(
                                `${senderAlias}\n${pm.sender_name || ""}\n${formatTezaAppPreview(pm.text) || ""}\n${pm.attachment_name || ""}`,
                                fq,
                              );
                            })
                          : indexed;
                        if (filteredPins.length === 0) {
                          return (
                            <div
                              className="py-4 text-center text-xs"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {t("emptySearch")}
                            </div>
                          );
                        }
                        return filteredPins.map(({ pm, origIdx }) => {
                          const isCurrentPin = origIdx === activePinnedIdx;
                          const isConfirmingUnpin = confirmUnpinId === pm.msg_id;
                          return (
                            <div
                              key={pm.msg_id}
                              className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 transition"
                              style={{
                                background: isCurrentPin
                                  ? "var(--accent-soft)"
                                  : "var(--bg-surface)",
                                border: isCurrentPin
                                  ? "1px solid var(--accent)"
                                  : "1px solid transparent",
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setPinnedIdx(origIdx);
                                  setPinnedListOpen(false);
                                  void jumpToMsg(pm.msg_id);
                                }}
                                className="min-w-0 flex-1 text-left transition hover:opacity-85"
                              >
                                <div
                                  className="flex items-center gap-1.5 truncate text-xs font-semibold"
                                  style={{ color: "var(--accent)" }}
                                >
                                  <span className="shrink-0 tabular-nums opacity-80">
                                    #{origIdx + 1}
                                  </span>
                                  <span className="truncate">
                                    {((!pm.is_outgoing && pm.sender_id
                                      ? aliasByUid.get(pm.sender_id)
                                      : undefined) ||
                                      pm.sender_name ||
                                      t("msgFallbackLabel"))}{" "}
                                    · {pm.ts > 0 ? formatThreadTime(pm.ts, lang) : ""}
                                  </span>
                                </div>
                                <div
                                  className="truncate text-[13px]"
                                  style={{ color: "var(--text-primary)" }}
                                >
                                  {formatTezaAppPreview(pm.text) ||
                                    pm.attachment_name ||
                                    t("attachmentFallbackLabel")}
                                </div>
                              </button>
                              {isConfirmingUnpin ? (
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmUnpinId(null);
                                      handleTogglePinMessage(pm);
                                    }}
                                    className="rounded-lg px-2 py-1 text-[11px] font-semibold transition hover:opacity-90"
                                    style={{
                                      background: "var(--danger-bg)",
                                      color: "var(--danger-text)",
                                    }}
                                  >
                                    {lang === "en"
                                      ? "Confirm"
                                      : lang === "ko"
                                        ? "확인"
                                        : "Xác nhận"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmUnpinId(null)}
                                    className="hover-menu rounded-lg px-1.5 py-1 text-[11px] font-medium"
                                    style={{ color: "var(--text-secondary)" }}
                                  >
                                    {t("cancel")}
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmUnpinId(pm.msg_id)}
                                  title={t("unpinThisMsg")}
                                  className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium transition"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  <PinOff className="h-3.5 w-3.5 shrink-0" />
                                  <span>
                                    {lang === "en"
                                      ? "Unpin"
                                      : lang === "ko"
                                        ? "고정 해제"
                                        : "Bỏ ghim"}
                                  </span>
                                </button>
                              )}
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>
                )}
              </div>
            )}

            {inChatSearchOpen && (
              <div
                className="flex shrink-0 flex-col gap-1.5 px-4 py-2 text-[13.5px]"
                style={{
                  background: "var(--bg-surface)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-2">
                  <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                  <input
                    ref={inChatSearchInputRef}
                    value={inChatSearchQuery}
                    onChange={(e) => setInChatSearchQuery(e.target.value)}
                    onCompositionStart={() => setInChatComposing(true)}
                    onCompositionEnd={(e) => {
                      setInChatSearchQuery(e.currentTarget.value);
                      setInChatComposing(false);
                    }}
                    onKeyDown={(e) => {
                      if (inChatComposing || isImeComposingEvent(e)) return;
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setInChatSearchOpen(false);
                        setInChatSearchQuery("");
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        stepInChat(e.shiftKey ? -1 : 1);
                      }
                    }}
                    placeholder={t("searchInChatPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-[14px] outline-none"
                  />
                  {inChatSearchBusy && (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin opacity-70" />
                  )}
                  {inChatRequest && (
                    <span className="shrink-0 text-xs font-mono" style={{ color: "var(--text-secondary)" }}>
                      {inChatMatchIdx >= 0
                        ? `${inChatMatchIdx + 1}/${inChatMatches.length}`
                        : t("searchResultsCount", { count: inChatMatches.length })}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={inChatMatches.length === 0}
                    onClick={() => stepInChat(-1)}
                    title="Kết quả trước"
                    className="hover-menu rounded p-1 disabled:opacity-35"
                  >
                    <ChevronUp className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={inChatMatches.length === 0}
                    onClick={() => stepInChat(1)}
                    title="Kết quả sau"
                    className="hover-menu rounded p-1 disabled:opacity-35"
                  >
                    <ChevronDown className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setInChatSearchOpen(false)}
                    title="Đóng tìm kiếm (Esc)"
                    className="hover-menu rounded p-1"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <select
                    value={inChatSearchSender}
                    onChange={(e) => setInChatSearchSender(e.target.value)}
                    className="max-w-[160px] rounded-md px-2 py-1 text-xs outline-none"
                    style={{
                      background: "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="">{t("searchFilterAllSenders")}</option>
                    {inChatSenderOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    value={inChatSearchFromDate}
                    onChange={(e) => setInChatSearchFromDate(e.target.value)}
                    title={t("searchFilterFromDate")}
                    aria-label={t("searchFilterFromDate")}
                    className="rounded-md px-1.5 py-0.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <span className="opacity-50">–</span>
                  <input
                    type="date"
                    value={inChatSearchToDate}
                    onChange={(e) => setInChatSearchToDate(e.target.value)}
                    title={t("searchFilterToDate")}
                    aria-label={t("searchFilterToDate")}
                    className="rounded-md px-1.5 py-0.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setInChatSearchUrgentOnly((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition"
                    style={{
                      background: inChatSearchUrgentOnly
                        ? "rgba(239,68,68,0.16)"
                        : "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: inChatSearchUrgentOnly ? "#ef4444" : "var(--text-secondary)",
                    }}
                  >
                    <AlertCircle className="h-3 w-3" />
                    <span>{t("searchFilterUrgentOnly")}</span>
                  </button>
                  {(inChatSearchSender ||
                    inChatSearchFromDate ||
                    inChatSearchToDate ||
                    inChatSearchUrgentOnly) && (
                    <button
                      type="button"
                      onClick={() => {
                        setInChatSearchSender("");
                        setInChatSearchFromDate("");
                        setInChatSearchToDate("");
                        setInChatSearchUrgentOnly(false);
                      }}
                      className="rounded-md px-2 py-1 text-xs font-medium hover:underline"
                      style={{ color: "var(--accent)" }}
                    >
                      {t("searchFilterClear")}
                    </button>
                  )}
                </div>
              </div>
            )}

            {activeThreadLang && (
              <div
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2 text-[13px]"
                style={{
                  background: "var(--bg-surface)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-2">
                  <Languages className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  <span className="font-medium">
                    {t("translatingThreadTo")}
                  </span>
                  <select
                    value={activeThreadLang}
                    onChange={(e) => {
                      const nextLang = e.target.value;
                      setThreadAutoTranslate((prev) => ({
                        ...prev,
                        [activeThread.id]: nextLang,
                      }));
                    }}
                    className="rounded-lg px-2 py-0.5 text-[13px] font-semibold outline-none"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {TRANSLATE_LANG_OPTIONS.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {threadTranslating && (
                    <span className="flex items-center gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      {t("translatingBatch")}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={threadTranslating || messages.length === 0}
                    onClick={() => {
                      if (!activeThreadLang) return;
                      void translateBatchMessages(messages, activeThreadLang, false, true);
                    }}
                    className="hover-menu flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition disabled:opacity-50"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${threadTranslating ? "animate-spin" : ""}`} />
                    {t("retranslateAll")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTranslateModalOpen(true)}
                    className="hover-menu flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Settings className="h-3.5 w-3.5" />
                    {formatTranslateProviderLabel(translateCfg?.provider, aiConfig)}
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleThreadTranslate}
                    className="hover-menu rounded-lg px-2.5 py-1 text-xs font-semibold transition"
                    style={{ color: "var(--accent)" }}
                  >
                    {t("stopTranslatingBtn")}
                  </button>
                </div>
              </div>
            )}

            <AiSummaryBanner
              threadId={activeThread.id}
              onSummarize={(tid) => void handleSummarizeUnread(tid)}
              onDismiss={handleDismissSummary}
              onOpenAiSettings={() => {
                setSettingsInitialTab("ai");
                setSettingsOpen(true);
              }}
            />

            <div className="relative flex min-h-0 flex-1 flex-col">
              <FloatingDatePill
                ref={floatingDatePillRef}
                datePickerOpen={datePickerOpen}
                datePickerValue={datePickerValue}
                dateJumpBusy={dateJumpBusy}
                availableMessageDays={availableMessageDays}
                onToggleDatePicker={openDatePickerForTs}
                onCloseDatePicker={handleCloseDatePicker}
                onDatePickerValueChange={setDatePickerValue}
                onSubmitDateJump={handleJumpToDate}
                onJumpToRecentDay={handleJumpToMsgVoid}
              />

              <div
                ref={scrollContainerRef}
                data-tour="chat-timeline"
                style={{ overflowAnchor: "none" }}
                onMouseDown={handleTimelineMouseDown}
                onClickCapture={handleTimelineClickCapture}
                onWheel={(e) => {
                  lastUserScrollIntentAtRef.current = performance.now();
                  if (e.deltaY < 0) stickToBottomRef.current = false;
                }}
                onPointerDown={(e) => {
                  if (e.target === e.currentTarget) {
                    lastUserScrollIntentAtRef.current = performance.now();
                    stickToBottomRef.current = false;
                  }
                }}
                onScroll={() => {
                  if (restoringChatStageScrollRef.current) return;
                  if (scrollRafRef.current !== null) return;
                  scrollRafRef.current = window.requestAnimationFrame(() => {
                    scrollRafRef.current = null;
                    const el = scrollContainerRef.current;
                    if (!el || restoringChatStageScrollRef.current) return;
                    const nowMs = performance.now();
                    const contentTopOffset = messagesContentRef.current?.offsetTop ?? 0;
                    const relScrollTop = Math.max(0, el.scrollTop - contentTopOffset);
                    virtualTimelineRef.current?.handleScroll(relScrollTop, el.clientHeight || 720);
                    updateFloatingDateFromScroll(el);
                    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
                    if (hasNewerHistoryRef.current && distFromBottom < 40 && selectedId) {
                      void reloadLatestMessages(selectedId);
                      return;
                    }
                    const stickyDecision = resolveStickyBottomOnScroll({
                      currentlySticky: stickToBottomRef.current,
                      prevScrollTop: lastObservedScrollTopRef.current,
                      prevScrollHeight: lastObservedScrollHeightRef.current,
                      nextScrollTop: el.scrollTop,
                      nextScrollHeight: el.scrollHeight,
                      clientHeight: el.clientHeight,
                      msSinceProgrammaticScroll: nowMs - lastProgrammaticScrollAtRef.current,
                      msSinceUserScrollIntent: nowMs - lastUserScrollIntentAtRef.current,
                    });
                    if (stickyDecision.shouldSnapToBottom) {
                      snapScrollToBottom();
                      return;
                    }
                    stickToBottomRef.current = stickyDecision.nextSticky;
                    lastObservedScrollTopRef.current = el.scrollTop;
                    lastObservedScrollHeightRef.current = el.scrollHeight;
                    if (
                      initialScrollReadyRef.current &&
                      !stickToBottomRef.current &&
                      nowMs - threadSwitchAtRef.current > 300 &&
                      nowMs - lastProgrammaticScrollAtRef.current > 180 &&
                      el.scrollTop < 480 &&
                      hasMoreHistory
                    ) {
                      void loadOlderMessages();
                    }
                    if (nowMs - lastProgrammaticScrollAtRef.current > 180) {
                      if (initialScrollReadyRef.current && selectedId && chatStageVisibleRef.current) {
                        savedThreadScrollRef.current.set(selectedId, {
                          atBottom: stickToBottomRef.current,
                          distFromBottom: Math.max(0, distFromBottom),
                        });
                      }
                    }
                    const farUp = distFromBottom > 220 || hasNewerHistoryRef.current;
                    if (farUp !== showScrollDownRef.current) {
                      setShowScrollDown(farUp);
                    }
                    if (!farUp) {
                      setUnreadBelow((prev) => (prev > 0 ? 0 : prev));
                      setLiveUnreadMentionIds((prev) => (prev.size > 0 ? new Set() : prev));
                    }
                    const latestVisible =
                      !hasNewerHistoryRef.current &&
                      isLatestMessageVisibleInViewport(el, visibleMessagesRef.current);
                    if ((distFromBottom < 180 || latestVisible) && selectedId && !hasNewerHistoryRef.current) {
                      tryAutoMarkReadActiveThread({
                        fromUserScroll: nowMs - lastUserScrollIntentAtRef.current < 600,
                      });
                    }
                  });
                }}
                onCopy={(e) => {
                  const target = e.target as HTMLElement | null;
                  if (
                    target &&
                    (target.tagName === "INPUT" ||
                      target.tagName === "TEXTAREA" ||
                      target.isContentEditable)
                  ) {
                    return;
                  }
                  const cleanText = extractCleanSelectionText(window.getSelection());
                  if (cleanText !== null) {
                    e.preventDefault();
                    e.clipboardData.setData("text/plain", cleanText);
                  }
                }}
                className={`relative flex-1 overflow-y-auto px-5 py-2.5 ${
                  selectMode ? "teza-select-mode" : ""
                }`}
              >
              {loadingMessages && messages.length === 0 && (
                <div className="flex h-full items-center justify-center gap-2 text-[14px]" style={{ color: "var(--text-secondary)" }}>
                  <RefreshCw className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                  <span>{t("loadingMessages")}</span>
                </div>
              )}
              {showDirectHistoryRestoreBanner && selectedId && (
                <DirectHistoryRestoreBanner
                  gdriveBusy={gdriveRestoreBusy}
                  onRestoreGoogleDrive={() => void handleRestoreHistoryFromGoogleDrive()}
                  onImportLocalBackup={() =>
                    setLocalBackupModalState({ open: true, tab: "import" })
                  }
                  onDismiss={() => {
                    const tid = selectedId;
                    setDismissedRestoreBannerIds((prev) => {
                      const next = new Set(prev);
                      next.add(tid);
                      return next;
                    });
                  }}
                />
              )}
              {!loadingMessages && messages.length === 0 && (
                <div
                  className={`flex items-center justify-center text-[14px] ${
                    showDirectHistoryRestoreBanner ? "py-10" : "h-full"
                  }`}
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("noMessagesYet")}
                </div>
              )}
              {!loadingMessages &&
                messages.length > 0 &&
                visibleMessages.length === 0 &&
                hiddenRecalledCountInActiveChat > 0 && (
                  <div className="flex h-full flex-col items-center justify-center gap-2.5 text-center text-[13.5px]">
                    <span style={{ color: "var(--text-secondary)" }}>
                      {t("recalledHiddenEmptyNotice", {
                        count: hiddenRecalledCountInActiveChat,
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRecalledDisplayModeChange("show")}
                      className="rounded-full px-3.5 py-1 text-xs font-semibold transition hover:opacity-85"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                      }}
                    >
                      {t("recalledShowAgainBtn")}
                    </button>
                  </div>
                )}
              {hasMoreHistory && (
                <div className="mb-3 flex justify-center">
                  <button
                    type="button"
                    disabled={loadingOlder}
                    onClick={() => void loadOlderMessages()}
                    className="rounded-full px-3.5 py-1 text-[13px] font-medium shadow-xs transition hover:opacity-85 disabled:opacity-60"
                    style={{ background: "var(--pill-bg)", color: "var(--pill-text)" }}
                  >
                    {loadingOlder ? t("loadingOlderMessages") : t("loadOlderMessages")}
                  </button>
                </div>
              )}
              <VirtualizedTimelineRows
                ref={virtualTimelineRef}
                threadId={selectedId}
                timelineMeta={timelineMeta}
                timelineKeys={timelineKeys}
                timelineEstimates={timelineEstimates}
                msgIdToEntryIndex={msgIdToEntryIndex}
                scrollContainerRef={scrollContainerRef}
                messagesContentRef={messagesContentRef}
                bottomRef={bottomRef}
                stickToBottomRef={stickToBottomRef}
                lastProgrammaticScrollAtRef={lastProgrammaticScrollAtRef}
                renderEntry={renderTimelineEntry}
              />
              </div>

              {(unreadMentionIds.length > 0 || showScrollDown || hasNewerHistory) && (
                <div className="pointer-events-none absolute bottom-3.5 right-5 z-20 flex flex-col items-end gap-2.5">
                  {unreadMentionIds.length > 0 && (
                    <button
                      type="button"
                      onClick={handleJumpToNextUnreadMention}
                      title={t("unreadMentionsCornerTitle", { count: unreadMentionIds.length })}
                      aria-label={t("unreadMentionsCornerTitle", {
                        count: unreadMentionIds.length,
                      })}
                      className="teza-anim-float-in pointer-events-auto relative flex h-10 w-10 items-center justify-center rounded-full shadow-lg transition hover:-translate-y-0.5 hover:opacity-95"
                      style={{
                        background: "var(--bg-panel-solid)",
                        color: "var(--accent)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <AtSign className="h-4 w-4" />
                      <span
                        className="absolute -right-1 -top-1.5 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none shadow-sm"
                        style={{
                          background: "var(--accent)",
                          color: "var(--text-on-accent)",
                        }}
                      >
                        {formatCornerBadgeCount(unreadMentionIds.length)}
                      </span>
                    </button>
                  )}

                  {(showScrollDown || hasNewerHistory) && (
                    <button
                      type="button"
                      onClick={() => {
                        if (hasNewerHistory && selectedId) {
                          void reloadLatestMessages(selectedId);
                          return;
                        }
                        stickToBottomRef.current = true;
                        snapScrollToBottom();
                        window.requestAnimationFrame(() => {
                          if (stickToBottomRef.current) {
                            snapScrollToBottom();
                          }
                        });
                        setUnreadBelow(0);
                        setShowScrollDown(false);
                        setLiveUnreadMentionIds((prev) => (prev.size > 0 ? new Set() : prev));
                        if (selectedId) completeMarkReadForThread(selectedId);
                      }}
                      title={t("scrollToBottomTitle")}
                      aria-label={t("scrollToBottomTitle")}
                      className={`teza-anim-float-in pointer-events-auto relative flex h-10 items-center justify-center rounded-full shadow-lg transition hover:-translate-y-0.5 hover:opacity-95 ${
                        unreadBelow > 0 ? "gap-1.5 px-3.5 text-xs font-bold" : "w-10"
                      }`}
                      style={
                        unreadBelow > 0
                          ? {
                              background: "var(--unread-pill-bg)",
                              color: "var(--unread-pill-text)",
                              border: "1px solid var(--unread-pill-border)",
                            }
                          : {
                              background: "var(--bg-panel-solid)",
                              color: "var(--text-primary)",
                              border: "1px solid var(--border-subtle)",
                            }
                      }
                    >
                      <ChevronDown
                        className={unreadBelow > 0 ? "h-4 w-4 shrink-0" : "h-5 w-5"}
                        style={{ color: unreadBelow > 0 ? "currentColor" : "var(--accent)" }}
                      />
                      {unreadBelow > 0 && (
                        <span>
                          {t("unreadNewBelowPill", { count: formatCornerBadgeCount(unreadBelow) })}
                        </span>
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>

            {selectMode ? (
              <footer
                className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-3"
                style={{
                  background: "var(--bg-sidebar)",
                  borderTop: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex min-w-0 flex-col">
                  <div className="text-[14px] font-medium">
                    {t("selectedMessagesCount", { count: selectedMsgIds.size })}
                  </div>
                  <div className="hidden text-[11px] @[540px]:block" style={{ color: "var(--text-secondary)" }}>
                    {t("selectModeDragHint")}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(() => {
                    const copyableList = messages.filter(
                      (x) => selectedMsgIds.has(x.msg_id) && !x.is_recalled,
                    );
                    const forwardableList = copyableList.filter((x) => !x.send_status);
                    const recallableList = collectRecallableMessages(
                      forwardableList,
                      activeThread.kind,
                      shareFileLimits.time_undomsg_secs,
                    );
                    const downloadableItems = collectDownloadableBatchItems(copyableList);
                    const batchBusy = batchDownloadProgress !== null;
                    return (
                      <>
                        <button
                          type="button"
                          data-testid="select-mode-download-btn"
                          disabled={downloadableItems.length === 0 || batchBusy}
                          onClick={() => void handleBatchDownloadSelected(downloadableItems)}
                          className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                          style={{
                            background: "var(--bg-surface)",
                            color: "var(--text-primary)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          {batchBusy ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" />
                              <span>
                                {t("batchDownloadingProgress", {
                                  done: batchDownloadProgress.done,
                                  total: batchDownloadProgress.total,
                                })}
                              </span>
                            </>
                          ) : (
                            <>
                              <Download className="h-4 w-4" />
                              <span>
                                {t("batchDownloadSelectedBtn", {
                                  count: downloadableItems.length,
                                })}
                              </span>
                            </>
                          )}
                        </button>
                        {activeThread.kind !== "cloud" && (
                          <button
                            type="button"
                            data-testid="select-mode-save-cloud-btn"
                            disabled={forwardableList.length === 0 || savingToCloud}
                            onClick={() => void handleSaveSelectedToCloud(forwardableList)}
                            className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--accent)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            {savingToCloud ? (
                              <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>{t("savingToCloudBtn")}</span>
                              </>
                            ) : (
                              <>
                                <Cloud className="h-4 w-4" />
                                <span>{t("saveToCloudSelectedBtn")}</span>
                              </>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid="select-mode-copy-btn"
                          disabled={copyableList.length === 0}
                          onClick={handleCopySelectedMessages}
                          className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                          style={{
                            background: "var(--bg-surface)",
                            color: "var(--text-primary)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <Copy className="h-4 w-4" />
                          <span>{lang === "en" ? "Copy" : lang === "ko" ? "복사" : "Sao chép"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={forwardableList.length === 0}
                          onClick={() => {
                            if (forwardableList.length > 0) setForwardMessages(forwardableList);
                          }}
                          className="tf-btn flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <Forward className="h-4 w-4" />
                          <span>{t("forwardSelected")}</span>
                        </button>
                        {activeThread.kind !== "cloud" && recallableList.length > 0 && (
                          <button
                            type="button"
                            data-testid="select-mode-recall-btn"
                            disabled={bulkRecalling}
                            onClick={() => void handleBulkRecallSelected(recallableList)}
                            className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--status-warn-text)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            {bulkRecalling ? (
                              <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>{t("recallingSelectedBtn")}</span>
                              </>
                            ) : (
                              <>
                                <RotateCcw className="h-4 w-4" />
                                <span>{t("recallSelectedBtn", { count: recallableList.length })}</span>
                              </>
                            )}
                          </button>
                        )}
                      </>
                    );
                  })()}
                  <button
                    type="button"
                    disabled={selectedMsgIds.size === 0}
                    onClick={() => void handleBulkDeleteSelected()}
                    className="flex items-center gap-1.5 rounded-xl bg-rose-600/90 px-3.5 py-2 text-[13.5px] font-semibold text-white transition hover:bg-rose-600 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Trash2 className="h-4 w-4" />
                    <span>{t("deleteLocalSelected")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectMode(false);
                      setSelectedMsgIds(new Set());
                    }}
                    className="hover-surface rounded-xl px-3 py-2 text-[13.5px] font-medium transition"
                    style={{
                      background: "var(--bg-surface)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {t("cancel")}
                  </button>
                </div>
              </footer>
            ) : isGroupSendLocked ? (
              <footer
                data-testid="group-send-locked-banner"
                className="flex shrink-0 items-center justify-center gap-2 px-4 py-3 text-center text-[13px] font-medium"
                style={{
                  background: "var(--bg-sidebar)",
                  borderTop: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                <Lock className="h-4 w-4 shrink-0 opacity-80" />
                <span>{t("groupSendLockedNotice")}</span>
              </footer>
            ) : (
              <Composer
                threadKey={activeThread.id}
                replyTo={
                  replyTo &&
                  !replyTo.is_outgoing &&
                  replyTo.sender_id &&
                  aliasByUid.get(replyTo.sender_id)
                    ? { ...replyTo, sender_name: aliasByUid.get(replyTo.sender_id)! }
                    : replyTo
                }
                focusSignal={replyFocusSeq}
                draft={draftsByThread[activeThread.id] ?? ""}
                onDraftChange={(val, tid) => setDraftForThread(tid ?? activeThread.id, val)}
                pendingAttachments={composerAttachments}
                onAddPendingAttachments={addPendingAttachments}
                onRemovePendingAttachment={removeComposerAttachment}
                onClearPendingAttachments={clearComposerAttachments}
                shareFileLimits={shareFileLimits}
                activeUploads={activeUploads}
                onCancelUpload={handleCancelUpload}
                mentionMembers={composerMentionMembers}
                onSendSticker={handleSendSticker}
                onOpenStickerStore={handleOpenStickerStore}
                onSendGif={handleSendGif}
                onSendVoice={handleSendVoice}
                onCancelReply={() => setReplyTo(null)}
                onSendText={handleSendText}
                onSendLink={handleSendLink}
                onSendAttachment={(att, caption, album) =>
                  composerTargetRef.current === composerTarget && !composerTarget.rootMsgId
                    ? handleSendAttachment(att, caption, { threadId: composerTarget.threadId, album })
                    : Promise.resolve(false)
                }
                onTypingActivity={
                  sendTyping && activeThread.kind !== "cloud"
                    ? () => void bridge.sendTyping(activeThread.id)
                    : undefined
                }
                onBuzz={buzzTarget ? handleSendBuzz : undefined}
                onOpenReminder={
                  activeThread.kind !== "cloud" ? () => setCreateReminderOpen(true) : undefined
                }
                onOpenContactCard={
                  activeThread.kind !== "cloud" ? () => setSendContactCardOpen(true) : undefined
                }
                onOpenBankAccount={!effectiveLocked ? () => setSendBankAccountOpen(true) : undefined}
                onOpenAiCompose={
                  !effectiveLocked
                    ? (apply) =>
                        setAiComposeModalState({
                          view: "text",
                          action: "draft",
                          preset: "custom",
                          recipientName: activeThread.kind === "direct" ? activeThread.title : "",
                          targetName: activeThread.title || activeThread.id,
                          targetThreadId: activeThread.id,
                          accountUid: myProfile?.uid,
                          apply,
                        })
                    : undefined
                }
                onOpenAiCardStudio={
                  !effectiveLocked
                    ? () =>
                        setAiComposeModalState({
                          view: "card",
                          action: "send",
                          preset: "birthday",
                          recipientName: activeThread.kind === "direct" ? activeThread.title : "",
                          targetName: activeThread.title || activeThread.id,
                          targetThreadId: activeThread.id,
                          accountUid: myProfile?.uid,
                        })
                    : undefined
                }
                onOpenLanShare={
                  !effectiveLocked
                    ? (initialPaths?: string[]) => {
                        if (initialPaths && initialPaths.length > 0) {
                          setLanShareInitialPaths(initialPaths);
                          setLanShareInitialMode("send");
                          setLanShareModalOpen(true);
                          return;
                        }
                        void handleQuickShareFromComposer();
                      }
                    : undefined
                }
                peerOnSameLan={activeThreadHasLanPeer}
                onOpenPoll={
                  canCreateGroupPoll ? () => setCreatePollOpen(true) : undefined
                }
                onOpenSchedule={() => {
                  setScheduledInitialThreadId(activeThread.id);
                  setScheduledModalOpen(true);
                }}
                quickMessages={quickMessages}
                onOpenQuickMessagesModal={() => setQuickMessagesModalOpen(true)}
                draftTranslateConfig={draftTranslateConfig}
                draftTranslateResumeSeq={draftTranslateResumeSeq}
                onOpenTranslateSettings={() => setTranslateModalOpen(true)}
                onOpenAiTranslateSetup={handleOpenDraftAiTranslateSetup}
                onOpenStorageSettings={() => {
                  setSettingsInitialTab("storage");
                  setSettingsOpen(true);
                }}
                onSendLibraryItem={async (libItem) => {
                  if (!activeThread?.id || effectiveLocked) return;
                  try {
                    await bridge.mediaLibrarySendItem(activeThread.id, libItem.id, "");
                  } catch (err) {
                    showError(err);
                  }
                }}
                onOpenMemeStudio={
                  !effectiveLocked && composerTarget.accountUid
                    ? () => {
                        const title = activeThread?.title || composerTarget.threadId;
                        const rootId = composerTarget.rootMsgId;
                        const session: MemeStudioSession = {
                          target: composerTarget,
                          selection: {
                            kind: "text",
                            threadId: composerTarget.threadId,
                            msgId: "blank",
                            text: "",
                            rawText: "",
                          },
                          destination: rootId
                            ? tRef.current("replyThreadTitle", {
                                title,
                                count: replyGraphRef.current?.repliesByRoot[rootId]?.length ?? 0,
                              })
                            : title,
                          source: { kind: "blank" },
                        };
                        memeStudioRef.current = session;
                        setMemeStudio(session);
                      }
                    : undefined
                }
                onOpenAiSettings={() => {
                  setSettingsInitialTab("ai");
                  setSettingsOpen(true);
                }}
                buzzCooldownSec={buzzCooldownSec}
                sendOnEnter={sendOnEnter}
                stickerSuggestEnabled={stickerSuggestEnabled}
                hasBlockingOverlay={hasBlockingOverlay}
                isLocked={effectiveLocked}
                tourShowcase={composerTourShowcase}
                onRtfExpandedChange={setMainRtfModalOpen}
                globalPasteFallback={!activeThreadRootId && !effectiveLocked && !hasBlockingOverlay}
                onCaptureScreen={(opts) => void handleCaptureScreenRegion(opts)}
                capturingScreen={capturingScreen}
                captureHideHotkey={captureHotkeys.hide_hotkey}
                captureIncludeHotkey={captureHotkeys.include_hotkey}
                onEditPendingImage={(attId) => void handleEditPendingImage(attId)}
                onError={showError}
              />
            )}
          </>
          )
        ) : (
          <div
            className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-sm"
            style={{ color: "var(--text-secondary)" }}
          >
            <span>{t("selectConversationPrompt")}</span>
            {layout.mode === "single" && (
              <button
                type="button"
                onClick={() => setMobilePane("list")}
                className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{t("backToConversationList")}</span>
              </button>
            )}
          </div>
        )}
      </main>

      {miniAppSidePanelOpen && !miniAppFullMode && !aiChatOpen && (() => {
        const panelNode = (
          <Suspense fallback={null}>
            <MiniAppSidePanel
              open
              fullMode={false}
              isLocked={effectiveLocked}
              theme={theme}
              activeThread={
                activeThread
                  ? {
                      threadId: activeThread.id,
                      title: activeThread.title,
                      kind: activeThread.kind,
                    }
                  : null
              }
              personalApps={miniApps}
              groupActiveApps={activeGroupApprovedMiniApps}
              session={activeMiniAppSession}
              loading={miniAppSessionLoading}
              error={miniAppSessionError}
              permissions={activeMiniAppPermissions}
              forwardedEvent={forwardedToMiniApp}
              groupDbEvent={groupDbUpdateForMiniApp}
              onSelectApp={(appId, opts) =>
                void openMiniAppWithPermissionCheck({
                  appId,
                  mode: "side-panel",
                  groupId: opts?.groupId ?? null,
                })
              }
              onReloadSession={handleReloadMiniAppSession}
              onToggleFullMode={() => setMiniAppFullMode(true)}
              onOpenHub={() => {
                setMiniAppFullMode(false);
                setWebAppHubOpen(true);
              }}
              onClose={handleCloseMiniAppSidePanel}
              onForwardedConsumed={handleForwardedMiniAppConsumed}
              onSetPermission={handleSetMiniAppPermission}
              onPermissionRequired={handleMiniAppPermissionRequired}
              onRpcError={showError}
            />
          </Suspense>
        );
        if (layout.autoCompactDrawer) {
          return (
            <>
              <div
                className="fixed inset-0 z-30 bg-black/40"
                onClick={handleCloseMiniAppSidePanel}
              />
              <div className="miniapp-compact-overlay teza-anim-slide-right fixed inset-y-0 right-0 z-40 flex w-[min(420px,100vw)] overflow-hidden shadow-2xl">
                {panelNode}
              </div>
            </>
          );
        }
        return panelNode;
      })()}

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
        </>
      )}

      <AppContextMenus
        threadMenu={threadMenu}
        threadMenuTop={threadMenuTop}
        threadMenuRef={threadMenuRef}
        threadMenuTtlExpanded={threadMenuTtlExpanded}
        threadMenuFoldersExpanded={threadMenuFoldersExpanded}
        threadTtlSavingId={threadTtlSavingId}
        muteTickNow={muteTickNow}
        customFolders={customFolders}
        renderFolderIcon={renderFolderIcon}
        formatMuteUntil={formatMuteUntil}
        onCloseThreadMenu={() => setThreadMenu(null)}
        onToggleThreadMenuTtlExpanded={() => setThreadMenuTtlExpanded((v) => !v)}
        onToggleThreadMenuFoldersExpanded={() => setThreadMenuFoldersExpanded((v) => !v)}
        onOpenChatPopout={handleOpenChatPopout}
        onOpenEditAlias={(th) =>
          setAliasModalTarget({
            uid: th.id,
            title: th.title,
            alias: th.alias,
            originalName: th.original_name,
            avatar: th.avatar,
          })
        }
        onTogglePin={handleTogglePin}
        onMarkRead={handleMarkRead}
        onMarkUnread={handleMarkUnread}
        onToggleMute={handleToggleMute}
        onToggleLowPriority={handleToggleLowPriority}
        onRequestHideThread={handleRequestHideThread}
        onToggleArchive={handleToggleArchive}
        onStartThreadBatchSelect={(th) =>
          setThreadBatchSelectSeed((prev) => ({
            threadId: th.id,
            seq: (prev?.seq ?? 0) + 1,
          }))
        }
        onSetThreadTtl={handleSetThreadTtl}
        onToggleThreadInFolder={handleToggleThreadInFolder}
        onOpenManageFolders={() => {
          setEditingFolder(null);
          setFolderModalOpen(true);
        }}
        onOpenDeleteThreadDialog={handleOpenDeleteThreadDialog}
        onOpenLeaveGroupDialog={handleOpenLeaveGroupDialog}
        folderMenu={folderMenu}
        folderMenuRef={folderMenuRef}
        folderMenuConfirmDelete={folderMenuConfirmDelete}
        onCloseFolderMenu={() => setFolderMenu(null)}
        onMarkFolderRead={handleMarkFolderRead}
        onEditFolder={(cf) => {
          setEditingFolder(cf);
          setFolderModalOpen(true);
        }}
        onSetFolderMenuConfirmDelete={setFolderMenuConfirmDelete}
        onConfirmDeleteFolder={(fid) => {
          void bridge.deleteChatFolder(fid).then((list) => {
            setCustomFolders(list);
            if (folder === `custom:${fid}`) setFolder("priority");
          });
        }}
        drawerContextMenu={drawerContextMenu}
        onCloseDrawerContextMenu={() => setDrawerContextMenu(null)}
        onJumpToActiveThreadMsg={jumpToActiveThreadMsg}
        onOpenExternalUrl={handleOpenExternalUrl}
        onSaveRemoteFile={handleSaveRemoteFile}
        onForwardSingleMessage={(msg) => setForwardMessages([msg])}
        onEvictDrawerItemLocal={handleEvictDrawerItemLocal}
        onDeleteDrawerItemForMe={async (msg) => {
          await handleDeleteLocalMessage(msg);
          await refreshActiveThreadStorageUsage(msg.thread_id);
        }}
        leaveGroupTarget={leaveGroupTarget}
        leaveGroupSilent={leaveGroupSilent}
        leaveGroupBusy={leaveGroupBusy}
        leaveGroupError={leaveGroupError}
        onSetLeaveGroupSilent={setLeaveGroupSilent}
        onCloseLeaveGroupDialog={() => {
          setLeaveGroupTarget(null);
          setLeaveGroupError(null);
        }}
        onConfirmLeaveGroup={handleConfirmLeaveGroup}
        deleteForEveryoneOpen={Boolean(deleteForEveryoneTarget)}
        deleteForEveryoneBusy={deleteForEveryoneBusy}
        onCloseDeleteForEveryone={() => setDeleteForEveryoneTarget(null)}
        onConfirmDeleteForEveryone={handleConfirmDeleteForEveryone}
        deleteThreadTarget={deleteThreadTarget}
        deleteThreadBusy={deleteThreadBusy}
        deleteThreadError={deleteThreadError}
        onCloseDeleteThreadDialog={() => {
          setDeleteThreadTarget(null);
          setDeleteThreadError(null);
        }}
        onConfirmDeleteThreadHistory={handleConfirmDeleteThreadHistory}
      />

      {utilityModals}

      {quickSearchOpen && (
        <Suspense fallback={null}>
          <QuickSearchModal
            open={quickSearchOpen}
            isLocked={effectiveLocked}
            threads={threads}
            recalledDisplayMode={recalledDisplayMode}
            onClose={() => setQuickSearchOpen(false)}
            onSelectMessage={(hit) => void handleSelectSearchResult(hit)}
            onSelectThread={(threadId) => openThreadById(threadId)}
            onRequestUnlockHiddenThread={handleRequestOpenHiddenThread}
            onFindPhone={(phone) => {
              setFindUserInitialPhone(phone);
              setFindUserOpen(true);
            }}
          />
        </Suspense>
      )}

      {activeThread && activeThread.kind === "group" && addMembersOpen && (
        <Suspense fallback={null}>
          <AddGroupMembersModal
            open={addMembersOpen}
            isLocked={effectiveLocked}
            threadId={activeThread.id}
            groupTitle={activeThread.title}
            threads={nonHiddenThreads}
            existingMemberIds={(activeThreadDetails?.members ?? activeMentionMembers).map((m) => m.id)}
            onClose={() => setAddMembersOpen(false)}
            onAdded={(res) => {
              if (res.added.length > 0) {
                setDetailsRefreshTick((n) => n + 1);
              }
            }}
          />
        </Suspense>
      )}

      {activeThread && createReminderOpen && (
        <Suspense fallback={null}>
          <CreateReminderModal
            open={createReminderOpen}
            isLocked={effectiveLocked}
            threadTitle={activeThread.title}
            onClose={() => setCreateReminderOpen(false)}
            onSubmit={async (title, startTimeMs, repeat) => {
              const msg = await bridge.createReminder(
                activeThread.id,
                title,
                startTimeMs,
                repeat,
              );
              setMessages((prev) => upsertMsg(prev, msg));
              setThreads((prev) => bumpThreadList(prev, msg, false));
              setBoardRefreshTick((n) => n + 1);
              snapScrollToBottom();
            }}
          />
        </Suspense>
      )}

      {joinGroupLinkOpen && (
        <Suspense fallback={null}>
          <JoinGroupByLinkModal
            open={joinGroupLinkOpen}
            initialLink={joinGroupInitialLink}
            isLocked={effectiveLocked}
            onClose={() => setJoinGroupLinkOpen(false)}
            onJoined={() => {
              void refreshThreadsSilently();
            }}
            onOpenGroup={(gid) => {
              setContactsOpen(false);
              openThreadById(gid);
            }}
          />
        </Suspense>
      )}

      {activeThread && sendContactCardOpen && (
        <Suspense fallback={null}>
          <SendContactCardModal
            open={sendContactCardOpen}
            isLocked={effectiveLocked}
            threadTitle={activeThread.title}
            candidates={orderedContacts}
            onClose={() => setSendContactCardOpen(false)}
            onSubmit={async (contact, phoneNumber) => {
              const msg = await bridge.sendContactCard(activeThread.id, {
                userId: contact.userId,
                displayName: contact.displayName,
                avatar: contact.avatar,
                phoneNumber,
              });
              setMessages((prev) => upsertMsg(prev, msg));
              setThreads((prev) => bumpThreadList(prev, msg, false));
              snapScrollToBottom();
            }}
          />
        </Suspense>
      )}

      {activeThread && sendBankAccountOpen && (
        <Suspense fallback={null}>
          <SendBankAccountModal
            open={sendBankAccountOpen}
            threadTitle={activeThread.title}
            onClose={() => setSendBankAccountOpen(false)}
            onSendQrCard={async (file, caption) => {
              const att: PendingAttachment = {
                kind: "raw",
                file,
                fileName: file.name,
                sizeBytes: file.size,
                isImage: true,
                previewUrl: null,
                skipNormalize: true,
              };
              const sent = await handleSendAttachment(att, caption);
              if (sent === false) {
                throw new Error(t("bankSendFailed"));
              }
            }}
            onSendText={async (text) => {
              const sent = await handleSendText(text);
              if (sent === false) {
                throw new Error(t("bankSendFailed"));
              }
            }}
          />
        </Suspense>
      )}

      {activeMemeStudio && (
        <Suspense fallback={null}>
          <MemeStudioModal
            source={activeMemeStudio.source}
            destination={activeMemeStudio.destination}
            canAttach={!isGroupSendLocked}
            aiConfig={memeAiConfig}
            relayEnabled={Boolean(relayCfg?.enabled)}
            onOpenAiSettings={() => {
              closeMemeStudio();
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onClose={() => {
              if (memeStudioRef.current === activeMemeStudio) closeMemeStudio();
            }}
            onAttach={async (file, signal) => {
              await validateMemeStudio(activeMemeStudio);
              signal.throwIfAborted();
              if (!isCurrentMemeStudio(activeMemeStudio) || groupSendLockedRef.current) {
                throw new DOMException("", "AbortError");
              }
              const att = createMemeAttachment(file, activeMemeStudio.target);
              if (!addPendingAttachments([att])) throw new Error(t("composerAttachmentsMaxLimit", { max: MAX_STAGED_ATTACHMENTS }));
              closeMemeStudio();
              setReplyFocusSeq((n) => n + 1);
            }}
          />
        </Suspense>
      )}

      {aiComposeModalState && authed && aiComposeModalState.accountUid === myProfile?.uid && (
        <Suspense fallback={null}>
          <AiComposeModal
            key={aiComposeModalState.targetThreadId}
            initialView={aiComposeModalState.view}
            initialPreset={aiComposeModalState.preset}
            initialRecipientName={aiComposeModalState.recipientName}
            action={aiComposeModalState.action}
            destination={aiComposeModalState.targetName}
            isLocked={effectiveLocked || aiTranslateSetupOpen || translateModalOpen || settingsOpen}
            onClose={() => setAiComposeModalState(null)}
            onOpenAiSetup={() => {
              setAiComposeModalState(null);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onApply={async (res) => {
              const { action, accountUid, targetThreadId, apply } = aiComposeModalState;
              if (!targetThreadId || effectiveLockedRef.current || !authedRef.current || myProfileRef.current?.uid !== accountUid) {
                throw new Error(t("sendErrorFallback"));
              }
              if (action === "draft") {
                if (!apply || selectedIdRef.current !== targetThreadId) {
                  throw new Error(lang === "en" ? "The chat has changed. Your draft was not replaced." : lang === "ko" ? "채팅이 변경되어 초안을 바꾸지 않았습니다." : "Hội thoại đã thay đổi. Bản nháp chưa bị thay thế.");
                }
                apply(res.text, res.text_styles);
                return;
              }
              const sent = await sendTextInternal(targetThreadId, res.text, null, undefined, 0, res.text_styles);
              if (!sent) throw new Error(t("sendErrorFallback"));
            }}
            onSubmitFile={async (file, caption) => {
              const { targetThreadId, accountUid } = aiComposeModalState;
              if (!targetThreadId || effectiveLockedRef.current || !authedRef.current || myProfileRef.current?.uid !== accountUid) {
                throw new Error(t("sendErrorFallback"));
              }
              const att: PendingAttachment = {
                kind: "raw",
                file,
                fileName: file.name,
                sizeBytes: file.size,
                isImage: true,
                previewUrl: null,
                skipNormalize: true,
              };
              const sent = await handleSendAttachment(att, caption, { threadId: targetThreadId });
              if (sent === false) {
                throw new Error(t("sendFailedPrefix"));
              }
            }}
          />
        </Suspense>
      )}

      {lanShareModalOpen && (
        <Suspense fallback={null}>
          <LanShareModal
            open={lanShareModalOpen}
            initialMode={lanShareInitialMode}
            initialPaths={lanShareInitialPaths}
            activeThreadTitle={activeThread?.title ?? null}
            activeThreadKind={activeThread?.kind ?? null}
            peerOnSameLan={activeThreadHasLanPeer}
            onClose={() => {
              setLanShareModalOpen(false);
              setLanShareInitialPaths([]);
            }}
            onSendChatMessage={
              activeThread && !effectiveLocked
                ? async (text) => {
                    const sent = await handleSendText(text);
                    if (sent === false) {
                      throw new Error(t("sendFailedPrefix"));
                    }
                  }
                : undefined
            }
            onOpenExternalUrl={handleOpenExternalUrl}
          />
        </Suspense>
      )}

      {quickVietQrTransfer && (
        <Suspense fallback={null}>
          <QuickVietQrModal
            transfer={quickVietQrTransfer}
            isLocked={effectiveLocked}
            onClose={() => setQuickVietQrTransfer(null)}
          />
        </Suspense>
      )}

      {activeThread && activeThread.kind === "group" && createPollOpen && (
        <Suspense fallback={null}>
          <CreatePollModal
            open={createPollOpen}
            isLocked={effectiveLocked}
            groupTitle={activeThread.title}
            onClose={() => setCreatePollOpen(false)}
            onSubmit={async (payload) => {
              const msg = await bridge.createPoll(
                activeThread.id,
                payload.question,
                payload.options,
                payload.expiredTimeMs,
                payload.allowMulti,
                payload.allowAddOption,
                payload.isAnonymous,
              );
              setMessages((prev) => upsertMsg(prev, msg));
              setThreads((prev) => bumpThreadList(prev, msg, false));
              snapScrollToBottom();
            }}
          />
        </Suspense>
      )}

      {(forwardMessages.length > 0 || forwardCaptureAttachment !== null) && (
        <Suspense fallback={null}>
          <ForwardModal
            messages={forwardMessages}
            captureAttachment={forwardCaptureAttachment}
            threads={nonHiddenThreads}
            isLocked={effectiveLocked}
            onClose={() => {
              setForwardMessages([]);
              setForwardCaptureAttachment(null);
            }}
            onSendAttachmentTo={async (targetThreadIds, attachment, caption) => {
              try {
                let sentCount = 0;
                let lastErr: unknown = null;
                for (const targetThreadId of targetThreadIds) {
                  try {
                    const sent = await handleSendAttachmentRef.current(attachment, caption, {
                      threadId: targetThreadId,
                    });
                    if (sent) {
                      sentCount += 1;
                    }
                  } catch (err) {
                    lastErr = err;
                  }
                }
                if (sentCount === 0) {
                  throw lastErr ?? new Error("Gửi ảnh chụp màn hình thất bại");
                }
                showSocialNotice(
                  tRef.current("forwardSuccessToast", { count: sentCount }),
                  "success",
                );
                if (lastErr && sentCount < targetThreadIds.length) {
                  showError(lastErr);
                }
                return true;
              } catch (err) {
                showError(err);
                return false;
              }
            }}
            onForwardTo={async (targetThreadIds, msgs) => {
              try {
                let forwardedCount = 0;
                const succeededTargets = new Set<string>();
                let refreshedActive = false;
                let lastForwardErr: unknown = null;
                if (targetThreadIds.length > 1) {
                  for (const msg of msgs) {
                    if (msg.is_recalled) continue;
                    const srcTid = msg.thread_id || selectedIdRef.current || selectedId || "";
                    const batchSucceededTids = new Set<string>();
                    try {
                      const batchSent = await bridge.forwardMessageBatch(
                        srcTid,
                        msg.msg_id,
                        targetThreadIds,
                      );
                      for (const sent of batchSent) {
                        batchSucceededTids.add(sent.thread_id);
                        succeededTargets.add(sent.thread_id);
                        forwardedCount += 1;
                        setThreads((prev) => bumpThreadList(prev, sent, false));
                        if (sent.thread_id === selectedIdRef.current) {
                          setMessages((prev) => upsertMsg(prev, sent));
                          refreshedActive = true;
                        }
                      }
                    } catch (err) {
                      lastForwardErr = err;
                    }
                    const missingTargets = targetThreadIds.filter(
                      (tid) => !batchSucceededTids.has(tid),
                    );
                    for (const targetThreadId of missingTargets) {
                      try {
                        const sent = await bridge.forwardMessage(srcTid, msg.msg_id, targetThreadId, {
                          text: msg.text,
                          msgType: msg.msg_type,
                          attachmentUrl: msg.attachment_url,
                          attachmentName: msg.attachment_name,
                        });
                        succeededTargets.add(targetThreadId);
                        forwardedCount += 1;
                        setThreads((prev) => bumpThreadList(prev, sent, false));
                        if (targetThreadId === selectedIdRef.current) {
                          setMessages((prev) => upsertMsg(prev, sent));
                          refreshedActive = true;
                        }
                      } catch (err) {
                        lastForwardErr = err;
                      }
                    }
                  }
                } else {
                  for (const targetThreadId of targetThreadIds) {
                    let forwardedAnyForTarget = false;
                    for (const msg of msgs) {
                      if (msg.is_recalled) continue;
                      const sent = await bridge.forwardMessage(
                        msg.thread_id || selectedIdRef.current || selectedId || "",
                        msg.msg_id,
                        targetThreadId,
                        {
                          text: msg.text,
                          msgType: msg.msg_type,
                          attachmentUrl: msg.attachment_url,
                          attachmentName: msg.attachment_name,
                        },
                      );
                      forwardedAnyForTarget = true;
                      succeededTargets.add(targetThreadId);
                      forwardedCount += 1;
                      setThreads((prev) => bumpThreadList(prev, sent, false));
                      if (targetThreadId === selectedIdRef.current) {
                        setMessages((prev) => upsertMsg(prev, sent));
                      }
                    }
                    if (forwardedAnyForTarget && targetThreadId === selectedIdRef.current) {
                      refreshedActive = true;
                    }
                  }
                }
                if (forwardedCount === 0) {
                  throw lastForwardErr ?? new Error("Chuyển tiếp tin nhắn thất bại");
                }
                if (refreshedActive) {
                  setDetailsRefreshTick((n) => n + 1);
                  setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
                }
                setSelectMode(false);
                setSelectedMsgIds(new Set());
                showSocialNotice(
                  tRef.current("forwardSuccessToast", {
                    count: Math.max(1, succeededTargets.size),
                  }),
                  "success",
                );
                if (lastForwardErr && succeededTargets.size < targetThreadIds.length) {
                  showError(lastForwardErr);
                }
                return true;
              } catch (err) {
                showError(err);
                return false;
              }
            }}
          />
        </Suspense>
      )}

      {quickMessagesModalOpen && (
        <Suspense fallback={null}>
          <QuickMessagesModal
            open={quickMessagesModalOpen}
            isLocked={effectiveLocked}
            items={quickMessages}
            loading={quickMessagesLoading}
            onRefresh={refreshQuickMessages}
            onItemsChange={setQuickMessages}
            onSelectInsert={activeThread ? handleInsertQuickMessageFromModal : undefined}
            onClose={() => setQuickMessagesModalOpen(false)}
          />
        </Suspense>
      )}

      {stickerStoreOpen && !effectiveLocked && (
        <Suspense fallback={null}>
          <StickerStoreModal
            open={stickerStoreOpen}
            initialCateId={stickerStoreInitialCateId}
            onClose={() => {
              setStickerStoreOpen(false);
              setStickerStoreInitialCateId(null);
            }}
            onSendSticker={
              activeThread ? (sticker) => void handleSendSticker(sticker) : undefined
            }
            onShowNotice={showSocialNotice}
            onError={showError}
          />
        </Suspense>
      )}

      {profileUid && (
        <Suspense fallback={null}>
          <UserProfileModal
            userId={profileUid}
            isLocked={effectiveLocked}
            initialProfile={profileInitial}
            tezaStatus={getTezaPeerStatus(profileUid)}
            onClose={() => {
              setProfileUid(null);
              setProfileInitial(null);
            }}
            onOpenImage={openLightboxForUrl}
            onOpenGroup={handleOpenMutualGroup}
            onStartChat={handleStartChatFromProfile}
            onRelationshipChanged={handleRelationshipChanged}
            onProfileUpdated={handleSelfProfileUpdated}
            onAliasUpdated={handleAliasUpdatedExternal}
          />
        </Suspense>
      )}

      <EditAliasModal
        target={aliasModalTarget}
        busy={aliasSaving}
        onClose={() => setAliasModalTarget(null)}
        onSave={handleSaveAliasForUid}
      />

      <EditGroupNameModal
        target={groupRenameModalTarget}
        busy={groupRenameModalSaving}
        onClose={() => setGroupRenameModalTarget(null)}
        onSave={handleSaveGroupNameModal}
      />

      {mediaHubOpen && (
        <Suspense fallback={null}>
          <MediaHubModal
            open={mediaHubOpen}
            isLocked={effectiveLocked}
            initialThreadId={mediaHubInitialThreadId}
            threads={threads}
            onClose={() => setMediaHubOpen(false)}
            onJumpToMessage={(tid, mid, hint) => {
              setContactsOpen(false);
              handleJumpToPipMessage(tid, mid, hint);
            }}
            onOpenLightbox={(item: MediaHubItemDto, allVisual: MediaHubItemDto[]) => {
              const gallery: LightboxItem[] = allVisual
                .filter((it) => Boolean(it.attachment_url))
                .map((it): LightboxItem & { thumbUrl?: string } => ({
                  url: normalizeMediaRequestUrl(it.attachment_url) || it.attachment_url || "",
                  title: it.attachment_name || it.thread_title || "Media",
                  kind: it.category === "video" ? "video" : "image",
                  threadId: it.thread_id,
                  msgId: it.msg_id,
                  thumbUrl: normalizeMediaRequestUrl(it.thumb_url) || it.thumb_url || undefined,
                }));
              const idx = gallery.findIndex(
                (g) => g.msgId === item.msg_id && g.threadId === item.thread_id,
              );
              if (idx >= 0) {
                openMediaLightbox(gallery, idx);
              } else if (item.attachment_url) {
                const singleItem: LightboxItem & { thumbUrl?: string } = {
                  url: normalizeMediaRequestUrl(item.attachment_url) || item.attachment_url,
                  title: item.attachment_name || item.thread_title || "Media",
                  kind: item.category === "video" ? "video" : "image",
                  threadId: item.thread_id,
                  msgId: item.msg_id,
                  thumbUrl: normalizeMediaRequestUrl(item.thumb_url) || item.thumb_url || undefined,
                };
                openMediaLightbox([singleItem], 0);
              }
            }}
            onSaveFile={(url, fileName, ref) => handleSaveRemoteFile(url, fileName, ref)}
            onOpenExternalUrl={(url) => handleOpenExternalUrl(url)}
            onNotify={(msg) => showSocialNotice(msg, "info")}
            onStorageChanged={() => {
              for (const m of messagesRef.current) {
                invalidateCachedMediaUrl(m.attachment_url);
                invalidateCachedMediaUrl(m.thumb_url);
              }
              if (threadDetails) {
                for (const it of [
                  ...threadDetails.media_items,
                  ...threadDetails.file_items,
                  ...threadDetails.link_items,
                ]) {
                  invalidateCachedMediaUrl(it.attachment_url);
                  invalidateCachedMediaUrl(it.thumb_url);
                }
              }
              visitDrawerUrls(invalidateCachedMediaUrl);
              if (activeThread?.id) void refreshActiveThreadStorageUsage(activeThread.id);
            }}
          />
        </Suspense>
      )}

      {phoneSyncModalOpen && (
        <Suspense fallback={null}>
          <PhoneSyncModal
            open={phoneSyncModalOpen}
            isLocked={effectiveLocked}
            connStatus={connStatus}
            postLoginPrompt={phoneSyncPostLoginBanner}
            initialSyncStatus={phoneSyncStatus}
            initialRelinkProgress={phoneRelinkProgress}
            onClose={() => {
              setPhoneSyncModalOpen(false);
              setPhoneSyncPostLoginBanner(false);
            }}
            onStorageStatsChanged={() => {
              if (activeThread?.id) void refreshActiveThreadStorageUsage(activeThread.id);
            }}
          />
        </Suspense>
      )}

      {lightboxState && (
        <Suspense fallback={null}>
          <MediaLightbox
            items={lightboxState.items}
            activeIndex={lightboxState.index}
            isLocked={effectiveLocked}
            onIndexChange={(idx) =>
              setLightboxState((prev) => (prev ? { ...prev, index: idx } : null))
            }
            onClose={() => setLightboxState(null)}
            onNotify={showError}
            onOpenAiSetup={() => {
              setLightboxState(null);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onJumpToMessage={(item) => {
              if (!item.msgId) return;
              setMediaHubOpen(false);
              setContactsOpen(false);
              handleJumpToPipMessage(item.threadId || selectedIdRef.current || "", item.msgId, {
                attachmentUrl: item.url || null,
                thumbUrl: item.thumbUrl ?? null,
              });
            }}
            onOpenVideoPip={(item, currentTime, autoPlay) =>
              handleOpenMediaVideoPip({
                url: item.url,
                title: item.title,
                threadId: item.threadId,
                msgId: item.msgId,
                initialTime: currentTime,
                autoPlay,
              })
            }
          />
        </Suspense>
      )}

      {floatingMediaVideo && (
        <Suspense fallback={null}>
          <MediaVideoPip
            video={floatingMediaVideo}
            isLocked={effectiveLocked}
            onClose={() => setFloatingMediaVideo(null)}
            onExpandToLightbox={(video, currentTime) => {
              setFloatingMediaVideo(null);
              openLightboxForVideo(video.url, video.title, {
                threadId: video.threadId,
                msgId: video.msgId,
                initialTime: currentTime,
              });
            }}
            onJumpToMessage={handleJumpToPipMessage}
          />
        </Suspense>
      )}

      {screenshotEditor && (
        <Suspense fallback={null}>
          <ScreenshotEditorModal
            open
            isLocked={effectiveLocked}
            sourceUrl={screenshotEditor.sourceUrl}
            initialMode={screenshotEditor.initialMode}
            monitors={screenshotEditor.monitors}
            activeMonitorIndex={screenshotEditor.activeMonitorIndex}
            hideWindowOnCapture={hideWindowOnCapture}
            capturing={capturingScreen}
            canRecapture={screenshotEditor.canRecapture}
            onToggleHideWindow={(val) => {
              setHideWindowOnCapture(val);
              try {
                localStorage.setItem("teza.screenshotHideWindow", val ? "1" : "0");
              } catch {
              }
            }}
            onRecapture={(opts) => {
              void handleCaptureScreen({
                monitorIndex: opts.monitorIndex,
                captureAll: opts.captureAll,
              });
            }}
            onRecaptureRegion={() => {
              void handleCaptureScreenRegion({ hideWindow: hideWindowOnCapture });
            }}
            onClose={closeScreenshotEditor}
            onAttach={(att, cap) => {
              const editId = screenshotEditor.editingAttachmentId;
              const isEditingExisting =
                screenshotEditor.initialMode === "annotate" && !screenshotEditor.canRecapture;
              const withId: PendingAttachment = {
                ...att,
                id:
                  isEditingExisting && editId
                    ? editId
                    : att.id ?? `raw-${Date.now()}-${++outboxSeqRef.current}`,
              };
              if (isEditingExisting) {
                const cur = pendingAttachmentsRef.current;
                const matchIdx = editId ? cur.findIndex((item) => item.id === editId) : -1;
                if (matchIdx >= 0) {
                  replacePendingAttachments(cur.map((item, i) => (i === matchIdx ? withId : item)));
                } else if (!editId) {
                  replacePendingAttachments([...cur.filter((item) => item.memeTarget), withId]);
                } else {
                  const added = addPendingAttachments([withId]);
                  if (!added) return false;
                }
              } else {
                const added = addPendingAttachments([withId]);
                if (!added) return false;
              }
              const draftKey =
                selectedId && activeThreadRootIdRef.current
                  ? `${selectedId}:thread:${activeThreadRootIdRef.current}`
                  : selectedId;
              if (draftKey && cap.trim()) {
                const existing = draftsSnapshotRef.current[draftKey] ?? "";
                const nextDraft = existing.trim() ? `${existing}\n${cap}` : cap;
                setDraftForThread(draftKey, nextDraft);
              }
              return true;
            }}
            onSend={async (att, cap) => {
              const sent = await handleSendAttachment(att, cap, {
                rootMsgId: activeThreadRootIdRef.current ?? undefined,
              });
              const isEditingExisting =
                screenshotEditor.initialMode === "annotate" && !screenshotEditor.canRecapture;
              if (sent && isEditingExisting) {
                const editId = screenshotEditor.editingAttachmentId;
                if (editId) {
                  const idx = pendingAttachmentsRef.current.findIndex((item) => item.id === editId);
                  if (idx >= 0) {
                    removePendingAttachment(idx);
                  }
                } else {
                  replacePendingAttachments(pendingAttachmentsRef.current.filter((item) => item.memeTarget));
                }
              }
              return sent;
            }}
            onError={showError}
          />
        </Suspense>
      )}

      {!effectiveLocked && (activeDownloads.length > 0 || completedDownload !== null) && (
        <Suspense fallback={null}>
          <DownloadOverlay
            isLocked={effectiveLocked}
            activeDownloads={activeDownloads}
            completedDownload={completedDownload}
            onDismissCompleted={() => setCompletedDownload(null)}
            onOpenFile={(path) => bridge.openSavedFile(path)}
            onRevealFile={(path) => bridge.revealSavedFile(path)}
            onError={showError}
          />
        </Suspense>
      )}

      {hasActiveVideoCall && callState.active && (
        <Suspense fallback={null}>
          <VideoCallOverlay
            active={callState.active}
            telemetry={callTelemetry}
            devices={callDevices}
            devicesLoading={callDevicesLoading}
            cameraDevices={cameraDevices}
            selectedCameraId={selectedCameraId}
            localStream={localVideoStream}
            localCameraStatus={localCameraStatus}
            localCameraError={localCameraError}
            hasRemoteVideoFrame={hasRemoteVideoFrame}
            remoteVideoDims={remoteVideoDims}
            busy={callActionBusy}
            muteBusy={callMuteBusy}
            cameraBusy={callCameraBusy}
            hangupBusy={callHangupBusy}
            recordingActive={callRecordingActive}
            recordingBusy={callRecordingBusy}
            onToggleRecording={() => void handleToggleCallRecording()}
            captionsActive={callCaptionState.active}
            captionsBusy={callCaptionBusy}
            latestCaptions={latestVideoCaptions}
            onToggleCaptions={() => void handleToggleCallCaptions()}
            onOpenCaptionsPanel={() => setCallCaptionsPanelOpen(true)}
            minimized={videoOverlayMode === "minimized"}
            viewMode={videoOverlayMode === "minimized" ? "floating" : videoOverlayMode}
            onViewModeChange={(mode) => setVideoOverlayMode(mode)}
            onCollapseToBar={() => setVideoOverlayMode("minimized")}
            onSystemPipChange={setVideoSystemPipActive}
            onRemoteCanvasChange={handleRemoteCanvasChange}
            onToggleMute={(nextMuted) => void handleToggleCallMute(nextMuted)}
            onToggleCamera={(nextEnabled) => void handleToggleCallCamera(nextEnabled)}
            onReconnectAudio={() => void handleReconnectCallAudio()}
            onHangup={() => void handleHangupCall()}
            onMinimize={() => setVideoOverlayMode("floating")}
            onSelectThread={(partnerId) => openThreadById(partnerId)}
            onRefreshDevices={refreshCallDevices}
            onRefreshCameras={refreshCameraDevices}
            onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
            onSelectCamera={handleSelectCameraDevice}
          />
        </Suspense>
      )}

      {callCaptionsPanelOpen && !isLocked && (
        <Suspense fallback={null}>
          <CallCaptionsOverlay
            open={callCaptionsPanelOpen}
            isCallConnected={Boolean(callState.active && callState.active.phase === "connected")}
            partnerName={
              callState.active?.partner_name ||
              callCaptionPartnerName ||
              callState.active?.partner_id ||
              ""
            }
            captionState={callCaptionState}
            captionBusy={callCaptionBusy}
            lines={callCaptionLines}
            livePartials={callCaptionPartials}
            errorMsg={callCaptionError}
            onToggleActive={() => void handleToggleCallCaptions()}
            onUpdateConfig={handleUpdateCallCaptionConfig}
            onClearLines={() => {
              setCallCaptionLines([]);
              setCallCaptionPartials({});
            }}
            onClose={() => setCallCaptionsPanelOpen(false)}
            onRetryAfterDownload={() => handleStartCallCaptions()}
          />
        </Suspense>
      )}

      {incomingCallModalOpen && callState.active && (
        <Suspense fallback={null}>
          <IncomingCallModal
            mode="modal"
            active={callState.active}
            devices={callDevices}
            devicesLoading={callDevicesLoading}
            busy={callActionBusy}
            ringMuted={!incomingRingtoneActive}
            onAnswer={(cid) => void handleAnswerCall(cid)}
            onDecline={(cid) => void handleDeclineCall(cid)}
            onMinimize={handleMinimizeIncomingCall}
            onExpand={handleExpandIncomingCall}
            onHideBar={handleHideIncomingCallBar}
            onMuteRingtone={handleMuteIncomingRingtone}
            onSelectThread={(partnerId) => openThreadById(partnerId)}
            onRefreshDevices={refreshCallDevices}
            onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
          />
        </Suspense>
      )}

      <AppToastBanners
        isLocked={isLocked}
        webAppInlineTopActive={webAppInlineTopActive}
        inAppNotifyToasts={inAppNotifyToasts}
        inAppNotifyHovered={inAppToastHovered}
        onInAppNotifyHoverChange={handleInAppNotifyHoverChange}
        onDismissInAppNotifyToast={dismissInAppNotifyToast}
        onOpenInAppNotifyThread={(item) => {
          dismissInAppNotifyThread(item.thread_id);
          handleInAppNotifyHoverChange(false);
          if (item.thread_id) {
            openThreadById(item.thread_id);
          }
        }}
        callNotice={callNotice}
        isActiveVideoCall={callState.active?.call_type === "DirectVideo"}
        onDismissCallNotice={dismissCallNotice}
        socialNotice={socialNotice}
        onDismissSocialNotice={dismissSocialNotice}
        scheduleAlertNotice={scheduleAlertNotice}
        onDismissScheduleAlert={dismissScheduleAlert}
        onOpenScheduledModal={() => {
          setScheduledInitialThreadId(null);
          setScheduledModalOpen(true);
        }}
        toastError={toastError}
        onDismissToastError={dismissToastError}
      />
      </div>
      </div>

      <Suspense fallback={null}>
        <MiniAppPermissionModal
          open={Boolean(miniAppPermModal)}
          manifest={miniAppPermModal?.manifest ?? null}
          requestedPermissions={miniAppPermModal?.requestedPermissions ?? []}
          sha256={miniAppPermModal?.sha256}
          threadTitle={miniAppPermModal?.threadTitle ?? null}
          busy={miniAppPermModalBusy}
          onAllowGlobal={() => void handleResolveMiniAppPermModal("allow", false)}
          onAllowForThread={
            miniAppPermModal?.threadId
              ? () => void handleResolveMiniAppPermModal("allow", true)
              : undefined
          }
          onDeny={() => void handleResolveMiniAppPermModal("deny", false)}
        />
        <MiniAppPostSummaryModal
          request={miniAppPostSummaryReq}
          targetThreadTitle={
            (miniAppPostSummaryReq
              ? threads.find((th) => th.id === miniAppPostSummaryReq.thread_id)?.title
              : null) ||
            activeThread?.title ||
            miniAppPostSummaryReq?.thread_id ||
            ""
          }
          sending={miniAppPostSummarySending}
          onConfirmSend={(finalText) => void handleConfirmPostSummarySend(finalText)}
          onInsertToComposer={handleInsertPostSummaryToComposer}
          onCancel={() => setMiniAppPostSummaryReq(null)}
        />
        <MiniAppQuickBuilderModal
          open={miniAppQuickBuilderCtx.open}
          initialGroupId={miniAppQuickBuilderCtx.groupId}
          initialGroupTitle={miniAppQuickBuilderCtx.groupTitle}
          groupOptions={miniAppGroupTargets}
          onClose={() =>
            setMiniAppQuickBuilderCtx((prev) => ({ ...prev, open: false }))
          }
          onCreated={handleQuickBuilderCreated}
        />
      </Suspense>

      {pendingAiMiniAppBuild && !effectiveLocked && (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="miniapp-ai-builder-enable-title"
          onClick={() => {
            if (!enablingMiniAppBuilder) setPendingAiMiniAppBuild(null);
          }}
        >
          <div
            className="w-full max-w-md space-y-4 rounded-2xl p-5 shadow-2xl"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  <Sparkles className="h-4.5 w-4.5" />
                </span>
                <h3 id="miniapp-ai-builder-enable-title" className="text-sm font-semibold">
                  {t("miniAppAiBuilderEnableModalTitle")}
                </h3>
              </div>
              <button
                type="button"
                disabled={enablingMiniAppBuilder}
                onClick={() => setPendingAiMiniAppBuild(null)}
                className="hover-menu rounded-lg p-1 text-xs disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
                aria-label={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("miniAppAiBuilderEnableModalDesc")}
            </p>
            <div
              className="flex items-start gap-2 rounded-xl px-3 py-2 text-[11.5px] leading-relaxed"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t("aiMiniAppBuilderSafetyNote")}</span>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={enablingMiniAppBuilder}
                onClick={() => setPendingAiMiniAppBuild(null)}
                className="hover-menu rounded-xl px-3.5 py-2 text-xs font-medium disabled:opacity-50"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                disabled={enablingMiniAppBuilder}
                onClick={() => void handleConfirmEnableAiMiniAppBuilder()}
                className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition hover:opacity-90 disabled:opacity-60"
                style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
              >
                {enablingMiniAppBuilder ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{t("miniAppAiBuilderEnableModalEnabling")}</span>
                  </>
                ) : (
                  <>
                    <Blocks className="h-3.5 w-3.5" />
                    <span>{t("miniAppAiBuilderEnableModalConfirm")}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {featureGuideOpen && authed && !effectiveLocked && (
        <Suspense fallback={null}>
          <FeatureGuideModal
            open={featureGuideOpen}
            completedScenes={completedTourScenes}
            onClose={() => setFeatureGuideOpen(false)}
            onStartTourScene={handleStartTourScene}
            onSpotlightAnchor={handleSpotlightFeatureGuide}
            onRunAction={handleFeatureGuideAction}
          />
        </Suspense>
      )}

      {activeTour && authed && !effectiveLocked && (
        <Suspense fallback={null}>
          <GuidedTourOverlay
            tour={activeTour}
            completedScenes={completedTourScenes}
            onChangeTour={handleChangeGuidedTour}
            onCompleteScene={handleCompleteTourScene}
            onClose={handleCloseGuidedTour}
          />
        </Suspense>
      )}

      <TtsSpeakingPill />

      <PasscodeLockScreen
        open={effectiveLocked}
        myName={myProfile?.display_name}
        activeCallBanner={passcodeActiveCallBanner}
        onLockoutChange={handleUpdatePasscode}
        onUnlock={async (pin) => {
          const ok = await verifyPasscode(pin, passcodeCfg);
          if (ok) {
            passcodeUnlockedSessionRef.current = true;
            lastActivityAtRef.current = Date.now();
            setIsLocked(false);
          }
          return ok;
        }}
        onLogout={() => {
          void bridge
            .logout()
            .then(() => {
              handleUpdatePasscode(DEFAULT_PASSCODE_CONFIG);
              setAuthed(false);
              resetSessionUi();
              void refreshQr();
            })
            .catch(showError);
        }}
      />
    </div>
    </TezaPresenceProvider>
  );
}
