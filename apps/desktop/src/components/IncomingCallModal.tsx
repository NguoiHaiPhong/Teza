import { useEffect, useState } from "react";
import { useCallBarPosition } from "./useCallBarPosition";
import {
  BellOff,
  Headphones,
  Maximize2,
  Mic,
  Minimize2,
  Phone,
  PhoneIncoming,
  PhoneOff,
  RefreshCw,
  Video,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { CallDevicesDto, CallSnapshotDto } from "../types";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { ThreadAvatar } from "./ThreadAvatar";

interface Props {
  active: CallSnapshotDto;
  devices: CallDevicesDto | null;
  devicesLoading: boolean;
  busy: boolean;
  mode?: "modal" | "minimized";
  inline?: boolean;
  ringMuted?: boolean;
  onAnswer: (callId: number) => void;
  onDecline: (callId: number) => void;
  onMinimize: (callId: number) => void;
  onExpand?: () => void;
  onHideBar?: (callId: number) => void;
  onMuteRingtone?: (callId: number) => void;
  onSelectThread?: (partnerId: string) => void;
  onRefreshDevices: () => void;
  onSelectDevices: (input: string | null, output: string | null) => void;
}

export function IncomingCallModal({
  active,
  devices,
  devicesLoading,
  busy,
  mode = "modal",
  inline = false,
  ringMuted = false,
  onAnswer,
  onDecline,
  onMinimize,
  onExpand,
  onHideBar,
  onMuteRingtone,
  onSelectThread,
  onRefreshDevices,
  onSelectDevices,
}: Props) {
  const { t } = useI18n();
  const { panel, grip } = useCallBarPosition(!inline && mode === "minimized", t("callMoveBar"));
  const [showDevices, setShowDevices] = useState(false);
  const isVideo = active.call_type === "DirectVideo";
  const badgeLabel = isVideo ? t("callIncomingVideoBadge") : t("callIncomingBadge");
  const callerLabel = active.partner_name || active.partner_id;

  useEffect(() => {
    if (mode !== "modal") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e) || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onMinimize(active.call_id);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [mode, active.call_id, onMinimize]);

  if (mode === "minimized") {
    return (
      <div
        className={
          inline
            ? "flex w-full shrink-0 justify-center px-3 py-1.5"
            : "pointer-events-none fixed inset-x-0 top-3 z-[75] flex justify-center px-4"
        }
        style={
          inline
            ? {
                background: "var(--bg-sidebar)",
                borderBottom: "1px solid var(--border-subtle)",
              }
            : undefined
        }
      >
        <div
          ref={panel}
          role="region"
          aria-label={badgeLabel}
          className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2.5 rounded-2xl px-3.5 py-2 shadow-xl"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {grip}
          <button
            type="button"
            onClick={() => onSelectThread?.(active.partner_id)}
            className="flex min-w-0 items-center gap-2.5 text-left transition hover:opacity-85"
            title={callerLabel}
          >
            <div className="relative shrink-0">
              <ThreadAvatar
                avatar={active.partner_avatar}
                title={callerLabel}
                kind="direct"
                size="sm"
              />
              <span
                className="absolute -right-0.5 -bottom-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full"
                style={{ background: "var(--accent)", color: "var(--text-on-accent-strong)" }}
              >
                {isVideo ? (
                  <Video className="h-2 w-2 animate-pulse" />
                ) : (
                  <PhoneIncoming className="h-2 w-2 animate-pulse" />
                )}
              </span>
            </div>
            <div className="min-w-0 max-w-[200px]">
              <div className="truncate text-xs font-semibold">{callerLabel}</div>
              <div
                className="flex items-center gap-1 truncate text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <BellOff className="h-3 w-3 shrink-0 opacity-75" />
                <span className="truncate">{t("callIncomingSilenced")}</span>
              </div>
            </div>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => onAnswer(active.call_id)}
              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow transition hover:bg-emerald-500 disabled:opacity-50"
            >
              {isVideo ? <Video className="h-3.5 w-3.5" /> : <Phone className="h-3.5 w-3.5" />}
              <span>{t("callAnswerBtn")}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecline(active.call_id)}
              className="inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white shadow transition hover:bg-rose-500 disabled:opacity-50"
            >
              <PhoneOff className="h-3.5 w-3.5" />
              <span>{t("callDeclineBtn")}</span>
            </button>
            {onExpand && (
              <button
                type="button"
                onClick={onExpand}
                title={t("callIncomingExpandTitle")}
                className="hover-menu inline-flex h-7 w-7 items-center justify-center rounded-full transition"
                style={{ color: "var(--text-secondary)" }}
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            )}
            {onHideBar && (
              <button
                type="button"
                onClick={() => onHideBar(active.call_id)}
                title={t("callIncomingHideBarTitle")}
                className="hover-menu inline-flex h-7 w-7 items-center justify-center rounded-full transition"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onMinimize(active.call_id);
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={badgeLabel}
        className="relative w-full max-w-sm overflow-hidden rounded-2xl p-6 text-center shadow-2xl"
        style={{
          background: "var(--bg-sidebar)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <div className="absolute top-3 right-3 flex items-center gap-1">
          {!ringMuted && onMuteRingtone && (
            <button
              type="button"
              onClick={() => onMuteRingtone(active.call_id)}
              title={t("callIncomingMuteRingTitle")}
              className="hover-menu inline-flex h-8 w-8 items-center justify-center rounded-full transition"
              style={{ color: "var(--text-secondary)" }}
            >
              <BellOff className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onMinimize(active.call_id)}
            title={t("callIncomingMinimizeTitle")}
            className="hover-menu inline-flex h-8 w-8 items-center justify-center rounded-full transition"
            style={{ color: "var(--text-secondary)" }}
          >
            <Minimize2 className="h-4 w-4" />
          </button>
        </div>

        <div
          className="mx-auto mb-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold"
          style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
        >
          {isVideo ? (
            <Video className="h-3.5 w-3.5 animate-pulse" />
          ) : (
            <PhoneIncoming className="h-3.5 w-3.5 animate-pulse" />
          )}
          <span>{badgeLabel}</span>
        </div>

        <div className="relative mx-auto my-2 flex h-20 w-20 items-center justify-center">
          <span
            aria-hidden="true"
            className="absolute inset-0 animate-ping rounded-full opacity-25"
            style={{ background: "var(--accent)" }}
          />
          <div className="relative rounded-full ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-transparent">
            <ThreadAvatar
              avatar={active.partner_avatar}
              title={callerLabel}
              kind="direct"
              size="lg"
            />
          </div>
        </div>

        <h3 className="mt-3 truncate text-lg font-bold">{callerLabel}</h3>
        <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
          {ringMuted ? t("callIncomingSilenced") : t("callIncomingRinging")}
        </p>

        <div className="mt-5 flex items-center justify-center gap-5">
          <button
            type="button"
            disabled={busy}
            onClick={() => onDecline(active.call_id)}
            className="flex min-w-[112px] items-center justify-center gap-2 rounded-full bg-rose-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg transition hover:bg-rose-500 disabled:opacity-50"
          >
            <PhoneOff className="h-4 w-4" />
            <span>{t("callDeclineBtn")}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onAnswer(active.call_id)}
            className="flex min-w-[112px] items-center justify-center gap-2 rounded-full bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg transition hover:bg-emerald-500 disabled:opacity-50"
          >
            {isVideo ? <Video className="h-4 w-4" /> : <Phone className="h-4 w-4" />}
            <span>{t("callAnswerBtn")}</span>
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => onMinimize(active.call_id)}
            title={t("callIncomingMinimizeTitle")}
            className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition"
            style={{
              color: "var(--text-secondary)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <BellOff className="h-3.5 w-3.5" />
            <span>{t("callIncomingMinimizeBtn")}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !showDevices;
              setShowDevices(next);
              if (next) onRefreshDevices();
            }}
            className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition"
            style={{ color: "var(--text-secondary)" }}
          >
            <Headphones className="h-3.5 w-3.5" />
            <span>{t("callAudioDevicesBtn")}</span>
          </button>
        </div>

        {showDevices && (
          <div
            className="mt-2.5 space-y-2 rounded-xl p-3 text-left text-xs"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold" style={{ color: "var(--text-secondary)" }}>
                {t("callAudioSettingsHeading")}
              </span>
              <button
                type="button"
                disabled={devicesLoading}
                onClick={onRefreshDevices}
                className="hover-menu inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]"
                style={{ color: "var(--accent)" }}
              >
                <RefreshCw className={`h-3 w-3 ${devicesLoading ? "animate-spin" : ""}`} />
                <span>{t("callRefreshDevicesBtn")}</span>
              </button>
            </div>
            <label className="block space-y-1">
              <span
                className="flex items-center gap-1 text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <Mic className="h-3 w-3" />
                {t("callInputDeviceLabel")}
              </span>
              <select
                value={devices?.selected_input ?? ""}
                onChange={(e) =>
                  onSelectDevices(e.target.value || null, devices?.selected_output ?? null)
                }
                className="w-full rounded-lg px-2 py-1 text-xs outline-none"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="">{t("callOsDefaultDevice")}</option>
                {(devices?.inputs ?? []).map((dev) => (
                  <option key={dev.name} value={dev.name}>
                    {dev.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span
                className="flex items-center gap-1 text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <Headphones className="h-3 w-3" />
                {t("callOutputDeviceLabel")}
              </span>
              <select
                value={devices?.selected_output ?? ""}
                onChange={(e) =>
                  onSelectDevices(devices?.selected_input ?? null, e.target.value || null)
                }
                className="w-full rounded-lg px-2 py-1 text-xs outline-none"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="">{t("callOsDefaultDevice")}</option>
                {(devices?.outputs ?? []).map((dev) => (
                  <option key={dev.name} value={dev.name}>
                    {dev.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </div>
    </div>
  );
}
