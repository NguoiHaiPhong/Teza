import { useEffect, useLayoutEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { bridge, isTauri } from "../../bridge";
import type { EnvironmentModel } from "./useEnvironment";
import type { LockStateModel } from "../security/useLockState";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { LayoutStateModel } from "./useLayoutState";
import type { PreferencesModel } from "../settings/usePreferences";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  actionsState: Pick<ActionsStateModel, "selectMode" | "lastSelectAnchorMsgIdRef">;
  layoutState: Pick<LayoutStateModel, "appShellRef">;
  preferences: Pick<PreferencesModel, "setFontSize" | "setDensity">;
}

export function useWindowSync({
  environment: { isPopoutMode },
  lockState: { effectiveLocked },
  actionsState: { selectMode, lastSelectAnchorMsgIdRef },
  layoutState: { appShellRef },
  preferences: { setFontSize, setDensity },
}: Inputs) {
  useLayoutEffect(() => {
    const el = appShellRef.current as (HTMLDivElement & { inert: boolean }) | null;
    if (!el) return;
    el.inert = effectiveLocked;
    if (effectiveLocked) {
      el.setAttribute("inert", "");
      const active = document.activeElement;
      if (active instanceof HTMLElement && el.contains(active)) {
        active.blur();
      }
    } else {
      el.removeAttribute("inert");
    }
  }, [effectiveLocked]);

  useEffect(() => {
    if (isPopoutMode) return;
    void bridge.appSetPasscodeLocked(effectiveLocked).catch(() => undefined);
    if (effectiveLocked) {
      window.dispatchEvent(new CustomEvent("teza:passcode-locked"));
    }
  }, [effectiveLocked, isPopoutMode]);

  useEffect(() => {
    if (!isPopoutMode) return;
    void bridge
      .appGetPasscodeLocked()
      .then((locked) => {
        if (locked && isTauri()) {
          void getCurrentWindow().close().catch(() => undefined);
        }
      })
      .catch(() => undefined);
    const onStorage = (e: StorageEvent) => {
      if (e.key === "litechat.fontSize") {
        const next = e.newValue;
        if (next === "sm" || next === "md" || next === "lg" || next === "xl") {
          setFontSize(next);
        }
      } else if (e.key === "litechat.density") {
        const next = e.newValue;
        if (next === "compact" || next === "comfortable") {
          setDensity(next);
        }
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [isPopoutMode]);

  useEffect(() => {
    if (!selectMode) {
      lastSelectAnchorMsgIdRef.current = null;
    }
  }, [selectMode]);
}
