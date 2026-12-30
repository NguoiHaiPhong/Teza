import {
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { X, Zap } from "lucide-react";
import { bridge, isTauri } from "../bridge";
import { useI18n } from "../i18n";
import type { NotifyPopupItem, NotifyPopupStackState } from "../types";
import { applyWindowTheme, watchWindowTheme } from "../utils/theme";
import { ThreadAvatar } from "./ThreadAvatar";
import {
  classifyNotifyPopupKey,
  isExplicitPointerClick,
  isPrimaryMouseDown,
  shouldBlurOnNotifyWindowFocus,
} from "./notifyPopupInteraction";

const FALLBACK_RETRY_DELAYS_MS = [150, 450] as const;
const FALLBACK_AUTO_DISMISS_MS = 2500;
const POINTER_ACTION_DEDUPE_MS = 260;

const EMPTY_STACK: NotifyPopupStackState = {
  position: "bottom-right",
  theme: "zalo-light",
  items: [],
};

export function NotifyToastWindow() {
  const { t } = useI18n();
  const [stack, setStack] = useState<NotifyPopupStackState>(EMPTY_STACK);
  const [isHovered, setIsHovered] = useState(false);
  const [shakeSuppressed, setShakeSuppressed] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const hasEventStackRef = useRef(false);
  const hoveringRef = useRef(false);
  const lastDismissedRef = useRef<{ id: string; at: number }>({ id: "", at: 0 });
  const lastOpenedRef = useRef<{ id: string; at: number }>({ id: "", at: 0 });

  const syncHoverToBackend = useCallback((nextHovered: boolean) => {
    if (hoveringRef.current === nextHovered) return;
    hoveringRef.current = nextHovered;
    setIsHovered(nextHovered);
    if (nextHovered) {
      setShakeSuppressed(true);
    }
    void bridge.setNotifyPopupHover(nextHovered).catch(() => undefined);
  }, []);

  const applyIncomingStack = useCallback((next: NotifyPopupStackState) => {
    setStack(next);
    if (next.theme) {
      applyWindowTheme(next.theme);
    }
    if (next.items.some((item) => item.is_buzz)) {
      setShakeSuppressed(false);
    }
    if (next.items.length === 0) {
      hoveringRef.current = false;
      setIsHovered(false);
    }
  }, []);

  const dismissAllNow = useCallback(() => {
    hoveringRef.current = false;
    setIsHovered(false);
    void bridge.notifyDismiss().catch(() => undefined);
  }, []);

  const dismissItemNow = useCallback((itemId: string) => {
    const now = Date.now();
    if (
      lastDismissedRef.current.id === itemId &&
      now - lastDismissedRef.current.at < POINTER_ACTION_DEDUPE_MS
    ) {
      return;
    }
    lastDismissedRef.current = { id: itemId, at: now };
    void bridge.notifyDismiss(itemId).catch(() => undefined);
  }, []);

  const openThreadNow = useCallback((item: NotifyPopupItem) => {
    const now = Date.now();
    if (
      lastOpenedRef.current.id === item.id &&
      now - lastOpenedRef.current.at < POINTER_ACTION_DEDUPE_MS
    ) {
      return;
    }
    lastOpenedRef.current = { id: item.id, at: now };
    hoveringRef.current = false;
    setIsHovered(false);
    void bridge.clickNotifyPopup(item.thread_id, item.id).catch(() => undefined);
  }, []);

  useLayoutEffect(watchWindowTheme, []);

  useEffect(() => {
    let cancelled = false;
    let unlistenStack: (() => void) | undefined;

    void bridge
      .getNotifyPopupStack()
      .then((cur) => {
        if (cancelled || hasEventStackRef.current || cur.items.length === 0) return;
        applyIncomingStack(cur);
      })
      .catch(() => undefined);

    if (isTauri()) {
      void listen<NotifyPopupStackState>("core://notify-stack", (ev) => {
        if (cancelled) return;
        hasEventStackRef.current = true;
        applyIncomingStack(ev.payload);
      }).then((fn) => {
        if (cancelled) fn();
        else unlistenStack = fn;
      });
    }

    const onWindowKeyDown = (e: KeyboardEvent) => {
      const action = classifyNotifyPopupKey({ key: e.key, isComposing: e.isComposing }, false);
      if (action === "dismiss") {
        e.preventDefault();
        dismissAllNow();
      } else if (action === "block") {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onWindowFocus = () => {
      if (shouldBlurOnNotifyWindowFocus(false) && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") {
        hoveringRef.current = false;
        setIsHovered(false);
      }
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    window.addEventListener("focus", onWindowFocus, true);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      unlistenStack?.();
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.removeEventListener("focus", onWindowFocus, true);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [applyIncomingStack, dismissAllNow]);

  useEffect(() => {
    if (stack.items.length > 0) return;
    let cancelled = false;

    const retryFetch = () => {
      void bridge
        .getNotifyPopupStack()
        .then((cur) => {
          if (cancelled || hasEventStackRef.current || cur.items.length === 0) return;
          applyIncomingStack(cur);
        })
        .catch(() => undefined);
    };

    const retryTimers = FALLBACK_RETRY_DELAYS_MS.map((delayMs) =>
      window.setTimeout(retryFetch, delayMs),
    );
    const autoDismissTimer = window.setTimeout(() => {
      if (!cancelled && document.visibilityState === "visible") {
        dismissAllNow();
      }
    }, FALLBACK_AUTO_DISMISS_MS);

    return () => {
      cancelled = true;
      retryTimers.forEach((id) => window.clearTimeout(id));
      window.clearTimeout(autoDismissTimer);
    };
  }, [stack.items.length, applyIncomingStack, dismissAllNow]);

  // If a card under the cursor disappears, mouseleave may not fire; re-check hover cleanly.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const el = containerRef.current;
      if (!el || !el.matches(":hover")) {
        syncHoverToBackend(false);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [stack.items.length, syncHoverToBackend]);

  if (stack.items.length === 0) {
    return null;
  }

  const isBottomAnchor =
    stack.position === "bottom-left" || stack.position === "bottom-right" || !stack.position;

  const isCloseTarget = (target: EventTarget | null): boolean =>
    target instanceof Element && Boolean(target.closest("[data-notify-close]"));

  return (
    <div
      ref={containerRef}
      onMouseLeave={() => syncHoverToBackend(false)}
      className={`flex h-full w-full select-none gap-2 p-[6px] ${
        isBottomAnchor ? "flex-col-reverse justify-start" : "flex-col justify-start"
      }`}
    >
      {stack.items.map((item) => {
        const isBuzz = Boolean(item.is_buzz);
        const buzzStreak = item.buzz_streak ?? 1;
        const shouldShake = isBuzz && !isHovered && !shakeSuppressed;

        const handleCardMouseDown = (e: MouseEvent) => {
          if (!isPrimaryMouseDown(e)) return;
          if (isCloseTarget(e.target)) return;
          e.preventDefault();
          openThreadNow(item);
        };

        const handleCardClick = (e: MouseEvent) => {
          if (!isExplicitPointerClick(e)) return;
          if (isCloseTarget(e.target)) return;
          openThreadNow(item);
        };

        const handleDismissMouseDown = (e: MouseEvent) => {
          if (!isPrimaryMouseDown(e)) return;
          e.preventDefault();
          e.stopPropagation();
          dismissItemNow(item.id);
        };

        const handleDismissClick = (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          if (!isExplicitPointerClick(e)) return;
          dismissItemNow(item.id);
        };

        return (
          <div
            key={item.id}
            role="button"
            tabIndex={-1}
            data-notify-card="true"
            onMouseEnter={() => syncHoverToBackend(true)}
            onMouseMove={() => {
              if (!hoveringRef.current) syncHoverToBackend(true);
            }}
            onMouseDown={handleCardMouseDown}
            onClick={handleCardClick}
            className="teza-toast-in relative flex w-full shrink-0 cursor-pointer items-center overflow-hidden rounded-2xl transition-[filter,transform] duration-150 hover:brightness-105"
            style={{
              background: "var(--bg-panel-solid)",
              color: "var(--text-primary)",
              border: isBuzz
                ? "1px solid rgba(245, 158, 11, 0.55)"
                : "1px solid var(--border-subtle)",
              boxShadow: "0 6px 18px -6px rgba(0, 0, 0, 0.38)",
            }}
          >
            <span
              aria-hidden="true"
              className="absolute inset-y-0 left-0 w-[3px]"
              style={{ background: isBuzz ? "#f59e0b" : "var(--accent)" }}
            />
            <div
              key={isBuzz ? `buzz-${item.buzz_pulse}` : "normal"}
              className={`flex min-h-[60px] w-full items-center gap-2.5 px-3 py-2.5 ${
                shouldShake ? "notify-buzz-shaking" : ""
              }`}
            >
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
                    <div
                      className="min-w-0 truncate text-[13px] font-semibold leading-tight"
                      style={{ color: "var(--text-primary)" }}
                    >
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
                    aria-label={t("notifyCloseTitle")}
                    title={t("notifyCloseTitle")}
                    onMouseDown={handleDismissMouseDown}
                    onClick={handleDismissClick}
                    className="hover-menu -mr-1 shrink-0 rounded-md p-1 transition"
                    style={{ color: "var(--text-secondary)" }}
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
  );
}
