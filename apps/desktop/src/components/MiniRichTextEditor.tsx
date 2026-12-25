import { useMemo, useRef, useState } from "react";
import {
  Bold,
  Italic,
  Palette,
  Paperclip,
  Sparkles,
  Strikethrough,
  Underline,
  Wand2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { TextStyleSpanDto } from "../types";
import {
  RICH_TEXT_COLORS,
  RICH_TEXT_FONT_SIZES,
  adjustStyleSpansForEdit,
  sanitizeTextStyleSpans,
  setColorOnRange,
  setFontSizeOnRange,
  toggleInlineStyleOnRange,
  type InlineStyleToken,
} from "../utils/richText";
import { renderRichTextToHtml } from "../utils/wysiwygModel";

export interface MiniRichTextEditorProps {
  value: string;
  textStyles: TextStyleSpanDto[];
  onChange: (nextText: string, nextStyles: TextStyleSpanDto[]) => void;
  placeholder?: string;
  rows?: number;
  maxLength?: number;
  showVariableChip?: boolean;
  onAttachFile?: () => void;
  onOpenAiCompose?: () => void;
  onOpenCardStudio?: () => void;
  pickingAttachment?: boolean;
  disabled?: boolean;
}

export function MiniRichTextEditor({
  value,
  textStyles,
  onChange,
  placeholder,
  rows = 4,
  maxLength = 4000,
  showVariableChip = false,
  onAttachFile,
  onOpenAiCompose,
  onOpenCardStudio,
  pickingAttachment = false,
  disabled = false,
}: MiniRichTextEditorProps) {
  const { t, lang } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [colorMenuOpen, setColorMenuOpen] = useState(false);

  const safeStyles = useMemo(
    () => sanitizeTextStyleSpans(value, textStyles),
    [value, textStyles],
  );

  const previewHtml = useMemo(() => {
    if (!value.trim() || safeStyles.length === 0) return "";
    return renderRichTextToHtml(value, safeStyles);
  }, [value, safeStyles]);

  const getSelectionRange = () => {
    const el = textareaRef.current;
    if (!el) return { start: 0, end: value.length };
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? start;
    if (start === end && value.length > 0) {
      return { start: 0, end: value.length };
    }
    return { start, end };
  };

  const handleToggleInline = (token: InlineStyleToken) => {
    const { start, end } = getSelectionRange();
    if (end <= start) return;
    const next = toggleInlineStyleOnRange(value, safeStyles, start, end, token);
    onChange(value, next);
    textareaRef.current?.focus();
  };

  const handleApplyColor = (hex: string | null) => {
    const { start, end } = getSelectionRange();
    if (end > start) {
      const next = setColorOnRange(value, safeStyles, start, end, hex);
      onChange(value, next);
    }
    setColorMenuOpen(false);
    textareaRef.current?.focus();
  };

  const handleApplyFontSize = (rawPx: string) => {
    const { start, end } = getSelectionRange();
    if (end <= start) return;
    const px = rawPx ? Number(rawPx) : null;
    const next = setFontSizeOnRange(value, safeStyles, start, end, px);
    onChange(value, next);
    textareaRef.current?.focus();
  };

  const handleTextChange = (nextText: string) => {
    if (nextText === value) return;
    if (safeStyles.length === 0) {
      onChange(nextText, []);
      return;
    }
    const adjusted = adjustStyleSpansForEdit(value, nextText, safeStyles);
    onChange(nextText, sanitizeTextStyleSpans(nextText, adjusted));
  };

  const handleInsertRecipientToken = () => {
    const el = textareaRef.current;
    const token = "{tên}";
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? start;
    const nextText = `${value.slice(0, start)}${token}${value.slice(end)}`;
    const adjusted = adjustStyleSpansForEdit(value, nextText, safeStyles);
    onChange(nextText, sanitizeTextStyleSpans(nextText, adjusted));
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        const pos = start + token.length;
        el.setSelectionRange(pos, pos);
      }
    });
  };

  return (
    <div
      className="rounded-xl"
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <div
        className="flex flex-wrap items-center gap-1 px-2 py-1.5"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        {(
          [
            { token: "b" as const, icon: Bold, label: "B" },
            { token: "i" as const, icon: Italic, label: "I" },
            { token: "u" as const, icon: Underline, label: "U" },
            { token: "s" as const, icon: Strikethrough, label: "S" },
          ]
        ).map(({ token, icon: Icon, label }) => (
          <button
            key={token}
            type="button"
            disabled={disabled}
            title={label}
            onClick={() => handleToggleInline(token)}
            className="hover-menu inline-flex h-6 w-6 items-center justify-center rounded-md transition disabled:opacity-45"
            style={{ color: "var(--text-primary)" }}
          >
            <Icon className="h-3.5 w-3.5" />
          </button>
        ))}

        <div className="relative">
          <button
            type="button"
            disabled={disabled}
            title={lang === "en" ? "Text color" : lang === "ko" ? "글자 색상" : "Màu chữ"}
            onClick={() => setColorMenuOpen((prev) => !prev)}
            className="hover-menu inline-flex h-6 w-6 items-center justify-center rounded-md transition disabled:opacity-45"
            style={{ color: "var(--text-primary)" }}
          >
            <Palette className="h-3.5 w-3.5" />
          </button>
          {colorMenuOpen && (
            <div
              className="absolute left-0 top-7 z-30 flex items-center gap-1 rounded-lg p-1.5 shadow-lg"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {RICH_TEXT_COLORS.map((swatch) => (
                <button
                  key={swatch.id}
                  type="button"
                  title={t(swatch.labelKey)}
                  onClick={() => handleApplyColor(swatch.hex)}
                  className="h-5 w-5 rounded-full border border-white/40 transition hover:scale-110"
                  style={{ background: swatch.css }}
                />
              ))}
              <button
                type="button"
                title={lang === "en" ? "Clear color" : lang === "ko" ? "색상 해제" : "Bỏ màu"}
                onClick={() => handleApplyColor(null)}
                className="hover-menu inline-flex h-5 w-5 items-center justify-center rounded-full"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        <select
          disabled={disabled}
          defaultValue=""
          onChange={(e) => {
            handleApplyFontSize(e.target.value);
            e.target.value = "";
          }}
          className="h-6 rounded-md px-1.5 text-[11px] outline-none"
          style={{
            background: "var(--bg-stage)",
            color: "var(--text-primary)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <option value="">
            {lang === "en" ? "Size" : lang === "ko" ? "크기" : "Cỡ chữ"}
          </option>
          {RICH_TEXT_FONT_SIZES.map((opt) => (
            <option key={opt.labelKey} value={opt.px ? String(opt.px) : ""}>
              {t(opt.labelKey)}
            </option>
          ))}
        </select>

        {showVariableChip && (
          <button
            type="button"
            disabled={disabled}
            onClick={handleInsertRecipientToken}
            className="hover-menu rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-semibold"
            style={{
              background: "var(--accent-soft)",
              color: "var(--accent)",
            }}
            title={
              lang === "en"
                ? "Auto-replace with each recipient name"
                : lang === "ko"
                  ? "수신자 이름으로 자동 치환"
                  : "Tự điền tên từng người nhận"
            }
          >
            {"+{tên}"}
          </button>
        )}

        <div className="ml-auto flex items-center gap-1">
          {onOpenAiCompose && (
            <button
              type="button"
              disabled={disabled}
              onClick={onOpenAiCompose}
              className="hover-menu inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold transition"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
              title={
                lang === "en"
                  ? "AI Compose styled message"
                  : lang === "ko"
                    ? "AI 서식 메시지 작성"
                    : "AI soạn tin định dạng đẹp"
              }
            >
              <Sparkles className="h-3 w-3" />
              <span>{lang === "en" ? "AI" : lang === "ko" ? "AI" : "AI soạn"}</span>
            </button>
          )}
          {onOpenCardStudio && (
            <button
              type="button"
              disabled={disabled}
              onClick={onOpenCardStudio}
              className="hover-menu inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition"
              style={{
                background: "var(--bg-stage)",
                color: "var(--text-primary)",
                border: "1px solid var(--border-subtle)",
              }}
              title={
                lang === "en"
                  ? "Create greeting card / GIF"
                  : lang === "ko"
                    ? "카드 / GIF 만들기"
                    : "Tạo thiệp ảnh / GIF"
              }
            >
              <Wand2 className="h-3 w-3" />
              <span>{lang === "en" ? "Card" : lang === "ko" ? "카드" : "Thiệp"}</span>
            </button>
          )}
          {onAttachFile && (
            <button
              type="button"
              disabled={disabled || pickingAttachment}
              onClick={onAttachFile}
              className="hover-menu inline-flex h-6 w-6 items-center justify-center rounded-md transition disabled:opacity-45"
              style={{ color: "var(--accent)" }}
              title={t("schedAttachFileBtn")}
            >
              <Paperclip className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <textarea
        ref={textareaRef}
        rows={rows}
        value={value}
        maxLength={maxLength}
        disabled={disabled}
        onChange={(e) => handleTextChange(e.target.value)}
        placeholder={placeholder}
        className="w-full resize-y bg-transparent px-3 py-2 text-xs leading-relaxed outline-none"
        style={{ color: "var(--text-primary)" }}
      />

      {previewHtml && (
        <div
          className="px-3 py-2"
          style={{
            borderTop: "1px dashed var(--border-subtle)",
            background: "var(--bg-stage)",
          }}
        >
          <div className="mb-1 flex items-center justify-between text-[10px]">
            <span className="font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
              {lang === "en"
                ? "Formatted preview"
                : lang === "ko"
                  ? "서식 미리보기"
                  : "Xem trước định dạng"}
            </span>
            <button
              type="button"
              onClick={() => onChange(value, [])}
              className="hover:underline"
              style={{ color: "var(--text-secondary)" }}
            >
              {lang === "en" ? "Clear style" : lang === "ko" ? "서식 지우기" : "Xóa định dạng"}
            </button>
          </div>
          <div
            className="break-words text-[13px] leading-snug"
            style={{ color: "var(--text-primary)" }}
            dangerouslySetInnerHTML={{ __html: previewHtml }}
          />
        </div>
      )}
    </div>
  );
}
