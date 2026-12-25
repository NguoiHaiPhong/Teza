import { useLayoutEffect, useRef } from "react";
import { Check, Copy, Languages, Loader2, TextCursorInput, X } from "lucide-react";
import { isTauri } from "../bridge";
import type { useCaptureTranslation, useOcrTranslation } from "../hooks/useOcrTranslation";
import { useI18n } from "../i18n";
import { DRAFT_TRANSLATE_LANG_OPTIONS } from "../utils/draftTranslate";

interface PanelProps {
  translation: ReturnType<typeof useOcrTranslation>;
  onInsert?: (text: string) => Promise<void>;
  onOpenAiSetup?: () => void;
  monitor?: { x: number; y: number; w: number; h: number };
  placement?: "right" | "center";
}

export function OcrTranslationPanel({ translation, onInsert, onOpenAiSetup, monitor, placement }: PanelProps) {
  const { t } = useI18n();
  const { state, labels, isOpen, close, setTarget, act } = translation;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);
  useLayoutEffect(() => {
    if (!isOpen) return;
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [isOpen]);
  if (!isOpen || !state) return null;
  const { kind, source, settings, result, busy, progress, copied, error, parts } = state;
  const translating = busy === "translating";
  const side = placement === "right";
  const primary = "flex items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-2 font-semibold text-[var(--text-on-accent-strong,white)] hover:brightness-110 disabled:opacity-50";
  const secondary = "flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-2 font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50";
  return (
    <dialog
      ref={dialogRef}
      aria-label={labels[kind]}
      data-teza-floating-popup="true"
      data-teza-ocr-translation="true"
      className={`fixed inset-0 z-[90] m-0 h-screen max-h-none w-screen max-w-none cursor-default overflow-hidden border-0 bg-transparent p-0 text-[var(--text-primary)] backdrop:bg-black/35 ${side ? "lg:backdrop:bg-black/10" : ""}`}
      onCancel={(e) => { e.preventDefault(); close(); }}
      onPointerDown={(e) => {
        e.stopPropagation();
        pressedOutside.current = !(e.target as Element).closest("[data-ocr-translation-content]");
      }}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerCancel={(e) => { e.stopPropagation(); pressedOutside.current = false; }}
      onPointerMove={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        if (pressedOutside.current && !(e.target as Element).closest("[data-ocr-translation-content]")) close();
        pressedOutside.current = false;
      }}
    >
      <div
        className={`absolute flex h-full w-full items-center justify-center p-1.5 sm:p-2 ${side ? "lg:justify-end" : ""}`}
        style={monitor && { left: monitor.x, top: monitor.y, width: monitor.w, height: monitor.h }}
      >
        <section
          data-ocr-translation-content="true"
          className={`flex max-h-full min-h-0 w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel-solid)] text-[13px] shadow-2xl ${side ? "lg:max-w-sm" : ""}`}
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5 sm:py-2">
            <Languages className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <h2 className="flex-1 truncate text-sm font-semibold">{labels[kind]}</h2>
            <button type="button" onClick={close} aria-label={t("draftTranslateClose")} className="rounded-lg p-1 hover:bg-[var(--bg-hover)] sm:p-1.5">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain p-2.5 sm:space-y-3 sm:p-3">
            {busy === "loading" && <div role="status">{t("loading")}</div>}
            {settings && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <bdi className="min-w-0 font-semibold [overflow-wrap:anywhere]">{settings.label}</bdi>
                  <select
                    value={settings.target}
                    disabled={Boolean(busy)}
                    onChange={(e) => setTarget(e.target.value)}
                    aria-label={t("draftTranslateTargetLang")}
                    className="max-w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1.5"
                  >
                    {DRAFT_TRANSLATE_LANG_OPTIONS.map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}
                  </select>
                </div>
                {!result && !settings.blocked && <p className="text-xs leading-relaxed">{isTauri() ? labels.notice : labels.demo}</p>}
                <div>
                  <div className="mb-1.5 flex flex-wrap justify-between gap-1 text-xs font-medium">
                    <span>{labels.source}</span>
                    {parts.length > 1 && <span>{labels.parts}: {parts.length}</span>}
                  </div>
                  <div dir="auto" className="max-h-32 cursor-text overflow-auto rounded-lg bg-[var(--bg-input)] p-2.5 leading-relaxed whitespace-pre-wrap select-text [overflow-wrap:anywhere]">{source}</div>
                </div>
                {result && (
                  <div aria-live="polite">
                    <h3 className="mb-1.5 text-xs font-semibold">{labels.result}</h3>
                    <div dir="auto" className="max-h-52 cursor-text overflow-auto rounded-lg bg-[var(--accent-soft)] p-2.5 leading-relaxed whitespace-pre-wrap select-text [overflow-wrap:anywhere]">{result}</div>
                  </div>
                )}
                {settings.blocked && !result && <p role="alert" className="text-[var(--status-warn-text)]">{t(settings.blocked)}</p>}
                {translating && <p role="status" className="text-xs">{labels.cancel}</p>}
              </>
            )}
            {error && (
              <div role="alert" className="space-y-1 text-[var(--danger-text)] [overflow-wrap:anywhere]">
                <p>{error}</p>
                {onOpenAiSetup && /login|đăng nhập|sign in|api|key|đang tắt|로그인|disabled/i.test(error) && (
                  <button type="button" onClick={onOpenAiSetup} className="text-xs font-semibold text-[var(--accent)] underline">
                    {t("aiSummarySettingsBtn")}
                  </button>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button type="button" className={secondary} onClick={close}>{translating ? t("cancel") : t("close")}</button>
              {settings && !result && !settings.blocked && (
                <button type="button" disabled={Boolean(busy)} className={primary} onClick={() => void act("translate")}>
                  {translating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {translating ? `${t("draftTranslateLoading")} ${progress ?? 0}/${parts.length}` : error ? t("retryShort") : t("draftTranslateBtn")}
                </button>
              )}
              {result && (
                <button type="button" className={primary} disabled={Boolean(busy)} onClick={() => void act("copy")}>
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? t("diagErrorLogCopiedBtn") : t("copyText")}
                </button>
              )}
              {result && onInsert && (
                <button type="button" className={secondary} disabled={Boolean(busy)} onClick={() => void act(onInsert)}>
                  <TextCursorInput className="h-3.5 w-3.5" />{labels.insert}
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
    </dialog>
  );
}

export function CaptureTranslationButtons({ translation }: { translation: ReturnType<typeof useCaptureTranslation> }) {
  const { labels, canTranslate, hasSelection, openSelection, openAll } = translation;
  const button = "flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1 font-medium text-sky-200 hover:bg-white/10 disabled:opacity-40";
  return (
    <div className="flex flex-wrap justify-end gap-1.5 text-[11px]" onMouseDown={(e) => e.preventDefault()}>
      <button type="button" disabled={!canTranslate || !hasSelection} onClick={openSelection} className={button}>
        <Languages className="h-3.5 w-3.5" />{labels.selection}
      </button>
      <button type="button" disabled={!canTranslate} onClick={openAll} className={button}>
        {labels.all}
      </button>
    </div>
  );
}
