import { bridge } from "../../bridge";
import { AppContextMenus } from "../../components/AppContextMenus";
import { renderFolderIcon } from "./folders";
import type { FoldersStateModel } from "./useFoldersState";
import type { SidebarStateModel } from "./useSidebarState";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { MembershipModel } from "../groups/useMembership";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { GroupExitModel } from "../groups/useGroupExit";
import type { ModerationModel } from "../groups/useModeration";
import type { ExpiryModel } from "../conversation/useExpiry";
import type { PopoutModel } from "../conversation/usePopout";
import type { ArchiveActionsModel } from "./useArchiveActions";
import type { HiddenChatsModel } from "../security/useHiddenChats";
import type { ThreadActionsModel } from "./useThreadActions";
import type { FileActionsModel } from "../media/useFileActions";
import type { VideoPipModel } from "../media/useVideoPip";
import type { MessageActionsModel } from "../messages/useMessageActions";
import type { StorageCleanupModel } from "../drawer/useStorageCleanup";

interface Inputs {
  foldersState: Pick<FoldersStateModel,
    | "folder" | "setFolder" | "customFolders" | "setCustomFolders" | "setFolderModalOpen"
    | "setEditingFolder" | "folderMenu" | "setFolderMenu" | "folderMenuConfirmDelete"
    | "setFolderMenuConfirmDelete" | "folderMenuRef"
  >;
  sidebarState: Pick<SidebarStateModel,
    | "setThreadMenu" | "threadMenu" | "threadMenuTop" | "setThreadBatchSelectSeed"
    | "muteTickNow" | "setThreadMenuFoldersExpanded" | "threadMenuFoldersExpanded"
    | "setThreadMenuTtlExpanded" | "threadMenuTtlExpanded" | "threadTtlSavingId"
    | "threadMenuRef"
  >;
  details: Pick<DetailsModel, "drawerContextMenu" | "setDrawerContextMenu">;
  people: Pick<PeopleModel, "setAliasModalTarget">;
  membership: Pick<MembershipModel,
    | "leaveGroupTarget" | "setLeaveGroupTarget" | "leaveGroupSilent" | "setLeaveGroupSilent"
    | "leaveGroupBusy" | "leaveGroupError" | "setLeaveGroupError" | "deleteThreadTarget"
    | "setDeleteThreadTarget" | "deleteThreadBusy" | "deleteThreadError"
    | "setDeleteThreadError"
  >;
  shareDialogs: Pick<ShareDialogsModel, "setForwardMessages">;
  actionsState: Pick<ActionsStateModel,
    | "deleteForEveryoneTarget" | "setDeleteForEveryoneTarget" | "deleteForEveryoneBusy"
  >;
  groupExit: Pick<GroupExitModel, "handleOpenLeaveGroupDialog">;
  moderation: Pick<ModerationModel,
    | "handleConfirmLeaveGroup" | "handleOpenDeleteThreadDialog"
    | "handleConfirmDeleteThreadHistory"
  >;
  expiry: Pick<ExpiryModel, "handleSetThreadTtl">;
  popout: Pick<PopoutModel, "handleOpenChatPopout">;
  archiveActions: Pick<ArchiveActionsModel, "handleToggleArchive" | "handleToggleLowPriority">;
  hiddenChats: Pick<HiddenChatsModel, "handleRequestHideThread">;
  threadActions: ThreadActionsModel;
  fileActions: Pick<FileActionsModel, "handleSaveRemoteFile" | "handleOpenExternalUrl">;
  videoPip: Pick<VideoPipModel, "jumpToActiveThreadMsg">;
  messageActions: Pick<MessageActionsModel,
    | "handleDeleteLocalMessage" | "handleConfirmDeleteForEveryone"
  >;
  storageCleanup: Pick<StorageCleanupModel,
    | "refreshActiveThreadStorageUsage" | "handleEvictDrawerItemLocal"
  >;
}

