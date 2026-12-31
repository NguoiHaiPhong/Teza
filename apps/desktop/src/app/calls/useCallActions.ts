import { useCallback, useMemo } from "react";
import { bridge } from "../../bridge";
import { formatCallDuration, shouldPreviewLocalVideo } from "../../utils/callState";
import type { CallCaptionUpdateDto } from "../../types";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { CallStateModel } from "./useCallState";
import type { DevicesModel } from "./useDevices";
import type { AlertsModel } from "../notifications/useAlerts";
import type { VideoPipelineModel } from "./useVideoPipeline";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLockedRef">;
  callState: Pick<CallStateModel,
    | "setCallState" | "callTelemetry" | "setCallTelemetry" | "callActionBusy"
    | "setCallActionBusy" | "callMuteBusy" | "setCallMuteBusy" | "callCameraBusy"
    | "setCallCameraBusy" | "callHangupBusy" | "setCallHangupBusy" | "callRecordingActive"
    | "setCallRecordingActive" | "callRecordingBusy" | "setCallRecordingBusy"
    | "callCaptionState" | "setCallCaptionState" | "callCaptionBusy" | "setCallCaptionBusy"
    | "setCallCaptionsPanelOpen" | "callCaptionLines" | "setCallCaptionLines"
    | "callCaptionPartials" | "setCallCaptionPartials" | "setCallCaptionPartnerName"
    | "setCallCaptionError" | "callCaptionCallIdRef" | "endedCallIdsRef" | "setCallNotice"
    | "setVideoOverlayMode" | "setLocalCameraStatus" | "setLocalCameraError"
    | "setHasRemoteVideoFrame" | "setRemoteVideoDims" | "activeCallRef"
    | "remoteVideoRendererRef" | "encoderRunningCallIdRef"
  >;
  devices: Pick<DevicesModel, "selectedCameraIdRef">;
  alerts: Pick<AlertsModel, "showCallNotice">;
  videoPipeline: Pick<VideoPipelineModel,
    | "stopLocalCameraEncoder" | "exitDocumentPictureInPictureSafely" | "recordEndedCallId"
    | "applyCallStateFromInvoke" | "startLocalCameraForCall"
  >;
}

