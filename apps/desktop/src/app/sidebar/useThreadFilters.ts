import { useEffect, useMemo } from "react";
import { bridge } from "../../bridge";
import { compareThreads, filterThreadsByFolder, isValidHiddenPin } from "../../utils/threadState";
import {
  compareThreadSearchRank, createThreadTitleScorer, matchesContiguousSearchPhrase,
} from "../../utils/searchNormalize";
import { buildThreadSearchHaystack } from "../../utils/contactsHelpers";
import {
  applyFolderUnreadFilter, countUnreadThreadsInFolder, supportsFolderKeyUnreadFilter,
} from "../../utils/folderUnreadFilter";
import type { ChatFolderDto, ThreadDto } from "../../types";
import { computeUpcomingBirthdays } from "../../utils/birthdays";
import type { AccountModel } from "../session/useAccount";
import type { FoldersStateModel } from "./useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "./useSidebarState";
import type { PeopleModel } from "../contacts/usePeople";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  foldersState: Pick<FoldersStateModel,
    | "folder" | "folderUnreadOnly" | "unreadFilterPreservedId" | "customFolders"
  >;
  lockState: Pick<LockStateModel, "hiddenPinSearchMatched" | "hiddenListUnlocked">;
  inbox: Pick<InboxModel, "threads">;
  sidebarState: Pick<SidebarStateModel, "filterText" | "muteTickNow" | "visibleThreadsRef">;
  people: Pick<PeopleModel, "birthdayNotes" | "setBirthdayNotes">;
}

