import type { ReactionActorSummary, ReactionSummary } from "../types.ts";
import { EMOJI_CATEGORIES, searchEmojis } from "./emojiCatalog.ts";
import { normalizeReactionEmoji, normalizeReactions } from "./threadState.ts";

export const PRIMARY_HOVER_REACTIONS = ["❤️", "👍"] as const;

export const MAX_DIRECT_HOVER_REACTIONS = 7;

export const DEFAULT_DIRECT_HOVER_REACTIONS = [
  "❤️",
  "👍",
  "😆",
  "😮",
  "😢",
  "😠",
  "🙏",
] as const;

export const PINNED_POPOVER_REACTIONS = ["❤️", "👍", "😆", "😮", "😢", "😠"] as const;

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
  }
  return null;
}

type RecentReactionsListener = (next: string[]) => void;

const recentReactionsListeners = new Set<RecentReactionsListener>();
let memoryRecentReactions: string[] = [];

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
    }
  } else if (usingDefaultStorage) {
    memoryRecentReactions = [...next];
  }
  if (usingDefaultStorage) {
    notifyRecentReactions(next);
  }
  return next;
}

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

export interface NormalizedReactionActor {
  actor_id: string;
  emoji: string;
  count: number;
  me: boolean;
  order: number;
}

export function normalizeReactionActors(
  raw: readonly ReactionActorSummary[] | null | undefined,
  currentUserId?: string,
): NormalizedReactionActor[] {
  if (!raw || raw.length === 0) return [];
  const merged = new Map<string, NormalizedReactionActor>();
  let order = 0;
  for (const actor of raw) {
    if (!actor || actor.count <= 0) continue;
    const emoji = normalizeReactionEmoji(actor.emoji);
    if (!emoji) continue;
    const isMe =
      Boolean(actor.me) ||
      actor.actor_id === "me" ||
      Boolean(currentUserId && actor.actor_id === currentUserId);
    const canonicalActorId = isMe ? "me" : actor.actor_id;
    const key = `${canonicalActorId}\u0000${emoji}`;
    const existing = merged.get(key);
    if (existing) {
      existing.count += actor.count;
      existing.me = existing.me || isMe;
    } else {
      merged.set(key, {
        actor_id: canonicalActorId,
        emoji,
        count: actor.count,
        me: isMe,
        order: order++,
      });
    }
  }
  return [...merged.values()].sort((a, b) => {
    if (a.me !== b.me) return a.me ? -1 : 1;
    if (b.count !== a.count) return b.count - a.count;
    return a.order - b.order;
  });
}

export interface GroupedReactionPerson {
  actor_id: string;
  me: boolean;
  emojis: Array<{ emoji: string; count: number }>;
  totalCount: number;
  order: number;
}

export function groupReactionActorsByPerson(
  actors: readonly NormalizedReactionActor[],
): GroupedReactionPerson[] {
  if (!actors || actors.length === 0) return [];
  const byPerson = new Map<
    string,
    {
      actor_id: string;
      me: boolean;
      emojiMap: Map<string, { emoji: string; count: number; order: number }>;
      totalCount: number;
      order: number;
    }
  >();
  for (const a of actors) {
    const key = a.me ? "__me__" : a.actor_id;
    let person = byPerson.get(key);
    if (!person) {
      person = {
        actor_id: a.me ? "me" : a.actor_id,
        me: a.me,
        emojiMap: new Map(),
        totalCount: 0,
        order: a.order,
      };
      byPerson.set(key, person);
    }
    const prev = person.emojiMap.get(a.emoji);
    if (prev) {
      prev.count += a.count;
    } else {
      person.emojiMap.set(a.emoji, { emoji: a.emoji, count: a.count, order: a.order });
    }
    person.totalCount += a.count;
  }
  return [...byPerson.values()]
    .map((p) => ({
      actor_id: p.actor_id,
      me: p.me,
      emojis: [...p.emojiMap.values()]
        .sort((a, b) => b.count - a.count || a.order - b.order)
        .map(({ emoji, count }) => ({ emoji, count })),
      totalCount: p.totalCount,
      order: p.order,
    }))
    .sort((a, b) => {
      if (a.me !== b.me) return a.me ? -1 : 1;
      if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
      return a.order - b.order;
    });
}

