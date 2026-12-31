import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { RepliesModel } from "../conversation/useReplies";
import type { TransfersModel } from "../media/useTransfers";
import type { ViewerModel } from "../media/useViewer";
import type { DetailsModel } from "../drawer/useDetails";
import type { BackupStateModel } from "../sync/useBackupState";
import type { PeopleModel } from "../contacts/usePeople";
import type { MembershipModel } from "../groups/useMembership";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { EditorsModel } from "../media/useEditors";
import type { CaptureStateModel } from "../capture/useCaptureState";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { PinsModel } from "../conversation/usePins";
import type { LayoutStateModel } from "./useLayoutState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { TourStateModel } from "../guide/useTourState";
import type { AssistantModel } from "../ai/useAssistant";
import type { ShortcutsModel } from "../composer/useShortcuts";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { MessageQueryModel } from "../search/useMessageQuery";
import type { VersionStateModel } from "../updates/useVersionState";
import type { CallStateModel } from "../calls/useCallState";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { IncomingModel } from "../calls/useIncoming";

interface Inputs {
  parallelOpen?: boolean;
  foldersState: Pick<FoldersStateModel, "folderModalOpen" | "folderMenu" | "categoryDropdownOpen">;
  lockState: Pick<LockStateModel, "hiddenPinModal" | "effectiveLocked">;
  sidebarState: Pick<SidebarStateModel,
    | "quickSearchOpen" | "threadMenu" | "threadBatchSelectActive"
  >;
  replies: Pick<RepliesModel, "replyTo" | "activeThreadRootId">;
  transfers: Pick<TransfersModel, "completedDownload">;
  viewer: Pick<ViewerModel, "lightboxState" | "mediaHubOpen">;
  details: Pick<DetailsModel, "drawerOpen" | "drawerStack" | "drawerContextMenu" | "drawerMuteOpen">;
  backupState: Pick<BackupStateModel, "phoneSyncModalOpen" | "localBackupModalState">;
  people: Pick<PeopleModel,
    | "aliasModalTarget" | "groupRenameModalTarget" | "profileUid" | "findUserOpen"
    | "friendRequestsOpen"
  >;
  membership: Pick<MembershipModel,
    | "leaveGroupTarget" | "deleteThreadTarget" | "createGroupOpen" | "joinGroupLinkOpen"
    | "addMembersOpen"
  >;
  shareDialogs: Pick<ShareDialogsModel,
    | "createReminderOpen" | "sendContactCardOpen" | "sendBankAccountOpen"
    | "lanShareModalOpen" | "quickVietQrTransfer" | "createPollOpen" | "forwardMessages"
    | "forwardCaptureAttachment"
  >;
  scheduleState: Pick<ScheduleStateModel, "scheduledModalOpen">;
  editors: Pick<EditorsModel, "memeStudio" | "aiComposeModalState">;
  captureState: Pick<CaptureStateModel, "screenshotEditor">;
  actionsState: Pick<ActionsStateModel, "deleteForEveryoneTarget" | "selectMode">;
  pins: Pick<PinsModel, "pinnedListOpen">;
  layoutState: Pick<LayoutStateModel,
    | "navDrawerOpen" | "hasBlockingOverlayRef" | "progressiveEscStateRef"
    | "rtfComposerModalOpen"
  >;
  preferences: Pick<PreferencesModel, "settingsOpen">;
  tourState: Pick<TourStateModel, "featureGuideOpen" | "activeTour">;
  assistant: Pick<AssistantModel, "aiChatOpen">;
  shortcuts: Pick<ShortcutsModel, "quickMessagesModalOpen" | "stickerStoreOpen">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniAppQuickBuilderCtx" | "miniAppPermModal" | "miniAppPostSummaryReq"
    | "pendingAiMiniAppBuild"
  >;
  messageQuery: Pick<MessageQueryModel, "inChatSearchOpen">;
  versionState: Pick<VersionStateModel, "updateModalOpen" | "whatsNewEntry">;
  callState: Pick<CallStateModel, "activeCallDevicesOpen" | "videoOverlayMode">;
  languageTools: Pick<LanguageToolsModel, "aiTranslateSetupOpen" | "translateModalOpen">;
  incoming: Pick<IncomingModel, "showVideoOverlay" | "incomingCallModalOpen">;
}

