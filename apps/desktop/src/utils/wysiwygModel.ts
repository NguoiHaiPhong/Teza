import type { TextStyleSpanDto } from "../types.ts";
import {
  adjustLineIndent,
  adjustStyleSpansForEdit,
  buildRichTextBlocks,
  clampRenderFontSizePx,
  clearStylesInRange,
  getActiveFormatState,
  parseStyleTokens,
  resolveRichTextColorCss,
  sanitizeTextStyleSpans,
  setColorOnRange,
  setFontSizeOnRange,
  sliceInlineRunsForSubrange,
  toggleInlineStyleOnRange,
  toggleLineListStyle,
  type ActiveFormatState,
  type InlineStyleToken,
  type ListStyleToken,
  type RichTextInlineRun,
} from "./richText.ts";

export interface TypingFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string | null;
  fontSize: number | null;
}

export interface TextDiffResult {
  editStart: number;
  removedLen: number;
  insertedText: string;
}

export interface RichTextEditOutcome {
  text: string;
  styles: TextStyleSpanDto[];
  cursorOffset: number;
  convertedSyntax: boolean;
}

export interface RichTextSnapshot {
  text: string;
  styles: TextStyleSpanDto[];
  selStart: number;
  selEnd: number;
}

export function typingFormatFromActive(active: ActiveFormatState): TypingFormat {
  return {
    bold: active.bold,
    italic: active.italic,
    underline: active.underline,
    strike: active.strike,
    color: active.color,
    fontSize: active.fontSize,
  };
}

export function typingFormatsEqual(a: TypingFormat | null, b: TypingFormat | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.color === b.color &&
    a.fontSize === b.fontSize
  );
}

export function computeMinimalTextDiff(prevText: string, nextText: string): TextDiffResult {
  const prevLen = prevText.length;
  const nextLen = nextText.length;
  const minLen = Math.min(prevLen, nextLen);

  let prefix = 0;
  while (prefix < minLen && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    prevText.charCodeAt(prevLen - 1 - suffix) === nextText.charCodeAt(nextLen - 1 - suffix)
  ) {
    suffix += 1;
  }

  return {
    editStart: prefix,
    removedLen: prevLen - prefix - suffix,
    insertedText: nextText.slice(prefix, nextLen - suffix),
  };
}

export function stampTypingFormatOnRange(
  text: string,
  styles: readonly TextStyleSpanDto[],
  start: number,
  end: number,
  fmt: TypingFormat,
): TextStyleSpanDto[] {
  const s = Math.max(0, Math.min(text.length, start));
  const e = Math.max(s, Math.min(text.length, end));
  if (e <= s) return sanitizeTextStyleSpans(text, styles);

  let next = sanitizeTextStyleSpans(text, styles);
  const current = getActiveFormatState(text, next, s, e);

  const syncInline = (token: InlineStyleToken, want: boolean, have: boolean) => {
    if (want !== have) {
      next = toggleInlineStyleOnRange(text, next, s, e, token);
    }
  };
  syncInline("b", fmt.bold, current.bold);
  syncInline("i", fmt.italic, current.italic);
  syncInline("u", fmt.underline, current.underline);
  syncInline("s", fmt.strike, current.strike);

  if (current.color !== fmt.color) {
    next = setColorOnRange(text, next, s, e, fmt.color);
  }
  if (current.fontSize !== fmt.fontSize) {
    next = setFontSizeOnRange(text, next, s, e, fmt.fontSize);
  }
  return next;
}

function getLineBoundsAt(text: string, pos: number): { lineStart: number; lineEnd: number } {
  const clamped = Math.max(0, Math.min(text.length, pos));
  let lineStart = text.lastIndexOf("\n", Math.max(0, clamped - 1));
  lineStart = lineStart < 0 ? 0 : lineStart + 1;
  let lineEnd = text.indexOf("\n", clamped);
  if (lineEnd < 0) lineEnd = text.length;
  return { lineStart, lineEnd };
}

function getAllLineBounds(text: string): Array<{ lineStart: number; lineEnd: number }> {
  const out: Array<{ lineStart: number; lineEnd: number }> = [];
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text.charCodeAt(i) === 10) {
      out.push({ lineStart: start, lineEnd: i });
      start = i + 1;
    }
  }
  return out;
}

function buildEmptyLineBlockSt(listType: ListStyleToken | null, indentLevel: number): string {
  const parts: string[] = [];
  if (listType) parts.push(listType);
  if (indentLevel > 0) parts.push(`ind_${Math.min(5, indentLevel) * 10}`);
  return parts.join(",");
}

