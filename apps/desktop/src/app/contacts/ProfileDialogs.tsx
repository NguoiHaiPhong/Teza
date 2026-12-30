import { Suspense } from "react";
import { EditAliasModal } from "../../components/EditAliasModal";
import { EditGroupNameModal } from "../../components/EditGroupNameModal";
import { QuickMessagesModal, StickerStoreModal, UserProfileModal } from "../shell/lazyWindows";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { PeopleModel } from "./usePeople";
import type { ShortcutsModel } from "../composer/useShortcuts";
import type { TezaPeersModel } from "../presence/useTezaPeers";
import type { AlertsModel } from "../notifications/useAlerts";
import type { DirectorySyncModel } from "../presence/useDirectorySync";
import type { QuickMessagesModel } from "../settings/useQuickMessages";
import type { OwnProfileModel } from "./useOwnProfile";
import type { QuickInsertModel } from "../composer/useQuickInsert";
import type { LightboxModel } from "../media/useLightbox";
import type { DirectChatModel } from "./useDirectChat";
import type { StickersModel } from "../composer/useStickers";
import type { ContactAliasesModel } from "./useContactAliases";
import type { GroupCreationModel } from "../groups/useGroupCreation";
import type { GroupAdministrationModel } from "../groups/useGroupAdministration";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "activeThread">;
  people: Pick<PeopleModel,
    | "aliasSaving" | "aliasModalTarget" | "setAliasModalTarget" | "groupRenameModalSaving"
    | "groupRenameModalTarget" | "setGroupRenameModalTarget" | "profileUid" | "setProfileUid"
    | "profileInitial" | "setProfileInitial"
  >;
  shortcuts: Pick<ShortcutsModel,
    | "quickMessages" | "setQuickMessages" | "quickMessagesLoading" | "quickMessagesModalOpen"
    | "setQuickMessagesModalOpen" | "setStickerStoreOpen" | "stickerStoreOpen"
    | "setStickerStoreInitialCateId" | "stickerStoreInitialCateId"
  >;
  tezaPeers: Pick<TezaPeersModel, "getTezaPeerStatus">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  directorySync: Pick<DirectorySyncModel, "handleRelationshipChanged">;
  quickMessages: QuickMessagesModel;
  ownProfile: OwnProfileModel;
  quickInsert: Pick<QuickInsertModel, "handleInsertQuickMessageFromModal">;
  lightbox: Pick<LightboxModel, "openLightboxForUrl">;
  directChat: Pick<DirectChatModel, "handleStartChatFromProfile">;
  stickers: Pick<StickersModel, "handleSendSticker">;
  contactAliases: Pick<ContactAliasesModel, "handleSaveAliasForUid" | "handleAliasUpdatedExternal">;
  groupCreation: Pick<GroupCreationModel, "handleOpenMutualGroup">;
  groupAdministration: Pick<GroupAdministrationModel, "handleSaveGroupNameModal">;
}

export function ProfileDialogs({
  feedback: { showError },
  lockState: { effectiveLocked },
  inbox: { activeThread },
  people: {
    aliasSaving, aliasModalTarget, setAliasModalTarget, groupRenameModalSaving,
    groupRenameModalTarget, setGroupRenameModalTarget, profileUid, setProfileUid, profileInitial,
    setProfileInitial,
  },
  shortcuts: {
    quickMessages, setQuickMessages, quickMessagesLoading, quickMessagesModalOpen,
    setQuickMessagesModalOpen, setStickerStoreOpen, stickerStoreOpen, setStickerStoreInitialCateId,
    stickerStoreInitialCateId,
  },
  tezaPeers: { getTezaPeerStatus },
  alerts: { showSocialNotice },
  directorySync: { handleRelationshipChanged },
  quickMessages: { refreshQuickMessages },
  ownProfile: { handleSelfProfileUpdated },
  quickInsert: { handleInsertQuickMessageFromModal },
  lightbox: { openLightboxForUrl },
  directChat: { handleStartChatFromProfile },
  stickers: { handleSendSticker },
  contactAliases: { handleSaveAliasForUid, handleAliasUpdatedExternal },
  groupCreation: { handleOpenMutualGroup },
  groupAdministration: { handleSaveGroupNameModal },
}: Inputs) {
  return (
    <>
      {quickMessagesModalOpen && (
        <Suspense fallback={null}>
          <QuickMessagesModal
            open={quickMessagesModalOpen}
            isLocked={effectiveLocked}
            items={quickMessages}
            loading={quickMessagesLoading}
            onRefresh={refreshQuickMessages}
            onItemsChange={setQuickMessages}
            onSelectInsert={activeThread ? handleInsertQuickMessageFromModal : undefined}
            onClose={() => setQuickMessagesModalOpen(false)}
          />
        </Suspense>
      )}

      {stickerStoreOpen && !effectiveLocked && (
        <Suspense fallback={null}>
          <StickerStoreModal
            open={stickerStoreOpen}
            initialCateId={stickerStoreInitialCateId}
            onClose={() => {
              setStickerStoreOpen(false);
              setStickerStoreInitialCateId(null);
            }}
            onSendSticker={
              activeThread ? (sticker) => void handleSendSticker(sticker) : undefined
            }
            onShowNotice={showSocialNotice}
            onError={showError}
          />
        </Suspense>
      )}

      {profileUid && (
        <Suspense fallback={null}>
          <UserProfileModal
            userId={profileUid}
            isLocked={effectiveLocked}
            initialProfile={profileInitial}
            tezaStatus={getTezaPeerStatus(profileUid)}
            onClose={() => {
              setProfileUid(null);
              setProfileInitial(null);
            }}
            onOpenImage={openLightboxForUrl}
            onOpenGroup={handleOpenMutualGroup}
            onStartChat={handleStartChatFromProfile}
            onRelationshipChanged={handleRelationshipChanged}
            onProfileUpdated={handleSelfProfileUpdated}
            onAliasUpdated={handleAliasUpdatedExternal}
          />
        </Suspense>
      )}

      <EditAliasModal
        target={aliasModalTarget}
        busy={aliasSaving}
        onClose={() => setAliasModalTarget(null)}
        onSave={handleSaveAliasForUid}
      />

      <EditGroupNameModal
        target={groupRenameModalTarget}
        busy={groupRenameModalSaving}
        onClose={() => setGroupRenameModalTarget(null)}
        onSave={handleSaveGroupNameModal}
      />
    </>
  );
}
