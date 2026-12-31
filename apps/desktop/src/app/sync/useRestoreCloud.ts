import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { BackupStateModel } from "./useBackupState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { RelayStateModel } from "../session/useRelayState";
import type { AlertsModel } from "../notifications/useAlerts";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { ReloadHistoryModel } from "../conversation/useReloadHistory";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "selectedIdRef">;
  backupState: Pick<BackupStateModel, "gdriveRestoreBusy" | "setGdriveRestoreBusy">;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "setSettingsInitialTab">;
  relayState: Pick<RelayStateModel, "relayCfg" | "setFocusRelaySettings">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  threadSync: Pick<ThreadSyncModel, "scheduleRefreshLocalThreads">;
  reloadHistory: ReloadHistoryModel;
}

export function useRestoreCloud({
  environment: { tRef },
  feedback: { showError },
  inbox: { selectedIdRef },
  backupState: { gdriveRestoreBusy, setGdriveRestoreBusy },
  preferences: { setSettingsOpen, setSettingsInitialTab },
  relayState: { relayCfg, setFocusRelaySettings },
  alerts: { showSocialNotice },
  threadSync: { scheduleRefreshLocalThreads },
  reloadHistory: { reloadLatestMessages },
}: Inputs) {
  const handleRestoreHistoryFromGoogleDrive = useCallback(async () => {
    if (gdriveRestoreBusy) return;
    setGdriveRestoreBusy(true);
    try {
      const status = await bridge.gdriveGetStatus();
      if (status.relay_blocked || relayCfg?.enabled) {
        showSocialNotice(tRef.current("historyRestoreGDriveRelayBlockedToast"), "warn");
        setFocusRelaySettings(false);
        setSettingsInitialTab("sync-backup");
        setSettingsOpen(true);
        return;
      }
      if (status.connected && status.vault_unlocked) {
        showSocialNotice(tRef.current("historyRestoreGDriveStartedToast"), "info");
        if (!status.syncing) {
          const syncStatus = await bridge.gdriveSyncNow();
          if (syncStatus.last_error) {
            showError(syncStatus.last_error);
          } else if (!syncStatus.syncing) {
            showSocialNotice(tRef.current("historyRestoreGDriveDoneToast"), "success");
          }
        }
        scheduleRefreshLocalThreads(true);
        const curTid = selectedIdRef.current;
        if (curTid) {
          void reloadLatestMessages(curTid);
        }
        return;
      }
      showSocialNotice(tRef.current("historyRestoreGDriveSetupToast"), "info");
      setFocusRelaySettings(false);
      setSettingsInitialTab("sync-backup");
      setSettingsOpen(true);
    } catch (err) {
      showError(err);
    } finally {
      setGdriveRestoreBusy(false);
    }
  }, [
    gdriveRestoreBusy,
    relayCfg?.enabled,
    reloadLatestMessages,
    scheduleRefreshLocalThreads,
    showError,
    showSocialNotice,
  ]);

  return {
    handleRestoreHistoryFromGoogleDrive,
  };
}

export type RestoreCloudModel = ReturnType<typeof useRestoreCloud>;
