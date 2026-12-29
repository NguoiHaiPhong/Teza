import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  HardDriveDownload,
  Loader2,
  RefreshCw,
  Search,
  Smartphone,
  Square,
  Usb,
  Wifi,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type {
  AdbDeviceDto,
  AdbEnvStatusDto,
  AdbMediaSyncProgressDto,
  AdbScanSummaryDto,
  AdbToolsInstallProgressDto,
} from "../types";

const ADB_SYNC_GDRIVE_PREF_KEY = "teza.adb.syncToGdrive.v1";
const ADB_STAGE_TO_TEMP_PREF_KEY = "teza.adb.stageToTemp.v1";

function formatTransferBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function readSyncGdrivePref(): boolean {
  try {
    return localStorage.getItem(ADB_SYNC_GDRIVE_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

function writeSyncGdrivePref(val: boolean): void {
  try {
    localStorage.setItem(ADB_SYNC_GDRIVE_PREF_KEY, val ? "1" : "0");
  } catch {
  }
}

function readStageToTempPref(): boolean {
  try {
    return localStorage.getItem(ADB_STAGE_TO_TEMP_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

function writeStageToTempPref(val: boolean): void {
  try {
    localStorage.setItem(ADB_STAGE_TO_TEMP_PREF_KEY, val ? "1" : "0");
  } catch {
  }
}

function formatDeviceTitle(dev: AdbDeviceDto): string {
  const brandModel = [dev.brand, dev.model].filter(Boolean).join(" ").trim();
  const base = brandModel || dev.product || dev.serial;
  return dev.android_version ? `${base} • Android ${dev.android_version}` : base;
}

interface Props {
  onSyncCompleted?: () => void;
}

export default function AndroidAdbMediaSyncCard({ onSyncCompleted }: Props) {
  const { t } = useI18n();
  const mountedRef = useRef(true);
  const onSyncCompletedRef = useRef(onSyncCompleted);
  onSyncCompletedRef.current = onSyncCompleted;
  const lastCompletedKeyRef = useRef<string | null>(null);

  const [envStatus, setEnvStatus] = useState<AdbEnvStatusDto | null>(null);
  const [checkingEnv, setCheckingEnv] = useState(false);
  const [installingTools, setInstallingTools] = useState(false);
  const [toolsProg, setToolsProg] = useState<AdbToolsInstallProgressDto | null>(null);

  const [selectedSerial, setSelectedSerial] = useState<string>("");
  const [scopeDays, setScopeDays] = useState<number | null>(90);
  const [selectedThreadId, setSelectedThreadId] = useState<string>("");
  const [includePhotos, setIncludePhotos] = useState(true);
  const [includeVideos, setIncludeVideos] = useState(true);
  const [includeFiles, setIncludeFiles] = useState(true);
  const [syncToGdrive, setSyncToGdrive] = useState<boolean>(() => readSyncGdrivePref());
  const [stageToTemp, setStageToTemp] = useState<boolean>(() => readStageToTempPref());

  const [scanning, setScanning] = useState(false);
  const [scanSummary, setScanSummary] = useState<AdbScanSummaryDto | null>(null);
  const [availableThreads, setAvailableThreads] = useState<AdbScanSummaryDto["top_threads"]>([]);
  const [syncProg, setSyncProg] = useState<AdbMediaSyncProgressDto | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const notifyIfCompleted = useCallback((prog: AdbMediaSyncProgressDto) => {
    if (!prog.done || prog.active) return;
    const key = `${prog.serial}:${prog.total_matched}:${prog.imported}:${prog.failed}:${prog.cancelled ? 1 : 0}`;
    if (lastCompletedKeyRef.current === key) return;
    lastCompletedKeyRef.current = key;
    if (prog.imported > 0) {
      onSyncCompletedRef.current?.();
    }
  }, []);

  const refreshEnv = useCallback(async () => {
    setCheckingEnv(true);
    setErrorMsg(null);
    try {
      const st = await bridge.phoneSyncAdbEnvStatus();
      if (!mountedRef.current) return;
      setEnvStatus(st);
      const readyDevs = st.devices.filter((d) => d.state === "device");
      const zaloDevs = readyDevs.filter((d) => d.zalo_accessible);
      setSelectedSerial((prev) => {
        if (prev && zaloDevs.some((d) => d.serial === prev)) return prev;
        if (zaloDevs[0]) return zaloDevs[0].serial;
        if (prev && readyDevs.some((d) => d.serial === prev)) return prev;
        return readyDevs[0]?.serial ?? st.devices[0]?.serial ?? "";
      });
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setCheckingEnv(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshEnv();
    void bridge
      .phoneSyncAdbStatus()
      .then((st) => {
        if (!mountedRef.current) return;
        if (st.active || st.done) {
          setSyncProg(st);
        }
      })
      .catch(() => undefined);

    let unlistenProg: (() => void) | null = null;
    let unlistenTools: (() => void) | null = null;
    void bridge
      .onPhoneAdbProgress((prog) => {
        if (!mountedRef.current) return;
        setSyncProg(prog);
        notifyIfCompleted(prog);
      })
      .then((fn) => {
        if (mountedRef.current) {
          unlistenProg = fn;
        } else {
          fn();
        }
      })
      .catch(() => undefined);

    void bridge
      .onPhoneAdbToolsProgress((prog) => {
        if (!mountedRef.current) return;
        setToolsProg(prog);
      })
      .then((fn) => {
        if (mountedRef.current) {
          unlistenTools = fn;
        } else {
          fn();
        }
      })
      .catch(() => undefined);

    return () => {
      mountedRef.current = false;
      unlistenProg?.();
      unlistenTools?.();
    };
  }, [notifyIfCompleted, refreshEnv]);

  const activeDevice =
    envStatus?.devices.find((d) => d.serial === selectedSerial) ?? envStatus?.devices[0] ?? null;
  const deviceReady = Boolean(activeDevice && activeDevice.state === "device" && activeDevice.zalo_accessible);
  const isSyncing = Boolean(syncProg?.active);

  const handleInstallTools = async () => {
    if (installingTools) return;
    setInstallingTools(true);
    setErrorMsg(null);
    setToolsProg({ stage: "downloading", downloaded_bytes: 0, total_bytes: 0, percent: 0 });
    try {
      const st = await bridge.phoneSyncAdbInstallTools();
      if (!mountedRef.current) return;
      setEnvStatus(st);
      const readyDevs = st.devices.filter((d) => d.state === "device");
      const preferredDev = readyDevs.find((d) => d.zalo_accessible) ?? readyDevs[0];
      if (preferredDev) {
        setSelectedSerial(preferredDev.serial);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setInstallingTools(false);
        setToolsProg(null);
      }
    }
  };

  const scanSeqRef = useRef(0);

  const runScan = async (
    nextScopeDays: number | null,
    nextThreadId: string,
    nextPhotos: boolean,
    nextVideos: boolean,
    nextFiles: boolean,
    forceRescan: boolean,
  ) => {
    if (!activeDevice || !deviceReady || isSyncing) return;
    const reqSeq = ++scanSeqRef.current;
    const targetSerial = activeDevice.serial;
    setScanning(true);
    setErrorMsg(null);
    try {
      const summary = await bridge.phoneSyncAdbScan({
        serial: targetSerial,
        scope_days: nextScopeDays,
        thread_id: nextThreadId || null,
        include_photos: nextPhotos,
        include_videos: nextVideos,
        include_files: nextFiles,
        force_rescan: forceRescan,
      });
      if (mountedRef.current && scanSeqRef.current === reqSeq) {
        setScanSummary(summary);
        if (!nextThreadId) {
          setAvailableThreads(summary.top_threads);
        }
      }
    } catch (err) {
      if (mountedRef.current && scanSeqRef.current === reqSeq) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && scanSeqRef.current === reqSeq) {
        setScanning(false);
      }
    }
  };

  const handleStartSync = async () => {
    if (!activeDevice || !deviceReady || isSyncing || actionBusy) return;
    if (!includePhotos && !includeVideos && !includeFiles) return;
    setActionBusy(true);
    setErrorMsg(null);
    lastCompletedKeyRef.current = null;
    try {
      const st = await bridge.phoneSyncAdbStart({
        serial: activeDevice.serial,
        scope_days: scopeDays,
        thread_id: selectedThreadId || null,
        include_photos: includePhotos,
        include_videos: includeVideos,
        include_files: includeFiles,
        sync_to_gdrive: syncToGdrive,
        stage_to_temp: stageToTemp,
      });
      if (mountedRef.current) {
        setSyncProg(st);
        notifyIfCompleted(st);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setActionBusy(false);
      }
    }
  };

  const handleCancelSync = async () => {
    if (!isSyncing || actionBusy) return;
    setActionBusy(true);
    try {
      const st = await bridge.phoneSyncAdbCancel();
      if (mountedRef.current) {
        setSyncProg(st);
        notifyIfCompleted(st);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setActionBusy(false);
      }
    }
  };

  const handleToggleGdrive = (checked: boolean) => {
    setSyncToGdrive(checked);
    writeSyncGdrivePref(checked);
  };

  const handleToggleStageToTemp = (checked: boolean) => {
    setStageToTemp(checked);
    writeStageToTempPref(checked);
  };

  const handleChangeScope = (days: number | null) => {
    setScopeDays(days);
    setSelectedThreadId("");
    if (scanSummary && deviceReady && !isSyncing) {
      void runScan(days, "", includePhotos, includeVideos, includeFiles, false);
    }
  };

  const handleChangeThread = (tid: string) => {
    setSelectedThreadId(tid);
    if (scanSummary && deviceReady && !isSyncing) {
      void runScan(scopeDays, tid, includePhotos, includeVideos, includeFiles, false);
    }
  };

  const handleToggleType = (kind: "photos" | "videos" | "files", checked: boolean) => {
    const nextPhotos = kind === "photos" ? checked : includePhotos;
    const nextVideos = kind === "videos" ? checked : includeVideos;
    const nextFiles = kind === "files" ? checked : includeFiles;
    setIncludePhotos(nextPhotos);
    setIncludeVideos(nextVideos);
    setIncludeFiles(nextFiles);
    if (scanSummary && deviceReady && !isSyncing) {
      void runScan(scopeDays, selectedThreadId, nextPhotos, nextVideos, nextFiles, false);
    }
  };

  const syncPct =
    syncProg && syncProg.total_matched > 0
      ? Math.min(100, Math.round((syncProg.processed / syncProg.total_matched) * 100))
      : 0;

  const anyTypeSelected = includePhotos || includeVideos || includeFiles;

  return (
    <div
      data-testid="android-adb-media-sync-card"
      className="space-y-3 rounded-xl p-3.5"
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span className="text-[13px] font-medium">{t("adbSyncTitle")}</span>
          </div>
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t("adbSyncDesc")}
          </p>
        </div>
        <button
          type="button"
          disabled={checkingEnv || installingTools || isSyncing}
          onClick={() => void refreshEnv()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          <RefreshCw className={`h-3 w-3 ${checkingEnv ? "animate-spin" : ""}`} />
          <span>{t("adbSyncRefreshBtn")}</span>
        </button>
      </div>

      {envStatus && !envStatus.adb_available && (
        <div
          className="space-y-2.5 rounded-xl px-3 py-2.5 text-xs"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <p style={{ color: "var(--text-secondary)" }}>{t("adbSyncToolsMissingNote")}</p>
          <button
            type="button"
            disabled={installingTools}
            onClick={() => void handleInstallTools()}
            className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium shadow-xs transition hover:opacity-90 disabled:opacity-50"
            style={{
              background: "var(--accent)",
              color: "var(--text-on-accent)",
            }}
          >
            {installingTools ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>
              {installingTools
                ? toolsProg?.stage === "extracting"
                  ? t("adbSyncExtractingToolsBtn")
                  : t("adbSyncInstallingToolsBtn", { pct: toolsProg?.percent ?? 0 })
                : t("adbSyncInstallToolsBtn")}
            </span>
          </button>
        </div>
      )}

      {envStatus && envStatus.adb_available && envStatus.devices.length === 0 && (
        <div
          className="space-y-1.5 rounded-xl px-3 py-2.5 text-xs"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="font-medium" style={{ color: "var(--text-primary)" }}>
            {t("adbSyncNoDeviceTitle")}
          </div>
          <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t("adbSyncSetupGuide")}
          </p>
        </div>
      )}

      {envStatus && envStatus.devices.length > 0 && (
        <div className="space-y-2.5">
          <div
            className="divide-y rounded-xl"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {envStatus.devices.map((dev) => {
              const selected = dev.serial === activeDevice?.serial;
              const isOk = dev.state === "device" && dev.zalo_accessible;
              return (
                <button
                  key={dev.serial}
                  type="button"
                  disabled={isSyncing}
                  onClick={() => {
                    setSelectedSerial(dev.serial);
                    setScanSummary(null);
                    setAvailableThreads([]);
                    setSelectedThreadId("");
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition hover:opacity-90 disabled:opacity-60"
                  style={{
                    borderColor: "var(--border-subtle)",
                    background: selected ? "var(--accent-soft)" : "transparent",
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {dev.is_wireless ? (
                      <Wifi className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    ) : (
                      <Usb className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-medium" style={{ color: "var(--text-primary)" }}>
                        {formatDeviceTitle(dev)}
                      </div>
                      <div className="truncate text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                        {dev.serial}
                      </div>
                    </div>
                  </div>
                  <span
                    className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                    style={
                      isOk
                        ? {
                            background: "rgba(16, 185, 129, 0.14)",
                            color: "var(--status-success-text, #34d399)",
                          }
                        : {
                            background: "rgba(245, 158, 11, 0.14)",
                            color: "var(--status-warn-text, #f59e0b)",
                          }
                    }
                  >
                    {dev.state !== "device"
                      ? t("adbSyncUnauthorizedBadge")
                      : !dev.zalo_accessible
                        ? t("adbSyncNoZaloAccessBadge")
                        : t("adbSyncReadyBadge")}
                  </span>
                </button>
              );
            })}
          </div>

          {deviceReady && (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    {t("adbSyncScopeLabel")}:
                  </span>
                  {(
                    [
                      { days: 30, label: t("adbSyncScope30d") },
                      { days: 90, label: t("adbSyncScope90d") },
                      { days: 365, label: t("adbSyncScope365d") },
                      { days: null, label: t("adbSyncScopeAll") },
                    ] as const
                  ).map((opt) => {
                    const active = scopeDays === opt.days;
                    return (
                      <button
                        key={String(opt.days)}
                        type="button"
                        disabled={isSyncing || scanning}
                        onClick={() => handleChangeScope(opt.days)}
                        className="rounded-lg px-2 py-1 text-[11px] font-medium transition disabled:opacity-50"
                        style={
                          active
                            ? {
                                background: "var(--accent)",
                                color: "var(--text-on-accent)",
                              }
                            : {
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--border-subtle)",
                                color: "var(--text-secondary)",
                              }
                        }
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    {t("adbSyncTypesLabel")}:
                  </span>
                  <label className="inline-flex cursor-pointer items-center gap-1 text-[11.5px]">
                    <input
                      type="checkbox"
                      checked={includePhotos}
                      disabled={isSyncing || scanning}
                      onChange={(e) => handleToggleType("photos", e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <span>{t("adbSyncTypePhotos")}</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1 text-[11.5px]">
                    <input
                      type="checkbox"
                      checked={includeVideos}
                      disabled={isSyncing || scanning}
                      onChange={(e) => handleToggleType("videos", e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <span>{t("adbSyncTypeVideos")}</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1 text-[11.5px]">
                    <input
                      type="checkbox"
                      checked={includeFiles}
                      disabled={isSyncing || scanning}
                      onChange={(e) => handleToggleType("files", e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <span>{t("adbSyncTypeFiles")}</span>
                  </label>
                </div>
              </div>

              {availableThreads.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label
                    htmlFor="adb-thread-filter"
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("adbSyncThreadFilterLabel")}:
                  </label>
                  <select
                    id="adb-thread-filter"
                    disabled={isSyncing || scanning}
                    value={selectedThreadId}
                    onChange={(e) => handleChangeThread(e.target.value)}
                    className="max-w-full rounded-lg px-2 py-1 text-[11.5px] outline-none disabled:opacity-50"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="">{t("adbSyncAllThreadsOption")}</option>
                    {availableThreads.map((th) => (
                      <option key={th.thread_id} value={th.thread_id}>
                        {th.thread_title} ({th.total_count.toLocaleString()})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div
                className="space-y-2 rounded-lg px-2.5 py-2 text-[11.5px]"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    data-testid="adb-sync-stage-temp-toggle"
                    checked={stageToTemp}
                    disabled={isSyncing}
                    onChange={(e) => handleToggleStageToTemp(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                  />
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-primary)" }}>
                      <HardDriveDownload className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                      <span>{t("adbSyncStageToTempLabel")}</span>
                    </div>
                    <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {t("adbSyncStageToTempHint")}
                    </div>
                  </div>
                </label>

                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="checkbox"
                    data-testid="adb-sync-gdrive-toggle"
                    checked={syncToGdrive}
                    disabled={isSyncing}
                    onChange={(e) => handleToggleGdrive(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                  />
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-primary)" }}>
                      <Cloud className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                      <span>{t("adbSyncGdriveToggleLabel")}</span>
                    </div>
                    <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {syncToGdrive ? t("adbSyncGdriveOnHint") : t("adbSyncGdriveOffHint")}
                    </div>
                  </div>
                </label>

                <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("adbSyncRawJxlNote")}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="adb-sync-scan-btn"
                  disabled={scanning || isSyncing || !anyTypeSelected}
                  onClick={() =>
                    void runScan(
                      scopeDays,
                      selectedThreadId,
                      includePhotos,
                      includeVideos,
                      includeFiles,
                      true,
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
                  style={{
                    background: "var(--chip-bg)",
                    border: "1px solid var(--chip-border)",
                    color: "var(--text-primary)",
                  }}
                >
                  {scanning ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
                  ) : (
                    <Search className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                  )}
                  <span>{scanning ? t("adbSyncScanningBtn") : t("adbSyncScanBtn")}</span>
                </button>

                {!isSyncing ? (
                  <button
                    type="button"
                    data-testid="adb-sync-start-btn"
                    disabled={
                      scanning ||
                      actionBusy ||
                      !anyTypeSelected ||
                      !scanSummary ||
                      scanSummary.matched_total === 0
                    }
                    onClick={() => void handleStartSync()}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium shadow-xs transition hover:opacity-90 disabled:opacity-50"
                    style={{
                      background: "var(--accent)",
                      color: "var(--text-on-accent)",
                    }}
                  >
                    <HardDriveDownload className="h-3.5 w-3.5" />
                    <span>
                      {t("adbSyncStartBtn", {
                        count: (scanSummary?.matched_total ?? 0).toLocaleString(),
                      })}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="adb-sync-cancel-btn"
                    disabled={actionBusy}
                    onClick={() => void handleCancelSync()}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
                    style={{
                      background: "var(--danger-bg)",
                      color: "var(--danger-text)",
                    }}
                  >
                    <Square className="h-3 w-3" />
                    <span>{t("adbSyncStopBtn")}</span>
                  </button>
                )}
              </div>

              {scanSummary && !isSyncing && (
                <div
                  className="rounded-lg px-2.5 py-2 text-[11.5px]"
                  style={{
                    background: "var(--bg-sidebar)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {scanSummary.matched_total > 0
                    ? t("adbSyncScanSummary", {
                        remoteTotal: scanSummary.remote_total_files.toLocaleString(),
                        matched: scanSummary.matched_total.toLocaleString(),
                        photos: (scanSummary.matched_photos + scanSummary.matched_thumbnails).toLocaleString(),
                        videos: scanSummary.matched_videos.toLocaleString(),
                        files: scanSummary.matched_files.toLocaleString(),
                        estMb: scanSummary.estimated_vault_mb.toLocaleString(),
                        cached: scanSummary.already_cached.toLocaleString(),
                      })
                    : t("adbSyncScanNoneMatched", {
                        cached: scanSummary.already_cached.toLocaleString(),
                      })}
                  {includePhotos && (
                    <div className="mt-1">
                      {t("adbPhotoCoverage", {
                        originals: scanSummary.matched_photos.toLocaleString(),
                        thumbnails: scanSummary.matched_thumbnails.toLocaleString(),
                        missing: scanSummary.missing_photos.toLocaleString(),
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {syncProg && syncProg.active && (
        <div
          className="space-y-1.5 rounded-xl px-3 py-2 text-xs"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {syncProg.total_matched > 0 && (
            <div
              className="h-1.5 w-full overflow-hidden rounded-full"
              style={{ background: "var(--bg-surface)" }}
            >
              <div
                className="h-full rounded-full transition-all duration-200"
                style={{
                  width: `${Math.max(4, syncPct)}%`,
                  background: "var(--accent)",
                }}
              />
            </div>
          )}
          <div className="flex items-center justify-between gap-2 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
            <span className="flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
              {syncProg.phase === "staging"
                ? t("adbSyncStagingProgress", {
                    processed: syncProg.processed.toLocaleString(),
                    total: syncProg.total_matched.toLocaleString(),
                    transferred: formatTransferBytes(syncProg.bytes_transferred),
                  })
                : syncProg.phase === "importing"
                  ? t("adbSyncImportingProgress", {
                      processed: syncProg.processed.toLocaleString(),
                      total: syncProg.total_matched.toLocaleString(),
                      imported: syncProg.imported.toLocaleString(),
                      failed: syncProg.failed.toLocaleString(),
                      transferred: formatTransferBytes(syncProg.bytes_transferred),
                    })
                  : t("adbSyncRunningProgress", {
                      processed: syncProg.processed.toLocaleString(),
                      total: syncProg.total_matched.toLocaleString(),
                      imported: syncProg.imported.toLocaleString(),
                      failed: syncProg.failed.toLocaleString(),
                      transferred: formatTransferBytes(syncProg.bytes_transferred),
                    })}
            </span>
            <span className="font-semibold" style={{ color: "var(--accent)" }}>
              {syncPct}%
            </span>
          </div>
        </div>
      )}

      {syncProg && syncProg.done && !syncProg.active && (
        <div
          className="flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs"
          style={
            syncProg.cancelled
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
          {syncProg.cancelled ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <div className="space-y-0.5">
            <div className="font-semibold">
              {syncProg.cancelled ? t("adbSyncCancelledTitle") : t("adbSyncDoneTitle")}
            </div>
            <div className="opacity-90">
              {t("adbSyncDoneSummary", {
                imported: syncProg.imported.toLocaleString(),
                transferred: formatTransferBytes(syncProg.bytes_transferred),
                failed: syncProg.failed.toLocaleString(),
                cloudNote: syncProg.sync_to_gdrive
                  ? t("adbSyncCloudQueuedNote")
                  : t("adbSyncCloudLocalOnlyNote"),
              })}
            </div>
          </div>
        </div>
      )}

      {(errorMsg || envStatus?.error_message || syncProg?.error_message) && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs"
          style={{
            background: "var(--danger-bg)",
            color: "var(--danger-text)",
          }}
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{errorMsg || envStatus?.error_message || syncProg?.error_message}</span>
        </div>
      )}
    </div>
  );
}
