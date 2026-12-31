import { useEffect, useMemo } from "react";
import { bridge } from "../../bridge";
import { compareThreads, computeThreadRenderLimitForTarget } from "../../utils/threadState";
import { normalizeSearchEpochMs } from "../../utils/searchNormalize";
import { formatDisplayNameWithOriginal } from "../../utils/contactsHelpers";
import type { ThreadDto } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "./useSidebarState";
import type { ViewportModel } from "../conversation/useViewport";
import type { ThreadFiltersModel } from "./useThreadFilters";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  inbox: Pick<InboxModel, "threads" | "selectedId">;
  sidebarState: Pick<SidebarStateModel,
    | "setSidebarMutualGroupsByUid" | "sidebarMutualGroupsByUid" | "sidebarMutualEpoch"
    | "sidebarListRef" | "pendingSidebarScrollIdRef" | "sidebarMutualCacheRef"
  >;
  viewport: Pick<ViewportModel, "setThreadRenderLimit" | "threadRenderLimit">;
  threadFilters: Pick<ThreadFiltersModel,
    | "isHiddenListVisible" | "visibleThreads" | "sidebarTrimmedQuery"
    | "sidebarMatchedDirectContacts" | "sidebarMatchedDirectUidsKey"
  >;
}

export function useSidebarSearch({
  account: { authed },
  inbox: { threads, selectedId },
  sidebarState: {
    setSidebarMutualGroupsByUid, sidebarMutualGroupsByUid, sidebarMutualEpoch, sidebarListRef,
    pendingSidebarScrollIdRef, sidebarMutualCacheRef,
  },
  viewport: { setThreadRenderLimit, threadRenderLimit },
  threadFilters: {
    isHiddenListVisible, visibleThreads, sidebarTrimmedQuery, sidebarMatchedDirectContacts,
    sidebarMatchedDirectUidsKey,
  },
}: Inputs) {
  useEffect(() => {
    if (!authed || !sidebarTrimmedQuery || isHiddenListVisible || !sidebarMatchedDirectUidsKey) {
      setSidebarMutualGroupsByUid({});
      return;
    }
    const cacheKey = sidebarMatchedDirectUidsKey;
    const cached = sidebarMutualCacheRef.current.get(cacheKey);
    if (cached) {
      setSidebarMutualGroupsByUid(cached);
      return;
    }
    let cancelled = false;
    const uids = sidebarMatchedDirectUidsKey.split(",").filter(Boolean);
    const timer = window.setTimeout(() => {
      void bridge
        .groupsFindByMemberUids(uids)
        .then((res) => {
          if (cancelled) return;
          const safeMap = res && typeof res === "object" ? res : {};
          if (sidebarMutualCacheRef.current.size >= 60) {
            const oldestKey = sidebarMutualCacheRef.current.keys().next().value;
            if (oldestKey !== undefined) sidebarMutualCacheRef.current.delete(oldestKey);
          }
          sidebarMutualCacheRef.current.set(cacheKey, safeMap);
          setSidebarMutualGroupsByUid(safeMap);
        })
        .catch(() => {
          if (!cancelled) setSidebarMutualGroupsByUid({});
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    authed,
    sidebarTrimmedQuery,
    isHiddenListVisible,
    sidebarMatchedDirectUidsKey,
    sidebarMutualEpoch,
  ]);

  const sidebarMutualGroups = useMemo(() => {
    if (!sidebarTrimmedQuery || isHiddenListVisible || sidebarMatchedDirectContacts.length === 0) {
      return [];
    }
    const directMatchedIds = new Set(visibleThreads.map((t) => t.id));
    const groupLookup = new Map<string, ThreadDto>();
    for (const t of threads) {
      if (t.kind !== "group" || t.is_hidden) continue;
      groupLookup.set(t.id, t);
      const stripped = t.id.startsWith("g") ? t.id.slice(1) : t.id;
      if (!groupLookup.has(stripped)) groupLookup.set(stripped, t);
      const prefixed = t.id.startsWith("g") ? t.id : `g${t.id}`;
      if (!groupLookup.has(prefixed)) groupLookup.set(prefixed, t);
    }

    const memberNameByUid = new Map<string, string>();
    for (const contact of sidebarMatchedDirectContacts) {
      const { primary } = formatDisplayNameWithOriginal(
        contact.title,
        contact.alias,
        contact.original_name,
      );
      memberNameByUid.set(contact.id, primary || contact.title || contact.id);
    }

    const byGroupId = new Map<string, { thread: ThreadDto; memberNames: string[] }>();
    for (const [uid, groupIds] of Object.entries(sidebarMutualGroupsByUid)) {
      const memberName = memberNameByUid.get(uid);
      if (!memberName || !Array.isArray(groupIds)) continue;
      for (const rawGid of groupIds) {
        const groupThread = groupLookup.get(rawGid);
        if (!groupThread || groupThread.is_hidden || directMatchedIds.has(groupThread.id)) {
          continue;
        }
        const existing = byGroupId.get(groupThread.id);
        if (existing) {
          if (!existing.memberNames.includes(memberName)) {
            existing.memberNames.push(memberName);
          }
        } else {
          byGroupId.set(groupThread.id, {
            thread: groupThread,
            memberNames: [memberName],
          });
        }
      }
    }

    return Array.from(byGroupId.values())
      .sort(
        (a, b) =>
          normalizeSearchEpochMs(b.thread.last_ts) - normalizeSearchEpochMs(a.thread.last_ts) ||
          b.memberNames.length - a.memberNames.length ||
          compareThreads(a.thread, b.thread),
      )
      .slice(0, 15);
  }, [
    sidebarTrimmedQuery,
    isHiddenListVisible,
    sidebarMatchedDirectContacts,
    visibleThreads,
    threads,
    sidebarMutualGroupsByUid,
  ]);

  useEffect(() => {
    const targetId = pendingSidebarScrollIdRef.current;
    if (!targetId || targetId !== selectedId) return;
    const idx = visibleThreads.findIndex((item) => item.id === targetId);
    if (idx < 0) return;
    if (idx >= threadRenderLimit) {
      setThreadRenderLimit((prev) =>
        computeThreadRenderLimitForTarget(visibleThreads, targetId, prev),
      );
      return;
    }
    const container = sidebarListRef.current;
    if (!container) return;
    const rows = container.querySelectorAll<HTMLElement>("[data-thread-row]");
    for (const row of rows) {
      if (row.dataset.threadRow === targetId) {
        pendingSidebarScrollIdRef.current = null;
        row.scrollIntoView({ block: "nearest" });
        break;
      }
    }
  }, [selectedId, visibleThreads, threadRenderLimit]);

  return {
    sidebarMutualGroups,
  };
}

export type SidebarSearchModel = ReturnType<typeof useSidebarSearch>;
