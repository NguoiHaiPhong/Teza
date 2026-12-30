import { Suspense } from "react";
import {
  AlertCircle, ArrowLeft, AtSign, Blocks, ChevronDown, ChevronUp, Cloud, Copy, Download,
  ExternalLink, EyeOff, Forward, Info, Languages, Loader2, Lock, MessageSquare, Pencil, Phone, Pin,
  PinOff, RefreshCw, RotateCcw, Search, Settings, Timer, Trash2, UploadCloud, Video, X, Zap,
} from "lucide-react";
import { bridge, isTauri } from "./bridge";
import { formatTtlLabel } from "./utils/ttl";
import { isExplicitPointerClick, isPrimaryMouseDown } from "./components/notifyPopupInteraction";
import { formatTranslateProviderLabel } from "./utils/translateBatch";
import { formatThreadTime } from "./utils/threadState";
import { isImeComposingEvent, matchesSearchQuery } from "./utils/searchNormalize";
import { formatDisplayNameWithOriginal, formatOnlinePresence } from "./utils/contactsHelpers";
import { extractCleanSelectionText } from "./utils/clipboard";
import { AiSummaryBanner, AiSummaryHeaderButton } from "./components/AiSummarySlot";
import { Composer } from "./components/Composer";
import { QrLoginModal } from "./components/QrLoginModal";
import { ThreadAvatar } from "./components/ThreadAvatar";
import { UpdateBanner } from "./components/UpdateBanner";
import { FloatingDatePill } from "./components/FloatingDatePill";
import { VirtualizedTimelineRows } from "./components/VirtualizedTimelineRows";
import { collectRecallableMessages } from "./utils/dragMessageSelect";
import { resolveStickyBottomOnScroll } from "./utils/virtualTimeline";
import { formatCornerBadgeCount } from "./utils/chatNavigation";
import { collectDownloadableBatchItems } from "./utils/batchSelect";
import { TezaPresenceProvider } from "./contexts/TezaPresenceContext";
import { DirectHistoryRestoreBanner } from "./components/DirectHistoryRestoreBanner";
import { shouldCloseMiniAppSessionOnThreadChange } from "./utils/miniAppBridge";
import { formatTezaAppPreview } from "./utils/tezaAppMessage";
import { AiChatPanel, ReplyThreadPanel } from "./app/shell/lazyWindows";
import type { MemeStudioSession } from "./app/media/memeSession";
import { TRANSLATE_LANG_OPTIONS } from "./app/translation/languages";
import { PeopleDialogs } from "./app/contacts/PeopleDialogs";
import { SettingsDialog } from "./app/settings/SettingsDialog";
import { MaintenanceDialogs } from "./app/updates/MaintenanceDialogs";
import { LanguageDialogs } from "./app/translation/LanguageDialogs";
import { ScheduleDialogs } from "./app/schedule/ScheduleDialogs";
import { Navigation } from "./app/sidebar/Navigation";
import { EmbeddedWorkspace } from "./app/webapps/EmbeddedWorkspace";
import { FullMiniApp } from "./app/miniapps/FullMiniApp";
import { AppHub } from "./app/webapps/AppHub";
import { ContactsWorkspace } from "./app/contacts/ContactsWorkspace";
import { ConversationList } from "./app/sidebar/ConversationList";
import { DockedMiniApp } from "./app/miniapps/DockedMiniApp";
import { ConversationDrawer } from "./app/drawer/ConversationDrawer";
import { ContextMenus } from "./app/sidebar/ContextMenus";
import { GroupDialogs } from "./app/groups/GroupDialogs";
import { SharingDialogs } from "./app/composer/SharingDialogs";
import { CreationDialogs } from "./app/composer/CreationDialogs";
import { ForwardingDialog } from "./app/messages/ForwardingDialog";
import { ProfileDialogs } from "./app/contacts/ProfileDialogs";
import { StorageDialogs } from "./app/media/StorageDialogs";
import { ViewerDialogs } from "./app/media/ViewerDialogs";
import { CaptureDialogs } from "./app/capture/CaptureDialogs";
import { CallOverlays } from "./app/calls/CallOverlays";
import { ToastBanners } from "./app/notifications/ToastBanners";
import { MiniAppDialogs } from "./app/miniapps/MiniAppDialogs";
import { LockAndGuide } from "./app/security/LockAndGuide";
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
import { useReplyThreads } from "./app/composer/useReplyThreads";
import { useAttachmentDelivery } from "./app/composer/useAttachmentDelivery";
import { useVoiceMessages } from "./app/composer/useVoiceMessages";
import { useGifDelivery } from "./app/composer/useGifDelivery";
import { useScreenshotActions } from "./app/capture/useScreenshotActions";
import { useGroupCreation } from "./app/groups/useGroupCreation";
import { useGroupAdministration } from "./app/groups/useGroupAdministration";
import { useGroupSettings } from "./app/groups/useGroupSettings";
import { useWindowCommands } from "./app/events/useWindowCommands";
import { useThreadAttachments } from "./app/composer/useThreadAttachments";
import { useSendBuzz } from "./app/notifications/useSendBuzz";
import { useWorkspaceFallback } from "./app/shell/useWorkspaceFallback";
import { useLockedCallBanner } from "./app/calls/useLockedCallBanner";
import { useBackgroundBanner } from "./app/ai/useBackgroundBanner";
import { useCallSurfaces } from "./app/calls/useCallSurfaces";
import { useTopBar } from "./app/webapps/useTopBar";
import { useTimelineRenderer } from "./app/conversation/useTimelineRenderer";

