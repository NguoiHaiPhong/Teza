import { useEffect } from "react";
import type { FeedbackModel } from "./useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { DetailsModel } from "../drawer/useDetails";
import type { MembershipModel } from "../groups/useMembership";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { ToastsModel } from "../notifications/useToasts";
import type { BuzzModel } from "../notifications/useBuzz";
import type { CallStateModel } from "../calls/useCallState";
import type { ToastStackModel } from "../notifications/useToastStack";

interface Inputs {
  feedback: Pick<FeedbackModel, "toastErrorTimerRef" | "socialNoticeTimerRef">;
  inbox: Pick<InboxModel, "threadsListTimerRef">;
  sidebarState: Pick<SidebarStateModel, "sidebarDragCleanupRef">;
  details: Pick<DetailsModel, "drawerDragCleanupRef" | "drawerIdCopiedTimerRef">;
  membership: Pick<MembershipModel, "recentlyLeftGroupIdsRef" | "recentlyLeftTimersRef">;
  scheduleState: Pick<ScheduleStateModel, "scheduleAlertTimerRef">;
  actionsState: Pick<ActionsStateModel, "pollRefreshTimersRef">;
  toasts: Pick<ToastsModel, "inAppToastPendingRef">;
  buzz: Pick<BuzzModel, "buzzShakeTimerRef" | "buzzToastTimerRef">;
  callState: Pick<CallStateModel,
    | "callNoticeTimerRef" | "remoteVideoRendererRef" | "localCameraEncoderRef"
  >;
  toastStack: Pick<ToastStackModel, "clearInAppToastTimers">;
}

export function useDisposeResources({
  feedback: { toastErrorTimerRef, socialNoticeTimerRef },
  inbox: { threadsListTimerRef },
  sidebarState: { sidebarDragCleanupRef },
  details: { drawerDragCleanupRef, drawerIdCopiedTimerRef },
  membership: { recentlyLeftGroupIdsRef, recentlyLeftTimersRef },
  scheduleState: { scheduleAlertTimerRef },
  actionsState: { pollRefreshTimersRef },
  toasts: { inAppToastPendingRef },
  buzz: { buzzShakeTimerRef, buzzToastTimerRef },
  callState: { callNoticeTimerRef, remoteVideoRendererRef, localCameraEncoderRef },
  toastStack: { clearInAppToastTimers },
}: Inputs) {
  useEffect(() => {
    return () => {
      if (toastErrorTimerRef.current !== null) {
        window.clearTimeout(toastErrorTimerRef.current);
        toastErrorTimerRef.current = null;
      }
      if (callNoticeTimerRef.current !== null) {
        window.clearTimeout(callNoticeTimerRef.current);
        callNoticeTimerRef.current = null;
      }
      if (socialNoticeTimerRef.current !== null) {
        window.clearTimeout(socialNoticeTimerRef.current);
        socialNoticeTimerRef.current = null;
      }
      for (const timerId of recentlyLeftTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      recentlyLeftTimersRef.current.clear();
      recentlyLeftGroupIdsRef.current.clear();
      for (const timerId of pollRefreshTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      pollRefreshTimersRef.current.clear();
      inAppToastPendingRef.current = [];
      clearInAppToastTimers();
      if (buzzToastTimerRef.current !== null) {
        window.clearTimeout(buzzToastTimerRef.current);
        buzzToastTimerRef.current = null;
      }
      if (buzzShakeTimerRef.current !== null) {
        window.clearTimeout(buzzShakeTimerRef.current);
        buzzShakeTimerRef.current = null;
      }
      if (threadsListTimerRef.current !== null) {
        window.clearTimeout(threadsListTimerRef.current);
        threadsListTimerRef.current = null;
      }
      if (scheduleAlertTimerRef.current !== null) {
        window.clearTimeout(scheduleAlertTimerRef.current);
        scheduleAlertTimerRef.current = null;
      }
      sidebarDragCleanupRef.current?.();
      sidebarDragCleanupRef.current = null;
      drawerDragCleanupRef.current?.();
      drawerDragCleanupRef.current = null;
      if (drawerIdCopiedTimerRef.current !== null) {
        window.clearTimeout(drawerIdCopiedTimerRef.current);
        drawerIdCopiedTimerRef.current = null;
      }
      localCameraEncoderRef.current?.destroy();
      localCameraEncoderRef.current = null;
      remoteVideoRendererRef.current?.destroy();
      remoteVideoRendererRef.current = null;
    };
  }, []);
}
