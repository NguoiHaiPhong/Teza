import { useCallback, useEffect, useMemo } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { type UnlistenFn } from "@tauri-apps/api/event";
import { relaunch } from "@tauri-apps/plugin-process";
import { bridge, isTauri } from "../../bridge";
import {
  UPDATE_FOCUS_STALE_MS, UPDATE_INITIAL_CHECK_DELAY_MS, UPDATE_ONLINE_MIN_GAP_MS,
  UPDATE_PERIODIC_INTERVAL_MS, computeUpdateRetryDelayMs, formatUpdateVersionTag,
  isUpdateBannerVisible, normalizeUpdateVersion, saveDismissedUpdateVersion,
  shouldRunBackgroundUpdateCheck,
} from "../../utils/updateBanner";
import {
  checkWhatsNewOnLaunch, clearPendingWhatsNew, markWhatsNewSeen, resolveManualUpgradeWhatsNew,
  savePendingWhatsNew,
} from "../../utils/releaseNotes";
import { onUpdateProgress } from "../../infrastructure/ipc/updates";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { VersionStateModel } from "./useVersionState";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode" | "tRef">;
  versionState: Pick<VersionStateModel,
    | "setAppVersion" | "setWhatsNewEntry" | "availableUpdate" | "setAvailableUpdate"
    | "dismissedUpdateVersion" | "setDismissedUpdateVersion" | "setCheckingUpdate"
    | "setUpdateError" | "setLastUpdateCheckAt" | "setUpdateInstalling"
    | "setUpdateInstallProgress" | "setUpdateInstallError" | "updateInstallingRef"
    | "updateCheckInFlightRef" | "lastUpdateSuccessAtRef" | "lastUpdateAttemptAtRef"
    | "updateCheckFailuresRef" | "updateRetryTimerRef"
  >;
}

