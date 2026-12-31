import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import { AiChatPanel } from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { AssistantModel } from "./useAssistant";
import type { RelayStateModel } from "../session/useRelayState";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { AssistantNavigationModel } from "./useAssistantNavigation";
import type { SendPromptModel } from "./useSendPrompt";
import type { SessionActionsModel } from "./useSessionActions";
import type { AssistantTasksModel } from "./useAssistantTasks";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "setSettingsInitialTab">;
  assistant: Pick<AssistantModel,
    | "aiConfig" | "setAiChatOpen" | "aiMessages" | "aiSessions" | "activeAiSessionId"
    | "aiIsStreaming" | "aiError" | "setAiError" | "pendingAiApprovals" | "aiEmergencyStopping"
    | "aiDraftBySession" | "setAiDraftBySession"
  >;
  relayState: Pick<RelayStateModel, "relayCfg">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
  assistantNavigation: Pick<AssistantNavigationModel,
    | "handleAiInstallZeroClaw" | "handleAiListModels" | "handleAiQuickSwitchConfig"
    | "handleAntigravityLogin" | "handleInstallAntigravity" | "handleProbeAntigravity"
    | "handleSubscribeAntigravityProgress" | "handleSubscribeZeroClawProgress"
  >;
  sendPrompt: SendPromptModel;
  sessionActions: SessionActionsModel;
  assistantTasks: Pick<AssistantTasksModel, "handleAiEmergencyStop" | "handleAiRunZeroClawCommand">;
}

export function AssistantWorkspace({
  environment: { t },
  layoutState: { setMobilePane },
  preferences: { setSettingsOpen, setSettingsInitialTab },
  assistant: {
    aiConfig, setAiChatOpen, aiMessages, aiSessions, activeAiSessionId, aiIsStreaming, aiError,
    setAiError, pendingAiApprovals, aiEmergencyStopping, aiDraftBySession, setAiDraftBySession,
  },
  relayState: { relayCfg },
  responsiveLayout: { layout },
  assistantNavigation: {
    handleAiInstallZeroClaw, handleAiListModels, handleAiQuickSwitchConfig, handleAntigravityLogin,
    handleInstallAntigravity, handleProbeAntigravity, handleSubscribeAntigravityProgress,
    handleSubscribeZeroClawProgress,
  },
  sendPrompt: { handleAiSend },
  sessionActions: {
    handleAiSelectSession, handleAiCreateSession, handleAiRenameSession, handleAiDeleteSession,
    handleAiClearHistory, handleAiCancelStream, handleResolveAiApproval,
  },
  assistantTasks: { handleAiEmergencyStop, handleAiRunZeroClawCommand },
}: Inputs) {
  return (
    <Suspense
      fallback={
        <div
          className="flex flex-1 items-center justify-center gap-2 text-sm"
          style={{ color: "var(--text-secondary)" }}
        >
          <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
          <span>{t("loadingPanelLabel")}</span>
        </div>
      }
    >
      <AiChatPanel
        config={aiConfig}
        relayEnabled={Boolean(relayCfg?.enabled)}
        messages={aiMessages}
        sessions={aiSessions}
        activeSessionId={activeAiSessionId}
        isStreaming={aiIsStreaming}
        error={aiError}
        tezaAccessLevel={aiConfig?.teza_access_level}
        systemAccessLevel={aiConfig?.system_access_level}
        pendingApprovals={pendingAiApprovals}
        emergencyStopping={aiEmergencyStopping}
        draft={aiDraftBySession[activeAiSessionId] ?? ""}
        onDraftChange={(val) =>
          setAiDraftBySession((prev) => ({
            ...prev,
            [activeAiSessionId]: val,
          }))
        }
        onSend={(prompt) => void handleAiSend(prompt)}
        onCancelStream={handleAiCancelStream}
        onClearHistory={() => void handleAiClearHistory()}
        onSelectSession={(sessionId) => void handleAiSelectSession(sessionId)}
        onCreateSession={handleAiCreateSession}
        onRenameSession={handleAiRenameSession}
        onDeleteSession={handleAiDeleteSession}
        onRunCommand={handleAiRunZeroClawCommand}
        onOpenSettings={() => {
          setSettingsInitialTab("ai");
          setSettingsOpen(true);
        }}
        onClose={() => {
          setAiChatOpen(false);
          if (layout.mode === "single") setMobilePane("list");
        }}
        onQuickSwitchConfig={handleAiQuickSwitchConfig}
        onListModels={handleAiListModels}
        onInstallZeroClaw={handleAiInstallZeroClaw}
        onSubscribeInstallProgress={handleSubscribeZeroClawProgress}
        onProbeAntigravity={handleProbeAntigravity}
        onInstallAntigravity={handleInstallAntigravity}
        onAntigravityLogin={handleAntigravityLogin}
        onSubscribeAntigravityInstallProgress={handleSubscribeAntigravityProgress}
        onClearError={() => setAiError(null)}
        onResolveApproval={handleResolveAiApproval}
        onEmergencyStop={handleAiEmergencyStop}
      />
    </Suspense>
  );
}
