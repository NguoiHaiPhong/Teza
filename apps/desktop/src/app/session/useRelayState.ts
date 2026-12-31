import { useRef, useState } from "react";
import type { RelayConfigSummary } from "../../types";

export function useRelayState() {
  const [relayCfg, setRelayCfg] = useState<RelayConfigSummary | null>(null);
  const relayCfgRef = useRef<RelayConfigSummary | null>(relayCfg);
  relayCfgRef.current = relayCfg;
  const [relayCfgLoaded, setRelayCfgLoaded] = useState(false);
  const [focusRelaySettings, setFocusRelaySettings] = useState(false);

  return {
    relayCfg, setRelayCfg, relayCfgRef, relayCfgLoaded, setRelayCfgLoaded, focusRelaySettings,
    setFocusRelaySettings,
  };
}

export type RelayStateModel = ReturnType<typeof useRelayState>;