export function formatReactionQuickTooltip(
  people: readonly GroupedReactionPerson[],
  summary: BubbleReactionSummary,
  resolveName: (actorId: string, me: boolean) => string,
  formatMore: (extraCount: number) => string,
  maxNames = 5,
): string {
  if (!people || people.length === 0) {
    return summary.breakdownLabel;
  }
  const names = people
    .map((p) => resolveName(p.actor_id, p.me).trim())
    .filter((n) => n.length > 0);
  if (names.length === 0) {
    return summary.breakdownLabel;
  }
  if (names.length <= maxNames) {
    return names.join(", ");
  }
  const shown = names.slice(0, maxNames).join(", ");
  const extra = names.length - maxNames;
  return `${shown} ${formatMore(extra)}`;
}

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

export const HOVER_REACTION_SHOW_DELAY_MS = 250;
export const HOVER_REACTION_HIDE_DELAY_MS = 100;
export const HOVER_REACTION_MOVE_RESET_PX = 12;

export const REACTION_POPOVER_HOVER_OPEN_DELAY_MS = 100;
export const REACTION_POPOVER_HOVER_CLOSE_DELAY_MS = 220;
export const REACTION_POPOVER_CLICK_GUARD_MS = 350;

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
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  recentQuickReact?: boolean;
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

export function shouldTriggerBubbleDoubleClickReply(
  params: BubbleDoubleClickReplyParams,
): boolean {
  if (params.selectMode || params.isRecalled || params.hasSendStatus) {
    return false;
  }
  if (params.isInteractiveTarget) {
    return false;
  }
  if (
    params.shiftKey ||
    params.altKey ||
    params.ctrlKey ||
    params.metaKey ||
    params.recentQuickReact
  ) {
    return false;
  }
  return params.isRowBackground;
}

export interface HoverReactionTriggerParams {
  isOutgoing: boolean;
  selectMode: boolean;
  isRecalled: boolean;
  hasSendStatus: boolean;
}

export function canShowHoverReactionTrigger(params: HoverReactionTriggerParams): boolean {
  return !params.isOutgoing && !params.selectMode && !params.isRecalled && !params.hasSendStatus;
}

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

export type QuickReactModifier = "shift" | "alt" | "off";

export const QUICK_REACT_SHORTCUT_STORAGE_KEY = "teza.quickReactShortcut.v1";

export const QUICK_REACT_SHORTCUT_EMOJIS = ["❤️", "👍", "😆", "😮", "😢", "😠"] as const;

export interface QuickReactShortcutPref {
  modifier: QuickReactModifier;
  emoji: string;
}

export const DEFAULT_QUICK_REACT_SHORTCUT_PREF: QuickReactShortcutPref = {
  modifier: "shift",
  emoji: "❤️",
};

export interface SimpleShortcutStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

const quickReactShortcutListeners = new Set<(pref: QuickReactShortcutPref) => void>();

function getDefaultQuickReactStorage(): SimpleShortcutStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function normalizeQuickReactShortcutPref(raw: unknown): QuickReactShortcutPref {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_QUICK_REACT_SHORTCUT_PREF };
  }
  const obj = raw as Record<string, unknown>;
  const modifier: QuickReactModifier =
    obj.modifier === "alt" || obj.modifier === "off" || obj.modifier === "shift"
      ? obj.modifier
      : DEFAULT_QUICK_REACT_SHORTCUT_PREF.modifier;
  const emoji =
    typeof obj.emoji === "string"
      ? normalizeReactionEmoji(obj.emoji) || DEFAULT_QUICK_REACT_SHORTCUT_PREF.emoji
      : DEFAULT_QUICK_REACT_SHORTCUT_PREF.emoji;
  return { modifier, emoji };
}

