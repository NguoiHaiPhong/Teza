import type { OutgoingMention, TextStyleSpanDto } from "../types.ts";
import {
  buildOutgoingMentions,
  type CompletedMentionSpan,
  type MentionCandidate,
  type TokenizeMentionsOptions,
} from "./mentions.ts";
import {
  convertRetroShortcutsToEmoji,
  tokenizeRetroEmoticons,
} from "./retroEmoticons.ts";

export const MAX_TEXT_STYLE_SPANS = 512;
export const MIN_WIRE_FONT_SIZE_PX = 10;
export const MAX_WIRE_FONT_SIZE_PX = 48;
export const MIN_RENDER_FONT_SIZE_PX = 12;
export const MAX_RENDER_FONT_SIZE_PX = 24;
export const MIN_INDENT_VALUE = 10;
export const MAX_INDENT_VALUE = 50;
export const MAX_INDENT_LEVEL = 5;

export type InlineStyleToken = "b" | "i" | "u" | "s";
export type ListStyleToken = "lst_1" | "lst_2";

export interface RichTextColorSwatch {
  id: string;
  hex: string;
  css: string;
  labelKey:
    | "rtfColorRed"
    | "rtfColorOrange"
    | "rtfColorGreen"
    | "rtfColorBlue"
    | "rtfColorPurple"
    | "rtfColorSlate";
}

export const RICH_TEXT_COLORS: readonly RichTextColorSwatch[] = [
  { id: "red", hex: "db342e", css: "#db342e", labelKey: "rtfColorRed" },
  { id: "orange", hex: "f27806", css: "#f27806", labelKey: "rtfColorOrange" },
  { id: "green", hex: "15a85f", css: "#15a85f", labelKey: "rtfColorGreen" },
  { id: "blue", hex: "0068ff", css: "#0068ff", labelKey: "rtfColorBlue" },
  { id: "purple", hex: "8b5cf6", css: "#8b5cf6", labelKey: "rtfColorPurple" },
  { id: "slate", hex: "64748b", css: "#64748b", labelKey: "rtfColorSlate" },
] as const;

export interface RichTextFontSizeOption {
  px: number | null;
  wirePx: number;
  labelKey: "rtfSizeSmall" | "rtfSizeNormal" | "rtfSizeLarge" | "rtfSizeHeading";
}

export const RICH_TEXT_FONT_SIZES: readonly RichTextFontSizeOption[] = [
  { px: 13, wirePx: 13, labelKey: "rtfSizeSmall" },
  { px: null, wirePx: 15, labelKey: "rtfSizeNormal" },
  { px: 18, wirePx: 18, labelKey: "rtfSizeLarge" },
  { px: 22, wirePx: 22, labelKey: "rtfSizeHeading" },
] as const;

export interface ParsedStyleTokens {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  fontSizePx: number | null;
  colorHex: string | null;
  listType: ListStyleToken | null;
  indentValue: number | null;
  indentLevel: number;
  br: boolean;
  tokens: string[];
}

export interface ActiveFormatState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string | null;
  fontSize: number | null;
  listType: ListStyleToken | null;
  indentLevel: number;
}

export interface RichTextInlineRun {
  text: string;
  start: number;
  end: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string | null;
  fontSizePx: number | null;
}

export interface RichTextContinuationLine {
  lineStart: number;
  lineEnd: number;
  runs: RichTextInlineRun[];
}

export interface RichTextListItem {
  lineStart: number;
  lineEnd: number;
  indentLevel: number;
  runs: RichTextInlineRun[];
  continuationLines?: RichTextContinuationLine[];
}

export type RichTextBlock =
  | {
      kind: "paragraph";
      lineStart: number;
      lineEnd: number;
      indentLevel: number;
      runs: RichTextInlineRun[];
    }
  | {
      kind: "bullet_list";
      items: RichTextListItem[];
    }
  | {
      kind: "ordered_list";
      items: RichTextListItem[];
    };

export type MessageCodeSegment =
  | { kind: "text"; text: string; start: number; end: number }
  | { kind: "code_block"; code: string; language: string; start: number; end: number }
  | { kind: "inline_code"; code: string; start: number; end: number };

export interface MarkdownConvertResult {
  text: string;
  styles: TextStyleSpanDto[];
  mentions: OutgoingMention[];
  completedMentions?: CompletedMentionSpan[];
}

export interface PrepareRichTextSubmitInput {
  rawText: string;
  rawStyles?: readonly TextStyleSpanDto[] | null;
  completedMentions?: readonly CompletedMentionSpan[];
  mentionMembers?: readonly MentionCandidate[];
  mentionOptions?: TokenizeMentionsOptions;
  convertRetro?: boolean;
  convertMarkdown?: boolean;
}

export interface PrepareRichTextSubmitResult {
  text: string;
  styles: TextStyleSpanDto[];
  mentions: OutgoingMention[];
}

interface InlineState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  fontSizePx: number | null;
  colorHex: string | null;
}

interface BlockState {
  listType: ListStyleToken | null;
  indentValue: number | null;
  br: boolean;
}

interface RangeInterval<T> {
  start: number;
  end: number;
  state: T;
}

interface LineBounds {
  lineStart: number;
  lineEnd: number;
}

const FONT_TOKEN_RE = /^f_(\d{1,2})$/;
const COLOR_TOKEN_RE = /^c_([0-9a-f]{6})$/;
const INDENT_TOKEN_RE = /^ind_(\d{1,2})$/;
const RAW_HEX_RE = /^#?([0-9a-f]{6})$/i;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const URL_PROTECT_RE = /(?:https?:\/\/|www\.)[^\s<>()]+/gi;

function indentValueToLevel(val: number | null): number {
  if (val === null) return 0;
  return Math.max(1, Math.min(MAX_INDENT_LEVEL, Math.round(val / 10)));
}

export function clampRenderFontSizePx(px: number): number {
  return Math.max(MIN_RENDER_FONT_SIZE_PX, Math.min(MAX_RENDER_FONT_SIZE_PX, Math.round(px)));
}

function emptyInlineState(): InlineState {
  return {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    fontSizePx: null,
    colorHex: null,
  };
}

function emptyBlockState(): BlockState {
  return {
    listType: null,
    indentValue: null,
    br: false,
  };
}

function serializeInlineState(state: InlineState): string {
  const parts: string[] = [];
  if (state.bold) parts.push("b");
  if (state.italic) parts.push("i");
  if (state.underline) parts.push("u");
  if (state.strike) parts.push("s");
  if (state.fontSizePx !== null) parts.push(`f_${state.fontSizePx}`);
  if (state.colorHex !== null) parts.push(`c_${state.colorHex}`);
  return parts.join(",");
}

function serializeBlockState(state: BlockState): string {
  const parts: string[] = [];
  if (state.listType !== null) parts.push(state.listType);
  if (state.indentValue !== null) parts.push(`ind_${state.indentValue}`);
  if (state.br) parts.push("br");
  return parts.join(",");
}

function mergeInlineInto(target: InlineState, src: InlineState): void {
  if (src.bold) target.bold = true;
  if (src.italic) target.italic = true;
  if (src.underline) target.underline = true;
  if (src.strike) target.strike = true;
  if (src.fontSizePx !== null) target.fontSizePx = src.fontSizePx;
  if (src.colorHex !== null) target.colorHex = src.colorHex;
}

function mergeBlockInto(target: BlockState, src: BlockState): void {
  if (src.listType !== null) target.listType = src.listType;
  if (src.indentValue !== null) target.indentValue = src.indentValue;
  if (src.br) target.br = true;
}

export function parseStyleTokens(st: string): ParsedStyleTokens {
  let bold = false;
  let italic = false;
  let underline = false;
  let strike = false;
  let fontSizePx: number | null = null;
  let colorHex: string | null = null;
  let listType: ListStyleToken | null = null;
  let indentValue: number | null = null;
  let br = false;

  if (typeof st === "string" && st.length > 0) {
    const rawParts = st.split(",");
    for (let i = 0; i < rawParts.length; i++) {
      const tok = rawParts[i].trim().toLowerCase();
      if (!tok) continue;
      if (tok === "b") {
        bold = true;
        continue;
      }
      if (tok === "i") {
        italic = true;
        continue;
      }
      if (tok === "u") {
        underline = true;
        continue;
      }
      if (tok === "s") {
        strike = true;
        continue;
      }
      if (tok === "lst_1" || tok === "lst_2") {
        listType = tok;
        continue;
      }
      if (tok === "br") {
        br = true;
        continue;
      }
      const fMatch = FONT_TOKEN_RE.exec(tok);
      if (fMatch) {
        const px = Number.parseInt(fMatch[1], 10);
        if (px >= MIN_WIRE_FONT_SIZE_PX && px <= MAX_WIRE_FONT_SIZE_PX) {
          fontSizePx = px;
        }
        continue;
      }
      const cMatch = COLOR_TOKEN_RE.exec(tok);
      if (cMatch) {
        colorHex = cMatch[1];
        continue;
      }
      const indMatch = INDENT_TOKEN_RE.exec(tok);
      if (indMatch) {
        const val = Number.parseInt(indMatch[1], 10);
        if (val >= MIN_INDENT_VALUE && val <= MAX_INDENT_VALUE) {
          indentValue = val;
        }
      }
    }
  }

  const tokens: string[] = [];
  if (bold) tokens.push("b");
  if (italic) tokens.push("i");
  if (underline) tokens.push("u");
  if (strike) tokens.push("s");
  if (fontSizePx !== null) tokens.push(`f_${fontSizePx}`);
  if (colorHex !== null) tokens.push(`c_${colorHex}`);
  if (listType !== null) tokens.push(listType);
  if (indentValue !== null) tokens.push(`ind_${indentValue}`);
  if (br) tokens.push("br");

  return {
    bold,
    italic,
    underline,
    strike,
    fontSizePx,
    colorHex,
    listType,
    indentValue,
    indentLevel: indentValueToLevel(indentValue),
    br,
    tokens,
  };
}

