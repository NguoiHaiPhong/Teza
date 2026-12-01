import {
  extractCompletedMentionSpans,
  type CompletedMentionSpan,
  type MentionCandidate,
} from "./mentions.ts";

export type DraftTranslateEngine = "deepl" | "ai";
export type ResolvedDraftTranslateEngine = DraftTranslateEngine | "none";
export type DraftTranslateTone = "natural" | "polite";

export interface DraftTranslationResultDto {
  translated_text: string;
  detected_source_lang: string | null;
  provider: string;
}

export interface DraftTranslateLangOption {
  code: string;
  label: string;
  shortLabel: string;
}

export const DRAFT_TRANSLATE_LANG_OPTIONS: ReadonlyArray<DraftTranslateLangOption> = [
  { code: "EN", label: "English (EN)", shortLabel: "EN" },
  { code: "KO", label: "한국어 (KO)", shortLabel: "KO" },
  { code: "JA", label: "日本語 (JA)", shortLabel: "JA" },
  { code: "ZH", label: "中文 (ZH)", shortLabel: "ZH" },
  { code: "VI", label: "Tiếng Việt (VI)", shortLabel: "VI" },
  { code: "FR", label: "Français (FR)", shortLabel: "FR" },
  { code: "DE", label: "Deutsch (DE)", shortLabel: "DE" },
  { code: "RU", label: "Русский (RU)", shortLabel: "RU" },
  { code: "TH", label: "ภาษาไทย (TH)", shortLabel: "TH" },
  { code: "ID", label: "Bahasa Indonesia (ID)", shortLabel: "ID" },
];

export const OUTGOING_TRANSLATE_LANG_STORAGE_KEY = "teza.outgoingTranslateLangByThread";
export const MAX_DRAFT_TRANSLATE_CHARS = 4000;
const MAX_STORED_THREAD_LANGS = 500;

export interface ProtectedDraftToken {
  placeholder: string;
  index: number;
  kind: "mention" | "url";
  original: string;
  mention?: CompletedMentionSpan;
}

export interface ProtectDraftTokensResult {
  protectedText: string;
  tokens: ProtectedDraftToken[];
}

export interface RestoreDraftTokensResult {
  text: string;
  mentions: CompletedMentionSpan[];
  droppedMentionsRestored: number;
  droppedUrlsRestored: number;
}

interface CandidateSpan {
  start: number;
  end: number;
  kind: "mention" | "url";
  original: string;
  mention?: CompletedMentionSpan;
}

