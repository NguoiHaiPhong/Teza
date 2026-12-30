import { Suspense } from "react";
import { formatDisplayNameWithOriginal } from "../../utils/contactsHelpers";
import { ReplyThreadPanel } from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "./useInbox";
import type { RepliesModel } from "./useReplies";
import type { TransfersModel } from "../media/useTransfers";
import type { OutboxModel } from "../composer/useOutbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { CaptureStateModel } from "../capture/useCaptureState";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { ShortcutsModel } from "../composer/useShortcuts";
import type { DraftsModel } from "../composer/useDrafts";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { OverlayStateModel } from "../shell/useOverlayState";
import type { StagingModel } from "../composer/useStaging";
import type { EditDraftModel } from "../composer/useEditDraft";
import type { BuzzCooldownModel } from "../notifications/useBuzzCooldown";
import type { AlertsModel } from "../notifications/useAlerts";
import type { CallActionsModel } from "../calls/useCallActions";
import type { AssistantTasksModel } from "../ai/useAssistantTasks";
import type { SpeechModel } from "./useSpeech";
import type { MessageNavigationModel } from "./useMessageNavigation";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { SendLinkModel } from "../composer/useSendLink";
import type { RetrySendModel } from "../composer/useRetrySend";
import type { FileActionsModel } from "../media/useFileActions";
import type { LightboxModel } from "../media/useLightbox";
import type { ReactionsModel } from "../messages/useReactions";
import type { MessageActionsModel } from "../messages/useMessageActions";
import type { DirectChatModel } from "../contacts/useDirectChat";
import type { StickersModel } from "../composer/useStickers";
import type { BulkActionsModel } from "../messages/useBulkActions";
import type { PollActionsModel } from "../messages/usePollActions";
import type { PermissionsModel } from "../groups/usePermissions";
import type { SharingModel } from "../composer/useSharing";
import type { MentionsModel } from "./useMentions";
import type { TimelineLayoutModel } from "./useTimelineLayout";
import type { TimelineSelectionModel } from "./useTimelineSelection";
import type { MemeActionsModel } from "../media/useMemeActions";
import type { VoiceMessagesModel } from "../composer/useVoiceMessages";
import type { GifDeliveryModel } from "../composer/useGifDelivery";
import type { ScreenshotActionsModel } from "../capture/useScreenshotActions";
import type { GroupSettingsModel } from "../groups/useGroupSettings";
import type { ThreadAttachmentsModel } from "../composer/useThreadAttachments";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  account: Pick<AccountModel, "myProfile">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "activeThread">;
  replies: Pick<RepliesModel, "setActiveThreadRootId">;
  transfers: Pick<TransfersModel, "shareFileLimits" | "activeUploads" | "activeAttachmentUploadIds">;
  outbox: Pick<OutboxModel, "composerAttachments">;
  details: Pick<DetailsModel, "drawerOpen" | "setDrawerOpen">;
  people: Pick<PeopleModel, "setProfileUid">;
  shareDialogs: Pick<ShareDialogsModel, "setQuickVietQrTransfer" | "setForwardMessages">;
  captureState: Pick<CaptureStateModel, "capturingScreen" | "captureHotkeys">;
  layoutState: Pick<LayoutStateModel, "setThreadRtfModalOpen">;
  preferences: Pick<PreferencesModel,
    | "setSettingsOpen" | "setSettingsInitialTab" | "blockedStickersCfg"
    | "recalledDisplayMode" | "sendOnEnter" | "stickerSuggestEnabled"
  >;
  shortcuts: Pick<ShortcutsModel, "quickMessages">;
  drafts: Pick<DraftsModel, "draftsByThread">;
  languageTools: Pick<LanguageToolsModel,
    | "activeThreadLang" | "draftTranslateResumeSeq" | "handleOpenDraftAiTranslateSetup"
    | "handleTranslateSingle" | "setTranslateModalOpen" | "setTranslationsByMsg"
    | "translationsByMsg"
  >;
  overlayState: OverlayStateModel;
  staging: Pick<StagingModel, "removeComposerAttachment" | "clearComposerAttachments">;
  editDraft: EditDraftModel;
  buzzCooldown: Pick<BuzzCooldownModel, "buzzCooldownSec">;
  alerts: Pick<AlertsModel, "addPendingAttachments" | "showSocialNotice">;
  callActions: Pick<CallActionsModel, "handleStartVoiceCall">;
  assistantTasks: Pick<AssistantTasksModel, "handleCancelUpload">;
  speech: SpeechModel;
  messageNavigation: Pick<MessageNavigationModel, "deferJump">;
  contactActions: Pick<ContactActionsModel,
    | "handleLookupContactCardPhone" | "aliasByUid" | "avatarByUserId"
    | "contactCardCandidates"
  >;
  sendLink: SendLinkModel;
  retrySend: RetrySendModel;
  fileActions: FileActionsModel;
  lightbox: Pick<LightboxModel, "openLightboxForUrl" | "handleOpenMediaVideoPip">;
  reactions: ReactionsModel;
  messageActions: Pick<MessageActionsModel,
    | "handleRecallMessage" | "handleDeleteLocalMessage" | "handleDeleteForEveryone"
    | "handleTogglePinMessage" | "handleBlockSticker" | "handleUnblockSticker"
  >;
  directChat: Pick<DirectChatModel, "handleOpenContactCardChat">;
  stickers: StickersModel;
  bulkActions: Pick<BulkActionsModel, "handleOpenStickerStore" | "handleOpenStickerPack">;
  pollActions: PollActionsModel;
  permissions: Pick<PermissionsModel,
    | "canManageActivePolls" | "isGroupSendLocked" | "canPinInActiveThread"
  >;
  sharing: Pick<SharingModel, "composerMentionMembers">;
  mentions: Pick<MentionsModel, "messageMentionCandidates">;
  timelineLayout: Pick<TimelineLayoutModel, "replyGraph">;
  timelineSelection: Pick<TimelineSelectionModel, "activeThreadRootMsg">;
  memeActions: Pick<MemeActionsModel, "handleOpenMeme">;
  voiceMessages: VoiceMessagesModel;
  gifDelivery: Pick<GifDeliveryModel, "handleSendGif">;
  screenshotActions: Pick<ScreenshotActionsModel,
    | "handleCaptureScreenRegion" | "handleEditPendingImage"
  >;
  groupSettings: Pick<GroupSettingsModel, "handleReminderRsvp">;
  threadAttachments: ThreadAttachmentsModel;
}

