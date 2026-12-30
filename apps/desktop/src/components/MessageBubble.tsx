import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useNetworkHealth } from "../utils/networkHealth";
import {
  AlertTriangle,
  Ban,
  BarChart3,
  Bell,
  Blocks,
  BookmarkPlus,
  CalendarClock,
  Check,
  CheckCheck,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Contact,
  Copy,
  CornerUpLeft,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  Forward,
  Image as ImageIcon,
  Landmark,
  Languages,
  Laugh,
  Loader2,
  Lock,
  MapPin,
  MessageSquare,
  MessagesSquare,
  Mic,
  Newspaper,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  PictureInPicture2,
  Pin,
  Plus,
  QrCode,
  RefreshCw,
  Repeat,
  RotateCcw,
  Search,
  Sparkles,
  Timer,
  Trash2,
  User,
  Video,
  Volume2,
  X,
  Zap,
} from "lucide-react";
import { bridge } from "../bridge";
import { extractHttpUrlsFromText, type QuoteJumpHint } from "../utils/quoteJump";
import type {
  ConnectionStatus,
  MessageDto,
  MessageMention,
  PollDto,
  ReminderRsvpListDto,
  StickerItem,
  TextStyleSpanDto,
  ThreadKind,
  ZInstantHydratedContentDto,
} from "../types";
import { validateZaloGroupInviteUrl } from "../utils/qrSvg";
import {
  BULLETIN_BOARD_APP_ID,
  extractBulletinCardView,
  formatTezaAppPreview,
  parseTezaAppMessage,
} from "../utils/tezaAppMessage";
import { resolveQuoteDisplay } from "../utils/quoteDisplay";
import { formatTtlLabel, formatTtlRemaining } from "../utils/ttl";
import { useI18n } from "../i18n";
import {
  extractStickerIdentity,
  type BlockedStickerDisplayMode,
  type BlockedStickerKind,
  type BlockedStickerRule,
} from "../utils/blockedStickers";
import {
  resolveRecalledBubblePresentation,
  type RecalledMessageDisplayMode,
} from "../utils/recalledDisplay";
import { isBuzzMessage } from "../utils/buzz";
import { memeMenuLabel, selectMemeSource, type MemeSelection } from "../utils/memeDraft";
import { formatCallDuration, type CallStartDisabledReason } from "../utils/callState";
import { copyImageReliable, copyTextReliable } from "../utils/clipboard";
import { useEmojiStyle } from "../utils/emojiStyleContext";
import {
  isPureRetroEmoticonMessage,
  tokenizeRetroEmoticons,
  type EmojiStyle,
} from "../utils/retroEmoticons";
import { EmojiGlyph, RetroEmoticon } from "./RetroEmoticon";
import { XmlTableCard } from "./XmlTableCard";
import { LanShareMessageCard } from "./LanShareMessageCard";
import { parseLanShareCardMessage } from "../utils/lanShareCard";
import { InternetP2pMessageCard } from "./InternetP2pMessageCard";
import { parseInternetP2pCardMessage } from "../utils/internetP2pCard";
import { isZaloE2eeCiphertext } from "../utils/e2eeDetect";
import {
  buildVietQrPayload,
  detectBankTransferInText,
  formatBankAccountDisplay,
  formatVndNumber,
  type DetectedBankTransfer,
} from "../utils/vietQr";
import { generateQrMatrix } from "../utils/qrSvg";
import { isXmlAttachment } from "../utils/excelTableXml";
import {
  classifyNonMediaAttachment,
  extractLinkHost,
  invalidateCachedMediaUrl,
  isBlobUrl,
  isDataImageUrl,
  isDataUrl,
  isExternalLinkMessage,
  isExternalWebPageUrl,
  isRemoteMediaUrl,
  normalizeMediaRequestUrl,
} from "../utils/mediaCache";
import {
  enrichContactCardFromCandidates,
  formatReminderCountdown,
  parseCallPayload,
  parseContactCardPayload,
  parsePollPayload,
  parseReminderPayload,
  splitTextPhonesAndCopyableNumbers,
  type ContactCardCandidateLike,
} from "../utils/richMessage";
import {
  extractBankCardFromZInstant,
  formatLocationCoords,
  isDoodleMessageType,
  mergeZInstantHydratedContent,
  parseLocationCardPayload,
  parseOaListActionPayload,
  parseZInstantPayload,
} from "../utils/specialCards";
import {
  buildRichTextBlocks,
  resolveRichTextColorCss,
  sanitizeTextStyleSpans,
  sliceInlineRunsForSubrange,
  splitMessageCodeSegments,
  type RichTextInlineRun,
} from "../utils/richText";
import { tokenizeMentions, type MentionCandidate } from "../utils/mentions";
import { isImeComposingEvent } from "../utils/searchNormalize";
import {
  getDisplayBodyText,
  getSenderNameColor,
  normalizeReactions,
  splitTextLinks,
} from "../utils/threadState";
import {
  EXTENDED_REACTION_EMOJIS,
  HOVER_REACTION_HIDE_DELAY_MS,
  HOVER_REACTION_SHOW_DELAY_MS,
  MAX_DIRECT_HOVER_REACTIONS,
  PINNED_POPOVER_REACTIONS,
  REACTION_DETAIL_POPOVER_HEIGHT,
  REACTION_DETAIL_POPOVER_WIDTH,
  REACTION_POPOVER_HOVER_CLOSE_DELAY_MS,
  REACTION_POPOVER_HOVER_OPEN_DELAY_MS,
  QUICK_REACT_MAX_PARTICLES,
  QUICK_REACT_STREAK_WINDOW_MS,
  ZALO_NATIVE_REACTION_EMOJIS,
  buildQuickReactKeyframes,
  canShowHoverReactionTrigger,
  computeHoverReactionBarPlacement,
  computeQuickReactFlight,
  computeReactionPopoverPosition,
  exceededHoverDwellThreshold,
  filterReactionEmojis,
  formatReactionQuickTooltip,
  getDirectHoverReactions,
  groupReactionActorsByPerson,
  loadQuickReactShortcutPref,
  loadRecentReactions,
  normalizeReactionActors,
  recordRecentReaction,
  shouldToggleCloseReactionPopoverOnClick,
  shouldTriggerBubbleCtrlClickReply,
  shouldTriggerBubbleDoubleClickReply,
  shouldTriggerBubbleQuickReactClick,
  subscribeQuickReactShortcutPref,
  subscribeRecentReactions,
  summarizeBubbleReactions,
  type HoverReactionBarPlacement,
  type PointLike,
  type PopoverLayout,
  type QuickReactFlightSpec,
  type QuickReactShortcutPref,
} from "../utils/reactionPicker";
import { RelayImage, RelayVideo } from "./RelayImage";
import { AnimatedSticker } from "./AnimatedSticker";
import { ThreadAvatar } from "./ThreadAvatar";
import { VoiceWaveformPlayer } from "./VoiceWaveformPlayer";
import { DEFAULT_TIME_UNDOMSG_SECS } from "../utils/uploadLimits";
import { formatMediaDuration } from "../utils/videoMeta";
import { extractStickerIdsFromMessage } from "../utils/stickerAnim";
import {
  fetchStickerDetailCached,
  getCachedStickerDetail,
  isStickerDetailHydrated,
} from "../utils/stickerCache";

export interface MessageTranslationState {
  text?: string;
  src?: string | null;
  targetLang?: string;
  loading?: boolean;
  error?: string;
  skipped?: boolean;
  note?: string;
}

interface Props {
  msg: MessageDto;
  threadKind: ThreadKind;
  groupedWithPrev: boolean;
  groupedWithNext?: boolean;
  highlighted: boolean;
  isSeen?: boolean;
  senderAvatar?: string;
  peerId?: string;
  peerTitle?: string;
  peerAvatar?: string;
  translation?: MessageTranslationState;
  replaceWithTranslation?: boolean;
  replyCount?: number;
  hideQuote?: boolean;
  quotedMessage?: MessageDto | null;
  highlightQuery?: string;
  selectMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (msgId: string, shiftKey?: boolean) => void;
  onStartSelect?: (msgId: string) => void;
  onTogglePin?: (msg: MessageDto) => void;
  onReply: (msg: MessageDto) => void;
  onReact: (msg: MessageDto, emoji: string) => void;
  onTapReaction?: (msg: MessageDto, emoji: string) => void;
  onRemoveReactions?: (msg: MessageDto) => void;
  onRecall: (msg: MessageDto) => void;
  onDeleteLocal: (msg: MessageDto) => void;
  onDeleteForEveryone?: (msg: MessageDto) => void;
  canDeleteForEveryone?: boolean;
  timeUndoMsgSecs?: number;
  onJumpToMsg: (msgId: string, hint?: QuoteJumpHint) => void;
  onOpenImage: (url: string, title: string, opts?: { threadId?: string; msgId?: string }) => void;
  onOpenVideoPip?: (opts: {
    url: string;
    title: string;
    threadId?: string;
    msgId?: string;
    initialTime?: number;
    autoPlay?: boolean;
  }) => void;
  onOpenProfile?: (userId: string) => void;
  onOpenContactCardChat?: (contact: {
    userId: string;
    displayName: string;
    avatar?: string;
  }) => void;
  onLookupPhone?: (phone: string) => void;
  contactCardCandidates?: ReadonlyArray<ContactCardCandidateLike>;
  mentionMembers?: MentionCandidate[];
  onForward?: (msg: MessageDto) => void;
  onPinToBulletinBoard?: (msg: MessageDto) => void;
  onSendToMiniApp?: (msg: MessageDto) => void;
  onOpenMiniAppCard?: (req: {
    appId: string;
    threadId: string;
    focusRecordId?: string;
    openComments?: boolean;
  }) => void;
  onTranslate?: (msg: MessageDto) => void;
  onSpeak?: (msg: MessageDto) => void;
  onCreateMeme?: (selection: MemeSelection) => void;
  onHideTranslation?: (msgId: string) => void;
  onOpenThread?: (msg: MessageDto) => void;
  onRetrySend?: (msg: MessageDto) => void;
  onDiscardFailed?: (msgId: string) => void;
  discardDisabled?: boolean;
  onSaveFile?: (url: string, name: string, opts?: { threadId?: string; msgId?: string }) => void;
  onOpenSavedFile?: (msg: MessageDto) => void;
  onRevealSavedFile?: (msg: MessageDto) => void;
  onOpenExternal?: (url: string) => void;
  onOpenGroupInviteLink?: (url: string) => void;
  onReminderRsvp?: (
    msg: MessageDto,
    eventId: string,
    accept: boolean,
  ) => Promise<ReminderRsvpListDto | void>;
  onCopyError?: (err: unknown) => void;
  onShowNotice?: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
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
  currentUserId?: string;
  canManagePolls?: boolean;
  connectionStatus?: ConnectionStatus;
  onStartVoiceCall?: (partnerId: string, partnerName?: string) => void;
  callDisabledReason?: CallStartDisabledReason | null;
  blockedStickerRule?: BlockedStickerRule | null;
  blockedStickerMode?: BlockedStickerDisplayMode;
  recalledDisplayMode?: RecalledMessageDisplayMode;
  onBlockSticker?: (
    msg: MessageDto,
    opts: { kind: BlockedStickerKind; global: boolean },
  ) => void;
  onUnblockSticker?: (ruleId: string) => void;
  onOpenStickerPack?: (cateId: number) => void;
  aliasByUid?: ReadonlyMap<string, string>;
  onOpenQuickVietQr?: (transfer: DetectedBankTransfer) => void;
}

function formatClock(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts > 1e12 ? ts : ts * 1000);
  return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}

async function blobUrlToDataUrl(blobUrl: string): Promise<string> {
  try {
    const res = await fetch(blobUrl);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string" && reader.result.length > 0) {
          resolve(reader.result);
        } else {
          reject(new Error("Không chuyển đổi được dữ liệu media cục bộ"));
        }
      };
      reader.onerror = () => reject(new Error("Không đọc được dữ liệu media cục bộ"));
      reader.readAsDataURL(blob);
    });
  } catch {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Không đọc được ảnh cục bộ để lưu"));
      el.src = blobUrl;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) {
      throw new Error("Ảnh cục bộ không có kích thước hợp lệ");
    }
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Không khởi tạo được bộ đệm ảnh");
    }
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL("image/png");
  }
}

function isStickerMessage(msg: MessageDto, normalizedUrl: string): boolean {
  const t = msg.msg_type.toLowerCase();
  return (
    !!normalizedUrl &&
    (t.includes("sticker") || t === "4" || t === "13" || t === "35" || t === "36")
  );
}

function isVoiceAttachment(msg: MessageDto, normalizedUrl: string): boolean {
  const t = msg.msg_type.toLowerCase();
  return (
    (isRemoteMediaUrl(normalizedUrl) || /^data:audio\//i.test(normalizedUrl)) &&
    (t.includes("voice") || t.includes("audio") || t === "3" || t === "31")
  );
}

function isVideoAttachment(msg: MessageDto, normalizedUrl: string): boolean {
  const t = msg.msg_type.toLowerCase();
  return (
    (isRemoteMediaUrl(normalizedUrl) || /^data:video\//i.test(normalizedUrl)) &&
    (t.includes("video") || t === "18" || t === "44")
  );
}

function renderHighlightedPlain(text: string, query?: string) {
  const q = query?.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(${escaped})`, "gi");
  const segments = text.split(re);
  if (segments.length <= 1) return text;
  const qLower = q.toLowerCase();
  return segments.map((seg, i) =>
    seg.toLowerCase() === qLower ? (
      <mark key={i} className="rounded bg-amber-400/35 px-0.5 text-inherit">
        {seg}
      </mark>
    ) : (
      seg
    ),
  );
}

function renderPlainWithEmoticons(
  text: string,
  emojiStyle: EmojiStyle,
  highlightQuery?: string,
  largeEmoticons = false,
) {
  if (emojiStyle !== "retro") {
    return renderHighlightedPlain(text, highlightQuery);
  }
  const tokens = tokenizeRetroEmoticons(text);
  if (!tokens.some((tok) => tok.kind === "emoticon")) {
    return renderHighlightedPlain(text, highlightQuery);
  }
  const px = largeEmoticons ? 36 : 22;
  return tokens.map((tok, i) =>
    tok.kind === "emoticon" ? (
      <RetroEmoticon
        key={i}
        id={tok.emoticon.id}
        size={px}
        className="mx-[1px]"
        title={`${tok.emoticon.label} (${tok.emoticon.primaryShortcut})`}
      />
    ) : (
      <span key={i}>{renderHighlightedPlain(tok.text, highlightQuery)}</span>
    ),
  );
}

function formatPollErrorMessage(
  err: unknown,
  lang: "vi" | "en" | "ko",
  fallbackKind: "action" | "load" = "action",
): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err !== null && err !== undefined
          ? String(err)
          : "";
  const trimmed = raw.trim();
  if (trimmed) return trimmed;
  if (fallbackKind === "load") {
    return lang === "en"
      ? "Unable to load poll options. Tap refresh to try again."
      : lang === "ko"
        ? "투표 항목을 불러오지 못했습니다. 새로고침을 눌러 다시 시도하세요."
        : "Không thể tải lựa chọn bình chọn. Nhấn làm mới để thử lại.";
  }
  return lang === "en"
    ? "Poll action failed. Please try again."
    : lang === "ko"
      ? "투표 작업을 완료하지 못했습니다. 다시 시도해 주세요."
      : "Thao tác bình chọn thất bại. Vui lòng thử lại.";
}

function renderPlainWithPhonesAndEmoticons(
  text: string,
  isOutgoing: boolean,
  emojiStyle: EmojiStyle,
  selectMode: boolean,
  highlightQuery?: string,
  largeEmoticons = false,
  onLookupPhone?: (phone: string) => void,
  onCopyError?: (err: unknown) => void,
  lookupPhoneTitle?: string,
  copyPhoneTitle?: string,
) {
  const parts = splitTextPhonesAndCopyableNumbers(text);
  if (parts.length === 1 && !parts[0].phone && !parts[0].copyableNumber) {
    return renderPlainWithEmoticons(text, emojiStyle, highlightQuery, largeEmoticons);
  }
  const phoneColor = isOutgoing ? "var(--link-out)" : "var(--link-in)";
  return parts.map((part, pIdx) => {
    if (part.phone) {
      const targetPhone = part.phone;
      const rawNum = part.copyableNumber?.raw ?? part.text;
      const normNum = part.copyableNumber?.normalized ?? targetPhone;
      if (selectMode) {
        return (
          <span
            key={pIdx}
            className="text-is-phone-number tabular-nums underline decoration-1 underline-offset-2"
            style={{ color: phoneColor }}
            data-copyable-raw={rawNum}
            data-copyable-normalized={normNum}
          >
            {renderHighlightedPlain(part.text, highlightQuery)}
          </span>
        );
      }
      return (
        <button
          key={pIdx}
          type="button"
          data-copyable-raw={rawNum}
          data-copyable-normalized={normNum}
          onClick={(e) => {
            e.stopPropagation();
            if (onLookupPhone) {
              onLookupPhone(targetPhone);
            } else {
              void copyTextReliable(targetPhone).catch((err) => onCopyError?.(err));
            }
          }}
          title={onLookupPhone ? lookupPhoneTitle : copyPhoneTitle}
          className="text-is-phone-number inline cursor-pointer tabular-nums underline decoration-1 underline-offset-2 hover:opacity-80 focus:outline-none"
          style={{ color: phoneColor }}
        >
          {renderHighlightedPlain(part.text, highlightQuery)}
        </button>
      );
    }
    if (part.copyableNumber) {
      return (
        <span
          key={pIdx}
          className="text-is-copyable-number"
          data-copyable-raw={part.copyableNumber.raw}
          data-copyable-normalized={part.copyableNumber.normalized}
        >
          {renderHighlightedPlain(part.text, highlightQuery)}
        </span>
      );
    }
    return (
      <span key={pIdx}>
        {renderPlainWithEmoticons(part.text, emojiStyle, highlightQuery, largeEmoticons)}
      </span>
    );
  });
}

function renderMentionsAndSearch(
  text: string,
  isOutgoing: boolean,
  emojiStyle: EmojiStyle,
  mentionMembers: MentionCandidate[],
  onOpenProfile: ((userId: string) => void) | undefined,
  selectMode: boolean,
  viewProfileTitle: string,
  highlightQuery?: string,
  largeEmoticons = false,
  allowAll = true,
  onLookupPhone?: (phone: string) => void,
  onCopyError?: (err: unknown) => void,
  lookupPhoneTitle?: string,
  copyPhoneTitle?: string,
  structuredMentions?: readonly MessageMention[],
) {
  const tokens = tokenizeMentions(text, mentionMembers, { allowAll, structuredMentions });
  return tokens.map((tok, idx) => {
    if (tok.kind === "mention") {
      const color = isOutgoing ? "var(--link-out)" : "var(--accent)";
      if (tok.userId && onOpenProfile && !selectMode) {
        const targetUid = tok.userId;
        return (
          <button
            key={idx}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenProfile(targetUid);
            }}
            title={tok.displayName ? `${tok.displayName} — ${viewProfileTitle}` : viewProfileTitle}
            className="inline cursor-pointer font-semibold hover:underline focus:outline-none"
            style={{ color }}
          >
            {renderHighlightedPlain(tok.text, highlightQuery)}
          </button>
        );
      }
      return (
        <span key={idx} className="font-semibold" style={{ color }}>
          {renderHighlightedPlain(tok.text, highlightQuery)}
        </span>
      );
    }
    return (
      <span key={idx}>
        {renderPlainWithPhonesAndEmoticons(
          tok.text,
          isOutgoing,
          emojiStyle,
          selectMode,
          highlightQuery,
          largeEmoticons,
          onLookupPhone,
          onCopyError,
          lookupPhoneTitle,
          copyPhoneTitle,
        )}
      </span>
    );
  });
}

function renderLinkedText(
  text: string,
  isOutgoing: boolean,
  emojiStyle: EmojiStyle,
  mentionMembers: MentionCandidate[],
  onOpenProfile: ((userId: string) => void) | undefined,
  selectMode: boolean,
  viewProfileTitle: string,
  highlightQuery?: string,
  largeEmoticons = false,
  allowAll = true,
  onOpenExternal?: (url: string) => void,
  onLookupPhone?: (phone: string) => void,
  onCopyError?: (err: unknown) => void,
  lookupPhoneTitle?: string,
  copyPhoneTitle?: string,
  structuredMentions?: readonly MessageMention[],
) {
  const parts = splitTextLinks(text);
  let cursorOffset = 0;
  return parts.map((part, idx) => {
    const partStart = cursorOffset;
    cursorOffset += part.text.length;
    const partEnd = cursorOffset;
    if (part.url) {
      return (
        <a
          key={idx}
          href={part.url}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (selectMode) return;
            if (onOpenExternal) {
              onOpenExternal(part.url!);
            } else {
              void bridge.openExternalUrl(part.url!);
            }
          }}
          className="underline underline-offset-2 hover:opacity-80"
          style={{ color: isOutgoing ? "var(--link-out)" : "var(--link-in)" }}
        >
          {part.text}
        </a>
      );
    }
    const localMentions =
      structuredMentions && structuredMentions.length > 0
        ? structuredMentions
            .filter((m) => m.pos >= partStart && m.pos < partEnd)
            .map((m) => ({
              ...m,
              pos: m.pos - partStart,
              len: Math.min(m.len, partEnd - m.pos),
            }))
        : undefined;
    return (
      <span key={idx}>
        {renderMentionsAndSearch(
          part.text,
          isOutgoing,
          emojiStyle,
          mentionMembers,
          onOpenProfile,
          selectMode,
          viewProfileTitle,
          highlightQuery,
          largeEmoticons,
          allowAll,
          onLookupPhone,
          onCopyError,
          lookupPhoneTitle,
          copyPhoneTitle,
          localMentions,
        )}
      </span>
    );
  });
}

function sliceMentionsForRange(
  mentions: readonly MessageMention[] | undefined,
  rangeStart: number,
  rangeEnd: number,
): MessageMention[] | undefined {
  if (!mentions || mentions.length === 0 || rangeEnd <= rangeStart) return undefined;
  const sliced: MessageMention[] = [];
  for (const m of mentions) {
    const mStart = m.pos;
    const mEnd = m.pos + m.len;
    if (mEnd <= rangeStart || mStart >= rangeEnd) continue;
    const clampedStart = Math.max(rangeStart, mStart);
    const clampedEnd = Math.min(rangeEnd, mEnd);
    if (clampedEnd > clampedStart) {
      sliced.push({
        ...m,
        pos: clampedStart - rangeStart,
        len: clampedEnd - clampedStart,
      });
    }
  }
  return sliced.length > 0 ? sliced : undefined;
}

function sliceStylesForRange(
  styles: readonly TextStyleSpanDto[] | undefined,
  rangeStart: number,
  rangeEnd: number,
): TextStyleSpanDto[] {
  if (!styles || styles.length === 0 || rangeEnd <= rangeStart) return [];
  const sliced: TextStyleSpanDto[] = [];
  for (const s of styles) {
    const sStart = s.start;
    const sEnd = s.start + s.len;
    if (sEnd <= rangeStart || sStart >= rangeEnd) continue;
    const clampedStart = Math.max(rangeStart, sStart);
    const clampedEnd = Math.min(rangeEnd, sEnd);
    if (clampedEnd > clampedStart) {
      sliced.push({
        start: clampedStart - rangeStart,
        len: clampedEnd - clampedStart,
        st: s.st,
      });
    }
  }
  return sliced;
}

function renderLinkedTextWithInlineCode(
  text: string,
  isOutgoing: boolean,
  emojiStyle: EmojiStyle,
  mentionMembers: MentionCandidate[],
  onOpenProfile: ((userId: string) => void) | undefined,
  selectMode: boolean,
  viewProfileTitle: string,
  highlightQuery?: string,
  largeEmoticons = false,
  allowAll = true,
  onOpenExternal?: (url: string) => void,
  onLookupPhone?: (phone: string) => void,
  onCopyError?: (err: unknown) => void,
  lookupPhoneTitle?: string,
  copyPhoneTitle?: string,
  structuredMentions?: readonly MessageMention[],
): ReactNode {
  if (!text.includes("`")) {
    return renderLinkedText(
      text,
      isOutgoing,
      emojiStyle,
      mentionMembers,
      onOpenProfile,
      selectMode,
      viewProfileTitle,
      highlightQuery,
      largeEmoticons,
      allowAll,
      onOpenExternal,
      onLookupPhone,
      onCopyError,
      lookupPhoneTitle,
      copyPhoneTitle,
      structuredMentions,
    );
  }
  const segs = splitMessageCodeSegments(text);
  const hasInlineCode = segs.some((s) => s.kind === "inline_code");
  if (!hasInlineCode) {
    return renderLinkedText(
      text,
      isOutgoing,
      emojiStyle,
      mentionMembers,
      onOpenProfile,
      selectMode,
      viewProfileTitle,
      highlightQuery,
      largeEmoticons,
      allowAll,
      onOpenExternal,
      onLookupPhone,
      onCopyError,
      lookupPhoneTitle,
      copyPhoneTitle,
      structuredMentions,
    );
  }
  return segs.map((seg, idx) => {
    if (seg.kind === "inline_code") {
      return (
        <code
          key={`ic-${idx}`}
          className="mx-[1px] rounded-[5px] px-1.5 py-[1px] font-mono text-[0.87em]"
          style={{
            background: "var(--chip-bg)",
            border: "1px solid var(--chip-border)",
          }}
        >
          {renderHighlightedPlain(seg.code, highlightQuery)}
        </code>
      );
    }
    const segText = seg.kind === "text" ? seg.text : text.slice(seg.start, seg.end);
    return (
      <span key={`tx-${idx}`}>
        {renderLinkedText(
          segText,
          isOutgoing,
          emojiStyle,
          mentionMembers,
          onOpenProfile,
          selectMode,
          viewProfileTitle,
          highlightQuery,
          largeEmoticons,
          allowAll,
          onOpenExternal,
          onLookupPhone,
          onCopyError,
          lookupPhoneTitle,
          copyPhoneTitle,
          sliceMentionsForRange(structuredMentions, seg.start, seg.end),
        )}
      </span>
    );
  });
}

interface TextHighlightRange {
  start: number;
  end: number;
}

function findHighlightRanges(text: string, query?: string): TextHighlightRange[] {
  const q = query?.trim();
  if (!q || !text) return [];
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(escaped, "gi");
  const ranges: TextHighlightRange[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) break;
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

function renderStyledInlineSlice(
  runs: readonly RichTextInlineRun[],
  subStart: number,
  subEnd: number,
  isOutgoing: boolean,
  keyPrefix: string,
  preserveEntityColor: boolean,
): ReactNode {
  const subRuns = sliceInlineRunsForSubrange(runs, subStart, subEnd);
  return subRuns.map((run, idx) => {
    let node: ReactNode = run.text;
    if (run.strike) node = <s>{node}</s>;
    if (run.underline) node = <u>{node}</u>;
    if (run.italic) node = <em>{node}</em>;
    if (run.bold) node = <strong>{node}</strong>;

    const applyColor = !preserveEntityColor && Boolean(run.color);
    const spanStyle: CSSProperties | undefined =
      applyColor || run.fontSizePx
        ? {
            ...(applyColor && run.color
              ? { color: resolveRichTextColorCss(run.color, isOutgoing) }
              : {}),
            ...(run.fontSizePx ? { fontSize: `${run.fontSizePx}px`, lineHeight: 1.35 } : {}),
          }
        : undefined;

    if (!spanStyle) {
      return <span key={`${keyPrefix}-r-${idx}`}>{node}</span>;
    }
    return (
      <span key={`${keyPrefix}-r-${idx}`} style={spanStyle}>
        {node}
      </span>
    );
  });
}

function renderStyledSubrangeWithHighlights(
  runs: readonly RichTextInlineRun[],
  highlightRanges: readonly TextHighlightRange[],
  subStart: number,
  subEnd: number,
  isOutgoing: boolean,
  keyPrefix: string,
  preserveEntityColor: boolean,
): ReactNode {
  if (subEnd <= subStart) return null;
  if (highlightRanges.length === 0) {
    return renderStyledInlineSlice(
      runs,
      subStart,
      subEnd,
      isOutgoing,
      keyPrefix,
      preserveEntityColor,
    );
  }

  const out: ReactNode[] = [];
  let cursor = subStart;
  let segIdx = 0;

  for (let i = 0; i < highlightRanges.length; i++) {
    const hr = highlightRanges[i];
    if (hr.end <= cursor) continue;
    if (hr.start >= subEnd) break;
    const mStart = Math.max(cursor, hr.start);
    const mEnd = Math.min(subEnd, hr.end);
    if (mStart > cursor) {
      out.push(
        <span key={`${keyPrefix}-p-${segIdx++}`}>
          {renderStyledInlineSlice(
            runs,
            cursor,
            mStart,
            isOutgoing,
            `${keyPrefix}-pi-${segIdx}`,
            preserveEntityColor,
          )}
        </span>,
      );
    }
    if (mEnd > mStart) {
      out.push(
        <mark
          key={`${keyPrefix}-m-${segIdx++}`}
          className="rounded bg-amber-400/35 px-0.5 text-inherit"
        >
          {renderStyledInlineSlice(
            runs,
            mStart,
            mEnd,
            isOutgoing,
            `${keyPrefix}-mi-${segIdx}`,
            preserveEntityColor,
          )}
        </mark>,
      );
      cursor = mEnd;
    }
  }

  if (cursor < subEnd) {
    out.push(
      <span key={`${keyPrefix}-p-${segIdx++}`}>
        {renderStyledInlineSlice(
          runs,
          cursor,
          subEnd,
          isOutgoing,
          `${keyPrefix}-pe-${segIdx}`,
          preserveEntityColor,
        )}
      </span>,
    );
  }

  return out;
}

function renderRichTextLine(
  lineText: string,
  lineStart: number,
  lineRuns: readonly RichTextInlineRun[],
  keyPrefix: string,
  isOutgoing: boolean,
  emojiStyle: EmojiStyle,
  mentionMembers: MentionCandidate[],
  onOpenProfile: ((userId: string) => void) | undefined,
  selectMode: boolean,
  viewProfileTitle: string,
  highlightQuery?: string,
  allowAll = true,
  onOpenExternal?: (url: string) => void,
  onLookupPhone?: (phone: string) => void,
  onCopyError?: (err: unknown) => void,
  lookupPhoneTitle?: string,
  copyPhoneTitle?: string,
  structuredMentions?: readonly MessageMention[],
): ReactNode {
  if (!lineText) return null;

  const relRuns: RichTextInlineRun[] = lineRuns.map((r) => ({
    ...r,
    start: r.start - lineStart,
    end: r.end - lineStart,
  }));
  const lineMentions = sliceMentionsForRange(
    structuredMentions,
    lineStart,
    lineStart + lineText.length,
  );
  const highlightRanges = findHighlightRanges(lineText, highlightQuery);
  const linkColor = isOutgoing ? "var(--link-out)" : "var(--link-in)";
  const mentionColor = isOutgoing ? "var(--link-out)" : "var(--accent)";

  const codeSegs = lineText.includes("`")
    ? splitMessageCodeSegments(lineText)
    : [{ kind: "text" as const, text: lineText, start: 0, end: lineText.length }];

  const renderPlainRange = (
    plainText: string,
    rangeStart: number,
    rangeEnd: number,
    plainKey: string,
  ): ReactNode => {
    if (emojiStyle !== "retro") {
      return renderStyledSubrangeWithHighlights(
        relRuns,
        highlightRanges,
        rangeStart,
        rangeEnd,
        isOutgoing,
        plainKey,
        false,
      );
    }
    const emoTokens = tokenizeRetroEmoticons(plainText);
    if (!emoTokens.some((tok) => tok.kind === "emoticon")) {
      return renderStyledSubrangeWithHighlights(
        relRuns,
        highlightRanges,
        rangeStart,
        rangeEnd,
        isOutgoing,
        plainKey,
        false,
      );
    }
    let emoCursor = rangeStart;
    return emoTokens.map((tok, eIdx) => {
      if (tok.kind === "emoticon") {
        emoCursor += tok.raw.length;
        return (
          <RetroEmoticon
            key={`${plainKey}-em-${eIdx}`}
            id={tok.emoticon.id}
            size={22}
            className="mx-[1px]"
            title={`${tok.emoticon.label} (${tok.emoticon.primaryShortcut})`}
          />
        );
      }
      const eStart = emoCursor;
      emoCursor += tok.text.length;
      const eEnd = emoCursor;
      return (
        <span key={`${plainKey}-et-${eIdx}`}>
          {renderStyledSubrangeWithHighlights(
            relRuns,
            highlightRanges,
            eStart,
            eEnd,
            isOutgoing,
            `${plainKey}-et-${eIdx}`,
            false,
          )}
        </span>
      );
    });
  };

  return codeSegs.map((seg, sIdx) => {
    if (seg.kind === "inline_code") {
      return (
        <code
          key={`${keyPrefix}-ic-${sIdx}`}
          className="mx-[1px] rounded-[5px] px-1.5 py-[1px] font-mono text-[0.87em]"
          style={{
            background: "var(--chip-bg)",
            border: "1px solid var(--chip-border)",
          }}
        >
          {renderStyledSubrangeWithHighlights(
            relRuns,
            highlightRanges,
            seg.start + 1,
            seg.end - 1,
            isOutgoing,
            `${keyPrefix}-ic-${sIdx}`,
            false,
          )}
        </code>
      );
    }

    const segText = seg.kind === "text" ? seg.text : lineText.slice(seg.start, seg.end);
    const linkParts = splitTextLinks(segText);
    let linkCursor = seg.start;

    return (
      <span key={`${keyPrefix}-cs-${sIdx}`}>
        {linkParts.map((part, lIdx) => {
          const partStart = linkCursor;
          linkCursor += part.text.length;
          const partEnd = linkCursor;

          if (part.url) {
            const targetUrl = part.url;
            return (
              <a
                key={`${keyPrefix}-ln-${sIdx}-${lIdx}`}
                href={targetUrl}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (selectMode) return;
                  if (onOpenExternal) {
                    onOpenExternal(targetUrl);
                  } else {
                    void bridge.openExternalUrl(targetUrl);
                  }
                }}
                className="underline underline-offset-2 hover:opacity-80"
                style={{ color: linkColor }}
              >
                {renderStyledSubrangeWithHighlights(
                  relRuns,
                  highlightRanges,
                  partStart,
                  partEnd,
                  isOutgoing,
                  `${keyPrefix}-ln-${sIdx}-${lIdx}`,
                  true,
                )}
              </a>
            );
          }

          const partMentions = sliceMentionsForRange(lineMentions, partStart, partEnd);
          const mentionTokens = tokenizeMentions(part.text, mentionMembers, {
            allowAll,
            structuredMentions: partMentions,
          });
          let mentionCursor = partStart;

          return (
            <span key={`${keyPrefix}-lp-${sIdx}-${lIdx}`}>
              {mentionTokens.map((tok, mIdx) => {
                const tokStart = mentionCursor;
                mentionCursor += tok.text.length;
                const tokEnd = mentionCursor;

                if (tok.kind === "mention") {
                  const inner = renderStyledSubrangeWithHighlights(
                    relRuns,
                    highlightRanges,
                    tokStart,
                    tokEnd,
                    isOutgoing,
                    `${keyPrefix}-mn-${sIdx}-${lIdx}-${mIdx}`,
                    true,
                  );
                  if (tok.userId && onOpenProfile && !selectMode) {
                    const targetUid = tok.userId;
                    return (
                      <button
                        key={`${keyPrefix}-mn-${sIdx}-${lIdx}-${mIdx}`}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenProfile(targetUid);
                        }}
                        title={
                          tok.displayName
                            ? `${tok.displayName} — ${viewProfileTitle}`
                            : viewProfileTitle
                        }
                        className="inline cursor-pointer font-semibold hover:underline focus:outline-none"
                        style={{ color: mentionColor }}
                      >
                        {inner}
                      </button>
                    );
                  }
                  return (
                    <span
                      key={`${keyPrefix}-mn-${sIdx}-${lIdx}-${mIdx}`}
                      className="font-semibold"
                      style={{ color: mentionColor }}
                    >
                      {inner}
                    </span>
                  );
                }

                const phoneParts = splitTextPhonesAndCopyableNumbers(tok.text);
                if (phoneParts.length === 1 && !phoneParts[0].phone && !phoneParts[0].copyableNumber) {
                  return (
                    <span key={`${keyPrefix}-mt-${sIdx}-${lIdx}-${mIdx}`}>
                      {renderPlainRange(
                        tok.text,
                        tokStart,
                        tokEnd,
                        `${keyPrefix}-mt-${sIdx}-${lIdx}-${mIdx}`,
                      )}
                    </span>
                  );
                }

                let phoneCursor = tokStart;
                return (
                  <span key={`${keyPrefix}-mp-${sIdx}-${lIdx}-${mIdx}`}>
                    {phoneParts.map((phonePart, pIdx) => {
                      const pStart = phoneCursor;
                      phoneCursor += phonePart.text.length;
                      const pEnd = phoneCursor;

                      if (phonePart.phone) {
                        const targetPhone = phonePart.phone;
                        const rawNum = phonePart.copyableNumber?.raw ?? phonePart.text;
                        const normNum = phonePart.copyableNumber?.normalized ?? targetPhone;
                        const inner = renderStyledSubrangeWithHighlights(
                          relRuns,
                          highlightRanges,
                          pStart,
                          pEnd,
                          isOutgoing,
                          `${keyPrefix}-ph-${sIdx}-${lIdx}-${mIdx}-${pIdx}`,
                          true,
                        );
                        if (selectMode) {
                          return (
                            <span
                              key={`${keyPrefix}-ph-${sIdx}-${lIdx}-${mIdx}-${pIdx}`}
                              className="text-is-phone-number tabular-nums underline decoration-1 underline-offset-2"
                              style={{ color: linkColor }}
                              data-copyable-raw={rawNum}
                              data-copyable-normalized={normNum}
                            >
                              {inner}
                            </span>
                          );
                        }
                        return (
                          <button
                            key={`${keyPrefix}-ph-${sIdx}-${lIdx}-${mIdx}-${pIdx}`}
                            type="button"
                            data-copyable-raw={rawNum}
                            data-copyable-normalized={normNum}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (onLookupPhone) {
                                onLookupPhone(targetPhone);
                              } else {
                                void copyTextReliable(targetPhone).catch((err) =>
                                  onCopyError?.(err),
                                );
                              }
                            }}
                            title={onLookupPhone ? lookupPhoneTitle : copyPhoneTitle}
                            className="text-is-phone-number inline cursor-pointer tabular-nums underline decoration-1 underline-offset-2 hover:opacity-80 focus:outline-none"
                            style={{ color: linkColor }}
                          >
                            {inner}
                          </button>
                        );
                      }

                      if (phonePart.copyableNumber) {
                        return (
                          <span
                            key={`${keyPrefix}-cn-${sIdx}-${lIdx}-${mIdx}-${pIdx}`}
                            className="text-is-copyable-number"
                            data-copyable-raw={phonePart.copyableNumber.raw}
                            data-copyable-normalized={phonePart.copyableNumber.normalized}
                          >
                            {renderPlainRange(
                              phonePart.text,
                              pStart,
                              pEnd,
                              `${keyPrefix}-cn-${sIdx}-${lIdx}-${mIdx}-${pIdx}`,
                            )}
                          </span>
                        );
                      }

                      return (
                        <span key={`${keyPrefix}-pt-${sIdx}-${lIdx}-${mIdx}-${pIdx}`}>
                          {renderPlainRange(
                            phonePart.text,
                            pStart,
                            pEnd,
                            `${keyPrefix}-pt-${sIdx}-${lIdx}-${mIdx}-${pIdx}`,
                          )}
                        </span>
                      );
                    })}
                  </span>
                );
              })}
            </span>
          );
        })}
      </span>
    );
  });
}

