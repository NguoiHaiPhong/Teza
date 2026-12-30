import { useMemo } from "react";
import type { MessageDto, ThreadDetailsDto } from "../../types";
import { mergeDrawerMedia, type DrawerMediaStoreTabEntry } from "../../utils/drawerMedia";

interface Sources {
  threadId?: string;
  accountId?: string;
  activeThreadDetails: ThreadDetailsDto | null;
  drawerSenderNameMap: ReadonlyMap<string, string>;
  activeMediaStoreMediaEntry?: DrawerMediaStoreTabEntry;
  activeMediaStoreFilesEntry?: DrawerMediaStoreTabEntry;
  activeMediaStoreLinksEntry?: DrawerMediaStoreTabEntry;
}

export function useDrawerItems({
  threadId, accountId, activeThreadDetails, drawerSenderNameMap,
  activeMediaStoreMediaEntry, activeMediaStoreFilesEntry, activeMediaStoreLinksEntry,
}: Sources) {
  const drawerAllMediaItems = useMemo(() => {
    const local = activeThreadDetails?.media_items ?? [];
    const srv = activeMediaStoreMediaEntry?.items ?? [];
    const out: MessageDto[] = [];
    for (const s of srv) {
      const msgKey = s.global_msg_id || s.id;
      if (!s.src_url && !s.thumb_url) continue;
      const ownerId = (s.owner_id || "").trim();
      out.push({
        msg_id: msgKey || `srv-media-${s.ts}-${out.length}`,
        cli_msg_id: s.client_msg_id || null,
        thread_id: threadId ?? "",
        sender_id: ownerId,
        sender_name: ownerId ? drawerSenderNameMap.get(ownerId) || "" : "",
        text: s.title || s.file_name || "",
        msg_type:
          s.sub_type === 2 || s.media_type.toLowerCase() === "video"
            ? "chat.video"
            : "chat.photo",
        ts: s.ts,
        is_outgoing: Boolean(ownerId && accountId && ownerId === accountId),
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: s.src_url,
        attachment_name: s.file_name || s.title || null,
        thumb_url: s.thumb_url || null,
        duration_ms: s.duration_ms || null,
      });
    }
    return mergeDrawerMedia(local, out);
  }, [
    threadId,
    activeThreadDetails?.media_items,
    activeMediaStoreMediaEntry?.items,
    drawerSenderNameMap,
    accountId,
  ]);

  const drawerAllFileItems = useMemo(() => {
    const local = activeThreadDetails?.file_items ?? [];
    const srv = activeMediaStoreFilesEntry?.items ?? [];
    const seen = new Set<string>();
    const out: MessageDto[] = [];
    for (const item of local) {
      const k = item.msg_id || item.attachment_url || "";
      if (k) seen.add(k);
      out.push(item);
    }
    for (const s of srv) {
      const msgKey = s.global_msg_id || s.id;
      const k = msgKey || s.src_url || "";
      if (!k || seen.has(k) || !s.src_url) continue;
      seen.add(k);
      const ownerId = (s.owner_id || "").trim();
      out.push({
        msg_id: msgKey || `srv-file-${s.ts}-${out.length}`,
        cli_msg_id: s.client_msg_id || null,
        thread_id: threadId ?? "",
        sender_id: ownerId,
        sender_name: ownerId ? drawerSenderNameMap.get(ownerId) || "" : "",
        text: s.file_name || s.title || s.src_url,
        msg_type: "share.file",
        ts: s.ts,
        is_outgoing: Boolean(ownerId && accountId && ownerId === accountId),
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: s.src_url,
        attachment_name: s.file_name || s.title || null,
      });
    }
    return out;
  }, [
    threadId,
    activeThreadDetails?.file_items,
    activeMediaStoreFilesEntry?.items,
    drawerSenderNameMap,
    accountId,
  ]);

  const drawerAllLinkItems = useMemo(() => {
    const local = activeThreadDetails?.link_items ?? [];
    const srv = activeMediaStoreLinksEntry?.items ?? [];
    const seen = new Set<string>();
    const out: MessageDto[] = [];
    for (const item of local) {
      const k = item.msg_id || item.attachment_url || item.text || "";
      if (k) seen.add(k);
      out.push(item);
    }
    for (const s of srv) {
      const msgKey = s.global_msg_id || s.id;
      const k = msgKey || s.src_url || "";
      if (!k || seen.has(k) || !s.src_url) continue;
      seen.add(k);
      const ownerId = (s.owner_id || "").trim();
      out.push({
        msg_id: msgKey || `srv-link-${s.ts}-${out.length}`,
        cli_msg_id: s.client_msg_id || null,
        thread_id: threadId ?? "",
        sender_id: ownerId,
        sender_name: ownerId ? drawerSenderNameMap.get(ownerId) || "" : "",
        text: s.src_url,
        msg_type: "chat.link",
        ts: s.ts,
        is_outgoing: Boolean(ownerId && accountId && ownerId === accountId),
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: s.src_url,
        attachment_name: s.title || s.file_name || s.src_url,
        thumb_url: s.thumb_url || null,
      });
    }
    return out;
  }, [
    threadId,
    activeThreadDetails?.link_items,
    activeMediaStoreLinksEntry?.items,
    drawerSenderNameMap,
    accountId,
  ]);

  return { drawerAllMediaItems, drawerAllFileItems, drawerAllLinkItems };
}
