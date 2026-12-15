import type { ReactionSummary } from "../types.ts";
import { EMOJI_CATEGORIES, searchEmojis } from "./emojiCatalog.ts";
import { normalizeReactionEmoji, normalizeReactions } from "./threadState.ts";

/** Legacy primary 2-button constant kept exported for backwards compatibility. */
export const PRIMARY_HOVER_REACTIONS = ["❤️", "👍"] as const;

/** Maximum number of direct 1-click reactions shown in the message hover bar. */
export const MAX_DIRECT_HOVER_REACTIONS = 7;

/** Default 7 classic Zalo quick reactions used to backfill the MRU hover bar. */
export const DEFAULT_DIRECT_HOVER_REACTIONS = [
  "❤️",
  "👍",
  "😆",
  "😮",
  "😢",
  "😠",
  "🙏",
] as const;

/** Classic 6 Zalo quick reactions pinned across the top of the reaction popover. */
export const PINNED_POPOVER_REACTIONS = ["❤️", "👍", "😆", "😮", "😢", "😠"] as const;

/**
 * Complete set of 36 Zalo-native reaction emojis backed by dedicated `rType` codes
 * in `zalo-core` (`messaging.rs` + `parser.rs`), ordered by everyday usefulness.
 */
export const ZALO_NATIVE_REACTION_EMOJIS = [
  "❤️",
  "👍",
  "😆",
  "😮",
  "😢",
  "😠",
  "😂",
  "😍",
  "😘",
  "👌",
  "🙏",
  "👏",
  "✌️",
  "👊",
  "👋",
  "😎",
  "😁",
  "😉",
  "😳",
  "🤓",
  "🤑",
  "😴",
  "😕",
  "😐",
  "🤐",
  "😨",
  "👎",
  "💔",
  "🌹",
  "🥀",
  "🎂",
  "🍺",
  "☀️",
  "💣",
  "💩",
  "🙅",
] as const;

/**
 * Curated high-frequency extended Unicode reactions (`rType = 75` on Zalo)
 * inspired by Telegram Desktop's rich reaction selector.
 */
export const POPULAR_EXTENDED_REACTION_EMOJIS = [
  "🔥",
  "🎉",
  "💯",
  "🥰",
  "🤩",
  "🤣",
  "🥹",
  "🥺",
  "🤔",
  "🫡",
  "🤗",
  "🤭",
  "🤯",
  "🥳",
  "😱",
  "👀",
  "🫶",
  "🙌",
  "🤝",
  "💪",
  "✨",
  "⚡",
  "🚀",
  "💡",
  "🏆",
  "🎯",
  "🎁",
  "💖",
  "☕",
  "🍀",
  "🌈",
  "📌",
] as const;

const ZALO_REACTION_KEYWORDS: Record<string, string> = {
  "❤️": "tim yeu thuong heart love",
  "👍": "like thich ok dong y thumbs up",
  "😆": "haha cuoi vui laugh",
  "😮": "wow ngac nhien oh surprised",
  "😢": "buon khoc sad cry tear",
  "😠": "gian tuc angry mad",
  "😂": "cuoi ra nuoc mat lol haha joy",
  "😍": "me man yeu heart eyes",
  "😘": "hon kiss love",
  "👌": "ok chuan duoc good",
  "🙏": "cam on nho va thanks pray please",
  "👏": "vo tay chuc mung clap bravo",
  "✌️": "hi chien thang peace victory",
  "👊": "dam tay co len fist bump",
  "👋": "chao tam biet hello bye wave",
  "😎": "ngau cool kinh ram",
  "😁": "cuoi tuoi grin haha",
  "😉": "nhay mat wink",
  "😳": "ngai do mat blush flushed",
  "🤓": "mot sach deo kinh nerd",
  "🤑": "tien giau money rich",
  "😴": "ngu buon ngu sleep zzz",
  "😕": "boi roi kho hieu confused",
  "😐": "mat lanh trung tinh neutral",
  "🤐": "im lang bi mat zip quiet",
  "😨": "so hai hoang fear",
  "👎": "khong thich che dislike thumbs down",
  "💔": "vo tim tan vo broken heart",
  "🌹": "hoa hong tang hoa rose",
  "🥀": "hoa heo buon wilted rose",
  "🎂": "banh sinh nhat chuc mung birthday cake",
  "🍺": "bia nhau cheers beer",
  "☀️": "mat troi nang sang sun",
  "💣": "bom no tung bomb",
  "💩": "cuc hai huoc poop",
  "🙅": "khong tu choi no stop",
  "🔥": "lua chay hot fire lit",
  "🎉": "chuc mung tiec party congrats",
  "💯": "100 diem chuan tuyet doi hundred",
  "👀": "mat nhin xem hong eyes look",
  "🫶": "tim tay yeu heart hands",
  "☕": "ca phe cafe coffee",
  "📌": "ghim pin note",
};

