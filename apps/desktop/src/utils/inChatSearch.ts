import type { MessageDto } from "../types.ts";
import { parsePollPayload } from "./richMessage.ts";
import { extractKoreanChoseong, isKoreanChoseongQuery, normalizeForSearch } from "./searchNormalize.ts";

export type ThreadSearchHit = Pick<MessageDto, "msg_id" | "ts">;

export interface ThreadSearchRequest {
  threadId: string;
  query: string;
  senderId: string | null;
  fromTs: number | null;
  toTs: number | null;
  minUrgency: number | null;
  limit: number;
}

function extraSearchText(message: MessageDto): string {
  const name = message.attachment_name ?? "";
  if (name.startsWith("teza-poll:")) {
    const poll = parsePollPayload(message);
    return poll ? `${poll.question} ${poll.options.map((o) => o.content).join(" ")}` : "";
  }
  return name.startsWith("teza-reminder:") || name.startsWith("teza-call:") ? "" : name;
}

export function isExcludedThreadHit(message: MessageDto, now: number): boolean {
  const ttl = message.ttl_ms ?? 0;
  return message.is_recalled || (ttl > 0 && message.ts > 0 && message.ts + ttl <= now);
}

export function loadedThreadHits(
  messages: readonly MessageDto[],
  request: ThreadSearchRequest,
  now = Date.now(),
): ThreadSearchHit[] {
  const { threadId, senderId, fromTs, toTs, minUrgency, limit } = request;
  const terms = request.query.normalize("NFC").toLowerCase().split(/[\s"\p{Cc}]+/u)
    .map((term) => term.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean).slice(0, 32);
  if (!terms.length && !senderId && !fromTs && !toTs && !minUrgency) return [];
  const accented = terms.join(" ");
  const phrase = normalizeForSearch(accented);
  const tokens = phrase.split(" ");
  const hasInitials = tokens.some(isKoreanChoseongQuery);
  const separated = terms.length > 1 ? phrase.replace(/[^\p{L}\p{N}]+/gu, " ") : "";
  const sender = senderId?.toLowerCase();
  const hits: Array<{ msg_id: string; ts: number; exact: boolean }> = [];
  for (const message of messages) {
    if (message.thread_id !== threadId || isExcludedThreadHit(message, now)) continue;
    if (sender === "me" ? !message.is_outgoing :
      sender && message.sender_id !== senderId && message.sender_name.toLowerCase() !== sender) continue;
    if (fromTs !== null && message.ts < fromTs) continue;
    if (toTs !== null && message.ts > toTs) continue;
    if (minUrgency !== null && (message.urgency ?? 0) < minUrgency) continue;
    let exact = false;
    if (phrase) {
      const fields = [message.text, message.sender_name];
      if (message.attachment_name) fields.push(extraSearchText(message));
      if (hasInitials) {
        const folded = fields.map(normalizeForSearch).join("\n");
        const initials = extractKoreanChoseong(folded);
        if (!tokens.every((token) => folded.includes(token) ||
          (isKoreanChoseongQuery(token) && initials.includes(token)))) continue;
      } else if (tokens.length > 1) {
        const combined = fields.map(normalizeForSearch).join(" ");
        const combinedSep = combined.replace(/[^\p{L}\p{N}]+/gu, " ");
        if (!tokens.every((token) => combined.includes(token) || combinedSep.includes(token))) {
          continue;
        }
      } else if (!fields.some((field) => {
        const folded = normalizeForSearch(field);
        return folded.includes(phrase) ||
          (separated && folded.replace(/[^\p{L}\p{N}]+/gu, " ").includes(separated));
      })) {
        continue;
      }
      exact = accented !== phrase && fields.some((field) => field.toLowerCase().includes(accented));
    }
    hits.push({ msg_id: message.msg_id, ts: message.ts, exact });
  }
  hits.sort((a, b) => Number(b.exact) - Number(a.exact) || b.ts - a.ts ||
    (a.msg_id < b.msg_id ? 1 : a.msg_id > b.msg_id ? -1 : 0));
  return hits.slice(0, limit).map(({ msg_id, ts }) => ({ msg_id, ts }));
}

export function nextThreadHit(
  hits: readonly ThreadSearchHit[],
  activeIndex: number,
  direction: 1 | -1,
): ThreadSearchHit | undefined {
  if (!hits.length) return undefined;
  if (activeIndex < 0) return direction === 1 ? hits[0] : hits[hits.length - 1];
  return hits[(activeIndex + direction + hits.length) % hits.length];
}
