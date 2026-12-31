import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "./useAccount";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  account: Pick<AccountModel,
    | "setQrSvg" | "setQrStatus" | "setQrError" | "setQrTimeoutSec" | "setQrIssuedAtMs"
    | "setQrRefreshing" | "qrRefreshingRef"
  >;
}

export function useSignIn({
  environment: { tRef },
  account: {
    setQrSvg, setQrStatus, setQrError, setQrTimeoutSec, setQrIssuedAtMs, setQrRefreshing,
    qrRefreshingRef,
  },
}: Inputs) {
  const refreshQr = useCallback(async () => {
    if (qrRefreshingRef.current) return;
    qrRefreshingRef.current = true;
    setQrRefreshing(true);
    setQrError(null);
    setQrStatus(tRef.current("qrStatusLoading"));
    try {
      const res = await bridge.startQr();
      setQrSvg(res.qr_svg);
      setQrTimeoutSec(res.qr_timeout > 0 ? res.qr_timeout : 180);
      setQrIssuedAtMs(Date.now());
      setQrStatus(tRef.current("qrStatusScanPrompt"));
    } catch (err) {
      setQrError(String(err));
      setQrStatus(tRef.current("qrStatusConnectFailed"));
    } finally {
      qrRefreshingRef.current = false;
      setQrRefreshing(false);
    }
  }, []);

  return {
    refreshQr,
  };
}

export type SignInModel = ReturnType<typeof useSignIn>;
