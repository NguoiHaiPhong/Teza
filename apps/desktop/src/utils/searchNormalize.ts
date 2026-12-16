const HANGUL_SYLLABLE_START = 0xac00;
const HANGUL_SYLLABLE_END = 0xd7a3;
const HANGUL_L_JAMO_START = 0x1100;
const HANGUL_L_JAMO_END = 0x1112;
const HANGUL_CHOSEONG_STRIDE = 21 * 28;

const KOREAN_CHOSEONG = [
  "ㄱ",
  "ㄲ",
  "ㄴ",
  "ㄷ",
  "ㄸ",
  "ㄹ",
  "ㅁ",
  "ㅂ",
  "ㅃ",
  "ㅅ",
  "ㅆ",
  "ㅇ",
  "ㅈ",
  "ㅉ",
  "ㅊ",
  "ㅋ",
  "ㅌ",
  "ㅍ",
  "ㅎ",
] as const;

const KOREAN_CHOSEONG_SET = new Set<string>(KOREAN_CHOSEONG);

const LATIN_ACCENT_OR_COMBINING_RE = /[\u00C0-\u024F\u1E00-\u1EFF\u0300-\u036F]+/g;

export interface ImeKeyEventLike {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

export function normalizeForSearch(input: string): string {
  if (!input) return "";
  const nfc = input.normalize("NFC");
  return nfc
    .replace(LATIN_ACCENT_OR_COMBINING_RE, (segment) =>
      segment.normalize("NFD").replace(/[\u0300-\u036F]/g, ""),
    )
    .replace(/[đĐðÐ]/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function extractKoreanChoseong(input: string): string {
  if (!input) return "";
  const nfc = input.normalize("NFC");
  let out = "";
  for (const ch of nfc) {
    const code = ch.codePointAt(0);
    if (code === undefined) continue;
    if (code >= HANGUL_SYLLABLE_START && code <= HANGUL_SYLLABLE_END) {
      const choIdx = Math.floor((code - HANGUL_SYLLABLE_START) / HANGUL_CHOSEONG_STRIDE);
      out += KOREAN_CHOSEONG[choIdx];
    } else if (code >= HANGUL_L_JAMO_START && code <= HANGUL_L_JAMO_END) {
      out += KOREAN_CHOSEONG[code - HANGUL_L_JAMO_START];
    } else {
      out += ch;
    }
  }
  return out;
}

export function isKoreanChoseongQuery(input: string): boolean {
  if (!input) return false;
  let hasChoseong = false;
  for (const ch of input) {
    if (/\s/.test(ch)) continue;
    if (!KOREAN_CHOSEONG_SET.has(ch)) return false;
    hasChoseong = true;
  }
  return hasChoseong;
}

function compactForSubstringSearch(normText: string): string {
  return normText.replace(/[\s\-_.,/\\|()[\]{}:;'"+!?@#$%^&*~`]+/g, "");
}

function extractInitials(normText: string): string {
  const words = normText.split(/[\s\-_.,/\\|()[\]{}]+/).filter(Boolean);
  let out = "";
  for (const w of words) {
    const first = w[0];
    if (first) out += first;
  }
  return out;
}

export function matchesSearchQuery(haystack: string, rawQuery: string): boolean {
  const normQuery = normalizeForSearch(rawQuery).trim();
  if (!normQuery) return true;

  const tokens = normQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const normHaystack = normalizeForSearch(haystack);
  let compactHaystack: string | null = null;
  let initialsHaystack: string | null = null;
  let choseongHaystack: string | null = null;

  for (const token of tokens) {
    if (normHaystack.includes(token)) {
      continue;
    }
    const compactToken = compactForSubstringSearch(token);
    if (compactToken.length >= 2) {
      if (compactHaystack === null) {
        compactHaystack = compactForSubstringSearch(normHaystack);
      }
      if (compactHaystack.includes(compactToken)) {
        continue;
      }
      if (compactToken.length >= 2 && compactToken.length <= 8 && /^[a-z0-9]+$/.test(compactToken)) {
        if (initialsHaystack === null) {
          initialsHaystack = extractInitials(normHaystack);
        }
        if (initialsHaystack.includes(compactToken)) {
          continue;
        }
      }
    }
    if (isKoreanChoseongQuery(token)) {
      if (choseongHaystack === null) {
        choseongHaystack = extractKoreanChoseong(haystack.normalize("NFC"));
      }
      if (choseongHaystack.includes(token)) {
        continue;
      }
    }
    return false;
  }
  return true;
}

export function scoreSearchMatch(title: string, rawQuery: string): number {
  const normQuery = normalizeForSearch(rawQuery).trim();
  if (!normQuery) return 0;
  const normTitle = normalizeForSearch(title);
  if (!normTitle) return 0;
  if (normTitle === normQuery) return 100;
  if (normTitle.startsWith(normQuery)) return 80;
  if (
    normTitle.includes(` ${normQuery}`) ||
    normTitle.includes(`-${normQuery}`) ||
    normTitle.includes(`_${normQuery}`) ||
    normTitle.includes(`.${normQuery}`)
  ) {
    return 65;
  }
  if (normTitle.includes(normQuery)) return 50;
  const compactQuery = compactForSubstringSearch(normQuery);
  if (compactQuery.length >= 2 && compactForSubstringSearch(normTitle).includes(compactQuery)) {
    return 35;
  }
  if (matchesSearchQuery(title, rawQuery)) return 20;
  return 0;
}

export interface ThreadSearchRankEntry {
  id: string;
  score: number;
  titleMatched: boolean;
  lastTs?: number;
  isHidden?: boolean;
  isPinned?: boolean;
  originalIndex?: number;
}

export function normalizeSearchEpochMs(ts?: number | null): number {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return 0;
  return ts > 1e12 ? ts : ts * 1000;
}

export function compareThreadSearchRank(
  a: ThreadSearchRankEntry,
  b: ThreadSearchRankEntry,
): number {
  if (a.titleMatched !== b.titleMatched) {
    return a.titleMatched ? -1 : 1;
  }
  const hiddenDiff = (a.isHidden ? 1 : 0) - (b.isHidden ? 1 : 0);
  if (hiddenDiff !== 0) return hiddenDiff;

  const tsDiff = normalizeSearchEpochMs(b.lastTs) - normalizeSearchEpochMs(a.lastTs);
  if (tsDiff !== 0) return tsDiff;

  if (b.score !== a.score) return b.score - a.score;

  const pinDiff = (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0);
  if (pinDiff !== 0) return pinDiff;

  if (
    a.originalIndex !== undefined &&
    b.originalIndex !== undefined &&
    a.originalIndex !== b.originalIndex
  ) {
    return a.originalIndex - b.originalIndex;
  }
  return a.id.localeCompare(b.id);
}

export function filterThreadsBySearchQuery<
  T extends { id: string; title: string; last_ts?: number; is_hidden?: boolean; is_pinned?: boolean },
>(
  threads: readonly T[],
  rawQuery: string,
  limit?: number,
): T[] {
  const q = rawQuery.trim();
  if (!q) {
    return limit !== undefined ? threads.slice(0, limit) : [...threads];
  }
  const scored: Array<{ item: T; rank: ThreadSearchRankEntry }> = [];
  for (let i = 0; i < threads.length; i += 1) {
    const t = threads[i];
    if (!matchesSearchQuery(`${t.title ?? ""}\n${t.id ?? ""}`, q)) continue;
    scored.push({
      item: t,
      rank: {
        id: t.id,
        score: scoreSearchMatch(t.title ?? "", q),
        titleMatched: true,
        lastTs: t.last_ts,
        isHidden: t.is_hidden,
        isPinned: t.is_pinned,
        originalIndex: i,
      },
    });
  }
  scored.sort((a, b) => compareThreadSearchRank(a.rank, b.rank));
  const ordered = scored.map((entry) => entry.item);
  return limit !== undefined ? ordered.slice(0, limit) : ordered;
}

export function isImeComposingEvent(e: ImeKeyEventLike | null | undefined): boolean {
  if (!e) return false;
  return Boolean(
    e.isComposing ||
      e.nativeEvent?.isComposing ||
      e.keyCode === 229 ||
      e.nativeEvent?.keyCode === 229,
  );
}

export function looksLikeInternationalPhoneQuery(query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;
  const cleaned = trimmed.replace(/[\s\-().\t]/g, "");
  if (/^\+[1-9]\d{6,14}$/.test(cleaned)) {
    return true;
  }
  return /^(?:84\d{8,10}|82\d{8,11}|0\d{8,10}|[1-9]\d{8})$/.test(cleaned);
}