export function useCallActions({
  feedback: { showError },
  lockState: { effectiveLockedRef },
  callState: {
    setCallState, callTelemetry, setCallTelemetry, callActionBusy, setCallActionBusy, callMuteBusy,
    setCallMuteBusy, callCameraBusy, setCallCameraBusy, callHangupBusy, setCallHangupBusy,
    callRecordingActive, setCallRecordingActive, callRecordingBusy, setCallRecordingBusy,
    callCaptionState, setCallCaptionState, callCaptionBusy, setCallCaptionBusy,
    setCallCaptionsPanelOpen, callCaptionLines, setCallCaptionLines, callCaptionPartials,
    setCallCaptionPartials, setCallCaptionPartnerName, setCallCaptionError, callCaptionCallIdRef,
    endedCallIdsRef, setCallNotice, setVideoOverlayMode, setLocalCameraStatus, setLocalCameraError,
    setHasRemoteVideoFrame, setRemoteVideoDims, activeCallRef, remoteVideoRendererRef,
    encoderRunningCallIdRef,
  },
  devices: { selectedCameraIdRef },
  alerts: { showCallNotice },
  videoPipeline: {
    stopLocalCameraEncoder, exitDocumentPictureInPictureSafely, recordEndedCallId,
    applyCallStateFromInvoke, startLocalCameraForCall,
  },
}: Inputs) {
  const handleStartVoiceCall = useCallback(
    async (partnerId: string, partnerName?: string) => {
      if (callActionBusy) return;
      setCallActionBusy(true);
      setCallNotice(null);
      try {
        const next = await bridge.callStartVoice(partnerId, partnerName);
        applyCallStateFromInvoke(next);
      } catch (err) {
        showError(err);
      } finally {
        setCallActionBusy(false);
      }
    },
    [applyCallStateFromInvoke, callActionBusy, showError],
  );

  const handleStartVideoCall = useCallback(
    async (partnerId: string, partnerName?: string) => {
      if (callActionBusy) return;
      setCallActionBusy(true);
      setCallNotice(null);
      setVideoOverlayMode("expanded");
      try {
        const next = await bridge.callStartVideo(partnerId, partnerName);
        applyCallStateFromInvoke(next);
      } catch (err) {
        showError(err);
      } finally {
        setCallActionBusy(false);
      }
    },
    [applyCallStateFromInvoke, callActionBusy, showError],
  );

  const handleAnswerCall = useCallback(
    async (callId: number) => {
      if (callActionBusy) return;
      setCallActionBusy(true);
      setVideoOverlayMode("expanded");
      try {
        const next = await bridge.callAnswer(callId);
        applyCallStateFromInvoke(next);
      } catch (err) {
        showError(err);
      } finally {
        setCallActionBusy(false);
      }
    },
    [applyCallStateFromInvoke, callActionBusy, showError],
  );

  const handleDeclineCall = useCallback(
    async (callId: number) => {
      if (callActionBusy) return;
      setCallActionBusy(true);
      recordEndedCallId(callId);
      exitDocumentPictureInPictureSafely();
      try {
        const next = await bridge.callDecline(callId);
        setCallState(next);
        if (next.phase === "idle") {
          setCallTelemetry(null);
          stopLocalCameraEncoder(true);
          remoteVideoRendererRef.current?.reset();
        }
      } catch (err) {
        showError(err);
      } finally {
        setCallActionBusy(false);
      }
    },
    [
      callActionBusy,
      exitDocumentPictureInPictureSafely,
      recordEndedCallId,
      showError,
      stopLocalCameraEncoder,
    ],
  );

  const handleHangupCall = useCallback(async () => {
    if (callHangupBusy) return;
    setCallHangupBusy(true);
    const activeId = activeCallRef.current?.call_id ?? null;
    recordEndedCallId(activeId);
    exitDocumentPictureInPictureSafely();
    stopLocalCameraEncoder(true);
    remoteVideoRendererRef.current?.reset();
    setCallTelemetry(null);
    setHasRemoteVideoFrame(false);
    setRemoteVideoDims(null);
    setCallState((prev) => ({
      ...prev,
      phase: "idle",
      active: null,
    }));
    try {
      const next = await bridge.callHangup();
      if (next.phase === "idle" || !next.active || next.active.call_id !== activeId) {
        setCallState(next);
      }
    } catch (err) {
      showError(err);
    } finally {
      setCallHangupBusy(false);
    }
  }, [
    callHangupBusy,
    exitDocumentPictureInPictureSafely,
    recordEndedCallId,
    showError,
    stopLocalCameraEncoder,
  ]);

  const handleToggleCallMute = useCallback(
    async (nextMuted: boolean) => {
      if (callMuteBusy) return;
      setCallMuteBusy(true);
      try {
        const next = await bridge.callSetMute(nextMuted);
        applyCallStateFromInvoke(next);
      } catch (err) {
        showError(err);
      } finally {
        setCallMuteBusy(false);
      }
    },
    [applyCallStateFromInvoke, callMuteBusy, showError],
  );

  const handleToggleCallRecording = useCallback(async () => {
    if (callRecordingBusy) return;
    const isRec = Boolean(callTelemetry?.recording_active ?? callRecordingActive);
    setCallRecordingBusy(true);
    try {
      if (isRec) {
        const saved = await bridge.callRecordingStop();
        setCallRecordingActive(false);
        if (saved) {
          showCallNotice(
            `Đã lưu ghi âm cuộc gọi với ${saved.partner_name || "đối phương"} (${formatCallDuration(Math.floor(saved.duration_ms / 1000))})`,
            "info",
          );
        }
      } else {
        const st = await bridge.callRecordingStart();
        setCallRecordingActive(st.active);
        showCallNotice("Đang ghi âm cuộc gọi (2 kênh WAV)", "info");
      }
    } catch (err) {
      showError(err);
    } finally {
      setCallRecordingBusy(false);
    }
  }, [callRecordingActive, callRecordingBusy, callTelemetry?.recording_active, showCallNotice, showError]);

  const handleStartCallCaptions = useCallback(
    async (patch?: CallCaptionUpdateDto) => {
      if (callCaptionBusy) return;
      setCallCaptionBusy(true);
      setCallCaptionError(null);
      setCallCaptionsPanelOpen(true);
      const cur = activeCallRef.current;
      if (cur) {
        setCallCaptionPartnerName(cur.partner_name || cur.partner_id || "Đối phương");
        if (callCaptionCallIdRef.current !== cur.call_id) {
          callCaptionCallIdRef.current = cur.call_id;
          setCallCaptionLines([]);
          setCallCaptionPartials({});
        }
      }
      try {
        const st = await bridge.callCaptionStart(patch);
        setCallCaptionState(st);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCallCaptionError(msg);
      } finally {
        setCallCaptionBusy(false);
      }
    },
    [callCaptionBusy],
  );

  const handleToggleCallCaptions = useCallback(async () => {
    if (callCaptionBusy) return;
    if (callCaptionState.active) {
      setCallCaptionBusy(true);
      try {
        const st = await bridge.callCaptionStop();
        setCallCaptionState(st);
        setCallCaptionPartials({});
        if (callCaptionLines.length === 0) {
          setCallCaptionsPanelOpen(false);
        }
      } catch (err) {
        showError(err);
      } finally {
        setCallCaptionBusy(false);
      }
      return;
    }
    await handleStartCallCaptions();
  }, [
    callCaptionBusy,
    callCaptionLines.length,
    callCaptionState.active,
    handleStartCallCaptions,
    showError,
  ]);

  const handleUpdateCallCaptionConfig = useCallback(
    async (patch: CallCaptionUpdateDto) => {
      setCallCaptionBusy(true);
      setCallCaptionError(null);
      try {
        const st = await bridge.callCaptionUpdate(patch);
        setCallCaptionState(st);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCallCaptionError(msg);
      } finally {
        setCallCaptionBusy(false);
      }
    },
    [],
  );

  const latestVideoCaptions = useMemo(() => {
    const partials = Object.values(callCaptionPartials).filter((p) => p.text.trim().length > 0);
    return [...callCaptionLines.slice(-2), ...partials].slice(-2);
  }, [callCaptionLines, callCaptionPartials]);

  const handleToggleCallCamera = useCallback(
    async (nextEnabled: boolean) => {
      if (callCameraBusy) return;
      setCallCameraBusy(true);
      try {
        const next = await bridge.callSetCamera(nextEnabled);
        if (!nextEnabled && (!next.active || !next.active.cam_enabled)) {
          stopLocalCameraEncoder(true);
          setLocalCameraStatus("off");
          setLocalCameraError(null);
        }
        applyCallStateFromInvoke(next);
        if (
          nextEnabled &&
          next.active &&
          !endedCallIdsRef.current.has(next.active.call_id) &&
          shouldPreviewLocalVideo(next.active, effectiveLockedRef.current) &&
          encoderRunningCallIdRef.current !== next.active.call_id
        ) {
          void startLocalCameraForCall(next.active.call_id, selectedCameraIdRef.current);
        }
      } catch (err) {
        showError(err);
      } finally {
        setCallCameraBusy(false);
      }
    },
    [
      applyCallStateFromInvoke,
      callCameraBusy,
      showError,
      startLocalCameraForCall,
      stopLocalCameraEncoder,
    ],
  );

  return {
    handleStartVoiceCall, handleStartVideoCall, handleAnswerCall, handleDeclineCall,
    handleHangupCall, handleToggleCallMute, handleToggleCallRecording, handleStartCallCaptions,
    handleToggleCallCaptions, handleUpdateCallCaptionConfig, latestVideoCaptions,
    handleToggleCallCamera,
  };
}

export type CallActionsModel = ReturnType<typeof useCallActions>;
