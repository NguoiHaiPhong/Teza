import { useEffect } from "react";
import { shouldAutoStartGuidedTour } from "../../utils/guidedTour";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { TransfersModel } from "../media/useTransfers";
import type { ViewerModel } from "../media/useViewer";
import type { BackupStateModel } from "../sync/useBackupState";
import type { PeopleModel } from "../contacts/usePeople";
import type { MembershipModel } from "../groups/useMembership";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { EditorsModel } from "../media/useEditors";
import type { CaptureStateModel } from "../capture/useCaptureState";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { TourStateModel } from "../guide/useTourState";
import type { ShortcutsModel } from "../composer/useShortcuts";
import type { MiniSessionsModel } from "../miniapps/useMiniSessions";
import type { VersionStateModel } from "../updates/useVersionState";
import type { CallStateModel } from "../calls/useCallState";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { IncomingModel } from "../calls/useIncoming";
import type { OverlayStateModel } from "../shell/useOverlayState";

interface Inputs {
  parallelOpen?: boolean;
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authed" | "authedRef">;
  foldersState: Pick<FoldersStateModel, "folderModalOpen" | "folderMenu">;
  lockState: Pick<LockStateModel, "isLockedRef" | "effectiveLocked">;
  sidebarState: Pick<SidebarStateModel, "quickSearchOpen" | "threadMenu">;
  transfers: Pick<TransfersModel, "activeDownloads" | "completedDownload">;
  viewer: Pick<ViewerModel, "lightboxState" | "mediaHubOpen">;
  backupState: Pick<BackupStateModel, "phoneSyncModalOpen">;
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
  actionsState: Pick<ActionsStateModel, "deleteForEveryoneTarget">;
  layoutState: Pick<LayoutStateModel,
    | "navDrawerOpen" | "hasBlockingOverlayRef" | "rtfComposerModalOpen"
  >;
  preferences: Pick<PreferencesModel, "settingsOpen">;
  tourState: Pick<TourStateModel, "featureGuideOpen" | "activeTour" | "setActiveTour">;
  shortcuts: Pick<ShortcutsModel, "quickMessagesModalOpen" | "stickerStoreOpen">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniAppQuickBuilderCtx" | "miniAppPermModal" | "miniAppPostSummaryReq"
    | "pendingAiMiniAppBuild"
  >;
  versionState: Pick<VersionStateModel, "updateModalOpen" | "whatsNewEntry">;
  callState: Pick<CallStateModel, "activeCallDevicesOpen">;
  languageTools: Pick<LanguageToolsModel, "aiTranslateSetupOpen" | "translateModalOpen">;
  incoming: Pick<IncomingModel, "showVideoOverlay" | "incomingCallModalOpen">;
  overlayState: OverlayStateModel;
}

export function useSuspension({
  parallelOpen = false,
  environment: { isPopoutMode },
  account: { authed, authedRef },
  foldersState: { folderModalOpen, folderMenu },
  lockState: { isLockedRef, effectiveLocked },
  sidebarState: { quickSearchOpen, threadMenu },
  transfers: { activeDownloads, completedDownload },
  viewer: { lightboxState, mediaHubOpen },
  backupState: { phoneSyncModalOpen },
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
  actionsState: { deleteForEveryoneTarget },
  layoutState: { navDrawerOpen, hasBlockingOverlayRef, rtfComposerModalOpen },
  preferences: { settingsOpen },
  tourState: { featureGuideOpen, activeTour, setActiveTour },
  shortcuts: { quickMessagesModalOpen, stickerStoreOpen },
  miniSessions: {
    miniAppQuickBuilderCtx, miniAppPermModal, miniAppPostSummaryReq, pendingAiMiniAppBuild,
  },
  versionState: { updateModalOpen, whatsNewEntry },
  callState: { activeCallDevicesOpen },
  languageTools: { aiTranslateSetupOpen, translateModalOpen },
  incoming: { showVideoOverlay, incomingCallModalOpen },
  overlayState: { hasBlockingOverlay },
}: Inputs) {
  const webappSuspended = Boolean(
    parallelOpen ||
      effectiveLocked ||
      rtfComposerModalOpen ||
      navDrawerOpen ||
      featureGuideOpen ||
      Boolean(activeTour) ||
      Boolean(miniAppPermModal) ||
      Boolean(miniAppPostSummaryReq) ||
      Boolean(pendingAiMiniAppBuild) ||
      miniAppQuickBuilderCtx.open ||
      settingsOpen ||
      mediaHubOpen ||
      phoneSyncModalOpen ||
      folderModalOpen ||
      quickMessagesModalOpen ||
      stickerStoreOpen ||
      quickSearchOpen ||
      findUserOpen ||
      friendRequestsOpen ||
      Boolean(leaveGroupTarget) ||
      Boolean(deleteThreadTarget) ||
      Boolean(deleteForEveryoneTarget) ||
      translateModalOpen ||
      aiTranslateSetupOpen ||
      updateModalOpen ||
      Boolean(whatsNewEntry && !effectiveLocked) ||
      profileUid ||
      threadMenu ||
      folderMenu ||
      lightboxState ||
      forwardMessages.length > 0 ||
    Boolean(forwardCaptureAttachment) ||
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
      Boolean(completedDownload) ||
      activeDownloads.length > 0 ||
      showVideoOverlay ||
      activeCallDevicesOpen ||
      incomingCallModalOpen,
  );

  useEffect(() => {
    if (
      !shouldAutoStartGuidedTour({
        authed,
        locked: effectiveLocked,
        isPopout: isPopoutMode,
        hasBlockingOverlay: hasBlockingOverlay || Boolean(whatsNewEntry),
      })
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (
        shouldAutoStartGuidedTour({
          authed: authedRef.current,
          locked: isLockedRef.current,
          isPopout: isPopoutMode,
          hasBlockingOverlay: hasBlockingOverlayRef.current,
        })
      ) {
        setActiveTour({ mode: "scene", sceneId: "workspace" });
      }
    }, 900);
    return () => window.clearTimeout(timer);
  }, [authed, effectiveLocked, isPopoutMode, hasBlockingOverlay, whatsNewEntry]);

  return {
    webappSuspended,
  };
}

export type SuspensionModel = ReturnType<typeof useSuspension>;
