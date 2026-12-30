import { useCallback } from "react";
import type { FeedbackModel } from "../shell/useFeedback";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { BuzzModel } from "./useBuzz";
import type { CallStateModel } from "../calls/useCallState";

interface Inputs {
  feedback: Pick<FeedbackModel,
    | "setToastError" | "setSocialNotice" | "toastErrorTimerRef" | "socialNoticeTimerRef"
  >;
  scheduleState: Pick<ScheduleStateModel, "setScheduleAlertNotice" | "scheduleAlertTimerRef">;
  buzz: Pick<BuzzModel, "setBuzzToast" | "setBuzzToastHovered" | "buzzToastTimerRef">;
  callState: Pick<CallStateModel, "setCallNotice" | "callNoticeTimerRef">;
}

export function useAlerts({
  feedback: { setToastError, setSocialNotice, toastErrorTimerRef, socialNoticeTimerRef },
  scheduleState: { setScheduleAlertNotice, scheduleAlertTimerRef },
  buzz: { setBuzzToast, setBuzzToastHovered, buzzToastTimerRef },
  callState: { setCallNotice, callNoticeTimerRef },
}: Inputs) {
  const dismissToastError = useCallback(() => {
    if (toastErrorTimerRef.current !== null) {
      window.clearTimeout(toastErrorTimerRef.current);
      toastErrorTimerRef.current = null;
    }
    setToastError(null);
  }, []);

  const dismissScheduleAlert = useCallback(() => {
    if (scheduleAlertTimerRef.current !== null) {
      window.clearTimeout(scheduleAlertTimerRef.current);
      scheduleAlertTimerRef.current = null;
    }
    setScheduleAlertNotice(null);
  }, []);

  const showScheduleAlert = useCallback((text: string, tone: "warn" | "error" = "warn") => {
    setScheduleAlertNotice({ text, tone });
    if (scheduleAlertTimerRef.current !== null) {
      window.clearTimeout(scheduleAlertTimerRef.current);
    }
    scheduleAlertTimerRef.current = window.setTimeout(() => {
      scheduleAlertTimerRef.current = null;
      setScheduleAlertNotice(null);
    }, 9000);
  }, []);

  const dismissCallNotice = useCallback(() => {
    if (callNoticeTimerRef.current !== null) {
      window.clearTimeout(callNoticeTimerRef.current);
      callNoticeTimerRef.current = null;
    }
    setCallNotice(null);
  }, []);

  const showCallNotice = useCallback((text: string, tone: "info" | "warn" | "error" = "info") => {
    setCallNotice({ text, tone });
    if (callNoticeTimerRef.current !== null) {
      window.clearTimeout(callNoticeTimerRef.current);
    }
    callNoticeTimerRef.current = window.setTimeout(() => {
      callNoticeTimerRef.current = null;
      setCallNotice(null);
    }, 4500);
  }, []);

  const dismissSocialNotice = useCallback(() => {
    if (socialNoticeTimerRef.current !== null) {
      window.clearTimeout(socialNoticeTimerRef.current);
      socialNoticeTimerRef.current = null;
    }
    setSocialNotice(null);
  }, []);

  const showSocialNotice = useCallback(
    (
      text: string,
      tone: "info" | "success" | "warn" | "error" = "info",
      action?: { label: string; onClick: () => void },
    ) => {
      setSocialNotice({ text, tone, action });
      if (socialNoticeTimerRef.current !== null) {
        window.clearTimeout(socialNoticeTimerRef.current);
      }
      socialNoticeTimerRef.current = window.setTimeout(() => {
        socialNoticeTimerRef.current = null;
        setSocialNotice(null);
      }, action ? 6000 : 4500);
    },
    [],
  );

  const dismissBuzzToast = useCallback(() => {
    if (buzzToastTimerRef.current !== null) {
      window.clearTimeout(buzzToastTimerRef.current);
      buzzToastTimerRef.current = null;
    }
    setBuzzToastHovered(false);
    setBuzzToast(null);
  }, []);

  return {
    dismissToastError, dismissScheduleAlert, showScheduleAlert, dismissCallNotice, showCallNotice,
    dismissSocialNotice, showSocialNotice, dismissBuzzToast,
  };
}

export type AlertsModel = ReturnType<typeof useAlerts>;
