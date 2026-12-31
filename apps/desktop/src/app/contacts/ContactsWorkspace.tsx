import { Suspense } from "react";
import { ContactsView } from "../shell/lazyWindows";
import type { InboxModel } from "../conversation/useInbox";
import type { PeopleModel } from "./usePeople";
import type { MembershipModel } from "../groups/useMembership";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { OpenThreadModel } from "../conversation/useOpenThread";
import type { DirectChatModel } from "./useDirectChat";
import type { PermissionsModel } from "../groups/usePermissions";
import type { WorkspaceFallbackModel } from "../shell/useWorkspaceFallback";
import type { CallSurfacesModel } from "../calls/useCallSurfaces";

interface Inputs {
  inbox: Pick<InboxModel, "threads">;
  people: Pick<PeopleModel,
    | "setProfileUid" | "setProfileInitial" | "setFindUserOpen" | "setFindUserInitialPhone"
    | "setFriendRequestsOpen" | "pendingFriendRequestsCount" | "setPendingGroupInvitesCount"
    | "setContactsOpen"
  >;
  membership: Pick<MembershipModel,
    | "setCreateGroupOpen" | "setJoinGroupLinkOpen" | "setJoinGroupInitialLink"
  >;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps">;
  threadSync: Pick<ThreadSyncModel, "refreshThreadsSilently">;
  openThread: Pick<OpenThreadModel, "openThreadById">;
  directChat: Pick<DirectChatModel, "openDirectChatThread">;
  permissions: Pick<PermissionsModel, "effectiveOnlineByUid">;
  workspaceFallback: WorkspaceFallbackModel;
  callSurfaces: Pick<CallSurfacesModel, "fallbackInlineCallBar">;
}

export function ContactsWorkspace({
  inbox: { threads },
  people: {
    setProfileUid, setProfileInitial, setFindUserOpen, setFindUserInitialPhone,
    setFriendRequestsOpen, pendingFriendRequestsCount, setPendingGroupInvitesCount, setContactsOpen,
  },
  membership: { setCreateGroupOpen, setJoinGroupLinkOpen, setJoinGroupInitialLink },
  responsiveLayout: { leaveWebApps },
  threadSync: { refreshThreadsSilently },
  openThread: { openThreadById },
  directChat: { openDirectChatThread },
  permissions: { effectiveOnlineByUid },
  workspaceFallback: { webAppStageFallback },
  callSurfaces: { fallbackInlineCallBar },
}: Inputs) {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {fallbackInlineCallBar}
      <Suspense fallback={webAppStageFallback}>
        <ContactsView
        threads={threads}
        onlineByUid={effectiveOnlineByUid}
        pendingFriendRequestsCount={pendingFriendRequestsCount}
        onOpenChatWithUser={(uid, name, avatar) => {
          setContactsOpen(false);
          leaveWebApps();
          openDirectChatThread(uid, name || uid, avatar || "");
        }}
        onOpenThread={(threadId) => {
          setContactsOpen(false);
          openThreadById(threadId);
        }}
        onOpenProfile={(uid) => {
          setProfileInitial(null);
          setProfileUid(uid);
        }}
        onOpenFriendRequests={() => setFriendRequestsOpen(true)}
        onOpenFindUser={() => {
          setFindUserInitialPhone("");
          setFindUserOpen(true);
        }}
        onOpenCreateGroup={() => setCreateGroupOpen(true)}
        onOpenJoinGroupByLink={() => {
          setJoinGroupInitialLink("");
          setJoinGroupLinkOpen(true);
        }}
        onRefreshThreads={refreshThreadsSilently}
        onInvitesCountChanged={(count) => setPendingGroupInvitesCount(count)}
      />
      </Suspense>
    </div>
  );
}
