import { useCallback } from "react";
import { bridge } from "../../bridge";
import { isCameraFailureStatus, shouldCaptureLocalVideo } from "../../utils/callState";
import {
  LocalCameraEncoder, RemoteH264Renderer, listBrowserCameras,
} from "../../utils/videoCallMedia";
import { type TranslationKey } from "../../i18n";
import type { CallStateDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { CallStateModel } from "./useCallState";
import type { DevicesModel } from "./useDevices";
import type { AlertsModel } from "../notifications/useAlerts";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLockedRef">;
  callState: Pick<CallStateModel,
    | "setCallState" | "setVideoSystemPipActive" | "endedCallIdsRef" | "setVideoOverlayMode"
    | "setLocalVideoStream" | "setLocalCameraStatus" | "setLocalCameraError"
    | "setHasRemoteVideoFrame" | "setRemoteVideoDims" | "activeCallRef"
    | "remoteVideoRendererRef" | "remoteCanvasRef" | "localCameraEncoderRef"
    | "cameraStartSeqRef" | "encoderRunningCallIdRef" | "encoderRunningDeviceIdRef"
    | "lastPliRequestAtRef" | "inFlightVideoPushesRef"
  >;
  devices: Pick<DevicesModel,
    | "setCallDevices" | "setCallDevicesLoading" | "setCameraDevices" | "setSelectedCameraId"
  >;
  alerts: Pick<AlertsModel, "showCallNotice">;
}

