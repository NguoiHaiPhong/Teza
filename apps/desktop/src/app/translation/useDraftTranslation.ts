import { useMemo } from "react";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AssistantModel } from "../ai/useAssistant";
import type { RelayStateModel } from "../session/useRelayState";
import type { LanguageToolsModel } from "./useLanguageTools";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang">;
  assistant: Pick<AssistantModel, "aiConfig">;
  relayState: Pick<RelayStateModel, "relayCfg">;
  languageTools: Pick<LanguageToolsModel, "translateCfg">;
}

export function useDraftTranslation({
  environment: { lang },
  assistant: { aiConfig },
  relayState: { relayCfg },
  languageTools: { translateCfg },
}: Inputs) {
  const draftTranslateConfig = useMemo(
    () => ({
      preferredProvider: translateCfg?.provider ?? "ai",
      hasDeeplKey: Boolean(translateCfg?.has_deepl_key),
      aiEnabled: Boolean(aiConfig?.enabled),
      relayEnabled: Boolean(relayCfg?.enabled),
      defaultTargetLang: lang === "en" ? "VI" : "EN",
    }),
    [translateCfg?.provider, translateCfg?.has_deepl_key, aiConfig?.enabled, relayCfg?.enabled, lang],
  );

  return {
    draftTranslateConfig,
  };
}

export type DraftTranslationModel = ReturnType<typeof useDraftTranslation>;
