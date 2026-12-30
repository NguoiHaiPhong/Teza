import type { NotifyPosition, NotifyToastPayload } from "../types.ts";

export const NOTIFY_STACK_MIN = 1;
export const NOTIFY_STACK_DEFAULT = 3;
export const NOTIFY_STACK_MAX = 5;
export const NOTIFY_MIN_DURATION_MS = 2_500;
export const NOTIFY_MAX_DURATION_MS = 15_000;
export const NOTIFY_DEFAULT_DURATION_MS = 5_000;
export const NOTIFY_LEAVE_MS = 180;
export const NOTIFY_RESUME_MS = 1_200;
export const NOTIFY_FLUSH_MS = 60;
export const NOTIFY_HOVER_MAX_MS = 15_000;

export interface NotifyStackItem {
  /** Stable React key across same-conversation updates so the card does not re-animate. */
  id: string;
  /** Coalescing key: thread_id when known, or "__locked__" when anonymized. */
  key: string;
  thread_id: string;
  title: string;
  body: string;
  avatar: string;
  theme: string;
  position: NotifyPosition;
  duration_ms: number;
  count: number;
  is_buzz: boolean;
  buzz_streak: number;
  full_screen_buzz: boolean;
  buzz_pulse: number;
  updated_at_ms: number;
  expires_at_ms: number;
  leaving_at_ms?: number;
  last_msg_id?: string;
}

export function clampNotifyDurationMs(durationMs: number | undefined | null): number {
  const n = Number(durationMs);
  if (!Number.isFinite(n) || n <= 0) return NOTIFY_DEFAULT_DURATION_MS;
  return Math.max(NOTIFY_MIN_DURATION_MS, Math.min(NOTIFY_MAX_DURATION_MS, Math.round(n)));
}

export function notifyItemKey(payload: Pick<NotifyToastPayload, "thread_id">): string {
  const tid = (payload.thread_id || "").trim();
  return tid.length > 0 ? tid : "__locked__";
}