export function loadQuickReactShortcutPref(
  storage?: SimpleShortcutStorage | null,
): QuickReactShortcutPref {
  const s = storage === undefined ? getDefaultQuickReactStorage() : storage;
  if (!s) return { ...DEFAULT_QUICK_REACT_SHORTCUT_PREF };
  try {
    const raw = s.getItem(QUICK_REACT_SHORTCUT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_QUICK_REACT_SHORTCUT_PREF };
    return normalizeQuickReactShortcutPref(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_QUICK_REACT_SHORTCUT_PREF };
  }
}

export function saveQuickReactShortcutPref(
  pref: QuickReactShortcutPref,
  storage?: SimpleShortcutStorage | null,
): QuickReactShortcutPref {
  const normalized = normalizeQuickReactShortcutPref(pref);
  const defaultStorage = getDefaultQuickReactStorage();
  const usingDefaultStorage =
    storage === undefined || (defaultStorage !== null && storage === defaultStorage);
  const s = storage === undefined ? defaultStorage : storage;
  if (s) {
    try {
      s.setItem(QUICK_REACT_SHORTCUT_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
    }
  }
  if (usingDefaultStorage) {
    for (const listener of quickReactShortcutListeners) {
      try {
        listener(normalized);
      } catch {
      }
    }
  }
  return normalized;
}

export function subscribeQuickReactShortcutPref(
  listener: (pref: QuickReactShortcutPref) => void,
): () => void {
  quickReactShortcutListeners.add(listener);
  return () => {
    quickReactShortcutListeners.delete(listener);
  };
}

export interface BubbleQuickReactClickParams {
  modifier: QuickReactModifier;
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

export function shouldTriggerBubbleQuickReactClick(
  params: BubbleQuickReactClickParams,
): boolean {
  if (params.modifier === "off") {
    return false;
  }
  if (params.selectMode || params.isRecalled || params.hasSendStatus) {
    return false;
  }
  if (params.isInteractiveTarget) {
    return false;
  }
  if (params.button !== 0 || params.ctrlKey || params.metaKey) {
    return false;
  }
  const modifierMatched =
    params.modifier === "shift"
      ? params.shiftKey && !params.altKey
      : params.altKey && !params.shiftKey;
  if (!modifierMatched) {
    return false;
  }
  return params.selectedText.trim().length === 0;
}

export const QUICK_REACT_STREAK_WINDOW_MS = 850;
export const QUICK_REACT_MAX_PARTICLES = 10;

export interface QuickReactRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface QuickReactFlightParams {
  bubbleRect: QuickReactRect;
  targetRect?: QuickReactRect | null;
  pointer?: { x: number; y: number } | null;
  streakAnchor?: { x: number; y: number } | null;
  burstIndex: number;
  /** Optional random factor in [0, 1) for natural scatter variation. */
  jitter?: number;
}

export interface QuickReactFlightSpec {
  startX: number;
  startY: number;
  /** Cubic Bezier control point 1 (initial scatter burst inside bubble), relative to start. */
  c1Dx: number;
  c1Dy: number;
  /** Cubic Bezier control point 2 (smooth curving pull toward pill), relative to start. */
  c2Dx: number;
  c2Dy: number;
  /** Final landing point at the reaction summary pill, relative to start. */
  endDx: number;
  endDy: number;
  peakScale: number;
  swayRotateDeg: number;
  durationMs: number;
  landBumpDelayMs: number;
}

export interface QuickReactKeyframe {
  transform: string;
  opacity: number;
  offset: number;
}

function clampNum(v: number, min: number, max: number): number {
  if (min > max) return (min + max) * 0.5;
  return Math.max(min, Math.min(max, v));
}

export function computeQuickReactFlight(
  params: QuickReactFlightParams,
): QuickReactFlightSpec {
  const { bubbleRect, targetRect, pointer, streakAnchor } = params;
  const burstIndex = Math.max(0, Math.floor(params.burstIndex));
  const jitter =
    typeof params.jitter === "number" && Number.isFinite(params.jitter)
      ? Math.max(0, Math.min(0.9999, params.jitter))
      : ((burstIndex * 37 + 13) % 100) / 100;

  const w = Math.max(36, bubbleRect.width);
  const h = Math.max(28, bubbleRect.height);
  const padX = Math.min(14, w * 0.16);
  const padY = Math.min(12, h * 0.18);
  const innerLeft = bubbleRect.left + padX;
  const innerRight = bubbleRect.left + w - padX;
  const innerTop = bubbleRect.top + padY;
  const innerBottom = bubbleRect.top + h - padY;

  const hasValidPointer =
    pointer != null &&
    Number.isFinite(pointer.x) &&
    Number.isFinite(pointer.y) &&
    (pointer.x !== 0 || pointer.y !== 0);

  const rawStartX =
    streakAnchor && Number.isFinite(streakAnchor.x)
      ? streakAnchor.x
      : hasValidPointer
        ? pointer.x
        : bubbleRect.left + w * 0.5;
  const rawStartY =
    streakAnchor && Number.isFinite(streakAnchor.y)
      ? streakAnchor.y
      : hasValidPointer
        ? pointer.y
        : bubbleRect.top + Math.min(22, h * 0.35);

  const startX = clampNum(rawStartX, innerLeft, innerRight);
  const startY = clampNum(rawStartY, innerTop, innerBottom);

  const hasValidTarget =
    targetRect != null &&
    Number.isFinite(targetRect.left) &&
    Number.isFinite(targetRect.top) &&
    targetRect.width > 0 &&
    targetRect.height > 0;

  const endX = hasValidTarget
    ? targetRect.left + targetRect.width * 0.5
    : bubbleRect.left + Math.min(28, w * 0.28);
  const endY = hasValidTarget
    ? targetRect.top + targetRect.height * 0.5
    : bubbleRect.top + h - Math.min(13, h * 0.22);

  // Allow slight headroom above very short 1-line bubbles so the arc stays graceful.
  const arcTop = Math.min(innerTop, bubbleRect.top - (h < 52 ? 16 : 6));
  const arcBottom = Math.max(innerBottom, endY);

  let c1X: number;
  let c1Y: number;
  let c2X: number;
  let c2Y: number;
  let peakScale: number;
  let swayRotateDeg: number;
  let durationMs: number;

  if (burstIndex === 0) {
    // First click: smooth high arc straight from cursor down into the reaction pill.
    const lift = Math.min(48, Math.max(26, h * 0.48));
    c1X = clampNum(startX + (jitter - 0.5) * 20, innerLeft, innerRight);
    c1Y = clampNum(startY - lift, arcTop - 10, arcBottom);
    c2X = clampNum(startX + (endX - startX) * 0.68, innerLeft, innerRight);
    c2Y = clampNum(Math.min(startY, endY) - lift * 0.55, arcTop, arcBottom);
    peakScale = 1.44;
    swayRotateDeg = endX < startX ? -12 : 12;
    durationMs = 520;
  } else {
    // Rapid multi-click: all hearts erupt from 1 shared point, fan out in varied smooth
    // Bezier loops within the bubble frame, then converge gracefully on the reaction pill.
    const goldenAngle = burstIndex * 2.399963229728653 + (jitter - 0.5) * 0.65;
    const radial = 0.62 + ((burstIndex % 3) * 0.16 + jitter * 0.22);
    const maxSpreadX = Math.max(36, Math.min(155, w * 0.58));
    const maxSpreadY = Math.max(30, Math.min(105, Math.max(h, 52) * 0.58));

    // Control point 1 launches outward into the bubble interior.
    const rawC1X = startX + Math.cos(goldenAngle) * maxSpreadX * radial;
    const rawC1Y = startY + Math.sin(goldenAngle) * maxSpreadY * radial - 12;
    c1X = clampNum(rawC1X, innerLeft, innerRight);
    c1Y = clampNum(rawC1Y, arcTop - 8, arcBottom);

    // Control point 2 swings along a curved tangent inside the bubble before diving to end.
    const tangentAngle = goldenAngle + (burstIndex % 2 === 0 ? 1.05 : -1.05);
    const rawC2X =
      endX + (c1X - endX) * 0.45 + Math.cos(tangentAngle) * Math.min(48, maxSpreadX * 0.42);
    const rawC2Y =
      endY + (c1Y - endY) * 0.48 + Math.sin(tangentAngle) * Math.min(34, maxSpreadY * 0.36) - 8;
    c2X = clampNum(rawC2X, innerLeft, innerRight);
    c2Y = clampNum(rawC2Y, arcTop, arcBottom);

    peakScale = Number((1.28 + ((burstIndex * 19 + Math.round(jitter * 28)) % 28) / 100).toFixed(2));
    const rotSign = c1X >= startX ? 1 : -1;
    swayRotateDeg = Math.round(rotSign * (14 + jitter * 14));
    durationMs = 560 + Math.round((burstIndex % 4) * 32 + jitter * 55);
  }

  return {
    startX: Math.round(startX),
    startY: Math.round(startY),
    c1Dx: Math.round(c1X - startX),
    c1Dy: Math.round(c1Y - startY),
    c2Dx: Math.round(c2X - startX),
    c2Dy: Math.round(c2Y - startY),
    endDx: Math.round(endX - startX),
    endDy: Math.round(endY - startY),
    peakScale,
    swayRotateDeg,
    durationMs,
    landBumpDelayMs: Math.max(220, durationMs - 75),
  };
}

/**
 * Samples a single unbroken C-infinity Cubic Bezier trajectory into compositor-friendly
 * linear keyframes so Chromium/WebView2 animates at full 60/120fps with zero corner braking.
 */
export function buildQuickReactKeyframes(
  flight: QuickReactFlightSpec,
  steps = 24,
): QuickReactKeyframe[] {
  const safeSteps = Math.max(8, Math.min(48, Math.floor(steps)));
  const frames: QuickReactKeyframe[] = [];

  for (let i = 0; i <= safeSteps; i += 1) {
    const t = i / safeSteps;
    // Smooth ease-in-out progress along the Bezier curve: crisp launch, airy float, confident swoop.
    const u =
      t < 0.5
        ? 0.5 * Math.pow(2 * t, 1.35)
        : 1 - 0.5 * Math.pow(2 * (1 - t), 1.75);
    const inv = 1 - u;

    // Cubic Bezier B(u) with P0 = (0, 0)
    const b1 = 3 * inv * inv * u;
    const b2 = 3 * inv * u * u;
    const b3 = u * u * u;
    const x = b1 * flight.c1Dx + b2 * flight.c2Dx + b3 * flight.endDx;
    const y = b1 * flight.c1Dy + b2 * flight.c2Dy + b3 * flight.endDy;

    // Smooth continuous scale: pop from 0.38 -> peakScale at t=0.22 -> shrink smoothly to 0.48 at landing.
    let scale: number;
    if (t <= 0.22) {
      const p = t / 0.22;
      const eased = 1 - Math.pow(1 - p, 3);
      scale = 0.38 + (flight.peakScale - 0.38) * eased;
    } else {
      const p = (t - 0.22) / 0.78;
      const eased = p * p * (3 - 2 * p); // smoothstep
      scale = flight.peakScale + (0.46 - flight.peakScale) * eased;
    }

    // Gentle sinusoidal tilt that naturally levels back to 0deg on arrival.
    const rot = Math.sin(t * Math.PI) * flight.swayRotateDeg * (1 - t * 0.35);

    // Quick fade-in at launch, full opacity through flight, clean fade-out right on pill contact.
    let opacity = 1;
    if (t < 0.08) {
      opacity = t / 0.08;
    } else if (t > 0.88) {
      opacity = Math.max(0, (1 - t) / 0.12);
    }

    frames.push({
      offset: Number(t.toFixed(4)),
      opacity: Number(opacity.toFixed(3)),
      transform: `translate3d(calc(-50% + ${x.toFixed(1)}px), calc(-50% + ${y.toFixed(1)}px), 0) scale(${scale.toFixed(3)}) rotate(${rot.toFixed(1)}deg)`,
    });
  }

  return frames;
}
