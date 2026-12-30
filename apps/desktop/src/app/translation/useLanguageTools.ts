import { useTranslation } from "../../features/translation";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { AssistantModel } from "../ai/useAssistant";
import type { RelayStateModel } from "../session/useRelayState";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "selectedId" | "messages" | "selectedIdRef">;
  assistant: Pick<AssistantModel, "aiConfigRef">;
  relayState: Pick<RelayStateModel, "relayCfgRef">;
}

export function useLanguageTools({
  account: { authed },
  feedback: { showError },
  inbox: { selectedId, messages, selectedIdRef },
  assistant: { aiConfigRef },
  relayState: { relayCfgRef },
}: Inputs) {
  const {
    translateCfg, setTranslateCfg, translateModalOpen, setTranslateModalOpen,
    aiTranslateSetupOpen, setAiTranslateSetupOpen, draftTranslateResumeSeq,
    pendingTranslateActionRef, translationsByMsg, setTranslationsByMsg, setThreadAutoTranslate,
    threadTranslating, activeThreadLang, translateBatchMessages, handleTranslateSingle,
    handleToggleThreadTranslate, handleOpenDraftAiTranslateSetup, handleAiTranslateSetupReady,
    applyTranslationConfig, clearTranslationCache, resetTranslations, trimTranslationCache,
  } = useTranslation({ selectedId, selectedIdRef, messages, authed, relayCfgRef, aiConfigRef, showError });

  return {
    activeThreadLang, aiTranslateSetupOpen, applyTranslationConfig, clearTranslationCache,
    draftTranslateResumeSeq, handleAiTranslateSetupReady, handleOpenDraftAiTranslateSetup,
    handleToggleThreadTranslate, handleTranslateSingle, pendingTranslateActionRef, resetTranslations,
    setAiTranslateSetupOpen, setThreadAutoTranslate, setTranslateCfg, setTranslateModalOpen,
    setTranslationsByMsg, threadTranslating, translateBatchMessages, translateCfg,
    translateModalOpen, translationsByMsg, trimTranslationCache,
  };
}

export type LanguageToolsModel = ReturnType<typeof useLanguageTools>;
