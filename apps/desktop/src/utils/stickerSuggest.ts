import type { GifItem, StickerItem, StickerPackDetailDto } from "../types";

export const STICKER_SUGGEST_MAX_CHARS = 48;
export const STICKER_SUGGEST_MAX_WORDS = 8;
export const STICKER_SUGGEST_DEBOUNCE_MS = 260;
export const STICKER_SUGGEST_LIMIT = 32;

const SINGLE_CHAR_TRIGGERS = new Set(["네", "응"]);

const EMOJI_TO_STICKER_KEYWORD: Record<string, string> = {
  "😂": "haha",
  "🤣": "haha",
  "😆": "haha",
  "😄": "haha",
  "😅": "haha",
  "❤": "love",
  "♥": "love",
  "💕": "love",
  "💖": "love",
  "😍": "love",
  "🥰": "love",
  "😘": "love",
  "👍": "ok",
  "👌": "ok",
  "🤝": "ok",
  "🙏": "thanks",
  "👏": "happy",
  "🎉": "happy",
  "🥳": "happy",
  "👋": "hi",
  "😢": "cry",
  "😭": "cry",
  "🥺": "cry",
  "💔": "cry",
  "😡": "angry",
  "🤬": "angry",
  "😤": "angry",
  "😴": "sleep",
  "😪": "sleep",
  "🔥": "happy",
  "🙇": "sorry",
};

const PURE_NON_WORD_RE = /^[\d\s+\-.,:;!?()[\]{}<>/*=\\|_~`'"@#$%^&]+$/u;
const URL_OR_EMAIL_RE = /(?:https?:\/\/|www\.|\S+@\S+\.\S+)/i;

export interface StickerSuggestContext {
  enabled?: boolean;
  hasPendingAttachment?: boolean;
  mentionOpen?: boolean;
  emojiOpen?: boolean;
}

/**
 * Extract a clean sticker suggestion query from the composer draft text,
 * or return `null` when suggestions should stay hidden (long messages,
 * mentions, slash commands, URLs, pure numbers, captions, or disabled).
 */
export function extractStickerSuggestQuery(
  draft: string,
  ctx: StickerSuggestContext = {},
): string | null {
  if (ctx.enabled === false || ctx.hasPendingAttachment || ctx.mentionOpen || ctx.emojiOpen) {
    return null;
  }
  if (!draft || draft.includes("\n") || draft.includes("\r")) {
    return null;
  }

  const trimmed = draft.trim().replace(/\s+/g, " ");
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("@") || trimmed.startsWith("/") || trimmed.startsWith("#")) {
    return null;
  }
  if (URL_OR_EMAIL_RE.test(trimmed)) {
    return null;
  }

  const strippedEmoji = trimmed.replace(/\uFE0F/g, "");
  const emojiMapped = EMOJI_TO_STICKER_KEYWORD[strippedEmoji];
  if (emojiMapped) {
    return emojiMapped;
  }

  if (PURE_NON_WORD_RE.test(trimmed)) {
    return null;
  }

  const charCount = Array.from(trimmed).length;
  if (charCount < 2 && !SINGLE_CHAR_TRIGGERS.has(trimmed)) {
    return null;
  }
  if (charCount > STICKER_SUGGEST_MAX_CHARS) {
    return null;
  }

  const words = trimmed.split(" ");
  if (words.length > STICKER_SUGGEST_MAX_WORDS) {
    return null;
  }

  return trimmed;
}

interface CacheEntry {
  items: StickerItem[];
  gifs: GifItem[];
  expiresAt: number;
  degraded: boolean;
}

export interface StickerSuggestCacheBundle {
  items: StickerItem[];
  gifs: GifItem[];
}

export interface StickerSuggestCacheSetOptions {
  degraded?: boolean;
  gifs?: GifItem[];
}

const DEFAULT_HIT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_EMPTY_TTL_MS = 30 * 1000;
const DEFAULT_DEGRADED_TTL_MS = 15 * 1000;
const DEFAULT_MAX_ENTRIES = 80;

export class StickerSuggestCache {
  private readonly store = new Map<string, CacheEntry>();
  private readonly maxEntries: number;
  private readonly hitTtlMs: number;
  private readonly emptyTtlMs: number;
  private readonly degradedTtlMs: number;

  constructor(
    maxEntries = DEFAULT_MAX_ENTRIES,
    hitTtlMs = DEFAULT_HIT_TTL_MS,
    emptyTtlMs = DEFAULT_EMPTY_TTL_MS,
    degradedTtlMs = DEFAULT_DEGRADED_TTL_MS,
  ) {
    this.maxEntries = maxEntries;
    this.hitTtlMs = hitTtlMs;
    this.emptyTtlMs = emptyTtlMs;
    this.degradedTtlMs = degradedTtlMs;
  }

