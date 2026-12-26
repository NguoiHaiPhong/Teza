import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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

export type IncomingCallMinimizedVariant = "sidebar" | "sidebar-compact" | "inline";

interface Props {
  active: CallSnapshotDto;
  devices: CallDevicesDto | null;
  devicesLoading: boolean;
  busy: boolean;
  mode?: "modal" | "minimized";
  inline?: boolean;
  variant?: IncomingCallMinimizedVariant;
  ringMuted?: boolean;
  displayTitle?: string;
  avatarUrl?: string;
  isSelectedThread?: boolean;
  unreadCount?: number;
  threadMuted?: boolean;
  onContextMenu?: (e: React.MouseEvent) => void;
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
  variant,
  ringMuted = false,
  displayTitle,
  avatarUrl,
  isSelectedThread = false,
  unreadCount = 0,
  threadMuted = false,
  onContextMenu,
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
  const [showDevices, setShowDevices] = useState(false);
  const [compactOpen, setCompactOpen] = useState(false);
  const [compactCoords, setCompactCoords] = useState<{ top: number; left: number } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const resolvedVariant: IncomingCallMinimizedVariant = variant ?? (inline ? "inline" : "sidebar");
  const isVideo = active.call_type === "DirectVideo";
  const badgeLabel = isVideo ? t("callIncomingVideoBadge") : t("callIncomingBadge");
  const callerLabel = displayTitle || active.partner_name || active.partner_id;
  const resolvedAvatar = avatarUrl || active.partner_avatar;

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

