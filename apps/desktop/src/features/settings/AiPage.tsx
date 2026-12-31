import { Suspense, lazy } from "react";
import {
    Bot, Languages,
    Loader2, Sparkles, Volume2
} from "lucide-react";
import { bridge } from "../../bridge";
import { useI18n } from "../../i18n";
import { formatTranslateProviderLabel } from "../../utils/translateBatch";

import type { SettingsModalProps, CanonicalSettingsTab } from "./types";
import { SubTabBar, ToggleRow } from "./Controls";
import type { useAiSettings } from "./useAiSettings";

const AiSettingsSection = lazy(() => import("../../components/AiSettingsSection"));
const TtsSettingsSection = lazy(() =>
  import("../../components/TtsSettingsSection").then((m) => ({ default: m.TtsSettingsSection })),
);
const SttSettingsSection = lazy(() =>
  import("../../components/SttSettingsSection").then((m) => ({ default: m.SttSettingsSection })),
);

interface Props {
  getSubTab: (tab: CanonicalSettingsTab) => string;
  requestSubTabChange: (tab: CanonicalSettingsTab, subTab: string) => void;
  onToggleShowTezaAiCard: SettingsModalProps["onToggleShowTezaAiCard"];
  showTezaAiCard: SettingsModalProps["showTezaAiCard"];
  relayCfg: SettingsModalProps["relayCfg"];
  threads: Exclude<SettingsModalProps["threads"], undefined>;
  emergencyStopping: Exclude<SettingsModalProps["emergencyStopping"], undefined>;
  onAiConfigChange: SettingsModalProps["onAiConfigChange"];
  onProbeAntigravity: SettingsModalProps["onProbeAntigravity"];
  onInstallAntigravity: SettingsModalProps["onInstallAntigravity"];
  onAntigravityLogin: SettingsModalProps["onAntigravityLogin"];
  onSubscribeAntigravityInstallProgress: SettingsModalProps["onSubscribeAntigravityInstallProgress"];
  onOpenAiChat: SettingsModalProps["onOpenAiChat"];
  requestOpenAiChat: () => void;
  onEmergencyStop: SettingsModalProps["onEmergencyStop"];
  translateCfg: SettingsModalProps["translateCfg"];
  aiConfig: Exclude<SettingsModalProps["aiConfig"], undefined>;
  onClose: SettingsModalProps["onClose"];
  onOpenTranslateModal: SettingsModalProps["onOpenTranslateModal"];
  customFolders: Exclude<SettingsModalProps["customFolders"], undefined>;
  onTtsConfigChange: SettingsModalProps["onTtsConfigChange"];
  state: ReturnType<typeof useAiSettings>;
}