export function useVideoPipeline({
  environment: { tRef },
  feedback: { showError },
  lockState: { effectiveLockedRef },
  callState: {
    setCallState, setVideoSystemPipActive, endedCallIdsRef, setVideoOverlayMode, setLocalVideoStream,
    setLocalCameraStatus, setLocalCameraError, setHasRemoteVideoFrame, setRemoteVideoDims,
    activeCallRef, remoteVideoRendererRef, remoteCanvasRef, localCameraEncoderRef, cameraStartSeqRef,
    encoderRunningCallIdRef, encoderRunningDeviceIdRef, lastPliRequestAtRef, inFlightVideoPushesRef,
  },
  devices: { setCallDevices, setCallDevicesLoading, setCameraDevices, setSelectedCameraId },
  alerts: { showCallNotice },
}: Inputs) {
  const ensureRemoteVideoRenderer = useCallback(() => {
    if (!remoteVideoRendererRef.current) {
      remoteVideoRendererRef.current = new RemoteH264Renderer({
        onFirstFrame: () => {
          setHasRemoteVideoFrame(true);
        },
        onDimensions: (width, height) => {
          setRemoteVideoDims((prev) =>
            prev && prev.width === width && prev.height === height ? prev : { width, height },
          );
        },
        onKeyframeNeeded: () => {
          const cur = activeCallRef.current;
          if (
            !cur ||
            cur.call_type !== "DirectVideo" ||
            cur.phase !== "connected" ||
            !cur.peer_cam_enabled
          ) {
            return;
          }
          const now = Date.now();
          if (now - lastPliRequestAtRef.current < 800) {
            return;
          }
          lastPliRequestAtRef.current = now;
          void bridge.callRequestVideoKeyframe(cur.call_id).catch(() => undefined);
        },
        onError: (err) => {
          console.debug("[video-ui] remote renderer:", err);
        },
      });
      if (remoteCanvasRef.current) {
        remoteVideoRendererRef.current.attachCanvas(remoteCanvasRef.current);
      }
    }
    return remoteVideoRendererRef.current;
  }, []);

  const handleRemoteCanvasChange = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      remoteCanvasRef.current = canvas;
      if (canvas) {
        ensureRemoteVideoRenderer().attachCanvas(canvas);
      } else {
        remoteVideoRendererRef.current?.attachCanvas(null);
      }
    },
    [ensureRemoteVideoRenderer],
  );

  const stopLocalCameraEncoder = useCallback((destroy = false) => {
    cameraStartSeqRef.current += 1;
    encoderRunningCallIdRef.current = null;
    encoderRunningDeviceIdRef.current = null;
    const enc = localCameraEncoderRef.current;
    if (enc) {
      if (destroy) {
        enc.destroy();
        localCameraEncoderRef.current = null;
      } else {
        enc.stop();
      }
    }
    setLocalVideoStream(null);
  }, []);

  const exitDocumentPictureInPictureSafely = useCallback(() => {
    setVideoSystemPipActive(false);
    if (typeof document !== "undefined" && document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => undefined);
    }
  }, []);

  const recordEndedCallId = useCallback((callId: number | null | undefined) => {
    if (!callId || callId <= 0) return;
    const set = endedCallIdsRef.current;
    set.add(callId);
    if (set.size > 64) {
      const first = set.values().next().value;
      if (typeof first === "number") {
        set.delete(first);
      }
    }
  }, []);

  const applyCallStateFromInvoke = useCallback((next: CallStateDto) => {
    if (next.active && endedCallIdsRef.current.has(next.active.call_id)) {
      return;
    }
    setCallState(next);
  }, []);

  const handleExpandVideoFromCard = useCallback(() => {
    setVideoOverlayMode((prev) => (prev === "floating" ? "expanded" : "floating"));
    const renderer = remoteVideoRendererRef.current;
    if (renderer) {
      const repainted = renderer.repaintCachedFrame();
      if (!repainted && !renderer.hasRenderedFrame()) {
        renderer.requestKeyframe();
      }
    }
  }, []);

  const handleReconnectCallAudio = useCallback(async () => {
    setCallDevicesLoading(true);
    try {
      const next = await bridge.callReconnectAudio();
      setCallDevices(next);
    } catch (err) {
      showError(err);
    } finally {
      setCallDevicesLoading(false);
    }
  }, [showError]);

  const startLocalCameraForCall = useCallback(
    async (callId: number, deviceId: string | null) => {
      const seq = ++cameraStartSeqRef.current;
      if (localCameraEncoderRef.current) {
        localCameraEncoderRef.current.destroy();
        localCameraEncoderRef.current = null;
      }
      encoderRunningCallIdRef.current = callId;
      encoderRunningDeviceIdRef.current = deviceId;
      setLocalCameraError(null);
      setLocalCameraStatus("starting");

      const encoder = new LocalCameraEncoder({
        onEncodedAu: (dataB64, isKeyFrame) => {
          const cur = activeCallRef.current;
          if (
            !cur ||
            cur.call_id !== callId ||
            !shouldCaptureLocalVideo(cur, effectiveLockedRef.current)
          ) {
            return;
          }
          if (
            (!isKeyFrame && inFlightVideoPushesRef.current >= 2) ||
            inFlightVideoPushesRef.current >= 4
          ) {
            localCameraEncoderRef.current?.requestKeyframe();
            return;
          }
          inFlightVideoPushesRef.current += 1;
          void bridge
            .callPushVideoFrame(callId, dataB64)
            .catch(() => undefined)
            .finally(() => {
              inFlightVideoPushesRef.current = Math.max(0, inFlightVideoPushesRef.current - 1);
            });
        },
        onStatusChange: (status, detail) => {
          if (cameraStartSeqRef.current !== seq) return;
          setLocalCameraStatus(status);
          setLocalCameraError(detail ?? null);
          if (startResolved && (status === "error" || status === "unavailable")) {
            encoder.destroy();
            if (localCameraEncoderRef.current === encoder) {
              localCameraEncoderRef.current = null;
            }
            setLocalVideoStream(null);
            showCallNotice(
              tRef.current(
                status === "error"
                  ? "callVideoCameraErrorNotice"
                  : "callVideoCameraUnavailableNotice",
              ),
              "warn",
            );
            const cur = activeCallRef.current;
            if (
              cur &&
              cur.call_type === "DirectVideo" &&
              cur.call_id === callId &&
              cur.cam_enabled
            ) {
              void bridge
                .callSetCamera(false)
                .then(applyCallStateFromInvoke)
                .catch(() => undefined)
                .finally(() => {
                  if (
                    cameraStartSeqRef.current === seq &&
                    encoderRunningCallIdRef.current === callId
                  ) {
                    encoderRunningCallIdRef.current = null;
                    encoderRunningDeviceIdRef.current = null;
                  }
                });
            } else if (cameraStartSeqRef.current === seq) {
              encoderRunningCallIdRef.current = null;
              encoderRunningDeviceIdRef.current = null;
            }
          }
        },
        onStreamChange: (stream) => {
          if (cameraStartSeqRef.current !== seq) {
            if (stream) {
              stream.getTracks().forEach((tr) => tr.stop());
            }
            return;
          }
          setLocalVideoStream(stream);
        },
      });
      localCameraEncoderRef.current = encoder;

      let startResolved = false;
      let status = await encoder.start(deviceId);
      if (cameraStartSeqRef.current !== seq) {
        encoder.destroy();
        if (localCameraEncoderRef.current === encoder) {
          localCameraEncoderRef.current = null;
        }
        return status;
      }

      if (deviceId && (status === "error" || status === "unavailable")) {
        localStorage.removeItem("teza.callCameraId");
        setSelectedCameraId(null);
        encoderRunningDeviceIdRef.current = null;
        status = await encoder.start(null);
        if (cameraStartSeqRef.current !== seq) {
          encoder.destroy();
          if (localCameraEncoderRef.current === encoder) {
            localCameraEncoderRef.current = null;
          }
          return status;
        }
      }
      startResolved = true;

      void listBrowserCameras()
        .then(setCameraDevices)
        .catch(() => undefined);

      if (isCameraFailureStatus(status)) {
        encoder.destroy();
        if (localCameraEncoderRef.current === encoder) {
          localCameraEncoderRef.current = null;
        }
        setLocalVideoStream(null);
        setLocalCameraStatus(status);

        const noticeKey: TranslationKey =
          status === "denied"
            ? "callVideoCameraDeniedNotice"
            : status === "unsupported"
              ? "callVideoCameraUnsupportedNotice"
              : status === "error"
                ? "callVideoCameraErrorNotice"
                : "callVideoCameraUnavailableNotice";
        showCallNotice(tRef.current(noticeKey), "warn");

        const cur = activeCallRef.current;
        if (
          cur &&
          cur.call_type === "DirectVideo" &&
          cur.call_id === callId &&
          cur.cam_enabled
        ) {
          void bridge
            .callSetCamera(false)
            .then(applyCallStateFromInvoke)
            .catch(() => undefined)
            .finally(() => {
              if (
                cameraStartSeqRef.current === seq &&
                encoderRunningCallIdRef.current === callId
              ) {
                encoderRunningCallIdRef.current = null;
                encoderRunningDeviceIdRef.current = null;
              }
            });
        } else if (cameraStartSeqRef.current === seq) {
          encoderRunningCallIdRef.current = null;
          encoderRunningDeviceIdRef.current = null;
        }
      }
      return status;
    },
    [applyCallStateFromInvoke, showCallNotice],
  );

  return {
    ensureRemoteVideoRenderer, handleRemoteCanvasChange, stopLocalCameraEncoder,
    exitDocumentPictureInPictureSafely, recordEndedCallId, applyCallStateFromInvoke,
    handleExpandVideoFromCard, handleReconnectCallAudio, startLocalCameraForCall,
  };
}

export type VideoPipelineModel = ReturnType<typeof useVideoPipeline>;