function extractEmptyLineMarkers(
  text: string,
  styles: readonly TextStyleSpanDto[],
): TextStyleSpanDto[] {
  const emptyStarts = new Set(
    getAllLineBounds(text)
      .filter((l) => l.lineStart === l.lineEnd)
      .map((l) => l.lineStart),
  );
  const byStart = new Map<number, { listType: ListStyleToken | null; indentLevel: number }>();
  for (const sp of styles) {
    if (sp.len !== 0 || !emptyStarts.has(sp.start)) continue;
    const parsed = parseStyleTokens(sp.st);
    if (!parsed.listType && parsed.indentLevel <= 0) continue;
    const prev = byStart.get(sp.start) ?? { listType: null, indentLevel: 0 };
    byStart.set(sp.start, {
      listType: parsed.listType ?? prev.listType,
      indentLevel: parsed.indentLevel > 0 ? parsed.indentLevel : prev.indentLevel,
    });
  }
  const out: TextStyleSpanDto[] = [];
  for (const [start, state] of byStart.entries()) {
    const st = buildEmptyLineBlockSt(state.listType, state.indentLevel);
    if (st) out.push({ start, len: 0, st });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

function getLineBlockState(
  text: string,
  styles: readonly TextStyleSpanDto[],
  lineStart: number,
  lineEnd: number,
): { listType: ListStyleToken | null; indentLevel: number } {
  if (lineEnd > lineStart) {
    const fmt = getActiveFormatState(text, styles, lineStart, lineStart);
    return { listType: fmt.listType, indentLevel: fmt.indentLevel };
  }
  for (const sp of styles) {
    if (sp.len === 0 && sp.start === lineStart) {
      const parsed = parseStyleTokens(sp.st);
      if (parsed.listType || parsed.indentLevel > 0) {
        return { listType: parsed.listType, indentLevel: parsed.indentLevel };
      }
    }
  }
  return { listType: null, indentLevel: 0 };
}

function setEmptyLineBlockState(
  text: string,
  styles: readonly TextStyleSpanDto[],
  lineStart: number,
  listType: ListStyleToken | null,
  indentLevel: number,
): TextStyleSpanDto[] {
  const real = sanitizeTextStyleSpans(text, styles);
  const others = extractEmptyLineMarkers(text, styles).filter((m) => m.start !== lineStart);
  const st = buildEmptyLineBlockSt(listType, indentLevel);
  if (st) {
    others.push({ start: lineStart, len: 0, st });
    others.sort((a, b) => a.start - b.start);
  }
  return [...real, ...others];
}

export function getEditorActiveFormatState(
  text: string,
  styles: readonly TextStyleSpanDto[],
  selStart: number,
  selEnd: number,
): ActiveFormatState {
  const base = getActiveFormatState(text, styles, selStart, selEnd);
  const s = Math.max(0, Math.min(text.length, Math.min(selStart, selEnd)));
  const { lineStart, lineEnd } = getLineBoundsAt(text, s);
  if (lineStart === lineEnd) {
    const block = getLineBlockState(text, styles, lineStart, lineEnd);
    return {
      ...base,
      listType: block.listType,
      indentLevel: block.indentLevel,
    };
  }
  return base;
}

export function toggleListStyleForEditor(
  text: string,
  styles: readonly TextStyleSpanDto[],
  selStart: number,
  selEnd: number,
  listToken: ListStyleToken,
): TextStyleSpanDto[] {
  const s = Math.max(0, Math.min(text.length, Math.min(selStart, selEnd)));
  const e = Math.max(s, Math.min(text.length, Math.max(selStart, selEnd)));
  const lines = getAllLineBounds(text).filter(
    (l) => (l.lineEnd >= s && l.lineStart <= e) || (s === e && s >= l.lineStart && s <= l.lineEnd),
  );
  if (lines.length === 0) return [...styles];

  const allHave = lines.every(
    (l) => getLineBlockState(text, styles, l.lineStart, l.lineEnd).listType === listToken,
  );
  const nextListType: ListStyleToken | null = allHave ? null : listToken;

  let next = toggleLineListStyle(text, styles, s, e, listToken);
  // Preserve markers on untouched empty lines + update empty lines inside selection.
  const untouchedEmpty = extractEmptyLineMarkers(text, styles).filter(
    (m) => !lines.some((l) => l.lineStart === l.lineEnd && l.lineStart === m.start),
  );
  next = [...next, ...untouchedEmpty];
  for (const l of lines) {
    if (l.lineStart === l.lineEnd) {
      const cur = getLineBlockState(text, styles, l.lineStart, l.lineEnd);
      next = setEmptyLineBlockState(text, next, l.lineStart, nextListType, cur.indentLevel);
    }
  }
  return next;
}

export function adjustIndentForEditor(
  text: string,
  styles: readonly TextStyleSpanDto[],
  selStart: number,
  selEnd: number,
  delta: 1 | -1,
): TextStyleSpanDto[] {
  const s = Math.max(0, Math.min(text.length, Math.min(selStart, selEnd)));
  const e = Math.max(s, Math.min(text.length, Math.max(selStart, selEnd)));
  const lines = getAllLineBounds(text).filter(
    (l) => (l.lineEnd >= s && l.lineStart <= e) || (s === e && s >= l.lineStart && s <= l.lineEnd),
  );
  if (lines.length === 0) return [...styles];

  let next = adjustLineIndent(text, styles, s, e, delta);
  const untouchedEmpty = extractEmptyLineMarkers(text, styles).filter(
    (m) => !lines.some((l) => l.lineStart === l.lineEnd && l.lineStart === m.start),
  );
  next = [...next, ...untouchedEmpty];
  for (const l of lines) {
    if (l.lineStart === l.lineEnd) {
      const cur = getLineBlockState(text, styles, l.lineStart, l.lineEnd);
      const nextIndent = Math.max(0, Math.min(5, cur.indentLevel + delta));
      next = setEmptyLineBlockState(text, next, l.lineStart, cur.listType, nextIndent);
    }
  }
  return next;
}

export function tryAutoConvertListPrefix(
  text: string,
  styles: readonly TextStyleSpanDto[],
  cursorOffset: number,
): RichTextEditOutcome | null {
  const { lineStart } = getLineBoundsAt(text, cursorOffset);
  const beforeCursor = text.slice(lineStart, cursorOffset);
  let listToken: ListStyleToken | null = null;
  let prefixLen = 0;

  if (beforeCursor === "- " || beforeCursor === "* ") {
    listToken = "lst_1";
    prefixLen = 2;
  } else if (beforeCursor === "1. ") {
    listToken = "lst_2";
    prefixLen = 3;
  }

  if (!listToken || prefixLen <= 0) return null;
  const active = getEditorActiveFormatState(text, styles, lineStart, lineStart);
  if (active.listType === listToken) return null;

  const nextText = text.slice(0, lineStart) + text.slice(lineStart + prefixLen);
  const shifted = adjustStyleSpansForEdit(text, nextText, styles);
  const withList = toggleListStyleForEditor(nextText, shifted, lineStart, lineStart, listToken);
  return {
    text: nextText,
    styles: withList,
    cursorOffset: lineStart,
    convertedSyntax: true,
  };
}

interface LiveMdRule {
  delimiter: string;
  token: InlineStyleToken;
  requireBoundaryBefore?: boolean;
}

const LIVE_MD_RULES: readonly LiveMdRule[] = [
  { delimiter: "**", token: "b" },
  { delimiter: "~~", token: "s" },
  { delimiter: "__", token: "u" },
  { delimiter: "*", token: "i", requireBoundaryBefore: true },
];

export function tryAutoConvertInlineMarkdown(
  text: string,
  styles: readonly TextStyleSpanDto[],
  cursorOffset: number,
): RichTextEditOutcome | null {
  if (cursorOffset <= 2 || cursorOffset > text.length) return null;
  const { lineStart } = getLineBoundsAt(text, cursorOffset);
  const linePrefix = text.slice(lineStart, cursorOffset);

  for (const rule of LIVE_MD_RULES) {
    const d = rule.delimiter;
    const dLen = d.length;
    if (!linePrefix.endsWith(d)) continue;
    // Avoid triggering single-* when user is halfway through typing `**`.
    if (d === "*" && linePrefix.endsWith("**")) continue;

    const closeIdx = cursorOffset - dLen;
    // Search backward on the same line for the matching opening delimiter.
    let searchFrom = closeIdx - 1;
    while (searchFrom >= lineStart) {
      const openIdx = text.lastIndexOf(d, searchFrom);
      if (openIdx < lineStart) break;
      if (d === "*") {
        const beforeOpen = openIdx > 0 ? text[openIdx - 1] : "";
        const afterOpen = text[openIdx + 1] ?? "";
        if (beforeOpen === "*" || afterOpen === "*") {
          searchFrom = openIdx - 1;
          continue;
        }
        if (rule.requireBoundaryBefore && beforeOpen && /[\p{L}\p{N}]/u.test(beforeOpen)) {
          searchFrom = openIdx - 1;
          continue;
        }
      }
      const innerStart = openIdx + dLen;
      const inner = text.slice(innerStart, closeIdx);
      if (
        inner.length === 0 ||
        inner.startsWith(" ") ||
        inner.endsWith(" ") ||
        inner.includes("\n") ||
        (dLen === 2 && inner.includes(d))
      ) {
        searchFrom = openIdx - 1;
        continue;
      }

      const nextText =
        text.slice(0, openIdx) + inner + text.slice(cursorOffset);
      // Adjust existing spans by removing close delimiter first, then open delimiter.
      const step1Text = text.slice(0, closeIdx) + text.slice(cursorOffset);
      const step1Styles = adjustStyleSpansForEdit(text, step1Text, styles);
      const step2Styles = adjustStyleSpansForEdit(step1Text, nextText, step1Styles);
      const styledStart = openIdx;
      const styledEnd = openIdx + inner.length;
      const current = getActiveFormatState(nextText, step2Styles, styledStart, styledEnd);
      const alreadyHas =
        (rule.token === "b" && current.bold) ||
        (rule.token === "i" && current.italic) ||
        (rule.token === "u" && current.underline) ||
        (rule.token === "s" && current.strike);
      const nextStyles = alreadyHas
        ? step2Styles
        : toggleInlineStyleOnRange(nextText, step2Styles, styledStart, styledEnd, rule.token);

      return {
        text: nextText,
        styles: nextStyles,
        cursorOffset: styledEnd,
        convertedSyntax: true,
      };
    }
  }
  return null;
}

export function applyTextEditWithTypingFormat(
  prevText: string,
  prevStyles: readonly TextStyleSpanDto[],
  nextText: string,
  typingFormat: TypingFormat | null,
  options?: {
    cursorOffset?: number;
    autoList?: boolean;
    liveMarkdown?: boolean;
  },
): RichTextEditOutcome {
  const diff = computeMinimalTextDiff(prevText, nextText);
  const prevEmptyMarkers = extractEmptyLineMarkers(prevText, prevStyles);
  let styles = adjustStyleSpansForEdit(prevText, nextText, prevStyles);

  // Preserve or promote empty-line list/indent markers across text edits.
  const deltaLen = diff.insertedText.length - diff.removedLen;
  for (const marker of prevEmptyMarkers) {
    const parsed = parseStyleTokens(marker.st);
    const shiftedStart =
      marker.start < diff.editStart
        ? marker.start
        : marker.start >= diff.editStart + diff.removedLen
          ? marker.start + deltaLen
          : diff.editStart;
    if (shiftedStart < 0 || shiftedStart > nextText.length) continue;
    const { lineStart, lineEnd } = getLineBoundsAt(nextText, shiftedStart);
    if (lineEnd > lineStart) {
      // User typed into the previously empty list line -> promote marker into a real wire span!
      if (parsed.listType) {
        const cur = getActiveFormatState(nextText, styles, lineStart, lineStart);
        if (cur.listType !== parsed.listType) {
          styles = toggleLineListStyle(nextText, styles, lineStart, lineStart, parsed.listType);
        }
      }
      if (parsed.indentLevel > 0) {
        const cur = getActiveFormatState(nextText, styles, lineStart, lineStart);
        for (let step = cur.indentLevel; step < parsed.indentLevel; step += 1) {
          styles = adjustLineIndent(nextText, styles, lineStart, lineStart, 1);
        }
      }
    } else if (lineStart === shiftedStart) {
      styles = setEmptyLineBlockState(nextText, styles, lineStart, parsed.listType, parsed.indentLevel);
    }
  }

  if (diff.insertedText.length > 0 && typingFormat) {
    const emptyAfter = extractEmptyLineMarkers(nextText, styles);
    styles = [
      ...stampTypingFormatOnRange(
        nextText,
        styles,
        diff.editStart,
        diff.editStart + diff.insertedText.length,
        typingFormat,
      ),
      ...emptyAfter,
    ];
  }

  const cursorOffset =
    typeof options?.cursorOffset === "number"
      ? Math.max(0, Math.min(nextText.length, options.cursorOffset))
      : diff.editStart + diff.insertedText.length;

  // Smart auto-list when user types a single space right after `- `, `* `, or `1. `.
  if (
    options?.autoList &&
    diff.removedLen === 0 &&
    diff.insertedText === " "
  ) {
    const converted = tryAutoConvertListPrefix(nextText, styles, cursorOffset);
    if (converted) return converted;
  }

  // Live markdown conversion when user finishes a closing `*`, `~`, or `_` delimiter.
  if (
    options?.liveMarkdown &&
    diff.removedLen === 0 &&
    diff.insertedText.length === 1 &&
    (diff.insertedText === "*" || diff.insertedText === "~" || diff.insertedText === "_")
  ) {
    const converted = tryAutoConvertInlineMarkdown(nextText, styles, cursorOffset);
    if (converted) return converted;
  }

  return {
    text: nextText,
    styles,
    cursorOffset,
    convertedSyntax: false,
  };
}

export function handleSmartListEnter(
  text: string,
  styles: readonly TextStyleSpanDto[],
  selStart: number,
  selEnd: number,
): { handled: false } | { handled: true; text: string; styles: TextStyleSpanDto[]; cursor: number } {
  const s = Math.max(0, Math.min(text.length, Math.min(selStart, selEnd)));
  const e = Math.max(s, Math.min(text.length, Math.max(selStart, selEnd)));
  const { lineStart, lineEnd } = getLineBoundsAt(text, s);
  const block = getLineBlockState(text, styles, lineStart, lineEnd);
  if (!block.listType) {
    return { handled: false };
  }

  // Pressing Enter on an empty list item exits the list cleanly (like Telegram / Zalo / Word).
  if (s === e && text.slice(lineStart, lineEnd).trim().length === 0) {
    let nextStyles = toggleListStyleForEditor(text, styles, lineStart, lineStart, block.listType);
    if (block.indentLevel > 0) {
      nextStyles = adjustIndentForEditor(text, nextStyles, lineStart, lineStart, -1);
    }
    return {
      handled: true,
      text,
      styles: nextStyles,
      cursor: lineStart,
    };
  }

  // Insert newline and continue the same list type (+ indent) on the new line.
  const nextText = `${text.slice(0, s)}\n${text.slice(e)}`;
  let nextStyles = adjustStyleSpansForEdit(text, nextText, styles);
  const newLineStart = s + 1;
  const newLineBounds = getLineBoundsAt(nextText, newLineStart);
  const newBlock = getLineBlockState(nextText, nextStyles, newLineBounds.lineStart, newLineBounds.lineEnd);
  if (newBlock.listType !== block.listType) {
    nextStyles = toggleListStyleForEditor(
      nextText,
      nextStyles,
      newLineStart,
      newLineStart,
      block.listType,
    );
  }
  const indentDiff = block.indentLevel - newBlock.indentLevel;
  for (let step = 0; step < Math.abs(indentDiff); step += 1) {
    nextStyles = adjustIndentForEditor(
      nextText,
      nextStyles,
      newLineStart,
      newLineStart,
      indentDiff > 0 ? 1 : -1,
    );
  }

  return {
    handled: true,
    text: nextText,
    styles: nextStyles,
    cursor: newLineStart,
  };
}

export function handleSmartListBackspace(
  text: string,
  styles: readonly TextStyleSpanDto[],
  selStart: number,
  selEnd: number,
): { handled: false } | { handled: true; text: string; styles: TextStyleSpanDto[]; cursor: number } {
  if (selStart !== selEnd) return { handled: false };
  const pos = Math.max(0, Math.min(text.length, selStart));
  const { lineStart, lineEnd } = getLineBoundsAt(text, pos);
  if (pos !== lineStart) return { handled: false };

  const block = getLineBlockState(text, styles, lineStart, lineEnd);
  if (block.listType) {
    const nextStyles = toggleListStyleForEditor(text, styles, lineStart, lineStart, block.listType);
    return {
      handled: true,
      text,
      styles: nextStyles,
      cursor: pos,
    };
  }
  if (block.indentLevel > 0) {
    const nextStyles = adjustIndentForEditor(text, styles, lineStart, lineStart, -1);
    return {
      handled: true,
      text,
      styles: nextStyles,
      cursor: pos,
    };
  }
  return { handled: false };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Renders `(text, styles)` into deterministic line-per-`<div>` HTML where every text node
 * maps 1:1 (UTF-16 code unit for UTF-16 code unit) to `text`, and bullets/numbers are
 * rendered purely via CSS `::before` pseudo-elements so they never pollute text offsets.
 */
export function renderRichTextToHtml(
  text: string,
  styles: readonly TextStyleSpanDto[],
): string {
  const sanitized = sanitizeTextStyleSpans(text, styles);
  const blocks = buildRichTextBlocks(text, sanitized);
  const allRuns: RichTextInlineRun[] = [];
  for (const b of blocks) {
    if (b.kind === "paragraph") {
      allRuns.push(...b.runs);
    } else {
      for (const item of b.items) {
        allRuns.push(...item.runs);
        if (item.continuationLines) {
          for (const cl of item.continuationLines) {
            allRuns.push(...cl.runs);
          }
        }
      }
    }
  }
  const lines = text.split("\n");
  const out: string[] = [];

  let offset = 0;
  let orderedCounter = 0;
  let prevOrderedIndent = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i];
    const lineStart = offset;
    const lineEnd = offset + lineText.length;
    offset = lineEnd + 1;

    const lineFmt = getLineBlockState(text, styles, lineStart, lineEnd);
    const listType = lineFmt.listType;
    const indentLevel = lineFmt.indentLevel;

    const classes = ["teza-rt-line"];
    let listNumAttr = "";
    if (listType === "lst_1") {
      classes.push("teza-rt-bullet");
      orderedCounter = 0;
      prevOrderedIndent = -1;
    } else if (listType === "lst_2") {
      classes.push("teza-rt-ordered");
      if (prevOrderedIndent === indentLevel) {
        orderedCounter += 1;
      } else {
        orderedCounter = 1;
        prevOrderedIndent = indentLevel;
      }
      listNumAttr = ` data-list-num="${orderedCounter}."`;
    } else {
      orderedCounter = 0;
      prevOrderedIndent = -1;
    }

    const baseIndentPx = indentLevel > 0 ? indentLevel * 16 : 0;
    const listPadPx = listType === "lst_1" ? 18 : listType === "lst_2" ? 24 : 0;
    const totalPadLeft = baseIndentPx + listPadPx;
    const divStyleAttr =
      totalPadLeft > 0
        ? listType
          ? ` style="padding-left:${totalPadLeft}px;--teza-bullet-left:${baseIndentPx + (listType === "lst_1" ? 4 : 2)}px"`
          : ` style="padding-left:${totalPadLeft}px"`
        : "";

    if (lineText.length === 0) {
      out.push(
        `<div class="${classes.join(" ")}" data-line="${i}"${listNumAttr}${divStyleAttr}><br data-teza-empty-br="1" /></div>`,
      );
      continue;
    }

    const runs = sliceInlineRunsForSubrange(allRuns, lineStart, lineEnd);
    const runHtml: string[] = [];
    for (const run of runs) {
      const escaped = escapeHtml(run.text);
      const cssParts: string[] = [];
      if (run.bold) cssParts.push("font-weight:700");
      if (run.italic) cssParts.push("font-style:italic");
      const decs: string[] = [];
      if (run.underline) decs.push("underline");
      if (run.strike) decs.push("line-through");
      if (decs.length > 0) cssParts.push(`text-decoration:${decs.join(" ")}`);
      if (run.color) cssParts.push(`color:${resolveRichTextColorCss(run.color, false)}`);
      if (run.fontSizePx !== null) {
        cssParts.push(`font-size:${clampRenderFontSizePx(run.fontSizePx)}px`);
      }
      if (cssParts.length > 0) {
        runHtml.push(`<span style="${cssParts.join(";")}">${escaped}</span>`);
      } else {
        runHtml.push(escaped);
      }
    }
    out.push(
      `<div class="${classes.join(" ")}" data-line="${i}"${listNumAttr}${divStyleAttr}>${runHtml.join("")}</div>`,
    );
  }

  return out.join("");
}

const BLOCK_TAG_NAMES = new Set(["DIV", "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE"]);

function normalizeEditableTextChunk(s: string): string {
  // Chromium contentEditable inserts `\u00A0` (NBSP) for consecutive spaces; normalize to
  // standard space (exact same UTF-16 length = 1) and strip stray CR characters.
  return s.replace(/\u00A0/g, " ").replace(/\r/g, "");
}

function isEmptyPlaceholderBr(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  if (el.tagName !== "BR") return false;
  if (el.getAttribute("data-teza-empty-br") === "1") return true;
  // Trailing sentinel <br> inside a block element that is the last child
  const parent = el.parentElement;
  if (!parent || !BLOCK_TAG_NAMES.has(parent.tagName)) return false;
  // If this <br> is the ONLY child or sits at the very end of a block line, Chromium uses it
  // purely as a line-height caret holder, not an extra newline.
  return el.nextSibling === null;
}

/**
 * Extracts clean `\n`-delimited plain text from a `contentEditable` root, matching the exact
 * offset semantics used by `getDomSelectionOffsets` and `setDomSelectionOffsets`.
 */
export function extractPlainTextFromEditableDom(root: HTMLElement): string {
  const parts: string[] = [];
  let hasOutput = false;

  const walk = (node: Node, isRoot: boolean) => {
    const children = Array.from(node.childNodes);
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child.nodeType === Node.TEXT_NODE) {
        const chunk = normalizeEditableTextChunk(child.nodeValue ?? "");
        if (chunk.length > 0) {
          parts.push(chunk);
          hasOutput = true;
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element;
        if (el.tagName === "BR") {
          if (!isEmptyPlaceholderBr(el)) {
            parts.push("\n");
            hasOutput = true;
          } else if (isRoot && children.length === 1) {
            // Single empty <br> directly in root represents empty string ""
          }
        } else if (BLOCK_TAG_NAMES.has(el.tagName)) {
          if (hasOutput || (isRoot && i > 0)) {
            parts.push("\n");
          }
          hasOutput = true;
          walk(el, false);
        } else {
          walk(el, false);
        }
      }
    }
  };

  walk(root, true);
  return parts.join("");
}

