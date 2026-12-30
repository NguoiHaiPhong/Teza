import { Suspense, useMemo } from "react";
import { Clock, Phone, UserCheck, Video, X } from "lucide-react";
import { ActiveCallBar, IncomingCallModal } from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { CallStateModel } from "../calls/useCallState";
import type { DevicesModel } from "../calls/useDevices";
import type { IncomingModel } from "../calls/useIncoming";
import type { AlertsModel } from "../notifications/useAlerts";
import type { VideoPipelineModel } from "../calls/useVideoPipeline";
import type { CallActionsModel } from "../calls/useCallActions";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { BackgroundBannerModel } from "../ai/useBackgroundBanner";
import type { CallSurfacesModel } from "../calls/useCallSurfaces";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  feedback: Pick<FeedbackModel, "toastError" | "socialNotice">;
  lockState: Pick<LockStateModel, "isLocked">;
  scheduleState: Pick<ScheduleStateModel,
    | "setScheduledModalOpen" | "setScheduledInitialThreadId" | "scheduleAlertNotice"
  >;
  callState: Pick<CallStateModel,
    | "callState" | "callTelemetry" | "callActionBusy" | "callMuteBusy" | "callCameraBusy"
    | "callHangupBusy" | "callRecordingActive" | "callRecordingBusy" | "callCaptionState"
    | "callCaptionBusy" | "setActiveCallDevicesOpen" | "callNotice" | "localCameraStatus"
  >;
  devices: Pick<DevicesModel,
    | "callDevices" | "callDevicesLoading" | "cameraDevices" | "handleSelectCallDevices"
    | "handleSelectCameraDevice" | "refreshCallDevices" | "refreshCameraDevices"
    | "selectedCameraId"
  >;
  incoming: Pick<IncomingModel,
    | "incomingCallBarVisible" | "handleMinimizeIncomingCall" | "handleHideIncomingCallBar"
    | "handleExpandIncomingCall" | "handleMuteIncomingRingtone"
  >;
  alerts: Pick<AlertsModel,
    | "dismissToastError" | "dismissScheduleAlert" | "dismissCallNotice"
    | "dismissSocialNotice"
  >;
  videoPipeline: Pick<VideoPipelineModel, "handleExpandVideoFromCard" | "handleReconnectCallAudio">;
  callActions: Pick<CallActionsModel,
    | "handleAnswerCall" | "handleDeclineCall" | "handleHangupCall" | "handleToggleCallMute"
    | "handleToggleCallRecording" | "handleToggleCallCaptions" | "handleToggleCallCamera"
  >;
  openThread: Pick<OpenThreadModel, "openThreadById">;
  backgroundBanner: BackgroundBannerModel;
  callSurfaces: Pick<CallSurfacesModel,
    | "webAppInlineTopActive" | "hasNonIncomingActiveCall" | "isVideoOverlayCurrentlyVisible"
  >;
}

export function useTopBar({
  environment: { t },
  feedback: { toastError, socialNotice },
  lockState: { isLocked },
  scheduleState: { setScheduledModalOpen, setScheduledInitialThreadId, scheduleAlertNotice },
  callState: {
    callState, callTelemetry, callActionBusy, callMuteBusy, callCameraBusy, callHangupBusy,
    callRecordingActive, callRecordingBusy, callCaptionState, callCaptionBusy,
    setActiveCallDevicesOpen, callNotice, localCameraStatus,
  },
  devices: {
    callDevices, callDevicesLoading, cameraDevices, handleSelectCallDevices,
    handleSelectCameraDevice, refreshCallDevices, refreshCameraDevices, selectedCameraId,
  },
  incoming: {
    incomingCallBarVisible, handleMinimizeIncomingCall, handleHideIncomingCallBar,
    handleExpandIncomingCall, handleMuteIncomingRingtone,
  },
  alerts: { dismissToastError, dismissScheduleAlert, dismissCallNotice, dismissSocialNotice },
  videoPipeline: { handleExpandVideoFromCard, handleReconnectCallAudio },
  callActions: {
    handleAnswerCall, handleDeclineCall, handleHangupCall, handleToggleCallMute,
    handleToggleCallRecording, handleToggleCallCaptions, handleToggleCallCamera,
  },
  openThread: { openThreadById },
  backgroundBanner: { aiBackgroundBanner },
  callSurfaces: {
    webAppInlineTopActive, hasNonIncomingActiveCall, isVideoOverlayCurrentlyVisible,
  },
}: Inputs) {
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

  return {
    webAppTopSlot,
  };
}

export type TopBarModel = ReturnType<typeof useTopBar>;