function decomposePlane<T>(
  raw: readonly RangeInterval<T>[],
  createEmpty: () => T,
  mergeInto: (target: T, src: T) => void,
  serialize: (state: T) => string,
): Array<{ start: number; end: number; st: string; state: T }> {
  if (raw.length === 0) return [];
  const pointSet = new Set<number>();
  for (let i = 0; i < raw.length; i++) {
    pointSet.add(raw[i].start);
    pointSet.add(raw[i].end);
  }
  const points = Array.from(pointSet).sort((a, b) => a - b);
  const out: Array<{ start: number; end: number; st: string; state: T }> = [];

  for (let p = 0; p < points.length - 1; p++) {
    const segStart = points[p];
    const segEnd = points[p + 1];
    if (segEnd <= segStart) continue;
    const state = createEmpty();
    let touched = false;
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (item.start <= segStart && item.end >= segEnd) {
        mergeInto(state, item.state);
        touched = true;
      }
    }
    if (!touched) continue;
    const st = serialize(state);
    if (!st) continue;
    const prev = out[out.length - 1];
    if (prev && prev.end === segStart && prev.st === st) {
      prev.end = segEnd;
    } else {
      out.push({ start: segStart, end: segEnd, st, state });
    }
  }
  return out;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isMidSurrogate(text: string, idx: number): boolean {
  return (
    idx > 0 &&
    idx < text.length &&
    isHighSurrogate(text.charCodeAt(idx - 1)) &&
    isLowSurrogate(text.charCodeAt(idx))
  );
}

function snapRangeToUtf16Boundaries(
  text: string,
  rawStart: number,
  rawEnd: number,
): { start: number; end: number } {
  const len = text.length;
  let s = Math.max(0, Math.min(len, Math.floor(rawStart)));
  let e = Math.max(s, Math.min(len, Math.floor(rawEnd)));
  if (e <= s) return { start: s, end: e };
  if (isMidSurrogate(text, s)) {
    s -= 1;
  }
  if (isMidSurrogate(text, e)) {
    e += 1;
  }
  return { start: s, end: e };
}

function splitToPlanes(
  text: string,
  spans?: readonly TextStyleSpanDto[] | null,
): {
  inlineSpans: Array<{ start: number; end: number; st: string; state: InlineState }>;
  blockSpans: Array<{ start: number; end: number; st: string; state: BlockState }>;
} {
  const textLen = text.length;
  if (textLen <= 0 || !spans || spans.length === 0) {
    return { inlineSpans: [], blockSpans: [] };
  }
  const rawInline: RangeInterval<InlineState>[] = [];
  const rawBlock: RangeInterval<BlockState>[] = [];
  const maxInput = Math.min(spans.length, MAX_TEXT_STYLE_SPANS * 4);

  for (let i = 0; i < maxInput; i++) {
    const span = spans[i];
    if (!span || typeof span.st !== "string") continue;
    if (!Number.isFinite(span.start) || !Number.isFinite(span.len)) continue;
    const { start: s, end: e } = snapRangeToUtf16Boundaries(
      text,
      span.start,
      span.start + span.len,
    );
    if (e <= s) continue;
    const parsed = parseStyleTokens(span.st);
    if (parsed.tokens.length === 0) continue;

    if (
      parsed.bold ||
      parsed.italic ||
      parsed.underline ||
      parsed.strike ||
      parsed.fontSizePx !== null ||
      parsed.colorHex !== null
    ) {
      rawInline.push({
        start: s,
        end: e,
        state: {
          bold: parsed.bold,
          italic: parsed.italic,
          underline: parsed.underline,
          strike: parsed.strike,
          fontSizePx: parsed.fontSizePx,
          colorHex: parsed.colorHex,
        },
      });
    }

    if (parsed.listType !== null || parsed.indentValue !== null || parsed.br) {
      rawBlock.push({
        start: s,
        end: e,
        state: {
          listType: parsed.listType,
          indentValue: parsed.indentValue,
          br: parsed.br,
        },
      });
    }
  }

  return {
    inlineSpans: decomposePlane(rawInline, emptyInlineState, mergeInlineInto, serializeInlineState),
    blockSpans: decomposePlane(rawBlock, emptyBlockState, mergeBlockInto, serializeBlockState),
  };
}

function combinePlanes(
  inlineSpans: ReadonlyArray<{ start: number; end: number; st: string }>,
  blockSpans: ReadonlyArray<{ start: number; end: number; st: string }>,
): TextStyleSpanDto[] {
  const byExactRange = new Map<string, { start: number; len: number; inlineSt: string; blockSt: string }>();

  for (const s of inlineSpans) {
    if (!s.st || s.end <= s.start) continue;
    const key = `${s.start}:${s.end}`;
    const existing = byExactRange.get(key);
    if (existing) {
      existing.inlineSt = s.st;
    } else {
      byExactRange.set(key, {
        start: s.start,
        len: s.end - s.start,
        inlineSt: s.st,
        blockSt: "",
      });
    }
  }

  for (const s of blockSpans) {
    if (!s.st || s.end <= s.start) continue;
    const key = `${s.start}:${s.end}`;
    const existing = byExactRange.get(key);
    if (existing) {
      existing.blockSt = s.st;
    } else {
      byExactRange.set(key, {
        start: s.start,
        len: s.end - s.start,
        inlineSt: "",
        blockSt: s.st,
      });
    }
  }

  const combined: TextStyleSpanDto[] = [];
  for (const entry of byExactRange.values()) {
    const st =
      entry.inlineSt && entry.blockSt
        ? `${entry.inlineSt},${entry.blockSt}`
        : entry.inlineSt || entry.blockSt;
    if (st) {
      combined.push({ start: entry.start, len: entry.len, st });
    }
  }

  combined.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.len !== b.len) return b.len - a.len;
    return a.st < b.st ? -1 : a.st > b.st ? 1 : 0;
  });

  return combined.length > MAX_TEXT_STYLE_SPANS
    ? combined.slice(0, MAX_TEXT_STYLE_SPANS)
    : combined;
}

export function sanitizeTextStyleSpans(
  text: string,
  spans?: readonly TextStyleSpanDto[] | null,
): TextStyleSpanDto[] {
  if (!text || !spans || spans.length === 0) return [];
  const { inlineSpans, blockSpans } = splitToPlanes(text, spans);
  return combinePlanes(inlineSpans, blockSpans);
}

export function shiftStyleSpansForTrim(
  rawText: string,
  spans?: readonly TextStyleSpanDto[] | null,
): { text: string; styles: TextStyleSpanDto[] } {
  const trimmed = rawText.trim();
  if (!trimmed || !spans || spans.length === 0) {
    return { text: trimmed, styles: [] };
  }
  const leadTrim = rawText.length - rawText.trimStart().length;
  const shifted: TextStyleSpanDto[] = [];
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    if (!Number.isFinite(s.start) || !Number.isFinite(s.len)) continue;
    const rawStart = s.start - leadTrim;
    const rawEnd = rawStart + s.len;
    const clampedStart = Math.max(0, Math.min(trimmed.length, rawStart));
    const clampedEnd = Math.max(clampedStart, Math.min(trimmed.length, rawEnd));
    if (clampedEnd > clampedStart) {
      shifted.push({
        start: clampedStart,
        len: clampedEnd - clampedStart,
        st: s.st,
      });
    }
  }
  return {
    text: trimmed,
    styles: sanitizeTextStyleSpans(trimmed, shifted),
  };
}

