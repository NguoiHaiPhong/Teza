import type { MessageDto } from "../types.ts";
import { upsertMsg } from "./threadState.ts";

export interface CachedThreadPage {
  messages: MessageDto[];
  hasMore: boolean;
}

export const MAX_CACHED_THREAD_PAGES = 32;
export const MAX_CACHED_MESSAGES_PER_THREAD = 80;

export function saveThreadPageCache(
  cache: Map<string, CachedThreadPage>,
  threadId: string,
  messages: MessageDto[],
  hasMore: boolean,
): void {
  if (!threadId) return;
  const committed = messages.filter((m) => m.thread_id === threadId && !m.send_status);
  if (committed.length === 0) {
    cache.delete(threadId);
    return;
  }
  const trimmed =
    committed.length > MAX_CACHED_MESSAGES_PER_THREAD
      ? committed.slice(committed.length - MAX_CACHED_MESSAGES_PER_THREAD)
      : committed;
  const effectiveHasMore = hasMore || committed.length > MAX_CACHED_MESSAGES_PER_THREAD;
  cache.delete(threadId);
  cache.set(threadId, { messages: trimmed, hasMore: effectiveHasMore });
  while (cache.size > MAX_CACHED_THREAD_PAGES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function getThreadPageCache(
  cache: Map<string, CachedThreadPage>,
  threadId: string,
): CachedThreadPage | null {
  const hit = cache.get(threadId);
  if (!hit) return null;
  cache.delete(threadId);
  cache.set(threadId, hit);
  return hit;
}

export function patchThreadPageCacheUpsert(
  cache: Map<string, CachedThreadPage>,
  threadId: string,
  msg: MessageDto,
  clockOffsetMs = 0,
): void {
  if (!threadId || msg.send_status) return;
  const hit = cache.get(threadId);
  if (!hit) return;
  const next = upsertMsg(hit.messages, msg, clockOffsetMs);
  saveThreadPageCache(cache, threadId, next, hit.hasMore);
}

export function patchThreadPageCacheRecall(
  cache: Map<string, CachedThreadPage>,
  threadId: string,
  msgId: string,
  updated?: MessageDto,
): void {
  const hit = cache.get(threadId);
  if (!hit) return;
  let changed = false;
  const next = hit.messages.map((m) => {
    if (m.msg_id !== msgId) return m;
    changed = true;
    return updated ? { ...m, ...updated, is_recalled: true } : { ...m, is_recalled: true };
  });
  if (changed) {
    cache.set(threadId, { messages: next, hasMore: hit.hasMore });
  }
}

export function patchThreadPageCacheDelete(
  cache: Map<string, CachedThreadPage>,
  threadId: string,
  msgId: string,
): void {
  const hit = cache.get(threadId);
  if (!hit) return;
  const next = hit.messages.filter((m) => m.msg_id !== msgId);
  if (next.length === hit.messages.length) return;
  if (next.length === 0) {
    cache.delete(threadId);
  } else {
    cache.set(threadId, { messages: next, hasMore: hit.hasMore });
  }
}

function isSameCommittedPage(a: MessageDto[], b: MessageDto[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ma = a[i];
    const mb = b[i];
    if (
      ma.msg_id !== mb.msg_id ||
      ma.ts !== mb.ts ||
      ma.text !== mb.text ||
      ma.is_recalled !== mb.is_recalled ||
      ma.is_pinned !== mb.is_pinned ||
      ma.saved_path !== mb.saved_path ||
      ma.attachment_url !== mb.attachment_url ||
      ma.reactions.length !== mb.reactions.length ||
      (ma.reaction_actors?.length ?? 0) !== (mb.reaction_actors?.length ?? 0)
    ) {
      return false;
    }
  }
  return true;
}

export function reconcileFreshThreadPage(
  prevMsgs: MessageDto[],
  freshPage: MessageDto[],
  clockOffsetMs = 0,
): MessageDto[] {
  const committedPrev = prevMsgs.filter((m) => !m.send_status);
  if (freshPage.length === 0) {
    return committedPrev.length === 0 ? prevMsgs : [];
  }
  const freshFirstTs = freshPage[0].ts;
  const freshLastTs = freshPage[freshPage.length - 1].ts;
  const freshIds = new Set(freshPage.map((m) => m.msg_id));

  const olderPrefix = committedPrev.filter(
    (m) => m.ts < freshFirstTs && !freshIds.has(m.msg_id),
  );
  const newerLive = committedPrev.filter(
    (m) => m.ts > freshLastTs && !freshIds.has(m.msg_id),
  );

  let merged: MessageDto[];
  if (olderPrefix.length === 0 && newerLive.length === 0) {
    merged = freshPage;
  } else {
    merged = [...olderPrefix, ...freshPage];
    for (const m of newerLive) {
      merged = upsertMsg(merged, m, clockOffsetMs);
    }
  }

  if (committedPrev.length === prevMsgs.length && isSameCommittedPage(committedPrev, merged)) {
    return prevMsgs;
  }
  return merged;
}
