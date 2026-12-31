import { useMemo, useSyncExternalStore } from "react";
import type { AccountProfile, ThreadDetailsDto, ThreadDto, ThreadMemberDto } from "../../types";
import type { ContactCardCandidate } from "../../components/SendContactCardModal";
import { chatStore } from "../../stores/chatStore";
import { createDirectorySnapshot } from "./domain/directory";

const readDirectory = createDirectorySnapshot(chatStore.getThreads);

function collectContacts(
  threads: ReadonlyArray<Pick<ThreadDto, "id" | "kind" | "title" | "avatar">>,
  myProfile: AccountProfile | null,
  groupMembersCache: Record<string, ThreadMemberDto[]>,
) {
  const out: ContactCardCandidate[] = [];
  const seen = new Set<string>();
  if (myProfile?.uid) {
    const myUid = myProfile.uid.trim();
    if (myUid && myUid !== "cloud-me") {
      seen.add(myUid);
      out.push({
        userId: myUid,
        displayName: myProfile.display_name || myUid,
        avatar: myProfile.avatar || "",
        isSelf: true,
      });
    }
  }
  for (const th of threads) {
    if (th.kind !== "direct") continue;
    const uid = th.id.trim();
    if (!uid || seen.has(uid)) continue;
    seen.add(uid);
    out.push({
      userId: uid,
      displayName: th.title || uid,
      avatar: th.avatar || "",
    });
  }
  for (const members of Object.values(groupMembersCache)) {
    for (const mem of members) {
      const uid = mem.id.trim();
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      out.push({
        userId: uid,
        displayName: mem.name || uid,
        avatar: mem.avatar || "",
      });
    }
  }
  return out;
}

interface Options {
  selectedId: string | null;
  myProfile: AccountProfile | null;
  groupMembersCache: Record<string, ThreadMemberDto[]>;
  threadDetails: ThreadDetailsDto | null;
}

export function useSenderDirectory({ selectedId, myProfile, groupMembersCache, threadDetails }: Options) {
  const threads = useSyncExternalStore(chatStore.subscribeThreads, readDirectory, readDirectory);
  const contactCardCandidates = useMemo(
    () => collectContacts(threads, myProfile, groupMembersCache),
    [threads, myProfile, groupMembersCache],
  );
  const avatarByUserId = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of threads) {
      if (t.kind === "direct" && t.avatar) {
        map.set(t.id, t.avatar);
      }
    }
    const cachedMembers = selectedId ? groupMembersCache[selectedId] : undefined;
    if (cachedMembers) {
      for (const mem of cachedMembers) {
        if (mem.id && mem.avatar) {
          map.set(mem.id, mem.avatar);
        }
      }
    }
    if (selectedId && threadDetails?.thread_id === selectedId && threadDetails.members) {
      for (const mem of threadDetails.members) {
        if (mem.id && mem.avatar) {
          map.set(mem.id, mem.avatar);
        }
      }
    }
    return map;
  }, [threads, selectedId, groupMembersCache, threadDetails]);

  const directDirectory = useMemo(() => {
    const map = new Map<string, { name: string; avatar: string }>();
    for (const th of threads) {
      if (th.kind === "direct" && th.id) {
        map.set(th.id, { name: th.title, avatar: th.avatar });
      }
    }
    return map;
  }, [threads]);

  const aliasByUid = useMemo(() => {
    const map = new Map<string, string>();
    for (const th of threads) {
      if (th.kind === "direct") {
        const alias = (th.alias || "").trim();
        if (alias) {
          map.set(th.id, alias);
          const bare = th.id.split("_")[0];
          if (bare && bare !== th.id && !map.has(bare)) {
            map.set(bare, alias);
          }
        }
      }
    }
    return map;
  }, [threads]);

  return { avatarByUserId, aliasByUid, directDirectory, contactCardCandidates };
}

// The contact picker, unlike message rows, should reflect current inbox order.
export function useOrderedContacts(
  open: boolean, threads: ThreadDto[], myProfile: AccountProfile | null,
  groupMembersCache: Record<string, ThreadMemberDto[]>,
) {
  return useMemo(
    () => open ? collectContacts(threads, myProfile, groupMembersCache) : [],
    [open, threads, myProfile, groupMembersCache],
  );
}
