import type {
  MessageDto,
  NotificationPrefs,
  NotifyBadgeMode,
  NotifyPosition,
  NotifyPreviewMode,
  ThreadDto,
  ThreadKind,
} from "../types.ts";
import { matchBlockedStickerRule, type BlockedStickerRule } from "./blockedStickers.ts";
import { tokenizeMentions } from "./mentions.ts";

const PREFS_STORAGE_KEY = "teza.notifyPrefs";
const IN_APP_DEFAULT_MIGRATED_KEY = "teza.notifyInAppDefaultV1";

export const NOTIFY_MIN_VISIBLE = 1;
export const NOTIFY_MAX_VISIBLE = 5;
export const NOTIFY_DEFAULT_VISIBLE = 3;

export const DEFAULT_NOTIFY_PREFS: NotificationPrefs = {
  enabled: true,
  sound: true,
  buzz: true,
  notifyDirect: true,
  notifyGroup: true,
  mentionOverride: true,
  notifyWhenFocused: true,
  previewMode: "full",
  position: "bottom-right",
  durationSec: 5,
  maxVisible: NOTIFY_DEFAULT_VISIBLE,
  badgeMode: "unread_messages",
  includeMutedInBadge: false,
  useCustomPopup: true,
};

export function clampNotifyMaxVisible(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return NOTIFY_DEFAULT_VISIBLE;
  return Math.max(NOTIFY_MIN_VISIBLE, Math.min(NOTIFY_MAX_VISIBLE, Math.round(num)));
}

const VALID_POSITIONS = new Set<NotifyPosition>([
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
]);
const VALID_PREVIEW_MODES = new Set<NotifyPreviewMode>(["full", "sender_only", "hidden"]);
const VALID_BADGE_MODES = new Set<NotifyBadgeMode>(["unread_messages", "unread_chats"]);

export function normalizeNotifyPrefs(
  raw?: Partial<NotificationPrefs> | null,
): NotificationPrefs {
  const src = raw ?? {};
  const durationNum = Number(src.durationSec);
  const safeDuration =
    Number.isFinite(durationNum) && durationNum >= 3 && durationNum <= 15
      ? Math.round(durationNum)
      : DEFAULT_NOTIFY_PREFS.durationSec;

  return {
    enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULT_NOTIFY_PREFS.enabled,
    sound: typeof src.sound === "boolean" ? src.sound : DEFAULT_NOTIFY_PREFS.sound,
    buzz: typeof src.buzz === "boolean" ? src.buzz : DEFAULT_NOTIFY_PREFS.buzz,
    notifyDirect:
      typeof src.notifyDirect === "boolean"
        ? src.notifyDirect
        : DEFAULT_NOTIFY_PREFS.notifyDirect,
    notifyGroup:
      typeof src.notifyGroup === "boolean" ? src.notifyGroup : DEFAULT_NOTIFY_PREFS.notifyGroup,
    mentionOverride:
      typeof src.mentionOverride === "boolean"
        ? src.mentionOverride
        : DEFAULT_NOTIFY_PREFS.mentionOverride,
    notifyWhenFocused:
      typeof src.notifyWhenFocused === "boolean"
        ? src.notifyWhenFocused
        : DEFAULT_NOTIFY_PREFS.notifyWhenFocused,
    previewMode:
      src.previewMode && VALID_PREVIEW_MODES.has(src.previewMode)
        ? src.previewMode
        : DEFAULT_NOTIFY_PREFS.previewMode,
    position:
      src.position && VALID_POSITIONS.has(src.position)
        ? src.position
        : DEFAULT_NOTIFY_PREFS.position,
    durationSec: safeDuration,
    maxVisible:
      src.maxVisible !== undefined
        ? clampNotifyMaxVisible(src.maxVisible)
        : DEFAULT_NOTIFY_PREFS.maxVisible,
    badgeMode:
      src.badgeMode && VALID_BADGE_MODES.has(src.badgeMode)
        ? src.badgeMode
        : DEFAULT_NOTIFY_PREFS.badgeMode,
    includeMutedInBadge:
      typeof src.includeMutedInBadge === "boolean"
        ? src.includeMutedInBadge
        : DEFAULT_NOTIFY_PREFS.includeMutedInBadge,
    useCustomPopup:
      typeof src.useCustomPopup === "boolean"
        ? src.useCustomPopup
        : DEFAULT_NOTIFY_PREFS.useCustomPopup,
  };
}

