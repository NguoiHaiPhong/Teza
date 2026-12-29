import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Info, LocateFixed, MessagesSquare } from "lucide-react";
import { useI18n } from "../i18n";
import type { MemeSelection } from "../utils/memeDraft";
import type { QuoteJumpHint } from "../utils/quoteJump";
import type {
  GifItem,
  LinkPreviewDto,
  MessageDto,
  OutgoingMention,
  PendingAttachment,
  PhotoAlbumBundle,
  QuickMessageItemDto,
  ReminderRsvpListDto,
  ShareFileLimitsDto,
  StickerItem,
  TextStyleSpanDto,
  ThreadKind,
  ThreadMemberDto,
  UploadProgressEntry,
} from "../types";
import {
  matchBlockedStickerRule,
  type BlockedStickerDisplayMode,
  type BlockedStickerKind,
  type BlockedStickerRule,
} from "../utils/blockedStickers";
import {
  shouldIncludeRecalledInTimeline,
  type RecalledMessageDisplayMode,
} from "../utils/recalledDisplay";
import { extractCleanSelectionText } from "../utils/clipboard";
import type { MentionCandidate } from "../utils/mentions";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { formatTezaAppPreview } from "../utils/tezaAppMessage";
import type { DetectedBankTransfer } from "../utils/vietQr";
import { formatDayLabel } from "../utils/threadState";
import { Composer, type DraftTranslateConfig } from "./Composer";
import { MessageBubble, type MessageTranslationState } from "./MessageBubble";
import { RelayImage } from "./RelayImage";
import type { VoiceRecordingResult } from "./VoiceRecorderBar";

