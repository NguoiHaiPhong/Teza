import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import type { TextStyleSpanDto } from "../types";
import { extractAttachmentsFromClipboard } from "../utils/clipboardParse";
import {
  inspectClipboardForExcelTable,
  type ClipboardTablePayload,
} from "../utils/excelTableXml";
import { adjustStyleSpansForEdit, sanitizeTextStyleSpans } from "../utils/richText";
import {
  applyTextEditWithTypingFormat,
  extractPlainTextFromEditableDom,
  getDomSelectionOffsets,
  parsePastedHtmlToRichText,
  renderRichTextToHtml,
  setDomSelectionOffsets,
  stampTypingFormatOnRange,
  type TypingFormat,
} from "../utils/wysiwygModel";

export interface RichTextSelectionRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface RichTextEditorHandle {
  focus: () => void;
  blur: () => void;
  getSelectionRange: () => { start: number; end: number };
  setSelectionRange: (start: number, end: number) => void;
  containsNode: (node: Node | null) => boolean;
  getElement: () => HTMLDivElement | null;
}

interface RichTextWysiwygEditorProps {
  value: string;
  styles: TextStyleSpanDto[];
  typingFormat: TypingFormat | null;
  placeholder?: string;
  disabled?: boolean;
  autoList?: boolean;
  liveMarkdown?: boolean;
  className?: string;
  style?: CSSProperties;
  dataTestId?: string;
  ariaLabel?: string;
  ariaExpanded?: boolean;
  ariaControls?: string;
  ariaActiveDescendant?: string;
  onRichChange: (
    nextText: string,
    nextStyles: TextStyleSpanDto[],
    nextSel: { start: number; end: number },
    meta?: { forceUndoBarrier?: boolean },
  ) => void;
  onSelectionChange: (
    sel: { start: number; end: number },
    rect: RichTextSelectionRect | null,
  ) => void;
  onPasteFiles?: (files: File[]) => void;
  onPasteExcelTable?: (payload: ClipboardTablePayload) => void;
  onContextFormatMenu?: (
    pos: { x: number; y: number },
    sel: { start: number; end: number },
  ) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  onFocus?: () => void;
  onBlur?: (e: FocusEvent<HTMLDivElement>) => void;
  onCompositionStateChange?: (composing: boolean) => void;
}

function getLiveSelectionRect(root: HTMLElement): RichTextSelectionRect | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

