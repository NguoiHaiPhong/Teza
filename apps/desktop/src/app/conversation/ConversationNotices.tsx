import { RefreshCw, UploadCloud, X, Zap } from "lucide-react";
import { isTauri } from "../../bridge";
import { isExplicitPointerClick, isPrimaryMouseDown } from "../../components/notifyPopupInteraction";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "./useInbox";
import type { RepliesModel } from "./useReplies";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { AssistantModel } from "../ai/useAssistant";
import type { BuzzModel } from "../notifications/useBuzz";
import type { AlertsModel } from "../notifications/useAlerts";
import type { OpenThreadModel } from "./useOpenThread";
import type { BackgroundBannerModel } from "../ai/useBackgroundBanner";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  account: Pick<AccountModel, "connStatus">;
  inbox: Pick<InboxModel, "activeThread">;
  replies: Pick<RepliesModel, "setActiveThreadRootId">;
  layoutState: Pick<LayoutStateModel, "setMobilePane" | "dragHover">;
  assistant: Pick<AssistantModel, "aiChatOpen">;
  buzz: Pick<BuzzModel, "buzzToast" | "buzzToastHovered" | "setBuzzToastHovered">;
  alerts: Pick<AlertsModel, "dismissBuzzToast">;
  openThread: Pick<OpenThreadModel, "selectAndRevealThread">;
  backgroundBanner: BackgroundBannerModel;
}

export function ConversationNotices({
  environment: { t },
  account: { connStatus },
  inbox: { activeThread },
  replies: { setActiveThreadRootId },
  layoutState: { setMobilePane, dragHover },
  assistant: { aiChatOpen },
  buzz: { buzzToast, buzzToastHovered, setBuzzToastHovered },
  alerts: { dismissBuzzToast },
  openThread: { selectAndRevealThread },
  backgroundBanner: { aiBackgroundBanner },
}: Inputs) {
  return (
    <>
      {buzzToast && (
        <div
          className="absolute left-1/2 top-16 z-40 -translate-x-1/2"
          onMouseEnter={() => setBuzzToastHovered(true)}
          onMouseLeave={() => setBuzzToastHovered(false)}
        >
          <div
            key={buzzToast.nonce}
            className={`${
              buzzToastHovered ? "" : "buzz-shaking"
            } flex items-center gap-1 rounded-full bg-amber-500 pl-4 pr-2 py-1.5 text-[13px] font-bold text-slate-950 shadow-2xl transition`}
          >
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => {
                if (isPrimaryMouseDown(e)) e.preventDefault();
              }}
              onClick={(e) => {
                if (!isExplicitPointerClick(e)) return;
                const targetThreadId = buzzToast.threadId;
                dismissBuzzToast();
                selectAndRevealThread(targetThreadId, { forceScroll: true });
                setMobilePane("chat");
                setActiveThreadRootId(null);
              }}
              className="flex items-center gap-2 py-0.5 text-left transition hover:opacity-85"
            >
              <Zap className="h-4 w-4 shrink-0 fill-slate-950" />
              <span>
                {t("buzzSentByUser", { name: buzzToast.senderName })}
                {buzzToast.streak >= 2 ? ` (×${buzzToast.streak})` : ""} ({buzzToast.threadTitle})
              </span>
            </button>
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => {
                if (!isPrimaryMouseDown(e)) return;
                e.preventDefault();
                e.stopPropagation();
                dismissBuzzToast();
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (!isExplicitPointerClick(e)) return;
                dismissBuzzToast();
              }}
              title={t("notifyCloseTitle")}
              aria-label={t("notifyCloseTitle")}
              className="ml-1 inline-flex shrink-0 items-center justify-center rounded-full p-1 text-slate-950/80 transition hover:bg-slate-950/15 hover:text-slate-950"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {dragHover && activeThread && !aiChatOpen && (
        <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-sky-400 bg-sky-950/75 text-white backdrop-blur-xs">
          <UploadCloud className="h-10 w-10 text-sky-300" />
          <div className="text-sm font-semibold">{t("dropFilesToAttachOverlay")}</div>
          <div className="text-xs text-sky-200/80">{t("dropFilesToAttachHint")}</div>
        </div>
      )}

      {isTauri() && connStatus === "reconnecting" && (
        <div
          className="flex shrink-0 items-center justify-center gap-2 bg-amber-500/20 px-3 py-1 text-xs font-medium"
          style={{ color: "var(--status-warn-text)" }}
        >
          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          <span>{t("reconnectingServerBanner")}</span>
        </div>
      )}

      {aiBackgroundBanner}
    </>
  );
}
