import { useCallback, useEffect } from "react";
import { bridge } from "../../bridge";
import { loadPasscodeConfig, savePasscodeConfig } from "../../utils/passcode";
import type { PasscodeConfig } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { LockStateModel } from "./useLockState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { RelayStateModel } from "../session/useRelayState";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  lockState: Pick<LockStateModel,
    | "setPasscodeCfg" | "setIsLocked" | "setFocusPasscodeSettings"
    | "passcodeUnlockedSessionRef" | "passcodeEnabledRef"
  >;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "setSettingsInitialTab">;
  relayState: Pick<RelayStateModel, "setFocusRelaySettings">;
}

export function usePasscodeActions({
  environment: { isPopoutMode },
  lockState: {
    setPasscodeCfg, setIsLocked, setFocusPasscodeSettings, passcodeUnlockedSessionRef,
    passcodeEnabledRef,
  },
  preferences: { setSettingsOpen, setSettingsInitialTab },
  relayState: { setFocusRelaySettings },
}: Inputs) {
  const handleUpdatePasscode = useCallback((next: PasscodeConfig) => {
    savePasscodeConfig(next);
    setPasscodeCfg(next);
    void bridge.appSavePasscodeConfig(next).catch(() => undefined);
    if (!next.enabled) {
      setIsLocked(false);
    }
  }, []);

  const handleLockAppOrSetup = useCallback(() => {
    if (passcodeEnabledRef.current) {
      setIsLocked(true);
    } else {
      setFocusRelaySettings(false);
      setSettingsInitialTab("security");
      setFocusPasscodeSettings(true);
      setSettingsOpen(true);
    }
  }, []);

  useEffect(() => {
    if (isPopoutMode) return;
    let cancelled = false;
    void bridge
      .appGetPasscodeConfig()
      .then((nativeCfg) => {
        if (cancelled) return;
        const localCfg = loadPasscodeConfig();
        if (nativeCfg && nativeCfg.enabled && nativeCfg.salt && nativeCfg.hash) {
          savePasscodeConfig(nativeCfg);
          setPasscodeCfg(nativeCfg);
          if (!localCfg.enabled && !passcodeUnlockedSessionRef.current) {
            setIsLocked(true);
          }
        } else if (!nativeCfg && localCfg.enabled && localCfg.salt && localCfg.hash) {
          void bridge.appSavePasscodeConfig(localCfg).catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isPopoutMode]);

  return {
    handleUpdatePasscode, handleLockAppOrSetup,
  };
}

export type PasscodeActionsModel = ReturnType<typeof usePasscodeActions>;
