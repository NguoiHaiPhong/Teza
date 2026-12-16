import type { MessageDto } from "../types.ts";

export type RecalledMessageDisplayMode = "show" | "mask" | "hide";

export const RECALLED_DISPLAY_MODE_KEY = "teza.recalled_display_mode.v1";

export const RECALLED_DISPLAY_MODES: readonly RecalledMessageDisplayMode[] = [
  "show",
  "mask",
  "hide",
];

type RecalledContentSlice = Pick<
  MessageDto,
  "is_recalled" | "text" | "attachment_url" | "attachment_name" | "quote"
>;

const TOMBSTONE_PLACEHOLDERS = new Set([
  "",
  "[tin nhắn đã thu hồi]",
  "tin nhắn đã được thu hồi",
  "[message recalled]",
  "message was recalled",
  "[회수된 메시지]",
]);

export function normalizeRecalledDisplayMode(raw: unknown): RecalledMessageDisplayMode {
  if (raw === "mask" || raw === "hide" || raw === "show") {
    return raw;
  }
  return "show";
}

export function loadRecalledDisplayMode(): RecalledMessageDisplayMode {
  try {
    if (typeof localStorage === "undefined") return "show";
    return normalizeRecalledDisplayMode(localStorage.getItem(RECALLED_DISPLAY_MODE_KEY));
  } catch {
    return "show";
  }
}

export function saveRecalledDisplayMode(mode: RecalledMessageDisplayMode): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(RECALLED_DISPLAY_MODE_KEY, normalizeRecalledDisplayMode(mode));
  } catch {
  }
}

export function isRecalledTombstonePayload(msg: RecalledContentSlice): boolean {
  if (!msg.is_recalled) return false;
  const trimmed = (msg.text || "").trim().toLowerCase();
  const hasAttachmentUrl = Boolean((msg.attachment_url || "").trim());
  const hasAttachmentName = Boolean((msg.attachment_name || "").trim());
  return (
    TOMBSTONE_PLACEHOLDERS.has(trimmed) &&
    !hasAttachmentUrl &&
    !hasAttachmentName &&
    !msg.quote
  );
}

export function hasArchivedRecalledOriginal(msg: RecalledContentSlice): boolean {
  return Boolean(msg.is_recalled) && !isRecalledTombstonePayload(msg);
}

export function shouldIncludeRecalledInTimeline(
  msg: Pick<MessageDto, "is_recalled">,
  mode: RecalledMessageDisplayMode,
): boolean {
  if (!msg.is_recalled) return true;
  return mode !== "hide";
}

export function shouldIncludeRecalledInSearch(
  msg: RecalledContentSlice,
  mode: RecalledMessageDisplayMode,
): boolean {
  if (!msg.is_recalled) return true;
  if (mode !== "show") return false;
  return hasArchivedRecalledOriginal(msg);
}

export interface RecalledBubblePresentation {
  renderAsTombstone: boolean;
  showArchivedBadge: boolean;
  canRevealOriginal: boolean;
  canRemaskOriginal: boolean;
}

export function resolveRecalledBubblePresentation(
  msg: RecalledContentSlice,
  mode: RecalledMessageDisplayMode,
  locallyRevealed: boolean,
): RecalledBubblePresentation {
  if (!msg.is_recalled) {
    return {
      renderAsTombstone: false,
      showArchivedBadge: false,
      canRevealOriginal: false,
      canRemaskOriginal: false,
    };
  }

  const hasOriginal = hasArchivedRecalledOriginal(msg);
  if (!hasOriginal) {
    return {
      renderAsTombstone: true,
      showArchivedBadge: false,
      canRevealOriginal: false,
      canRemaskOriginal: false,
    };
  }

  if (mode === "mask") {
    if (locallyRevealed) {
      return {
        renderAsTombstone: false,
        showArchivedBadge: true,
        canRevealOriginal: false,
        canRemaskOriginal: true,
      };
    }
    return {
      renderAsTombstone: true,
      showArchivedBadge: false,
      canRevealOriginal: true,
      canRemaskOriginal: false,
    };
  }

  return {
    renderAsTombstone: false,
    showArchivedBadge: true,
    canRevealOriginal: false,
    canRemaskOriginal: false,
  };
}

export function countHiddenRecalledMessages(
  messages: ReadonlyArray<Pick<MessageDto, "is_recalled">>,
  mode: RecalledMessageDisplayMode,
): number {
  if (mode !== "hide") return 0;
  let count = 0;
  for (const m of messages) {
    if (m.is_recalled) count += 1;
  }
  return count;
}

export function countRecalledMessages(
  messages: ReadonlyArray<Pick<MessageDto, "is_recalled">>,
): number {
  let count = 0;
  for (const m of messages) {
    if (m.is_recalled) count += 1;
  }
  return count;
}