function clipText(text: string, max: number): string {
  const clean = text.trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

let localSeq = 0;

export function clampNotifyStackLimit(limit: number | undefined | null): number {
  const n = Number(limit);
  if (!Number.isFinite(n)) return NOTIFY_STACK_DEFAULT;
  return Math.max(NOTIFY_STACK_MIN, Math.min(NOTIFY_STACK_MAX, Math.round(n)));
}

export function computeEffectiveInAppMaxVisible(
  preferred: number | undefined | null,
  viewportHeightPx: number,
): number {
  const safePref = clampNotifyStackLimit(preferred);
  if (!Number.isFinite(viewportHeightPx) || viewportHeightPx <= 0) return safePref;
  // Reserve 60px top header + 96px bottom composer clearance; ~82px per card + gap.
  const available = viewportHeightPx - 156;
  const maxFit = Math.max(1, Math.floor(available / 82));
  return Math.max(NOTIFY_STACK_MIN, Math.min(safePref, maxFit));
}

export function trimNotifyStack(
  current: readonly NotifyStackItem[],
  max: number = NOTIFY_STACK_DEFAULT,
): NotifyStackItem[] {
  const limit = clampNotifyStackLimit(max);
  if (current.length <= limit) return current as NotifyStackItem[];
  const next = current.slice();
  while (next.length > limit) {
    let dropIdx = 0;
    for (let i = 1; i < next.length; i += 1) {
      const a = next[i];
      const b = next[dropIdx];
      const aLeaving = a.leaving_at_ms !== undefined;
      const bLeaving = b.leaving_at_ms !== undefined;
      if (aLeaving !== bLeaving ? aLeaving : a.updated_at_ms < b.updated_at_ms) {
        dropIdx = i;
      }
    }
    next.splice(dropIdx, 1);
  }
  return next;
}

export function mergeNotifyStack(
  current: readonly NotifyStackItem[],
  incoming: readonly NotifyToastPayload[],
  nowMs: number,
  max: number = NOTIFY_STACK_DEFAULT,
): NotifyStackItem[] {
  if (incoming.length === 0) return current.slice();
  const limit = clampNotifyStackLimit(max);
  const next = current.slice();

  for (const payload of incoming) {
    const key = notifyItemKey(payload);
    const durationMs = clampNotifyDurationMs(payload.duration_ms);
    const title = clipText(payload.title || "Teza", 120);
    const body = clipText(payload.body || "", 240);
    const isBuzz = Boolean(payload.is_buzz);
    const buzzStreak = payload.buzz_streak ?? (isBuzz ? 1 : 0);
    const fullScreenBuzz = Boolean(payload.full_screen_buzz);
    const msgId = payload.msg_id?.trim() || undefined;

    const idx = next.findIndex((item) => item.key === key);
    if (idx >= 0) {
      const prev = next[idx];
      const sameMsg = Boolean(msgId && prev.last_msg_id && msgId === prev.last_msg_id);
      next[idx] = {
        ...prev,
        thread_id: payload.thread_id,
        title,
        body,
        avatar: payload.avatar ?? prev.avatar,
        theme: payload.theme || prev.theme,
        position: payload.position || prev.position,
        duration_ms: durationMs,
        count: sameMsg ? prev.count : prev.count + 1,
        is_buzz: isBuzz || prev.is_buzz,
        buzz_streak: isBuzz ? Math.max(buzzStreak, prev.buzz_streak) : prev.buzz_streak,
        full_screen_buzz: fullScreenBuzz,
        buzz_pulse: isBuzz ? prev.buzz_pulse + 1 : prev.buzz_pulse,
        updated_at_ms: nowMs,
        expires_at_ms: nowMs + durationMs,
        leaving_at_ms: undefined,
        last_msg_id: msgId ?? prev.last_msg_id,
      };
    } else {
      localSeq += 1;
      next.push({
        id: `${key}@${nowMs}#${localSeq}`,
        key,
        thread_id: payload.thread_id,
        title,
        body,
        avatar: payload.avatar || "",
        theme: payload.theme || "zalo-light",
        position: payload.position || "bottom-right",
        duration_ms: durationMs,
        count: 1,
        is_buzz: isBuzz,
        buzz_streak: buzzStreak,
        full_screen_buzz: fullScreenBuzz,
        buzz_pulse: isBuzz ? 1 : 0,
        updated_at_ms: nowMs,
        expires_at_ms: nowMs + durationMs,
        last_msg_id: msgId,
      });
    }
  }

  while (next.length > limit) {
    let dropIdx = 0;
    for (let i = 1; i < next.length; i += 1) {
      const a = next[i];
      const b = next[dropIdx];
      const aLeaving = a.leaving_at_ms !== undefined;
      const bLeaving = b.leaving_at_ms !== undefined;
      if (aLeaving !== bLeaving ? aLeaving : a.updated_at_ms < b.updated_at_ms) {
        dropIdx = i;
      }
    }
    next.splice(dropIdx, 1);
  }

  return next;
}

export function markNotifyItemLeaving(
  current: readonly NotifyStackItem[],
  keyOrId: string,
  nowMs: number,
): NotifyStackItem[] {
  let changed = false;
  const next = current.map((item) => {
    if ((item.id !== keyOrId && item.key !== keyOrId) || item.leaving_at_ms !== undefined) {
      return item;
    }
    changed = true;
    return { ...item, leaving_at_ms: nowMs };
  });
  return changed ? next : (current as NotifyStackItem[]);
}

export function removeNotifyThreadImmediate(
  current: readonly NotifyStackItem[],
  threadId: string,
): NotifyStackItem[] {
  const tid = threadId.trim();
  if (!tid) return current as NotifyStackItem[];
  const filtered = current.filter((item) => item.thread_id !== tid && item.key !== tid);
  return filtered.length === current.length ? (current as NotifyStackItem[]) : filtered;
}

export function extendNotifyStackAfterHover(
  current: readonly NotifyStackItem[],
  nowMs: number,
  resumeMs: number = NOTIFY_RESUME_MS,
): NotifyStackItem[] {
  const floor = nowMs + resumeMs;
  let changed = false;
  const next = current.map((item) => {
    if (item.leaving_at_ms === undefined && item.expires_at_ms < floor) {
      changed = true;
      return { ...item, expires_at_ms: floor };
    }
    return item;
  });
  return changed ? next : (current as NotifyStackItem[]);
}

export function tickNotifyStack(
  current: readonly NotifyStackItem[],
  nowMs: number,
  hovering: boolean,
  leaveMs: number = NOTIFY_LEAVE_MS,
): { next: NotifyStackItem[]; changed: boolean } {
  let changed = false;
  const next: NotifyStackItem[] = [];
  for (const item of current) {
    if (item.leaving_at_ms !== undefined) {
      if (nowMs >= item.leaving_at_ms + leaveMs) {
        changed = true;
        continue;
      }
      next.push(item);
      continue;
    }
    if (!hovering && nowMs >= item.expires_at_ms) {
      changed = true;
      next.push({ ...item, leaving_at_ms: nowMs });
      continue;
    }
    next.push(item);
  }
  return { next: changed ? next : (current as NotifyStackItem[]), changed };
}

export function nextNotifyTickDelayMs(
  current: readonly NotifyStackItem[],
  nowMs: number,
  hovering: boolean,
  leaveMs: number = NOTIFY_LEAVE_MS,
): number | null {
  let earliest = Number.POSITIVE_INFINITY;
  for (const item of current) {
    if (item.leaving_at_ms !== undefined) {
      earliest = Math.min(earliest, item.leaving_at_ms + leaveMs);
    } else if (!hovering) {
      earliest = Math.min(earliest, item.expires_at_ms);
    }
  }
  if (!Number.isFinite(earliest)) return null;
  return Math.max(0, earliest - nowMs);
}

export type NotifyDeliveryTarget = "in-app" | "desktop-popup" | "os-native";

export function decideNotifyDeliveryTarget(params: {
  isDesktopTauri: boolean;
  windowFocused: boolean;
  isLocked: boolean;
  webAppInlineTopActive: boolean;
  useCustomPopup: boolean;
  isBuzz?: boolean;
  forceDesktopPopup?: boolean;
}): NotifyDeliveryTarget {
  if (!params.isDesktopTauri) {
    return "in-app";
  }
  if (
    !params.forceDesktopPopup &&
    params.windowFocused &&
    !params.isLocked &&
    !params.webAppInlineTopActive
  ) {
    return "in-app";
  }
  if (params.isBuzz || params.useCustomPopup) {
    return "desktop-popup";
  }
  return "os-native";
}