  useLayoutEffect(() => {
    if (!compactOpen) {
      setCompactCoords(null);
      return;
    }
    const updatePosition = () => {
      const anchor = containerRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      setCompactCoords({
        top: Math.min(vh - 180, Math.max(12, rect.top)),
        left: Math.min(vw - 252, Math.max(12, rect.right + 8)),
      });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [compactOpen]);

  useEffect(() => {
    if (!compactOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (containerRef.current?.contains(target) || portalRef.current?.contains(target)) {
        return;
      }
      setCompactOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown, true);
    return () => window.removeEventListener("mousedown", onPointerDown, true);
  }, [compactOpen]);

  if (mode === "minimized") {
    if (resolvedVariant === "sidebar-compact") {
      return (
        <div
          ref={containerRef}
          data-thread-row={active.partner_id}
          className="relative flex w-full flex-col items-center"
        >
          <button
            type="button"
            onClick={() => setCompactOpen((v) => !v)}
            onContextMenu={onContextMenu}
            title={`${callerLabel} · ${badgeLabel}`}
            aria-label={`${callerLabel} · ${badgeLabel}`}
            className={`flex w-full flex-col items-center gap-1 rounded-xl py-1.5 transition ${
              isSelectedThread ? "" : "hover-surface"
            }`}
            style={{
              background: isSelectedThread ? "var(--bg-active)" : "var(--accent-soft)",
              boxShadow: "inset 0 0 0 1px rgba(16, 185, 129, 0.45)",
            }}
          >
            <div className="relative">
              <div className="rounded-full ring-2 ring-emerald-400 animate-pulse">
                <ThreadAvatar
                  avatar={resolvedAvatar}
                  title={callerLabel}
                  kind="direct"
                  size="md"
                  userId={active.partner_id}
                />
              </div>
              <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white shadow">
                {isVideo ? <Video className="h-2.5 w-2.5" /> : <PhoneIncoming className="h-2.5 w-2.5" />}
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
          </button>

          {compactOpen &&
            compactCoords &&
            createPortal(
              <div
                ref={portalRef}
                onClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.stopPropagation()}
                className="fixed z-[95] w-60 space-y-2 rounded-xl p-3 text-xs shadow-2xl"
                style={{
                  top: `${compactCoords.top}px`,
                  left: `${compactCoords.left}px`,
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
              <div className="truncate font-semibold">{callerLabel}</div>
              <div className="flex items-center gap-1 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                <BellOff className="h-3 w-3 shrink-0" />
                <span className="truncate">{t("callIncomingSilenced")}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onAnswer(active.call_id)}
                  title={t("callAnswerBtn")}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2 font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  {isVideo ? <Video className="h-3.5 w-3.5" /> : <Phone className="h-3.5 w-3.5" />}
                  <span>{t("callAnswerBtn")}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onDecline(active.call_id)}
                  title={t("callDeclineBtn")}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-rose-600 text-white transition hover:bg-rose-500 disabled:opacity-50"
                >
                  <PhoneOff className="h-3.5 w-3.5" />
                </button>
                {onExpand && (
                  <button
                    type="button"
                    onClick={() => {
                      setCompactOpen(false);
                      onExpand();
                    }}
                    title={t("callIncomingExpandTitle")}
                    className="hover-menu inline-flex h-8 w-8 items-center justify-center rounded-lg"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>,
              document.body,
            )}
        </div>
      );
    }

    if (resolvedVariant === "sidebar") {
      const neutralBtnBg = isSelectedThread ? "rgba(0, 0, 0, 0.2)" : "var(--bg-surface)";
      const neutralBtnColor = isSelectedThread ? "var(--text-on-active)" : "var(--text-secondary)";

      return (
        <div
          data-testid="sidebar-incoming-call-card"
          data-thread-row={active.partner_id}
          role="region"
          aria-label={badgeLabel}
          onClick={() => onSelectThread?.(active.partner_id)}
          onContextMenu={onContextMenu}
          className={`thread-row-perf relative flex w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 text-left transition-colors ${
            isSelectedThread ? "" : "hover-surface"
          }`}
          style={{
            paddingBlock: "var(--row-py)",
            background: isSelectedThread ? "var(--bg-active)" : "var(--accent-soft)",
            boxShadow: isSelectedThread
              ? "inset 0 0 0 1px rgba(16, 185, 129, 0.5)"
              : "inset 0 0 0 1px rgba(16, 185, 129, 0.32)",
            color: isSelectedThread ? "var(--text-on-active)" : "var(--text-primary)",
          }}
        >
          <div className="relative shrink-0">
            <div className="rounded-full ring-2 ring-emerald-400/80 animate-pulse">
              <ThreadAvatar
                avatar={resolvedAvatar}
                title={callerLabel}
                kind="direct"
                size="md"
                userId={active.partner_id}
              />
            </div>
            <span
              className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full shadow"
              style={{ background: "var(--accent)", color: "var(--text-on-accent-strong)" }}
            >
              {isVideo ? <Video className="h-2.5 w-2.5" /> : <PhoneIncoming className="h-2.5 w-2.5" />}
            </span>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1.5">
              <span
                className="list-title-text truncate font-semibold"
                title={callerLabel}
                style={{
                  color: isSelectedThread ? "var(--text-on-active)" : "var(--list-title)",
                }}
              >
                {callerLabel}
              </span>
              <span
                className={`inline-flex shrink-0 items-center gap-1 text-[10.5px] font-semibold leading-none ${
                  isSelectedThread ? "rounded-full px-1.5 py-0.5" : ""
                }`}
                style={
                  isSelectedThread
                    ? { background: "rgba(16, 185, 129, 0.9)", color: "#ffffff" }
                    : { color: "#10b981" }
                }
              >
                <BellOff className="h-3 w-3 shrink-0" />
                <span>{badgeLabel}</span>
              </span>
            </div>

            <div
              className="mt-1.5 flex items-center gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                disabled={busy}
                onClick={() => onAnswer(active.call_id)}
                title={t("callAnswerBtn")}
                aria-label={t("callAnswerBtn")}
                className="inline-flex h-[26px] items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2 text-xs font-semibold text-white shadow transition hover:bg-emerald-500 disabled:opacity-50"
              >
                {isVideo ? <Video className="h-3.5 w-3.5" /> : <Phone className="h-3.5 w-3.5" />}
                <span>{t("callAnswerBtn")}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onDecline(active.call_id)}
                title={t("callDeclineBtn")}
                aria-label={t("callDeclineBtn")}
                className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg bg-rose-600 text-white shadow transition hover:bg-rose-500 disabled:opacity-50"
              >
                <PhoneOff className="h-3.5 w-3.5" />
              </button>
              <div className="ml-auto flex items-center gap-1">
                {onExpand && (
                  <button
                    type="button"
                    onClick={onExpand}
                    title={t("callIncomingExpandTitle")}
                    className="hover-menu inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg transition"
                    style={{ background: neutralBtnBg, color: neutralBtnColor }}
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                )}
                {onHideBar && (
                  <button
                    type="button"
                    onClick={() => onHideBar(active.call_id)}
                    title={t("callIncomingHideBarTitle")}
                    className="hover-menu inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg transition"
                    style={{ background: neutralBtnBg, color: neutralBtnColor }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        role="region"
        aria-label={badgeLabel}
        className="relative z-30 flex w-full shrink-0 items-center justify-between gap-2 px-3 py-1.5"
        style={{
          background: "var(--bg-sidebar)",
          borderBottom: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <button
          type="button"
          onClick={() => onSelectThread?.(active.partner_id)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left transition hover:opacity-85"
          title={callerLabel}
        >
          <div className="relative shrink-0">
            <ThreadAvatar
              avatar={active.partner_avatar}
              title={callerLabel}
              kind="direct"
              size="xs"
            />
          </div>
          <span className="truncate text-xs font-semibold">{callerLabel}</span>
          <span
            className="hidden items-center gap-1 truncate text-[11px] sm:inline-flex"
            style={{ color: "var(--text-secondary)" }}
          >
            <BellOff className="h-3 w-3 shrink-0 opacity-75" />
            <span>{t("callIncomingSilenced")}</span>
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => onAnswer(active.call_id)}
            title={t("callAnswerBtn")}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
          >
            {isVideo ? <Video className="h-3.5 w-3.5" /> : <Phone className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{t("callAnswerBtn")}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onDecline(active.call_id)}
            title={t("callDeclineBtn")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-rose-600 text-white transition hover:bg-rose-500 disabled:opacity-50"
          >
            <PhoneOff className="h-3.5 w-3.5" />
          </button>
          {onExpand && (
            <button
              type="button"
              onClick={onExpand}
              title={t("callIncomingExpandTitle")}
              className="hover-menu inline-flex h-7 w-7 items-center justify-center rounded-lg transition"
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
              className="hover-menu inline-flex h-7 w-7 items-center justify-center rounded-lg transition"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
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