export function ReplyWorkspace({
  environment: { t },
  account: { myProfile },
  feedback: { showError },
  lockState: { effectiveLocked },
  inbox: { activeThread },
  replies: { setActiveThreadRootId },
  transfers: { shareFileLimits, activeUploads, activeAttachmentUploadIds },
  outbox: { composerAttachments },
  details: { drawerOpen, setDrawerOpen },
  people: { setProfileUid },
  shareDialogs: { setQuickVietQrTransfer, setForwardMessages },
  captureState: { capturingScreen, captureHotkeys },
  layoutState: { setThreadRtfModalOpen },
  preferences: {
    setSettingsOpen, setSettingsInitialTab, blockedStickersCfg, recalledDisplayMode, sendOnEnter,
    stickerSuggestEnabled,
  },
  shortcuts: { quickMessages },
  drafts: { draftsByThread },
  languageTools: {
    activeThreadLang, draftTranslateResumeSeq, handleOpenDraftAiTranslateSetup,
    handleTranslateSingle, setTranslateModalOpen, setTranslationsByMsg, translationsByMsg,
  },
  overlayState: { hasBlockingOverlay },
  staging: { removeComposerAttachment, clearComposerAttachments },
  editDraft: { setDraftForThread },
  buzzCooldown: { buzzCooldownSec },
  alerts: { addPendingAttachments, showSocialNotice },
  callActions: { handleStartVoiceCall },
  assistantTasks: { handleCancelUpload },
  speech: { handleSpeakMessage },
  messageNavigation: { deferJump },
  contactActions: {
    handleLookupContactCardPhone, aliasByUid, avatarByUserId, contactCardCandidates,
  },
  sendLink: { handleSendLink, handleSendThreadReply, handleDiscardFailedMessage },
  retrySend: { handleRetryFailedMessage },
  fileActions: {
    handleSaveRemoteFile, handleOpenSavedMessageFile, handleRevealSavedMessageFile,
    handleOpenGroupInviteLink, handleOpenExternalUrl,
  },
  lightbox: { openLightboxForUrl, handleOpenMediaVideoPip },
  reactions: { handleReactMessage, handleTapReaction, handleRemoveReactions },
  messageActions: {
    handleRecallMessage, handleDeleteLocalMessage, handleDeleteForEveryone, handleTogglePinMessage,
    handleBlockSticker, handleUnblockSticker,
  },
  directChat: { handleOpenContactCardChat },
  stickers: { handleSendSticker, handleSendThreadSticker },
  bulkActions: { handleOpenStickerStore, handleOpenStickerPack },
  pollActions: { handleVotePoll, handleAddPollOption, handleLockPoll, handleRefreshPoll },
  permissions: { canManageActivePolls, isGroupSendLocked, canPinInActiveThread },
  sharing: { composerMentionMembers },
  mentions: { messageMentionCandidates },
  timelineLayout: { replyGraph },
  timelineSelection: { activeThreadRootMsg },
  memeActions: { handleOpenMeme },
  voiceMessages: { handleSendVoice, draftTranslateConfig },
  gifDelivery: { handleSendGif },
  screenshotActions: { handleCaptureScreenRegion, handleEditPendingImage },
  groupSettings: { handleReminderRsvp },
  threadAttachments: { handleSendThreadAttachment },
}: Inputs) {
  if (!activeThread || !activeThreadRootMsg) return null;
  return (
    <Suspense fallback={null}>
    <ReplyThreadPanel
      threadTitle={activeThread.title}
      rootMessage={activeThreadRootMsg}
      replies={replyGraph.repliesByRoot[activeThreadRootMsg.msg_id] ?? []}
      threadKind={activeThread.kind}
      peerReadTs={activeThread.peer_read_ts}
      draft={draftsByThread[`${activeThread.id}:thread:${activeThreadRootMsg.msg_id}`] ?? ""}
      onDraftChange={(val, key) =>
        setDraftForThread(
          key ?? `${activeThread.id}:thread:${activeThreadRootMsg.msg_id}`,
          val,
        )
      }
      globalPasteFallback={!effectiveLocked && !hasBlockingOverlay}
      isLocked={effectiveLocked}
      pendingAttachments={composerAttachments}
      onAddPendingAttachments={addPendingAttachments}
      onRemovePendingAttachment={removeComposerAttachment}
      onClearPendingAttachments={clearComposerAttachments}
      onCaptureScreen={(opts) => void handleCaptureScreenRegion(opts)}
      capturingScreen={capturingScreen}
      captureHideHotkey={captureHotkeys.hide_hotkey}
      captureIncludeHotkey={captureHotkeys.include_hotkey}
      onEditPendingImage={(attId) => void handleEditPendingImage(attId)}
      shareFileLimits={shareFileLimits}
      activeUploads={activeUploads}
      onCancelUpload={handleCancelUpload}
      draftTranslateConfig={draftTranslateConfig}
      draftTranslateResumeSeq={draftTranslateResumeSeq}
      onOpenTranslateSettings={() => setTranslateModalOpen(true)}
      onOpenAiTranslateSetup={handleOpenDraftAiTranslateSetup}
      onOpenAiSettings={() => {
        setSettingsInitialTab("ai");
        setSettingsOpen(true);
      }}
      translationsByMsg={translationsByMsg}
      replaceWithTranslation={Boolean(activeThreadLang)}
      drawerOpen={drawerOpen}
      onToggleDrawer={() => setDrawerOpen((v) => !v)}
      onClose={() => setActiveThreadRootId(null)}
      onJumpToMsgInMainChat={(msgId, hint) => {
        setActiveThreadRootId(null);
        deferJump(msgId, 60, hint);
      }}
      onSendThreadReply={handleSendThreadReply}
      onSendThreadAttachment={handleSendThreadAttachment}
      onSendVoice={handleSendVoice}
      quickMessages={quickMessages}
      onSendLink={handleSendLink}
      onBuzz={undefined}
      buzzCooldownSec={buzzCooldownSec}
      sendOnEnter={sendOnEnter}
      stickerSuggestEnabled={stickerSuggestEnabled}
      hasBlockingOverlay={hasBlockingOverlay}
      getSenderAvatar={(uid) => avatarByUserId.get(uid)}
      onSaveFile={handleSaveRemoteFile}
      onOpenSavedFile={handleOpenSavedMessageFile}
      onRevealSavedFile={handleRevealSavedMessageFile}
      onOpenExternal={handleOpenExternalUrl}
      onRetrySend={handleRetryFailedMessage}
      onDiscardFailed={handleDiscardFailedMessage}
      activeUploadIds={activeAttachmentUploadIds}
      currentUserId={myProfile?.uid}
      canManagePolls={canManageActivePolls}
      onReact={handleReactMessage}
      onTapReaction={handleTapReaction}
      onRemoveReactions={handleRemoveReactions}
      onRecall={handleRecallMessage}
      onDeleteLocal={handleDeleteLocalMessage}
      onDeleteForEveryone={handleDeleteForEveryone}
      canDeleteForEveryone={activeThread.kind === "group" && canManageActivePolls}
      timeUndoMsgSecs={shareFileLimits.time_undomsg_secs}
      onVotePoll={handleVotePoll}
      onAddPollOption={handleAddPollOption}
      onLockPoll={handleLockPoll}
      onRefreshPoll={handleRefreshPoll}
      onReminderRsvp={handleReminderRsvp}
      onOpenImage={openLightboxForUrl}
      onOpenVideoPip={handleOpenMediaVideoPip}
      onOpenProfile={(uid) => setProfileUid(uid)}
      onLookupPhone={handleLookupContactCardPhone}
      onShowNotice={showSocialNotice}
      onForward={(target) => setForwardMessages([target])}
      onCreateMeme={handleOpenMeme}
      onTranslate={handleTranslateSingle}
      onSpeak={handleSpeakMessage}
      onHideTranslation={(msgId) =>
        setTranslationsByMsg((prev) => {
          const next = { ...prev };
          delete next[msgId];
          return next;
        })
      }
      mentionMembers={composerMentionMembers}
      displayMentionMembers={messageMentionCandidates}
      onSendSticker={handleSendSticker}
      onSendThreadSticker={handleSendThreadSticker}
      onSendGif={handleSendGif}
      onTogglePin={canPinInActiveThread ? handleTogglePinMessage : undefined}
      blockedStickerRules={blockedStickersCfg.rules}
      blockedStickerMode={blockedStickersCfg.mode}
      recalledDisplayMode={recalledDisplayMode}
      onBlockSticker={handleBlockSticker}
      onRtfExpandedChange={setThreadRtfModalOpen}
      onUnblockSticker={handleUnblockSticker}
      aliasByUid={aliasByUid}
      peerId={activeThread.kind === "direct" ? activeThread.id : undefined}
      peerTitle={
        activeThread.kind === "direct"
          ? formatDisplayNameWithOriginal(
              activeThread.title,
              activeThread.alias,
              activeThread.original_name,
            ).primary || activeThread.title
          : undefined
      }
      peerAvatar={activeThread.kind === "direct" ? activeThread.avatar : undefined}
      contactCardCandidates={contactCardCandidates}
      onOpenContactCardChat={handleOpenContactCardChat}
      onOpenGroupInviteLink={handleOpenGroupInviteLink}
      onStartVoiceCall={(uid, name) => void handleStartVoiceCall(uid, name)}
      sendLockedReason={isGroupSendLocked ? t("groupSendLockedNotice") : null}
      onOpenQuickVietQr={setQuickVietQrTransfer}
      onOpenStickerPack={handleOpenStickerPack}
      onOpenStickerStore={handleOpenStickerStore}
      onError={showError}
    />
    </Suspense>
  );
}
