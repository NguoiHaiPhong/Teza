import { useMemo } from "react";
import { type PasscodeActiveCallBanner } from "../../components/PasscodeLockScreen";
import type { LockStateModel } from "../security/useLockState";
import type { CallStateModel } from "./useCallState";
import type { CallActionsModel } from "./useCallActions";

interface Inputs {
  lockState: Pick<LockStateModel, "effectiveLocked">;
  callState: Pick<CallStateModel, "callState">;
  callActions: Pick<CallActionsModel, "handleHangupCall" | "handleToggleCallMute">;
}

export function useLockedCallBanner({
  lockState: { effectiveLocked },
  callState: { callState },
  callActions: { handleHangupCall, handleToggleCallMute },
}: Inputs) {
  const passcodeActiveCallBanner = useMemo<PasscodeActiveCallBanner | null>(() => {
    const active = callState.active;
    if (!effectiveLocked || !active || callState.phase === "idle") return null;
    return {
      peerName: active.partner_name || active.partner_id,
      isVideo: active.call_type === "DirectVideo",
      muted: active.mic_muted,
      onToggleMute: () => void handleToggleCallMute(!active.mic_muted),
      onHangup: () => void handleHangupCall(),
    };
  }, [effectiveLocked, callState.active, callState.phase, handleToggleCallMute, handleHangupCall]);

  return {
    passcodeActiveCallBanner,
  };
}

export type LockedCallBannerModel = ReturnType<typeof useLockedCallBanner>;
