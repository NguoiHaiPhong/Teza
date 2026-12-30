import { useCallback } from "react";
import { bridge } from "../../bridge";
import { compareThreads } from "../../utils/threadState";
import { fileToBase64Payload, normalizeGroupMemberUid } from "../../utils/groupAdmin";
import type { CreateGroupSubmitResult } from "../../components/CreateGroupModal";
import type { ThreadDto, ThreadMemberDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { MembershipModel } from "./useMembership";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { AlertsModel } from "../notifications/useAlerts";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { OpenThreadModel } from "../conversation/useOpenThread";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  inbox: Pick<InboxModel, "setThreads" | "threadsRef">;
  details: Pick<DetailsModel, "setThreadDetails" | "setGroupMembersCache" | "setDetailsRefreshTick">;
  people: Pick<PeopleModel, "setGroupRenameModalSaving" | "setGroupRenameModalTarget">;
  membership: Pick<MembershipModel, "setDeputyBusyUid" | "deputyBusyRef">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  threadSync: Pick<ThreadSyncModel, "scheduleRefreshLocalThreads">;
  openThread: Pick<OpenThreadModel, "selectAndRevealThread">;
}

export function useGroupAdministration({
  environment: { tRef },
  inbox: { setThreads, threadsRef },
  details: { setThreadDetails, setGroupMembersCache, setDetailsRefreshTick },
  people: { setGroupRenameModalSaving, setGroupRenameModalTarget },
  membership: { setDeputyBusyUid, deputyBusyRef },
  layoutState: { setMobilePane },
  responsiveLayout: { leaveWebApps },
  alerts: { showSocialNotice },
  threadSync: { scheduleRefreshLocalThreads },
  openThread: { selectAndRevealThread },
}: Inputs) {
  const handleGroupCreated = useCallback(
    (result: CreateGroupSubmitResult, fallbackTitle: string) => {
      const gid = result.group_id.trim();
      const displayTitle = fallbackTitle.trim() || tRef.current("createGroupDefaultTitle");
      if (gid) {
        leaveWebApps();
        const existing = threadsRef.current.find((th) => th.id === gid);
        let nextList = threadsRef.current;
        if (!existing) {
          const stub: ThreadDto = {
            id: gid,
            title: displayTitle,
            avatar: "",
            kind: "group",
            last_preview: "",
            last_ts: Date.now(),
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
          };
          nextList = [stub, ...threadsRef.current].sort(compareThreads);
          threadsRef.current = nextList;
          setThreads((prev) =>
            prev.some((th) => th.id === gid) ? prev : [stub, ...prev].sort(compareThreads),
          );
        }
        selectAndRevealThread(gid, { forceScroll: true, listOverride: nextList });
        setMobilePane("chat");
        setDetailsRefreshTick((n) => n + 1);
        scheduleRefreshLocalThreads(true);
      }
      const warning = result.avatar_warning?.trim();
      if (warning) {
        showSocialNotice(
          tRef.current("groupCreatedAvatarWarn", { name: displayTitle, warning }),
          "warn",
        );
      } else {
        showSocialNotice(
          tRef.current("groupCreatedSuccess", { name: displayTitle }),
          "success",
        );
      }
    },
    [leaveWebApps, selectAndRevealThread, scheduleRefreshLocalThreads, showSocialNotice],
  );

  const handleToggleGroupDeputy = useCallback(
    async (groupId: string, member: ThreadMemberDto, promote: boolean) => {
      if (deputyBusyRef.current) return;
      deputyBusyRef.current = member.id;
      setDeputyBusyUid(member.id);
      try {
        const res = promote
          ? await bridge.groupAddDeputy(groupId, [member.id])
          : await bridge.groupRemoveDeputy(groupId, [member.id]);
        if (!res.ok) {
          showSocialNotice(
            res.message?.trim() || tRef.current("groupDeputyActionFailed"),
            "error",
          );
          return;
        }
        const normTarget = normalizeGroupMemberUid(member.id);
        setGroupMembersCache((prev) => {
          if (!(groupId in prev)) return prev;
          const next = { ...prev };
          delete next[groupId];
          return next;
        });
        setThreadDetails((prev) => {
          if (!prev || prev.thread_id !== groupId) return prev;
          const prevAdmins = prev.admin_ids ?? [];
          const nextAdmins = promote
            ? prevAdmins.some((id) => normalizeGroupMemberUid(id) === normTarget)
              ? prevAdmins
              : [...prevAdmins, member.id]
            : prevAdmins.filter((id) => normalizeGroupMemberUid(id) !== normTarget);
          const nextMembers = prev.members.map((m) =>
            normalizeGroupMemberUid(m.id) === normTarget
              ? { ...m, role: promote ? "Phó nhóm" : "Thành viên" }
              : m,
          );
          return {
            ...prev,
            admin_ids: nextAdmins,
            members: nextMembers,
          };
        });
        setDetailsRefreshTick((n) => n + 1);
        showSocialNotice(
          tRef.current(
            promote ? "groupPromoteDeputySuccess" : "groupDemoteDeputySuccess",
            { name: member.name },
          ),
          "success",
        );
      } catch (err) {
        const clean =
          String(err).replace(/^Error:\s*/i, "").trim() ||
          tRef.current("groupDeputyActionFailed");
        showSocialNotice(clean, "error");
      } finally {
        deputyBusyRef.current = null;
        setDeputyBusyUid(null);
      }
    },
    [showSocialNotice],
  );

  const handleRenameGroup = useCallback(
    async (groupId: string, nextName: string) => {
      const res = await bridge.groupRename(groupId, nextName);
      if (!res.ok) {
        throw new Error(res.message?.trim() || tRef.current("groupAdminSettingsSaveError"));
      }
      const cleanName = nextName.trim();
      threadsRef.current = threadsRef.current.map((th) =>
        th.id === groupId ? { ...th, title: cleanName } : th,
      );
      setThreads((prev) =>
        prev.map((th) => (th.id === groupId ? { ...th, title: cleanName } : th)),
      );
      setDetailsRefreshTick((n) => n + 1);
      scheduleRefreshLocalThreads(true);
      showSocialNotice(tRef.current("groupRenamedSuccess", { name: cleanName }), "success");
    },
    [scheduleRefreshLocalThreads, showSocialNotice],
  );

  const handleSaveGroupNameModal = useCallback(
    async (groupId: string, nextName: string) => {
      setGroupRenameModalSaving(true);
      try {
        await handleRenameGroup(groupId, nextName);
        setGroupRenameModalTarget(null);
      } finally {
        setGroupRenameModalSaving(false);
      }
    },
    [handleRenameGroup],
  );

  const handleChangeGroupAvatar = useCallback(
    async (groupId: string, file: File) => {
      const avatarBase64 = await fileToBase64Payload(file);
      if (!avatarBase64) {
        throw new Error(tRef.current("groupAdminAvatarEmptyError"));
      }
      const res = await bridge.groupChangeAvatar(groupId, avatarBase64);
      if (!res.ok) {
        throw new Error(res.message?.trim() || tRef.current("groupAdminSettingsSaveError"));
      }
      setDetailsRefreshTick((n) => n + 1);
      scheduleRefreshLocalThreads(true);
      showSocialNotice(tRef.current("groupAvatarUpdatedSuccess"), "success");
    },
    [scheduleRefreshLocalThreads, showSocialNotice],
  );

  return {
    handleGroupCreated, handleToggleGroupDeputy, handleRenameGroup, handleSaveGroupNameModal,
    handleChangeGroupAvatar,
  };
}

export type GroupAdministrationModel = ReturnType<typeof useGroupAdministration>;