function dayKey(ts: number): string {
  const d = new Date(ts > 1e12 ? ts : ts * 1000);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

interface Props {
  threadTitle: string;
  rootMessage: MessageDto;
  replies: MessageDto[];
  threadKind: ThreadKind;
  peerReadTs?: number;
  pendingAttachments: PendingAttachment[];
  onAddPendingAttachments: (atts: PendingAttachment[]) => void;
  onRemovePendingAttachment: (index: number) => void;
  onClearPendingAttachments: () => void;
  onCaptureScreen?: (opts?: { hideWindow?: boolean }) => void;
  capturingScreen?: boolean;
  captureHideHotkey?: string;
  captureIncludeHotkey?: string;
  onEditPendingImage?: (attachmentId?: string) => void;
  shareFileLimits?: ShareFileLimitsDto;
  activeUploads?: UploadProgressEntry[];
  onCancelUpload?: (uploadId: string) => void;
  draftTranslateConfig?: DraftTranslateConfig;
  draftTranslateResumeSeq?: number;
  onOpenTranslateSettings?: () => void;
  onOpenAiTranslateSetup?: () => void;
  onOpenAiSettings?: () => void;
  draft?: string;
  onDraftChange?: (val: string, threadKey?: string) => void;
  globalPasteFallback?: boolean;
  isLocked?: boolean;
  translationsByMsg: Record<string, MessageTranslationState>;
  replaceWithTranslation: boolean;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  onClose: () => void;
  onJumpToMsgInMainChat: (msgId: string, hint?: QuoteJumpHint) => void;
  onSendThreadReply: (
    text: string,
    quoteTarget: MessageDto | null,
    mentions?: OutgoingMention[],
    urgency?: number,
    textStyles?: TextStyleSpanDto[],
  ) => Promise<boolean | void>;
  onSendThreadAttachment: (
    att: PendingAttachment,
    caption: string,
    rootMsgId: string,
    album?: PhotoAlbumBundle | null,
  ) => Promise<boolean>;
  onSendVoice?: (res: VoiceRecordingResult) => Promise<void>;
  quickMessages?: QuickMessageItemDto[];
  onSendLink?: (
    text: string,
    preview: LinkPreviewDto,
    mentions?: OutgoingMention[],
    urgency?: number,
    textStyles?: TextStyleSpanDto[],
  ) => Promise<boolean | void>;
  onBuzz?: () => Promise<void>;
  buzzCooldownSec: number;
  sendOnEnter?: boolean;
  stickerSuggestEnabled?: boolean;
  hasBlockingOverlay?: boolean;
  getSenderAvatar?: (senderId: string) => string | undefined;
  onSaveFile?: (url: string, name: string, opts?: { threadId?: string; msgId?: string }) => void;
  onOpenSavedFile?: (msg: MessageDto) => void;
  onRevealSavedFile?: (msg: MessageDto) => void;
  onOpenExternal?: (url: string) => void;
  onRetrySend?: (msg: MessageDto) => void;
  onDiscardFailed?: (msgId: string) => void;
  activeUploadIds?: ReadonlySet<string>;
  currentUserId?: string;
  canManagePolls?: boolean;
  onReact: (msg: MessageDto, emoji: string) => void;
  onTapReaction?: (msg: MessageDto, emoji: string) => void;
  onRemoveReactions?: (msg: MessageDto) => void;
  onRecall: (msg: MessageDto) => void;
  onDeleteLocal: (msg: MessageDto) => void;
  onDeleteForEveryone?: (msg: MessageDto) => void;
  canDeleteForEveryone?: boolean;
  timeUndoMsgSecs?: number;
  onVotePoll?: (
    msg: MessageDto,
    optionIds: number[],
  ) => Promise<boolean | string | void> | boolean | string | void;
  onAddPollOption?: (
    msg: MessageDto,
    optionText: string,
    votedOptionIds: number[],
  ) => Promise<boolean | string | void> | boolean | string | void;
  onLockPoll?: (
    msg: MessageDto,
  ) => Promise<boolean | string | void> | boolean | string | void;
  onRefreshPoll?: (
    msg: MessageDto,
    silent?: boolean,
  ) => Promise<boolean | string | void> | boolean | string | void;
  onReminderRsvp?: (
    msg: MessageDto,
    eventId: string,
    accept: boolean,
  ) => Promise<ReminderRsvpListDto | void>;
  onOpenImage: (url: string, title: string, opts?: { threadId?: string; msgId?: string }) => void;
  onOpenVideoPip?: (opts: {
    url: string;
    title: string;
    threadId?: string;
    msgId?: string;
    initialTime?: number;
    autoPlay?: boolean;
  }) => void;
  onOpenProfile: (userId: string) => void;
  onLookupPhone?: (phone: string) => void;
  onShowNotice?: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
  onForward: (msg: MessageDto) => void;
  onTranslate: (msg: MessageDto) => void;
  onSpeak?: (msg: MessageDto) => void;
  onCreateMeme?: (selection: MemeSelection) => void;
  onHideTranslation: (msgId: string) => void;
  mentionMembers?: ThreadMemberDto[];
  displayMentionMembers?: MentionCandidate[];
  onSendSticker?: (sticker: StickerItem) => Promise<void>;
  onSendThreadSticker?: (sticker: StickerItem, targetMsgId: string) => Promise<void>;
  onSendGif?: (gif: GifItem, opts?: { rootMsgId?: string }) => Promise<unknown>;
  onTogglePin?: (msg: MessageDto) => void;
  blockedStickerRules?: readonly BlockedStickerRule[];
  blockedStickerMode?: BlockedStickerDisplayMode;
  recalledDisplayMode?: RecalledMessageDisplayMode;
  onBlockSticker?: (
    msg: MessageDto,
    opts: { kind: BlockedStickerKind; global: boolean },
  ) => void;
  onUnblockSticker?: (ruleId: string) => void;
  onOpenStickerPack?: (cateId: number) => void;
  onOpenStickerStore?: (cateId?: number | null) => void;
  aliasByUid?: ReadonlyMap<string, string>;
  peerId?: string;
  peerTitle?: string;
  peerAvatar?: string;
  contactCardCandidates?: ReadonlyArray<{
    userId: string;
    displayName: string;
    avatar: string;
    phone?: string;
  }>;
  onOpenContactCardChat?: (contact: {
    userId: string;
    displayName: string;
    avatar?: string;
  }) => void;
  onOpenGroupInviteLink?: (url: string) => void;
  onStartVoiceCall?: (partnerId: string, partnerName?: string) => void;
  sendLockedReason?: string | null;
  onOpenQuickVietQr?: (transfer: DetectedBankTransfer) => void;
  onRtfExpandedChange?: (open: boolean) => void;
  onError: (err: unknown) => void;
}

export function ReplyThreadPanel({
  threadTitle,
  rootMessage,
  replies,
  threadKind,
  peerReadTs,
  pendingAttachments,
  onAddPendingAttachments,
  onRemovePendingAttachment,
  onClearPendingAttachments,
  onCaptureScreen,
  capturingScreen = false,
  captureHideHotkey,
  captureIncludeHotkey,
  onEditPendingImage,
  shareFileLimits,
  activeUploads,
  onCancelUpload,
  draftTranslateConfig,
  draftTranslateResumeSeq = 0,
  onOpenTranslateSettings,
  onOpenAiTranslateSetup,
  onOpenAiSettings,
  draft,
  onDraftChange,
  globalPasteFallback = true,
  isLocked = false,
  translationsByMsg,
  replaceWithTranslation,
  drawerOpen,
  onToggleDrawer,
  onClose,
  onJumpToMsgInMainChat,
  onSendThreadReply,
  onSendThreadAttachment,
  onSendVoice,
  quickMessages,
  onSendLink,
  onBuzz,
  buzzCooldownSec,
  sendOnEnter = true,
  stickerSuggestEnabled = true,
  hasBlockingOverlay = false,
  getSenderAvatar,
  onSaveFile,
  onOpenSavedFile,
  onRevealSavedFile,
  onOpenExternal,
  onRetrySend,
  onDiscardFailed,
  activeUploadIds,
  currentUserId,
  canManagePolls,
  onReact,
  onTapReaction,
  onRemoveReactions,
  onRecall,
  onDeleteLocal,
  onDeleteForEveryone,
  canDeleteForEveryone,
  timeUndoMsgSecs,
  onVotePoll,
  onAddPollOption,
  onLockPoll,
  onRefreshPoll,
  onReminderRsvp,
  onOpenImage,
  onOpenVideoPip,
  onOpenProfile,
  onForward,
  onTranslate,
  onSpeak,
  onCreateMeme,
  onHideTranslation,
  mentionMembers,
  displayMentionMembers,
  onSendSticker,
  onSendThreadSticker,
  onSendGif,
  onTogglePin,
  blockedStickerRules,
  blockedStickerMode = "collapse",
  recalledDisplayMode = "show",
  onBlockSticker,
  onUnblockSticker,
  onOpenStickerPack,
  onOpenStickerStore,
  aliasByUid,
  peerId,
  peerTitle,
  peerAvatar,
  contactCardCandidates,
  onOpenContactCardChat,
  onOpenGroupInviteLink,
  onStartVoiceCall,
  sendLockedReason = null,
  onOpenQuickVietQr,
  onRtfExpandedChange,
  onLookupPhone,
  onShowNotice,
  onError,
}: Props) {
  const { lang, t } = useI18n();
  const [replyTarget, setReplyTarget] = useState<MessageDto>(rootMessage);
  const [replyFocusSeq, setReplyFocusSeq] = useState(0);
  const [threadHighlightId, setThreadHighlightId] = useState<string | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const listBottomRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef(replies.length);
  const highlightTimerRef = useRef<number | null>(null);

  const resolveSenderDisplay = (m: MessageDto): string =>
    (!m.is_outgoing && m.sender_id ? aliasByUid?.get(m.sender_id)?.trim() : "") ||
    m.sender_name;

  const replyById = useMemo(() => {
    const map = new Map<string, MessageDto>();
    map.set(rootMessage.msg_id, rootMessage);
    for (const r of replies) {
      map.set(r.msg_id, r);
    }
    return map;
  }, [rootMessage, replies]);

  const visibleReplies = useMemo(() => {
    const hideBlocked =
      blockedStickerMode === "hide" &&
      Boolean(blockedStickerRules && blockedStickerRules.length > 0);
    if (!hideBlocked && recalledDisplayMode !== "hide") {
      return replies;
    }
    return replies.filter((m) => {
      if (!shouldIncludeRecalledInTimeline(m, recalledDisplayMode)) return false;
      if (!hideBlocked) return true;
      return (
        m.is_outgoing ||
        m.is_recalled ||
        matchBlockedStickerRule(m, blockedStickerRules!) === null
      );
    });
  }, [replies, blockedStickerMode, blockedStickerRules, recalledDisplayMode]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    };
  }, []);

  const handleJumpSmart = (msgId: string, hint?: QuoteJumpHint) => {
    if (replies.some((r) => r.msg_id === msgId) && listContainerRef.current) {
      const el = listContainerRef.current.querySelector<HTMLElement>(`#msg-${CSS.escape(msgId)}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        setThreadHighlightId(msgId);
        if (highlightTimerRef.current !== null) {
          window.clearTimeout(highlightTimerRef.current);
        }
        highlightTimerRef.current = window.setTimeout(() => {
          highlightTimerRef.current = null;
          setThreadHighlightId(null);
        }, 1600);
        return;
      }
    }
    onJumpToMsgInMainChat(msgId, hint);
  };

  const rootMessageRef = useRef(rootMessage);
  rootMessageRef.current = rootMessage;
  const rootMsgIdRef = useRef(rootMessage.msg_id);
  rootMsgIdRef.current = rootMessage.msg_id;

  useEffect(() => {
    setReplyTarget(rootMessageRef.current);
  }, [rootMessage.msg_id]);

  const effectiveReplyTarget = useMemo(() => {
    if (replyTarget.msg_id === rootMessage.msg_id) {
      return rootMessage;
    }
    return replies.find((r) => r.msg_id === replyTarget.msg_id) ?? replyTarget;
  }, [replyTarget, rootMessage, replies]);

  useEffect(() => {
    setReplyFocusSeq((n) => n + 1);
  }, [rootMessage.msg_id]);

  useEffect(() => {
    if (isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        hasBlockingOverlay ||
        isImeComposingEvent(e)
      ) {
        return;
      }
      if (document.querySelector("[data-teza-floating-popup]")) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, hasBlockingOverlay, isLocked]);

  useEffect(() => {
    if (replies.length > prevCountRef.current) {
      listBottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
    prevCountRef.current = replies.length;
  }, [replies.length]);

  const participantCount = useMemo(() => {
    const ids = new Set<string>();
    if (rootMessage.sender_id || rootMessage.sender_name) {
      ids.add(rootMessage.sender_id || rootMessage.sender_name);
    }
    for (const r of replies) {
      ids.add(r.sender_id || r.sender_name);
    }
    return ids.size;
  }, [rootMessage, replies]);

  const rootTr = translationsByMsg[rootMessage.msg_id];
  const rootTypeLower = (rootMessage.msg_type || "").toLowerCase();
  const rootIsSticker =
    rootTypeLower.includes("sticker") ||
    rootTypeLower === "4" ||
    rootTypeLower === "13" ||
    rootTypeLower === "35" ||
    rootTypeLower === "36";
  const isRootImage =
    !!rootMessage.attachment_url &&
    !rootIsSticker &&
    (rootTypeLower.includes("photo") ||
      rootTypeLower === "2" ||
      rootTypeLower === "11" ||
      rootTypeLower === "32" ||
      rootTypeLower.includes("doodle") ||
      rootTypeLower === "5" ||
      rootTypeLower === "37" ||
      rootMessage.attachment_url.startsWith("data:image/") ||
      /\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(rootMessage.attachment_url));
  const rootIsVideo =
    rootTypeLower.includes("video") ||
    rootTypeLower === "18" ||
    rootTypeLower === "44" ||
    Boolean(rootMessage.attachment_url && /^data:video\//i.test(rootMessage.attachment_url));
  const rootIsVoice =
    rootTypeLower.includes("voice") ||
    rootTypeLower === "3" ||
    rootTypeLower === "31" ||
    Boolean(rootMessage.attachment_url && /^data:audio\//i.test(rootMessage.attachment_url));
  const rootIsPhoto =
    isRootImage ||
    rootTypeLower.includes("photo") ||
    rootTypeLower === "2" ||
    rootTypeLower === "11" ||
    rootTypeLower === "32" ||
    rootTypeLower.includes("doodle") ||
    rootTypeLower === "5" ||
    rootTypeLower === "37" ||
    rootTypeLower.includes("gif") ||
    rootTypeLower === "7" ||
    rootTypeLower === "49";
  const rootMediaFallback = rootIsSticker
    ? lang === "ko"
      ? "[스티커]"
      : "[Sticker]"
    : rootIsVideo
      ? lang === "ko"
        ? "[동영상]"
        : "[Video]"
      : rootIsVoice
        ? lang === "en"
          ? "[Voice message]"
          : lang === "ko"
            ? "[음성 메시지]"
            : "[Tin nhắn thoại]"
        : rootIsPhoto
          ? lang === "en"
            ? "[Photo]"
            : lang === "ko"
              ? "[사진]"
              : "[Hình ảnh]"
          : rootMessage.attachment_url ||
              rootTypeLower.includes("file") ||
              rootTypeLower === "19"
            ? lang === "en"
              ? "[File]"
              : lang === "ko"
                ? "[파일]"
                : "[Tệp]"
            : t("msgFallbackLabel");
  const maskRootRecalled = rootMessage.is_recalled && recalledDisplayMode !== "show";
  const rawRootText = maskRootRecalled
    ? t("recalledMessagePlaceholder")
    : replaceWithTranslation && rootTr?.text && !rootTr.skipped
      ? rootTr.text
      : formatTezaAppPreview(rootMessage.text) || rootMessage.attachment_name || "";
  const rootText = rawRootText.trim() || rootMediaFallback;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header
        className="flex h-14 shrink-0 items-center justify-between gap-2 px-4"
        style={{
          background: "var(--bg-sidebar)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            title={`${t("back")} (Esc)`}
            className="hover-menu flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-[13.5px] font-medium transition"
            style={{ color: "var(--accent)" }}
          >
            <ArrowLeft className="h-4 w-4 shrink-0" />
            <span>{t("back")}</span>
          </button>
          <div className="h-5 w-px shrink-0" style={{ background: "var(--border-subtle)" }} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <MessagesSquare className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <h2 className="truncate text-[15.5px] font-semibold">
                {t("replyThreadTitle", { count: replies.length, title: threadTitle })}
              </h2>
            </div>
            <p className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
              {t("replyParticipantsCount", { count: participantCount })}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onJumpToMsgInMainChat(rootMessage.msg_id)}
            title={t("jumpToRootTitle")}
            className="hover-menu flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
            style={{ color: "var(--text-secondary)" }}
          >
            <LocateFixed className="h-4 w-4 shrink-0" />
            <span>{t("rootMsgBtn")}</span>
          </button>
          <button
            type="button"
            onClick={onToggleDrawer}
            title={t("threadInfoTitle")}
            className="shrink-0 rounded-lg p-2 hover:opacity-80"
            style={{ color: drawerOpen ? "var(--accent)" : "var(--text-secondary)" }}
          >
            <Info className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div
        className="shrink-0 px-6 py-3"
        style={{
          background: "var(--bg-surface)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div
          className="flex items-start gap-3 border-l-2 pl-3"
          style={{ borderColor: "var(--accent)" }}
        >
          {isRootImage && !maskRootRecalled && rootMessage.attachment_url && (
            <button
              type="button"
              onClick={() =>
                onOpenImage(
                  rootMessage.attachment_url!,
                  rootMessage.attachment_name || t("photoAlt"),
                  { threadId: rootMessage.thread_id, msgId: rootMessage.msg_id },
                )
              }
              className="h-12 w-12 shrink-0 overflow-hidden rounded-lg"
            >
              <RelayImage
                src={rootMessage.attachment_url}
                threadId={rootMessage.thread_id}
                msgId={rootMessage.msg_id}
                alt={rootMessage.attachment_name || t("photoAlt")}
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            </button>
          )}
          <div className="min-w-0 flex-1">
            <div className="mb-0.5 flex items-center justify-between gap-2 text-xs">
              <button
                type="button"
                disabled={!rootMessage.sender_id}
                onClick={() => rootMessage.sender_id && onOpenProfile(rootMessage.sender_id)}
                className="font-semibold hover:underline"
                style={{ color: "var(--accent)" }}
              >
                {resolveSenderDisplay(rootMessage)}
              </button>
              <span style={{ color: "var(--text-secondary)" }}>{t("rootMsgLabel")}</span>
            </div>
            <div className="selectable-text line-clamp-3 whitespace-pre-wrap wrap-anywhere text-[14.5px] leading-relaxed">
              {rootText}
            </div>
          </div>
        </div>
      </div>

      <div
        ref={listContainerRef}
        onCopy={(e) => {
          const target = e.target as HTMLElement | null;
          if (
            target &&
            (target.tagName === "INPUT" ||
              target.tagName === "TEXTAREA" ||
              target.isContentEditable)
          ) {
            return;
          }
          const cleanText = extractCleanSelectionText(window.getSelection());
          if (cleanText !== null) {
            e.preventDefault();
            e.clipboardData.setData("text/plain", cleanText);
          }
        }}
        className="relative flex-1 overflow-y-auto px-5 py-2.5"
      >
        {visibleReplies.length === 0 ? (
          <div
            className="flex h-full flex-col items-center justify-center px-6 text-center text-[14px]"
            style={{ color: "var(--text-secondary)" }}
          >
            {t("noRepliesYetHint")}
          </div>
        ) : (
          visibleReplies.map((m, idx) => {
            const prev = idx > 0 ? visibleReplies[idx - 1] : null;
            const next = idx < visibleReplies.length - 1 ? visibleReplies[idx + 1] : null;
            const showDate = !prev || dayKey(prev.ts) !== dayKey(m.ts);
            const grouped =
              !!prev &&
              !showDate &&
              prev.sender_id === m.sender_id &&
              prev.is_outgoing === m.is_outgoing &&
              m.ts - prev.ts < 300_000;
            const nextShowDate = !next || dayKey(m.ts) !== dayKey(next.ts);
            const groupedWithNext =
              !!next &&
              !nextShowDate &&
              next.sender_id === m.sender_id &&
              next.is_outgoing === m.is_outgoing &&
              next.ts - m.ts < 300_000;
            return (
              <div key={m.msg_id}>
                {showDate && (
                  <div
                    data-no-copy="true"
                    className="my-2.5 flex select-none justify-center"
                  >
                    <span
                      className="rounded-full px-3 py-0.5 text-xs font-medium shadow-xs"
                      style={{ background: "var(--pill-bg)", color: "var(--pill-text)" }}
                    >
                      {formatDayLabel(m.ts, lang)}
                    </span>
                  </div>
                )}
                <MessageBubble
                  msg={m}
                  threadKind={threadKind}
                  groupedWithPrev={grouped}
                  groupedWithNext={groupedWithNext}
                  highlighted={threadHighlightId === m.msg_id}
                  isSeen={
                    m.is_outgoing &&
                    !m.is_recalled &&
                    !m.send_status &&
                    (threadKind === "cloud" || (peerReadTs ?? 0) >= m.ts)
                  }
                  senderAvatar={getSenderAvatar?.(m.sender_id)}
                  translation={translationsByMsg[m.msg_id]}
                  replaceWithTranslation={replaceWithTranslation}
                  hideQuote={m.quote?.msg_id === rootMessage.msg_id}
                  quotedMessage={m.quote?.msg_id ? replyById.get(m.quote.msg_id) ?? null : null}
                  onReply={(target) => {
                    setReplyTarget(target);
                    setReplyFocusSeq((n) => n + 1);
                  }}
                  onReact={onReact}
                  onTapReaction={onTapReaction}
                  onRemoveReactions={onRemoveReactions}
                  onRecall={onRecall}
                  onDeleteLocal={onDeleteLocal}
                  onDeleteForEveryone={onDeleteForEveryone}
                  canDeleteForEveryone={canDeleteForEveryone}
                  timeUndoMsgSecs={timeUndoMsgSecs}
                  onJumpToMsg={handleJumpSmart}
                  onOpenImage={onOpenImage}
                  onOpenVideoPip={onOpenVideoPip}
                  onOpenProfile={onOpenProfile}
                  onLookupPhone={onLookupPhone}
                  mentionMembers={displayMentionMembers ?? mentionMembers}
                  onForward={onForward}
                  onTranslate={onTranslate}
                  onSpeak={onSpeak}
                  onCreateMeme={onCreateMeme}
                  onHideTranslation={onHideTranslation}
                  onTogglePin={onTogglePin}
                  onSaveFile={onSaveFile}
                  onOpenSavedFile={onOpenSavedFile}
                  onRevealSavedFile={onRevealSavedFile}
                  onOpenExternal={onOpenExternal}
                  onReminderRsvp={onReminderRsvp}
                  onVotePoll={onVotePoll}
                  onAddPollOption={onAddPollOption}
                  onLockPoll={onLockPoll}
                  onRefreshPoll={onRefreshPoll}
                  currentUserId={currentUserId}
                  canManagePolls={canManagePolls}
                  onRetrySend={onRetrySend}
                  onDiscardFailed={onDiscardFailed}
                  discardDisabled={activeUploadIds?.has(m.msg_id) ?? false}
                  onCopyError={onError}
                  onShowNotice={onShowNotice}
                  blockedStickerRule={
                    blockedStickerRules ? matchBlockedStickerRule(m, blockedStickerRules) : null
                  }
                  blockedStickerMode={blockedStickerMode}
                  recalledDisplayMode={recalledDisplayMode}
                  onBlockSticker={onBlockSticker}
                  onUnblockSticker={onUnblockSticker}
                  onOpenStickerPack={onOpenStickerPack}
                  aliasByUid={aliasByUid}
                  peerId={peerId}
                  peerTitle={peerTitle}
                  peerAvatar={peerAvatar}
                  contactCardCandidates={contactCardCandidates}
                  onOpenContactCardChat={onOpenContactCardChat}
                  onOpenGroupInviteLink={onOpenGroupInviteLink}
                  onStartVoiceCall={onStartVoiceCall}
                  onOpenQuickVietQr={onOpenQuickVietQr}
                />
              </div>
            );
          })
        )}
        <div ref={listBottomRef} />
      </div>

      {sendLockedReason ? (
        <div
          data-testid="reply-thread-send-locked-banner"
          className="flex shrink-0 items-center justify-center px-4 py-3 text-center text-[13px] font-medium"
          style={{
            background: "var(--bg-sidebar)",
            borderTop: "1px solid var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          {sendLockedReason}
        </div>
      ) : (
        <Composer
          threadKey={`${rootMessage.thread_id}:thread:${rootMessage.msg_id}`}
          replyTo={
            effectiveReplyTarget.msg_id !== rootMessage.msg_id
              ? {
                  ...effectiveReplyTarget,
                  sender_name: resolveSenderDisplay(effectiveReplyTarget),
                }
              : null
          }
          focusSignal={replyFocusSeq}
          draft={draft}
          onDraftChange={onDraftChange}
          pendingAttachments={pendingAttachments}
          onAddPendingAttachments={onAddPendingAttachments}
          onRemovePendingAttachment={onRemovePendingAttachment}
          onClearPendingAttachments={onClearPendingAttachments}
          onCaptureScreen={onCaptureScreen}
          capturingScreen={capturingScreen}
          captureHideHotkey={captureHideHotkey}
          captureIncludeHotkey={captureIncludeHotkey}
          onEditPendingImage={onEditPendingImage}
          shareFileLimits={shareFileLimits}
          activeUploads={activeUploads}
          onCancelUpload={onCancelUpload}
          draftTranslateConfig={draftTranslateConfig}
          draftTranslateResumeSeq={draftTranslateResumeSeq}
          onOpenTranslateSettings={onOpenTranslateSettings}
          onOpenAiTranslateSetup={onOpenAiTranslateSetup}
          onOpenAiSettings={onOpenAiSettings}
          mentionMembers={mentionMembers}
          onSendSticker={
            onSendThreadSticker
              ? async (sticker) => {
                  const targetRootId = rootMessage.msg_id;
                  await onSendThreadSticker(sticker, effectiveReplyTarget.msg_id);
                  if (rootMsgIdRef.current === targetRootId) {
                    setReplyTarget(rootMessageRef.current);
                  }
                }
              : onSendSticker
          }
          onOpenStickerStore={onOpenStickerStore}
          onSendGif={
            onSendGif
              ? async (gif) => {
                  const targetRootId = rootMessage.msg_id;
                  await onSendGif(gif, { rootMsgId: effectiveReplyTarget.msg_id });
                  if (rootMsgIdRef.current === targetRootId) {
                    setReplyTarget(rootMessageRef.current);
                  }
                }
              : undefined
          }
          onSendVoice={onSendVoice}
          quickMessages={quickMessages}
          onSendLink={onSendLink}
          onCancelReply={() => setReplyTarget(rootMessage)}
          onSendText={async (text, mentions, urgency, textStyles) => {
            const targetRootId = rootMessage.msg_id;
            const ok = await onSendThreadReply(
              text,
              effectiveReplyTarget,
              mentions,
              urgency,
              textStyles,
            );
            if (ok !== false && rootMsgIdRef.current === targetRootId) {
              setReplyTarget(rootMessageRef.current);
            }
            return ok;
          }}
          onSendAttachment={async (att, cap, album) => {
            const targetRootId = rootMessage.msg_id;
            const ok = await onSendThreadAttachment(att, cap, effectiveReplyTarget.msg_id, album);
            if (ok !== false && rootMsgIdRef.current === targetRootId) {
              setReplyTarget(rootMessageRef.current);
            }
            return ok;
          }}
          onBuzz={onBuzz}
          buzzCooldownSec={buzzCooldownSec}
          sendOnEnter={sendOnEnter}
          stickerSuggestEnabled={stickerSuggestEnabled}
          globalPasteFallback={globalPasteFallback && !isLocked && !hasBlockingOverlay}
          hasBlockingOverlay={hasBlockingOverlay}
          isLocked={isLocked}
          onRtfExpandedChange={onRtfExpandedChange}
          placeholder={t("replyInThreadPlaceholder", {
            name: resolveSenderDisplay(effectiveReplyTarget),
          })}
          onError={onError}
        />
      )}
    </div>
  );
}
