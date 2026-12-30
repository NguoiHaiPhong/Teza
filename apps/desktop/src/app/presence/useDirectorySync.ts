import { type PresenceEvent } from "../../utils/desktopPresence";
import { useCallback, useRef } from "react";
import { bridge } from "../../bridge";
import { mergeServerOnlineStatuses, recordLivePeerActivity } from "../../utils/contactsHelpers";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { PeopleModel } from "../contacts/usePeople";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";

interface Inputs {
  account: Pick<AccountModel, "authedRef" | "myProfileRef">;
  lockState: Pick<LockStateModel, "effectiveLockedRef">;
  people: Pick<PeopleModel,
    | "setPendingFriendRequestsCount" | "setPendingGroupInvitesCount" | "setOnlineByUid"
    | "desktopPresenceRef" | "nativeWindowFocusedRef" | "lastOnlineStatusesFetchAtRef"
  >;
  threadSync: Pick<ThreadSyncModel, "refreshThreadsSilently">;
}

export function useDirectorySync({
  account: { authedRef, myProfileRef },
  lockState: { effectiveLockedRef },
  people: {
    setPendingFriendRequestsCount, setPendingGroupInvitesCount, setOnlineByUid, desktopPresenceRef,
    nativeWindowFocusedRef, lastOnlineStatusesFetchAtRef,
  },
  threadSync: { refreshThreadsSilently },
}: Inputs) {
  const refreshFriendRequestsCount = useCallback(async () => {
    if (!authedRef.current) return;
    const originUid = myProfileRef.current?.uid ?? null;
    try {
      const res = await bridge.friendListRequests();
      if (!authedRef.current || (myProfileRef.current?.uid ?? null) !== originUid) return;
      setPendingFriendRequestsCount(Array.isArray(res.received) ? res.received.length : 0);
    } catch {
    }
  }, []);

  const refreshGroupInvitesCount = useCallback(async () => {
    if (!authedRef.current) return;
    const originUid = myProfileRef.current?.uid ?? null;
    try {
      const res = await bridge.groupInvitesList(0, null);
      if (!authedRef.current || (myProfileRef.current?.uid ?? null) !== originUid) return;
      const count = Math.max(
        typeof res.total === "number" && Number.isFinite(res.total) ? res.total : 0,
        Array.isArray(res.invitations) ? res.invitations.length : 0,
      );
      setPendingGroupInvitesCount(count);
    } catch {
    }
  }, []);

  const refreshOnlineStatuses = useCallback(async () => {
    if (!authedRef.current) return;
    const originUid = myProfileRef.current?.uid ?? null;
    try {
      const list = await bridge.contactsGetOnlineStatuses();
      if (!authedRef.current || (myProfileRef.current?.uid ?? null) !== originUid) return;
      if (!Array.isArray(list)) return;
      const now = Date.now();
      lastOnlineStatusesFetchAtRef.current = now;
      setOnlineByUid((prev) => mergeServerOnlineStatuses(prev, list, now));
    } catch {
    }
  }, []);

  const touchLivePeerActivity = useCallback((uid: string | null | undefined, tsMs: number) => {
    if (!uid) return;
    setOnlineByUid((prev) => recordLivePeerActivity(prev, uid, tsMs));
  }, []);

  const desktopInForeground = useCallback(() => {
    if (!authedRef.current || effectiveLockedRef.current) return false;
    if (document.visibilityState !== "visible") return false;
    if (nativeWindowFocusedRef.current !== null) {
      return nativeWindowFocusedRef.current;
    }
    return document.hasFocus();
  }, []);

  const canReadHere = useCallback(
    () => !document.querySelector("dialog[data-parallel][open]") && desktopInForeground() && desktopPresenceRef.current?.canRead(Date.now()) === true,
    [desktopInForeground],
  );

  const updateDesktopPresence = useCallback((event: PresenceEvent) => {
    desktopPresenceRef.current?.update(event, desktopInForeground(), Date.now());
  }, [desktopInForeground]);

  const refreshOnlineStatusesRef = useRef(refreshOnlineStatuses);
  refreshOnlineStatusesRef.current = refreshOnlineStatuses;
  const touchLivePeerActivityRef = useRef(touchLivePeerActivity);
  touchLivePeerActivityRef.current = touchLivePeerActivity;

  const handleRelationshipChanged = useCallback(() => {
    void refreshFriendRequestsCount();
    void refreshThreadsSilently();
  }, [refreshFriendRequestsCount, refreshThreadsSilently]);

  return {
    refreshFriendRequestsCount, refreshGroupInvitesCount, refreshOnlineStatuses, canReadHere,
    updateDesktopPresence, refreshOnlineStatusesRef, touchLivePeerActivityRef,
    handleRelationshipChanged,
  };
}

export type DirectorySyncModel = ReturnType<typeof useDirectorySync>;
