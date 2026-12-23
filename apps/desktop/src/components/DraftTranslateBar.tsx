import { useMemo } from "react";
import {
  AlertCircle,
  ArrowDownToLine,
  Columns2,
  Languages,
  Loader2,
  RefreshCw,
  Send,
  Settings,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";
import {
  DRAFT_TRANSLATE_LANG_OPTIONS,
  type DraftTranslateEngine,
  type DraftTranslateTone,
} from "../utils/draftTranslate";
import { isImeComposingEvent } from "../utils/searchNormalize";

export interface DraftTranslateLabels {
  regionAriaLabel: string;
  title: string;
  targetLangAriaLabel: string;
  engineGroupAriaLabel: string;
  toneGroupAriaLabel: string;
  engineGoogle: string;
  engineDeepl: string;
  engineAi: string;
  aiBlockedByRelayTooltip: string;
  aiNotConfiguredTooltip: string;
  deeplNotConfiguredTooltip: string;
  toneNatural: string;
  tonePolite: string;
  translateBtn: string;
  retranslateBtn: string;
  retranslateOutdatedBtn: string;
  outdatedHint: string;
  closeBtn: string;
  translating: string;
  previewPlaceholder: string;
  emptySourceHint: string;
  deeplMissingConfig: string;
  aiMissingConfig: string;
  aiBlockedByRelayError: string;
  openSettingsBtn: string;
  sendTranslatedBtn: string;
  sendBilingualBtn: string;
  sendBilingualTooltip: string;
  replaceDraftBtn: string;
  replaceDraftTooltip: string;
  undoReplacedNotice: string;
  undoReplaceBtn: string;
}

export const DEFAULT_DRAFT_TRANSLATE_LABELS: DraftTranslateLabels = {
  regionAriaLabel: "Dịch tin nhắn trước khi gửi",
  title: "Dịch trước khi gửi",
  targetLangAriaLabel: "Ngôn ngữ đích",
  engineGroupAriaLabel: "Công cụ dịch",
  toneGroupAriaLabel: "Giọng điệu dịch AI",
  engineGoogle: "Google",
  engineDeepl: "DeepL",
  engineAi: "AI",
  aiBlockedByRelayTooltip: "Dịch bằng AI bị chặn khi đang bật Corporate Relay (hãy dùng Google hoặc DeepL)",
  aiNotConfiguredTooltip: "Trợ lý AI đang tắt — mở Cài đặt để bật",
  deeplNotConfiguredTooltip: "Chưa cấu hình DeepL API key — mở Cài đặt dịch thuật",
  toneNatural: "Tự nhiên",
  tonePolite: "Lịch sự",
  translateBtn: "Dịch",
  retranslateBtn: "Dịch lại",
  retranslateOutdatedBtn: "Bản nháp đã đổi · Dịch lại",
  outdatedHint: "Nội dung gốc đã thay đổi kể từ lần dịch gần nhất",
  closeBtn: "Đóng khung dịch",
  translating: "Đang dịch...",
  previewPlaceholder: "Bản dịch sẽ hiển thị ở đây — bạn có thể chỉnh sửa trước khi gửi...",
  emptySourceHint: "Nhập nội dung tin nhắn để dịch trước khi gửi.",
  deeplMissingConfig: "Chưa cấu hình khóa API DeepL để dịch tin nhắn.",
  aiMissingConfig: "Trợ lý AI đang tắt. Hãy bật Trợ lý AI trong Cài đặt để dùng dịch AI.",
  aiBlockedByRelayError:
    "Corporate Relay đang bật nên dịch bằng AI tạm khóa. Hãy chuyển sang Google hoặc DeepL.",
  openSettingsBtn: "Mở Cài đặt",
  sendTranslatedBtn: "Gửi bản dịch",
  sendBilingualBtn: "Gửi song ngữ",
  sendBilingualTooltip: "Gửi kèm cả bản dịch và câu gốc ở dòng dưới trong dấu ngoặc",
  replaceDraftBtn: "Thay bản nháp",
  replaceDraftTooltip: "Đưa bản dịch vào ô soạn thảo (có thể hoàn tác)",
  undoReplacedNotice: "Đã thay bản nháp bằng bản dịch",
  undoReplaceBtn: "Hoàn tác",
};

export interface DraftTranslateBarProps {
  open: boolean;
  sourceText: string;
  translatedText: string;
  onTranslatedTextChange: (next: string) => void;
  targetLang: string;
  onTargetLangChange: (lang: string) => void;
  engine: DraftTranslateEngine;
  onEngineChange: (engine: DraftTranslateEngine) => void;
  tone: DraftTranslateTone;
  onToneChange: (tone: DraftTranslateTone) => void;
  detectedSourceLang?: string | null;
  translating: boolean;
  sending?: boolean;
  isOutdated?: boolean;
  error?: string | null;
  hasDeeplKey: boolean;
  aiEnabled: boolean;
  relayEnabled?: boolean;
  isLocked?: boolean;
  onRetranslate: () => void;
  onSendTranslated: () => void;
  onSendBilingual: () => void;
  onReplaceDraft: () => void;
  onClose: () => void;
  onOpenSettings?: (target: DraftTranslateEngine) => void;
  undoOriginalDraft?: string | null;
  onUndoReplaceDraft?: () => void;
  onDismissUndo?: () => void;
  labels?: Partial<DraftTranslateLabels>;
}

export interface DraftTranslateUndoChipProps {
  visible: boolean;
  isLocked?: boolean;
  onUndo: () => void;
  onDismiss?: () => void;
  labels?: Partial<Pick<DraftTranslateLabels, "undoReplacedNotice" | "undoReplaceBtn" | "closeBtn">>;
}

export function DraftTranslateUndoChip({
  visible,
  isLocked = false,
  onUndo,
  onDismiss,
  labels,
}: DraftTranslateUndoChipProps) {
  if (!visible) return null;

  const notice = labels?.undoReplacedNotice ?? DEFAULT_DRAFT_TRANSLATE_LABELS.undoReplacedNotice;
  const undoLabel = labels?.undoReplaceBtn ?? DEFAULT_DRAFT_TRANSLATE_LABELS.undoReplaceBtn;
  const closeLabel = labels?.closeBtn ?? DEFAULT_DRAFT_TRANSLATE_LABELS.closeBtn;

  return (
    <div
      data-testid="draft-translate-undo-chip"
      role="status"
      aria-live="polite"
      className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs @[540px]:px-4"
      style={{
        background: "var(--bg-sidebar)",
        borderTop: "1px solid var(--border-subtle)",
        color: "var(--text-secondary)",
      }}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <Languages className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
        <span className="truncate">{notice}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="draft-translate-undo-btn"
          disabled={isLocked}
          onClick={onUndo}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11.5px] font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
          style={{
            background: "var(--accent-soft)",
            color: "var(--accent)",
          }}
        >
          <Undo2 className="h-3 w-3" />
          <span>{undoLabel}</span>
        </button>
        {onDismiss && (
          <button
            type="button"
            disabled={isLocked}
            onClick={onDismiss}
            aria-label={closeLabel}
            title={closeLabel}
            className="hover-surface rounded-md p-0.5 transition disabled:cursor-not-allowed disabled:opacity-45"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

export function DraftTranslateBar({
  open,
  sourceText,
  translatedText,
  onTranslatedTextChange,
  targetLang,
  onTargetLangChange,
  engine,
  onEngineChange,
  tone,
  onToneChange,
  detectedSourceLang = null,
  translating,
  sending = false,
  isOutdated = false,
  error = null,
  hasDeeplKey,
  aiEnabled,
  relayEnabled = false,
  isLocked = false,
  onRetranslate,
  onSendTranslated,
  onSendBilingual,
  onReplaceDraft,
  onClose,
  onOpenSettings,
  undoOriginalDraft = null,
  onUndoReplaceDraft,
  onDismissUndo,
  labels,
}: DraftTranslateBarProps) {
  const l = useMemo<DraftTranslateLabels>(
    () => ({ ...DEFAULT_DRAFT_TRANSLATE_LABELS, ...labels }),
    [labels],
  );

  if (!open) return null;

  const normalizedTarget = (targetLang || "EN").trim().toUpperCase();
  const normalizedDetected = detectedSourceLang?.trim().toUpperCase() || null;
  const hasSource = sourceText.trim().length > 0;
  const hasTranslation = translatedText.trim().length > 0;

  const isAiBlockedByRelay = engine === "ai" && relayEnabled;
  const isDeeplUnconfigured = engine === "deepl" && !hasDeeplKey;
  const isAiUnconfigured = engine === "ai" && !relayEnabled && !aiEnabled;
  const isEngineReady = !isAiBlockedByRelay && !isDeeplUnconfigured && !isAiUnconfigured;

  const unconfiguredMessage = isAiBlockedByRelay
    ? l.aiBlockedByRelayError
    : isDeeplUnconfigured
      ? l.deeplMissingConfig
      : isAiUnconfigured
        ? l.aiMissingConfig
        : null;

  const bannerMessage = error?.trim() || unconfiguredMessage;
  const isErrorBanner = Boolean(error?.trim()) || isAiBlockedByRelay;
  const settingsTarget: DraftTranslateEngine = isAiBlockedByRelay ? "google" : engine;
  const showOpenSettingsBtn =
    Boolean(onOpenSettings) &&
    (isDeeplUnconfigured || isAiUnconfigured || Boolean(error?.trim()));

  const controlsDisabled = isLocked || sending;
  const canRetranslate = !controlsDisabled && !translating && hasSource && isEngineReady;
  const canActOnTranslation = !controlsDisabled && !translating && hasTranslation;
  const isInitialTranslateReady = hasSource && !hasTranslation && !isOutdated;
  const translateActionLabel = isOutdated
    ? l.retranslateOutdatedBtn
    : isInitialTranslateReady
      ? l.translateBtn
      : l.retranslateBtn;
  const translateActionTitle = isOutdated
    ? l.outdatedHint
    : isInitialTranslateReady
      ? l.translateBtn
      : l.retranslateBtn;

  const aiButtonTooltip = relayEnabled
    ? l.aiBlockedByRelayTooltip
    : !aiEnabled
      ? l.aiNotConfiguredTooltip
      : l.engineAi;
  const deeplButtonTooltip = !hasDeeplKey ? l.deeplNotConfiguredTooltip : l.engineDeepl;

  const langOptions = DRAFT_TRANSLATE_LANG_OPTIONS.some((opt) => opt.code === normalizedTarget)
    ? DRAFT_TRANSLATE_LANG_OPTIONS
    : [
        ...DRAFT_TRANSLATE_LANG_OPTIONS,
        { code: normalizedTarget, label: normalizedTarget, shortLabel: normalizedTarget },
      ];

  return (
    <div
      data-testid="draft-translate-bar"
      role="region"
      aria-label={l.regionAriaLabel}
      aria-busy={translating}
      onKeyDown={(e) => {
        if (isLocked || isImeComposingEvent(e)) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopPropagation();
          onClose();
        }
      }}
      className="flex flex-col gap-2 px-3 py-2.5 @[540px]:px-4"
      style={{
        background: "var(--bg-sidebar)",
        borderTop: "1px solid var(--border-subtle)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className="inline-flex items-center gap-1.5 text-xs font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            <Languages className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
            <span className="truncate">{l.title}</span>
          </span>

          <select
            data-testid="draft-translate-lang-select"
            aria-label={l.targetLangAriaLabel}
            value={normalizedTarget}
            disabled={controlsDisabled || translating}
            onChange={(e) => onTargetLangChange(e.target.value)}
            className="rounded-lg px-2 py-1 text-[11.5px] font-medium outline-none transition disabled:cursor-not-allowed disabled:opacity-50"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {langOptions.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>

          {normalizedDetected && normalizedDetected !== normalizedTarget && (
            <span
              data-testid="draft-translate-detected-badge"
              className="rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold tracking-wide"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              {normalizedDetected} → {normalizedTarget}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label={l.engineGroupAriaLabel}
            className="inline-flex items-center rounded-lg p-0.5"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <button
              type="button"
              data-testid="draft-translate-engine-google"
              aria-pressed={engine === "google"}
              disabled={controlsDisabled || translating}
              title={l.engineGoogle}
              onClick={() => onEngineChange("google")}
              className="rounded-md px-2 py-0.5 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
              style={{
                background: engine === "google" ? "var(--accent-soft)" : "transparent",
                color: engine === "google" ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              {l.engineGoogle}
            </button>
            <button
              type="button"
              data-testid="draft-translate-engine-deepl"
              aria-pressed={engine === "deepl"}
              disabled={controlsDisabled || translating}
              title={deeplButtonTooltip}
              onClick={() => onEngineChange("deepl")}
              className="rounded-md px-2 py-0.5 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
              style={{
                background: engine === "deepl" ? "var(--accent-soft)" : "transparent",
                color: engine === "deepl" ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              {l.engineDeepl}
            </button>
            <button
              type="button"
              data-testid="draft-translate-engine-ai"
              aria-pressed={engine === "ai"}
              disabled={controlsDisabled || translating || relayEnabled}
              title={aiButtonTooltip}
              onClick={() => onEngineChange("ai")}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40"
              style={{
                background: engine === "ai" ? "var(--accent-soft)" : "transparent",
                color: engine === "ai" ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Sparkles className="h-3 w-3" />
              <span>{l.engineAi}</span>
            </button>
          </div>

          {engine === "ai" && !relayEnabled && (
            <div
              role="group"
              aria-label={l.toneGroupAriaLabel}
              className="inline-flex items-center rounded-lg p-0.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <button
                type="button"
                data-testid="draft-translate-tone-natural"
                aria-pressed={tone === "natural"}
                disabled={controlsDisabled || translating}
                onClick={() => onToneChange("natural")}
                className="rounded-md px-2 py-0.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  background: tone === "natural" ? "var(--accent-soft)" : "transparent",
                  color: tone === "natural" ? "var(--accent)" : "var(--text-secondary)",
                }}
              >
                {l.toneNatural}
              </button>
              <button
                type="button"
                data-testid="draft-translate-tone-polite"
                aria-pressed={tone === "polite"}
                disabled={controlsDisabled || translating}
                onClick={() => onToneChange("polite")}
                className="rounded-md px-2 py-0.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  background: tone === "polite" ? "var(--accent-soft)" : "transparent",
                  color: tone === "polite" ? "var(--accent)" : "var(--text-secondary)",
                }}
              >
                {l.tonePolite}
              </button>
            </div>
          )}

          <button
            type="button"
            data-testid="draft-translate-retranslate-btn"
            disabled={!canRetranslate}
            onClick={onRetranslate}
            title={translateActionTitle}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
            style={{
              background: isInitialTranslateReady
                ? "var(--accent)"
                : isOutdated
                  ? "var(--accent-soft)"
                  : "var(--bg-surface)",
              border:
                isInitialTranslateReady || isOutdated
                  ? "1px solid var(--accent)"
                  : "1px solid var(--border-subtle)",
              color: isInitialTranslateReady
                ? "var(--text-on-accent)"
                : isOutdated
                  ? "var(--accent)"
                  : "var(--text-secondary)",
            }}
          >
            {isInitialTranslateReady && !translating ? (
              <Languages className="h-3 w-3" />
            ) : (
              <RefreshCw className={`h-3 w-3 ${translating ? "animate-spin" : ""}`} />
            )}
            <span>{translateActionLabel}</span>
          </button>

          <button
            type="button"
            data-testid="draft-translate-close-btn"
            disabled={isLocked}
            onClick={onClose}
            aria-label={l.closeBtn}
            title={l.closeBtn}
            className="hover-surface rounded-lg p-1 transition disabled:cursor-not-allowed disabled:opacity-45"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {bannerMessage && (
        <div
          data-testid="draft-translate-banner"
          role="alert"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs"
          style={{
            background: isErrorBanner ? "var(--danger-bg)" : "var(--bg-surface)",
            border: isErrorBanner
              ? "1px solid rgba(248, 113, 113, 0.28)"
              : "1px solid var(--border-subtle)",
            color: isErrorBanner ? "var(--danger-text)" : "var(--text-secondary)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{bannerMessage}</span>
          </div>
          {showOpenSettingsBtn && onOpenSettings && (
            <button
              type="button"
              data-testid="draft-translate-open-settings-btn"
              disabled={isLocked}
              onClick={() => onOpenSettings(settingsTarget)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <Settings className="h-3 w-3" />
              <span>{l.openSettingsBtn}</span>
            </button>
          )}
        </div>
      )}

      <div className="relative">
        <textarea
          data-testid="draft-translate-textarea"
          rows={2}
          value={translatedText}
          disabled={controlsDisabled || translating}
          onChange={(e) => onTranslatedTextChange(e.target.value)}
          onKeyDown={(e) => {
            if (isLocked || isImeComposingEvent(e)) return;
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && canActOnTranslation) {
              e.preventDefault();
              onSendTranslated();
            }
          }}
          placeholder={hasSource ? l.previewPlaceholder : l.emptySourceHint}
          className="min-h-[54px] max-h-28 w-full resize-none overflow-y-auto rounded-xl px-3 py-2 text-[13.5px] leading-5 outline-none transition disabled:cursor-not-allowed disabled:opacity-65"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        />
        {translating && (
          <div
            data-testid="draft-translate-loading"
            aria-live="polite"
            className="pointer-events-none absolute inset-0 flex items-center justify-center gap-1.5 rounded-xl text-xs font-medium"
            style={{
              background: "var(--bg-surface)",
              opacity: 0.92,
              color: "var(--text-secondary)",
            }}
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
            <span>{l.translating}</span>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-[11px]" style={{ color: "var(--text-secondary)" }}>
          {undoOriginalDraft && onUndoReplaceDraft ? (
            <div className="inline-flex items-center gap-1.5">
              <span className="truncate">{l.undoReplacedNotice}</span>
              <button
                type="button"
                disabled={isLocked}
                onClick={onUndoReplaceDraft}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <Undo2 className="h-3 w-3" />
                <span>{l.undoReplaceBtn}</span>
              </button>
              {onDismissUndo && (
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={onDismissUndo}
                  aria-label={l.closeBtn}
                  className="rounded p-0.5 transition hover:opacity-80"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ) : isOutdated ? (
            <span style={{ color: "var(--status-warn-text)" }}>{l.outdatedHint}</span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="draft-translate-replace-btn"
            disabled={!canActOnTranslation}
            onClick={onReplaceDraft}
            title={l.replaceDraftTooltip}
            className="hover-surface inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <ArrowDownToLine className="h-3.5 w-3.5" />
            <span>{l.replaceDraftBtn}</span>
          </button>

          <button
            type="button"
            data-testid="draft-translate-send-bilingual-btn"
            disabled={!canActOnTranslation || !hasSource}
            onClick={onSendBilingual}
            title={l.sendBilingualTooltip}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            style={{
              background: "var(--accent-soft)",
              color: "var(--accent)",
            }}
          >
            <Columns2 className="h-3.5 w-3.5" />
            <span>{l.sendBilingualBtn}</span>
          </button>

          <button
            type="button"
            data-testid="draft-translate-send-btn"
            disabled={!canActOnTranslation}
            onClick={onSendTranslated}
            className="tf-btn inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-40"
            style={{
              background: "var(--accent)",
              color: "var(--text-on-accent)",
            }}
          >
            {sending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            <span>{l.sendTranslatedBtn}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
