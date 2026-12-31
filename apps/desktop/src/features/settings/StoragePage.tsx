import {
    AlertTriangle, CheckCircle2, Download,
    ExternalLink,
    Eye, FileText,
    Film, FolderOpen, HardDrive, Image, Loader2, MessageSquare, Mic, RefreshCw,
    RotateCcw, Shield, Sparkles, Trash2
} from "lucide-react";
import { bridge } from "../../bridge";
import { useI18n } from "../../i18n";
import {
    RECALLED_DISPLAY_MODES
} from "../../utils/recalledDisplay";
import { ThreadAvatar } from "../../components/ThreadAvatar";

import { KlipyMediaLibraryCard } from "../../components/KlipyMediaLibraryCard";
import type { SettingsModalProps, CanonicalSettingsTab, ConfirmAction } from "./types";
import { SubTabBar, ToggleRow } from "./Controls";
import { formatStorageBytes } from "./formatStorageBytes";
import type { useStorageSettings } from "./useStorageSettings";

const STORAGE_QUOTA_OPTIONS: { mb: number; label: string | null }[] = [
  { mb: 500, label: "500 MB" },
  { mb: 1024, label: "1 GB" },
  { mb: 2048, label: "2 GB" },
  { mb: 4096, label: "4 GB" },
  { mb: 10240, label: "10 GB" },
  { mb: 0, label: null },
];

interface Props {
  getSubTab: (tab: CanonicalSettingsTab) => string;
  selectSubTab: (tab: CanonicalSettingsTab, subTab: string) => void;
  mountedRef: React.RefObject<boolean>;
  onRecalledDisplayModeChange: SettingsModalProps["onRecalledDisplayModeChange"];
  recalledDisplayMode: Exclude<SettingsModalProps["recalledDisplayMode"], undefined>;
  setConfirmAction: React.Dispatch<React.SetStateAction<ConfirmAction>>;
  confirmAction: ConfirmAction;
  onOpenMediaHub: SettingsModalProps["onOpenMediaHub"];
  onClose: SettingsModalProps["onClose"];
  state: ReturnType<typeof useStorageSettings>;
}

