import { useMemo } from "react";
import { buildEffectiveOnlineByUid } from "../../utils/contactsHelpers";
import { computeGroupPermissions } from "../../utils/groupAdmin";
import type { ThreadMemberDto } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { MembershipModel } from "./useMembership";
import type { PeerStateModel } from "../presence/usePeerState";
import type { TezaPeersModel } from "../presence/useTezaPeers";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { StorageCleanupModel } from "../drawer/useStorageCleanup";
import type { ContactAliasesModel } from "../contacts/useContactAliases";

interface Inputs {
  account: Pick<AccountModel, "myProfile">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "messages" | "activeThread">;
  details: Pick<DetailsModel, "groupMembersCache">;
  people: Pick<PeopleModel, "onlineByUid" | "presenceTickNow">;
  membership: Pick<MembershipModel, "groupSendLockedRef">;
  peerState: Pick<PeerStateModel, "lanTezaPeersByUid">;
  tezaPeers: Pick<TezaPeersModel, "getTezaPeerStatus">;
  contactActions: Pick<ContactActionsModel, "aliasByUid">;
  storageCleanup: Pick<StorageCleanupModel, "activeThreadDetails">;
  contactAliases: Pick<ContactAliasesModel, "displayActiveThreadDetails">;
}

export function usePermissions({
  account: { myProfile },
  lockState: { effectiveLocked },
  inbox: { messages, activeThread },
  details: { groupMembersCache },
  people: { onlineByUid, presenceTickNow },
  membership: { groupSendLockedRef },
  peerState: { lanTezaPeersByUid },
  tezaPeers: { getTezaPeerStatus },
  contactActions: { aliasByUid },
  storageCleanup: { activeThreadDetails },
  contactAliases: { displayActiveThreadDetails },
}: Inputs) {
  const inChatSenderOptions = useMemo(() => {
    if (!activeThread) return [];
    const map = new Map<string, string>();
    if (myProfile?.uid) {
      map.set(myProfile.uid, myProfile.display_name || "Bạn");
    }
    if (activeThread.kind === "direct") {
      map.set(activeThread.id, activeThread.title);
    } else if (activeThread.kind === "group") {
      const members =
        displayActiveThreadDetails?.members ?? groupMembersCache[activeThread.id] ?? [];
      for (const m of members) {
        if (m.id) map.set(m.id, aliasByUid.get(m.id) || m.name || m.id);
      }
    }
    for (const m of messages) {
      if (m.sender_id && !map.has(m.sender_id)) {
        map.set(m.sender_id, aliasByUid.get(m.sender_id) || m.sender_name || m.sender_id);
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [activeThread, myProfile, displayActiveThreadDetails?.members, groupMembersCache, messages, aliasByUid]);

  const activeMentionMembers = useMemo<ThreadMemberDto[]>(() => {
    if (!activeThread || activeThread.kind !== "group") return [];
    const rawMembers =
      displayActiveThreadDetails && displayActiveThreadDetails.members.length > 0
        ? displayActiveThreadDetails.members
        : groupMembersCache[activeThread.id] ?? [];
    if (aliasByUid.size === 0) return rawMembers;
    return rawMembers.map((m) => {
      const aliased = aliasByUid.get(m.id);
      return aliased && aliased !== m.name ? { ...m, name: aliased } : m;
    });
  }, [activeThread, displayActiveThreadDetails, groupMembersCache, aliasByUid]);

  const effectiveOnlineByUid = useMemo(
    () => buildEffectiveOnlineByUid(onlineByUid, lanTezaPeersByUid, presenceTickNow),
    [onlineByUid, lanTezaPeersByUid, presenceTickNow],
  );

  const canManageActivePolls = useMemo(() => {
    if (!activeThread || activeThread.kind !== "group" || !myProfile?.uid) return false;
    const uid = myProfile.uid;
    if (activeThreadDetails?.creator_id && activeThreadDetails.creator_id === uid) return true;
    if (activeThreadDetails?.admin_ids?.includes(uid)) return true;
    const meMember = activeMentionMembers.find((m) => m.id === uid);
    const role = (meMember?.role || "").toLowerCase();
    return role === "creator" || role === "owner" || role === "admin" || role === "deputy";
  }, [activeThread, activeThreadDetails, activeMentionMembers, myProfile?.uid]);

  const isGroupSendLocked = useMemo(() => {
    if (!activeThread || activeThread.kind !== "group") return false;
    return Boolean(activeThreadDetails?.settings?.lock_send_msg) && !canManageActivePolls;
  }, [activeThread, activeThreadDetails?.settings?.lock_send_msg, canManageActivePolls]);

  groupSendLockedRef.current = isGroupSendLocked;

  const canCreateGroupPoll = useMemo(() => {
    if (!activeThread) return false;
    if (activeThread.kind !== "group" && !/^g\d+/i.test(activeThread.id)) return false;
    return !activeThreadDetails?.settings?.lock_create_poll || canManageActivePolls;
  }, [activeThread, activeThreadDetails?.settings?.lock_create_poll, canManageActivePolls]);

  const canPinInActiveThread = useMemo(() => {
    if (!activeThread || activeThread.kind !== "group") return true;
    return !activeThreadDetails?.settings?.lock_create_post || canManageActivePolls;
  }, [activeThread, activeThreadDetails?.settings?.lock_create_post, canManageActivePolls]);

  const activeThreadHasLanPeer = useMemo(() => {
    if (!activeThread) return false;
    if (activeThread.kind === "direct") {
      return getTezaPeerStatus(activeThread.id)?.mode === "lan_online";
    }
    if (activeThread.kind === "group") {
      const members = activeThreadDetails?.members ?? groupMembersCache[activeThread.id] ?? [];
      for (const m of members) {
        if (getTezaPeerStatus(m.id)?.mode === "lan_online") return true;
      }
    }
    return false;
  }, [activeThread, activeThreadDetails?.members, groupMembersCache, getTezaPeerStatus]);

  const canQuickEditActiveGroupInfo = useMemo(() => {
    if (!activeThread || activeThread.kind !== "group" || !activeThreadDetails || effectiveLocked) {
      return false;
    }
    return computeGroupPermissions(
      myProfile?.uid?.trim() || "",
      activeThreadDetails.creator_id?.trim() || "",
      activeThreadDetails.admin_ids ?? [],
      activeThreadDetails.settings ?? null,
    ).canEditInfo;
  }, [activeThread, activeThreadDetails, effectiveLocked, myProfile?.uid]);

  return {
    inChatSenderOptions, activeMentionMembers, effectiveOnlineByUid, canManageActivePolls,
    isGroupSendLocked, canCreateGroupPoll, canPinInActiveThread, activeThreadHasLanPeer,
    canQuickEditActiveGroupInfo,
  };
}

export type PermissionsModel = ReturnType<typeof usePermissions>;