function remapTextAndOffsetsForNfc(
  rawText: string,
  spans?: readonly TextStyleSpanDto[] | null,
  completedMentions?: readonly CompletedMentionSpan[],
): {
  text: string;
  styles: TextStyleSpanDto[];
  completedMentions: CompletedMentionSpan[];
} {
  if (!rawText) {
    return { text: "", styles: [], completedMentions: [] };
  }
  const nfcText = rawText.normalize("NFC");
  if (nfcText === rawText) {
    return {
      text: rawText,
      styles: sanitizeTextStyleSpans(rawText, spans),
      completedMentions: completedMentions ? completedMentions.map((m) => ({ ...m })) : [],
    };
  }

  const offsetCache = new Map<number, number>();
  const mapOffset = (idx: number): number => {
    const clamped = Math.max(0, Math.min(rawText.length, Math.floor(idx)));
    const cached = offsetCache.get(clamped);
    if (cached !== undefined) return cached;
    const mapped = Math.min(nfcText.length, rawText.slice(0, clamped).normalize("NFC").length);
    offsetCache.set(clamped, mapped);
    return mapped;
  };

  const remappedSpans: TextStyleSpanDto[] = [];
  if (spans && spans.length > 0) {
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      if (!sp || !Number.isFinite(sp.start) || !Number.isFinite(sp.len)) continue;
      const ns = mapOffset(sp.start);
      const ne = mapOffset(sp.start + sp.len);
      if (ne > ns) {
        remappedSpans.push({ start: ns, len: ne - ns, st: sp.st });
      }
    }
  }

  const remappedMentions: CompletedMentionSpan[] = [];
  if (completedMentions && completedMentions.length > 0) {
    for (const m of completedMentions) {
      if (!Number.isFinite(m.start)) continue;
      remappedMentions.push({
        ...m,
        start: mapOffset(m.start),
        text: m.text.normalize("NFC"),
      });
    }
  }

  return {
    text: nfcText,
    styles: sanitizeTextStyleSpans(nfcText, remappedSpans),
    completedMentions: remappedMentions,
  };
}

/**
 * Normalizes `rawText` to Unicode NFC and remaps every UTF-16 code-unit style offset
 * through NFD->NFC prefix lengths so styles stay aligned with `buildOutgoingMentions`.
 */
export function remapStyleSpansForNfc(
  rawText: string,
  spans?: readonly TextStyleSpanDto[] | null,
): { text: string; styles: TextStyleSpanDto[] } {
  const { text, styles } = remapTextAndOffsetsForNfc(rawText, spans);
  return { text, styles };
}

function remapTextAndOffsetsForRetro(
  text: string,
  spans?: readonly TextStyleSpanDto[] | null,
  completedMentions?: readonly CompletedMentionSpan[],
  converter: (chunk: string) => string = convertRetroShortcutsToEmoji,
): {
  text: string;
  styles: TextStyleSpanDto[];
  completedMentions: CompletedMentionSpan[];
} {
  if (!text) {
    return { text: "", styles: [], completedMentions: [] };
  }

  const n = text.length;
  const startMap = new Int32Array(n + 1);
  const endMap = new Int32Array(n + 1);
  const outParts: string[] = [];
  let origPos = 0;
  let outPos = 0;
  let changed = false;

  const mapIdenticalSlice = (rawLen: number) => {
    for (let k = 0; k <= rawLen; k++) {
      startMap[origPos + k] = outPos + k;
      endMap[origPos + k] = outPos + k;
    }
    origPos += rawLen;
    outPos += rawLen;
  };

  const mapReplacedSlice = (rawLen: number, outLen: number) => {
    startMap[origPos] = outPos;
    endMap[origPos] = outPos;
    for (let k = 1; k < rawLen; k++) {
      startMap[origPos + k] = outPos;
      endMap[origPos + k] = outPos + outLen;
    }
    startMap[origPos + rawLen] = outPos + outLen;
    endMap[origPos + rawLen] = outPos + outLen;
    origPos += rawLen;
    outPos += outLen;
  };

  if (converter === convertRetroShortcutsToEmoji) {
    const tokens = tokenizeRetroEmoticons(text);
    for (const tok of tokens) {
      const rawChunk = tok.kind === "text" ? tok.text : tok.raw;
      const rawLen = rawChunk.length;
      const isShortcut =
        tok.kind === "emoticon" && tok.emoticon.shortcuts.includes(tok.raw);
      if (isShortcut) {
        const outChunk = tok.emoticon.emoji;
        changed = true;
        outParts.push(outChunk);
        mapReplacedSlice(rawLen, outChunk.length);
      } else {
        outParts.push(rawChunk);
        mapIdenticalSlice(rawLen);
      }
    }
    if (origPos < n) {
      const tail = text.slice(origPos);
      outParts.push(tail);
      mapIdenticalSlice(tail.length);
    }
  } else {
    const parts = text.split(/(\s+)/);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) continue;
      if (i % 2 === 1) {
        outParts.push(part);
        mapIdenticalSlice(part.length);
        continue;
      }
      const converted = converter(part);
      if (converted === part) {
        outParts.push(part);
        mapIdenticalSlice(part.length);
      } else {
        changed = true;
        outParts.push(converted);
        let pfx = 0;
        const minLen = Math.min(part.length, converted.length);
        while (pfx < minLen && part.charCodeAt(pfx) === converted.charCodeAt(pfx)) {
          pfx += 1;
        }
        let sfx = 0;
        while (
          sfx < part.length - pfx &&
          sfx < converted.length - pfx &&
          part.charCodeAt(part.length - 1 - sfx) === converted.charCodeAt(converted.length - 1 - sfx)
        ) {
          sfx += 1;
        }
        if (pfx > 0) {
          mapIdenticalSlice(pfx);
        }
        mapReplacedSlice(part.length - pfx - sfx, converted.length - pfx - sfx);
        if (sfx > 0) {
          mapIdenticalSlice(sfx);
        }
      }
    }
  }

  if (!changed) {
    return {
      text,
      styles: sanitizeTextStyleSpans(text, spans),
      completedMentions: completedMentions ? completedMentions.map((m) => ({ ...m })) : [],
    };
  }

  const outText = outParts.join("");
  const remappedSpans: TextStyleSpanDto[] = [];
  if (spans && spans.length > 0) {
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      if (!sp || !Number.isFinite(sp.start) || !Number.isFinite(sp.len)) continue;
      const s = Math.max(0, Math.min(n, Math.floor(sp.start)));
      const e = Math.max(s, Math.min(n, Math.floor(sp.start + sp.len)));
      const ns = startMap[s];
      const ne = endMap[e];
      if (ne > ns) {
        remappedSpans.push({ start: ns, len: ne - ns, st: sp.st });
      }
    }
  }

  const remappedMentions: CompletedMentionSpan[] = [];
  if (completedMentions && completedMentions.length > 0) {
    for (const m of completedMentions) {
      if (!Number.isFinite(m.start)) continue;
      const s = Math.max(0, Math.min(n, Math.floor(m.start)));
      remappedMentions.push({
        ...m,
        start: startMap[s],
      });
    }
  }

  return {
    text: outText,
    styles: sanitizeTextStyleSpans(outText, remappedSpans),
    completedMentions: remappedMentions,
  };
}

/**
 * Converts retro emoticon shortcuts (e.g. `:)` / `:D`) with exact per-match UTF-16 offset
 * remapping so multiple non-contiguous shortcuts never wipe intervening style spans.
 */
export function convertRetroShortcutsPreservingStyles(
  text: string,
  spans?: readonly TextStyleSpanDto[] | null,
  converter: (chunk: string) => string = convertRetroShortcutsToEmoji,
): { text: string; styles: TextStyleSpanDto[] } {
  const { text: outText, styles } = remapTextAndOffsetsForRetro(text, spans, undefined, converter);
  return { text: outText, styles };
}

function getLineBoundsList(text: string): LineBounds[] {
  const lines: LineBounds[] = [];
  let lineStart = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text.charCodeAt(i) === 10) {
      let lineEnd = i;
      if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13) {
        lineEnd -= 1;
      }
      lines.push({ lineStart, lineEnd });
      lineStart = i + 1;
    }
  }
  return lines;
}

function findIntersectingLines(text: string, selStart: number, selEnd: number): LineBounds[] {
  const lines = getLineBoundsList(text);
  const s = Math.max(0, Math.min(text.length, Math.min(selStart, selEnd)));
  const e = Math.max(s, Math.min(text.length, Math.max(selStart, selEnd)));
  const hit: LineBounds[] = [];
  for (const line of lines) {
    if (s === e) {
      if (s >= line.lineStart && s <= line.lineEnd) {
        hit.push(line);
        break;
      }
    } else if (line.lineStart === line.lineEnd) {
      if (line.lineStart >= s && line.lineStart <= e) {
        hit.push(line);
      }
    } else if (line.lineEnd > s && line.lineStart < e) {
      hit.push(line);
    }
  }
  if (hit.length === 0 && lines.length > 0) {
    // Cursor on \r of \r\n or boundary edge case
    for (const line of lines) {
      if (s <= line.lineEnd + 1) {
        hit.push(line);
        break;
      }
    }
  }
  return hit;
}

