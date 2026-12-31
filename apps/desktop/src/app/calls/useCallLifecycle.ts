import { useEffect } from "react";
import { startIncomingRingtone, startOutgoingRingback } from "../../utils/callRingtone";
import {
  isCameraFailureStatus, shouldPlayIncomingRingtone, shouldPlayOutgoingRingback,
  shouldPreviewLocalVideo,
} from "../../utils/callState";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { ToastsModel } from "../notifications/useToasts";
import type { CallStateModel } from "./useCallState";
import type { DevicesModel } from "./useDevices";
import type { IncomingModel } from "./useIncoming";
import type { VideoPipelineModel } from "./useVideoPipeline";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authed">;
  lockState: Pick<LockStateModel, "isLocked" | "effectiveLocked">;
  toasts: Pick<ToastsModel, "notifyPrefs">;
  callState: Pick<CallStateModel,
    | "callState" | "callHangupBusy" | "videoSystemPipActive" | "incomingCallDismiss"
    | "setIncomingCallDismiss" | "mutedIncomingRingCallId" | "setMutedIncomingRingCallId"
    | "setVideoOverlayMode" | "videoOverlayMode" | "setLocalCameraStatus"
    | "setLocalCameraError" | "setHasRemoteVideoFrame" | "setRemoteVideoDims"
    | "remoteVideoRendererRef" | "localCameraEncoderRef" | "encoderRunningCallIdRef"
    | "encoderRunningDeviceIdRef" | "lastVideoCallIdRef" | "lastPliRequestAtRef"
  >;
  devices: Pick<DevicesModel, "refreshCameraDevices" | "selectedCameraId">;
  incoming: Pick<IncomingModel, "hasActiveVideoCall">;
  videoPipeline: Pick<VideoPipelineModel,
    | "stopLocalCameraEncoder" | "exitDocumentPictureInPictureSafely"
    | "startLocalCameraForCall"
  >;
}

export function useCallLifecycle({
  environment: { isPopoutMode },
  account: { authed },
  lockState: { isLocked, effectiveLocked },
  toasts: { notifyPrefs },
  callState: {
    callState, callHangupBusy, videoSystemPipActive, incomingCallDismiss, setIncomingCallDismiss,
    mutedIncomingRingCallId, setMutedIncomingRingCallId, setVideoOverlayMode, videoOverlayMode,
    setLocalCameraStatus, setLocalCameraError, setHasRemoteVideoFrame, setRemoteVideoDims,
    remoteVideoRendererRef, localCameraEncoderRef, encoderRunningCallIdRef,
    encoderRunningDeviceIdRef, lastVideoCallIdRef, lastPliRequestAtRef,
  },
  devices: { refreshCameraDevices, selectedCameraId },
  incoming: { hasActiveVideoCall },
  videoPipeline: {
    stopLocalCameraEncoder, exitDocumentPictureInPictureSafely, startLocalCameraForCall,
  },
}: Inputs) {
  useEffect(() => {
    if (callState.phase !== "incoming_ringing") {
      setIncomingCallDismiss(null);
      setMutedIncomingRingCallId(null);
    }
  }, [callState.phase]);

  const outgoingRingbackActive =
    !isPopoutMode &&
    authed &&
    !isLocked &&
    !callHangupBusy &&
    shouldPlayOutgoingRingback(callState.active);

  useEffect(() => {
    if (!outgoingRingbackActive) return;
    return startOutgoingRingback(notifyPrefs.sound);
  }, [outgoingRingbackActive, notifyPrefs.sound]);

  const incomingRingtoneActive =
    !isPopoutMode &&
    authed &&
    !isLocked &&
    shouldPlayIncomingRingtone(callState.active, incomingCallDismiss, mutedIncomingRingCallId);

  useEffect(() => {
    if (!incomingRingtoneActive) return;
    return startIncomingRingtone(notifyPrefs.sound);
  }, [incomingRingtoneActive, notifyPrefs.sound]);

  const activeVideoCallId =
    callState.active?.call_type === "DirectVideo" && callState.phase !== "idle"
      ? callState.active.call_id
      : null;

  useEffect(() => {
    if (activeVideoCallId === lastVideoCallIdRef.current) return;
    lastVideoCallIdRef.current = activeVideoCallId;
    lastPliRequestAtRef.current = 0;
    remoteVideoRendererRef.current?.reset();
    setHasRemoteVideoFrame(false);
    setRemoteVideoDims(null);
    setVideoOverlayMode("expanded");
    if (activeVideoCallId === null) {
      exitDocumentPictureInPictureSafely();
      stopLocalCameraEncoder(true);
      setLocalCameraStatus("idle");
      setLocalCameraError(null);
    } else {
      refreshCameraDevices();
    }
  }, [
    activeVideoCallId,
    exitDocumentPictureInPictureSafely,
    refreshCameraDevices,
    stopLocalCameraEncoder,
  ]);

  useEffect(() => {
    const paused = Boolean(
      hasActiveVideoCall && videoOverlayMode === "minimized" && !videoSystemPipActive,
    );
    remoteVideoRendererRef.current?.setPaused(paused);
  }, [hasActiveVideoCall, videoOverlayMode, videoSystemPipActive]);

  useEffect(() => {
    const active = callState.active;
    if (active?.call_type === "DirectVideo" && !active.peer_cam_enabled) {
      setHasRemoteVideoFrame(false);
      remoteVideoRendererRef.current?.reset();
    }
  }, [callState.active?.call_id, callState.active?.call_type, callState.active?.peer_cam_enabled]);

  useEffect(() => {
    const active = callState.active;
    if (shouldPreviewLocalVideo(active, effectiveLocked) && active) {
      if (
        encoderRunningCallIdRef.current !== active.call_id ||
        encoderRunningDeviceIdRef.current !== selectedCameraId
      ) {
        void startLocalCameraForCall(active.call_id, selectedCameraId);
      }
      return;
    }

    if (localCameraEncoderRef.current || encoderRunningCallIdRef.current !== null) {
      stopLocalCameraEncoder(true);
      if (active?.call_type === "DirectVideo" && (!active.cam_enabled || effectiveLocked)) {
        setLocalCameraStatus((prev) => (isCameraFailureStatus(prev) ? prev : "off"));
      }
    }
  }, [
    callState.active?.call_id,
    callState.active?.call_type,
    callState.active?.phase,
    callState.active?.cam_enabled,
    effectiveLocked,
    selectedCameraId,
    startLocalCameraForCall,
    stopLocalCameraEncoder,
  ]);

  return {
    incomingRingtoneActive,
  };
}

export type CallLifecycleModel = ReturnType<typeof useCallLifecycle>;
