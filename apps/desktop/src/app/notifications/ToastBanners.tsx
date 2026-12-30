import { AppToastBanners } from "../../components/AppToastBanners";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { ToastsModel } from "./useToasts";
import type { CallStateModel } from "../calls/useCallState";
import type { AlertsModel } from "./useAlerts";
import type { ToastStackModel } from "./useToastStack";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { CallSurfacesModel } from "../calls/useCallSurfaces";

interface Inputs {
  feedback: Pick<FeedbackModel, "toastError" | "socialNotice">;
  lockState: Pick<LockStateModel, "isLocked">;
  scheduleState: Pick<ScheduleStateModel,
    | "setScheduledModalOpen" | "setScheduledInitialThreadId" | "scheduleAlertNotice"
  >;
  toasts: Pick<ToastsModel, "inAppNotifyToasts" | "inAppToastHovered">;
  callState: Pick<CallStateModel, "callState" | "callNotice">;
  alerts: Pick<AlertsModel,
    | "dismissToastError" | "dismissScheduleAlert" | "dismissCallNotice"
    | "dismissSocialNotice"
  >;
  toastStack: Pick<ToastStackModel,
    | "dismissInAppNotifyToast" | "dismissInAppNotifyThread" | "handleInAppNotifyHoverChange"
  >;
  openThread: Pick<OpenThreadModel, "openThreadById">;
  callSurfaces: Pick<CallSurfacesModel, "webAppInlineTopActive">;
}

export function ToastBanners({
  feedback: { toastError, socialNotice },
  lockState: { isLocked },
  scheduleState: { setScheduledModalOpen, setScheduledInitialThreadId, scheduleAlertNotice },
  toasts: { inAppNotifyToasts, inAppToastHovered },
  callState: { callState, callNotice },
  alerts: { dismissToastError, dismissScheduleAlert, dismissCallNotice, dismissSocialNotice },
  toastStack: {
    dismissInAppNotifyToast, dismissInAppNotifyThread, handleInAppNotifyHoverChange,
  },
  openThread: { openThreadById },
  callSurfaces: { webAppInlineTopActive },
}: Inputs) {
  return (
    <AppToastBanners
      isLocked={isLocked}
      webAppInlineTopActive={webAppInlineTopActive}
      inAppNotifyToasts={inAppNotifyToasts}
      inAppNotifyHovered={inAppToastHovered}
      onInAppNotifyHoverChange={handleInAppNotifyHoverChange}
      onDismissInAppNotifyToast={dismissInAppNotifyToast}
      onOpenInAppNotifyThread={(item) => {
        dismissInAppNotifyThread(item.thread_id);
        handleInAppNotifyHoverChange(false);
        if (item.thread_id) {
          openThreadById(item.thread_id);
        }
      }}
      callNotice={callNotice}
      isActiveVideoCall={callState.active?.call_type === "DirectVideo"}
      onDismissCallNotice={dismissCallNotice}
      socialNotice={socialNotice}
      onDismissSocialNotice={dismissSocialNotice}
      scheduleAlertNotice={scheduleAlertNotice}
      onDismissScheduleAlert={dismissScheduleAlert}
      onOpenScheduledModal={() => {
        setScheduledInitialThreadId(null);
        setScheduledModalOpen(true);
      }}
      toastError={toastError}
      onDismissToastError={dismissToastError}
    />
  );
}
