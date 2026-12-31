import { useEffect, useState } from "react";
import { Bot } from "lucide-react";
import {
  ArrowRightLeft,
  Check,
  Copy,
  ExternalLink,
  GripVertical,
  Loader2,
  MessageSquare,
  Pencil,
  PowerOff,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import type { AccountAccent } from "../../domain/parallel";
import type { ProfileRow } from "../../infrastructure/ipc/profiles";

export interface AccountStatusMeta {
  label: string;
  bg: string;
  fg: string;
  dot: string;
  offline: boolean;
}

function DashboardAccountAvatar({
  avatar,
  name,
  color,
}: {
  avatar: string;
  name: string;
  color: string;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [avatar]);
  const initial = Array.from((name || "?").trim())[0]?.toUpperCase() || "?";

  return (
    <span
      className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full text-sm font-bold text-white"
      style={{ background: color }}
    >
      <span>{initial}</span>
      {avatar && !broken && (
        <img
          src={avatar}
          alt={name}
          referrerPolicy="no-referrer"
          className="absolute inset-0 h-full w-full object-cover"
          onError={() => setBroken(true)}
        />
      )}
    </span>
  );
}

function ToggleSwitch({
  checked,
  disabled,
  busy,
  onChange,
  ariaLabel,
  testId,
}: {
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      data-testid={testId}
      disabled={disabled || busy}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-45"
      style={{
        background: checked ? "var(--accent)" : "var(--bg-stage)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-[2px]"
        }`}
        style={{ background: checked ? "var(--text-on-accent)" : "var(--text-secondary)" }}
      />
    </button>
  );
}

export interface AccountCardProps {
  row: ProfileRow;
  name: string;
  accent: AccountAccent;
  status: AccountStatusMeta;
  unread: number;
  draggable: boolean;
  isDragging: boolean;
  isDropTarget: boolean;
  isEditingLabel: boolean;
  labelDraft: string;
  copiedUid: boolean;
  busyKey: string | null;
  onDragStart: (e: React.DragEvent<HTMLElement>) => void;
  onDragOver: (e: React.DragEvent<HTMLElement>) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onCopyUid: () => void;
  onStartEditLabel: () => void;
  onChangeLabelDraft: (value: string) => void;
  onSaveLabel: () => void;
  onCancelEditLabel: () => void;
  onToggleBackground: (next: boolean) => void;
  onToggleMerged: (next: boolean) => void;
  onOpenChat: () => void;
  onOpenMainWindow: () => void;
  onOpenBotStudio?: () => void;
  onRequestSwitch: () => void;
  onRequestForget: () => void;
}

export function AccountCard({
  row,
  name,
  accent,
  status,
  unread,
  draggable,
  isDragging,
  isDropTarget,
  isEditingLabel,
  labelDraft,
  copiedUid,
  busyKey,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  onCopyUid,
  onStartEditLabel,
  onChangeLabelDraft,
  onSaveLabel,
  onCancelEditLabel,
  onToggleBackground,
  onToggleMerged,
  onOpenChat,
  onOpenMainWindow,
  onOpenBotStudio,
  onRequestSwitch,
  onRequestForget,
}: AccountCardProps) {
  const { t } = useI18n();
  const border = "1px solid var(--border-subtle)";
  const canOpenChat = row.signedIn && (row.active || row.background);
  const isBgBusy = busyKey === `bg:${row.key}`;
  const isMergeBusy = busyKey === `merge:${row.key}`;
  const isLabelBusy = busyKey === `label:${row.key}`;

  return (
    <article
      data-testid={`dashboard-card-${row.key}`}
      draggable={draggable && !isEditingLabel}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className="flex flex-col justify-between gap-4 rounded-2xl p-4 transition"
      style={{
        background: "var(--bg-surface)",
        border: isDropTarget
          ? "1.5px dashed var(--accent)"
          : row.active
            ? `1.5px solid ${accent.fg}`
            : border,
        opacity: isDragging ? 0.5 : 1,
      }}
    >
      {/* Top: Avatar + Identity + Status */}
      <div className="flex items-start gap-3">
        <div className="relative shrink-0">
          <span
            className="inline-flex rounded-full"
            style={{
              filter: status.offline ? "grayscale(0.75)" : undefined,
              opacity: status.offline ? 0.72 : 1,
              boxShadow: `0 0 0 2px ${accent.bg}`,
            }}
          >
            <DashboardAccountAvatar avatar={row.avatar} name={name} color={accent.fg} />
          </span>
          {status.offline ? (
            <span
              aria-hidden="true"
              className="absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full"
              style={{
                background: "#ea580c",
                color: "#ffffff",
                boxShadow: "0 0 0 2px var(--bg-surface)",
              }}
            >
              <PowerOff size={9} />
            </span>
          ) : (
            <span
              aria-hidden="true"
              className="absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full"
              style={{
                background: status.dot,
                boxShadow: "0 0 0 2px var(--bg-surface)",
              }}
            />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3
              className="min-w-0 flex-1 truncate text-sm font-semibold"
              style={{ color: "var(--text-primary)" }}
              title={name}
            >
              {name}
            </h3>
            {unread > 0 && (
              <span
                className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold tabular-nums"
                style={{ background: "#ef4444", color: "#ffffff" }}
              >
                {unread > 99 ? "99+" : unread}
              </span>
            )}
            {draggable && (
              <GripVertical
                size={14}
                className="shrink-0 cursor-grab opacity-45 hover:opacity-90"
                style={{ color: "var(--text-secondary)" }}
              />
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
              style={{ background: status.bg, color: status.fg }}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: status.dot }} />
              {status.label}
            </span>

            {row.uid && (
              <button
                type="button"
                onClick={onCopyUid}
                title={t("parallelCopyUid")}
                className="hover-menu inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] tabular-nums transition"
                style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}
              >
                <span>{copiedUid ? t("parallelUidCopied") : row.uid}</span>
                {copiedUid ? <Check size={10} /> : <Copy size={10} />}
              </button>
            )}
          </div>

          {/* Inline Editable Tag / Label */}
          <div className="mt-2">
            {isEditingLabel ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  onSaveLabel();
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="text"
                  autoFocus
                  maxLength={40}
                  value={labelDraft}
                  onChange={(e) => onChangeLabelDraft(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      onCancelEditLabel();
                    }
                  }}
                  placeholder={t("parallelLabelPlaceholder")}
                  className="min-w-0 flex-1 rounded-lg px-2.5 py-1 text-xs outline-none"
                  style={{
                    background: "var(--bg-input)",
                    color: "var(--text-primary)",
                    border: "1px solid var(--accent)",
                  }}
                />
                <button
                  type="submit"
                  disabled={isLabelBusy}
                  className="rounded-lg p-1.5"
                  style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                  aria-label={t("save")}
                >
                  {isLabelBusy ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                </button>
                <button
                  type="button"
                  onClick={onCancelEditLabel}
                  className="hover-menu rounded-lg p-1.5"
                  style={{ color: "var(--text-secondary)" }}
                  aria-label={t("cancel")}
                >
                  <X size={12} />
                </button>
              </form>
            ) : (
              <button
                type="button"
                data-testid={`dashboard-edit-label-${row.key}`}
                onClick={onStartEditLabel}
                title={t("parallelEditLabel")}
                className="hover-menu inline-flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] transition"
                style={
                  row.label
                    ? {
                        background: accent.bg,
                        color: accent.fg,
                        border: `1px solid ${accent.border}`,
                      }
                    : {
                        background: "var(--bg-sidebar)",
                        color: "var(--text-secondary)",
                        border: "1px dashed var(--border-subtle)",
                      }
                }
              >
                <Tag size={11} className="shrink-0" />
                <span className="truncate font-medium">
                  {row.label || t("parallelLabelPlaceholder")}
                </span>
                <Pencil size={10} className="shrink-0 opacity-75" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Settings Toggles */}
      <div
        className="space-y-2.5 rounded-xl px-3 py-2.5"
        style={{ background: "var(--bg-sidebar)", border }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: "var(--text-primary)" }}>
              <span>{t("parallelBackgroundToggle")}</span>
              {isBgBusy && <Loader2 size={11} className="animate-spin" style={{ color: "var(--accent)" }} />}
            </div>
            <p className="text-[10.5px] leading-snug" style={{ color: "var(--text-secondary)" }}>
              {t("parallelBackgroundToggleHint")}
            </p>
          </div>
          <ToggleSwitch
            checked={row.background}
            disabled={!row.signedIn}
            busy={isBgBusy}
            testId={`dashboard-bg-toggle-${row.key}`}
            ariaLabel={`${t("parallelBackgroundToggle")} · ${name}`}
            onChange={onToggleBackground}
          />
        </div>

        <div className="h-px w-full opacity-60" style={{ background: "var(--border-subtle)" }} />

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: "var(--text-primary)" }}>
              <span>{t("parallelIncludeMerged")}</span>
              {isMergeBusy && <Loader2 size={11} className="animate-spin" style={{ color: "var(--accent)" }} />}
            </div>
            <p className="text-[10.5px] leading-snug" style={{ color: "var(--text-secondary)" }}>
              {t("parallelIncludeMergedHint")}
            </p>
          </div>
          <ToggleSwitch
            checked={row.includeInMerged !== false}
            disabled={!row.signedIn}
            busy={isMergeBusy}
            testId={`dashboard-merge-toggle-${row.key}`}
            ariaLabel={`${t("parallelIncludeMerged")} · ${name}`}
            onChange={onToggleMerged}
          />
        </div>
      </div>

      {/* Action Footer */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={!canOpenChat}
          onClick={onOpenChat}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition hover:brightness-110 disabled:opacity-40"
          style={{
            background: canOpenChat ? "var(--accent)" : "var(--bg-sidebar)",
            color: canOpenChat ? "var(--text-on-accent)" : "var(--text-secondary)",
          }}
        >
          <MessageSquare size={13} />
          <span>{t("parallelOpenChat")}</span>
        </button>

        {row.active ? (
          <button
            type="button"
            onClick={onOpenMainWindow}
            className="hover-menu inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition"
            style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)", border }}
          >
            <ExternalLink size={13} />
            <span>{t("parallelOpenInMain")}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onRequestSwitch}
            className="hover-menu inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition"
            style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)", border }}
          >
            <ArrowRightLeft size={13} />
            <span>{t("parallelMakePrimary")}</span>
          </button>
        )}

        {onOpenBotStudio && (
          <button
            type="button"
            data-testid={`dashboard-bot-btn-${row.key}`}
            onClick={onOpenBotStudio}
            title="Cấu hình Trợ lý Bot AI cho tài khoản này"
            aria-label={`Trợ lý Bot AI · ${name}`}
            className="hover-menu grid h-8 w-8 shrink-0 place-items-center rounded-xl transition"
            style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}
          >
            <Bot size={14} />
          </button>
        )}

        {!row.active && !row.signedIn && !row.home && (
          <button
            type="button"
            onClick={onRequestForget}
            title={t("profilesForget")}
            aria-label={`${t("profilesForget")} ${name}`}
            className="hover-menu grid h-8 w-8 shrink-0 place-items-center rounded-xl transition"
            style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
    </article>
  );
}