export function loadNotifyPrefs(): NotificationPrefs {
  if (typeof localStorage === "undefined") {
    return { ...DEFAULT_NOTIFY_PREFS };
  }
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
      const normalized = normalizeNotifyPrefs(parsed);
      if (localStorage.getItem(IN_APP_DEFAULT_MIGRATED_KEY) !== "1") {
        localStorage.setItem(IN_APP_DEFAULT_MIGRATED_KEY, "1");
        if (!normalized.notifyWhenFocused) {
          const upgraded: NotificationPrefs = { ...normalized, notifyWhenFocused: true };
          localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(upgraded));
          return upgraded;
        }
      }
      return normalized;
    }
    localStorage.setItem(IN_APP_DEFAULT_MIGRATED_KEY, "1");
    return normalizeNotifyPrefs({
      enabled: localStorage.getItem("litechat.notify") !== "0",
      sound: localStorage.getItem("litechat.sound") !== "0",
      buzz: localStorage.getItem("litechat.buzz") !== "0",
    });
  } catch {
    return { ...DEFAULT_NOTIFY_PREFS };
  }
}

export function saveNotifyPrefs(prefs: NotificationPrefs): void {
  if (typeof localStorage === "undefined") return;
  try {
    const clean = normalizeNotifyPrefs(prefs);
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
  }
}

export function isThreadCurrentlyMuted(
  thread: Pick<ThreadDto, "is_muted" | "muted_until_ts"> | undefined,
  nowMs = Date.now(),
): boolean {
  if (!thread?.is_muted) return false;
  if (!thread.muted_until_ts || thread.muted_until_ts <= 0) return true;
  return thread.muted_until_ts > nowMs;
}

export function isMessageMentioningMe(
  msg: MessageDto,
  myUid: string,
  myName: string,
  options?: boolean | { allowAll?: boolean; threadKind?: ThreadKind },
): boolean {
  const normalizedUid = myUid.trim();
  const cleanName = myName.trim();
  const allowAll =
    typeof options === "boolean"
      ? options
      : options?.allowAll !== undefined
        ? options.allowAll
        : options?.threadKind !== undefined
          ? options.threadKind === "group"
          : true;
  const candidates =
    normalizedUid && cleanName ? [{ id: normalizedUid, name: cleanName }] : [];
  const tokens = tokenizeMentions(msg.text || "", candidates, { allowAll });
  for (const tok of tokens) {
    if (tok.kind !== "mention") continue;
    if (allowAll && tok.isAll) return true;
    if (normalizedUid && tok.userId === normalizedUid) return true;
  }
  const quotedSender = (msg.quote?.sender_name || "").normalize("NFC").trim().toLowerCase();
  const cleanNameLower = cleanName.normalize("NFC").toLowerCase();
  if (
    quotedSender &&
    (quotedSender === "bạn" ||
      quotedSender === "you" ||
      (cleanNameLower && quotedSender === cleanNameLower))
  ) {
    return true;
  }
  return false;
}

export function isMessageRecentForNotification(
  msg: Pick<MessageDto, "ts" | "is_live">,
  nowMs = Date.now(),
  serverClockOffsetMs = 0,
  windowMs = 90_000,
): boolean {
  if (msg.is_live === true) return true;
  if (msg.is_live === false) return false;
  return Math.abs(nowMs + serverClockOffsetMs - msg.ts) < windowMs;
}

export function shouldNotifyMessage(params: {
  msg: MessageDto;
  thread?: ThreadDto;
  isActiveThread: boolean;
  windowFocused: boolean;
  prefs: NotificationPrefs;
  myUid: string;
  myName: string;
  nowMs?: number;
  blockedStickerRules?: readonly BlockedStickerRule[];
}): { showPopup: boolean; playSound: boolean } {
  const {
    msg,
    thread,
    isActiveThread,
    windowFocused,
    prefs,
    myUid,
    myName,
    nowMs,
    blockedStickerRules,
  } = params;
  if (msg.is_outgoing || thread?.kind === "cloud" || thread?.is_hidden) {
    return { showPopup: false, playSound: false };
  }
  if (blockedStickerRules && blockedStickerRules.length > 0) {
    if (matchBlockedStickerRule(msg, blockedStickerRules) !== null) {
      return { showPopup: false, playSound: false };
    }
  }
  if (isActiveThread && windowFocused) {
    return { showPopup: false, playSound: false };
  }

  const kind = thread?.kind ?? "direct";
  if (kind === "direct" && !prefs.notifyDirect) {
    return { showPopup: false, playSound: false };
  }
  if (kind === "group" && !prefs.notifyGroup) {
    return { showPopup: false, playSound: false };
  }

  if (isThreadCurrentlyMuted(thread, nowMs)) {
    const allowedByMention =
      prefs.mentionOverride &&
      isMessageMentioningMe(msg, myUid, myName, { allowAll: kind === "group" });
    if (!allowedByMention) {
      return { showPopup: false, playSound: false };
    }
  }

  const showPopup =
    prefs.enabled && (!windowFocused || (prefs.notifyWhenFocused && !isActiveThread));
  const playSound = prefs.sound && (!windowFocused || !isActiveThread);
  return { showPopup, playSound };
}