const URL_SCAN_RE = /https?:\/\/[^\s<>"'`]+/gi;
const PLACEHOLDER_MATCH_RE =
  /(?:[\[［【]\s*[\[［【]\s*TZ\s*(\d+)\s*[\]］】]\s*[\]］】]|[\[［【]\s*TZ\s*(\d+)\s*[\]］】])/gi;
const ALLOWED_BEFORE_AT_RE = /[\s([{"',;:]/u;
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function trimUrlTrailingPunctuation(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (ch === "." || ch === "," || ch === ";" || ch === ":" || ch === "!" || ch === "?") {
      end -= 1;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      const open = ch === ")" ? "(" : ch === "]" ? "[" : "{";
      const slice = raw.slice(0, end);
      let openCount = 0;
      let closeCount = 0;
      for (let i = 0; i < slice.length; i += 1) {
        if (slice[i] === open) openCount += 1;
        else if (slice[i] === ch) closeCount += 1;
      }
      if (closeCount > openCount) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return raw.slice(0, end);
}

function allocatePlaceholderIndex(textUpper: string, startIndex: number): number {
  let idx = startIndex;
  while (textUpper.includes(`TZ${idx}`)) {
    idx += 1;
  }
  return idx;
}

/**
 * Replaces completed `@mention` spans and `http(s)://...` URLs with opaque,
 * translator-safe placeholders (`[[TZ0]]`, `[[TZ1]]`, ...) so DeepL and AI models
 * never translate display names, corrupt URLs, or lose mention structure.
 *
 * Trailing spaces on `CompletedMentionSpan.text` (e.g. `"@Đào Nụ "`) are left outside
 * the placeholder so the surrounding sentence keeps natural word spacing.
 */
export function protectDraftTokens(
  text: string,
  mentions: ReadonlyArray<CompletedMentionSpan> = [],
): ProtectDraftTokensResult {
  if (!text) {
    return { protectedText: "", tokens: [] };
  }

  const candidates: CandidateSpan[] = [];

  for (const span of mentions) {
    if (!span || typeof span.start !== "number" || typeof span.text !== "string") continue;
    const cleanMention = span.text.replace(/[ \t]+$/g, "");
    if (!cleanMention.startsWith("@") || cleanMention.length < 2) continue;
    const start = span.start;
    const end = start + cleanMention.length;
    if (start < 0 || end > text.length) continue;
    if (text.slice(start, end) !== cleanMention) continue;
    candidates.push({
      start,
      end,
      kind: "mention",
      original: cleanMention,
      mention: {
        start,
        text: cleanMention,
        ...(span.userId ? { userId: span.userId } : {}),
        ...(span.isAll ? { isAll: true } : {}),
      },
    });
  }

  URL_SCAN_RE.lastIndex = 0;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = URL_SCAN_RE.exec(text)) !== null) {
    const cleaned = trimUrlTrailingPunctuation(urlMatch[0]);
    if (cleaned.length <= "http://".length) continue;
    candidates.push({
      start: urlMatch.index,
      end: urlMatch.index + cleaned.length,
      kind: "url",
      original: cleaned,
    });
  }

  if (candidates.length === 0) {
    return { protectedText: text, tokens: [] };
  }

  // Sort by start offset asc, mentions before URLs, longest match first.
  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.kind !== b.kind) return a.kind === "mention" ? -1 : 1;
    return b.end - a.end;
  });

  const accepted: CandidateSpan[] = [];
  let lastEnd = 0;
  for (const cand of candidates) {
    if (cand.start < lastEnd) continue;
    accepted.push(cand);
    lastEnd = cand.end;
  }

  const textUpper = text.toUpperCase();
  const tokens: ProtectedDraftToken[] = [];
  let protectedText = "";
  let cursor = 0;
  let nextIndex = 0;

  for (const span of accepted) {
    if (span.start > cursor) {
      protectedText += text.slice(cursor, span.start);
    }
    const idx = allocatePlaceholderIndex(textUpper, nextIndex);
    nextIndex = idx + 1;
    const placeholder = `[[TZ${idx}]]`;
    protectedText += placeholder;
    tokens.push({
      placeholder,
      index: idx,
      kind: span.kind,
      original: span.original,
      ...(span.mention ? { mention: span.mention } : {}),
    });
    cursor = span.end;
  }

  if (cursor < text.length) {
    protectedText += text.slice(cursor);
  }

  return { protectedText, tokens };
}

/**
 * Restores `[[TZ<n>]]` placeholders back to exact original `@mention` and URL strings,
 * tolerating translator-added whitespace, casing changes, or CJK fullwidth brackets.
 *
 * Also enforces word-boundary spacing around restored `@mention`s and URLs (critical
 * when translating Vietnamese into agglutinative/particle languages like Korean or
 * Japanese) and re-prepends any `@mention` dropped by the translator so mentions are
 * never lost.
 */
export function restoreDraftTokensDetailed(
  translated: string,
  tokens: ReadonlyArray<ProtectedDraftToken>,
): RestoreDraftTokensResult {
  if (!tokens || tokens.length === 0) {
    return {
      text: translated,
      mentions: [],
      droppedMentionsRestored: 0,
      droppedUrlsRestored: 0,
    };
  }

  const byIndex = new Map<number, ProtectedDraftToken>();
  for (const tok of tokens) {
    byIndex.set(tok.index, tok);
  }

  const restoredIndices = new Set<number>();
  const restoredMentions: CompletedMentionSpan[] = [];
  let out = "";
  let cursor = 0;

  PLACEHOLDER_MATCH_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PLACEHOLDER_MATCH_RE.exec(translated)) !== null) {
    const rawNum = match[1] ?? match[2];
    const idx = Number.parseInt(rawNum, 10);
    const token = byIndex.get(idx);
    if (!token) {
      continue;
    }

    const matchStart = match.index;
    const matchEnd = matchStart + match[0].length;
    if (matchStart > cursor) {
      out += translated.slice(cursor, matchStart);
    }

    const prevChar = out.length > 0 ? out[out.length - 1] : "";
    const nextChar = matchEnd < translated.length ? translated[matchEnd] : "";

    let needLeadingSpace = false;
    let needTrailingSpace = false;

    if (token.kind === "mention") {
      if (prevChar && !ALLOWED_BEFORE_AT_RE.test(prevChar)) {
        needLeadingSpace = true;
      }
      if (nextChar && WORD_CHAR_RE.test(nextChar)) {
        needTrailingSpace = true;
      }
    } else {
      if (prevChar && WORD_CHAR_RE.test(prevChar)) {
        needLeadingSpace = true;
      }
      if (nextChar && WORD_CHAR_RE.test(nextChar)) {
        needTrailingSpace = true;
      }
    }

    if (needLeadingSpace) {
      out += " ";
    }
    const tokenStart = out.length;
    out += token.original;
    if (token.kind === "mention") {
      restoredMentions.push({
        start: tokenStart,
        text: token.original,
        ...(token.mention?.userId ? { userId: token.mention.userId } : {}),
        ...(token.mention?.isAll ? { isAll: true } : {}),
      });
    }
    if (needTrailingSpace) {
      out += " ";
    }

    restoredIndices.add(token.index);
    cursor = matchEnd;
  }

  if (cursor < translated.length) {
    out += translated.slice(cursor);
  }

  const missingMentions = tokens.filter(
    (tok) => tok.kind === "mention" && !restoredIndices.has(tok.index),
  );
  const missingUrls = tokens.filter(
    (tok) => tok.kind === "url" && !restoredIndices.has(tok.index),
  );

  let finalMentions = restoredMentions;
  if (missingMentions.length > 0) {
    const prependedMentions: CompletedMentionSpan[] = [];
    let prefix = "";
    for (let i = 0; i < missingMentions.length; i += 1) {
      if (i > 0) prefix += " ";
      const tok = missingMentions[i];
      prependedMentions.push({
        start: prefix.length,
        text: tok.original,
        ...(tok.mention?.userId ? { userId: tok.mention.userId } : {}),
        ...(tok.mention?.isAll ? { isAll: true } : {}),
      });
      prefix += tok.original;
    }

    const trimmedOut = out.trimStart();
    const leadingTrimmedCount = out.length - trimmedOut.length;
    if (trimmedOut.length > 0) {
      const fullPrefix = `${prefix} `;
      const shift = fullPrefix.length - leadingTrimmedCount;
      out = `${fullPrefix}${trimmedOut}`;
      finalMentions = [
        ...prependedMentions,
        ...restoredMentions.map((m) => ({
          ...m,
          start: Math.max(0, m.start + shift),
        })),
      ];
    } else {
      out = prefix;
      finalMentions = prependedMentions;
    }
  }

  if (missingUrls.length > 0) {
    const urlSuffix = missingUrls.map((tok) => tok.original).join(" ");
    const trimmed = out.trimEnd();
    out = trimmed.length > 0 ? `${trimmed} ${urlSuffix}` : urlSuffix;
  }

  return {
    text: out,
    mentions: finalMentions,
    droppedMentionsRestored: missingMentions.length,
    droppedUrlsRestored: missingUrls.length,
  };
}

