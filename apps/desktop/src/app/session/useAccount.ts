import { useRef, useState } from "react";
import type { AccountProfile, ConnectionStatus, MessageDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
}

export function useAccount({
  environment: { t },
}: Inputs) {
  const [authChecking, setAuthChecking] = useState(true);
  const [authed, setAuthed] = useState(false);
  const [qrSvg, setQrSvg] = useState("");
  const [qrStatus, setQrStatus] = useState(() => t("qrStatusInit"));
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrTimeoutSec, setQrTimeoutSec] = useState<number | null>(null);
  const [qrIssuedAtMs, setQrIssuedAtMs] = useState<number | null>(null);
  const [qrRefreshing, setQrRefreshing] = useState(false);
  const [connStatus, setConnStatus] = useState<ConnectionStatus>("connecting");
  const [syncing, setSyncing] = useState(false);

  const [myProfile, setMyProfile] = useState<AccountProfile | null>(null);

  const myProfileRef = useRef<AccountProfile | null>(myProfile);

  const qrRefreshingRef = useRef(false);

  const bootedRef = useRef(false);
  const bootstrappedAuthRef = useRef(false);
  const bootstrappedMoreThreadsRef = useRef(false);
  const bootstrappedMessagesRef = useRef<{
    threadId: string;
    messages: MessageDto[];
    hasMore: boolean;
  } | null>(null);

  const prevConnStatusRef = useRef<ConnectionStatus>(connStatus);

  const authedRef = useRef<boolean>(authed);

  myProfileRef.current = myProfile;

  authedRef.current = authed;

  return {
    authChecking, setAuthChecking, authed, setAuthed, qrSvg, setQrSvg, qrStatus, setQrStatus,
    qrError, setQrError, qrTimeoutSec, setQrTimeoutSec, qrIssuedAtMs, setQrIssuedAtMs, qrRefreshing,
    setQrRefreshing, connStatus, setConnStatus, setSyncing, syncing, myProfile, setMyProfile,
    myProfileRef, qrRefreshingRef, bootedRef, bootstrappedAuthRef, bootstrappedMoreThreadsRef,
    bootstrappedMessagesRef, prevConnStatusRef, authedRef,
  };
}

export type AccountModel = ReturnType<typeof useAccount>;