  private normalizeKey(query: string): string {
    return query.trim().replace(/\s+/g, " ").toLowerCase();
  }

  getBundle(query: string, now = Date.now()): StickerSuggestCacheBundle | undefined {
    const key = this.normalizeKey(query);
    if (!key) return undefined;
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh LRU order.
    this.store.delete(key);
    this.store.set(key, entry);
    return { items: entry.items, gifs: entry.gifs };
  }

  get(query: string, now = Date.now()): StickerItem[] | undefined {
    return this.getBundle(query, now)?.items;
  }

  set(
    query: string,
    items: StickerItem[],
    now = Date.now(),
    opts?: StickerSuggestCacheSetOptions,
  ): void {
    const key = this.normalizeKey(query);
    if (!key) return;
    const degraded = Boolean(opts?.degraded);
    const gifs = Array.isArray(opts?.gifs) ? opts.gifs : [];
    const hasAny = items.length > 0 || gifs.length > 0;
    // NEVER poison the negative cache when the network / Relay failed.
    if (degraded && !hasAny) {
      const existing = this.store.get(key);
      if (existing && existing.expiresAt <= now) {
        this.store.delete(key);
      }
      return;
    }
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    const ttl = degraded
      ? this.degradedTtlMs
      : hasAny
        ? this.hitTtlMs
        : this.emptyTtlMs;
    this.store.set(key, {
      items,
      gifs,
      expiresAt: now + ttl,
      degraded,
    });
  }

  clear(): void {
    this.store.clear();
  }
}

export const sharedStickerSuggestCache = new StickerSuggestCache();

function foldVietnameseSearch(input: string): string {
  return input
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/đ/g, "d");
}