/**
 * Restores protected `@mention` and URL placeholders back into the translated string.
 */
export function restoreDraftTokens(
  translated: string,
  tokens: ReadonlyArray<ProtectedDraftToken>,
): string {
  return restoreDraftTokensDetailed(translated, tokens).text;
}

function normalizeForComparison(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Merges explicitly tracked dropdown mention spans (which preserve exact `userId` / `isAll`)
 * with auto-extracted spans from the draft text, deduplicated by `start` offset.
 * Explicit spans with `userId` / `isAll` always win over extracted spans at the same `start`.
 */
export function mergeDraftMentionSpans(
  explicitSpans: ReadonlyArray<CompletedMentionSpan>,
  extractedSpans: ReadonlyArray<CompletedMentionSpan>,
  sourceText?: string,
): CompletedMentionSpan[] {
  const matchesSource = (span: CompletedMentionSpan): boolean => {
    if (typeof sourceText !== "string") return true;
    const clean = span.text.replace(/[ \t]+$/g, "");
    if (!clean.startsWith("@") || clean.length < 2) return false;
    return (
      span.start >= 0 &&
      span.start + clean.length <= sourceText.length &&
      sourceText.slice(span.start, span.start + clean.length) === clean
    );
  };

  const byStart = new Map<number, CompletedMentionSpan>();

  for (const span of extractedSpans) {
    if (!span || typeof span.start !== "number" || typeof span.text !== "string") continue;
    if (!matchesSource(span)) continue;
    byStart.set(span.start, span);
  }

  for (const span of explicitSpans) {
    if (!span || typeof span.start !== "number" || typeof span.text !== "string") continue;
    if (!matchesSource(span)) continue;
    const existing = byStart.get(span.start);
    if (
      !existing ||
      span.userId ||
      span.isAll ||
      (!existing.userId && !existing.isAll && span.text.length >= existing.text.length)
    ) {
      byStart.set(span.start, span);
    }
  }

  return Array.from(byStart.values()).sort((a, b) => a.start - b.start);
}

/**
 * Collects all `@mention` spans in `sourceText` to protect before draft translation by
 * merging explicitly selected dropdown spans with auto-extracted spans (including
 * `@Name` at end-of-message or followed by punctuation).
 */
export function collectDraftMentionSpans(
  sourceText: string,
  members: ReadonlyArray<Pick<MentionCandidate, "id" | "name">>,
  explicitSpans: ReadonlyArray<CompletedMentionSpan> = [],
): CompletedMentionSpan[] {
  if (!sourceText) return [];
  const extracted = extractCompletedMentionSpans(sourceText, members, {
    allowTrailingPunctuationOrEnd: true,
  });
  return mergeDraftMentionSpans(explicitSpans, extracted, sourceText);
}

/**
 * Formats a bilingual outgoing message as `<translated>\n(<original>)`.
 * Returns just `<translated>` when translated and original are identical (or one is empty).
 */
export function formatBilingualDraft(translated: string, original: string): string {
  const tr = translated.trim();
  const orig = original.trim();
  if (!tr) return orig;
  if (!orig) return tr;
  if (normalizeForComparison(tr) === normalizeForComparison(orig)) {
    return tr;
  }
  return `${tr}\n(${orig})`;
}

/**
 * Builds a bilingual outgoing message together with offset-adjusted `CompletedMentionSpan`
 * entries from both the translated text and the original draft so duplicate-name group
 * members retain exact UID disambiguation on both lines.
 */
export function buildBilingualDraftWithMentions(
  translated: string,
  original: string,
  translatedMentions: ReadonlyArray<CompletedMentionSpan> = [],
  originalMentions: ReadonlyArray<CompletedMentionSpan> = [],
): { text: string; mentions: CompletedMentionSpan[] } {
  const trLead = translated.length - translated.trimStart().length;
  const origLead = original.length - original.trimStart().length;
  const tr = translated.trim();
  const orig = original.trim();

  const shiftSpans = (
    spans: ReadonlyArray<CompletedMentionSpan>,
    delta: number,
    target: string,
  ): CompletedMentionSpan[] => {
    const out: CompletedMentionSpan[] = [];
    for (const span of spans) {
      if (!span || typeof span.start !== "number" || typeof span.text !== "string") continue;
      const clean = span.text.replace(/[ \t]+$/g, "");
      const nextStart = span.start + delta;
      if (
        !clean.startsWith("@") ||
        clean.length < 2 ||
        nextStart < 0 ||
        nextStart + clean.length > target.length ||
        target.slice(nextStart, nextStart + clean.length) !== clean
      ) {
        continue;
      }
      out.push({
        start: nextStart,
        text: clean,
        ...(span.userId ? { userId: span.userId } : {}),
        ...(span.isAll ? { isAll: true } : {}),
      });
    }
    return out;
  };

  if (!tr) {
    return { text: orig, mentions: shiftSpans(originalMentions, -origLead, orig) };
  }
  if (!orig || normalizeForComparison(tr) === normalizeForComparison(orig)) {
    return { text: tr, mentions: shiftSpans(translatedMentions, -trLead, tr) };
  }

  const text = `${tr}\n(${orig})`;
  const origOffset = tr.length + 2 - origLead;
  return {
    text,
    mentions: [
      ...shiftSpans(translatedMentions, -trLead, text),
      ...shiftSpans(originalMentions, origOffset, text),
    ],
  };
}

type StorageLike = Pick<Storage, "getItem"> & Partial<Pick<Storage, "setItem">>;

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted webviews or sandboxes may throw when accessing localStorage.
  }
  return null;
}

