import { Suspense } from "react";
import { IncomingCallModal, VideoCallOverlay, CallCaptionsOverlay } from "../shell/lazyWindows";
import type { LockStateModel } from "../security/useLockState";
import type { CallStateModel } from "./useCallState";
import type { DevicesModel } from "./useDevices";
import type { IncomingModel } from "./useIncoming";
import type { VideoPipelineModel } from "./useVideoPipeline";
import type { CallActionsModel } from "./useCallActions";
import type { CallLifecycleModel } from "./useCallLifecycle";
import type { OpenThreadModel } from "../conversation/useOpenThread";

interface Inputs {
  lockState: Pick<LockStateModel, "isLocked">;
  callState: Pick<CallStateModel,
    | "callState" | "callTelemetry" | "callActionBusy" | "callMuteBusy" | "callCameraBusy"
    | "callHangupBusy" | "callRecordingActive" | "callRecordingBusy" | "callCaptionState"
    | "callCaptionBusy" | "callCaptionsPanelOpen" | "setCallCaptionsPanelOpen"
    | "callCaptionLines" | "setCallCaptionLines" | "callCaptionPartials"
    | "setCallCaptionPartials" | "callCaptionPartnerName" | "callCaptionError"
    | "setVideoSystemPipActive" | "setVideoOverlayMode" | "videoOverlayMode"
    | "localVideoStream" | "localCameraStatus" | "localCameraError" | "hasRemoteVideoFrame"
    | "remoteVideoDims"
  >;
  devices: Pick<DevicesModel,
    | "callDevices" | "callDevicesLoading" | "cameraDevices" | "handleSelectCallDevices"
    | "handleSelectCameraDevice" | "refreshCallDevices" | "refreshCameraDevices"
    | "selectedCameraId"
  >;
  incoming: Pick<IncomingModel,
    | "hasActiveVideoCall" | "incomingCallModalOpen" | "handleMinimizeIncomingCall"
    | "handleHideIncomingCallBar" | "handleExpandIncomingCall" | "handleMuteIncomingRingtone"
  >;
  videoPipeline: Pick<VideoPipelineModel, "handleRemoteCanvasChange" | "handleReconnectCallAudio">;
  callActions: Pick<CallActionsModel,
    | "handleAnswerCall" | "handleDeclineCall" | "handleHangupCall" | "handleToggleCallMute"
    | "handleToggleCallRecording" | "handleStartCallCaptions" | "handleToggleCallCaptions"
    | "handleUpdateCallCaptionConfig" | "latestVideoCaptions" | "handleToggleCallCamera"
  >;
  callLifecycle: CallLifecycleModel;
  openThread: Pick<OpenThreadModel, "openThreadById">;
}

export function CallOverlays({
  lockState: { isLocked },
  callState: {
    callState, callTelemetry, callActionBusy, callMuteBusy, callCameraBusy, callHangupBusy,
    callRecordingActive, callRecordingBusy, callCaptionState, callCaptionBusy, callCaptionsPanelOpen,
    setCallCaptionsPanelOpen, callCaptionLines, setCallCaptionLines, callCaptionPartials,
    setCallCaptionPartials, callCaptionPartnerName, callCaptionError, setVideoSystemPipActive,
    setVideoOverlayMode, videoOverlayMode, localVideoStream, localCameraStatus, localCameraError,
    hasRemoteVideoFrame, remoteVideoDims,
  },
  devices: {
    callDevices, callDevicesLoading, cameraDevices, handleSelectCallDevices,
    handleSelectCameraDevice, refreshCallDevices, refreshCameraDevices, selectedCameraId,
  },
  incoming: {
    hasActiveVideoCall, incomingCallModalOpen, handleMinimizeIncomingCall, handleHideIncomingCallBar,
    handleExpandIncomingCall, handleMuteIncomingRingtone,
  },
  videoPipeline: { handleRemoteCanvasChange, handleReconnectCallAudio },
  callActions: {
    handleAnswerCall, handleDeclineCall, handleHangupCall, handleToggleCallMute,
    handleToggleCallRecording, handleStartCallCaptions, handleToggleCallCaptions,
    handleUpdateCallCaptionConfig, latestVideoCaptions, handleToggleCallCamera,
  },
  callLifecycle: { incomingRingtoneActive },
  openThread: { openThreadById },
}: Inputs) {
  return (
    <>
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
    </>
  );
}
