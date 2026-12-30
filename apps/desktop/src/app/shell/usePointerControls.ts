import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { bridge, isTauri } from "../../bridge";
import { ttsPlayer } from "../../utils/ttsPlayer";
import { sanitizeTextForSpeech } from "../../utils/ttsText";
import type { EnvironmentModel } from "./useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { KeyboardShortcutsModel } from "./useKeyboardShortcuts";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode" | "uiLangRef">;
  account: Pick<AccountModel, "authed">;
  lockState: Pick<LockStateModel,
    | "passcodeCfg" | "isLocked" | "setIsLocked" | "isLockedRef" | "lastActivityAtRef"
  >;
  preferences: Pick<PreferencesModel, "ttsConfigRef">;
  webWindows: Pick<WebWindowsModel, "hasActiveWebAppRef">;
  keyboardShortcuts: KeyboardShortcutsModel;
}

export function usePointerControls({
  environment: { isPopoutMode, uiLangRef },
  account: { authed },
  lockState: { passcodeCfg, isLocked, setIsLocked, isLockedRef, lastActivityAtRef },
  preferences: { ttsConfigRef },
  webWindows: { hasActiveWebAppRef },
  keyboardShortcuts: { isInActiveCall },
}: Inputs) {
  useEffect(() => {
    if (isPopoutMode) return;
    let alive = true;
    void bridge
      .ttsGetConfig()
      .then((cfg) => {
        if (!alive) return;
        ttsConfigRef.current = cfg;
        ttsPlayer.setCachedConfig(cfg);
      })
      .catch(() => undefined);
    let unlistenAiSpeak: (() => void) | null = null;
    void bridge
      .onTtsAiSpeak((payload) => {
        if (!alive || isLockedRef.current) return;
        const clean = sanitizeTextForSpeech(payload.text || "", 1200, uiLangRef.current);
        if (!clean) return;
        ttsPlayer.enqueue({
          text: clean,
          label: "Teza AI",
          voice: payload.voice || undefined,
          speed: payload.speed ?? undefined,
          priority: "high",
        });
      })
      .then((fn) => {
        if (!alive) fn();
        else unlistenAiSpeak = fn;
      });
    return () => {
      alive = false;
      unlistenAiSpeak?.();
    };
  }, [isPopoutMode]);
  useEffect(() => {
    if (
      isPopoutMode ||
      !authed ||
      !passcodeCfg.enabled ||
      passcodeCfg.autoLockMinutes <= 0 ||
      isLocked ||
      isInActiveCall
    ) {
      return;
    }
    lastActivityAtRef.current = Date.now();
    const markActivity = () => {
      lastActivityAtRef.current = Date.now();
    };
    const events: (keyof WindowEventMap)[] = [
      "mousemove",
      "mousedown",
      "pointermove",
      "pointerdown",
      "keydown",
      "wheel",
      "touchstart",
      "focus",
    ];
    for (const evName of events) {
      window.addEventListener(evName, markActivity, { passive: true });
    }
    const thresholdMs = passcodeCfg.autoLockMinutes * 60_000;
    const timer = window.setInterval(() => {
      if (hasActiveWebAppRef.current && document.visibilityState === "visible") {
        if (isTauri()) {
          void getCurrentWindow()
            .isFocused()
            .then((focused) => {
              if (focused) {
                lastActivityAtRef.current = Date.now();
              } else if (Date.now() - lastActivityAtRef.current >= thresholdMs) {
                setIsLocked(true);
              }
            })
            .catch(() => {
              if (document.hasFocus()) {
                lastActivityAtRef.current = Date.now();
              } else if (Date.now() - lastActivityAtRef.current >= thresholdMs) {
                setIsLocked(true);
              }
            });
          return;
        }
        if (document.hasFocus()) {
          lastActivityAtRef.current = Date.now();
          return;
        }
      }
      if (Date.now() - lastActivityAtRef.current >= thresholdMs) {
        setIsLocked(true);
      }
    }, 15_000);
    return () => {
      for (const evName of events) {
        window.removeEventListener(evName, markActivity);
      }
      window.clearInterval(timer);
    };
  }, [authed, passcodeCfg.enabled, passcodeCfg.autoLockMinutes, isLocked, isInActiveCall]);
}
