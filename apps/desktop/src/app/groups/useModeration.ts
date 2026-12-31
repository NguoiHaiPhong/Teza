import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { DetailsModel } from "../drawer/useDetails";
import type { MembershipModel } from "./useMembership";
import type { AlertsModel } from "../notifications/useAlerts";
import type { GroupExitModel } from "./useGroupExit";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  details: Pick<DetailsModel, "setThreadDetails" | "setGroupMembersCache" | "setDetailsRefreshTick">;
  membership: Pick<MembershipModel,
    | "leaveGroupTarget" | "setLeaveGroupTarget" | "leaveGroupSilent" | "setLeaveGroupSilent"
    | "leaveGroupBusy" | "setLeaveGroupBusy" | "setLeaveGroupError" | "deleteThreadTarget"
    | "setDeleteThreadTarget" | "deleteThreadBusy" | "setDeleteThreadBusy"
    | "setDeleteThreadError" | "kickTarget" | "setKickTarget" | "kickBusy" | "setKickBusy"
    | "setKickError" | "kickBlockRejoin" | "setKickBlockRejoin"
  >;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  groupExit: Pick<GroupExitModel,
    | "removeGroupThreadLocally" | "markRecentlyLeftGroup" | "unmarkRecentlyLeftGroup"
  >;
}

export function useModeration({
  environment: { tRef },
  details: { setThreadDetails, setGroupMembersCache, setDetailsRefreshTick },
  membership: {
    leaveGroupTarget, setLeaveGroupTarget, leaveGroupSilent, setLeaveGroupSilent, leaveGroupBusy,
    setLeaveGroupBusy, setLeaveGroupError, deleteThreadTarget, setDeleteThreadTarget,
    deleteThreadBusy, setDeleteThreadBusy, setDeleteThreadError, kickTarget, setKickTarget, kickBusy,
    setKickBusy, setKickError, kickBlockRejoin, setKickBlockRejoin,
  },
  alerts: { showSocialNotice },
  groupExit: { removeGroupThreadLocally, markRecentlyLeftGroup, unmarkRecentlyLeftGroup },
}: Inputs) {
  const handleConfirmLeaveGroup = useCallback(async () => {
    if (!leaveGroupTarget || leaveGroupBusy) return;
    const target = leaveGroupTarget;
    const silent = leaveGroupSilent;
    setLeaveGroupBusy(true);
    setLeaveGroupError(null);
    markRecentlyLeftGroup(target.id);
    try {
      const res = await bridge.groupLeave(target.id, silent);
      if (res.left) {
        removeGroupThreadLocally(target.id);
        setLeaveGroupTarget(null);
        setLeaveGroupSilent(false);
        setLeaveGroupError(null);
        showSocialNotice(tRef.current("groupLeftSuccess", { name: target.title }), "success");
      } else {
        unmarkRecentlyLeftGroup(target.id);
        setLeaveGroupError(res.message?.trim() || tRef.current("groupLeaveBtn"));
      }
    } catch (err) {
      unmarkRecentlyLeftGroup(target.id);
      const clean = String(err).replace(/^Error:\s*/i, "").trim();
      setLeaveGroupError(clean || String(err));
    } finally {
      setLeaveGroupBusy(false);
    }
  }, [
    leaveGroupTarget,
    leaveGroupSilent,
    leaveGroupBusy,
    markRecentlyLeftGroup,
    unmarkRecentlyLeftGroup,
    removeGroupThreadLocally,
    showSocialNotice,
  ]);

  const handleOpenDeleteThreadDialog = useCallback((target: ThreadDto) => {
    setDeleteThreadError(null);
    setDeleteThreadBusy(false);
    setDeleteThreadTarget(target);
  }, []);

  const handleConfirmDeleteThreadHistory = useCallback(async () => {
    if (!deleteThreadTarget || deleteThreadBusy) return;
    const target = deleteThreadTarget;
    setDeleteThreadBusy(true);
    setDeleteThreadError(null);
    try {
      await bridge.deleteThreadHistory(target.id);
      removeGroupThreadLocally(target.id);
      setDeleteThreadTarget(null);
      setDeleteThreadError(null);
      showSocialNotice(tRef.current("deleteThreadSuccessToast", { name: target.title }), "success");
    } catch (err) {
      const clean = String(err).replace(/^Error:\s*/i, "").trim();
      setDeleteThreadError(clean || String(err));
    } finally {
      setDeleteThreadBusy(false);
    }
  }, [deleteThreadTarget, deleteThreadBusy, removeGroupThreadLocally, showSocialNotice]);

  const handleConfirmKickMember = useCallback(async () => {
    if (!kickTarget || kickBusy) return;
    const { groupId, member } = kickTarget;
    const shouldBlockRejoin = kickBlockRejoin;
    setKickBusy(true);
    setKickError(null);
    try {
      const res = await bridge.groupKickMembers(groupId, [member.id]);
      const removedOk =
        res.removed.includes(member.id) ||
        (res.removed.length > 0 && !res.failed.includes(member.id));
      if (removedOk) {
        let blockWarn: string | null = null;
        if (shouldBlockRejoin) {
          try {
            const blockRes = await bridge.groupBlockedMembersAdd(groupId, [member.id]);
            if (blockRes && blockRes.ok === false) {
              blockWarn = blockRes.message?.trim() || "Không thể chặn tham gia lại";
            }
          } catch (blockErr) {
            blockWarn = String(blockErr).replace(/^Error:\s*/i, "").trim() || "Không thể chặn tham gia lại";
          }
        }
        setGroupMembersCache((prev) => {
          if (!(groupId in prev)) return prev;
          const next = { ...prev };
          delete next[groupId];
          return next;
        });
        setThreadDetails((prev) => {
          if (!prev || prev.thread_id !== groupId) return prev;
          const nextMembers = prev.members.filter((m) => m.id !== member.id);
          return {
            ...prev,
            members: nextMembers,
            total_members:
              typeof prev.total_members === "number"
                ? Math.max(nextMembers.length, prev.total_members - 1)
                : prev.total_members,
            admin_ids: (prev.admin_ids ?? []).filter((id) => id !== member.id),
          };
        });
        setDetailsRefreshTick((n) => n + 1);
        setKickTarget(null);
        setKickBlockRejoin(false);
        setKickError(null);
        if (blockWarn) {
          showSocialNotice(
            `${tRef.current("groupKickSuccess", { name: member.name })} (${blockWarn})`,
            "warn",
          );
        } else {
          showSocialNotice(tRef.current("groupKickSuccess", { name: member.name }), "success");
        }
      } else {
        const msg = res.message?.trim() || tRef.current("groupKickFailed");
        setKickError(msg);
        showSocialNotice(msg, "error");
      }
    } catch (err) {
      const clean = String(err).replace(/^Error:\s*/i, "").trim() || tRef.current("groupKickFailed");
      setKickError(clean);
      showSocialNotice(clean, "error");
    } finally {
      setKickBusy(false);
    }
  }, [kickTarget, kickBusy, kickBlockRejoin, showSocialNotice]);

  return {
    handleConfirmLeaveGroup, handleOpenDeleteThreadDialog, handleConfirmDeleteThreadHistory,
    handleConfirmKickMember,
  };
}

export type ModerationModel = ReturnType<typeof useModeration>;