export function useThreadFilters({
  account: { authed },
  foldersState: { folder, folderUnreadOnly, unreadFilterPreservedId, customFolders },
  lockState: { hiddenPinSearchMatched, hiddenListUnlocked },
  inbox: { threads },
  sidebarState: { filterText, muteTickNow, visibleThreadsRef },
  people: { birthdayNotes, setBirthdayNotes },
}: Inputs) {
  const hiddenThreads = useMemo(
    () => threads.filter((t) => Boolean(t.is_hidden)).sort(compareThreads),
    [threads],
  );

  const nonHiddenThreads = useMemo(
    () => threads.filter((t) => !t.is_hidden),
    [threads],
  );

  const canFilterCurrentFolderUnread = useMemo(
    () => supportsFolderKeyUnreadFilter(folder),
    [folder],
  );

  const folderBaseThreads = useMemo(
    () => filterThreadsByFolder(nonHiddenThreads, folder, customFolders, muteTickNow),
    [nonHiddenThreads, folder, customFolders, muteTickNow],
  );

  const birthdaySummary = useMemo(
    () => computeUpcomingBirthdays(nonHiddenThreads, birthdayNotes),
    [nonHiddenThreads, birthdayNotes],
  );

  useEffect(() => {
    if (!authed) {
      setBirthdayNotes([]);
      return;
    }
    const loadBirthdays = () => {
      void bridge
        .birthdayListNotes()
        .then((rows) => setBirthdayNotes(rows))
        .catch(() => {});
    };
    loadBirthdays();
    window.addEventListener("teza:birthdays-changed", loadBirthdays);
    return () => window.removeEventListener("teza:birthdays-changed", loadBirthdays);
  }, [authed]);

  const activeFolderUnreadCount = useMemo(
    () => countUnreadThreadsInFolder(folderBaseThreads),
    [folderBaseThreads],
  );

  const labelsByThreadId = useMemo(() => {
    const map = new Map<string, ChatFolderDto[]>();
    for (const cf of customFolders) {
      if (!cf.remote_label_id) continue;
      for (const rawTid of cf.thread_ids) {
        const keys = rawTid.startsWith("g")
          ? [rawTid, rawTid.slice(1)]
          : [rawTid, `g${rawTid}`];
        for (const k of keys) {
          const arr = map.get(k);
          if (arr) {
            if (!arr.some((x) => x.id === cf.id)) arr.push(cf);
          } else {
            map.set(k, [cf]);
          }
        }
      }
    }
    return map;
  }, [customFolders]);

  const isHiddenListVisible =
    hiddenListUnlocked || (hiddenPinSearchMatched && isValidHiddenPin(filterText.trim()));

  const visibleThreads = useMemo(() => {
    const q = filterText.trim();
    const scoreTitle = createThreadTitleScorer<ThreadDto>(q, buildThreadSearchHaystack);
    if (hiddenPinSearchMatched && isValidHiddenPin(q)) {
      return hiddenThreads;
    }
    if (hiddenListUnlocked) {
      if (!q) return hiddenThreads;
      const scoredHidden: Array<{ t: ThreadDto; score: number; titleMatched: boolean }> = [];
      for (const t of hiddenThreads) {
        const titleScore = scoreTitle(t);
        const previewScore =
          titleScore === 0 && matchesContiguousSearchPhrase(t.last_preview || "", q) ? 25 : 0;
        const sc = Math.max(titleScore, previewScore);
        if (sc > 0) scoredHidden.push({ t, score: sc, titleMatched: titleScore > 0 });
      }
      scoredHidden.sort((a, b) =>
        compareThreadSearchRank(
          {
            id: a.t.id,
            score: a.score,
            titleMatched: a.titleMatched,
            lastTs: a.t.last_ts,
            isHidden: false,
            isPinned: a.t.is_pinned,
          },
          {
            id: b.t.id,
            score: b.score,
            titleMatched: b.titleMatched,
            lastTs: b.t.last_ts,
            isHidden: false,
            isPinned: b.t.is_pinned,
          },
        ),
      );
      return scoredHidden.map((item) => item.t);
    }
    if (q) {
      const scored: Array<{ t: ThreadDto; score: number; titleMatched: boolean }> = [];
      for (const t of threads) {
        const titleScore = scoreTitle(t);
        if (titleScore > 0) {
          scored.push({ t, score: titleScore, titleMatched: true });
        }
      }
      scored.sort((a, b) =>
        compareThreadSearchRank(
          {
            id: a.t.id,
            score: a.score,
            titleMatched: a.titleMatched,
            lastTs: a.t.last_ts,
            isHidden: a.t.is_hidden,
            isPinned: a.t.is_pinned,
          },
          {
            id: b.t.id,
            score: b.score,
            titleMatched: b.titleMatched,
            lastTs: b.t.last_ts,
            isHidden: b.t.is_hidden,
            isPinned: b.t.is_pinned,
          },
        ),
      );
      return scored.map((item) => item.t);
    }
    const sorted = [...folderBaseThreads].sort(compareThreads);
    if (folderUnreadOnly && canFilterCurrentFolderUnread) {
      return applyFolderUnreadFilter(sorted, true, unreadFilterPreservedId);
    }
    return sorted;
  }, [
    threads,
    folderBaseThreads,
    hiddenThreads,
    hiddenPinSearchMatched,
    hiddenListUnlocked,
    filterText,
    folderUnreadOnly,
    canFilterCurrentFolderUnread,
    unreadFilterPreservedId,
  ]);
  visibleThreadsRef.current = visibleThreads;

  const sidebarTrimmedQuery = filterText.trim();
  const sidebarMatchedDirectContacts = useMemo(() => {
    if (!sidebarTrimmedQuery || isHiddenListVisible) return [];
    return visibleThreads
      .filter((t) => t.kind === "direct" && !t.is_hidden)
      .slice(0, 10);
  }, [sidebarTrimmedQuery, isHiddenListVisible, visibleThreads]);

  const sidebarMatchedDirectUidsKey = useMemo(
    () => sidebarMatchedDirectContacts.map((t) => t.id).join(","),
    [sidebarMatchedDirectContacts],
  );

  return {
    hiddenThreads, nonHiddenThreads, canFilterCurrentFolderUnread, birthdaySummary,
    activeFolderUnreadCount, labelsByThreadId, isHiddenListVisible, visibleThreads,
    sidebarTrimmedQuery, sidebarMatchedDirectContacts, sidebarMatchedDirectUidsKey,
  };
}

export type ThreadFiltersModel = ReturnType<typeof useThreadFilters>;
