import { useCallback, useEffect } from "react";
import { bridge } from "../../bridge";
import { setRelayMediaRouting } from "../../utils/mediaCache";
import { setNetworkHealthState } from "../../utils/networkHealth";
import type { RelayConfigSummary } from "../../types";
import type { RelayStateModel } from "./useRelayState";

interface Inputs {
  relayState: Pick<RelayStateModel, "setRelayCfg" | "setRelayCfgLoaded">;
}

export function useRelayPreferences({
  relayState: { setRelayCfg, setRelayCfgLoaded },
}: Inputs) {
  const applyRelaySummary = useCallback((cfg: RelayConfigSummary) => {
    setRelayCfg(cfg);
    setRelayMediaRouting(Boolean(cfg.enabled && cfg.route_webview_media));
  }, []);

  useEffect(() => {
    void bridge
      .getRelayConfig()
      .then(applyRelaySummary)
      .catch(() => undefined)
      .finally(() => setRelayCfgLoaded(true));
    void bridge
      .getNetworkHealth()
      .then(setNetworkHealthState)
      .catch(() => undefined);
  }, [applyRelaySummary]);

  return {
    applyRelaySummary,
  };
}

export type RelayPreferencesModel = ReturnType<typeof useRelayPreferences>;
