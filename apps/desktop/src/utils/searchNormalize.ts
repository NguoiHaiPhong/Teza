const HANGUL_SYLLABLE_START = 0xac00;
const HANGUL_SYLLABLE_END = 0xd7a3;
const HANGUL_L_JAMO_START = 0x1100;
const HANGUL_L_JAMO_END = 0x1112;
const HANGUL_CHOSEONG_STRIDE = 21 * 28; // 588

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

// Matches only precomposed Latin-1 / Latin Extended letters and Latin combining diacritics,
// deliberately excluding Hangul, CJK, and Kana so `.normalize("NFD")` NEVER decomposes them.
const LATIN_ACCENT_OR_COMBINING_RE = /[\u00C0-\u024F\u1E00-\u1EFF\u0300-\u036F]+/g;

export interface ImeKeyEventLike {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

/**
 * Normalizes text for accent-insensitive search while keeping Hangul syllables in NFC.
 *
 * 1. Composes decomposed Hangul Jamo (NFD -> NFC) first via `.normalize("NFC")`.
 * 2. Strips diacritics ONLY on Latin/Vietnamese characters and Latin combining marks.
 * 3. Maps `đ`/`Đ` (and visually identical `ð`/`Ð`) to `d`, lowercases, and collapses whitespace.
 */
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

/**
 * Extracts Korean compatibility initial consonants (Choseong) from Hangul syllables
 * (after composing NFD Jamo to NFC), preserving non-Hangul characters in place.
 */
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

/**
 * Returns `true` when `input` contains at least one non-whitespace character and
 * every non-whitespace character is a Korean compatibility Choseong consonant.
 */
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

/**
 * Multi-token Unicode `%%` (contains / substring) search matcher supporting:
 * - Accent-insensitive Vietnamese/Latin multi-token substring matching (`"Nguyễn Văn Minh"` matches `"van minh"`, `"minh"`, `"yen"`)
 * - Compact space/punctuation-stripped substring matching (`"Nguyễn Văn Minh"` matches `"vanminh"`, `"nguyenvan"`, `"0987 654"` matches `"0987654"`)
 * - Initials matching (`"Nguyễn Văn An"` matches `"nva"`)
 * - NFC-safe Korean Hangul substring matching (`"김민수 부장님"` matches `"부장"`, NFD matches NFC)
 * - Korean Choseong initial-consonant search (`"김민수"` matches `"ㄱㅁㅅ"`, `"회의실"` matches `"ㅎㅇ"`)
 */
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

/**
 * Ranks how strongly `title` matches `rawQuery` (higher is better; `0` = no match on title):
 * - 100: exact match
 * - 80: starts with full query
 * - 65: word-boundary prefix match (`"An"` in `"Nguyễn An"`)
 * - 50: direct substring (`%%`) match
 * - 35: compact space-stripped substring (`"minhanh"` in `"Minh Anh"`)
 * - 20: initials (`"nva"` in `"Nguyễn Văn An"`) or Choseong match
 */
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

/**
 * Ranks thread search results by most recent interaction first (`lastTs` descending) while
 * keeping title/alias/id matches above preview-only matches and visible threads above locked
 * hidden threads. Match relevance score and pin status serve as tiebreakers when timestamps match.
 */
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

/**
 * Filters thread/recipient picker items using diacritic-insensitive Vietnamese/Latin `%%`
 * and Korean Hangul/Choseong search against `title` and `id`, ranked by most recent
 * interaction (`last_ts` descending) first and title match strength as tiebreaker, applying
 * any optional result cap *after* filtering & ranking so deep matches are never hidden.
 */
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

/**
 * Detects an active IME composition key event (Korean/Japanese/Chinese/Vietnamese IME),
 * covering both React `SyntheticEvent` (`nativeEvent.isComposing`) and WebKit/Chromium
 * `keyCode === 229` during composition commit.
 */
export function isImeComposingEvent(e: ImeKeyEventLike | null | undefined): boolean {
  if (!e) return false;
  return Boolean(
    e.isComposing ||
      e.nativeEvent?.isComposing ||
      e.keyCode === 229 ||
      e.nativeEvent?.keyCode === 229,
  );
}

/**
 * Returns `true` when `query` looks like a Vietnamese (`+84...`, `0...`, 9-digit local),
 * Korean (`+82...`, `82...`, `010-...`, `02-...`), or general E.164 (`+<7..15 digits>`)
 * phone number query.
 */
export function looksLikeInternationalPhoneQuery(query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;
  const cleaned = trimmed.replace(/[\s\-().\t]/g, "");
  if (/^\+[1-9]\d{6,14}$/.test(cleaned)) {
    return true;
  }
  return /^(?:84\d{8,10}|82\d{8,11}|0\d{8,10}|[1-9]\d{8})$/.test(cleaned);
}