export const RichTextWysiwygEditor = forwardRef<RichTextEditorHandle, RichTextWysiwygEditorProps>(
  function RichTextWysiwygEditor(
    {
      value,
      styles,
      typingFormat,
      placeholder = "",
      disabled = false,
      autoList = true,
      liveMarkdown = false,
      className = "",
      style,
      dataTestId,
      ariaLabel,
      ariaExpanded = false,
      ariaControls,
      ariaActiveDescendant,
      onRichChange,
      onSelectionChange,
      onPasteFiles,
      onPasteExcelTable,
      onContextFormatMenu,
      onKeyDown,
      onFocus,
      onBlur,
      onCompositionStateChange,
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement | null>(null);
    const valueRef = useRef(value);
    const stylesRef = useRef(styles);
    const typingFormatRef = useRef(typingFormat);
    const isComposingRef = useRef(false);
    const onCompositionStateChangeRef = useRef(onCompositionStateChange);
    onCompositionStateChangeRef.current = onCompositionStateChange;
    useEffect(() => {
      return () => {
        if (isComposingRef.current) {
          isComposingRef.current = false;
          onCompositionStateChangeRef.current?.(false);
        }
      };
    }, []);
    const focusedRef = useRef(false);
    const lastSelectionRef = useRef<{ start: number; end: number }>({
      start: value.length,
      end: value.length,
    });
    const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null);

    valueRef.current = value;
    stylesRef.current = styles;
    typingFormatRef.current = typingFormat;

    const syncSelectionNow = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const offsets = getDomSelectionOffsets(el);
      if (!offsets) return;
      lastSelectionRef.current = offsets;
      const rect = offsets.end > offsets.start ? getLiveSelectionRect(el) : null;
      onSelectionChange(offsets, rect);
    }, [onSelectionChange]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          editorRef.current?.focus();
        },
        blur: () => {
          editorRef.current?.blur();
        },
        getSelectionRange: () => {
          const el = editorRef.current;
          if (el) {
            const live = getDomSelectionOffsets(el);
            if (live) {
              lastSelectionRef.current = live;
              return live;
            }
          }
          return lastSelectionRef.current;
        },
        setSelectionRange: (start: number, end: number) => {
          const clampedStart = Math.max(0, Math.min(valueRef.current.length, start));
          const clampedEnd = Math.max(0, Math.min(valueRef.current.length, end));
          const range = {
            start: Math.min(clampedStart, clampedEnd),
            end: Math.max(clampedStart, clampedEnd),
          };
          lastSelectionRef.current = range;
          pendingSelectionRef.current = range;
          const el = editorRef.current;
          if (el && !isComposingRef.current) {
            setDomSelectionOffsets(el, range.start, range.end);
            pendingSelectionRef.current = null;
          }
        },
        containsNode: (node: Node | null) => {
          if (!node || !editorRef.current) return false;
          return editorRef.current.contains(node);
        },
        getElement: () => editorRef.current,
      }),
      [],
    );

    useLayoutEffect(() => {
      const el = editorRef.current;
      if (!el || isComposingRef.current) return;

      const targetHtml = renderRichTextToHtml(value, styles);
      const isFocused =
        focusedRef.current ||
        document.activeElement === el ||
        (document.activeElement !== null && el.contains(document.activeElement));

      if (el.innerHTML !== targetHtml) {
        const restoreSel =
          pendingSelectionRef.current ??
          (isFocused ? getDomSelectionOffsets(el) ?? lastSelectionRef.current : null);
        el.innerHTML = targetHtml;
        if (isFocused && restoreSel) {
          const maxLen = value.length;
          const s = Math.max(0, Math.min(maxLen, restoreSel.start));
          const e = Math.max(0, Math.min(maxLen, restoreSel.end));
          setDomSelectionOffsets(el, s, e);
          lastSelectionRef.current = { start: s, end: e };
        }
        pendingSelectionRef.current = null;
      } else if (pendingSelectionRef.current && isFocused) {
        const maxLen = value.length;
        const s = Math.max(0, Math.min(maxLen, pendingSelectionRef.current.start));
        const e = Math.max(0, Math.min(maxLen, pendingSelectionRef.current.end));
        setDomSelectionOffsets(el, s, e);
        lastSelectionRef.current = { start: s, end: e };
        pendingSelectionRef.current = null;
      }
    }, [value, styles]);

    useEffect(() => {
      const handleSelectionChange = () => {
        if (isComposingRef.current) return;
        const el = editorRef.current;
        if (!el) return;
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) {
          return;
        }
        syncSelectionNow();
      };
      document.addEventListener("selectionchange", handleSelectionChange);
      return () => {
        document.removeEventListener("selectionchange", handleSelectionChange);
      };
    }, [syncSelectionNow]);

    const commitDomInput = useCallback(
      (forceUndoBarrier = false) => {
        const el = editorRef.current;
        if (!el) return;
        const nextRaw = extractPlainTextFromEditableDom(el);
        const liveOffsets = getDomSelectionOffsets(el);
        const cursorOffset = liveOffsets ? liveOffsets.end : nextRaw.length;
        const prevText = valueRef.current;
        const prevStyles = stylesRef.current;

        if (nextRaw === prevText) {
          if (liveOffsets) {
            lastSelectionRef.current = liveOffsets;
            onSelectionChange(
              liveOffsets,
              liveOffsets.end > liveOffsets.start ? getLiveSelectionRect(el) : null,
            );
          }
          return;
        }

        const outcome = applyTextEditWithTypingFormat(
          prevText,
          prevStyles,
          nextRaw,
          typingFormatRef.current,
          {
            cursorOffset,
            autoList,
            liveMarkdown,
          },
        );
        const nextSel = { start: outcome.cursorOffset, end: outcome.cursorOffset };
        lastSelectionRef.current = nextSel;
        pendingSelectionRef.current = nextSel;
        onRichChange(outcome.text, outcome.styles, nextSel, {
          forceUndoBarrier: forceUndoBarrier || outcome.convertedSyntax,
        });
      },
      [autoList, liveMarkdown, onRichChange, onSelectionChange],
    );

    const handlePaste = useCallback(
      (e: React.ClipboardEvent<HTMLDivElement>) => {
        if (disabled) {
          e.preventDefault();
          return;
        }
        if (onPasteExcelTable) {
          const excelPayload = inspectClipboardForExcelTable(e.clipboardData);
          if (excelPayload) {
            e.preventDefault();
            onPasteExcelTable(excelPayload);
            return;
          }
        }
        const pastedFiles = extractAttachmentsFromClipboard(e.clipboardData);
        if (pastedFiles.length > 0 && onPasteFiles) {
          e.preventDefault();
          onPasteFiles(pastedFiles);
          return;
        }

        e.preventDefault();
        const el = editorRef.current;
        const curSel = (el ? getDomSelectionOffsets(el) : null) ?? lastSelectionRef.current;
        const start = Math.max(0, Math.min(valueRef.current.length, curSel.start));
        const end = Math.max(start, Math.min(valueRef.current.length, curSel.end));

        const html = e.clipboardData.getData("text/html");
        const plain = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
        const richParsed = html ? parsePastedHtmlToRichText(html) : null;
        const insertText = richParsed && richParsed.styles.length > 0 ? richParsed.text : plain;
        if (!insertText) return;

        const prevText = valueRef.current;
        const prevStyles = stylesRef.current;
        const nextText = prevText.slice(0, start) + insertText + prevText.slice(end);
        let nextStyles = adjustStyleSpansForEdit(prevText, nextText, prevStyles);

        if (richParsed && richParsed.styles.length > 0) {
          const shifted = richParsed.styles.map((s) => ({
            ...s,
            start: s.start + start,
          }));
          nextStyles = sanitizeTextStyleSpans(nextText, [...nextStyles, ...shifted]);
        } else if (typingFormatRef.current) {
          nextStyles = stampTypingFormatOnRange(
            nextText,
            nextStyles,
            start,
            start + insertText.length,
            typingFormatRef.current,
          );
        }

        const nextPos = start + insertText.length;
        const nextSel = { start: nextPos, end: nextPos };
        lastSelectionRef.current = nextSel;
        pendingSelectionRef.current = nextSel;
        onRichChange(nextText, nextStyles, nextSel, { forceUndoBarrier: true });
      },
      [disabled, onPasteExcelTable, onPasteFiles, onRichChange],
    );

    const handleContextMenu = useCallback(
      (e: MouseEvent<HTMLDivElement>) => {
        if (!onContextFormatMenu || disabled) return;
        const el = editorRef.current;
        const liveSel = (el ? getDomSelectionOffsets(el) : null) ?? lastSelectionRef.current;
        e.preventDefault();
        onContextFormatMenu({ x: e.clientX, y: e.clientY }, liveSel);
      },
      [disabled, onContextFormatMenu],
    );

    const isEmpty = value.length === 0;

    return (
      <div
        ref={editorRef}
        contentEditable={!disabled}
        suppressContentEditableWarning
        spellCheck={false}
        role="combobox"
        aria-multiline="true"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={ariaExpanded}
        aria-controls={ariaControls}
        aria-activedescendant={ariaActiveDescendant}
        aria-label={ariaLabel}
        data-testid={dataTestId}
        data-empty={isEmpty ? "true" : "false"}
        data-placeholder={placeholder}
        className={`teza-rt-editor ${className}`}
        style={style}
        onInput={() => {
          if (isComposingRef.current) return;
          commitDomInput(false);
        }}
        onCompositionStart={() => {
          isComposingRef.current = true;
          onCompositionStateChange?.(true);
        }}
        onCompositionUpdate={() => {
          isComposingRef.current = true;
          onCompositionStateChange?.(true);
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
          onCompositionStateChange?.(false);
          commitDomInput(false);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={() => {
          if (!isComposingRef.current) syncSelectionNow();
        }}
        onMouseUp={() => {
          if (!isComposingRef.current) syncSelectionNow();
        }}
        onFocus={() => {
          focusedRef.current = true;
          onFocus?.();
          requestAnimationFrame(() => {
            if (!isComposingRef.current) syncSelectionNow();
          });
        }}
        onBlur={(e) => {
          focusedRef.current = false;
          onBlur?.(e);
        }}
        onPaste={handlePaste}
        onContextMenu={handleContextMenu}
      />
    );
  },
);
