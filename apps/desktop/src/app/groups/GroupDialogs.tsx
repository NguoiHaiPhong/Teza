import { Suspense } from "react";
import { bridge } from "../../bridge";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import {
  AddGroupMembersModal, JoinGroupByLinkModal, CreateReminderModal, QuickSearchModal,
} from "../shell/lazyWindows";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SidebarStateModel } from "../sidebar/useSidebarState";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { MembershipModel } from "./useMembership";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { PreferencesModel } from "../settings/usePreferences";
import type { ScrollControlsModel } from "../conversation/useScrollControls";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { OpenResultModel } from "../search/useOpenResult";
import type { ThreadFiltersModel } from "../sidebar/useThreadFilters";
import type { HiddenChatsModel } from "../security/useHiddenChats";
import type { StorageCleanupModel } from "../drawer/useStorageCleanup";
import type { PermissionsModel } from "./usePermissions";

interface Inputs {
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "threads" | "setThreads" | "setMessages" | "activeThread">;
  sidebarState: Pick<SidebarStateModel, "quickSearchOpen" | "setQuickSearchOpen">;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  people: Pick<PeopleModel, "setFindUserOpen" | "setFindUserInitialPhone" | "setContactsOpen">;
  membership: Pick<MembershipModel,
    | "joinGroupLinkOpen" | "setJoinGroupLinkOpen" | "joinGroupInitialLink"
    | "setBoardRefreshTick" | "addMembersOpen" | "setAddMembersOpen"
  >;
  shareDialogs: Pick<ShareDialogsModel, "createReminderOpen" | "setCreateReminderOpen">;
  preferences: Pick<PreferencesModel, "recalledDisplayMode">;
  scrollControls: Pick<ScrollControlsModel, "snapScrollToBottom">;
  threadSync: Pick<ThreadSyncModel, "refreshThreadsSilently">;
  openThread: Pick<OpenThreadModel, "openThreadById">;
  openResult: OpenResultModel;
  threadFilters: Pick<ThreadFiltersModel, "nonHiddenThreads">;
  hiddenChats: Pick<HiddenChatsModel, "handleRequestOpenHiddenThread">;
  storageCleanup: Pick<StorageCleanupModel, "activeThreadDetails">;
  permissions: Pick<PermissionsModel, "activeMentionMembers">;
}

export function GroupDialogs({
  lockState: { effectiveLocked },
  inbox: { threads, setThreads, setMessages, activeThread },
  sidebarState: { quickSearchOpen, setQuickSearchOpen },
  details: { setDetailsRefreshTick },
  people: { setFindUserOpen, setFindUserInitialPhone, setContactsOpen },
  membership: {
    joinGroupLinkOpen, setJoinGroupLinkOpen, joinGroupInitialLink, setBoardRefreshTick,
    addMembersOpen, setAddMembersOpen,
  },
  shareDialogs: { createReminderOpen, setCreateReminderOpen },
  preferences: { recalledDisplayMode },
  scrollControls: { snapScrollToBottom },
  threadSync: { refreshThreadsSilently },
  openThread: { openThreadById },
  openResult: { handleSelectSearchResult },
  threadFilters: { nonHiddenThreads },
  hiddenChats: { handleRequestOpenHiddenThread },
  storageCleanup: { activeThreadDetails },
  permissions: { activeMentionMembers },
}: Inputs) {
  return (
    <>
      {quickSearchOpen && (
        <Suspense fallback={null}>
          <QuickSearchModal
            open={quickSearchOpen}
            isLocked={effectiveLocked}
            threads={threads}
            recalledDisplayMode={recalledDisplayMode}
            onClose={() => setQuickSearchOpen(false)}
            onSelectMessage={(hit) => void handleSelectSearchResult(hit)}
            onSelectThread={(threadId) => openThreadById(threadId)}
            onRequestUnlockHiddenThread={handleRequestOpenHiddenThread}
            onFindPhone={(phone) => {
              setFindUserInitialPhone(phone);
              setFindUserOpen(true);
            }}
          />
        </Suspense>
      )}

      {activeThread && activeThread.kind === "group" && addMembersOpen && (
        <Suspense fallback={null}>
          <AddGroupMembersModal
            open={addMembersOpen}
            isLocked={effectiveLocked}
            threadId={activeThread.id}
            groupTitle={activeThread.title}
            threads={nonHiddenThreads}
            existingMemberIds={(activeThreadDetails?.members ?? activeMentionMembers).map((m) => m.id)}
            onClose={() => setAddMembersOpen(false)}
            onAdded={(res) => {
              if (res.added.length > 0) {
                setDetailsRefreshTick((n) => n + 1);
              }
            }}
          />
        </Suspense>
      )}

      {activeThread && createReminderOpen && (
        <Suspense fallback={null}>
          <CreateReminderModal
            open={createReminderOpen}
            isLocked={effectiveLocked}
            threadTitle={activeThread.title}
            onClose={() => setCreateReminderOpen(false)}
            onSubmit={async (title, startTimeMs, repeat) => {
              const msg = await bridge.createReminder(
                activeThread.id,
                title,
                startTimeMs,
                repeat,
              );
              setMessages((prev) => upsertMsg(prev, msg));
              setThreads((prev) => bumpThreadList(prev, msg, false));
              setBoardRefreshTick((n) => n + 1);
              snapScrollToBottom();
            }}
          />
        </Suspense>
      )}

      {joinGroupLinkOpen && (
        <Suspense fallback={null}>
          <JoinGroupByLinkModal
            open={joinGroupLinkOpen}
            initialLink={joinGroupInitialLink}
            isLocked={effectiveLocked}
            onClose={() => setJoinGroupLinkOpen(false)}
            onJoined={() => {
              void refreshThreadsSilently();
            }}
            onOpenGroup={(gid) => {
              setContactsOpen(false);
              openThreadById(gid);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
