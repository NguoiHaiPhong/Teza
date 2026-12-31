import { useEffect } from "react";
import { isTauri } from "../../bridge";
import { setNetworkHealthState } from "../../utils/networkHealth";
import { playCallCueTone } from "../../utils/callRingtone";
import { classifyCallEndReason, formatCallDuration } from "../../utils/callState";
import { onDesktopEvent } from "../../infrastructure/ipc/desktopEvents";
import { ownSubscriptions } from "../../infrastructure/ipc/subscriptions";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { ToastsModel } from "../notifications/useToasts";
import type { CallStateModel } from "../calls/useCallState";
import type { RelayPreferencesModel } from "../session/useRelayPreferences";
import type { AlertsModel } from "../notifications/useAlerts";
import type { VideoPipelineModel } from "../calls/useVideoPipeline";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  toasts: Pick<ToastsModel, "notifyPrefsRef">;
  callState: Pick<CallStateModel,
    | "setCallState" | "setCallTelemetry" | "setCallRecordingActive" | "setCallCaptionState"
    | "setCallCaptionLines" | "setCallCaptionPartials" | "setCallCaptionPartnerName"
    | "setCallCaptionError" | "callCaptionCallIdRef" | "endedCallIdsRef"
    | "setHasRemoteVideoFrame" | "setRemoteVideoDims" | "activeCallRef"
    | "remoteVideoRendererRef" | "localCameraEncoderRef"
  >;
  relayPreferences: RelayPreferencesModel;
  alerts: Pick<AlertsModel, "showCallNotice">;
  videoPipeline: Pick<VideoPipelineModel,
    | "ensureRemoteVideoRenderer" | "stopLocalCameraEncoder"
    | "exitDocumentPictureInPictureSafely" | "recordEndedCallId"
  >;
}