export function adjustStyleSpansForEdit(
  prevText: string,
  nextText: string,
  prevSpans: readonly TextStyleSpanDto[],
): TextStyleSpanDto[] {
  if (!nextText || prevSpans.length === 0) return [];
  if (prevText === nextText) return sanitizeTextStyleSpans(nextText, prevSpans);

  let prefix = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (prefix < minLen && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix += 1;
  }

  let prevEnd = prevText.length;
  let nextEnd = nextText.length;
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prevText.charCodeAt(prevEnd - 1) === nextText.charCodeAt(nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }

  const removedLen = prevEnd - prefix;
  const insertedLen = nextEnd - prefix;
  const delta = insertedLen - removedLen;
  const insertedText = nextText.slice(prefix, nextEnd);
  const insertedHasNewline = insertedText.includes("\n");

  const { inlineSpans, blockSpans } = splitToPlanes(prevText, prevSpans);
  const nextRaw: TextStyleSpanDto[] = [];

  for (const span of inlineSpans) {
    const s = span.start;
    const e = span.end;
    let ns = s;
    let ne = e;

    if (e <= prefix) {
      ns = s;
      ne = e;
    } else if (s >= prevEnd) {
      ns = s + delta;
      ne = e + delta;
    } else if (s < prefix && e > prevEnd) {
      ns = s;
      ne = e + delta;
    } else if (s >= prefix && e <= prevEnd) {
      if (s === prefix && e === prevEnd && insertedLen > 0) {
        ns = prefix;
        ne = nextEnd;
      } else {
        continue;
      }
    } else if (s < prefix && e > prefix && e <= prevEnd) {
      ns = s;
      ne = prefix;
    } else {
      // s >= prefix && s < prevEnd && e > prevEnd
      ns = nextEnd;
      ne = e + delta;
    }

    if (ne > ns) {
      nextRaw.push({ start: ns, len: ne - ns, st: span.st });
    }
  }

  const nextLines = blockSpans.length > 0 ? getLineBoundsList(nextText) : [];
  for (const span of blockSpans) {
    const s = span.start;
    const e = span.end;
    let ns = s;
    let ne = e;

    const isAtLineStart = prefix === 0 || prevText.charCodeAt(prefix - 1) === 10;

    if (e < prefix) {
      ns = s;
      ne = e;
    } else if (e === prefix) {
      if (removedLen === 0 && insertedLen > 0 && !insertedHasNewline) {
        ns = s;
        ne = nextEnd;
      } else {
        ns = s;
        ne = e;
      }
    } else if (s > prevEnd) {
      ns = s + delta;
      ne = e + delta;
    } else if (s === prevEnd) {
      if (removedLen === 0 && insertedLen > 0 && !insertedHasNewline && isAtLineStart) {
        ns = prefix;
        ne = e + delta;
      } else {
        ns = s + delta;
        ne = e + delta;
      }
    } else if (s < prefix && e > prevEnd) {
      ns = s;
      ne = e + delta;
    } else if (s >= prefix && e <= prevEnd) {
      if (insertedLen > 0 && !insertedHasNewline) {
        ns = prefix;
        ne = nextEnd;
      } else {
        continue;
      }
    } else if (s < prefix && e > prefix && e <= prevEnd) {
      ns = s;
      ne = prefix;
    } else {
      ns = nextEnd;
      ne = e + delta;
    }

    if (ne <= ns) continue;
    // Split block spans cleanly across line bounds so `\n` is not included and each line keeps its block tokens.
    for (const line of nextLines) {
      if (line.lineEnd <= line.lineStart) continue;
      if (line.lineEnd > ns && line.lineStart < ne) {
        nextRaw.push({
          start: line.lineStart,
          len: line.lineEnd - line.lineStart,
          st: span.st,
        });
      }
    }
  }

  return sanitizeTextStyleSpans(nextText, nextRaw);
}

function mutateInlinePlaneOnRange(
  text: string,
  spans: readonly TextStyleSpanDto[],
  rawStart: number,
  rawEnd: number,
  mutate: (state: InlineState) => void,
): TextStyleSpanDto[] {
  const { start: s, end: e } = snapRangeToUtf16Boundaries(
    text,
    Math.min(rawStart, rawEnd),
    Math.max(rawStart, rawEnd),
  );
  if (e <= s) return sanitizeTextStyleSpans(text, spans);

  const { inlineSpans, blockSpans } = splitToPlanes(text, spans);
  const pointSet = new Set<number>([s, e]);
  for (const sp of inlineSpans) {
    pointSet.add(sp.start);
    pointSet.add(sp.end);
  }
  const points = Array.from(pointSet).sort((a, b) => a - b);
  const nextInline: Array<{ start: number; end: number; st: string }> = [];

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (b <= a) continue;
    const state = emptyInlineState();
    for (const sp of inlineSpans) {
      if (sp.start <= a && sp.end >= b) {
        mergeInlineInto(state, sp.state);
      }
    }
    if (a >= s && b <= e) {
      mutate(state);
    }
    const st = serializeInlineState(state);
    if (!st) continue;
    const prev = nextInline[nextInline.length - 1];
    if (prev && prev.end === a && prev.st === st) {
      prev.end = b;
    } else {
      nextInline.push({ start: a, end: b, st });
    }
  }

  return combinePlanes(nextInline, blockSpans);
}

function inlineHasTokenAcrossRange(
  inlineSpans: ReadonlyArray<{ start: number; end: number; state: InlineState }>,
  start: number,
  end: number,
  predicate: (state: InlineState) => boolean,
): boolean {
  if (end <= start) return false;
  let covered = start;
  for (const sp of inlineSpans) {
    if (sp.end <= covered) continue;
    if (sp.start > covered) return false;
    if (!predicate(sp.state)) return false;
    covered = Math.min(end, sp.end);
    if (covered >= end) return true;
  }
  return covered >= end;
}

export function toggleInlineStyleOnRange(
  text: string,
  spans: readonly TextStyleSpanDto[],
  start: number,
  end: number,
  token: InlineStyleToken,
): TextStyleSpanDto[] {
  const { start: s, end: e } = snapRangeToUtf16Boundaries(
    text,
    Math.min(start, end),
    Math.max(start, end),
  );
  if (e <= s) return sanitizeTextStyleSpans(text, spans);

  const { inlineSpans } = splitToPlanes(text, spans);
  const pred = (st: InlineState): boolean =>
    token === "b"
      ? st.bold
      : token === "i"
        ? st.italic
        : token === "u"
          ? st.underline
          : st.strike;
  const allActive = inlineHasTokenAcrossRange(inlineSpans, s, e, pred);
  const nextVal = !allActive;

  return mutateInlinePlaneOnRange(text, spans, s, e, (st) => {
    if (token === "b") st.bold = nextVal;
    else if (token === "i") st.italic = nextVal;
    else if (token === "u") st.underline = nextVal;
    else st.strike = nextVal;
  });
}

export function setColorOnRange(
  text: string,
  spans: readonly TextStyleSpanDto[],
  start: number,
  end: number,
  hexColor: string | null,
): TextStyleSpanDto[] {
  if (hexColor === null) {
    return mutateInlinePlaneOnRange(text, spans, start, end, (st) => {
      st.colorHex = null;
    });
  }
  const match = RAW_HEX_RE.exec(hexColor.trim());
  if (!match) {
    return sanitizeTextStyleSpans(text, spans);
  }
  const cleanHex = match[1].toLowerCase();
  return mutateInlinePlaneOnRange(text, spans, start, end, (st) => {
    st.colorHex = cleanHex;
  });
}

export function setFontSizeOnRange(
  text: string,
  spans: readonly TextStyleSpanDto[],
  start: number,
  end: number,
  px: number | null,
): TextStyleSpanDto[] {
  if (px === null) {
    return mutateInlinePlaneOnRange(text, spans, start, end, (st) => {
      st.fontSizePx = null;
    });
  }
  if (!Number.isFinite(px)) {
    return sanitizeTextStyleSpans(text, spans);
  }
  const clamped = clampRenderFontSizePx(px);
  return mutateInlinePlaneOnRange(text, spans, start, end, (st) => {
    st.fontSizePx = clamped;
  });
}

function getBlockStateForLine(
  blockSpans: ReadonlyArray<{ start: number; end: number; state: BlockState }>,
  line: LineBounds,
): BlockState {
  const res = emptyBlockState();
  for (const sp of blockSpans) {
    if (sp.end > line.lineStart && sp.start < line.lineEnd) {
      mergeBlockInto(res, sp.state);
    }
  }
  return res;
}

function mutateBlockPlaneOnLines(
  text: string,
  spans: readonly TextStyleSpanDto[],
  targetLines: readonly LineBounds[],
  mutate: (state: BlockState, line: LineBounds) => void,
): TextStyleSpanDto[] {
  const nonEmptyTargets = targetLines.filter((l) => l.lineEnd > l.lineStart);
  if (nonEmptyTargets.length === 0) return sanitizeTextStyleSpans(text, spans);

  const { inlineSpans, blockSpans } = splitToPlanes(text, spans);
  const allLines = getLineBoundsList(text);
  const targetSet = new Set<number>(nonEmptyTargets.map((l) => l.lineStart));

  const nextBlock: Array<{ start: number; end: number; st: string }> = [];

  for (const line of allLines) {
    if (line.lineEnd <= line.lineStart) continue;
    const state = getBlockStateForLine(blockSpans, line);
    if (targetSet.has(line.lineStart)) {
      mutate(state, line);
    }
    const st = serializeBlockState(state);
    if (st) {
      nextBlock.push({ start: line.lineStart, end: line.lineEnd, st });
    }
  }

  // Preserve any standalone `br` tokens sitting directly on newline characters.
  for (const sp of blockSpans) {
    if (!sp.state.br) continue;
    for (let i = sp.start; i < sp.end; i++) {
      if (text.charCodeAt(i) === 10) {
        nextBlock.push({ start: i, end: i + 1, st: "br" });
      }
    }
  }

  return combinePlanes(inlineSpans, nextBlock);
}