export function ContextMenus({
  foldersState: {
    folder, setFolder, customFolders, setCustomFolders, setFolderModalOpen, setEditingFolder,
    folderMenu, setFolderMenu, folderMenuConfirmDelete, setFolderMenuConfirmDelete, folderMenuRef,
  },
  sidebarState: {
    setThreadMenu, threadMenu, threadMenuTop, setThreadBatchSelectSeed, muteTickNow,
    setThreadMenuFoldersExpanded, threadMenuFoldersExpanded, setThreadMenuTtlExpanded,
    threadMenuTtlExpanded, threadTtlSavingId, threadMenuRef,
  },
  details: { drawerContextMenu, setDrawerContextMenu },
  people: { setAliasModalTarget },
  membership: {
    leaveGroupTarget, setLeaveGroupTarget, leaveGroupSilent, setLeaveGroupSilent, leaveGroupBusy,
    leaveGroupError, setLeaveGroupError, deleteThreadTarget, setDeleteThreadTarget, deleteThreadBusy,
    deleteThreadError, setDeleteThreadError,
  },
  shareDialogs: { setForwardMessages },
  actionsState: {
    deleteForEveryoneTarget, setDeleteForEveryoneTarget, deleteForEveryoneBusy,
  },
  groupExit: { handleOpenLeaveGroupDialog },
  moderation: {
    handleConfirmLeaveGroup, handleOpenDeleteThreadDialog, handleConfirmDeleteThreadHistory,
  },
  expiry: { handleSetThreadTtl },
  popout: { handleOpenChatPopout },
  archiveActions: { handleToggleArchive, handleToggleLowPriority },
  hiddenChats: { handleRequestHideThread },
  threadActions: {
    handleTogglePin, handleToggleMute, formatMuteUntil, handleMarkRead, handleMarkUnread,
    handleMarkFolderRead, handleToggleThreadInFolder,
  },
  fileActions: { handleSaveRemoteFile, handleOpenExternalUrl },
  videoPip: { jumpToActiveThreadMsg },
  messageActions: { handleDeleteLocalMessage, handleConfirmDeleteForEveryone },
  storageCleanup: { refreshActiveThreadStorageUsage, handleEvictDrawerItemLocal },
}: Inputs) {
  return (
    <AppContextMenus
      threadMenu={threadMenu}
      threadMenuTop={threadMenuTop}
      threadMenuRef={threadMenuRef}
      threadMenuTtlExpanded={threadMenuTtlExpanded}
      threadMenuFoldersExpanded={threadMenuFoldersExpanded}
      threadTtlSavingId={threadTtlSavingId}
      muteTickNow={muteTickNow}
      customFolders={customFolders}
      renderFolderIcon={renderFolderIcon}
      formatMuteUntil={formatMuteUntil}
      onCloseThreadMenu={() => setThreadMenu(null)}
      onToggleThreadMenuTtlExpanded={() => setThreadMenuTtlExpanded((v) => !v)}
      onToggleThreadMenuFoldersExpanded={() => setThreadMenuFoldersExpanded((v) => !v)}
      onOpenChatPopout={handleOpenChatPopout}
      onOpenEditAlias={(th) =>
        setAliasModalTarget({
          uid: th.id,
          title: th.title,
          alias: th.alias,
          originalName: th.original_name,
          avatar: th.avatar,
        })
      }
      onTogglePin={handleTogglePin}
      onMarkRead={handleMarkRead}
      onMarkUnread={handleMarkUnread}
      onToggleMute={handleToggleMute}
      onToggleLowPriority={handleToggleLowPriority}
      onRequestHideThread={handleRequestHideThread}
      onToggleArchive={handleToggleArchive}
      onStartThreadBatchSelect={(th) =>
        setThreadBatchSelectSeed((prev) => ({
          threadId: th.id,
          seq: (prev?.seq ?? 0) + 1,
        }))
      }
      onSetThreadTtl={handleSetThreadTtl}
      onToggleThreadInFolder={handleToggleThreadInFolder}
      onOpenManageFolders={() => {
        setEditingFolder(null);
        setFolderModalOpen(true);
      }}
      onOpenDeleteThreadDialog={handleOpenDeleteThreadDialog}
      onOpenLeaveGroupDialog={handleOpenLeaveGroupDialog}
      folderMenu={folderMenu}
      folderMenuRef={folderMenuRef}
      folderMenuConfirmDelete={folderMenuConfirmDelete}
      onCloseFolderMenu={() => setFolderMenu(null)}
      onMarkFolderRead={handleMarkFolderRead}
      onEditFolder={(cf) => {
        setEditingFolder(cf);
        setFolderModalOpen(true);
      }}
      onSetFolderMenuConfirmDelete={setFolderMenuConfirmDelete}
      onConfirmDeleteFolder={(fid) => {
        void bridge.deleteChatFolder(fid).then((list) => {
          setCustomFolders(list);
          if (folder === `custom:${fid}`) setFolder("priority");
        });
      }}
      drawerContextMenu={drawerContextMenu}
      onCloseDrawerContextMenu={() => setDrawerContextMenu(null)}
      onJumpToActiveThreadMsg={jumpToActiveThreadMsg}
      onOpenExternalUrl={handleOpenExternalUrl}
      onSaveRemoteFile={handleSaveRemoteFile}
      onForwardSingleMessage={(msg) => setForwardMessages([msg])}
      onEvictDrawerItemLocal={handleEvictDrawerItemLocal}
      onDeleteDrawerItemForMe={async (msg) => {
        await handleDeleteLocalMessage(msg);
        await refreshActiveThreadStorageUsage(msg.thread_id);
      }}
      leaveGroupTarget={leaveGroupTarget}
      leaveGroupSilent={leaveGroupSilent}
      leaveGroupBusy={leaveGroupBusy}
      leaveGroupError={leaveGroupError}
      onSetLeaveGroupSilent={setLeaveGroupSilent}
      onCloseLeaveGroupDialog={() => {
        setLeaveGroupTarget(null);
        setLeaveGroupError(null);
      }}
      onConfirmLeaveGroup={handleConfirmLeaveGroup}
      deleteForEveryoneOpen={Boolean(deleteForEveryoneTarget)}
      deleteForEveryoneBusy={deleteForEveryoneBusy}
      onCloseDeleteForEveryone={() => setDeleteForEveryoneTarget(null)}
      onConfirmDeleteForEveryone={handleConfirmDeleteForEveryone}
      deleteThreadTarget={deleteThreadTarget}
      deleteThreadBusy={deleteThreadBusy}
      deleteThreadError={deleteThreadError}
      onCloseDeleteThreadDialog={() => {
        setDeleteThreadTarget(null);
        setDeleteThreadError(null);
      }}
      onConfirmDeleteThreadHistory={handleConfirmDeleteThreadHistory}
    />
  );
}
