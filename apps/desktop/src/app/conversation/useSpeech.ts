import { useCallback } from "react";
import { ttsPlayer } from "../../utils/ttsPlayer";
import { sanitizeTextForSpeech } from "../../utils/ttsText";
import type { MessageDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";

interface Inputs {
  environment: Pick<EnvironmentModel, "uiLangRef">;
}

export function useSpeech({
  environment: { uiLangRef },
}: Inputs) {
  const handleSpeakMessage = useCallback((msg: MessageDto) => {
    const clean = sanitizeTextForSpeech(msg.text || "", 2400, uiLangRef.current);
    if (!clean) return;
    ttsPlayer.toggleSource(`msg:${msg.msg_id}`, {
      text: clean,
      label: msg.sender_name || "Teza",
    });
  }, []);

  return {
    handleSpeakMessage,
  };
}

export type SpeechModel = ReturnType<typeof useSpeech>;
