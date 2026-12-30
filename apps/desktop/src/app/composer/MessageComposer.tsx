import { bridge } from "../../bridge";
import { Composer } from "../../components/Composer";
import type { MemeStudioSession } from "../media/memeSession";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { TransfersModel } from "../media/useTransfers";
import type { OutboxModel } from "./useOutbox";
import type { ShareDialogsModel } from "./useShareDialogs";
import type { ScheduleStateModel } from "../schedule/useScheduleState";
import type { EditorsModel } from "../media/useEditors";
import type { CaptureStateModel } from "../capture/useCaptureState";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { PreferencesModel } from "../settings/usePreferences";
import type { ShortcutsModel } from "./useShortcuts";
import type { DraftsModel } from "./useDrafts";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { OverlayStateModel } from "../shell/useOverlayState";
import type { StagingModel } from "./useStaging";
import type { TypingModel } from "../conversation/useTyping";
import type { EditDraftModel } from "./useEditDraft";
import type { BuzzCooldownModel } from "../notifications/useBuzzCooldown";
import type { AlertsModel } from "../notifications/useAlerts";
import type { AssistantTasksModel } from "../ai/useAssistantTasks";
import type { GuidedTourModel } from "../guide/useGuidedTour";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { SendTextModel } from "./useSendText";
import type { SendLinkModel } from "./useSendLink";
import type { StickersModel } from "./useStickers";
import type { BulkActionsModel } from "../messages/useBulkActions";
import type { PermissionsModel } from "../groups/usePermissions";
import type { SharingModel } from "./useSharing";
import type { AttachmentDeliveryModel } from "./useAttachmentDelivery";
import type { VoiceMessagesModel } from "./useVoiceMessages";
import type { GifDeliveryModel } from "./useGifDelivery";
import type { ScreenshotActionsModel } from "../capture/useScreenshotActions";
import type { SendBuzzModel } from "../notifications/useSendBuzz";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  account: Pick<AccountModel, "myProfile">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "activeThread">;
  replies: Pick<RepliesModel,
    | "replyTo" | "setReplyTo" | "replyFocusSeq" | "activeThreadRootId" | "replyGraphRef"
  >;
  transfers: Pick<TransfersModel, "shareFileLimits" | "activeUploads">;
  outbox: Pick<OutboxModel, "composerTarget" | "composerTargetRef" | "composerAttachments">;
  shareDialogs: Pick<ShareDialogsModel,
    | "setCreateReminderOpen" | "setSendContactCardOpen" | "setSendBankAccountOpen"
    | "setLanShareModalOpen" | "setLanShareInitialMode" | "setLanShareInitialPaths"
    | "setCreatePollOpen"
  >;
  scheduleState: Pick<ScheduleStateModel, "setScheduledModalOpen" | "setScheduledInitialThreadId">;
  editors: Pick<EditorsModel, "setMemeStudio" | "memeStudioRef" | "setAiComposeModalState">;
  captureState: Pick<CaptureStateModel, "capturingScreen" | "captureHotkeys">;
  layoutState: Pick<LayoutStateModel, "setMainRtfModalOpen">;
  preferences: Pick<PreferencesModel,
    | "setSettingsOpen" | "setSettingsInitialTab" | "sendOnEnter" | "stickerSuggestEnabled"
  >;
  shortcuts: Pick<ShortcutsModel, "quickMessages" | "setQuickMessagesModalOpen">;
  drafts: Pick<DraftsModel, "draftsByThread">;
  languageTools: Pick<LanguageToolsModel,
    | "draftTranslateResumeSeq" | "handleOpenDraftAiTranslateSetup" | "setTranslateModalOpen"
  >;
  overlayState: OverlayStateModel;
  staging: Pick<StagingModel, "removeComposerAttachment" | "clearComposerAttachments">;
  typing: Pick<TypingModel, "sendTyping">;
  editDraft: EditDraftModel;
  buzzCooldown: Pick<BuzzCooldownModel, "buzzCooldownSec">;
  alerts: Pick<AlertsModel, "addPendingAttachments">;
  assistantTasks: Pick<AssistantTasksModel, "handleCancelUpload">;
  guidedTour: Pick<GuidedTourModel, "composerTourShowcase">;
  contactActions: Pick<ContactActionsModel, "aliasByUid">;
  sendText: Pick<SendTextModel, "handleSendText">;
  sendLink: Pick<SendLinkModel, "handleSendLink">;
  stickers: Pick<StickersModel, "handleSendSticker">;
  bulkActions: Pick<BulkActionsModel, "handleOpenStickerStore">;
  permissions: Pick<PermissionsModel, "canCreateGroupPoll" | "activeThreadHasLanPeer">;
  sharing: Pick<SharingModel, "handleQuickShareFromComposer" | "composerMentionMembers">;
  attachmentDelivery: AttachmentDeliveryModel;
  voiceMessages: VoiceMessagesModel;
  gifDelivery: Pick<GifDeliveryModel, "handleSendGif">;
  screenshotActions: Pick<ScreenshotActionsModel,
    | "handleCaptureScreenRegion" | "handleEditPendingImage"
  >;
  sendBuzz: SendBuzzModel;
}