export const RECENT_REACTIONS_STORAGE_KEY = "teza.recentReactions.v1";
export const MAX_RECENT_REACTIONS = 12;

export interface ReactionStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): ReactionStorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage environments
  }
  return null;
}

type RecentReactionsListener = (next: string[]) => void;

const recentReactionsListeners = new Set<RecentReactionsListener>();
let memoryRecentReactions: string[] = [];

/**
 * Subscribe to live updates whenever `recordRecentReaction` records a new MRU
 * reaction against the default storage, keeping every mounted bubble hover bar
 * synchronized instantaneously without reloading.
 */
export function subscribeRecentReactions(listener: RecentReactionsListener): () => void {
  recentReactionsListeners.add(listener);
  return () => {
    recentReactionsListeners.delete(listener);
  };
}

function notifyRecentReactions(next: readonly string[]): void {
  if (recentReactionsListeners.size === 0) return;
  for (const listener of recentReactionsListeners) {
    try {
      listener([...next]);
    } catch {
      // Isolate listener errors so every mounted bubble stays synchronized
    }
  }
}

export function loadRecentReactions(
  storage?: ReactionStorageLike | null,
): string[] {
  const defaultStorage = getDefaultStorage();
  const usingDefaultStorage = storage === undefined;
  const targetStorage = usingDefaultStorage ? defaultStorage : storage;
  if (!targetStorage) {
    return usingDefaultStorage ? [...memoryRecentReactions] : [];
  }
  try {
    const raw = targetStorage.getItem(RECENT_REACTIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const canonical = normalizeReactionEmoji(item);
      if (!canonical || seen.has(canonical)) continue;
      seen.add(canonical);
      out.push(canonical);
      if (out.length >= MAX_RECENT_REACTIONS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function recordRecentReaction(
  emoji: string,
  storage?: ReactionStorageLike | null,
): string[] {
  const defaultStorage = getDefaultStorage();
  const usingDefaultStorage =
    storage === undefined || (defaultStorage !== null && storage === defaultStorage);
  const targetStorage = storage === undefined ? defaultStorage : storage;
  const canonical = normalizeReactionEmoji(emoji);
  if (!canonical) return loadRecentReactions(storage);
  const existing = loadRecentReactions(storage).filter((item) => item !== canonical);
  const next = [canonical, ...existing].slice(0, MAX_RECENT_REACTIONS);
  if (targetStorage) {
    try {
      targetStorage.setItem(RECENT_REACTIONS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota / privacy mode errors
    }
  } else if (usingDefaultStorage) {
    memoryRecentReactions = [...next];
  }
  if (usingDefaultStorage) {
    notifyRecentReactions(next);
  }
  return next;
}

/**
 * Build the direct 1-click hover reaction list (up to `maxCount`, default 7):
 * puts deduplicated & normalized MRU reactions first, then backfills remaining slots
 * from `DEFAULT_DIRECT_HOVER_REACTIONS` without duplicates.
 */
export function getDirectHoverReactions(
  recentReactions: readonly string[],
  maxCount = MAX_DIRECT_HOVER_REACTIONS,
): string[] {
  const limit = Math.max(0, Math.floor(maxCount));
  if (limit === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of recentReactions) {
    if (typeof raw !== "string") continue;
    const canonical = normalizeReactionEmoji(raw);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
    if (out.length >= limit) return out;
  }

  for (const fallback of DEFAULT_DIRECT_HOVER_REACTIONS) {
    const canonical = normalizeReactionEmoji(fallback);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
    if (out.length >= limit) break;
  }

  return out;
}

export interface BubbleReactionSummary {
  sorted: ReactionSummary[];
  topEmojis: string[];
  totalCount: number;
  distinctCount: number;
  hasMine: boolean;
  myEmojis: string[];
  breakdownLabel: string;
}

/**
 * Summarize normalized bubble reactions for the Zalo PC compact summary pill:
 * sorts by count descending (tie-breaking with user's own reactions first, then
 * original canonical order), caps top stacked icons at `maxIcons` (default 3),
 * and produces a crisp breakdown label (e.g. `"❤️ 5 · 👍 4 · 😆 3"`).
 */
export function summarizeBubbleReactions(
  reactions: readonly ReactionSummary[] | null | undefined,
  maxIcons = 3,
): BubbleReactionSummary {
  const normalized = normalizeReactions(reactions);
  const limit = Math.max(0, Math.floor(maxIcons));
  if (normalized.length === 0) {
    return {
      sorted: [],
      topEmojis: [],
      totalCount: 0,
      distinctCount: 0,
      hasMine: false,
      myEmojis: [],
      breakdownLabel: "",
    };
  }

  const sorted = normalized
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      if (b.item.count !== a.item.count) return b.item.count - a.item.count;
      if (a.item.me !== b.item.me) return a.item.me ? -1 : 1;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);

  const totalCount = sorted.reduce((sum, item) => sum + item.count, 0);
  const myEmojis = sorted.filter((item) => item.me).map((item) => item.emoji);

  return {
    sorted,
    topEmojis: sorted.slice(0, limit).map((item) => item.emoji),
    totalCount,
    distinctCount: sorted.length,
    hasMine: myEmojis.length > 0,
    myEmojis,
    breakdownLabel: sorted.map((item) => `${item.emoji} ${item.count}`).join(" · "),
  };
}

/**
 * Full deduplicated extended Unicode reaction list: curated popular reactions first,
 * followed by all remaining emojis from `EMOJI_CATEGORIES` not already in the native Zalo set.
 */
export function buildExtendedReactionCatalog(): string[] {
  const nativeSet = new Set<string>(ZALO_NATIVE_REACTION_EMOJIS);
  const seen = new Set<string>();
  const out: string[] = [];

  for (const emoji of POPULAR_EXTENDED_REACTION_EMOJIS) {
    const canonical = normalizeReactionEmoji(emoji);
    if (!canonical || nativeSet.has(canonical) || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }
  for (const cat of EMOJI_CATEGORIES) {
    for (const item of cat.items) {
      const canonical = normalizeReactionEmoji(item.emoji);
      if (!canonical || nativeSet.has(canonical) || seen.has(canonical)) continue;
      seen.add(canonical);
      out.push(canonical);
    }
  }
  return out;
}

export const EXTENDED_REACTION_EMOJIS: readonly string[] = buildExtendedReactionCatalog();

function normalizeSearchQuery(raw: string): string {
  return raw
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase();
}

/**
 * Search across both Zalo-native reactions and the full Unicode emoji catalog
 * using accent-insensitive Vietnamese / English keywords or exact emoji matching.
 */
export function filterReactionEmojis(query: string): string[] {
  const nq = normalizeSearchQuery(query);
  if (!nq) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const emoji of ZALO_NATIVE_REACTION_EMOJIS) {
    const kw = ZALO_REACTION_KEYWORDS[emoji] ?? "";
    if (emoji === query.trim() || normalizeSearchQuery(kw).includes(nq)) {
      seen.add(emoji);
      out.push(emoji);
    }
  }

  for (const emoji of POPULAR_EXTENDED_REACTION_EMOJIS) {
    if (seen.has(emoji)) continue;
    const kw = ZALO_REACTION_KEYWORDS[emoji] ?? "";
    if (emoji === query.trim() || (kw && normalizeSearchQuery(kw).includes(nq))) {
      seen.add(emoji);
      out.push(emoji);
    }
  }

  for (const emoji of searchEmojis(query)) {
    const canonical = normalizeReactionEmoji(emoji);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }

  return out;
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface PopoverLayout {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  placement: "above" | "below";
}

export const REACTION_POPOVER_WIDTH = 312;
export const REACTION_POPOVER_HEIGHT = 340;
export const REACTION_DETAIL_POPOVER_WIDTH = 304;
export const REACTION_DETAIL_POPOVER_HEIGHT = 320;

/** Telegram-inspired hover dwell timings for the message quick-reaction pill. */
export const HOVER_REACTION_SHOW_DELAY_MS = 250;
export const HOVER_REACTION_HIDE_DELAY_MS = 100;
export const HOVER_REACTION_MOVE_RESET_PX = 12;

/** Hover timings for auto-opening/closing the expanded reaction popover on the `+ / ▾` trigger. */
export const REACTION_POPOVER_HOVER_OPEN_DELAY_MS = 100;
export const REACTION_POPOVER_HOVER_CLOSE_DELAY_MS = 220;
export const REACTION_POPOVER_CLICK_GUARD_MS = 350;

/**
 * Avoid immediately closing the reaction popover if the user clicks the trigger button
 * right after hovering already auto-opened it out of muscle memory.
 */
export function shouldToggleCloseReactionPopoverOnClick(
  isOpen: boolean,
  openedViaHoverAtMs: number | null,
  nowMs: number,
  guardMs = REACTION_POPOVER_CLICK_GUARD_MS,
): boolean {
  if (!isOpen) return false;
  if (openedViaHoverAtMs !== null && nowMs - openedViaHoverAtMs < guardMs) {
    return false;
  }
  return true;
}

export interface PointLike {
  x: number;
  y: number;
}

/**
 * Returns `true` when the pointer moved farther than `thresholdPx` from the last
 * dwell anchor, indicating active cursor travel rather than resting on a message.
 */
export function exceededHoverDwellThreshold(
  origin: PointLike | null,
  next: PointLike,
  thresholdPx = HOVER_REACTION_MOVE_RESET_PX,
): boolean {
  if (!origin) return true;
  const dx = next.x - origin.x;
  const dy = next.y - origin.y;
  return dx * dx + dy * dy > thresholdPx * thresholdPx;
}

/**
 * Clamp the floating Telegram-style reaction popover cleanly inside the viewport,
 * opening above the trigger button when space allows and flipping below otherwise.
 */
export function computeReactionPopoverPosition(
  anchor: RectLike,
  viewport: ViewportSize,
  panelWidth = REACTION_POPOVER_WIDTH,
  panelHeight = REACTION_POPOVER_HEIGHT,
): PopoverLayout {
  const margin = 12;
  const gap = 8;
  const width = Math.min(panelWidth, Math.max(220, viewport.width - margin * 2));
  const preferredLeft = anchor.left + anchor.width / 2 - width / 2;
  const left = Math.max(margin, Math.min(preferredLeft, viewport.width - width - margin));

  const spaceAbove = anchor.top - margin - gap;
  const spaceBelow = viewport.height - anchor.bottom - margin - gap;
  const openAbove = spaceAbove >= panelHeight || spaceAbove >= spaceBelow;

  if (openAbove) {
    const maxHeight = Math.max(180, Math.min(panelHeight, spaceAbove));
    const top = Math.max(margin, anchor.top - maxHeight - gap);
    return { left, top, width, maxHeight, placement: "above" };
  }

  const maxHeight = Math.max(180, Math.min(panelHeight, spaceBelow));
  const top = Math.max(margin, Math.min(anchor.bottom + gap, viewport.height - maxHeight - margin));
  return { left, top, width, maxHeight, placement: "below" };
}

export interface HoverReactionBarPlacement {
  mode: "beside" | "above-corner" | "below-corner";
  side: "left" | "right";
  offsetPx: number;
}

/**
 * Position the floating 7-emoji hover bar beside the bubble when horizontal space
 * permits, and float it over the bubble's outer corner when the bubble is wide in a
 * narrow pane so it never squeezes the bubble or clips outside the chat row.
 */
export function computeHoverReactionBarPlacement(params: {
  isOutgoing: boolean;
  rowWidth: number;
  bubbleLeftInRow: number;
  bubbleRightInRow: number;
  bubbleTopInViewport: number;
  pillWidth: number;
  gap?: number;
  minTopClearancePx?: number;
}): HoverReactionBarPlacement {
  const gap = params.gap ?? 8;
  const minTopClearancePx = params.minTopClearancePx ?? 96;
  const pillWidth = Math.max(0, params.pillWidth);
  const maxCornerOffset = Math.max(0, Math.round(params.rowWidth - pillWidth));

  if (params.isOutgoing) {
    const spaceLeft = params.bubbleLeftInRow - gap;
    if (spaceLeft >= pillWidth) {
      return {
        mode: "beside",
        side: "right",
        offsetPx: Math.max(0, Math.round(params.rowWidth - params.bubbleLeftInRow + gap)),
      };
    }
    return {
      mode: params.bubbleTopInViewport >= minTopClearancePx ? "above-corner" : "below-corner",
      side: "left",
      offsetPx: Math.max(0, Math.min(maxCornerOffset, Math.round(params.bubbleLeftInRow))),
    };
  }

  const spaceRight = params.rowWidth - params.bubbleRightInRow - gap;
  if (spaceRight >= pillWidth) {
    return {
      mode: "beside",
      side: "left",
      offsetPx: Math.max(0, Math.round(params.bubbleRightInRow + gap)),
    };
  }
  return {
    mode: params.bubbleTopInViewport >= minTopClearancePx ? "above-corner" : "below-corner",
    side: "right",
    offsetPx: Math.max(
      0,
      Math.min(maxCornerOffset, Math.round(params.rowWidth - params.bubbleRightInRow)),
    ),
  };
}

export interface BubbleDoubleClickReplyParams {
  selectMode: boolean;
  isRecalled: boolean;
  hasSendStatus: boolean;
  isInteractiveTarget: boolean;
  isRowBackground: boolean;
  selectedText: string;
}

export interface BubbleCtrlClickReplyParams {
  selectMode: boolean;
  isRecalled: boolean;
  hasSendStatus: boolean;
  isInteractiveTarget: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  button: number;
  selectedText: string;
}

/**
 * Decide whether a double-click on a message row should trigger quick Reply:
 * strictly limited to empty row background outside the bubble so double/triple-click
 * word & line selection inside message text is never hijacked.
 */
export function shouldTriggerBubbleDoubleClickReply(
  params: BubbleDoubleClickReplyParams,
): boolean {
  if (params.selectMode || params.isRecalled || params.hasSendStatus) {
    return false;
  }
  if (params.isInteractiveTarget) {
    return false;
  }
  return params.isRowBackground;
}

/**
 * Decide whether a Ctrl + Left-Click anywhere on a message row/bubble should trigger quick Reply.
 */
export function shouldTriggerBubbleCtrlClickReply(
  params: BubbleCtrlClickReplyParams,
): boolean {
  if (params.selectMode || params.isRecalled || params.hasSendStatus) {
    return false;
  }
  if (params.isInteractiveTarget) {
    return false;
  }
  if (params.button !== 0 || !params.ctrlKey || params.metaKey || params.altKey || params.shiftKey) {
    return false;
  }
  return params.selectedText.trim().length === 0;
}
