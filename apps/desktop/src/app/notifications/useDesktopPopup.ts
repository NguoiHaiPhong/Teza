import { useCallback } from "react";
import { bridge, isTauri } from "../../bridge";
import { showDesktopNotification } from "../../utils/notify";
import { decideNotifyDeliveryTarget } from "../../utils/notifyStack";
import type { NotifyToastPayload } from "../../types";
import type { LockStateModel } from "../security/useLockState";
import type { ToastsModel } from "./useToasts";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { ToastStackModel } from "./useToastStack";

interface Inputs {
  lockState: Pick<LockStateModel, "isLockedRef">;
  toasts: Pick<ToastsModel, "notifyPrefsRef">;
  webWindows: Pick<WebWindowsModel, "webAppInlineTopActiveRef">;
  toastStack: Pick<ToastStackModel, "enqueueInAppNotifyToast">;
}

export function useDesktopPopup({
  lockState: { isLockedRef },
  toasts: { notifyPrefsRef },
  webWindows: { webAppInlineTopActiveRef },
  toastStack: { enqueueInAppNotifyToast },
}: Inputs) {
  const triggerNotifyPopup = useCallback(
    (
      payload: NotifyToastPayload,
      opts?: { windowFocused?: boolean; forceDesktopPopup?: boolean },
    ) => {
      const windowFocused =
        opts?.windowFocused ?? (document.hasFocus() && document.visibilityState === "visible");
      const target = decideNotifyDeliveryTarget({
        isDesktopTauri: isTauri(),
        windowFocused,
        isLocked: isLockedRef.current,
        webAppInlineTopActive: webAppInlineTopActiveRef.current,
        useCustomPopup: notifyPrefsRef.current.useCustomPopup,
        isBuzz: payload.is_buzz,
        forceDesktopPopup: opts?.forceDesktopPopup,
      });
      if (target === "in-app") {
        enqueueInAppNotifyToast(payload);
        return;
      }
      if (target === "desktop-popup") {
        void bridge
          .showNotifyPopup({
            ...payload,
            max_visible: payload.max_visible ?? notifyPrefsRef.current.maxVisible,
          })
          .catch(() => undefined);
        return;
      }
      void showDesktopNotification(payload.title, payload.body);
    },
    [enqueueInAppNotifyToast],
  );

  return {
    triggerNotifyPopup,
  };
}

export type DesktopPopupModel = ReturnType<typeof useDesktopPopup>;
