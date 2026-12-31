import { Suspense } from "react";
import { bridge } from "../../bridge";
import {
  CreateGroupModal, FindUserModal, FolderEditorModal, FriendRequestsModal,
} from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { PeopleModel } from "./usePeople";
import type { MembershipModel } from "../groups/useMembership";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { DirectorySyncModel } from "../presence/useDirectorySync";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { ThreadFiltersModel } from "../sidebar/useThreadFilters";
import type { HiddenChatsModel } from "../security/useHiddenChats";
import type { DirectChatModel } from "./useDirectChat";
import type { GroupCreationModel } from "../groups/useGroupCreation";
import type { GroupAdministrationModel } from "../groups/useGroupAdministration";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang">;
  account: Pick<AccountModel, "authed" | "myProfile">;
  foldersState: Pick<FoldersStateModel,
    | "folder" | "setFolder" | "customFolders" | "setCustomFolders" | "folderModalOpen"
    | "setFolderModalOpen" | "editingFolder" | "setEditingFolder"
  >;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "threads">;
  people: Pick<PeopleModel,
    | "setProfileUid" | "setProfileInitial" | "findUserOpen" | "setFindUserOpen"
    | "findUserInitialPhone" | "setFindUserInitialPhone" | "friendRequestsOpen"
    | "setFriendRequestsOpen" | "setPendingFriendRequestsCount"
    | "pendingFriendRequestsCountRef"
  >;
  membership: Pick<MembershipModel, "createGroupOpen" | "setCreateGroupOpen">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  responsiveLayout: Pick<ResponsiveLayoutModel, "layout">;
  threadSync: Pick<ThreadSyncModel, "refreshThreadsSilently">;
  directorySync: Pick<DirectorySyncModel, "handleRelationshipChanged">;
  openThread: Pick<OpenThreadModel, "selectAndRevealThread">;
  threadFilters: Pick<ThreadFiltersModel, "nonHiddenThreads">;
  hiddenChats: Pick<HiddenChatsModel, "handleRequestOpenHiddenThread">;
  directChat: Pick<DirectChatModel,
    | "handleStartChatFromProfile" | "handleStartChatFromFriendRequest"
  >;
  groupCreation: Pick<GroupCreationModel, "createGroupCandidates" | "createGroupLabels">;
  groupAdministration: Pick<GroupAdministrationModel, "handleGroupCreated">;
}

export function PeopleDialogs({
  environment: { lang },
  account: { authed, myProfile },
  foldersState: {
    folder, setFolder, customFolders, setCustomFolders, folderModalOpen, setFolderModalOpen,
    editingFolder, setEditingFolder,
  },
  lockState: { effectiveLocked },
  inbox: { threads },
  people: {
    setProfileUid, setProfileInitial, findUserOpen, setFindUserOpen, findUserInitialPhone,
    setFindUserInitialPhone, friendRequestsOpen, setFriendRequestsOpen,
    setPendingFriendRequestsCount, pendingFriendRequestsCountRef,
  },
  membership: { createGroupOpen, setCreateGroupOpen },
  layoutState: { setMobilePane },
  responsiveLayout: { layout },
  threadSync: { refreshThreadsSilently },
  directorySync: { handleRelationshipChanged },
  openThread: { selectAndRevealThread },
  threadFilters: { nonHiddenThreads },
  hiddenChats: { handleRequestOpenHiddenThread },
  directChat: { handleStartChatFromProfile, handleStartChatFromFriendRequest },
  groupCreation: { createGroupCandidates, createGroupLabels },
  groupAdministration: { handleGroupCreated },
}: Inputs) {
  return (
    <>
      {findUserOpen && (
        <Suspense fallback={null}>
          <FindUserModal
            open={findUserOpen}
            isLocked={effectiveLocked}
            initialPhone={findUserInitialPhone}
            threads={threads}
            onClose={() => {
              setFindUserOpen(false);
              setFindUserInitialPhone("");
            }}
            onOpenProfile={(profile) => {
              setProfileInitial(profile);
              setProfileUid(profile.uid);
            }}
            onStartChat={handleStartChatFromProfile}
            onSelectThread={(thread) => {
              selectAndRevealThread(thread.id);
              if (layout.mode === "single") setMobilePane("chat");
            }}
            onRequestUnlockHiddenThread={handleRequestOpenHiddenThread}
            onRelationshipChanged={handleRelationshipChanged}
          />
        </Suspense>
      )}

      {authed && friendRequestsOpen && (
        <Suspense fallback={null}>
          <FriendRequestsModal
            open={friendRequestsOpen}
            isLocked={effectiveLocked}
            onClose={() => setFriendRequestsOpen(false)}
            onOpenProfile={(uid) => {
              setProfileInitial(null);
              setProfileUid(uid);
            }}
            onStartChat={handleStartChatFromFriendRequest}
            onChanged={(receivedCount) => {
              const prevCount = pendingFriendRequestsCountRef.current;
              setPendingFriendRequestsCount(receivedCount);
              if (receivedCount < prevCount) {
                void refreshThreadsSilently();
              }
            }}
          />
        </Suspense>
      )}

      {authed && createGroupOpen && (
        <Suspense fallback={null}>
          <CreateGroupModal
            open={createGroupOpen}
            isLocked={effectiveLocked}
            myUid={myProfile?.uid}
            candidates={createGroupCandidates}
            defaultCountryCode={lang === "ko" ? "82" : "84"}
            onFindUserByPhone={(phone, countryCode) => bridge.findUserByPhone(phone, countryCode)}
            onCreateGroup={(payload) => bridge.groupCreate(payload)}
            onCreated={handleGroupCreated}
            onClose={() => setCreateGroupOpen(false)}
            labels={createGroupLabels}
          />
        </Suspense>
      )}

      {folderModalOpen && (
        <Suspense fallback={null}>
          <FolderEditorModal
            open={folderModalOpen}
            isLocked={effectiveLocked}
            folders={customFolders}
            threads={nonHiddenThreads}
            initialEditingFolder={editingFolder}
            onClose={() => {
              setFolderModalOpen(false);
              setEditingFolder(null);
            }}
            onSaveFolder={async (targetFolder) => {
              const updated = await bridge.saveChatFolder(targetFolder);
              setCustomFolders(updated);
            }}
            onDeleteFolder={async (folderId) => {
              const updated = await bridge.deleteChatFolder(folderId);
              setCustomFolders(updated);
              if (folder === `custom:${folderId}`) {
                setFolder("priority");
              }
            }}
            onReorderFolders={async (orderedIds) => {
              const updated = await bridge.reorderChatFolders(orderedIds);
              setCustomFolders(updated);
            }}
            onSyncRemoteLabels={async () => {
              const updated = await bridge.syncRemoteLabelFolders();
              setCustomFolders(updated);
              return updated.filter((f) => Boolean(f.remote_label_id)).length;
            }}
          />
        </Suspense>
      )}
    </>
  );
}