export function useOverlayState({
  parallelOpen = false,
  foldersState: { folderModalOpen, folderMenu, categoryDropdownOpen },
  lockState: { hiddenPinModal, effectiveLocked },
  sidebarState: { quickSearchOpen, threadMenu, threadBatchSelectActive },
  replies: { replyTo, activeThreadRootId },
  transfers: { completedDownload },
  viewer: { lightboxState, mediaHubOpen },
  details: { drawerOpen, drawerStack, drawerContextMenu, drawerMuteOpen },
  backupState: { phoneSyncModalOpen, localBackupModalState },
  people: {
    aliasModalTarget, groupRenameModalTarget, profileUid, findUserOpen, friendRequestsOpen,
  },
  membership: {
    leaveGroupTarget, deleteThreadTarget, createGroupOpen, joinGroupLinkOpen, addMembersOpen,
  },
  shareDialogs: {
    createReminderOpen, sendContactCardOpen, sendBankAccountOpen, lanShareModalOpen,
    quickVietQrTransfer, createPollOpen, forwardMessages, forwardCaptureAttachment,
  },
  scheduleState: { scheduledModalOpen },
  editors: { memeStudio, aiComposeModalState },
  captureState: { screenshotEditor },
  actionsState: { deleteForEveryoneTarget, selectMode },
  pins: { pinnedListOpen },
  layoutState: {
    navDrawerOpen, hasBlockingOverlayRef, progressiveEscStateRef, rtfComposerModalOpen,
  },
  preferences: { settingsOpen },
  tourState: { featureGuideOpen, activeTour },
  assistant: { aiChatOpen },
  shortcuts: { quickMessagesModalOpen, stickerStoreOpen },
  miniSessions: {
    miniAppQuickBuilderCtx, miniAppPermModal, miniAppPostSummaryReq, pendingAiMiniAppBuild,
  },
  messageQuery: { inChatSearchOpen },
  versionState: { updateModalOpen, whatsNewEntry },
  callState: { activeCallDevicesOpen, videoOverlayMode },
  languageTools: { aiTranslateSetupOpen, translateModalOpen },
  incoming: { showVideoOverlay, incomingCallModalOpen },
}: Inputs) {
  const hasBlockingOverlay = Boolean(
    parallelOpen ||
      effectiveLocked ||
      rtfComposerModalOpen ||
      Boolean(miniAppPermModal) ||
      Boolean(miniAppPostSummaryReq) ||
      Boolean(pendingAiMiniAppBuild) ||
      miniAppQuickBuilderCtx.open ||
      settingsOpen ||
      mediaHubOpen ||
      phoneSyncModalOpen ||
      localBackupModalState.open ||
      navDrawerOpen ||
      featureGuideOpen ||
      Boolean(activeTour) ||
      folderModalOpen ||
      quickMessagesModalOpen ||
      stickerStoreOpen ||
      quickSearchOpen ||
      findUserOpen ||
      friendRequestsOpen ||
      Boolean(leaveGroupTarget) ||
      Boolean(deleteThreadTarget) ||
      Boolean(deleteForEveryoneTarget) ||
      Boolean(hiddenPinModal) ||
      createGroupOpen ||
      joinGroupLinkOpen ||
      addMembersOpen ||
      createReminderOpen ||
      sendContactCardOpen ||
      sendBankAccountOpen ||
      Boolean(aiComposeModalState) ||
      Boolean(memeStudio) ||
      lanShareModalOpen ||
      Boolean(quickVietQrTransfer) ||
      Boolean(aliasModalTarget) ||
      Boolean(groupRenameModalTarget) ||
      createPollOpen ||
      scheduledModalOpen ||
      screenshotEditor ||
      profileUid ||
      lightboxState ||
      forwardMessages.length > 0 ||
    Boolean(forwardCaptureAttachment) ||
      updateModalOpen ||
      Boolean(whatsNewEntry && !effectiveLocked) ||
      translateModalOpen ||
      aiTranslateSetupOpen ||
      Boolean(completedDownload) ||
      (showVideoOverlay && videoOverlayMode === "expanded") ||
      activeCallDevicesOpen ||
      incomingCallModalOpen,
  );
  hasBlockingOverlayRef.current = hasBlockingOverlay;
  progressiveEscStateRef.current = {
    hasOverlay: Boolean(hasBlockingOverlay || selectMode || threadBatchSelectActive),
    hasMenu: Boolean(
      threadMenu ||
        folderMenu ||
        categoryDropdownOpen ||
        drawerMuteOpen ||
        pinnedListOpen ||
        drawerContextMenu,
    ),
    hasDrawerStack: Boolean(drawerOpen && !aiChatOpen && drawerStack.length > 0),
    hasCompactDrawer: false,
    inChatSearch: inChatSearchOpen,
    hasThreadPanel: Boolean(activeThreadRootId),
    hasReply: Boolean(replyTo),
  };

  return {
    hasBlockingOverlay,
  };
}

export type OverlayStateModel = ReturnType<typeof useOverlayState>;
