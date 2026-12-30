import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TextStyleSpanDto } from "../../types";
import type { MemeStudioSession } from "./memeSession";
import type { AccountModel } from "../session/useAccount";

interface Inputs {
  account: Pick<AccountModel, "authed" | "myProfile">;
}

export function useEditors({
  account: { authed, myProfile },
}: Inputs) {
  const [memeStudio, setMemeStudio] = useState<MemeStudioSession | null>(null);
  const memeStudioRef = useRef<MemeStudioSession | null>(null);
  const closeMemeStudio = useCallback(() => {
    memeStudioRef.current = null;
    setMemeStudio(null);
  }, []);
  useLayoutEffect(() => () => {
    memeStudioRef.current = null;
  }, []);
  const [aiComposeModalState, setAiComposeModalState] = useState<{
    view: "text" | "card";
    action: "draft" | "send";
    preset: string;
    recipientName: string;
    targetName: string;
    targetThreadId: string;
    accountUid: string | undefined;
    apply?: (text: string, styles: TextStyleSpanDto[]) => void;
  } | null>(null);
  useEffect(() => {
    if (aiComposeModalState && (!authed || aiComposeModalState.accountUid !== myProfile?.uid)) {
      setAiComposeModalState(null);
    }
  }, [aiComposeModalState, authed, myProfile?.uid]);

  return {
    memeStudio, setMemeStudio, memeStudioRef, closeMemeStudio, aiComposeModalState,
    setAiComposeModalState,
  };
}

export type EditorsModel = ReturnType<typeof useEditors>;