export function useConnectivityEvents({
  environment: { tRef },
  toasts: { notifyPrefsRef },
  callState: {
    setCallState, setCallTelemetry, setCallRecordingActive, setCallCaptionState, setCallCaptionLines,
    setCallCaptionPartials, setCallCaptionPartnerName, setCallCaptionError, callCaptionCallIdRef,
    endedCallIdsRef, setHasRemoteVideoFrame, setRemoteVideoDims, activeCallRef,
    remoteVideoRendererRef, localCameraEncoderRef,
  },
  relayPreferences: { applyRelaySummary },
  alerts: { showCallNotice },
  videoPipeline: {
    ensureRemoteVideoRenderer, stopLocalCameraEncoder, exitDocumentPictureInPictureSafely,
    recordEndedCallId,
  },
}: Inputs) {
  useEffect(() => {
    if (!isTauri()) return;
    return ownSubscriptions([
      onDesktopEvent("core://relay-updated", (ev) => {
        applyRelaySummary(ev.payload);
      }),
      onDesktopEvent("core://network-health", (ev) => {
        setNetworkHealthState(ev.payload);
      }),
      onDesktopEvent("core://call-availability", (ev) => {
        if (ev.payload.active && endedCallIdsRef.current.has(ev.payload.active.call_id)) {
          return;
        }
        if (ev.payload.phase === "idle") {
          exitDocumentPictureInPictureSafely();
        }
        setCallState(ev.payload);
        if (ev.payload.phase !== "connected") {
          setCallTelemetry(null);
        }
      }),
      onDesktopEvent("core://call-event", (ev) => {
        const { event, state } = ev.payload;
        if (event.type === "call_ended") {
          recordEndedCallId(event.call_id);
          exitDocumentPictureInPictureSafely();
        } else if (state.phase === "idle") {
          exitDocumentPictureInPictureSafely();
        } else if (state.active && endedCallIdsRef.current.has(state.active.call_id)) {
          return;
        }
        setCallState(state);
        if (state.phase !== "connected") {
          setCallTelemetry(null);
        }
        if (event.type === "connected") {
          playCallCueTone("connect", notifyPrefsRef.current.sound);
          localCameraEncoderRef.current?.requestKeyframe();
        } else if (event.type === "media_warning") {
          showCallNotice(event.message, "warn");
        } else if (event.type === "signaling_warning") {
          showCallNotice(event.message, "error");
        } else if (event.type === "call_ended") {
          setCallTelemetry(null);
          setHasRemoteVideoFrame(false);
          setRemoteVideoDims(null);
          stopLocalCameraEncoder(true);
          remoteVideoRendererRef.current?.reset();
          playCallCueTone("end", notifyPrefsRef.current.sound);
          const classified = classifyCallEndReason(event.reason);
          if (!classified.isSilent) {
            if (classified.kind === "answered_on_other_device") {
              showCallNotice(tRef.current("callAnsweredElsewhereNotice"), "info");
            } else if (classified.kind === "ended_on_other_device") {
              showCallNotice(tRef.current("callEndedElsewhereNotice"), "info");
            } else if (classified.kind === "remote_cancelled") {
              showCallNotice(tRef.current("callRemoteCancelledNotice"), "info");
            } else if (classified.kind === "ring_timeout") {
              showCallNotice(tRef.current("callRingTimeoutNotice"), "warn");
            } else if (classified.kind === "remote_rejected") {
              showCallNotice(
                classified.detailMessage || tRef.current("callEndedNotice"),
                "warn",
              );
            } else if (classified.kind === "error") {
              showCallNotice(
                classified.detailMessage || tRef.current("callEndedNotice"),
                "error",
              );
            } else if (event.duration_secs > 0) {
              showCallNotice(
                tRef.current("callEndedDurationNotice", {
                  duration: formatCallDuration(event.duration_secs),
                }),
                "info",
              );
            } else if (classified.kind === "remote_ended") {
              showCallNotice(tRef.current("callEndedNotice"), "info");
            }
          }
        }
      }),
      onDesktopEvent("core://call-telemetry", (ev) => {
        const cur = activeCallRef.current;
        if (!cur || cur.phase !== "connected" || ev.payload.call_id !== cur.call_id) {
          return;
        }
        setCallTelemetry(ev.payload);
        setCallRecordingActive(Boolean(ev.payload.recording_active));
      }),
      onDesktopEvent("core://call-recording-state", (ev) => {
        setCallRecordingActive(Boolean(ev.payload.active));
      }),
      onDesktopEvent("core://call-recording-saved", (ev) => {
        setCallRecordingActive(false);
        const rec = ev.payload;
        if (rec && rec.duration_ms > 0) {
          showCallNotice(
            `Đã lưu ghi âm cuộc gọi với ${rec.partner_name || "đối phương"} (${formatCallDuration(Math.floor(rec.duration_ms / 1000))}) — xem trong Cài đặt → Cuộc gọi`,
            "info",
          );
        }
      }),
      onDesktopEvent("core://call-caption-state", (ev) => {
        setCallCaptionState(ev.payload);
        if (ev.payload.error) {
          setCallCaptionError(ev.payload.error);
        }
        if (!ev.payload.active) {
          setCallCaptionPartials({});
        }
      }),
      onDesktopEvent("core://call-caption-line", (ev) => {
        const line = ev.payload;
        if (callCaptionCallIdRef.current !== line.call_id) {
          callCaptionCallIdRef.current = line.call_id;
          setCallCaptionLines([]);
          setCallCaptionPartials({});
        }
        if (line.speaker_role === "peer" && line.speaker_name) {
          setCallCaptionPartnerName(line.speaker_name);
        }
        if (line.is_final) {
          if (!line.text.trim()) return;
          setCallCaptionLines((prev) => {
            if (prev.some((x) => x.id === line.id)) return prev;
            const next = [...prev, line];
            return next.length > 500 ? next.slice(next.length - 500) : next;
          });
        } else {
          setCallCaptionPartials((prev) => {
            const next = { ...prev };
            if (line.text.trim()) {
              next[line.speaker_role] = line;
            } else {
              delete next[line.speaker_role];
            }
            return next;
          });
        }
      }),
      onDesktopEvent("core://call-caption-translated", (ev) => {
        const { id, translated_text } = ev.payload;
        if (!translated_text.trim()) return;
        setCallCaptionLines((prev) =>
          prev.map((item) =>
            item.id === id ? { ...item, translated_text } : item,
          ),
        );
      }),
      onDesktopEvent("core://call-video-frame", (ev) => {
        const payload = ev.payload;
        const cur = activeCallRef.current;
        if (
          !cur ||
          cur.call_type !== "DirectVideo" ||
          cur.call_id !== payload.call_id ||
          !cur.peer_cam_enabled
        ) {
          return;
        }
        ensureRemoteVideoRenderer().pushFrame({
          timestamp: payload.timestamp,
          is_keyframe: payload.is_keyframe,
          just_synced: payload.just_synced,
          data_b64: payload.data_b64,
        });
      }),
      onDesktopEvent("core://call-video-keyframe-request", (ev) => {
        const cur = activeCallRef.current;
        if (!cur || cur.call_type !== "DirectVideo" || cur.call_id !== ev.payload.call_id) {
          return;
        }
        localCameraEncoderRef.current?.requestKeyframe();
      }),
    ]);
  }, [
    applyRelaySummary, showCallNotice, ensureRemoteVideoRenderer, stopLocalCameraEncoder,
  ]);
}
