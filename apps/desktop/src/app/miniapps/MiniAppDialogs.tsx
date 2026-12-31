import { Suspense } from "react";
import { Blocks, Loader2, Shield, Sparkles, X } from "lucide-react";
import {
  MiniAppPermissionModal, MiniAppPostSummaryModal, MiniAppQuickBuilderModal,
} from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { MiniPanelModel } from "./useMiniPanel";
import type { AiBuilderModel } from "./useAiBuilder";
import type { MiniAppTargetsModel } from "./useMiniAppTargets";
import type { PostSummaryModel } from "./usePostSummary";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "threads" | "activeThread">;
  miniSessions: Pick<MiniSessionsModel,
    | "miniAppQuickBuilderCtx" | "setMiniAppQuickBuilderCtx" | "miniAppPermModal"
    | "miniAppPermModalBusy" | "miniAppPostSummaryReq" | "setMiniAppPostSummaryReq"
    | "miniAppPostSummarySending" | "pendingAiMiniAppBuild" | "setPendingAiMiniAppBuild"
    | "enablingMiniAppBuilder"
  >;
  miniPanel: Pick<MiniPanelModel, "handleResolveMiniAppPermModal">;
  aiBuilder: Pick<AiBuilderModel, "handleConfirmEnableAiMiniAppBuilder">;
  miniAppTargets: Pick<MiniAppTargetsModel, "miniAppGroupTargets" | "handleQuickBuilderCreated">;
  postSummary: PostSummaryModel;
}

export function MiniAppDialogs({
  environment: { t },
  lockState: { effectiveLocked },
  inbox: { threads, activeThread },
  miniSessions: {
    miniAppQuickBuilderCtx, setMiniAppQuickBuilderCtx, miniAppPermModal, miniAppPermModalBusy,
    miniAppPostSummaryReq, setMiniAppPostSummaryReq, miniAppPostSummarySending,
    pendingAiMiniAppBuild, setPendingAiMiniAppBuild, enablingMiniAppBuilder,
  },
  miniPanel: { handleResolveMiniAppPermModal },
  aiBuilder: { handleConfirmEnableAiMiniAppBuilder },
  miniAppTargets: { miniAppGroupTargets, handleQuickBuilderCreated },
  postSummary: { handleConfirmPostSummarySend, handleInsertPostSummaryToComposer },
}: Inputs) {
  return (
    <>
      <Suspense fallback={null}>
        <MiniAppPermissionModal
          open={Boolean(miniAppPermModal)}
          manifest={miniAppPermModal?.manifest ?? null}
          requestedPermissions={miniAppPermModal?.requestedPermissions ?? []}
          sha256={miniAppPermModal?.sha256}
          threadTitle={miniAppPermModal?.threadTitle ?? null}
          busy={miniAppPermModalBusy}
          onAllowGlobal={() => void handleResolveMiniAppPermModal("allow", false)}
          onAllowForThread={
            miniAppPermModal?.threadId
              ? () => void handleResolveMiniAppPermModal("allow", true)
              : undefined
          }
          onDeny={() => void handleResolveMiniAppPermModal("deny", false)}
        />
        <MiniAppPostSummaryModal
          request={miniAppPostSummaryReq}
          targetThreadTitle={
            (miniAppPostSummaryReq
              ? threads.find((th) => th.id === miniAppPostSummaryReq.thread_id)?.title
              : null) ||
            activeThread?.title ||
            miniAppPostSummaryReq?.thread_id ||
            ""
          }
          sending={miniAppPostSummarySending}
          onConfirmSend={(finalText) => void handleConfirmPostSummarySend(finalText)}
          onInsertToComposer={handleInsertPostSummaryToComposer}
          onCancel={() => setMiniAppPostSummaryReq(null)}
        />
        <MiniAppQuickBuilderModal
          open={miniAppQuickBuilderCtx.open}
          initialGroupId={miniAppQuickBuilderCtx.groupId}
          initialGroupTitle={miniAppQuickBuilderCtx.groupTitle}
          groupOptions={miniAppGroupTargets}
          onClose={() =>
            setMiniAppQuickBuilderCtx((prev) => ({ ...prev, open: false }))
          }
          onCreated={handleQuickBuilderCreated}
        />
      </Suspense>

      {pendingAiMiniAppBuild && !effectiveLocked && (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="miniapp-ai-builder-enable-title"
          onClick={() => {
            if (!enablingMiniAppBuilder) setPendingAiMiniAppBuild(null);
          }}
        >
          <div
            className="w-full max-w-md space-y-4 rounded-2xl p-5 shadow-2xl"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  <Sparkles className="h-4.5 w-4.5" />
                </span>
                <h3 id="miniapp-ai-builder-enable-title" className="text-sm font-semibold">
                  {t("miniAppAiBuilderEnableModalTitle")}
                </h3>
              </div>
              <button
                type="button"
                disabled={enablingMiniAppBuilder}
                onClick={() => setPendingAiMiniAppBuild(null)}
                className="hover-menu rounded-lg p-1 text-xs disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
                aria-label={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("miniAppAiBuilderEnableModalDesc")}
            </p>
            <div
              className="flex items-start gap-2 rounded-xl px-3 py-2 text-[11.5px] leading-relaxed"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t("aiMiniAppBuilderSafetyNote")}</span>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={enablingMiniAppBuilder}
                onClick={() => setPendingAiMiniAppBuild(null)}
                className="hover-menu rounded-xl px-3.5 py-2 text-xs font-medium disabled:opacity-50"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                disabled={enablingMiniAppBuilder}
                onClick={() => void handleConfirmEnableAiMiniAppBuilder()}
                className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition hover:opacity-90 disabled:opacity-60"
                style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
              >
                {enablingMiniAppBuilder ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{t("miniAppAiBuilderEnableModalEnabling")}</span>
                  </>
                ) : (
                  <>
                    <Blocks className="h-3.5 w-3.5" />
                    <span>{t("miniAppAiBuilderEnableModalConfirm")}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