export function MessageComposer({
  environment: { tRef },
  account: { myProfile },
  feedback: { showError },
  lockState: { effectiveLocked },
  inbox: { activeThread },
  replies: { replyTo, setReplyTo, replyFocusSeq, activeThreadRootId, replyGraphRef },
  transfers: { shareFileLimits, activeUploads },
  outbox: { composerTarget, composerTargetRef, composerAttachments },
  shareDialogs: {
    setCreateReminderOpen, setSendContactCardOpen, setSendBankAccountOpen, setLanShareModalOpen,
    setLanShareInitialMode, setLanShareInitialPaths, setCreatePollOpen,
  },
  scheduleState: { setScheduledModalOpen, setScheduledInitialThreadId },
  editors: { setMemeStudio, memeStudioRef, setAiComposeModalState },
  captureState: { capturingScreen, captureHotkeys },
  layoutState: { setMainRtfModalOpen },
  preferences: { setSettingsOpen, setSettingsInitialTab, sendOnEnter, stickerSuggestEnabled },
  shortcuts: { quickMessages, setQuickMessagesModalOpen },
  drafts: { draftsByThread },
  languageTools: {
    draftTranslateResumeSeq, handleOpenDraftAiTranslateSetup, setTranslateModalOpen,
  },
  overlayState: { hasBlockingOverlay },
  staging: { removeComposerAttachment, clearComposerAttachments },
  typing: { sendTyping },
  editDraft: { setDraftForThread },
  buzzCooldown: { buzzCooldownSec },
  alerts: { addPendingAttachments },
  assistantTasks: { handleCancelUpload },
  guidedTour: { composerTourShowcase },
  contactActions: { aliasByUid },
  sendText: { handleSendText },
  sendLink: { handleSendLink },
  stickers: { handleSendSticker },
  bulkActions: { handleOpenStickerStore },
  permissions: { canCreateGroupPoll, activeThreadHasLanPeer },
  sharing: { handleQuickShareFromComposer, composerMentionMembers },
  attachmentDelivery: { handleSendAttachment },
  voiceMessages: { handleSendVoice, draftTranslateConfig },
  gifDelivery: { handleSendGif },
  screenshotActions: { handleCaptureScreenRegion, handleEditPendingImage },
  sendBuzz: { buzzTarget, handleSendBuzz },
}: Inputs) {
  if (!activeThread) return null;
  return (
    <Composer
      threadKey={activeThread.id}
      replyTo={
        replyTo &&
        !replyTo.is_outgoing &&
        replyTo.sender_id &&
        aliasByUid.get(replyTo.sender_id)
          ? { ...replyTo, sender_name: aliasByUid.get(replyTo.sender_id)! }
          : replyTo
      }
      focusSignal={replyFocusSeq}
      draft={draftsByThread[activeThread.id] ?? ""}
      onDraftChange={(val, tid) => setDraftForThread(tid ?? activeThread.id, val)}
      pendingAttachments={composerAttachments}
      onAddPendingAttachments={addPendingAttachments}
      onRemovePendingAttachment={removeComposerAttachment}
      onClearPendingAttachments={clearComposerAttachments}
      shareFileLimits={shareFileLimits}
      activeUploads={activeUploads}
      onCancelUpload={handleCancelUpload}
      mentionMembers={composerMentionMembers}
      onSendSticker={handleSendSticker}
      onOpenStickerStore={handleOpenStickerStore}
      onSendGif={handleSendGif}
      onSendVoice={handleSendVoice}
      onCancelReply={() => setReplyTo(null)}
      onSendText={handleSendText}
      onSendLink={handleSendLink}
      onSendAttachment={(att, caption, album) =>
        composerTargetRef.current === composerTarget && !composerTarget.rootMsgId
          ? handleSendAttachment(att, caption, { threadId: composerTarget.threadId, album })
          : Promise.resolve(false)
      }
      onTypingActivity={
        sendTyping && activeThread.kind !== "cloud"
          ? () => void bridge.sendTyping(activeThread.id)
          : undefined
      }
      onBuzz={buzzTarget ? handleSendBuzz : undefined}
      onOpenReminder={
        activeThread.kind !== "cloud" ? () => setCreateReminderOpen(true) : undefined
      }
      onOpenContactCard={
        activeThread.kind !== "cloud" ? () => setSendContactCardOpen(true) : undefined
      }
      onOpenBankAccount={!effectiveLocked ? () => setSendBankAccountOpen(true) : undefined}
      onOpenAiCompose={
        !effectiveLocked
          ? (apply) =>
              setAiComposeModalState({
                view: "text",
                action: "draft",
                preset: "custom",
                recipientName: activeThread.kind === "direct" ? activeThread.title : "",
                targetName: activeThread.title || activeThread.id,
                targetThreadId: activeThread.id,
                accountUid: myProfile?.uid,
                apply,
              })
          : undefined
      }
      onOpenAiCardStudio={
        !effectiveLocked
          ? () =>
              setAiComposeModalState({
                view: "card",
                action: "send",
                preset: "birthday",
                recipientName: activeThread.kind === "direct" ? activeThread.title : "",
                targetName: activeThread.title || activeThread.id,
                targetThreadId: activeThread.id,
                accountUid: myProfile?.uid,
              })
          : undefined
      }
      onOpenLanShare={
        !effectiveLocked
          ? (initialPaths?: string[]) => {
              if (initialPaths && initialPaths.length > 0) {
                setLanShareInitialPaths(initialPaths);
                setLanShareInitialMode("send");
                setLanShareModalOpen(true);
                return;
              }
              void handleQuickShareFromComposer();
            }
          : undefined
      }
      peerOnSameLan={activeThreadHasLanPeer}
      onOpenPoll={
        canCreateGroupPoll ? () => setCreatePollOpen(true) : undefined
      }
      onOpenSchedule={() => {
        setScheduledInitialThreadId(activeThread.id);
        setScheduledModalOpen(true);
      }}
      quickMessages={quickMessages}
      onOpenQuickMessagesModal={() => setQuickMessagesModalOpen(true)}
      draftTranslateConfig={draftTranslateConfig}
      draftTranslateResumeSeq={draftTranslateResumeSeq}
      onOpenTranslateSettings={() => setTranslateModalOpen(true)}
      onOpenAiTranslateSetup={handleOpenDraftAiTranslateSetup}
      onOpenStorageSettings={() => {
        setSettingsInitialTab("storage");
        setSettingsOpen(true);
      }}
      onSendLibraryItem={async (libItem) => {
        if (!activeThread?.id || effectiveLocked) return;
        try {
          await bridge.mediaLibrarySendItem(activeThread.id, libItem.id, "");
        } catch (err) {
          showError(err);
        }
      }}
      onOpenMemeStudio={
        !effectiveLocked && composerTarget.accountUid
          ? () => {
              const title = activeThread?.title || composerTarget.threadId;
              const rootId = composerTarget.rootMsgId;
              const session: MemeStudioSession = {
                target: composerTarget,
                selection: {
                  kind: "text",
                  threadId: composerTarget.threadId,
                  msgId: "blank",
                  text: "",
                  rawText: "",
                },
                destination: rootId
                  ? tRef.current("replyThreadTitle", {
                      title,
                      count: replyGraphRef.current?.repliesByRoot[rootId]?.length ?? 0,
                    })
                  : title,
                source: { kind: "blank" },
              };
              memeStudioRef.current = session;
              setMemeStudio(session);
            }
          : undefined
      }
      onOpenAiSettings={() => {
        setSettingsInitialTab("ai");
        setSettingsOpen(true);
      }}
      buzzCooldownSec={buzzCooldownSec}
      sendOnEnter={sendOnEnter}
      stickerSuggestEnabled={stickerSuggestEnabled}
      hasBlockingOverlay={hasBlockingOverlay}
      isLocked={effectiveLocked}
      tourShowcase={composerTourShowcase}
      onRtfExpandedChange={setMainRtfModalOpen}
      globalPasteFallback={!activeThreadRootId && !effectiveLocked && !hasBlockingOverlay}
      onCaptureScreen={(opts) => void handleCaptureScreenRegion(opts)}
      capturingScreen={capturingScreen}
      captureHideHotkey={captureHotkeys.hide_hotkey}
      captureIncludeHotkey={captureHotkeys.include_hotkey}
      onEditPendingImage={(attId) => void handleEditPendingImage(attId)}
      onError={showError}
    />
  );
}