export interface AppProps {
  popoutThreadId?: string | null;
  popoutTitleHint?: string;
}

export default function App({
  popoutThreadId = null,
  popoutTitleHint = "",
}: AppProps = {}) {
  const environment = useEnvironment({ popoutThreadId });
  const { isPopoutMode, popoutAlwaysOnTop, lang, t, translateCode, tRef } = environment;
  const account = useAccount({ environment });
  const {
    authChecking, authed, setAuthed, qrSvg, qrStatus, qrError, qrTimeoutSec, qrIssuedAtMs,
    qrRefreshing, connStatus, myProfile,
  } = account;
  const feedback = useFeedback();
  const { showError } = feedback;
  const foldersState = useFoldersState();
  const lockState = useLockState({ environment, account });
  const { effectiveLocked } = lockState;
  const inbox = useInbox({ environment, popoutThreadId, popoutTitleHint });
  const {
    selectedId, messages, hasMoreHistory, hasNewerHistory, activeThread, hasNewerHistoryRef,
  } = inbox;
  const sidebarState = useSidebarState();
  const replies = useReplies();
  const {
    replyTo, setReplyTo, replyFocusSeq, activeThreadRootId, setActiveThreadRootId, replyGraphRef,
  } = replies;
  const transfers = useTransfers();
  const {
    shareFileLimits, activeUploads, activeAttachmentUploadIds, batchDownloadProgress, savingToCloud,
  } = transfers;
  const outbox = useOutbox({ account, inbox, replies });
  const { composerTarget, composerTargetRef, composerAttachments } = outbox;
  const viewer = useViewer();
  const details = useDetails({ account, inbox });
  const { drawerOpen, setDrawerOpen, groupMembersCache } = details;
  const backupState = useBackupState({ account, lockState });
  const { setDismissedRestoreBannerIds, gdriveRestoreBusy, setLocalBackupModalState } = backupState;
  const people = usePeople();
  const {
    setAliasModalTarget, setGroupRenameModalTarget, setProfileUid, contactsOpen, presenceTickNow,
  } = people;
  const membership = useMembership();
  const shareDialogs = useShareDialogs();
  const {
    setCreateReminderOpen, setSendContactCardOpen, setSendBankAccountOpen, setLanShareModalOpen,
    setLanShareInitialMode, setLanShareInitialPaths, setQuickVietQrTransfer, setCreatePollOpen,
    setForwardMessages,
  } = shareDialogs;
  const scheduleState = useScheduleState();
  const { setScheduledModalOpen, setScheduledInitialThreadId } = scheduleState;
  const editors = useEditors({ account });
  const { setMemeStudio, memeStudioRef, setAiComposeModalState } = editors;
  const captureState = useCaptureState();
  const { capturingScreen, captureHotkeys } = captureState;
  const actionsState = useActionsState();
  const {
    selectMode, setSelectMode, selectedMsgIds, setSelectedMsgIds, bulkRecalling,
  } = actionsState;
  const pins = usePins();
  const {
    pinnedMessages, setPinnedIdx, pinnedListOpen, setPinnedListOpen, setDismissedPinBannerByThread,
    confirmUnpinId, setConfirmUnpinId, pinnedFilterQuery, setPinnedFilterQuery, pinnedBarRef,
  } = pins;
  const layoutState = useLayoutState({ environment, inbox });
  const {
    mobilePane, setMobilePane, dragHover, appShellRef, setMainRtfModalOpen, setThreadRtfModalOpen,
  } = layoutState;
  const viewport = useViewport();
  const {
    loadingMessages, setShowScrollDown, showScrollDown, setUnreadBelow, unreadBelow, datePickerOpen,
    datePickerValue, setDatePickerValue, dateJumpBusy, setLiveUnreadMentionIds, unreadDividerCount,
    virtualTimelineRef, floatingDatePillRef, scrollRafRef, showScrollDownRef, bottomRef,
    scrollContainerRef, messagesContentRef, stickToBottomRef, initialScrollReadyRef,
    lastProgrammaticScrollAtRef, restoringChatStageScrollRef, chatStageVisibleRef,
    savedThreadScrollRef, visibleMessagesRef, lastUserScrollIntentAtRef, threadSwitchAtRef,
    lastObservedScrollTopRef, lastObservedScrollHeightRef,
  } = viewport;
  const preferences = usePreferences();
  const {
    setSettingsOpen, setSettingsInitialTab, blockedStickersCfg, recalledDisplayMode, sendOnEnter,
    stickerSuggestEnabled,
  } = preferences;
  const tourState = useTourState();
  const assistant = useAssistant();
  const {
    aiConfig, aiChatOpen, setAiChatOpen, aiMessages, aiSessions, activeAiSessionId, aiIsStreaming,
    aiError, setAiError, pendingAiApprovals, aiEmergencyStopping, aiDraftBySession,
    setAiDraftBySession,
  } = assistant;
  const toasts = useToasts();
  const shortcuts = useShortcuts();
  const { quickMessages, setQuickMessagesModalOpen } = shortcuts;
  const webWindows = useWebWindows();
  const { webAppHubOpen } = webWindows;
  const miniSessions = useMiniSessions({ people, webWindows });
  const {
    miniAppSidePanelOpen, setMiniAppSidePanelOpen, miniAppFullMode, setMiniAppFullMode,
    activeMiniAppSession, setActiveMiniAppSession, activeMiniAppSessionRef,
  } = miniSessions;
  const messageQuery = useMessageQuery();
  const {
    inChatSearchOpen, setInChatSearchOpen, inChatSearchQuery, setInChatSearchQuery,
    inChatSearchSender, setInChatSearchSender, inChatSearchFromDate, setInChatSearchFromDate,
    inChatSearchToDate, setInChatSearchToDate, inChatSearchUrgentOnly, setInChatSearchUrgentOnly,
    inChatComposing, setInChatComposing, inChatSearchInputRef,
  } = messageQuery;
  const drafts = useDrafts();
  const { draftsByThread } = drafts;
  const buzz = useBuzz();
  const { buzzShaking, buzzToast, buzzToastHovered, setBuzzToastHovered } = buzz;
  const peerState = usePeerState();
  const versionState = useVersionState();
  const { setUpdateModalOpen, availableUpdate } = versionState;
  const relayState = useRelayState();
  const { relayCfg, setFocusRelaySettings } = relayState;
  const callStateModel = useCallState();
  const { callActionBusy } = callStateModel;
  const languageTools = useLanguageTools({ account, feedback, inbox, assistant, relayState });
  const {
    activeThreadLang, draftTranslateResumeSeq, handleOpenDraftAiTranslateSetup,
    handleToggleThreadTranslate, handleTranslateSingle, setThreadAutoTranslate,
    setTranslateModalOpen, setTranslationsByMsg, threadTranslating, translateBatchMessages,
    translateCfg, translationsByMsg,
  } = languageTools;
  const devices = useDevices({ feedback });
  const incoming = useIncoming({ environment, account, lockState, callState: callStateModel });
  const overlayState = useOverlayState({
    foldersState, lockState, sidebarState, replies, transfers, viewer, details, backupState, people,
    membership, shareDialogs, scheduleState, editors, captureState, actionsState, pins, layoutState,
    preferences, tourState, assistant, shortcuts, miniSessions, messageQuery, versionState,
    callState: callStateModel, languageTools, incoming,
});
  const { hasBlockingOverlay } = overlayState;
  useWindowEffects({ foldersState, inbox, sidebarState, details, assistant });
  const staging = useStaging({ inbox, outbox });
  const { removeComposerAttachment, clearComposerAttachments } = staging;
  const responsiveLayout = useResponsiveLayout({ environment, inbox, details, people, layoutState, webWindows, miniSessions });
  const { layout } = responsiveLayout;
  const pinnedMessagesModel = usePinnedMessages({ inbox, pins });
  useWindowSync({ environment, lockState, actionsState, layoutState, preferences });
  const preferenceSync = usePreferenceSync({
    environment, account, lockState, inbox, sidebarState, preferences, toasts, popoutThreadId,
    popoutTitleHint,
});
  const { handleRecalledDisplayModeChange } = preferenceSync;
  const draftStorage = useDraftStorage({ environment, account, drafts, popoutThreadId });
  const folderSelection = useFolderSelection({ foldersState, sidebarState });
  const typing = useTyping({ inbox, draftStorage });
  const { sendTyping } = typing;
  const editDraft = useEditDraft({ drafts, draftStorage });
  const { setDraftForThread } = editDraft;
  const relayPreferences = useRelayPreferences({ relayState });
  const appUpdates = useAppUpdates({ environment, versionState });
  const { showUpdateBanner, handleDismissUpdateBanner } = appUpdates;
  const buzzCooldown = useBuzzCooldown({ inbox, buzz });
  const { buzzCooldownSec } = buzzCooldown;
  const tezaPeers = useTezaPeers({ account, inbox, peerState });
  const { getTezaPeerStatus } = tezaPeers;
  const keyboardShortcuts = useKeyboardShortcuts({
    environment, account, foldersState, lockState, inbox, sidebarState, replies, details, people,
    captureState, pins, layoutState, preferences, tourState, assistant, webWindows, messageQuery,
    relayState, callState: callStateModel, responsiveLayout,
});
  usePointerControls({ environment, account, lockState, preferences, webWindows, keyboardShortcuts });
  const selectionShortcuts = useSelectionShortcuts({ foldersState, inbox, sidebarState, shareDialogs, actionsState, layoutState, viewport });
  const alerts = useAlerts({ environment, feedback, outbox, scheduleState, buzz, callState: callStateModel });
  const { addPendingAttachments, showSocialNotice, dismissBuzzToast } = alerts;
  const toastStack = useToastStack({ lockState, toasts });
  const videoPipeline = useVideoPipeline({ environment, feedback, lockState, callState: callStateModel, devices, alerts });
  const callActions = useCallActions({ feedback, lockState, callState: callStateModel, devices, alerts, videoPipeline });
  const { handleStartVoiceCall, handleStartVideoCall } = callActions;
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
  const scheduledItems = useScheduledItems({ scheduleState });
  const assistantNavigation = useAssistantNavigation({ replies, details, people, layoutState, assistant, responsiveLayout });
  const {
    handleAiInstallZeroClaw, handleAiListModels, handleAiQuickSwitchConfig, handleAntigravityLogin,
    handleInstallAntigravity, handleProbeAntigravity, handleSubscribeAntigravityProgress,
    handleSubscribeZeroClawProgress,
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
  const assistantEvents = useAssistantEvents({
    environment, account, feedback, lockState, inbox, replies, people, assistant, webWindows,
    miniSessions, drafts, editDraft, alerts, scheduledItems, groupDirectory, popoutThreadId,
});
  const callLifecycle = useCallLifecycle({
    environment, account, lockState, toasts, callState: callStateModel, devices, incoming,
    videoPipeline,
});
  const speech = useSpeech({ environment });
  const { handleSpeakMessage } = speech;
  const threadSync = useThreadSync({
    environment, account, feedback, foldersState, lockState, inbox, sidebarState, replies, outbox,
    layoutState, viewport, alerts,
});
  const directorySync = useDirectorySync({ account, lockState, people, threadSync });
  const groupExit = useGroupExit({
    environment, foldersState, inbox, replies, outbox, viewer, details, membership, shareDialogs,
    actionsState, pins, layoutState, viewport, messageQuery, drafts, buzz, languageTools, staging,
    draftStorage,
});
  const moderation = useModeration({ environment, details, membership, alerts, groupExit });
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
  const { selectAndRevealThread } = openThread;
  const reloadHistory = useReloadHistory({ feedback, inbox, outbox, viewport, scrollControls, readReceipts });
  const { reloadLatestMessages } = reloadHistory;
  const restoreCloud = useRestoreCloud({
    environment, feedback, inbox, backupState, preferences, relayState, alerts, threadSync,
    reloadHistory,
});
  const { handleRestoreHistoryFromGoogleDrive } = restoreCloud;
  const desktopPopup = useDesktopPopup({ lockState, toasts, webWindows, toastStack });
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
  const expiry = useExpiry({ environment, account, feedback, inbox, sidebarState, alerts });
  const ownProfile = useOwnProfile({ account });
  const quickInsert = useQuickInsert({ feedback, inbox, details, drafts, editDraft, alerts });
  const { handleJumpToDrawerTtl } = quickInsert;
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
  const { deferJump, jumpToMsg } = messageNavigation;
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
  const threadFilters = useThreadFilters({ account, foldersState, lockState, inbox, sidebarState, people });
  const sidebarSearch = useSidebarSearch({ account, inbox, sidebarState, viewport, threadFilters });
  const popout = usePopout({ environment, feedback, inbox, popoutThreadId });
  const { handleOpenChatPopout, handleTogglePopoutAlwaysOnTop, handleFocusPopoutInMain } = popout;
  const conversationStatus = useConversationStatus({ account, inbox, backupState, viewport, relayState, callState: callStateModel });
  const { showDirectHistoryRestoreBanner, activeCallCheck } = conversationStatus;
  const searchConversation = useSearchConversation({ account, lockState, inbox, details, people, messageQuery, tezaPeers, messageNavigation });
  const {
    inChatRequest, inChatSearchBusy, inChatMatches, inChatMatchIdx, stepInChat,
  } = searchConversation;
  const visibleHistory = useVisibleHistory({ account, inbox, viewport, preferences });
  const {
    visibleMessages, hiddenRecalledCountInActiveChat, availableMessageDays, unreadMentionIds,
  } = visibleHistory;
  const dateNavigation = useDateNavigation({ environment, feedback, inbox, outbox, viewport, messageNavigation, visibleHistory });
  const {
    updateFloatingDateFromScroll, openDatePickerForTs, handleCloseDatePicker, handleJumpToDate,
    handleJumpToNextUnreadMention,
  } = dateNavigation;
  const folderActions = useFolderActions({ foldersState, inbox, sidebarState });
  const passcodeActions = usePasscodeActions({ environment, lockState, preferences, relayState });
  const webAppSelection = useWebAppSelection({ webWindows, miniSessions });
  const { activeWebApp, miniAppFullVisible } = webAppSelection;
  const railActions = useRailActions({
    account, foldersState, inbox, sidebarState, people, viewport, assistant, webWindows,
    responsiveLayout, folderSelection, scrollControls, openThread, conversationStatus,
    webAppSelection,
});
  useStageVisibility({ inbox, shareDialogs, viewport, scrollControls, railActions });
  const suspension = useSuspension({
    environment, account, foldersState, lockState, sidebarState, transfers, viewer, backupState,
    people, membership, shareDialogs, scheduleState, editors, captureState, layoutState, preferences,
    tourState, shortcuts, miniSessions, versionState, callState: callStateModel, languageTools,
    incoming, overlayState,
});
  const guidedTour = useGuidedTour({
    environment, account, lockState, inbox, sidebarState, people, layoutState, tourState, assistant,
    responsiveLayout, openThread,
});
  const { composerTourShowcase } = guidedTour;
  const guideActions = useGuideActions({
    environment, account, foldersState, lockState, inbox, sidebarState, replies, outbox, viewer,
    backupState, shareDialogs, scheduleState, editors, layoutState, preferences, tourState,
    assistant, webWindows, relayState, responsiveLayout, assistantNavigation, webAppSelection,
});
  useOverlayVisibility({
    environment, account, lockState, inbox, viewport, assistant, webWindows, responsiveLayout,
    directorySync, readReceipts, webAppSelection, guideActions,
});
  const webAppActions = useWebAppActions({ feedback, people, layoutState, assistant, webWindows, miniSessions, responsiveLayout });
  const miniDirectory = useMiniDirectory({ account, inbox, miniSessions, groupDirectory, webAppActions });
  const { activeGroupApprovedMiniApps } = miniDirectory;
  const launchMiniApp = useLaunchMiniApp({ inbox, details, people, assistant, webWindows, miniSessions, responsiveLayout, miniDirectory });
  const { openMiniAppWithPermissionCheck, handleCloseMiniAppSidePanel } = launchMiniApp;
  const miniPanel = useMiniPanel({
    feedback, lockState, inbox, layoutState, miniSessions, responsiveLayout, miniDirectory,
    launchMiniApp,
});
  const shareToMiniApp = useShareToMiniApp({ environment, inbox, miniSessions, alerts, launchMiniApp });
  const miniAppNavigation = useMiniAppNavigation({ environment, feedback, inbox, miniSessions, alerts, groupDirectory, webAppActions, launchMiniApp });
  const groupApps = useGroupApps({
    environment, feedback, inbox, webWindows, miniSessions, alerts, groupDirectory, launchMiniApp,
    miniAppNavigation,
});
  const aiBuilder = useAiBuilder({
    environment, feedback, layoutState, assistant, miniSessions, responsiveLayout, alerts,
    assistantNavigation,
});
  const miniAppTargets = useMiniAppTargets({ environment, account, inbox, details, alerts, groupDirectory, webAppActions });
  const postSummary = usePostSummary({ environment, feedback, inbox, replies, miniSessions, drafts, editDraft, alerts });
  const archiveActions = useArchiveActions({ environment, feedback, foldersState, inbox, alerts });
  const hiddenChats = useHiddenChats({
    environment, feedback, lockState, inbox, sidebarState, replies, layoutState, responsiveLayout,
    alerts, openThread, threadFilters,
});
  const { handleToggleHidden } = hiddenChats;
  const threadActions = useThreadActions({
    environment, account, feedback, foldersState, lockState, inbox, details, layoutState, viewport,
    assistant, webWindows, scrollControls, directorySync,
});
  const contactActions = useContactActions({
    account, inbox, replies, details, people, shareDialogs, assistant, languageTools,
    messageNavigation,
});
  const {
    handleJumpToMsgVoid, handleLookupContactCardPhone, aliasByUid, avatarByUserId,
    contactCardCandidates,
  } = contactActions;
  const sendText = useSendText({
    environment, account, feedback, inbox, replies, outbox, details, viewport, staging,
    directorySync, readReceipts,
});
  const { handleSendText } = sendText;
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
  const { openLightboxForUrl, handleOpenMediaVideoPip } = lightbox;
  const videoPip = useVideoPip({
    inbox, replies, people, layoutState, viewport, assistant, webWindows, miniSessions,
    responsiveLayout, assistantEvents, openThread, messageNavigation,
});
  const reactions = useReactions({ account, feedback, inbox, actionsState });
  const { handleReactMessage, handleTapReaction, handleRemoveReactions } = reactions;
  const messageActions = useMessageActions({
    feedback, foldersState, inbox, details, actionsState, pins, preferences,
    pinnedMessages: pinnedMessagesModel,
});
  const {
    handleRecallMessage, handleDeleteLocalMessage, handleDeleteForEveryone, handleTogglePinMessage,
    handleBlockSticker, handleUnblockSticker,
  } = messageActions;
  const directChat = useDirectChat({ feedback, inbox, people, layoutState, responsiveLayout, openThread });
  const { handleOpenContactCardChat } = directChat;
  const stickers = useStickers({ feedback, inbox, replies, viewport, readReceipts });
  const { handleSendSticker, handleSendThreadSticker } = stickers;
  const selection = useSelection({ environment, feedback, inbox, actionsState, selectionShortcuts, alerts });
  const { handleCopySelectedMessages } = selection;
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
  const { activeThreadDetails } = storageCleanup;
  const mediaFilters = useMediaFilters({ account, inbox, details, contactActions, storageCleanup });
  const contactAliases = useContactAliases({
    environment, feedback, inbox, details, people, typing, alerts, threadSync, contactActions,
    storageCleanup,
});
  const { formatTypingForThread } = contactAliases;
  const permissions = usePermissions({
    account, inbox, details, people, membership, peerState, tezaPeers, contactActions,
    storageCleanup, contactAliases,
});
  const {
    inChatSenderOptions, effectiveOnlineByUid, canManageActivePolls, isGroupSendLocked,
    canCreateGroupPoll, canPinInActiveThread, activeThreadHasLanPeer,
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
  const { handleOpenMeme } = memeActions;
  const replyThreads = useReplyThreads({ replies });
  const attachmentDelivery = useAttachmentDelivery({
    environment, account, feedback, lockState, inbox, replies, transfers, outbox, details,
    membership, viewport, staging, readReceipts, replyThreads,
});
  const { handleSendAttachment } = attachmentDelivery;
  const voiceMessages = useVoiceMessages({ environment, inbox, replies, details, viewport, assistant, relayState, languageTools, readReceipts });
  const { handleSendVoice, draftTranslateConfig } = voiceMessages;
  const gifDelivery = useGifDelivery({
    environment, account, feedback, inbox, replies, transfers, outbox, details, captureState,
    viewport, staging, readReceipts, replyThreads,
});
  const { handleSendGif } = gifDelivery;
  const screenshotActions = useScreenshotActions({
    environment, account, feedback, lockState, inbox, replies, outbox, people, captureState,
    layoutState, assistant, webWindows,
});
  const { handleCaptureScreenRegion, handleEditPendingImage } = screenshotActions;
  const groupCreation = useGroupCreation({ environment, account, inbox, people, layoutState, responsiveLayout, openThread, threadFilters });
  const groupAdministration = useGroupAdministration({
    environment, inbox, details, people, membership, layoutState, responsiveLayout, alerts,
    threadSync, openThread,
});
  const groupSettings = useGroupSettings({ environment, inbox, details, membership, captureState, alerts, groupExit, screenshotActions });
  const { handleReminderRsvp } = groupSettings;
  useWindowCommands({
    environment, account, lockState, inbox, replies, transfers, outbox, people, shareDialogs,
    captureState, assistant, webWindows, drafts, staging, responsiveLayout, editDraft, alerts,
    webAppSelection,
});
  const threadAttachments = useThreadAttachments({ replies, outbox, attachmentDelivery });
  const { handleSendThreadAttachment } = threadAttachments;
  const sendBuzz = useSendBuzz({
    account, feedback, lockState, inbox, outbox, membership, actionsState, layoutState, viewport,
    buzz, overlayState, buzzCooldown, railActions, permissions, popoutThreadId,
});
  const { buzzTarget, handleSendBuzz } = sendBuzz;
  const workspaceFallback = useWorkspaceFallback();
  const lockedCallBanner = useLockedCallBanner({ lockState, callState: callStateModel, callActions });
  const backgroundBanner = useBackgroundBanner({ environment, lockState, assistant, assistantNavigation, sessionActions });
  const { aiBackgroundBanner } = backgroundBanner;
  const callSurfaces = useCallSurfaces({
    environment, account, foldersState, lockState, inbox, sidebarState, people, layoutState,
    assistant, webWindows, callState: callStateModel, devices, incoming, responsiveLayout,
    videoPipeline, callActions, openThread, webAppSelection, suspension,
});
  const { fallbackInlineCallBar } = callSurfaces;
  const topBar = useTopBar({
    environment, feedback, lockState, scheduleState, callState: callStateModel, devices, incoming,
    alerts, videoPipeline, callActions, openThread, backgroundBanner, callSurfaces,
});
  const timelineRenderer = useTimelineRenderer({
    environment, account, feedback, inbox, transfers, shareDialogs, actionsState, viewport,
    preferences, assistant, messageQuery, relayState, languageTools, alerts, callActions,
    assistantTasks, speech, messageNavigation, conversationStatus, searchConversation,
    dateNavigation, shareToMiniApp, miniAppNavigation, contactActions, sendLink, retrySend,
    fileActions, lightbox, reactions, messageActions, directChat, selection, bulkActions,
    pollActions, permissions, mentions, timelineLayout, memeActions, replyThreads, groupSettings,
});
  const { renderTimelineEntry } = timelineRenderer;

  const utilityModals = (
    <>
      <PeopleDialogs
        environment={environment} account={account} foldersState={foldersState} lockState={lockState}
        inbox={inbox} people={people} membership={membership} layoutState={layoutState}
        responsiveLayout={responsiveLayout} threadSync={threadSync} directorySync={directorySync}
        openThread={openThread} threadFilters={threadFilters} hiddenChats={hiddenChats}
        directChat={directChat} groupCreation={groupCreation} groupAdministration={groupAdministration}
      />

      <SettingsDialog
        environment={environment} account={account} feedback={feedback} foldersState={foldersState}
        lockState={lockState} inbox={inbox} viewer={viewer} backupState={backupState} people={people}
        preferences={preferences} assistant={assistant} toasts={toasts} shortcuts={shortcuts}
        webWindows={webWindows} peerState={peerState} versionState={versionState} relayState={relayState}
        languageTools={languageTools} devices={devices} preferenceSync={preferenceSync} typing={typing}
        relayPreferences={relayPreferences} appUpdates={appUpdates} tezaPeers={tezaPeers}
        toastStack={toastStack} signIn={signIn} resetSession={resetSession}
        assistantNavigation={assistantNavigation} assistantTasks={assistantTasks}
        desktopPopup={desktopPopup} threadFilters={threadFilters} folderActions={folderActions}
        passcodeActions={passcodeActions} webAppActions={webAppActions} hiddenChats={hiddenChats}
        messageActions={messageActions}
      />

      <MaintenanceDialogs
        lockState={lockState} inbox={inbox} backupState={backupState} versionState={versionState}
        appUpdates={appUpdates}
      />

      <LanguageDialogs
        lockState={lockState} preferences={preferences} assistant={assistant} relayState={relayState}
        languageTools={languageTools} assistantNavigation={assistantNavigation}
      />

      <ScheduleDialogs
        account={account} foldersState={foldersState} lockState={lockState} scheduleState={scheduleState}
        editors={editors} preferences={preferences} languageTools={languageTools}
        scheduledItems={scheduledItems} threadFilters={threadFilters} hiddenChats={hiddenChats}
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
      <Navigation
        environment={environment} account={account} feedback={feedback} foldersState={foldersState}
        lockState={lockState} inbox={inbox} sidebarState={sidebarState} viewer={viewer}
        backupState={backupState} people={people} shareDialogs={shareDialogs}
        scheduleState={scheduleState} layoutState={layoutState} preferences={preferences}
        tourState={tourState} assistant={assistant} toasts={toasts} webWindows={webWindows}
        miniSessions={miniSessions} versionState={versionState} responsiveLayout={responsiveLayout}
        appUpdates={appUpdates} signIn={signIn} resetSession={resetSession}
        scheduledItems={scheduledItems} assistantNavigation={assistantNavigation} threadSync={threadSync}
        openThread={openThread} folderActions={folderActions} passcodeActions={passcodeActions}
        webAppSelection={webAppSelection} railActions={railActions} guidedTour={guidedTour}
      />

      {!isPopoutMode && activeWebApp ? (
        <EmbeddedWorkspace
          feedback={feedback} webWindows={webWindows} responsiveLayout={responsiveLayout}
          webAppSelection={webAppSelection} suspension={suspension} webAppActions={webAppActions}
          workspaceFallback={workspaceFallback} topBar={topBar}
        />
      ) : miniAppFullVisible ? (
        <FullMiniApp
          environment={environment} feedback={feedback} lockState={lockState} inbox={inbox}
          webWindows={webWindows} miniSessions={miniSessions} miniDirectory={miniDirectory}
          launchMiniApp={launchMiniApp} miniPanel={miniPanel} workspaceFallback={workspaceFallback}
          callSurfaces={callSurfaces}
        />
      ) : webAppHubOpen ? (
        <AppHub
          feedback={feedback} inbox={inbox} layoutState={layoutState} assistant={assistant}
          webWindows={webWindows} miniSessions={miniSessions} webAppActions={webAppActions}
          miniDirectory={miniDirectory} launchMiniApp={launchMiniApp}
          miniAppNavigation={miniAppNavigation} groupApps={groupApps} aiBuilder={aiBuilder}
          miniAppTargets={miniAppTargets} workspaceFallback={workspaceFallback}
          backgroundBanner={backgroundBanner} callSurfaces={callSurfaces}
        />
      ) : contactsOpen ? (
        <ContactsWorkspace
          inbox={inbox} people={people} membership={membership} responsiveLayout={responsiveLayout}
          threadSync={threadSync} openThread={openThread} directChat={directChat}
          permissions={permissions} workspaceFallback={workspaceFallback} callSurfaces={callSurfaces}
        />
      ) : (
        <>
      <ConversationList
        environment={environment} account={account} feedback={feedback} foldersState={foldersState}
        lockState={lockState} inbox={inbox} sidebarState={sidebarState} outbox={outbox}
        backupState={backupState} people={people} membership={membership} scheduleState={scheduleState}
        editors={editors} layoutState={layoutState} viewport={viewport} preferences={preferences}
        assistant={assistant} drafts={drafts} callState={callStateModel}
        responsiveLayout={responsiveLayout} folderSelection={folderSelection} threadSync={threadSync}
        openThread={openThread} openResult={openResult} threadFilters={threadFilters}
        sidebarSearch={sidebarSearch} folderActions={folderActions} railActions={railActions}
        archiveActions={archiveActions} hiddenChats={hiddenChats} contactAliases={contactAliases}
        backgroundBanner={backgroundBanner} callSurfaces={callSurfaces}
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

      <DockedMiniApp
        environment={environment} feedback={feedback} lockState={lockState} inbox={inbox}
        assistant={assistant} webWindows={webWindows} miniSessions={miniSessions}
        responsiveLayout={responsiveLayout} miniDirectory={miniDirectory} launchMiniApp={launchMiniApp}
        miniPanel={miniPanel}
      />

      <ConversationDrawer
        account={account} feedback={feedback} lockState={lockState} inbox={inbox}
        sidebarState={sidebarState} viewer={viewer} details={details} backupState={backupState}
        people={people} membership={membership} shareDialogs={shareDialogs} pins={pins}
        layoutState={layoutState} preferences={preferences} assistant={assistant}
        miniSessions={miniSessions} responsiveLayout={responsiveLayout} preferenceSync={preferenceSync}
        tezaPeers={tezaPeers} groupDirectory={groupDirectory} directorySync={directorySync}
        groupExit={groupExit} moderation={moderation} expiry={expiry} ownProfile={ownProfile}
        visibleHistory={visibleHistory} launchMiniApp={launchMiniApp}
        miniAppNavigation={miniAppNavigation} groupApps={groupApps} aiBuilder={aiBuilder}
        miniAppTargets={miniAppTargets} archiveActions={archiveActions} threadActions={threadActions}
        contactActions={contactActions} fileActions={fileActions} lightbox={lightbox} videoPip={videoPip}
        directChat={directChat} storageCleanup={storageCleanup} mediaFilters={mediaFilters}
        contactAliases={contactAliases} permissions={permissions} groupCreation={groupCreation}
        groupAdministration={groupAdministration} groupSettings={groupSettings}
      />
        </>
      )}

      <ContextMenus
        foldersState={foldersState} sidebarState={sidebarState} details={details} people={people}
        membership={membership} shareDialogs={shareDialogs} actionsState={actionsState}
        groupExit={groupExit} moderation={moderation} expiry={expiry} popout={popout}
        archiveActions={archiveActions} hiddenChats={hiddenChats} threadActions={threadActions}
        fileActions={fileActions} videoPip={videoPip} messageActions={messageActions}
        storageCleanup={storageCleanup}
      />

      {utilityModals}

      <GroupDialogs
        lockState={lockState} inbox={inbox} sidebarState={sidebarState} details={details} people={people}
        membership={membership} shareDialogs={shareDialogs} preferences={preferences}
        scrollControls={scrollControls} threadSync={threadSync} openThread={openThread}
        openResult={openResult} threadFilters={threadFilters} hiddenChats={hiddenChats}
        storageCleanup={storageCleanup} permissions={permissions}
      />

      <SharingDialogs
        environment={environment} lockState={lockState} inbox={inbox} replies={replies}
        membership={membership} shareDialogs={shareDialogs} editors={editors} preferences={preferences}
        relayState={relayState} alerts={alerts} scrollControls={scrollControls}
        contactActions={contactActions} sendText={sendText} permissions={permissions}
        memeActions={memeActions} attachmentDelivery={attachmentDelivery}
      />

      <CreationDialogs
        environment={environment} account={account} lockState={lockState} inbox={inbox}
        shareDialogs={shareDialogs} editors={editors} preferences={preferences}
        languageTools={languageTools} scrollControls={scrollControls} sendText={sendText}
        fileActions={fileActions} permissions={permissions} attachmentDelivery={attachmentDelivery}
      />

      <ForwardingDialog
        environment={environment} feedback={feedback} lockState={lockState} inbox={inbox}
        transfers={transfers} details={details} shareDialogs={shareDialogs} actionsState={actionsState}
        viewport={viewport} alerts={alerts} threadFilters={threadFilters}
      />

      <ProfileDialogs
        feedback={feedback} lockState={lockState} inbox={inbox} people={people} shortcuts={shortcuts}
        tezaPeers={tezaPeers} alerts={alerts} directorySync={directorySync}
        quickMessages={quickMessagesModel} ownProfile={ownProfile} quickInsert={quickInsert}
        lightbox={lightbox} directChat={directChat} stickers={stickers} contactAliases={contactAliases}
        groupCreation={groupCreation} groupAdministration={groupAdministration}
      />

      <StorageDialogs
        account={account} lockState={lockState} inbox={inbox} viewer={viewer} details={details}
        backupState={backupState} people={people} alerts={alerts} fileActions={fileActions}
        lightbox={lightbox} videoPip={videoPip} storageCleanup={storageCleanup}
      />

      <ViewerDialogs
        feedback={feedback} lockState={lockState} inbox={inbox} viewer={viewer} people={people}
        preferences={preferences} lightbox={lightbox} videoPip={videoPip}
      />

      <CaptureDialogs
        feedback={feedback} lockState={lockState} inbox={inbox} replies={replies} transfers={transfers}
        outbox={outbox} captureState={captureState} drafts={drafts} staging={staging}
        editDraft={editDraft} alerts={alerts} attachmentDelivery={attachmentDelivery}
        gifDelivery={gifDelivery} screenshotActions={screenshotActions}
      />

      <CallOverlays
        lockState={lockState} callState={callStateModel} devices={devices} incoming={incoming}
        videoPipeline={videoPipeline} callActions={callActions} callLifecycle={callLifecycle}
        openThread={openThread}
      />

      <ToastBanners
        feedback={feedback} lockState={lockState} scheduleState={scheduleState} toasts={toasts}
        callState={callStateModel} alerts={alerts} toastStack={toastStack} openThread={openThread}
        callSurfaces={callSurfaces}
      />
      </div>
      </div>

      <MiniAppDialogs
        environment={environment} lockState={lockState} inbox={inbox} miniSessions={miniSessions}
        miniPanel={miniPanel} aiBuilder={aiBuilder} miniAppTargets={miniAppTargets}
        postSummary={postSummary}
      />

      <LockAndGuide
        account={account} feedback={feedback} lockState={lockState} tourState={tourState} signIn={signIn}
        resetSession={resetSession} passcodeActions={passcodeActions} guidedTour={guidedTour}
        guideActions={guideActions} lockedCallBanner={lockedCallBanner}
      />
    </div>
    </TezaPresenceProvider>
  );
}