// A live group message can arrive before the sidebar has loaded or corrected
// a stale direct row. Use the event for identity, retaining local privacy rules.
export function resolveNotificationThread(
  msg: MessageDto,
  cached?: ThreadDto,
): ThreadDto | undefined {
  const current = cached?.id === msg.thread_id ? cached : undefined;
  if (current?.kind === "cloud") return current;
  if (!current && !msg.thread_kind && !msg.thread_title && !msg.thread_avatar &&
      !msg.thread_is_hidden && !msg.thread_is_muted) return undefined;

  const group = msg.thread_kind === "group" || current?.kind === "group";
  const wasPerson = group && current?.kind === "direct";
  const currentTitle = wasPerson ? "" : current?.title.trim() || "";
  const cleanGroupName = (name?: string) => {
    const text = name?.trim() || "";
    return text === msg.thread_id || text === "Nhóm " + msg.thread_id ||
      /^(Nhóm )?\d{8,}(_\d+)?$/.test(text) ? "" : text;
  };
  const name = group
    ? cleanGroupName(msg.thread_title) || cleanGroupName(currentTitle) || "Nhóm"
    : currentTitle || msg.thread_title?.trim() || "";
  const avatar = wasPerson ? "" : current?.avatar || "";
  const eventMuted = msg.thread_is_muted === true;
  const localMuted = current?.is_muted === true;
  const indefinite = (localMuted && !current?.muted_until_ts) ||
    (eventMuted && !msg.thread_muted_until_ts);
  return {
    last_preview: "",
    last_ts: msg.ts,
    unread_count: 0,
    is_pinned: false,
    ...current,
    id: msg.thread_id,
    kind: group ? "group" : current?.kind ?? msg.thread_kind ?? "direct",
    title: current?.alias?.trim() || name,
    original_name: wasPerson ? name : current?.original_name || name,
    avatar: group ? msg.thread_avatar || avatar : avatar || msg.thread_avatar || "",
    is_hidden: Boolean(current?.is_hidden || msg.thread_is_hidden),
    is_muted: localMuted || eventMuted,
    muted_until_ts: indefinite ? 0 : Math.max(current?.muted_until_ts ?? 0, msg.thread_muted_until_ts ?? 0),
  };
}

export function formatNotificationContent(params: {
  msg: MessageDto;
  thread?: ThreadDto;
  previewMode: NotifyPreviewMode;
}): { title: string; body: string } {
  const { msg, thread, previewMode } = params;
  if (previewMode === "hidden") {
    return { title: "Teza", body: "Bạn có tin nhắn mới" };
  }
  const isGroupThread = thread?.kind === "group";
  const cleanThreadTitle = thread?.title?.trim() || "";
  const title = isGroupThread
    ? cleanThreadTitle || "Nhóm"
    : cleanThreadTitle || msg.sender_name || "Tin nhắn mới";
  if (previewMode === "sender_only") {
    return { title, body: "Đã gửi một tin nhắn mới" };
  }
  const rawBody = msg.text.trim() || msg.attachment_name || "[Tệp đính kèm]";
  const body =
    isGroupThread && msg.sender_name
      ? `${msg.sender_name}: ${rawBody}`
      : rawBody;
  return { title, body };
}

export function computeTotalUnreadBadge(
  threads: ThreadDto[],
  prefs: Pick<NotificationPrefs, "badgeMode" | "includeMutedInBadge">,
  nowMs = Date.now(),
): number {
  let total = 0;
  for (const t of threads) {
    if (t.is_hidden) continue;
    if (t.unread_count <= 0) continue;
    if (!prefs.includeMutedInBadge && isThreadCurrentlyMuted(t, nowMs)) continue;
    total += prefs.badgeMode === "unread_chats" ? 1 : t.unread_count;
  }
  return total;
}
