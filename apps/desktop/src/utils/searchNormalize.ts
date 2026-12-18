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

interface IndexedSearchField {
  raw: string;
  norm: string;
  compact: string | null;
  initials: string | null;
  choseong: string | null;
}

interface IndexedThreadFields {
  title: string;
  alias: string;
  originalName: string;
  fields: IndexedSearchField[];
}

const threadSearchIndexCache = new WeakMap<object, IndexedThreadFields>();

function makeIndexedField(raw: string): IndexedSearchField {
  return {
    raw,
    norm: normalizeForSearch(raw),
    compact: null,
    initials: null,
    choseong: null,
  };
}

function scoreIndexedField(
  field: IndexedSearchField,
  normQuery: string,
  compactQuery: string,
  tokens: string[],
  compactTokens: string[],
  choseongTokens: boolean[],
): number {
  const normTitle = field.norm;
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
  if (compactQuery.length >= 2) {
    if (field.compact === null) {
      field.compact = compactForSubstringSearch(normTitle);
    }
    if (field.compact.includes(compactQuery)) return 35;
  }
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (normTitle.includes(token)) continue;
    const compactToken = compactTokens[i];
    if (compactToken.length >= 2) {
      if (field.compact === null) {
        field.compact = compactForSubstringSearch(normTitle);
      }
      if (field.compact.includes(compactToken)) continue;
      if (compactToken.length <= 8 && /^[a-z0-9]+$/.test(compactToken)) {
        if (field.initials === null) {
          field.initials = extractInitials(normTitle);
        }
        if (field.initials.includes(compactToken)) continue;
      }
    }
    if (choseongTokens[i]) {
      if (field.choseong === null) {
        field.choseong = extractKoreanChoseong(field.raw.normalize("NFC"));
      }
      if (field.choseong.includes(token)) continue;
    }
    return 0;
  }
  return 20;
}

export function createThreadTitleScorer<
  T extends { title?: string; alias?: string; original_name?: string },
>(rawQuery: string, buildHaystack: (thread: T) => string): (thread: T) => number {
  const normQuery = normalizeForSearch(rawQuery).trim();
  if (!normQuery) return () => 0;
  const compactQuery = compactForSubstringSearch(normQuery);
  const tokens = normQuery.split(/\s+/).filter(Boolean);
  const compactTokens = tokens.map(compactForSubstringSearch);
  const choseongTokens = tokens.map(isKoreanChoseongQuery);

  return (thread: T): number => {
    const title = thread.title || "";
    const alias = thread.alias || "";
    const originalName = thread.original_name || "";
    let entry = threadSearchIndexCache.get(thread);
    if (
      !entry ||
      entry.title !== title ||
      entry.alias !== alias ||
      entry.originalName !== originalName
    ) {
      const fields: IndexedSearchField[] = [makeIndexedField(title)];
      if (alias) fields.push(makeIndexedField(alias));
      if (originalName) fields.push(makeIndexedField(originalName));
      const haystack = buildHaystack(thread);
      if (haystack && haystack !== title) {
        fields.push(makeIndexedField(haystack));
      }
      entry = { title, alias, originalName, fields };
      threadSearchIndexCache.set(thread, entry);
    }
    let best = 0;
    for (const field of entry.fields) {
      const score = scoreIndexedField(
        field,
        normQuery,
        compactQuery,
        tokens,
        compactTokens,
        choseongTokens,
      );
      if (score > best) {
        best = score;
        if (best === 100) break;
      }
    }
    return best;
  };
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

export interface HighlightedSearchSnippet {
  before: string;
  match: string;
  after: string;
}

function foldCharForSearch(ch: string): string {
  if (ch === "đ" || ch === "Đ" || ch === "ð" || ch === "Ð") return "d";
  if (/[\u00C0-\u024F\u1E00-\u1EFF\u0300-\u036F]/.test(ch)) {
    return ch.normalize("NFD").replace(/[\u0300-\u036F]/g, "").toLowerCase();
  }
  return ch.toLowerCase();
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function locateContiguousSpan(
  cleanedText: string,
  rawQuery: string,
): { start: number; end: number } | null {
  const cleanedQuery = rawQuery.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!cleanedText || !cleanedQuery) return null;

  if (isKoreanChoseongQuery(cleanedQuery)) {
    const queryChoseong = cleanedQuery.replace(/\s+/g, " ");
    let choseongText = "";
    const starts: number[] = [];
    const ends: number[] = [];
    for (let i = 0; i < cleanedText.length; ) {
      const cp = cleanedText.codePointAt(i);
      if (cp === undefined) break;
      const step = cp > 0xffff ? 2 : 1;
      const ch = cleanedText.slice(i, i + step);
      const mapped = extractKoreanChoseong(ch);
      for (let j = 0; j < mapped.length; j += 1) {
        choseongText += mapped[j];
        starts.push(i);
        ends.push(i + step);
      }
      i += step;
    }
    const idx = choseongText.indexOf(queryChoseong);
    if (idx >= 0 && idx + queryChoseong.length <= ends.length) {
      return {
        start: starts[idx],
        end: ends[idx + queryChoseong.length - 1],
      };
    }
    return null;
  }

  let lowerAccented = "";
  const accentedStarts: number[] = [];
  const accentedEnds: number[] = [];
  let folded = "";
  const foldedStarts: number[] = [];
  const foldedEnds: number[] = [];

  for (let i = 0; i < cleanedText.length; ) {
    const cp = cleanedText.codePointAt(i);
    if (cp === undefined) break;
    const step = cp > 0xffff ? 2 : 1;
    const ch = cleanedText.slice(i, i + step);
    const low = ch.toLowerCase();
    for (let j = 0; j < low.length; j += 1) {
      lowerAccented += low[j];
      accentedStarts.push(i);
      accentedEnds.push(i + step);
    }
    const f = foldCharForSearch(ch);
    for (let j = 0; j < f.length; j += 1) {
      folded += f[j];
      foldedStarts.push(i);
      foldedEnds.push(i + step);
    }
    i += step;
  }

  const queryLowerAccented = cleanedQuery.toLowerCase();
  const queryFolded = normalizeForSearch(cleanedQuery);
  if (!queryFolded) return null;

  if (queryLowerAccented !== queryFolded) {
    const exactIdx = lowerAccented.indexOf(queryLowerAccented);
    if (exactIdx >= 0 && exactIdx + queryLowerAccented.length <= accentedEnds.length) {
      return {
        start: accentedStarts[exactIdx],
        end: accentedEnds[exactIdx + queryLowerAccented.length - 1],
      };
    }
  }

  const foldedIdx = folded.indexOf(queryFolded);
  if (foldedIdx >= 0 && foldedIdx + queryFolded.length <= foldedEnds.length) {
    return {
      start: foldedStarts[foldedIdx],
      end: foldedEnds[foldedIdx + queryFolded.length - 1],
    };
  }

  const tokens = queryFolded.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2) {
    const pattern = tokens.map(escapeRegExpLiteral).join("[\\s,.;:!?/\\\\|()\\[\\]{}\"'\\-]+");
    const m = new RegExp(pattern).exec(folded);
    if (m && m[0].length > 0 && m.index + m[0].length <= foldedEnds.length) {
      return {
        start: foldedStarts[m.index],
        end: foldedEnds[m.index + m[0].length - 1],
      };
    }
  }

  return null;
}

