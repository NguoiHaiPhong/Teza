import {
    useEffect, useRef,
    useState
} from "react";
import { bridge } from "../../bridge";
import type {
    LocalMediaRelinkProgressDto,
    PhoneSyncStatusDto
} from "../../types";

interface Options {
  authed: boolean;
  effectiveLocked: boolean;
  setPhoneSyncModalOpen: (open: boolean) => void;
  setPhoneSyncPostLoginBanner: (open: boolean) => void;
}

export function usePhoneSync({ authed, effectiveLocked, setPhoneSyncModalOpen, setPhoneSyncPostLoginBanner }: Options) {
  const [phoneSyncStatus, setPhoneSyncStatus] = useState<PhoneSyncStatusDto | null>(null);
  const [phoneRelinkProgress, setPhoneRelinkProgress] = useState<LocalMediaRelinkProgressDto | null>(
    null,
  );
  const [phoneSyncSawActive, setPhoneSyncSawActive] = useState(false);
  const [phoneSyncPillDismissedKey, setPhoneSyncPillDismissedKey] = useState<string | null>(null);
  const phoneSyncTempKeyPromptedUidRef = useRef<string | null>(null);
  const phoneSyncLockedRef = useRef(effectiveLocked);
  phoneSyncLockedRef.current = effectiveLocked;

  useEffect(() => {
    if (!authed) return;
    let active = true;
    let unlistenSync: (() => void) | null = null;
    let unlistenRelink: (() => void) | null = null;

    const applyStatus = (st: PhoneSyncStatusDto) => {
      if (!active) return;
      setPhoneSyncStatus(st);
      if (st.active) {
        setPhoneSyncSawActive(true);
        setPhoneSyncPillDismissedKey(null);
      } else if (
        st.has_temp_key &&
        phoneSyncTempKeyPromptedUidRef.current !== "prompted" &&
        !phoneSyncLockedRef.current
      ) {
        phoneSyncTempKeyPromptedUidRef.current = "prompted";
        setPhoneSyncPostLoginBanner(true);
        setPhoneSyncModalOpen(true);
      }
    };

    void bridge
      .phoneSyncGetStatus()
      .then((st) => applyStatus(st))
      .catch(() => {});

    void bridge
      .onPhoneSyncStatus((st) => applyStatus(st))
      .then((unsub) => {
        if (active) {
          unlistenSync = unsub;
        } else {
          unsub();
        }
      })
      .catch(() => {});

    void bridge
      .onPhoneRelinkProgress((prog) => {
        if (active) {
          setPhoneRelinkProgress(prog);
        }
      })
      .then((unsub) => {
        if (active) {
          unlistenRelink = unsub;
        } else {
          unsub();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unlistenSync?.();
      unlistenRelink?.();
    };
  }, [authed]);

  return {
    phoneSyncStatus, setPhoneSyncStatus, phoneRelinkProgress, setPhoneRelinkProgress,
    phoneSyncSawActive, setPhoneSyncSawActive, phoneSyncPillDismissedKey,
    setPhoneSyncPillDismissedKey, phoneSyncTempKeyPromptedUidRef,
  };
}