function normalizeStoredLang(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z-]/g, "")
    .slice(0, 16);
  return cleaned.length > 0 ? cleaned : null;
}

function readLangMap(storage: StorageLike | null): Record<string, string> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(OUTGOING_TRANSLATE_LANG_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v !== "string") continue;
      const norm = normalizeStoredLang(v);
      if (k.trim() && norm) {
        out[k] = norm;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Reads the persisted outgoing draft translation target language for a thread.
 * Safe against storage errors and corrupt JSON.
 */
export function readOutgoingTranslateLang(
  threadId: string | null | undefined,
  storage?: StorageLike | null,
): string | null {
  const tid = typeof threadId === "string" ? threadId.trim() : "";
  if (!tid) return null;
  const store = storage === undefined ? getDefaultStorage() : storage;
  const map = readLangMap(store);
  return map[tid] ?? null;
}

/**
 * Persists (or clears when `lang` is null/empty) the outgoing draft translation target
 * language for a thread under `teza.outgoingTranslateLangByThread`.
 * Safe against storage quota or security errors.
 */
export function writeOutgoingTranslateLang(
  threadId: string | null | undefined,
  lang: string | null,
  storage?: StorageLike | null,
): void {
  const tid = typeof threadId === "string" ? threadId.trim() : "";
  if (!tid) return;
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store || typeof store.setItem !== "function") return;

  const map = readLangMap(store);
  const normalized = normalizeStoredLang(lang);
  if (normalized) {
    // Refresh insertion order for LRU eviction when over cap.
    delete map[tid];
    map[tid] = normalized;
    const keys = Object.keys(map);
    if (keys.length > MAX_STORED_THREAD_LANGS) {
      const overflow = keys.length - MAX_STORED_THREAD_LANGS;
      for (let i = 0; i < overflow; i += 1) {
        delete map[keys[i]];
      }
    }
  } else {
    delete map[tid];
  }

  try {
    store.setItem(OUTGOING_TRANSLATE_LANG_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or restricted-context errors cleanly.
  }
}

export interface ResolveDraftEngineInput {
  hasDeeplKey: boolean;
  aiEnabled: boolean;
  relayEnabled: boolean;
}

/**
 * Resolves the default pre-send draft translation engine while enforcing Corporate Relay
 * policy (AI translation is blocked when Relay is enabled).
 */
export function resolveDefaultDraftEngine({
  hasDeeplKey,
  aiEnabled,
  relayEnabled,
}: ResolveDraftEngineInput): ResolvedDraftTranslateEngine {
  if (relayEnabled) {
    return hasDeeplKey ? "deepl" : "none";
  }
  if (hasDeeplKey) {
    return "deepl";
  }
  if (aiEnabled) {
    return "ai";
  }
  return "none";
}
