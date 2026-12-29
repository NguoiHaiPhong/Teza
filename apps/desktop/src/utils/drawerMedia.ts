import type { MessageDto } from "../types";

export function canFetchDrawerPage(page?: { fetched: boolean }) {
  return !page?.fetched;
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
