import { useCallback, useMemo } from "react";
import { bridge } from "../../bridge";
import { compareThreads } from "../../utils/threadState";
import { normalizeGroupMemberUid } from "../../utils/groupAdmin";
import type { CreateGroupCandidate, CreateGroupLabels } from "../../components/CreateGroupModal";
import type { GroupAdminLabels } from "../../components/GroupAdminPanel";
import type { ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { PeopleModel } from "../contacts/usePeople";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { ThreadFiltersModel } from "../sidebar/useThreadFilters";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  account: Pick<AccountModel, "myProfile">;
  inbox: Pick<InboxModel, "setThreads" | "threadsRef">;
  people: Pick<PeopleModel, "profileInitial">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps">;
  openThread: Pick<OpenThreadModel, "selectAndRevealThread">;
  threadFilters: Pick<ThreadFiltersModel, "nonHiddenThreads">;
}

export function useGroupCreation({
  environment: { t },
  account: { myProfile },
  inbox: { setThreads, threadsRef },
  people: { profileInitial },
  layoutState: { setMobilePane },
  responsiveLayout: { leaveWebApps },
  openThread: { selectAndRevealThread },
  threadFilters: { nonHiddenThreads },
}: Inputs) {
  const handleOpenMutualGroup = useCallback(
    (group: { id: string; title: string; avatar: string }) => {
      const cleanId = group.id.trim();
      if (!cleanId) return;
      leaveWebApps();
      const existing = threadsRef.current.find((th) => th.id === cleanId);
      if (existing) {
        selectAndRevealThread(cleanId, { forceScroll: true });
        setMobilePane("chat");
        return;
      }
      const mutualMeta = profileInitial?.mutual_groups?.find((g) => g.id === cleanId);
      const stub: ThreadDto = {
        id: cleanId,
        title: group.title.trim() || mutualMeta?.title?.trim() || cleanId,
        avatar: group.avatar.trim() || mutualMeta?.avatar?.trim() || "",
        kind: "group",
        last_preview: "",
        last_ts: 0,
        unread_count: 0,
        is_pinned: false,
        is_muted: false,
      };
      const nextList = [stub, ...threadsRef.current].sort(compareThreads);
      threadsRef.current = nextList;
      setThreads((prev) =>
        prev.some((th) => th.id === cleanId) ? prev : [stub, ...prev].sort(compareThreads),
      );
      selectAndRevealThread(cleanId, { forceScroll: true, listOverride: nextList });
      setMobilePane("chat");
      void bridge
        .listThreads("all")
        .then((fresh) => {
          if (fresh.length > 0) {
            setThreads((prev) => {
              const hasGroup = fresh.some((th) => th.id === cleanId);
              if (hasGroup) return fresh;
              const existingStub = prev.find((th) => th.id === cleanId);
              return existingStub ? [existingStub, ...fresh].sort(compareThreads) : fresh;
            });
          }
        })
        .catch(() => undefined);
    },
    [leaveWebApps, profileInitial, selectAndRevealThread],
  );

  const createGroupCandidates = useMemo<CreateGroupCandidate[]>(() => {
    const selfUid = normalizeGroupMemberUid(myProfile?.uid);
    const seen = new Set<string>();
    const list: CreateGroupCandidate[] = [];
    for (const th of nonHiddenThreads) {
      if (th.kind !== "direct") continue;
      const cleanId = normalizeGroupMemberUid(th.id);
      if (!cleanId || (selfUid && cleanId === selfUid) || seen.has(cleanId)) continue;
      seen.add(cleanId);
      list.push({
        id: cleanId,
        title: th.title || cleanId,
        avatar: th.avatar || "",
      });
    }
    return list;
  }, [nonHiddenThreads, myProfile?.uid]);

  const createGroupLabels = useMemo<CreateGroupLabels>(
    () => ({
      title: t("createGroupTitle"),
      closeAria: t("createGroupCloseAria"),
      avatarPickerAria: t("createGroupAvatarPickerAria"),
      avatarChangeTitle: t("createGroupAvatarChangeTitle"),
      avatarRemoveAria: t("createGroupAvatarRemoveAria"),
      avatarPreviewAlt: t("createGroupAvatarPreviewAlt"),
      avatarErrorEmpty: t("createGroupAvatarErrorEmpty"),
      avatarErrorTooLarge: t("createGroupAvatarErrorTooLarge"),
      avatarErrorUnsupported: t("createGroupAvatarErrorUnsupported"),
      groupNameLabel: t("createGroupNameLabel"),
      groupNamePlaceholder: t("createGroupNamePlaceholder"),
      groupNameTooLongError: t("createGroupNameTooLongError"),
      defaultGroupTitle: t("createGroupDefaultTitle"),
      selectedCounter: t("createGroupSelectedCounter"),
      selectedEmptyHint: t("createGroupSelectedEmptyHint"),
      removeMemberAria: t("createGroupRemoveMemberAria"),
      searchPlaceholder: t("createGroupSearchPlaceholder"),
      clearSearchAria: t("createGroupClearSearchAria"),
      togglePhoneLookupBtn: t("createGroupTogglePhoneLookupBtn"),
      countryCodeAria: t("createGroupCountryCodeAria"),
      countryOverrideTitle: t("createGroupCountryOverrideTitle"),
      phonePlaceholder: t("createGroupPhonePlaceholder"),
      findPhoneBtn: t("createGroupFindPhoneBtn"),
      phoneCannotAddSelf: t("createGroupPhoneCannotAddSelf"),
      phoneAlreadyPicked: t("createGroupPhoneAlreadyPicked"),
      quickPhoneHint: t("createGroupQuickPhoneHint"),
      noCandidatesFound: t("createGroupNoCandidatesFound"),
      noCandidatesAvailable: t("createGroupNoCandidatesAvailable"),
      cancelBtn: t("createGroupCancelBtn"),
      closeBtn: t("createGroupCloseBtn"),
      createBtn: t("createGroupCreateBtn"),
      creatingBtn: t("createGroupCreatingBtn"),
      createdWithAvatarWarning: t("createGroupCreatedWithAvatarWarning"),
      createdSuccessNotice: t("createGroupCreatedSuccessNotice"),
    }),
    [t],
  );

  const groupAdminLabels = useMemo<GroupAdminLabels>(
    () => ({
      panelAriaLabel: t("groupAdminPanelAria"),
      renameGroupBtn: t("groupAdminRenameBtn"),
      changeAvatarBtn: t("groupAdminChangeAvatarBtn"),
      avatarInputAriaLabel: t("groupAdminAvatarInputAria"),
      renameInputPlaceholder: t("groupAdminRenamePlaceholder"),
      renameInputAriaLabel: t("groupAdminRenameInputAria"),
      renameSaveBtn: t("groupAdminRenameSaveBtn"),
      renameCancelBtn: t("groupAdminRenameCancelBtn"),
      renameEmptyError: t("groupAdminRenameEmptyError"),
      renameTooLongError: t("groupAdminRenameTooLongError"),
      renameSuccess: t("groupAdminRenameSuccess"),
      avatarUploading: t("groupAdminAvatarUploading"),
      avatarSuccess: t("groupAdminAvatarSuccess"),
      avatarEmptyError: t("groupAdminAvatarEmptyError"),
      avatarTooLargeError: t("groupAdminAvatarTooLargeError"),
      avatarUnsupportedTypeError: t("groupAdminAvatarUnsupportedTypeError"),
      settingsSectionTitle: t("groupAdminSettingsTitle"),
      settingsUnavailableHint: t("groupAdminSettingsUnavailableHint"),
      settingJoinAppr: t("groupAdminSettingJoinAppr"),
      settingLockSendMsg: t("groupAdminSettingLockSendMsg"),
      settingBlockName: t("groupAdminSettingBlockName"),
      settingEnableMsgHistory: t("groupAdminSettingEnableMsgHistory"),
      settingSignAdminMsg: t("groupAdminSettingSignAdminMsg"),
      settingLockCreatePoll: t("groupAdminSettingLockCreatePoll"),
      settingLockCreatePost: t("groupAdminSettingLockCreatePost"),
      settingSetTopicOnly: t("groupAdminSettingSetTopicOnly"),
      settingsSaveError: t("groupAdminSettingsSaveError"),
      noPermissionError: t("groupAdminNoPermissionError"),
      pendingSectionTitle: t("groupAdminPendingTitle"),
      pendingRefreshAriaLabel: t("groupAdminPendingRefreshAria"),
      pendingLoading: t("groupAdminPendingLoading"),
      pendingEmpty: t("groupAdminPendingEmpty"),
      pendingApproveAllBtn: t("groupAdminPendingApproveAllBtn"),
      pendingRejectAllBtn: t("groupAdminPendingRejectAllBtn"),
      pendingApproveBtn: t("groupAdminPendingApproveBtn"),
      pendingRejectBtn: t("groupAdminPendingRejectBtn"),
      pendingApproveUserAriaLabel: t("groupAdminPendingApproveUserAria"),
      pendingRejectUserAriaLabel: t("groupAdminPendingRejectUserAria"),
      pendingApprovedSummary: t("groupAdminPendingApprovedSummary"),
      pendingRejectedSummary: t("groupAdminPendingRejectedSummary"),
      pendingAlreadyHandledSummary: t("groupAdminPendingAlreadyHandledSummary"),
      pendingFailedSummary: t("groupAdminPendingFailedSummary"),
      pendingLoadError: t("groupAdminPendingLoadError"),
      linkSectionTitle: t("groupAdminLinkTitle"),
      linkRefreshAriaLabel: t("groupAdminLinkRefreshAria"),
      linkLoading: t("groupAdminLinkLoading"),
      linkDisabledStatus: t("groupAdminLinkDisabledStatus"),
      linkEnableBtn: t("groupAdminLinkEnableBtn"),
      linkCopyBtn: t("groupAdminLinkCopyBtn"),
      linkCopiedBtn: t("groupAdminLinkCopiedBtn"),
      linkRenewBtn: t("groupAdminLinkRenewBtn"),
      linkDisableBtn: t("groupAdminLinkDisableBtn"),
      linkUrlAriaLabel: t("groupAdminLinkUrlAria"),
      linkCopyError: t("groupAdminLinkCopyError"),
      linkLoadError: t("groupAdminLinkLoadError"),
      linkEnabledNotice: t("groupAdminLinkEnabledNotice"),
      linkRenewedNotice: t("groupAdminLinkRenewedNotice"),
      linkDisabledNotice: t("groupAdminLinkDisabledNotice"),
    }),
    [t],
  );

  return {
    handleOpenMutualGroup, createGroupCandidates, createGroupLabels, groupAdminLabels,
  };
}

export type GroupCreationModel = ReturnType<typeof useGroupCreation>;