export function useAppUpdates({
  environment: { isPopoutMode, tRef },
  versionState: {
    setAppVersion, setWhatsNewEntry, availableUpdate, setAvailableUpdate, dismissedUpdateVersion,
    setDismissedUpdateVersion, setCheckingUpdate, setUpdateError, setLastUpdateCheckAt,
    setUpdateInstalling, setUpdateInstallProgress, setUpdateInstallError, updateInstallingRef,
    updateCheckInFlightRef, lastUpdateSuccessAtRef, lastUpdateAttemptAtRef, updateCheckFailuresRef,
    updateRetryTimerRef,
  },
}: Inputs) {
  const checkForUpdates = useCallback(async (silent = false) => {
    if (!isTauri()) {
      if (!silent) {
        setUpdateError(tRef.current("updateDesktopOnlyError"));
      }
      return;
    }
    if (updateCheckInFlightRef.current || updateInstallingRef.current) {
      return;
    }
    if (updateRetryTimerRef.current !== null) {
      window.clearTimeout(updateRetryTimerRef.current);
      updateRetryTimerRef.current = null;
    }
    updateCheckInFlightRef.current = true;
    lastUpdateAttemptAtRef.current = Date.now();
    setCheckingUpdate(true);
    if (!silent) setUpdateError(null);
    try {
      const update = await bridge.checkAppUpdate();
      setAvailableUpdate(update);
      const now = Date.now();
      lastUpdateSuccessAtRef.current = now;
      updateCheckFailuresRef.current = 0;
      setLastUpdateCheckAt(now);
      if (!silent) setUpdateError(null);
    } catch (err) {
      updateCheckFailuresRef.current += 1;
      if (!silent) setUpdateError(String(err));
      const retryDelayMs = computeUpdateRetryDelayMs(updateCheckFailuresRef.current);
      if (retryDelayMs !== null && !updateInstallingRef.current) {
        updateRetryTimerRef.current = window.setTimeout(() => {
          updateRetryTimerRef.current = null;
          void checkForUpdates(true);
        }, retryDelayMs);
      }
    } finally {
      updateCheckInFlightRef.current = false;
      setCheckingUpdate(false);
    }
  }, []);

  const handleStartAppUpdateInstall = useCallback(async () => {
    if (!availableUpdate || updateInstallingRef.current) return;
    updateInstallingRef.current = true;
    setUpdateInstalling(true);
    setUpdateInstallError(null);
    let downloaded = 0;
    let total: number | null = null;
    setUpdateInstallProgress({
      downloadedBytes: 0,
      totalBytes: null,
      stageText: tRef.current("updateDownloading"),
      percent: null,
    });
    let unlisten: UnlistenFn | null = null;
    try {
      if (isTauri()) {
        unlisten = await onUpdateProgress((ev) => {
            const p = ev.payload;
            if (p.event === "started") {
              total = p.total ?? null;
              setUpdateInstallProgress({
                downloadedBytes: downloaded,
                totalBytes: total,
                stageText: tRef.current("updateDownloadingPkg"),
                percent: total && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null,
              });
            } else if (p.event === "progress" && p.chunk) {
              downloaded += p.chunk;
              setUpdateInstallProgress({
                downloadedBytes: downloaded,
                totalBytes: total,
                stageText: tRef.current("updateDownloadingPkg"),
                percent: total && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null,
              });
            } else if (p.event === "finished") {
              setUpdateInstallProgress({
                downloadedBytes: downloaded,
                totalBytes: total,
                stageText: tRef.current("updateFinishingRestart"),
                percent: 100,
              });
            }
          },
        );
      }
      savePendingWhatsNew(availableUpdate);
      await bridge.installAppUpdate();
      await relaunch();
    } catch (err) {
      clearPendingWhatsNew();
      setUpdateInstallError(String(err));
      updateInstallingRef.current = false;
      setUpdateInstalling(false);
    } finally {
      unlisten?.();
    }
  }, [availableUpdate]);

  useEffect(() => {
    if (!isTauri() || isPopoutMode) return;
    let cancelled = false;
    void getVersion()
      .then(async (ver) => {
        if (cancelled) return;
        setAppVersion(ver);
        const launchCheck = checkWhatsNewOnLaunch(ver);
        if (launchCheck.kind === "pending") {
          setWhatsNewEntry(launchCheck.record);
        } else if (launchCheck.kind === "manual_upgrade") {
          try {
            const raw = await bridge.getAppChangelog();
            if (cancelled) return;
            const resolved = resolveManualUpgradeWhatsNew(ver, raw);
            if (resolved) {
              setWhatsNewEntry(resolved);
            }
          } catch {
            if (!cancelled) {
              markWhatsNewSeen(ver);
            }
          }
        }
      })
      .catch(() => undefined);
    const initialTimer = window.setTimeout(() => {
      void checkForUpdates(true);
    }, UPDATE_INITIAL_CHECK_DELAY_MS);
    const periodicTimer = window.setInterval(() => {
      if (
        shouldRunBackgroundUpdateCheck({
          nowMs: Date.now(),
          lastSuccessAtMs: lastUpdateSuccessAtRef.current,
          lastAttemptAtMs: lastUpdateAttemptAtRef.current,
          inFlight: updateCheckInFlightRef.current,
          installing: updateInstallingRef.current,
          minStaleMs: UPDATE_PERIODIC_INTERVAL_MS,
          minAttemptGapMs: UPDATE_ONLINE_MIN_GAP_MS,
        })
      ) {
        void checkForUpdates(true);
      }
    }, UPDATE_PERIODIC_INTERVAL_MS);
    const triggerResumeCheck = () => {
      if (document.visibilityState !== "visible") return;
      if (
        shouldRunBackgroundUpdateCheck({
          nowMs: Date.now(),
          lastSuccessAtMs: lastUpdateSuccessAtRef.current,
          lastAttemptAtMs: lastUpdateAttemptAtRef.current,
          inFlight: updateCheckInFlightRef.current,
          installing: updateInstallingRef.current,
          minStaleMs: UPDATE_FOCUS_STALE_MS,
          minAttemptGapMs: UPDATE_ONLINE_MIN_GAP_MS,
        })
      ) {
        void checkForUpdates(true);
      }
    };
    const triggerOnlineCheck = () => {
      if (
        shouldRunBackgroundUpdateCheck({
          nowMs: Date.now(),
          lastSuccessAtMs: lastUpdateSuccessAtRef.current,
          lastAttemptAtMs: lastUpdateAttemptAtRef.current,
          inFlight: updateCheckInFlightRef.current,
          installing: updateInstallingRef.current,
          minStaleMs: UPDATE_ONLINE_MIN_GAP_MS,
          minAttemptGapMs: UPDATE_ONLINE_MIN_GAP_MS,
        })
      ) {
        void checkForUpdates(true);
      }
    };
    window.addEventListener("focus", triggerResumeCheck);
    document.addEventListener("visibilitychange", triggerResumeCheck);
    window.addEventListener("online", triggerOnlineCheck);
    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(periodicTimer);
      if (updateRetryTimerRef.current !== null) {
        window.clearTimeout(updateRetryTimerRef.current);
        updateRetryTimerRef.current = null;
      }
      window.removeEventListener("focus", triggerResumeCheck);
      document.removeEventListener("visibilitychange", triggerResumeCheck);
      window.removeEventListener("online", triggerOnlineCheck);
    };
  }, [checkForUpdates, isPopoutMode]);

  const availableUpdateVersion = useMemo(
    () => normalizeUpdateVersion(availableUpdate?.version),
    [availableUpdate],
  );
  const availableUpdateTag = useMemo(
    () => formatUpdateVersionTag(availableUpdateVersion),
    [availableUpdateVersion],
  );
  const showUpdateBanner = useMemo(
    () => isUpdateBannerVisible(availableUpdate, dismissedUpdateVersion),
    [availableUpdate, dismissedUpdateVersion],
  );
  const handleDismissUpdateBanner = useCallback(() => {
    if (!availableUpdate) return;
    const saved = saveDismissedUpdateVersion(availableUpdate.version);
    setDismissedUpdateVersion(saved);
  }, [availableUpdate]);

  return {
    checkForUpdates, handleStartAppUpdateInstall, availableUpdateVersion, availableUpdateTag,
    showUpdateBanner, handleDismissUpdateBanner,
  };
}

export type AppUpdatesModel = ReturnType<typeof useAppUpdates>;
