import { useRef, useState } from "react";
import { type HiddenChatPinModalMode } from "../../components/HiddenChatPinModal";
import { loadPasscodeConfig } from "../../utils/passcode";
import type { PasscodeConfig, ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authed">;
}

export function useLockState({
  environment: { isPopoutMode },
  account: { authed },
}: Inputs) {
  const [hasHiddenPin, setHasHiddenPin] = useState(false);
  const [hiddenPinSearchMatched, setHiddenPinSearchMatched] = useState(false);
  const [hiddenListUnlocked, setHiddenListUnlocked] = useState(false);
  const [hiddenPinModal, setHiddenPinModal] = useState<{
    mode: HiddenChatPinModalMode;
    targetThread?: ThreadDto | null;
  } | null>(null);

  const [passcodeCfg, setPasscodeCfg] = useState<PasscodeConfig>(() => loadPasscodeConfig());
  const [isLocked, setIsLocked] = useState<boolean>(() =>
    isPopoutMode ? false : loadPasscodeConfig().enabled,
  );

  const [focusPasscodeSettings, setFocusPasscodeSettings] = useState(false);
  const passcodeUnlockedSessionRef = useRef(false);

  const effectiveLockedRef = useRef(false);

  const isLockedRef = useRef<boolean>(isLocked);
  const passcodeEnabledRef = useRef<boolean>(passcodeCfg.enabled);

  const lastActivityAtRef = useRef<number>(Date.now());

  isLockedRef.current = isLocked;
  passcodeEnabledRef.current = passcodeCfg.enabled;

  const effectiveLocked = Boolean(authed && isLocked);
  effectiveLockedRef.current = effectiveLocked;

  return {
    hasHiddenPin, setHasHiddenPin, hiddenPinSearchMatched, setHiddenPinSearchMatched,
    hiddenListUnlocked, setHiddenListUnlocked, hiddenPinModal, setHiddenPinModal, passcodeCfg,
    setPasscodeCfg, isLocked, setIsLocked, focusPasscodeSettings, setFocusPasscodeSettings,
    passcodeUnlockedSessionRef, effectiveLockedRef, isLockedRef, passcodeEnabledRef,
    lastActivityAtRef, effectiveLocked,
  };
}

export type LockStateModel = ReturnType<typeof useLockState>;
