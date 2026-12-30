import { useRef, useState } from "react";
import {
  type CliWatermarkTracker, loadTezaPresenceShareEnabled, type PassiveTezaPeerRecord,
} from "../../utils/tezaPresence";
import type { LanTezaPeerDto } from "../../types";

export function usePeerState() {
  const [shareTezaPresence, setShareTezaPresence] = useState<boolean>(() =>
    loadTezaPresenceShareEnabled(),
  );
  const [lanTezaPeersByUid, setLanTezaPeersByUid] = useState<Record<string, LanTezaPeerDto>>({});
  const [passiveTezaPeersByUid, setPassiveTezaPeersByUid] = useState<
    Record<string, PassiveTezaPeerRecord>
  >({});
  const passiveTezaPeersRef = useRef<Record<string, PassiveTezaPeerRecord>>({});
  passiveTezaPeersRef.current = passiveTezaPeersByUid;
  const cliWatermarkTrackerRef = useRef<CliWatermarkTracker>(new Map());

  return {
    setShareTezaPresence, shareTezaPresence, lanTezaPeersByUid, setLanTezaPeersByUid,
    passiveTezaPeersByUid, setPassiveTezaPeersByUid, passiveTezaPeersRef, cliWatermarkTrackerRef,
  };
}

export type PeerStateModel = ReturnType<typeof usePeerState>;