export function AiPage({
  getSubTab, requestSubTabChange, onToggleShowTezaAiCard, showTezaAiCard, relayCfg, threads,
  emergencyStopping, onAiConfigChange, onProbeAntigravity, onInstallAntigravity,
  onAntigravityLogin, onSubscribeAntigravityInstallProgress, onOpenAiChat, requestOpenAiChat,
  onEmergencyStop, translateCfg, aiConfig, onClose, onOpenTranslateModal, customFolders,
  onTtsConfigChange, state,
}: Props) {
  const {
    aiDirtyRef, aiLocalConfig, aiLoading, aiMcpStatus, aiToolAuditLogs, setAiLocalConfig,
    refreshAiMcpAndAudit,
  } = state;
  const { lang, t, translateCode } = useI18n();
  return (
    <>
      <SubTabBar
        activeId={getSubTab("ai")}
        onSelect={(id) => requestSubTabChange("ai", id)}
        items={[
          { id: "assistant", label: lang === "en" ? "AI Assistant" : lang === "ko" ? "AI 어시스턴트" : "Trợ lý AI", icon: Bot },
          { id: "translate", label: t("tabTranslate"), icon: Languages },
          { id: "tts", label: t("tabTtsVoice"), icon: Volume2 },
        ]}
      />
      <div className="space-y-5 p-5">
        {getSubTab("ai") === "assistant" && (

    <div data-setting-id="ai-assistant" className="space-y-4">
      {onToggleShowTezaAiCard && (
        <div
          className="rounded-xl px-4 py-1"
          style={{ background: "var(--bg-surface)" }}
        >
          <ToggleRow
            icon={<Sparkles className="h-4 w-4" />}
            label={
              lang === "en"
                ? "Show Teza AI shortcut on sidebar rail"
                : lang === "ko"
                  ? "왼쪽 탐색 바에 Teza AI 바로가기 표시"
                  : "Hiển thị lối tắt Teza AI trên thanh điều hướng"
            }
            desc={
              lang === "en"
                ? "Keep the Teza AI button visible on the left navigation rail for quick access anytime."
                : lang === "ko"
                  ? "언제든 빠르게 열 수 있도록 왼쪽 탐색 바에 Teza AI 버튼을 표시합니다."
                  : "Ghim nút Trợ lý AI Teza ở thanh bên trái để mở trò chuyện nhanh bất cứ lúc nào."
            }
            checked={showTezaAiCard ?? true}
            onChange={onToggleShowTezaAiCard}
          />
        </div>
      )}
      <Suspense
        fallback={
          <div
            className="flex items-center justify-center gap-2 rounded-xl p-6 text-xs"
            style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
          >
            <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
            <span>{t("loadingPanelLabel")}</span>
          </div>
        }
      >
        <AiSettingsSection
          config={aiLocalConfig}
          loading={aiLoading}
          relayEnabled={Boolean(relayCfg?.enabled)}
          threads={threads}
          mcpStatus={aiMcpStatus}
          auditLogs={aiToolAuditLogs}
          emergencyStopping={emergencyStopping}
          onSave={async (update) => {
            const saved = await bridge.aiUpdateConfig(update);
            try {
              localStorage.setItem("teza.aiAutoProbeCompleted", "1");
            } catch {
            }
            setAiLocalConfig(saved);
            onAiConfigChange?.(saved);
            void refreshAiMcpAndAudit();
            return saved;
          }}
          onProbeCli={(cliPath, gatewayUrl) => bridge.aiProbeCli(cliPath, gatewayUrl)}
          onListModels={(baseUrl, apiKey) => bridge.aiListModels(baseUrl, apiKey)}
          onInstallZeroClaw={async () => {
            const res = await bridge.aiInstallZeroClaw();
            setAiLocalConfig(res.config);
            onAiConfigChange?.(res.config);
            return res;
          }}
          onSubscribeInstallProgress={(handler) =>
            bridge.onZeroClawInstallProgress(handler)
          }
          onProbeAntigravity={(cliPath) =>
            onProbeAntigravity
              ? onProbeAntigravity(cliPath)
              : bridge.aiProbeAntigravity(cliPath)
          }
          onInstallAntigravity={async () => {
            const res = await (onInstallAntigravity
              ? onInstallAntigravity()
              : bridge.aiInstallAntigravity());
            setAiLocalConfig(res.config);
            onAiConfigChange?.(res.config);
            return res;
          }}
          onAntigravityLogin={(methodId) =>
            onAntigravityLogin
              ? onAntigravityLogin(methodId)
              : bridge.aiAntigravityLogin(methodId)
          }
          onSubscribeAntigravityInstallProgress={(handler) =>
            onSubscribeAntigravityInstallProgress
              ? onSubscribeAntigravityInstallProgress(handler)
              : bridge.onAntigravityInstallProgress(handler)
          }
          onOpenAiChat={onOpenAiChat ? requestOpenAiChat : undefined}
          onPickAllowedRootDir={(title) => bridge.aiPickAllowedRootDir(title)}
          onDirtyChange={(dirty) => {
            aiDirtyRef.current = dirty;
          }}
          onRefreshMcpAudit={refreshAiMcpAndAudit}
          onEmergencyStop={async () => {
            try {
              if (onEmergencyStop) {
                await onEmergencyStop();
              } else {
                await bridge.aiEmergencyStop();
              }
            } finally {
              await refreshAiMcpAndAudit();
            }
          }}
        />
      </Suspense>
    </div>
        )}

        {getSubTab("ai") === "translate" && (

    <section data-setting-id="translate-config" className="space-y-3">
      <h4
        className="text-xs font-semibold uppercase tracking-wider"
        style={{ color: "var(--text-secondary)" }}
      >
        {t("translateConfigHeading")}
      </h4>
      <div
        className="flex items-center justify-between gap-3 rounded-xl p-4"
        style={{ background: "var(--bg-surface)" }}
      >
        <div className="flex items-center gap-3">
          <Languages className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
          <div>
            <div className="text-[14px] font-semibold">{t("translateConfigTitle")}</div>
            <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {t("translateConfigSummary", {
                provider: formatTranslateProviderLabel(translateCfg?.provider, aiConfig),
                lang: translateCfg?.target_lang || "VI",
                uiLang: translateCode,
              })}
            </div>
            <div className="mt-1.5 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>
              {translateCfg?.detect_mode === "local_smart_skip"
                ? t("translateModeBadgeLocal")
                : t("translateModeBadgeApi")}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenTranslateModal();
          }}
          className="tf-btn shrink-0 rounded-xl px-3.5 py-2 text-xs font-semibold"
        >
          {t("translateApiBtn")}
        </button>
      </div>
    </section>
        )}

        {getSubTab("ai") === "tts" && (
          <Suspense
            fallback={
              <div
                className="flex items-center justify-center gap-2 rounded-xl p-6 text-xs"
                style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
              >
                <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                <span>{t("loadingPanelLabel")}</span>
              </div>
            }
          >
            <TtsSettingsSection
              customFolders={customFolders}
              onConfigUpdated={onTtsConfigChange}
            />
            <div className="mt-4">
              <SttSettingsSection />
            </div>
          </Suspense>
        )}
      </div>
    </>
  );
}
