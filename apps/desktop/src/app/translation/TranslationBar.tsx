import { Languages, RefreshCw, Settings } from "lucide-react";
import { formatTranslateProviderLabel } from "../../utils/translateBatch";
import { AiSummaryBanner } from "../../components/AiSummarySlot";
import { TRANSLATE_LANG_OPTIONS } from "./languages";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { InboxModel } from "../conversation/useInbox";
import type { PreferencesModel } from "../settings/usePreferences";
import type { AssistantModel } from "../ai/useAssistant";
import type { LanguageToolsModel } from "./useLanguageTools";
import type { AssistantTasksModel } from "../ai/useAssistantTasks";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  inbox: Pick<InboxModel, "messages" | "activeThread">;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "setSettingsInitialTab">;
  assistant: Pick<AssistantModel, "aiConfig">;
  languageTools: Pick<LanguageToolsModel,
    | "activeThreadLang" | "handleToggleThreadTranslate" | "setThreadAutoTranslate"
    | "setTranslateModalOpen" | "threadTranslating" | "translateBatchMessages" | "translateCfg"
  >;
  assistantTasks: Pick<AssistantTasksModel, "handleSummarizeUnread" | "handleDismissSummary">;
}

export function TranslationBar({
  environment: { t },
  inbox: { messages, activeThread },
  preferences: { setSettingsOpen, setSettingsInitialTab },
  assistant: { aiConfig },
  languageTools: {
    activeThreadLang, handleToggleThreadTranslate, setThreadAutoTranslate, setTranslateModalOpen,
    threadTranslating, translateBatchMessages, translateCfg,
  },
  assistantTasks: { handleSummarizeUnread, handleDismissSummary },
}: Inputs) {
  if (!activeThread) return null;
  return (
    <>
      {activeThreadLang && (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2 text-[13px]"
          style={{
            background: "var(--bg-surface)",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2">
            <Languages className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span className="font-medium">
              {t("translatingThreadTo")}
            </span>
            <select
              value={activeThreadLang}
              onChange={(e) => {
                const nextLang = e.target.value;
                setThreadAutoTranslate((prev) => ({
                  ...prev,
                  [activeThread.id]: nextLang,
                }));
              }}
              className="rounded-lg px-2 py-0.5 text-[13px] font-semibold outline-none"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border)",
                color: "var(--text-primary)",
              }}
            >
              {TRANSLATE_LANG_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
            {threadTranslating && (
              <span className="flex items-center gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                {t("translatingBatch")}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={threadTranslating || messages.length === 0}
              onClick={() => {
                if (!activeThreadLang) return;
                void translateBatchMessages(messages, activeThreadLang, false, true);
              }}
              className="hover-menu flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition disabled:opacity-50"
              style={{ color: "var(--text-secondary)" }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${threadTranslating ? "animate-spin" : ""}`} />
              {t("retranslateAll")}
            </button>
            <button
              type="button"
              onClick={() => setTranslateModalOpen(true)}
              className="hover-menu flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition"
              style={{ color: "var(--text-secondary)" }}
            >
              <Settings className="h-3.5 w-3.5" />
              {formatTranslateProviderLabel(translateCfg?.provider, aiConfig)}
            </button>
            <button
              type="button"
              onClick={handleToggleThreadTranslate}
              className="hover-menu rounded-lg px-2.5 py-1 text-xs font-semibold transition"
              style={{ color: "var(--accent)" }}
            >
              {t("stopTranslatingBtn")}
            </button>
          </div>
        </div>
      )}

      <AiSummaryBanner
        threadId={activeThread.id}
        onSummarize={(tid) => void handleSummarizeUnread(tid)}
        onDismiss={handleDismissSummary}
        onOpenAiSettings={() => {
          setSettingsInitialTab("ai");
          setSettingsOpen(true);
        }}
      />
    </>
  );
}
