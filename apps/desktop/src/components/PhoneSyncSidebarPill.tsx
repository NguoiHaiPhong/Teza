import {
  AlertTriangle,
  CheckCircle2,
  FolderSearch,
  Loader2,
  Smartphone,
  Square,
  X,
  Zap,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { LocalMediaRelinkProgressDto, PhoneSyncStatusDto } from "../types";

interface Props {
  syncStatus: PhoneSyncStatusDto | null;
  relinkProgress: LocalMediaRelinkProgressDto | null;
  sawActiveSync: boolean;
  dismissedKey: string | null;
  onDismiss: (key: string) => void;
  onOpenModal: () => void;
  onCancelSync: () => void;
}

export function PhoneSyncSidebarPill({
  syncStatus,
  relinkProgress,
  sawActiveSync,
  dismissedKey,
  onDismiss,
  onOpenModal,
  onCancelSync,
}: Props) {
  const { t } = useI18n();

  const isSyncActive = Boolean(syncStatus?.active);
  const isRelinkActive = Boolean(relinkProgress && !relinkProgress.done);

  // 1. Active Phone Sync V2
  if (isSyncActive && syncStatus) {
    const phase = syncStatus.phase;
    const pct =
      syncStatus.conversations_total > 0
        ? Math.min(
            100,
            Math.round((syncStatus.conversations_done / syncStatus.conversations_total) * 100),
          )
        : 0;
    const title =
      phase === "waiting_confirm"
        ? t("phoneSyncPillWaiting")
        : phase === "paused_mobile_idle"
          ? t("phoneSyncPillPausedIdle")
          : phase === "reconnecting"
            ? t("phoneSyncPillReconnecting")
            : t("phoneSyncPillSyncing");

    return (
      <div
        className="shrink-0 px-2.5 py-2"
        style={{
          borderTop: "1px solid var(--border-subtle)",
          background: "var(--bg-sidebar)",
        }}
      >
        <div
          role="button"
          tabIndex={0}
          onClick={onOpenModal}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onOpenModal();
            }
          }}
          className="cursor-pointer space-y-1.5 rounded-xl px-2.5 py-2 text-xs transition hover:brightness-105"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              {phase === "waiting_confirm" ? (
                <Smartphone
                  className="h-3.5 w-3.5 shrink-0 animate-pulse"
                  style={{ color: "var(--accent)" }}
                />
              ) : (
                <Loader2
                  className="h-3.5 w-3.5 shrink-0 animate-spin"
                  style={{ color: "var(--accent)" }}
                />
              )}
              <span className="truncate">{title}</span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {syncStatus.conversations_total > 0 && (
                <span className="text-[11px] font-semibold" style={{ color: "var(--accent)" }}>
                  {pct}%
                </span>
              )}
              <button
                type="button"
                title={t("phoneSyncCancelBtn")}
                onClick={(e) => {
                  e.stopPropagation();
                  onCancelSync();
                }}
                className="flex h-5 w-5 items-center justify-center rounded-md transition hover:opacity-80"
                style={{
                  background: "var(--danger-bg)",
                  color: "var(--danger-text)",
                }}
              >
                <Square className="h-2.5 w-2.5" />
              </button>
            </div>
          </div>
          {syncStatus.conversations_total > 0 && (
            <div
              className="h-1 w-full overflow-hidden rounded-full"
              style={{ background: "var(--bg-sidebar)" }}
            >
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${Math.max(4, pct)}%`,
                  background: "var(--accent)",
                }}
              />
            </div>
          )}
          {syncStatus.conversations_total > 0 && (
            <div className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {syncStatus.conversations_done}/{syncStatus.conversations_total} • +
              {syncStatus.messages_imported} • {syncStatus.batches_done}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 2. Active Local Zalo PC Media Relink
  if (isRelinkActive && relinkProgress) {
    const pct =
      relinkProgress.total_messages > 0
        ? Math.min(
            100,
            Math.round((relinkProgress.checked_messages / relinkProgress.total_messages) * 100),
          )
        : 0;
    return (
      <div
        className="shrink-0 px-2.5 py-2"
        style={{
          borderTop: "1px solid var(--border-subtle)",
          background: "var(--bg-sidebar)",
        }}
      >
        <button
          type="button"
          onClick={onOpenModal}
          className="w-full space-y-1.5 rounded-xl px-2.5 py-2 text-left text-xs transition hover:brightness-105"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <FolderSearch
                className="h-3.5 w-3.5 shrink-0 animate-pulse"
                style={{ color: "var(--accent)" }}
              />
              <span className="truncate">{t("phoneSyncPillRelinking")}</span>
            </span>
            {relinkProgress.total_messages > 0 && (
              <span className="shrink-0 text-[11px] font-semibold" style={{ color: "var(--accent)" }}>
                {pct}%
              </span>
            )}
          </div>
          {relinkProgress.total_messages > 0 && (
            <div
              className="h-1 w-full overflow-hidden rounded-full"
              style={{ background: "var(--bg-sidebar)" }}
            >
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${Math.max(4, pct)}%`,
                  background: "var(--accent)",
                }}
              />
            </div>
          )}
          <div className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
            {relinkProgress.checked_messages}/{relinkProgress.total_messages} • +
            {relinkProgress.relinked}
          </div>
        </button>
      </div>
    );
  }

  // 3. Completed in this session
  if (sawActiveSync && syncStatus?.phase === "done") {
    const key = `done:${syncStatus.last_sync_ts ?? 0}`;
    if (dismissedKey !== key) {
      return (
        <div
          className="shrink-0 px-2.5 py-2"
          style={{
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--bg-sidebar)",
          }}
        >
          <div
            className="flex items-start justify-between gap-2 rounded-xl px-2.5 py-2 text-xs"
            style={{
              background: "rgba(16, 185, 129, 0.12)",
              border: "1px solid rgba(16, 185, 129, 0.28)",
            }}
          >
            <button
              type="button"
              onClick={onOpenModal}
              className="min-w-0 flex-1 space-y-0.5 text-left"
            >
              <div
                className="flex items-center gap-1.5 font-semibold"
                style={{ color: "var(--status-success-text, #34d399)" }}
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {t("phoneSyncPillDone", { imported: syncStatus.messages_imported })}
                </span>
              </div>
              <div className="truncate text-[11px] opacity-90" style={{ color: "var(--accent)" }}>
                {t("phoneSyncPillDoneRelinkLink")}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onDismiss(key)}
              aria-label={t("close")}
              className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md opacity-70 transition hover:opacity-100"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      );
    }
  }

  // 4. Error in this session
  if (sawActiveSync && syncStatus?.phase === "error" && syncStatus.error_message) {
    const key = `error:${syncStatus.error_message}`;
    if (dismissedKey !== key) {
      return (
        <div
          className="shrink-0 px-2.5 py-2"
          style={{
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--bg-sidebar)",
          }}
        >
          <div
            className="flex items-start justify-between gap-2 rounded-xl px-2.5 py-2 text-xs"
            style={{
              background: "var(--danger-bg)",
              color: "var(--danger-text)",
            }}
          >
            <button
              type="button"
              onClick={onOpenModal}
              className="min-w-0 flex-1 space-y-0.5 text-left"
            >
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t("phoneSyncPillError")}</span>
              </div>
              <div className="line-clamp-2 text-[11px] opacity-90">
                {syncStatus.error_message}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onDismiss(key)}
              aria-label={t("close")}
              className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md opacity-75 transition hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      );
    }
  }

  // 5. Fresh QR-login temp_key available (subtle invite pill if user closed the initial modal)
  if (syncStatus?.has_temp_key && syncStatus.phase === "idle") {
    const key = "fast_ready";
    if (dismissedKey !== key) {
      return (
        <div
          className="shrink-0 px-2.5 py-2"
          style={{
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--bg-sidebar)",
          }}
        >
          <div
            className="flex items-start justify-between gap-2 rounded-xl px-2.5 py-2 text-xs"
            style={{
              background: "rgba(16, 185, 129, 0.12)",
              border: "1px solid rgba(16, 185, 129, 0.28)",
            }}
          >
            <button
              type="button"
              onClick={onOpenModal}
              className="min-w-0 flex-1 space-y-0.5 text-left"
            >
              <div
                className="flex items-center gap-1.5 font-semibold"
                style={{ color: "var(--status-success-text, #34d399)" }}
              >
                <Zap className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t("phoneSyncPillFastReady")}</span>
              </div>
              <div className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {t("phoneSyncPillFastReadySub")}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onDismiss(key)}
              aria-label={t("close")}
              className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md opacity-70 transition hover:opacity-100"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      );
    }
  }

  return null;
}
