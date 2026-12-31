import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Lock, RefreshCw } from "lucide-react";
import { AppTitlebar } from "./components/AppTitlebar";
import { useBotQuickBadge } from "./features/bot";
import { QrLoginModal } from "./components/QrLoginModal";
import { UpdateBanner } from "./components/UpdateBanner";
import { TezaPresenceProvider } from "./contexts/TezaPresenceContext";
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
import { ConversationNotices } from "./app/conversation/ConversationNotices";
import { AssistantWorkspace } from "./app/ai/AssistantWorkspace";
import { ReplyWorkspace } from "./app/conversation/ReplyWorkspace";
import { ConversationHeader } from "./app/conversation/ConversationHeader";
import { PinnedMessages } from "./app/conversation/PinnedMessages";
import { ConversationSearch } from "./app/search/ConversationSearch";
import { TranslationBar } from "./app/translation/TranslationBar";
import { TimelineViewport } from "./app/conversation/TimelineViewport";
import { SelectionFooter } from "./app/messages/SelectionFooter";
import { MessageComposer } from "./app/composer/MessageComposer";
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
import { useUploadControls } from "./app/media/useUploadControls";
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
import { useAccountWorkspaces } from "./components/parallel/useAccountWorkspaces";
import { ParallelInbox } from "./components/parallel/ParallelInbox";
import { openInbox, useParallelLauncher } from "./components/parallel/launcher";
import { useProfiles } from "./components/parallel/useProfiles";
import { unified } from "./domain/merged";
import { profilesIpc } from "./infrastructure/ipc/profiles";
import { ProfileNotices } from "./components/ProfileNotices";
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
import { useDraftTranslation } from "./app/translation/useDraftTranslation";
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
  const { isPopoutMode, t } = environment;
  const account = useAccount({ environment });
  const {
    authChecking, authed, setAuthed, qrSvg, qrStatus, qrError, qrTimeoutSec, qrIssuedAtMs,
    qrRefreshing,
  } = account;
  const feedback = useFeedback();
  const foldersState = useFoldersState();
  const lockState = useLockState({ environment, account });
  const inbox = useInbox({ environment, popoutThreadId, popoutTitleHint });
  const { activeThread } = inbox;
  const sidebarState = useSidebarState();
  const replies = useReplies();
  const transfers = useTransfers();
  const outbox = useOutbox({ account, inbox, replies });
  const viewer = useViewer();
  const details = useDetails({ account, inbox });
  const backupState = useBackupState({ account, lockState });
  const people = usePeople();
  const { contactsOpen } = people;
  const membership = useMembership();
  const shareDialogs = useShareDialogs();
  const scheduleState = useScheduleState();
  const editors = useEditors({ account });
  const captureState = useCaptureState();
  const actionsState = useActionsState();
  const { selectMode } = actionsState;
  const pins = usePins();
  const layoutState = useLayoutState({ environment, inbox });
  const { mobilePane, setMobilePane, appShellRef } = layoutState;
  const viewport = useViewport();
  const preferences = usePreferences();
  const { setSettingsOpen } = preferences;
  const tourState = useTourState();
  const assistant = useAssistant();
  const { aiChatOpen } = assistant;
  const toasts = useToasts();
  const shortcuts = useShortcuts();
  const webWindows = useWebWindows();
  const { webAppHubOpen } = webWindows;
  const miniSessions = useMiniSessions({ people, webWindows });
  const messageQuery = useMessageQuery();
  const drafts = useDrafts();
  const buzz = useBuzz();
  const { buzzShaking } = buzz;
  const peerState = usePeerState();
  const versionState = useVersionState();
  const { setUpdateModalOpen, availableUpdate } = versionState;
  const relayState = useRelayState();
  const { relayCfg, setFocusRelaySettings } = relayState;
  const callStateModel = useCallState();
  const languageTools = useLanguageTools({ account, feedback, inbox, assistant, relayState });
  const devices = useDevices({ feedback });
  const incoming = useIncoming({ environment, account, lockState, callState: callStateModel });
  const parallel = useParallelLauncher(
    authed && !isPopoutMode && !lockState.isLocked,
    account.myProfile?.uid,
    layoutState.hasBlockingOverlayRef,
  );
  const profilesState = useProfiles({
    enabled: authed && !isPopoutMode && !lockState.isLocked,
    activeOpen: Boolean(parallel.target),
    sessionKey: account.myProfile?.uid,
  });
  const isWorkerWindow =
    profilesState.profiles?.some((p) => p.active && p.coordinator === false) ?? false;
  const botBadge = useBotQuickBadge(
    authed && !isPopoutMode && !lockState.isLocked && !isWorkerWindow,
    (alert) => {
      feedback.setSocialNotice({
        text: `Bot chuyển người thật (${alert.threadTitle}): ${alert.reason}`,
        tone: "warn",
        action: {
          label: "Mở Bot",
          onClick: () => openInbox({ botStudio: true, botTab: "queue" }),
        },
      });
    },
  );
  useEffect(() => {
    if (aiChatOpen && parallel.target) {
      parallel.close();
    }
  }, [aiChatOpen, parallel.target, parallel.close]);
  const [parallelView, setParallelView] = useState<{ tab: string; dashboardOpen: boolean }>({
    tab: unified,
    dashboardOpen: false,
  });
  const primaryUnreadCount = useMemo(
    () =>
      inbox.threads.reduce(
        (sum, th) =>
          th.is_hidden || th.is_archived || th.is_muted ? sum : sum + (th.unread_count || 0),
        0,
      ),
    [inbox.threads],
  );
  const workerChrome = useAccountWorkspaces(
    parallel,
    profilesState.profiles,
    parallelView.tab,
    (text) => feedback.setSocialNotice({ text, tone: "warn" }),
    {
      snapshots: profilesState.snapshots,
      primaryUnreadCount,
      bot: botBadge,
    },
  );
  const titlebarBotBadge = isWorkerWindow ? (workerChrome?.bot ?? botBadge) : botBadge;
  const handleReorderAccounts = useCallback(
    (keys: string[]) => {
      if (!profilesIpc.available()) return;
      void profilesIpc
        .reorder(keys)
        .then(() => profilesState.refresh())
        .catch(() => undefined);
    },
    [profilesState.refresh],
  );
  const overlayState = useOverlayState({
    parallelOpen: !!parallel.target,
    foldersState, lockState, sidebarState, replies, transfers, viewer, details, backupState, people,
    membership, shareDialogs, scheduleState, editors, captureState, actionsState, pins, layoutState,
    preferences, tourState, assistant, shortcuts, miniSessions, messageQuery, versionState,
    callState: callStateModel, languageTools, incoming,
});
  useWindowEffects({ foldersState, inbox, sidebarState, details, assistant });
  const staging = useStaging({ environment, feedback, inbox, outbox });
  const responsiveLayout = useResponsiveLayout({ environment, inbox, details, people, layoutState, webWindows, miniSessions });
  const { layout } = responsiveLayout;
  const pinnedMessagesModel = usePinnedMessages({ account, inbox, pins });
  useWindowSync({ environment, lockState, actionsState, layoutState, preferences });
  const preferenceSync = usePreferenceSync({
    environment, account, lockState, inbox, sidebarState, preferences, toasts, popoutThreadId,
    popoutTitleHint,
});
  const draftStorage = useDraftStorage({ environment, account, drafts, popoutThreadId });
  const folderSelection = useFolderSelection({ foldersState, sidebarState });
  const typing = useTyping({ inbox, draftStorage });
  const editDraft = useEditDraft({ replies, drafts, draftStorage });
  const relayPreferences = useRelayPreferences({ relayState });
  const appUpdates = useAppUpdates({ environment, versionState });
  const { showUpdateBanner, handleDismissUpdateBanner } = appUpdates;
  const buzzCooldown = useBuzzCooldown({ inbox, buzz });
  const tezaPeers = useTezaPeers({ account, inbox, peerState });
  const { getTezaPeerStatus } = tezaPeers;
  const keyboardShortcuts = useKeyboardShortcuts({
    environment, account, foldersState, lockState, inbox, sidebarState, replies, details, people,
    captureState, pins, layoutState, preferences, tourState, assistant, webWindows, messageQuery,
    relayState, callState: callStateModel, responsiveLayout,
});
  usePointerControls({ environment, account, lockState, preferences, webWindows, keyboardShortcuts });
  const selectionShortcuts = useSelectionShortcuts({ foldersState, inbox, sidebarState, shareDialogs, actionsState, layoutState, viewport });
  const alerts = useAlerts({ feedback, scheduleState, buzz, callState: callStateModel });
  const toastStack = useToastStack({ lockState, toasts });
  const videoPipeline = useVideoPipeline({ environment, feedback, lockState, callState: callStateModel, devices, alerts });
  const callActions = useCallActions({ feedback, lockState, callState: callStateModel, devices, alerts, videoPipeline });
  const scrollControls = useScrollControls({ inbox, viewport });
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
    draftStorage, videoPipeline, toastStack,
});
  const scheduledItems = useScheduledItems({ scheduleState });
  const assistantNavigation = useAssistantNavigation({ replies, details, people, layoutState, assistant, responsiveLayout });
  const sendPrompt = useSendPrompt({ environment, lockState, preferences, assistant, webWindows, assistantNavigation });
  const sessionActions = useSessionActions({ environment, feedback, assistant, alerts, assistantNavigation });
  const assistantTasks = useAssistantTasks({ environment, feedback, assistant, alerts, assistantNavigation });
  const uploadControls = useUploadControls({ transfers });
  useAssistantLifecycle({
    account, transfers, assistant, relayState, callState: callStateModel, languageTools, devices,
    scheduledItems, assistantNavigation, uploadControls,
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
  const openThread = useOpenThread({
    environment, account, feedback, foldersState, lockState, inbox, sidebarState, replies, people,
    layoutState, assistant, responsiveLayout, popoutThreadId,
});
  const reloadHistory = useReloadHistory({ account, feedback, inbox, outbox, viewport, scrollControls, readReceipts });
  const restoreCloud = useRestoreCloud({
    environment, feedback, inbox, backupState, preferences, relayState, alerts, threadSync,
    reloadHistory,
});
  const desktopPopup = useDesktopPopup({ lockState, toasts, webWindows, toastStack });
  useSessionEvents({
    environment, account, lockState, inbox, outbox, details, editors, assistant, toasts, webWindows,
    buzz, toastStack, signIn, resetSession, uploadControls, threadSync, directorySync,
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
  const expiry = useExpiry({ environment, account, feedback, inbox, sidebarState, details, alerts });
  const ownProfile = useOwnProfile({ account });
  const quickInsert = useQuickInsert({ feedback, inbox, drafts, staging, editDraft });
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
  useWindowEvents({
    environment, account, feedback, lockState, inbox, outbox, shareDialogs, layoutState, assistant,
    staging,
});
  const openHistory = useOpenHistory({
    environment, account, feedback, lockState, inbox, replies, outbox, details, actionsState, pins,
    layoutState, viewport, preferences, assistant, webWindows, messageQuery, staging,
    pinnedMessages: pinnedMessagesModel, scrollControls, readReceipts, messageNavigation,
});
  const openResult = useOpenResult({ feedback, inbox, outbox, layoutState, viewport, responsiveLayout, openThread, messageNavigation });
  const threadFilters = useThreadFilters({ account, foldersState, lockState, inbox, sidebarState, people });
  const sidebarSearch = useSidebarSearch({ account, inbox, sidebarState, viewport, threadFilters });
  const popout = usePopout({ environment, feedback, inbox, popoutThreadId });
  const conversationStatus = useConversationStatus({ account, inbox, backupState, viewport, relayState, callState: callStateModel });
  const searchConversation = useSearchConversation({ account, lockState, inbox, details, people, messageQuery, tezaPeers, messageNavigation });
  const visibleHistory = useVisibleHistory({ account, inbox, viewport, preferences });
  const dateNavigation = useDateNavigation({ environment, feedback, inbox, outbox, viewport, messageNavigation, visibleHistory });
  const folderActions = useFolderActions({ foldersState, inbox, sidebarState });
  const passcodeActions = usePasscodeActions({ environment, lockState, preferences, relayState });
  const webAppSelection = useWebAppSelection({ webWindows, miniSessions });
  const { activeWebApp, miniAppFullVisible } = webAppSelection;
  const railActions = useRailActions({
    parallelOpen: Boolean(parallel.target),
    account, foldersState, inbox, sidebarState, people, viewport, assistant, webWindows,
    responsiveLayout, folderSelection, scrollControls, openThread, conversationStatus,
    webAppSelection,
});
  useStageVisibility({ inbox, shareDialogs, viewport, scrollControls, railActions });
  const suspension = useSuspension({
    parallelOpen: !!parallel.target,
    environment, account, foldersState, lockState, sidebarState, transfers, viewer, backupState,
    people, membership, shareDialogs, scheduleState, editors, captureState, actionsState,
    layoutState, preferences, tourState, shortcuts, miniSessions, versionState,
    callState: callStateModel, languageTools, incoming, overlayState,
});
  const guidedTour = useGuidedTour({
    environment, account, lockState, inbox, sidebarState, people, layoutState, tourState, assistant,
    responsiveLayout, openThread,
});
  const guideActions = useGuideActions({
    environment, account, foldersState, lockState, inbox, sidebarState, replies, outbox, viewer,
    backupState, shareDialogs, scheduleState, editors, layoutState, preferences, tourState,
    assistant, webWindows, relayState, responsiveLayout, assistantNavigation, webAppSelection,
});
  useOverlayVisibility({
    parallelOpen: !!parallel.target,
    environment, account, lockState, inbox, viewport, assistant, webWindows, responsiveLayout,
    directorySync, readReceipts, webAppSelection, guideActions,
});
  const webAppActions = useWebAppActions({ feedback, people, layoutState, assistant, webWindows, miniSessions, responsiveLayout });
  const miniDirectory = useMiniDirectory({ account, inbox, miniSessions, groupDirectory, webAppActions });
  const launchMiniApp = useLaunchMiniApp({ inbox, details, people, assistant, webWindows, miniSessions, responsiveLayout, miniDirectory });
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
  const threadActions = useThreadActions({
    environment, account, feedback, foldersState, lockState, inbox, details, layoutState, viewport,
    assistant, webWindows, scrollControls, directorySync,
});
  const contactActions = useContactActions({ account, inbox, replies, details, people, shareDialogs, assistant, languageTools });
  const sendText = useSendText({
    environment, account, feedback, inbox, replies, outbox, details, viewport, staging,
    directorySync, readReceipts,
});
  const sendLink = useSendLink({ account, feedback, inbox, replies, details, viewport, readReceipts, sendText });
  const retrySend = useRetrySend({
    account, lockState, inbox, replies, transfers, outbox, membership, staging, contactActions,
    sendText,
});
  const fileActions = useFileActions({ environment, feedback, inbox, transfers, membership, alerts });
  const lightbox = useLightbox({ account, lockState, inbox, viewer, preferences });
  const videoPip = useVideoPip({
    inbox, replies, people, layoutState, viewport, assistant, webWindows, miniSessions,
    responsiveLayout, assistantEvents, openThread, messageNavigation,
});
  const reactions = useReactions({ account, feedback, inbox, actionsState });
  const messageActions = useMessageActions({ feedback, inbox, details, actionsState, pins, preferences, pinnedMessages: pinnedMessagesModel });
  const directChat = useDirectChat({ feedback, inbox, people, layoutState, responsiveLayout, openThread });
  const stickers = useStickers({ feedback, inbox, replies, viewport, shortcuts, readReceipts });
  const selection = useSelection({ environment, feedback, inbox, actionsState, selectionShortcuts, alerts });
  const bulkActions = useBulkActions({
    environment, feedback, inbox, transfers, details, actionsState, pins,
    pinnedMessages: pinnedMessagesModel, alerts,
});
  const pollActions = usePollActions({ feedback, inbox });
  const storageCleanup = useStorageCleanup({
    environment, feedback, inbox, outbox, details, pinnedMessages: pinnedMessagesModel, alerts,
    threadSync,
});
  const mediaFilters = useMediaFilters({ account, inbox, details, contactActions, storageCleanup });
  const contactAliases = useContactAliases({
    environment, feedback, inbox, details, people, typing, alerts, threadSync, contactActions,
    storageCleanup,
});
  const permissions = usePermissions({
    account, lockState, inbox, details, people, membership, peerState, tezaPeers, contactActions,
    storageCleanup, contactAliases,
});
  const { isGroupSendLocked } = permissions;
  const sharing = useSharing({ environment, feedback, lockState, inbox, shareDialogs, sendText, permissions });
  const mentions = useMentions({ environment, account, inbox, drafts, contactActions, permissions });
  const timelineLayout = useTimelineLayout({ inbox, replies, viewport, visibleHistory });
  const timelineSelection = useTimelineSelection({
    account, lockState, inbox, replies, actionsState, viewport, preferences, overlayState,
    railActions, timelineLayout,
});
  const { activeThreadRootMsg } = timelineSelection;
  const memeActions = useMemeActions({
    environment, account, lockState, inbox, replies, outbox, editors, layoutState, viewport,
    assistant, relayState,
});
  const replyThreads = useReplyThreads({ replies });
  const attachmentDelivery = useAttachmentDelivery({
    environment, account, feedback, lockState, inbox, replies, transfers, outbox, details,
    membership, viewport, staging, readReceipts, replyThreads,
});
  const voiceMessages = useVoiceMessages({ inbox, replies, details, viewport, readReceipts });
  const draftTranslation = useDraftTranslation({ environment, assistant, relayState, languageTools });
  const gifDelivery = useGifDelivery({
    environment, account, feedback, inbox, replies, transfers, outbox, details, viewport, staging,
    readReceipts, replyThreads,
});
  const screenshotActions = useScreenshotActions({
    environment, account, feedback, lockState, inbox, replies, outbox, people, captureState,
    layoutState, assistant, webWindows,
});
  const groupCreation = useGroupCreation({ environment, account, inbox, people, layoutState, responsiveLayout, openThread, threadFilters });
  const groupAdministration = useGroupAdministration({
    environment, inbox, details, people, membership, layoutState, responsiveLayout, alerts,
    threadSync, openThread,
});
  const groupSettings = useGroupSettings({ environment, inbox, details, membership, captureState, alerts, groupExit, screenshotActions });
  useWindowCommands({
    environment, account, lockState, inbox, replies, transfers, outbox, people, shareDialogs,
    captureState, assistant, webWindows, drafts, staging, responsiveLayout, editDraft, alerts,
    webAppSelection,
});
  const threadAttachments = useThreadAttachments({ replies, outbox, attachmentDelivery });
  const sendBuzz = useSendBuzz({
    account, feedback, lockState, inbox, outbox, membership, actionsState, layoutState, viewport,
    buzz, overlayState, buzzCooldown, railActions, permissions, popoutThreadId,
});
  const workspaceFallback = useWorkspaceFallback();
  const lockedCallBanner = useLockedCallBanner({ lockState, callState: callStateModel, callActions });
  const backgroundBanner = useBackgroundBanner({ environment, lockState, assistant, assistantNavigation, sessionActions });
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
    preferences, assistant, messageQuery, relayState, languageTools, editDraft, alerts, callActions,
    assistantTasks, speech, messageNavigation, conversationStatus, searchConversation,
    dateNavigation, shareToMiniApp, miniAppNavigation, contactActions, retrySend, fileActions,
    lightbox, reactions, messageActions, directChat, stickers, selection, pollActions, permissions,
    mentions, timelineLayout, memeActions, replyThreads, groupSettings,
});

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

  const titlebar = !isPopoutMode ? (
    <AppTitlebar
      showAccounts={authed && !authChecking && !lockState.isLocked}
      profiles={profilesState.allProfiles ?? profilesState.profiles ?? []}
      snapshots={profilesState.snapshots}
      externalUnreadByKey={isWorkerWindow ? workerChrome?.unreadByKey : undefined}
      primaryUnreadCount={primaryUnreadCount}
      parallelOpen={Boolean(parallel.target)}
      dashboardOpen={parallelView.dashboardOpen}
      activeParallelTab={parallelView.tab}
      botBadge={titlebarBotBadge}
      onOpenBotStudio={(tab) => openInbox({ botStudio: true, botTab: tab })}
      onSelectPrimary={parallel.close}
      onSelectUnified={() => openInbox({ key: unified })}
      onSelectAccount={(key) => openInbox({ key })}
      onToggleDashboard={() => {
        if (parallel.target && parallelView.dashboardOpen) {
          parallel.close();
        } else {
          openInbox({ manage: true });
        }
      }}
      onAddAccount={() => openInbox({ addAccount: true })}
      onReorderAccounts={handleReorderAccounts}
    />
  ) : null;

  if (authChecking) {
    return (
      <div
        className="relative z-10 flex h-full w-full flex-col overflow-hidden"
        style={{ background: "var(--bg-stage)", color: "var(--text-secondary)" }}
      >
        {titlebar}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-sm">
          <RefreshCw className="h-6 w-6 animate-spin" style={{ color: "var(--accent)" }} />
          <span>{t("authCheckingSession")}</span>
        </div>
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="relative z-10 flex h-full w-full flex-col overflow-hidden">
        {titlebar}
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
      {titlebar}
      {!isPopoutMode && (
        <ProfileNotices
          openThread={openThread.openThreadById}
          prefs={toasts.notifyPrefs}
          locked={!authed || authChecking || lockState.isLocked}
        />
      )}
      {!isPopoutMode && showUpdateBanner && availableUpdate && (
        <UpdateBanner
          availableUpdate={availableUpdate}
          onOpenUpdateModal={() => setUpdateModalOpen(true)}
          onDismiss={handleDismissUpdateBanner}
        />
      )}
      <div className="relative flex min-h-0 w-full flex-1 overflow-hidden">
      <Navigation
        parallelOpen={Boolean(parallel.target)}
        onCloseParallel={parallel.close}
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

      {!isPopoutMode && parallel.target ? (
        <ParallelInbox
          {...parallel}
          target={parallel.target}
          profilesState={profilesState}
          aiSettingsOpen={preferences.settingsOpen}
          botAttentionCount={botBadge.totalAttention}
          onOpenAiSettings={() => {
            preferences.setSettingsInitialTab("ai");
            setSettingsOpen(true);
          }}
          recallMode={preferences.recalledDisplayMode}
          onViewStateChange={setParallelView}
          onOpenMainThread={(tid) => {
            parallel.close();
            openThread.openThreadById(tid);
          }}
        />
      ) : !isPopoutMode && activeWebApp ? (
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
        <ConversationNotices
          environment={environment} account={account} inbox={inbox} replies={replies}
          layoutState={layoutState} assistant={assistant} buzz={buzz} alerts={alerts}
          openThread={openThread} backgroundBanner={backgroundBanner}
        />

        {aiChatOpen ? (
          <AssistantWorkspace
            environment={environment} layoutState={layoutState} preferences={preferences}
            assistant={assistant} relayState={relayState} responsiveLayout={responsiveLayout}
            assistantNavigation={assistantNavigation} sendPrompt={sendPrompt}
            sessionActions={sessionActions} assistantTasks={assistantTasks}
          />
        ) : activeThread ? (
          activeThreadRootMsg ? (
            <ReplyWorkspace
              environment={environment} account={account} feedback={feedback} lockState={lockState}
              inbox={inbox} replies={replies} transfers={transfers} outbox={outbox} details={details}
              people={people} shareDialogs={shareDialogs} captureState={captureState}
              layoutState={layoutState} preferences={preferences} shortcuts={shortcuts} drafts={drafts}
              languageTools={languageTools} overlayState={overlayState} staging={staging}
              editDraft={editDraft} buzzCooldown={buzzCooldown} alerts={alerts} callActions={callActions}
              uploadControls={uploadControls} speech={speech} messageNavigation={messageNavigation}
              contactActions={contactActions} sendText={sendText} sendLink={sendLink}
              retrySend={retrySend} fileActions={fileActions} lightbox={lightbox} reactions={reactions}
              messageActions={messageActions} directChat={directChat} stickers={stickers}
              pollActions={pollActions} permissions={permissions} mentions={mentions}
              timelineLayout={timelineLayout} timelineSelection={timelineSelection}
              memeActions={memeActions} voiceMessages={voiceMessages} draftTranslation={draftTranslation}
              gifDelivery={gifDelivery} screenshotActions={screenshotActions}
              groupSettings={groupSettings} threadAttachments={threadAttachments}
            />
          ) : (
            <>
              <ConversationHeader
                environment={environment} account={account} inbox={inbox} replies={replies}
                details={details} people={people} pins={pins} layoutState={layoutState}
                viewport={viewport} assistant={assistant} miniSessions={miniSessions}
                messageQuery={messageQuery} relayState={relayState} callState={callStateModel}
                languageTools={languageTools} responsiveLayout={responsiveLayout}
                pinnedMessages={pinnedMessagesModel} tezaPeers={tezaPeers} callActions={callActions}
                assistantTasks={assistantTasks} expiry={expiry} popout={popout}
                conversationStatus={conversationStatus} miniDirectory={miniDirectory}
                launchMiniApp={launchMiniApp} hiddenChats={hiddenChats} storageCleanup={storageCleanup}
                contactAliases={contactAliases} permissions={permissions}
              />

              <PinnedMessages
                environment={environment} inbox={inbox} pins={pins} pinnedMessages={pinnedMessagesModel}
                messageNavigation={messageNavigation} contactActions={contactActions}
                messageActions={messageActions}
              />

              <ConversationSearch
                environment={environment} messageQuery={messageQuery}
                searchConversation={searchConversation} permissions={permissions}
              />

              <TranslationBar
                environment={environment} inbox={inbox} preferences={preferences} assistant={assistant}
                languageTools={languageTools} assistantTasks={assistantTasks}
              />

              <TimelineViewport
                environment={environment} inbox={inbox} backupState={backupState}
                actionsState={actionsState} viewport={viewport} preferenceSync={preferenceSync}
                scrollControls={scrollControls} readReceipts={readReceipts} reloadHistory={reloadHistory}
                restoreCloud={restoreCloud} messageNavigation={messageNavigation} openHistory={openHistory}
                conversationStatus={conversationStatus} visibleHistory={visibleHistory}
                dateNavigation={dateNavigation} timelineLayout={timelineLayout}
                timelineSelection={timelineSelection} timelineRenderer={timelineRenderer}
              />

              {selectMode ? (
                <SelectionFooter
                  environment={environment} inbox={inbox} transfers={transfers} shareDialogs={shareDialogs}
                  actionsState={actionsState} selection={selection} bulkActions={bulkActions}
                />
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
                <MessageComposer
                  environment={environment} account={account} feedback={feedback} lockState={lockState}
                  inbox={inbox} replies={replies} transfers={transfers} outbox={outbox}
                  shareDialogs={shareDialogs} scheduleState={scheduleState} editors={editors}
                  captureState={captureState} layoutState={layoutState} preferences={preferences}
                  shortcuts={shortcuts} drafts={drafts} languageTools={languageTools}
                  overlayState={overlayState} staging={staging} typing={typing} editDraft={editDraft}
                  buzzCooldown={buzzCooldown} uploadControls={uploadControls} guidedTour={guidedTour}
                  contactActions={contactActions} sendText={sendText} sendLink={sendLink}
                  stickers={stickers} permissions={permissions} sharing={sharing} mentions={mentions}
                  attachmentDelivery={attachmentDelivery} voiceMessages={voiceMessages}
                  draftTranslation={draftTranslation} gifDelivery={gifDelivery}
                  screenshotActions={screenshotActions} sendBuzz={sendBuzz}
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
        relayState={relayState} staging={staging} scrollControls={scrollControls}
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
        editDraft={editDraft} attachmentDelivery={attachmentDelivery}
        screenshotActions={screenshotActions}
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
