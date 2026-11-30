import type { MessageDto, ThreadKind } from "../types.ts";
import { foldVietnameseText } from "./mentions.ts";
import { dayKey } from "./threadState.ts";

export interface MessageDaySummary {
  dayKey: string;
  /** Timestamp (ms) of the first message on this day. */
  ts: number;
  firstMsgId: string;
  count: number;
}

/**
 * Collect unique local calendar days present in `messages` (preserving chronological order).
 */
export function extractAvailableMessageDays(messages: MessageDto[]): MessageDaySummary[] {
  const days: MessageDaySummary[] = [];
  const byKey = new Map<string, MessageDaySummary>();
  for (const m of messages) {
    if (!Number.isFinite(m.ts) || m.ts <= 0) continue;
    const key = dayKey(m.ts);
    const existing = byKey.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      const entry: MessageDaySummary = {
        dayKey: key,
        ts: m.ts,
        firstMsgId: m.msg_id,
        count: 1,
      };
      byKey.set(key, entry);
      days.push(entry);
    }
  }
  return days;
}

/**
 * Format a timestamp (ms) into local `YYYY-MM-DD` suitable for `<input type="date">`.
 */
export function formatLocalInputDate(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Parse a `YYYY-MM-DD` string into local midnight timestamp (ms).
 */
export function parseLocalDateToStartMs(yyyyMmDd: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  return d.getTime();
}

/**
 * Find the first message on the requested local `YYYY-MM-DD` date, or (when `allowNearest` is true)
 * the first message on or after that date (falling back to the last message before it if none).
 */
export function findMessageForLocalDate(
  messages: MessageDto[],
  yyyyMmDd: string,
  allowNearest = false,
): MessageDto | null {
  const startMs = parseLocalDateToStartMs(yyyyMmDd);
  if (startMs === null || messages.length === 0) return null;
  const targetDayKey = dayKey(startMs);
  for (const m of messages) {
    if (dayKey(m.ts) === targetDayKey) {
      return m;
    }
  }
  if (!allowNearest) return null;
  for (const m of messages) {
    if (m.ts >= startMs) return m;
  }
  return messages[messages.length - 1] ?? null;
}

const MENTION_ALL_TOKENS = ["@all", "@tat ca", "@tatca", "@everyone", "@channel", "@모두", "@전체"];

/**
 * Return true when an incoming, non-recalled message text explicitly mentions the current user
 * via `@<displayName>` or `@all` / `@Tất cả` / `@everyone` / `@모두` (accent-insensitive).
 */
export function messageMentionsCurrentUser(
  msg: Pick<MessageDto, "text" | "is_outgoing" | "is_recalled" | "sender_id">,
  opts: {
    myUid?: string | null;
    myName?: string | null;
    threadKind?: ThreadKind | string;
  },
): boolean {
  if (msg.is_outgoing || msg.is_recalled) return false;
  if (opts.myUid && msg.sender_id && msg.sender_id === opts.myUid) return false;
  const raw = (msg.text || "").trim();
  if (!raw || !raw.includes("@")) return false;

  const folded = foldVietnameseText(raw).toLowerCase();
  for (const token of MENTION_ALL_TOKENS) {
    let idx = folded.indexOf(token);
    while (idx !== -1) {
      const prev = idx === 0 ? " " : folded[idx - 1];
      const afterIdx = idx + token.length;
      const next = afterIdx >= folded.length ? " " : folded[afterIdx];
      const prevOk = !/[a-z0-9_]/i.test(prev);
      const nextOk = !/[a-z0-9_]/i.test(next);
      if (prevOk && nextOk) {
        return true;
      }
      idx = folded.indexOf(token, idx + 1);
    }
  }

  const cleanName = (opts.myName || "").trim();
  if (cleanName.length >= 2) {
    const foldedName = foldVietnameseText(cleanName).toLowerCase();
    if (foldedName.length >= 2) {
      const needle = `@${foldedName}`;
      let idx = folded.indexOf(needle);
      while (idx !== -1) {
        const prev = idx === 0 ? " " : folded[idx - 1];
        const afterIdx = idx + needle.length;
        const next = afterIdx >= folded.length ? " " : folded[afterIdx];
        const prevOk = !/[a-z0-9_]/i.test(prev);
        const nextOk = !/[a-z0-9_]/i.test(next);
        if (prevOk && nextOk) {
          return true;
        }
        idx = folded.indexOf(needle, idx + 1);
      }
    }
  }

  return false;
}

/**
 * Collect chronological `msg_id`s of unread incoming messages mentioning the current user.
 * Includes messages newer than `unreadWatermarkTs` (when `unreadCount > 0`), plus any live
 * message IDs received while the user is scrolled up (`extraUnreadIds`), excluding already
 * visited mention IDs (`visitedIds`).
 */
export function findUnreadMentionMessageIds(
  messages: MessageDto[],
  opts: {
    myUid?: string | null;
    myName?: string | null;
    threadKind?: ThreadKind | string;
    unreadWatermarkTs: number;
    unreadCount: number;
    extraUnreadIds?: ReadonlySet<string>;
    visitedIds?: ReadonlySet<string>;
  },
): string[] {
  const result: string[] = [];
  const hasBaselineUnread = opts.unreadCount > 0;
  const hasExtra = Boolean(opts.extraUnreadIds && opts.extraUnreadIds.size > 0);
  if (!hasBaselineUnread && !hasExtra) return result;

  // When unreadWatermarkTs === 0 and unreadCount > 0, treat the last `unreadCount` incoming msgs as unread.
  let fallbackCutoffTs = opts.unreadWatermarkTs;
  if (hasBaselineUnread && fallbackCutoffTs <= 0) {
    const incoming = messages.filter((m) => !m.is_outgoing && !m.is_recalled);
    const startIdx = Math.max(0, incoming.length - opts.unreadCount);
    fallbackCutoffTs = startIdx > 0 ? incoming[startIdx - 1].ts : 0;
  }

  for (const m of messages) {
    if (opts.visitedIds?.has(m.msg_id)) continue;
    const isUnreadByWatermark = hasBaselineUnread && m.ts > fallbackCutoffTs;
    const isUnreadExtra = Boolean(opts.extraUnreadIds?.has(m.msg_id));
    if (!isUnreadByWatermark && !isUnreadExtra) continue;
    if (
      messageMentionsCurrentUser(m, {
        myUid: opts.myUid,
        myName: opts.myName,
        threadKind: opts.threadKind,
      })
    ) {
      result.push(m.msg_id);
    }
  }
  return result;
}

export function formatCornerBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  return count > 99 ? "99+" : String(Math.floor(count));
}
