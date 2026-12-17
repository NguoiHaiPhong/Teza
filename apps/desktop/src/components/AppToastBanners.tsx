import { Clock, Phone, UserCheck, Video, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { NotifyToastPayload } from "../types";
import { isExplicitPointerClick, isPrimaryMouseDown } from "./notifyPopupInteraction";
import { ThreadAvatar } from "./ThreadAvatar";

export interface AppCallNotice {
  text: string;
  tone: "info" | "warn" | "error";
}

export interface AppSocialNotice {
  text: string;
  tone: "info" | "success" | "warn" | "error";
  action?: { label: string; onClick: () => void };
}

export interface AppScheduleAlertNotice {
  text: string;
  tone: "warn" | "error";
}

export interface AppToastBannersProps {
  isLocked: boolean;
  webAppInlineTopActive: boolean;
  webNotifyToast: NotifyToastPayload | null;
  webToastHovered: boolean;
  onWebToastHoverChange: (hovered: boolean) => void;
  onDismissWebNotifyToast: () => void;
  onOpenThreadById: (threadId: string) => void;
  callNotice: AppCallNotice | null;
  isActiveVideoCall: boolean;
  onDismissCallNotice: () => void;
  socialNotice: AppSocialNotice | null;
  onDismissSocialNotice: () => void;
  scheduleAlertNotice: AppScheduleAlertNotice | null;
  onDismissScheduleAlert: () => void;
  onOpenScheduledModal: () => void;
  toastError: string | null;
  onDismissToastError: () => void;
}

export function AppToastBanners({
  isLocked,
  webAppInlineTopActive,
  webNotifyToast,
  webToastHovered,
  onWebToastHoverChange,
  onDismissWebNotifyToast,
  onOpenThreadById,
  callNotice,
  isActiveVideoCall,
  onDismissCallNotice,
  socialNotice,
  onDismissSocialNotice,
  scheduleAlertNotice,
  onDismissScheduleAlert,
  onOpenScheduledModal,
  toastError,
  onDismissToastError,
}: AppToastBannersProps) {
  const { t } = useI18n();

  return (
    <>
      {webNotifyToast && !isLocked && (
        <div
          role="button"
          tabIndex={-1}
          onMouseEnter={() => onWebToastHoverChange(true)}
          onMouseLeave={() => onWebToastHoverChange(false)}
          onMouseDown={(e) => {
            if (isPrimaryMouseDown(e)) e.preventDefault();
          }}
          onClick={(e) => {
            if (!isExplicitPointerClick(e)) return;
            const targetId = webNotifyToast.thread_id;
            onDismissWebNotifyToast();
            onOpenThreadById(targetId);
          }}
          className={`fixed z-[75] flex w-[320px] max-w-[calc(100vw-2rem)] cursor-pointer select-none items-center gap-2.5 overflow-hidden rounded-xl px-3 py-2 shadow-2xl transition hover:brightness-105 ${
            webNotifyToast.is_buzz && !webToastHovered ? "notify-buzz-shaking" : ""
          } ${
            webNotifyToast.position === "top-left"
              ? "left-4 top-4"
              : webNotifyToast.position === "top-right"
                ? "right-4 top-4"
                : webNotifyToast.position === "bottom-left"
                  ? "bottom-4 left-4"
                  : "bottom-4 right-4"
          }`}
          style={{
            background: "var(--bg-panel-solid)",
            border: webNotifyToast.is_buzz
              ? "1px solid rgba(245, 158, 11, 0.55)"
              : "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <span
            aria-hidden="true"
            className="absolute inset-y-0 left-0 w-[3px]"
            style={{
              background: webNotifyToast.is_buzz ? "var(--status-warn-text)" : "var(--accent)",
            }}
          />
          <div className="shrink-0 pl-0.5">
            <ThreadAvatar
              avatar={webNotifyToast.avatar}
              title={webNotifyToast.title}
              kind="direct"
              size="sm"
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1.5">
              <div className="min-w-0 truncate text-[13px] font-semibold leading-tight">
                {webNotifyToast.title}
              </div>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => {
                  if (!isPrimaryMouseDown(e)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onDismissWebNotifyToast();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!isExplicitPointerClick(e)) return;
                  onDismissWebNotifyToast();
                }}
                onKeyDown={(e) => e.stopPropagation()}
                className="hover-menu -mr-1 shrink-0 rounded-md p-0.5 transition"
                style={{ color: "var(--text-secondary)" }}
                title={t("notifyCloseTitle")}
                aria-label={t("notifyCloseTitle")}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div
              className="mt-0.5 line-clamp-2 break-words text-[12px] leading-[1.35]"
              style={{ color: "var(--text-secondary)" }}
            >
              {webNotifyToast.body}
            </div>
            <div
              className="mt-0.5 truncate text-[10.5px] font-medium leading-tight"
              style={{ color: "var(--accent)" }}
            >
              {t("notifyClickHint")}
            </div>
          </div>
        </div>
      )}

      {callNotice && !isLocked && !webAppInlineTopActive && (
        <div className="fixed right-4 top-20 z-[80] max-w-sm">
          <button
            type="button"
            onClick={onDismissCallNotice}
            title={t("notifyCloseTitle")}
            className="flex items-center gap-2 rounded-xl px-3.5 py-2 text-left text-xs font-medium shadow-2xl transition hover:opacity-90"
            style={{
              background:
                callNotice.tone === "error"
                  ? "var(--danger-bg)"
                  : callNotice.tone === "warn"
                    ? "rgba(245, 158, 11, 0.16)"
                    : "var(--bg-panel-solid)",
              border:
                callNotice.tone === "warn"
                  ? "1px solid rgba(245, 158, 11, 0.45)"
                  : "1px solid var(--border-subtle)",
              color:
                callNotice.tone === "error"
                  ? "var(--danger-text)"
                  : callNotice.tone === "warn"
                    ? "var(--status-warn-text)"
                    : "var(--text-primary)",
            }}
          >
            {isActiveVideoCall ? (
              <Video className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <Phone className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="min-w-0 flex-1">{callNotice.text}</span>
            <X className="h-3.5 w-3.5 shrink-0 opacity-70" />
          </button>
        </div>
      )}

      {socialNotice && !isLocked && !webAppInlineTopActive && (
        <div className={`fixed right-4 z-[85] max-w-sm ${callNotice ? "top-32" : "top-20"}`}>
          <div
            className="flex items-center gap-2 rounded-xl px-3.5 py-2 text-left text-xs font-medium shadow-2xl"
            style={{
              background:
                socialNotice.tone === "error" ? "var(--danger-bg)" : "var(--bg-panel-solid)",
              border:
                socialNotice.tone === "error"
                  ? "1px solid rgba(244, 63, 94, 0.45)"
                  : socialNotice.tone === "warn"
                    ? "1px solid rgba(245, 158, 11, 0.5)"
                    : socialNotice.tone === "success"
                      ? "1px solid rgba(16, 185, 129, 0.5)"
                      : "1px solid var(--border-subtle)",
              color:
                socialNotice.tone === "error" ? "var(--danger-text)" : "var(--text-primary)",
            }}
          >
            <UserCheck
              className="h-3.5 w-3.5 shrink-0"
              style={{
                color:
                  socialNotice.tone === "error"
                    ? "var(--danger-text)"
                    : socialNotice.tone === "warn"
                      ? "var(--status-warn-text)"
                      : socialNotice.tone === "success"
                        ? "var(--status-success-text)"
                        : "var(--accent)",
              }}
            />
            <span className="min-w-0 flex-1">{socialNotice.text}</span>
            {socialNotice.action && (
              <button
                type="button"
                onClick={() => {
                  const act = socialNotice.action;
                  onDismissSocialNotice();
                  act?.onClick();
                }}
                className="shrink-0 rounded-lg px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-85"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                {socialNotice.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={onDismissSocialNotice}
              title={t("notifyCloseTitle")}
              aria-label={t("notifyCloseTitle")}
              className="hover-menu shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {scheduleAlertNotice && !isLocked && !webAppInlineTopActive && (
        <div
          role="alert"
          className="fixed bottom-4 right-4 z-[86] flex max-w-md items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-medium shadow-2xl"
          style={{
            background:
              scheduleAlertNotice.tone === "error"
                ? "var(--danger-bg)"
                : "var(--bg-panel-solid)",
            border:
              scheduleAlertNotice.tone === "error"
                ? "1px solid rgba(244, 63, 94, 0.5)"
                : "1px solid rgba(245, 158, 11, 0.55)",
            color:
              scheduleAlertNotice.tone === "error"
                ? "var(--danger-text)"
                : "var(--text-primary)",
          }}
        >
          <Clock
            className="h-4 w-4 shrink-0"
            style={{
              color:
                scheduleAlertNotice.tone === "error"
                  ? "var(--danger-text)"
                  : "var(--status-warn-text)",
            }}
          />
          <span className="min-w-0 flex-1 break-words">{scheduleAlertNotice.text}</span>
          <button
            type="button"
            onClick={() => {
              onDismissScheduleAlert();
              onOpenScheduledModal();
            }}
            className="tf-btn shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
          >
            {t("schedReviewAttentionBtn")}
          </button>
          <button
            type="button"
            onClick={onDismissScheduleAlert}
            title={t("notifyCloseTitle")}
            aria-label={t("notifyCloseTitle")}
            className="hover-menu shrink-0 rounded-md p-0.5 opacity-75 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {toastError && !webAppInlineTopActive && (
        <div
          role="alert"
          onClick={onDismissToastError}
          title={t("notifyCloseTitle")}
          className="fixed right-4 top-16 z-[90] flex max-w-md cursor-pointer items-center gap-2 rounded-xl bg-rose-600/95 px-3.5 py-2 text-xs text-white shadow-2xl transition hover:bg-rose-600"
        >
          <span className="min-w-0 flex-1 break-words">{toastError}</span>
          <button
            type="button"
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              onDismissToastError();
            }}
            onClick={(e) => {
              e.stopPropagation();
              onDismissToastError();
            }}
            title={t("notifyCloseTitle")}
            aria-label={t("notifyCloseTitle")}
            className="shrink-0 rounded-md p-0.5 text-white/85 transition hover:bg-white/15 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </>
  );
}
