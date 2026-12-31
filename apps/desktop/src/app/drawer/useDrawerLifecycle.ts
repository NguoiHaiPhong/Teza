import { useEffect, useMemo } from "react";
import { bridge } from "../../bridge";
import { MAX_GROUP_MEMBERS_CACHE_THREADS, setBoundedRecordEntry } from "../../utils/memoryCaps";
import { isImeComposingEvent } from "../../utils/searchNormalize";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { DetailsModel } from "./useDetails";
import type { PinsModel } from "../conversation/usePins";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "threads" | "selectedId">;
  sidebarState: Pick<SidebarStateModel,
    | "setThreadMenu" | "threadMenu" | "setThreadMenuFoldersExpanded"
    | "setThreadMenuTtlExpanded" | "threadMenuRef"
  >;
  details: Pick<DetailsModel,
    | "drawerOpen" | "setThreadDetails" | "setGroupMembersCache" | "detailsFetchKeyRef"
    | "detailsInFlightRef" | "setDetailsLoading" | "detailsRefreshTick"
  >;
  pins: Pick<PinsModel,
    | "pinnedListOpen" | "setPinnedListOpen" | "setConfirmUnpinId" | "setPinnedFilterQuery"
    | "pinnedBarRef"
  >;
}

export function useDrawerLifecycle({
  account: { authed },
  lockState: { effectiveLocked },
  inbox: { threads, selectedId },
  sidebarState: {
    setThreadMenu, threadMenu, setThreadMenuFoldersExpanded, setThreadMenuTtlExpanded, threadMenuRef,
  },
  details: {
    drawerOpen, setThreadDetails, setGroupMembersCache, detailsFetchKeyRef, detailsInFlightRef,
    setDetailsLoading, detailsRefreshTick,
  },
  pins: {
    pinnedListOpen, setPinnedListOpen, setConfirmUnpinId, setPinnedFilterQuery, pinnedBarRef,
  },
}: Inputs) {
  const activeThreadKind = useMemo(
    () => threads.find((t) => t.id === selectedId)?.kind ?? null,
    [threads, selectedId],
  );

  useEffect(() => {
    if (
      !authed ||
      !selectedId ||
      activeThreadKind === null ||
      (!drawerOpen && activeThreadKind !== "group")
    ) {
      return;
    }
    const fetchKey = `${selectedId}:${detailsRefreshTick}`;
    if (detailsFetchKeyRef.current === fetchKey || detailsInFlightRef.current === fetchKey) {
      return;
    }
    let cancelled = false;
    detailsInFlightRef.current = fetchKey;
    setDetailsLoading(true);
    void bridge
      .getThreadDetails(selectedId)
      .then((res) => {
        if (detailsInFlightRef.current === fetchKey) {
          detailsInFlightRef.current = null;
        }
        if (cancelled) return;
        if (res.members.length > 0) {
          setGroupMembersCache((prev) =>
            setBoundedRecordEntry(
              prev,
              res.thread_id,
              res.members,
              MAX_GROUP_MEMBERS_CACHE_THREADS,
            ),
          );
        }
        if (activeThreadKind !== null && (activeThreadKind !== "group" || res.members.length > 0)) {
          detailsFetchKeyRef.current = fetchKey;
        }
        setThreadDetails((prev) => {
          if (
            res.members.length === 0 &&
            prev?.thread_id === res.thread_id &&
            prev.members.length > 0
          ) {
            return {
              ...res,
              members: prev.members,
              settings: res.settings ?? prev.settings ?? null,
            };
          }
          return res;
        });
      })
      .catch(() => {
        if (detailsInFlightRef.current === fetchKey) {
          detailsInFlightRef.current = null;
        }
        if (!cancelled) {
          setThreadDetails((prev) => (prev?.thread_id === selectedId ? prev : null));
        }
      })
      .finally(() => {
        if (!cancelled) setDetailsLoading(false);
      });
    return () => {
      cancelled = true;
      if (detailsInFlightRef.current === fetchKey) {
        detailsInFlightRef.current = null;
      }
    };
  }, [authed, drawerOpen, selectedId, activeThreadKind, detailsRefreshTick]);

  useEffect(() => {
    setThreadMenuFoldersExpanded(false);
    setThreadMenuTtlExpanded(false);
    if (!threadMenu) return;
    const close = () => setThreadMenu(null);
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && threadMenuRef.current?.contains(target)) return;
      setThreadMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [threadMenu]);

  useEffect(() => {
    if (!pinnedListOpen) {
      setConfirmUnpinId(null);
      setPinnedFilterQuery("");
      return;
    }
    if (effectiveLocked) return;
    const onPointerDown = (e: Event) => {
      const target = e.target as Node | null;
      if (target && pinnedBarRef.current?.contains(target)) return;
      setPinnedListOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e) || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPinnedListOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [pinnedListOpen, effectiveLocked]);
}
