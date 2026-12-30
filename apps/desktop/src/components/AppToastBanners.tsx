import { useEffect, useLayoutEffect, useRef } from "react";
import { Clock, Phone, UserCheck, Video, X, Zap } from "lucide-react";
import { useI18n } from "../i18n";
import type { NotifyStackItem } from "../utils/notifyStack";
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
  inAppNotifyToasts: readonly NotifyStackItem[];
  inAppNotifyHovered: boolean;
  onInAppNotifyHoverChange: (hovered: boolean) => void;
  onDismissInAppNotifyToast: (idOrKey: string) => void;
  onOpenInAppNotifyThread: (item: NotifyStackItem) => void;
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
  inAppNotifyToasts,
  inAppNotifyHovered,
  onInAppNotifyHoverChange,
  onDismissInAppNotifyToast,
  onOpenInAppNotifyThread,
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
  const stackContainerRef = useRef<HTMLDivElement | null>(null);
  const prevTopsRef = useRef<Map<string, number>>(new Map());

  const showInAppStack = !isLocked && !webAppInlineTopActive && inAppNotifyToasts.length > 0;

  // Re-check hover after list changes so removing the hovered card never sticks hover=true.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const el = stackContainerRef.current;
      if (!el || !el.matches(":hover")) {
        onInAppNotifyHoverChange(false);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [inAppNotifyToasts.length, onInAppNotifyHoverChange]);

  // Smooth FLIP reposition when sibling cards enter or leave the stack.
  useLayoutEffect(() => {
    const el = stackContainerRef.current;
    const next = new Map<string, number>();
    if (el) {
      const reduceMotion =
        window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
      for (const child of Array.from(el.children) as HTMLElement[]) {
        const id = child.dataset.toastId;
        if (!id) continue;
        const top = child.offsetTop;
        const prev = prevTopsRef.current.get(id);
        next.set(id, top);
        if (prev === undefined || prev === top || reduceMotion || typeof child.animate !== "function") {
          continue;
        }
        child.animate(
          [{ transform: `translate3d(0, ${prev - top}px, 0)` }, { transform: "none" }],
          { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
      }
    }
    prevTopsRef.current = next;
  });

  return (
    <>
      {showInAppStack && (
        <div
          ref={stackContainerRef}
          aria-live="polite"
          onMouseEnter={() => onInAppNotifyHoverChange(true)}
          onMouseLeave={() => onInAppNotifyHoverChange(false)}
          className="pointer-events-none fixed right-4 top-[60px] z-[76] flex w-[320px] max-w-[calc(100vw-2rem)] flex-col gap-2"
        >
          {inAppNotifyToasts.map((item) => {
            const isLeaving = item.leaving_at_ms !== undefined;
            const isBuzz = Boolean(item.is_buzz);
            const buzzStreak = item.buzz_streak ?? 1;
            return (
              <div
                key={item.id}
                data-toast-id={item.id}
                role="button"
                tabIndex={-1}
                onMouseDown={(e) => {
                  if (isPrimaryMouseDown(e)) e.preventDefault();
                }}
                onClick={(e) => {
                  if (!isExplicitPointerClick(e)) return;
                  if (e.target instanceof Element && e.target.closest("[data-notify-close]")) return;
                  onOpenInAppNotifyThread(item);
                }}
                className={`pointer-events-auto relative flex w-full cursor-pointer select-none items-center overflow-hidden rounded-2xl shadow-xl backdrop-blur-md transition-[filter] duration-150 hover:brightness-105 ${
                  isLeaving ? "teza-toast-out" : "teza-toast-in"
                } ${isBuzz && !inAppNotifyHovered ? "notify-buzz-shaking" : ""}`}
                style={{
                  background: "var(--bg-panel-solid)",
                  border: isBuzz
                    ? "1px solid rgba(245, 158, 11, 0.55)"
                    : "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <span
                  aria-hidden="true"
                  className="absolute inset-y-0 left-0 w-[3px]"
                  style={{
                    background: isBuzz ? "var(--status-warn-text)" : "var(--accent)",
                  }}
                />
                <div className="flex min-h-[60px] w-full items-center gap-2.5 px-3 py-2.5">
                  <div className="shrink-0 pl-0.5">
                    <ThreadAvatar
                      avatar={item.avatar}
                      title={item.title}
                      kind="direct"
                      size="sm"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <div className="min-w-0 truncate text-[13px] font-semibold leading-tight">
                          {item.title}
                        </div>
                        {isBuzz && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold leading-none text-amber-400">
                            <Zap className="h-2.5 w-2.5 fill-amber-400" />
                            BUZZ{buzzStreak >= 2 ? ` ×${buzzStreak}` : "!"}
                          </span>
                        )}
                        {item.count > 1 && (
                          <span
                            className="inline-flex shrink-0 items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none"
                            style={{
                              background: "var(--accent-soft)",
                              color: "var(--accent)",
                            }}
                          >
                            {item.count}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        tabIndex={-1}
                        data-notify-close="true"
                        onMouseDown={(e) => {
                          if (!isPrimaryMouseDown(e)) return;
                          e.preventDefault();
                          e.stopPropagation();
                          onDismissInAppNotifyToast(item.id);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!isExplicitPointerClick(e)) return;
                          onDismissInAppNotifyToast(item.id);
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
                      {item.body}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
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
