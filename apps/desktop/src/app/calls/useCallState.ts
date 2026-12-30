import { useRef, useState } from "react";
import { type IncomingCallDismissState } from "../../utils/callState";
import {
  LocalCameraEncoder, RemoteH264Renderer, type LocalCameraStatus,
} from "../../utils/videoCallMedia";
import type {
  CallCaptionLineDto, CallCaptionStateDto, CallSnapshotDto, CallStateDto, CallTelemetryDto,
} from "../../types";
import { DEFAULT_CALL_STATE } from "./initialState";

export function useCallState() {
  const [callState, setCallState] = useState<CallStateDto>(DEFAULT_CALL_STATE);
  const [callTelemetry, setCallTelemetry] = useState<CallTelemetryDto | null>(null);
  const [callActionBusy, setCallActionBusy] = useState(false);
  const [callMuteBusy, setCallMuteBusy] = useState(false);
  const [callCameraBusy, setCallCameraBusy] = useState(false);
  const [callHangupBusy, setCallHangupBusy] = useState(false);
  const [callRecordingActive, setCallRecordingActive] = useState(false);
  const [callRecordingBusy, setCallRecordingBusy] = useState(false);
  const [callCaptionState, setCallCaptionState] = useState<CallCaptionStateDto>({
    active: false,
    call_id: null,
    mode: "both",
    language: "vi",
    translate_enabled: false,
    translate_target: "vi",
    error: null,
  });
  const [callCaptionBusy, setCallCaptionBusy] = useState(false);
  const [callCaptionsPanelOpen, setCallCaptionsPanelOpen] = useState(false);
  const [callCaptionLines, setCallCaptionLines] = useState<CallCaptionLineDto[]>([]);
  const [callCaptionPartials, setCallCaptionPartials] = useState<
    Record<string, CallCaptionLineDto>
  >({});
  const [callCaptionPartnerName, setCallCaptionPartnerName] = useState("");
  const [callCaptionError, setCallCaptionError] = useState<string | null>(null);
  const callCaptionCallIdRef = useRef<number | null>(null);
  const [videoSystemPipActive, setVideoSystemPipActive] = useState(false);
  const endedCallIdsRef = useRef<Set<number>>(new Set());
  const [activeCallDevicesOpen, setActiveCallDevicesOpen] = useState(false);
  const [incomingCallDismiss, setIncomingCallDismiss] =
    useState<IncomingCallDismissState | null>(null);
  const [mutedIncomingRingCallId, setMutedIncomingRingCallId] = useState<number | null>(null);
  const [callNotice, setCallNotice] = useState<{
    text: string;
    tone: "info" | "warn" | "error";
  } | null>(null);
  const [videoOverlayMode, setVideoOverlayMode] = useState<"expanded" | "floating" | "minimized">(
    "expanded",
  );
  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [localCameraStatus, setLocalCameraStatus] = useState<LocalCameraStatus>("idle");
  const [localCameraError, setLocalCameraError] = useState<string | null>(null);
  const [hasRemoteVideoFrame, setHasRemoteVideoFrame] = useState(false);
  const [remoteVideoDims, setRemoteVideoDims] = useState<{
    width: number;
    height: number;
  } | null>(null);

  const callNoticeTimerRef = useRef<number | null>(null);

  const activeCallRef = useRef<CallSnapshotDto | null>(null);
  const remoteVideoRendererRef = useRef<RemoteH264Renderer | null>(null);
  const remoteCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const localCameraEncoderRef = useRef<LocalCameraEncoder | null>(null);
  const cameraStartSeqRef = useRef(0);
  const encoderRunningCallIdRef = useRef<number | null>(null);
  const encoderRunningDeviceIdRef = useRef<string | null>(null);
  const lastVideoCallIdRef = useRef<number | null>(null);
  const lastPliRequestAtRef = useRef<number>(0);
  const inFlightVideoPushesRef = useRef(0);

  const isInActiveCallRef = useRef(false);

  activeCallRef.current = callState.active;

  return {
    callState, setCallState, callTelemetry, setCallTelemetry, callActionBusy, setCallActionBusy,
    callMuteBusy, setCallMuteBusy, callCameraBusy, setCallCameraBusy, callHangupBusy,
    setCallHangupBusy, callRecordingActive, setCallRecordingActive, callRecordingBusy,
    setCallRecordingBusy, callCaptionState, setCallCaptionState, callCaptionBusy, setCallCaptionBusy,
    callCaptionsPanelOpen, setCallCaptionsPanelOpen, callCaptionLines, setCallCaptionLines,
    callCaptionPartials, setCallCaptionPartials, callCaptionPartnerName, setCallCaptionPartnerName,
    callCaptionError, setCallCaptionError, callCaptionCallIdRef, setVideoSystemPipActive,
    videoSystemPipActive, endedCallIdsRef, activeCallDevicesOpen, setActiveCallDevicesOpen,
    incomingCallDismiss, setIncomingCallDismiss, mutedIncomingRingCallId, setMutedIncomingRingCallId,
    callNotice, setCallNotice, setVideoOverlayMode, videoOverlayMode, localVideoStream,
    setLocalVideoStream, localCameraStatus, setLocalCameraStatus, localCameraError,
    setLocalCameraError, hasRemoteVideoFrame, setHasRemoteVideoFrame, remoteVideoDims,
    setRemoteVideoDims, callNoticeTimerRef, activeCallRef, remoteVideoRendererRef, remoteCanvasRef,
    localCameraEncoderRef, cameraStartSeqRef, encoderRunningCallIdRef, encoderRunningDeviceIdRef,
    lastVideoCallIdRef, lastPliRequestAtRef, inFlightVideoPushesRef, isInActiveCallRef,
  };
}

export type CallStateModel = ReturnType<typeof useCallState>;