function domPositionToUtf16Offset(root: HTMLElement, targetNode: Node, targetOffset: number): number {
  let offset = 0;
  let found = false;
  let hasOutput = false;

  const walk = (node: Node, isRoot: boolean) => {
    if (found) return;
    if (node === targetNode && node.nodeType === Node.TEXT_NODE) {
      const val = normalizeEditableTextChunk(node.nodeValue ?? "");
      offset += Math.max(0, Math.min(val.length, targetOffset));
      found = true;
      return;
    }

    const children = Array.from(node.childNodes);
    for (let i = 0; i < children.length; i += 1) {
      if (node === targetNode && i === targetOffset) {
        found = true;
        return;
      }
      const child = children[i];
      if (child.nodeType === Node.TEXT_NODE) {
        const val = normalizeEditableTextChunk(child.nodeValue ?? "");
        if (child === targetNode) {
          offset += Math.max(0, Math.min(val.length, targetOffset));
          found = true;
          return;
        }
        if (val.length > 0) {
          offset += val.length;
          hasOutput = true;
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element;
        if (el.tagName === "BR") {
          if (el === targetNode) {
            found = true;
            return;
          }
          if (!isEmptyPlaceholderBr(el)) {
            offset += 1;
            hasOutput = true;
          }
        } else if (BLOCK_TAG_NAMES.has(el.tagName)) {
          if (hasOutput || (isRoot && i > 0)) {
            offset += 1;
          }
          hasOutput = true;
          if (el === targetNode && targetOffset === 0) {
            found = true;
            return;
          }
          walk(el, false);
          if (found) return;
        } else {
          if (el === targetNode && targetOffset === 0) {
            found = true;
            return;
          }
          walk(el, false);
          if (found) return;
        }
      }
    }

    if (node === targetNode && targetOffset >= children.length) {
      found = true;
    }
  };

  walk(root, true);
  return offset;
}

export function getDomSelectionOffsets(
  root: HTMLElement,
): { start: number; end: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }
  const a = domPositionToUtf16Offset(root, range.startContainer, range.startOffset);
  const b = domPositionToUtf16Offset(root, range.endContainer, range.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

function resolveUtf16OffsetToDomPoint(
  root: HTMLElement,
  targetOffset: number,
): { node: Node; offset: number } {
  let remaining = Math.max(0, targetOffset);
  const lineEls = Array.from(root.children);

  if (lineEls.length === 0) {
    return { node: root, offset: 0 };
  }

  for (let i = 0; i < lineEls.length; i += 1) {
    const lineEl = lineEls[i];
    if (i > 0) {
      if (remaining === 0) {
        return { node: lineEl, offset: 0 };
      }
      remaining -= 1; // newline between lines
    }

    // Walk text nodes inside this line element
    const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
    let lastText: Text | null = null;
    let current = walker.nextNode() as Text | null;
    while (current) {
      const len = (current.nodeValue ?? "").length;
      if (remaining <= len) {
        return { node: current, offset: remaining };
      }
      remaining -= len;
      lastText = current;
      current = walker.nextNode() as Text | null;
    }

    if (remaining === 0) {
      if (lastText) {
        return { node: lastText, offset: (lastText.nodeValue ?? "").length };
      }
      return { node: lineEl, offset: 0 };
    }
  }

  // Fallback: end of last line
  const lastLine = lineEls[lineEls.length - 1];
  const walker = document.createTreeWalker(lastLine, NodeFilter.SHOW_TEXT);
  let lastText: Text | null = null;
  let current = walker.nextNode() as Text | null;
  while (current) {
    lastText = current;
    current = walker.nextNode() as Text | null;
  }
  if (lastText) {
    return { node: lastText, offset: (lastText.nodeValue ?? "").length };
  }
  return { node: lastLine, offset: 0 };
}

export function setDomSelectionOffsets(
  root: HTMLElement,
  start: number,
  end: number,
): void {
  const sel = window.getSelection();
  if (!sel) return;
  const s = Math.min(start, end);
  const e = Math.max(start, end);
  const startPt = resolveUtf16OffsetToDomPoint(root, s);
  const endPt = s === e ? startPt : resolveUtf16OffsetToDomPoint(root, e);
  const range = document.createRange();
  range.setStart(startPt.node, startPt.offset);
  range.setEnd(endPt.node, endPt.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}

function parseCssColorToHex6(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  const hexMatch = /^#([0-9a-f]{6})$/i.exec(trimmed);
  if (hexMatch) return hexMatch[1].toLowerCase();
  const shortHex = /^#([0-9a-f]{3})$/i.exec(trimmed);
  if (shortHex) {
    const [r, g, b] = shortHex[1].split("");
    return `${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(trimmed);
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Number.parseInt(rgbMatch[1], 10)));
    const g = Math.max(0, Math.min(255, Number.parseInt(rgbMatch[2], 10)));
    const b = Math.max(0, Math.min(255, Number.parseInt(rgbMatch[3], 10)));
    // Skip near-black / near-white default theme text colors so pasted docs stay legible in Dark & Light themes.
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    if (maxC - minC < 24 && (maxC < 65 || minC > 205)) {
      return null;
    }
    return [r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("");
  }
  return null;
}

/**
 * Extracts sanitized plain text and Zalo-compatible inline/list styles from pasted HTML
 * (e.g. copied from Telegram, Zalo, Word, Google Docs, or Notion).
 */
export function parsePastedHtmlToRichText(
  html: string,
): { text: string; styles: TextStyleSpanDto[] } | null {
  if (!html.trim() || typeof DOMParser === "undefined") return null;
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(html, "text/html");
  } catch {
    return null;
  }
  const body = doc.body;
  if (!body) return null;

  interface InheritedFmt {
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    color: string | null;
    listType: ListStyleToken | null;
  }

  let outText = "";
  let outStyles: TextStyleSpanDto[] = [];
  let hasContent = false;

  const appendStyled = (raw: string, fmt: InheritedFmt) => {
    const clean = raw.replace(/\r/g, "").replace(/\u00A0/g, " ");
    if (!clean) return;
    const start = outText.length;
    outText += clean;
    const end = outText.length;
    hasContent = true;
    const tf: TypingFormat = {
      bold: fmt.bold,
      italic: fmt.italic,
      underline: fmt.underline,
      strike: fmt.strike,
      color: fmt.color,
      fontSize: null,
    };
    if (tf.bold || tf.italic || tf.underline || tf.strike || tf.color) {
      outStyles = stampTypingFormatOnRange(outText, outStyles, start, end, tf);
    }
    if (fmt.listType) {
      const cur = getActiveFormatState(outText, outStyles, start, start);
      if (cur.listType !== fmt.listType) {
        outStyles = toggleLineListStyle(outText, outStyles, start, start, fmt.listType);
      }
    }
  };

  const walk = (node: Node, fmt: InheritedFmt) => {
    if (node.nodeType === Node.TEXT_NODE) {
      appendStyled(node.nodeValue ?? "", fmt);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toUpperCase();
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "META" || tag === "HEAD") {
      return;
    }
    if (tag === "BR") {
      outText += "\n";
      hasContent = true;
      return;
    }

    const nextFmt: InheritedFmt = { ...fmt };
    if (tag === "B" || tag === "STRONG") nextFmt.bold = true;
    if (tag === "I" || tag === "EM") nextFmt.italic = true;
    if (tag === "U" || tag === "INS") nextFmt.underline = true;
    if (tag === "S" || tag === "STRIKE" || tag === "DEL") nextFmt.strike = true;
    if (tag === "UL") nextFmt.listType = "lst_1";
    if (tag === "OL") nextFmt.listType = "lst_2";

    const styleAttr = el.getAttribute("style") ?? "";
    if (styleAttr) {
      if (/font-weight\s*:\s*(?:bold|[6-9]00)/i.test(styleAttr)) nextFmt.bold = true;
      if (/font-style\s*:\s*italic/i.test(styleAttr)) nextFmt.italic = true;
      if (/text-decoration[^;]*underline/i.test(styleAttr)) nextFmt.underline = true;
      if (/text-decoration[^;]*line-through/i.test(styleAttr)) nextFmt.strike = true;
      const colorMatch = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(styleAttr);
      if (colorMatch) {
        const parsedHex = parseCssColorToHex6(colorMatch[1]);
        if (parsedHex) nextFmt.color = parsedHex;
      }
    }

    const isBlock = BLOCK_TAG_NAMES.has(tag) || tag === "TR";
    if (isBlock && hasContent && !outText.endsWith("\n")) {
      outText += "\n";
    }
    for (const child of Array.from(el.childNodes)) {
      walk(child, nextFmt);
    }
    if (isBlock && hasContent && !outText.endsWith("\n")) {
      outText += "\n";
    }
  };

  walk(body, {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: null,
    listType: null,
  });

  // Trim trailing synthetic newline produced by wrapping block tags.
  let finalText = outText;
  while (finalText.endsWith("\n") && !html.trimEnd().endsWith("<br>") && !html.trimEnd().endsWith("<br/>")) {
    finalText = finalText.slice(0, -1);
  }
  if (!finalText) return null;
  const finalStyles = sanitizeTextStyleSpans(finalText, outStyles);
  return { text: finalText, styles: finalStyles };
}

export function clearSelectionOrAllFormatting(
  text: string,
  styles: readonly TextStyleSpanDto[],
  selStart: number,
  selEnd: number,
): TextStyleSpanDto[] {
  if (!text || selEnd <= selStart) {
    return [];
  }
  return clearStylesInRange(text, styles, selStart, selEnd);
}

export class RichTextUndoStack {
  private past: RichTextSnapshot[] = [];
  private future: RichTextSnapshot[] = [];
  private lastPushAt = 0;
  private readonly maxDepth: number;

  constructor(maxDepth = 80) {
    this.maxDepth = maxDepth;
  }

  reset() {
    this.past = [];
    this.future = [];
    this.lastPushAt = 0;
  }

  record(snapshot: RichTextSnapshot, forceBarrier = false, nowMs = Date.now()) {
    const top = this.past[this.past.length - 1];
    if (
      top &&
      top.text === snapshot.text &&
      JSON.stringify(top.styles) === JSON.stringify(snapshot.styles)
    ) {
      return;
    }
    if (!forceBarrier && top && nowMs - this.lastPushAt < 450) {
      // Coalesce rapid consecutive keystrokes into one undo step while keeping the earliest anchor.
      this.future = [];
      this.lastPushAt = nowMs;
      return;
    }
    this.past.push({
      text: snapshot.text,
      styles: snapshot.styles.map((s) => ({ ...s })),
      selStart: snapshot.selStart,
      selEnd: snapshot.selEnd,
    });
    if (this.past.length > this.maxDepth) {
      this.past.shift();
    }
    this.future = [];
    this.lastPushAt = nowMs;
  }

  canUndo(): boolean {
    return this.past.length > 0;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  undo(current: RichTextSnapshot): RichTextSnapshot | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push({
      text: current.text,
      styles: current.styles.map((s) => ({ ...s })),
      selStart: current.selStart,
      selEnd: current.selEnd,
    });
    this.lastPushAt = 0;
    return prev;
  }

  redo(current: RichTextSnapshot): RichTextSnapshot | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push({
      text: current.text,
      styles: current.styles.map((s) => ({ ...s })),
      selStart: current.selStart,
      selEnd: current.selEnd,
    });
    this.lastPushAt = 0;
    return next;
  }
}
