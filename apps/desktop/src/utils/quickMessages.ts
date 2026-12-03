import type { QuickMessageItemDto } from "../types.ts";
import { matchesSearchQuery, normalizeForSearch, scoreSearchMatch } from "./searchNormalize.ts";

export { TTL_PRESETS, formatTtlLabel, formatTtlRemaining, type TtlLang, type TtlPresetMs } from "./ttl.ts";

export const MAX_QUICK_MESSAGES = 50;
export const MAX_QUICK_MESSAGE_KEYWORD_LEN = 20;
export const MAX_QUICK_MESSAGE_TITLE_LEN = 2800;

export interface SlashQueryMatch {
  active: true;
  query: string;
  startIndex: number;
  endIndex: number;
}

export type QuickMessageValidationResult =
  | { ok: true; keyword: string; title: string }
  | {
      ok: false;
      reason:
        | "empty_keyword"
        | "keyword_too_long"
        | "keyword_has_space"
        | "empty_body"
        | "body_too_long";
    };

/**
 * Detects an active `/shortcut` quick-message trigger at the start of the draft
 * or start of the current line (immediately after `\n`), when the caret is inside
 * the `/keyword` token with no whitespace or secondary `/` between `/` and caret.
 */
export function detectSlashQuery(text: string, caretPos: number): SlashQueryMatch | null {
  if (!text || caretPos <= 0) return null;
  const boundedCaret = Math.max(0, Math.min(caretPos, text.length));
  const lineStart = text.lastIndexOf("\n", boundedCaret - 1) + 1;
  if (boundedCaret <= lineStart) return null;
  if (text[lineStart] !== "/") return null;

  const rawBeforeCaret = text.slice(lineStart + 1, boundedCaret);
  if (/\s/.test(rawBeforeCaret)) return null;
  if (rawBeforeCaret.includes("/")) return null;
  if (rawBeforeCaret.normalize("NFC").length > 40) return null;

  let endIndex = boundedCaret;
  while (endIndex < text.length && !/\s/.test(text[endIndex])) {
    endIndex += 1;
  }

  return {
    active: true,
    query: rawBeforeCaret,
    startIndex: lineStart,
    endIndex,
  };
}

/**
 * Normalizes a quick message keyword by trimming whitespace and stripping leading `/`.
 */
export function normalizeQuickMessageKeyword(raw: string): string {
  return (raw || "").trim().replace(/^\/+/, "").trim();
}

export function validateQuickMessageInput(
  rawKeyword: string,
  rawTitle: string,
  hasMedia: boolean,
): QuickMessageValidationResult {
  const keyword = normalizeQuickMessageKeyword(rawKeyword);
  const title = (rawTitle || "").trim();

  if (!keyword) {
    return { ok: false, reason: "empty_keyword" };
  }
  if (/\s/.test(keyword)) {
    return { ok: false, reason: "keyword_has_space" };
  }
  if ([...keyword].length > MAX_QUICK_MESSAGE_KEYWORD_LEN) {
    return { ok: false, reason: "keyword_too_long" };
  }
  if (!title && !hasMedia) {
    return { ok: false, reason: "empty_body" };
  }
  if (title.length > MAX_QUICK_MESSAGE_TITLE_LEN) {
    return { ok: false, reason: "body_too_long" };
  }
  return { ok: true, keyword, title };
}

/**
 * Accent-insensitive `%%` substring search across quick messages (`keyword` and `title`),
 * ranking exact `keyword` > prefix `keyword` > substring `keyword` > `title` matches.
 */
export function filterQuickMessages(
  items: readonly QuickMessageItemDto[],
  rawQuery: string,
): QuickMessageItemDto[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const cleanedQuery = (rawQuery || "").trim().replace(/^\/+/, "").trim();
  if (!cleanedQuery) {
    return [...items];
  }

  const normQuery = normalizeForSearch(cleanedQuery);
  if (!normQuery) {
    return [...items];
  }

  const scored: Array<{ item: QuickMessageItemDto; rank: number; idx: number }> = [];

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const kw = item.keyword || "";
    const title = item.title || "";
    const normKw = normalizeForSearch(kw);

    let rank = 0;
    if (normKw === normQuery) {
      rank = 4000;
    } else if (normKw.startsWith(normQuery)) {
      rank = 3000 + scoreSearchMatch(kw, cleanedQuery);
    } else if (matchesSearchQuery(kw, cleanedQuery)) {
      rank = 2000 + scoreSearchMatch(kw, cleanedQuery);
    } else if (matchesSearchQuery(title, cleanedQuery)) {
      rank = 1000 + scoreSearchMatch(title, cleanedQuery);
    } else if (matchesSearchQuery(`${kw} ${title}`, cleanedQuery)) {
      rank = 500;
    }

    if (rank > 0) {
      scored.push({ item, rank, idx: i });
    }
  }

  scored.sort((a, b) => (b.rank !== a.rank ? b.rank - a.rank : a.idx - b.idx));
  return scored.map((entry) => entry.item);
}

/**
 * Returns the best preview/send image URL for a quick message item, if any.
 */
export function getQuickMessageImageUrl(item: QuickMessageItemDto): string | null {
  if (!item?.media_items || item.media_items.length === 0) return null;
  for (const m of item.media_items) {
    const candidate = (
      m.hd_url ||
      m.normal_url ||
      m.raw_url ||
      m.thumb_url ||
      m.preview_thumb ||
      ""
    ).trim();
    if (candidate) return candidate;
  }
  return null;
}

/**
 * Returns the best compact thumbnail URL for quick message lists/popovers.
 */
export function getQuickMessageThumbUrl(item: QuickMessageItemDto): string | null {
  if (!item?.media_items || item.media_items.length === 0) return null;
  for (const m of item.media_items) {
    const candidate = (
      m.thumb_url ||
      m.preview_thumb ||
      m.normal_url ||
      m.hd_url ||
      m.raw_url ||
      ""
    ).trim();
    if (candidate) return candidate;
  }
  return null;
}

/**
 * Replaces the matched `/query` token in `draft` with the selected template text
 * and returns the updated draft + caret position.
 */
export function applyQuickMessageSelection(
  draft: string,
  match: SlashQueryMatch,
  itemTitle: string,
): { text: string; caretPos: number } {
  const safeStart = Math.max(0, Math.min(match.startIndex, draft.length));
  const safeEnd = Math.max(safeStart, Math.min(match.endIndex, draft.length));
  const replacement = itemTitle || "";
  const text = `${draft.slice(0, safeStart)}${replacement}${draft.slice(safeEnd)}`;
  const caretPos = safeStart + replacement.length;
  return { text, caretPos };
}