const CANONICAL_EMOTION_MAP: Record<string, { bucket: string; aliases: string[] }> = {
  tks: { bucket: "thanks", aliases: ["thanks", "cam on"] },
  tk: { bucket: "thanks", aliases: ["thanks", "cam on"] },
  ty: { bucket: "thanks", aliases: ["thanks", "cam on"] },
  thx: { bucket: "thanks", aliases: ["thanks", "cam on"] },
  "cam on": { bucket: "thanks", aliases: ["thanks", "cam on"] },
  camon: { bucket: "thanks", aliases: ["thanks", "cam on"] },
  thank: { bucket: "thanks", aliases: ["thanks", "cam on"] },
  thanks: { bucket: "thanks", aliases: ["thanks", "cam on"] },
  "thank you": { bucket: "thanks", aliases: ["thanks", "cam on"] },
  "감사": { bucket: "thanks", aliases: ["thanks", "cam on"] },
  "감사합니다": { bucket: "thanks", aliases: ["thanks", "cam on"] },
  "감사해요": { bucket: "thanks", aliases: ["thanks", "cam on"] },
  "고마워": { bucket: "thanks", aliases: ["thanks", "cam on"] },
  "고마워요": { bucket: "thanks", aliases: ["thanks", "cam on"] },
  "ㄱㅅ": { bucket: "thanks", aliases: ["thanks", "cam on"] },
  hihi: { bucket: "haha", aliases: ["haha", "cuoi"] },
  hehe: { bucket: "haha", aliases: ["haha", "cuoi"] },
  kaka: { bucket: "haha", aliases: ["haha", "cuoi"] },
  kkk: { bucket: "haha", aliases: ["haha", "cuoi"] },
  haha: { bucket: "haha", aliases: ["haha", "cuoi"] },
  hahaha: { bucket: "haha", aliases: ["haha", "cuoi"] },
  cuoi: { bucket: "haha", aliases: ["haha", "cuoi"] },
  lol: { bucket: "haha", aliases: ["haha", "cuoi"] },
  lmao: { bucket: "haha", aliases: ["haha", "cuoi"] },
  "ㅋㅋ": { bucket: "haha", aliases: ["haha", "cuoi"] },
  "ㅋㅋㅋ": { bucket: "haha", aliases: ["haha", "cuoi"] },
  "ㅎㅎ": { bucket: "haha", aliases: ["haha", "cuoi"] },
  "ㅎㅎㅎ": { bucket: "haha", aliases: ["haha", "cuoi"] },
  okie: { bucket: "ok", aliases: ["ok", "duoc"] },
  oke: { bucket: "ok", aliases: ["ok", "duoc"] },
  okela: { bucket: "ok", aliases: ["ok", "duoc"] },
  oki: { bucket: "ok", aliases: ["ok", "duoc"] },
  ok: { bucket: "ok", aliases: ["ok", "duoc"] },
  duoc: { bucket: "ok", aliases: ["ok", "duoc"] },
  dc: { bucket: "ok", aliases: ["ok", "duoc"] },
  "알겠어": { bucket: "ok", aliases: ["ok", "duoc"] },
  "알겠습니다": { bucket: "ok", aliases: ["ok", "duoc"] },
  "오케이": { bucket: "ok", aliases: ["ok", "duoc"] },
  "ㅇㅋ": { bucket: "ok", aliases: ["ok", "duoc"] },
  "네": { bucket: "ok", aliases: ["ok", "duoc"] },
  "응": { bucket: "ok", aliases: ["ok", "duoc"] },
  chao: { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  "xin chao": { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  alo: { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  helo: { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  hello: { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  hey: { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  hi: { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  "안녕": { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  "안녕하세요": { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  "하이": { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  "ㅎㅇ": { bucket: "hi", aliases: ["hi", "chao", "hello"] },
  yeu: { bucket: "love", aliases: ["love", "yeu", "tim"] },
  iu: { bucket: "love", aliases: ["love", "yeu", "tim"] },
  thuong: { bucket: "love", aliases: ["love", "yeu", "tim"] },
  tim: { bucket: "love", aliases: ["love", "yeu", "tim"] },
  love: { bucket: "love", aliases: ["love", "yeu", "tim"] },
  "사랑": { bucket: "love", aliases: ["love", "yeu", "tim"] },
  "사랑해": { bucket: "love", aliases: ["love", "yeu", "tim"] },
  "좋아": { bucket: "love", aliases: ["love", "yeu", "tim"] },
  "좋아해": { bucket: "love", aliases: ["love", "yeu", "tim"] },
  buon: { bucket: "cry", aliases: ["cry", "buon", "sad"] },
  bun: { bucket: "cry", aliases: ["cry", "buon", "sad"] },
  khoc: { bucket: "cry", aliases: ["cry", "buon", "sad"] },
  huhu: { bucket: "cry", aliases: ["cry", "buon", "sad"] },
  sad: { bucket: "cry", aliases: ["cry", "buon", "sad"] },
  cry: { bucket: "cry", aliases: ["cry", "buon", "sad"] },
  "ㅠㅠ": { bucket: "cry", aliases: ["cry", "buon", "sad"] },
  "ㅜㅜ": { bucket: "cry", aliases: ["cry", "buon", "sad"] },
  "슬퍼": { bucket: "cry", aliases: ["cry", "buon", "sad"] },
  "울어": { bucket: "cry", aliases: ["cry", "buon", "sad"] },
  gian: { bucket: "angry", aliases: ["angry", "gian"] },
  tuc: { bucket: "angry", aliases: ["angry", "gian"] },
  cay: { bucket: "angry", aliases: ["angry", "gian"] },
  angry: { bucket: "angry", aliases: ["angry", "gian"] },
  "화나": { bucket: "angry", aliases: ["angry", "gian"] },
  "짜증": { bucket: "angry", aliases: ["angry", "gian"] },
  ngu: { bucket: "sleep", aliases: ["sleep", "ngu"] },
  "ngu ngon": { bucket: "sleep", aliases: ["sleep", "ngu"] },
  g9: { bucket: "sleep", aliases: ["sleep", "ngu"] },
  gn: { bucket: "sleep", aliases: ["sleep", "ngu"] },
  "good night": { bucket: "sleep", aliases: ["sleep", "ngu"] },
  sleep: { bucket: "sleep", aliases: ["sleep", "ngu"] },
  "잘자": { bucket: "sleep", aliases: ["sleep", "ngu"] },
  "굿나잇": { bucket: "sleep", aliases: ["sleep", "ngu"] },
  "졸려": { bucket: "sleep", aliases: ["sleep", "ngu"] },
  "tam biet": { bucket: "bye", aliases: ["bye", "tam biet"] },
  pp: { bucket: "bye", aliases: ["bye", "tam biet"] },
  bai: { bucket: "bye", aliases: ["bye", "tam biet"] },
  bye: { bucket: "bye", aliases: ["bye", "tam biet"] },
  goodbye: { bucket: "bye", aliases: ["bye", "tam biet"] },
  "바이": { bucket: "bye", aliases: ["bye", "tam biet"] },
  "잘가": { bucket: "bye", aliases: ["bye", "tam biet"] },
  "안녕히": { bucket: "bye", aliases: ["bye", "tam biet"] },
  "chuc mung": { bucket: "happy", aliases: ["happy", "chuc mung", "vui"] },
  cmsn: { bucket: "happy", aliases: ["happy", "chuc mung", "vui"] },
  hpbd: { bucket: "happy", aliases: ["happy", "chuc mung", "vui"] },
  vui: { bucket: "happy", aliases: ["happy", "chuc mung", "vui"] },
  tuyet: { bucket: "happy", aliases: ["happy", "chuc mung", "vui"] },
  happy: { bucket: "happy", aliases: ["happy", "chuc mung", "vui"] },
  "축하": { bucket: "happy", aliases: ["happy", "chuc mung", "vui"] },
  "축하해": { bucket: "happy", aliases: ["happy", "chuc mung", "vui"] },
  "행복": { bucket: "happy", aliases: ["happy", "chuc mung", "vui"] },
  "xin loi": { bucket: "sorry", aliases: ["sorry", "xin loi"] },
  sr: { bucket: "sorry", aliases: ["sorry", "xin loi"] },
  xl: { bucket: "sorry", aliases: ["sorry", "xin loi"] },
  sorry: { bucket: "sorry", aliases: ["sorry", "xin loi"] },
  "미안": { bucket: "sorry", aliases: ["sorry", "xin loi"] },
  "미안해": { bucket: "sorry", aliases: ["sorry", "xin loi"] },
  "죄송": { bucket: "sorry", aliases: ["sorry", "xin loi"] },
  "죄송합니다": { bucket: "sorry", aliases: ["sorry", "xin loi"] },
  "de thuong": { bucket: "cute", aliases: ["cute", "de thuong", "xinh"] },
  xinh: { bucket: "cute", aliases: ["cute", "de thuong", "xinh"] },
  cute: { bucket: "cute", aliases: ["cute", "de thuong", "xinh"] },
  "귀여워": { bucket: "cute", aliases: ["cute", "de thuong", "xinh"] },
  "귀엽": { bucket: "cute", aliases: ["cute", "de thuong", "xinh"] },
  doi: { bucket: "eat", aliases: ["eat", "doi", "an"] },
  an: { bucket: "eat", aliases: ["eat", "doi", "an"] },
  eat: { bucket: "eat", aliases: ["eat", "doi", "an"] },
  "배고파": { bucket: "eat", aliases: ["eat", "doi", "an"] },
  "밥": { bucket: "eat", aliases: ["eat", "doi", "an"] },
  met: { bucket: "tired", aliases: ["tired", "met"] },
  chan: { bucket: "tired", aliases: ["tired", "met"] },
  tired: { bucket: "tired", aliases: ["tired", "met"] },
  "피곤": { bucket: "tired", aliases: ["tired", "met"] },
  "피곤해": { bucket: "tired", aliases: ["tired", "met"] },
  good: { bucket: "good", aliases: ["good", "tot", "hay"] },
  tot: { bucket: "good", aliases: ["good", "tot", "hay"] },
  hay: { bucket: "good", aliases: ["good", "tot", "hay"] },
  "좋아요": { bucket: "good", aliases: ["good", "tot", "hay"] },
  "굿": { bucket: "good", aliases: ["good", "tot", "hay"] },
};

/**
 * Pure client-side local sticker fallback used ONLY when remote sticker suggestions
 * fail (network/Relay timeout or IPC error) and backend local fallback returned empty.
 * Matches installed sticker pack names/descriptions first, then recent stickers strictly
 * for recognized canonical emotion triggers so ordinary non-emotion messages never spam.
 */
export function matchLocalFallbackStickers(
  query: string,
  installedPacks: StickerPackDetailDto[],
  knownStickers: StickerItem[] | null | undefined,
  limit = STICKER_SUGGEST_LIMIT,
): StickerItem[] {
  const folded = foldVietnameseSearch(query);
  if (!folded || limit <= 0) return [];
  const emotion = CANONICAL_EMOTION_MAP[folded];
  const terms = Array.from(
    new Set([folded, ...(emotion ? [emotion.bucket, ...emotion.aliases] : [])]),
  ).filter((t) => Array.from(t).length >= 2);

  const out: StickerItem[] = [];
  const seen = new Set<number>();

  for (const pack of installedPacks) {
    const hay = foldVietnameseSearch(`${pack.category.name} ${pack.category.desc}`);
    if (!hay || !terms.some((term) => hay.includes(term))) continue;
    for (const stk of pack.stickers) {
      if (stk.id > 0 && !seen.has(stk.id)) {
        seen.add(stk.id);
        out.push(stk);
        if (out.length >= limit) return out;
      }
    }
  }

  if (out.length === 0 && emotion && knownStickers && knownStickers.length > 0) {
    const recentCap = Math.min(limit, 8);
    for (const stk of knownStickers) {
      if (stk.id <= 0 || seen.has(stk.id)) continue;
      if (stk.category && stk.category !== "Gần đây") continue;
      seen.add(stk.id);
      out.push(stk);
      if (out.length >= recentCap) break;
    }
  }

  return out;
}
