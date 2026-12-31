import type { MediaStoreItemDto, MediaStorePageDto, MessageDto } from "../types";

export function drawerMediaSource(item: Pick<MessageDto, "attachment_url" | "thumb_url">) {
  const original = item.attachment_url?.trim();
  const preview = item.thumb_url?.trim();
  return { url: original || preview || "", previewOnly: !original && Boolean(preview) };
}

export function canFetchDrawerPage(page?: { fetched: boolean }) {
  return !page?.fetched;
}

interface MediaSlice {
  items: MediaStoreItemDto[];
  hasMore: boolean;
  lastId: string | null;
}

export interface DrawerMediaStoreTabEntry extends MediaSlice {
  loading: boolean;
  fetched: boolean;
  // Survives a failed request, including when the drawer is closed and reopened.
  requestCursor?: string | null;
  requestId?: number;
  // A disconnected slice is not displayed until the server confirms the join.
  pendingTail?: MediaSlice;
}

function itemKey(item: MediaStoreItemDto) {
  return item.global_msg_id || item.id || item.src_url || item.thumb_url || "";
}

function appendUnique(items: MediaStoreItemDto[], more: MediaStoreItemDto[]) {
  const seen = new Set(items.map(itemKey));
  return items.concat(more.filter((item) => {
    const key = itemKey(item);
    if (key && seen.has(key)) return false;
    seen.add(key);
    return true;
  }));
}

export function requestDrawerPage(
  prev: DrawerMediaStoreTabEntry | undefined,
  cursor: string | null,
  requestId?: number,
): DrawerMediaStoreTabEntry {
  return {
    items: prev?.items ?? [],
    hasMore: prev?.hasMore ?? false,
    lastId: prev?.lastId ?? null,
    pendingTail: prev?.pendingTail,
    requestCursor: cursor,
    ...(requestId !== undefined && { requestId }),
    loading: true,
    fetched: false,
  };
}

// A reopened tab may reuse the same cursor while its previous request is in flight.
export function ownsDrawerRequest(page: DrawerMediaStoreTabEntry | undefined, requestId: number) {
  return page?.loading === true && page.requestId === requestId;
}

export function receiveDrawerPage(
  prev: DrawerMediaStoreTabEntry,
  page: MediaStorePageDto,
): DrawerMediaStoreTabEntry {
  const cursor = prev.requestCursor;
  const fresh = page.items ?? [];
  const items = appendUnique(cursor ? prev.items : [], fresh);
  const lastId = page.last_id || null;
  const hasMore = Boolean(page.has_more && lastId && lastId !== cursor);
  const next = { items, lastId, hasMore, loading: false, fetched: true };
  if (!hasMore) return next;

  // Only reuse the old cursor when the end of the refreshed slice overlaps
  // the cached slice. The new page is authoritative up to that boundary.
  const tail = cursor ? prev.pendingTail : prev;
  if (!tail?.items.length) return next;
  const boundary = fresh.length ? itemKey(fresh[fresh.length - 1]) : "";
  const index = boundary ? tail.items.findIndex((item) => itemKey(item) === boundary) : -1;
  if (index < 0) {
    const { items, lastId, hasMore } = tail;
    return { ...next, pendingTail: { items, lastId, hasMore } };
  }
  if (index === tail.items.length - 1 || (tail.hasMore && !tail.lastId)) return next;
  return {
    ...next,
    items: appendUnique(items, tail.items.slice(index + 1)),
    lastId: tail.lastId,
    hasMore: tail.hasMore,
  };
}

// Reconcile within one conversation. Preserve SQLite IDs for opening the
// original message even if the server returns a different global ID.
export function mergeDrawerMedia(local: MessageDto[], remote: MessageDto[]): MessageDto[] {
  const out = local.slice();
  const ids = new Map<string, number>();
  const clients = new Map<string, number>();
  function remember(row: MessageDto, i: number) {
    if (row.msg_id && row.msg_id !== "0") ids.set(row.msg_id, i);
    const client = row.cli_msg_id;
    if (client && client !== "0" && row.sender_id) {
      const key = JSON.stringify([row.sender_id, client]);
      clients.set(key, clients.has(key) ? -1 : i);
    }
  }
  out.forEach(remember);
  for (const row of remote) {
    const index = ids.get(row.msg_id) ?? clients.get(JSON.stringify([row.sender_id, row.cli_msg_id]));
    if (index == null || index < 0) {
      remember(row, out.length);
      out.push(row);
      continue;
    }
    const prev = out[index];
    if (prev.is_recalled || prev.thread_id !== row.thread_id) continue;
    // Keep local-only sources. Only refresh expiring remote addresses.
    const refresh = (old?: string | null, fresh?: string | null) =>
      fresh?.trim() && (!old?.trim() || /^https?:\/\//i.test(old)) ? fresh : old ?? null;
    out[index] = {
      ...prev,
      attachment_url: refresh(prev.attachment_url, row.attachment_url),
      thumb_url: refresh(prev.thumb_url, row.thumb_url),
      cli_msg_id: prev.cli_msg_id || row.cli_msg_id,
    };
  }
  return out;
}
