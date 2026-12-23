import type { OutgoingMention, TextStyleSpanDto } from "../types.ts";

export const LONG_MESSAGE_MAX_UTF16 = 1850;
export const LONG_MESSAGE_WARN_UTF16 = 1500;
export const LONG_MESSAGE_TXT_SUGGEST_UTF16 = 8000;

export interface OutgoingMessageChunk {
  text: string;
  mentions: OutgoingMention[];
  styles: TextStyleSpanDto[];
}

export interface SplitOutgoingMessageInput {
  text: string;
  mentions?: OutgoingMention[];
  styles?: TextStyleSpanDto[];
  maxUtf16?: number;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function avoidSplittingSurrogate(text: string, idx: number, minIdx: number): number {
  if (idx <= minIdx || idx >= text.length) return idx;
  if (isHighSurrogate(text.charCodeAt(idx - 1)) && isLowSurrogate(text.charCodeAt(idx))) {
    return idx - 1 > minIdx ? idx - 1 : idx + 1;
  }
  return idx;
}

function avoidSplittingMention(
  idx: number,
  cursor: number,
  mentions: readonly OutgoingMention[],
): number {
  let candidate = idx;
  for (const m of mentions) {
    if (m.len <= 0) continue;
    const mStart = m.pos;
    const mEnd = m.pos + m.len;
    if (candidate > mStart && candidate < mEnd) {
      if (mStart > cursor) {
        candidate = mStart;
      }
    }
  }
  return candidate;
}

function findSentenceBreak(text: string, minIdx: number, maxEnd: number): number {
  for (let i = maxEnd - 1; i >= minIdx; i -= 1) {
    const ch = text[i];
    if (ch === "。" || ch === "！" || ch === "？") {
      return i + 1;
    }
    if (
      (ch === "." || ch === "!" || ch === "?" || ch === ";") &&
      i + 1 < text.length &&
      /\s/.test(text[i + 1])
    ) {
      return i + 1;
    }
  }
  return -1;
}

function findWhitespaceBreak(text: string, minIdx: number, maxEnd: number): number {
  for (let i = maxEnd - 1; i >= minIdx; i -= 1) {
    const ch = text[i];
    if (ch === " " || ch === "\t") {
      return i;
    }
  }
  return -1;
}

function pickChunkEnd(
  text: string,
  cursor: number,
  limit: number,
  mentions: readonly OutgoingMention[],
): number {
  const maxEnd = Math.min(text.length, cursor + limit);
  if (maxEnd >= text.length) {
    return text.length;
  }
  const minPreferred = cursor + Math.max(1, Math.floor(limit * 0.4));

  const paraBreak = text.lastIndexOf("\n\n", maxEnd - 1);
  if (paraBreak >= minPreferred) {
    const split = avoidSplittingMention(paraBreak + 2, cursor, mentions);
    if (split > cursor) return avoidSplittingSurrogate(text, split, cursor);
  }

  const lineBreak = text.lastIndexOf("\n", maxEnd - 1);
  if (lineBreak >= minPreferred) {
    const split = avoidSplittingMention(lineBreak + 1, cursor, mentions);
    if (split > cursor) return avoidSplittingSurrogate(text, split, cursor);
  }

  const sentenceBreak = findSentenceBreak(text, minPreferred, maxEnd);
  if (sentenceBreak > cursor) {
    const split = avoidSplittingMention(sentenceBreak, cursor, mentions);
    if (split > cursor) return avoidSplittingSurrogate(text, split, cursor);
  }

  const wsBreak = findWhitespaceBreak(text, minPreferred, maxEnd);
  if (wsBreak > cursor) {
    const split = avoidSplittingMention(wsBreak, cursor, mentions);
    if (split > cursor) return avoidSplittingSurrogate(text, split, cursor);
  }

  const safeMentionEnd = avoidSplittingMention(maxEnd, cursor, mentions);
  const finalEnd = safeMentionEnd > cursor ? safeMentionEnd : maxEnd;
  return avoidSplittingSurrogate(text, finalEnd, cursor);
}

function projectMentionsForSlice(
  mentions: readonly OutgoingMention[],
  sliceStart: number,
  sliceEnd: number,
): OutgoingMention[] {
  if (mentions.length === 0) return [];
  const out: OutgoingMention[] = [];
  for (const m of mentions) {
    if (m.len <= 0) continue;
    const mStart = m.pos;
    const mEnd = m.pos + m.len;
    if (mEnd <= sliceStart || mStart >= sliceEnd) continue;
    const clippedStart = Math.max(mStart, sliceStart);
    const clippedEnd = Math.min(mEnd, sliceEnd);
    const newLen = clippedEnd - clippedStart;
    if (newLen > 0) {
      out.push({
        uid: m.uid,
        pos: clippedStart - sliceStart,
        len: newLen,
        type: m.type,
      });
    }
  }
  return out;
}

function projectStylesForSlice(
  styles: readonly TextStyleSpanDto[],
  sliceStart: number,
  sliceEnd: number,
): TextStyleSpanDto[] {
  if (styles.length === 0) return [];
  const out: TextStyleSpanDto[] = [];
  for (const s of styles) {
    if (s.len <= 0) continue;
    const sStart = s.start;
    const sEnd = s.start + s.len;
    if (sEnd <= sliceStart || sStart >= sliceEnd) continue;
    const clippedStart = Math.max(sStart, sliceStart);
    const clippedEnd = Math.min(sEnd, sliceEnd);
    const newLen = clippedEnd - clippedStart;
    if (newLen > 0) {
      out.push({
        start: clippedStart - sliceStart,
        len: newLen,
        st: s.st,
      });
    }
  }
  return out;
}

export function splitOutgoingMessageChunks(
  input: SplitOutgoingMessageInput,
): OutgoingMessageChunk[] {
  const { text } = input;
  const mentions = input.mentions ?? [];
  const styles = input.styles ?? [];
  const limit = Math.max(64, Math.floor(input.maxUtf16 ?? LONG_MESSAGE_MAX_UTF16));

  if (!text.trim()) {
    return [];
  }
  if (text.length <= limit) {
    return [
      {
        text,
        mentions: [...mentions],
        styles: [...styles],
      },
    ];
  }

  const chunks: OutgoingMessageChunk[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    while (cursor < text.length && /\s/.test(text[cursor])) {
      cursor += 1;
    }
    if (cursor >= text.length) break;

    const rawEnd = pickChunkEnd(text, cursor, limit, mentions);
    const safeEnd = rawEnd > cursor ? rawEnd : Math.min(text.length, cursor + limit);
    const rawSlice = text.slice(cursor, safeEnd);
    const trimmedLeadLen = rawSlice.length - rawSlice.trimStart().length;
    const trimmed = rawSlice.trim();
    if (trimmed.length > 0) {
      const sliceStart = cursor + trimmedLeadLen;
      const sliceEnd = sliceStart + trimmed.length;
      chunks.push({
        text: trimmed,
        mentions: projectMentionsForSlice(mentions, sliceStart, sliceEnd),
        styles: projectStylesForSlice(styles, sliceStart, sliceEnd),
      });
    }
    cursor = safeEnd;
  }

  return chunks;
}

export function estimateOutgoingMessageParts(
  text: string,
  maxUtf16 = LONG_MESSAGE_MAX_UTF16,
): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  if (trimmed.length <= maxUtf16) return 1;
  return splitOutgoingMessageChunks({ text: trimmed, maxUtf16 }).length;
}

export function buildLongMessageTextFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "-",
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join("");
  return `teza-message-${stamp}.txt`;
}
