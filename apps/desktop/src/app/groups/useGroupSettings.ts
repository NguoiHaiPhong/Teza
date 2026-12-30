import { useCallback } from "react";
import { bridge } from "../../bridge";
import type { GroupAdminSettings } from "../../components/GroupAdminPanel";
import type { MessageDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { MembershipModel } from "./useMembership";
import type { CaptureStateModel } from "../capture/useCaptureState";
import type { AlertsModel } from "../notifications/useAlerts";
import type { GroupExitModel } from "./useGroupExit";
import type { ScreenshotActionsModel } from "../capture/useScreenshotActions";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang" | "tRef">;
  inbox: Pick<InboxModel, "threadsRef">;
  details: Pick<DetailsModel, "setThreadDetails" | "setGroupMembersCache" | "setDetailsRefreshTick">;
  membership: Pick<MembershipModel, "setBoardRefreshTick">;
  captureState: Pick<CaptureStateModel, "handleCaptureScreenRef">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  groupExit: Pick<GroupExitModel,
    | "removeGroupThreadLocally" | "markRecentlyLeftGroup" | "unmarkRecentlyLeftGroup"
  >;
  screenshotActions: Pick<ScreenshotActionsModel, "handleCaptureScreenRegion">;
}

export function useGroupSettings({
  environment: { lang, tRef },
  inbox: { threadsRef },
  details: { setThreadDetails, setGroupMembersCache, setDetailsRefreshTick },
  membership: { setBoardRefreshTick },
  captureState: { handleCaptureScreenRef },
  alerts: { showSocialNotice },
  groupExit: { removeGroupThreadLocally, markRecentlyLeftGroup, unmarkRecentlyLeftGroup },
  screenshotActions: { handleCaptureScreenRegion },
}: Inputs) {
  const handleUpdateGroupSettings = useCallback(
    async (groupId: string, next: GroupAdminSettings) => {
      const res = await bridge.groupUpdateSettings(groupId, next);
      if (!res.ok) {
        throw new Error(res.message?.trim() || tRef.current("groupAdminSettingsSaveError"));
      }
      setThreadDetails((prev) =>
        prev && prev.thread_id === groupId ? { ...prev, settings: { ...next } } : prev,
      );
    },
    [],
  );

  const handleLoadPendingMembers = useCallback(
    (groupId: string) => bridge.groupListPendingMembers(groupId),
    [],
  );

  const handleReviewPendingMembers = useCallback(
    async (groupId: string, memberIds: string[], approve: boolean) => {
      const res = await bridge.groupReviewPendingMembers(groupId, memberIds, approve);
      const anyApproved =
        approve && res.items.some((item) => Boolean(item.ok) || item.status === 0);
      if (anyApproved) {
        setGroupMembersCache((prev) => {
          if (!(groupId in prev)) return prev;
          const next = { ...prev };
          delete next[groupId];
          return next;
        });
        setDetailsRefreshTick((n) => n + 1);
      }
      return res;
    },
    [],
  );

  const handleGetGroupLinkDetail = useCallback(
    (groupId: string) => bridge.groupGetLinkDetail(groupId),
    [],
  );

  const handleEnableGroupLink = useCallback(
    (groupId: string) => bridge.groupEnableLink(groupId),
    [],
  );

  const handleDisableGroupLink = useCallback(async (groupId: string) => {
    const res = await bridge.groupDisableLink(groupId);
    if (!res.ok) {
      throw new Error(res.message?.trim() || tRef.current("groupAdminLinkLoadError"));
    }
  }, []);

  const handleTransferGroupOwner = useCallback(
    async (groupId: string, newOwnerId: string) => {
      const res = await bridge.groupChangeOwner(groupId, newOwnerId);
      if (res && res.ok === false) {
        throw new Error(res.message?.trim() || "Không thể chuyển quyền trưởng nhóm");
      }
      setThreadDetails((prev) => {
        if (!prev || prev.thread_id !== groupId) return prev;
        return {
          ...prev,
          creator_id: newOwnerId,
          admin_ids: (prev.admin_ids ?? []).filter((id) => id !== newOwnerId),
        };
      });
      setDetailsRefreshTick((n) => n + 1);
      showSocialNotice(
        lang === "en"
          ? "Transferred group ownership."
          : lang === "ko"
            ? "그룹장 권한을 양도했습니다."
            : "Đã chuyển quyền trưởng nhóm.",
        "success",
      );
    },
    [lang, showSocialNotice],
  );

  const handleDisperseGroup = useCallback(
    async (groupId: string) => {
      const targetTitle =
        threadsRef.current.find((item) => item.id === groupId)?.title || groupId;
      markRecentlyLeftGroup(groupId);
      try {
        const res = await bridge.groupDisperse(groupId);
        if (res && res.ok === false) {
          unmarkRecentlyLeftGroup(groupId);
          throw new Error(res.message?.trim() || "Không thể giải tán nhóm");
        }
        removeGroupThreadLocally(groupId);
        showSocialNotice(
          lang === "en"
            ? `Dispersed group "${targetTitle}".`
            : lang === "ko"
              ? `"${targetTitle}" 그룹을 해산했습니다.`
              : `Đã giải tán nhóm "${targetTitle}".`,
          "success",
        );
      } catch (err) {
        unmarkRecentlyLeftGroup(groupId);
        throw err;
      }
    },
    [lang, markRecentlyLeftGroup, unmarkRecentlyLeftGroup, removeGroupThreadLocally, showSocialNotice],
  );

  const handleLoadGroupBlockedMembers = useCallback(
    (groupId: string, page?: number) => bridge.groupBlockedMembersList(groupId, page),
    [],
  );

  const handleUnblockGroupMember = useCallback(async (groupId: string, memberIds: string[]) => {
    const res = await bridge.groupBlockedMembersRemove(groupId, memberIds);
    if (res && res.ok === false) {
      throw new Error(res.message?.trim() || "Không thể bỏ chặn thành viên");
    }
  }, []);

  const handleReminderRsvp = useCallback(
    async (msg: MessageDto, eventId: string, accept: boolean) => {
      const rsvpList = await bridge.boardReminderRsvp(msg.thread_id, eventId, accept);
      setBoardRefreshTick((n) => n + 1);
      return rsvpList;
    },
    [],
  );

  handleCaptureScreenRef.current = (opts) => {
    void handleCaptureScreenRegion(opts);
  };

  return {
    handleUpdateGroupSettings, handleLoadPendingMembers, handleReviewPendingMembers,
    handleGetGroupLinkDetail, handleEnableGroupLink, handleDisableGroupLink,
    handleTransferGroupOwner, handleDisperseGroup, handleLoadGroupBlockedMembers,
    handleUnblockGroupMember, handleReminderRsvp,
  };
}

export type GroupSettingsModel = ReturnType<typeof useGroupSettings>;
