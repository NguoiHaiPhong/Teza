import { useState, useRef, useEffect, useCallback, useLayoutEffect } from "react";
import { bridge } from "../../bridge";
import type { ThreadDto } from "../../types";
import { enforceRecordCap, MAX_SERVER_MEDIA_STORE_THREADS, setBoundedRecordEntry } from "../../utils/memoryCaps";
import {
  canFetchDrawerPage, requestDrawerPage, receiveDrawerPage, ownsDrawerRequest,
  type DrawerMediaStoreTabEntry,
} from "../../utils/drawerMedia";

type Tab = "media" | "files" | "links";
type Cache = Record<string, Partial<Record<Tab, DrawerMediaStoreTabEntry>>>;

interface Options {
  activeThread: ThreadDto | null;
  drawerOpen: boolean;
  detailsTab: Tab;
  authed: boolean;
  accountId?: string;
}

export function useDrawerMedia({ activeThread, drawerOpen, detailsTab, authed, accountId }: Options) {
  const [cache, setCache] = useState<Cache>({});
  const cacheRef = useRef(cache);
  const owner = useRef(accountId);
  const nextRequest = useRef(0);
  const [revision, refresh] = useState(0);
  const resetDrawerCache = useCallback(() => {
    cacheRef.current = {};
    setCache({});
  }, []);
  useLayoutEffect(() => {
    if (owner.current !== accountId) {
      owner.current = accountId;
      resetDrawerCache();
    } else {
      cacheRef.current = cache;
    }
  }, [accountId, cache, resetDrawerCache]);

  const trimDrawerCache = useCallback((threadId: string | null) => {
    setCache((prev) => enforceRecordCap(prev, 1, threadId));
  }, []);

  const invalidateDrawerThread = useCallback((tid: string) => {
    setCache((prev) => {
      if (!prev[tid]) return prev;
      const next = { ...prev };
      delete next[tid];
      return next;
    });
    refresh((n) => n + 1);
  }, []);

  const visitDrawerUrls = useCallback((visit: (url: string | null | undefined) => void, tid?: string) => {
    const current = cacheRef.current;
    for (const tabs of tid ? [current[tid]] : Object.values(current)) {
      for (const page of Object.values(tabs ?? {})) {
        for (const item of page.items) {
          visit(item.src_url);
          visit(item.thumb_url);
        }
      }
    }
  }, []);

  useEffect(() => {
    const supportsServerMediaStore =
      activeThread && (activeThread.kind === "group" || activeThread.kind === "cloud");
    if (!drawerOpen || !authed || !supportsServerMediaStore) {
      return;
    }
    const tid = activeThread.id;
    const tab = detailsTab;
    const existing = cacheRef.current[tid]?.[tab];
    if (!canFetchDrawerPage(existing)) {
      return;
    }
    const apiType = tab === "files" ? "file" : tab === "links" ? "link" : "media";
    const cursor = existing?.requestCursor ?? null;
    const requestId = ++nextRequest.current;
    let cancelled = false;
    setCache((prev) => {
      const thread = prev[tid] ?? {};
      return setBoundedRecordEntry(
        prev, tid, { ...thread, [tab]: requestDrawerPage(thread[tab], cursor, requestId) },
        MAX_SERVER_MEDIA_STORE_THREADS,
      );
    });
    void bridge
      .fetchMediaStore(tid, apiType, 50, cursor)
      .then((page) => {
        if (cancelled) return;
        setCache((prev) => {
          const thread = prev[tid];
          const pending = thread?.[tab];
          if (!pending || !ownsDrawerRequest(pending, requestId)) return prev;
          return { ...prev, [tid]: { ...thread, [tab]: receiveDrawerPage(pending, page) } };
        });
      })
      .catch(() => {
        if (!cancelled) {
          setCache((prev) => {
            const prevThread = prev[tid];
            const prevTab = prevThread?.[tab];
            if (!prevTab || !ownsDrawerRequest(prevTab, requestId)) return prev;
            return {
              ...prev,
              [tid]: {
                ...prevThread,
                [tab]: { ...prevTab, loading: false, fetched: false },
              },
            };
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    drawerOpen,
    authed,
    activeThread?.id,
    activeThread?.kind,
    accountId,
    detailsTab,
    revision,
  ]);

  useEffect(() => {
    if (!drawerOpen || !activeThread?.id) return;
    const retry = () => {
      const page = cacheRef.current[activeThread.id]?.[detailsTab];
      if (page && !page.loading && !page.fetched) refresh((n) => n + 1);
    };
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [drawerOpen, activeThread?.id, detailsTab]);

  const handleLoadMoreMediaStore = useCallback(() => {
    if (!activeThread) return;
    const tid = activeThread.id;
    const tab = detailsTab;
    const cur = cacheRef.current[tid]?.[tab];
    if (cur && !cur.loading && !cur.fetched) {
      refresh((tick) => tick + 1);
      return;
    }
    if (!cur || cur.loading || !cur.hasMore || !cur.lastId) {
      return;
    }
    const cursor = cur.lastId;
    setCache((prev) => {
      const thread = prev[tid];
      const entry = thread?.[tab];
      if (!entry || entry.loading || entry.lastId !== cursor) return prev;
      return { ...prev, [tid]: { ...thread, [tab]: requestDrawerPage(entry, cursor) } };
    });
    refresh((tick) => tick + 1);
  }, [activeThread, detailsTab]);

  const activeMediaStoreByTab = owner.current === accountId && activeThread ? cache[activeThread.id] : undefined;
  const activeMediaStoreMediaEntry = activeMediaStoreByTab?.media;
  const activeMediaStoreFilesEntry = activeMediaStoreByTab?.files;
  const activeMediaStoreLinksEntry = activeMediaStoreByTab?.links;
  const currentMediaStoreEntry = activeMediaStoreByTab?.[detailsTab];

  const refreshDrawerMedia = useCallback(() => {
    if (!activeThread || activeThread.kind === "direct" || currentMediaStoreEntry?.loading) return;
    const tid = activeThread.id;
    setCache((prev) => {
      const page = prev[tid]?.media;
      return page
        ? { ...prev, [tid]: { ...prev[tid], media: requestDrawerPage(page, null) } }
        : prev;
    });
    refresh((n) => n + 1);
  }, [activeThread, currentMediaStoreEntry?.loading]);

  return {
    resetDrawerCache, trimDrawerCache, invalidateDrawerThread, visitDrawerUrls,
    activeMediaStoreMediaEntry, activeMediaStoreFilesEntry, activeMediaStoreLinksEntry,
    currentMediaStoreEntry, handleLoadMoreMediaStore, refreshDrawerMedia,
  };
}
