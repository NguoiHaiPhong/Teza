import { createContext, useContext, type ReactNode } from "react";
import type { TezaPeerDisplayStatus } from "../utils/tezaPresence";

type TezaPeerLookup = (uid?: string | null) => TezaPeerDisplayStatus | null;

const DEFAULT_LOOKUP: TezaPeerLookup = () => null;

const TezaPresenceContext = createContext<TezaPeerLookup>(DEFAULT_LOOKUP);

export function TezaPresenceProvider({
  getPeerStatus,
  children,
}: {
  getPeerStatus: TezaPeerLookup;
  children: ReactNode;
}) {
  return (
    <TezaPresenceContext.Provider value={getPeerStatus}>
      {children}
    </TezaPresenceContext.Provider>
  );
}

export function useTezaPeerStatus(uid?: string | null): TezaPeerDisplayStatus | null {
  const lookup = useContext(TezaPresenceContext);
  return uid ? lookup(uid) : null;
}
