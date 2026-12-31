import type { Message } from "./parallel.ts";
import {
  resolveRecalledBubblePresentation,
  shouldIncludeRecalledInTimeline,
  type RecalledMessageDisplayMode,
} from "../utils/recalledDisplay.ts";

export function inboxPresentation(m: Message, mode: RecalledMessageDisplayMode, revealed: boolean) {
  return resolveRecalledBubblePresentation({
    is_recalled: m.recalled,
    text: m.text,
    attachment_url: m.url ?? null,
    attachment_name: m.file,
    quote: m.quote ? { msg_id: m.quote.msgId, sender_name: m.quote.sender, snippet: m.quote.text } : null,
  }, mode, revealed);
}

export function inboxTimeline(messages: Message[], mode: RecalledMessageDisplayMode) {
  const recalled = new Set(messages.filter(m => m.recalled).map(m => m.id));
  return messages.filter(m => shouldIncludeRecalledInTimeline({ is_recalled: m.recalled }, mode))
    .map(m => m.quote && recalled.has(m.quote.msgId) ? { ...m, quote: null } : m);
}
