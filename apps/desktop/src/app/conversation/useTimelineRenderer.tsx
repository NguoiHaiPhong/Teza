import { useCallback } from "react";
import { matchBlockedStickerRule } from "../../utils/blockedStickers";
import { formatDayLabel, withPinActivityPreview } from "../../utils/threadState";
import { formatDisplayNameWithOriginal } from "../../utils/contactsHelpers";
import { AiUnreadSummaryButton } from "../../components/AiSummarySlot";
import { MessageBubble } from "../../components/MessageBubble";
import { PhotoAlbumBubble } from "../../components/PhotoAlbumBubble";
import { type TimelineEntryMeta } from "../../components/VirtualizedTimelineRows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "./useInbox";
import type { TransfersModel } from "../media/useTransfers";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { ViewportModel } from "./useViewport";
import type { PreferencesModel } from "../settings/usePreferences";
import type { AssistantModel } from "../ai/useAssistant";
import type { MessageQueryModel } from "../search/useMessageQuery";
import type { RelayStateModel } from "../session/useRelayState";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { EditDraftModel } from "../composer/useEditDraft";
import type { AlertsModel } from "../notifications/useAlerts";
import type { CallActionsModel } from "../calls/useCallActions";
import type { AssistantTasksModel } from "../ai/useAssistantTasks";
import type { SpeechModel } from "./useSpeech";
import type { MessageNavigationModel } from "./useMessageNavigation";
import type { ConversationStatusModel } from "./useConversationStatus";
import type { SearchConversationModel } from "../search/useSearchConversation";
import type { DateNavigationModel } from "./useDateNavigation";
import type { ShareToMiniAppModel } from "../miniapps/useShareToMiniApp";
import type { MiniAppNavigationModel } from "../miniapps/useMiniAppNavigation";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { RetrySendModel } from "../composer/useRetrySend";
import type { FileActionsModel } from "../media/useFileActions";
import type { LightboxModel } from "../media/useLightbox";
import type { ReactionsModel } from "../messages/useReactions";
import type { MessageActionsModel } from "../messages/useMessageActions";
import type { DirectChatModel } from "../contacts/useDirectChat";
import type { StickersModel } from "../composer/useStickers";
import type { SelectionModel } from "../messages/useSelection";
import type { PollActionsModel } from "../messages/usePollActions";
import type { PermissionsModel } from "../groups/usePermissions";
import type { MentionsModel } from "./useMentions";
import type { TimelineLayoutModel } from "./useTimelineLayout";
import type { MemeActionsModel } from "../media/useMemeActions";
import type { ReplyThreadsModel } from "../composer/useReplyThreads";
import type { GroupSettingsModel } from "../groups/useGroupSettings";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang" | "t">;
  account: Pick<AccountModel, "connStatus" | "myProfile">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "activeThread">;
  transfers: Pick<TransfersModel, "shareFileLimits" | "activeAttachmentUploadIds">;
  shareDialogs: Pick<ShareDialogsModel, "setQuickVietQrTransfer">;
  actionsState: Pick<ActionsStateModel, "selectMode" | "selectedMsgIds">;
  viewport: Pick<ViewportModel, "unreadDividerCount">;
  preferences: Pick<PreferencesModel, "blockedStickersCfg" | "recalledDisplayMode">;
  assistant: Pick<AssistantModel, "aiConfig">;
  messageQuery: Pick<MessageQueryModel, "inChatSearchOpen" | "inChatSearchQuery">;
  relayState: Pick<RelayStateModel, "relayCfg">;
  languageTools: Pick<LanguageToolsModel,
    | "activeThreadLang" | "handleTranslateSingle" | "translationsByMsg"
  >;
  editDraft: Pick<EditDraftModel, "handleReplyMessage">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  callActions: Pick<CallActionsModel, "handleStartVoiceCall">;
  assistantTasks: Pick<AssistantTasksModel, "handleSummarizeUnread">;
  speech: SpeechModel;
  messageNavigation: Pick<MessageNavigationModel, "highlightedId" | "handleJumpToMsgVoid">;
  conversationStatus: Pick<ConversationStatusModel, "activeCallCheck">;
  searchConversation: Pick<SearchConversationModel, "inChatActiveMatchId">;
  dateNavigation: Pick<DateNavigationModel, "openDatePickerForTs">;
  shareToMiniApp: ShareToMiniAppModel;
  miniAppNavigation: Pick<MiniAppNavigationModel, "handleOpenMiniAppFromCard">;
  contactActions: Pick<ContactActionsModel,
    | "handleOpenProfileModal" | "handleLookupContactCardPhone" | "aliasByUid"
    | "avatarByUserId" | "contactCardCandidates" | "handleForwardSingle"
    | "handleHideTranslation"
  >;
  retrySend: RetrySendModel;
  fileActions: FileActionsModel;
  lightbox: Pick<LightboxModel, "openLightboxForUrl" | "handleOpenMediaVideoPip">;
  reactions: ReactionsModel;
  messageActions: Pick<MessageActionsModel,
    | "handleRecallMessage" | "handleDeleteLocalMessage" | "handleDeleteForEveryone"
    | "handleTogglePinMessage" | "handleBlockSticker" | "handleUnblockSticker"
  >;
  directChat: Pick<DirectChatModel, "handleOpenContactCardChat">;
  stickers: Pick<StickersModel, "handleOpenStickerPack">;
  selection: Pick<SelectionModel, "handleToggleSelectMsg" | "handleStartSelect">;
  pollActions: PollActionsModel;
  permissions: Pick<PermissionsModel, "canManageActivePolls" | "canPinInActiveThread">;
  mentions: Pick<MentionsModel, "messageMentionCandidates">;
  timelineLayout: Pick<TimelineLayoutModel, "replyGraph">;
  memeActions: Pick<MemeActionsModel, "handleOpenMeme">;
  replyThreads: Pick<ReplyThreadsModel, "handleOpenReplyThread">;
  groupSettings: Pick<GroupSettingsModel, "handleReminderRsvp">;
}

