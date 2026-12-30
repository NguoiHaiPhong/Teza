import { useEffect, useRef, useState } from "react";
import { bridge } from "../../bridge";
import { useI18n } from "../../i18n";
import type {
    LocalThreadStorageUsageDto,
    MediaVaultConfigDto,
    MediaVaultStatsDto
} from "../../types";

import type { SettingsModalProps, CanonicalSettingsTab } from "./types";
import { formatStorageBytes } from "./formatStorageBytes";

interface Options {
  open: SettingsModalProps["open"];
  activeTab: CanonicalSettingsTab;
  mountedRef: React.RefObject<boolean>;
}

export function useStorageSettings({
  open, activeTab, mountedRef,
}: Options) {
  const { t } = useI18n();
  const [storageConfig, setStorageConfig] = useState<MediaVaultConfigDto | null>(null);
  const [storageStats, setStorageStats] = useState<MediaVaultStatsDto | null>(null);
  const [threadStorageList, setThreadStorageList] = useState<LocalThreadStorageUsageDto[]>([]);
  const [clearingThreadId, setClearingThreadId] = useState<string | null>(null);
  const [storageLoading, setStorageLoading] = useState(false);
  const [storageSaving, setStorageSaving] = useState(false);
  const [storageClearing, setStorageClearing] = useState(false);
  const [storagePickingDir, setStoragePickingDir] = useState(false);
  const [storagePickingAutoDlDir, setStoragePickingAutoDlDir] = useState(false);

  const [keepRecalledMessages, setKeepRecalledMessages] = useState<boolean>(true);
  const [keepRecalledSaving, setKeepRecalledSaving] = useState(false);
  const [storageFeedback, setStorageFeedback] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  const storageReqSeqRef = useRef(0);

  const storageConfigRef = useRef<MediaVaultConfigDto | null>(null);
  storageConfigRef.current = storageConfig;

  useEffect(() => {
    if (!open || activeTab !== "storage") return;
    let cancelled = false;
    const seq = ++storageReqSeqRef.current;
    setStorageLoading(true);
    void Promise.all([
      bridge.mediaGetConfig(),
      bridge.mediaGetStats(),
      bridge.getKeepRecalledMessages().catch(() => true),
      bridge.mediaListStorageByThread(30).catch(() => []),
    ])
      .then(([cfg, stats, keepRecalled, byThread]) => {
        if (cancelled || !mountedRef.current || seq !== storageReqSeqRef.current) return;
        setStorageConfig(cfg);
        setStorageStats(stats);
        setKeepRecalledMessages(Boolean(keepRecalled));
        setThreadStorageList(byThread);
      })
      .catch((err) => {
        if (cancelled || !mountedRef.current || seq !== storageReqSeqRef.current) return;
        setStorageFeedback({
          ok: false,
          text: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        if (cancelled || !mountedRef.current || seq !== storageReqSeqRef.current) return;
        setStorageLoading(false);
      });
    return () => {
      cancelled = true;
      setStorageLoading(false);
    };
  }, [open, activeTab]);

  const handleRefreshStorageStats = async () => {
    const seq = ++storageReqSeqRef.current;
    setStorageLoading(true);
    setStorageFeedback(null);
    try {
      const [cfg, stats, byThread] = await Promise.all([
        bridge.mediaGetConfig(),
        bridge.mediaGetStats(),
        bridge.mediaListStorageByThread(30).catch(() => []),
      ]);
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageConfig(cfg);
      setStorageStats(stats);
      setThreadStorageList(byThread);
    } catch (err) {
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current && seq === storageReqSeqRef.current) {
        setStorageLoading(false);
      }
    }
  };

  const handleSaveStorageConfig = async (patch: Partial<MediaVaultConfigDto>) => {
    const base = storageConfigRef.current;
    if (!base) return;
    const seq = ++storageReqSeqRef.current;
    setStorageSaving(true);
    setStorageFeedback(null);
    try {
      const saved = await bridge.mediaSaveConfig({ ...base, ...patch });
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageConfig(saved);
      const stats = await bridge.mediaGetStats();
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageStats(stats);
      setStorageFeedback({ ok: true, text: t("storageSavedNotice") });
    } catch (err) {
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current && seq === storageReqSeqRef.current) {
        setStorageSaving(false);
      }
    }
  };

  const handlePickVaultDir = async () => {
    if (!storageConfigRef.current) return;
    setStoragePickingDir(true);
    setStorageFeedback(null);
    try {
      const picked = await bridge.mediaPickVaultDir();
      if (!mountedRef.current || !picked) return;
      await handleSaveStorageConfig({ custom_vault_dir: picked });
    } catch (err) {
      if (!mountedRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) {
        setStoragePickingDir(false);
      }
    }
  };

  const handleOpenVaultDir = async () => {
    setStorageFeedback(null);
    try {
      await bridge.mediaOpenVaultDir();
    } catch (err) {
      if (!mountedRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handlePickAutoDownloadDir = async () => {
    if (!storageConfigRef.current) return;
    setStoragePickingAutoDlDir(true);
    setStorageFeedback(null);
    try {
      const picked = await bridge.mediaPickAutoDownloadDir();
      if (!mountedRef.current || !picked) return;
      await handleSaveStorageConfig({ auto_download_dir: picked });
    } catch (err) {
      if (!mountedRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) {
        setStoragePickingAutoDlDir(false);
      }
    }
  };

  const handleOpenAutoDownloadDir = async () => {
    setStorageFeedback(null);
    try {
      await bridge.mediaOpenAutoDownloadDir();
    } catch (err) {
      if (!mountedRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleClearMediaCache = async () => {
    const seq = ++storageReqSeqRef.current;
    setStorageClearing(true);
    setStorageFeedback(null);
    try {
      const nextStats = await bridge.mediaClearCache(false);
      const byThread = await bridge.mediaListStorageByThread(30).catch(() => []);
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageStats(nextStats);
      setThreadStorageList(byThread);
      setStorageFeedback({ ok: true, text: t("storageClearedNotice") });
    } catch (err) {
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current && seq === storageReqSeqRef.current) {
        setStorageClearing(false);
      }
    }
  };

  const handleClearThreadLocalCache = async (row: LocalThreadStorageUsageDto) => {
    if (clearingThreadId) return;
    const seq = ++storageReqSeqRef.current;
    setClearingThreadId(row.thread_id);
    setStorageFeedback(null);
    try {
      const res = await bridge.mediaClearThreadLocal(row.thread_id, {
        includePinned: false,
        deleteMessages: false,
      });
      const [stats, byThread] = await Promise.all([
        bridge.mediaGetStats(),
        bridge.mediaListStorageByThread(30).catch(() => []),
      ]);
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageStats(stats);
      setThreadStorageList(byThread);
      setStorageFeedback({
        ok: true,
        text: t("threadCleanupDoneToast", {
          count: res.removed_objects,
          size: formatStorageBytes(res.freed_bytes),
        }),
      });
    } catch (err) {
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) {
        setClearingThreadId(null);
      }
    }
  };

  const storageBusy =
    storageLoading || storageSaving || storageClearing || storagePickingDir || storagePickingAutoDlDir;
  const storageManagedCacheBytes = storageStats
    ? Math.max(0, storageStats.total_bytes - (storageStats.protected_history_bytes ?? 0))
    : 0;
  const storageQuotaPercent =
    storageConfig && storageConfig.quota_mb > 0 && storageStats
      ? Math.min(
          100,
          Math.round((storageManagedCacheBytes / (storageConfig.quota_mb * 1024 * 1024)) * 100),
        )
      : null;

  return {
    storageReqSeqRef, setStorageLoading, setStorageFeedback, storageFeedback, storageLoading,
    storageConfig, storageStats, keepRecalledMessages, keepRecalledSaving,
    setKeepRecalledMessages, setKeepRecalledSaving, storageBusy, handleRefreshStorageStats,
    storageClearing, handleClearMediaCache, storageQuotaPercent, threadStorageList,
    clearingThreadId, handleClearThreadLocalCache, handlePickVaultDir, storagePickingDir,
    handleOpenVaultDir, handleSaveStorageConfig, storagePickingAutoDlDir,
    handlePickAutoDownloadDir, handleOpenAutoDownloadDir,
  };
}