export function toggleLineListStyle(
  text: string,
  spans: readonly TextStyleSpanDto[],
  selStart: number,
  selEnd: number,
  listToken: ListStyleToken,
): TextStyleSpanDto[] {
  const targetLines = findIntersectingLines(text, selStart, selEnd).filter(
    (l) => l.lineEnd > l.lineStart,
  );
  if (targetLines.length === 0) return sanitizeTextStyleSpans(text, spans);

  const { blockSpans } = splitToPlanes(text, spans);
  const allHaveList = targetLines.every(
    (line) => getBlockStateForLine(blockSpans, line).listType === listToken,
  );
  const nextListType: ListStyleToken | null = allHaveList ? null : listToken;

  return mutateBlockPlaneOnLines(text, spans, targetLines, (state) => {
    state.listType = nextListType;
  });
}

export function adjustLineIndent(
  text: string,
  spans: readonly TextStyleSpanDto[],
  selStart: number,
  selEnd: number,
  delta: 1 | -1,
): TextStyleSpanDto[] {
  const targetLines = findIntersectingLines(text, selStart, selEnd).filter(
    (l) => l.lineEnd > l.lineStart,
  );
  if (targetLines.length === 0) return sanitizeTextStyleSpans(text, spans);

  return mutateBlockPlaneOnLines(text, spans, targetLines, (state) => {
    const curLevel = indentValueToLevel(state.indentValue);
    const nextLevel = Math.max(0, Math.min(MAX_INDENT_LEVEL, curLevel + delta));
    state.indentValue = nextLevel === 0 ? null : nextLevel * 10;
  });
}

export function clearStylesInRange(
  text: string,
  spans: readonly TextStyleSpanDto[],
  start: number,
  end: number,
): TextStyleSpanDto[] {
  const s = Math.max(0, Math.min(text.length, Math.floor(Math.min(start, end))));
  const e = Math.max(s, Math.min(text.length, Math.floor(Math.max(start, end))));
  if (e <= s) return sanitizeTextStyleSpans(text, spans);

  const afterInline = mutateInlinePlaneOnRange(text, spans, s, e, (st) => {
    st.bold = false;
    st.italic = false;
    st.underline = false;
    st.strike = false;
    st.colorHex = null;
    st.fontSizePx = null;
  });

  const targetLines = findIntersectingLines(text, s, e).filter((l) => l.lineEnd > l.lineStart);
  if (targetLines.length === 0) return afterInline;

  return mutateBlockPlaneOnLines(text, afterInline, targetLines, (state) => {
    state.listType = null;
    state.indentValue = null;
  });
}

export function getActiveFormatState(
  text: string,
  spans: readonly TextStyleSpanDto[],
  selStart: number,
  selEnd: number,
): ActiveFormatState {
  if (!text || spans.length === 0) {
    return {
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      color: null,
      fontSize: null,
      listType: null,
      indentLevel: 0,
    };
  }

  const s = Math.max(0, Math.min(text.length, Math.floor(Math.min(selStart, selEnd))));
  const e = Math.max(s, Math.min(text.length, Math.floor(Math.max(selStart, selEnd))));
  const { inlineSpans, blockSpans } = splitToPlanes(text, spans);

  let bold = false;
  let italic = false;
  let underline = false;
  let strike = false;
  let color: string | null = null;
  let fontSize: number | null = null;

  if (s === e) {
    let probe = s > 0 ? s - 1 : 0;
    if (s > 0 && text.charCodeAt(s - 1) === 10 && s < text.length) {
      probe = s;
    }
    if (probe < text.length) {
      for (const sp of inlineSpans) {
        if (sp.start <= probe && sp.end > probe) {
          bold = sp.state.bold;
          italic = sp.state.italic;
          underline = sp.state.underline;
          strike = sp.state.strike;
          color = sp.state.colorHex;
          fontSize = sp.state.fontSizePx;
          break;
        }
      }
    }
  } else {
    bold = inlineHasTokenAcrossRange(inlineSpans, s, e, (st) => st.bold);
    italic = inlineHasTokenAcrossRange(inlineSpans, s, e, (st) => st.italic);
    underline = inlineHasTokenAcrossRange(inlineSpans, s, e, (st) => st.underline);
    strike = inlineHasTokenAcrossRange(inlineSpans, s, e, (st) => st.strike);

    let firstColor: string | null | undefined;
    let firstSize: number | null | undefined;
    let colorUniform = true;
    let sizeUniform = true;
    let covered = s;

    for (const sp of inlineSpans) {
      if (sp.end <= covered) continue;
      if (sp.start > covered) {
        colorUniform = false;
        sizeUniform = false;
        break;
      }
      if (firstColor === undefined) {
        firstColor = sp.state.colorHex;
      } else if (sp.state.colorHex !== firstColor) {
        colorUniform = false;
      }
      if (firstSize === undefined) {
        firstSize = sp.state.fontSizePx;
      } else if (sp.state.fontSizePx !== firstSize) {
        sizeUniform = false;
      }
      covered = Math.min(e, sp.end);
      if (covered >= e) break;
    }
    if (covered < e) {
      colorUniform = false;
      sizeUniform = false;
    }
    color = colorUniform ? (firstColor ?? null) : null;
    fontSize = sizeUniform ? (firstSize ?? null) : null;
  }

  const lines = findIntersectingLines(text, s, e).filter((l) => l.lineEnd > l.lineStart);
  let listType: ListStyleToken | null = null;
  let indentLevel = 0;

  if (lines.length > 0) {
    const states = lines.map((line) => getBlockStateForLine(blockSpans, line));
    const firstList = states[0].listType;
    if (firstList && states.every((st) => st.listType === firstList)) {
      listType = firstList;
    }
    const levels = states.map((st) => indentValueToLevel(st.indentValue));
    indentLevel = Math.min(...levels);
  }

  return {
    bold,
    italic,
    underline,
    strike,
    color,
    fontSize,
    listType,
    indentLevel,
  };
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && WORD_CHAR_RE.test(ch));
}

