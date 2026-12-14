import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudDownload,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  HardDriveDownload,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Shield,
  Smartphone,
  Square,
  X,
  Zap,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type {
  ConnectionStatus,
  DetectedZaloMediaDirDto,
  LocalMediaRelinkProgressDto,
  PhoneSyncStatusDto,
  PhotoSyncCoverageDto,
  RecentMediaCacheStatusDto,
} from "../types";

function formatShortBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatQuotaMb(mb: number): string {
  if (mb >= 1024 && mb % 1024 === 0) return `${mb / 1024} GB`;
  return `${mb} MB`;
}

interface Props {
  connStatus: ConnectionStatus;
  initialSyncStatus?: PhoneSyncStatusDto | null;
  initialRelinkProgress?: LocalMediaRelinkProgressDto | null;
  onStorageStatsChanged?: () => void;
}

export default function PhoneHistorySyncPanel({
  connStatus,
  initialSyncStatus = null,
  initialRelinkProgress = null,
  onStorageStatsChanged,
}: Props) {
  const { t } = useI18n();
  const mountedRef = useRef(true);
  const receivedLiveStatusRef = useRef(false);
  const syncActionInFlightRef = useRef(false);
  const relinkInvokeInFlightRef = useRef(false);
  const prevInitialSyncRef = useRef(initialSyncStatus);
  const prevInitialRelinkRef = useRef(initialRelinkProgress);
  const lastNotifiedRelinkKeyRef = useRef<string | null>(null);
  const onStorageStatsChangedRef = useRef(onStorageStatsChanged);
  onStorageStatsChangedRef.current = onStorageStatsChanged;
  const relinkCardRef = useRef<HTMLDivElement | null>(null);

  // Card 1: Phone-to-PC Message Sync V2 state
  const [syncStatus, setSyncStatus] = useState<PhoneSyncStatusDto | null>(initialSyncStatus);
  const [syncScope, setSyncScope] = useState<"all" | "recent100" | "recent10">("all");
  const [syncStartingMode, setSyncStartingMode] = useState<null | "resume" | "restart">(null);
  const isSyncStarting = syncStartingMode !== null;
  const [syncLocalErr, setSyncLocalErr] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Card 2: Auto-detected Local Zalo PC Media Relinker state
  const [detectedDirs, setDetectedDirs] = useState<DetectedZaloMediaDirDto[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [scanningDirs, setScanningDirs] = useState(false);
  const [relinking, setRelinking] = useState(() =>
    Boolean(initialRelinkProgress && !initialRelinkProgress.done),
  );
  const [relinkCancelling, setRelinkCancelling] = useState(false);
  const [relinkProgress, setRelinkProgress] = useState<LocalMediaRelinkProgressDto | null>(
    initialRelinkProgress,
  );
  const [relinkErr, setRelinkErr] = useState<string | null>(null);

  // Card 1.5: Photo Sync Coverage & Background Recent (<14d) Photo Rescue state
  const [photoCoverage, setPhotoCoverage] = useState<PhotoSyncCoverageDto | null>(null);
  const [loadingCoverage, setLoadingCoverage] = useState(false);
  const [recentCache, setRecentCache] = useState<RecentMediaCacheStatusDto | null>(null);
  const [recentCacheActionBusy, setRecentCacheActionBusy] = useState(false);
  const [quotaBumping, setQuotaBumping] = useState(false);

  const loadPhotoCoverage = useCallback(async () => {
    setLoadingCoverage(true);
    try {
      const cov = await bridge.phoneSyncGetPhotoCoverage();
      if (mountedRef.current) {
        setPhotoCoverage(cov);
      }
    } catch {
      // ignore transient store read error
    } finally {
      if (mountedRef.current) {
        setLoadingCoverage(false);
      }
    }
  }, []);

  const notifyRelinkStorageChangedOnce = useCallback(
    (prog: LocalMediaRelinkProgressDto) => {
      if (!prog.done) return;
      const key = `${prog.scanned_files}:${prog.checked_messages}:${prog.total_messages}:${prog.relinked}:${prog.already_cached}:${prog.skipped_unmatched}:${prog.cancelled ? 1 : 0}`;
      if (lastNotifiedRelinkKeyRef.current === key) return;
      lastNotifiedRelinkKeyRef.current = key;
      void loadPhotoCoverage();
      if (prog.relinked > 0) {
        onStorageStatsChangedRef.current?.();
      }
    },
    [loadPhotoCoverage],
  );

  useEffect(() => {
    if (prevInitialSyncRef.current === initialSyncStatus) return;
    prevInitialSyncRef.current = initialSyncStatus;
    if (!initialSyncStatus) return;
    receivedLiveStatusRef.current = true;
    setSyncStatus(initialSyncStatus);
    setSyncLocalErr(null);
  }, [initialSyncStatus]);

  useEffect(() => {
    if (prevInitialRelinkRef.current === initialRelinkProgress) return;
    prevInitialRelinkRef.current = initialRelinkProgress;
    if (!initialRelinkProgress || relinkInvokeInFlightRef.current) return;
    setRelinkProgress(initialRelinkProgress);
    setRelinking(!initialRelinkProgress.done);
    notifyRelinkStorageChangedOnce(initialRelinkProgress);
  }, [initialRelinkProgress, notifyRelinkStorageChangedOnce]);

  const loadDetectedDirs = useCallback(async () => {
    setScanningDirs(true);
    setRelinkErr(null);
    try {
      const dirs = await bridge.phoneSyncDetectMediaDirs();
      if (!mountedRef.current) return;
      setDetectedDirs((prev) => {
        const customDirs = prev.filter((d) => d.kind === "custom");
        const seen = new Set(dirs.map((d) => d.path.toLowerCase()));
        const merged = [...dirs];
        for (const c of customDirs) {
          if (!seen.has(c.path.toLowerCase())) {
            merged.push(c);
          }
        }
        return merged;
      });
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        for (const d of dirs) {
          next.add(d.path);
        }
        return next;
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setRelinkErr(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) {
        setScanningDirs(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    receivedLiveStatusRef.current = false;
    let cancelled = false;
    let unlistenSync: (() => void) | null = null;
    let unlistenRelink: (() => void) | null = null;
    let unlistenRecentCache: (() => void) | null = null;

    void bridge
      .phoneSyncGetStatus()
      .then((st) => {
        if (!cancelled && mountedRef.current && !receivedLiveStatusRef.current) {
          setSyncStatus(st);
        }
      })
      .catch(() => {});

    void bridge
      .phoneSyncRecentMediaCacheStatus()
      .then((st) => {
        if (!cancelled && mountedRef.current) {
          setRecentCache(st);
        }
      })
      .catch(() => {});

    void bridge
      .onPhoneSyncStatus((st) => {
        if (!cancelled && mountedRef.current) {
          receivedLiveStatusRef.current = true;
          setSyncStatus(st);
          setSyncLocalErr(null);
          if (!st.active && st.phase === "done") {
            void loadPhotoCoverage();
          }
        }
      })
      .then((unsub) => {
        if (!cancelled && mountedRef.current) {
          unlistenSync = unsub;
        } else {
          unsub();
        }
      })
      .catch(() => {});

    void bridge
      .onRecentMediaCacheStatus((st) => {
        if (!cancelled && mountedRef.current) {
          setRecentCache(st);
          if (!st.active && (st.phase === "done" || st.phase === "paused_quota" || st.phase === "cancelled")) {
            void loadPhotoCoverage();
            if (st.cached > 0) {
              onStorageStatsChangedRef.current?.();
            }
          }
        }
      })
      .then((unsub) => {
        if (!cancelled && mountedRef.current) {
          unlistenRecentCache = unsub;
        } else {
          unsub();
        }
      })
      .catch(() => {});

    void bridge
      .onPhoneRelinkProgress((prog) => {
        if (!cancelled && mountedRef.current) {
          setRelinkProgress(prog);
          setRelinking(!prog.done);
          if (prog.done) {
            setRelinkCancelling(false);
          }
          if (prog.done && !relinkInvokeInFlightRef.current) {
            notifyRelinkStorageChangedOnce(prog);
          }
        }
      })
      .then((unsub) => {
        if (!cancelled && mountedRef.current) {
          unlistenRelink = unsub;
        } else {
          unsub();
        }
      })
      .catch(() => {});

    void loadDetectedDirs();
    void loadPhotoCoverage();

    return () => {
      cancelled = true;
      mountedRef.current = false;
      unlistenSync?.();
      unlistenRelink?.();
      unlistenRecentCache?.();
    };
  }, [loadDetectedDirs, loadPhotoCoverage, notifyRelinkStorageChangedOnce]);

  const handleStartPhoneSync = async (resume = false) => {
    if (syncActionInFlightRef.current) return;
    syncActionInFlightRef.current = true;
    receivedLiveStatusRef.current = true;
    setSyncStartingMode(resume ? "resume" : "restart");
    setSyncLocalErr(null);
    try {
      const opts = resume
        ? { resume: true }
        : syncScope === "recent10"
          ? { max_conversations: 10, resume: false }
          : syncScope === "recent100"
            ? { max_conversations: 100, resume: false }
            : { resume: false };
      const st = await bridge.phoneSyncStart(opts);
      if (mountedRef.current) {
        setSyncStatus(st);
      }
    } catch (err) {
      if (mountedRef.current) {
        setSyncLocalErr(err instanceof Error ? err.message : String(err));
      }
    } finally {
      syncActionInFlightRef.current = false;
      if (mountedRef.current) {
        setSyncStartingMode(null);
      }
    }
  };

  const handleCancelPhoneSync = async () => {
    receivedLiveStatusRef.current = true;
    setSyncLocalErr(null);
    try {
      const st = await bridge.phoneSyncCancel();
      if (mountedRef.current) {
        setSyncStatus(st);
      }
    } catch (err) {
      if (mountedRef.current) {
        setSyncLocalErr(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const toggleDirSelected = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const handleAddCustomDir = async () => {
    setRelinkErr(null);
    try {
      const picked = await bridge.phoneSyncPickMediaDir();
      if (!picked || !mountedRef.current) return;
      const lower = picked.toLowerCase();
      setDetectedDirs((prev) => {
        if (prev.some((d) => d.path.toLowerCase() === lower)) {
          return prev;
        }
        return [
          ...prev,
          {
            path: picked,
            kind: "custom",
            label: picked.split(/[\\/]/).filter(Boolean).pop() || picked,
            estimated_files: 0,
          },
        ];
      });
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        next.add(picked);
        return next;
      });
    } catch (err) {
      if (mountedRef.current) {
        setRelinkErr(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleRemoveCustomDir = (path: string) => {
    setDetectedDirs((prev) => prev.filter((d) => !(d.kind === "custom" && d.path === path)));
    setSelectedPaths((prev) => {
      if (!prev.has(path)) return prev;
      const next = new Set(prev);
      next.delete(path);
      return next;
    });
  };

  const handleRunRelink = async () => {
    if (relinking || relinkInvokeInFlightRef.current) return;
    const dirs = Array.from(selectedPaths);
    if (dirs.length === 0) return;
    relinkInvokeInFlightRef.current = true;
    lastNotifiedRelinkKeyRef.current = null;
    setRelinking(true);
    setRelinkCancelling(false);
    setRelinkErr(null);
    setRelinkProgress(null);
    try {
      const finalProg = await bridge.phoneSyncRelinkLocalMedia(dirs);
      if (mountedRef.current) {
        setRelinkProgress(finalProg);
        notifyRelinkStorageChangedOnce(finalProg);
      }
    } catch (err) {
      if (mountedRef.current) {
        setRelinkErr(err instanceof Error ? err.message : String(err));
      }
    } finally {
      relinkInvokeInFlightRef.current = false;
      if (mountedRef.current) {
        setRelinking(false);
        setRelinkCancelling(false);
      }
    }
  };

  const handleCancelRelink = async () => {
    if (!relinking || relinkCancelling) return;
    setRelinkCancelling(true);
    try {
      await bridge.phoneSyncCancelRelink();
    } catch {
      if (mountedRef.current) {
        setRelinkCancelling(false);
      }
    }
  };

  const handleStartRecentCache = async () => {
    if (recentCacheActionBusy || recentCache?.active) return;
    setRecentCacheActionBusy(true);
    try {
      const st = await bridge.phoneSyncStartRecentMediaCache();
      if (mountedRef.current) {
        setRecentCache(st);
      }
    } catch (err) {
      if (mountedRef.current) {
        setSyncLocalErr(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setRecentCacheActionBusy(false);
      }
    }
  };

  const handleCancelRecentCache = async () => {
    if (recentCacheActionBusy) return;
    setRecentCacheActionBusy(true);
    try {
      const st = await bridge.phoneSyncCancelRecentMediaCache();
      if (mountedRef.current) {
        setRecentCache(st);
      }
    } catch {
      // ignore
    } finally {
      if (mountedRef.current) {
        setRecentCacheActionBusy(false);
      }
    }
  };

  const handleBumpVaultQuota = async (nextQuotaMb: number) => {
    if (quotaBumping) return;
    setQuotaBumping(true);
    try {
      const cur = await bridge.mediaGetConfig();
      await bridge.mediaSaveConfig({ ...cur, quota_mb: nextQuotaMb });
      if (!mountedRef.current) return;
      onStorageStatsChangedRef.current?.();
      await loadPhotoCoverage();
      if (recentCache?.paused_quota && isOnline) {
        const st = await bridge.phoneSyncStartRecentMediaCache();
        if (mountedRef.current) {
          setRecentCache(st);
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        setRelinkErr(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setQuotaBumping(false);
      }
    }
  };

  const isSyncActive = Boolean(syncStatus?.active);
  const phase = syncStatus?.phase ?? "idle";
  const isOnline = connStatus === "connected";
  const resumeDone = syncStatus?.resume_available_done ?? 0;
  const resumeTotal = syncStatus?.resume_available_total ?? 0;
  const hasResumeCheckpoint = !isSyncActive && resumeDone > 0 && resumeTotal > resumeDone;
  const resumeRemaining = Math.max(0, resumeTotal - resumeDone);

  useEffect(() => {
    if (!isSyncActive) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isSyncActive]);

  const formatElapsed = (ms: number | null | undefined): string | null => {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
    const totalSec = Math.floor(ms / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}m ${secs}s`;
  };

  const liveElapsedMs =
    isSyncActive && syncStatus?.started_at_ms
      ? Math.max(0, nowMs - syncStatus.started_at_ms)
      : null;
  const doneElapsedMs = syncStatus?.elapsed_ms ?? null;
  const doneTotalMsgs =
    (syncStatus?.messages_imported ?? 0) + (syncStatus?.messages_skipped ?? 0);
  const doneSpeedPerSec =
    doneElapsedMs && doneElapsedMs >= 100 && doneTotalMsgs > 0
      ? Math.round((doneTotalMsgs * 1000) / doneElapsedMs)
      : null;

  const pct =
    syncStatus && syncStatus.conversations_total > 0
      ? Math.min(
          100,
          Math.round((syncStatus.conversations_done / syncStatus.conversations_total) * 100),
        )
      : 0;
  const relinkPct =
    relinkProgress && relinkProgress.total_messages > 0
      ? Math.min(
          100,
          Math.round((relinkProgress.checked_messages / relinkProgress.total_messages) * 100),
        )
      : 0;

  const totalMedia = photoCoverage ? (photoCoverage.total_media ?? photoCoverage.total_photos) : 0;
  const cachedLocalMedia = photoCoverage
    ? (photoCoverage.cached_local_media ?? photoCoverage.cached_local_photos)
    : 0;
  const recentUncachedMedia = photoCoverage
    ? (photoCoverage.recent_uncached_media ?? photoCoverage.recent_uncached_photos)
    : 0;
  const cloudAliveUncachedMedia = photoCoverage?.cloud_alive_uncached_media ?? 0;
  const downloadableLiveMedia = recentUncachedMedia + cloudAliveUncachedMedia;
  const olderExpiredUncachedMedia = photoCoverage
    ? (photoCoverage.older_expired_uncached_media ?? photoCoverage.older_uncached_photos)
    : 0;
  const cloudBackedMedia = photoCoverage
    ? (photoCoverage.cloud_backed_media ?? photoCoverage.cloud_backed_photos)
    : 0;
  const protectedHistoryBytes = photoCoverage?.protected_history_bytes ?? 0;
  const managedCacheBytes = photoCoverage
    ? (photoCoverage.evictable_cache_bytes ??
        Math.max(0, photoCoverage.vault_used_bytes - protectedHistoryBytes))
    : 0;
  const skippedTooLarge = recentCache?.skipped_too_large ?? 0;

  return (
    <div className="space-y-3">
      {/* Card 1: Phone-to-PC Message Sync V2 */}
      <div
        className="space-y-3 rounded-xl p-3.5"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Smartphone className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span className="text-[13px] font-medium">{t("phoneSyncTitle")}</span>
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <Shield className="h-3 w-3" />
              {t("phoneSyncE2eeBadge")}
            </span>
            {syncStatus?.has_temp_key && (
              <span
                className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold"
                style={{ color: "var(--status-success-text, #34d399)" }}
              >
                <Zap className="h-3 w-3" />
                {t("phoneSyncFastBadge")}
              </span>
            )}
          </div>
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t("phoneSyncDesc")}
          </p>
        </div>

        {/* Scope & Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <label
              htmlFor="teza-phone-sync-scope"
              className="text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("phoneSyncScopeLabel")}
            </label>
            <select
              id="teza-phone-sync-scope"
              value={syncScope}
              disabled={isSyncActive || isSyncStarting || hasResumeCheckpoint}
              title={hasResumeCheckpoint ? t("phoneSyncScopeLockedResumeNote") : undefined}
              onChange={(e) => {
                const v = e.target.value;
                setSyncScope(v === "recent10" || v === "recent100" ? v : "all");
              }}
              className="rounded-lg px-2.5 py-1 text-xs font-medium outline-none disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <option value="all">{t("phoneSyncScopeAll")}</option>
              <option value="recent100">{t("phoneSyncScopeRecent100")}</option>
              <option value="recent10">{t("phoneSyncScopeRecent10")}</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isSyncActive ? (
              <>
                {hasResumeCheckpoint && (
                  <button
                    type="button"
                    data-testid="phone-sync-resume-btn"
                    disabled={!isOnline || isSyncStarting}
                    onClick={() => void handleStartPhoneSync(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium shadow-xs transition hover:opacity-90 disabled:opacity-50"
                    style={{
                      background: "var(--accent)",
                      color: "var(--text-on-accent)",
                    }}
                  >
                    {syncStartingMode === "resume" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <HardDriveDownload className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {syncStartingMode === "resume"
                        ? t("phoneSyncStartingBtn")
                        : t("phoneSyncResumeBtn", { done: resumeDone, total: resumeTotal })}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="phone-sync-start-btn"
                  disabled={!isOnline || isSyncStarting}
                  onClick={() => void handleStartPhoneSync(false)}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium shadow-xs transition hover:opacity-90 disabled:opacity-50"
                  style={
                    hasResumeCheckpoint
                      ? {
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }
                      : {
                          background: "var(--accent)",
                          color: "var(--text-on-accent)",
                        }
                  }
                >
                  {syncStartingMode === "restart" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : hasResumeCheckpoint ? (
                    <RefreshCw className="h-3.5 w-3.5" />
                  ) : (
                    <HardDriveDownload className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {syncStartingMode === "restart"
                      ? t("phoneSyncStartingBtn")
                      : hasResumeCheckpoint
                        ? t("phoneSyncRestartBtn")
                        : t("phoneSyncStartBtn")}
                  </span>
                </button>
              </>
            ) : (
              <button
                type="button"
                data-testid="phone-sync-cancel-btn"
                onClick={() => void handleCancelPhoneSync()}
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:opacity-85"
                style={{
                  background: "var(--danger-bg)",
                  color: "var(--danger-text)",
                }}
              >
                <Square className="h-3 w-3" />
                <span>{t("phoneSyncCancelBtn")}</span>
              </button>
            )}
          </div>
        </div>

        {hasResumeCheckpoint && (
          <div
            className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs"
            style={{
              background: "var(--accent-soft)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <HardDriveDownload
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <div className="space-y-0.5">
              <div>
                {t("phoneSyncResumeNotice", {
                  done: resumeDone,
                  total: resumeTotal,
                  remaining: resumeRemaining,
                })}
              </div>
              <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {t("phoneSyncScopeLockedResumeNote")}
              </div>
            </div>
          </div>
        )}

        {!isOnline && !isSyncActive && (
          <div
            className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs"
            style={{
              background: "var(--bg-sidebar)",
              color: "var(--text-secondary)",
            }}
          >
            <AlertTriangle
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: "var(--status-warn-text)" }}
            />
            <span>{t("phoneSyncOfflineNote")}</span>
          </div>
        )}

        {/* Waiting for mobile confirmation */}
        {isSyncActive && phase === "waiting_confirm" && (
          <div
            className="flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-xs"
            style={{
              background: "var(--accent-soft)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <Smartphone
              className="mt-0.5 h-4 w-4 shrink-0 animate-pulse"
              style={{ color: "var(--accent)" }}
            />
            <div className="space-y-0.5">
              <div className="font-semibold">{t("phoneSyncWaitingConfirmTitle")}</div>
              <div style={{ color: "var(--text-secondary)" }}>
                {t("phoneSyncWaitingConfirmDesc")}
              </div>
            </div>
          </div>
        )}

        {/* Mobile idle wake-up notice */}
        {isSyncActive && phase === "paused_mobile_idle" && (
          <div
            className="flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-xs"
            style={{
              background: "rgba(245, 158, 11, 0.12)",
              color: "var(--status-warn-text)",
            }}
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-0.5">
              <div className="font-semibold">{t("phoneSyncPausedIdleTitle")}</div>
              <div className="opacity-90">{t("phoneSyncPausedIdleDesc")}</div>
            </div>
          </div>
        )}

        {/* Active sync progress */}
        {isSyncActive &&
          (phase === "requesting" ||
            phase === "syncing_conversations" ||
            phase === "syncing_messages" ||
            phase === "reconnecting") && (
            <div
              className="space-y-2 rounded-xl px-3 py-2.5 text-xs"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-medium">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
                  {phase === "reconnecting"
                    ? t("phoneSyncPhaseReconnecting")
                    : phase === "syncing_messages"
                      ? t("phoneSyncPhaseMessages")
                      : phase === "syncing_conversations"
                        ? t("phoneSyncPhaseConversations")
                        : t("phoneSyncStartingBtn")}
                </span>
                {syncStatus && syncStatus.conversations_total > 0 && (
                  <span className="font-semibold" style={{ color: "var(--accent)" }}>
                    {pct}%
                  </span>
                )}
              </div>
              {syncStatus && syncStatus.conversations_total > 0 && (
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full"
                  style={{ background: "var(--bg-surface)" }}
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
              {syncStatus && (
                <div className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                  {t("phoneSyncProgressStats", {
                    convsDone: syncStatus.conversations_done,
                    convsTotal: syncStatus.conversations_total,
                    imported: syncStatus.messages_imported,
                    skipped: syncStatus.messages_skipped,
                    batches: syncStatus.batches_done,
                  })}
                  {liveElapsedMs !== null && formatElapsed(liveElapsedMs)
                    ? ` • ${formatElapsed(liveElapsedMs)}`
                    : ""}
                </div>
              )}
            </div>
          )}

        {/* Completed / Cancelled / Error feedback */}
        {!isSyncActive && phase === "done" && syncStatus && (
          <div
            className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs"
            style={{
              background: "rgba(16, 185, 129, 0.12)",
              color: "var(--status-success-text, #34d399)",
            }}
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-1">
              <div className="font-semibold">{t("phoneSyncDoneTitle")}</div>
              <div className="opacity-90">
                {t("phoneSyncDoneSummary", {
                  imported: syncStatus.messages_imported,
                  skipped: syncStatus.messages_skipped,
                  convsTotal: syncStatus.conversations_total,
                })}
                {formatElapsed(doneElapsedMs)
                  ? ` • ${formatElapsed(doneElapsedMs)}${doneSpeedPerSec ? ` (~${doneSpeedPerSec} msg/s)` : ""}`
                  : ""}
              </div>
              <button
                type="button"
                onClick={() =>
                  relinkCardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
                }
                className="text-left text-[11.5px] font-medium underline underline-offset-2 opacity-90 transition hover:opacity-100"
                style={{ color: "var(--accent)" }}
              >
                {t("phoneSyncDoneRelinkCta")}
              </button>
            </div>
          </div>
        )}

        {!isSyncActive && phase === "cancelled" && (
          <div
            className="rounded-lg px-3 py-2 text-xs"
            style={{
              background: "var(--bg-sidebar)",
              color: "var(--text-secondary)",
            }}
          >
            {t("phoneSyncCancelledInfo")}
          </div>
        )}

        {(syncLocalErr || (!isSyncActive && phase === "error" && syncStatus?.error_message)) && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs"
            style={{
              background: "var(--danger-bg)",
              color: "var(--danger-text)",
            }}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{syncLocalErr || syncStatus?.error_message}</span>
          </div>
        )}
      </div>

      {/* Card 1.5: Transparent Media Coverage & Background Live Media Rescue */}
      {photoCoverage && totalMedia > 0 && (
        <div
          className="space-y-3 rounded-xl p-3.5"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ImageIcon className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span className="text-[13px] font-medium">{t("photoCoverageTitle")}</span>
              <span
                className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                style={{
                  background: "var(--bg-sidebar)",
                  color: "var(--text-secondary)",
                }}
              >
                {totalMedia.toLocaleString()}
              </span>
            </div>
            <button
              type="button"
              disabled={loadingCoverage}
              onClick={() => void loadPhotoCoverage()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <RefreshCw className={`h-3 w-3 ${loadingCoverage ? "animate-spin" : ""}`} />
              <span>{t("photoCoverageRefreshBtn")}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div
              className="rounded-lg px-2.5 py-2"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {t("photoCoverageCachedLabel")}
              </div>
              <div
                className="mt-0.5 text-sm font-semibold"
                style={{ color: "var(--status-success-text, #34d399)" }}
              >
                {cachedLocalMedia.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                {t("mediaCoverageCachedBreakdown", {
                  photos: photoCoverage.cached_local_photos.toLocaleString(),
                  files: (photoCoverage.cached_local_files ?? 0).toLocaleString(),
                  videos: (photoCoverage.cached_local_videos ?? 0).toLocaleString(),
                })}
              </div>
            </div>

            <div
              className="rounded-lg px-2.5 py-2"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {t("photoCoverageRecentLabel")}
              </div>
              <div className="mt-0.5 text-sm font-semibold" style={{ color: "var(--accent)" }}>
                {downloadableLiveMedia.toLocaleString()}
              </div>
              {downloadableLiveMedia > 0 && (
                <div className="mt-0.5 text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                  {cloudAliveUncachedMedia > 0
                    ? t("mediaCoverageDownloadableBreakdown", {
                        recent: recentUncachedMedia.toLocaleString(),
                        cloud: cloudAliveUncachedMedia.toLocaleString(),
                      })
                    : t("mediaCoverageRecentOnlyBreakdown", {
                        photos: photoCoverage.recent_uncached_photos.toLocaleString(),
                        files: (photoCoverage.recent_uncached_files ?? 0).toLocaleString(),
                        videos: (photoCoverage.recent_uncached_videos ?? 0).toLocaleString(),
                      })}
                </div>
              )}
            </div>

            <div
              className="col-span-2 rounded-lg px-2.5 py-2 sm:col-span-1"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {t("photoCoverageOlderLabel")}
              </div>
              <div
                className="mt-0.5 text-sm font-semibold"
                style={{ color: "var(--status-warn-text, #f59e0b)" }}
              >
                {olderExpiredUncachedMedia.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                {t("mediaCoverageExpiredSub")}
              </div>
            </div>
          </div>

          {protectedHistoryBytes > 0 && (
            <div
              className="flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px]"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span>
                {t("mediaCoverageProtectedHistoryNote", {
                  protected: formatShortBytes(protectedHistoryBytes),
                  cache: formatShortBytes(managedCacheBytes),
                  quota:
                    photoCoverage.vault_quota_mb > 0
                      ? formatQuotaMb(photoCoverage.vault_quota_mb)
                      : t("photoCoverageQuotaUnlimitedBtn"),
                })}
              </span>
            </div>
          )}

          {photoCoverage.gdrive_connected && cloudBackedMedia > 0 && (
            <div
              className="flex items-center gap-1.5 text-[11.5px]"
              style={{ color: "var(--text-secondary)" }}
            >
              <Cloud className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span>
                {t("photoCoverageCloudLabel")}:{" "}
                <strong style={{ color: "var(--text-primary)" }}>
                  {cloudBackedMedia.toLocaleString()}
                </strong>
              </span>
            </div>
          )}

          {/* Background Live Media Rescue Controls & Live Progress */}
          {recentCache?.active ? (
            <div
              className="space-y-2 rounded-xl px-3 py-2 text-xs"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11.5px]" style={{ color: "var(--text-primary)" }}>
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" style={{ color: "var(--accent)" }} />
                  {t("recentPhotoCatchupRunning", {
                    processed: recentCache.processed,
                    total: recentCache.total,
                    cached: recentCache.cached,
                  })}
                </span>
                <button
                  type="button"
                  disabled={recentCacheActionBusy}
                  onClick={() => void handleCancelRecentCache()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition hover:opacity-85 disabled:opacity-50"
                  style={{
                    background: "var(--danger-bg)",
                    color: "var(--danger-text)",
                  }}
                >
                  <Square className="h-2.5 w-2.5" />
                  <span>{t("recentPhotoCatchupStopBtn")}</span>
                </button>
              </div>
              {recentCache.total > 0 && (
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full"
                  style={{ background: "var(--bg-surface)" }}
                >
                  <div
                    className="h-full rounded-full transition-all duration-200"
                    style={{
                      width: `${Math.max(4, Math.min(100, Math.round((recentCache.processed / recentCache.total) * 100)))}%`,
                      background: "var(--accent)",
                    }}
                  />
                </div>
              )}
            </div>
          ) : (
            <>
              {downloadableLiveMedia > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!isOnline || recentCacheActionBusy}
                    onClick={() => void handleStartRecentCache()}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium shadow-xs transition hover:opacity-90 disabled:opacity-50"
                    style={{
                      background: "var(--accent)",
                      color: "var(--text-on-accent)",
                    }}
                  >
                    <CloudDownload className="h-3.5 w-3.5" />
                    <span>
                      {t("recentPhotoCatchupStartBtn", {
                        count: downloadableLiveMedia.toLocaleString(),
                      })}
                    </span>
                  </button>
                </div>
              )}
              {recentCache &&
                !recentCache.active &&
                recentCache.phase === "done" &&
                (recentCache.cached > 0 || skippedTooLarge > 0) && (
                  <div
                    className="flex items-start gap-2 rounded-lg px-2.5 py-2 text-[11.5px]"
                    style={{
                      background: "rgba(16, 185, 129, 0.12)",
                      color: "var(--status-success-text, #34d399)",
                    }}
                  >
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      {skippedTooLarge > 0
                        ? t("recentPhotoCatchupDoneWithSkipped", {
                            cached: recentCache.cached,
                            skipped: skippedTooLarge,
                            expired: recentCache.expired,
                            failed: recentCache.failed,
                          })
                        : t("recentPhotoCatchupDone", {
                            cached: recentCache.cached,
                            expired: recentCache.expired,
                            failed: recentCache.failed,
                          })}
                    </span>
                  </div>
                )}
            </>
          )}

          {/* MediaVault Quota Near-Limit / Paused Warning + Quick 1-click Bump */}
          {(photoCoverage.quota_near_limit || recentCache?.paused_quota) &&
            photoCoverage.vault_quota_mb > 0 && (
              <div
                className="space-y-2 rounded-xl px-3 py-2.5 text-xs"
                style={{
                  background: "rgba(245, 158, 11, 0.12)",
                  border: "1px solid rgba(245, 158, 11, 0.3)",
                  color: "var(--status-warn-text, #f59e0b)",
                }}
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="space-y-0.5">
                    <div className="font-semibold">
                      {t("photoCoverageQuotaWarnTitle", {
                        used: formatShortBytes(managedCacheBytes),
                        quota: formatQuotaMb(photoCoverage.vault_quota_mb),
                      })}
                    </div>
                    <div className="text-[11.5px] opacity-90">
                      {recentCache?.paused_quota
                        ? t("recentPhotoCatchupPausedQuota", {
                            used: formatShortBytes(managedCacheBytes),
                            quota: formatQuotaMb(photoCoverage.vault_quota_mb),
                          })
                        : t("photoCoverageQuotaWarnDesc")}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pl-5">
                  {photoCoverage.vault_quota_mb < 4096 && (
                    <button
                      type="button"
                      disabled={quotaBumping}
                      onClick={() => void handleBumpVaultQuota(4096)}
                      className="rounded-lg px-2.5 py-1 text-[11px] font-semibold transition hover:opacity-90 disabled:opacity-50"
                      style={{
                        background: "var(--accent)",
                        color: "var(--text-on-accent)",
                      }}
                    >
                      {t("photoCoverageQuotaBump4GbBtn")}
                    </button>
                  )}
                  {photoCoverage.vault_quota_mb >= 4096 && photoCoverage.vault_quota_mb < 16384 && (
                    <button
                      type="button"
                      disabled={quotaBumping}
                      onClick={() => void handleBumpVaultQuota(16384)}
                      className="rounded-lg px-2.5 py-1 text-[11px] font-semibold transition hover:opacity-90 disabled:opacity-50"
                      style={{
                        background: "var(--accent)",
                        color: "var(--text-on-accent)",
                      }}
                    >
                      {t("photoCoverageQuotaBump16GbBtn")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={quotaBumping}
                    onClick={() => void handleBumpVaultQuota(0)}
                    className="rounded-lg px-2.5 py-1 text-[11px] font-medium transition hover:opacity-85 disabled:opacity-50"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {t("photoCoverageQuotaUnlimitedBtn")}
                  </button>
                </div>
              </div>
            )}

          {olderExpiredUncachedMedia > 0 && (
            <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("photoCoverageZaloLimitNote")}
            </p>
          )}
        </div>
      )}

      {/* Card 2: Auto-Detected Local Zalo PC Media Relinker */}
      <div
        ref={relinkCardRef}
        className="space-y-3 rounded-xl p-3.5"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <FolderSearch className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span className="text-[13px] font-medium">{t("localMediaRelinkTitle")}</span>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("localMediaRelinkDesc")}
            </p>
          </div>
          <button
            type="button"
            disabled={scanningDirs || relinking}
            onClick={() => void loadDetectedDirs()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <RefreshCw className={`h-3 w-3 ${scanningDirs ? "animate-spin" : ""}`} />
            <span>{t("localMediaRelinkRescanBtn")}</span>
          </button>
        </div>

        {/* Detected folders checklist */}
        {detectedDirs.length === 0 ? (
          <div
            className="rounded-lg px-3 py-2.5 text-xs"
            style={{
              background: "var(--bg-sidebar)",
              color: "var(--text-secondary)",
            }}
          >
            {scanningDirs ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
                {t("storageLoading")}
              </span>
            ) : (
              t("localMediaRelinkNoneFound")
            )}
          </div>
        ) : (
          <div
            className="divide-y rounded-xl"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {detectedDirs.map((dir) => {
              const checked = selectedPaths.has(dir.path);
              return (
                <div
                  key={dir.path}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-xs transition hover:opacity-90"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={relinking}
                      onChange={() => toggleDirSelected(dir.path)}
                      className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--accent)]"
                    />
                    <FolderOpen
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: "var(--accent)" }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 font-medium">
                        <span className="truncate">{dir.label}</span>
                        {dir.estimated_files > 0 && (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px]"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {t("localMediaRelinkFileCount", { count: dir.estimated_files })}
                          </span>
                        )}
                      </div>
                      <div
                        className="truncate text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                        title={dir.path}
                      >
                        {dir.path}
                      </div>
                    </div>
                  </label>
                  {dir.kind === "custom" && (
                    <button
                      type="button"
                      disabled={relinking}
                      onClick={() => handleRemoveCustomDir(dir.path)}
                      title={t("localMediaRelinkRemoveCustomDirTitle")}
                      aria-label={t("localMediaRelinkRemoveCustomDirTitle")}
                      className="hover-menu shrink-0 rounded-md p-1 transition disabled:opacity-45"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div
          className="flex items-start gap-2 rounded-lg px-2.5 py-2 text-[11.5px]"
          style={{
            background: "var(--bg-sidebar)",
            color: "var(--text-secondary)",
          }}
        >
          <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
          <span>{t("localMediaRelinkPrivacyNote")}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="local-media-relink-run-btn"
            disabled={relinking || selectedPaths.size === 0}
            onClick={() => void handleRunRelink()}
            className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium shadow-xs transition hover:opacity-90 disabled:opacity-50"
            style={{
              background: "var(--accent)",
              color: "var(--text-on-accent)",
            }}
          >
            {relinking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FolderSearch className="h-3.5 w-3.5" />
            )}
            <span>{relinking ? t("localMediaRelinkRunningBtn") : t("localMediaRelinkRunBtn")}</span>
          </button>

          {relinking && (
            <button
              type="button"
              data-testid="local-media-relink-cancel-btn"
              disabled={relinkCancelling}
              onClick={() => void handleCancelRelink()}
              className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
              style={{
                background: "var(--danger-bg)",
                color: "var(--danger-text)",
              }}
            >
              <Square className="h-3 w-3" />
              <span>{t("localMediaRelinkCancelBtn")}</span>
            </button>
          )}

          <button
            type="button"
            disabled={relinking}
            onClick={() => void handleAddCustomDir()}
            className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
            style={{
              background: "var(--chip-bg)",
              color: "var(--text-primary)",
              border: "1px solid var(--chip-border)",
            }}
          >
            <FolderPlus className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>{t("localMediaRelinkAddFolderBtn")}</span>
          </button>
        </div>

        {relinkProgress && !relinkProgress.done && (
          <div
            className="space-y-1.5 rounded-xl px-3 py-2 text-xs"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {relinkProgress.total_messages > 0 && (
              <div
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ background: "var(--bg-surface)" }}
              >
                <div
                  className="h-full rounded-full transition-all duration-200"
                  style={{
                    width: `${Math.max(4, relinkPct)}%`,
                    background: "var(--accent)",
                  }}
                />
              </div>
            )}
            <div className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
              {t("localMediaRelinkProgress", {
                scanned: relinkProgress.scanned_files,
                checked: relinkProgress.checked_messages,
                total: relinkProgress.total_messages,
                relinked: relinkProgress.relinked,
                cached: relinkProgress.already_cached,
              })}
            </div>
          </div>
        )}

        {relinkProgress && relinkProgress.done && !relinking && (
          <div
            className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs"
            style={
              relinkProgress.cancelled
                ? {
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }
                : {
                    background: "rgba(16, 185, 129, 0.12)",
                    color: "var(--status-success-text, #34d399)",
                  }
            }
          >
            {relinkProgress.cancelled ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <div className="space-y-0.5">
              <div className="font-semibold">
                {relinkProgress.cancelled
                  ? t("localMediaRelinkCancelledTitle")
                  : t("localMediaRelinkDoneTitle")}
              </div>
              <div className="opacity-90">
                {relinkProgress.cancelled
                  ? t("localMediaRelinkCancelledSummary", {
                      relinked: relinkProgress.relinked,
                      cached: relinkProgress.already_cached,
                    })
                  : t("localMediaRelinkDoneSummary", {
                      relinked: relinkProgress.relinked,
                      cached: relinkProgress.already_cached,
                      unmatched: relinkProgress.skipped_unmatched,
                    })}
              </div>
            </div>
          </div>
        )}

        {relinkErr && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs"
            style={{
              background: "var(--danger-bg)",
              color: "var(--danger-text)",
            }}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{relinkErr}</span>
          </div>
        )}
      </div>
    </div>
  );
}
