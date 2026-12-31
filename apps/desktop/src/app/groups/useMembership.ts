import { useRef, useState } from "react";
import type { ThreadDto, ThreadMemberDto } from "../../types";

export function useMembership() {
  const [leaveGroupTarget, setLeaveGroupTarget] = useState<ThreadDto | null>(null);
  const [leaveGroupSilent, setLeaveGroupSilent] = useState(false);
  const [leaveGroupBusy, setLeaveGroupBusy] = useState(false);
  const [leaveGroupError, setLeaveGroupError] = useState<string | null>(null);
  const [deleteThreadTarget, setDeleteThreadTarget] = useState<ThreadDto | null>(null);
  const [deleteThreadBusy, setDeleteThreadBusy] = useState(false);
  const [deleteThreadError, setDeleteThreadError] = useState<string | null>(null);
  const [kickTarget, setKickTarget] = useState<{
    groupId: string;
    member: ThreadMemberDto;
  } | null>(null);
  const [kickBusy, setKickBusy] = useState(false);
  const [kickError, setKickError] = useState<string | null>(null);
  const [kickBlockRejoin, setKickBlockRejoin] = useState(false);
  const [deputyBusyUid, setDeputyBusyUid] = useState<string | null>(null);
  const deputyBusyRef = useRef<string | null>(null);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [joinGroupLinkOpen, setJoinGroupLinkOpen] = useState(false);
  const [joinGroupInitialLink, setJoinGroupInitialLink] = useState("");
  const [boardRefreshTick, setBoardRefreshTick] = useState(0);
  const [addMembersOpen, setAddMembersOpen] = useState(false);

  const recentlyLeftGroupIdsRef = useRef<Set<string>>(new Set());
  const recentlyLeftTimersRef = useRef<Map<string, number>>(new Map());

  const groupSendLockedRef = useRef(false);

  return {
    leaveGroupTarget, setLeaveGroupTarget, leaveGroupSilent, setLeaveGroupSilent, leaveGroupBusy,
    setLeaveGroupBusy, leaveGroupError, setLeaveGroupError, deleteThreadTarget,
    setDeleteThreadTarget, deleteThreadBusy, setDeleteThreadBusy, deleteThreadError,
    setDeleteThreadError, kickTarget, setKickTarget, kickBusy, setKickBusy, kickError, setKickError,
    kickBlockRejoin, setKickBlockRejoin, deputyBusyUid, setDeputyBusyUid, deputyBusyRef,
    createGroupOpen, setCreateGroupOpen, joinGroupLinkOpen, setJoinGroupLinkOpen,
    joinGroupInitialLink, setJoinGroupInitialLink, boardRefreshTick, setBoardRefreshTick,
    addMembersOpen, setAddMembersOpen, recentlyLeftGroupIdsRef, recentlyLeftTimersRef,
    groupSendLockedRef,
  };
}

export type MembershipModel = ReturnType<typeof useMembership>;
