import { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Calendar, Loader2, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { MessageDaySummary } from "../utils/chatNavigation";
import { formatDayLabel } from "../utils/threadState";

export interface FloatingDatePillHandle {
  /** Called from the rAF scroll handler. Updates pill state locally with ZERO parent re-renders. */
  update(key: string, ts: number, scrolledEnough: boolean): void;
  /** Hide the pill immediately (e.g. after jumping to a date). */
  hide(): void;
  /** Clear pill data and hide (e.g. on thread switch). */
  clear(): void;
  /** Latest visible day timestamp, or `null` if unset. */
  getCurrentTs(): number | null;
}

interface Props {
  datePickerOpen: boolean;
  datePickerValue: string;
  dateJumpBusy: boolean;
  availableMessageDays: ReadonlyArray<MessageDaySummary>;
  onToggleDatePicker: (ts?: number) => void;
  onCloseDatePicker: () => void;
  onDatePickerValueChange: (value: string) => void;
  onSubmitDateJump: (yyyyMmDd: string) => void;
  onJumpToRecentDay: (firstMsgId: string) => void;
}

/**
 * Isolated floating date pill + quick date-jump popover.
 *
 * Keeps `floatingDate` and auto-hide visibility strictly local so scrolling across day
 * boundaries and the 1.6s auto-hide timer NEVER re-render `App.tsx` or invalidate
 * `VirtualizedTimelineRows`'s `renderEntry` callback.
 */
export const FloatingDatePill = memo(
  forwardRef<FloatingDatePillHandle, Props>(function FloatingDatePill(
    {
      datePickerOpen,
      datePickerValue,
      dateJumpBusy,
      availableMessageDays,
      onToggleDatePicker,
      onCloseDatePicker,
      onDatePickerValueChange,
      onSubmitDateJump,
      onJumpToRecentDay,
    },
    ref,
  ) {
    const { lang, t } = useI18n();
    const [floatingDate, setFloatingDate] = useState<{ key: string; ts: number } | null>(null);
    const [visible, setVisible] = useState(false);

    const floatingDateRef = useRef<{ key: string; ts: number } | null>(null);
    floatingDateRef.current = floatingDate;
    const visibleRef = useRef(false);
    visibleRef.current = visible;
    const datePickerOpenRef = useRef(datePickerOpen);
    datePickerOpenRef.current = datePickerOpen;
    const hideTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (hideTimerRef.current !== null) {
          window.clearTimeout(hideTimerRef.current);
          hideTimerRef.current = null;
        }
      };
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        update(key: string, ts: number, scrolledEnough: boolean) {
          if (!key || ts <= 0) {
            if (visibleRef.current) {
              setFloatingDate(null);
              setVisible(false);
            }
            return;
          }
          if (!floatingDateRef.current || floatingDateRef.current.key !== key) {
            const next = { key, ts };
            floatingDateRef.current = next;
            setFloatingDate(next);
          }
          if (scrolledEnough) {
            if (!visibleRef.current) {
              visibleRef.current = true;
              setVisible(true);
            }
            if (hideTimerRef.current !== null) {
              window.clearTimeout(hideTimerRef.current);
            }
            hideTimerRef.current = window.setTimeout(() => {
              hideTimerRef.current = null;
              if (!datePickerOpenRef.current) {
                visibleRef.current = false;
                setVisible(false);
              }
            }, 1600);
          }
        },
        hide() {
          if (hideTimerRef.current !== null) {
            window.clearTimeout(hideTimerRef.current);
            hideTimerRef.current = null;
          }
          if (visibleRef.current) {
            visibleRef.current = false;
            setVisible(false);
          }
        },
        clear() {
          if (hideTimerRef.current !== null) {
            window.clearTimeout(hideTimerRef.current);
            hideTimerRef.current = null;
          }
          floatingDateRef.current = null;
          visibleRef.current = false;
          setFloatingDate(null);
          setVisible(false);
        },
        getCurrentTs() {
          return floatingDateRef.current?.ts ?? null;
        },
      }),
      [],
    );

    if (!((visible && floatingDate) || datePickerOpen)) {
      return null;
    }

    return (
      <div className="pointer-events-none absolute left-1/2 top-2.5 z-20 flex -translate-x-1/2 flex-col items-center">
        <button
          type="button"
          onClick={() => onToggleDatePicker(floatingDate?.ts)}
          title={t("jumpToDateTitle")}
          className="teza-anim-float-in pointer-events-auto inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold shadow-md transition hover:opacity-95"
          style={{
            background: "var(--bg-panel-solid)",
            color: "var(--text-primary)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <Calendar className="h-3 w-3" style={{ color: "var(--accent)" }} />
          <span>
            {formatDayLabel(
              floatingDate?.ts ??
                availableMessageDays[availableMessageDays.length - 1]?.ts ??
                Date.now(),
              lang,
            )}
          </span>
        </button>

        {datePickerOpen && (
          <>
            <div
              className="pointer-events-auto fixed inset-0 z-10"
              onClick={onCloseDatePicker}
            />
            <div
              className="teza-anim-pop pointer-events-auto relative z-20 mt-1.5 w-72 max-w-[88vw] rounded-2xl p-3 shadow-2xl"
              style={{
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold">{t("jumpToDateTitle")}</span>
                <button
                  type="button"
                  onClick={onCloseDatePicker}
                  className="hover-menu rounded-md p-0.5"
                  title={t("close")}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              {availableMessageDays.length > 0 && (
                <div className="mb-2.5">
                  <div
                    className="mb-1.5 text-[11px] font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("jumpToDateRecentDays")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {availableMessageDays
                      .slice(-8)
                      .reverse()
                      .map((d) => {
                        const isCur = floatingDate?.key === d.dayKey;
                        return (
                          <button
                            key={d.dayKey}
                            type="button"
                            onClick={() => {
                              onCloseDatePicker();
                              visibleRef.current = false;
                              setVisible(false);
                              onJumpToRecentDay(d.firstMsgId);
                            }}
                            className="rounded-full px-2.5 py-1 text-[11px] font-medium transition hover:opacity-90"
                            style={{
                              background: isCur ? "var(--accent)" : "var(--bg-surface)",
                              color: isCur ? "var(--text-on-accent)" : "var(--text-primary)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            {formatDayLabel(d.ts, lang)}
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}

              <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  onSubmitDateJump(datePickerValue);
                }}
              >
                <input
                  type="date"
                  value={datePickerValue}
                  onChange={(e) => onDatePickerValueChange(e.target.value)}
                  className="min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-xs outline-none"
                  style={{
                    background: "var(--bg-input)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="submit"
                  disabled={!datePickerValue || dateJumpBusy}
                  className="tf-btn shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                >
                  {dateJumpBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    t("jumpToDateAction")
                  )}
                </button>
              </form>
            </div>
          </>
        )}
      </div>
    );
  }),
);