export function matchesContiguousSearchPhrase(haystack: string, rawQuery: string): boolean {
  const q = rawQuery.trim();
  if (!q) return true;
  const cleaned = haystack.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!cleaned) return false;
  return locateContiguousSpan(cleaned, q) !== null;
}

export function buildHighlightedSearchSnippet(
  text: string,
  rawQuery: string,
  maxChars = 96,
): HighlightedSearchSnippet | null {
  const cleaned = text.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  const span = locateContiguousSpan(cleaned, rawQuery);
  if (!span) return null;

  const { start, end } = span;
  const safeMax = Math.max(24, maxChars);

  if (cleaned.length <= safeMax) {
    return {
      before: cleaned.slice(0, start),
      match: cleaned.slice(start, end),
      after: cleaned.slice(end),
    };
  }

  const matchLen = end - start;
  const leadBudget = Math.max(14, Math.floor((safeMax - Math.min(matchLen, safeMax - 20)) * 0.35));
  let winStart = start <= leadBudget ? 0 : Math.max(0, start - leadBudget);
  let winEnd = Math.min(cleaned.length, winStart + safeMax);

  if (winEnd === cleaned.length) {
    winStart = Math.max(0, cleaned.length - safeMax);
  }
  if (winStart > start) {
    winStart = start;
    winEnd = Math.min(cleaned.length, winStart + safeMax);
  }
  if (winEnd < end) {
    winEnd = Math.min(cleaned.length, end);
  }

  if (winStart > 0) {
    const spaceAfter = cleaned.indexOf(" ", winStart);
    if (spaceAfter > winStart && spaceAfter <= winStart + 12 && spaceAfter + 1 <= start) {
      winStart = spaceAfter + 1;
    }
  }

  if (winEnd < cleaned.length) {
    const spaceBefore = cleaned.lastIndexOf(" ", winEnd);
    if (spaceBefore < winEnd && spaceBefore >= winEnd - 12 && spaceBefore >= end) {
      winEnd = spaceBefore;
    }
  }

  return {
    before: `${winStart > 0 ? "…" : ""}${cleaned.slice(winStart, start)}`,
    match: cleaned.slice(start, end),
    after: `${cleaned.slice(end, winEnd)}${winEnd < cleaned.length ? "…" : ""}`,
  };
}
