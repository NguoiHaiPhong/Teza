import { Suspense, useMemo } from "react";
import { isThreadCurrentlyMuted } from "../../utils/notifyPrefs";
import { formatDisplayNameWithOriginal } from "../../utils/contactsHelpers";
import { ActiveCallBar, IncomingCallModal } from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { PeopleModel } from "../contacts/usePeople";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { CallStateModel } from "./useCallState";
import type { DevicesModel } from "./useDevices";
import type { IncomingModel } from "./useIncoming";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { VideoPipelineModel } from "./useVideoPipeline";
import type { CallActionsModel } from "./useCallActions";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { WebAppSelectionModel } from "../webapps/useWebAppSelection";
import type { SuspensionModel } from "../webapps/useSuspension";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authed">;
  foldersState: Pick<FoldersStateModel, "setFolderMenu">;
  lockState: Pick<LockStateModel, "isLocked">;
  inbox: Pick<InboxModel, "threads" | "selectedId">;
  sidebarState: Pick<SidebarStateModel, "setThreadMenu" | "muteTickNow">;
  people: Pick<PeopleModel, "contactsOpen">;
  layoutState: Pick<LayoutStateModel, "mobilePane">;
  assistant: Pick<AssistantModel, "aiChatOpen">;
  webWindows: Pick<WebWindowsModel, "webAppHubOpen" | "webAppInlineTopActiveRef">;
  callState: Pick<CallStateModel,
    | "callState" | "callTelemetry" | "callActionBusy" | "callMuteBusy" | "callCameraBusy"
    | "callHangupBusy" | "callRecordingActive" | "callRecordingBusy" | "callCaptionState"
    | "callCaptionBusy" | "setActiveCallDevicesOpen" | "setVideoOverlayMode"
    | "videoOverlayMode" | "localCameraStatus"
  >;
  devices: Pick<DevicesModel,
    | "callDevices" | "callDevicesLoading" | "cameraDevices" | "handleSelectCallDevices"
    | "handleSelectCameraDevice" | "refreshCallDevices" | "refreshCameraDevices"
    | "selectedCameraId"
  >;
  incoming: Pick<IncomingModel,
    | "showVideoOverlay" | "incomingCallBarVisible" | "handleMinimizeIncomingCall"
    | "handleHideIncomingCallBar" | "handleExpandIncomingCall" | "handleMuteIncomingRingtone"
  >;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
  videoPipeline: Pick<VideoPipelineModel, "handleExpandVideoFromCard" | "handleReconnectCallAudio">;
  callActions: Pick<CallActionsModel,
    | "handleAnswerCall" | "handleDeclineCall" | "handleHangupCall" | "handleToggleCallMute"
    | "handleToggleCallRecording" | "handleToggleCallCaptions" | "handleToggleCallCamera"
  >;
  openThread: Pick<OpenThreadModel, "openThreadById">;
  webAppSelection: Pick<WebAppSelectionModel, "activeWebApp" | "miniAppFullVisible">;
  suspension: SuspensionModel;
}

export function useCallSurfaces({
  environment: { isPopoutMode },
  account: { authed },
  foldersState: { setFolderMenu },
  lockState: { isLocked },
  inbox: { threads, selectedId },
  sidebarState: { setThreadMenu, muteTickNow },
  people: { contactsOpen },
  layoutState: { mobilePane },
  assistant: { aiChatOpen },
  webWindows: { webAppHubOpen, webAppInlineTopActiveRef },
  callState: {
    callState, callTelemetry, callActionBusy, callMuteBusy, callCameraBusy, callHangupBusy,
    callRecordingActive, callRecordingBusy, callCaptionState, callCaptionBusy,
    setActiveCallDevicesOpen, setVideoOverlayMode, videoOverlayMode, localCameraStatus,
  },
  devices: {
    callDevices, callDevicesLoading, cameraDevices, handleSelectCallDevices,
    handleSelectCameraDevice, refreshCallDevices, refreshCameraDevices, selectedCameraId,
  },
  incoming: {
    showVideoOverlay, incomingCallBarVisible, handleMinimizeIncomingCall, handleHideIncomingCallBar,
    handleExpandIncomingCall, handleMuteIncomingRingtone,
  },
  responsiveLayout: { layout },
  videoPipeline: { handleExpandVideoFromCard, handleReconnectCallAudio },
  callActions: {
    handleAnswerCall, handleDeclineCall, handleHangupCall, handleToggleCallMute,
    handleToggleCallRecording, handleToggleCallCaptions, handleToggleCallCamera,
  },
  openThread: { openThreadById },
  webAppSelection: { activeWebApp, miniAppFullVisible },
  suspension: { webappSuspended },
}: Inputs) {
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

  return {
    webAppInlineTopActive, hasNonIncomingActiveCall, isVideoOverlayCurrentlyVisible,
    sidebarPinnedCallCard, fallbackInlineCallBar,
  };
}

export type CallSurfacesModel = ReturnType<typeof useCallSurfaces>;
