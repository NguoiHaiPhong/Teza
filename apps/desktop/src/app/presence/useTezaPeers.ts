import { useCallback, useEffect } from "react";
import { bridge, isTauri } from "../../bridge";
import {
  loadKnownTezaPeers, mergeLanPeersIntoPassive, observeMessagesForTezaPeers, resolveTezaPeerStatus,
  saveKnownTezaPeers, saveTezaPresenceShareEnabled,
} from "../../utils/tezaPresence";
import type { MessageDto, LanTezaPeerDto } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { PeerStateModel } from "./usePeerState";

interface Inputs {
  account: Pick<AccountModel, "myProfile" | "myProfileRef">;
  inbox: Pick<InboxModel, "messages">;
  peerState: PeerStateModel;
}

export function useTezaPeers({
  account: { myProfile, myProfileRef },
  inbox: { messages },
  peerState: {
    setShareTezaPresence, shareTezaPresence, lanTezaPeersByUid, setLanTezaPeersByUid,
    passiveTezaPeersByUid, setPassiveTezaPeersByUid, passiveTezaPeersRef, cliWatermarkTrackerRef,
  },
}: Inputs) {
  useEffect(() => {
    saveTezaPresenceShareEnabled(shareTezaPresence);
    if (isTauri()) {
      void bridge.setTezaPresenceSharing(shareTezaPresence).catch(() => undefined);
    }
  }, [shareTezaPresence]);

  const applyLanPeersList = useCallback((list: readonly LanTezaPeerDto[]) => {
    const ownUid = myProfileRef.current?.uid?.trim() || "";
    const nextLan: Record<string, LanTezaPeerDto> = {};
    for (const peer of list) {
      const uid = (peer.uid || "").trim();
      if (!uid || uid === ownUid) continue;
      nextLan[uid] = peer;
    }
    setLanTezaPeersByUid(nextLan);
    if (ownUid && list.length > 0) {
      const merged = mergeLanPeersIntoPassive(list, ownUid, passiveTezaPeersRef.current);
      if (merged.changed) {
        passiveTezaPeersRef.current = merged.peers;
        setPassiveTezaPeersByUid(merged.peers);
        saveKnownTezaPeers(ownUid, merged.peers);
      }
    }
  }, []);

  const observeIncomingTezaMessages = useCallback((batch: readonly MessageDto[]) => {
    const ownUid = myProfileRef.current?.uid?.trim() || "";
    if (!ownUid || batch.length === 0) return;
    const res = observeMessagesForTezaPeers(
      batch,
      ownUid,
      passiveTezaPeersRef.current,
      cliWatermarkTrackerRef.current,
    );
    if (res.changed) {
      passiveTezaPeersRef.current = res.peers;
      setPassiveTezaPeersByUid(res.peers);
      saveKnownTezaPeers(ownUid, res.peers);
    }
  }, []);

  const myAccountUid = myProfile?.uid?.trim() || "";
  useEffect(() => {
    cliWatermarkTrackerRef.current.clear();
    if (!myAccountUid) {
      passiveTezaPeersRef.current = {};
      setPassiveTezaPeersByUid({});
      return;
    }
    const loaded = loadKnownTezaPeers(myAccountUid);
    passiveTezaPeersRef.current = loaded;
    setPassiveTezaPeersByUid(loaded);
    if (isTauri()) {
      void bridge
        .getLanTezaPeers()
        .then((peers) => applyLanPeersList(peers))
        .catch(() => undefined);
    }
  }, [myAccountUid, applyLanPeersList]);

  useEffect(() => {
    if (messages.length === 0) return;
    observeIncomingTezaMessages(messages);
  }, [messages, observeIncomingTezaMessages]);

  const getTezaPeerStatus = useCallback(
    (uid?: string | null) =>
      resolveTezaPeerStatus(uid, lanTezaPeersByUid, passiveTezaPeersByUid),
    [lanTezaPeersByUid, passiveTezaPeersByUid],
  );

  const handleToggleShareTezaPresence = useCallback((enabled: boolean) => {
    setShareTezaPresence(enabled);
  }, []);

  return {
    applyLanPeersList, observeIncomingTezaMessages, myAccountUid, getTezaPeerStatus,
    handleToggleShareTezaPresence,
  };
}

export type TezaPeersModel = ReturnType<typeof useTezaPeers>;