function isSpaceChar(ch: string | undefined): boolean {
  return !ch || ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function findFencedCodeRanges(
  text: string,
): Array<{ start: number; end: number; code: string; language: string }> {
  const ranges: Array<{ start: number; end: number; code: string; language: string }> = [];
  let i = 0;
  while (i < text.length) {
    const openIdx = text.indexOf("```", i);
    if (openIdx < 0) break;
    const afterOpen = openIdx + 3;
    const nlIdx = text.indexOf("\n", afterOpen);
    const sameLineClose = text.indexOf("```", afterOpen);

    // Single-line triple backtick: ```code```
    if (sameLineClose >= 0 && (nlIdx < 0 || sameLineClose < nlIdx)) {
      const inner = text.slice(afterOpen, sameLineClose);
      if (inner.length > 0) {
        ranges.push({
          start: openIdx,
          end: sameLineClose + 3,
          code: inner.trim(),
          language: "",
        });
        i = sameLineClose + 3;
        continue;
      }
    }

    if (nlIdx < 0) {
      break;
    }

    const headerRaw = text.slice(afterOpen, nlIdx).replace(/\r$/, "").trim();
    const validHeader = headerRaw === "" || /^[A-Za-z0-9_+#.-]{1,24}$/.test(headerRaw);
    if (!validHeader) {
      i = afterOpen;
      continue;
    }

    // Search for closing ``` starting at nlIdx + 1
    let searchFrom = nlIdx + 1;
    let closeStart = -1;
    while (searchFrom < text.length) {
      const cand = text.indexOf("```", searchFrom);
      if (cand < 0) break;
      // Check if cand is at start of line (only spaces/tabs before it on that line) or at end of text
      let lineStart = cand;
      while (lineStart > 0 && text.charCodeAt(lineStart - 1) !== 10) {
        lineStart -= 1;
      }
      const beforeFence = text.slice(lineStart, cand);
      if (/^[ \t]*$/.test(beforeFence)) {
        closeStart = cand;
        break;
      }
      searchFrom = cand + 3;
    }

    if (closeStart < 0) {
      // Unclosed fence — treat as plain text
      i = afterOpen;
      continue;
    }

    let codeBody = text.slice(nlIdx + 1, closeStart);
    if (codeBody.endsWith("\r\n")) {
      codeBody = codeBody.slice(0, -2);
    } else if (codeBody.endsWith("\n")) {
      codeBody = codeBody.slice(0, -1);
    }

    let closeEnd = closeStart + 3;
    // Consume trailing spaces on closing fence line (keep newline outside if followed by more text)
    while (closeEnd < text.length && (text[closeEnd] === " " || text[closeEnd] === "\t" || text[closeEnd] === "\r")) {
      closeEnd += 1;
    }

    ranges.push({
      start: openIdx,
      end: closeEnd,
      code: codeBody,
      language: headerRaw,
    });
    i = closeEnd;
  }
  return ranges;
}

export function splitMessageCodeSegments(text: string): MessageCodeSegment[] {
  if (!text) return [];
  const segments: MessageCodeSegment[] = [];
  const fencedRanges = findFencedCodeRanges(text);

  const pushInlineTextSlice = (sliceStart: number, sliceEnd: number) => {
    if (sliceEnd <= sliceStart) return;
    let cursor = sliceStart;
    let textRunStart = sliceStart;

    while (cursor < sliceEnd) {
      if (text.charCodeAt(cursor) === 96) {
        // Inline code: single backtick, not followed immediately by another backtick
        if (cursor + 1 < sliceEnd && text.charCodeAt(cursor + 1) !== 96) {
          let closeIdx = -1;
          for (let j = cursor + 1; j < sliceEnd; j++) {
            const code = text.charCodeAt(j);
            if (code === 10 || code === 13) break;
            if (code === 96) {
              closeIdx = j;
              break;
            }
          }
          if (closeIdx > cursor + 1) {
            if (cursor > textRunStart) {
              segments.push({
                kind: "text",
                text: text.slice(textRunStart, cursor),
                start: textRunStart,
                end: cursor,
              });
            }
            segments.push({
              kind: "inline_code",
              code: text.slice(cursor + 1, closeIdx),
              start: cursor,
              end: closeIdx + 1,
            });
            cursor = closeIdx + 1;
            textRunStart = cursor;
            continue;
          }
        }
      }
      cursor += 1;
    }

    if (sliceEnd > textRunStart) {
      segments.push({
        kind: "text",
        text: text.slice(textRunStart, sliceEnd),
        start: textRunStart,
        end: sliceEnd,
      });
    }
  };

  let pos = 0;
  for (const fence of fencedRanges) {
    if (fence.start > pos) {
      pushInlineTextSlice(pos, fence.start);
    }
    segments.push({
      kind: "code_block",
      code: fence.code,
      language: fence.language,
      start: fence.start,
      end: fence.end,
    });
    pos = fence.end;
  }

  if (pos < text.length) {
    pushInlineTextSlice(pos, text.length);
  }

  return segments;
}

export function convertMarkdownToZaloRichText(
  text: string,
  existingSpans?: readonly TextStyleSpanDto[],
  mentions?: readonly OutgoingMention[],
  completedMentions?: readonly CompletedMentionSpan[],
): MarkdownConvertResult {
  const safeMentions = mentions ? mentions.map((m) => ({ ...m })) : [];
  if (!text) {
    return completedMentions
      ? { text: "", styles: [], mentions: [], completedMentions: [] }
      : { text: "", styles: [], mentions: [] };
  }

  const n = text.length;
  const protectedMask = new Uint8Array(n);
  const fencedMask = new Uint8Array(n);
  const removed = new Uint8Array(n);

  // 1. Protect fenced code blocks & inline code spans
  const codeSegs = splitMessageCodeSegments(text);
  for (const seg of codeSegs) {
    if (seg.kind === "code_block") {
      for (let i = seg.start; i < seg.end; i++) {
        protectedMask[i] = 1;
        fencedMask[i] = 1;
      }
    } else if (seg.kind === "inline_code") {
      for (let i = seg.start; i < seg.end; i++) {
        protectedMask[i] = 1;
      }
    }
  }

  // 2. Protect URLs so asterisks/underscores inside links are never mangled
  URL_PROTECT_RE.lastIndex = 0;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = URL_PROTECT_RE.exec(text)) !== null) {
    let uStart = urlMatch.index;
    let uEnd = uStart + urlMatch[0].length;
    while (uEnd > uStart && /[.,;:!?)'"]/.test(text[uEnd - 1])) {
      uEnd -= 1;
    }
    for (let i = uStart; i < uEnd; i++) {
      protectedMask[i] = 1;
    }
  }

  // 3. Protect mention bodies from marker stripping (outer wrappers like **@An** still convert!)
  for (const m of safeMentions) {
    const ms = Math.max(0, Math.min(n, Math.floor(m.pos)));
    const me = Math.max(ms, Math.min(n, Math.floor(m.pos + m.len)));
    for (let i = ms; i < me; i++) {
      protectedMask[i] = 1;
    }
  }
  if (completedMentions && completedMentions.length > 0) {
    for (const cm of completedMentions) {
      if (!Number.isFinite(cm.start)) continue;
      const body = cm.text.trimEnd();
      if (!body) continue;
      const ms = Math.max(0, Math.min(n, Math.floor(cm.start)));
      const me = Math.max(ms, Math.min(n, ms + body.length));
      if (
        me > ms &&
        text.slice(ms, me).normalize("NFC").toLowerCase() ===
          body.normalize("NFC").toLowerCase()
      ) {
        for (let i = ms; i < me; i++) {
          protectedMask[i] = 1;
        }
      }
    }
  }

  const mdRawSpans: Array<{ start: number; end: number; st: string }> = [];
  const lines = getLineBoundsList(text);

  const hasProtectedIn = (a: number, b: number): boolean => {
    for (let i = a; i < b; i++) {
      if (protectedMask[i]) return true;
    }
    return false;
  };

  const findClosingDouble = (
    markerCh: string,
    from: number,
    limit: number,
    requireNonWordAfter: boolean,
  ): number => {
    for (let j = from; j <= limit - 2; j++) {
      if (protectedMask[j] || protectedMask[j + 1] || removed[j] || removed[j + 1]) continue;
      if (text[j] !== markerCh || text[j + 1] !== markerCh) continue;

      // For `**` when hitting `***` at close (e.g. `**bold *and italic***`), prefer the outer `**`
      let closeIdx = j;
      if (
        markerCh === "*" &&
        j + 2 < limit &&
        text[j + 2] === "*" &&
        !protectedMask[j + 2] &&
        !removed[j + 2]
      ) {
        closeIdx = j + 1;
      }

      if (closeIdx <= from) continue;
      const before = text[closeIdx - 1];
      if (isSpaceChar(before)) continue;
      if (markerCh !== "*" && before === markerCh) continue;
      if (requireNonWordAfter) {
        const after = closeIdx + 2 < n ? text[closeIdx + 2] : undefined;
        if (isWordChar(after)) continue;
      }
      return closeIdx;
    }
    return -1;
  };

  const findClosingSingleAsterisk = (from: number, limit: number): number => {
    let j = from;
    while (j < limit) {
      if (protectedMask[j] || removed[j]) {
        j += 1;
        continue;
      }
      if (text[j] === "*") {
        // Skip paired `**` inside `*italic **bold** text*`
        if (j + 1 < limit && text[j + 1] === "*" && !protectedMask[j + 1] && !removed[j + 1]) {
          j += 2;
          continue;
        }
        const before = j > from ? text[j - 1] : undefined;
        const after = j + 1 < n ? text[j + 1] : undefined;
        if (!isSpaceChar(before) && !isWordChar(after)) {
          return j;
        }
      }
      j += 1;
    }
    return -1;
  };

  const parseInlineRange = (
    rangeStart: number,
    rangeEnd: number,
    active: ReadonlySet<InlineStyleToken>,
  ): void => {
    let i = rangeStart;
    while (i < rangeEnd) {
      if (protectedMask[i] || removed[i]) {
        i += 1;
        continue;
      }

      const ch = text[i];

      // Triple asterisk ***bold italic***
      if (
        ch === "*" &&
        !active.has("b") &&
        !active.has("i") &&
        i + 2 < rangeEnd &&
        text[i + 1] === "*" &&
        text[i + 2] === "*" &&
        !protectedMask[i + 1] &&
        !protectedMask[i + 2] &&
        !removed[i + 1] &&
        !removed[i + 2] &&
        !isSpaceChar(text[i + 3]) &&
        text[i + 3] !== "*"
      ) {
        let closeTriple = -1;
        for (let j = i + 4; j <= rangeEnd - 3; j++) {
          if (
            !protectedMask[j] &&
            !protectedMask[j + 1] &&
            !protectedMask[j + 2] &&
            !removed[j] &&
            !removed[j + 1] &&
            !removed[j + 2] &&
            text[j] === "*" &&
            text[j + 1] === "*" &&
            text[j + 2] === "*" &&
            !isSpaceChar(text[j - 1])
          ) {
            closeTriple = j;
            break;
          }
        }
        if (closeTriple > i + 3) {
          removed[i] = 1;
          removed[i + 1] = 1;
          removed[i + 2] = 1;
          removed[closeTriple] = 1;
          removed[closeTriple + 1] = 1;
          removed[closeTriple + 2] = 1;
          mdRawSpans.push({ start: i + 3, end: closeTriple, st: "b,i" });
          const nextActive = new Set(active);
          nextActive.add("b");
          nextActive.add("i");
          parseInlineRange(i + 3, closeTriple, nextActive);
          i = closeTriple + 3;
          continue;
        }
      }

      // Bold: **text**
      if (
        ch === "*" &&
        !active.has("b") &&
        i + 1 < rangeEnd &&
        text[i + 1] === "*" &&
        !protectedMask[i + 1] &&
        !removed[i + 1] &&
        i + 2 < rangeEnd &&
        !isSpaceChar(text[i + 2])
      ) {
        const closeIdx = findClosingDouble("*", i + 2, rangeEnd, false);
        if (closeIdx > i + 2) {
          removed[i] = 1;
          removed[i + 1] = 1;
          removed[closeIdx] = 1;
          removed[closeIdx + 1] = 1;
          mdRawSpans.push({ start: i + 2, end: closeIdx, st: "b" });
          const nextActive = new Set(active);
          nextActive.add("b");
          parseInlineRange(i + 2, closeIdx, nextActive);
          i = closeIdx + 2;
          continue;
        }
      }

      // Underline: __text__ (respect word boundaries to avoid mangling identifiers)
      if (
        ch === "_" &&
        !active.has("u") &&
        i + 1 < rangeEnd &&
        text[i + 1] === "_" &&
        !protectedMask[i + 1] &&
        !removed[i + 1] &&
        !isWordChar(i > 0 ? text[i - 1] : undefined) &&
        i + 2 < rangeEnd &&
        !isSpaceChar(text[i + 2]) &&
        text[i + 2] !== "_"
      ) {
        const closeIdx = findClosingDouble("_", i + 2, rangeEnd, true);
        if (closeIdx > i + 2) {
          removed[i] = 1;
          removed[i + 1] = 1;
          removed[closeIdx] = 1;
          removed[closeIdx + 1] = 1;
          mdRawSpans.push({ start: i + 2, end: closeIdx, st: "u" });
          const nextActive = new Set(active);
          nextActive.add("u");
          parseInlineRange(i + 2, closeIdx, nextActive);
          i = closeIdx + 2;
          continue;
        }
      }

      // Strike: ~~text~~
      if (
        ch === "~" &&
        !active.has("s") &&
        i + 1 < rangeEnd &&
        text[i + 1] === "~" &&
        !protectedMask[i + 1] &&
        !removed[i + 1] &&
        i + 2 < rangeEnd &&
        !isSpaceChar(text[i + 2]) &&
        text[i + 2] !== "~"
      ) {
        const closeIdx = findClosingDouble("~", i + 2, rangeEnd, false);
        if (closeIdx > i + 2) {
          removed[i] = 1;
          removed[i + 1] = 1;
          removed[closeIdx] = 1;
          removed[closeIdx + 1] = 1;
          mdRawSpans.push({ start: i + 2, end: closeIdx, st: "s" });
          const nextActive = new Set(active);
          nextActive.add("s");
          parseInlineRange(i + 2, closeIdx, nextActive);
          i = closeIdx + 2;
          continue;
        }
      }

      // Italic: *text* (single asterisk, word-boundary guarded so foo*bar*baz is untouched)
      if (
        ch === "*" &&
        !active.has("i") &&
        !(i + 1 < rangeEnd && text[i + 1] === "*") &&
        !isWordChar(i > 0 ? text[i - 1] : undefined) &&
        i + 1 < rangeEnd &&
        !isSpaceChar(text[i + 1]) &&
        text[i + 1] !== "*"
      ) {
        const closeIdx = findClosingSingleAsterisk(i + 1, rangeEnd);
        if (closeIdx > i + 1) {
          removed[i] = 1;
          removed[closeIdx] = 1;
          mdRawSpans.push({ start: i + 1, end: closeIdx, st: "i" });
          const nextActive = new Set(active);
          nextActive.add("i");
          parseInlineRange(i + 1, closeIdx, nextActive);
          i = closeIdx + 1;
          continue;
        }
      }

      i += 1;
    }
  };

  // 4. Process each line for list prefix & inline Markdown
  for (const line of lines) {
    if (line.lineEnd <= line.lineStart) continue;
    if (fencedMask[line.lineStart]) continue;

    let contentStart = line.lineStart;
    const lineStr = text.slice(line.lineStart, line.lineEnd);

    const bulletMatch = /^([ \t]{0,12})([-*])[ ]+(.+)$/.exec(lineStr);
    const orderedMatch = !bulletMatch
      ? /^([ \t]{0,12})(\d{1,3})\.[ ]+(.+)$/.exec(lineStr)
      : null;

    if (bulletMatch) {
      const prefixLen = bulletMatch[0].length - bulletMatch[3].length;
      if (!hasProtectedIn(line.lineStart, line.lineStart + prefixLen)) {
        for (let k = line.lineStart; k < line.lineStart + prefixLen; k++) {
          removed[k] = 1;
        }
        contentStart = line.lineStart + prefixLen;
        const indentSpaces = bulletMatch[1].replace(/\t/g, "  ").length;
        const indLevel = Math.min(MAX_INDENT_LEVEL, Math.floor(indentSpaces / 2));
        const st = indLevel > 0 ? `lst_1,ind_${indLevel * 10}` : "lst_1";
        mdRawSpans.push({ start: contentStart, end: line.lineEnd, st });
      }
    } else if (orderedMatch) {
      const prefixLen = orderedMatch[0].length - orderedMatch[3].length;
      if (!hasProtectedIn(line.lineStart, line.lineStart + prefixLen)) {
        for (let k = line.lineStart; k < line.lineStart + prefixLen; k++) {
          removed[k] = 1;
        }
        contentStart = line.lineStart + prefixLen;
        const indentSpaces = orderedMatch[1].replace(/\t/g, "  ").length;
        const indLevel = Math.min(MAX_INDENT_LEVEL, Math.floor(indentSpaces / 2));
        const st = indLevel > 0 ? `lst_2,ind_${indLevel * 10}` : "lst_2";
        mdRawSpans.push({ start: contentStart, end: line.lineEnd, st });
      }
    }

    parseInlineRange(contentStart, line.lineEnd, new Set());
  }

  // 5. Build output text + prefix sum index map origToOut
  const origToOut = new Int32Array(n + 1);
  let outLen = 0;
  let outChunks: string[] = [];
  let runStart = 0;
  let anyRemoved = false;

  for (let i = 0; i < n; i++) {
    origToOut[i] = outLen;
    if (removed[i]) {
      anyRemoved = true;
      if (i > runStart) {
        outChunks.push(text.slice(runStart, i));
      }
      runStart = i + 1;
    } else {
      outLen += 1;
    }
  }
  origToOut[n] = outLen;

  const outText = anyRemoved
    ? (runStart < n ? [...outChunks, text.slice(runStart)] : outChunks).join("")
    : text;

  // 6. Remap existing spans + newly created Markdown spans
  const remappedSpans: TextStyleSpanDto[] = [];

  if (existingSpans && existingSpans.length > 0) {
    for (const sp of existingSpans) {
      if (!Number.isFinite(sp.start) || !Number.isFinite(sp.len)) continue;
      const s = Math.max(0, Math.min(n, Math.floor(sp.start)));
      const e = Math.max(s, Math.min(n, Math.floor(sp.start + sp.len)));
      const ns = origToOut[s];
      const ne = origToOut[e];
      if (ne > ns) {
        remappedSpans.push({ start: ns, len: ne - ns, st: sp.st });
      }
    }
  }

  for (const sp of mdRawSpans) {
    const ns = origToOut[sp.start];
    const ne = origToOut[sp.end];
    if (ne > ns) {
      remappedSpans.push({ start: ns, len: ne - ns, st: sp.st });
    }
  }

  // 7. Remap outgoing mentions (& optional completed mention spans)
  const remappedMentions: OutgoingMention[] = [];
  for (const m of safeMentions) {
    const s = Math.max(0, Math.min(n, Math.floor(m.pos)));
    const e = Math.max(s, Math.min(n, Math.floor(m.pos + m.len)));
    const ns = origToOut[s];
    const ne = origToOut[e];
    if (ne > ns) {
      remappedMentions.push({
        ...m,
        pos: ns,
        len: ne - ns,
      });
    }
  }

  let remappedCompleted: CompletedMentionSpan[] | undefined;
  if (completedMentions) {
    remappedCompleted = [];
    for (const cm of completedMentions) {
      if (!Number.isFinite(cm.start)) continue;
      const s = Math.max(0, Math.min(n, Math.floor(cm.start)));
      remappedCompleted.push({
        ...cm,
        start: origToOut[s],
      });
    }
  }

  const result: MarkdownConvertResult = {
    text: outText,
    styles: sanitizeTextStyleSpans(outText, remappedSpans),
    mentions: remappedMentions,
  };
  if (remappedCompleted !== undefined) {
    result.completedMentions = remappedCompleted;
  }
  return result;
}

