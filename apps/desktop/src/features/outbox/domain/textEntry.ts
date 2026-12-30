import type { MessageDto, OutgoingMention, TextStyleSpanDto } from "../../../types.ts";
import { buildOptimisticQuoteRef } from "../../../utils/quoteDisplay.ts";
import { mergeOutboxIntoMessages, type OutboxByThread, type OutboxEntry } from "../../../utils/outboxState.ts";
import { upsertMsg } from "../../../utils/threadState.ts";

interface Draft {
  targetThreadId: string;
  tempId: string;
  text: string;
  quoteTarget: MessageDto | null;
  mentions?: OutgoingMention[];
  urgency?: number;
  textStyles?: TextStyleSpanDto[];
  timestamp: number;
  senderId?: string;
  lang: string;
}

export function makeTextEntry({
  targetThreadId, tempId, text, quoteTarget, mentions, urgency, textStyles, timestamp, senderId, lang,
}: Draft): OutboxEntry {
  const normalizedUrgency = urgency === 1 || urgency === 2 ? urgency : 0;
  const cleanTextStyles = textStyles && textStyles.length > 0 ? textStyles : undefined;
  const quoteSnap = quoteTarget ? buildOptimisticQuoteRef(quoteTarget, lang) : null;
  const optimistic: MessageDto = {
    msg_id: tempId,
    thread_id: targetThreadId,
    sender_id: senderId || "me",
    sender_name: "Bạn",
    text,
    msg_type: "chat.text",
    ts: timestamp,
    is_outgoing: true,
    is_recalled: false,
    is_pinned: false,
    quote: quoteSnap,
    reactions: [],
    attachment_url: null,
    attachment_name: null,
    text_styles: cleanTextStyles ?? null,
    send_status: "sending",
    urgency: normalizedUrgency,
  };
  return { msg: optimistic, quoteTarget, mentions, urgency: normalizedUrgency, textStyles: cleanTextStyles };
}

type Extras = [mentions?: OutgoingMention[], urgency?: number, styles?: TextStyleSpanDto[]];
interface Transport {
  sendQuote(id: string, text: string, target: MessageDto, ...extra: Extras): Promise<MessageDto>;
  sendText(id: string, text: string, ...extra: Extras): Promise<MessageDto>;
}

export function deliverText(transport: Transport, entry: OutboxEntry) {
  const { msg, quoteTarget, mentions, urgency, textStyles } = entry;
  const extra: Extras = [mentions, urgency || undefined, textStyles];
  return quoteTarget
    ? transport.sendQuote(msg.thread_id, msg.text, quoteTarget, ...extra)
    : transport.sendText(msg.thread_id, msg.text, ...extra);
}

export function reconcileText(
  previous: MessageDto[], tempId: string, sent: MessageDto, remaining: OutboxByThread, offset: number,
) {
  const visible = previous.filter((msg) => msg.msg_id !== tempId);
  return mergeOutboxIntoMessages(
    sent.thread_id, upsertMsg(visible, sent, offset), remaining, offset,
  );
}
