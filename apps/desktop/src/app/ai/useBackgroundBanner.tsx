import { useMemo } from "react";
import { AlertCircle, Check, Loader2, Shield, Sparkles, X } from "lucide-react";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { LockStateModel } from "../security/useLockState";
import type { AssistantModel } from "./useAssistant";
import type { AssistantNavigationModel } from "./useAssistantNavigation";
import type { SessionActionsModel } from "./useSessionActions";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  lockState: Pick<LockStateModel, "isLocked">;
  assistant: Pick<AssistantModel,
    | "aiChatOpen" | "pendingAiApprovals" | "aiBackgroundNotice" | "setAiBackgroundNotice"
    | "quickApprovalBusyId" | "setQuickApprovalBusyId" | "quickApprovalNow"
  >;
  assistantNavigation: Pick<AssistantNavigationModel, "handleOpenAiChat">;
  sessionActions: Pick<SessionActionsModel, "handleResolveAiApproval">;
}

export function useBackgroundBanner({
  environment: { t },
  lockState: { isLocked },
  assistant: {
    aiChatOpen, pendingAiApprovals, aiBackgroundNotice, setAiBackgroundNotice, quickApprovalBusyId,
    setQuickApprovalBusyId, quickApprovalNow,
  },
  assistantNavigation: { handleOpenAiChat },
  sessionActions: { handleResolveAiApproval },
}: Inputs) {
  const aiBackgroundBanner = useMemo(() => {
    if (aiChatOpen || isLocked) return null;
    if (pendingAiApprovals.length > 0) {
      const req = pendingAiApprovals[0];
      const busy = quickApprovalBusyId === req.approval_id;
      const isHighRisk =
        req.risk === "high" ||
        req.tool_name === "win_run_powershell" ||
        req.tool_name === "win_write_file";
      const createdMs = req.created_ts > 1e12 ? req.created_ts : req.created_ts * 1000;
      const remSec =
        req.created_ts > 0 && req.timeout_secs > 0
          ? Math.max(0, Math.ceil((createdMs + req.timeout_secs * 1000 - quickApprovalNow) / 1000))
          : null;
      return (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
          style={{
            background: isHighRisk ? "var(--danger-bg)" : "rgba(245, 158, 11, 0.14)",
            borderBottom: isHighRisk
              ? "1px solid rgba(239, 68, 68, 0.42)"
              : "1px solid rgba(245, 158, 11, 0.35)",
            color: "var(--text-primary)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Shield
              className="h-4 w-4 shrink-0"
              style={{ color: isHighRisk ? "var(--danger-text)" : "var(--status-warn-text)" }}
            />
            <div className="min-w-0 flex-1">
              <span
                className="font-semibold"
                style={{ color: isHighRisk ? "var(--danger-text)" : undefined }}
              >
                {isHighRisk ? t("aiBgHighRiskNotice") : t("aiBgApprovalBannerPrefix")}
                {pendingAiApprovals.length > 1 ? ` (+${pendingAiApprovals.length - 1})` : ""}:{" "}
              </span>
              <span className="truncate font-medium">{req.title || req.tool_name}</span>
              {req.summary && <span className="ml-1.5 opacity-80">— {req.summary}</span>}
              {remSec !== null && (
                <span className="ml-1.5 font-mono text-[11px] opacity-75">({remSec}s)</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!isHighRisk && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (busy) return;
                  setQuickApprovalBusyId(req.approval_id);
                  void handleResolveAiApproval(req.approval_id, "allow_once").finally(() => {
                    setQuickApprovalBusyId((cur) => (cur === req.approval_id ? null : cur));
                  });
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11.5px] font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-55"
              >
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                <span>{t("aiApprovalAllowOnce")}</span>
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (busy) return;
                setQuickApprovalBusyId(req.approval_id);
                void handleResolveAiApproval(req.approval_id, "deny").finally(() => {
                  setQuickApprovalBusyId((cur) => (cur === req.approval_id ? null : cur));
                });
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-90 disabled:opacity-55"
              style={{
                background: "var(--danger-bg)",
                color: "var(--danger-text)",
                border: "1px solid rgba(239, 68, 68, 0.35)",
              }}
            >
              <X className="h-3 w-3" />
              <span>{t("aiApprovalDeny")}</span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenAiChat(req.session_id)}
              className={
                isHighRisk
                  ? "tf-btn rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                  : "hover-menu rounded-lg px-2 py-1 text-[11.5px] font-medium"
              }
              style={
                isHighRisk
                  ? undefined
                  : {
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--accent)",
                    }
              }
            >
              {isHighRisk ? t("aiBgInspectAndApproveBtn") : t("aiBgOpenAiBtn")}
            </button>
          </div>
        </div>
      );
    }
    if (aiBackgroundNotice) {
      return (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
          style={{
            background:
              aiBackgroundNotice.tone === "done"
                ? "rgba(16, 185, 129, 0.12)"
                : "var(--danger-bg)",
            borderBottom:
              aiBackgroundNotice.tone === "done"
                ? "1px solid rgba(16, 185, 129, 0.32)"
                : "1px solid rgba(239, 68, 68, 0.32)",
            color: "var(--text-primary)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {aiBackgroundNotice.tone === "done" ? (
              <Sparkles className="h-4 w-4 shrink-0" style={{ color: "var(--status-success-text)" }} />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" style={{ color: "var(--danger-text)" }} />
            )}
            <div className="min-w-0 flex-1 truncate">
              <span className="font-semibold">
                {aiBackgroundNotice.tone === "done"
                  ? t("aiBgCompletedTitle")
                  : t("aiBgErrorTitle")}
              </span>
              {aiBackgroundNotice.preview && (
                <span className="ml-1.5 opacity-80">· {aiBackgroundNotice.preview}</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleOpenAiChat(aiBackgroundNotice.sessionId)}
              className="tf-btn rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
            >
              {t("aiBgViewNowBtn")}
            </button>
            <button
              type="button"
              onClick={() => setAiBackgroundNotice(null)}
              className="hover-menu rounded-lg p-1"
              style={{ color: "var(--text-secondary)" }}
              title={t("close")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      );
    }
    return null;
  }, [
    aiChatOpen,
    isLocked,
    pendingAiApprovals,
    quickApprovalBusyId,
    quickApprovalNow,
    handleResolveAiApproval,
    handleOpenAiChat,
    aiBackgroundNotice,
    t,
  ]);

  return {
    aiBackgroundBanner,
  };
}

export type BackgroundBannerModel = ReturnType<typeof useBackgroundBanner>;
