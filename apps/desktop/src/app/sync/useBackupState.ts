import { usePhoneSync } from "../../features/sync";
import { useState } from "react";
import type { LocalHistoryBackupTab } from "../../components/LocalHistoryBackupModal";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
}

export function useBackupState({
  account: { authed },
  lockState: { effectiveLocked },
}: Inputs) {
  const [phoneSyncModalOpen, setPhoneSyncModalOpen] = useState(false);
  const [phoneSyncPostLoginBanner, setPhoneSyncPostLoginBanner] = useState(false);

  const [dismissedRestoreBannerIds, setDismissedRestoreBannerIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [gdriveRestoreBusy, setGdriveRestoreBusy] = useState(false);
  const [localBackupModalState, setLocalBackupModalState] = useState<{
    open: boolean;
    tab: LocalHistoryBackupTab;
  }>({ open: false, tab: "export" });

  const {
    phoneSyncStatus, setPhoneSyncStatus, phoneRelinkProgress, setPhoneRelinkProgress,
    phoneSyncSawActive, setPhoneSyncSawActive, phoneSyncPillDismissedKey,
    setPhoneSyncPillDismissedKey, phoneSyncTempKeyPromptedUidRef,
  } = usePhoneSync({ authed, effectiveLocked, setPhoneSyncModalOpen, setPhoneSyncPostLoginBanner });

  return {
    phoneSyncModalOpen, setPhoneSyncModalOpen, phoneSyncPostLoginBanner, setPhoneSyncPostLoginBanner,
    dismissedRestoreBannerIds, setDismissedRestoreBannerIds, gdriveRestoreBusy, setGdriveRestoreBusy,
    localBackupModalState, setLocalBackupModalState, phoneRelinkProgress, phoneSyncPillDismissedKey,
    phoneSyncSawActive, phoneSyncStatus, phoneSyncTempKeyPromptedUidRef, setPhoneRelinkProgress,
    setPhoneSyncPillDismissedKey, setPhoneSyncSawActive, setPhoneSyncStatus,
  };
}

export type BackupStateModel = ReturnType<typeof useBackupState>;
