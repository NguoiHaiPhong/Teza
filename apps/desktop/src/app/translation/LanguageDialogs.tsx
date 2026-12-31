import { Suspense } from "react";
import { TranslateSettingsModal, AiTranslateSetupModal } from "../shell/lazyWindows";
import type { LockStateModel } from "../security/useLockState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { AssistantModel } from "../ai/useAssistant";
import type { RelayStateModel } from "../session/useRelayState";
import type { LanguageToolsModel } from "./useLanguageTools";
import type { AssistantNavigationModel } from "../ai/useAssistantNavigation";

interface Inputs {
  lockState: Pick<LockStateModel, "effectiveLocked">;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "setSettingsInitialTab">;
  assistant: Pick<AssistantModel, "aiConfig">;
  relayState: Pick<RelayStateModel, "relayCfg">;
  languageTools: Pick<LanguageToolsModel,
    | "aiTranslateSetupOpen" | "applyTranslationConfig" | "clearTranslationCache"
    | "handleAiTranslateSetupReady" | "pendingTranslateActionRef" | "setAiTranslateSetupOpen"
    | "setTranslateModalOpen" | "translateCfg" | "translateModalOpen"
  >;
  assistantNavigation: Pick<AssistantNavigationModel,
    | "handleAiQuickSwitchConfig" | "handleAntigravityLogin" | "handleInstallAntigravity"
    | "handleProbeAntigravity" | "handleSubscribeAntigravityProgress"
  >;
}

export function LanguageDialogs({
  lockState: { effectiveLocked },
  preferences: { setSettingsOpen, setSettingsInitialTab },
  assistant: { aiConfig },
  relayState: { relayCfg },
  languageTools: {
    aiTranslateSetupOpen, applyTranslationConfig, clearTranslationCache, handleAiTranslateSetupReady,
    pendingTranslateActionRef, setAiTranslateSetupOpen, setTranslateModalOpen, translateCfg,
    translateModalOpen,
  },
  assistantNavigation: {
    handleAiQuickSwitchConfig, handleAntigravityLogin, handleInstallAntigravity,
    handleProbeAntigravity, handleSubscribeAntigravityProgress,
  },
}: Inputs) {
  return (
    <>
      {translateModalOpen && (
        <Suspense fallback={null}>
          <TranslateSettingsModal
            open={translateModalOpen}
            isLocked={effectiveLocked}
            config={translateCfg}
            aiConfig={aiConfig}
            relayEnabled={Boolean(relayCfg?.enabled)}
            onOpenAiTranslateSetup={() => {
              setTranslateModalOpen(false);
              pendingTranslateActionRef.current = null;
              setAiTranslateSetupOpen(true);
            }}
            onOpenAiSettings={() => {
              setTranslateModalOpen(false);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onClose={() => setTranslateModalOpen(false)}
            onSaved={applyTranslationConfig}
            onCacheCleared={clearTranslationCache}
          />
        </Suspense>
      )}
      {aiTranslateSetupOpen && (
        <Suspense fallback={null}>
          <AiTranslateSetupModal
            open={aiTranslateSetupOpen}
            isLocked={effectiveLocked}
            aiConfig={aiConfig}
            relayEnabled={Boolean(relayCfg?.enabled)}
            onProbeAntigravity={handleProbeAntigravity}
            onInstallAntigravity={handleInstallAntigravity}
            onAntigravityLogin={handleAntigravityLogin}
            onSubscribeAntigravityInstallProgress={handleSubscribeAntigravityProgress}
            onEnableAiConfig={handleAiQuickSwitchConfig}
            onReady={handleAiTranslateSetupReady}
            onOpenDeepLSettings={() => {
              pendingTranslateActionRef.current = null;
              setAiTranslateSetupOpen(false);
              setTranslateModalOpen(true);
            }}
            onOpenFullAiSettings={() => {
              pendingTranslateActionRef.current = null;
              setAiTranslateSetupOpen(false);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onClose={() => {
              pendingTranslateActionRef.current = null;
              setAiTranslateSetupOpen(false);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