/**
 * Runs the canonical composer submit pipeline in order:
 * 1. Trim leading/trailing whitespace & shift styles + completed mention positions.
 * 2. Convert retro emoticons (when enabled) with exact per-match UTF-16 offset remapping.
 * 3. Normalize text to NFC & remap styles + completed mention positions.
 * 4. Convert Markdown to Zalo rich-text spans (when enabled) BEFORE mention resolution so
 *    Markdown-wrapped mentions (`**@An**`, `*@An*`, `__@An__`, `~~@An~~`, `__Hello @An__`,
 *    `**@Nguyễn Văn Bình**`) sit at clean word boundaries.
 * 5. Resolve outgoing mentions against the final trimmed NFC text.
 */
export function prepareComposerRichTextSubmit({
  rawText,
  rawStyles,
  completedMentions,
  mentionMembers,
  mentionOptions,
  convertRetro = false,
  convertMarkdown = true,
}: PrepareRichTextSubmitInput): PrepareRichTextSubmitResult {
  const leadTrim = rawText.length - rawText.trimStart().length;
  const trimmed = shiftStyleSpansForTrim(rawText, rawStyles);
  if (!trimmed.text) {
    return { text: "", styles: [], mentions: [] };
  }

  let curText = trimmed.text;
  let curStyles = trimmed.styles;
  let curCompleted: CompletedMentionSpan[] = [];
  if (completedMentions && completedMentions.length > 0) {
    for (const cm of completedMentions) {
      if (!Number.isFinite(cm.start)) continue;
      const shiftedStart = cm.start - leadTrim;
      if (shiftedStart >= 0 && shiftedStart <= curText.length) {
        curCompleted.push({ ...cm, start: shiftedStart });
      }
    }
  }

  if (convertRetro) {
    const retroRes = remapTextAndOffsetsForRetro(
      curText,
      curStyles,
      curCompleted,
      convertRetroShortcutsToEmoji,
    );
    curText = retroRes.text;
    curStyles = retroRes.styles;
    curCompleted = retroRes.completedMentions;
  }

  const nfcRes = remapTextAndOffsetsForNfc(curText, curStyles, curCompleted);
  curText = nfcRes.text;
  curStyles = nfcRes.styles;
  curCompleted = nfcRes.completedMentions;

  if (convertMarkdown) {
    const mdRes = convertMarkdownToZaloRichText(curText, curStyles, undefined, curCompleted);
    curText = mdRes.text || curText;
    curStyles = mdRes.styles;
    curCompleted = mdRes.completedMentions ?? curCompleted;

    // Guard against residual leading/trailing whitespace introduced by list-prefix stripping (e.g. `- \tfoo`).
    if (curText !== curText.trim()) {
      const postLead = curText.length - curText.trimStart().length;
      const postTrimmed = shiftStyleSpansForTrim(curText, curStyles);
      curText = postTrimmed.text;
      curStyles = postTrimmed.styles;
      curCompleted = curCompleted
        .map((cm) => ({ ...cm, start: cm.start - postLead }))
        .filter((cm) => cm.start >= 0 && cm.start <= curText.length);
    }
  } else {
    curStyles = sanitizeTextStyleSpans(curText, curStyles);
  }

  const { text: finalText, mentions } = buildOutgoingMentions(
    curText,
    mentionMembers ?? [],
    curCompleted,
    mentionOptions,
  );
  const outgoingText = finalText || curText;
  return {
    text: outgoingText,
    styles: sanitizeTextStyleSpans(outgoingText, curStyles),
    mentions,
  };
}

