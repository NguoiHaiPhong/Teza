import { useDrawerItems } from "../../features/drawer";
import { useMemo } from "react";
import { matchesSearchQuery } from "../../utils/searchNormalize";
import type { MessageDto } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "./useDetails";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { StorageCleanupModel } from "./useStorageCleanup";

interface Inputs {
  account: Pick<AccountModel, "myProfile">;
  inbox: Pick<InboxModel, "messages" | "activeThread">;
  details: Pick<DetailsModel,
    | "groupMembersCache" | "drawerMediaQuery" | "drawerSenderFilter" | "drawerFileSubFilter"
    | "activeMediaStoreFilesEntry" | "activeMediaStoreLinksEntry"
    | "activeMediaStoreMediaEntry"
  >;
  contactActions: Pick<ContactActionsModel, "aliasByUid" | "directDirectory">;
  storageCleanup: Pick<StorageCleanupModel, "activeThreadDetails">;
}

export function useMediaFilters({
  account: { myProfile },
  inbox: { messages, activeThread },
  details: {
    groupMembersCache, drawerMediaQuery, drawerSenderFilter, drawerFileSubFilter,
    activeMediaStoreFilesEntry, activeMediaStoreLinksEntry, activeMediaStoreMediaEntry,
  },
  contactActions: { aliasByUid, directDirectory },
  storageCleanup: { activeThreadDetails },
}: Inputs) {
  const drawerSenderNameMap = useMemo(() => {
    const map = new Map<string, string>();
    const put = (rawId: string | undefined | null, rawName: string | undefined | null) => {
      const sid = (rawId || "").trim();
      const nm = (rawName || "").trim();
      if (!sid || !nm) return;
      const existing = map.get(sid);
      if (!existing || (existing === sid && nm !== sid)) {
        map.set(sid, nm);
      }
    };
    if (myProfile?.uid) {
      put(myProfile.uid, myProfile.display_name);
    }
    for (const [uid, alias] of aliasByUid.entries()) {
      put(uid, alias);
    }
    if (activeThread && activeThread.kind === "direct") {
      put(activeThread.id, activeThread.title);
    }
    for (const m of activeThreadDetails?.members ?? []) {
      put(m.id, m.name);
    }
    if (activeThread?.kind === "group") {
      for (const m of groupMembersCache[activeThread.id] ?? []) {
        put(m.id, m.name);
      }
    }
    for (const [uid, info] of directDirectory.entries()) {
      put(uid, info.name);
    }
    for (const m of messages) {
      put(m.sender_id, m.sender_name);
    }
    for (const item of activeThreadDetails?.media_items ?? []) {
      put(item.sender_id, item.sender_name);
    }
    for (const item of activeThreadDetails?.file_items ?? []) {
      put(item.sender_id, item.sender_name);
    }
    for (const item of activeThreadDetails?.link_items ?? []) {
      put(item.sender_id, item.sender_name);
    }
    return map;
  }, [
    activeThread,
    activeThreadDetails?.members,
    activeThreadDetails?.media_items,
    activeThreadDetails?.file_items,
    activeThreadDetails?.link_items,
    groupMembersCache,
    directDirectory,
    aliasByUid,
    myProfile,
    messages,
  ]);

  const { drawerAllMediaItems, drawerAllFileItems, drawerAllLinkItems } = useDrawerItems({
    threadId: activeThread?.id, accountId: myProfile?.uid, activeThreadDetails, drawerSenderNameMap,
    activeMediaStoreMediaEntry, activeMediaStoreFilesEntry, activeMediaStoreLinksEntry,
  });

  const drawerSenderOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    const sources: MessageDto[] = [
      ...drawerAllMediaItems,
      ...drawerAllFileItems,
      ...drawerAllLinkItems,
    ];
    for (const item of sources) {
      const sid = (item.sender_id || "").trim();
      if (!sid) continue;
      const resolvedName =
        (item.sender_name || "").trim() || drawerSenderNameMap.get(sid) || sid;
      const prev = map.get(sid);
      if (prev) {
        prev.count += 1;
        if (prev.name === sid && resolvedName !== sid) prev.name = resolvedName;
      } else {
        map.set(sid, { id: sid, name: resolvedName, count: 1 });
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    );
  }, [drawerAllMediaItems, drawerAllFileItems, drawerAllLinkItems, drawerSenderNameMap]);

  const drawerMediaItems = useMemo(() => {
    const q = drawerMediaQuery.trim();
    const sender = drawerSenderFilter.trim();
    return drawerAllMediaItems.filter((item) => {
      if (sender && (item.sender_id || "").trim() !== sender) return false;
      if (q && !matchesSearchQuery(`${item.attachment_name || ""}\n${item.text || ""}`, q)) {
        return false;
      }
      return true;
    });
  }, [drawerAllMediaItems, drawerMediaQuery, drawerSenderFilter]);

  const drawerFileItems = useMemo(() => {
    const q = drawerMediaQuery.trim();
    const sender = drawerSenderFilter.trim();
    return drawerAllFileItems.filter((item) => {
      if (sender && (item.sender_id || "").trim() !== sender) return false;
      if (drawerFileSubFilter !== "all") {
        const ext = (item.attachment_name || item.text || "")
          .trim()
          .split(".")
          .pop()
          ?.toLowerCase() ?? "";
        if (
          drawerFileSubFilter === "doc" &&
          ![
            "pdf",
            "doc",
            "docx",
            "docm",
            "xls",
            "xlsx",
            "xlsm",
            "xlsb",
            "csv",
            "ppt",
            "pptx",
            "txt",
            "rtf",
            "md",
          ].includes(ext)
        ) {
          return false;
        }
        if (
          drawerFileSubFilter === "archive" &&
          !["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "zst"].includes(ext)
        ) {
          return false;
        }
      }
      if (q && !matchesSearchQuery(`${item.attachment_name || ""}\n${item.text || ""}`, q)) {
        return false;
      }
      return true;
    });
  }, [drawerAllFileItems, drawerMediaQuery, drawerSenderFilter, drawerFileSubFilter]);

  const drawerLinkItems = useMemo(() => {
    const q = drawerMediaQuery.trim();
    const sender = drawerSenderFilter.trim();
    return drawerAllLinkItems.filter((item) => {
      if (sender && (item.sender_id || "").trim() !== sender) return false;
      if (
        q &&
        !matchesSearchQuery(
          `${item.attachment_name || ""}\n${item.text || ""}\n${item.attachment_url || ""}`,
          q,
        )
      ) {
        return false;
      }
      return true;
    });
  }, [drawerAllLinkItems, drawerMediaQuery, drawerSenderFilter]);

  return {
    drawerSenderOptions, drawerMediaItems, drawerFileItems, drawerLinkItems,
  };
}

export type MediaFiltersModel = ReturnType<typeof useMediaFilters>;
