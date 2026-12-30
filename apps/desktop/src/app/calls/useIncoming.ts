import { useCallback } from "react";
import { resolveIncomingCallPresentation, shouldShowVideoOverlay } from "../../utils/callState";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { CallStateModel } from "./useCallState";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authed">;
  lockState: Pick<LockStateModel, "isLocked">;
  callState: Pick<CallStateModel,
    | "callState" | "incomingCallDismiss" | "setIncomingCallDismiss"
    | "setMutedIncomingRingCallId" | "videoOverlayMode"
  >;
}

export function useIncoming({
  environment: { isPopoutMode },
  account: { authed },
  lockState: { isLocked },
  callState: {
    callState, incomingCallDismiss, setIncomingCallDismiss, setMutedIncomingRingCallId,
    videoOverlayMode,
  },
}: Inputs) {
  const hasActiveVideoCall = Boolean(
    authed &&
      !isLocked &&
      callState.active &&
      callState.active.call_type === "DirectVideo" &&
      callState.phase !== "idle" &&
      callState.phase !== "incoming_ringing",
  );
  const showVideoOverlay = Boolean(
    authed &&
      !isLocked &&
      shouldShowVideoOverlay(callState.active, videoOverlayMode === "minimized"),
  );
  const incomingCallPresentation = resolveIncomingCallPresentation(
    callState.active,
    incomingCallDismiss,
  );
  const incomingCallModalOpen = Boolean(
    authed && !isPopoutMode && !isLocked && incomingCallPresentation === "modal",
  );
  const incomingCallBarVisible = Boolean(
    authed && !isPopoutMode && !isLocked && incomingCallPresentation === "minimized",
  );
  const handleMinimizeIncomingCall = useCallback((callId: number) => {
    setIncomingCallDismiss({ callId, mode: "minimized" });
    setMutedIncomingRingCallId(callId);
  }, []);
  const handleHideIncomingCallBar = useCallback((callId: number) => {
    setIncomingCallDismiss({ callId, mode: "hidden" });
    setMutedIncomingRingCallId(callId);
  }, []);
  const handleExpandIncomingCall = useCallback(() => {
    setIncomingCallDismiss(null);
  }, []);
  const handleMuteIncomingRingtone = useCallback((callId: number) => {
    setMutedIncomingRingCallId(callId);
  }, []);

  return {
    hasActiveVideoCall, showVideoOverlay, incomingCallModalOpen, incomingCallBarVisible,
    handleMinimizeIncomingCall, handleHideIncomingCallBar, handleExpandIncomingCall,
    handleMuteIncomingRingtone,
  };
}

export type IncomingModel = ReturnType<typeof useIncoming>;
