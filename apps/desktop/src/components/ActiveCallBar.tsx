import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Camera,
  Circle,
  Headphones,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneOff,
  RefreshCw,
  Square,
  Subtitles,
  Video,
  VideoOff,
  Volume2,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { CallDevicesDto, CallSnapshotDto, CallTelemetryDto } from "../types";
import {
  formatCallDuration,
  isCameraFailureStatus,
  normalizeLevelPercent,
  resolveEffectiveCallDevices,
} from "../utils/callState";
import { isImeComposingEvent } from "../utils/searchNormalize";
import type { CameraDeviceInfo, LocalCameraStatus } from "../utils/videoCallMedia";
import { ThreadAvatar } from "./ThreadAvatar";

export type ActiveCallBarVariant = "sidebar" | "sidebar-compact" | "inline";

interface Props {
  active: CallSnapshotDto;
  telemetry: CallTelemetryDto | null;
  devices: CallDevicesDto | null;
  devicesLoading: boolean;
  cameraDevices?: CameraDeviceInfo[];
  selectedCameraId?: string | null;
  busy: boolean;
  muteBusy?: boolean;
  cameraBusy?: boolean;
  hangupBusy?: boolean;
  recordingActive?: boolean;
  recordingBusy?: boolean;
  onToggleRecording?: () => void;
  captionsActive?: boolean;
  captionsBusy?: boolean;
  onToggleCaptions?: () => void;
  inline?: boolean;
  variant?: ActiveCallBarVariant;
  videoOverlayVisible?: boolean;
  localCameraStatus?: LocalCameraStatus;
  displayTitle?: string;
  avatarUrl?: string;
  isSelectedThread?: boolean;
  unreadCount?: number;
  threadMuted?: boolean;
  onContextMenu?: (e: React.MouseEvent) => void;
  onToggleMute: (nextMuted: boolean) => void;
  onToggleCamera?: (nextEnabled: boolean) => void;
  onExpandVideo?: () => void;
  onCollapseVideo?: () => void;
  onReconnectAudio?: () => void;
  onHangup: () => void;
  onSelectThread: (partnerId: string) => void;
  onRefreshDevices: () => void;
  onRefreshCameras?: () => void;
  onSelectDevices: (input: string | null, output: string | null) => void;
  onSelectCamera?: (deviceId: string | null) => void;
  onDevicesPopoverChange?: (open: boolean) => void;
}

