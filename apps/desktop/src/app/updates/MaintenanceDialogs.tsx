import { Suspense } from "react";
import { markWhatsNewSeen } from "../../utils/releaseNotes";
import { LocalHistoryBackupModal, UpdateModal, WhatsNewModal } from "../shell/lazyWindows";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { BackupStateModel } from "../sync/useBackupState";
import type { VersionStateModel } from "./useVersionState";
import type { AppUpdatesModel } from "./useAppUpdates";

interface Inputs {
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "activeThread">;
  backupState: Pick<BackupStateModel, "localBackupModalState" | "setLocalBackupModalState">;
  versionState: Pick<VersionStateModel,
    | "appVersion" | "setUpdateModalOpen" | "updateModalOpen" | "setWhatsNewEntry"
    | "whatsNewEntry" | "availableUpdate" | "checkingUpdate" | "updateError"
    | "lastUpdateCheckAt" | "updateInstalling" | "updateInstallProgress" | "updateInstallError"
    | "updateInstallingRef"
  >;
  appUpdates: Pick<AppUpdatesModel, "checkForUpdates" | "handleStartAppUpdateInstall">;
}

export function MaintenanceDialogs({
  lockState: { effectiveLocked },
  inbox: { activeThread },
  backupState: { localBackupModalState, setLocalBackupModalState },
  versionState: {
    appVersion, setUpdateModalOpen, updateModalOpen, setWhatsNewEntry, whatsNewEntry,
    availableUpdate, checkingUpdate, updateError, lastUpdateCheckAt, updateInstalling,
    updateInstallProgress, updateInstallError, updateInstallingRef,
  },
  appUpdates: { checkForUpdates, handleStartAppUpdateInstall },
}: Inputs) {
  return (
    <>
      {localBackupModalState.open && (
        <Suspense fallback={null}>
          <LocalHistoryBackupModal
            open={localBackupModalState.open}
            isLocked={effectiveLocked}
            initialTab={localBackupModalState.tab}
            activeThread={
              activeThread ? { id: activeThread.id, title: activeThread.title } : null
            }
            onClose={() => setLocalBackupModalState((prev) => ({ ...prev, open: false }))}
          />
        </Suspense>
      )}

      {updateModalOpen && (
        <Suspense fallback={null}>
          <UpdateModal
            open={updateModalOpen}
            isLocked={effectiveLocked}
            currentVersion={appVersion}
            availableUpdate={availableUpdate}
            checking={checkingUpdate}
            errorText={updateError}
            lastCheckedAt={lastUpdateCheckAt}
            installing={updateInstalling}
            progress={updateInstallProgress}
            error={updateInstallError}
            onInstall={handleStartAppUpdateInstall}
            onCheckNow={() => checkForUpdates(false)}
            onClose={() => {
              if (!updateInstallingRef.current) {
                setUpdateModalOpen(false);
              }
            }}
          />
        </Suspense>
      )}

      {whatsNewEntry && !effectiveLocked && (
        <Suspense fallback={null}>
          <WhatsNewModal
            entry={whatsNewEntry}
            isLocked={effectiveLocked}
            onClose={() => {
              markWhatsNewSeen(whatsNewEntry.version);
              setWhatsNewEntry(null);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