export function StoragePage({
  getSubTab, selectSubTab, mountedRef, onRecalledDisplayModeChange, recalledDisplayMode,
  setConfirmAction, confirmAction, onOpenMediaHub, onClose, state,
}: Props) {
  const {
    setStorageFeedback, storageFeedback, storageLoading, storageConfig, storageStats,
    keepRecalledMessages, keepRecalledSaving, setKeepRecalledMessages, setKeepRecalledSaving,
    storageBusy, handleRefreshStorageStats, storageClearing, handleClearMediaCache,
    storageQuotaPercent, threadStorageList, clearingThreadId, handleClearThreadLocalCache,
    handlePickVaultDir, storagePickingDir, handleOpenVaultDir, handleSaveStorageConfig,
    storagePickingAutoDlDir, handlePickAutoDownloadDir, handleOpenAutoDownloadDir,
  } = state;
  const { t } = useI18n();
  return (
    <>
      <SubTabBar
        activeId={getSubTab("storage")}
        onSelect={(id) => selectSubTab("storage", id)}
        items={[
          { id: "vault", label: t("subTabStorageVault"), icon: HardDrive },
          { id: "auto-download", label: t("subTabStorageAutoDownload"), icon: Download },
          { id: "by-thread", label: t("subTabStorageByThread"), icon: MessageSquare },
        ]}
      />
      <div className="space-y-4 p-5">
        <div className="space-y-1">
          <h4
            className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            <HardDrive className="h-3.5 w-3.5" />
            {t("storageHeading")}
          </h4>
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t("storageDesc")}
          </p>
        </div>

        {storageFeedback && (
          <div
            className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs"
            style={{
              background: storageFeedback.ok ? "rgba(16,185,129,0.12)" : "var(--danger-bg)",
              color: storageFeedback.ok ? "var(--status-success-text)" : "var(--danger-text)",
            }}
          >
            {storageFeedback.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>{storageFeedback.text}</span>
          </div>
        )}

        {storageLoading && !storageConfig && !storageStats ? (
          <div
            className="flex items-center justify-center gap-2 rounded-xl p-6 text-xs"
            style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
          >
            <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
            <span>{t("storageLoading")}</span>
          </div>
        ) : (
          <>
            {getSubTab("storage") === "vault" && (
              <div data-setting-id="storage-vault" className="space-y-4">
                <section data-setting-id="storage-keep-recalled" className="space-y-2">
            <h5
              className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t("storageKeepRecalledHeading")}
            </h5>
            <div
              className="flex items-start justify-between gap-3 rounded-xl p-3.5"
              style={{ background: "var(--bg-surface)" }}
            >
              <div className="min-w-0 space-y-1">
                <div className="text-[13px] font-medium">
                  {t("storageKeepRecalledTitle")}
                </div>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("storageKeepRecalledDesc")}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={keepRecalledMessages}
                disabled={keepRecalledSaving}
                onClick={() => {
                  if (keepRecalledSaving) return;
                  const next = !keepRecalledMessages;
                  setKeepRecalledMessages(next);
                  setKeepRecalledSaving(true);
                  setStorageFeedback(null);
                  void bridge
                    .setKeepRecalledMessages(next)
                    .then((saved) => {
                      if (!mountedRef.current) return;
                      setKeepRecalledMessages(saved);
                      setStorageFeedback({
                        ok: true,
                        text: saved
                          ? t("storageKeepRecalledSavedOn")
                          : t("storageKeepRecalledSavedOff"),
                      });
                    })
                    .catch((err) => {
                      if (!mountedRef.current) return;
                      setKeepRecalledMessages(!next);
                      setStorageFeedback({
                        ok: false,
                        text: err instanceof Error ? err.message : String(err),
                      });
                    })
                    .finally(() => {
                      if (mountedRef.current) setKeepRecalledSaving(false);
                    });
                }}
                className="relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:opacity-50"
                style={{
                  background: keepRecalledMessages
                    ? "var(--accent)"
                    : "var(--border-subtle)",
                }}
                title={
                  keepRecalledMessages
                    ? t("storageKeepRecalledTitle")
                    : t("storageKeepRecalledTitle")
                }
              >
                <span
                  className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition ${
                    keepRecalledMessages ? "translate-x-5.5" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>

            {onRecalledDisplayModeChange && (
              <div
                className="space-y-2.5 rounded-xl p-3.5"
                style={{ background: "var(--bg-surface)" }}
              >
                <div className="text-[13px] font-medium">
                  {t("recalledDisplayModeTitle")}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {RECALLED_DISPLAY_MODES.map((modeOpt) => {
                    const active = recalledDisplayMode === modeOpt;
                    const label =
                      modeOpt === "show"
                        ? t("recalledDisplayModeShow")
                        : modeOpt === "mask"
                          ? t("recalledDisplayModeMask")
                          : t("recalledDisplayModeHide");
                    return (
                      <button
                        key={modeOpt}
                        type="button"
                        onClick={() => onRecalledDisplayModeChange(modeOpt)}
                        className="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition"
                        style={{
                          background: active ? "var(--accent)" : "var(--bg-panel-solid)",
                          color: active
                            ? "var(--text-on-accent)"
                            : "var(--text-primary)",
                          border: `1px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {recalledDisplayMode === "show"
                    ? t("recalledDisplayModeShowDesc")
                    : recalledDisplayMode === "mask"
                      ? t("recalledDisplayModeMaskDesc")
                      : t("recalledDisplayModeHideDesc")}
                </p>
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h5
              className="text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("storageVaultUsage")}
            </h5>
            <div
              className="space-y-3 rounded-xl p-3.5"
              style={{ background: "var(--bg-surface)" }}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div
                    className="text-xs font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("storageTotalCached")}
                  </div>
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="text-xl font-bold tracking-tight">
                      {formatStorageBytes(storageStats?.total_bytes ?? 0)}
                    </span>
                    <span
                      className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                      }}
                    >
                      {t("storageObjectCount", {
                        count: storageStats?.object_count ?? 0,
                      })}
                    </span>
                  </div>
                  {(storageStats?.pinned_count ?? 0) > 0 && (
                    <div
                      className="text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("storagePinnedSummary", {
                        count: storageStats?.pinned_count ?? 0,
                        size: formatStorageBytes(storageStats?.pinned_bytes ?? 0),
                      })}
                    </div>
                  )}
                  {(storageStats?.protected_history_bytes ?? 0) > 0 && (
                    <div
                      className="text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("storageProtectedHistorySummary", {
                        size: formatStorageBytes(
                          storageStats?.protected_history_bytes ?? 0,
                        ),
                      })}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={storageBusy}
                    onClick={() => void handleRefreshStorageStats()}
                    title={t("storageRefreshStats")}
                    className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${storageLoading ? "animate-spin" : ""}`}
                    />
                    <span className="sr-only">{t("storageRefreshStats")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={storageBusy}
                    onClick={() => setConfirmAction({ kind: "clear_media_cache" })}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:opacity-90 disabled:opacity-50"
                    style={{
                      background: "var(--danger-bg)",
                      color: "var(--danger-text)",
                    }}
                  >
                    {storageClearing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {storageClearing
                        ? t("storageClearingCache")
                        : t("storageClearCache")}
                    </span>
                  </button>
                </div>
              </div>

              {confirmAction?.kind === "clear_media_cache" && (() => {
                const clearableCount = Math.max(
                  0,
                  (storageStats?.object_count ?? 0) - (storageStats?.pinned_count ?? 0),
                );
                const clearableBytes = Math.max(
                  0,
                  (storageStats?.total_bytes ?? 0) - (storageStats?.pinned_bytes ?? 0),
                );
                return (
                  <div
                    className="space-y-2 rounded-xl px-3 py-2.5 text-xs"
                    style={{
                      background: "var(--danger-bg)",
                      border: "1px solid rgba(239, 68, 68, 0.35)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <div
                      className="flex items-start gap-2 font-semibold"
                      style={{ color: "var(--danger-text)" }}
                    >
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{t("storageClearCacheConfirmTitle")}</span>
                    </div>
                    <p
                      className="leading-relaxed"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("storageClearCacheConfirmDesc", {
                        count: clearableCount,
                        size: formatStorageBytes(clearableBytes),
                      })}
                    </p>
                    <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
                      <button
                        type="button"
                        disabled={storageBusy}
                        onClick={() => setConfirmAction(null)}
                        className="hover-menu rounded-lg px-2.5 py-1 text-xs font-medium disabled:opacity-50"
                        style={{
                          background: "var(--bg-sidebar)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {t("cancel")}
                      </button>
                      <button
                        type="button"
                        disabled={storageBusy}
                        onClick={() => {
                          setConfirmAction(null);
                          void handleClearMediaCache();
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{t("storageClearCacheConfirmBtn")}</span>
                      </button>
                    </div>
                  </div>
                );
              })()}

              {storageQuotaPercent !== null && storageConfig && (
                <div className="space-y-1">
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full"
                    style={{ background: "var(--bg-sidebar)" }}
                  >
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${storageQuotaPercent}%`,
                        background:
                          storageQuotaPercent >= 90 ? "#f59e0b" : "var(--accent)",
                      }}
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                {(
                  [
                    {
                      id: "images",
                      label: t("storageBreakdownImages"),
                      bytes: storageStats?.image_bytes ?? 0,
                      icon: <Image className="h-3.5 w-3.5" />,
                    },
                    {
                      id: "videos",
                      label: t("storageBreakdownVideos"),
                      bytes: storageStats?.video_bytes ?? 0,
                      icon: <Film className="h-3.5 w-3.5" />,
                    },
                    {
                      id: "voice",
                      label: t("storageBreakdownVoice"),
                      bytes: storageStats?.voice_bytes ?? 0,
                      icon: <Mic className="h-3.5 w-3.5" />,
                    },
                    {
                      id: "files",
                      label: t("storageBreakdownFiles"),
                      bytes: storageStats?.file_bytes ?? 0,
                      icon: <FileText className="h-3.5 w-3.5" />,
                    },
                    {
                      id: "thumbs",
                      label: t("storageBreakdownThumbs"),
                      bytes: storageStats?.thumb_bytes ?? 0,
                      icon: <Eye className="h-3.5 w-3.5" />,
                    },
                  ] as const
                ).map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg px-2.5 py-2"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div
                      className="flex items-center gap-1 text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <span style={{ color: "var(--accent)" }}>{item.icon}</span>
                      <span className="truncate">{item.label}</span>
                    </div>
                    <div className="mt-0.5 truncate text-xs font-semibold">
                      {formatStorageBytes(item.bytes)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
              </div>
            )}

            {getSubTab("storage") === "by-thread" && (
              <section data-setting-id="storage-by-thread" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h5
                className="text-xs font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("storageByThreadHeading")}
              </h5>
              {onOpenMediaHub && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenMediaHub(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition hover:opacity-90"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent)",
                  }}
                >
                  <HardDrive className="h-3.5 w-3.5" />
                  <span>{t("storageOpenMediaHubBtn")}</span>
                </button>
              )}
            </div>
            <div
              className="space-y-2 rounded-xl p-3.5"
              style={{ background: "var(--bg-surface)" }}
            >
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                {t("storageByThreadDesc")}
              </p>
              {threadStorageList.length === 0 ? (
                <div
                  className="rounded-lg py-4 text-center text-xs"
                  style={{
                    background: "var(--bg-sidebar)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {t("storageByThreadEmpty")}
                </div>
              ) : (
                <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
                  {threadStorageList.map((row) => {
                    const isClearing = clearingThreadId === row.thread_id;
                    const parts: string[] = [];
                    if (row.image_bytes > 0) {
                      parts.push(`${t("storageBreakdownImages")}: ${formatStorageBytes(row.image_bytes)}`);
                    }
                    if (row.video_bytes > 0) {
                      parts.push(`${t("storageBreakdownVideos")}: ${formatStorageBytes(row.video_bytes)}`);
                    }
                    if (row.file_bytes > 0) {
                      parts.push(`${t("storageBreakdownFiles")}: ${formatStorageBytes(row.file_bytes)}`);
                    }
                    if (row.voice_bytes > 0) {
                      parts.push(`${t("storageBreakdownVoice")}: ${formatStorageBytes(row.voice_bytes)}`);
                    }
                    return (
                      <div
                        key={row.thread_id}
                        className="flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <button
                          type="button"
                          disabled={!onOpenMediaHub}
                          onClick={() => {
                            if (!onOpenMediaHub) return;
                            onClose();
                            onOpenMediaHub(row.thread_id);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
                        >
                          <ThreadAvatar
                            avatar={row.thread_avatar}
                            title={row.thread_title}
                            kind={row.thread_kind === "group" ? "group" : "direct"}
                            size="sm"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold">
                              {row.thread_title}
                            </div>
                              <div
                                className="truncate text-[11px]"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {parts.length > 0
                                  ? parts.join(" • ")
                                  : t("storageThreadFileCount", {
                                      count: row.object_count,
                                    })}
                              </div>
                            </div>
                          </button>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-xs font-bold tabular-nums">
                              {formatStorageBytes(row.total_bytes)}
                            </span>
                            {confirmAction?.kind === "clear_thread_cache" &&
                            confirmAction.threadId === row.thread_id ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={storageBusy || Boolean(clearingThreadId)}
                                  onClick={() => {
                                    setConfirmAction(null);
                                    void handleClearThreadLocalCache(row);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-500 disabled:opacity-45"
                                >
                                  <span>
                                    {t("storageThreadClearConfirmPrompt", {
                                      size: formatStorageBytes(row.total_bytes),
                                      count: row.object_count,
                                    })}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={storageBusy || Boolean(clearingThreadId)}
                                  onClick={() => setConfirmAction(null)}
                                  className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium disabled:opacity-45"
                                  style={{
                                    background: "var(--bg-surface)",
                                    color: "var(--text-primary)",
                                  }}
                                >
                                  {t("cancel")}
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={storageBusy || Boolean(clearingThreadId)}
                                onClick={() =>
                                  setConfirmAction({
                                    kind: "clear_thread_cache",
                                    threadId: row.thread_id,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition hover:opacity-90 disabled:opacity-45"
                                style={{
                                  background: "var(--danger-bg)",
                                  color: "var(--danger-text)",
                                }}
                              >
                                {isClearing ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3 w-3" />
                                )}
                                <span>{t("storageByThreadClearBtn")}</span>
                              </button>
                            )}
                          </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
            )}

            {getSubTab("storage") === "vault" && (
              <>
                <section className="space-y-2">
                  <h5
                    className="text-xs font-semibold uppercase tracking-wider"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("storageVaultFolderLabel")}
                  </h5>
            <div
              className="space-y-2.5 rounded-xl p-3.5"
              style={{ background: "var(--bg-surface)" }}
            >
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                {t("storageVaultFolderDesc")}
              </p>
              <div
                className="flex items-center justify-between gap-2 rounded-lg px-3 py-2"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <span
                  className="min-w-0 flex-1 truncate font-mono text-xs"
                  title={storageConfig?.active_vault_dir || ""}
                >
                  {storageConfig?.active_vault_dir || t("storageVaultDefaultPath")}
                </span>
                {!storageConfig?.custom_vault_dir && storageConfig?.active_vault_dir && (
                  <span
                    className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    {t("storageVaultDefaultPath")}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={storageBusy || !storageConfig}
                  onClick={() => void handlePickVaultDir()}
                  className="tf-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                >
                  {storagePickingDir ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderOpen className="h-3.5 w-3.5" />
                  )}
                  <span>{t("storagePickFolder")}</span>
                </button>
                <button
                  type="button"
                  disabled={storageBusy}
                  onClick={() => void handleOpenVaultDir()}
                  className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>{t("storageOpenFolder")}</span>
                </button>
                {storageConfig?.custom_vault_dir && (
                  <button
                    type="button"
                    disabled={storageBusy}
                    onClick={() =>
                      void handleSaveStorageConfig({ custom_vault_dir: null })
                    }
                    className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>{t("storageResetFolder")}</span>
                  </button>
                )}
              </div>
            </div>
          </section>

          <section className="space-y-2">
            <h5
              className="text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("storageQuotaLabel")}
            </h5>
            <div
              className="space-y-2.5 rounded-xl p-3.5"
              style={{ background: "var(--bg-surface)" }}
            >
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                {t("storageQuotaDesc")}
              </p>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                {STORAGE_QUOTA_OPTIONS.map((opt) => {
                  const active = (storageConfig?.quota_mb ?? 4096) === opt.mb;
                  return (
                    <button
                      key={opt.mb}
                      type="button"
                      disabled={storageBusy || !storageConfig}
                      onClick={() => void handleSaveStorageConfig({ quota_mb: opt.mb })}
                      className="rounded-lg px-2 py-2 text-xs font-semibold transition disabled:opacity-50"
                      style={{
                        background: active ? "var(--accent)" : "var(--bg-sidebar)",
                        color: active
                          ? "var(--text-on-accent)"
                          : "var(--text-secondary)",
                        border: active
                          ? "1px solid var(--accent)"
                          : "1px solid var(--border-subtle)",
                      }}
                    >
                      {opt.label ?? t("storageQuotaUnlimited")}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
              </>
            )}

            {getSubTab("storage") === "auto-download" && (
              <section data-setting-id="storage-auto-download" className="space-y-2">
            <h5
              className="text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("storageAutoDownloadSectionTitle")}
            </h5>
            <div
              className="space-y-2.5 rounded-xl p-2"
              style={{ background: "var(--bg-surface)" }}
            >
              <ToggleRow
                icon={<Download className="h-4 w-4" />}
                label={t("storageAutoDownloadLabel", {
                  mb: storageConfig?.auto_download_max_mb ?? 20,
                })}
                desc={t("storageAutoDownloadDesc")}
                checked={storageConfig?.auto_download_files ?? true}
                disabled={storageBusy || !storageConfig}
                onChange={(auto_download_files) =>
                  void handleSaveStorageConfig({ auto_download_files })
                }
              />
              {(storageConfig?.auto_download_files ?? true) && (
                <div
                  className="space-y-3 border-t px-3 pt-2.5 pb-1.5"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <div className="space-y-1.5">
                    <div
                      className="text-xs font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("storageAutoDownloadLimitLabel")}
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {[10, 20, 50, 100].map((mb) => {
                        const active =
                          (storageConfig?.auto_download_max_mb ?? 20) === mb;
                        return (
                          <button
                            key={mb}
                            type="button"
                            data-testid={`storage-autodl-limit-${mb}`}
                            disabled={storageBusy || !storageConfig}
                            onClick={() =>
                              void handleSaveStorageConfig({ auto_download_max_mb: mb })
                            }
                            className="rounded-lg px-2 py-1.5 text-xs font-semibold transition disabled:opacity-50"
                            style={{
                              background: active
                                ? "var(--accent)"
                                : "var(--bg-sidebar)",
                              color: active
                                ? "var(--text-on-accent)"
                                : "var(--text-secondary)",
                              border: active
                                ? "1px solid var(--accent)"
                                : "1px solid var(--border-subtle)",
                            }}
                          >
                            {mb} MB
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div
                      className="text-xs font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("storageAutoDownloadFolderLabel")}
                    </div>
                    <div
                      className="flex flex-wrap items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <span
                        className="selectable-text min-w-0 flex-1 break-all font-mono text-[11.5px]"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {storageConfig?.active_auto_download_dir || "—"}
                      </span>
                      {!storageConfig?.auto_download_dir && (
                        <span
                          className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium"
                          style={{
                            background: "var(--accent-soft)",
                            color: "var(--accent)",
                          }}
                        >
                          {t("storageAutoDownloadDefaultPath")}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={
                          storageBusy || storagePickingAutoDlDir || !storageConfig
                        }
                        onClick={() => void handlePickAutoDownloadDir()}
                        className="tf-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                      >
                        {storagePickingAutoDlDir ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FolderOpen className="h-3.5 w-3.5" />
                        )}
                        <span>{t("storagePickFolder")}</span>
                      </button>
                      <button
                        type="button"
                        disabled={storageBusy}
                        onClick={() => void handleOpenAutoDownloadDir()}
                        className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>{t("storageOpenFolder")}</span>
                      </button>
                      {storageConfig?.auto_download_dir && (
                        <button
                          type="button"
                          disabled={storageBusy}
                          onClick={() =>
                            void handleSaveStorageConfig({ auto_download_dir: null })
                          }
                          className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>{t("storageResetFolder")}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
              <div
                className="mx-2 mb-1 flex items-center gap-2 rounded-lg px-2.5 py-2 text-[11.5px]"
                style={{
                  background: "var(--bg-sidebar)",
                  color: "var(--text-secondary)",
                }}
              >
                <Shield
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span>{t("storageAutoDownloadSecurityNote")}</span>
              </div>
            </div>
          </section>
            )}

            {getSubTab("storage") === "vault" && (
              <section className="space-y-2">
                <div data-setting-id="storage-klipy">
                  <KlipyMediaLibraryCard />
                </div>
                <div
                  className="space-y-1 rounded-xl p-2"
                  style={{ background: "var(--bg-surface)" }}
                >
                  <ToggleRow
                    icon={<Shield className="h-4 w-4" />}
                    label={t("storageEncryptLabel")}
                desc={t("storageEncryptDesc")}
                checked={storageConfig?.encrypt_at_rest ?? true}
                disabled={storageBusy || !storageConfig}
                onChange={(encrypt_at_rest) =>
                  void handleSaveStorageConfig({ encrypt_at_rest })
                }
              />
              <div
                className="border-t px-3 pt-2.5 pb-1 text-xs font-semibold uppercase tracking-wider"
                style={{
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                {t("storageAutoCacheLabel")}
              </div>
              <ToggleRow
                icon={<Image className="h-4 w-4" />}
                label={t("storageAutoCacheImages")}
                checked={storageConfig?.auto_cache_images ?? true}
                disabled={storageBusy || !storageConfig}
                onChange={(auto_cache_images) =>
                  void handleSaveStorageConfig({ auto_cache_images })
                }
              />
              <ToggleRow
                icon={<Mic className="h-4 w-4" />}
                label={t("storageAutoCacheVoice")}
                checked={storageConfig?.auto_cache_voice ?? true}
                disabled={storageBusy || !storageConfig}
                onChange={(auto_cache_voice) =>
                  void handleSaveStorageConfig({ auto_cache_voice })
                }
              />
              <ToggleRow
                icon={<Film className="h-4 w-4" />}
                label={t("storageAutoCacheVideoFiles")}
                checked={storageConfig?.auto_cache_video_files ?? false}
                disabled={storageBusy || !storageConfig}
                onChange={(auto_cache_video_files) =>
                  void handleSaveStorageConfig({ auto_cache_video_files })
                }
              />
              <div
                className="mx-2 mb-1 flex items-center gap-2 rounded-lg px-2.5 py-2 text-[11.5px]"
                style={{
                  background: "var(--bg-sidebar)",
                  color: "var(--text-secondary)",
                }}
              >
                <Sparkles
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span>{t("storageNoFileCapNote")}</span>
              </div>
            </div>
          </section>
            )}
          </>
        )}
      </div>
    </>
  );
}