export function ActiveCallBar({
  active,
  telemetry,
  devices,
  devicesLoading,
  cameraDevices = [],
  selectedCameraId = null,
  busy,
  muteBusy,
  cameraBusy,
  hangupBusy,
  recordingActive = false,
  recordingBusy = false,
  onToggleRecording,
  captionsActive = false,
  captionsBusy = false,
  onToggleCaptions,
  inline = false,
  variant,
  videoOverlayVisible = false,
  localCameraStatus = "idle",
  displayTitle,
  avatarUrl,
  isSelectedThread = false,
  unreadCount = 0,
  threadMuted = false,
  onContextMenu,
  onToggleMute,
  onToggleCamera,
  onExpandVideo,
  onCollapseVideo,
  onReconnectAudio,
  onHangup,
  onSelectThread,
  onRefreshDevices,
  onRefreshCameras,
  onSelectDevices,
  onSelectCamera,
  onDevicesPopoverChange,
}: Props) {
  const { t } = useI18n();
  const resolvedVariant: ActiveCallBarVariant = variant ?? (inline ? "inline" : "sidebar");
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [compactOpen, setCompactOpen] = useState(false);
  const [localElapsed, setLocalElapsed] = useState(0);
  const [popoverCoords, setPopoverCoords] = useState<{ top: number; left: number } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const onDevicesPopoverChangeRef = useRef(onDevicesPopoverChange);
  onDevicesPopoverChangeRef.current = onDevicesPopoverChange;

  const effectiveMuteBusy = muteBusy ?? busy;
  const effectiveCameraBusy = cameraBusy ?? busy;
  const effectiveHangupBusy = hangupBusy ?? busy;
  const matchedTelemetry =
    telemetry && telemetry.call_id === active.call_id ? telemetry : null;

  const isVideoCall = active.call_type === "DirectVideo";
  const isConnected = active.phase === "connected";
  const isCancellingStage = active.phase === "dialing" || active.phase === "ringing_outgoing";
  const effectiveMuted = matchedTelemetry?.mic_muted ?? active.mic_muted;
  const effectiveCamEnabled = active.cam_enabled;
  const effectiveRecording = Boolean(
    isConnected && (matchedTelemetry?.recording_active ?? recordingActive),
  );
  const effectiveRecordingSecs = Math.floor(
    (matchedTelemetry?.recording_elapsed_ms ?? 0) / 1000,
  );
  const cameraHasIssue = isCameraFailureStatus(localCameraStatus);
  const cameraStarting = localCameraStatus === "starting";

  useEffect(() => {
    if (!isConnected) {
      setLocalElapsed(0);
      return;
    }
    const baseSecs = Math.max(active.duration_secs, matchedTelemetry?.duration_secs ?? 0);
    setLocalElapsed(baseSecs);
    const startedAt = Date.now() - baseSecs * 1000;
    const timer = window.setInterval(() => {
      setLocalElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, active.call_id]);

  const effectiveDuration = Math.max(
    active.duration_secs,
    matchedTelemetry?.duration_secs ?? 0,
    localElapsed,
  );
  const micPct = effectiveMuted
    ? 0
    : normalizeLevelPercent(matchedTelemetry?.mic_level_permille ?? 0);
  const remotePct = normalizeLevelPercent(matchedTelemetry?.remote_level_permille ?? 0);
  const remoteSpeaking = Boolean(isConnected && matchedTelemetry?.remote_speaking);
  const missingMic = Boolean(
    isConnected && matchedTelemetry && !matchedTelemetry.has_input_device,
  );
  const usingVirtualAudio = Boolean(
    isConnected &&
      matchedTelemetry &&
      (matchedTelemetry.input_is_virtual || matchedTelemetry.output_is_virtual),
  );
  const effectiveDevices = resolveEffectiveCallDevices(devices);
  const partnerLabel = displayTitle || active.partner_name || active.partner_id;
  const resolvedAvatar = avatarUrl || active.partner_avatar;

  useEffect(() => {
    onDevicesPopoverChangeRef.current?.(devicesOpen || compactOpen);
  }, [devicesOpen, compactOpen]);

  useEffect(() => {
    return () => {
      onDevicesPopoverChangeRef.current?.(false);
    };
  }, []);

  useLayoutEffect(() => {
    if (!devicesOpen && !compactOpen) {
      setPopoverCoords(null);
      return;
    }
    const updatePosition = () => {
      const anchor = containerRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const panelWidth = 288;
      if (resolvedVariant === "sidebar-compact") {
        const left = Math.min(vw - panelWidth - 12, Math.max(12, rect.right + 8));
        const top = Math.min(vh - 220, Math.max(12, rect.top));
        setPopoverCoords({ top, left });
      } else if (resolvedVariant === "inline") {
        const left = Math.max(12, Math.min(vw - panelWidth - 12, rect.right - panelWidth - 12));
        const top = Math.min(vh - 200, rect.bottom + 6);
        setPopoverCoords({ top, left });
      } else {
        const left = Math.max(12, Math.min(vw - panelWidth - 12, rect.left));
        const top = Math.min(vh - 200, rect.bottom + 6);
        setPopoverCoords({ top, left });
      }
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [devicesOpen, compactOpen, resolvedVariant]);

  useEffect(() => {
    if (!devicesOpen && !compactOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e) || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setDevicesOpen(false);
      setCompactOpen(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (containerRef.current?.contains(target) || portalRef.current?.contains(target)) {
        return;
      }
      setDevicesOpen(false);
      setCompactOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onPointerDown, true);
    };
  }, [devicesOpen, compactOpen]);

  const shortPhaseText =
    active.phase === "dialing"
      ? t("callPhaseDialing")
      : active.phase === "ringing_outgoing"
        ? t("callPhaseRingingOutgoing")
        : active.phase === "connecting"
          ? isVideoCall
            ? t("callPhaseVideoConnecting")
            : t("callPhaseConnecting")
          : formatCallDuration(effectiveDuration);

  const phaseText = isConnected
    ? `${t("callPhaseConnected")} · ${formatCallDuration(effectiveDuration)}`
    : shortPhaseText;

  const handleMicClick = () => {
    if (missingMic && onReconnectAudio) {
      onReconnectAudio();
      return;
    }
    onToggleMute(!effectiveMuted);
  };

  const renderDevicesPanel = (placementClassName: string) => (
    <div
      className={`${placementClassName} z-[75] w-72 max-w-[calc(100vw-24px)] space-y-2.5 overflow-y-auto rounded-xl p-3 text-xs shadow-2xl`}
      style={{
        maxHeight: "65vh",
        background: "var(--bg-sidebar)",
        border: "1px solid var(--border-subtle)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold" style={{ color: "var(--text-secondary)" }}>
          {t("callAudioSettingsHeading")}
        </span>
        <div className="flex items-center gap-1">
          {isConnected && onReconnectAudio && (
            <button
              type="button"
              disabled={devicesLoading}
              onClick={onReconnectAudio}
              title={t("callReconnectAudioTooltip")}
              className="hover-menu inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <RefreshCw className={`h-3 w-3 ${devicesLoading ? "animate-spin" : ""}`} />
              <span>{t("callReconnectAudioBtn")}</span>
            </button>
          )}
          <button
            type="button"
            disabled={devicesLoading}
            onClick={() => {
              onRefreshDevices();
              if (isVideoCall) onRefreshCameras?.();
            }}
            className="hover-menu inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]"
            style={{ color: "var(--accent)" }}
          >
            <RefreshCw className={`h-3 w-3 ${devicesLoading ? "animate-spin" : ""}`} />
            <span>{t("callRefreshDevicesBtn")}</span>
          </button>
        </div>
      </div>

      {isConnected && matchedTelemetry && (
        <div
          className="space-y-1 rounded-lg px-2.5 py-2 text-[11px]"
          style={{
            background: usingVirtualAudio || missingMic ? "rgba(245,158,11,0.12)" : "var(--bg-surface)",
            border:
              usingVirtualAudio || missingMic
                ? "1px solid rgba(245,158,11,0.35)"
                : "1px solid var(--border-subtle)",
            color: usingVirtualAudio || missingMic ? "#fbbf24" : "var(--text-secondary)",
          }}
        >
          <div className="break-words font-medium" style={{ color: "var(--text-primary)" }}>
            {t("callActiveDevicesLabel", {
              mic: matchedTelemetry.active_input_device || "-",
              speaker: matchedTelemetry.active_output_device || "-",
            })}
          </div>
          <div className="tabular-nums">
            TX: {matchedTelemetry.tx_packets} · RX: {matchedTelemetry.rx_packets}
            {matchedTelemetry.tx_errors > 0 ? ` · TX err: ${matchedTelemetry.tx_errors}` : ""}
          </div>
          {isVideoCall &&
            (matchedTelemetry.video_tx_frames !== undefined ||
              matchedTelemetry.video_rx_frames !== undefined) && (
              <div className="tabular-nums">
                Video TX: {matchedTelemetry.video_tx_frames ?? 0} · RX:{" "}
                {matchedTelemetry.video_rx_frames ?? 0}
              </div>
            )}
          {missingMic && <div>{t("callReconnectAudioHint")}</div>}
          {usingVirtualAudio && <div>{t("callVirtualAudioWarningShort")}</div>}
          {effectiveDuration >= 4 && matchedTelemetry.rx_packets === 0 && (
            <div style={{ color: "#fbbf24" }}>{t("callNoRemotePacketsHint")}</div>
          )}
        </div>
      )}

      {isVideoCall && onSelectCamera && (
        <label className="block space-y-1">
          <span className="flex items-center gap-1 text-[11px]" style={{ color: "var(--text-secondary)" }}>
            <Camera className="h-3 w-3" />
            <span>{t("callVideoCameraDeviceLabel")}</span>
          </span>
          <select
            value={selectedCameraId ?? ""}
            onChange={(e) => onSelectCamera(e.target.value || null)}
            className="w-full rounded-lg px-2 py-1 text-xs outline-none"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <option value="">
              {cameraDevices.length > 0
                ? t("callVideoDefaultCamera")
                : t("callVideoNoCameraDetected")}
            </option>
            {cameraDevices.map((cam) => (
              <option key={cam.deviceId} value={cam.deviceId}>
                {cam.label || cam.deviceId}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="block space-y-1">
        <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
          {t("callInputDeviceLabel")}
        </span>
        <select
          value={devices?.selected_input ?? ""}
          onChange={(e) =>
            onSelectDevices(e.target.value || null, devices?.selected_output ?? null)
          }
          className="w-full rounded-lg px-2 py-1 text-xs outline-none"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <option value="">
            {effectiveDevices.defaultInput
              ? `${t("callOsDefaultDevice")} — ${effectiveDevices.defaultInput.name}${effectiveDevices.defaultInput.is_virtual ? ` [${t("callVirtualDeviceTag")}]` : ""}`
              : t("callOsDefaultDevice")}
          </option>
          {(devices?.inputs ?? []).map((dev) => (
            <option key={dev.name} value={dev.name}>
              {dev.name}
              {dev.is_virtual ? ` [${t("callVirtualDeviceTag")}]` : ""}
            </option>
          ))}
        </select>
      </label>

      <label className="block space-y-1">
        <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
          {t("callOutputDeviceLabel")}
        </span>
        <select
          value={devices?.selected_output ?? ""}
          onChange={(e) =>
            onSelectDevices(devices?.selected_input ?? null, e.target.value || null)
          }
          className="w-full rounded-lg px-2 py-1 text-xs outline-none"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <option value="">
            {effectiveDevices.defaultOutput
              ? `${t("callOsDefaultDevice")} — ${effectiveDevices.defaultOutput.name}${effectiveDevices.defaultOutput.is_virtual ? ` [${t("callVirtualDeviceTag")}]` : ""}`
              : t("callOsDefaultDevice")}
          </option>
          {(devices?.outputs ?? []).map((dev) => (
            <option key={dev.name} value={dev.name}>
              {dev.name}
              {dev.is_virtual ? ` [${t("callVirtualDeviceTag")}]` : ""}
            </option>
          ))}
        </select>
      </label>
    </div>
  );

  if (resolvedVariant === "sidebar-compact") {
    return (
      <div
        ref={containerRef}
        data-thread-row={active.partner_id}
        className="relative flex w-full flex-col items-center"
      >
        <button
          type="button"
          onClick={() => {
            const next = !compactOpen;
            setCompactOpen(next);
            if (next) {
              onRefreshDevices();
              if (isVideoCall) onRefreshCameras?.();
            }
          }}
          onContextMenu={onContextMenu}
          title={`${partnerLabel} · ${phaseText}`}
          aria-label={`${partnerLabel} · ${phaseText}`}
          className={`flex w-full flex-col items-center gap-1 rounded-xl py-1.5 transition ${
            isSelectedThread ? "" : "hover-surface"
          }`}
          style={{
            background: isSelectedThread ? "var(--bg-active)" : "rgba(16, 185, 129, 0.14)",
            boxShadow: isSelectedThread
              ? "inset 0 0 0 1px rgba(16, 185, 129, 0.5)"
              : "inset 0 0 0 1px rgba(16, 185, 129, 0.35)",
          }}
        >
          <div className="relative">
            <div className={`rounded-full ${remoteSpeaking ? "ring-2 ring-emerald-400" : "ring-1 ring-emerald-400/60"}`}>
              <ThreadAvatar
                avatar={resolvedAvatar}
                title={partnerLabel}
                kind="direct"
                size="md"
                userId={active.partner_id}
              />
            </div>
            <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white shadow">
              {isVideoCall ? <Video className="h-2.5 w-2.5" /> : <Phone className="h-2.5 w-2.5" />}
            </span>
            {unreadCount > 0 && !isSelectedThread && (
              <span
                className="absolute -right-1 -top-1 min-w-[18px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none shadow"
                style={{
                  background: threadMuted
                    ? "var(--unread-muted-badge-bg)"
                    : "var(--unread-pill-bg)",
                  color: threadMuted
                    ? "var(--unread-muted-badge-text)"
                    : "var(--unread-pill-text)",
                }}
              >
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            )}
          </div>
          <span
            className="max-w-[58px] truncate text-[10px] font-semibold tabular-nums"
            style={{ color: isSelectedThread ? "var(--text-on-active)" : "#10b981" }}
          >
            {isConnected ? formatCallDuration(effectiveDuration) : "..."}
          </span>
        </button>

        {compactOpen &&
          popoverCoords &&
          createPortal(
            <div
              ref={portalRef}
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.stopPropagation()}
              className="fixed z-[95] w-72 max-w-[calc(100vw-24px)] space-y-2.5 overflow-y-auto rounded-xl p-3 text-xs shadow-2xl"
              style={{
                top: `${popoverCoords.top}px`,
                left: `${popoverCoords.left}px`,
                maxHeight: "75vh",
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  onSelectThread(active.partner_id);
                  setCompactOpen(false);
                }}
                className="flex min-w-0 flex-1 items-center gap-2 text-left hover:opacity-85"
              >
                <ThreadAvatar
                  avatar={resolvedAvatar}
                  title={partnerLabel}
                  kind="direct"
                  size="sm"
                />
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold">{partnerLabel}</div>
                  <div className="truncate text-[11px] font-medium tabular-nums text-emerald-400">
                    {phaseText}
                  </div>
                </div>
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={missingMic ? devicesLoading || !onReconnectAudio : effectiveMuteBusy}
                onClick={handleMicClick}
                title={
                  missingMic
                    ? t("callReconnectAudioTooltip")
                    : effectiveMuted
                      ? t("callUnmuteBtn")
                      : t("callMuteBtn")
                }
                className="hover-menu relative inline-flex h-8 w-8 items-center justify-center rounded-lg transition disabled:opacity-45"
                style={{
                  background: missingMic
                    ? "rgba(245, 158, 11, 0.2)"
                    : effectiveMuted
                      ? "var(--danger-bg)"
                      : "var(--bg-surface)",
                  color: missingMic
                    ? "#f59e0b"
                    : effectiveMuted
                      ? "var(--danger-text)"
                      : "var(--text-primary)",
                }}
              >
                {missingMic || effectiveMuted ? (
                  <MicOff className="h-3.5 w-3.5" />
                ) : (
                  <Mic className="h-3.5 w-3.5" />
                )}
              </button>
              {isVideoCall && onToggleCamera && (
                <button
                  type="button"
                  disabled={effectiveCameraBusy || cameraStarting}
                  onClick={() => onToggleCamera(!effectiveCamEnabled)}
                  title={
                    effectiveCamEnabled
                      ? t("callVideoCameraOffBtn")
                      : cameraHasIssue
                        ? t("callVideoCameraRetryBtn")
                        : t("callVideoCameraOnBtn")
                  }
                  className="hover-menu inline-flex h-8 w-8 items-center justify-center rounded-lg transition disabled:opacity-45"
                  style={{
                    background: !effectiveCamEnabled ? "var(--danger-bg)" : "var(--bg-surface)",
                    color: !effectiveCamEnabled ? "var(--danger-text)" : "var(--text-primary)",
                  }}
                >
                  {effectiveCamEnabled ? (
                    <Video className="h-3.5 w-3.5" />
                  ) : (
                    <VideoOff className="h-3.5 w-3.5" />
                  )}
                </button>
              )}
              {isVideoCall && onExpandVideo && (
                <button
                  type="button"
                  onClick={() => {
                    onExpandVideo();
                    setCompactOpen(false);
                  }}
                  title={t("callVideoExpandBtn")}
                  className="hover-menu inline-flex h-8 w-8 items-center justify-center rounded-lg transition"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              )}
              {isVideoCall && videoOverlayVisible && onCollapseVideo && (
                <button
                  type="button"
                  onClick={() => {
                    onCollapseVideo();
                    setCompactOpen(false);
                  }}
                  title={t("callIncomingMinimizeTitle")}
                  className="hover-menu inline-flex h-8 w-8 items-center justify-center rounded-lg transition"
                  style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                >
                  <Minimize2 className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                disabled={effectiveHangupBusy}
                onClick={onHangup}
                title={isCancellingStage ? t("callCancelBtn") : t("callHangupBtn")}
                className="ml-auto inline-flex h-8 items-center justify-center rounded-lg bg-rose-600 px-2.5 text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                <PhoneOff className="h-3.5 w-3.5" />
              </button>
            </div>
            {renderDevicesPanel("relative w-full shadow-none !border-0 !p-0 !bg-transparent")}
          </div>,
            document.body,
          )}
      </div>
    );
  }

  if (resolvedVariant === "sidebar") {
    const neutralBtnBg = isSelectedThread ? "rgba(0, 0, 0, 0.2)" : "var(--bg-surface)";
    const neutralBtnColor = isSelectedThread ? "var(--text-on-active)" : "var(--text-primary)";
    const dangerBtnBg = isSelectedThread ? "rgba(225, 29, 72, 0.88)" : "var(--danger-bg)";
    const dangerBtnColor = isSelectedThread ? "#ffffff" : "var(--danger-text)";
    const warnBtnBg = isSelectedThread ? "rgba(245, 158, 11, 0.9)" : "rgba(245, 158, 11, 0.18)";
    const warnBtnColor = isSelectedThread ? "#111827" : "#f59e0b";

    return (
      <div
        ref={containerRef}
        data-testid="sidebar-active-call-card"
        data-thread-row={active.partner_id}
        role="region"
        aria-label={`${partnerLabel} — ${phaseText}`}
        onClick={() => onSelectThread(active.partner_id)}
        onContextMenu={onContextMenu}
        className={`thread-row-perf relative flex w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 text-left transition-colors ${
          isSelectedThread ? "" : "hover-surface"
        }`}
        style={{
          paddingBlock: "var(--row-py)",
          background: isSelectedThread ? "var(--bg-active)" : "rgba(16, 185, 129, 0.11)",
          boxShadow: isSelectedThread
            ? "inset 0 0 0 1px rgba(16, 185, 129, 0.45)"
            : "inset 0 0 0 1px rgba(16, 185, 129, 0.28)",
          color: isSelectedThread ? "var(--text-on-active)" : "var(--text-primary)",
        }}
      >
        <div className="relative shrink-0">
          <div
            className={`rounded-full transition ${
              remoteSpeaking
                ? "ring-2 ring-emerald-400"
                : isConnected
                  ? "ring-1 ring-emerald-400/70"
                  : "ring-1 ring-emerald-400/45 animate-pulse"
            }`}
          >
            <ThreadAvatar
              avatar={resolvedAvatar}
              title={partnerLabel}
              kind="direct"
              size="md"
              userId={active.partner_id}
            />
          </div>
          <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white shadow">
            {isVideoCall ? <Video className="h-2.5 w-2.5" /> : <Phone className="h-2.5 w-2.5" />}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <span className="flex min-w-0 items-center gap-1">
              <span
                className="list-title-text truncate font-semibold"
                title={partnerLabel}
                style={{
                  color: isSelectedThread ? "var(--text-on-active)" : "var(--list-title)",
                }}
              >
                {partnerLabel}
              </span>
              {active.peer_mic_muted && (
                <span title={t("callPeerMutedBadge")} className="shrink-0 opacity-80">
                  <MicOff
                    className="h-3 w-3"
                    style={{
                      color: isSelectedThread
                        ? "var(--text-secondary-on-active)"
                        : "var(--text-secondary)",
                    }}
                  />
                </span>
              )}
              {isVideoCall && isConnected && !active.peer_cam_enabled && (
                <span title={t("callVideoPeerCamOffBadge")} className="shrink-0 opacity-80">
                  <VideoOff
                    className="h-3 w-3"
                    style={{
                      color: isSelectedThread
                        ? "var(--text-secondary-on-active)"
                        : "var(--text-secondary)",
                    }}
                  />
                </span>
              )}
              {(missingMic || usingVirtualAudio) && (
                <span
                  title={
                    missingMic ? t("callReconnectAudioTooltip") : t("callVirtualAudioWarningShort")
                  }
                  className="shrink-0"
                  style={{ color: isSelectedThread ? "#fde047" : "#f59e0b" }}
                >
                  <AlertTriangle className="h-3 w-3" />
                </span>
              )}
            </span>

            <div className="flex shrink-0 items-center gap-1">
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-semibold tabular-nums leading-none ${
                  isSelectedThread ? "rounded-full px-1.5 py-0.5" : ""
                }`}
                style={
                  isSelectedThread
                    ? { background: "rgba(16, 185, 129, 0.9)", color: "#ffffff" }
                    : { color: "#10b981" }
                }
              >
                <span
                  className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                    isSelectedThread ? "bg-white" : "bg-emerald-400"
                  } ${isConnected ? "" : "animate-pulse"}`}
                />
                <span>{shortPhaseText}</span>
              </span>
              {unreadCount > 0 && !isSelectedThread && (
                <span
                  className="shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none shadow-xs"
                  style={{
                    background: threadMuted
                      ? "var(--unread-muted-badge-bg)"
                      : "var(--unread-pill-bg)",
                    color: threadMuted
                      ? "var(--unread-muted-badge-text)"
                      : "var(--unread-pill-text)",
                  }}
                >
                  {unreadCount > 99 ? "99+" : unreadCount}
                </span>
              )}
            </div>
          </div>

          <div
            className="mt-1.5 flex flex-wrap items-center gap-1"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              disabled={missingMic ? devicesLoading || !onReconnectAudio : effectiveMuteBusy}
              onClick={handleMicClick}
              title={
                missingMic
                  ? t("callReconnectAudioTooltip")
                  : effectiveMuted
                    ? t("callUnmuteBtn")
                    : t("callMuteBtn")
              }
              aria-label={
                missingMic
                  ? t("callReconnectAudioBtn")
                  : effectiveMuted
                    ? t("callUnmuteBtn")
                    : t("callMuteBtn")
              }
              className="hover-menu relative inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg transition disabled:opacity-45"
              style={{
                background: missingMic
                  ? warnBtnBg
                  : effectiveMuted
                    ? dangerBtnBg
                    : neutralBtnBg,
                color: missingMic
                  ? warnBtnColor
                  : effectiveMuted
                    ? dangerBtnColor
                    : neutralBtnColor,
              }}
            >
              {missingMic || effectiveMuted ? (
                <MicOff className="h-3.5 w-3.5" />
              ) : (
                <Mic className="h-3.5 w-3.5" />
              )}
              {missingMic && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-300"
                />
              )}
            </button>

            {isVideoCall && onToggleCamera && (
              <button
                type="button"
                disabled={effectiveCameraBusy || cameraStarting}
                onClick={() => onToggleCamera(!effectiveCamEnabled)}
                title={
                  effectiveCamEnabled
                    ? t("callVideoCameraOffBtn")
                    : cameraHasIssue
                      ? t("callVideoCameraRetryBtn")
                      : t("callVideoCameraOnBtn")
                }
                aria-label={
                  effectiveCamEnabled ? t("callVideoCameraOffBtn") : t("callVideoCameraOnBtn")
                }
                className="hover-menu relative inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg transition disabled:opacity-45"
                style={{
                  background: !effectiveCamEnabled
                    ? cameraHasIssue
                      ? warnBtnBg
                      : dangerBtnBg
                    : neutralBtnBg,
                  color: !effectiveCamEnabled
                    ? cameraHasIssue
                      ? warnBtnColor
                      : dangerBtnColor
                    : neutralBtnColor,
                }}
              >
                {effectiveCamEnabled ? (
                  <Video className="h-3.5 w-3.5" />
                ) : (
                  <VideoOff className="h-3.5 w-3.5" />
                )}
                {cameraHasIssue && (
                  <span
                    aria-hidden="true"
                    className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-300"
                  />
                )}
              </button>
            )}

            {isVideoCall && onExpandVideo && (
              <button
                type="button"
                onClick={onExpandVideo}
                title={t("callVideoExpandBtn")}
                aria-label={t("callVideoExpandBtn")}
                className="hover-menu inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg transition"
                style={{
                  background: isSelectedThread ? neutralBtnBg : "var(--accent-soft)",
                  color: isSelectedThread ? neutralBtnColor : "var(--accent)",
                }}
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            )}

            {isVideoCall && videoOverlayVisible && onCollapseVideo && (
              <button
                type="button"
                onClick={onCollapseVideo}
                title={t("callIncomingMinimizeTitle")}
                aria-label={t("callIncomingMinimizeTitle")}
                className="hover-menu inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg transition"
                style={{
                  background: neutralBtnBg,
                  color: neutralBtnColor,
                }}
              >
                <Minimize2 className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                const next = !devicesOpen;
                setDevicesOpen(next);
                if (next) {
                  onRefreshDevices();
                  if (isVideoCall) onRefreshCameras?.();
                }
              }}
              title={t("callAudioDevicesBtn")}
              aria-label={t("callAudioDevicesBtn")}
              className="hover-menu relative inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg transition"
              style={{
                background: devicesOpen
                  ? isSelectedThread
                    ? "rgba(255, 255, 255, 0.24)"
                    : "var(--accent-soft)"
                  : neutralBtnBg,
                color: devicesOpen
                  ? isSelectedThread
                    ? "var(--text-on-active)"
                    : "var(--accent)"
                  : neutralBtnColor,
              }}
            >
              <Headphones className="h-3.5 w-3.5" />
              {(missingMic || usingVirtualAudio) && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-300"
                />
              )}
            </button>

            {isConnected && onToggleRecording && (
              <button
                type="button"
                disabled={recordingBusy}
                onClick={onToggleRecording}
                title={
                  effectiveRecording
                    ? `Đang ghi âm (${formatCallDuration(effectiveRecordingSecs)}) — bấm để dừng và lưu`
                    : "Ghi âm cuộc gọi (2 kênh WAV)"
                }
                aria-label={effectiveRecording ? "Dừng ghi âm cuộc gọi" : "Ghi âm cuộc gọi"}
                className={`hover-menu inline-flex h-[26px] items-center justify-center gap-1 rounded-lg transition disabled:opacity-45 ${
                  effectiveRecording ? "px-1.5" : "w-[26px]"
                }`}
                style={
                  effectiveRecording
                    ? { background: "rgba(239, 68, 68, 0.22)", color: "#f87171" }
                    : { background: neutralBtnBg, color: neutralBtnColor }
                }
              >
                {effectiveRecording ? (
                  <>
                    <Square className="h-2.5 w-2.5 fill-current animate-pulse" />
                    <span className="text-[10px] font-bold tabular-nums">
                      {formatCallDuration(effectiveRecordingSecs)}
                    </span>
                  </>
                ) : (
                  <Circle className="h-3 w-3 text-rose-400" />
                )}
              </button>
            )}

            {isConnected && onToggleCaptions && (
              <button
                type="button"
                disabled={captionsBusy}
                onClick={onToggleCaptions}
                title={
                  captionsActive
                    ? "Đang bật phụ đề trực tiếp (CC) — bấm để tắt"
                    : "Bật phụ đề trực tiếp (chuyển lời nói thành chữ + dịch)"
                }
                aria-label="Phụ đề trực tiếp"
                className="hover-menu inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg transition disabled:opacity-45"
                style={
                  captionsActive
                    ? {
                        background: isSelectedThread
                          ? "rgba(16, 185, 129, 0.35)"
                          : "var(--accent-soft)",
                        color: isSelectedThread ? "#a7f3d0" : "var(--accent)",
                      }
                    : { background: neutralBtnBg, color: neutralBtnColor }
                }
              >
                <Subtitles className="h-3.5 w-3.5" />
              </button>
            )}

            {!isVideoCall && isConnected && (
              <div
                className="mx-0.5 flex min-w-[24px] flex-1 items-center gap-1"
                title={t("callRemoteLevelLabel")}
              >
                <div
                  className="h-1 flex-1 overflow-hidden rounded-full"
                  style={{
                    background: isSelectedThread
                      ? "rgba(0, 0, 0, 0.22)"
                      : "rgba(16, 185, 129, 0.16)",
                  }}
                >
                  <div
                    className="h-full rounded-full bg-emerald-400 transition-all duration-150"
                    style={{ width: `${Math.max(remotePct, micPct > 5 ? 8 : 0)}%` }}
                  />
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={effectiveHangupBusy}
              onClick={onHangup}
              title={isCancellingStage ? t("callCancelBtn") : t("callHangupBtn")}
              aria-label={isCancellingStage ? t("callCancelBtn") : t("callHangupBtn")}
              className="ml-auto inline-flex h-[26px] items-center justify-center rounded-lg bg-rose-600 px-2 text-white transition hover:bg-rose-500 disabled:opacity-50"
            >
              <PhoneOff className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {devicesOpen &&
          popoverCoords &&
          createPortal(
            <div
              ref={portalRef}
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.stopPropagation()}
              className="fixed z-[95]"
              style={{ top: `${popoverCoords.top}px`, left: `${popoverCoords.left}px` }}
            >
              {renderDevicesPanel("relative")}
            </div>,
            document.body,
          )}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="inline-active-call-strip"
      className="relative z-30 flex w-full shrink-0 items-center justify-between gap-2 px-3 py-1.5"
      style={{
        background: "var(--bg-sidebar)",
        borderBottom: "1px solid var(--border-subtle)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <button
          type="button"
          onClick={() => onSelectThread(active.partner_id)}
          className={`shrink-0 rounded-full transition hover:opacity-85 ${
            remoteSpeaking ? "ring-2 ring-emerald-400" : ""
          }`}
        >
          <ThreadAvatar
            avatar={active.partner_avatar}
            title={partnerLabel}
            kind="direct"
            size="xs"
          />
        </button>
        <button
          type="button"
          onClick={() => onSelectThread(active.partner_id)}
          className="flex min-w-0 items-center gap-1.5 text-left transition hover:opacity-85"
        >
          <span className="truncate text-xs font-semibold">{partnerLabel}</span>
          <span className="shrink-0 text-[11px] font-medium tabular-nums text-emerald-500">
            · {shortPhaseText}
          </span>
        </button>
        {isConnected && (
          <div className="hidden items-center gap-1.5 sm:flex" title={t("callRemoteLevelLabel")}>
            <Volume2
              className={`h-3 w-3 ${remoteSpeaking ? "text-emerald-400" : ""}`}
              style={remoteSpeaking ? undefined : { color: "var(--text-secondary)" }}
            />
            <div
              className="h-1 w-10 overflow-hidden rounded-full"
              style={{ background: "var(--bg-surface)" }}
            >
              <div
                className="h-full rounded-full bg-emerald-400 transition-all duration-150"
                style={{ width: `${remotePct}%` }}
              />
            </div>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          disabled={missingMic ? devicesLoading || !onReconnectAudio : effectiveMuteBusy}
          onClick={handleMicClick}
          title={
            missingMic
              ? t("callReconnectAudioTooltip")
              : effectiveMuted
                ? t("callUnmuteBtn")
                : t("callMuteBtn")
          }
          className="hover-menu relative inline-flex h-7 w-7 items-center justify-center rounded-lg transition disabled:opacity-45"
          style={{
            background: missingMic
              ? "rgba(245, 158, 11, 0.2)"
              : effectiveMuted
                ? "var(--danger-bg)"
                : "var(--bg-surface)",
            color: missingMic
              ? "#f59e0b"
              : effectiveMuted
                ? "var(--danger-text)"
                : "var(--text-primary)",
          }}
        >
          {missingMic || effectiveMuted ? (
            <MicOff className="h-3.5 w-3.5" />
          ) : (
            <Mic className="h-3.5 w-3.5" />
          )}
        </button>

        {isVideoCall && onToggleCamera && (
          <button
            type="button"
            disabled={effectiveCameraBusy || cameraStarting}
            onClick={() => onToggleCamera(!effectiveCamEnabled)}
            title={
              effectiveCamEnabled
                ? t("callVideoCameraOffBtn")
                : cameraHasIssue
                  ? t("callVideoCameraRetryBtn")
                  : t("callVideoCameraOnBtn")
            }
            className="hover-menu inline-flex h-7 w-7 items-center justify-center rounded-lg transition disabled:opacity-45"
            style={{
              background: !effectiveCamEnabled ? "var(--danger-bg)" : "var(--bg-surface)",
              color: !effectiveCamEnabled ? "var(--danger-text)" : "var(--text-primary)",
            }}
          >
            {effectiveCamEnabled ? (
              <Video className="h-3.5 w-3.5" />
            ) : (
              <VideoOff className="h-3.5 w-3.5" />
            )}
          </button>
        )}

        {isVideoCall && onExpandVideo && (
          <button
            type="button"
            onClick={onExpandVideo}
            title={t("callVideoExpandBtn")}
            className="hover-menu inline-flex h-7 w-7 items-center justify-center rounded-lg transition"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            const next = !devicesOpen;
            setDevicesOpen(next);
            if (next) {
              onRefreshDevices();
              if (isVideoCall) onRefreshCameras?.();
            }
          }}
          title={t("callAudioDevicesBtn")}
          className="hover-menu inline-flex h-7 w-7 items-center justify-center rounded-lg transition"
          style={{
            background: devicesOpen ? "var(--accent-soft)" : "var(--bg-surface)",
            color: devicesOpen ? "var(--accent)" : "var(--text-secondary)",
          }}
        >
          <Headphones className="h-3.5 w-3.5" />
        </button>

        {isConnected && onToggleRecording && (
          <button
            type="button"
            disabled={recordingBusy}
            onClick={onToggleRecording}
            title={
              effectiveRecording
                ? `Đang ghi âm (${formatCallDuration(effectiveRecordingSecs)}) — bấm để dừng`
                : "Ghi âm cuộc gọi"
            }
            className={`hover-menu inline-flex h-7 items-center justify-center gap-1 rounded-lg transition disabled:opacity-45 ${
              effectiveRecording ? "px-2" : "w-7"
            }`}
            style={
              effectiveRecording
                ? { background: "rgba(239, 68, 68, 0.2)", color: "#f87171" }
                : { background: "var(--bg-surface)", color: "var(--text-secondary)" }
            }
          >
            {effectiveRecording ? (
              <>
                <Square className="h-2.5 w-2.5 fill-current animate-pulse" />
                <span className="text-[10.5px] font-bold tabular-nums">
                  {formatCallDuration(effectiveRecordingSecs)}
                </span>
              </>
            ) : (
              <Circle className="h-3 w-3 text-rose-400" />
            )}
          </button>
        )}

        {isConnected && onToggleCaptions && (
          <button
            type="button"
            disabled={captionsBusy}
            onClick={onToggleCaptions}
            title={captionsActive ? "Tắt phụ đề trực tiếp (CC)" : "Bật phụ đề trực tiếp (CC)"}
            className="hover-menu inline-flex h-7 w-7 items-center justify-center rounded-lg transition disabled:opacity-45"
            style={
              captionsActive
                ? { background: "var(--accent-soft)", color: "var(--accent)" }
                : { background: "var(--bg-surface)", color: "var(--text-secondary)" }
            }
          >
            <Subtitles className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="button"
          disabled={effectiveHangupBusy}
          onClick={onHangup}
          title={isCancellingStage ? t("callCancelBtn") : t("callHangupBtn")}
          className="inline-flex h-7 items-center justify-center rounded-lg bg-rose-600 px-2.5 text-white transition hover:bg-rose-500 disabled:opacity-50"
        >
          <PhoneOff className="h-3.5 w-3.5" />
        </button>
      </div>

      {devicesOpen &&
        popoverCoords &&
        createPortal(
          <div
            ref={portalRef}
            className="fixed z-[95]"
            style={{ top: `${popoverCoords.top}px`, left: `${popoverCoords.left}px` }}
          >
            {renderDevicesPanel("relative")}
          </div>,
          document.body,
        )}
    </div>
  );
}