function isImageAttachment(msg: MessageDto, normalizedUrl: string): boolean {
  if (!normalizedUrl) return false;
  if (isStickerMessage(msg, normalizedUrl)) return false;
  if (isExternalLinkMessage(msg)) return false;
  if (isExternalWebPageUrl(normalizedUrl)) return false;
  const t = msg.msg_type.toLowerCase();
  if (
    t.includes("photo") ||
    t === "2" ||
    t === "11" ||
    t === "32" ||
    t.includes("doodle") ||
    t === "5" ||
    t === "37" ||
    t.includes("gif") ||
    t === "7" ||
    t === "49"
  ) {
    return (
      isRemoteMediaUrl(normalizedUrl) ||
      isDataImageUrl(normalizedUrl) ||
      isBlobUrl(normalizedUrl)
    );
  }
  if (isDataImageUrl(normalizedUrl)) return true;
  return (
    isRemoteMediaUrl(normalizedUrl) &&
    /\.(png|jpe?g|jfif|webp|gif|bmp)(\?|$)/i.test(normalizedUrl)
  );
}

export const MessageBubble = memo(function MessageBubble({
  msg,
  threadKind,
  groupedWithPrev,
  groupedWithNext = false,
  highlighted,
  isSeen = false,
  senderAvatar,
  peerId,
  peerTitle,
  peerAvatar,
  translation,
  replaceWithTranslation = false,
  replyCount = 0,
  hideQuote = false,
  quotedMessage = null,
  highlightQuery = "",
  selectMode = false,
  selected = false,
  onToggleSelect,
  onStartSelect,
  onTogglePin,
  onReply,
  onReact,
  onTapReaction,
  onRemoveReactions,
  onRecall,
  onDeleteLocal,
  onDeleteForEveryone,
  canDeleteForEveryone = false,
  timeUndoMsgSecs = DEFAULT_TIME_UNDOMSG_SECS,
  onJumpToMsg,
  onOpenImage,
  onOpenVideoPip,
  onOpenProfile,
  onOpenContactCardChat,
  onLookupPhone,
  contactCardCandidates,
  mentionMembers = [],
  onForward,
  onPinToBulletinBoard,
  onSendToMiniApp,
  onOpenMiniAppCard,
  onTranslate,
  onSpeak,
  onCreateMeme,
  onHideTranslation,
  onOpenThread,
  onRetrySend,
  onDiscardFailed,
  discardDisabled = false,
  onSaveFile,
  onOpenSavedFile,
  onRevealSavedFile,
  onOpenExternal,
  onOpenGroupInviteLink,
  onReminderRsvp,
  onCopyError,
  onShowNotice,
  onVotePoll,
  onAddPollOption,
  onLockPoll,
  onRefreshPoll,
  currentUserId,
  canManagePolls,
  connectionStatus,
  onStartVoiceCall,
  callDisabledReason = null,
  blockedStickerRule = null,
  blockedStickerMode = "collapse",
  recalledDisplayMode = "show",
  onBlockSticker,
  onUnblockSticker,
  onOpenStickerPack,
  aliasByUid,
  onOpenQuickVietQr,
}: Props) {
  const { lang, locale, t } = useI18n();
  const { emojiStyle } = useEmojiStyle();
  const [menuPos, setMenuPos] = useState<{
    x: number;
    y: number;
    contextNumber?: { raw: string; normalized: string; isPhone: boolean } | null;
  } | null>(null);
  const [pickerPos, setPickerPos] = useState<PopoverLayout | null>(null);
  const [hoverActionsVisible, setHoverActionsVisible] = useState(false);
  const [reactionSearch, setReactionSearch] = useState("");
  const [recentReactions, setRecentReactions] = useState<string[]>(() => loadRecentReactions());
  const [reactionDetailPos, setReactionDetailPos] = useState<{
    layout: PopoverLayout;
    anchorTop: number;
    viewportHeight: number;
  } | null>(null);
  const [reactionWhoTab, setReactionWhoTab] = useState<string>("__all__");
  const [hoverPillPlacement, setHoverPillPlacement] = useState<HoverReactionBarPlacement | null>(
    null,
  );
  const [expandedPollVoters, setExpandedPollVoters] = useState<Record<number, boolean>>({});
  const rowRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const hoverPillRef = useRef<HTMLDivElement | null>(null);
  const moreReactBtnRef = useRef<HTMLButtonElement | null>(null);
  const reactionSummaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const hoverShowTimerRef = useRef<number | null>(null);
  const hoverHideTimerRef = useRef<number | null>(null);
  const hoverOriginRef = useRef<PointLike | null>(null);
  const hoverVisibleRef = useRef(false);
  hoverVisibleRef.current = hoverActionsVisible;
  const rowHoveredRef = useRef(false);
  const pickerOpenRef = useRef(false);
  pickerOpenRef.current = Boolean(pickerPos);
  const popoverOpenTimerRef = useRef<number | null>(null);
  const popoverCloseTimerRef = useRef<number | null>(null);
  const popoverHoverOpenedAtRef = useRef<number | null>(null);
  const [mediaError, setMediaError] = useState(false);
  const [mediaRetryKey, setMediaRetryKey] = useState(0);
  const [showOriginal, setShowOriginal] = useState(false);
  const [tempRevealed, setTempRevealed] = useState(false);
  const [recalledRevealed, setRecalledRevealed] = useState(false);
  const [pollBusy, setPollBusy] = useState(false);
  const [pollError, setPollError] = useState<string | null>(null);
  const [rsvpState, setRsvpState] = useState<{
    acceptMembers: string[];
    rejectMembers: string[];
    myResponse: 0 | 1 | 2;
    busy: boolean;
    error: string | null;
  }>({
    acceptMembers: [],
    rejectMembers: [],
    myResponse: 0,
    busy: false,
    error: null,
  });
  const [pollRetryTick, setPollRetryTick] = useState(0);
  const [newPollOption, setNewPollOption] = useState("");
  const [confirmLockPoll, setConfirmLockPoll] = useState(false);
  const [phoneCopied, setPhoneCopied] = useState(false);
  const phoneCopiedTimerRef = useRef<number | null>(null);
  const [coordsCopied, setCoordsCopied] = useState(false);
  const coordsCopiedTimerRef = useRef<number | null>(null);
  const [copiedCodeIdx, setCopiedCodeIdx] = useState<number | null>(null);
  const codeCopiedTimerRef = useRef<number | null>(null);
  const hydratedPollIdsRef = useRef<Set<number>>(new Set());
  const isMountedRef = useRef(true);
  const msgRef = useRef(msg);
  msgRef.current = msg;
  const onRefreshPollRef = useRef(onRefreshPoll);
  onRefreshPollRef.current = onRefreshPoll;
  const langRef = useRef(lang);
  langRef.current = lang;
  const pollHydrateSeqRef = useRef(0);
  const [hydratedZInstant, setHydratedZInstant] = useState<ZInstantHydratedContentDto | null>(null);
  const [zInstantHydrating, setZInstantHydrating] = useState(false);
  const [zInstantExpanded, setZInstantExpanded] = useState(false);
  const [bankCardAcctCopied, setBankCardAcctCopied] = useState(false);
  const bankCardAcctCopiedTimerRef = useRef<number | null>(null);
  const [quickReactPref, setQuickReactPref] = useState<QuickReactShortcutPref>(() =>
    loadQuickReactShortcutPref(),
  );
  const [quickReactFlyers, setQuickReactFlyers] = useState<
    Array<{ id: number; emoji: string; flight: QuickReactFlightSpec }>
  >([]);
  const [reactionPillBumpActive, setReactionPillBumpActive] = useState(false);
  const quickReactSeqRef = useRef(0);
  const quickReactStreakRef = useRef<{
    anchorX: number;
    anchorY: number;
    count: number;
    lastAt: number;
  } | null>(null);
  const quickReactTimersRef = useRef<Set<number>>(new Set());
  const reactionPillBumpTimerRef = useRef<number | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setRecentReactions(loadRecentReactions());
    return subscribeRecentReactions((next) => {
      setRecentReactions(next);
    });
  }, []);

  useEffect(() => {
    setQuickReactPref(loadQuickReactShortcutPref());
    return subscribeQuickReactShortcutPref((next) => {
      setQuickReactPref(next);
    });
  }, []);

  useEffect(() => {
    pollHydrateSeqRef.current += 1;
    setPollBusy(false);
    setPhoneCopied(false);
    setCoordsCopied(false);
    setCopiedCodeIdx(null);
    setReactionDetailPos(null);
    setQuickReactFlyers([]);
    setReactionPillBumpActive(false);
    quickReactStreakRef.current = null;
    setRsvpState({
      acceptMembers: [],
      rejectMembers: [],
      myResponse: 0,
      busy: false,
      error: null,
    });
    return () => {
      if (phoneCopiedTimerRef.current !== null) {
        window.clearTimeout(phoneCopiedTimerRef.current);
        phoneCopiedTimerRef.current = null;
      }
      if (coordsCopiedTimerRef.current !== null) {
        window.clearTimeout(coordsCopiedTimerRef.current);
        coordsCopiedTimerRef.current = null;
      }
      if (codeCopiedTimerRef.current !== null) {
        window.clearTimeout(codeCopiedTimerRef.current);
        codeCopiedTimerRef.current = null;
      }
      for (const id of quickReactTimersRef.current) {
        window.clearTimeout(id);
      }
      quickReactTimersRef.current.clear();
      if (reactionPillBumpTimerRef.current !== null) {
        window.clearTimeout(reactionPillBumpTimerRef.current);
        reactionPillBumpTimerRef.current = null;
      }
    };
  }, [msg.msg_id]);

  useEffect(() => {
    setTempRevealed(false);
  }, [msg.msg_id, blockedStickerRule?.id]);

  useEffect(() => {
    setMediaError(false);
    setMediaRetryKey(0);
  }, [msg.attachment_url, msg.msg_type]);
  useEffect(() => {
    setRecalledRevealed(false);
  }, [msg.msg_id, recalledDisplayMode]);
  const normalizedAttachmentUrl = normalizeMediaRequestUrl(msg.attachment_url);
  const recalledView = resolveRecalledBubblePresentation(
    {
      is_recalled: msg.is_recalled,
      text: msg.text,
      attachment_url: normalizedAttachmentUrl || null,
      attachment_name: msg.attachment_name,
      quote: msg.quote,
    },
    recalledDisplayMode,
    recalledRevealed,
  );
  const isRecalledTombstoneOnly = recalledView.renderAsTombstone;
  const showArchivedRecalledBody = recalledView.showArchivedBadge;
  const hasVisibleTranslation = Boolean(translation?.text && !translation?.skipped);
  const isReplaced = Boolean(replaceWithTranslation && hasVisibleTranslation && !showOriginal);
  const reminderData = !isRecalledTombstoneOnly ? parseReminderPayload(msg) : null;
  const pollData = !isRecalledTombstoneOnly && !reminderData ? parsePollPayload(msg) : null;
  const sparsePollId =
    pollData && pollData.poll_id > 0 && pollData.options.length === 0 ? pollData.poll_id : 0;
  const pollClosedFlag = Boolean(
    pollData && (pollData.closed || (pollData.expired_time > 0 && pollData.expired_time < Date.now())),
  );

  useEffect(() => {
    setPollError(null);
  }, [pollData?.poll_id]);

  useEffect(() => {
    if (sparsePollId <= 0) return;
    const onOnline = () => {
      hydratedPollIdsRef.current.delete(sparsePollId);
      setPollRetryTick((n) => n + 1);
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [sparsePollId]);

  const hasOnRefreshPoll = Boolean(onRefreshPoll);
  useEffect(() => {
    const refreshPoll = onRefreshPollRef.current;
    if (sparsePollId <= 0 || !refreshPoll) return;
    if (connectionStatus && connectionStatus !== "connected") return;
    if (hydratedPollIdsRef.current.has(sparsePollId)) return;
    const seq = ++pollHydrateSeqRef.current;
    hydratedPollIdsRef.current.add(sparsePollId);
    setPollBusy(true);
    setPollError(null);
    void Promise.resolve(refreshPoll(msgRef.current, true))
      .then((res) => {
        if (!isMountedRef.current || pollHydrateSeqRef.current !== seq) return;
        if (res === false || (typeof res === "string" && res.trim().length > 0)) {
          setPollError(
            formatPollErrorMessage(typeof res === "string" ? res : "", langRef.current, "load"),
          );
        }
      })
      .catch((err) => {
        if (!isMountedRef.current || pollHydrateSeqRef.current !== seq) return;
        setPollError(formatPollErrorMessage(err, langRef.current, "load"));
      })
      .finally(() => {
        if (isMountedRef.current && pollHydrateSeqRef.current === seq) {
          setPollBusy(false);
        }
      });
  }, [sparsePollId, hasOnRefreshPoll, connectionStatus, pollRetryTick, msg.msg_id]);

  useEffect(() => {
    if (pollClosedFlag) {
      setConfirmLockPoll(false);
      setNewPollOption("");
    }
  }, [pollClosedFlag, pollData?.poll_id]);
  const callData =
    !isRecalledTombstoneOnly && !reminderData && !pollData ? parseCallPayload(msg) : null;
  const rawContactCardData =
    !isRecalledTombstoneOnly && !reminderData && !pollData && !callData
      ? parseContactCardPayload(msg)
      : null;
  const contactCardData = rawContactCardData
    ? enrichContactCardFromCandidates(rawContactCardData, contactCardCandidates)
    : null;
  const oaListData =
    !isRecalledTombstoneOnly && !reminderData && !pollData && !callData && !contactCardData
      ? parseOaListActionPayload(msg.attachment_name)
      : null;
  const zInstantData = useMemo(
    () =>
      !isRecalledTombstoneOnly &&
      !reminderData &&
      !pollData &&
      !callData &&
      !contactCardData &&
      !oaListData
        ? parseZInstantPayload(msg.attachment_name)
        : null,
    [
      isRecalledTombstoneOnly,
      reminderData,
      pollData,
      callData,
      contactCardData,
      oaListData,
      msg.attachment_name,
    ],
  );
  useEffect(() => {
    setZInstantExpanded(false);
    const dataUrl = zInstantData?.data_url?.trim();
    if (!dataUrl) {
      setHydratedZInstant(null);
      setZInstantHydrating(false);
      return;
    }
    let cancelled = false;
    setZInstantHydrating(true);
    void bridge
      .fetchZInstantContent(dataUrl, zInstantData?.checksum, zInstantData?.bundle_data ?? null)
      .then((res) => {
        if (!cancelled) {
          setHydratedZInstant(res);
          setZInstantHydrating(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setZInstantHydrating(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [zInstantData?.data_url, zInstantData?.checksum, msg.msg_id]);
  const mergedZInstantView = useMemo(
    () =>
      zInstantData
        ? mergeZInstantHydratedContent(zInstantData, hydratedZInstant, t("zInstantDefaultCta"))
        : null,
    [zInstantData, hydratedZInstant, t],
  );
  const zInstantBankCard = useMemo(
    () =>
      zInstantData && mergedZInstantView
        ? extractBankCardFromZInstant(zInstantData, mergedZInstantView, msg.text)
        : null,
    [zInstantData, mergedZInstantView, msg.text],
  );
  const zInstantBankQrMatrix = useMemo(() => {
    if (!zInstantBankCard || !/^\d{6}$/.test(zInstantBankCard.bankBin)) return null;
    try {
      const payload = buildVietQrPayload({
        bankBin: zInstantBankCard.bankBin,
        accountNumber: zInstantBankCard.accountNumber,
        amountVnd: zInstantBankCard.amountVnd,
        description: zInstantBankCard.description,
      });
      return generateQrMatrix(payload);
    } catch {
      return null;
    }
  }, [zInstantBankCard]);
  const locationCardData =
    !isRecalledTombstoneOnly &&
    !reminderData &&
    !pollData &&
    !callData &&
    !contactCardData &&
    !oaListData &&
    !zInstantData
      ? parseLocationCardPayload(msg.attachment_name)
      : null;
  const tezaAppData = useMemo(() => {
    if (
      isRecalledTombstoneOnly ||
      reminderData ||
      pollData ||
      callData ||
      contactCardData ||
      oaListData ||
      zInstantData ||
      locationCardData
    ) {
      return null;
    }
    return parseTezaAppMessage(msg.text);
  }, [
    isRecalledTombstoneOnly,
    reminderData,
    pollData,
    callData,
    contactCardData,
    oaListData,
    zInstantData,
    locationCardData,
    msg.text,
  ]);
  const bulletinCardView = useMemo(
    () => (tezaAppData ? extractBulletinCardView(tezaAppData) : null),
    [tezaAppData],
  );
  const lanShareCardData = useMemo(() => {
    if (
      isRecalledTombstoneOnly ||
      reminderData ||
      pollData ||
      callData ||
      contactCardData ||
      oaListData ||
      zInstantData ||
      locationCardData ||
      tezaAppData
    ) {
      return null;
    }
    return parseLanShareCardMessage(msg.text);
  }, [
    isRecalledTombstoneOnly,
    reminderData,
    pollData,
    callData,
    contactCardData,
    oaListData,
    zInstantData,
    locationCardData,
    tezaAppData,
    msg.text,
  ]);
  const internetP2pCardData = useMemo(() => {
    if (
      isRecalledTombstoneOnly ||
      reminderData ||
      pollData ||
      callData ||
      contactCardData ||
      oaListData ||
      zInstantData ||
      locationCardData ||
      tezaAppData ||
      lanShareCardData
    ) {
      return null;
    }
    return parseInternetP2pCardMessage(msg.text);
  }, [
    isRecalledTombstoneOnly,
    reminderData,
    pollData,
    callData,
    contactCardData,
    oaListData,
    zInstantData,
    locationCardData,
    tezaAppData,
    lanShareCardData,
    msg.text,
  ]);
  const isE2eeUnsupported =
    !isRecalledTombstoneOnly &&
    (msg.msg_type.trim().toLowerCase() === "chat.e2ee" || isZaloE2eeCiphertext(msg.text));
  const isRichCard =
    !isE2eeUnsupported &&
    Boolean(
      reminderData ||
        pollData ||
        callData ||
        contactCardData ||
        oaListData ||
        zInstantData ||
        locationCardData ||
        tezaAppData ||
        lanShareCardData ||
        internetP2pCardData,
    );
  const isBuzz = !isE2eeUnsupported && !isRichCard && isBuzzMessage(msg);
  const isStickerKind =
    !isRecalledTombstoneOnly &&
    !isE2eeUnsupported &&
    !isRichCard &&
    isStickerMessage(msg, normalizedAttachmentUrl);
  const isVoiceKind =
    !isRecalledTombstoneOnly &&
    !isE2eeUnsupported &&
    !isRichCard &&
    isVoiceAttachment(msg, normalizedAttachmentUrl);
  const isVideoKind =
    !isRecalledTombstoneOnly &&
    !isE2eeUnsupported &&
    !isRichCard &&
    isVideoAttachment(msg, normalizedAttachmentUrl);
  const isImageKind =
    !isRecalledTombstoneOnly &&
    !isE2eeUnsupported &&
    !isRichCard &&
    !isVoiceKind &&
    !isVideoKind &&
    isImageAttachment(msg, normalizedAttachmentUrl);
  const resolvedSenderName = useMemo(() => {
    if (!msg.is_outgoing && msg.sender_id) {
      const aliased = aliasByUid?.get(msg.sender_id)?.trim();
      if (aliased) return aliased;
    }
    return msg.sender_name;
  }, [aliasByUid, msg.is_outgoing, msg.sender_id, msg.sender_name]);
  const detectedBankTransfer = useMemo(() => {
    if (
      isRecalledTombstoneOnly ||
      isRichCard ||
      isBuzz ||
      isStickerKind ||
      isVoiceKind ||
      isVideoKind ||
      isImageKind
    ) {
      return null;
    }
    return detectBankTransferInText(msg.text);
  }, [
    isRecalledTombstoneOnly,
    isRichCard,
    isBuzz,
    isStickerKind,
    isVoiceKind,
    isVideoKind,
    isImageKind,
    msg.text,
  ]);
  const isAnyMediaKind = isStickerKind || isVoiceKind || isVideoKind || isImageKind;
  const isSticker = isStickerKind && !mediaError;
  const isVoice = isVoiceKind && !mediaError;
  const isVideo = isVideoKind && !mediaError;
  const isImage = isImageKind && !mediaError;
  const isDoodleImage = isImage && isDoodleMessageType(msg.msg_type);
  const networkHealth = useNetworkHealth();
  const isGifImage =
    isImage &&
    (msg.msg_type === "chat.gif" ||
      msg.msg_type === "gif" ||
      /\.gif(?:[?#]|$)/i.test(normalizedAttachmentUrl));
  const stickerIds = useMemo(
    () => (isStickerKind ? extractStickerIdsFromMessage(msg) : { stickerId: null, cateId: null }),
    [isStickerKind, msg.msg_type, msg.attachment_name, msg.attachment_url],
  );
  const [hydratedSticker, setHydratedSticker] = useState<StickerItem | null>(() =>
    getCachedStickerDetail(stickerIds.stickerId),
  );
  useEffect(() => {
    const sid = stickerIds.stickerId;
    if (!isStickerKind || !sid) {
      setHydratedSticker(null);
      return;
    }
    const cached = getCachedStickerDetail(sid);
    setHydratedSticker(cached);
    if (isStickerDetailHydrated(sid)) {
      return;
    }
    let cancelled = false;
    void fetchStickerDetailCached(sid).then((detail) => {
      if (!cancelled && detail) {
        setHydratedSticker(detail);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isStickerKind, stickerIds.stickerId]);
  const effectiveStickerCateId =
    hydratedSticker && hydratedSticker.cate_id > 0
      ? hydratedSticker.cate_id
      : stickerIds.cateId;
  const isMediaFailed = isAnyMediaKind && mediaError;
  const nonMediaAction =
    !isRecalledTombstoneOnly && !isE2eeUnsupported && !isRichCard && !isAnyMediaKind
      ? classifyNonMediaAttachment(msg)
      : "none";
  const isExternalLinkType = isExternalLinkMessage(msg);
  const rawBodyTextForLink = getDisplayBodyText(msg);
  const msgTypeLower = (msg.msg_type || "").toLowerCase();
  const isEcardType = msgTypeLower === "chat.ecard" || msgTypeLower === "ecard";
  const primaryTextLinkUrl = useMemo(() => {
    if (!isExternalLinkType) return "";
    const pickValidLink = (input: string) => {
      for (const part of splitTextLinks(input)) {
        if (!part.url) continue;
        const norm = normalizeMediaRequestUrl(part.url);
        if (!norm) continue;
        if (isEcardType && !isExternalWebPageUrl(norm)) continue;
        return norm;
      }
      return "";
    };
    if (rawBodyTextForLink) {
      const found = pickValidLink(rawBodyTextForLink);
      if (found) return found;
    }
    const rawAttName = (msg.attachment_name || "").trim();
    if (rawAttName) {
      const foundInName = pickValidLink(rawAttName);
      if (foundInName) return foundInName;
    }
    return "";
  }, [isExternalLinkType, isEcardType, rawBodyTextForLink, msg.attachment_name]);
  const isImageLikeExternalFallback =
    /\.(?:png|jpe?g|jfif|webp|gif|bmp|avif)(?:[?#]|$)/i.test(normalizedAttachmentUrl) ||
    msgTypeLower.includes("ecard") ||
    msgTypeLower.includes("recommended");
  const externalLinkTargetUrl =
    primaryTextLinkUrl ||
    (nonMediaAction === "open_external" &&
    isRemoteMediaUrl(normalizedAttachmentUrl) &&
    !isImageLikeExternalFallback
      ? normalizedAttachmentUrl
      : "");
  const normalizedThumbUrl = normalizeMediaRequestUrl(msg.thumb_url);
  const urgencyLevel = !msg.is_recalled && (msg.urgency === 1 || msg.urgency === 2) ? msg.urgency : 0;
  const externalLinkThumbUrl =
    isExternalLinkType && Boolean(externalLinkTargetUrl) && !mediaError
      ? normalizedThumbUrl && isRemoteMediaUrl(normalizedThumbUrl)
        ? normalizedThumbUrl
        : isRemoteMediaUrl(normalizedAttachmentUrl) &&
            normalizedAttachmentUrl !== externalLinkTargetUrl
          ? normalizedAttachmentUrl
          : ""
      : "";
  const isExternalLinkCard =
    !isRecalledTombstoneOnly &&
    !isE2eeUnsupported &&
    !isRichCard &&
    !isAnyMediaKind &&
    Boolean(externalLinkTargetUrl) &&
    (nonMediaAction === "open_external" || Boolean(externalLinkThumbUrl));
  const isPlainEcardBanner =
    !isRecalledTombstoneOnly &&
    !isE2eeUnsupported &&
    !isRichCard &&
    !isAnyMediaKind &&
    !isExternalLinkCard &&
    isEcardType &&
    Boolean((msg.attachment_name || "").trim() || (isRemoteMediaUrl(normalizedAttachmentUrl) && !mediaError));
  const isFileAttachment =
    nonMediaAction === "save_file" || nonMediaAction === "file_no_url";
  const displayText = isRecalledTombstoneOnly
    ? t("recalledMessagePlaceholder")
    : isReplaced && translation?.text
      ? translation.text
      : getDisplayBodyText(msg);
  const hideRedundantExternalUrlBody =
    isExternalLinkCard &&
    !isReplaced &&
    Boolean(displayText) &&
    displayText.trim().replace(/\/+$/, "") === externalLinkTargetUrl.trim().replace(/\/+$/, "");
  const renderedDisplayText = hideRedundantExternalUrlBody ? "" : displayText;
  const activeTextStyles = useMemo(() => {
    if (
      !renderedDisplayText ||
      isReplaced ||
      isRecalledTombstoneOnly ||
      renderedDisplayText !== msg.text ||
      !msg.text_styles ||
      msg.text_styles.length === 0
    ) {
      return [];
    }
    return sanitizeTextStyleSpans(renderedDisplayText, msg.text_styles);
  }, [renderedDisplayText, isReplaced, isRecalledTombstoneOnly, msg.text, msg.text_styles]);

  const fencedCodeBlocks = useMemo(() => {
    if (!renderedDisplayText || !renderedDisplayText.includes("```")) return [];
    return splitMessageCodeSegments(renderedDisplayText).filter((seg) => seg.kind === "code_block");
  }, [renderedDisplayText]);

  const hasBlockRichContent = useMemo(() => {
    if (fencedCodeBlocks.length > 0) return true;
    if (activeTextStyles.length === 0) return false;
    if (renderedDisplayText.includes("\n")) return true;
    return activeTextStyles.some(
      (sp) =>
        sp.st.includes("lst_1") ||
        sp.st.includes("lst_2") ||
        sp.st.includes("ind_"),
    );
  }, [fencedCodeBlocks.length, activeTextStyles, renderedDisplayText]);

  const isPureEmoticon =
    emojiStyle === "retro" &&
    !msg.is_recalled &&
    !isRichCard &&
    !isBuzz &&
    activeTextStyles.length === 0 &&
    fencedCodeBlocks.length === 0 &&
    Boolean(renderedDisplayText && isPureRetroEmoticonMessage(renderedDisplayText));
  const isPlainSticker =
    isSticker &&
    !msg.quote &&
    !msg.is_recalled &&
    !renderedDisplayText &&
    !isBuzz;
  const hasTranslatableBody = Boolean(
    !msg.is_recalled && !isRichCard && getDisplayBodyText(msg).trim(),
  );
  const safeDownloadUrl =
    nonMediaAction === "save_file" &&
    (isRemoteMediaUrl(normalizedAttachmentUrl) || isDataUrl(normalizedAttachmentUrl))
      ? normalizedAttachmentUrl
      : null;
  const canCopyImage =
    isImage &&
    (isRemoteMediaUrl(normalizedAttachmentUrl) ||
      isDataImageUrl(normalizedAttachmentUrl) ||
      isBlobUrl(normalizedAttachmentUrl));
  const canTourMeme = Boolean(
    onCreateMeme &&
      !selectMode &&
      !isRichCard &&
      !isBuzz &&
      !isE2eeUnsupported &&
      !msg.is_recalled &&
      (canCopyImage ||
        (!isAnyMediaKind &&
          !isFileAttachment &&
          !isExternalLinkCard &&
          Boolean(renderedDisplayText.trim()))),
  );
  const memeSelection = menuPos && onCreateMeme && !selectMode && !isRichCard && !isBuzz && !isE2eeUnsupported
    ? canCopyImage
      ? selectMemeSource(msg, "photo")
      : !isAnyMediaKind && !isFileAttachment && !isExternalLinkCard
        ? selectMemeSource(msg, "text", renderedDisplayText)
        : null
    : null;
  const canSaveMedia = Boolean(
    onSaveFile &&
      !isRecalledTombstoneOnly &&
      (isImage || isVideo || isVoice || isSticker || isFileAttachment) &&
      (isRemoteMediaUrl(normalizedAttachmentUrl) ||
        isDataUrl(normalizedAttachmentUrl) ||
        isBlobUrl(normalizedAttachmentUrl)),
  );
  const saveMediaLabel = isFileAttachment
    ? t("drawerCtxSaveFile")
    : isVideo
      ? t("saveVideoMenu")
      : isVoice
        ? t("saveVoiceMenu")
        : isSticker
          ? t("saveStickerMenu")
          : t("saveImageMenu");
  const suggestedMediaName =
    msg.attachment_name?.trim() ||
    (isFileAttachment
      ? "download"
      : isVideo
        ? "teza-video"
        : isVoice
          ? "teza-voice"
          : isSticker
            ? "teza-sticker"
            : "teza-image");

  useEffect(() => {
    if (!menuPos && !pickerPos && !reactionDetailPos) return;
    const close = () => {
      if (popoverOpenTimerRef.current !== null) {
        window.clearTimeout(popoverOpenTimerRef.current);
        popoverOpenTimerRef.current = null;
      }
      if (popoverCloseTimerRef.current !== null) {
        window.clearTimeout(popoverCloseTimerRef.current);
        popoverCloseTimerRef.current = null;
      }
      popoverHoverOpenedAtRef.current = null;
      setMenuPos(null);
      setPickerPos(null);
      setReactionDetailPos(null);
      setReactionSearch("");
      if (!rowHoveredRef.current && hoverVisibleRef.current) {
        setHoverActionsVisible(false);
      }
    };
    const onScroll = (e: Event) => {
      const target = e.target;
      if (target instanceof Element && target.closest('[data-teza-floating-popup="true"]')) {
        return;
      }
      close();
    };
    const onOtherPopup = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail !== msg.msg_id) {
        close();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !isImeComposingEvent(e)) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("teza:close-msg-popups", onOtherPopup);
    window.addEventListener("teza:passcode-locked", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("teza:close-msg-popups", onOtherPopup);
      window.removeEventListener("teza:passcode-locked", close);
    };
  }, [menuPos, pickerPos, reactionDetailPos, msg.msg_id]);

  const clearPopoverTimers = () => {
    if (popoverOpenTimerRef.current !== null) {
      window.clearTimeout(popoverOpenTimerRef.current);
      popoverOpenTimerRef.current = null;
    }
    if (popoverCloseTimerRef.current !== null) {
      window.clearTimeout(popoverCloseTimerRef.current);
      popoverCloseTimerRef.current = null;
    }
  };

  const closeReactionPopover = () => {
    clearPopoverTimers();
    popoverHoverOpenedAtRef.current = null;
    setPickerPos(null);
    setReactionSearch("");
    if (!rowHoveredRef.current && hoverVisibleRef.current) {
      setHoverActionsVisible(false);
    }
  };

  const openReactionPopover = (anchorEl: HTMLElement | null, viaHover: boolean) => {
    clearPopoverTimers();
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
    if (!anchorEl) return;
    window.dispatchEvent(new CustomEvent("teza:close-msg-popups", { detail: msg.msg_id }));
    const rect = anchorEl.getBoundingClientRect();
    setMenuPos(null);
    setReactionDetailPos(null);
    setRecentReactions(loadRecentReactions());
    setReactionSearch("");
    popoverHoverOpenedAtRef.current = viaHover ? Date.now() : null;
    setPickerPos(
      computeReactionPopoverPosition(rect, {
        width: window.innerWidth,
        height: window.innerHeight,
      }),
    );
  };

  const openReactionDetail = (anchorEl: HTMLElement | null) => {
    if (!anchorEl) return;
    window.dispatchEvent(new CustomEvent("teza:close-msg-popups", { detail: msg.msg_id }));
    setMenuPos(null);
    closeReactionPopover();
    setReactionWhoTab("__all__");
    const rect = anchorEl.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const layout = computeReactionPopoverPosition(
      rect,
      { width: window.innerWidth, height: viewportHeight },
      REACTION_DETAIL_POPOVER_WIDTH,
      REACTION_DETAIL_POPOVER_HEIGHT,
    );
    setReactionDetailPos({ layout, anchorTop: rect.top, viewportHeight });
  };

  const schedulePopoverOpen = (anchorEl: HTMLElement | null) => {
    if (popoverCloseTimerRef.current !== null) {
      window.clearTimeout(popoverCloseTimerRef.current);
      popoverCloseTimerRef.current = null;
    }
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
    if (pickerOpenRef.current || !anchorEl) return;
    if (popoverOpenTimerRef.current !== null) {
      window.clearTimeout(popoverOpenTimerRef.current);
    }
    popoverOpenTimerRef.current = window.setTimeout(() => {
      popoverOpenTimerRef.current = null;
      openReactionPopover(anchorEl, true);
    }, REACTION_POPOVER_HOVER_OPEN_DELAY_MS);
  };

  const schedulePopoverClose = () => {
    if (popoverOpenTimerRef.current !== null) {
      window.clearTimeout(popoverOpenTimerRef.current);
      popoverOpenTimerRef.current = null;
    }
    if (!pickerOpenRef.current) return;
    if (popoverCloseTimerRef.current !== null) {
      window.clearTimeout(popoverCloseTimerRef.current);
    }
    popoverCloseTimerRef.current = window.setTimeout(() => {
      popoverCloseTimerRef.current = null;
      closeReactionPopover();
    }, REACTION_POPOVER_HOVER_CLOSE_DELAY_MS);
  };

  const handlePickReaction = (emoji: string, opts?: { keepHoverOpen?: boolean }) => {
    setRecentReactions(recordRecentReaction(emoji));
    if (onTapReaction) {
      onTapReaction(msg, emoji);
    } else {
      onReact(msg, emoji);
    }
    closeReactionPopover();
    if (!opts?.keepHoverOpen) {
      scheduleHoverHide(true);
    }
  };

  const handleRemoveOwnReactions = () => {
    if (onRemoveReactions) {
      onRemoveReactions(msg);
    } else if (reactionSummary.myEmojis.length > 0) {
      onReact(msg, reactionSummary.myEmojis[0]);
    }
    closeReactionPopover();
  };

  const measureHoverPillPlacement = () => {
    const rowEl = rowRef.current;
    const bubbleEl = bubbleRef.current;
    if (!rowEl || !bubbleEl) return;
    const rowRect = rowEl.getBoundingClientRect();
    const bubbleRect = bubbleEl.getBoundingClientRect();
    const pillWidth = hoverPillRef.current?.offsetWidth || 228;
    setHoverPillPlacement(
      computeHoverReactionBarPlacement({
        isOutgoing: msg.is_outgoing,
        rowWidth: rowRect.width,
        bubbleLeftInRow: bubbleRect.left - rowRect.left,
        bubbleRightInRow: bubbleRect.right - rowRect.left,
        bubbleTopInViewport: bubbleRect.top,
        pillWidth,
      }),
    );
  };

  const clearHoverTimers = () => {
    if (hoverShowTimerRef.current !== null) {
      window.clearTimeout(hoverShowTimerRef.current);
      hoverShowTimerRef.current = null;
    }
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
    clearPopoverTimers();
  };

  const scheduleHoverShow = (point: PointLike) => {
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
    if (hoverVisibleRef.current) return;
    hoverOriginRef.current = point;
    if (hoverShowTimerRef.current !== null) {
      window.clearTimeout(hoverShowTimerRef.current);
    }
    hoverShowTimerRef.current = window.setTimeout(() => {
      hoverShowTimerRef.current = null;
      measureHoverPillPlacement();
      setHoverActionsVisible(true);
    }, HOVER_REACTION_SHOW_DELAY_MS);
  };

  const scheduleHoverHide = (immediate = false) => {
    if (hoverShowTimerRef.current !== null) {
      window.clearTimeout(hoverShowTimerRef.current);
      hoverShowTimerRef.current = null;
    }
    hoverOriginRef.current = null;
    if (!immediate && pickerOpenRef.current) return;
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
    if (immediate) {
      rowHoveredRef.current = false;
      setHoverActionsVisible(false);
      return;
    }
    hoverHideTimerRef.current = window.setTimeout(() => {
      hoverHideTimerRef.current = null;
      rowHoveredRef.current = false;
      setHoverActionsVisible(false);
    }, HOVER_REACTION_HIDE_DELAY_MS);
  };

  useEffect(() => {
    if (selectMode || msg.is_outgoing || msg.is_recalled || msg.send_status) {
      clearHoverTimers();
      rowHoveredRef.current = false;
      hoverOriginRef.current = null;
      popoverHoverOpenedAtRef.current = null;
      setPickerPos(null);
      setReactionDetailPos(null);
      setHoverActionsVisible(false);
    }
    return () => {
      clearHoverTimers();
    };
  }, [selectMode, msg.is_outgoing, msg.is_recalled, msg.send_status]);

  const directHoverReactions = useMemo(
    () => getDirectHoverReactions(recentReactions, MAX_DIRECT_HOVER_REACTIONS),
    [recentReactions],
  );

  const reactionSearchResults = useMemo(
    () => (pickerPos && reactionSearch.trim() ? filterReactionEmojis(reactionSearch) : []),
    [pickerPos, reactionSearch],
  );

  const handleCopy = () => {
    let textToCopy = isReplaced && translation?.text ? translation.text : msg.text;
    if (tezaAppData) {
      if (bulletinCardView?.variant === "bulletin") {
        textToCopy =
          bulletinCardView.title &&
          bulletinCardView.content &&
          bulletinCardView.title !== bulletinCardView.content
            ? `${bulletinCardView.title}\n${bulletinCardView.content}`
            : bulletinCardView.content || bulletinCardView.title;
      } else if (bulletinCardView?.variant === "comment") {
        textToCopy = bulletinCardView.text;
      } else {
        textToCopy = formatTezaAppPreview(msg.text);
      }
    } else if (zInstantBankCard) {
      textToCopy = [
        zInstantBankCard.bankName,
        `STK: ${zInstantBankCard.accountNumber}`,
        zInstantBankCard.accountHolder ? `Chủ TK: ${zInstantBankCard.accountHolder}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    } else if (mergedZInstantView?.copyText) {
      textToCopy = mergedZInstantView.copyText;
    }
    void copyTextReliable(textToCopy).catch((err) => onCopyError?.(err));
    setMenuPos(null);
  };

  const handleCopyContactPhone = (phone: string) => {
    const clean = phone.trim();
    if (!clean) return;
    void copyTextReliable(clean)
      .then(() => {
        setPhoneCopied(true);
        if (phoneCopiedTimerRef.current !== null) {
          window.clearTimeout(phoneCopiedTimerRef.current);
        }
        phoneCopiedTimerRef.current = window.setTimeout(() => {
          phoneCopiedTimerRef.current = null;
          setPhoneCopied(false);
        }, 1800);
      })
      .catch((err) => onCopyError?.(err));
  };

  const handleCopyLocationCoords = (lat: number, lng: number) => {
    const text = formatLocationCoords(lat, lng);
    void copyTextReliable(text)
      .then(() => {
        setCoordsCopied(true);
        if (coordsCopiedTimerRef.current !== null) {
          window.clearTimeout(coordsCopiedTimerRef.current);
        }
        coordsCopiedTimerRef.current = window.setTimeout(() => {
          coordsCopiedTimerRef.current = null;
          setCoordsCopied(false);
        }, 1800);
      })
      .catch((err) => onCopyError?.(err));
  };

  const handleCopyImage = () => {
    if (!canCopyImage) return;
    setMenuPos(null);
    void copyImageReliable(normalizedAttachmentUrl).catch((err) => onCopyError?.(err));
  };

  const handleSaveMedia = () => {
    if (!canSaveMedia || !onSaveFile) return;
    setMenuPos(null);
    const run = async () => {
      const targetUrl = isBlobUrl(normalizedAttachmentUrl)
        ? await blobUrlToDataUrl(normalizedAttachmentUrl)
        : normalizedAttachmentUrl;
      onSaveFile(targetUrl, suggestedMediaName, {
        threadId: msg.thread_id,
        msgId: msg.msg_id,
      });
    };
    void run().catch((err) => onCopyError?.(err));
  };

  const handleOpenExternalLink = (url: string) => {
    if (onOpenGroupInviteLink) {
      const inviteLink = validateZaloGroupInviteUrl(url);
      if (inviteLink) {
        onOpenGroupInviteLink(inviteLink);
        return;
      }
    }
    if (onOpenExternal) {
      onOpenExternal(url);
    } else {
      void bridge.openExternalUrl(url).catch((err) => onCopyError?.(err));
    }
  };

  const handleReminderRsvpClick = async (eventId: string, accept: boolean) => {
    if (!onReminderRsvp || rsvpState.busy || !eventId) return;
    setRsvpState((prev) => ({ ...prev, busy: true, error: null }));
    try {
      const res = await onReminderRsvp(msg, eventId, accept);
      const myKey = (currentUserId || "me").trim().replace(/_\d+$/, "");
      if (res && typeof res === "object") {
        setRsvpState({
          acceptMembers: Array.isArray(res.accept_members) ? res.accept_members : [],
          rejectMembers: Array.isArray(res.reject_members) ? res.reject_members : [],
          myResponse: accept ? 1 : 2,
          busy: false,
          error: null,
        });
      } else {
        setRsvpState((prev) => {
          const nextAccept = prev.acceptMembers.filter(
            (u) => u.trim().replace(/_\d+$/, "") !== myKey,
          );
          const nextReject = prev.rejectMembers.filter(
            (u) => u.trim().replace(/_\d+$/, "") !== myKey,
          );
          if (accept) nextAccept.push(myKey);
          else nextReject.push(myKey);
          return {
            acceptMembers: nextAccept,
            rejectMembers: nextReject,
            myResponse: accept ? 1 : 2,
            busy: false,
            error: null,
          };
        });
      }
    } catch (err) {
      const clean = String(err).replace(/^Error:\s*/i, "").trim();
      setRsvpState((prev) => ({
        ...prev,
        busy: false,
        error:
          clean ||
          (lang === "en"
            ? "Failed to update RSVP"
            : lang === "ko"
              ? "참석 여부 업데이트 실패"
              : "Không thể gửi phản hồi nhắc hẹn"),
      }));
    }
  };

  const bubbleCornerClass = msg.is_outgoing
    ? groupedWithPrev && groupedWithNext
      ? "rounded-2xl rounded-r-[6px]"
      : groupedWithPrev && !groupedWithNext
        ? "rounded-2xl rounded-tr-[6px]"
        : !groupedWithPrev && groupedWithNext
          ? "rounded-2xl rounded-tr-[4px] rounded-br-[6px]"
          : "rounded-2xl rounded-tr-[4px]"
    : groupedWithPrev && groupedWithNext
      ? "rounded-2xl rounded-l-[6px]"
      : groupedWithPrev && !groupedWithNext
        ? "rounded-2xl rounded-tl-[6px]"
        : !groupedWithPrev && groupedWithNext
          ? "rounded-2xl rounded-tl-[4px] rounded-bl-[6px]"
          : "rounded-2xl rounded-tl-[4px]";

  const hasTranslationPanel = Boolean(
    translation &&
      !isReplaced &&
      (!translation.skipped || Boolean(translation.note)) &&
      (!replaceWithTranslation ||
        showOriginal ||
        Boolean(translation.error) ||
        Boolean(translation.note)),
  );
  const visibleReactions = useMemo(() => normalizeReactions(msg.reactions), [msg.reactions]);
  const reactionSummary = useMemo(
    () => summarizeBubbleReactions(visibleReactions, 3),
    [visibleReactions],
  );
  const normalizedReactionActors = useMemo(
    () => normalizeReactionActors(msg.reaction_actors, currentUserId),
    [msg.reaction_actors, currentUserId],
  );
  const groupedReactionPeople = useMemo(
    () => groupReactionActorsByPerson(normalizedReactionActors),
    [normalizedReactionActors],
  );

  const resolveReactionActorDisplay = (actorId: string, me: boolean) => {
    if (me) {
      return { label: t("youLabel"), avatar: "", clickableUid: null as string | null };
    }
    const aliasedActor = actorId ? aliasByUid?.get(actorId)?.trim() : "";
    const mentionMember = mentionMembers.find((m) => m.id === actorId);
    const matchedContact = contactCardCandidates?.find((c) => c.userId === actorId);
    const isDirectPeer = threadKind === "direct" && (!peerId || actorId === peerId);
    const label =
      aliasedActor ||
      mentionMember?.name ||
      matchedContact?.displayName ||
      (isDirectPeer && peerTitle ? peerTitle : "") ||
      (actorId === msg.sender_id && resolvedSenderName ? resolvedSenderName : actorId);
    const avatar =
      matchedContact?.avatar ||
      (isDirectPeer && peerAvatar ? peerAvatar : "") ||
      (actorId === msg.sender_id && senderAvatar ? senderAvatar : "");
    const clickableUid =
      onOpenProfile && actorId && actorId !== "me" && actorId !== "0" ? actorId : null;
    return { label, avatar, clickableUid };
  };

  const reactionQuickTooltip = formatReactionQuickTooltip(
    groupedReactionPeople,
    reactionSummary,
    (actorId, me) => resolveReactionActorDisplay(actorId, me).label,
    (count) => t("reactionAndOthers", { count }),
    5,
  );

  useEffect(() => {
    if (!reactionDetailPos) return;
    if (reactionSummary.totalCount === 0) {
      setReactionDetailPos(null);
      setReactionWhoTab("__all__");
      return;
    }
    if (
      reactionWhoTab !== "__all__" &&
      !reactionSummary.sorted.some((item) => item.emoji === reactionWhoTab)
    ) {
      setReactionWhoTab("__all__");
    }
  }, [reactionDetailPos, reactionSummary, reactionWhoTab]);

  const canInteractReactions = !selectMode && !msg.is_recalled && !msg.send_status;
  const canShowHoverReactions = canShowHoverReactionTrigger({
    isOutgoing: msg.is_outgoing,
    selectMode,
    isRecalled: msg.is_recalled,
    hasSendStatus: Boolean(msg.send_status),
  });
  const useInlineMeta = Boolean(
    renderedDisplayText &&
      !isBuzz &&
      !isPureEmoticon &&
      !isRichCard &&
      !hasBlockRichContent &&
      !isPlainSticker &&
      !hasTranslationPanel &&
      visibleReactions.length === 0 &&
      !isReplaced &&
      !(replaceWithTranslation && translation?.loading) &&
      msg.send_status !== "failed" &&
      !(replyCount > 0 && onOpenThread),
  );
  const msgTtlMs = !msg.is_recalled && (msg.ttl_ms ?? 0) > 0 ? msg.ttl_ms! : 0;
  const msgTtlTooltip = useMemo(() => {
    if (msgTtlMs <= 0) return "";
    const duration = formatTtlLabel(msgTtlMs, lang);
    const nowMs = Date.now();
    const msgMs = msg.ts < 1_000_000_000_000 ? msg.ts * 1000 : msg.ts;
    if (msgMs > 0 && msgMs + msgTtlMs <= nowMs) {
      return t("ttlMessageExpiredTooltip", { duration });
    }
    const remaining = formatTtlRemaining(msg.ts, msgTtlMs, nowMs, lang);
    return t("ttlMessageTooltip", { duration, remaining: remaining || duration });
  }, [msgTtlMs, msg.ts, lang, t]);

  const inlineMetaWidthPx =
    48 +
    (msg.is_outgoing && !msg.is_recalled ? (isSeen ? 18 : 16) : 0) +
    (msg.is_pinned ? 16 : 0) +
    (msgTtlMs > 0 ? 16 : 0);

  const timestampEl = (
    <span
      data-no-copy="true"
      className={`inline-flex select-none items-center gap-1 text-[11px] leading-none tabular-nums ${
        isPlainSticker ? "rounded-full px-2 py-0.5" : ""
      }`}
      style={{
        color: isPlainSticker
          ? "var(--pill-text)"
          : msg.is_outgoing
            ? "var(--text-bubble-out-meta, var(--text-secondary))"
            : "var(--text-secondary)",
        background: isPlainSticker ? "var(--pill-bg)" : undefined,
      }}
    >
      {msg.is_pinned && (
        <span title={t("pinnedBadgeTitle")} className="inline-flex items-center">
          <Pin
            className="h-3 w-3 rotate-45"
            style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
          />
        </span>
      )}
      {msgTtlMs > 0 && (
        <span
          data-testid="msg-ttl-indicator"
          title={msgTtlTooltip}
          className="inline-flex items-center opacity-80"
        >
          <Timer className="h-3 w-3" />
        </span>
      )}
      <span>{formatClock(msg.ts)}</span>
      {msg.is_outgoing && !msg.is_recalled && msg.send_status === "sending" && (
        <span
          title={
            msg.send_retry_attempt && msg.send_retry_max
              ? t("retryingSendStatus", {
                  attempt: msg.send_retry_attempt,
                  max: msg.send_retry_max,
                })
              : t("sendingStatus")
          }
        >
          <Loader2 className="h-3 w-3 animate-spin" />
        </span>
      )}
      {msg.is_outgoing && !msg.is_recalled && !msg.send_status && (
        isSeen ? (
          <span title={t("youSeenStatus")}>
            <CheckCheck className="h-3.5 w-3.5" style={{ color: "var(--link-out)" }} />
          </span>
        ) : (
          <span title={t("youSentStatus")}>
            <Check className="h-3 w-3 opacity-80" />
          </span>
        )
      )}
    </span>
  );

  const effectiveBlockedStickerRule =
    !msg.is_outgoing && !msg.is_recalled ? blockedStickerRule : null;
  const stickerIdentity = isStickerKind ? extractStickerIdentity(msg) : null;
  const canBlockStickerSingle = Boolean(
    !msg.is_outgoing &&
      isStickerKind &&
      !msg.is_recalled &&
      !msg.send_status &&
      onBlockSticker &&
      stickerIdentity &&
      (stickerIdentity.stickerId || stickerIdentity.fallbackUrl),
  );
  const canBlockStickerCategory = Boolean(
    !msg.is_outgoing &&
      isStickerKind &&
      !msg.is_recalled &&
      !msg.send_status &&
      onBlockSticker &&
      stickerIdentity?.cateId,
  );
  const hasBlockStickerActions = canBlockStickerSingle || canBlockStickerCategory;

  const isBlockedStickerHidden = Boolean(effectiveBlockedStickerRule && !tempRevealed);
  const isHoverPillVisible = Boolean(pickerPos) || hoverActionsVisible;

  useEffect(() => {
    if (!isHoverPillVisible || isBlockedStickerHidden) return;
    measureHoverPillPlacement();
  }, [isHoverPillVisible, isBlockedStickerHidden, reactionSummary.totalCount, msg.is_outgoing]);

  if (effectiveBlockedStickerRule && !tempRevealed) {
    if (blockedStickerMode === "hide") {
      return null;
    }
    return (
      <div
        id={`msg-${msg.msg_id}`}
        className="flex justify-start"
        style={{
          marginTop: groupedWithPrev
            ? "var(--msg-gap-grouped)"
            : threadKind === "group"
              ? "var(--msg-gap-group-chat)"
              : "var(--msg-gap-group)",
        }}
      >
        {!msg.is_outgoing && threadKind === "group" && (
          <div className="mr-2 w-7 shrink-0" />
        )}
        <div
          className={`inline-flex max-w-[78%] flex-wrap items-center gap-2 rounded-full px-3 py-1 text-[12px] ${
            highlighted ? "ring-2 ring-sky-400" : ""
          }`}
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          <EyeOff className="h-3.5 w-3.5 shrink-0 opacity-75" />
          <span className="truncate">{t("blockedStickerHiddenPill")}</span>
          <button
            type="button"
            onClick={() => setTempRevealed(true)}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition hover:opacity-85"
            style={{
              background: "var(--chip-bg)",
              color: "var(--text-primary)",
            }}
          >
            <Eye className="h-3 w-3" />
            <span>{t("blockedStickerShowOnce")}</span>
          </button>
          {onUnblockSticker && (
            <button
              type="button"
              onClick={() => onUnblockSticker(effectiveBlockedStickerRule.id)}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition hover:opacity-85"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <span>{t("blockedStickerUnblock")}</span>
            </button>
          )}
          <span className="text-[10.5px] tabular-nums opacity-70">{formatClock(msg.ts)}</span>
        </div>
      </div>
    );
  }

  const isQuickReactClickMatch = (e: ReactMouseEvent<HTMLDivElement>): boolean => {
    if (quickReactPref.modifier === "off") return false;
    const target = e.target instanceof Element ? e.target : null;
    if (!target || !rowRef.current?.contains(target)) return false;
    const interactiveEl = target.closest(
      'a, button, input, textarea, select, audio, video, [contenteditable="true"], [data-no-dblclick-reply="true"]',
    );
    const isInteractiveTarget =
      Boolean(interactiveEl) && !interactiveEl?.hasAttribute("data-quick-react-target");
    const selectedText = window.getSelection()?.toString() ?? "";
    return shouldTriggerBubbleQuickReactClick({
      modifier: quickReactPref.modifier,
      selectMode,
      isRecalled: msg.is_recalled,
      hasSendStatus: Boolean(msg.send_status),
      isInteractiveTarget,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      button: e.button,
      selectedText,
    });
  };

  const handleRowMouseDownCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (isQuickReactClickMatch(e)) {
      e.preventDefault();
    }
  };

  const handleRowClickCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!isQuickReactClickMatch(e)) return;
    e.preventDefault();
    e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    const emoji = quickReactPref.emoji;
    handlePickReaction(emoji, { keepHoverOpen: false });

    const bubbleRect = bubbleRef.current?.getBoundingClientRect();
    if (!bubbleRect || (bubbleRect.width <= 0 && bubbleRect.height <= 0)) {
      return;
    }
    const targetRect = reactionSummaryBtnRef.current?.getBoundingClientRect() ?? null;
    const now = Date.now();
    const prevStreak = quickReactStreakRef.current;
    const inStreak = prevStreak !== null && now - prevStreak.lastAt <= QUICK_REACT_STREAK_WINDOW_MS;
    const burstIndex = inStreak ? prevStreak.count : 0;
    const flight = computeQuickReactFlight({
      bubbleRect,
      targetRect,
      pointer: { x: e.clientX, y: e.clientY },
      streakAnchor: inStreak ? { x: prevStreak.anchorX, y: prevStreak.anchorY } : null,
      burstIndex,
      jitter: Math.random(),
    });
    quickReactStreakRef.current = {
      anchorX: flight.startX,
      anchorY: flight.startY,
      count: burstIndex + 1,
      lastAt: now,
    };

    const flyerId = ++quickReactSeqRef.current;
    setQuickReactFlyers((prev) => {
      const next = [...prev, { id: flyerId, emoji, flight }];
      return next.length > QUICK_REACT_MAX_PARTICLES
        ? next.slice(next.length - QUICK_REACT_MAX_PARTICLES)
        : next;
    });

    const bumpTimer = window.setTimeout(() => {
      quickReactTimersRef.current.delete(bumpTimer);
      if (!isMountedRef.current) return;
      setReactionPillBumpActive(false);
      window.requestAnimationFrame(() => {
        if (!isMountedRef.current) return;
        setReactionPillBumpActive(true);
        if (reactionPillBumpTimerRef.current !== null) {
          window.clearTimeout(reactionPillBumpTimerRef.current);
        }
        reactionPillBumpTimerRef.current = window.setTimeout(() => {
          reactionPillBumpTimerRef.current = null;
          if (isMountedRef.current) {
            setReactionPillBumpActive(false);
          }
        }, 260);
      });
    }, flight.landBumpDelayMs);
    quickReactTimersRef.current.add(bumpTimer);

    const removeTimer = window.setTimeout(() => {
      quickReactTimersRef.current.delete(removeTimer);
      if (!isMountedRef.current) return;
      setQuickReactFlyers((prev) => prev.filter((item) => item.id !== flyerId));
    }, flight.durationMs + 50);
    quickReactTimersRef.current.add(removeTimer);
  };

  const handleRowClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (selectMode && !msg.send_status) {
      onToggleSelect?.(msg.msg_id, e.shiftKey);
      return;
    }
    if (!e.ctrlKey) return;
    const target = e.target instanceof Element ? e.target : null;
    const isInteractiveTarget = Boolean(
      target?.closest(
        'a, button, input, textarea, select, audio, video, [contenteditable="true"], [data-no-dblclick-reply="true"]',
      ),
    );
    const selectedText = window.getSelection()?.toString() ?? "";
    if (
      shouldTriggerBubbleCtrlClickReply({
        selectMode,
        isRecalled: msg.is_recalled,
        hasSendStatus: Boolean(msg.send_status),
        isInteractiveTarget,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        button: e.button,
        selectedText,
      })
    ) {
      e.preventDefault();
      e.stopPropagation();
      window.getSelection()?.removeAllRanges();
      onReply(msg);
    }
  };

  const handleRowDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target instanceof Element ? e.target : null;
    const isInteractiveTarget = Boolean(
      target?.closest(
        'a, button, input, textarea, select, audio, video, [contenteditable="true"], [data-no-dblclick-reply="true"]',
      ),
    );
    const isRowBackground = e.target === e.currentTarget;
    const selectedText = window.getSelection()?.toString() ?? "";
    const recentQuickReact = Boolean(
      quickReactStreakRef.current && Date.now() - quickReactStreakRef.current.lastAt <= 650,
    );
    if (
      shouldTriggerBubbleDoubleClickReply({
        selectMode,
        isRecalled: msg.is_recalled,
        hasSendStatus: Boolean(msg.send_status),
        isInteractiveTarget,
        isRowBackground,
        selectedText,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        recentQuickReact,
      })
    ) {
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      onReply(msg);
    }
  };

  const hoverPillPosStyle: CSSProperties = (() => {
    if (!hoverPillPlacement) {
      return { right: 0, top: "50%" };
    }
    const horizontal: CSSProperties =
      hoverPillPlacement.side === "left"
        ? { left: `${hoverPillPlacement.offsetPx}px` }
        : { right: `${hoverPillPlacement.offsetPx}px` };
    if (hoverPillPlacement.mode === "beside") {
      return { ...horizontal, top: "50%" };
    }
    if (hoverPillPlacement.mode === "above-corner") {
      return { ...horizontal, bottom: "calc(100% - 4px)" };
    }
    return { ...horizontal, top: "calc(100% - 4px)" };
  })();
  const isHoverPillCenteredY = !hoverPillPlacement || hoverPillPlacement.mode === "beside";

  return (
    <div
      ref={rowRef}
      id={`msg-${msg.msg_id}`}
      data-msg-row-id={msg.msg_id}
      onMouseDownCapture={handleRowMouseDownCapture}
      onClickCapture={handleRowClickCapture}
      onClick={handleRowClick}
      onDoubleClick={handleRowDoubleClick}
      onWheel={canShowHoverReactions ? () => scheduleHoverHide(true) : undefined}
      className={`group relative flex ${msg.is_outgoing ? "justify-end" : "justify-start"} ${
        isHoverPillVisible ? "z-30" : ""
      } ${selectMode ? "cursor-pointer rounded-xl px-1.5 py-0.5 transition" : ""}`}
      style={{
        marginTop: groupedWithPrev
          ? "var(--msg-gap-grouped)"
          : threadKind === "group"
            ? "var(--msg-gap-group-chat)"
            : "var(--msg-gap-group)",
        ...(selectMode && selected ? { background: "var(--accent-soft)" } : undefined),
      }}
    >
      {selectMode && (
        <div
          className={`order-0 flex shrink-0 items-center self-center ${
            msg.is_outgoing ? "mr-auto pr-2.5" : "mr-2.5"
          }`}
        >
          <div
            className={`flex h-5 w-5 items-center justify-center rounded-full border transition ${
              msg.send_status ? "opacity-35" : ""
            }`}
            style={{
              background: selected ? "var(--accent)" : "transparent",
              borderColor: selected ? "var(--accent)" : "var(--text-secondary)",
              color: selected ? "var(--text-on-accent)" : undefined,
            }}
          >
            {selected && <Check className="h-3 w-3" />}
          </div>
        </div>
      )}

      {!msg.is_outgoing && threadKind === "group" && (
        <div
          data-no-copy="true"
          className="order-1 mt-0.5 mr-2.5 flex w-7 shrink-0 select-none items-start justify-center self-start"
        >
          {!groupedWithPrev && (
            <button
              type="button"
              disabled={!onOpenProfile || !msg.sender_id}
              onClick={() => msg.sender_id && onOpenProfile?.(msg.sender_id)}
              title={t("viewProfileTitle")}
              className="rounded-full transition hover:opacity-85"
            >
              <ThreadAvatar
                avatar={senderAvatar || ""}
                title={resolvedSenderName}
                kind="direct"
                size="xs"
                userId={msg.sender_id}
              />
            </button>
          )}
        </div>
      )}

      {canShowHoverReactions && (
        <div
          ref={hoverPillRef}
          data-testid="msg-hover-reactions"
          data-no-copy="true"
          data-no-dblclick-reply="true"
          data-hover-visible={isHoverPillVisible ? "true" : "false"}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onMouseEnter={() => {
            rowHoveredRef.current = true;
            if (hoverHideTimerRef.current !== null) {
              window.clearTimeout(hoverHideTimerRef.current);
              hoverHideTimerRef.current = null;
            }
          }}
          onMouseLeave={() => scheduleHoverHide(false)}
          onFocus={() => {
            measureHoverPillPlacement();
            setHoverActionsVisible(true);
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              scheduleHoverHide(false);
            }
          }}
          className={`teza-reaction-hover-bar absolute z-20 flex select-none flex-nowrap items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-0.5 shadow-md transition-[opacity,scale] duration-150 ${
            isHoverPillCenteredY ? "-translate-y-1/2" : ""
          } ${
            isHoverPillVisible
              ? "pointer-events-auto scale-100 opacity-100"
              : "pointer-events-none scale-95 opacity-0 focus-within:pointer-events-auto focus-within:scale-100 focus-within:opacity-100"
          }`}
          style={{
            ...hoverPillPosStyle,
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {hoverPillPlacement?.mode === "beside" && hoverPillPlacement.side === "left" && (
            <div
              aria-hidden="true"
              className="pointer-events-auto absolute -left-3 inset-y-0 w-3"
            />
          )}
          {directHoverReactions.map((emoji) => {
            const active = visibleReactions.some((r) => r.emoji === emoji && r.me);
            const reactionTitle = active
              ? t("reactionTapPlusOneTitle", { emoji })
              : t("reactWithTitle", { emoji });
            return (
              <button
                key={emoji}
                type="button"
                data-testid="msg-hover-reaction-btn"
                data-emoji={emoji}
                aria-pressed={active}
                aria-label={reactionTitle}
                title={reactionTitle}
                onClick={() => handlePickReaction(emoji, { keepHoverOpen: true })}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-transform duration-150 hover:scale-125 active:scale-95"
                style={
                  active
                    ? {
                        background: "var(--accent-soft)",
                        boxShadow: "inset 0 0 0 1px var(--accent)",
                      }
                    : undefined
                }
              >
                <EmojiGlyph emoji={emoji} size={15} />
              </button>
            );
          })}
          {reactionSummary.hasMine && (
            <button
              type="button"
              data-testid="msg-hover-remove-reactions-btn"
              aria-label={t("reactionRemoveAllMineTitle")}
              title={t("reactionRemoveAllMineTitle")}
              onClick={() => {
                handleRemoveOwnReactions();
                scheduleHoverHide(true);
              }}
              className="hover-surface inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition active:scale-95"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <span
            aria-hidden="true"
            className="mx-0.5 h-3.5 w-px shrink-0 opacity-60"
            style={{ background: "var(--border-subtle)" }}
          />
          <button
            ref={moreReactBtnRef}
            type="button"
            data-testid="msg-more-reactions-btn"
            aria-label={t("moreReactionsTitle")}
            aria-haspopup="dialog"
            aria-expanded={Boolean(pickerPos)}
            title={t("moreReactionsTitle")}
            onMouseEnter={() => schedulePopoverOpen(moreReactBtnRef.current)}
            onMouseLeave={() => schedulePopoverClose()}
            onClick={(e) => {
              e.stopPropagation();
              if (pickerPos) {
                if (
                  shouldToggleCloseReactionPopoverOnClick(
                    true,
                    popoverHoverOpenedAtRef.current,
                    Date.now(),
                  )
                ) {
                  closeReactionPopover();
                } else {
                  popoverHoverOpenedAtRef.current = null;
                }
                return;
              }
              openReactionPopover(e.currentTarget, false);
            }}
            className="hover-surface inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition"
            style={{
              color: pickerPos ? "var(--accent)" : "var(--text-secondary)",
              background: pickerPos ? "var(--accent-soft)" : undefined,
            }}
          >
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform duration-150 ${
                pickerPos ? "rotate-180" : ""
              }`}
            />
          </button>
        </div>
      )}

      {pickerPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            data-teza-floating-popup="true"
            data-testid="reaction-picker-popover"
            role="dialog"
            aria-label={t("moreReactionsTitle")}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onMouseEnter={() => {
              clearPopoverTimers();
              if (hoverHideTimerRef.current !== null) {
                window.clearTimeout(hoverHideTimerRef.current);
                hoverHideTimerRef.current = null;
              }
            }}
            onMouseLeave={() => schedulePopoverClose()}
            className="teza-anim-pop fixed z-[80] flex flex-col overflow-visible"
            style={{
              left: `${pickerPos.left}px`,
              top: `${pickerPos.top}px`,
              width: `${pickerPos.width}px`,
              maxHeight: `${pickerPos.maxHeight}px`,
            }}
          >
            <div
              aria-hidden="true"
              className={`pointer-events-auto absolute inset-x-0 h-3 ${
                pickerPos.placement === "above" ? "-bottom-2.5" : "-top-2.5"
              }`}
            />
            <div
              className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl shadow-2xl"
              style={{
                maxHeight: `${pickerPos.maxHeight}px`,
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
              }}
            >
            <div
              className="flex items-center justify-between gap-1 border-b px-2.5 py-2"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              {PINNED_POPOVER_REACTIONS.map((emoji) => {
                const active = visibleReactions.some((r) => r.emoji === emoji && r.me);
                return (
                  <button
                    key={emoji}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handlePickReaction(emoji)}
                    title={active ? t("reactionTapPlusOneTitle", { emoji }) : t("reactWithTitle", { emoji })}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full transition-transform duration-150 hover:scale-125 active:scale-95"
                    style={
                      active
                        ? {
                            background: "var(--accent-soft)",
                            boxShadow: "inset 0 0 0 1px var(--accent)",
                          }
                        : undefined
                    }
                  >
                    <EmojiGlyph emoji={emoji} size={20} />
                  </button>
                );
              })}
            </div>

            <div
              className="border-b px-2.5 py-1.5"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <div
                className="flex items-center gap-1.5 rounded-lg px-2 py-1"
                style={{
                  background: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <Search className="h-3.5 w-3.5 shrink-0 opacity-65" />
                <input
                  type="text"
                  value={reactionSearch}
                  onChange={(e) => setReactionSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !isImeComposingEvent(e)) {
                      if (reactionSearchResults.length > 0) {
                        e.preventDefault();
                        handlePickReaction(reactionSearchResults[0]);
                      }
                    }
                  }}
                  placeholder={t("reactionSearchPlaceholder")}
                  aria-label={t("reactionSearchPlaceholder")}
                  className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                  style={{ color: "var(--text-primary)" }}
                />
                {reactionSearch && (
                  <button
                    type="button"
                    onClick={() => setReactionSearch("")}
                    aria-label={t("clearEmojiSearchLabel")}
                    className="rounded-full p-0.5 opacity-70 transition hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
              {reactionSearch.trim() ? (
                reactionSearchResults.length > 0 ? (
                  <div className="grid grid-cols-8 gap-0.5">
                    {reactionSearchResults.map((emoji) => {
                      const active = visibleReactions.some((r) => r.emoji === emoji && r.me);
                      return (
                        <button
                          key={`search-${emoji}`}
                          type="button"
                          aria-pressed={active}
                          onClick={() => handlePickReaction(emoji)}
                          title={
                            active ? t("reactionTapPlusOneTitle", { emoji }) : t("reactWithTitle", { emoji })
                          }
                          className="hover-menu inline-flex h-8 w-8 items-center justify-center rounded-lg transition-transform duration-150 hover:scale-125 active:scale-95"
                          style={
                            active
                              ? {
                                  background: "var(--accent-soft)",
                                  boxShadow: "inset 0 0 0 1px var(--accent)",
                                }
                              : undefined
                          }
                        >
                          <EmojiGlyph emoji={emoji} size={19} />
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div
                    className="py-6 text-center text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("noEmojiFound")}
                  </div>
                )
              ) : (
                <div className="space-y-2.5">
                  {recentReactions.length > 0 && (
                    <div>
                      <div
                        className="mb-1 px-0.5 text-[10.5px] font-semibold uppercase tracking-wide"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("recentUsedLabel")}
                      </div>
                      <div className="grid grid-cols-8 gap-0.5">
                        {recentReactions.slice(0, 8).map((emoji) => {
                          const active = visibleReactions.some((r) => r.emoji === emoji && r.me);
                          return (
                            <button
                              key={`recent-${emoji}`}
                              type="button"
                              aria-pressed={active}
                              onClick={() => handlePickReaction(emoji)}
                              title={
                                active
                                  ? t("reactionTapPlusOneTitle", { emoji })
                                  : t("reactWithTitle", { emoji })
                              }
                              className="hover-menu inline-flex h-8 w-8 items-center justify-center rounded-lg transition-transform duration-150 hover:scale-125 active:scale-95"
                              style={
                                active
                                  ? {
                                      background: "var(--accent-soft)",
                                      boxShadow: "inset 0 0 0 1px var(--accent)",
                                    }
                                  : undefined
                              }
                            >
                              <EmojiGlyph emoji={emoji} size={19} />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div>
                    <div
                      className="mb-1 px-0.5 text-[10.5px] font-semibold uppercase tracking-wide"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("reactionSectionZaloNative")}
                    </div>
                    <div className="grid grid-cols-8 gap-0.5">
                      {ZALO_NATIVE_REACTION_EMOJIS.map((emoji) => {
                        const active = visibleReactions.some((r) => r.emoji === emoji && r.me);
                        return (
                          <button
                            key={`native-${emoji}`}
                            type="button"
                            aria-pressed={active}
                            onClick={() => handlePickReaction(emoji)}
                            title={
                              active ? t("reactionTapPlusOneTitle", { emoji }) : t("reactWithTitle", { emoji })
                            }
                            className="hover-menu inline-flex h-8 w-8 items-center justify-center rounded-lg transition-transform duration-150 hover:scale-125 active:scale-95"
                            style={
                              active
                                ? {
                                    background: "var(--accent-soft)",
                                    boxShadow: "inset 0 0 0 1px var(--accent)",
                                  }
                                : undefined
                            }
                          >
                            <EmojiGlyph emoji={emoji} size={19} />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div
                      className="mb-1 px-0.5 text-[10.5px] font-semibold uppercase tracking-wide"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("reactionSectionExtended")}
                    </div>
                    <div className="grid grid-cols-8 gap-0.5">
                      {EXTENDED_REACTION_EMOJIS.map((emoji) => {
                        const active = visibleReactions.some((r) => r.emoji === emoji && r.me);
                        return (
                          <button
                            key={`ext-${emoji}`}
                            type="button"
                            aria-pressed={active}
                            onClick={() => handlePickReaction(emoji)}
                            title={
                              active ? t("reactionTapPlusOneTitle", { emoji }) : t("reactWithTitle", { emoji })
                            }
                            className="hover-menu inline-flex h-8 w-8 items-center justify-center rounded-lg transition-transform duration-150 hover:scale-125 active:scale-95"
                            style={
                              active
                                ? {
                                    background: "var(--accent-soft)",
                                    boxShadow: "inset 0 0 0 1px var(--accent)",
                                  }
                                : undefined
                            }
                          >
                            <EmojiGlyph emoji={emoji} size={19} />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
            </div>
          </div>,
          document.body,
        )}

      <div
        ref={bubbleRef}
        data-tour-msg-bubble={!msg.is_recalled ? "true" : undefined}
        data-tour-meme-bubble={canTourMeme ? "true" : undefined}
        data-tour-has-photo={canCopyImage && isImage && !isGifImage ? "true" : undefined}
        onMouseEnter={
          canShowHoverReactions
            ? (e) => {
                rowHoveredRef.current = true;
                scheduleHoverShow({ x: e.clientX, y: e.clientY });
              }
            : undefined
        }
        onMouseMove={
          canShowHoverReactions
            ? (e) => {
                rowHoveredRef.current = true;
                if (hoverVisibleRef.current) {
                  if (hoverHideTimerRef.current !== null) {
                    window.clearTimeout(hoverHideTimerRef.current);
                    hoverHideTimerRef.current = null;
                  }
                  return;
                }
                if (hoverOriginRef.current === null) {
                  scheduleHoverShow({ x: e.clientX, y: e.clientY });
                  return;
                }
                if (
                  exceededHoverDwellThreshold(hoverOriginRef.current, {
                    x: e.clientX,
                    y: e.clientY,
                  })
                ) {
                  scheduleHoverShow({ x: e.clientX, y: e.clientY });
                }
              }
            : undefined
        }
        onMouseLeave={canShowHoverReactions ? () => scheduleHoverHide(false) : undefined}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const numEl = (e.target as HTMLElement | null)?.closest<HTMLElement>(
            "[data-copyable-normalized]",
          );
          const rawNum = numEl?.dataset.copyableRaw ?? "";
          const normalizedNum = numEl?.dataset.copyableNormalized ?? "";
          const hasSelection = Boolean(window.getSelection?.()?.toString().trim());
          if (!hasSelection && (e.ctrlKey || e.metaKey) && rawNum) {
            setMenuPos(null);
            void copyTextReliable(rawNum)
              .then(() => {
                onShowNotice?.(t("copiedNumberToast", { number: rawNum }), "success");
              })
              .catch((err) => onCopyError?.(err));
            return;
          }
          window.dispatchEvent(new CustomEvent("teza:close-msg-popups", { detail: msg.msg_id }));
          clearPopoverTimers();
          popoverHoverOpenedAtRef.current = null;
          setPickerPos(null);
          setReactionDetailPos(null);
          setReactionSearch("");
          const contextNumber =
            normalizedNum && rawNum
              ? {
                  raw: rawNum,
                  normalized: normalizedNum,
                  isPhone: numEl?.classList.contains("text-is-phone-number") ?? false,
                }
              : null;
          const menuW = hasBlockStickerActions || contextNumber ? 256 : 210;
          const maxMenuH = Math.max(120, window.innerHeight - 16);
          const estimatedMenuH =
            (hasBlockStickerActions ? 620 : 580) + (contextNumber ? 44 : 0);
          const menuH = Math.min(estimatedMenuH, maxMenuH);
          setMenuPos({
            x: Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8)),
            y: Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8)),
            contextNumber,
          });
        }}
        className={`selectable-text wrap-anywhere relative order-2 min-w-0 max-w-[72%] transition ${
          isPlainSticker
            ? "rounded-2xl px-1 py-0.5"
            : `px-3 shadow-sm ${bubbleCornerClass}`
        } ${highlighted ? "ring-2 ring-sky-400" : ""} ${
          msg.send_status === "sending" ? "opacity-80" : showArchivedRecalledBody ? "opacity-90" : ""
        }`}
        style={{
          paddingBlock: isPlainSticker ? undefined : "var(--bubble-py)",
          background: isPlainSticker
            ? "transparent"
            : msg.is_outgoing
              ? "var(--bg-bubble-out)"
              : "var(--bg-bubble-in)",
          border:
            msg.send_status === "failed"
              ? "1px solid var(--danger-text)"
              : isPlainSticker
                ? "none"
                : showArchivedRecalledBody
                  ? msg.is_outgoing
                    ? "1px dashed var(--recalled-self-border)"
                    : "1px dashed var(--recalled-border)"
                  : msg.is_outgoing
                    ? "1px solid var(--bubble-out-border)"
                    : "1px solid var(--bubble-in-border)",
          borderLeft:
            urgencyLevel === 2
              ? "3.5px solid #ef4444"
              : urgencyLevel === 1
                ? "3.5px solid #f59e0b"
                : undefined,
        }}
      >
        {quickReactFlyers.length > 0 &&
          typeof document !== "undefined" &&
          createPortal(
            <>
              {quickReactFlyers.map((item) => (
                <QuickReactFlyerSprite
                  key={item.id}
                  emoji={item.emoji}
                  flight={item.flight}
                />
              ))}
            </>,
            document.body,
          )}
        {urgencyLevel > 0 && (
          <div
            data-no-copy="true"
            className="mb-1 inline-flex select-none items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wide"
            style={{
              background:
                urgencyLevel === 2 ? "rgba(239, 68, 68, 0.18)" : "rgba(245, 158, 11, 0.2)",
              color: urgencyLevel === 2 ? "var(--danger-text)" : "var(--status-warn-text)",
            }}
          >
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span>{urgencyLevel === 2 ? t("urgencyUrgent") : t("urgencyImportant")}</span>
          </div>
        )}

        {isE2eeUnsupported && (
          <div
            data-no-copy="true"
            className="mb-1 flex select-none items-center gap-2 rounded-xl px-2.5 py-1.5 text-[12.5px] italic"
            style={{
              background: "var(--card-bg)",
              color: "var(--text-secondary)",
            }}
          >
            <Lock className="h-3.5 w-3.5 shrink-0 opacity-80" />
            <span>{t("e2eeUnsupportedNotice")}</span>
          </div>
        )}
        {showArchivedRecalledBody && (
          <div className="mb-1 flex flex-wrap items-center gap-1.5" data-no-copy="true">
            <div
              className="inline-flex select-none items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
              style={{
                background: msg.is_outgoing
                  ? "var(--recalled-self-bg)"
                  : "rgba(245, 158, 11, 0.16)",
                color: msg.is_outgoing ? "var(--recalled-self-text)" : "var(--status-warn-text)",
              }}
              title={t("recalledArchivedTooltip")}
            >
              <RotateCcw className="h-3 w-3 shrink-0" />
              <span>{t("recalledArchivedBadge")}</span>
            </div>
            {recalledView.canRemaskOriginal && !selectMode && (
              <button
                type="button"
                data-testid="recalled-remask-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setRecalledRevealed(false);
                }}
                className="inline-flex select-none items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium transition hover:opacity-85"
                style={{
                  background: msg.is_outgoing ? "var(--recalled-self-bg)" : "var(--bg-hover)",
                  color: msg.is_outgoing ? "var(--recalled-self-text)" : "var(--text-secondary)",
                }}
              >
                <EyeOff className="h-3 w-3 shrink-0" />
                <span>{t("recalledRemaskOriginalBtn")}</span>
              </button>
            )}
          </div>
        )}

        {!msg.is_outgoing && threadKind === "group" && !groupedWithPrev && (
          <button
            type="button"
            data-no-copy="true"
            disabled={!onOpenProfile || !msg.sender_id}
            onClick={() => msg.sender_id && onOpenProfile?.(msg.sender_id)}
            className="msg-meta-text mb-1 block select-none text-left font-semibold leading-tight hover:underline"
            style={{ color: getSenderNameColor(msg.sender_id, resolvedSenderName) }}
            title={t("viewProfileTitle")}
          >
            {resolvedSenderName}
          </button>
        )}

        {!hideQuote && msg.quote && !isRecalledTombstoneOnly && (() => {
          const maskQuotedRecalled =
            recalledDisplayMode !== "show" && Boolean(quotedMessage?.is_recalled);
          const quoteDisplay = maskQuotedRecalled
            ? {
                kind: "text" as const,
                primaryText: t("recalledMessagePlaceholder"),
                tooltipText: t("recalledMessagePlaceholder"),
                thumbUrl: null,
              }
            : resolveQuoteDisplay(msg.quote, quotedMessage, lang);
          return (
            <button
              type="button"
              data-no-copy="true"
              data-testid="msg-quote-box"
              onClick={() => {
                const q = msg.quote;
                if (!q) return;
                const targetId = quotedMessage?.msg_id || q.msg_id || "";
                const thumbHint = q.thumb_url || quoteDisplay.thumbUrl || null;
                const urlHint =
                  quotedMessage?.attachment_url ||
                  extractHttpUrlsFromText(q.snippet)[0] ||
                  extractHttpUrlsFromText(q.attachment_name)[0] ||
                  extractHttpUrlsFromText(quoteDisplay.tooltipText)[0] ||
                  null;
                const textHint =
                  (q.snippet || "").trim() ||
                  (q.attachment_name || "").trim() ||
                  (quoteDisplay.primaryText || "").trim() ||
                  null;
                if (!targetId && !q.cli_msg_id && !thumbHint && !urlHint && !textHint) return;
                onJumpToMsg(targetId, {
                  cliMsgId: q.cli_msg_id ?? quotedMessage?.cli_msg_id ?? null,
                  thumbUrl: thumbHint,
                  attachmentUrl: urlHint,
                  textHint,
                  targetTs: quotedMessage && quotedMessage.ts > 0 ? quotedMessage.ts : null,
                  replyTs: msg.ts > 0 ? msg.ts : null,
                });
              }}
              className="msg-meta-text mb-1 flex w-full select-none items-center gap-2 rounded-lg border-l-2 px-2.5 py-1 text-left transition hover:opacity-85"
              style={{
                borderColor: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
                background: "var(--quote-bg)",
              }}
            >
              {quoteDisplay.thumbUrl && (
                <RelayImage
                  src={quoteDisplay.thumbUrl}
                  threadId={msg.thread_id}
                  msgId={msg.quote.msg_id || msg.msg_id}
                  alt={quoteDisplay.primaryText}
                  referrerPolicy="no-referrer"
                  className="h-8 w-8 shrink-0 rounded object-cover"
                />
              )}
              <div className="min-w-0 flex-1">
                <div
                  className="truncate font-semibold"
                  style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                >
                  {(() => {
                    const directQuotedAlias =
                      quotedMessage && !quotedMessage.is_outgoing && quotedMessage.sender_id
                        ? aliasByUid?.get(quotedMessage.sender_id)?.trim()
                        : "";
                    if (directQuotedAlias) return directQuotedAlias;
                    const rawQuoteSender = (msg.quote.sender_name || "").trim();
                    if (
                      !quotedMessage &&
                      rawQuoteSender &&
                      rawQuoteSender !== "Bạn" &&
                      rawQuoteSender !== t("youLabel")
                    ) {
                      if (threadKind === "direct" && peerId) {
                        const peerAlias = aliasByUid?.get(peerId)?.trim();
                        if (peerAlias) return peerAlias;
                      }
                      const matchedMember = mentionMembers?.find(
                        (m) =>
                          m.id &&
                          (m.name.trim().toLowerCase() === rawQuoteSender.toLowerCase()),
                      );
                      const memberAlias = matchedMember
                        ? aliasByUid?.get(matchedMember.id)?.trim()
                        : "";
                      if (memberAlias) return memberAlias;
                    }
                    return rawQuoteSender || t("originalMessageFallback");
                  })()}
                </div>
                <div
                  className="flex min-w-0 items-center gap-1"
                  style={{ color: msg.is_outgoing ? "var(--text-bubble-out-meta)" : "var(--text-primary)" }}
                  title={quoteDisplay.tooltipText}
                >
                  {quoteDisplay.kind === "file" && (
                    <FileText className="h-3.5 w-3.5 shrink-0 opacity-85" />
                  )}
                  {(quoteDisplay.kind === "photo" || quoteDisplay.kind === "gif") &&
                    !quoteDisplay.thumbUrl && (
                      <ImageIcon className="h-3.5 w-3.5 shrink-0 opacity-85" />
                    )}
                  {quoteDisplay.kind === "video" && !quoteDisplay.thumbUrl && (
                    <Video className="h-3.5 w-3.5 shrink-0 opacity-85" />
                  )}
                  {quoteDisplay.kind === "voice" && (
                    <Mic className="h-3.5 w-3.5 shrink-0 opacity-85" />
                  )}
                  <span className="truncate">{quoteDisplay.primaryText}</span>
                </div>
              </div>
            </button>
          );
        })()}

        {isSticker && normalizedAttachmentUrl && (
          <div className="group/sticker relative mb-1 inline-block">
            <AnimatedSticker
              key={`${mediaRetryKey}-${hydratedSticker?.id ?? 0}`}
              sticker={hydratedSticker}
              fallbackUrl={normalizedAttachmentUrl}
              threadId={msg.thread_id}
              msgId={msg.msg_id}
              priority={true}
              size={128}
              autoPlay={true}
              maxLoops={5}
              alt={t("stickerAlt")}
              onFallbackFail={() => setMediaError(true)}
              className="drop-shadow-sm"
            />
            {effectiveStickerCateId && onOpenStickerPack && !selectMode && (
              <button
                type="button"
                data-testid="sticker-view-pack-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenStickerPack(effectiveStickerCateId);
                }}
                title={t("stickerViewPackMenu")}
                aria-label={t("stickerViewPackMenu")}
                className="absolute bottom-1 right-1 inline-flex h-6 w-6 items-center justify-center rounded-full opacity-0 shadow transition hover:scale-110 focus:opacity-100 group-hover/sticker:opacity-100"
                style={{
                  background: "var(--bg-panel-solid)",
                  color: "var(--accent)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <Sparkles className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        {isVoice && normalizedAttachmentUrl && (
          <VoiceWaveformPlayer
            key={mediaRetryKey}
            src={normalizedAttachmentUrl}
            threadId={msg.thread_id}
            msgId={msg.msg_id}
            durationMs={msg.duration_ms}
            isOutgoing={msg.is_outgoing}
            speedTitle={t("voiceSpeedTitle")}
            onFallbackFail={() => setMediaError(true)}
          />
        )}

        {isVideo && normalizedAttachmentUrl && (
          <div className="group/video relative mb-1 overflow-hidden rounded-xl bg-black/40">
            <RelayVideo
              key={mediaRetryKey}
              controls
              preload="metadata"
              poster={normalizedThumbUrl || undefined}
              src={normalizedAttachmentUrl}
              threadId={msg.thread_id}
              msgId={msg.msg_id}
              onFallbackFail={() => setMediaError(true)}
              className="max-h-72 w-full rounded-xl bg-black/40"
            />
            {Boolean(msg.duration_ms && msg.duration_ms > 0) && (
              <span className="pointer-events-none absolute left-2 top-2 z-10 rounded-md bg-black/70 px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums text-white backdrop-blur-xs">
                {formatMediaDuration(msg.duration_ms)}
              </span>
            )}
            {onOpenVideoPip && !selectMode && (
              <button
                type="button"
                data-testid="video-pip-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  const container = e.currentTarget.parentElement;
                  const videoEl = container?.querySelector("video") ?? null;
                  const currentTime = videoEl?.currentTime ?? 0;
                  const wasPlaying = videoEl ? !videoEl.paused : true;
                  if (videoEl && !videoEl.paused) {
                    videoEl.pause();
                  }
                  onOpenVideoPip({
                    url: normalizedAttachmentUrl,
                    title: msg.attachment_name || t("videoBadgeLabel"),
                    threadId: msg.thread_id,
                    msgId: msg.msg_id,
                    initialTime: currentTime,
                    autoPlay: wasPlaying,
                  });
                }}
                title={t("videoPipFloatBtn")}
                aria-label={t("videoPipFloatBtn")}
                className="absolute right-2 top-2 z-10 inline-flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium text-white shadow backdrop-blur-xs transition hover:bg-black/90 focus:opacity-100 sm:opacity-0 sm:group-hover/video:opacity-100"
              >
                <PictureInPicture2 className="h-3.5 w-3.5" />
                <span>PiP</span>
              </button>
            )}
          </div>
        )}

        {isImage && normalizedAttachmentUrl && (
          <button
            type="button"
            data-quick-react-target="true"
            data-doodle={isDoodleImage ? "true" : undefined}
            data-tour={!isGifImage && !isDoodleImage ? "photo-bubble" : undefined}
            onClick={() =>
              onOpenImage(normalizedAttachmentUrl, msg.attachment_name || t("photoAlt"), {
                threadId: msg.thread_id,
                msgId: msg.msg_id,
              })
            }
            className={`relative mb-1 block overflow-hidden rounded-xl ${isDoodleImage ? "p-2 shadow-xs" : ""}`}
            style={
              isDoodleImage
                ? {
                    background: "rgba(248, 250, 252, 0.94)",
                    border: "1px solid rgba(148, 163, 184, 0.28)",
                  }
                : undefined
            }
          >
            <RelayImage
              key={mediaRetryKey}
              retryKey={mediaRetryKey}
              src={normalizedAttachmentUrl}
              thumbSrc={!isGifImage && !isDoodleImage ? normalizedThumbUrl : undefined}
              preferThumbOnly={networkHealth.is_slow && !isGifImage && !isDoodleImage}
              threadId={msg.thread_id}
              msgId={msg.msg_id}
              alt={msg.attachment_name || t("photoAlt")}
              referrerPolicy="no-referrer"
              onFallbackFail={() => setMediaError(true)}
              loadingPlaceholderClassName={isDoodleImage ? "h-[140px] w-[180px]" : "h-[168px] w-[224px]"}
              className={`max-h-72 w-auto rounded-lg transition hover:brightness-95 ${
                isDoodleImage ? "object-contain" : "rounded-xl object-cover"
              }`}
              loading="eager"
              decoding="async"
            />
            {msg.send_status === "sending" && (
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-black/70 px-3 py-1 text-xs font-medium text-white shadow">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>
                    {msg.send_retry_attempt && msg.send_retry_max
                      ? t("retryingSendStatus", {
                          attempt: msg.send_retry_attempt,
                          max: msg.send_retry_max,
                        })
                      : t("sendingStatus")}
                  </span>
                </span>
              </span>
            )}
          </button>
        )}

        {msg.send_status === "sending" && !normalizedAttachmentUrl && msg.msg_type === "chat.photo" && (
          <div
            className="mb-1 flex items-center gap-2.5 rounded-xl px-3 py-2.5"
            style={{ background: "var(--card-bg)" }}
          >
            <Loader2
              className="h-4 w-4 shrink-0 animate-spin"
              style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">
                {msg.attachment_name || t("photoAlt")}
              </div>
              <div className="text-[11.5px] opacity-80" style={{ color: "var(--text-secondary)" }}>
                {msg.send_retry_attempt && msg.send_retry_max
                  ? t("retryingSendStatus", {
                      attempt: msg.send_retry_attempt,
                      max: msg.send_retry_max,
                    })
                  : t("sendingStatus")}
              </div>
            </div>
          </div>
        )}

        {isMediaFailed && (
          <div
            className="mb-1 flex items-center gap-2.5 rounded-xl px-3 py-2"
            style={{ background: "var(--card-bg)" }}
          >
            <ImageIcon
              className="h-4 w-4 shrink-0 opacity-75"
              style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--text-secondary)" }}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">
                {isStickerKind
                  ? t("stickerAlt")
                  : isVideoKind
                    ? "Video"
                    : isVoiceKind
                      ? lang === "en"
                        ? "Voice message"
                        : lang === "ko"
                          ? "음성 메시지"
                          : "Tin nhắn thoại"
                      : msg.attachment_name || t("photoAlt")}
              </div>
              <div className="text-xs opacity-75" style={{ color: "var(--text-secondary)" }}>
                {lang === "en"
                  ? "Unable to load media"
                  : lang === "ko"
                    ? "미디어를 불러올 수 없습니다"
                    : "Không tải được nội dung media"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                invalidateCachedMediaUrl(normalizedAttachmentUrl);
                if (normalizedThumbUrl) invalidateCachedMediaUrl(normalizedThumbUrl);
                setMediaRetryKey((k) => k + 1);
                setMediaError(false);
              }}
              title={t("reload")}
              className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition"
              style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{t("retryShort")}</span>
            </button>
          </div>
        )}

        {isExternalLinkCard && (
          <button
            type="button"
            onClick={() => handleOpenExternalLink(externalLinkTargetUrl)}
            title={t("openExternalBrowser")}
            className="mb-1 flex w-full items-center gap-2.5 overflow-hidden rounded-xl px-3 py-2 text-left transition hover:brightness-95"
            style={{ background: "var(--card-bg)" }}
          >
            {externalLinkThumbUrl ? (
              <RelayImage
                key={mediaRetryKey}
                src={externalLinkThumbUrl}
                threadId={msg.thread_id}
                msgId={msg.msg_id}
                alt={msg.attachment_name || extractLinkHost(externalLinkTargetUrl) || "Link"}
                referrerPolicy="no-referrer"
                onFallbackFail={() => setMediaError(true)}
                className="h-11 w-11 shrink-0 rounded-lg object-cover"
                loading="lazy"
              />
            ) : (
              <ExternalLink
                className="h-4 w-4 shrink-0"
                style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
              />
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-medium">
                {msg.attachment_name || externalLinkTargetUrl}
              </div>
              <div className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                {extractLinkHost(externalLinkTargetUrl) || t("openExternalBrowser")}
              </div>
            </div>
            <span
              className="rounded-lg p-1.5"
              style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
            >
              <ExternalLink className="h-4 w-4" />
            </span>
          </button>
        )}

        {isPlainEcardBanner && (
          <div
            className="mb-1.5 flex items-center gap-2.5 overflow-hidden rounded-xl px-2.5 py-2"
            style={{ background: "var(--card-bg)" }}
          >
            {isRemoteMediaUrl(normalizedAttachmentUrl) && !mediaError && (
              <RelayImage
                key={mediaRetryKey}
                src={normalizedAttachmentUrl}
                threadId={msg.thread_id}
                msgId={msg.msg_id}
                alt={msg.attachment_name || t("ecardAlt")}
                referrerPolicy="no-referrer"
                onFallbackFail={() => setMediaError(true)}
                className="h-10 w-10 shrink-0 rounded-full object-cover"
                loading="lazy"
              />
            )}
            {(msg.attachment_name || "").trim() && (
              <div className="min-w-0 flex-1 text-[13.5px] font-semibold leading-snug">
                {(msg.attachment_name || "").trim()}
              </div>
            )}
          </div>
        )}

        {isFileAttachment &&
          (safeDownloadUrl && isXmlAttachment(msg.attachment_name, safeDownloadUrl) ? (
            <XmlTableCard
              url={safeDownloadUrl}
              fileName={(msg.attachment_name || "table.xml").trim()}
              threadId={msg.thread_id}
              msgId={msg.msg_id}
              isOutgoing={msg.is_outgoing}
              selectMode={selectMode}
              onSaveFile={onSaveFile}
              onShowNotice={onShowNotice}
            />
          ) : safeDownloadUrl && onSaveFile ? (
            msg.saved_path && onOpenSavedFile ? (
              <div
                className="mb-1 flex w-full items-center gap-1 rounded-xl pr-1.5"
                style={{ background: "var(--card-bg)" }}
              >
                <button
                  type="button"
                  data-testid="msg-saved-file-open-btn"
                  onClick={(e) => {
                    if (selectMode) return;
                    e.stopPropagation();
                    onOpenSavedFile(msg);
                  }}
                  title={`${t("clickToOpenSavedFile")}\n${msg.saved_path}`}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 py-2 text-left transition hover:brightness-95"
                >
                  <FileText
                    className="h-5 w-5 shrink-0"
                    style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-medium">
                      {msg.attachment_name || t("attachedFileTitle")}
                    </div>
                    <div
                      className="flex items-center gap-1 text-xs"
                      style={{ color: "var(--status-success-text)" }}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{t("attachedFileSavedHint")}</span>
                    </div>
                  </div>
                </button>
                {onRevealSavedFile && (
                  <button
                    type="button"
                    data-testid="msg-saved-file-reveal-btn"
                    onClick={(e) => {
                      if (selectMode) return;
                      e.stopPropagation();
                      onRevealSavedFile(msg);
                    }}
                    title={t("revealSavedFileFolder")}
                    aria-label={t("revealSavedFileFolder")}
                    className="hover-surface shrink-0 rounded-lg p-1.5 transition"
                    style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                  >
                    <FolderOpen className="h-4 w-4" />
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  if (selectMode) return;
                  e.stopPropagation();
                  onSaveFile(safeDownloadUrl, msg.attachment_name || "download", {
                    threadId: msg.thread_id,
                    msgId: msg.msg_id,
                  });
                }}
                title={t("clickToDownloadFile")}
                className="mb-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition hover:brightness-95"
                style={{ background: "var(--card-bg)" }}
              >
                <FileText
                  className="h-5 w-5 shrink-0"
                  style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium">
                    {msg.attachment_name || t("attachedFileTitle")}
                  </div>
                  <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {networkHealth.is_slow
                      ? t("attachedFileSlowNetworkHint")
                      : t("attachedFileHint")}
                  </div>
                </div>
                <span
                  className="rounded-lg p-1.5"
                  style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                >
                  <Download className="h-4 w-4" />
                </span>
              </button>
            )
          ) : (
            <div
              className="mb-1 flex items-center gap-2.5 rounded-xl px-3 py-2"
              style={{ background: "var(--card-bg)" }}
            >
              <FileText
                className="h-5 w-5 shrink-0"
                style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13.5px] font-medium">
                  {msg.attachment_name || t("attachedFileTitle")}
                </div>
                <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {t("attachedFileSub")}
                </div>
              </div>
              {safeDownloadUrl && (
                <a
                  href={safeDownloadUrl}
                  target="_blank"
                  rel="noreferrer"
                  download={msg.attachment_name || undefined}
                  title={t("downloadFileTitle")}
                  className="hover-menu rounded-lg p-1.5 transition"
                  style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                >
                  <Download className="h-4 w-4" />
                </a>
              )}
            </div>
          ))}

        {reminderData ? (
          <div
            className="my-0.5 flex min-w-[240px] max-w-[330px] items-stretch gap-3 rounded-xl p-2.5"
            style={{
              background: msg.is_outgoing ? "var(--card-bg)" : "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              className="flex w-12 shrink-0 flex-col items-center justify-center rounded-xl py-1.5 text-center"
              style={{
                background: "var(--accent-soft)",
                color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
              }}
            >
              {reminderData.startTime > 0 ? (
                <>
                  <span className="text-[10px] font-bold uppercase tracking-wider">
                    T{new Date(reminderData.startTime).getMonth() + 1}
                  </span>
                  <span className="text-lg font-extrabold leading-tight tabular-nums">
                    {String(new Date(reminderData.startTime).getDate()).padStart(2, "0")}
                  </span>
                </>
              ) : (
                <CalendarClock className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div
                className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
              >
                <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                <span>{t("reminderTitleLabel")}</span>
              </div>
              <div className="mt-0.5 text-[14px] font-semibold leading-snug">
                {reminderData.title}
              </div>
              <div
                className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {(reminderData.scheduleText || reminderData.startTime > 0) && (
                  <span>
                    {reminderData.scheduleText ||
                      new Date(reminderData.startTime).toLocaleString(locale, {
                        hour: "2-digit",
                        minute: "2-digit",
                        day: "2-digit",
                        month: "2-digit",
                        year: "numeric",
                      })}
                  </span>
                )}
                {reminderData.repeat > 0 && (
                  <span
                    className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                    style={{ background: "var(--bg-sidebar)" }}
                  >
                    <Repeat className="h-3 w-3" />
                    {reminderData.repeat === 1
                      ? t("repeatDaily")
                      : reminderData.repeat === 2
                        ? t("repeatWeekly")
                        : reminderData.repeat === 3
                          ? t("repeatMonthly")
                          : reminderData.repeat === 4
                            ? lang === "en"
                              ? "Yearly"
                              : lang === "ko"
                                ? "매년"
                                : "Hằng năm"
                            : t("repeatMonthly")}
                  </span>
                )}
              </div>
              {reminderData.startTime > 0 && (
                <div
                  className="mt-1 inline-block rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                  style={{
                    background: "var(--accent-soft)",
                    color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
                  }}
                >
                  {formatReminderCountdown(reminderData.startTime, Date.now(), lang)}
                </div>
              )}
              {threadKind === "group" &&
                reminderData.reminderId &&
                onReminderRsvp &&
                !selectMode && (
                  <div
                    data-no-copy="true"
                    className="mt-2 space-y-1.5 border-t pt-2"
                    style={{ borderColor: "var(--border-subtle)" }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`msg-rsvp-accept-${reminderData.reminderId}`}
                        disabled={rsvpState.busy}
                        onClick={() => void handleReminderRsvpClick(reminderData.reminderId, true)}
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition disabled:opacity-55"
                        style={
                          rsvpState.myResponse === 1
                            ? {
                                background: "var(--accent)",
                                color: "var(--text-on-accent)",
                              }
                            : {
                                background: "var(--bg-sidebar)",
                                color: "var(--text-primary)",
                                border: "1px solid var(--border-subtle)",
                              }
                        }
                      >
                        {rsvpState.busy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Check className="h-3 w-3" />
                        )}
                        <span>
                          {lang === "en" ? "Join" : lang === "ko" ? "참석" : "Tham gia"}
                        </span>
                      </button>
                      <button
                        type="button"
                        data-testid={`msg-rsvp-reject-${reminderData.reminderId}`}
                        disabled={rsvpState.busy}
                        onClick={() => void handleReminderRsvpClick(reminderData.reminderId, false)}
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition disabled:opacity-55"
                        style={
                          rsvpState.myResponse === 2
                            ? {
                                background: "var(--danger-bg)",
                                color: "var(--danger-text)",
                                border: "1px solid rgba(244, 63, 94, 0.45)",
                              }
                            : {
                                background: "var(--bg-sidebar)",
                                color: "var(--text-secondary)",
                                border: "1px solid var(--border-subtle)",
                              }
                        }
                      >
                        <X className="h-3 w-3" />
                        <span>
                          {lang === "en" ? "Decline" : lang === "ko" ? "불참" : "Từ chối"}
                        </span>
                      </button>
                    </div>
                    {(rsvpState.acceptMembers.length > 0 || rsvpState.rejectMembers.length > 0) && (
                      <div
                        className="flex flex-wrap items-center gap-1.5 text-[10.5px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <span style={{ color: "var(--status-success-text)" }}>
                          {lang === "en"
                            ? `${rsvpState.acceptMembers.length} going`
                            : lang === "ko"
                              ? `참석 ${rsvpState.acceptMembers.length}`
                              : `${rsvpState.acceptMembers.length} tham gia`}
                        </span>
                        <span>·</span>
                        <span>
                          {lang === "en"
                            ? `${rsvpState.rejectMembers.length} declined`
                            : lang === "ko"
                              ? `불참 ${rsvpState.rejectMembers.length}`
                              : `${rsvpState.rejectMembers.length} từ chối`}
                        </span>
                      </div>
                    )}
                    {rsvpState.error && (
                      <div className="text-[10.5px]" style={{ color: "var(--danger-text)" }}>
                        {rsvpState.error}
                      </div>
                    )}
                  </div>
                )}
            </div>
          </div>
        ) : pollData ? (
          (() => {
            const isPollClosed = Boolean(
              pollData.closed || (pollData.expired_time > 0 && pollData.expired_time < Date.now()),
            );
            const totalVotes = pollData.options.reduce((s, o) => s + (o.votes || 0), 0);
            const canVote = Boolean(onVotePoll && pollData.poll_id > 0 && !isPollClosed);
            const canAddOption = Boolean(
              !isPollClosed && pollData.allow_add_option && pollData.poll_id > 0 && onAddPollOption,
            );
            const pollCreatorRaw = (pollData as PollDto & { creator_id?: string | number })
              .creator_id;
            const normalizedPollCreator =
              pollCreatorRaw !== undefined && pollCreatorRaw !== null
                ? String(pollCreatorRaw).trim()
                : "";
            const normalizedCurrentUser = (currentUserId ?? "").trim();
            const isPollCreator = Boolean(
              msg.is_outgoing ||
                (normalizedCurrentUser &&
                  ((normalizedPollCreator && normalizedPollCreator === normalizedCurrentUser) ||
                    (msg.sender_id && msg.sender_id.trim() === normalizedCurrentUser))),
            );
            const hasPollManagePermission =
              canManagePolls !== undefined
                ? Boolean(canManagePolls || isPollCreator)
                : normalizedCurrentUser || normalizedPollCreator
                  ? isPollCreator
                  : msg.is_outgoing;
            const canLockPoll = Boolean(
              !isPollClosed && pollData.poll_id > 0 && onLockPoll && hasPollManagePermission,
            );

            const submitNewPollOption = async () => {
              if (!canAddOption || !onAddPollOption || pollBusy) return;
              const trimmed = newPollOption.trim();
              if (!trimmed) return;
              const votedIds = pollData.allow_multi
                ? pollData.options.filter((o) => o.voted).map((o) => o.id)
                : [];
              setPollError(null);
              setPollBusy(true);
              try {
                const res = await onAddPollOption(msg, trimmed, votedIds);
                if (res === false || (typeof res === "string" && res.trim().length > 0)) {
                  setPollError(formatPollErrorMessage(typeof res === "string" ? res : "", lang));
                } else {
                  setNewPollOption("");
                }
              } catch (err) {
                setPollError(formatPollErrorMessage(err, lang));
              } finally {
                setPollBusy(false);
              }
            };

            return (
              <div
                className="my-0.5 min-w-[250px] max-w-[340px] rounded-xl p-2.5"
                style={{
                  background: msg.is_outgoing ? "var(--card-bg)" : "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div
                    className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
                    style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                  >
                    <BarChart3 className="h-3.5 w-3.5 shrink-0" />
                    <span>{t("pollTitleLabel")}</span>
                  </div>
                  {onRefreshPoll && pollData.poll_id > 0 && (
                    <button
                      type="button"
                      disabled={pollBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (pollBusy) return;
                        setPollError(null);
                        setPollBusy(true);
                        void Promise.resolve(onRefreshPoll(msg))
                          .then((res) => {
                            if (
                              res === false ||
                              (typeof res === "string" && res.trim().length > 0)
                            ) {
                              if (sparsePollId > 0) {
                                hydratedPollIdsRef.current.delete(sparsePollId);
                              }
                              setPollError(
                                formatPollErrorMessage(
                                  typeof res === "string" ? res : "",
                                  lang,
                                  "load",
                                ),
                              );
                            }
                          })
                          .catch((err) => {
                            if (sparsePollId > 0) {
                              hydratedPollIdsRef.current.delete(sparsePollId);
                            }
                            setPollError(formatPollErrorMessage(err, lang, "load"));
                          })
                          .finally(() => setPollBusy(false));
                      }}
                      title={t("pollRefreshTitle")}
                      className="hover-menu rounded p-1 opacity-75 hover:opacity-100 disabled:opacity-40"
                    >
                      <RefreshCw className={`h-3 w-3 ${pollBusy ? "animate-spin" : ""}`} />
                    </button>
                  )}
                </div>
                <div className="mt-1 text-[14px] font-semibold leading-snug">{pollData.question}</div>
                <div
                  className="mt-1 flex flex-wrap gap-1 text-[10.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span>{pollData.allow_multi ? t("pollMultiChoice") : t("pollSingleChoice")}</span>
                  {pollData.is_anonymous && <span>{t("pollAnonymous")}</span>}
                  {isPollClosed && (
                    <span className="font-medium" style={{ color: "var(--danger-text)" }}>
                      {t("pollClosed")}
                    </span>
                  )}
                </div>
                <div className="mt-2 space-y-1.5">
                  {pollData.options.length === 0 ? (
                    <div className="flex items-center gap-1.5 text-xs italic opacity-70">
                      {pollBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                      <span>{pollBusy ? t("pollLoadingOptionsHint") : t("pollNoOptionsHint")}</span>
                    </div>
                  ) : (
                    pollData.options.map((opt) => {
                      const pct = totalVotes > 0 ? Math.round((opt.votes / totalVotes) * 100) : 0;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={!canVote || pollBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!canVote || !onVotePoll || pollBusy) return;
                            const nextIds = pollData.allow_multi
                              ? opt.voted
                                ? pollData.options
                                    .filter((o) => o.voted && o.id !== opt.id)
                                    .map((o) => o.id)
                                : [...pollData.options.filter((o) => o.voted).map((o) => o.id), opt.id]
                              : opt.voted
                                ? []
                                : [opt.id];
                            setPollError(null);
                            setPollBusy(true);
                            void Promise.resolve(onVotePoll(msg, nextIds))
                              .then((res) => {
                                if (
                                  res === false ||
                                  (typeof res === "string" && res.trim().length > 0)
                                ) {
                                  setPollError(
                                    formatPollErrorMessage(
                                      typeof res === "string" ? res : "",
                                      lang,
                                    ),
                                  );
                                }
                              })
                              .catch((err) => {
                                setPollError(formatPollErrorMessage(err, lang));
                              })
                              .finally(() => setPollBusy(false));
                          }}
                          className={`relative block w-full overflow-hidden rounded-lg px-2.5 py-1.5 text-left text-xs transition hover:brightness-95 disabled:cursor-default ${
                            pollBusy ? "opacity-70" : ""
                          }`}
                          style={{
                            background: "var(--bg-sidebar)",
                            border: opt.voted
                              ? "1px solid var(--accent)"
                              : "1px solid var(--border-subtle)",
                          }}
                        >
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-y-0 left-0 opacity-20 transition-all"
                            style={{
                              width: `${pct}%`,
                              background: "var(--accent)",
                            }}
                          />
                          <div className="relative flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5 font-medium">
                              {opt.voted && (
                                <Check
                                  className="h-3.5 w-3.5 shrink-0"
                                  style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                                />
                              )}
                              <span className="truncate">{opt.content}</span>
                            </span>
                            <span
                              className="shrink-0 text-[11px] font-semibold tabular-nums"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {opt.votes}
                              {totalVotes > 0 ? ` (${pct}%)` : ""}
                            </span>
                          </div>
                          {!pollData.is_anonymous && opt.voters && opt.voters.length > 0 && (
                            <div
                              className="relative mt-1 flex flex-wrap items-center gap-1 text-[10.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {(expandedPollVoters[opt.id]
                                ? opt.voters
                                : opt.voters.slice(0, 3)
                              ).map((vid) => {
                                const label =
                                  vid === currentUserId
                                    ? t("youLabel")
                                    : mentionMembers.find((m) => m.id === vid)?.name || vid;
                                return (
                                  <span
                                    key={vid}
                                    className="max-w-[110px] truncate rounded-full px-1.5 py-0.5"
                                    style={{ background: "var(--chip-bg)" }}
                                  >
                                    {label}
                                  </span>
                                );
                              })}
                              {opt.voters.length > 3 && (
                                <span
                                  role="button"
                                  tabIndex={0}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    setExpandedPollVoters((prev) => ({
                                      ...prev,
                                      [opt.id]: !prev[opt.id],
                                    }));
                                  }}
                                  className="cursor-pointer font-semibold hover:underline"
                                  style={{ color: "var(--accent)" }}
                                >
                                  {expandedPollVoters[opt.id]
                                    ? t("pollVotersHide")
                                    : `+${opt.voters.length - 3}`}
                                </span>
                              )}
                            </div>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>

                {canAddOption && (
                  <div
                    className="mt-2 flex items-center gap-1.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="text"
                      value={newPollOption}
                      disabled={pollBusy}
                      onChange={(e) => setNewPollOption(e.target.value)}
                      onKeyDown={(e) => {
                        if (isImeComposingEvent(e)) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.stopPropagation();
                          void submitNewPollOption();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setNewPollOption("");
                        }
                      }}
                      placeholder={t("pollAddOptionPlaceholder")}
                      className="min-w-0 flex-1 rounded-lg px-2.5 py-1 text-xs outline-none disabled:opacity-55"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    />
                    <button
                      type="button"
                      disabled={pollBusy || !newPollOption.trim()}
                      onClick={(e) => {
                        e.stopPropagation();
                        void submitNewPollOption();
                      }}
                      className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold transition disabled:opacity-45"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                      }}
                      title={t("addOptionBtn")}
                    >
                      {pollBusy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Plus className="h-3 w-3" />
                      )}
                      <span>{t("pollAddOptionSubmitBtn")}</span>
                    </button>
                  </div>
                )}

                {pollError && (
                  <div
                    role="alert"
                    onClick={(e) => e.stopPropagation()}
                    className="mt-2 flex items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[11px] leading-snug"
                    style={{
                      background: "var(--danger-bg)",
                      color: "var(--danger-text)",
                      border: "1px solid rgba(244, 63, 94, 0.35)",
                    }}
                  >
                    <span className="min-w-0 break-words">{pollError}</span>
                    <button
                      type="button"
                      onClick={() => setPollError(null)}
                      title={t("close")}
                      aria-label={t("close")}
                      className="shrink-0 rounded p-0.5 opacity-80 transition hover:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

                {(totalVotes > 0 || canLockPoll) && (
                  <div
                    className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-1.5 text-[11px]"
                    style={{
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="tabular-nums">
                      {totalVotes > 0 ? t("pollTotalVotes", { count: totalVotes }) : ""}
                    </span>
                    {canLockPoll &&
                      (confirmLockPoll ? (
                        <div className="flex items-center gap-1.5">
                          <span
                            className="text-[11px] font-medium"
                            style={{ color: "var(--danger-text)" }}
                          >
                            {t("pollLockConfirmPrompt")}
                          </span>
                          <button
                            type="button"
                            disabled={pollBusy}
                            onClick={() => {
                              if (!onLockPoll || pollBusy) return;
                              setPollError(null);
                              setPollBusy(true);
                              void Promise.resolve(onLockPoll(msg))
                                .then((res) => {
                                  if (
                                    res === false ||
                                    (typeof res === "string" && res.trim().length > 0)
                                  ) {
                                    setConfirmLockPoll(false);
                                    setPollError(
                                      formatPollErrorMessage(
                                        typeof res === "string" ? res : "",
                                        lang,
                                      ),
                                    );
                                  } else {
                                    setConfirmLockPoll(false);
                                  }
                                })
                                .catch((err) => {
                                  setConfirmLockPoll(false);
                                  setPollError(formatPollErrorMessage(err, lang));
                                })
                                .finally(() => setPollBusy(false));
                            }}
                            className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-[11px] font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
                          >
                            {pollBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Lock className="h-3 w-3" />
                            )}
                            <span>{t("pollLockConfirmBtn")}</span>
                          </button>
                          <button
                            type="button"
                            disabled={pollBusy}
                            onClick={() => setConfirmLockPoll(false)}
                            className="hover-menu rounded-md p-0.5 transition disabled:opacity-45"
                            title={t("cancel")}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={pollBusy}
                          onClick={() => setConfirmLockPoll(true)}
                          className="hover-menu inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition disabled:opacity-45"
                          style={{ color: "var(--danger-text)" }}
                        >
                          <Lock className="h-3 w-3" />
                          <span>{t("pollLockBtn")}</span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            );
          })()
        ) : callData ? (
          <div
            className="my-0.5 flex min-w-[220px] max-w-[320px] items-center gap-3 rounded-xl px-3 py-2"
            style={{
              background: msg.is_outgoing ? "var(--card-bg)" : "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
              style={{
                background:
                  callData.outcome === "missed" || callData.outcome === "declined"
                    ? "var(--danger-bg)"
                    : "var(--accent-soft)",
                color:
                  callData.outcome === "missed" || callData.outcome === "declined"
                    ? "var(--danger-text)"
                    : msg.is_outgoing
                      ? "var(--link-out)"
                      : "var(--accent)",
              }}
            >
              {callData.callType === "video" ? (
                <Video className="h-4 w-4" />
              ) : callData.outcome === "missed" ? (
                <PhoneMissed className="h-4 w-4" />
              ) : msg.is_outgoing ? (
                <PhoneOutgoing className="h-4 w-4" />
              ) : (
                <PhoneIncoming className="h-4 w-4" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-semibold">
                {callData.callType === "video"
                  ? t("callCardVideoTitle")
                  : t("callCardVoiceTitle")}
              </div>
              <div
                className="text-xs tabular-nums"
                style={{
                  color:
                    callData.outcome === "missed" || callData.outcome === "declined"
                      ? "var(--danger-text)"
                      : "var(--text-secondary)",
                }}
              >
                {callData.durationSecs > 0
                  ? t("callCardCompleted", {
                      duration: formatCallDuration(callData.durationSecs),
                    })
                  : callData.outcome === "missed"
                    ? t("callCardMissed")
                    : callData.outcome === "cancelled"
                      ? t("callCardCancelled")
                      : callData.outcome === "declined"
                        ? t("callCardDeclined")
                        : t("callCardVoiceTitle")}
              </div>
            </div>
            {threadKind === "direct" && onStartVoiceCall && (
              <button
                type="button"
                disabled={Boolean(callDisabledReason)}
                onClick={() =>
                  onStartVoiceCall(
                    msg.thread_id,
                    msg.is_outgoing ? undefined : msg.sender_name,
                  )
                }
                title={
                  callDisabledReason === "relay_enabled"
                    ? t("callDisabledRelayTooltip")
                    : callDisabledReason === "busy"
                      ? t("callAlreadyActiveTooltip")
                      : t("callCardCallBack")
                }
                className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--accent)",
                }}
              >
                <Phone className="h-3.5 w-3.5" />
                <span>{t("callCardCallBack")}</span>
              </button>
            )}
          </div>
        ) : contactCardData ? (
          <div
            data-testid="contact-card-bubble"
            data-no-dblclick-reply="true"
            onClick={(e) => {
              if (selectMode) return;
              if ((e.target as HTMLElement | null)?.closest("button")) return;
              e.stopPropagation();
              if (contactCardData.userId && onOpenProfile) {
                onOpenProfile(contactCardData.userId);
              } else if (contactCardData.phone && onLookupPhone) {
                onLookupPhone(contactCardData.phone);
              } else if (contactCardData.qrCodeUrl) {
                onOpenImage(
                  contactCardData.qrCodeUrl,
                  `${t("contactCardBadge")} - ${contactCardData.displayName}`,
                  { threadId: msg.thread_id, msgId: msg.msg_id },
                );
              }
            }}
            className={`my-0.5 w-[264px] max-w-full overflow-hidden rounded-xl shadow-xs transition ${
              !selectMode &&
              ((contactCardData.userId && onOpenProfile) ||
                (contactCardData.phone && onLookupPhone) ||
                Boolean(contactCardData.qrCodeUrl))
                ? "cursor-pointer hover:brightness-[1.03]"
                : ""
            }`}
            style={{
              background: msg.is_outgoing ? "var(--card-bg)" : "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              className="flex items-center justify-between gap-2 px-3 py-1.5"
              style={{
                background: "var(--accent-soft)",
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <span
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide"
                style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
              >
                <Contact className="h-3.5 w-3.5 shrink-0" />
                <span>{t("contactCardBadge")}</span>
              </span>
              {contactCardData.qrCodeUrl && !selectMode && (
                <button
                  type="button"
                  data-testid="contact-card-qr-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenImage(
                      contactCardData.qrCodeUrl,
                      `${t("contactCardBadge")} - ${contactCardData.displayName}`,
                      { threadId: msg.thread_id, msgId: msg.msg_id },
                    );
                  }}
                  title={t("contactCardViewQrTitle")}
                  aria-label={t("contactCardViewQrTitle")}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md transition hover:bg-black/15"
                  style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                >
                  <QrCode className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-3 px-3 py-2.5">
              <ThreadAvatar
                avatar={contactCardData.avatar}
                title={contactCardData.displayName}
                kind="direct"
                size="md"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px] font-semibold">
                  {contactCardData.displayName}
                </div>
                {contactCardData.phone && (
                  <div className="mt-0.5 flex items-center gap-1 min-w-0">
                    {!selectMode && onLookupPhone ? (
                      <button
                        type="button"
                        data-testid="contact-card-phone-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onLookupPhone(contactCardData.phone);
                        }}
                        title={t("lookupPhoneAction")}
                        className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left text-xs font-medium hover:underline focus:outline-none"
                        style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                      >
                        <Phone className="h-3 w-3 shrink-0 opacity-85" />
                        <span className="truncate tabular-nums">{contactCardData.phone}</span>
                      </button>
                    ) : (
                      <div
                        className="flex min-w-0 flex-1 items-center gap-1 text-xs font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <Phone className="h-3 w-3 shrink-0 opacity-80" />
                        <span className="truncate tabular-nums">{contactCardData.phone}</span>
                      </div>
                    )}
                    {!selectMode && (
                      <button
                        type="button"
                        data-testid="contact-card-copy-phone-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCopyContactPhone(contactCardData.phone);
                        }}
                        title={phoneCopied ? t("phoneNumberCopied") : t("copyPhoneNumber")}
                        aria-label={phoneCopied ? t("phoneNumberCopied") : t("copyPhoneNumber")}
                        className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded transition hover:bg-black/15"
                        style={{
                          color: phoneCopied
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                        }}
                      >
                        {phoneCopied ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    )}
                  </div>
                )}
                {contactCardData.userId && (
                  <div
                    className={`mt-0.5 truncate font-mono ${
                      contactCardData.phone ? "text-[10px] opacity-60" : "text-[11px] opacity-75"
                    }`}
                    style={{ color: "var(--text-secondary)" }}
                  >
                    ID: {contactCardData.userId}
                  </div>
                )}
              </div>
            </div>

            {!selectMode &&
              ((contactCardData.userId && (onOpenProfile || onOpenContactCardChat)) ||
                (contactCardData.phone && onLookupPhone)) && (
                <div
                  className="grid grid-cols-2 divide-x border-t text-xs font-semibold"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  {contactCardData.userId ? (
                    <>
                      <button
                        type="button"
                        data-testid="contact-card-profile-btn"
                        disabled={!onOpenProfile}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenProfile?.(contactCardData.userId);
                        }}
                        className="hover-menu flex items-center justify-center gap-1.5 py-2 transition disabled:opacity-45"
                        style={{
                          color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <User className="h-3.5 w-3.5" />
                        <span>{t("contactCardViewProfileBtn")}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="contact-card-chat-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (onOpenContactCardChat) {
                            onOpenContactCardChat({
                              userId: contactCardData.userId,
                              displayName: contactCardData.displayName,
                              avatar: contactCardData.avatar,
                            });
                          } else {
                            onOpenProfile?.(contactCardData.userId);
                          }
                        }}
                        className="hover-menu flex items-center justify-center gap-1.5 py-2 transition"
                        style={{
                          color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        <span>{t("contactCardChatBtn")}</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-testid="contact-card-lookup-phone-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onLookupPhone?.(contactCardData.phone);
                      }}
                      className="hover-menu col-span-2 flex items-center justify-center gap-1.5 py-2 transition"
                      style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                    >
                      <Phone className="h-3.5 w-3.5" />
                      <span>{t("contactCardLookupPhoneBtn")}</span>
                    </button>
                  )}
                </div>
              )}
          </div>
        ) : oaListData ? (
          <div
            data-testid="oa-list-card"
            onDoubleClick={(e) => e.stopPropagation()}
            className="my-0.5 w-[312px] max-w-full overflow-hidden rounded-xl shadow-xs"
            style={{
              background: msg.is_outgoing ? "var(--card-bg)" : "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {(() => {
              const first = oaListData.items[0];
              const firstIsHeader = Boolean(
                first &&
                  (first.item_type.toLowerCase().includes("header") ||
                    (oaListData.items.length > 1 && first.thumb)),
              );
              const headerItem = firstIsHeader ? first : null;
              const childItems = firstIsHeader ? oaListData.items.slice(1) : oaListData.items;
              return (
                <>
                  {headerItem ? (
                    headerItem.thumb ? (
                      <button
                        type="button"
                        disabled={selectMode || !headerItem.href}
                        onClick={(e) => {
                          if (selectMode || !headerItem.href) return;
                          e.stopPropagation();
                          handleOpenExternalLink(headerItem.href);
                        }}
                        title={headerItem.href ? t("oaListOpenLinkTitle") : undefined}
                        className={`group/oa-hdr relative block w-full overflow-hidden text-left ${
                          !selectMode && headerItem.href ? "cursor-pointer" : "cursor-default"
                        }`}
                      >
                        <RelayImage
                          src={headerItem.thumb}
                          threadId={msg.thread_id}
                          msgId={msg.msg_id}
                          alt={headerItem.title || t("oaListCardBadge")}
                          referrerPolicy="no-referrer"
                          className="h-36 w-full object-cover transition duration-200 group-hover/oa-hdr:scale-[1.02]"
                          loading="lazy"
                        />
                        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/50 to-transparent px-3 pb-2.5 pt-8">
                          {headerItem.title && (
                            <div className="line-clamp-2 text-[13.5px] font-semibold leading-snug text-white">
                              {headerItem.title}
                            </div>
                          )}
                          {headerItem.description && (
                            <div className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-white/80">
                              {headerItem.description}
                            </div>
                          )}
                        </div>
                      </button>
                    ) : (
                      <div
                        className="flex items-start justify-between gap-2 px-3 py-2.5"
                        style={{
                          background: "var(--accent-soft)",
                          borderBottom: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div
                            className="inline-flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wide"
                            style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                          >
                            <Newspaper className="h-3 w-3 shrink-0" />
                            <span>{t("oaListCardBadge")}</span>
                          </div>
                          {headerItem.title && (
                            <div className="mt-0.5 text-[13.5px] font-semibold leading-snug">
                              {headerItem.title}
                            </div>
                          )}
                          {headerItem.description && (
                            <div
                              className="mt-0.5 line-clamp-2 text-[12px] leading-snug"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {headerItem.description}
                            </div>
                          )}
                        </div>
                        {headerItem.href && !selectMode && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenExternalLink(headerItem.href);
                            }}
                            title={t("oaListOpenLinkTitle")}
                            className="hover-menu mt-0.5 shrink-0 rounded-md p-1 transition"
                            style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )
                  ) : (
                    <div
                      className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide"
                      style={{
                        background: "var(--accent-soft)",
                        color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
                        borderBottom: "1px solid var(--border-subtle)",
                      }}
                    >
                      <Newspaper className="h-3.5 w-3.5 shrink-0" />
                      <span>{t("oaListCardBadge")}</span>
                    </div>
                  )}

                  {childItems.length > 0 && (
                    <div
                      className="divide-y"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      {childItems.map((item, idx) => {
                        const clickable = Boolean(item.href && !selectMode);
                        return (
                          <button
                            key={`oa-item-${idx}`}
                            type="button"
                            disabled={!clickable}
                            onClick={(e) => {
                              if (!clickable) return;
                              e.stopPropagation();
                              handleOpenExternalLink(item.href);
                            }}
                            title={clickable ? t("oaListOpenLinkTitle") : undefined}
                            className={`flex w-full items-center gap-2.5 px-3 py-2 text-left transition ${
                              clickable ? "hover-menu cursor-pointer" : "cursor-default"
                            }`}
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            <div className="min-w-0 flex-1">
                              {item.title && (
                                <div className="line-clamp-2 text-[13px] font-medium leading-snug">
                                  {item.title}
                                </div>
                              )}
                              {item.description && (
                                <div
                                  className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  {item.description}
                                </div>
                              )}
                            </div>
                            {item.thumb ? (
                              <RelayImage
                                src={item.thumb}
                                alt={item.title || t("oaListCardBadge")}
                                referrerPolicy="no-referrer"
                                className="h-12 w-12 shrink-0 rounded-lg object-cover"
                                loading="lazy"
                              />
                            ) : (
                              clickable && (
                                <ChevronRight
                                  className="h-4 w-4 shrink-0 opacity-60"
                                  style={{ color: "var(--text-secondary)" }}
                                />
                              )
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        ) : zInstantData && mergedZInstantView && zInstantBankCard ? (
          <div
            data-testid="zinstant-bank-card"
            onDoubleClick={(e) => e.stopPropagation()}
            className="my-0.5 w-[312px] max-w-full overflow-hidden rounded-xl shadow-xs"
            style={{
              background: msg.is_outgoing ? "var(--card-bg)" : "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              className="flex items-center justify-between gap-2 px-3 py-2 text-white"
              style={{ background: zInstantBankCard.accent }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Landmark className="h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-bold leading-tight">
                    {zInstantBankCard.bankShortName || zInstantBankCard.bankName}
                  </div>
                  {zInstantBankCard.bankBin && (
                    <div className="font-mono text-[10.5px] opacity-90">
                      BIN {zInstantBankCard.bankBin}
                    </div>
                  )}
                </div>
              </div>
              {zInstantBankCard.bankCode && (
                <span className="shrink-0 rounded-md bg-white/20 px-1.5 py-0.5 text-[10px] font-bold">
                  {zInstantBankCard.bankCode}
                </span>
              )}
            </div>
            <div className="flex flex-col items-center gap-2 px-3 py-3 text-center">
              {zInstantBankQrMatrix && (
                <div className="rounded-lg bg-white p-2 shadow-xs">
                  <svg
                    width={124}
                    height={124}
                    viewBox={`0 0 ${zInstantBankQrMatrix.length} ${zInstantBankQrMatrix.length}`}
                    shapeRendering="crispEdges"
                    aria-label="VietQR"
                  >
                    <rect
                      width={zInstantBankQrMatrix.length}
                      height={zInstantBankQrMatrix.length}
                      fill="#ffffff"
                    />
                    {zInstantBankQrMatrix.map((row, rIdx) =>
                      row.map((cell, cIdx) =>
                        cell ? (
                          <rect
                            key={`${rIdx}-${cIdx}`}
                            x={cIdx}
                            y={rIdx}
                            width={1}
                            height={1}
                            fill="#0f172a"
                          />
                        ) : null,
                      ),
                    )}
                  </svg>
                </div>
              )}
              <div className="w-full min-w-0">
                <div
                  className="text-[10.5px] font-medium uppercase tracking-wide"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {lang === "en" ? "Account number" : lang === "ko" ? "계좌번호" : "Số tài khoản"}
                </div>
                <div
                  className="mt-0.5 select-all break-all font-mono text-[16px] font-bold tracking-wide"
                  style={{ color: "var(--text-primary)" }}
                >
                  {formatBankAccountDisplay(zInstantBankCard.accountNumber)}
                </div>
                {zInstantBankCard.accountHolder && (
                  <div
                    className="mt-0.5 truncate text-[12px] font-semibold uppercase"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {zInstantBankCard.accountHolder}
                  </div>
                )}
                {zInstantBankCard.amountVnd && (
                  <div
                    className="mt-1 inline-flex rounded-full px-2 py-0.5 text-[11.5px] font-bold"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    {formatVndNumber(zInstantBankCard.amountVnd)} VND
                  </div>
                )}
                {zInstantBankCard.description && (
                  <div
                    className="mt-0.5 truncate text-[11.5px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {zInstantBankCard.description}
                  </div>
                )}
              </div>
            </div>
            <div
              className="flex divide-x border-t text-[12px] font-semibold"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (selectMode) return;
                  void copyTextReliable(zInstantBankCard.accountNumber)
                    .then(() => {
                      setBankCardAcctCopied(true);
                      if (bankCardAcctCopiedTimerRef.current !== null) {
                        window.clearTimeout(bankCardAcctCopiedTimerRef.current);
                      }
                      bankCardAcctCopiedTimerRef.current = window.setTimeout(() => {
                        bankCardAcctCopiedTimerRef.current = null;
                        setBankCardAcctCopied(false);
                      }, 1800);
                    })
                    .catch((err) => onCopyError?.(err));
                }}
                className="flex flex-1 items-center justify-center gap-1.5 px-2.5 py-2 transition hover:brightness-95"
                style={{
                  color: bankCardAcctCopied
                    ? "var(--status-success-text)"
                    : msg.is_outgoing
                      ? "var(--link-out)"
                      : "var(--accent)",
                }}
              >
                {bankCardAcctCopied ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>
                  {bankCardAcctCopied
                    ? lang === "en"
                      ? "Copied"
                      : lang === "ko"
                        ? "복사됨"
                        : "Đã sao chép"
                    : lang === "en"
                      ? "Copy number"
                      : lang === "ko"
                        ? "계좌 복사"
                        : "Sao chép STK"}
                </span>
              </button>
              {zInstantBankCard.bank && onOpenQuickVietQr && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (selectMode || !zInstantBankCard.bank) return;
                    onOpenQuickVietQr({
                      bank: zInstantBankCard.bank,
                      accountNumber: zInstantBankCard.accountNumber,
                      accountHolder: zInstantBankCard.accountHolder,
                      amountVnd: zInstantBankCard.amountVnd,
                      description: zInstantBankCard.description,
                    });
                  }}
                  className="flex flex-1 items-center justify-center gap-1.5 px-2.5 py-2 transition hover:brightness-95"
                  style={{
                    borderColor: "var(--border-subtle)",
                    color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
                  }}
                >
                  <QrCode className="h-3.5 w-3.5" />
                  <span>{lang === "en" ? "VietQR" : lang === "ko" ? "VietQR" : "Tạo VietQR"}</span>
                </button>
              )}
            </div>
          </div>
        ) : zInstantData && mergedZInstantView ? (
          (() => {
            const fullBody = mergedZInstantView.paragraphs.join("\n\n");
            const isLongBody = fullBody.length > 520;
            const visibleBody =
              isLongBody && !zInstantExpanded ? `${fullBody.slice(0, 520).trimEnd()}…` : fullBody;
            const hasManyRows = mergedZInstantView.rows.length > 8;
            const visibleRows =
              hasManyRows && !zInstantExpanded
                ? mergedZInstantView.rows.slice(0, 8)
                : mergedZInstantView.rows;
            const hasExpandable = isLongBody || hasManyRows;
            const isRichWide =
              fullBody.length > 180 ||
              mergedZInstantView.rows.length > 0 ||
              mergedZInstantView.bannerImages.length > 0;

            return (
              <div
                data-testid="zinstant-card"
                onDoubleClick={(e) => e.stopPropagation()}
                className={`my-0.5 ${isRichWide ? "w-[356px]" : "w-[300px]"} max-w-full overflow-hidden rounded-xl shadow-xs`}
                style={{
                  background: msg.is_outgoing ? "var(--card-bg)" : "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                {mergedZInstantView.bannerImages.length > 0 && (
                  <div
                    className="overflow-hidden border-b"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!selectMode) {
                          onOpenImage(
                            mergedZInstantView.bannerImages[0],
                            mergedZInstantView.title || t("zInstantCardBadge"),
                          );
                        }
                      }}
                      className="block w-full cursor-pointer overflow-hidden"
                    >
                      <RelayImage
                        src={mergedZInstantView.bannerImages[0]}
                        threadId={msg.thread_id}
                        msgId={msg.msg_id}
                        alt={mergedZInstantView.title || t("zInstantCardBadge")}
                        referrerPolicy="no-referrer"
                        className="max-h-44 w-full object-cover transition hover:brightness-95"
                        loading="lazy"
                      />
                    </button>
                  </div>
                )}
                <div className="px-3 py-2.5">
                  <div className="flex items-start gap-2.5">
                    {zInstantData.icon ? (
                      <RelayImage
                        src={zInstantData.icon}
                        alt={mergedZInstantView.title || t("zInstantCardBadge")}
                        referrerPolicy="no-referrer"
                        className="mt-0.5 h-8 w-8 shrink-0 rounded-lg object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <span
                        className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                        style={{
                          background: "var(--accent-soft)",
                          color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
                        }}
                      >
                        <Bell className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[10.5px] font-semibold uppercase tracking-wide"
                        style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                      >
                        {t("zInstantCardBadge")}
                      </div>
                      {mergedZInstantView.title && (
                        <div className="mt-0.5 text-[13.5px] font-semibold leading-snug break-words">
                          {mergedZInstantView.title}
                        </div>
                      )}
                    </div>
                  </div>
                  {visibleBody && (
                    <div
                      className="mt-2 whitespace-pre-wrap break-words text-[12.5px] leading-[1.48]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {visibleBody}
                    </div>
                  )}
                  {visibleRows.length > 0 && (
                    <div
                      className="mt-2.5 divide-y rounded-lg border text-[12px]"
                      style={{
                        borderColor: "var(--border-subtle)",
                        background: "var(--quote-bg)",
                      }}
                    >
                      {visibleRows.map((row, idx) => (
                        <div
                          key={`zi-row-${idx}`}
                          className="flex items-start justify-between gap-3 px-2.5 py-1.5"
                          style={{ borderColor: "var(--border-subtle)" }}
                        >
                          <span
                            className="shrink-0 max-w-[44%] font-medium break-words"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {row.label}
                          </span>
                          <span className="min-w-0 flex-1 text-right font-semibold break-words">
                            {row.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {hasExpandable && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setZInstantExpanded((prev) => !prev);
                      }}
                      className="mt-2 inline-flex items-center gap-1 text-[12px] font-semibold transition hover:opacity-80"
                      style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
                    >
                      {zInstantExpanded
                        ? lang === "en"
                          ? "Show less"
                          : lang === "ko"
                            ? "접기"
                            : "Thu gọn"
                        : lang === "en"
                          ? "Read full content"
                          : lang === "ko"
                            ? "전체 보기"
                            : "Xem đầy đủ"}
                    </button>
                  )}
                  {zInstantHydrating && (
                    <div
                      className="mt-2 flex items-center gap-1.5 text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                      <span>
                        {lang === "en"
                          ? "Loading full details..."
                          : lang === "ko"
                            ? "상세 내용 불러오는 중..."
                            : "Đang tải đầy đủ nội dung..."}
                      </span>
                    </div>
                  )}
                </div>
                {mergedZInstantView.actions.length > 0 && (
                  <div
                    className="divide-y border-t"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    {mergedZInstantView.actions.map((act, idx) => {
                      const clickable = Boolean(act.href && !selectMode);
                      return (
                        <button
                          key={`zinstant-btn-${idx}`}
                          type="button"
                          disabled={!clickable}
                          onClick={(e) => {
                            if (!clickable) return;
                            e.stopPropagation();
                            handleOpenExternalLink(act.href);
                          }}
                          className={`flex w-full items-center justify-center gap-1.5 px-3 py-2 text-[12.5px] font-semibold transition ${
                            clickable ? "hover-menu cursor-pointer" : "cursor-default opacity-50"
                          }`}
                          style={{
                            color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
                            borderColor: "var(--border-subtle)",
                          }}
                        >
                          <span className="truncate">{act.title}</span>
                          {clickable && <ExternalLink className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()
        ) : locationCardData ? (
          <div
            data-testid="location-card"
            onDoubleClick={(e) => e.stopPropagation()}
            className="my-0.5 w-[288px] max-w-full overflow-hidden rounded-xl shadow-xs"
            style={{
              background: msg.is_outgoing ? "var(--card-bg)" : "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div
              className="flex items-center justify-between gap-2 px-3 py-1.5"
              style={{
                background: "var(--accent-soft)",
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <span
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide"
                style={{ color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)" }}
              >
                <MapPin className="h-3.5 w-3.5 shrink-0" />
                <span>{t("locationCardBadge")}</span>
              </span>
              <span
                className="truncate font-mono text-[10.5px] tabular-nums opacity-85"
                style={{ color: "var(--text-secondary)" }}
              >
                {formatLocationCoords(locationCardData.latitude, locationCardData.longitude)}
              </span>
            </div>

            {locationCardData.thumb && (
              <button
                type="button"
                disabled={selectMode || !locationCardData.maps_url}
                onClick={(e) => {
                  if (selectMode || !locationCardData.maps_url) return;
                  e.stopPropagation();
                  handleOpenExternalLink(locationCardData.maps_url);
                }}
                className={`relative block w-full overflow-hidden border-b ${
                  !selectMode && locationCardData.maps_url ? "cursor-pointer" : "cursor-default"
                }`}
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <RelayImage
                  src={locationCardData.thumb}
                  threadId={msg.thread_id}
                  msgId={msg.msg_id}
                  alt={locationCardData.title || t("locationCardFallbackTitle")}
                  referrerPolicy="no-referrer"
                  className="h-32 w-full object-cover transition hover:brightness-95"
                  loading="lazy"
                />
              </button>
            )}

            <div className="px-3 py-2.5">
              <div className="line-clamp-2 text-[13.5px] font-semibold leading-snug">
                {locationCardData.title || t("locationCardFallbackTitle")}
              </div>
              {locationCardData.description && (
                <div
                  className="mt-0.5 line-clamp-2 text-[12px] leading-snug"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {locationCardData.description}
                </div>
              )}
            </div>

            {!selectMode && (
              <div
                className="grid grid-cols-2 divide-x border-t text-xs font-semibold"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <button
                  type="button"
                  data-testid="location-open-maps-btn"
                  disabled={!locationCardData.maps_url}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (locationCardData.maps_url) {
                      handleOpenExternalLink(locationCardData.maps_url);
                    }
                  }}
                  className="hover-menu flex items-center justify-center gap-1.5 px-2 py-2 transition disabled:opacity-45"
                  style={{
                    color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t("locationOpenMapsBtn")}</span>
                </button>
                <button
                  type="button"
                  data-testid="location-copy-coords-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCopyLocationCoords(
                      locationCardData.latitude,
                      locationCardData.longitude,
                    );
                  }}
                  className="hover-menu flex items-center justify-center gap-1.5 px-2 py-2 transition"
                  style={{
                    color: coordsCopied
                      ? "var(--status-success-text)"
                      : "var(--text-secondary)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  {coordsCopied ? (
                    <>
                      <Check className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{t("locationCoordsCopied")}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{t("locationCopyCoordsBtn")}</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        ) : lanShareCardData ? (
          <LanShareMessageCard
            card={lanShareCardData}
            msgKey={msg.msg_id || msg.cli_msg_id || String(msg.ts)}
            isOutgoing={msg.is_outgoing}
            disabled={selectMode}
            onOpenExternalLink={handleOpenExternalLink}
          />
        ) : internetP2pCardData ? (
          <InternetP2pMessageCard
            card={internetP2pCardData}
            msgKey={msg.msg_id || msg.cli_msg_id || String(msg.ts)}
            disabled={selectMode}
          />
        ) : tezaAppData ? (
          <div
            data-testid="teza-app-rich-card"
            className="my-0.5 w-full min-w-[232px] max-w-[360px] overflow-hidden rounded-xl border"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {bulletinCardView?.variant === "bulletin" ? (
              <>
                <div
                  className="flex items-center justify-between gap-2 border-b px-3 py-1.5"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Pin className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                    <span className="truncate text-[11.5px] font-bold">Bảng tin Ghim</span>
                    <span
                      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                        bulletinCardView.category === "important"
                          ? "bg-rose-500/15 text-rose-500"
                          : bulletinCardView.category === "policy"
                            ? "bg-violet-500/15 text-violet-500"
                            : bulletinCardView.category === "doc"
                              ? "bg-teal-500/15 text-teal-500"
                              : bulletinCardView.category === "plan"
                                ? "bg-emerald-500/15 text-emerald-500"
                                : "bg-blue-500/15 text-blue-500"
                      }`}
                    >
                      {bulletinCardView.categoryLabel}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {bulletinCardView.pinnedTop && (
                      <span
                        title="Nổi bật trên đầu bảng tin"
                        className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-500"
                      >
                        ★
                      </span>
                    )}
                    {bulletinCardView.archived && (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{
                          background: "var(--chip-bg)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Lưu trữ
                      </span>
                    )}
                  </div>
                </div>
                <div className="px-3 py-2.5">
                  {bulletinCardView.title &&
                    bulletinCardView.title !== bulletinCardView.content && (
                      <div className="mb-1 text-[13.5px] font-bold leading-snug wrap-anywhere">
                        {bulletinCardView.title}
                      </div>
                    )}
                  <div className="whitespace-pre-wrap text-[13px] leading-[1.45] wrap-anywhere">
                    {bulletinCardView.content}
                  </div>
                  {(bulletinCardView.dueDate || bulletinCardView.note) && (
                    <div
                      className="mt-2 flex flex-col gap-1 rounded-lg px-2.5 py-1.5 text-[11.5px]"
                      style={{
                        background: "var(--quote-bg)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {bulletinCardView.dueDate && (
                        <div className="flex items-center gap-1.5 font-medium">
                          <CalendarClock className="h-3 w-3 shrink-0" />
                          <span>Hạn: {bulletinCardView.dueDate}</span>
                        </div>
                      )}
                      {bulletinCardView.note && (
                        <div className="whitespace-pre-wrap wrap-anywhere">
                          {bulletinCardView.note}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {!selectMode && onOpenMiniAppCard && (
                  <div
                    className="grid grid-cols-2 divide-x border-t text-xs font-semibold"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenMiniAppCard({
                          appId: BULLETIN_BOARD_APP_ID,
                          threadId: msg.thread_id,
                          focusRecordId: bulletinCardView.bulletinId,
                          openComments: false,
                        });
                      }}
                      className="hover-menu flex items-center justify-center gap-1.5 px-2 py-2 transition"
                      style={{
                        color: "var(--accent)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <Pin className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">Mở Bảng tin</span>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenMiniAppCard({
                          appId: BULLETIN_BOARD_APP_ID,
                          threadId: msg.thread_id,
                          focusRecordId: bulletinCardView.bulletinId,
                          openComments: true,
                        });
                      }}
                      className="hover-menu flex items-center justify-center gap-1.5 px-2 py-2 transition"
                      style={{
                        color: "var(--accent)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">Bình luận</span>
                    </button>
                  </div>
                )}
              </>
            ) : bulletinCardView?.variant === "comment" ? (
              <>
                <div className="px-3 py-2">
                  <div
                    className="mb-1.5 flex items-center gap-1.5 rounded-md border-l-2 px-2 py-1 text-[11.5px]"
                    style={{
                      borderColor: "var(--accent)",
                      background: "var(--quote-bg)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <MessageSquare className="h-3 w-3 shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="truncate font-semibold">
                      {bulletinCardView.bulletinTitle || "Bình luận trên Bảng tin Ghim"}
                    </span>
                  </div>
                  <div className="whitespace-pre-wrap text-[13px] leading-[1.42] wrap-anywhere">
                    {bulletinCardView.text}
                  </div>
                </div>
                {!selectMode && onOpenMiniAppCard && bulletinCardView.bulletinId && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenMiniAppCard({
                        appId: BULLETIN_BOARD_APP_ID,
                        threadId: msg.thread_id,
                        focusRecordId: bulletinCardView.bulletinId,
                        openComments: true,
                      });
                    }}
                    className="hover-menu flex w-full items-center justify-between border-t px-3 py-1.5 text-[11.5px] font-semibold transition"
                    style={{
                      borderColor: "var(--border-subtle)",
                      color: "var(--accent)",
                    }}
                  >
                    <span className="flex items-center gap-1.5">
                      <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                      Xem luồng bình luận
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  </button>
                )}
              </>
            ) : bulletinCardView?.variant === "settings" || bulletinCardView?.variant === "delete" ? (
              <div className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                <div className="flex min-w-0 items-center gap-2">
                  {bulletinCardView.variant === "settings" ? (
                    <Lock className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                  ) : (
                    <Pin className="h-3.5 w-3.5 shrink-0 opacity-70" />
                  )}
                  <span className="wrap-anywhere" style={{ color: "var(--text-secondary)" }}>
                    {bulletinCardView.summaryText}
                  </span>
                </div>
                {!selectMode && onOpenMiniAppCard && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenMiniAppCard({
                        appId: BULLETIN_BOARD_APP_ID,
                        threadId: msg.thread_id,
                      });
                    }}
                    className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-80"
                    style={{ color: "var(--accent)" }}
                  >
                    Mở
                  </button>
                )}
              </div>
            ) : tezaAppData.kind === "approve" ? (
              <div className="px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-bold text-emerald-500">
                    <Blocks className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Đã duyệt Mini App nhóm</span>
                  </div>
                  <span
                    className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                    style={{
                      background: "var(--chip-bg)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    v{tezaAppData.version}
                  </span>
                </div>
                <div className="mt-1 text-[12.5px] leading-snug wrap-anywhere">
                  {tezaAppData.readableLine || tezaAppData.appId}
                </div>
              </div>
            ) : (
              <>
                <div className="px-3 py-2">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                    <Blocks className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="truncate">{tezaAppData.appId}</span>
                  </div>
                  <div className="mt-1 whitespace-pre-wrap text-[13px] leading-snug wrap-anywhere">
                    {formatTezaAppPreview(msg.text)}
                  </div>
                </div>
                {!selectMode && onOpenMiniAppCard && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenMiniAppCard({
                        appId: tezaAppData.appId,
                        threadId: msg.thread_id,
                      });
                    }}
                    className="hover-menu flex w-full items-center justify-between border-t px-3 py-1.5 text-[11.5px] font-semibold transition"
                    style={{
                      borderColor: "var(--border-subtle)",
                      color: "var(--accent)",
                    }}
                  >
                    <span>Mở Mini App</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  </button>
                )}
              </>
            )}
          </div>
        ) : isBuzz ? (
          <div
            className="my-0.5 inline-flex items-center gap-2 rounded-xl bg-amber-500/20 px-3 py-1.5 font-extrabold tracking-wider ring-1 ring-amber-400/40"
            style={{ color: "var(--status-warn-text)" }}
          >
            <Zap className="h-4 w-4 animate-pulse fill-current" />
            <span className="text-[16px]">BUZZ!</span>
          </div>
        ) : (
          renderedDisplayText && (
            <div
              className={`msg-body-text whitespace-pre-wrap wrap-anywhere ${
                isPureEmoticon ? "py-0.5 leading-none" : "leading-[1.38]"
              } ${
                isRecalledTombstoneOnly ? "italic opacity-65" : ""
              } ${replaceWithTranslation && translation?.loading ? "opacity-75" : ""}`}
            >
              {!isE2eeUnsupported &&
                (() => {
                  const activeMentions =
                    !isReplaced && renderedDisplayText === msg.text ? msg.mentions : undefined;

                  const renderProseSlice = (
                    sliceText: string,
                    sliceOffset: number,
                    sliceKey: string,
                    allowInlineSinglePara: boolean,
                  ): ReactNode => {
                    if (!sliceText) return null;
                    const sliceEnd = sliceOffset + sliceText.length;
                    const sliceMentions = sliceMentionsForRange(
                      activeMentions,
                      sliceOffset,
                      sliceEnd,
                    );
                    const sliceStyles = sliceStylesForRange(
                      activeTextStyles,
                      sliceOffset,
                      sliceEnd,
                    );

                    if (sliceStyles.length === 0) {
                      return (
                        <span key={sliceKey}>
                          {renderLinkedTextWithInlineCode(
                            sliceText,
                            msg.is_outgoing,
                            emojiStyle,
                            mentionMembers,
                            onOpenProfile,
                            selectMode,
                            t("viewMemberProfileTitle"),
                            highlightQuery,
                            isPureEmoticon,
                            threadKind === "group",
                            handleOpenExternalLink,
                            onLookupPhone,
                            onCopyError,
                            t("phoneNumberTooltip"),
                            t("copyPhoneNumber"),
                            sliceMentions,
                          )}
                        </span>
                      );
                    }

                    const blocks = buildRichTextBlocks(sliceText, sliceStyles);
                    const renderLine = (
                      lineStart: number,
                      lineEnd: number,
                      runs: readonly RichTextInlineRun[],
                      lineKey: string,
                    ): ReactNode =>
                      renderRichTextLine(
                        sliceText.slice(lineStart, lineEnd),
                        lineStart,
                        runs,
                        lineKey,
                        msg.is_outgoing,
                        emojiStyle,
                        mentionMembers,
                        onOpenProfile,
                        selectMode,
                        t("viewMemberProfileTitle"),
                        highlightQuery,
                        threadKind === "group",
                        handleOpenExternalLink,
                        onLookupPhone,
                        onCopyError,
                        t("phoneNumberTooltip"),
                        t("copyPhoneNumber"),
                        sliceMentions,
                      );

                    if (
                      allowInlineSinglePara &&
                      blocks.length === 1 &&
                      blocks[0].kind === "paragraph" &&
                      blocks[0].indentLevel === 0
                    ) {
                      return (
                        <span key={sliceKey}>
                          {renderLine(
                            blocks[0].lineStart,
                            blocks[0].lineEnd,
                            blocks[0].runs,
                            `${sliceKey}-p0`,
                          )}
                        </span>
                      );
                    }

                    return (
                      <div key={sliceKey} className="space-y-0.5">
                        {blocks.map((block, bIdx) => {
                          if (block.kind === "bullet_list") {
                            return (
                              <ul
                                key={`${sliceKey}-ul-${bIdx}`}
                                className="my-0.5 list-disc space-y-0.5 pl-5"
                              >
                                {block.items.map((item, iIdx) => (
                                  <li
                                    key={`${sliceKey}-uli-${bIdx}-${iIdx}`}
                                    style={
                                      item.indentLevel > 0
                                        ? { marginLeft: `${item.indentLevel * 14}px` }
                                        : undefined
                                    }
                                  >
                                    {renderLine(
                                      item.lineStart,
                                      item.lineEnd,
                                      item.runs,
                                      `${sliceKey}-ulr-${bIdx}-${iIdx}`,
                                    )}
                                    {item.continuationLines?.map((cl, clIdx) => (
                                      <span key={`${sliceKey}-ulc-${bIdx}-${iIdx}-${clIdx}`}>
                                        <br />
                                        {cl.runs.length > 0
                                          ? renderLine(
                                              cl.lineStart,
                                              cl.lineEnd,
                                              cl.runs,
                                              `${sliceKey}-ulcr-${bIdx}-${iIdx}-${clIdx}`,
                                            )
                                          : "\u00A0"}
                                      </span>
                                    ))}
                                  </li>
                                ))}
                              </ul>
                            );
                          }
                          if (block.kind === "ordered_list") {
                            return (
                              <ol
                                key={`${sliceKey}-ol-${bIdx}`}
                                className="my-0.5 list-decimal space-y-0.5 pl-5"
                              >
                                {block.items.map((item, iIdx) => (
                                  <li
                                    key={`${sliceKey}-oli-${bIdx}-${iIdx}`}
                                    style={
                                      item.indentLevel > 0
                                        ? { marginLeft: `${item.indentLevel * 14}px` }
                                        : undefined
                                    }
                                  >
                                    {renderLine(
                                      item.lineStart,
                                      item.lineEnd,
                                      item.runs,
                                      `${sliceKey}-olr-${bIdx}-${iIdx}`,
                                    )}
                                    {item.continuationLines?.map((cl, clIdx) => (
                                      <span key={`${sliceKey}-olc-${bIdx}-${iIdx}-${clIdx}`}>
                                        <br />
                                        {cl.runs.length > 0
                                          ? renderLine(
                                              cl.lineStart,
                                              cl.lineEnd,
                                              cl.runs,
                                              `${sliceKey}-olcr-${bIdx}-${iIdx}-${clIdx}`,
                                            )
                                          : "\u00A0"}
                                      </span>
                                    ))}
                                  </li>
                                ))}
                              </ol>
                            );
                          }
                          return (
                            <div
                              key={`${sliceKey}-p-${bIdx}`}
                              style={
                                block.indentLevel > 0
                                  ? { paddingLeft: `${block.indentLevel * 14}px` }
                                  : undefined
                              }
                            >
                              {block.runs.length > 0
                                ? renderLine(
                                    block.lineStart,
                                    block.lineEnd,
                                    block.runs,
                                    `${sliceKey}-pr-${bIdx}`,
                                  )
                                : "\u00A0"}
                            </div>
                          );
                        })}
                      </div>
                    );
                  };

                  if (fencedCodeBlocks.length === 0) {
                    return renderProseSlice(renderedDisplayText, 0, "body", true);
                  }

                  const nodes: ReactNode[] = [];
                  let cursor = 0;
                  fencedCodeBlocks.forEach((cb, cbIdx) => {
                    if (cb.start > cursor) {
                      let sStart = cursor;
                      let sEnd = cb.start;
                      if (cbIdx > 0 && renderedDisplayText[sStart] === "\r") sStart += 1;
                      if (cbIdx > 0 && renderedDisplayText[sStart] === "\n") sStart += 1;
                      if (sEnd > sStart && renderedDisplayText[sEnd - 1] === "\n") sEnd -= 1;
                      if (sEnd > sStart && renderedDisplayText[sEnd - 1] === "\r") sEnd -= 1;
                      if (sEnd > sStart) {
                        nodes.push(
                          renderProseSlice(
                            renderedDisplayText.slice(sStart, sEnd),
                            sStart,
                            `pre-${cbIdx}`,
                            false,
                          ),
                        );
                      }
                    }
                    const isCopied = copiedCodeIdx === cbIdx;
                    nodes.push(
                      <div
                        key={`cb-${cbIdx}`}
                        data-testid="msg-code-block"
                        className="my-1.5 overflow-hidden rounded-xl border"
                        style={{
                          background: "var(--quote-bg)",
                          borderColor: "var(--border-subtle)",
                        }}
                        onDoubleClick={(e) => e.stopPropagation()}
                      >
                        <div
                          data-no-copy="true"
                          className="flex select-none items-center justify-between gap-2 px-2.5 py-1 text-[11px]"
                          style={{
                            borderBottom: "1px solid var(--border-subtle)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          <span className="truncate font-mono font-medium">
                            {cb.language || t("rtfCodeBlockPlainLabel")}
                          </span>
                          {!selectMode && (
                            <button
                              type="button"
                              data-testid="msg-code-copy-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                void copyTextReliable(cb.code)
                                  .then(() => {
                                    setCopiedCodeIdx(cbIdx);
                                    if (codeCopiedTimerRef.current !== null) {
                                      window.clearTimeout(codeCopiedTimerRef.current);
                                    }
                                    codeCopiedTimerRef.current = window.setTimeout(() => {
                                      codeCopiedTimerRef.current = null;
                                      setCopiedCodeIdx(null);
                                    }, 1800);
                                  })
                                  .catch((err) => onCopyError?.(err));
                              }}
                              title={isCopied ? t("rtfCodeBlockCopied") : t("rtfCodeBlockCopy")}
                              className="hover-surface inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition"
                              style={{
                                color: isCopied
                                  ? "var(--status-success-text)"
                                  : "var(--text-secondary)",
                              }}
                            >
                              {isCopied ? (
                                <>
                                  <Check className="h-3 w-3" />
                                  <span>{t("rtfCodeBlockCopied")}</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  <span>{t("rtfCodeBlockCopy")}</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                        <pre className="overflow-x-auto whitespace-pre px-3 py-2 font-mono text-[12.5px] leading-[1.45] select-text">
                          <code>{renderHighlightedPlain(cb.code, highlightQuery)}</code>
                        </pre>
                      </div>,
                    );
                    cursor = cb.end;
                  });

                  if (cursor < renderedDisplayText.length) {
                    let sStart = cursor;
                    if (renderedDisplayText[sStart] === "\r") sStart += 1;
                    if (renderedDisplayText[sStart] === "\n") sStart += 1;
                    if (sStart < renderedDisplayText.length) {
                      nodes.push(
                        renderProseSlice(
                          renderedDisplayText.slice(sStart),
                          sStart,
                          "post-cb",
                          false,
                        ),
                      );
                    }
                  }

                  return nodes;
                })()}
              {useInlineMeta && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none inline-block h-[11px] select-none align-baseline"
                  style={{ width: `${inlineMetaWidthPx}px` }}
                />
              )}
            </div>
          )
        )}

        {detectedBankTransfer && onOpenQuickVietQr && !selectMode && (
          <button
            type="button"
            data-no-copy="true"
            data-testid="msg-quick-vietqr-btn"
            onClick={(e) => {
              e.stopPropagation();
              onOpenQuickVietQr(detectedBankTransfer);
            }}
            title={t("quickVietQrChipTitle")}
            className="mt-1.5 inline-flex max-w-full select-none items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-90"
            style={{
              background: msg.is_outgoing ? "rgba(255,255,255,0.16)" : "var(--accent-soft)",
              color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <QrCode className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {t("quickVietQrChipLabel", {
                bank: detectedBankTransfer.bank.shortName,
                acct: detectedBankTransfer.accountNumber,
              })}
              {detectedBankTransfer.amountVnd
                ? ` • ${formatVndNumber(detectedBankTransfer.amountVnd)}đ`
                : ""}
            </span>
          </button>
        )}

        {recalledView.canRevealOriginal && !selectMode && (
          <button
            type="button"
            data-no-copy="true"
            data-testid="recalled-reveal-btn"
            onClick={(e) => {
              e.stopPropagation();
              setRecalledRevealed(true);
            }}
            className="mt-1 inline-flex select-none items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition hover:opacity-85"
            style={{
              background: msg.is_outgoing ? "var(--recalled-self-bg)" : "var(--bg-hover)",
              color: msg.is_outgoing ? "var(--recalled-self-text)" : "var(--text-secondary)",
            }}
          >
            <Eye className="h-3 w-3 shrink-0" />
            <span>{t("recalledRevealOriginalBtn")}</span>
          </button>
        )}

        {hasTranslationPanel && translation && (
          <div
            className="mt-2 border-t pt-1.5"
            style={{
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="mb-0.5 flex items-center justify-between gap-2 text-xs opacity-85">
              <span className="flex items-center gap-1 font-medium">
                <Languages className="h-3.5 w-3.5" />
                {translation.loading
                  ? t("translatingDots")
                  : translation.error
                    ? t("translateError")
                    : translation.note
                      ? t("translateHeader")
                      : `${t("translateHeader")}${translation.src ? ` · ${translation.src}` : ""}${
                          translation.targetLang ? ` → ${translation.targetLang}` : ""
                        }`}
              </span>
              {replaceWithTranslation && hasVisibleTranslation ? (
                <button
                  type="button"
                  onClick={() => setShowOriginal(false)}
                  className="hover:underline"
                >
                  {t("viewTranslation")}
                </button>
              ) : (
                onHideTranslation &&
                !translation.loading && (
                  <button
                    type="button"
                    onClick={() => onHideTranslation(msg.msg_id)}
                    className="hover:underline"
                  >
                    {t("hideTranslation")}
                  </button>
                )
              )}
            </div>
            {translation.loading ? (
              <div className="flex items-center gap-1.5 text-[13.5px] opacity-80">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{t("translatingBody")}</span>
              </div>
            ) : translation.error ? (
              <div
                className="text-[13px]"
                style={{ color: "var(--danger-text)" }}
              >
                {translation.error}
              </div>
            ) : translation.note ? (
              <div
                className="text-[13px] opacity-85"
                style={{
                  color: "var(--text-secondary)",
                }}
              >
                {translation.note}
              </div>
            ) : (
              <div className="whitespace-pre-wrap wrap-anywhere text-[15px] leading-[1.5] opacity-95">
                {translation.text}
              </div>
            )}
          </div>
        )}

        {useInlineMeta ? (
          <span
            data-no-copy="true"
            className="absolute right-2.5 select-none"
            style={{ bottom: "var(--bubble-py)" }}
          >
            {timestampEl}
          </span>
        ) : (
          <div
            data-no-copy="true"
            className="mt-0.5 flex select-none items-center justify-end gap-2"
          >
            {reactionSummary.totalCount > 0 && (
              <div
                data-no-dblclick-reply="true"
                className="group/rxpill relative mr-auto flex items-center gap-1"
              >
                <button
                  ref={reactionSummaryBtnRef}
                  type="button"
                  data-testid="msg-reaction-summary-pill"
                  aria-haspopup="dialog"
                  aria-expanded={Boolean(reactionDetailPos)}
                  aria-label={`${t("reactionWhoTitle", { count: reactionSummary.totalCount })}: ${reactionQuickTooltip}`}
                  title={reactionQuickTooltip}
                  onClick={(e) => {
                    if (selectMode) return;
                    e.stopPropagation();
                    if (reactionDetailPos) {
                      setReactionDetailPos(null);
                    } else {
                      openReactionDetail(e.currentTarget);
                    }
                  }}
                  className={`teza-reaction-summary-pill inline-flex items-center gap-1.5 rounded-full px-1.5 py-0.5 text-[12px] shadow-xs transition duration-150 hover:brightness-105 active:scale-95 ${
                    reactionPillBumpActive ? "teza-reaction-pill-bump" : ""
                  }`}
                  style={
                    reactionSummary.hasMine
                      ? {
                          background: "var(--accent-soft)",
                          border: "1px solid var(--accent)",
                          color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
                        }
                      : {
                          background: "var(--bg-surface)",
                          border: "1px solid var(--chip-border)",
                          color: "var(--text-primary)",
                        }
                  }
                >
                  <span className="flex items-center -space-x-1">
                    {reactionSummary.topEmojis.map((emoji, idx) => (
                      <span
                        key={emoji}
                        className="teza-reaction-stack-icon inline-flex h-[18px] w-[18px] items-center justify-center rounded-full"
                        style={{
                          zIndex: reactionSummary.topEmojis.length - idx,
                          background: "var(--bg-elevated)",
                          boxShadow: "0 0 0 1.5px var(--bg-surface)",
                        }}
                      >
                        <EmojiGlyph emoji={emoji} size={13} animated={false} />
                      </span>
                    ))}
                  </span>
                  <span className="pr-1 font-semibold leading-none tabular-nums">
                    {reactionSummary.totalCount}
                  </span>
                </button>
                {!reactionDetailPos && reactionQuickTooltip && (
                  <div
                    role="tooltip"
                    className="pointer-events-none absolute bottom-full left-0 mb-1.5 z-30 max-w-[240px] truncate rounded-lg px-2 py-1 text-[11px] font-medium opacity-0 shadow-md transition-opacity duration-150 delay-150 group-hover/rxpill:opacity-100"
                    style={{
                      background: "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {reactionQuickTooltip}
                  </div>
                )}
                {reactionDetailPos &&
                  typeof document !== "undefined" &&
                  createPortal(
                    (() => {
                      const { layout, anchorTop, viewportHeight } = reactionDetailPos;
                      const bottomPx =
                        layout.placement === "above"
                          ? Math.max(12, Math.round(viewportHeight - anchorTop + 8))
                          : undefined;
                      const effectiveMaxHeight =
                        layout.placement === "above" && bottomPx !== undefined
                          ? Math.min(layout.maxHeight, Math.max(120, viewportHeight - bottomPx - 12))
                          : layout.maxHeight;
                      const filteredActors = normalizedReactionActors.filter(
                        (a) => reactionWhoTab === "__all__" || a.emoji === reactionWhoTab,
                      );
                      const fallbackSummaryRows = reactionSummary.sorted.filter(
                        (vr) => reactionWhoTab === "__all__" || vr.emoji === reactionWhoTab,
                      );
                      return (
                        <div
                          data-teza-floating-popup="true"
                          data-testid="reaction-detail-popover"
                          role="dialog"
                          aria-label={t("reactionWhoTitle", { count: reactionSummary.totalCount })}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          className="teza-anim-pop teza-reaction-detail-popover fixed z-[80] flex flex-col overflow-hidden rounded-2xl shadow-2xl"
                          style={{
                            left: `${layout.left}px`,
                            top: layout.placement === "below" ? `${layout.top}px` : "auto",
                            bottom: bottomPx !== undefined ? `${bottomPx}px` : undefined,
                            width: `${layout.width}px`,
                            maxHeight: `${effectiveMaxHeight}px`,
                            background: "var(--bg-panel-solid)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        >
                          <div
                            className="flex items-center justify-between gap-2 border-b px-3 py-2"
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            <span className="text-[12.5px] font-semibold">
                              {t("reactionWhoTitle", { count: reactionSummary.totalCount })}
                            </span>
                            <button
                              type="button"
                              data-testid="reaction-detail-close-btn"
                              aria-label={t("close")}
                              onClick={() => setReactionDetailPos(null)}
                              className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full opacity-75 transition hover:opacity-100"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div
                            role="tablist"
                            className="scrollbar-none flex items-center gap-1 overflow-x-auto border-b px-2.5 py-1.5"
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            <button
                              type="button"
                              role="tab"
                              aria-selected={reactionWhoTab === "__all__"}
                              onClick={() => setReactionWhoTab("__all__")}
                              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11.5px] font-medium tabular-nums transition"
                              style={
                                reactionWhoTab === "__all__"
                                  ? {
                                      background: "var(--accent-soft)",
                                      color: "var(--accent)",
                                      boxShadow: "inset 0 0 0 1px var(--accent)",
                                    }
                                  : {
                                      background: "var(--chip-bg)",
                                      color: "var(--text-secondary)",
                                    }
                              }
                            >
                              <span>{t("reactionAllTab")}</span>
                              <span className="font-semibold">
                                ({reactionSummary.totalCount})
                              </span>
                            </button>
                            {reactionSummary.sorted.map((vr) => {
                              const activeTab = reactionWhoTab === vr.emoji;
                              return (
                                <button
                                  key={vr.emoji}
                                  type="button"
                                  role="tab"
                                  aria-selected={activeTab}
                                  onClick={() => setReactionWhoTab(vr.emoji)}
                                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-[11.5px] tabular-nums transition"
                                  style={
                                    activeTab
                                      ? {
                                          background: "var(--accent-soft)",
                                          color: "var(--accent)",
                                          boxShadow: "inset 0 0 0 1px var(--accent)",
                                        }
                                      : {
                                          background: "var(--chip-bg)",
                                          color: "var(--text-primary)",
                                        }
                                  }
                                >
                                  <EmojiGlyph emoji={vr.emoji} size={14} animated={false} />
                                  <span className="font-semibold">{vr.count}</span>
                                </button>
                              );
                            })}
                          </div>
                          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-2 text-[12.5px]">
                            {reactionWhoTab === "__all__" && groupedReactionPeople.length > 0
                              ? groupedReactionPeople.map((person) => {
                                  const { label, avatar, clickableUid } =
                                    resolveReactionActorDisplay(person.actor_id, person.me);
                                  return (
                                    <div
                                      key={`person-${person.actor_id}`}
                                      className="flex items-center justify-between gap-2 rounded-xl px-2 py-1.5 transition"
                                      style={{
                                        background: person.me
                                          ? "var(--accent-soft)"
                                          : "var(--card-bg)",
                                      }}
                                    >
                                      <button
                                        type="button"
                                        disabled={!clickableUid}
                                        onClick={() => {
                                          if (!clickableUid) return;
                                          setReactionDetailPos(null);
                                          onOpenProfile?.(clickableUid);
                                        }}
                                        className={`flex min-w-0 flex-1 items-center gap-2 text-left ${
                                          clickableUid
                                            ? "cursor-pointer hover:underline"
                                            : "cursor-default"
                                        }`}
                                      >
                                        <ThreadAvatar
                                          avatar={avatar}
                                          title={label}
                                          kind="direct"
                                          size="xs"
                                        />
                                        <span className="truncate font-medium">{label}</span>
                                      </button>
                                      <div className="flex shrink-0 items-center gap-1.5">
                                        <span className="inline-flex items-center gap-0.5 text-[12px] tabular-nums">
                                          {person.emojis.slice(0, 4).map((em) => (
                                            <EmojiGlyph
                                              key={em.emoji}
                                              emoji={em.emoji}
                                              size={15}
                                              animated={false}
                                            />
                                          ))}
                                          {person.totalCount > 1 && (
                                            <span
                                              className="ml-0.5 font-semibold"
                                              style={{ color: "var(--text-secondary)" }}
                                            >
                                              {person.totalCount}
                                            </span>
                                          )}
                                        </span>
                                        {person.me && canInteractReactions && (
                                          <button
                                            type="button"
                                            data-testid="reaction-detail-remove-btn"
                                            title={t("reactionRemoveAllMineTitle")}
                                            aria-label={t("reactionRemoveAllMineTitle")}
                                            onClick={handleRemoveOwnReactions}
                                            className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full transition active:scale-95"
                                            style={{
                                              background: "var(--bg-surface)",
                                              color: "var(--text-secondary)",
                                              border: "1px solid var(--border-subtle)",
                                            }}
                                          >
                                            <X className="h-3 w-3" />
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })
                              : filteredActors.length > 0
                                ? filteredActors.map((a) => {
                                    const { label, avatar, clickableUid } =
                                      resolveReactionActorDisplay(a.actor_id, a.me);
                                    return (
                                      <div
                                        key={`${a.actor_id}-${a.emoji}`}
                                        className="flex items-center justify-between gap-2 rounded-xl px-2 py-1.5 transition"
                                        style={{
                                          background: a.me
                                            ? "var(--accent-soft)"
                                            : "var(--card-bg)",
                                        }}
                                      >
                                        <button
                                          type="button"
                                          disabled={!clickableUid}
                                          onClick={() => {
                                            if (!clickableUid) return;
                                            setReactionDetailPos(null);
                                            onOpenProfile?.(clickableUid);
                                          }}
                                          className={`flex min-w-0 flex-1 items-center gap-2 text-left ${
                                            clickableUid
                                              ? "cursor-pointer hover:underline"
                                              : "cursor-default"
                                          }`}
                                        >
                                          <ThreadAvatar
                                            avatar={avatar}
                                            title={label}
                                            kind="direct"
                                            size="xs"
                                          />
                                          <span className="truncate font-medium">{label}</span>
                                        </button>
                                        <div className="flex shrink-0 items-center gap-1.5">
                                          <span className="inline-flex items-center gap-1 text-[12px] tabular-nums">
                                            <EmojiGlyph
                                              emoji={a.emoji}
                                              size={16}
                                              animated={false}
                                            />
                                            {a.count > 1 && (
                                              <span
                                                className="font-semibold"
                                                style={{ color: "var(--text-secondary)" }}
                                              >
                                                ×{a.count}
                                              </span>
                                            )}
                                          </span>
                                          {a.me && canInteractReactions && onTapReaction && (
                                            <button
                                              type="button"
                                              data-testid="reaction-detail-tap-btn"
                                              title={t("reactionTapPlusOneTitle", {
                                                emoji: a.emoji,
                                              })}
                                              aria-label={t("reactionTapPlusOneTitle", {
                                                emoji: a.emoji,
                                              })}
                                              onClick={() => {
                                                setRecentReactions(recordRecentReaction(a.emoji));
                                                onTapReaction(msg, a.emoji);
                                              }}
                                              className="inline-flex h-6 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums transition hover:brightness-110 active:scale-95"
                                              style={{
                                                background: "var(--bg-surface)",
                                                color: "var(--accent)",
                                                border: "1px solid var(--accent)",
                                              }}
                                            >
                                              +1
                                            </button>
                                          )}
                                          {a.me && canInteractReactions && (
                                            <button
                                              type="button"
                                              data-testid="reaction-detail-remove-btn"
                                              title={t("reactionRemoveAllMineTitle")}
                                              aria-label={t("reactionRemoveAllMineTitle")}
                                              onClick={handleRemoveOwnReactions}
                                              className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full transition active:scale-95"
                                              style={{
                                                background: "var(--bg-surface)",
                                                color: "var(--text-secondary)",
                                                border: "1px solid var(--border-subtle)",
                                              }}
                                            >
                                              <X className="h-3 w-3" />
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })
                                : fallbackSummaryRows.map((vr) => (
                                    <div
                                      key={`fallback-${vr.emoji}`}
                                      className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2"
                                      style={{
                                        background: vr.me
                                          ? "var(--accent-soft)"
                                          : "var(--card-bg)",
                                      }}
                                    >
                                      <div className="flex min-w-0 items-center gap-2">
                                        <span
                                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                                          style={{
                                            background: "var(--bg-elevated)",
                                            border: "1px solid var(--border-subtle)",
                                          }}
                                        >
                                          <EmojiGlyph emoji={vr.emoji} size={17} animated={false} />
                                        </span>
                                        <div className="min-w-0">
                                          <div className="truncate font-medium tabular-nums">
                                            {t("reactionSummaryCountLabel", { count: vr.count })}
                                          </div>
                                          {vr.me && (
                                            <div
                                              className="text-[11px] font-medium"
                                              style={{ color: "var(--accent)" }}
                                            >
                                              {t("youLabel")}
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                      <div className="flex shrink-0 items-center gap-1.5">
                                        {vr.me && canInteractReactions && onTapReaction && (
                                          <button
                                            type="button"
                                            data-testid="reaction-detail-tap-btn"
                                            title={t("reactionTapPlusOneTitle", {
                                              emoji: vr.emoji,
                                            })}
                                            aria-label={t("reactionTapPlusOneTitle", {
                                              emoji: vr.emoji,
                                            })}
                                            onClick={() => {
                                              setRecentReactions(recordRecentReaction(vr.emoji));
                                              onTapReaction(msg, vr.emoji);
                                            }}
                                            className="inline-flex h-6 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums transition hover:brightness-110 active:scale-95"
                                            style={{
                                              background: "var(--bg-surface)",
                                              color: "var(--accent)",
                                              border: "1px solid var(--accent)",
                                            }}
                                          >
                                            +1
                                          </button>
                                        )}
                                        {vr.me && canInteractReactions && (
                                          <button
                                            type="button"
                                            data-testid="reaction-detail-remove-btn"
                                            title={t("reactionRemoveAllMineTitle")}
                                            aria-label={t("reactionRemoveAllMineTitle")}
                                            onClick={handleRemoveOwnReactions}
                                            className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full transition active:scale-95"
                                            style={{
                                              background: "var(--bg-surface)",
                                              color: "var(--text-secondary)",
                                              border: "1px solid var(--border-subtle)",
                                            }}
                                          >
                                            <X className="h-3 w-3" />
                                          </button>
                                        )}
                                        {!vr.me && canInteractReactions && (
                                          <button
                                            type="button"
                                            title={t("reactWithTitle", { emoji: vr.emoji })}
                                            aria-label={t("reactWithTitle", { emoji: vr.emoji })}
                                            onClick={() => handlePickReaction(vr.emoji)}
                                            className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full transition active:scale-95"
                                            style={{
                                              background: "var(--bg-surface)",
                                              color: "var(--text-secondary)",
                                              border: "1px solid var(--border-subtle)",
                                            }}
                                          >
                                            <Plus className="h-3 w-3" />
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  ))}
                          </div>
                        </div>
                      );
                    })(),
                    document.body,
                  )}
              </div>
            )}
            {replaceWithTranslation && translation?.loading && (
              <span
                className="flex items-center gap-1 text-[11px] opacity-80"
                style={{ color: "var(--text-secondary)" }}
              >
                <Loader2 className="h-3 w-3 animate-spin" />
                {t("translatingDots")}
              </span>
            )}
            {isReplaced && (
              <button
                type="button"
                onClick={() => setShowOriginal(true)}
                title={t("viewOrigTextTitle")}
                className="flex items-center gap-1 text-[11px] opacity-75 hover:opacity-100 hover:underline"
                style={{ color: "var(--text-secondary)" }}
              >
                <Languages className="h-3 w-3" />
                <span>{t("translatedOrigLabel")}</span>
              </button>
            )}
            {effectiveBlockedStickerRule && tempRevealed && (
              <button
                type="button"
                onClick={() => setTempRevealed(false)}
                className="flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] opacity-80 hover:opacity-100 hover:underline"
                style={{
                  background: isPlainSticker ? "var(--pill-bg)" : undefined,
                  color: isPlainSticker ? "var(--pill-text)" : "var(--text-secondary)",
                }}
              >
                <EyeOff className="h-3 w-3" />
                <span>{t("blockedStickerHideAgain")}</span>
              </button>
            )}
            {timestampEl}
          </div>
        )}

        {msg.send_status === "failed" && (
          <div
            data-no-copy="true"
            className="mt-1.5 flex select-none items-center justify-end gap-2 text-xs"
          >
            <span style={{ color: "var(--danger-text)" }}>
              {msg.send_error || t("sendErrorFallback")}
            </span>
            {onRetrySend && (
              <button
                type="button"
                onClick={() => onRetrySend(msg)}
                className="font-semibold underline hover:opacity-80"
                style={{ color: "var(--accent)" }}
              >
                {t("retryShort")}
              </button>
            )}
            {onDiscardFailed && (
              <button
                type="button"
                onClick={() => onDiscardFailed(msg.msg_id)}
                className="opacity-75 underline hover:opacity-100"
              >
                {t("delete")}
              </button>
            )}
          </div>
        )}

        {replyCount > 0 && onOpenThread && (
          <button
            type="button"
            data-no-copy="true"
            onClick={() => onOpenThread(msg)}
            className="hover-surface mt-1.5 -mx-1 flex w-[calc(100%+0.5rem)] select-none items-center justify-between gap-3 rounded-xl border-t px-2 py-1.5 text-left text-[13px] font-medium transition"
            style={{
              borderColor: "var(--border-subtle)",
              color: msg.is_outgoing ? "var(--link-out)" : "var(--accent)",
            }}
          >
            <span className="flex items-center gap-1.5">
              <MessagesSquare className="h-3.5 w-3.5 shrink-0" />
              <span>{t("replyCountLabel", { count: replyCount })}</span>
            </span>
            <span className="text-xs opacity-85">{t("viewThreadLink")}</span>
          </button>
        )}

        {menuPos &&
          typeof document !== "undefined" &&
          createPortal(
            <div
              data-teza-floating-popup="true"
              data-tour="msg-context-menu"
              onClick={(e) => e.stopPropagation()}
              className={`fixed z-[80] max-h-[calc(100vh-16px)] overflow-y-auto rounded-xl py-1 shadow-2xl ${
                hasBlockStickerActions || menuPos.contextNumber ? "w-60" : "w-52"
              }`}
              style={{
                left: `${menuPos.x}px`,
                top: `${menuPos.y}px`,
                maxHeight: `calc(100vh - ${menuPos.y + 8}px)`,
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
              }}
            >
            {menuPos.contextNumber && (
              <>
                <button
                  type="button"
                  data-testid="msg-context-copy-number-btn"
                  title={t("copyDetectedNumberMenuTitle")}
                  onClick={() => {
                    const target = menuPos.contextNumber?.normalized ?? "";
                    setMenuPos(null);
                    if (!target) return;
                    void copyTextReliable(target)
                      .then(() => {
                        onShowNotice?.(t("copiedNumberToast", { number: target }), "success");
                      })
                      .catch((err) => onCopyError?.(err));
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px] font-medium"
                >
                  <Copy className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                  <span className="truncate tabular-nums">
                    {t("copyDetectedNumberMenu", { number: menuPos.contextNumber.normalized })}
                  </span>
                </button>
                <div
                  className="my-1 border-t"
                  style={{ borderColor: "var(--border-subtle)" }}
                />
              </>
            )}
            {!msg.is_recalled && !msg.send_status && (
              <button
                data-tour="msg-context-reply"
                onClick={() => {
                  onReply(msg);
                  setMenuPos(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <CornerUpLeft className="h-3.5 w-3.5" /> {t("replyTitle")}
              </button>
            )}
            {!msg.is_recalled && !msg.send_status && onOpenThread && (
              <button
                onClick={() => {
                  onOpenThread(msg);
                  setMenuPos(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <MessagesSquare className="h-3.5 w-3.5" />{" "}
                {replyCount > 0 ? t("viewThreadReplies", { count: replyCount }) : t("openThreadReplies")}
              </button>
            )}
            {!msg.is_recalled &&
              !msg.send_status &&
              onTranslate &&
              hasTranslatableBody && (
                <button
                  onClick={() => {
                    if (replaceWithTranslation && hasVisibleTranslation) {
                      setShowOriginal((v) => !v);
                    } else if (hasVisibleTranslation) {
                      onHideTranslation?.(msg.msg_id);
                    } else {
                      onTranslate(msg);
                    }
                    setMenuPos(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <Languages className="h-3.5 w-3.5" />{" "}
                  {replaceWithTranslation && hasVisibleTranslation
                    ? showOriginal
                      ? t("showTranslationOnly")
                      : t("viewOriginalTextMenu")
                    : hasVisibleTranslation
                      ? t("hideTranslation")
                      : t("translateMessage")}
                </button>
              )}
            {!msg.is_recalled &&
              !msg.send_status &&
              onSpeak &&
              hasTranslatableBody && (
                <button
                  type="button"
                  data-testid="msg-speak-aloud"
                  onClick={() => {
                    onSpeak(msg);
                    setMenuPos(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <Volume2 className="h-3.5 w-3.5" /> {t("ttsReadMessageMenu")}
                </button>
              )}
            {memeSelection && onCreateMeme && (
              <button
                type="button"
                data-testid="msg-create-meme"
                data-tour="msg-context-meme"
                onClick={() => {
                  setMenuPos(null);
                  onCreateMeme(memeSelection);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <Laugh className="h-3.5 w-3.5" /> {memeMenuLabel[lang]}
              </button>
            )}
            {!msg.is_recalled &&
              !msg.send_status &&
              msg.attachment_url &&
              (msg.msg_type === "chat.photo" ||
                msg.msg_type === "chat.gif" ||
                msg.msg_type === "gif" ||
                msg.attachment_url.toLowerCase().includes(".gif")) && (
                <button
                  type="button"
                  data-testid="msg-save-to-media-library"
                  data-tour="msg-context-save-lib"
                  onClick={() => {
                    const url = msg.attachment_url!;
                    const isGif =
                      msg.msg_type === "chat.gif" ||
                      msg.msg_type === "gif" ||
                      url.split(/[?#]/)[0].toLowerCase().endsWith(".gif");
                    setMenuPos(null);
                    void bridge
                      .mediaLibrarySaveFromUrl({
                        url,
                        kind: isGif ? "gif" : "meme",
                        title: msg.attachment_name || "",
                        source: "chat",
                        pinned: true,
                      })
                      .catch(() => {});
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" />{" "}
                  {msg.msg_type === "chat.gif" || msg.msg_type === "gif"
                    ? lang === "en"
                      ? "Pin to GIF library"
                      : lang === "ko"
                        ? "GIF 보관함에 고정"
                        : "Ghim vào kho GIF"
                    : lang === "en"
                      ? "Save to Meme library"
                      : lang === "ko"
                        ? "밈 보관함에 저장"
                        : "Lưu vào kho Meme"}
                </button>
              )}
            {!msg.is_recalled && !msg.send_status && onTogglePin && (
              <button
                onClick={() => {
                  onTogglePin(msg);
                  setMenuPos(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <Pin className="h-3.5 w-3.5" />{" "}
                {msg.is_pinned ? t("unpinMessage") : t("pinMessage")}
              </button>
            )}
            {!msg.is_recalled && !msg.send_status && onPinToBulletinBoard && (
              <button
                onClick={() => {
                  onPinToBulletinBoard(msg);
                  setMenuPos(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <BookmarkPlus className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />{" "}
                {t("pinToBulletinBoard")}
              </button>
            )}
            {!msg.is_recalled && !msg.send_status && onForward && (
              <button
                onClick={() => {
                  onForward(msg);
                  setMenuPos(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <Forward className="h-3.5 w-3.5" /> {t("forwardMessage")}
              </button>
            )}
            {!msg.is_recalled && !msg.send_status && onSendToMiniApp && (
              <button
                onClick={() => {
                  onSendToMiniApp(msg);
                  setMenuPos(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <Blocks className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />{" "}
                {t("sendToMiniApp")}
              </button>
            )}
            {!msg.send_status && onStartSelect && (
              <button
                onClick={() => {
                  onStartSelect(msg.msg_id);
                  setMenuPos(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <CheckSquare className="h-3.5 w-3.5" /> {t("selectMultiple")}
              </button>
            )}
            {isStickerKind &&
              effectiveStickerCateId &&
              onOpenStickerPack &&
              !msg.is_recalled && (
                <button
                  onClick={() => {
                    onOpenStickerPack(effectiveStickerCateId);
                    setMenuPos(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                  style={{ color: "var(--accent)" }}
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0" /> {t("stickerViewPackMenu")}
                </button>
              )}
            {canSaveMedia && (
              <button
                onClick={handleSaveMedia}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <Download className="h-3.5 w-3.5" /> {saveMediaLabel}
              </button>
            )}
            {canCopyImage && (
              <button
                onClick={handleCopyImage}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <ImageIcon className="h-3.5 w-3.5" /> {t("copyImage")}
              </button>
            )}
            <button
              onClick={handleCopy}
              className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
            >
              <Copy className="h-3.5 w-3.5" /> {t("copyText")}
            </button>
            {(hasBlockStickerActions || (effectiveBlockedStickerRule && tempRevealed)) && (
              <div
                className="my-1 border-t"
                style={{ borderColor: "var(--border-subtle)" }}
              />
            )}
            {effectiveBlockedStickerRule && tempRevealed && (
              <>
                <button
                  onClick={() => {
                    setTempRevealed(false);
                    setMenuPos(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <EyeOff className="h-3.5 w-3.5 shrink-0" /> {t("blockedStickerHideAgain")}
                </button>
                {onUnblockSticker && (
                  <button
                    onClick={() => {
                      onUnblockSticker(effectiveBlockedStickerRule.id);
                      setMenuPos(null);
                    }}
                    className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                    style={{ color: "var(--accent)" }}
                  >
                    <Eye className="h-3.5 w-3.5 shrink-0" /> {t("blockedStickerUnblock")}
                  </button>
                )}
              </>
            )}
            {canBlockStickerSingle && onBlockSticker && (
              <>
                <button
                  onClick={() => {
                    onBlockSticker(msg, { kind: "sticker", global: false });
                    setMenuPos(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <EyeOff className="h-3.5 w-3.5 shrink-0" /> {t("blockedStickerHideInChat")}
                </button>
                <button
                  onClick={() => {
                    onBlockSticker(msg, { kind: "sticker", global: true });
                    setMenuPos(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <Ban className="h-3.5 w-3.5 shrink-0" /> {t("blockedStickerHideEverywhere")}
                </button>
              </>
            )}
            {canBlockStickerCategory && onBlockSticker && (
              <button
                onClick={() => {
                  onBlockSticker(msg, { kind: "category", global: false });
                  setMenuPos(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <Ban className="h-3.5 w-3.5 shrink-0" /> {t("blockedStickerHidePackInChat")}
              </button>
            )}
            {msg.is_outgoing &&
              threadKind !== "cloud" &&
              !msg.is_recalled &&
              !msg.send_status &&
              (!msg.ts ||
                Date.now() - (msg.ts > 1e12 ? msg.ts : msg.ts * 1000) <=
                  (timeUndoMsgSecs > 0 ? timeUndoMsgSecs : DEFAULT_TIME_UNDOMSG_SECS) * 1000) && (
                <button
                  onClick={() => {
                    onRecall(msg);
                    setMenuPos(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                  style={{ color: "var(--status-warn-text)" }}
                >
                  <RotateCcw className="h-3.5 w-3.5" /> {t("recallMessage")}
                </button>
              )}
            {canDeleteForEveryone &&
              onDeleteForEveryone &&
              !msg.is_recalled &&
              !msg.send_status && (
                <button
                  onClick={() => {
                    onDeleteForEveryone(msg);
                    setMenuPos(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                  style={{ color: "var(--danger-text)" }}
                >
                  <Trash2 className="h-3.5 w-3.5" /> {t("deleteForEveryone")}
                </button>
              )}
            {(!msg.send_status || msg.send_status === "failed" || !discardDisabled) && (
              <button
                onClick={() => {
                  if (msg.send_status && onDiscardFailed) {
                    onDiscardFailed(msg.msg_id);
                  } else {
                    onDeleteLocal(msg);
                  }
                  setMenuPos(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                style={{ color: "var(--danger-text)" }}
              >
                <Trash2 className="h-3.5 w-3.5" /> {t("deleteOnDevice")}
              </button>
            )}
          </div>,
            document.body,
          )}
      </div>
    </div>
  );
});

const QuickReactFlyerSprite = memo(function QuickReactFlyerSprite({
  emoji,
  flight,
}: {
  emoji: string;
  flight: QuickReactFlightSpec;
}) {
  const ref = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== "function") return;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const keyframes = reduced
      ? [
          { opacity: 0, transform: "translate3d(-50%, -50%, 0) scale(0.9)" },
          { opacity: 1, transform: "translate3d(-50%, -50%, 0) scale(1.15)", offset: 0.35 },
          { opacity: 0, transform: "translate3d(-50%, -50%, 0) scale(0.9)" },
        ]
      : buildQuickReactKeyframes(flight, 24);
    const anim = el.animate(keyframes, {
      duration: reduced ? 240 : flight.durationMs,
      easing: "linear",
      fill: "forwards",
    });
    return () => {
      anim.cancel();
    };
  }, [flight]);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-no-copy="true"
      data-testid="msg-quick-react-burst"
      className="teza-quick-react-flyer inline-flex items-center justify-center"
      style={{
        left: `${flight.startX}px`,
        top: `${flight.startY}px`,
        opacity: 0,
        transform: "translate3d(-50%, -50%, 0) scale(0.38)",
      }}
    >
      <EmojiGlyph emoji={emoji} size={24} animated={false} />
    </div>
  );
});