/**
 * Slices a line's inline style runs to `[subStart, subEnd)` in the same coordinate space,
 * enabling entity-first rendering (URLs, mentions, phones, inline code, search highlights)
 * with accurate inline formatting inside each entity.
 */
export function sliceInlineRunsForSubrange(
  runs: readonly RichTextInlineRun[],
  subStart: number,
  subEnd: number,
): RichTextInlineRun[] {
  if (subEnd <= subStart || runs.length === 0) return [];
  const sliced: RichTextInlineRun[] = [];
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (run.end <= subStart || run.start >= subEnd) continue;
    const clampedStart = Math.max(run.start, subStart);
    const clampedEnd = Math.min(run.end, subEnd);
    if (clampedEnd <= clampedStart) continue;
    sliced.push({
      ...run,
      text: run.text.slice(clampedStart - run.start, clampedEnd - run.start),
      start: clampedStart,
      end: clampedEnd,
    });
  }
  return sliced;
}

export function hasConvertibleMarkdown(text: string): boolean {
  if (!text) return false;
  // Quick pre-check before full parse
  if (
    !text.includes("*") &&
    !text.includes("__") &&
    !text.includes("~~") &&
    !/^[ \t]*([-*]|\d{1,3}\.)[ ]+\S/m.test(text)
  ) {
    return false;
  }
  const res = convertMarkdownToZaloRichText(text);
  return res.styles.length > 0 || res.text !== text;
}

export function buildRichTextBlocks(
  text: string,
  spans?: readonly TextStyleSpanDto[] | null,
): RichTextBlock[] {
  if (!text) return [];
  const { inlineSpans, blockSpans } = splitToPlanes(text, spans);
  const lines = getLineBoundsList(text);
  const blocks: RichTextBlock[] = [];
  let prevLineEnd = -1;

  for (const line of lines) {
    const { lineStart, lineEnd } = line;
    const blockState =
      lineEnd > lineStart ? getBlockStateForLine(blockSpans, line) : emptyBlockState();
    const indentLevel = indentValueToLevel(blockState.indentValue);
    const runs: RichTextInlineRun[] = [];

    if (lineEnd > lineStart) {
      const pointSet = new Set<number>([lineStart, lineEnd]);
      for (const sp of inlineSpans) {
        if (sp.end <= lineStart || sp.start >= lineEnd) continue;
        pointSet.add(Math.max(lineStart, sp.start));
        pointSet.add(Math.min(lineEnd, sp.end));
      }
      const points = Array.from(pointSet).sort((a, b) => a - b);

      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i];
        const b = points[i + 1];
        if (b <= a) continue;
        const st = emptyInlineState();
        for (const sp of inlineSpans) {
          if (sp.start <= a && sp.end >= b) {
            mergeInlineInto(st, sp.state);
          }
        }
        const run: RichTextInlineRun = {
          text: text.slice(a, b),
          start: a,
          end: b,
          bold: st.bold,
          italic: st.italic,
          underline: st.underline,
          strike: st.strike,
          color: st.colorHex ? `#${st.colorHex}` : null,
          fontSizePx: st.fontSizePx !== null ? clampRenderFontSizePx(st.fontSizePx) : null,
        };
        const prev = runs[runs.length - 1];
        if (
          prev &&
          prev.end === run.start &&
          prev.bold === run.bold &&
          prev.italic === run.italic &&
          prev.underline === run.underline &&
          prev.strike === run.strike &&
          prev.color === run.color &&
          prev.fontSizePx === run.fontSizePx
        ) {
          prev.text += run.text;
          prev.end = run.end;
        } else {
          runs.push(run);
        }
      }
    }

    const prevBlock = blocks[blocks.length - 1];
    const prevListBlock =
      prevBlock &&
      (prevBlock.kind === "bullet_list" || prevBlock.kind === "ordered_list") &&
      prevBlock.items.length > 0
        ? prevBlock
        : null;
    const prevBreakHasBr =
      prevLineEnd >= 0 &&
      lineStart > prevLineEnd &&
      blockSpans.some((sp) => sp.state.br && sp.end > prevLineEnd && sp.start < lineStart);
    const compatibleListType =
      blockState.listType === null ||
      (prevListBlock !== null &&
        ((prevListBlock.kind === "bullet_list" && blockState.listType === "lst_1") ||
          (prevListBlock.kind === "ordered_list" && blockState.listType === "lst_2")));

    if (prevListBlock && compatibleListType && (prevBreakHasBr || blockState.br)) {
      const lastItem = prevListBlock.items[prevListBlock.items.length - 1];
      if (!lastItem.continuationLines) {
        lastItem.continuationLines = [];
      }
      lastItem.continuationLines.push({
        lineStart,
        lineEnd,
        runs,
      });
    } else if (blockState.listType === "lst_1" || blockState.listType === "lst_2") {
      const listKind = blockState.listType === "lst_1" ? "bullet_list" : "ordered_list";
      const item: RichTextListItem = {
        lineStart,
        lineEnd,
        indentLevel,
        runs,
      };
      if (prevBlock && prevBlock.kind === listKind) {
        prevBlock.items.push(item);
      } else {
        blocks.push({
          kind: listKind,
          items: [item],
        });
      }
    } else {
      blocks.push({
        kind: "paragraph",
        lineStart,
        lineEnd,
        indentLevel,
        runs,
      });
    }

    prevLineEnd = lineEnd;
  }

  return blocks;
}

/**
 * Returns a CSS color expression that preserves the intended hue while ensuring
 * legible contrast on both dark/accent and light message bubbles via CSS `color-mix`.
 */
export function resolveRichTextColorCss(hexColor: string, isOutgoing = false): string {
  const match = RAW_HEX_RE.exec(hexColor.trim());
  if (!match) return "inherit";
  const hex = match[1].toLowerCase();
  const r = Number.parseInt(hex.slice(0, 2), 16) / 255;
  const g = Number.parseInt(hex.slice(2, 4), 16) / 255;
  const b = Number.parseInt(hex.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;

  const cssHex = `#${hex}`;
  if (lum < 0.12 || lum > 0.82) {
    // Extreme dark (e.g. #000000) or extreme bright (e.g. #ffffff) — blend strongly toward theme foreground
    return `color-mix(in srgb, ${cssHex} 56%, var(--text-primary))`;
  }
  const weight = isOutgoing ? 78 : 84;
  return `color-mix(in srgb, ${cssHex} ${weight}%, var(--text-primary))`;
}
