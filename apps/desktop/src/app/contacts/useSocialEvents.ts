import { useEffect } from "react";
import { bridge } from "../../bridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "./usePeople";
import type { MembershipModel } from "../groups/useMembership";
import type { AlertsModel } from "../notifications/useAlerts";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { DirectorySyncModel } from "../presence/useDirectorySync";
import type { GroupExitModel } from "../groups/useGroupExit";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  account: Pick<AccountModel, "authed">;
  inbox: Pick<InboxModel, "selectedIdRef" | "threadsRef">;
  sidebarState: Pick<SidebarStateModel, "setSidebarMutualEpoch" | "sidebarMutualCacheRef">;
  details: Pick<DetailsModel, "setGroupMembersCache" | "setDetailsRefreshTick">;
  people: Pick<PeopleModel, "setOnlineByUid">;
  membership: Pick<MembershipModel, "recentlyLeftGroupIdsRef">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  threadSync: Pick<ThreadSyncModel, "refreshThreadsSilently">;
  directorySync: Pick<DirectorySyncModel, "refreshFriendRequestsCount" | "refreshGroupInvitesCount">;
  groupExit: Pick<GroupExitModel, "removeGroupThreadLocally">;
}

export function useSocialEvents({
  environment: { tRef },
  account: { authed },
  inbox: { selectedIdRef, threadsRef },
  sidebarState: { setSidebarMutualEpoch, sidebarMutualCacheRef },
  details: { setGroupMembersCache, setDetailsRefreshTick },
  people: { setOnlineByUid },
  membership: { recentlyLeftGroupIdsRef },
  alerts: { showSocialNotice },
  threadSync: { refreshThreadsSilently },
  directorySync: { refreshFriendRequestsCount, refreshGroupInvitesCount },
  groupExit: { removeGroupThreadLocally },
}: Inputs) {
  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void bridge
      .onSocialEvent((ev) => {
        if (cancelled) return;
        if (
          (ev.kind === "group_left" ||
            ev.kind === "group_member_removed" ||
            ev.kind === "group_dispersed") &&
          (ev.self_removed || ev.kind === "group_dispersed") &&
          ev.thread_id
        ) {
          const gid = ev.thread_id;
          const groupTitle =
            threadsRef.current.find((item) => item.id === gid)?.title || gid;
          removeGroupThreadLocally(gid);
          if (
            !(
              (ev.kind === "group_left" || ev.kind === "group_dispersed") &&
              recentlyLeftGroupIdsRef.current.has(gid)
            )
          ) {
            if (ev.kind === "group_left") {
              showSocialNotice(
                tRef.current("groupLeftSuccess", { name: groupTitle }),
                "info",
              );
            } else {
              showSocialNotice(
                tRef.current("groupRemovedSelfNotice", { name: groupTitle }),
                "warn",
              );
            }
          }
          return;
        }

        if (
          ev.kind === "group_updated" ||
          ev.kind === "group_member_removed" ||
          ev.kind === "group_member_joined" ||
          ev.kind === "group_admin_changed" ||
          ev.kind === "group_owner_changed" ||
          ev.kind === "group_block_member" ||
          ev.kind === "group_member_blocked" ||
          ev.kind === "group_member_unblocked"
        ) {
          if (ev.thread_id) {
            const gid = ev.thread_id;
            setGroupMembersCache((prev) => {
              if (!(gid in prev)) return prev;
              const next = { ...prev };
              delete next[gid];
              return next;
            });
            if (gid === selectedIdRef.current) {
              setDetailsRefreshTick((n) => n + 1);
            }
            sidebarMutualCacheRef.current.clear();
            setSidebarMutualEpoch((n) => n + 1);
            if (
              ev.kind === "group_updated" ||
              (ev.kind === "group_member_joined" &&
                !threadsRef.current.some((item) => item.id === gid))
            ) {
              void refreshThreadsSilently();
            }
          }
          return;
        }

        if (ev.kind === "group_invite_updated") {
          void refreshGroupInvitesCount();
          return;
        }

        if (ev.kind.startsWith("friend_") || ev.kind.startsWith("user_")) {
          void refreshFriendRequestsCount();
          if (ev.kind === "friend_added") {
            void refreshThreadsSilently();
          }
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [
    authed,
    removeGroupThreadLocally,
    refreshFriendRequestsCount,
    refreshGroupInvitesCount,
    refreshThreadsSilently,
    showSocialNotice,
  ]);

  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void bridge
      .onPresenceUpdated((ev) => {
        if (cancelled || !ev?.uid) return;
        setOnlineByUid((prev) => ({
          ...prev,
          [ev.uid]: {
            uid: ev.uid,
            is_online: Boolean(ev.is_online),
            last_online_ts: Number(ev.last_online_ts) || prev[ev.uid]?.last_online_ts || 0,
            status: ev.is_online ? "online" : "offline",
          },
        }));
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [authed]);
}
