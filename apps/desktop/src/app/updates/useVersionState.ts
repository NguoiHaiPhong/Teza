import { useRef, useState } from "react";
import type { UpdateInstallProgress } from "../../components/UpdateModal";
import { loadDismissedUpdateVersion } from "../../utils/updateBanner";
import type { AppUpdateInfo } from "../../types";
import { type PendingWhatsNewRecord } from "../../utils/releaseNotes";

export function useVersionState() {
  const [appVersion, setAppVersion] = useState("0.6.1");
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [whatsNewEntry, setWhatsNewEntry] = useState<PendingWhatsNewRecord | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(() =>
    loadDismissedUpdateVersion(),
  );
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [lastUpdateCheckAt, setLastUpdateCheckAt] = useState<number | null>(null);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateInstallProgress, setUpdateInstallProgress] = useState<UpdateInstallProgress | null>(
    null,
  );
  const [updateInstallError, setUpdateInstallError] = useState<string | null>(null);

  const updateInstallingRef = useRef(false);
  const updateCheckInFlightRef = useRef(false);
  const lastUpdateSuccessAtRef = useRef<number | null>(null);
  const lastUpdateAttemptAtRef = useRef<number | null>(null);
  const updateCheckFailuresRef = useRef(0);
  const updateRetryTimerRef = useRef<number | null>(null);

  updateInstallingRef.current = updateInstalling;

  return {
    appVersion, setAppVersion, setUpdateModalOpen, updateModalOpen, setWhatsNewEntry, whatsNewEntry,
    availableUpdate, setAvailableUpdate, dismissedUpdateVersion, setDismissedUpdateVersion,
    checkingUpdate, setCheckingUpdate, setUpdateError, updateError, lastUpdateCheckAt,
    setLastUpdateCheckAt, setUpdateInstalling, updateInstalling, setUpdateInstallProgress,
    updateInstallProgress, setUpdateInstallError, updateInstallError, updateInstallingRef,
    updateCheckInFlightRef, lastUpdateSuccessAtRef, lastUpdateAttemptAtRef, updateCheckFailuresRef,
    updateRetryTimerRef,
  };
}

export type VersionStateModel = ReturnType<typeof useVersionState>;