export function useTimelineRenderer({
  environment: { lang, t },
  account: { connStatus, myProfile },
  feedback: { showError },
  inbox: { activeThread },
  transfers: { shareFileLimits, activeAttachmentUploadIds },
  shareDialogs: { setQuickVietQrTransfer },
  actionsState: { selectMode, selectedMsgIds },
  viewport: { unreadDividerCount },
  preferences: { blockedStickersCfg, recalledDisplayMode },
  assistant: { aiConfig },
  messageQuery: { inChatSearchOpen, inChatSearchQuery },
  relayState: { relayCfg },
  languageTools: { activeThreadLang, handleTranslateSingle, translationsByMsg },
  editDraft: { handleReplyMessage },
  alerts: { showSocialNotice },
  callActions: { handleStartVoiceCall },
  assistantTasks: { handleSummarizeUnread },
  speech: { handleSpeakMessage },
  messageNavigation: { highlightedId, handleJumpToMsgVoid },
  conversationStatus: { activeCallCheck },
  searchConversation: { inChatActiveMatchId },
  dateNavigation: { openDatePickerForTs },
  shareToMiniApp: { handleForwardMessageToMiniApp, handlePinMessageToBulletinBoard },
  miniAppNavigation: { handleOpenMiniAppFromCard },
  contactActions: {
    handleOpenProfileModal, handleLookupContactCardPhone, aliasByUid, avatarByUserId,
    contactCardCandidates, handleForwardSingle, handleHideTranslation,
  },
  retrySend: { handleDiscardFailedMessage, handleRetryFailedMessage },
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
  stickers: { handleOpenStickerPack },
  selection: { handleToggleSelectMsg, handleStartSelect },
  pollActions: { handleVotePoll, handleAddPollOption, handleLockPoll, handleRefreshPoll },
  permissions: { canManageActivePolls, canPinInActiveThread },
  mentions: { messageMentionCandidates },
  timelineLayout: { replyGraph },
  memeActions: { handleOpenMeme },
  replyThreads: { handleOpenReplyThread },
  groupSettings: { handleReminderRsvp },
}: Inputs) {
  const renderTimelineEntry = useCallback(
    (meta: TimelineEntryMeta) => {
      if (!activeThread) return null;
      const {
        entry,
        firstMsg,
        lastMsg,
        showDate,
        showUnread,
        groupedWithPrev,
        groupedWithNext,
        dayKeyStr,
      } = meta;

      const dateDividerEl = showDate ? (
        <div
          data-no-copy="true"
          data-date-anchor={dayKeyStr}
          data-date-ts={String(firstMsg.ts)}
          className="my-2.5 flex select-none justify-center"
        >
          <button
            type="button"
            onClick={() => openDatePickerForTs(firstMsg.ts)}
            title={t("jumpToDateTitle")}
            className="rounded-full px-3 py-0.5 text-xs font-medium shadow-xs transition hover:opacity-85"
            style={{ background: "var(--pill-bg)", color: "var(--pill-text)" }}
          >
            {formatDayLabel(firstMsg.ts, lang)}
          </button>
        </div>
      ) : null;

      const unreadDividerEl = showUnread ? (
        <div
          id="unread-divider"
          data-no-copy="true"
          className="my-3 flex select-none items-center gap-3 rounded-xl px-3 py-1.5"
          style={{ background: "var(--unread-band-bg)" }}
        >
          <div
            className="h-[2px] flex-1 rounded-full"
            style={{
              background: "linear-gradient(90deg, transparent, var(--unread-line))",
            }}
          />
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-[12.5px] font-bold tracking-[0.01em] shadow-sm"
            style={{
              background: "var(--unread-pill-bg)",
              color: "var(--unread-pill-text)",
              border: "1px solid var(--unread-pill-border)",
            }}
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ background: "currentColor" }}
            />
            <span>{t("unreadDivider", { count: unreadDividerCount })}</span>
          </span>
          {aiConfig?.enabled && !relayCfg?.enabled && (
            <AiUnreadSummaryButton
              threadId={activeThread.id}
              onSummarize={(tid) => void handleSummarizeUnread(tid)}
            />
          )}
          <div
            className="h-[2px] flex-1 rounded-full"
            style={{
              background: "linear-gradient(90deg, var(--unread-line), transparent)",
            }}
          />
        </div>
      ) : null;

      if (entry.kind === "album") {
        const albumHighlight =
          highlightedId && entry.messages.some((m) => m.msg_id === highlightedId)
            ? highlightedId
            : inChatActiveMatchId &&
                entry.messages.some((m) => m.msg_id === inChatActiveMatchId)
              ? inChatActiveMatchId
              : null;
        return (
          <>
            {dateDividerEl}
            {unreadDividerEl}
            <PhotoAlbumBubble
              messages={entry.messages}
              threadKind={activeThread.kind}
              groupedWithPrev={groupedWithPrev}
              groupedWithNext={groupedWithNext}
              highlightedMsgId={albumHighlight}
              isSeen={
                lastMsg.is_outgoing &&
                !lastMsg.is_recalled &&
                !lastMsg.send_status &&
                (activeThread.kind === "cloud" ||
                  (activeThread.peer_read_ts ?? 0) >= lastMsg.ts)
              }
              senderAvatar={avatarByUserId.get(firstMsg.sender_id)}
              currentUserId={myProfile?.uid}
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
              mentionMembers={messageMentionCandidates}
              contactCardCandidates={contactCardCandidates}
              aliasByUid={aliasByUid}
              selectMode={selectMode}
              selectedMsgIds={selectedMsgIds}
              timeUndoMsgSecs={shareFileLimits.time_undomsg_secs}
              onToggleSelect={handleToggleSelectMsg}
              onStartSelect={handleStartSelect}
              onTogglePin={canPinInActiveThread ? handleTogglePinMessage : undefined}
              onReply={handleReplyMessage}
              onReact={handleReactMessage}
              onTapReaction={handleTapReaction}
              onRemoveReactions={handleRemoveReactions}
              onRecall={handleRecallMessage}
              onDeleteLocal={handleDeleteLocalMessage}
              onDeleteForEveryone={handleDeleteForEveryone}
              canDeleteForEveryone={activeThread.kind === "group" && canManageActivePolls}
              onOpenImage={openLightboxForUrl}
              onOpenProfile={handleOpenProfileModal}
              onForward={handleForwardSingle}
              onCreateMeme={handleOpenMeme}
              onSaveFile={handleSaveRemoteFile}
              onCopyError={showError}
            />
          </>
        );
      }

      const m = withPinActivityPreview(entry.msg, activeThread);
      return (
        <>
          {dateDividerEl}
          {unreadDividerEl}
          <MessageBubble
            msg={m}
            threadKind={activeThread.kind}
            groupedWithPrev={groupedWithPrev}
            groupedWithNext={groupedWithNext}
            highlighted={highlightedId === m.msg_id || inChatActiveMatchId === m.msg_id}
            isSeen={
              m.is_outgoing &&
              !m.is_recalled &&
              !m.send_status &&
              (activeThread.kind === "cloud" || (activeThread.peer_read_ts ?? 0) >= m.ts)
            }
            senderAvatar={avatarByUserId.get(m.sender_id)}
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
            translation={translationsByMsg[m.msg_id]}
            replaceWithTranslation={Boolean(activeThreadLang)}
            replyCount={replyGraph.repliesByRoot[m.msg_id]?.length ?? 0}
            quotedMessage={m.quote?.msg_id ? replyGraph.byId.get(m.quote.msg_id) ?? null : null}
            highlightQuery={inChatSearchOpen ? inChatSearchQuery : ""}
            selectMode={selectMode}
            selected={selectedMsgIds.has(m.msg_id)}
            onToggleSelect={handleToggleSelectMsg}
            onStartSelect={handleStartSelect}
            onTogglePin={canPinInActiveThread ? handleTogglePinMessage : undefined}
            onReply={handleReplyMessage}
            onReact={handleReactMessage}
            onTapReaction={handleTapReaction}
            onRemoveReactions={handleRemoveReactions}
            onRecall={handleRecallMessage}
            onDeleteLocal={handleDeleteLocalMessage}
            onDeleteForEveryone={handleDeleteForEveryone}
            canDeleteForEveryone={activeThread.kind === "group" && canManageActivePolls}
            timeUndoMsgSecs={shareFileLimits.time_undomsg_secs}
            onJumpToMsg={handleJumpToMsgVoid}
            onOpenImage={openLightboxForUrl}
            onOpenVideoPip={handleOpenMediaVideoPip}
            onOpenProfile={handleOpenProfileModal}
            onOpenContactCardChat={handleOpenContactCardChat}
            onLookupPhone={handleLookupContactCardPhone}
            contactCardCandidates={contactCardCandidates}
            mentionMembers={messageMentionCandidates}
            onForward={handleForwardSingle}
            onPinToBulletinBoard={handlePinMessageToBulletinBoard}
            onSendToMiniApp={handleForwardMessageToMiniApp}
            onOpenMiniAppCard={handleOpenMiniAppFromCard}
            onCreateMeme={handleOpenMeme}
            onTranslate={handleTranslateSingle}
            onSpeak={handleSpeakMessage}
            onHideTranslation={handleHideTranslation}
            onOpenThread={handleOpenReplyThread}
            onRetrySend={handleRetryFailedMessage}
            onDiscardFailed={handleDiscardFailedMessage}
            discardDisabled={activeAttachmentUploadIds.has(m.msg_id)}
            onSaveFile={handleSaveRemoteFile}
            onOpenSavedFile={handleOpenSavedMessageFile}
            onRevealSavedFile={handleRevealSavedMessageFile}
            onOpenExternal={handleOpenExternalUrl}
            onOpenGroupInviteLink={handleOpenGroupInviteLink}
            onReminderRsvp={handleReminderRsvp}
            onCopyError={showError}
            onShowNotice={showSocialNotice}
            onVotePoll={handleVotePoll}
            onAddPollOption={handleAddPollOption}
            onLockPoll={handleLockPoll}
            onRefreshPoll={handleRefreshPoll}
            currentUserId={myProfile?.uid}
            canManagePolls={canManageActivePolls}
            connectionStatus={connStatus}
            onStartVoiceCall={handleStartVoiceCall}
            callDisabledReason={activeCallCheck.disabledReason}
            blockedStickerRule={matchBlockedStickerRule(m, blockedStickersCfg.rules)}
            blockedStickerMode={blockedStickersCfg.mode}
            recalledDisplayMode={recalledDisplayMode}
            onBlockSticker={handleBlockSticker}
            onUnblockSticker={handleUnblockSticker}
            onOpenStickerPack={handleOpenStickerPack}
            aliasByUid={aliasByUid}
            onOpenQuickVietQr={setQuickVietQrTransfer}
          />
        </>
      );
    },
    [
      activeThread,
      handleOpenStickerPack,
      openDatePickerForTs,
      t,
      lang,
      unreadDividerCount,
      aiConfig?.enabled,
      relayCfg?.enabled,
      handleSummarizeUnread,
      highlightedId,
      inChatActiveMatchId,
      avatarByUserId,
      selectMode,
      selectedMsgIds,
      handleToggleSelectMsg,
      handleStartSelect,
      handleTogglePinMessage,
      handleReplyMessage,
      handleReactMessage,
      handleTapReaction,
      handleRemoveReactions,
      handleRecallMessage,
      handleDeleteLocalMessage,
      handleDeleteForEveryone,
      shareFileLimits.time_undomsg_secs,
      openLightboxForUrl,
      handleOpenProfileModal,
      handleForwardSingle,
      handleOpenMeme,
      handleOpenMiniAppFromCard,
      handleForwardMessageToMiniApp,
      handlePinMessageToBulletinBoard,
      handleSaveRemoteFile,
      handleOpenSavedMessageFile,
      handleRevealSavedMessageFile,
      showError,
      showSocialNotice,
      translationsByMsg,
      activeThreadLang,
      replyGraph.byId,
      replyGraph.repliesByRoot,
      inChatSearchOpen,
      inChatSearchQuery,
      handleJumpToMsgVoid,
      handleOpenMediaVideoPip,
      handleOpenContactCardChat,
      handleLookupContactCardPhone,
      contactCardCandidates,
      messageMentionCandidates,
      handleTranslateSingle,
      handleHideTranslation,
      handleOpenReplyThread,
      handleRetryFailedMessage,
      handleDiscardFailedMessage,
      activeAttachmentUploadIds,
      handleOpenExternalUrl,
      handleOpenGroupInviteLink,
      handleReminderRsvp,
      handleVotePoll,
      handleAddPollOption,
      handleLockPoll,
      handleRefreshPoll,
      myProfile?.uid,
      canManageActivePolls,
      canPinInActiveThread,
      connStatus,
      handleStartVoiceCall,
      activeCallCheck.disabledReason,
      blockedStickersCfg.rules,
      blockedStickersCfg.mode,
      recalledDisplayMode,
      handleBlockSticker,
      handleUnblockSticker,
      aliasByUid,
    ],
  );

  return {
    renderTimelineEntry,
  };
}

export type TimelineRendererModel = ReturnType<typeof useTimelineRenderer>;
