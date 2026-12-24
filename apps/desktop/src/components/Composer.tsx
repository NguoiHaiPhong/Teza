import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, BarChart3, Bold, CalendarClock, ChevronDown, Clock, Contact, Copy, CornerUpLeft, EyeOff, FileText, Image as ImageIcon, IndentDecrease, IndentIncrease, Italic, Landmark, Languages, Link2, List, ListOrdered, Loader2, MessageSquareText, Mic, Minimize2, Monitor, Palette, Paperclip, Pencil, Plus, Redo2, RefreshCw, RemoveFormatting, Scissors, Search, Send, Smile, Sparkles, Strikethrough, Table2, Underline, Undo2, Upload, Users, Video, Wand2, Wifi, X, Zap } from "lucide-react";
import { bridge, isTauri } from "../bridge";
import { useI18n, type TranslationKey } from "../i18n";
import type {
  DraftTranslateEngine,
  DraftTranslateTone,
  GifItem,
  LinkPreviewDto,
  MessageDto,
  OutgoingMention,
  PendingAttachment,
  PhotoAlbumBundle,
  QuickMessageItemDto,
  ShareFileLimitsDto,
  StickerItem,
  StickerPackDetailDto,
  TextStyleSpanDto,
  ThreadMemberDto,
  UploadProgressEntry,
} from "../types";
import { extFromMime, extractAttachmentsFromClipboard } from "../utils/clipboardParse";
import {
  isAntigravityAuthRequiredError,
  stripAntigravityAuthMarker,
} from "../utils/antigravity";
import {
  LONG_MESSAGE_TXT_SUGGEST_UTF16,
  LONG_MESSAGE_WARN_UTF16,
  buildLongMessageTextFileName,
  estimateOutgoingMessageParts,
} from "../utils/longMessage";
import {
  computeComposerBaseButtonsWidth,
  computeComposerInlineMenuWidth,
  computeComposerToolbarWrapped,
  partitionComposerUtilityItems,
} from "../utils/composerLayout";
import {
  buildExcelXmlFile,
  inspectClipboardForExcelTable,
  loadExcelPasteDefault,
  readClipboardForExcelTable,
  renderTableToPngFile,
  saveExcelPasteDefault,
  type ClipboardTablePayload,
  type ExcelPasteDefaultPref,
  type ExcelPasteMode,
} from "../utils/excelTableXml";
import { fetchCachedMediaDataUrl, isDataUrl } from "../utils/mediaCache";
import { canEditDraftImage } from "../utils/memeDraft";
import {
  applyQuickMessageSelection,
  detectSlashQuery,
  filterQuickMessages,
  getQuickMessageImageUrl,
  getQuickMessageThumbUrl,
  MAX_QUICK_MESSAGES,
} from "../utils/quickMessages";
import {
  shouldFocusComposerOnAttachments,
  shouldFocusComposerOnReply,
} from "../utils/downloadState";
import { describeReplyPreview } from "../utils/quoteDisplay";
import {
  buildBilingualDraftWithMentions,
  collectDraftMentionSpans,
  mergeDraftMentionSpans,
  protectDraftTokens,
  readOutgoingTranslateLang,
  resolveDefaultDraftEngine,
  restoreDraftTokensDetailed,
  writeOutgoingTranslateLang,
} from "../utils/draftTranslate";
import { EMOJI_CATEGORIES, searchEmojis } from "../utils/emojiCatalog";
import { useEmojiStyle } from "../utils/emojiStyleContext";
import {
  buildOutgoingMentions,
  extractCompletedMentionSpans,
  filterMentionCandidates,
  findActiveMentionQuery,
  isMentionAllMember,
  reconcileCompletedMentions,
  type CompletedMentionSpan,
} from "../utils/mentions";
import {
  adjustStyleSpansForEdit,
  prepareComposerRichTextSubmit,
  RICH_TEXT_COLORS,
  RICH_TEXT_FONT_SIZES,
  setColorOnRange,
  setFontSizeOnRange,
  toggleInlineStyleOnRange,
  type InlineStyleToken,
  type ListStyleToken,
} from "../utils/richText";
import {
  RichTextUndoStack,
  adjustIndentForEditor,
  clearSelectionOrAllFormatting,
  getEditorActiveFormatState,
  handleSmartListBackspace,
  handleSmartListEnter,
  toggleListStyleForEditor,
  typingFormatFromActive,
  type TypingFormat,
} from "../utils/wysiwygModel";
import {
  RichTextWysiwygEditor,
  type RichTextEditorHandle,
  type RichTextSelectionRect,
} from "./RichTextWysiwygEditor";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { blockBuzzKey, isBuzzActivation, isCurrentBuzzRequest, type BuzzRequest } from "../utils/buzzActivation";
import {
  convertRetroShortcutsToEmoji,
  RETRO_EMOTICONS,
  searchRetroEmoticons,
} from "../utils/retroEmoticons";
import {
  extractStickerSuggestQuery,
  matchLocalFallbackStickers,
  sharedStickerSuggestCache,
  STICKER_SUGGEST_DEBOUNCE_MS,
  STICKER_SUGGEST_LIMIT,
} from "../utils/stickerSuggest";
import { buildAttachmentSendBatch } from "../utils/outboxState";
import {
  computeUploadPercent,
  formatFileSizeLimit,
  normalizeShareFileLimits,
  validateFileAgainstLimits,
} from "../utils/uploadLimits";
import type { DraftTranslateLabels } from "./DraftTranslateBar";
import { AnimatedSticker } from "./AnimatedSticker";
import { RelayImage } from "./RelayImage";
import { EmojiGlyph, RetroEmoticon } from "./RetroEmoticon";
import { ThreadAvatar } from "./ThreadAvatar";
import type { VoiceRecorderLabels, VoiceRecordingResult } from "./VoiceRecorderBar";
import { seedStickerDetailCache } from "../utils/stickerCache";
import { loadBlockedStickersConfig } from "../utils/blockedStickers";
import { promoteRecentSticker, stickerExclusions, STICKER_FIRST_VIEW } from "../utils/stickerLibrary";

const VoiceRecorderBar = lazy(() =>
  import("./VoiceRecorderBar").then((m) => ({ default: m.VoiceRecorderBar })),
);
const DraftTranslateBar = lazy(() =>
  import("./DraftTranslateBar").then((m) => ({ default: m.DraftTranslateBar })),
);
const DraftTranslateUndoChip = lazy(() =>
  import("./DraftTranslateBar").then((m) => ({ default: m.DraftTranslateUndoChip })),
);

const RECENT_EMOJIS_KEY = "teza.recentEmojis";
const RTF_MARKDOWN_KEY = "teza.rtfMarkdownEnabled";
const MAX_RECENT_EMOJIS = 24;
const STICKER_QUICK_TAGS = ["Haha", "Hi", "Love", "OK", "Thanks", "Cute"];
const GIF_QUICK_TAGS = ["Haha", "Love", "OK", "Hi", "Thanks", "Cute", "Cry"];
const STICKER_CATEGORY_TABS = ["Tất cả", "Gần đây", "Gợi ý", "Mặc định"] as const;
const GIF_CATEGORY_TABS = ["Tất cả", "Gần đây", "Gợi ý"] as const;
const GIF_CAT_LABEL_KEYS: Record<(typeof GIF_CATEGORY_TABS)[number], TranslationKey> = {
  "Tất cả": "folderAll",
  "Gần đây": "recentUsedLabel",
  "Gợi ý": "stickerCatSuggested",
};
const EXTERNAL_GIF_CDN_HOSTS = ["tenor.com", "giphy.com", "guggy.com", "klipy.com"];

function isExternalGifCdnUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return EXTERNAL_GIF_CDN_HOSTS.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

const STICKER_CAT_LABEL_KEYS: Record<(typeof STICKER_CATEGORY_TABS)[number], TranslationKey> = {
  "Tất cả": "folderAll",
  "Gần đây": "recentUsedLabel",
  "Gợi ý": "stickerCatSuggested",
  "Mặc định": "stickerCatDefault",
};
const EMOJI_CAT_LABEL_KEYS: Record<string, TranslationKey> = {
  smileys: "emojiCatSmileys",
  gestures: "emojiCatGestures",
  hearts: "emojiCatHearts",
  nature: "emojiCatNature",
  food: "emojiCatFood",
  work: "emojiCatWork",
  activities: "emojiCatActivities",
};

function readRecentEmojis(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_EMOJIS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string").slice(0, MAX_RECENT_EMOJIS) : [];
  } catch {
    return [];
  }
}

function saveRecentEmoji(emoji: string): string[] {
  const next = [emoji, ...readRecentEmojis().filter((item) => item !== emoji)].slice(0, MAX_RECENT_EMOJIS);
  try {
    window.localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(next));
  } catch {
  }
  return next;
}

function readRtfMarkdownEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(RTF_MARKDOWN_KEY);
    if (raw === "0" || raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

function saveRtfMarkdownEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(RTF_MARKDOWN_KEY, enabled ? "1" : "0");
  } catch {
  }
}

export interface DraftTranslateConfig {
  preferredProvider?: DraftTranslateEngine;
  hasDeeplKey: boolean;
  aiEnabled: boolean;
  relayEnabled: boolean;
  defaultTargetLang?: string;
}

interface Props {
  threadKey?: string;
  replyTo: MessageDto | null;
  focusSignal?: number;
  draft?: string;
  onDraftChange?: (val: string, threadKey?: string) => void;
  pendingAttachments?: PendingAttachment[];
  onAddPendingAttachments?: (atts: PendingAttachment[]) => void;
  onRemovePendingAttachment?: (index: number) => void;
  onClearPendingAttachments?: () => void;
  shareFileLimits?: ShareFileLimitsDto;
  activeUploads?: UploadProgressEntry[];
  onCancelUpload?: (uploadId: string) => void;
  mentionMembers?: ThreadMemberDto[];
  onSendSticker?: (sticker: StickerItem) => Promise<unknown>;
  onOpenStickerStore?: (cateId?: number | null) => void;
  onSendGif?: (gif: GifItem) => Promise<unknown>;
  onSendVoice?: (res: VoiceRecordingResult) => Promise<void>;
  onCancelReply: () => void;
  onSendText: (
    text: string,
    mentions?: OutgoingMention[],
    urgency?: number,
    textStyles?: TextStyleSpanDto[],
  ) => Promise<boolean | void>;
  onSendLink?: (
    text: string,
    preview: LinkPreviewDto,
    mentions?: OutgoingMention[],
    urgency?: number,
    textStyles?: TextStyleSpanDto[],
  ) => Promise<boolean | void>;
  onSendAttachment?: (
    att: PendingAttachment,
    caption: string,
    album?: PhotoAlbumBundle | null,
  ) => Promise<boolean | void | unknown>;
  onTypingActivity?: () => void;
  onBuzz?: () => Promise<void>;
  onOpenReminder?: () => void;
  onOpenContactCard?: () => void;
  onOpenBankAccount?: () => void;
  onOpenAiCompose?: (apply: (text: string, styles: TextStyleSpanDto[]) => void) => void;
  onOpenAiCardStudio?: () => void;
  onOpenLanShare?: () => void;
  peerOnSameLan?: boolean;
  onOpenPoll?: () => void;
  onOpenSchedule?: () => void;
  quickMessages?: QuickMessageItemDto[];
  onOpenQuickMessagesModal?: () => void;
  onCaptureScreen?: (opts?: { hideWindow?: boolean }) => void;
  capturingScreen?: boolean;
  captureHideHotkey?: string;
  captureIncludeHotkey?: string;
  onEditPendingImage?: (attachmentId?: string) => void;
  draftTranslateConfig?: DraftTranslateConfig;
  draftTranslateResumeSeq?: number;
  onOpenTranslateSettings?: () => void;
  onOpenAiTranslateSetup?: () => void;
  onOpenAiSettings?: () => void;
  buzzCooldownSec?: number;
  placeholder?: string;
  sendOnEnter?: boolean;
  stickerSuggestEnabled?: boolean;
  globalPasteFallback?: boolean;
  hasBlockingOverlay?: boolean;
  isLocked?: boolean;
  onRtfExpandedChange?: (open: boolean) => void;
  onError: (err: unknown) => void;
}

const EMPTY_ATTACHMENTS: PendingAttachment[] = [];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

async function dataUrlToImageFile(dataUrl: string, baseName: string): Promise<File> {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const mime = blob.type && blob.type.startsWith("image/") ? blob.type : "image/jpeg";
  const ext = extFromMime(mime) || "jpg";
  const safeBase = baseName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32) || "quick_message";
  return new File([blob], `${safeBase}.${ext}`, { type: mime });
}

export function Composer({
  threadKey,
  replyTo,
  focusSignal = 0,
  draft: controlledDraft,
  onDraftChange,
  pendingAttachments = EMPTY_ATTACHMENTS,
  onAddPendingAttachments,
  onRemovePendingAttachment,
  onClearPendingAttachments,
  shareFileLimits,
  activeUploads,
  onCancelUpload,
  mentionMembers = [],
  onSendSticker,
  onOpenStickerStore,
  onSendGif,
  onSendVoice,
  onCancelReply,
  onSendText,
  onSendLink,
  onSendAttachment,
  onTypingActivity,
  onBuzz,
  onOpenReminder,
  onOpenContactCard,
  onOpenBankAccount,
  onOpenAiCompose,
  onOpenAiCardStudio,
  onOpenLanShare,
  peerOnSameLan = false,
  onOpenPoll,
  onOpenSchedule,
  quickMessages,
  onOpenQuickMessagesModal,
  onCaptureScreen,
  capturingScreen = false,
  captureHideHotkey = "Ctrl+Shift+S",
  captureIncludeHotkey = "Ctrl+Alt+D",
  onEditPendingImage,
  draftTranslateConfig,
  draftTranslateResumeSeq = 0,
  onOpenTranslateSettings,
  onOpenAiTranslateSetup,
  onOpenAiSettings,
  buzzCooldownSec = 0,
  placeholder,
  sendOnEnter = true,
  stickerSuggestEnabled = true,
  globalPasteFallback = false,
  hasBlockingOverlay = false,
  isLocked = false,
  onRtfExpandedChange,
  onError,
}: Props) {
  const [draft, setLocalDraft] = useState(controlledDraft ?? "");
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const threadKeyRef = useRef(threadKey);
  const mentionMembersRef = useRef(mentionMembers);
  mentionMembersRef.current = mentionMembers;
  const restoredDraftSeedRef = useRef<string | null>(controlledDraft ? controlledDraft : null);
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const draftTimerRef = useRef<number | null>(null);

  const flushDraft = (val: string, targetKey: string | undefined) => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    onDraftChangeRef.current?.(val, targetKey);
  };

  useEffect(() => {
    const prevKey = threadKeyRef.current;
    if (prevKey !== threadKey) {
      if (draftTimerRef.current !== null) {
        flushDraft(draftRef.current, prevKey);
      }
      threadKeyRef.current = threadKey;
      const nextDraft = controlledDraft ?? "";
      restoredDraftSeedRef.current = nextDraft || null;
      setLocalDraft(nextDraft);
      setCursorPos(0);
      setSelectionRange({ start: 0, end: 0 });
      setSelectionRect(null);
      setTextStyles([]);
      setPendingTypingFormat(null);
      setEditorContextMenu(null);
      undoStackRef.current.reset();
      setUndoEpoch((n) => n + 1);
      setRtfBarOpen(false);
      setRtfColorOpen(false);
      setRtfSizeOpen(false);
      setRtfMiniColorOpen(false);
      setRtfSelectionDismissed(false);
      setEmojiOpen(false);
      setActionsMenuOpen(false);
      setPendingExcelPaste(null);
      setAttachMenuOpen(false);
      setScreenshotMenuOpen(false);
      setQuickMsgManualOpen(false);
      setQuickMsgDismissedAt(null);
      setMentionDismissedAt(null);
      setCompletedMentions(
        extractCompletedMentionSpans(nextDraft, mentionMembersRef.current),
      );
      setSuggestedStickers([]);
      setSuggestedForQuery(null);
      setSuggestDismissedFor(null);
      return;
    }
    if (
      controlledDraft !== undefined &&
      controlledDraft !== draftRef.current &&
      draftTimerRef.current === null
    ) {
      const prevVal = draftRef.current;
      setLocalDraft(controlledDraft);
      if (!controlledDraft) {
        restoredDraftSeedRef.current = null;
        setCursorPos(0);
        setSelectionRange({ start: 0, end: 0 });
        setTextStyles([]);
        setMentionDismissedAt(null);
        setCompletedMentions([]);
      } else {
        if (!prevVal) {
          restoredDraftSeedRef.current = controlledDraft;
        }
        setTextStyles((prev) =>
          prev.length > 0 ? adjustStyleSpansForEdit(prevVal, controlledDraft, prev) : prev,
        );
        setCompletedMentions((prev) => {
          const reconciled = reconcileCompletedMentions(prev, prevVal, controlledDraft);
          if (reconciled.length > 0 || prevVal) return reconciled;
          return extractCompletedMentionSpans(controlledDraft, mentionMembersRef.current);
        });
      }
    }
  }, [threadKey, controlledDraft]);

  useEffect(() => {
    return () => {
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
        onDraftChangeRef.current?.(draftRef.current, threadKeyRef.current);
      }
    };
  }, []);

  const setDraft = (next: string | ((prev: string) => string)) => {
    const prevVal = draftRef.current;
    const val = typeof next === "function" ? next(prevVal) : next;
    restoredDraftSeedRef.current = null;
    setLocalDraft(val);
    draftRef.current = val;
    setTextStyles((prev) => (prev.length > 0 ? adjustStyleSpansForEdit(prevVal, val, prev) : prev));
    setCompletedMentions((prev) => reconcileCompletedMentions(prev, prevVal, val));
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (!onDraftChangeRef.current) return;
    if (!val) {
      onDraftChangeRef.current(val, threadKeyRef.current);
      return;
    }
    const scheduledKey = threadKeyRef.current;
    draftTimerRef.current = window.setTimeout(() => {
      draftTimerRef.current = null;
      onDraftChangeRef.current?.(val, scheduledKey);
    }, 700);
  };
  const { t, lang } = useI18n();
  const { emojiStyle } = useEmojiStyle();
  const [sending, setSending] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<"emoji" | "sticker" | "gif">(() =>
    onSendSticker ? "sticker" : "emoji",
  );
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [excelPasteDefault, setExcelPasteDefault] = useState<ExcelPasteDefaultPref>(() =>
    loadExcelPasteDefault(),
  );
  const [excelPasteSaveChecked, setExcelPasteSaveChecked] = useState<boolean>(
    () => loadExcelPasteDefault() !== "ask",
  );
  const [pendingExcelPaste, setPendingExcelPaste] = useState<ClipboardTablePayload | null>(null);
  const [excelPasteBanner, setExcelPasteBanner] = useState<ExcelPasteMode | null>(null);
  const excelPasteBannerTimerRef = useRef<number | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [screenshotMenuOpen, setScreenshotMenuOpen] = useState(false);
  const [composerWidth, setComposerWidth] = useState<number>(0);
  const [toolbarWrapped, setToolbarWrapped] = useState<boolean>(false);
  const buzzGuardUntilRef = useRef<number>(0);
  const [buzzRequest, setBuzzRequest] = useState<BuzzRequest | null>(null);
  const buzzDialogRef = useRef<HTMLDialogElement>(null);
  const buzzCancelRef = useRef<HTMLButtonElement>(null);
  const buzzButtonRef = useRef<HTMLButtonElement>(null);
  const buzzTitleId = useId();
  const buzzDescriptionId = useId();
  const actionsMenuRef = useRef<HTMLDivElement | null>(null);
  const actionsButtonRef = useRef<HTMLButtonElement | null>(null);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);
  const attachButtonRef = useRef<HTMLButtonElement | null>(null);
  const screenshotMenuRef = useRef<HTMLDivElement | null>(null);
  const screenshotButtonRef = useRef<HTMLButtonElement | null>(null);

  const closeEmojiPicker = () => {
    setEmojiOpen(false);
  };
  const [recentEmojis, setRecentEmojis] = useState<string[]>(() => readRecentEmojis());
  const [emojiTab, setEmojiTab] = useState<string>(() => {
    if (emojiStyle === "retro") return "retro";
    return readRecentEmojis().length > 0 ? "recent" : (EMOJI_CATEGORIES[0]?.id ?? "smileys");
  });
  useEffect(() => {
    if (emojiStyle === "retro") {
      setEmojiTab("retro");
    } else {
      setEmojiTab((cur) =>
        cur === "retro"
          ? readRecentEmojis().length > 0
            ? "recent"
            : (EMOJI_CATEGORIES[0]?.id ?? "smileys")
          : cur,
      );
    }
  }, [emojiStyle]);
  const [emojiQuery, setEmojiQuery] = useState("");
  const [stickers, setStickers] = useState<StickerItem[] | null>(null);
  const [stickersLoading, setStickersLoading] = useState(false);
  const [stickerQuery, setStickerQuery] = useState("");
  const [stickerCategory, setStickerCategory] = useState<(typeof STICKER_CATEGORY_TABS)[number]>("Tất cả");
  const [installedStickerPacks, setInstalledStickerPacks] = useState<StickerPackDetailDto[]>([]);
  const [loadingStickerPack, setLoadingStickerPack] = useState<number | null>(null);
  const [activeStickerPackId, setActiveStickerPackId] = useState<number | "default">("default");
  const [searchedStickers, setSearchedStickers] = useState<StickerItem[] | null>(null);
  const [stickersSearching, setStickersSearching] = useState(false);
  const [gifs, setGifs] = useState<GifItem[] | null>(null);
  const [gifsLoading, setGifsLoading] = useState(false);
  const [gifFetchNonce, setGifFetchNonce] = useState(0);
  const [gifQuery, setGifQuery] = useState("");
  const [gifCategory, setGifCategory] = useState<(typeof GIF_CATEGORY_TABS)[number]>("Tất cả");
  const [searchedGifs, setSearchedGifs] = useState<GifItem[] | null>(null);
  const [gifsSearching, setGifsSearching] = useState(false);
  const gifFileInputRef = useRef<HTMLInputElement | null>(null);
  const [suggestedStickers, setSuggestedStickers] = useState<StickerItem[]>([]);
  const [suggestedGifs, setSuggestedGifs] = useState<GifItem[]>([]);
  const [suggestedForQuery, setSuggestedForQuery] = useState<string | null>(null);
  const [suggestDismissedFor, setSuggestDismissedFor] = useState<string | null>(null);
  const suggestStripRef = useRef<HTMLDivElement | null>(null);
  const [cursorPos, setCursorPos] = useState(0);
  const [selectionRange, setSelectionRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: 0,
  });
  const selectionRangeRef = useRef(selectionRange);
  selectionRangeRef.current = selectionRange;
  const [textStyles, setTextStyles] = useState<TextStyleSpanDto[]>([]);
  const textStylesRef = useRef<TextStyleSpanDto[]>(textStyles);
  textStylesRef.current = textStyles;
  const [rtfBarOpen, setRtfBarOpen] = useState(false);
  const [rtfColorOpen, setRtfColorOpen] = useState(false);
  const [rtfSizeOpen, setRtfSizeOpen] = useState(false);
  const [rtfMiniColorOpen, setRtfMiniColorOpen] = useState(false);
  const [textareaFocused, setTextareaFocused] = useState(false);
  const [rtfSelectionDismissed, setRtfSelectionDismissed] = useState(false);
  const [isComposing, setIsComposing] = useState(false);
  const [rtfMdEnabled, setRtfMdEnabled] = useState<boolean>(() => readRtfMarkdownEnabled());
  const [pendingTypingFormat, setPendingTypingFormat] = useState<TypingFormat | null>(null);
  const pendingTypingFormatRef = useRef<TypingFormat | null>(null);
  pendingTypingFormatRef.current = pendingTypingFormat;
  const [selectionRect, setSelectionRect] = useState<RichTextSelectionRect | null>(null);
  const [editorContextMenu, setEditorContextMenu] = useState<{
    x: number;
    y: number;
    sel: { start: number; end: number };
  } | null>(null);
  const editorContextMenuRef = useRef<HTMLDivElement | null>(null);
  const undoStackRef = useRef<RichTextUndoStack>(new RichTextUndoStack(80));
  const [undoEpoch, setUndoEpoch] = useState(0);
  const rtfColorPopoverRef = useRef<HTMLDivElement | null>(null);
  const rtfSizePopoverRef = useRef<HTMLDivElement | null>(null);
  const rtfMiniBarRef = useRef<HTMLDivElement | null>(null);
  const rtfModalTextareaRef = useRef<RichTextEditorHandle | null>(null);
  const onRtfExpandedChangeRef = useRef(onRtfExpandedChange);
  onRtfExpandedChangeRef.current = onRtfExpandedChange;
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);
  const [quickMsgManualOpen, setQuickMsgManualOpen] = useState(false);
  const [quickMsgIndex, setQuickMsgIndex] = useState(0);
  const [quickMsgDismissedAt, setQuickMsgDismissedAt] = useState<number | null>(null);
  const [completedMentions, setCompletedMentions] = useState<CompletedMentionSpan[]>(() =>
    extractCompletedMentionSpans(controlledDraft ?? "", mentionMembers),
  );
  const completedMentionsRef = useRef<CompletedMentionSpan[]>(completedMentions);
  completedMentionsRef.current = completedMentions;
  const isComposingRef = useRef(false);
  const footerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = footerRef.current;
    if (!el) return;
    const syncWidth = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setComposerWidth(Math.round(w));
    };
    syncWidth();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", syncWidth);
      return () => window.removeEventListener("resize", syncWidth);
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const w = entry ? entry.contentRect.width : el.getBoundingClientRect().width;
      if (w > 0) setComposerWidth(Math.round(w));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const mentionListboxRef = useRef<HTMLDivElement | null>(null);
  const quickMsgListboxRef = useRef<HTMLDivElement | null>(null);
  const quickMsgButtonRef = useRef<HTMLButtonElement | null>(null);
  const quickMsgItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const emojiPickerRef = useRef<HTMLDivElement | null>(null);
  const emojiButtonRef = useRef<HTMLButtonElement | null>(null);
  const mentionItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<RichTextEditorHandle | null>(null);
  const prevReplyIdRef = useRef<string | null>(replyTo?.msg_id ?? null);
  const prevFocusSignalRef = useRef<number>(focusSignal);

  const effectiveLimits = useMemo(
    () => normalizeShareFileLimits(shareFileLimits),
    [shareFileLimits],
  );
  const rawFileLimits = effectiveLimits;
  const baseThreadId = threadKey?.split(":thread:")[0] ?? threadKey;
  const baseThreadIdRef = useRef(baseThreadId);
  baseThreadIdRef.current = baseThreadId;
  const threadActiveUploads = useMemo(
    () =>
      (activeUploads ?? []).filter(
        (entry) => !baseThreadId || entry.thread_id === baseThreadId,
      ),
    [activeUploads, baseThreadId],
  );

  const [voiceRecorderOpen, setVoiceRecorderOpen] = useState(false);
  const voiceRecorderLabels = useMemo<VoiceRecorderLabels>(
    () => ({
      recordingStatus: t("voiceRecorderRecording"),
      pausedStatus: t("voiceRecorderPaused"),
      previewStatus: t("voiceRecorderPreview"),
      sendingStatus: t("voiceRecorderSending"),
      initializingStatus: t("voiceRecorderInitializing"),
      maxDurationHint: t("voiceRecorderMaxDurationHint"),
      tooShortHint: t("voiceRecorderTooShort"),
      tooLargeError: t("voiceRecorderTooLarge"),
      emptyRecordingError: t("voiceRecorderEmpty"),
      cancelButtonTitle: t("voiceRecorderCancelTitle"),
      pauseButtonTitle: t("voiceRecorderPauseTitle"),
      resumeButtonTitle: t("voiceRecorderResumeTitle"),
      stopButtonTitle: t("voiceRecorderStopTitle"),
      sendButtonTitle: t("voiceRecorderSendTitle"),
      retryButtonLabel: t("voiceRecorderRetry"),
      closeButtonLabel: t("voiceRecorderClose"),
      audioPreviewLabel: t("voiceRecorderAudioPreview"),
      errorDeniedTitle: t("voiceRecorderErrDeniedTitle"),
      errorDeniedHint: t("voiceRecorderErrDeniedHint"),
      errorNotFoundTitle: t("voiceRecorderErrNotFoundTitle"),
      errorNotFoundHint: t("voiceRecorderErrNotFoundHint"),
      errorBusyTitle: t("voiceRecorderErrBusyTitle"),
      errorBusyHint: t("voiceRecorderErrBusyHint"),
      errorUnsupportedTitle: t("voiceRecorderErrUnsupportedTitle"),
      errorUnsupportedHint: t("voiceRecorderErrUnsupportedHint"),
      errorGenericTitle: t("voiceRecorderErrGenericTitle"),
      errorGenericHint: t("voiceRecorderErrGenericHint"),
    }),
    [t],
  );

  const dtPreferredProvider: DraftTranslateEngine =
    draftTranslateConfig?.preferredProvider ?? "ai";
  const dtHasDeeplKey = Boolean(draftTranslateConfig?.hasDeeplKey);
  const dtAiEnabled = Boolean(draftTranslateConfig?.aiEnabled);
  const dtRelayEnabled = Boolean(draftTranslateConfig?.relayEnabled);
  const defaultOutgoingLang =
    (draftTranslateConfig?.defaultTargetLang || "EN").trim().toUpperCase() || "EN";

  const [draftTranslateOpen, setDraftTranslateOpen] = useState(false);
  const [dtTargetLang, setDtTargetLang] = useState<string>(
    () => readOutgoingTranslateLang(baseThreadId) ?? defaultOutgoingLang,
  );
  const [dtEngine, setDtEngine] = useState<DraftTranslateEngine>(() => {
    const resolved = resolveDefaultDraftEngine({
      preferredProvider: dtPreferredProvider,
      hasDeeplKey: dtHasDeeplKey,
      aiEnabled: dtAiEnabled,
      relayEnabled: dtRelayEnabled,
    });
    if (resolved !== "none") return resolved;
    return dtRelayEnabled ? "deepl" : "ai";
  });
  const prevDtPreferredProviderRef = useRef<DraftTranslateEngine>(dtPreferredProvider);
  const prevDtResumeSeqRef = useRef(draftTranslateResumeSeq);
  const [dtTone, setDtTone] = useState<DraftTranslateTone>("natural");
  const [dtTranslatedText, setDtTranslatedText] = useState("");
  const [dtRestoredMentions, setDtRestoredMentions] = useState<CompletedMentionSpan[]>([]);
  const [dtDetectedLang, setDtDetectedLang] = useState<string | null>(null);
  const [dtTranslating, setDtTranslating] = useState(false);
  const [dtError, setDtError] = useState<string | null>(null);
  const [dtTranslatedSource, setDtTranslatedSource] = useState<string | null>(null);
  const [dtUndoOriginalDraft, setDtUndoOriginalDraft] = useState<string | null>(null);
  const [dtUndoOriginalMentions, setDtUndoOriginalMentions] = useState<CompletedMentionSpan[]>([]);
  const dtRequestSeqRef = useRef(0);
  const dtPrevThreadKeyRef = useRef(threadKey);
  const submittingAttachmentsRef = useRef(false);

  const draftTranslateLabels = useMemo<DraftTranslateLabels>(
    () => ({
      regionAriaLabel: t("draftTranslateRegionLabel"),
      title: t("draftTranslateTitle"),
      targetLangAriaLabel: t("draftTranslateTargetLang"),
      engineGroupAriaLabel: t("draftTranslateEngineAriaLabel"),
      toneGroupAriaLabel: t("draftTranslateToneAriaLabel"),
      engineDeepl: t("draftTranslateEngineDeepl"),
      engineAi: t("draftTranslateEngineAi"),
      aiBlockedByRelayTooltip: t("draftTranslateAiBlockedRelay"),
      aiNotConfiguredTooltip: t("draftTranslateAiNotConfigured"),
      deeplNotConfiguredTooltip: t("draftTranslateDeeplNotConfigured"),
      toneNatural: t("draftTranslateToneNatural"),
      tonePolite: t("draftTranslateTonePolite"),
      translateBtn: t("draftTranslateBtn"),
      retranslateBtn: t("draftTranslateRetranslate"),
      retranslateOutdatedBtn: t("draftTranslateRetranslateOutdated"),
      outdatedHint: t("draftTranslateOutdatedHint"),
      closeBtn: t("draftTranslateClose"),
      translating: t("draftTranslateLoading"),
      previewPlaceholder: t("draftTranslatePlaceholder"),
      emptySourceHint: t("draftTranslateEmptyHint"),
      deeplMissingConfig: t("draftTranslateDeeplMissing"),
      aiMissingConfig: t("draftTranslateAiMissing"),
      aiBlockedByRelayError: t("draftTranslateAiBlockedRelayError"),
      openSettingsBtn: t("draftTranslateOpenSettings"),
      loginGoogleBtn: t("aiTranslateSetupGoogleLoginBtn"),
      sendTranslatedBtn: t("draftTranslateSendBtn"),
      sendBilingualBtn: t("draftTranslateSendBilingualBtn"),
      sendBilingualTooltip: t("draftTranslateSendBilingualTooltip"),
      replaceDraftBtn: t("draftTranslateReplaceBtn"),
      replaceDraftTooltip: t("draftTranslateReplaceTooltip"),
      undoReplacedNotice: t("draftTranslateUndoNotice"),
      undoReplaceBtn: t("draftTranslateUndoBtn"),
    }),
    [t],
  );

  const dtIsOutdated = dtTranslatedSource !== null && dtTranslatedSource !== draft;

  const resetDraftTranslateState = useCallback(() => {
    dtRequestSeqRef.current += 1;
    setDraftTranslateOpen(false);
    setDtTranslatedText("");
    setDtRestoredMentions([]);
    setDtDetectedLang(null);
    setDtTranslating(false);
    setDtError(null);
    setDtTranslatedSource(null);
  }, []);

  useEffect(() => {
    const prevKey = dtPrevThreadKeyRef.current;
    if (prevKey !== threadKey) {
      dtPrevThreadKeyRef.current = threadKey;
      setVoiceRecorderOpen(false);
      resetDraftTranslateState();
      setDtUndoOriginalDraft(null);
      setDtUndoOriginalMentions([]);
    }
    const storedLang = readOutgoingTranslateLang(baseThreadId);
    setDtTargetLang(storedLang ?? defaultOutgoingLang);
  }, [threadKey, baseThreadId, defaultOutgoingLang, resetDraftTranslateState]);

  useEffect(() => {
    if (!isLocked) return;
    setVoiceRecorderOpen(false);
    resetDraftTranslateState();
    setDtUndoOriginalDraft(null);
    setDtUndoOriginalMentions([]);
    setEmojiOpen(false);
    setActionsMenuOpen(false);
    setPendingExcelPaste(null);
    setQuickMsgManualOpen(false);
    setQuickMsgDismissedAt(null);
    setRtfBarOpen(false);
    setRtfColorOpen(false);
    setRtfSizeOpen(false);
    setRtfMiniColorOpen(false);
  }, [isLocked, resetDraftTranslateState]);

  useEffect(() => {
    if (prevDtPreferredProviderRef.current === dtPreferredProvider) return;
    prevDtPreferredProviderRef.current = dtPreferredProvider;
    const resolved = resolveDefaultDraftEngine({
      preferredProvider: dtPreferredProvider,
      hasDeeplKey: dtHasDeeplKey,
      aiEnabled: dtAiEnabled,
      relayEnabled: dtRelayEnabled,
    });
    setDtEngine(resolved !== "none" ? resolved : dtRelayEnabled ? "deepl" : "ai");
  }, [dtPreferredProvider, dtHasDeeplKey, dtAiEnabled, dtRelayEnabled]);

  useEffect(() => {
    if (dtRelayEnabled && dtEngine === "ai") {
      setDtEngine("deepl");
    }
  }, [dtRelayEnabled, dtEngine]);

  useEffect(() => {
    if (!draft.trim() && dtUndoOriginalDraft !== null) {
      setDtUndoOriginalDraft(null);
      setDtUndoOriginalMentions([]);
    }
  }, [draft, dtUndoOriginalDraft]);

  const runDraftTranslation = useCallback(
    async (opts?: {
      sourceText?: string;
      targetLang?: string;
      engine?: DraftTranslateEngine;
      tone?: DraftTranslateTone;
    }) => {
      if (isLocked) return;
      const seq = ++dtRequestSeqRef.current;
      const reqThreadKey = threadKeyRef.current;
      const src = opts?.sourceText ?? draftRef.current;
      const target = (opts?.targetLang ?? dtTargetLang).trim().toUpperCase() || "EN";
      const eng = opts?.engine ?? dtEngine;
      const toneMode = opts?.tone ?? dtTone;

      if (!src.trim()) {
        setDtTranslatedText("");
        setDtRestoredMentions([]);
        setDtDetectedLang(null);
        setDtError(null);
        setDtTranslatedSource(null);
        setDtTranslating(false);
        return;
      }

      if (eng === "deepl" && !dtHasDeeplKey) {
        setDtError(null);
        setDtTranslating(false);
        return;
      }
      if (eng === "ai" && (dtRelayEnabled || !dtAiEnabled)) {
        setDtError(null);
        setDtTranslating(false);
        return;
      }

      const activeMentions = collectDraftMentionSpans(
        src,
        mentionMembersRef.current,
        completedMentionsRef.current,
      );
      const { protectedText, tokens } = protectDraftTokens(src, activeMentions);

      setDtTranslating(true);
      setDtError(null);

      try {
        let rawTranslated = "";
        let detected: string | null = null;
        if (eng === "deepl") {
          const res = await bridge.translateDraftText(protectedText, target, "deepl");
          rawTranslated = res.translated_text;
          detected = res.detected_source_lang ?? null;
        } else {
          rawTranslated = await bridge.aiTranslateText(protectedText, target, toneMode);
          detected = null;
        }

        if (dtRequestSeqRef.current !== seq || threadKeyRef.current !== reqThreadKey) {
          return;
        }

        const restored = restoreDraftTokensDetailed(rawTranslated, tokens);
        setDtTranslatedText(restored.text);
        setDtRestoredMentions(restored.mentions);
        setDtDetectedLang(detected);
        setDtTranslatedSource(src);
        setDtError(null);
        setDtTranslating(false);
      } catch (err) {
        if (dtRequestSeqRef.current !== seq || threadKeyRef.current !== reqThreadKey) {
          return;
        }
        const rawErr = err instanceof Error ? err.message : String(err);
        if (
          eng === "ai" &&
          !dtRelayEnabled &&
          isAntigravityAuthRequiredError(rawErr) &&
          onOpenAiTranslateSetup
        ) {
          setDtError(null);
          setDtTranslating(false);
          onOpenAiTranslateSetup();
          return;
        }
        setDtError(stripAntigravityAuthMarker(rawErr) || rawErr);
        setDtTranslating(false);
      }
    },
    [
      isLocked,
      dtTargetLang,
      dtEngine,
      dtTone,
      dtHasDeeplKey,
      dtRelayEnabled,
      dtAiEnabled,
      onOpenAiTranslateSetup,
    ],
  );

  useEffect(() => {
    if (draftTranslateResumeSeq === prevDtResumeSeqRef.current) return;
    prevDtResumeSeqRef.current = draftTranslateResumeSeq;
    if (isLocked || voiceRecorderOpen || dtRelayEnabled || !dtAiEnabled) return;
    setDtEngine("ai");
    setDtError(null);
    setDraftTranslateOpen(true);
    if (draftRef.current.trim()) {
      void runDraftTranslation({
        sourceText: draftRef.current,
        targetLang: dtTargetLang,
        engine: "ai",
        tone: dtTone,
      });
    } else {
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [
    draftTranslateResumeSeq,
    isLocked,
    voiceRecorderOpen,
    dtRelayEnabled,
    dtAiEnabled,
    runDraftTranslation,
    dtTargetLang,
    dtTone,
  ]);

  const handleToggleDraftTranslate = useCallback(() => {
    if (isLocked || voiceRecorderOpen) return;
    if (draftTranslateOpen) {
      resetDraftTranslateState();
      return;
    }
    setActionsMenuOpen(false);
    closeEmojiPicker();
    const currentReady =
      (dtEngine === "deepl" && dtHasDeeplKey) ||
      (dtEngine === "ai" && dtAiEnabled && !dtRelayEnabled);
    let chosenEngine: DraftTranslateEngine = dtEngine;
    if (!currentReady) {
      const resolved = resolveDefaultDraftEngine({
        preferredProvider: dtPreferredProvider,
        hasDeeplKey: dtHasDeeplKey,
        aiEnabled: dtAiEnabled,
        relayEnabled: dtRelayEnabled,
      });
      if (resolved === "none" && !dtRelayEnabled && onOpenAiTranslateSetup) {
        onOpenAiTranslateSetup();
        return;
      }
      chosenEngine = resolved !== "none" ? resolved : dtRelayEnabled ? "deepl" : "ai";
      setDtEngine(chosenEngine);
    }
    setDtError(null);
    setDraftTranslateOpen(true);
    if (draftRef.current.trim()) {
      void runDraftTranslation({
        sourceText: draftRef.current,
        targetLang: dtTargetLang,
        engine: chosenEngine,
        tone: dtTone,
      });
    } else {
      setDtTranslatedText("");
      setDtRestoredMentions([]);
      setDtDetectedLang(null);
      setDtTranslatedSource(null);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [
    isLocked,
    voiceRecorderOpen,
    draftTranslateOpen,
    resetDraftTranslateState,
    dtEngine,
    dtPreferredProvider,
    dtHasDeeplKey,
    dtAiEnabled,
    dtRelayEnabled,
    onOpenAiTranslateSetup,
    runDraftTranslation,
    dtTargetLang,
    dtTone,
  ]);

  const handleToggleDraftTranslateRef = useRef(handleToggleDraftTranslate);
  handleToggleDraftTranslateRef.current = handleToggleDraftTranslate;

  useEffect(() => {
    if (isLocked || voiceRecorderOpen || !draftTranslateConfig) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isComposingRef.current || isImeComposingEvent(e)) return;
      if (buzzDialogRef.current?.open) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        !e.altKey &&
        (e.key === "T" || e.key === "t" || e.code === "KeyT")
      ) {
        const active = document.activeElement;
        const inThisComposer = Boolean(active && footerRef.current?.contains(active));
        const inOtherInput =
          !inThisComposer &&
          active instanceof HTMLElement &&
          (active.tagName === "INPUT" ||
            active.tagName === "TEXTAREA" ||
            active.tagName === "SELECT" ||
            active.isContentEditable);
        if (!inThisComposer && (!globalPasteFallback || inOtherInput)) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        handleToggleDraftTranslateRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isLocked, voiceRecorderOpen, draftTranslateConfig, globalPasteFallback]);

  const handleDtTargetLangChange = (nextLang: string) => {
    const norm = nextLang.trim().toUpperCase() || "EN";
    setDtTargetLang(norm);
    writeOutgoingTranslateLang(baseThreadIdRef.current, norm);
    if (draftRef.current.trim()) {
      void runDraftTranslation({ targetLang: norm });
    }
  };

  const handleDtTranslatedTextChange = (nextText: string) => {
    const prevText = dtTranslatedText;
    setDtTranslatedText(nextText);
    setDtRestoredMentions((prev) => reconcileCompletedMentions(prev, prevText, nextText));
  };

  const handleDtEngineChange = (nextEngine: DraftTranslateEngine) => {
    if (nextEngine === "ai" && dtRelayEnabled) return;
    setDtEngine(nextEngine);
    setDtError(null);
    if (draftRef.current.trim()) {
      void runDraftTranslation({ engine: nextEngine });
    }
  };

  const handleDtToneChange = (nextTone: DraftTranslateTone) => {
    setDtTone(nextTone);
    if (dtEngine === "ai" && draftRef.current.trim()) {
      void runDraftTranslation({ engine: "ai", tone: nextTone });
    }
  };

  const sendPendingAttachmentsWithCaption = async (
    rawCaption: string,
    submitThreadKey: string | undefined,
    activeUrgency?: number,
  ): Promise<void> => {
    if (!onSendAttachment || pendingAttachments.length === 0) return;
    if (submittingAttachmentsRef.current) return;
    submittingAttachmentsRef.current = true;
    buzzGuardUntilRef.current = Date.now() + 700;
    setSending(true);
    const hasActiveReply = Boolean(replyTo);
    const trimmedRawCaption = rawCaption.trim();
    let companionQuoteSent = false;
    if (hasActiveReply && trimmedRawCaption) {
      const prepared = prepareComposerRichTextSubmit({
        rawText: rawCaption,
        rawStyles: textStylesRef.current,
        completedMentions,
        mentionMembers,
        mentionOptions: { allowAll: mentionMembers.some(isMentionAllMember) },
        convertRetro: emojiStyle === "retro",
        convertMarkdown: rtfMdEnabled,
      });
      const finalQuoteText = prepared.text || trimmedRawCaption;
      try {
        const quoteOk = await onSendText(
          finalQuoteText,
          prepared.mentions.length > 0 ? prepared.mentions : undefined,
          activeUrgency || undefined,
          prepared.styles.length > 0 ? prepared.styles : undefined,
        );
        if (quoteOk !== false) {
          companionQuoteSent = true;
        }
      } catch {
      }
    }
    const cap = companionQuoteSent
      ? ""
      : emojiStyle === "retro"
        ? convertRetroShortcutsToEmoji(rawCaption)
        : rawCaption;
    const batch = buildAttachmentSendBatch(pendingAttachments, cap);
    const isAlbumPhoto = (att: PendingAttachment) =>
      att.isImage && !/\.gif$/i.test(att.fileName.trim());
    const albumPhotoTotal = batch.filter((b) => isAlbumPhoto(b.att)).length;
    const sharedLayoutId = albumPhotoTotal > 1 ? String(Date.now()) : null;
    let albumPhotoIdx = 0;
    const enqueuedIndices: number[] = [];
    try {
      for (let i = 0; i < batch.length; i++) {
        const { att, caption } = batch[i];
        const albumBundle: PhotoAlbumBundle | null =
          sharedLayoutId && isAlbumPhoto(att)
            ? {
                group_layout_id: sharedLayoutId,
                total_item_in_group: albumPhotoTotal,
                id_in_group: albumPhotoIdx++,
                is_group_layout: true,
              }
            : null;
        try {
          const ok = await onSendAttachment(att, caption, albumBundle);
          if (ok !== false && ok !== null) {
            enqueuedIndices.push(i);
          }
        } catch {
        }
      }
      if (threadKeyRef.current === submitThreadKey) {
        if (hasActiveReply && !companionQuoteSent && enqueuedIndices.length > 0) {
          onCancelReply();
        }
        if (enqueuedIndices.length === batch.length) {
          onClearPendingAttachments?.();
          setDraft("");
          setTextStyles([]);
          setPendingTypingFormat(null);
          undoStackRef.current.reset();
          setUndoEpoch((n) => n + 1);
          setCursorPos(0);
          setMentionDismissedAt(null);
          setCompletedMentions([]);
          setDtUndoOriginalDraft(null);
          setDtUndoOriginalMentions([]);
          resetDraftTranslateState();
        } else if (enqueuedIndices.length > 0) {
          for (let k = enqueuedIndices.length - 1; k >= 0; k--) {
            onRemovePendingAttachment?.(enqueuedIndices[k]);
          }
          if (enqueuedIndices[0] === 0 || companionQuoteSent) {
            setDraft("");
            setTextStyles([]);
            setPendingTypingFormat(null);
            undoStackRef.current.reset();
            setUndoEpoch((n) => n + 1);
            setCursorPos(0);
            setMentionDismissedAt(null);
            setCompletedMentions([]);
            setDtUndoOriginalDraft(null);
            setDtUndoOriginalMentions([]);
            resetDraftTranslateState();
          }
        } else if (companionQuoteSent) {
          setDraft("");
          setTextStyles([]);
          setPendingTypingFormat(null);
          undoStackRef.current.reset();
          setUndoEpoch((n) => n + 1);
          setCursorPos(0);
          setMentionDismissedAt(null);
          setCompletedMentions([]);
          setDtUndoOriginalDraft(null);
          setDtUndoOriginalMentions([]);
          resetDraftTranslateState();
        }
      }
    } finally {
      submittingAttachmentsRef.current = false;
      setSending(false);
    }
  };

  const sendTranslatedBody = async (
    bodyText: string,
    explicitSpans: ReadonlyArray<CompletedMentionSpan> = [],
  ) => {
    if (isLocked || sending || dtTranslating) return;
    const trimmed = bodyText.trim();
    if (!trimmed) return;
    const submitThreadKey = threadKeyRef.current;

    if (pendingAttachments.length > 0 && onSendAttachment) {
      await sendPendingAttachmentsWithCaption(trimmed, submitThreadKey);
      return;
    }

    buzzGuardUntilRef.current = Date.now() + 700;
    setSending(true);
    const convertedText = emojiStyle === "retro" ? convertRetroShortcutsToEmoji(bodyText) : bodyText;
    const reconciledExplicit =
      convertedText === bodyText
        ? explicitSpans
        : reconcileCompletedMentions([...explicitSpans], bodyText, convertedText);
    const extractedSpans = extractCompletedMentionSpans(convertedText, mentionMembers, {
      allowTrailingPunctuationOrEnd: true,
    });
    const mergedMentions = mergeDraftMentionSpans(
      reconciledExplicit,
      extractedSpans,
      convertedText,
    );
    const { text: finalText, mentions: outgoingMentions } = buildOutgoingMentions(
      convertedText,
      mentionMembers,
      mergedMentions,
      { allowAll: mentionMembers.some(isMentionAllMember) },
    );
    try {
      const ok = await onSendText(
        finalText || convertedText.trim(),
        outgoingMentions.length > 0 ? outgoingMentions : undefined,
      );
      if (ok !== false && threadKeyRef.current === submitThreadKey) {
        setDraft("");
        setCursorPos(0);
        setMentionDismissedAt(null);
        setCompletedMentions([]);
        setDtUndoOriginalDraft(null);
        setDtUndoOriginalMentions([]);
        resetDraftTranslateState();
      }
    } catch {
    } finally {
      setSending(false);
    }
  };

  const handleSendTranslated = () => {
    void sendTranslatedBody(dtTranslatedText, dtRestoredMentions);
  };

  const handleSendBilingual = () => {
    const bilingual = buildBilingualDraftWithMentions(
      dtTranslatedText,
      draft,
      dtRestoredMentions,
      completedMentions,
    );
    void sendTranslatedBody(bilingual.text, bilingual.mentions);
  };

  const handleReplaceDraftWithTranslation = () => {
    if (isLocked || dtTranslating) return;
    const leadTrim = dtTranslatedText.length - dtTranslatedText.trimStart().length;
    const nextText = dtTranslatedText.trim();
    if (!nextText) return;
    const prevDraft = draftRef.current;
    const shiftedRestored: CompletedMentionSpan[] = [];
    for (const span of dtRestoredMentions) {
      const clean = span.text.replace(/[ \t]+$/g, "");
      const nextStart = span.start - leadTrim;
      if (
        nextStart >= 0 &&
        nextStart + clean.length <= nextText.length &&
        nextText.slice(nextStart, nextStart + clean.length) === clean
      ) {
        const hasTrailingSpace = nextText[nextStart + clean.length] === " ";
        shiftedRestored.push({
          start: nextStart,
          text: hasTrailingSpace ? `${clean} ` : clean,
          ...(span.userId ? { userId: span.userId } : {}),
          ...(span.isAll ? { isAll: true } : {}),
        });
      }
    }
    setDtUndoOriginalDraft(prevDraft);
    setDtUndoOriginalMentions(completedMentionsRef.current);
    setTextStyles([]);
    setDraft(nextText);
    setCompletedMentions(
      mergeDraftMentionSpans(
        shiftedRestored,
        extractCompletedMentionSpans(nextText, mentionMembers),
        nextText,
      ),
    );
    setCursorPos(nextText.length);
    resetDraftTranslateState();
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextText.length, nextText.length);
      }
    });
  };

  const handleUndoReplaceDraft = () => {
    if (isLocked || dtUndoOriginalDraft === null) return;
    const restored = dtUndoOriginalDraft;
    const restoredMentions = dtUndoOriginalMentions;
    setDtUndoOriginalDraft(null);
    setDtUndoOriginalMentions([]);
    setDraft(restored);
    setCompletedMentions(
      mergeDraftMentionSpans(
        restoredMentions,
        extractCompletedMentionSpans(restored, mentionMembers),
        restored,
      ),
    );
    setCursorPos(restored.length);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(restored.length, restored.length);
      }
    });
  };

  useEffect(() => {
    const seedDraft = restoredDraftSeedRef.current;
    if (!seedDraft || draftRef.current !== seedDraft || mentionMembers.length === 0) {
      return;
    }
    const seeded = extractCompletedMentionSpans(seedDraft, mentionMembers);
    if (seeded.length === 0) return;
    setCompletedMentions((prev) => {
      if (
        prev.length === seeded.length &&
        prev.every((s, idx) => s.start === seeded[idx].start && s.text === seeded[idx].text)
      ) {
        return prev;
      }
      const byKey = new Map<string, CompletedMentionSpan>();
      for (const s of prev) byKey.set(`${s.start}:${s.text}`, s);
      for (const s of seeded) byKey.set(`${s.start}:${s.text}`, s);
      return Array.from(byKey.values());
    });
  }, [mentionMembers]);

  const prevThreadKeyRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!threadKey) {
      prevThreadKeyRef.current = threadKey;
      return;
    }
    if (prevThreadKeyRef.current === threadKey) return;
    prevThreadKeyRef.current = threadKey;
    if (isLocked || hasBlockingOverlay) return;
    const rafId = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el || isLocked || hasBlockingOverlay) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('[data-keep-focus="true"]')) {
        return;
      }
      el.focus();
      const len = draftRef.current.length;
      el.setSelectionRange(len, len);
      setCursorPos(len);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [threadKey, isLocked, hasBlockingOverlay]);

  useEffect(() => {
    const nextReplyId = replyTo?.msg_id ?? null;
    const shouldFocus = shouldFocusComposerOnReply(
      prevReplyIdRef.current,
      nextReplyId,
      prevFocusSignalRef.current,
      focusSignal,
    );
    prevReplyIdRef.current = nextReplyId;
    prevFocusSignalRef.current = focusSignal;
    if (!shouldFocus) return;
    if (isLocked || hasBlockingOverlay) return;
    const rafId = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el || isLocked || hasBlockingOverlay) return;
      el.focus();
      const len = draftRef.current.length;
      el.setSelectionRange(len, len);
      setCursorPos(len);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [replyTo?.msg_id, focusSignal, isLocked, hasBlockingOverlay]);

  useEffect(() => {
    if (!emojiOpen || isLocked) return;
    const onOutsidePointer = (event: MouseEvent | PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (emojiPickerRef.current?.contains(target)) return;
      if (emojiButtonRef.current?.contains(target)) return;
      closeEmojiPicker();
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !isImeComposingEvent(event)
      ) {
        event.preventDefault();
        event.stopPropagation();
        closeEmojiPicker();
      }
    };
    window.addEventListener("pointerdown", onOutsidePointer, true);
    window.addEventListener("mousedown", onOutsidePointer, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onOutsidePointer, true);
      window.removeEventListener("mousedown", onOutsidePointer, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [emojiOpen, isLocked]);

  useEffect(() => {
    if (!actionsMenuOpen || isLocked) return;
    const onOutsidePointer = (event: MouseEvent | PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (actionsMenuRef.current?.contains(target)) return;
      if (actionsButtonRef.current?.contains(target)) return;
      setActionsMenuOpen(false);
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setActionsMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onOutsidePointer, true);
    window.addEventListener("mousedown", onOutsidePointer, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onOutsidePointer, true);
      window.removeEventListener("mousedown", onOutsidePointer, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [actionsMenuOpen, isLocked]);

  useEffect(() => {
    if (!pendingExcelPaste || isLocked) return;
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setPendingExcelPaste(null);
        return;
      }
      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key === "1") {
          event.preventDefault();
          event.stopPropagation();
          void handleSelectExcelPasteModeRef.current("image");
        } else if (event.key === "2") {
          event.preventDefault();
          event.stopPropagation();
          void handleSelectExcelPasteModeRef.current("text");
        } else if (event.key === "3") {
          event.preventDefault();
          event.stopPropagation();
          void handleSelectExcelPasteModeRef.current("xml");
        }
      }
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [pendingExcelPaste, isLocked]);

  useEffect(() => {
    if (isLocked) {
      setAttachMenuOpen(false);
      setScreenshotMenuOpen(false);
    }
  }, [isLocked]);

  useEffect(() => {
    if (toolbarWrapped) {
      setAttachMenuOpen(false);
    }
  }, [toolbarWrapped]);

  useEffect(() => {
    if (!attachMenuOpen || isLocked) return;
    const onOutsidePointer = (event: MouseEvent | PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (attachMenuRef.current?.contains(target)) return;
      if (attachButtonRef.current?.contains(target)) return;
      setAttachMenuOpen(false);
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !isImeComposingEvent(event)
      ) {
        event.preventDefault();
        event.stopPropagation();
        setAttachMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onOutsidePointer, true);
    window.addEventListener("mousedown", onOutsidePointer, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onOutsidePointer, true);
      window.removeEventListener("mousedown", onOutsidePointer, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [attachMenuOpen, isLocked]);

  useEffect(() => {
    if (!screenshotMenuOpen || isLocked) return;
    const onOutsidePointer = (event: MouseEvent | PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (screenshotMenuRef.current?.contains(target)) return;
      if (screenshotButtonRef.current?.contains(target)) return;
      setScreenshotMenuOpen(false);
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !isImeComposingEvent(event)
      ) {
        event.preventDefault();
        event.stopPropagation();
        setScreenshotMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onOutsidePointer, true);
    window.addEventListener("mousedown", onOutsidePointer, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onOutsidePointer, true);
      window.removeEventListener("mousedown", onOutsidePointer, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [screenshotMenuOpen, isLocked]);

  useEffect(() => {
    if (!rtfColorOpen && !rtfSizeOpen && !rtfMiniColorOpen) return;
    const onOutsidePointer = (event: MouseEvent | PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (rtfColorPopoverRef.current?.contains(target)) return;
      if (rtfSizePopoverRef.current?.contains(target)) return;
      if (rtfMiniBarRef.current?.contains(target)) return;
      setRtfColorOpen(false);
      setRtfSizeOpen(false);
      setRtfMiniColorOpen(false);
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !isImeComposingEvent(event)
      ) {
        event.preventDefault();
        event.stopPropagation();
        setRtfColorOpen(false);
        setRtfSizeOpen(false);
        setRtfMiniColorOpen(false);
      }
    };
    window.addEventListener("pointerdown", onOutsidePointer, true);
    window.addEventListener("mousedown", onOutsidePointer, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onOutsidePointer, true);
      window.removeEventListener("mousedown", onOutsidePointer, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [rtfColorOpen, rtfSizeOpen, rtfMiniColorOpen]);

  useEffect(() => {
    if (selectionRange.end <= selectionRange.start && rtfMiniColorOpen) {
      setRtfMiniColorOpen(false);
    }
  }, [selectionRange.start, selectionRange.end, rtfMiniColorOpen]);

  const canSendSticker = Boolean(onSendSticker);
  const stickerPickerOpen = emojiOpen && pickerMode === "sticker" && canSendSticker;
  const stickerErrorRef = useRef(onError);
  stickerErrorRef.current = onError;
  const stickerRules = useMemo(
    () => stickerExclusions(loadBlockedStickersConfig().rules, baseThreadId ?? ""),
    [baseThreadId, stickerPickerOpen],
  );
  useEffect(() => {
    if (!stickerPickerOpen) return;
    let disposed = false;
    let revision = 0;
    const listeners: Array<() => void> = [];
    const readLocal = () => {
      if (disposed) return;
      const seq = ++revision;
      void bridge.listStickers().then((items) => {
        if (disposed || revision !== seq) return;
        seedStickerDetailCache(items);
        setStickers(items);
      }).catch((err) => {
        if (!disposed && revision === seq) stickerErrorRef.current(err);
      }).finally(() => {
        if (!disposed && revision === seq) setStickersLoading(false);
      });
      void bridge.stickerPersonalizedList().then(({ installed_packs: packs }) => {
        if (disposed || revision !== seq) return;
        for (const pack of packs) seedStickerDetailCache(pack.stickers, { hydrated: true });
        setInstalledStickerPacks(packs);
        setActiveStickerPackId((cur) => packs.some((p) => p.category.id === cur) ? cur : "default");
      }).catch(() => undefined);
    };
    setStickersLoading(true);
    readLocal();
    window.addEventListener("teza:stickers-updated", readLocal);
    for (const pending of [bridge.onStickersSynced(readLocal), bridge.onStickerLibraryUpdated(readLocal)]) {
      void pending.then((off) => {
        if (disposed) off();
        else listeners.push(off);
      }).catch(() => undefined);
    }
    const frame = window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event("teza:sticker-picker-opened"));
    });
    return () => {
      disposed = true;
      window.cancelAnimationFrame(frame);
      window.removeEventListener("teza:stickers-updated", readLocal);
      listeners.forEach((off) => off());
    };
  }, [stickerPickerOpen]);

  useEffect(() => {
    if (!emojiOpen || pickerMode !== "sticker" || !onSendSticker) return;
    const trimmed = stickerQuery.trim();
    if (!trimmed) {
      setSearchedStickers(null);
      setStickersSearching(false);
      return;
    }
    let cancelled = false;
    setStickersSearching(true);
    const timer = window.setTimeout(() => {
      void bridge
        .searchStickers(trimmed)
        .then((list) => {
          if (!cancelled) {
            seedStickerDetailCache(list);
            setSearchedStickers(list);
            setStickersSearching(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setSearchedStickers([]);
            setStickersSearching(false);
          }
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      setStickersSearching(false);
    };
  }, [emojiOpen, pickerMode, stickerQuery, onSendSticker]);

  useEffect(() => {
    if (!emojiOpen || pickerMode !== "gif" || gifs !== null || (!onSendGif && !onSendAttachment)) return;
    let cancelled = false;
    setGifsLoading(true);
    void bridge
      .listGifs()
      .then((list) => {
        if (!cancelled) {
          setGifs(list);
          setGifsLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setGifs([]);
          setGifsLoading(false);
          onError(err);
        }
      });
    return () => {
      cancelled = true;
      setGifsLoading(false);
    };
  }, [emojiOpen, pickerMode, gifs, gifFetchNonce, onSendGif, onSendAttachment, onError]);

  const handleRetryGifs = () => {
    if (gifQuery.trim()) {
      setSearchedGifs(null);
    } else {
      setGifs(null);
    }
    setGifFetchNonce((n) => n + 1);
  };

  useEffect(() => {
    if (!emojiOpen || pickerMode !== "gif" || (!onSendGif && !onSendAttachment)) return;
    const trimmed = gifQuery.trim();
    if (!trimmed) {
      setSearchedGifs(null);
      setGifsSearching(false);
      return;
    }
    let cancelled = false;
    setGifsSearching(true);
    const timer = window.setTimeout(() => {
      void bridge
        .searchGifs(trimmed)
        .then((list) => {
          if (!cancelled) {
            setSearchedGifs(list);
            setGifsSearching(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setSearchedGifs([]);
            setGifsSearching(false);
          }
        });
    }, 260);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      setGifsSearching(false);
    };
  }, [emojiOpen, pickerMode, gifQuery, gifFetchNonce, onSendGif, onSendAttachment]);

  const activeEmojiCategory = useMemo(
    () => EMOJI_CATEGORIES.find((cat) => cat.id === emojiTab) ?? EMOJI_CATEGORIES[0],
    [emojiTab],
  );

  const visibleRetroEmoticons = useMemo(() => {
    const trimmed = emojiQuery.trim();
    if (trimmed) {
      return searchRetroEmoticons(trimmed);
    }
    return emojiTab === "retro" ? [...RETRO_EMOTICONS] : [];
  }, [emojiQuery, emojiTab]);

  const visibleEmojis = useMemo(() => {
    const trimmed = emojiQuery.trim();
    if (trimmed) return searchEmojis(trimmed);
    if (emojiTab === "retro") return [];
    if (emojiTab === "recent") return recentEmojis;
    return activeEmojiCategory ? activeEmojiCategory.items.map((item) => item.emoji) : [];
  }, [emojiQuery, emojiTab, recentEmojis, activeEmojiCategory]);

  const activeInstalledPack = useMemo(
    () =>
      activeStickerPackId === "default"
        ? null
        : installedStickerPacks.find((p) => p.category.id === activeStickerPackId) ?? null,
    [activeStickerPackId, installedStickerPacks],
  );

  const missingPackId = stickerPickerOpen && !stickerQuery.trim() && activeInstalledPack &&
    !activeInstalledPack.stickers.length && !stickerRules.packs.has(activeInstalledPack.category.id)
    ? activeInstalledPack.category.id : null;
  useEffect(() => {
    if (missingPackId === null) return;
    let disposed = false;
    setLoadingStickerPack(missingPackId);
    void bridge.stickerCategoryDetail(missingPackId).then((detail) => {
      if (disposed || !detail.stickers.length) return;
      seedStickerDetailCache(detail.stickers, { hydrated: true });
      setInstalledStickerPacks((packs) => packs.map((p) => p.category.id === missingPackId ? detail : p));
    }).catch(() => undefined).finally(() => {
      if (!disposed) setLoadingStickerPack(null);
    });
    return () => {
      disposed = true;
      setLoadingStickerPack(null);
    };
  }, [missingPackId]);

  const visibleStickers = useMemo(() => {
    const items = stickerQuery.trim() ? searchedStickers : activeInstalledPack?.stickers ?? stickers;
    return (items ?? []).filter((s) => stickerRules.allows(s) && Boolean(
      stickerQuery.trim() || activeInstalledPack || stickerCategory === "Tất cả" ||
      (s.category ?? "Mặc định") === stickerCategory,
    ));
  }, [stickerQuery, searchedStickers, activeInstalledPack, stickers, stickerCategory, stickerRules]);

  const visibleGifs = useMemo(() => {
    if (gifQuery.trim()) return searchedGifs ?? [];
    if (!gifs) return [];
    if (gifCategory === "Tất cả") return gifs;
    return gifs.filter((g) => (g.category ?? "Gợi ý") === gifCategory);
  }, [gifQuery, searchedGifs, gifs, gifCategory]);

  const handleSendLocalGifFile = (file: File) => {
    if (!onSendAttachment) return;
    if (file.size === 0) {
      onError(new Error(t("composerAttachmentEmptyError")));
      return;
    }
    const validation = validateFileAgainstLimits(file.name, file.size, rawFileLimits);
    if (!validation.ok) {
      if (validation.reason === "restricted_ext") {
        onError(new Error(t("composerAttachmentRestrictedExtError", { ext: validation.ext })));
      } else {
        onError(
          new Error(
            t("composerAttachmentTooLargeDynamicError", {
              name: file.name,
              size: formatBytes(file.size),
              limit: formatFileSizeLimit(validation.maxBytes),
            }),
          ),
        );
      }
      return;
    }
    const rawName = (file.name || "").trim();
    const fileName = !rawName
      ? `animation-${Date.now()}.gif`
      : /\.gif$/i.test(rawName)
        ? rawName
        : `${rawName}.gif`;
    const att: PendingAttachment = {
      id: `gif-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: "raw",
      file,
      fileName,
      sizeBytes: file.size,
      isImage: true,
      previewUrl: null,
    };
    closeEmojiPicker();
    void onSendAttachment(att, "");
  };

  const rtfModalVisible = Boolean(!voiceRecorderOpen && !isLocked && rtfBarOpen);
  const getActiveTextareaEl = () =>
    rtfModalVisible ? (rtfModalTextareaRef.current ?? textareaRef.current) : textareaRef.current;

  useEffect(() => {
    onRtfExpandedChangeRef.current?.(rtfModalVisible);
    return () => {
      if (rtfModalVisible) {
        onRtfExpandedChangeRef.current?.(false);
      }
    };
  }, [rtfModalVisible]);

  const prevRtfModalVisibleRef = useRef(false);
  useEffect(() => {
    const wasOpen = prevRtfModalVisibleRef.current;
    prevRtfModalVisibleRef.current = rtfModalVisible;
    if (rtfModalVisible && !wasOpen) {
      const sel = selectionRangeRef.current;
      const rafId = window.requestAnimationFrame(() => {
        const el = rtfModalTextareaRef.current;
        if (!el || isLocked) return;
        el.focus();
        const max = draftRef.current.length;
        el.setSelectionRange(Math.min(sel.start, max), Math.min(sel.end, max));
      });
      return () => window.cancelAnimationFrame(rafId);
    }
    if (!rtfModalVisible && wasOpen && !isLocked && !voiceRecorderOpen) {
      const sel = selectionRangeRef.current;
      const rafId = window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el || isLocked) return;
        el.focus();
        const max = draftRef.current.length;
        el.setSelectionRange(Math.min(sel.start, max), Math.min(sel.end, max));
      });
      return () => window.cancelAnimationFrame(rafId);
    }
  }, [rtfModalVisible, isLocked, voiceRecorderOpen]);

  const prevAttachThreadKeyRef = useRef<string | undefined>(threadKey);
  const prevAttachmentsRef = useRef<readonly PendingAttachment[]>(pendingAttachments);
  const pendingAttachmentFocusRef = useRef<boolean>(false);

  useEffect(() => {
    if (prevAttachThreadKeyRef.current !== threadKey) {
      prevAttachThreadKeyRef.current = threadKey;
      prevAttachmentsRef.current = pendingAttachments;
      pendingAttachmentFocusRef.current = false;
      return;
    }
    if (shouldFocusComposerOnAttachments(prevAttachmentsRef.current, pendingAttachments)) {
      pendingAttachmentFocusRef.current = true;
    } else if (pendingAttachments.length === 0) {
      pendingAttachmentFocusRef.current = false;
    }
    prevAttachmentsRef.current = pendingAttachments;

    if (
      !pendingAttachmentFocusRef.current ||
      isLocked ||
      hasBlockingOverlay ||
      voiceRecorderOpen
    ) {
      return;
    }
    pendingAttachmentFocusRef.current = false;
    const rafId = window.requestAnimationFrame(() => {
      if (isLocked || hasBlockingOverlay || voiceRecorderOpen) return;
      const el = getActiveTextareaEl();
      if (!el) return;
      const active = document.activeElement;
      if (active instanceof Node && el.containsNode(active)) {
        return;
      }
      el.focus();
      const len = draftRef.current.length;
      el.setSelectionRange(len, len);
      setCursorPos(len);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    pendingAttachments,
    threadKey,
    isLocked,
    hasBlockingOverlay,
    voiceRecorderOpen,
    rtfModalVisible,
  ]);

  const insertEmojiAtCaret = (emoji: string) => {
    const input = getActiveTextareaEl();
    const liveSel = input ? input.getSelectionRange() : { start: Math.min(cursorPos, draft.length), end: Math.min(cursorPos, draft.length) };
    const safeStart = Math.max(0, Math.min(liveSel.start, draft.length));
    const safeEnd = Math.max(safeStart, Math.min(liveSel.end, draft.length));
    const nextText = `${draft.slice(0, safeStart)}${emoji}${draft.slice(safeEnd)}`;
    const nextCursor = safeStart + emoji.length;
    setDraft(nextText);
    setCursorPos(nextCursor);
    setSelectionRange({ start: nextCursor, end: nextCursor });
    setRecentEmojis(saveRecentEmoji(emoji));
    requestAnimationFrame(() => {
      const el = getActiveTextareaEl();
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const rawMentionMatch = useMemo(() => {
    if (mentionMembers.length === 0) return null;
    return findActiveMentionQuery(draft, cursorPos);
  }, [draft, cursorPos, mentionMembers.length]);

  const mentionMatch = useMemo(() => {
    if (!rawMentionMatch) return null;
    if (mentionDismissedAt === rawMentionMatch.start) return null;
    const isCompleted = completedMentions.some(
      (span) =>
        span.start === rawMentionMatch.start &&
        cursorPos >= span.start + span.text.length &&
        draft.slice(span.start, span.start + span.text.length) === span.text,
    );
    if (isCompleted) {
      return null;
    }
    return rawMentionMatch;
  }, [rawMentionMatch, mentionDismissedAt, completedMentions, cursorPos, draft]);

  const mentionMatches = useMemo(() => {
    if (!mentionMatch) return [];
    return filterMentionCandidates(mentionMembers, mentionMatch.query, 8);
  }, [mentionMatch, mentionMembers]);

  const mentionListboxId = useId();
  const mentionOpen = mentionMatches.length > 0 && Boolean(mentionMatch);
  const safeMentionIndex = mentionOpen
    ? Math.max(0, Math.min(mentionIndex, mentionMatches.length - 1))
    : -1;
  const activeMentionOptionId =
    safeMentionIndex >= 0 ? `${mentionListboxId}-opt-${safeMentionIndex}` : undefined;

  const quickMessagesEnabled = quickMessages !== undefined;
  const slashCommandsEnabled = quickMessagesEnabled || Boolean(onOpenBankAccount);
  const rawSlashMatch = useMemo(() => {
    if (!slashCommandsEnabled || isLocked) return null;
    return detectSlashQuery(draft, cursorPos);
  }, [slashCommandsEnabled, isLocked, draft, cursorPos]);

  const slashMatch = useMemo(() => {
    if (!rawSlashMatch) return null;
    if (quickMsgDismissedAt === rawSlashMatch.startIndex) return null;
    return rawSlashMatch;
  }, [rawSlashMatch, quickMsgDismissedAt]);

  const quickMsgMatches = useMemo(() => {
    if (!quickMessagesEnabled) return [];
    return filterQuickMessages(quickMessages ?? [], slashMatch ? slashMatch.query : "");
  }, [quickMessagesEnabled, quickMessages, slashMatch]);

  const showBankSlashOption = useMemo(() => {
    if (!onOpenBankAccount || isLocked) return false;
    if (!slashMatch) return quickMsgManualOpen;
    const q = slashMatch.query.trim().toLowerCase();
    if (!q) return true;
    return (
      "stk".startsWith(q) ||
      "bank".startsWith(q) ||
      "qr".startsWith(q) ||
      "vietqr".startsWith(q)
    );
  }, [onOpenBankAccount, isLocked, slashMatch, quickMsgManualOpen]);

  const quickMsgListboxId = useId();
  const quickMsgOpen = Boolean(
    slashCommandsEnabled &&
      !isLocked &&
      !voiceRecorderOpen &&
      !mentionOpen &&
      (slashMatch || quickMsgManualOpen),
  );
  const safeQuickMsgIndex =
    quickMsgOpen && quickMsgMatches.length > 0
      ? Math.max(0, Math.min(quickMsgIndex, quickMsgMatches.length - 1))
      : -1;
  const activeQuickMsgOptionId =
    safeQuickMsgIndex >= 0 ? `${quickMsgListboxId}-opt-${safeQuickMsgIndex}` : undefined;

  useEffect(() => {
    if (!rawSlashMatch) {
      if (quickMsgDismissedAt !== null) setQuickMsgDismissedAt(null);
      return;
    }
    if (quickMsgDismissedAt !== null && rawSlashMatch.startIndex !== quickMsgDismissedAt) {
      setQuickMsgDismissedAt(null);
    }
  }, [rawSlashMatch, quickMsgDismissedAt]);

  useEffect(() => {
    if (quickMsgOpen) {
      closeEmojiPicker();
      setActionsMenuOpen(false);
      setPendingExcelPaste(null);
      setAttachMenuOpen(false);
      setScreenshotMenuOpen(false);
    }
  }, [quickMsgOpen]);

  useEffect(() => {
    if (!quickMsgOpen || isLocked) return;
    const dismissStart = slashMatch?.startIndex ?? null;
    const onOutsidePointer = (event: MouseEvent | PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (quickMsgListboxRef.current?.contains(target)) return;
      if (quickMsgButtonRef.current?.contains(target)) return;
      if (textareaRef.current?.containsNode(target)) return;
      if (rtfModalTextareaRef.current?.containsNode(target)) return;
      setQuickMsgManualOpen(false);
      if (dismissStart !== null) setQuickMsgDismissedAt(dismissStart);
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        isImeComposingEvent(event)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setQuickMsgManualOpen(false);
      if (dismissStart !== null) setQuickMsgDismissedAt(dismissStart);
    };
    window.addEventListener("pointerdown", onOutsidePointer, true);
    window.addEventListener("mousedown", onOutsidePointer, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onOutsidePointer, true);
      window.removeEventListener("mousedown", onOutsidePointer, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [quickMsgOpen, slashMatch?.startIndex, isLocked]);

  useEffect(() => {
    setQuickMsgIndex(0);
  }, [slashMatch?.startIndex, slashMatch?.query, quickMsgMatches.length, quickMsgManualOpen]);

  useEffect(() => {
    if (!quickMsgOpen || quickMsgMatches.length === 0 || safeQuickMsgIndex < 0) return;
    const activeEl = quickMsgItemRefs.current[safeQuickMsgIndex];
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [safeQuickMsgIndex, quickMsgOpen, quickMsgMatches.length]);

  const hasPendingAttachments = pendingAttachments.length > 0;
  const singlePendingAttachment =
    pendingAttachments.length === 1 ? pendingAttachments[0] : null;
  const totalStagedBytes = useMemo(
    () => pendingAttachments.reduce((acc, att) => acc + att.sizeBytes, 0),
    [pendingAttachments],
  );

  const activeSuggestQuery = useMemo(
    () =>
      extractStickerSuggestQuery(draft, {
        enabled: stickerSuggestEnabled && Boolean(onSendSticker) && !draftTranslateOpen && !quickMsgOpen,
        hasPendingAttachment: hasPendingAttachments,
        mentionOpen,
        emojiOpen,
      }),
    [
      draft,
      stickerSuggestEnabled,
      onSendSticker,
      draftTranslateOpen,
      quickMsgOpen,
      hasPendingAttachments,
      mentionOpen,
      emojiOpen,
    ],
  );

  useEffect(() => {
    if (suggestDismissedFor !== null && activeSuggestQuery !== suggestDismissedFor) {
      setSuggestDismissedFor(null);
    }
  }, [activeSuggestQuery, suggestDismissedFor]);

  const localStickerFallbackRef = useRef({ installedStickerPacks, stickers });
  localStickerFallbackRef.current = { installedStickerPacks, stickers };

  useEffect(() => {
    if (!activeSuggestQuery || activeSuggestQuery === suggestDismissedFor || !onSendSticker) {
      setSuggestedStickers([]);
      setSuggestedGifs([]);
      setSuggestedForQuery(null);
      return;
    }
    const cached = sharedStickerSuggestCache.getBundle(activeSuggestQuery);
    if (cached !== undefined) {
      setSuggestedStickers(cached.items);
      setSuggestedGifs(cached.gifs);
      setSuggestedForQuery(activeSuggestQuery);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void bridge
        .suggestStickers(activeSuggestQuery, STICKER_SUGGEST_LIMIT)
        .then((res) => {
          if (cancelled) return;
          let finalItems = res.items;
          const finalGifs = Array.isArray(res.gifs) ? res.gifs : [];
          const degraded = res.degraded;
          if (degraded && finalItems.length === 0) {
            const { installedStickerPacks: packs, stickers: known } =
              localStickerFallbackRef.current;
            finalItems = matchLocalFallbackStickers(
              activeSuggestQuery,
              packs,
              known,
              STICKER_SUGGEST_LIMIT,
            );
          }
          if (finalItems.length > 0) {
            seedStickerDetailCache(finalItems);
          }
          sharedStickerSuggestCache.set(activeSuggestQuery, finalItems, Date.now(), {
            degraded,
            gifs: finalGifs,
          });
          if (!cancelled) {
            setSuggestedStickers(finalItems);
            setSuggestedGifs(finalGifs);
            setSuggestedForQuery(
              finalItems.length > 0 || finalGifs.length > 0 || !degraded
                ? activeSuggestQuery
                : null,
            );
          }
        })
        .catch(() => {
          if (cancelled) return;
          const { installedStickerPacks: packs, stickers: known } =
            localStickerFallbackRef.current;
          const fallbackItems = matchLocalFallbackStickers(
            activeSuggestQuery,
            packs,
            known,
            STICKER_SUGGEST_LIMIT,
          );
          if (fallbackItems.length > 0) {
            seedStickerDetailCache(fallbackItems);
            sharedStickerSuggestCache.set(activeSuggestQuery, fallbackItems, Date.now(), {
              degraded: true,
              gifs: [],
            });
          }
          if (!cancelled) {
            setSuggestedStickers(fallbackItems);
            setSuggestedGifs([]);
            setSuggestedForQuery(fallbackItems.length > 0 ? activeSuggestQuery : null);
          }
        });
    }, STICKER_SUGGEST_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeSuggestQuery, suggestDismissedFor, onSendSticker]);

  const visibleSuggestedStickers = useMemo(() => {
    if (
      draftTranslateOpen ||
      !activeSuggestQuery ||
      activeSuggestQuery === suggestDismissedFor ||
      suggestedForQuery !== activeSuggestQuery ||
      mentionOpen ||
      emojiOpen
    ) {
      return [];
    }
    return suggestedStickers.filter(stickerRules.allows);
  }, [
    stickerRules,
    draftTranslateOpen,
    activeSuggestQuery,
    suggestDismissedFor,
    suggestedForQuery,
    mentionOpen,
    emojiOpen,
    suggestedStickers,
  ]);

  const visibleSuggestedGifs = useMemo(() => {
    if (
      !onSendGif ||
      draftTranslateOpen ||
      !activeSuggestQuery ||
      activeSuggestQuery === suggestDismissedFor ||
      suggestedForQuery !== activeSuggestQuery ||
      mentionOpen ||
      emojiOpen
    ) {
      return [];
    }
    return suggestedGifs;
  }, [
    onSendGif,
    draftTranslateOpen,
    activeSuggestQuery,
    suggestDismissedFor,
    suggestedForQuery,
    mentionOpen,
    emojiOpen,
    suggestedGifs,
  ]);

  const handleSendSuggestedSticker = (sticker: StickerItem) => {
    setStickers((prev) => promoteRecentSticker(prev, sticker));
    setDraft("");
    setCursorPos(0);
    setMentionDismissedAt(null);
    setQuickMsgManualOpen(false);
    setQuickMsgDismissedAt(null);
    setCompletedMentions([]);
    setSuggestedStickers([]);
    setSuggestedGifs([]);
    setSuggestedForQuery(null);
    setSuggestDismissedFor(null);
    void onSendSticker?.(sticker);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  const handleSendSuggestedGif = (gif: GifItem) => {
    setGifs((prev) =>
      prev
        ? [
            { ...gif, category: "Gần đây", source: "recent" },
            ...prev.filter((item) => item.url !== gif.url),
          ]
        : prev,
    );
    setDraft("");
    setCursorPos(0);
    setMentionDismissedAt(null);
    setQuickMsgManualOpen(false);
    setQuickMsgDismissedAt(null);
    setCompletedMentions([]);
    setSuggestedStickers([]);
    setSuggestedGifs([]);
    setSuggestedForQuery(null);
    setSuggestDismissedFor(null);
    void onSendGif?.(gif);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  useEffect(() => {
    if (mentionMatch && mentionMatches.length > 0) {
      closeEmojiPicker();
    }
  }, [mentionMatch, mentionMatches.length]);

  useEffect(() => {
    if (!rawMentionMatch) {
      if (mentionDismissedAt !== null) setMentionDismissedAt(null);
      return;
    }
    if (mentionDismissedAt !== null && rawMentionMatch.start !== mentionDismissedAt) {
      setMentionDismissedAt(null);
    }
  }, [rawMentionMatch, mentionDismissedAt]);

  useEffect(() => {
    if (!mentionOpen || !mentionMatch || isLocked) return;
    const startAt = mentionMatch.start;
    const onOutsidePointer = (event: MouseEvent | PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (mentionListboxRef.current?.contains(target)) return;
      if (textareaRef.current?.containsNode(target)) return;
      if (rtfModalTextareaRef.current?.containsNode(target)) return;
      setMentionDismissedAt(startAt);
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        isImeComposingEvent(event)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setMentionDismissedAt(startAt);
    };
    window.addEventListener("pointerdown", onOutsidePointer, true);
    window.addEventListener("mousedown", onOutsidePointer, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onOutsidePointer, true);
      window.removeEventListener("mousedown", onOutsidePointer, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [mentionOpen, mentionMatch, isLocked]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionMatch?.start, mentionMatch?.query, mentionMatches.length]);

  useEffect(() => {
    if (!mentionMatch || mentionMatches.length === 0 || safeMentionIndex < 0) return;
    const activeEl = mentionItemRefs.current[safeMentionIndex];
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [safeMentionIndex, mentionMatch, mentionMatches.length]);

  const syncCursorFromEl = (el: RichTextEditorHandle) => {
    const { start, end } = el.getSelectionRange();
    setCursorPos(start);
    setSelectionRange((prev) => {
      if (prev.start === start && prev.end === end) return prev;
      setRtfSelectionDismissed(false);
      return { start, end };
    });
  };

  const getLiveSelectionRange = (): { start: number; end: number } => {
    const el = getActiveTextareaEl();
    if (el) {
      return el.getSelectionRange();
    }
    return {
      start: Math.min(selectionRange.start, selectionRange.end),
      end: Math.max(selectionRange.start, selectionRange.end),
    };
  };

  const refocusTextareaPreservingSelection = (sel: { start: number; end: number }) => {
    requestAnimationFrame(() => {
      const el = getActiveTextareaEl();
      if (el) {
        el.focus();
        const max = draftRef.current.length;
        el.setSelectionRange(Math.min(sel.start, max), Math.min(sel.end, max));
      }
    });
  };

  const commitRichEdit = useCallback(
    (
      nextText: string,
      nextStyles: TextStyleSpanDto[],
      nextSel: { start: number; end: number },
      opts?: { forceUndoBarrier?: boolean; recordUndo?: boolean; clearPendingTyping?: boolean },
    ) => {
      const prevText = draftRef.current;
      const prevStyles = textStylesRef.current;
      const prevSel = selectionRangeRef.current;

      if (opts?.recordUndo !== false) {
        undoStackRef.current.record(
          {
            text: prevText,
            styles: prevStyles,
            selStart: prevSel.start,
            selEnd: prevSel.end,
          },
          Boolean(opts?.forceUndoBarrier),
        );
        setUndoEpoch((n) => n + 1);
      }

      restoredDraftSeedRef.current = null;
      setLocalDraft(nextText);
      draftRef.current = nextText;
      setTextStyles(nextStyles);
      textStylesRef.current = nextStyles;
      setCompletedMentions((prev) => reconcileCompletedMentions(prev, prevText, nextText));
      setCursorPos(nextSel.start);
      setSelectionRange(nextSel);
      if (nextSel.end <= nextSel.start) {
        setSelectionRect(null);
      }
      if (opts?.clearPendingTyping) {
        setPendingTypingFormat(null);
      }

      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
      if (onDraftChangeRef.current) {
        if (!nextText) {
          onDraftChangeRef.current(nextText, threadKeyRef.current);
        } else {
          const scheduledKey = threadKeyRef.current;
          draftTimerRef.current = window.setTimeout(() => {
            draftTimerRef.current = null;
            onDraftChangeRef.current?.(nextText, scheduledKey);
          }, 700);
        }
      }
      if (nextText.trim().length > 0 && onTypingActivity) {
        const now = Date.now();
        if (now - lastTypingSentRef.current >= 4000) {
          lastTypingSentRef.current = now;
          onTypingActivity();
        }
      }
    },
    [onTypingActivity],
  );

  const handleRichUndo = useCallback(() => {
    if (isLocked) return;
    const prevSel = getLiveSelectionRange();
    const restored = undoStackRef.current.undo({
      text: draftRef.current,
      styles: textStylesRef.current,
      selStart: prevSel.start,
      selEnd: prevSel.end,
    });
    if (!restored) return;
    setUndoEpoch((n) => n + 1);
    commitRichEdit(
      restored.text,
      restored.styles,
      { start: restored.selStart, end: restored.selEnd },
      { recordUndo: false, clearPendingTyping: true },
    );
    refocusTextareaPreservingSelection({ start: restored.selStart, end: restored.selEnd });
  }, [commitRichEdit, isLocked]);

  const handleRichRedo = useCallback(() => {
    if (isLocked) return;
    const prevSel = getLiveSelectionRange();
    const restored = undoStackRef.current.redo({
      text: draftRef.current,
      styles: textStylesRef.current,
      selStart: prevSel.start,
      selEnd: prevSel.end,
    });
    if (!restored) return;
    setUndoEpoch((n) => n + 1);
    commitRichEdit(
      restored.text,
      restored.styles,
      { start: restored.selStart, end: restored.selEnd },
      { recordUndo: false, clearPendingTyping: true },
    );
    refocusTextareaPreservingSelection({ start: restored.selStart, end: restored.selEnd });
  }, [commitRichEdit, isLocked]);

  const canRichUndo = useMemo(() => {
    void undoEpoch;
    return undoStackRef.current.canUndo();
  }, [undoEpoch]);

  const canRichRedo = useMemo(() => {
    void undoEpoch;
    return undoStackRef.current.canRedo();
  }, [undoEpoch]);

  const handleEditorSelectionChange = useCallback(
    (sel: { start: number; end: number }, rect: RichTextSelectionRect | null) => {
      setCursorPos(sel.start);
      setSelectionRect(rect);
      setSelectionRange((prev) => {
        if (prev.start === sel.start && prev.end === sel.end) return prev;
        setRtfSelectionDismissed(false);
        setPendingTypingFormat(null);
        return sel;
      });
    },
    [],
  );

  const getCurrentBaseTypingFormat = (sel: { start: number; end: number }): TypingFormat => {
    if (sel.start === sel.end && pendingTypingFormatRef.current) {
      return { ...pendingTypingFormatRef.current };
    }
    const base = getEditorActiveFormatState(draftRef.current, textStylesRef.current, sel.start, sel.end);
    return typingFormatFromActive(base);
  };

  const applyInlineToggle = (token: InlineStyleToken, overrideSel?: { start: number; end: number }) => {
    if (isLocked) return;
    const text = draftRef.current;
    const sel = overrideSel ?? getLiveSelectionRange();
    if (sel.end > sel.start && text.length > 0) {
      const nextStyles = toggleInlineStyleOnRange(text, textStylesRef.current, sel.start, sel.end, token);
      commitRichEdit(text, nextStyles, sel, { forceUndoBarrier: true, clearPendingTyping: true });
      refocusTextareaPreservingSelection(sel);
      return;
    }
    const nextFmt = getCurrentBaseTypingFormat(sel);
    if (token === "b") nextFmt.bold = !nextFmt.bold;
    if (token === "i") nextFmt.italic = !nextFmt.italic;
    if (token === "u") nextFmt.underline = !nextFmt.underline;
    if (token === "s") nextFmt.strike = !nextFmt.strike;
    setPendingTypingFormat(nextFmt);
    refocusTextareaPreservingSelection(sel);
  };

  const applyTextColor = (hex: string | null, overrideSel?: { start: number; end: number }) => {
    if (isLocked) return;
    const text = draftRef.current;
    setRtfColorOpen(false);
    setRtfMiniColorOpen(false);
    const sel = overrideSel ?? getLiveSelectionRange();
    if (sel.end > sel.start && text.length > 0) {
      const nextStyles = setColorOnRange(text, textStylesRef.current, sel.start, sel.end, hex);
      commitRichEdit(text, nextStyles, sel, { forceUndoBarrier: true, clearPendingTyping: true });
      refocusTextareaPreservingSelection(sel);
      return;
    }
    const nextFmt = getCurrentBaseTypingFormat(sel);
    nextFmt.color = hex;
    setPendingTypingFormat(nextFmt);
    refocusTextareaPreservingSelection(sel);
  };

  const applyFontSize = (px: number | null, overrideSel?: { start: number; end: number }) => {
    if (isLocked) return;
    const text = draftRef.current;
    setRtfSizeOpen(false);
    const sel = overrideSel ?? getLiveSelectionRange();
    if (sel.end > sel.start && text.length > 0) {
      const nextStyles = setFontSizeOnRange(text, textStylesRef.current, sel.start, sel.end, px);
      commitRichEdit(text, nextStyles, sel, { forceUndoBarrier: true, clearPendingTyping: true });
      refocusTextareaPreservingSelection(sel);
      return;
    }
    const nextFmt = getCurrentBaseTypingFormat(sel);
    nextFmt.fontSize = px;
    setPendingTypingFormat(nextFmt);
    refocusTextareaPreservingSelection(sel);
  };

  const applyListToggle = (listToken: ListStyleToken, overrideSel?: { start: number; end: number }) => {
    if (isLocked) return;
    const text = draftRef.current;
    const sel = overrideSel ?? getLiveSelectionRange();
    const nextStyles = toggleListStyleForEditor(text, textStylesRef.current, sel.start, sel.end, listToken);
    commitRichEdit(text, nextStyles, sel, { forceUndoBarrier: true });
    refocusTextareaPreservingSelection(sel);
  };

  const applyIndentDelta = (delta: 1 | -1, overrideSel?: { start: number; end: number }) => {
    if (isLocked) return;
    const text = draftRef.current;
    const sel = overrideSel ?? getLiveSelectionRange();
    const nextStyles = adjustIndentForEditor(text, textStylesRef.current, sel.start, sel.end, delta);
    commitRichEdit(text, nextStyles, sel, { forceUndoBarrier: true });
    refocusTextareaPreservingSelection(sel);
  };

  const applyClearFormatting = (overrideSel?: { start: number; end: number }) => {
    if (isLocked) return;
    const text = draftRef.current;
    setRtfColorOpen(false);
    setRtfSizeOpen(false);
    setRtfMiniColorOpen(false);
    const sel = overrideSel ?? getLiveSelectionRange();
    const nextStyles = clearSelectionOrAllFormatting(text, textStylesRef.current, sel.start, sel.end);
    commitRichEdit(text, nextStyles, sel, { forceUndoBarrier: true });
    setPendingTypingFormat({
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      color: null,
      fontSize: null,
    });
    refocusTextareaPreservingSelection(sel);
  };

  const toggleRtfMarkdown = () => {
    setRtfMdEnabled((prev) => {
      const next = !prev;
      saveRtfMarkdownEnabled(next);
      return next;
    });
  };

  const activeFormat = useMemo(() => {
    const base = getEditorActiveFormatState(draft, textStyles, selectionRange.start, selectionRange.end);
    if (selectionRange.start === selectionRange.end && pendingTypingFormat) {
      return {
        ...base,
        bold: pendingTypingFormat.bold,
        italic: pendingTypingFormat.italic,
        underline: pendingTypingFormat.underline,
        strike: pendingTypingFormat.strike,
        color: pendingTypingFormat.color,
        fontSize: pendingTypingFormat.fontSize,
      };
    }
    return base;
  }, [draft, textStyles, selectionRange.start, selectionRange.end, pendingTypingFormat]);

  const activeFontSizeOption = useMemo(() => {
    if (activeFormat.fontSize === null) {
      return RICH_TEXT_FONT_SIZES.find((o) => o.px === null) ?? RICH_TEXT_FONT_SIZES[1];
    }
    return (
      RICH_TEXT_FONT_SIZES.find((o) => o.wirePx === activeFormat.fontSize) ??
      RICH_TEXT_FONT_SIZES.reduce((best, opt) =>
        Math.abs(opt.wirePx - activeFormat.fontSize!) < Math.abs(best.wirePx - activeFormat.fontSize!)
          ? opt
          : best,
      )
    );
  }, [activeFormat.fontSize]);

  useEffect(() => {
    if (!editorContextMenu) return;
    const onOutsidePointer = (event: MouseEvent | PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && editorContextMenuRef.current?.contains(target)) return;
      setEditorContextMenu(null);
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setEditorContextMenu(null);
      }
    };
    window.addEventListener("pointerdown", onOutsidePointer, true);
    window.addEventListener("mousedown", onOutsidePointer, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onOutsidePointer, true);
      window.removeEventListener("mousedown", onOutsidePointer, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [editorContextMenu]);

  const handleRichKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>,
    mode: "inline" | "modal",
  ) => {
    const composingNow = isComposingRef.current || isImeComposingEvent(e);
    if (composingNow) {
      return;
    }

    if ((e.ctrlKey || e.metaKey) && !e.altKey && !isLocked) {
      const keyLower = e.key.toLowerCase();
      if (!e.shiftKey && (keyLower === "z" || e.code === "KeyZ")) {
        e.preventDefault();
        handleRichUndo();
        return;
      }
      if (
        (!e.shiftKey && (keyLower === "y" || e.code === "KeyY")) ||
        (e.shiftKey && (keyLower === "z" || e.code === "KeyZ"))
      ) {
        e.preventDefault();
        handleRichRedo();
        return;
      }
      if (!e.shiftKey && (keyLower === "b" || e.code === "KeyB")) {
        e.preventDefault();
        applyInlineToggle("b");
        return;
      }
      if (!e.shiftKey && (keyLower === "i" || e.code === "KeyI")) {
        e.preventDefault();
        applyInlineToggle("i");
        return;
      }
      if (!e.shiftKey && (keyLower === "u" || e.code === "KeyU")) {
        e.preventDefault();
        applyInlineToggle("u");
        return;
      }
      if (e.shiftKey && (keyLower === "x" || e.code === "KeyX")) {
        e.preventDefault();
        applyInlineToggle("s");
        return;
      }
      if (e.shiftKey && (e.key === "8" || e.key === "*" || e.code === "Digit8")) {
        e.preventDefault();
        applyListToggle("lst_1");
        return;
      }
      if (e.shiftKey && (e.key === "7" || e.key === "&" || e.code === "Digit7")) {
        e.preventDefault();
        applyListToggle("lst_2");
        return;
      }
      if (mode === "modal" && e.key === "Enter") {
        e.preventDefault();
        void handleSubmit();
        return;
      }
    }

    if (mentionMatches.length > 0 && mentionMatch) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIndex(
          ((safeMentionIndex >= 0 ? safeMentionIndex : 0) + 1) % mentionMatches.length,
        );
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIndex(
          ((safeMentionIndex >= 0 ? safeMentionIndex : 0) - 1 + mentionMatches.length) %
            mentionMatches.length,
        );
        return;
      }
      if (
        e.key === "Tab" ||
        (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey)
      ) {
        e.preventDefault();
        insertMention(mentionMatches[safeMentionIndex] ?? mentionMatches[0]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMentionDismissedAt(mentionMatch.start);
        return;
      }
    }

    if (quickMsgOpen) {
      if (quickMsgMatches.length > 0 && e.key === "ArrowDown") {
        e.preventDefault();
        setQuickMsgIndex(
          ((safeQuickMsgIndex >= 0 ? safeQuickMsgIndex : 0) + 1) % quickMsgMatches.length,
        );
        return;
      }
      if (quickMsgMatches.length > 0 && e.key === "ArrowUp") {
        e.preventDefault();
        setQuickMsgIndex(
          ((safeQuickMsgIndex >= 0 ? safeQuickMsgIndex : 0) - 1 + quickMsgMatches.length) %
            quickMsgMatches.length,
        );
        return;
      }
      if (
        quickMsgMatches.length > 0 &&
        (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey))
      ) {
        e.preventDefault();
        insertQuickMessage(quickMsgMatches[safeQuickMsgIndex] ?? quickMsgMatches[0]);
        return;
      }
      if (
        quickMsgMatches.length === 0 &&
        showBankSlashOption &&
        (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey))
      ) {
        e.preventDefault();
        triggerBankSlashCommand();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setQuickMsgManualOpen(false);
        if (slashMatch) {
          setQuickMsgDismissedAt(slashMatch.startIndex);
        }
        return;
      }
    }

    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (mode === "modal" || activeFormat.listType !== null || activeFormat.indentLevel > 0) {
        e.preventDefault();
        applyIndentDelta(e.shiftKey ? -1 : 1);
        return;
      }
    }

    if (e.key === "Backspace" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const sel = getLiveSelectionRange();
      const bs = handleSmartListBackspace(draftRef.current, textStylesRef.current, sel.start, sel.end);
      if (bs.handled) {
        e.preventDefault();
        commitRichEdit(bs.text, bs.styles, { start: bs.cursor, end: bs.cursor }, { forceUndoBarrier: true });
        refocusTextareaPreservingSelection({ start: bs.cursor, end: bs.cursor });
        return;
      }
    }

    if (e.key === "Escape") {
      if (editorContextMenu) {
        e.preventDefault();
        e.stopPropagation();
        setEditorContextMenu(null);
        return;
      }
      if (mode === "modal") {
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent.stopPropagation();
        if (rtfColorOpen || rtfSizeOpen) {
          setRtfColorOpen(false);
          setRtfSizeOpen(false);
        } else {
          setRtfBarOpen(false);
        }
        return;
      }
      if (showFloatingSelectionBar) {
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent.stopPropagation();
        if (rtfMiniColorOpen) {
          setRtfMiniColorOpen(false);
        } else {
          setRtfSelectionDismissed(true);
        }
        return;
      }
      if (visibleSuggestedStickers.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        setSuggestDismissedFor(activeSuggestQuery);
        return;
      }
      if (draftTranslateOpen) {
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent.stopPropagation();
        resetDraftTranslateState();
        return;
      }
    }

    if (e.key === "Enter") {
      if (mode === "inline") {
        const shouldSubmit = sendOnEnter
          ? !e.shiftKey && !e.ctrlKey && !e.metaKey
          : e.ctrlKey || e.metaKey;
        if (shouldSubmit) {
          e.preventDefault();
          closeEmojiPicker();
          void handleSubmit();
          return;
        }
      }
      e.preventDefault();
      const sel = getLiveSelectionRange();
      const curText = draftRef.current;
      const curStyles = textStylesRef.current;
      const listRes = handleSmartListEnter(curText, curStyles, sel.start, sel.end);
      if (listRes.handled) {
        commitRichEdit(
          listRes.text,
          listRes.styles,
          { start: listRes.cursor, end: listRes.cursor },
          { forceUndoBarrier: true },
        );
        refocusTextareaPreservingSelection({ start: listRes.cursor, end: listRes.cursor });
        return;
      }
      const nextText = `${curText.slice(0, sel.start)}\n${curText.slice(sel.end)}`;
      const nextStyles = adjustStyleSpansForEdit(curText, nextText, curStyles);
      const nextCursor = sel.start + 1;
      commitRichEdit(
        nextText,
        nextStyles,
        { start: nextCursor, end: nextCursor },
        { forceUndoBarrier: true },
      );
      refocusTextareaPreservingSelection({ start: nextCursor, end: nextCursor });
    }
  };

  const showFloatingSelectionBar = Boolean(
    textareaFocused &&
      !rtfSelectionDismissed &&
      !editorContextMenu &&
      !isLocked &&
      !voiceRecorderOpen &&
      !rtfBarOpen &&
      !mentionOpen &&
      !quickMsgOpen &&
      !emojiOpen &&
      !isComposing &&
      !isComposingRef.current &&
      selectionRange.end > selectionRange.start &&
      draft.slice(selectionRange.start, selectionRange.end).trim().length > 0,
  );

  useEffect(() => {
    if (!showFloatingSelectionBar) return;
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !isImeComposingEvent(event)
      ) {
        if (rtfMiniColorOpen) return;
        event.preventDefault();
        event.stopPropagation();
        setRtfMiniColorOpen(false);
        setRtfSelectionDismissed(true);
      }
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [showFloatingSelectionBar, rtfMiniColorOpen]);

  useEffect(() => {
    if (!rtfModalVisible) return;
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !isImeComposingEvent(event)
      ) {
        if (pendingExcelPaste || mentionOpen || quickMsgOpen || rtfColorOpen || rtfSizeOpen) return;
        event.preventDefault();
        event.stopPropagation();
        setRtfBarOpen(false);
      }
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown);
    };
  }, [rtfModalVisible, pendingExcelPaste, mentionOpen, quickMsgOpen, rtfColorOpen, rtfSizeOpen]);

  const triggerBankSlashCommand = () => {
    if (!onOpenBankAccount) return;
    if (slashMatch) {
      const applied = applyQuickMessageSelection(draftRef.current, slashMatch, "");
      setDraft(applied.text);
      setCursorPos(applied.caretPos);
      setSelectionRange({ start: applied.caretPos, end: applied.caretPos });
    }
    setQuickMsgManualOpen(false);
    setQuickMsgDismissedAt(null);
    onOpenBankAccount();
  };

  const insertQuickMessage = (item: QuickMessageItemDto) => {
    const currentDraft = draftRef.current;
    let nextText: string;
    let nextCursor: number;

    if (slashMatch) {
      const applied = applyQuickMessageSelection(currentDraft, slashMatch, item.title);
      nextText = applied.text;
      nextCursor = applied.caretPos;
    } else {
      const input = getActiveTextareaEl();
      const liveSel = input
        ? input.getSelectionRange()
        : {
            start: Math.min(cursorPos, currentDraft.length),
            end: Math.min(cursorPos, currentDraft.length),
          };
      const safeStart = Math.max(0, Math.min(liveSel.start, currentDraft.length));
      const safeEnd = Math.max(safeStart, Math.min(liveSel.end, currentDraft.length));
      nextText = `${currentDraft.slice(0, safeStart)}${item.title}${currentDraft.slice(safeEnd)}`;
      nextCursor = safeStart + item.title.length;
    }

    setDraft(nextText);
    setCursorPos(nextCursor);
    setSelectionRange({ start: nextCursor, end: nextCursor });
    setQuickMsgManualOpen(false);
    setQuickMsgDismissedAt(null);

    const mediaUrl = getQuickMessageImageUrl(item);
    if (mediaUrl && onAddPendingAttachments && onSendAttachment) {
      const capturedThreadKey = threadKeyRef.current;
      void (async () => {
        try {
          const dataUrl = isDataUrl(mediaUrl)
            ? mediaUrl
            : await fetchCachedMediaDataUrl(mediaUrl);
          if (threadKeyRef.current !== capturedThreadKey) return;
          const file = await dataUrlToImageFile(dataUrl, `qm_${item.keyword}`);
          if (threadKeyRef.current !== capturedThreadKey) return;
          attachRawFilesRef.current([file]);
        } catch (err) {
          if (threadKeyRef.current !== capturedThreadKey) return;
          onError(err);
        }
      })();
    }

    requestAnimationFrame(() => {
      const el = getActiveTextareaEl();
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const insertMention = (member: ThreadMemberDto) => {
    if (!mentionMatch) return;
    const currentDraft = draftRef.current;
    let end = Math.max(mentionMatch.start, Math.min(cursorPos, currentDraft.length));
    const tailWord = currentDraft.slice(end).match(/^[\p{L}\p{N}\p{M}_]+/u);
    if (tailWord) {
      end += tailWord[0].length;
    }
    const hasTrailingSpace = end < currentDraft.length && currentDraft[end] === " ";
    const inserted = `@${member.name}${hasTrailingSpace ? "" : " "}`;
    const nextText = `${currentDraft.slice(0, mentionMatch.start)}${inserted}${currentDraft.slice(end)}`;
    const nextCursor = mentionMatch.start + inserted.length + (hasTrailingSpace ? 1 : 0);
    setDraft(nextText);
    setCursorPos(nextCursor);
    setMentionDismissedAt(null);
    setCompletedMentions((prev) => [
      ...prev.filter((span) => span.start !== mentionMatch.start),
      {
        start: mentionMatch.start,
        text: `@${member.name} `,
        userId: member.id,
        isAll: isMentionAllMember(member),
      },
    ]);
    requestAnimationFrame(() => {
      const el = getActiveTextareaEl();
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const attachRawFiles = (files: File[]) => {
    if (!onAddPendingAttachments || !onSendAttachment || files.length === 0) return;
    const staged: PendingAttachment[] = [];
    let firstError: Error | null = null;
    for (const file of files) {
      if (file.size === 0) {
        if (!firstError) {
          firstError = new Error(t("composerAttachmentEmptyError"));
        }
        continue;
      }
      const validation = validateFileAgainstLimits(file.name, file.size, rawFileLimits);
      if (!validation.ok) {
        if (!firstError) {
          firstError =
            validation.reason === "restricted_ext"
              ? new Error(t("composerAttachmentRestrictedExtError", { ext: validation.ext }))
              : new Error(
                  t("composerAttachmentTooLargeDynamicError", {
                    name: file.name,
                    size: formatBytes(file.size),
                    limit: formatFileSizeLimit(validation.maxBytes),
                  }),
                );
        }
        continue;
      }
      const rawName = (file.name || "").trim();
      const hasExt = /\.[A-Za-z0-9]{1,10}$/.test(rawName);
      const fileName = !rawName
        ? `clipboard-${Date.now()}.${extFromMime(file.type)}`
        : !hasExt && file.type.startsWith("image/")
          ? `${rawName}.${extFromMime(file.type)}`
          : rawName;
      const isImage =
        file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(fileName);
      const previewUrl = isImage ? URL.createObjectURL(file) : null;
      staged.push({
        id: `raw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: "raw",
        file,
        fileName,
        sizeBytes: file.size,
        isImage,
        previewUrl,
      });
    }
    if (staged.length > 0) {
      onAddPendingAttachments(staged);
    }
    if (firstError) {
      onError(firstError);
    }
  };

  const attachRawFilesRef = useRef(attachRawFiles);
  attachRawFilesRef.current = attachRawFiles;

  const draftCharCount = draft.length;
  const showLongDraftHint =
    !voiceRecorderOpen && !isLocked && draftCharCount >= LONG_MESSAGE_WARN_UTF16;
  const estimatedLongDraftParts = useMemo(
    () => (showLongDraftHint ? estimateOutgoingMessageParts(draft) : 1),
    [showLongDraftHint, draft],
  );
  const canStageLongDraftAsTxt =
    showLongDraftHint &&
    draftCharCount >= LONG_MESSAGE_TXT_SUGGEST_UTF16 &&
    Boolean(onAddPendingAttachments);

  const handleStageLongDraftAsTxt = useCallback(() => {
    if (!draft.trim() || !onAddPendingAttachments) return;
    const file = new File([draft], buildLongMessageTextFileName(), {
      type: "text/plain;charset=utf-8",
    });
    attachRawFilesRef.current([file]);
    setDraft("");
    setTextStyles([]);
    setPendingTypingFormat(null);
    undoStackRef.current.reset();
    setUndoEpoch((n) => n + 1);
    setCursorPos(0);
    setSelectionRange({ start: 0, end: 0 });
    setCompletedMentions([]);
    setLinkPreview(null);
    setLinkPreviewLoading(false);
    setDismissedLinkUrl(null);
    lastFetchedLinkUrlRef.current = null;
  }, [draft, onAddPendingAttachments, setDraft]);

  const formatExcelPasteModeLabel = (mode: ExcelPasteMode): string => {
    if (mode === "image") return t("excelPasteModeImage");
    if (mode === "xml") return t("excelPasteModeXml");
    return t("excelPasteModeText");
  };

  const showExcelDefaultBanner = (mode: ExcelPasteMode) => {
    if (excelPasteBannerTimerRef.current !== null) {
      window.clearTimeout(excelPasteBannerTimerRef.current);
    }
    setExcelPasteBanner(mode);
    excelPasteBannerTimerRef.current = window.setTimeout(() => {
      excelPasteBannerTimerRef.current = null;
      setExcelPasteBanner(null);
    }, 4500);
  };

  useEffect(() => {
    return () => {
      if (excelPasteBannerTimerRef.current !== null) {
        window.clearTimeout(excelPasteBannerTimerRef.current);
      }
    };
  }, []);

  const applyExcelTablePaste = async (
    payload: ClipboardTablePayload,
    mode: ExcelPasteMode,
    opts?: { fromSavedDefault?: boolean; capturedThreadKey?: string },
  ) => {
    const expectedThreadKey = opts?.capturedThreadKey ?? threadKeyRef.current;
    if (mode === "text") {
      const insertText = payload.plainText;
      if (!insertText) return;
      if (threadKeyRef.current !== expectedThreadKey) return;
      const currentDraft = draftRef.current;
      const currentStyles = textStylesRef.current;
      const liveSel = getLiveSelectionRange();
      const start = Math.max(0, Math.min(liveSel.start, currentDraft.length));
      const end = Math.max(start, Math.min(liveSel.end, currentDraft.length));
      const nextText = `${currentDraft.slice(0, start)}${insertText}${currentDraft.slice(end)}`;
      const nextStyles = adjustStyleSpansForEdit(currentDraft, nextText, currentStyles);
      const nextPos = start + insertText.length;
      commitRichEdit(nextText, nextStyles, { start: nextPos, end: nextPos }, {
        forceUndoBarrier: true,
      });
      requestAnimationFrame(() => getActiveTextareaEl()?.focus());
    } else if (mode === "image") {
      let imgFile = payload.imageFile;
      if (!imgFile) {
        imgFile = await renderTableToPngFile(payload.table);
      }
      if (threadKeyRef.current !== expectedThreadKey) {
        return;
      }
      if (!imgFile) {
        onError(new Error(t("excelPasteRenderImageFailed")));
        return;
      }
      attachRawFilesRef.current([imgFile]);
    } else if (mode === "xml") {
      if (threadKeyRef.current !== expectedThreadKey) return;
      const xmlFile = buildExcelXmlFile(payload.table);
      attachRawFilesRef.current([xmlFile]);
    }
    if (opts?.fromSavedDefault && threadKeyRef.current === expectedThreadKey) {
      showExcelDefaultBanner(mode);
    }
  };

  const handleExcelTablePaste = (payload: ClipboardTablePayload) => {
    if (isLocked) return;
    if (excelPasteDefault !== "ask") {
      void applyExcelTablePaste(payload, excelPasteDefault, { fromSavedDefault: true });
      return;
    }
    closeEmojiPicker();
    setScreenshotMenuOpen(false);
    setActionsMenuOpen(false);
    setPendingExcelPaste(payload);
  };

  const handleExcelTablePasteRef = useRef(handleExcelTablePaste);
  handleExcelTablePasteRef.current = handleExcelTablePaste;

  const handleSelectExcelPasteMode = async (mode: ExcelPasteMode) => {
    const capturedThreadKey = threadKeyRef.current;
    const shouldSaveDefault = excelPasteSaveChecked;
    const payload = pendingExcelPaste ?? (await readClipboardForExcelTable());
    setPendingExcelPaste(null);
    setActionsMenuOpen(false);
    if (threadKeyRef.current !== capturedThreadKey) {
      return;
    }
    if (!payload) {
      onError(new Error(t("excelPasteNoClipboardTable")));
      return;
    }
    await applyExcelTablePaste(payload, mode, { capturedThreadKey });
    if (shouldSaveDefault && threadKeyRef.current === capturedThreadKey) {
      setExcelPasteDefault(mode);
      saveExcelPasteDefault(mode);
    }
  };

  const handleSelectExcelPasteModeRef = useRef(handleSelectExcelPasteMode);
  handleSelectExcelPasteModeRef.current = handleSelectExcelPasteMode;

  const handleToggleExcelSaveDefault = (checked: boolean) => {
    setExcelPasteSaveChecked(checked);
    if (!checked) {
      setExcelPasteDefault("ask");
      saveExcelPasteDefault("ask");
    }
  };

  useEffect(() => {
    if (!globalPasteFallback || isLocked) return;
    const onWindowPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable)
      ) {
        return;
      }
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;

      const excelPayload = inspectClipboardForExcelTable(e.clipboardData);
      if (excelPayload) {
        e.preventDefault();
        handleExcelTablePasteRef.current(excelPayload);
        return;
      }

      const files = extractAttachmentsFromClipboard(e.clipboardData);
      if (files.length > 0) {
        e.preventDefault();
        attachRawFilesRef.current(files);
      }
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [globalPasteFallback, isLocked]);

  const handleAttachClick = async () => {
    if (!onAddPendingAttachments || !onSendAttachment) return;
    if (isTauri()) {
      try {
        const metas = await bridge.pickAttachmentFiles();
        if (!metas || metas.length === 0) return;
        const now = Date.now();
        const staged: PendingAttachment[] = [];
        let firstError: Error | null = null;
        for (let idx = 0; idx < metas.length; idx += 1) {
          const meta = metas[idx];
          if (meta.size_bytes === 0) {
            if (!firstError) {
              firstError = new Error(t("composerAttachmentEmptyError"));
            }
            continue;
          }
          const validation = validateFileAgainstLimits(
            meta.file_name,
            meta.size_bytes,
            effectiveLimits,
          );
          if (!validation.ok) {
            if (!firstError) {
              firstError =
                validation.reason === "restricted_ext"
                  ? new Error(t("composerAttachmentRestrictedExtError", { ext: validation.ext }))
                  : new Error(
                      t("composerAttachmentTooLargeDynamicError", {
                        name: meta.file_name,
                        size: formatBytes(meta.size_bytes),
                        limit: formatFileSizeLimit(validation.maxBytes),
                      }),
                    );
            }
            continue;
          }
          staged.push({
            id: `path-${now}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
            kind: "path" as const,
            path: meta.path,
            fileName: meta.file_name,
            sizeBytes: meta.size_bytes,
            isImage: meta.is_image,
            previewUrl: meta.preview_data_url ?? null,
          });
        }
        if (staged.length > 0) {
          onAddPendingAttachments(staged);
        }
        if (firstError) {
          onError(firstError);
        }
      } catch (err) {
        onError(err);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const [urgency, setUrgency] = useState<0 | 1 | 2>(0);
  const [linkPreview, setLinkPreview] = useState<LinkPreviewDto | null>(null);
  const [linkPreviewLoading, setLinkPreviewLoading] = useState(false);
  const [dismissedLinkUrl, setDismissedLinkUrl] = useState<string | null>(null);
  const lastFetchedLinkUrlRef = useRef<string | null>(null);
  const detectedLinkUrlRef = useRef<string | null>(null);
  const lastTypingSentRef = useRef(0);

  useEffect(() => {
    setUrgency(0);
    setLinkPreview(null);
    setLinkPreviewLoading(false);
    setDismissedLinkUrl(null);
    lastFetchedLinkUrlRef.current = null;
    detectedLinkUrlRef.current = null;
  }, [threadKey]);

  const canParseLink = Boolean(!isLocked && !hasPendingAttachments && !replyTo && onSendLink);
  const detectedLinkUrl = useMemo(() => {
    if (!canParseLink) return "";
    const match = draft.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/i);
    return match ? match[0].replace(/[),.;!?]+$/, "") : "";
  }, [canParseLink, draft]);
  detectedLinkUrlRef.current = detectedLinkUrl || null;

  useEffect(() => {
    if (!detectedLinkUrl) {
      setLinkPreview(null);
      setLinkPreviewLoading(false);
      setDismissedLinkUrl(null);
      lastFetchedLinkUrlRef.current = null;
      return;
    }
    if (detectedLinkUrl === dismissedLinkUrl) {
      setLinkPreview(null);
      setLinkPreviewLoading(false);
      return;
    }
    if (detectedLinkUrl === lastFetchedLinkUrlRef.current) {
      return;
    }
    let cancelled = false;
    let inFlight = false;
    const targetUrl = detectedLinkUrl;
    const timer = window.setTimeout(() => {
      inFlight = true;
      lastFetchedLinkUrlRef.current = targetUrl;
      setLinkPreviewLoading(true);
      void bridge
        .parseLink(targetUrl)
        .then((res) => {
          inFlight = false;
          if (!cancelled) {
            setLinkPreview(res);
          }
        })
        .catch(() => {
          inFlight = false;
          if (!cancelled) {
            setLinkPreview(null);
          }
        })
        .finally(() => {
          inFlight = false;
          if (!cancelled) {
            setLinkPreviewLoading(false);
          }
        });
    }, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (inFlight) {
        if (lastFetchedLinkUrlRef.current === targetUrl) {
          lastFetchedLinkUrlRef.current = null;
        }
        setLinkPreviewLoading(false);
      }
    };
  }, [detectedLinkUrl, dismissedLinkUrl]);

  const handleSubmit = async () => {
    const submitThreadKey = threadKeyRef.current;
    if (hasPendingAttachments && onSendAttachment) {
      const activeUrgency = urgency;
      setRtfBarOpen(false);
      setUrgency(0);
      await sendPendingAttachmentsWithCaption(draft, submitThreadKey, activeUrgency);
      return;
    }

    if (sending) return;
    if (!draft.trim()) return;
    buzzGuardUntilRef.current = Date.now() + 700;
    setSending(true);
    const rawText = draft;
    const rawStyles = textStylesRef.current;
    const activeUrgency = urgency;
    const activePreview = !replyTo ? linkPreview : null;
    const prepared = prepareComposerRichTextSubmit({
      rawText,
      rawStyles,
      completedMentions,
      mentionMembers,
      mentionOptions: { allowAll: mentionMembers.some(isMentionAllMember) },
      convertRetro: emojiStyle === "retro",
      convertMarkdown: rtfMdEnabled,
    });
    const finalText = prepared.text || rawText.trim();
    const outgoingMentions = prepared.mentions;
    const outgoingStyles = prepared.styles;
    setDraft("");
    setTextStyles([]);
    setPendingTypingFormat(null);
    setSelectionRect(null);
    setEditorContextMenu(null);
    undoStackRef.current.reset();
    setUndoEpoch((n) => n + 1);
    setCursorPos(0);
    setSelectionRange({ start: 0, end: 0 });
    setRtfBarOpen(false);
    setRtfColorOpen(false);
    setRtfSizeOpen(false);
    setRtfMiniColorOpen(false);
    setRtfSelectionDismissed(false);
    setMentionDismissedAt(null);
    setQuickMsgManualOpen(false);
    setQuickMsgDismissedAt(null);
    setCompletedMentions([]);
    setDtUndoOriginalDraft(null);
    setDtUndoOriginalMentions([]);
    setUrgency(0);
    setLinkPreview(null);
    setLinkPreviewLoading(false);
    setDismissedLinkUrl(null);
    lastFetchedLinkUrlRef.current = null;
    resetDraftTranslateState();
    try {
      const ok =
        activePreview && onSendLink
          ? await onSendLink(
              finalText,
              activePreview,
              outgoingMentions.length > 0 ? outgoingMentions : undefined,
              activeUrgency || undefined,
              outgoingStyles.length > 0 ? outgoingStyles : undefined,
            )
          : await onSendText(
              finalText,
              outgoingMentions.length > 0 ? outgoingMentions : undefined,
              activeUrgency || undefined,
              outgoingStyles.length > 0 ? outgoingStyles : undefined,
            );
      if (ok === false && threadKeyRef.current === submitThreadKey) {
        setDraft((cur) => (cur ? cur : rawText));
        setTextStyles((cur) => (cur.length > 0 ? cur : rawStyles));
        setUrgency(activeUrgency);
      }
    } catch {
      if (threadKeyRef.current === submitThreadKey) {
        setDraft((cur) => (cur ? cur : rawText));
        setTextStyles((cur) => (cur.length > 0 ? cur : rawStyles));
        setUrgency(activeUrgency);
      }
    } finally {
      setSending(false);
    }
  };

  type UtilityItemKey =
    | "quickMessages"
    | "voice"
    | "rtf"
    | "urgency"
    | "reminder"
    | "poll"
    | "schedule"
    | "contactCard"
    | "bankAccount"
    | "aiCompose"
    | "aiCard";
  const utilityItems: Array<{
    key: UtilityItemKey;
    label: string;
    title?: string;
    onClick: () => void;
    icon: UtilityItemKey;
    disabled?: boolean;
    active?: boolean;
    tone?: "danger" | "warn";
    keepMenuOpen?: boolean;
    preserveSelection?: boolean;
    dataTestId?: string;
    ariaHasPopup?: "listbox" | "menu";
    ariaExpanded?: boolean;
  }> = [];
  if (quickMessagesEnabled && !isLocked) {
    utilityItems.push({
      key: "quickMessages",
      label: t("qmComposerButtonTitle"),
      title: t("qmComposerButtonTitle"),
      onClick: () => {
        closeEmojiPicker();
        setActionsMenuOpen(false);
        setScreenshotMenuOpen(false);
        if (quickMsgOpen) {
          setQuickMsgManualOpen(false);
          if (slashMatch) setQuickMsgDismissedAt(slashMatch.startIndex);
        } else {
          setQuickMsgDismissedAt(null);
          setQuickMsgManualOpen(true);
        }
      },
      icon: "quickMessages",
      disabled: voiceRecorderOpen,
      active: quickMsgOpen,
      preserveSelection: true,
      dataTestId: "composer-quick-msg-btn",
      ariaHasPopup: "listbox",
      ariaExpanded: quickMsgOpen,
    });
  }
  if (onSendVoice && !isLocked) {
    utilityItems.push({
      key: "voice",
      label: t("composerVoiceRecordTitle"),
      title: t("composerVoiceRecordTitle"),
      onClick: () => {
        setActionsMenuOpen(false);
        setScreenshotMenuOpen(false);
        closeEmojiPicker();
        resetDraftTranslateState();
        setVoiceRecorderOpen(true);
      },
      icon: "voice",
      disabled: isLocked || sending || voiceRecorderOpen,
      dataTestId: "composer-voice-btn",
    });
  }
  if (!isLocked) {
    utilityItems.push({
      key: "rtf",
      label: t("rtfToolbarToggleTitle"),
      onClick: () => {
        closeEmojiPicker();
        setRtfColorOpen(false);
        setRtfSizeOpen(false);
        setRtfMiniColorOpen(false);
        if (!rtfBarOpen && textareaRef.current) {
          syncCursorFromEl(textareaRef.current);
        }
        setRtfBarOpen((v) => !v);
      },
      icon: "rtf",
      disabled: voiceRecorderOpen,
      active: rtfBarOpen || textStyles.length > 0,
      preserveSelection: true,
    });
    const urgencyLabel =
      urgency === 2
        ? t("urgencyUrgent")
        : urgency === 1
          ? t("urgencyImportant")
          : t("urgencyNormal");
    utilityItems.push({
      key: "urgency",
      label: `${t("urgencyPickerTitle")}: ${urgencyLabel}`,
      title: `${t("urgencyPickerTitle")}: ${urgencyLabel}`,
      onClick: () => setUrgency((prev) => ((prev + 1) % 3) as 0 | 1 | 2),
      icon: "urgency",
      active: urgency > 0,
      tone: urgency === 2 ? "danger" : urgency === 1 ? "warn" : undefined,
      keepMenuOpen: true,
      preserveSelection: true,
    });
  }
  if (onOpenReminder) {
    utilityItems.push({
      key: "reminder",
      label: t("composerReminderTitle"),
      onClick: onOpenReminder,
      icon: "reminder",
    });
  }
  if (onOpenPoll) {
    utilityItems.push({
      key: "poll",
      label: t("composerPollTitle"),
      onClick: onOpenPoll,
      icon: "poll",
    });
  }
  if (onOpenSchedule) {
    utilityItems.push({
      key: "schedule",
      label: t("composerScheduleTitle"),
      onClick: onOpenSchedule,
      icon: "schedule",
    });
  }
  if (onOpenContactCard) {
    utilityItems.push({
      key: "contactCard",
      label: t("composerContactCardTitle"),
      onClick: onOpenContactCard,
      icon: "contactCard",
    });
  }
  if (onOpenBankAccount && !isLocked) {
    utilityItems.push({
      key: "bankAccount",
      label: t("composerBankAccountTitle"),
      title: t("composerBankAccountTitle"),
      onClick: onOpenBankAccount,
      icon: "bankAccount",
      dataTestId: "composer-bank-account-btn",
    });
  }
  if (onOpenAiCompose && !isLocked) {
    utilityItems.push({
      key: "aiCompose",
      label: lang === "en" ? "AI Styled Message" : lang === "ko" ? "AI 서식 메시지" : "AI soạn tin đẹp",
      title:
        lang === "en"
          ? "Describe and format message with AI"
          : lang === "ko"
            ? "AI로 서식 메시지 작성"
            : "Mô tả để AI soạn & định dạng tin nhắn đẹp",
      onClick: () =>
        onOpenAiCompose((composedText, composedStyles) => {
          restoredDraftSeedRef.current = null;
          setLocalDraft(composedText);
          draftRef.current = composedText;
          setTextStyles(composedStyles);
          textStylesRef.current = composedStyles;
          if (onDraftChangeRef.current) {
            onDraftChangeRef.current(composedText, threadKeyRef.current);
          }
          requestAnimationFrame(() => textareaRef.current?.focus());
        }),
      icon: "aiCompose",
      dataTestId: "composer-ai-compose-btn",
    });
  }
  if (onOpenAiCardStudio && !isLocked) {
    utilityItems.push({
      key: "aiCard",
      label:
        lang === "en"
          ? "Card / Animated GIF"
          : lang === "ko"
            ? "카드 / 움직이는 GIF"
            : "Tạo thiệp / GIF động",
      title:
        lang === "en"
          ? "Create personalized greeting card or GIF"
          : lang === "ko"
            ? "맞춤 카드 또는 GIF 만들기"
            : "Tạo thiệp ảnh hoặc ảnh động GIF tùy biến",
      onClick: onOpenAiCardStudio,
      icon: "aiCard",
      dataTestId: "composer-ai-card-btn",
    });
  }
  const renderUtilityIcon = (icon: UtilityItemKey, size: "menu" | "toolbar") => {
    const cls = size === "menu" ? "h-4 w-4 shrink-0" : "h-5 w-5";
    const iconStyle = size === "menu" ? { color: "var(--accent)" } : undefined;
    switch (icon) {
      case "quickMessages":
        return <MessageSquareText className={cls} style={iconStyle} />;
      case "voice":
        return <Mic className={cls} style={iconStyle} />;
      case "urgency":
        return (
          <AlertTriangle
            className={cls}
            style={
              size === "menu"
                ? {
                    color:
                      urgency === 2
                        ? "var(--danger-text)"
                        : urgency === 1
                          ? "var(--status-warn-text)"
                          : "var(--accent)",
                  }
                : undefined
            }
          />
        );
      case "rtf":
        return (
          <span
            className={
              size === "menu"
                ? "inline-flex h-4 w-4 shrink-0 items-center justify-center text-[11px] font-bold leading-none tracking-tight"
                : "inline-flex h-5 w-5 items-center justify-center text-[13px] font-bold leading-none tracking-tight"
            }
            style={iconStyle}
          >
            Aa
          </span>
        );
      case "reminder":
        return <CalendarClock className={cls} style={iconStyle} />;
      case "contactCard":
        return <Contact className={cls} style={iconStyle} />;
      case "bankAccount":
        return <Landmark className={cls} style={iconStyle} />;
      case "aiCompose":
        return <Sparkles className={cls} style={iconStyle} />;
      case "aiCard":
        return <Wand2 className={cls} style={iconStyle} />;
      case "poll":
        return <BarChart3 className={cls} style={iconStyle} />;
      case "schedule":
        return <Clock className={cls} style={iconStyle} />;
    }
  };
  const hasAttachButton = Boolean(onSendAttachment && onAddPendingAttachments);
  const hasLanShareButton = Boolean(onOpenLanShare && !isLocked);
  const hasAttachDropdown = hasAttachButton && hasLanShareButton;
  const hasScreenshotButton = Boolean(onCaptureScreen);
  const hasDraftTranslateButton = Boolean(draftTranslateConfig);
  const hasExcelPasteMenu = Boolean(onAddPendingAttachments && onSendAttachment);
  const inlineMenuWidth = computeComposerInlineMenuWidth({
    hasAttach: hasAttachButton || hasLanShareButton,
    hasAttachMenu: hasAttachDropdown,
    hasScreenshot: hasScreenshotButton,
    hasDraftTranslate: hasDraftTranslateButton,
    hasUtilitiesButton: utilityItems.length > 0 || hasExcelPasteMenu,
  });
  const baseButtonsMetrics = computeComposerBaseButtonsWidth({
    hasAttach: hasAttachButton,
    hasLanShare: hasLanShareButton,
    hasScreenshot: hasScreenshotButton,
    hasDraftTranslate: hasDraftTranslateButton,
  });

  useEffect(() => {
    setToolbarWrapped((prev) =>
      computeComposerToolbarWrapped(composerWidth, inlineMenuWidth, prev),
    );
  }, [composerWidth, inlineMenuWidth]);

  const { promoted: promotedUtilityItems, overflow: overflowUtilityItems } =
    partitionComposerUtilityItems(
      toolbarWrapped,
      composerWidth,
      baseButtonsMetrics.width,
      baseButtonsMetrics.count,
      utilityItems,
      hasExcelPasteMenu,
    );
  const showSingleOverflowButton =
    overflowUtilityItems.length === 1 && !hasExcelPasteMenu;
  const showPlusMenuButton =
    !showSingleOverflowButton && (overflowUtilityItems.length > 0 || hasExcelPasteMenu);
  const overflowHasUrgency = overflowUtilityItems.some((item) => item.key === "urgency");
  const hasActiveOverflowIndicator = overflowUtilityItems.some((item) => item.active);
  const utilitiesTooltip =
    overflowUtilityItems.length > 0
      ? overflowUtilityItems.map((item) => item.label).join(" · ")
      : t("composerUtilitiesMenuTitle");
  const showSendAction = Boolean(draft.trim()) || hasPendingAttachments || sending;
  const buzzDisabled = !threadKey || showSendAction || isLocked || hasBlockingOverlay ||
    isComposing || voiceRecorderOpen || rtfModalVisible || !!pendingExcelPaste || buzzCooldownSec > 0;
  const showBuzzConfirmation = isCurrentBuzzRequest(buzzRequest, threadKey, onBuzz, buzzDisabled);

  useLayoutEffect(() => {
    if (!buzzRequest) return;
    const dialog = buzzDialogRef.current;
    if (!showBuzzConfirmation || !dialog) {
      setBuzzRequest(null);
      return;
    }
    dialog.showModal();
    buzzCancelRef.current?.focus();
    return () => dialog.close();
  }, [buzzRequest, showBuzzConfirmation]);

  useEffect(() => {
    isComposingRef.current = false;
    setIsComposing(false);
  }, [rtfModalVisible, voiceRecorderOpen, threadKey]);

  const closeBuzzConfirm = () => {
    setBuzzRequest(null);
    requestAnimationFrame(() => {
      if (buzzButtonRef.current && !buzzButtonRef.current.disabled) {
        buzzButtonRef.current.focus();
      } else {
        textareaRef.current?.focus();
      }
    });
  };

  const guardBuzzKey = (e: React.KeyboardEvent) => {
    if (blockBuzzKey(e.nativeEvent)) e.preventDefault();
  };
  const allowBuzzClick = (e: React.MouseEvent<HTMLButtonElement>) =>
    !isComposingRef.current && Date.now() >= buzzGuardUntilRef.current &&
    isBuzzActivation(e.nativeEvent, e.currentTarget === document.activeElement);

  const renderMentionListbox = (positionClass: string) => (
    <div
      ref={mentionListboxRef}
      data-teza-floating-popup="true"
      id={mentionListboxId}
      role="listbox"
      aria-label={t("mentionMembersHeader")}
      className={positionClass}
      style={{ background: "var(--bg-panel-solid)", border: "1px solid var(--border-subtle)" }}
    >
      <div
        className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider"
        style={{ color: "var(--text-secondary)" }}
      >
        {t("mentionMembersHeader")}
      </div>
      {mentionMatches.map((m, idx) => {
        const isAll = isMentionAllMember(m);
        const showRole = Boolean(m.role && m.role !== "Thành viên");
        return (
          <button
            key={m.id || `${m.name}-${idx}`}
            id={`${mentionListboxId}-opt-${idx}`}
            ref={(el) => {
              mentionItemRefs.current[idx] = el;
            }}
            type="button"
            role="option"
            aria-selected={idx === safeMentionIndex}
            onMouseEnter={() => setMentionIndex(idx)}
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              if (isComposingRef.current) {
                isComposingRef.current = false;
                setIsComposing(false);
                getActiveTextareaEl()?.blur();
              }
              insertMention(m);
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition"
            style={{
              background: idx === safeMentionIndex ? "var(--bg-hover)" : "transparent",
            }}
          >
            {isAll ? (
              <div
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <Users className="h-3.5 w-3.5" />
              </div>
            ) : (
              <ThreadAvatar avatar={m.avatar} title={m.name} kind="direct" size="xs" />
            )}
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">
              {isAll ? `@${m.name}` : m.name}
            </span>
            {showRole && (
              <span
                className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                {m.role}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  const renderQuickMsgListbox = (positionClass: string) => (
    <div
      ref={quickMsgListboxRef}
      data-teza-floating-popup="true"
      data-testid="composer-quick-msg-popover"
      id={quickMsgListboxId}
      role="listbox"
      aria-label={t("qmPopoverHeader")}
      className={positionClass}
      style={{
        background: "var(--bg-panel-solid)",
        border: "1px solid var(--border-subtle)",
        color: "var(--text-primary)",
      }}
    >
      <div
        className="flex items-center justify-between gap-2 px-2.5 py-1.5"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        <div
          className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-secondary)" }}
        >
          <MessageSquareText className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
          <span>{t("qmPopoverHeader")}</span>
        </div>
        <span
          className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
          style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
        >
          {t("qmCountBadge", {
            count: quickMessages?.length ?? 0,
            max: MAX_QUICK_MESSAGES,
          })}
        </span>
      </div>

      <div className="max-h-56 overflow-y-auto p-1">
        {quickMsgMatches.length === 0 && !showBankSlashOption ? (
          <div
            className="px-3 py-4 text-center text-xs"
            style={{ color: "var(--text-secondary)" }}
          >
            {slashMatch?.query
              ? t("qmPopoverEmpty", { query: slashMatch.query })
              : t("qmPopoverNoItems")}
          </div>
        ) : (
          <>
            {quickMsgMatches.map((item, idx) => {
              const thumbUrl = getQuickMessageThumbUrl(item);
              const hasMedia = item.media_items.length > 0;
              const isActive = idx === safeQuickMsgIndex;
              return (
                <button
                  key={item.id}
                  id={`${quickMsgListboxId}-opt-${idx}`}
                  ref={(el) => {
                    quickMsgItemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  onMouseEnter={() => setQuickMsgIndex(idx)}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    if (isComposingRef.current) {
                      isComposingRef.current = false;
                      setIsComposing(false);
                      getActiveTextareaEl()?.blur();
                    }
                    insertQuickMessage(item);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition"
                  style={{
                    background: isActive ? "var(--bg-hover)" : "transparent",
                  }}
                >
                  <span
                    className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[11.5px] font-bold"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    /{item.keyword}
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate text-[12.5px]"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {item.title || t("qmPopoverHasImageBadge")}
                  </span>
                  {hasMedia && (
                    <span className="flex shrink-0 items-center gap-1">
                      {thumbUrl ? (
                        <RelayImage
                          src={thumbUrl}
                          alt={item.keyword}
                          referrerPolicy="no-referrer"
                          className="h-6 w-6 rounded object-cover"
                        />
                      ) : (
                        <span
                          className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium"
                          style={{
                            background: "var(--bg-surface)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          <ImageIcon className="h-3 w-3" />
                        </span>
                      )}
                    </span>
                  )}
                </button>
              );
            })}
            {showBankSlashOption && (
              <button
                type="button"
                role="option"
                aria-selected={quickMsgMatches.length === 0}
                data-testid="composer-slash-stk-btn"
                onMouseDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  if (isComposingRef.current) {
                    isComposingRef.current = false;
                    setIsComposing(false);
                    getActiveTextareaEl()?.blur();
                  }
                  triggerBankSlashCommand();
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition hover-menu"
                style={{
                  background: quickMsgMatches.length === 0 ? "var(--bg-hover)" : "transparent",
                  marginTop: quickMsgMatches.length > 0 ? 2 : 0,
                  borderTop: quickMsgMatches.length > 0 ? "1px solid var(--border-subtle)" : undefined,
                }}
              >
                <span
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11.5px] font-bold"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  <Landmark className="h-3 w-3" />
                  /stk
                </span>
                <span
                  className="min-w-0 flex-1 truncate text-[12.5px]"
                  style={{ color: "var(--text-primary)" }}
                >
                  {t("composerBankSlashHint")}
                </span>
              </button>
            )}
          </>
        )}
      </div>

      {onOpenQuickMessagesModal && (
        <div
          className="p-1"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          <button
            type="button"
            data-testid="composer-quick-msg-manage-btn"
            onMouseDown={(e) => {
              if (e.button === 0) e.preventDefault();
            }}
            onClick={() => {
              setQuickMsgManualOpen(false);
              if (slashMatch) setQuickMsgDismissedAt(slashMatch.startIndex);
              onOpenQuickMessagesModal();
            }}
            className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition"
            style={{ color: "var(--accent)" }}
          >
            <Pencil className="h-3.5 w-3.5" />
            <span>{t("qmPopoverManageBtn")}</span>
          </button>
        </div>
      )}
    </div>
  );

  return (
    <footer
      ref={footerRef}
      onKeyDown={(e) => {
        if (
          draftTranslateOpen &&
          !isLocked &&
          !e.defaultPrevented &&
          !isComposingRef.current &&
          !isImeComposingEvent(e) &&
          e.key === "Escape"
        ) {
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopPropagation();
          resetDraftTranslateState();
        }
      }}
      className="@container shrink-0"
      style={{ background: "var(--bg-sidebar)", borderTop: "1px solid var(--border-subtle)" }}
    >
      {threadActiveUploads.length > 0 && (
        <div
          data-testid="composer-upload-progress-strip"
          role="status"
          aria-live="polite"
          className="flex flex-col gap-1.5 px-3 py-2 @[540px]:px-4"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          {threadActiveUploads.map((entry) => {
            const pct = computeUploadPercent(entry);
            const stageLabel =
              entry.stage === "finalizing"
                ? t("uploadProgressFinalizing")
                : t("uploadProgressUploading");
            return (
              <div
                key={entry.upload_id}
                data-testid={`upload-progress-item-${entry.upload_id}`}
                className="flex flex-col gap-1 rounded-xl px-2.5 py-1.5"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Upload className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="truncate font-medium" title={entry.file_name}>
                      {entry.file_name}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-[11px] tabular-nums" style={{ color: "var(--text-secondary)" }}>
                      {stageLabel} · {pct}%
                      {entry.total_bytes > 0 ? (
                        <span className="hidden @[540px]:inline">
                          {" "}
                          ({formatBytes(entry.bytes_sent)} / {formatBytes(entry.total_bytes)})
                        </span>
                      ) : null}
                    </span>
                    {onCancelUpload && (
                      <button
                        type="button"
                        data-testid="upload-progress-cancel-btn"
                        disabled={isLocked}
                        onClick={() => onCancelUpload(entry.upload_id)}
                        title={t("uploadProgressCancelTitle")}
                        aria-label={t("uploadProgressCancelTitle")}
                        className="hover-menu rounded-md p-0.5 transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full"
                  style={{ background: "var(--bg-hover)" }}
                >
                  <div
                    className="h-full rounded-full transition-[width] duration-150"
                    style={{
                      width: `${pct}%`,
                      background: "var(--accent)",
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {replyTo && (() => {
        const replyPreview = describeReplyPreview(replyTo, lang);
        return (
          <div
            data-testid="composer-reply-banner"
            className="flex items-center justify-between gap-2 px-4 py-2 text-[13px]"
            style={{ borderBottom: "1px solid var(--border-subtle)" }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <CornerUpLeft className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <div
                className="flex min-w-0 items-center gap-2 border-l-2 pl-2"
                style={{ borderColor: "var(--accent)" }}
              >
                {replyPreview.thumbUrl && (
                  <RelayImage
                    src={replyPreview.thumbUrl}
                    threadId={replyTo.thread_id}
                    msgId={replyTo.msg_id}
                    alt={replyPreview.text}
                    referrerPolicy="no-referrer"
                    className="h-9 w-9 shrink-0 rounded-md object-cover"
                  />
                )}
                <div className="min-w-0">
                  <div className="font-semibold" style={{ color: "var(--accent)" }}>
                    {t("replyingTo")} {replyTo.sender_name}
                  </div>
                  <div
                    className="flex min-w-0 items-center gap-1"
                    style={{ color: "var(--text-secondary)" }}
                    title={replyPreview.text}
                  >
                    {replyPreview.kind === "file" && (
                      <FileText className="h-3.5 w-3.5 shrink-0 opacity-85" />
                    )}
                    {(replyPreview.kind === "photo" || replyPreview.kind === "gif") &&
                      !replyPreview.thumbUrl && (
                        <ImageIcon className="h-3.5 w-3.5 shrink-0 opacity-85" />
                      )}
                    {replyPreview.kind === "video" && !replyPreview.thumbUrl && (
                      <Video className="h-3.5 w-3.5 shrink-0 opacity-85" />
                    )}
                    {replyPreview.kind === "voice" && (
                      <Mic className="h-3.5 w-3.5 shrink-0 opacity-85" />
                    )}
                    <span className="truncate">{replyPreview.text}</span>
                  </div>
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onCancelReply}
              title={t("cancel")}
              aria-label={t("cancel")}
              className="rounded-lg p-1 hover:opacity-80"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })()}

      {!replyTo && !hasPendingAttachments && (linkPreviewLoading || linkPreview) && (
        <div
          className="flex items-center justify-between gap-2.5 px-4 py-2 text-[12.5px]"
          style={{
            borderBottom: "1px solid var(--border-subtle)",
            background: "var(--bg-sidebar)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {linkPreview?.thumb ? (
              <RelayImage
                src={linkPreview.thumb}
                alt={linkPreview.title || "Link preview"}
                className="h-10 w-10 shrink-0 rounded-lg object-cover"
              />
            ) : (
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                style={{ background: "var(--card-bg)", color: "var(--accent)" }}
              >
                {linkPreviewLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Link2 className="h-4 w-4" />
                )}
              </div>
            )}
            <div className="min-w-0 flex-1">
              {linkPreviewLoading && !linkPreview ? (
                <div style={{ color: "var(--text-secondary)" }}>{t("linkPreviewLoading")}</div>
              ) : linkPreview ? (
                <>
                  <div className="truncate font-semibold" style={{ color: "var(--text-primary)" }}>
                    {linkPreview.title || linkPreview.href}
                  </div>
                  {(linkPreview.desc || linkPreview.src) && (
                    <div className="truncate text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                      {linkPreview.desc || linkPreview.src}
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              const dismissTarget = detectedLinkUrlRef.current || linkPreview?.href || null;
              if (dismissTarget) {
                setDismissedLinkUrl(dismissTarget);
              }
              setLinkPreview(null);
              setLinkPreviewLoading(false);
            }}
            title={t("linkPreviewDismiss")}
            aria-label={t("linkPreviewDismiss")}
            className="rounded-lg p-1 hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {singlePendingAttachment ? (
        <div
          className="flex items-center justify-between gap-3 px-4 py-2"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-3">
            {singlePendingAttachment.isImage && singlePendingAttachment.previewUrl ? (
              <img
                src={singlePendingAttachment.previewUrl}
                alt={singlePendingAttachment.fileName}
                className="h-12 w-12 shrink-0 rounded-lg object-cover"
              />
            ) : (
              <div
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg"
                style={{ background: "var(--bg-surface)" }}
              >
                {singlePendingAttachment.isImage ? (
                  <ImageIcon className="h-5 w-5" style={{ color: "var(--accent)" }} />
                ) : (
                  <FileText className="h-5 w-5" style={{ color: "var(--accent)" }} />
                )}
              </div>
            )}
            <div className="min-w-0 text-xs">
              <div className="flex items-center gap-1.5 font-medium">
                {singlePendingAttachment.isImage ? (
                  <ImageIcon className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                ) : (
                  <FileText className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                )}
                <span className="truncate">{singlePendingAttachment.fileName}</span>
                <span className="shrink-0" style={{ color: "var(--text-secondary)" }}>
                  ({formatBytes(singlePendingAttachment.sizeBytes)})
                </span>
              </div>
              <div style={{ color: "var(--text-secondary)" }}>
                {sendOnEnter
                  ? t("enterToNewlineHint")
                  : t("enterToNewlineHint").replace("Enter", "Ctrl+Enter")}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {canEditDraftImage(singlePendingAttachment) && onEditPendingImage && (
              <button
                type="button"
                onClick={() => onEditPendingImage(singlePendingAttachment.id)}
                title={t("editImageBtn")}
                aria-label={t("editImageBtn")}
                className="hover-surface rounded-lg p-1.5 transition"
                style={{ color: "var(--accent)" }}
              >
                <Pencil className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                onRemovePendingAttachment
                  ? onRemovePendingAttachment(0)
                  : onClearPendingAttachments?.()
              }
              title={t("removeStagedAttachmentTitle")}
              aria-label={t("removeStagedAttachmentTitle")}
              className="rounded-lg p-1 hover:opacity-80"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : hasPendingAttachments ? (
        <div
          className="px-4 py-2"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                {t("stagedAttachmentsCount", { count: pendingAttachments.length })}
              </span>
              <span className="shrink-0 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                ({formatBytes(totalStagedBytes)})
              </span>
              <span
                className="hidden truncate text-[11.5px] sm:inline"
                style={{ color: "var(--text-secondary)" }}
              >
                · {t("stagedAttachmentsCaptionHint")}
              </span>
            </div>
            {onClearPendingAttachments && (
              <button
                type="button"
                onClick={onClearPendingAttachments}
                className="hover-surface shrink-0 rounded-lg px-2 py-1 text-[11.5px] font-medium transition"
                style={{ color: "var(--danger-text)" }}
              >
                {t("clearAllStagedAttachments")}
              </button>
            )}
          </div>
          <div className="mt-2 flex max-h-36 flex-wrap gap-2 overflow-y-auto pr-0.5">
            {pendingAttachments.map((att, idx) => {
              const itemKey =
                att.id ??
                (att.kind === "path"
                  ? `path-${att.path}`
                  : `raw-${att.previewUrl ?? att.fileName}-${idx}`);
              return (
                <div
                  key={itemKey}
                  className="flex max-w-[250px] items-center gap-2 rounded-xl px-2 py-1.5"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {att.isImage && att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt={att.fileName}
                      className="h-10 w-10 shrink-0 rounded-lg object-cover"
                    />
                  ) : (
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                      style={{ background: "var(--bg-hover)" }}
                    >
                      {att.isImage ? (
                        <ImageIcon className="h-4 w-4" style={{ color: "var(--accent)" }} />
                      ) : (
                        <FileText className="h-4 w-4" style={{ color: "var(--accent)" }} />
                      )}
                    </div>
                  )}
                  <div className="min-w-0 flex-1 text-xs">
                    <div className="truncate font-medium" title={att.fileName}>
                      {att.fileName}
                    </div>
                    <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {formatBytes(att.sizeBytes)}
                    </div>
                  </div>
                  {canEditDraftImage(att) && onEditPendingImage && (
                    <button
                      type="button"
                      onClick={() => onEditPendingImage(att.id)}
                      title={t("editImageBtn")}
                      aria-label={t("editImageBtn")}
                      className="hover-menu shrink-0 rounded-md p-1 transition hover:opacity-80"
                      style={{ color: "var(--accent)" }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onRemovePendingAttachment?.(idx)}
                    title={t("removeStagedAttachmentTitle")}
                    aria-label={t("removeStagedAttachmentTitle")}
                    className="hover-menu shrink-0 rounded-md p-1 transition hover:opacity-80"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {showLongDraftHint && (
        <div
          data-testid="composer-long-draft-hint"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11.5px] @[540px]:px-4"
          style={{
            background: "var(--bg-sidebar)",
            borderTop: "1px solid var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          <span className="min-w-0 truncate">
            {estimatedLongDraftParts > 1
              ? t("composerLongDraftAutoSplit", {
                  count: draftCharCount.toLocaleString(),
                  parts: estimatedLongDraftParts,
                })
              : t("composerLongDraftCount", {
                  count: draftCharCount.toLocaleString(),
                })}
          </span>
          {canStageLongDraftAsTxt && (
            <button
              type="button"
              data-testid="composer-send-as-txt-btn"
              onClick={handleStageLongDraftAsTxt}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-90"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <FileText className="h-3 w-3" />
              <span>{t("composerLongDraftSendTxtBtn")}</span>
            </button>
          )}
        </div>
      )}

      {!voiceRecorderOpen && dtUndoOriginalDraft !== null && !draftTranslateOpen && (
        <Suspense fallback={null}>
          <DraftTranslateUndoChip
            visible
            isLocked={isLocked}
            onUndo={handleUndoReplaceDraft}
            onDismiss={() => {
              setDtUndoOriginalDraft(null);
              setDtUndoOriginalMentions([]);
            }}
            labels={draftTranslateLabels}
          />
        </Suspense>
      )}

      {!voiceRecorderOpen && draftTranslateOpen && (
        <Suspense fallback={null}>
          <DraftTranslateBar
            open={draftTranslateOpen}
            sourceText={draft}
            translatedText={dtTranslatedText}
            onTranslatedTextChange={handleDtTranslatedTextChange}
            targetLang={dtTargetLang}
            onTargetLangChange={handleDtTargetLangChange}
            engine={dtEngine}
            onEngineChange={handleDtEngineChange}
            tone={dtTone}
            onToneChange={handleDtToneChange}
            detectedSourceLang={dtDetectedLang}
            translating={dtTranslating}
            sending={sending}
            isOutdated={dtIsOutdated}
            error={dtError}
            hasDeeplKey={dtHasDeeplKey}
            aiEnabled={dtAiEnabled}
            relayEnabled={dtRelayEnabled}
            isLocked={isLocked}
            onRetranslate={() => {
              void runDraftTranslation();
            }}
            onSendTranslated={handleSendTranslated}
            onSendBilingual={handleSendBilingual}
            onReplaceDraft={handleReplaceDraftWithTranslation}
            onClose={resetDraftTranslateState}
            onOpenSettings={
              onOpenTranslateSettings || onOpenAiTranslateSetup || onOpenAiSettings
                ? (target) => {
                    if (target === "ai") {
                      if (!dtRelayEnabled && onOpenAiTranslateSetup) {
                        onOpenAiTranslateSetup();
                      } else {
                        onOpenAiSettings?.();
                      }
                    } else {
                      onOpenTranslateSettings?.();
                    }
                  }
                : undefined
            }
            undoOriginalDraft={dtUndoOriginalDraft}
            onUndoReplaceDraft={handleUndoReplaceDraft}
            onDismissUndo={() => {
              setDtUndoOriginalDraft(null);
              setDtUndoOriginalMentions([]);
            }}
            labels={draftTranslateLabels}
          />
        </Suspense>
      )}

      {rtfModalVisible &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            data-testid="composer-rtf-modal-backdrop"
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ background: "rgba(0, 0, 0, 0.48)", backdropFilter: "blur(3px)" }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                setRtfColorOpen(false);
                setRtfSizeOpen(false);
                setRtfBarOpen(false);
              }
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={t("rtfModalTitle")}
              data-testid="composer-rtf-modal"
              className="teza-anim-pop flex w-[min(760px,calc(100vw-32px))] max-h-[min(86vh,740px)] flex-col overflow-hidden rounded-2xl shadow-2xl"
              style={{
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <div
                className="flex items-center justify-between gap-3 px-4 py-3"
                style={{
                  background: "var(--bg-sidebar)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[13px] font-bold tracking-tight"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    Aa
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold">{t("rtfModalTitle")}</div>
                    {replyTo && (
                      <div
                        className="flex items-center gap-1 truncate text-[11.5px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <CornerUpLeft className="h-3 w-3 shrink-0" style={{ color: "var(--accent)" }} />
                        <span className="truncate">
                          {t("replyingTo")} {replyTo.sender_name}: {describeReplyPreview(replyTo, lang).text}
                        </span>
                      </div>
                    )}
                  </div>
                  {hasPendingAttachments && (
                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                      style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                    >
                      <Paperclip className="h-3 w-3" />
                      {pendingAttachments.length}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-testid="rtf-modal-urgency-btn"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setUrgency((prev) => ((prev + 1) % 3) as 0 | 1 | 2)}
                    title={`${t("urgencyPickerTitle")}: ${
                      urgency === 2
                        ? t("urgencyUrgent")
                        : urgency === 1
                          ? t("urgencyImportant")
                          : t("urgencyNormal")
                    }`}
                    aria-label={t("urgencyPickerTitle")}
                    className="hover-surface inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold transition"
                    style={{
                      color:
                        urgency === 2
                          ? "var(--danger-text)"
                          : urgency === 1
                            ? "var(--status-warn-text)"
                            : "var(--text-secondary)",
                      background:
                        urgency === 2
                          ? "var(--danger-bg)"
                          : urgency === 1
                            ? "rgba(245, 158, 11, 0.16)"
                            : undefined,
                    }}
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {urgency > 0 && (
                      <span>{urgency === 2 ? t("urgencyUrgent") : t("urgencyImportant")}</span>
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="rtf-modal-collapse-icon-btn"
                    onClick={() => {
                      setRtfColorOpen(false);
                      setRtfSizeOpen(false);
                      setRtfBarOpen(false);
                    }}
                    title={t("rtfModalCollapseTitle")}
                    aria-label={t("rtfModalCollapseTitle")}
                    className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Minimize2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div
                role="toolbar"
                aria-label={t("rtfToolbarAriaLabel")}
                data-testid="composer-rtf-toolbar"
                className="relative flex flex-wrap items-center gap-1 px-4 py-2"
                style={{
                  background: "var(--bg-surface)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <button
                  type="button"
                  data-testid="rtf-btn-undo"
                  disabled={!canRichUndo}
                  title={t("rtfUndoTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleRichUndo}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition disabled:cursor-not-allowed disabled:opacity-35"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Undo2 className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  data-testid="rtf-btn-redo"
                  disabled={!canRichRedo}
                  title={t("rtfRedoTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleRichRedo}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition disabled:cursor-not-allowed disabled:opacity-35"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Redo2 className="h-4 w-4" />
                </button>

                <span
                  aria-hidden="true"
                  className="mx-0.5 h-5 w-px"
                  style={{ background: "var(--border-subtle)" }}
                />

                <button
                  type="button"
                  data-testid="rtf-btn-bold"
                  aria-pressed={activeFormat.bold}
                  title={t("rtfBoldTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyInlineToggle("b")}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition"
                  style={{
                    color: activeFormat.bold ? "var(--accent)" : "var(--text-secondary)",
                    background: activeFormat.bold ? "var(--accent-soft)" : undefined,
                  }}
                >
                  <Bold className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  data-testid="rtf-btn-italic"
                  aria-pressed={activeFormat.italic}
                  title={t("rtfItalicTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyInlineToggle("i")}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition"
                  style={{
                    color: activeFormat.italic ? "var(--accent)" : "var(--text-secondary)",
                    background: activeFormat.italic ? "var(--accent-soft)" : undefined,
                  }}
                >
                  <Italic className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  data-testid="rtf-btn-underline"
                  aria-pressed={activeFormat.underline}
                  title={t("rtfUnderlineTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyInlineToggle("u")}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition"
                  style={{
                    color: activeFormat.underline ? "var(--accent)" : "var(--text-secondary)",
                    background: activeFormat.underline ? "var(--accent-soft)" : undefined,
                  }}
                >
                  <Underline className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  data-testid="rtf-btn-strike"
                  aria-pressed={activeFormat.strike}
                  title={t("rtfStrikeTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyInlineToggle("s")}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition"
                  style={{
                    color: activeFormat.strike ? "var(--accent)" : "var(--text-secondary)",
                    background: activeFormat.strike ? "var(--accent-soft)" : undefined,
                  }}
                >
                  <Strikethrough className="h-4 w-4" />
                </button>

                <span
                  aria-hidden="true"
                  className="mx-1 h-4 w-px"
                  style={{ background: "var(--border-subtle)" }}
                />

                <div ref={rtfSizePopoverRef} className="relative">
                  <button
                    type="button"
                    data-testid="rtf-btn-fontsize"
                    aria-haspopup="menu"
                    aria-expanded={rtfSizeOpen}
                    title={t("rtfFontSizeTitle")}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setRtfColorOpen(false);
                      setRtfSizeOpen((v) => !v);
                    }}
                    className="hover-surface inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12.5px] font-medium transition"
                    style={{
                      color:
                        activeFormat.fontSize !== null || rtfSizeOpen
                          ? "var(--accent)"
                          : "var(--text-secondary)",
                      background:
                        activeFormat.fontSize !== null || rtfSizeOpen
                          ? "var(--accent-soft)"
                          : undefined,
                    }}
                  >
                    <span>{t(activeFontSizeOption.labelKey)}</span>
                    <ChevronDown className="h-3.5 w-3.5 opacity-75" />
                  </button>
                  {rtfSizeOpen && (
                    <div
                      role="menu"
                      data-teza-floating-popup="true"
                      className="teza-anim-pop absolute left-0 top-full z-30 mt-1.5 w-36 rounded-xl p-1 shadow-2xl"
                      style={{
                        background: "var(--bg-panel-solid)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {RICH_TEXT_FONT_SIZES.map((opt) => {
                        const isSelected =
                          (opt.px === null && activeFormat.fontSize === null) ||
                          (opt.px !== null && activeFormat.fontSize === opt.px);
                        return (
                          <button
                            key={opt.labelKey}
                            type="button"
                            role="menuitem"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => applyFontSize(opt.px)}
                            className="hover-menu flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition"
                            style={{
                              color: isSelected ? "var(--accent)" : "var(--text-primary)",
                              background: isSelected ? "var(--accent-soft)" : undefined,
                            }}
                          >
                            <span style={{ fontSize: `${Math.min(opt.wirePx, 17)}px` }}>
                              {t(opt.labelKey)}
                            </span>
                            <span
                              className="text-[10px] tabular-nums"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {opt.wirePx}px
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div ref={rtfColorPopoverRef} className="relative">
                  <button
                    type="button"
                    data-testid="rtf-btn-color"
                    aria-haspopup="menu"
                    aria-expanded={rtfColorOpen}
                    title={t("rtfColorTitle")}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setRtfSizeOpen(false);
                      setRtfColorOpen((v) => !v);
                    }}
                    className="hover-surface inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium transition"
                    style={{
                      color:
                        activeFormat.color || rtfColorOpen
                          ? "var(--accent)"
                          : "var(--text-secondary)",
                      background:
                        activeFormat.color || rtfColorOpen ? "var(--accent-soft)" : undefined,
                    }}
                  >
                    <Palette className="h-4 w-4" />
                    <span
                      className="h-3 w-3 rounded-full border"
                      style={{
                        background: activeFormat.color
                          ? `#${activeFormat.color}`
                          : "var(--text-primary)",
                        borderColor: "var(--border-subtle)",
                      }}
                    />
                  </button>
                  {rtfColorOpen && (
                    <div
                      role="menu"
                      data-teza-floating-popup="true"
                      className="teza-anim-pop absolute left-0 top-full z-30 mt-1.5 flex items-center gap-1.5 rounded-xl px-2.5 py-2 shadow-2xl"
                      style={{
                        background: "var(--bg-panel-solid)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      {RICH_TEXT_COLORS.map((swatch) => {
                        const selected = activeFormat.color === swatch.hex;
                        return (
                          <button
                            key={swatch.id}
                            type="button"
                            role="menuitem"
                            title={t(swatch.labelKey)}
                            aria-label={t(swatch.labelKey)}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => applyTextColor(swatch.hex)}
                            className="h-5 w-5 rounded-full transition hover:scale-110"
                            style={{
                              background: swatch.css,
                              boxShadow: selected
                                ? "0 0 0 2px var(--bg-panel-solid), 0 0 0 3.5px var(--accent)"
                                : "inset 0 0 0 1px rgba(255,255,255,0.22)",
                            }}
                          />
                        );
                      })}
                      <button
                        type="button"
                        role="menuitem"
                        title={t("rtfColorReset")}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => applyTextColor(null)}
                        className="hover-menu ml-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("rtfColorReset")}
                      </button>
                    </div>
                  )}
                </div>

                <span
                  aria-hidden="true"
                  className="mx-1 h-4 w-px"
                  style={{ background: "var(--border-subtle)" }}
                />

                <button
                  type="button"
                  data-testid="rtf-btn-bullet-list"
                  aria-pressed={activeFormat.listType === "lst_1"}
                  title={t("rtfBulletListTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyListToggle("lst_1")}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition"
                  style={{
                    color:
                      activeFormat.listType === "lst_1"
                        ? "var(--accent)"
                        : "var(--text-secondary)",
                    background:
                      activeFormat.listType === "lst_1" ? "var(--accent-soft)" : undefined,
                  }}
                >
                  <List className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  data-testid="rtf-btn-ordered-list"
                  aria-pressed={activeFormat.listType === "lst_2"}
                  title={t("rtfOrderedListTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyListToggle("lst_2")}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition"
                  style={{
                    color:
                      activeFormat.listType === "lst_2"
                        ? "var(--accent)"
                        : "var(--text-secondary)",
                    background:
                      activeFormat.listType === "lst_2" ? "var(--accent-soft)" : undefined,
                  }}
                >
                  <ListOrdered className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  data-testid="rtf-btn-indent-dec"
                  disabled={activeFormat.indentLevel <= 0}
                  title={t("rtfIndentDecTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyIndentDelta(-1)}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition disabled:opacity-35"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <IndentDecrease className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  data-testid="rtf-btn-indent-inc"
                  disabled={activeFormat.indentLevel >= 5}
                  title={t("rtfIndentIncTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyIndentDelta(1)}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition disabled:opacity-35"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <IndentIncrease className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  data-testid="rtf-btn-clear"
                  disabled={textStyles.length === 0}
                  title={t("rtfClearFormatTitle")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyClearFormatting()}
                  className="hover-surface flex h-8 w-8 items-center justify-center rounded-lg transition disabled:opacity-35"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <RemoveFormatting className="h-4 w-4" />
                </button>

                <div className="ml-auto flex items-center">
                  <button
                    type="button"
                    data-testid="rtf-btn-md-toggle"
                    aria-pressed={rtfMdEnabled}
                    title={t("rtfMarkdownToggleTitle")}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={toggleRtfMarkdown}
                    className="hover-surface rounded-md px-2.5 py-1 font-mono text-[11.5px] font-bold tracking-tight transition"
                    style={{
                      color: rtfMdEnabled ? "var(--accent)" : "var(--text-secondary)",
                      background: rtfMdEnabled ? "var(--accent-soft)" : "var(--bg-panel-solid)",
                      border: `1px solid ${rtfMdEnabled ? "var(--accent)" : "var(--border-subtle)"}`,
                    }}
                  >
                    MD
                  </button>
                </div>
              </div>

              <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden p-4">
                <div className="relative flex min-h-[300px] flex-1 flex-col">
                  {mentionOpen &&
                    renderMentionListbox(
                      "absolute bottom-2 left-2 z-30 max-h-56 w-72 max-w-[calc(100%-1rem)] overflow-y-auto rounded-2xl p-1.5 shadow-2xl",
                    )}
                  {!mentionOpen &&
                    quickMsgOpen &&
                    renderQuickMsgListbox(
                      "teza-anim-pop absolute bottom-2 left-2 z-30 w-80 max-w-[calc(100%-1rem)] overflow-hidden rounded-2xl shadow-2xl",
                    )}
                  <RichTextWysiwygEditor
                    ref={rtfModalTextareaRef}
                    dataTestId="rtf-modal-textarea"
                    value={draft}
                    styles={textStyles}
                    typingFormat={pendingTypingFormat}
                    disabled={isLocked}
                    autoList
                    liveMarkdown={rtfMdEnabled}
                    ariaExpanded={mentionOpen || quickMsgOpen}
                    ariaControls={
                      mentionOpen
                        ? mentionListboxId
                        : quickMsgOpen
                          ? quickMsgListboxId
                          : undefined
                    }
                    ariaActiveDescendant={
                      mentionOpen
                        ? activeMentionOptionId
                        : quickMsgOpen
                          ? activeQuickMsgOptionId
                          : undefined
                    }
                    ariaLabel={t("rtfModalTitle")}
                    placeholder={
                      hasPendingAttachments
                        ? t("composerCaptionPlaceholder")
                        : t("rtfModalPlaceholder")
                    }
                    onRichChange={(nextText, nextStyles, nextSel, meta) => {
                      commitRichEdit(nextText, nextStyles, nextSel, {
                        forceUndoBarrier: meta?.forceUndoBarrier,
                      });
                    }}
                    onSelectionChange={handleEditorSelectionChange}
                    onPasteFiles={attachRawFiles}
                    onPasteExcelTable={handleExcelTablePaste}
                    onContextFormatMenu={(pos, sel) => {
                      setEditorContextMenu({ x: pos.x, y: pos.y, sel });
                    }}
                    onFocus={() => setTextareaFocused(true)}
                    onCompositionStateChange={(comp) => {
                      isComposingRef.current = comp;
                      setIsComposing(comp);
                    }}
                    onKeyDown={(e) => handleRichKeyDown(e, "modal")}
                    className="min-h-[300px] w-full flex-1 overflow-y-auto rounded-xl px-4 py-3 text-[15px] leading-6 transition"
                    style={
                      {
                        background: "var(--bg-surface)",
                        color: "var(--text-primary)",
                        border: "1px solid var(--border-subtle)",
                        "--teza-rt-pad-x": "16px",
                        "--teza-rt-pad-y": "12px",
                      } as React.CSSProperties
                    }
                  />
                </div>
              </div>

              <div
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                style={{
                  background: "var(--bg-sidebar)",
                  borderTop: "1px solid var(--border-subtle)",
                }}
              >
                <div
                  className="flex min-w-0 items-center gap-2 text-[12px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span className="truncate">{t("rtfModalShortcutHint")}</span>
                  {draft.length > 0 && (
                    <span
                      className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] tabular-nums"
                      style={{ background: "var(--bg-surface)" }}
                    >
                      {draft.length}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    data-testid="rtf-modal-collapse-btn"
                    onClick={() => {
                      setRtfColorOpen(false);
                      setRtfSizeOpen(false);
                      setRtfBarOpen(false);
                    }}
                    className="hover-surface rounded-xl px-3.5 py-2 text-[13px] font-medium transition"
                    style={{
                      color: "var(--text-secondary)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    {t("rtfModalCollapseBtn")}
                  </button>
                  <button
                    type="button"
                    data-testid="rtf-modal-send-btn"
                    disabled={sending || (!draft.trim() && !hasPendingAttachments)}
                    onClick={() => {
                      void handleSubmit();
                    }}
                    className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Send className="h-4 w-4" />
                    <span>{t("composerSendTitle")}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {voiceRecorderOpen && onSendVoice && !isLocked ? (
        <div className="px-3 py-2.5 @[540px]:px-4 @[540px]:py-3">
          <Suspense fallback={null}>
            <VoiceRecorderBar
              onSendVoice={async (res) => {
                await onSendVoice(res);
                setVoiceRecorderOpen(false);
              }}
              onCancel={() => setVoiceRecorderOpen(false)}
              onError={onError}
              labels={voiceRecorderLabels}
              disabled={sending}
              isLocked={isLocked}
              hasBlockingOverlay={hasBlockingOverlay}
            />
          </Suspense>
        </div>
      ) : (
      <div
        data-toolbar-wrapped={toolbarWrapped ? "true" : "false"}
        className={
          toolbarWrapped
            ? "relative flex flex-col gap-1.5 px-3 py-2.5"
            : "relative flex flex-row items-end gap-2 px-4 py-3"
        }
      >
        {showFloatingSelectionBar && (
          <div
            ref={rtfMiniBarRef}
            role="toolbar"
            aria-label={t("rtfSelectionBarAriaLabel")}
            data-testid="composer-rtf-selection-pill"
            data-teza-floating-popup="true"
            onBlur={(e) => {
              const nextTarget = e.relatedTarget as Node | null;
              if (
                (nextTarget && e.currentTarget.contains(nextTarget)) ||
                textareaRef.current?.containsNode(nextTarget)
              ) {
                return;
              }
              setTextareaFocused(false);
              setRtfMiniColorOpen(false);
            }}
            className={
              selectionRect
                ? "teza-anim-pop fixed z-40 flex items-center gap-0.5 rounded-full px-2 py-1 shadow-2xl"
                : "teza-anim-pop absolute bottom-full left-1/2 z-30 mb-2 flex -translate-x-1/2 items-center gap-0.5 rounded-full px-2 py-1 shadow-2xl"
            }
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              ...(selectionRect && typeof window !== "undefined"
                ? {
                    left: `${Math.max(
                      12,
                      Math.min(
                        window.innerWidth - 290,
                        selectionRect.left + selectionRect.width / 2 - 135,
                      ),
                    )}px`,
                    top: `${Math.max(12, selectionRect.top - 46)}px`,
                  }
                : {}),
            }}
          >
            <button
              type="button"
              aria-pressed={activeFormat.bold}
              title={t("rtfBoldTitle")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyInlineToggle("b")}
              className="hover-menu flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold transition"
              style={{
                color: activeFormat.bold ? "var(--accent)" : "var(--text-primary)",
                background: activeFormat.bold ? "var(--accent-soft)" : undefined,
              }}
            >
              B
            </button>
            <button
              type="button"
              aria-pressed={activeFormat.italic}
              title={t("rtfItalicTitle")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyInlineToggle("i")}
              className="hover-menu flex h-7 w-7 items-center justify-center rounded-full text-xs italic font-semibold transition"
              style={{
                color: activeFormat.italic ? "var(--accent)" : "var(--text-primary)",
                background: activeFormat.italic ? "var(--accent-soft)" : undefined,
              }}
            >
              I
            </button>
            <button
              type="button"
              aria-pressed={activeFormat.underline}
              title={t("rtfUnderlineTitle")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyInlineToggle("u")}
              className="hover-menu flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold underline transition"
              style={{
                color: activeFormat.underline ? "var(--accent)" : "var(--text-primary)",
                background: activeFormat.underline ? "var(--accent-soft)" : undefined,
              }}
            >
              U
            </button>
            <button
              type="button"
              aria-pressed={activeFormat.strike}
              title={t("rtfStrikeTitle")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyInlineToggle("s")}
              className="hover-menu flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold line-through transition"
              style={{
                color: activeFormat.strike ? "var(--accent)" : "var(--text-primary)",
                background: activeFormat.strike ? "var(--accent-soft)" : undefined,
              }}
            >
              S
            </button>
            <span
              aria-hidden="true"
              className="mx-0.5 h-4 w-px"
              style={{ background: "var(--border-subtle)" }}
            />
            <div className="relative">
              <button
                type="button"
                aria-expanded={rtfMiniColorOpen}
                title={t("rtfColorTitle")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setRtfMiniColorOpen((v) => !v)}
                className="hover-menu inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium transition"
                style={{
                  color:
                    activeFormat.color || rtfMiniColorOpen
                      ? "var(--accent)"
                      : "var(--text-primary)",
                  background:
                    activeFormat.color || rtfMiniColorOpen ? "var(--accent-soft)" : undefined,
                }}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{
                    background: activeFormat.color
                      ? `#${activeFormat.color}`
                      : "var(--accent)",
                  }}
                />
                <span>{t("rtfColorShort")}</span>
              </button>
              {rtfMiniColorOpen && (
                <div
                  role="menu"
                  className="teza-anim-pop absolute bottom-full left-1/2 z-40 mb-2 flex -translate-x-1/2 items-center gap-1.5 rounded-xl px-2 py-1.5 shadow-2xl"
                  style={{
                    background: "var(--bg-panel-solid)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {RICH_TEXT_COLORS.map((swatch) => (
                    <button
                      key={swatch.id}
                      type="button"
                      role="menuitem"
                      title={t(swatch.labelKey)}
                      aria-label={t(swatch.labelKey)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applyTextColor(swatch.hex)}
                      className="h-5 w-5 rounded-full transition hover:scale-110"
                      style={{
                        background: swatch.css,
                        boxShadow:
                          activeFormat.color === swatch.hex
                            ? "0 0 0 2px var(--bg-panel-solid), 0 0 0 3.5px var(--accent)"
                            : "inset 0 0 0 1px rgba(255,255,255,0.22)",
                      }}
                    />
                  ))}
                  <button
                    type="button"
                    role="menuitem"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => applyTextColor(null)}
                    className="hover-menu rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("rtfColorReset")}
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              title={t("rtfClearFormatTitle")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyClearFormatting()}
              className="hover-menu inline-flex h-7 items-center rounded-full px-2 text-[11.5px] font-medium transition"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("rtfClearShort")}
            </button>
          </div>
        )}

        {(visibleSuggestedStickers.length > 0 || visibleSuggestedGifs.length > 0) && (
          <div
            data-teza-floating-popup="true"
            role="region"
            aria-label={t("stickerSuggestHeader")}
            className="absolute bottom-full left-4 right-4 z-20 mb-2 flex items-center gap-2 rounded-2xl px-2.5 py-1.5 shadow-2xl"
            style={{ background: "var(--bg-panel-solid)", border: "1px solid var(--border-subtle)" }}
          >
            <div
              className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              title={t("stickerSuggestHeader")}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">{t("stickerSuggestHeader")}</span>
            </div>
            <div
              ref={suggestStripRef}
              onWheel={(e) => {
                const el = suggestStripRef.current;
                if (el && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                  el.scrollLeft += e.deltaY;
                }
              }}
              className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5"
            >
              {visibleSuggestedStickers.map((s, idx) => (
                <button
                  key={`sugg-${s.cate_id}-${s.id}-${idx}`}
                  type="button"
                  title={t("stickerSuggestSendTitle")}
                  onMouseDown={(e) => {
                    if (e.button === 0) e.preventDefault();
                  }}
                  onClick={() => handleSendSuggestedSticker(s)}
                  className="hover-surface flex h-14 w-14 shrink-0 items-center justify-center rounded-xl p-1 transition hover:scale-110"
                >
                  <AnimatedSticker
                    sticker={s}
                    size={48}
                    autoPlay={false}
                    maxLoops={3}
                    alt={`Sticker ${s.id}`}
                  />
                </button>
              ))}
              {visibleSuggestedStickers.length > 0 && visibleSuggestedGifs.length > 0 && (
                <span
                  aria-hidden="true"
                  className="mx-0.5 h-8 w-px shrink-0"
                  style={{ background: "var(--border-subtle)" }}
                />
              )}
              {visibleSuggestedGifs.map((g, idx) => {
                const previewUrl = g.preview_url || g.url;
                const isExternal = isExternalGifCdnUrl(previewUrl);
                return (
                  <button
                    key={`sugg-gif-${g.id}-${idx}`}
                    type="button"
                    title={g.title || "GIF"}
                    onMouseDown={(e) => {
                      if (e.button === 0) e.preventDefault();
                    }}
                    onClick={() => handleSendSuggestedGif(g)}
                    className="relative h-14 w-16 shrink-0 overflow-hidden rounded-xl transition hover:scale-105"
                    style={{
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    {isExternal ? (
                      <img
                        src={previewUrl}
                        alt={g.title || "GIF"}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <RelayImage
                        src={previewUrl}
                        alt={g.title || "GIF"}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    )}
                    <span className="pointer-events-none absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 py-px text-[8.5px] font-bold tracking-wider text-white">
                      GIF
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onMouseDown={(e) => {
                if (e.button === 0) e.preventDefault();
              }}
              onClick={() => setSuggestDismissedFor(activeSuggestQuery)}
              title={t("stickerSuggestDismiss")}
              aria-label={t("stickerSuggestDismiss")}
              className="hover-menu shrink-0 rounded-lg p-1.5 transition"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {!rtfModalVisible &&
          mentionOpen &&
          renderMentionListbox(
            "absolute bottom-full left-4 z-30 mb-2 max-h-60 w-72 max-w-[calc(100%-2rem)] overflow-y-auto rounded-2xl p-1.5 shadow-2xl",
          )}

        {!rtfModalVisible &&
          !mentionOpen &&
          quickMsgOpen &&
          renderQuickMsgListbox(
            "teza-anim-pop absolute bottom-full left-4 z-30 mb-2 w-80 max-w-[calc(100%-2rem)] overflow-hidden rounded-2xl shadow-2xl",
          )}

        {emojiOpen && (
          <div
            ref={emojiPickerRef}
            data-teza-floating-popup="true"
            className="teza-anim-pop absolute bottom-full right-3 z-30 mb-2 max-h-[min(430px,calc(100vh-140px))] w-[360px] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-2xl p-3 shadow-2xl @[540px]:right-4"
            style={{ background: "var(--bg-panel-solid)", border: "1px solid var(--border-subtle)" }}
          >
            <div
              className="mb-2 flex items-center justify-between gap-2 pb-2"
              style={{ borderBottom: "1px solid var(--border-subtle)" }}
            >
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setPickerMode("emoji")}
                  className="rounded-lg px-2.5 py-1 text-xs font-semibold transition"
                  style={{
                    background: pickerMode === "emoji" ? "var(--accent-soft)" : "transparent",
                    color: pickerMode === "emoji" ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  Emoji
                </button>
                {onSendSticker && (
                  <button
                    type="button"
                    onClick={() => setPickerMode("sticker")}
                    className="rounded-lg px-2.5 py-1 text-xs font-semibold transition"
                    style={{
                      background: pickerMode === "sticker" ? "var(--accent-soft)" : "transparent",
                      color: pickerMode === "sticker" ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    {t("stickerTabLabel")}
                  </button>
                )}
                {(onSendGif || onSendAttachment) && (
                  <button
                    type="button"
                    data-testid="composer-gif-tab"
                    onClick={() => setPickerMode("gif")}
                    className="rounded-lg px-2.5 py-1 text-xs font-semibold transition"
                    style={{
                      background: pickerMode === "gif" ? "var(--accent-soft)" : "transparent",
                      color: pickerMode === "gif" ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    {t("gifTabLabel")}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={closeEmojiPicker}
                className="hover-menu rounded p-1"
                style={{ color: "var(--text-secondary)" }}
                aria-label={t("closeEmojiPanelLabel")}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {pickerMode === "emoji" ? (
              <>
                <div
                  className="mb-2 flex items-center gap-1.5 rounded-xl px-2.5 py-1.5"
                  style={{ background: "var(--bg-input)", border: "1px solid var(--border-subtle)" }}
                >
                  <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                  <input
                    type="text"
                    value={emojiQuery}
                    onChange={(e) => setEmojiQuery(e.target.value)}
                    placeholder={t("searchEmojiPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                    style={{ color: "var(--text-primary)" }}
                  />
                  {emojiQuery && (
                    <button
                      type="button"
                      onClick={() => setEmojiQuery("")}
                      className="rounded p-0.5 transition hover:opacity-80"
                      style={{ color: "var(--text-secondary)" }}
                      aria-label={t("clearEmojiSearchLabel")}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <div className="mb-1.5 flex items-center gap-1 overflow-x-auto pb-1">
                  <button
                    type="button"
                    title={t("emojiCatRetro")}
                    onClick={() => {
                      setEmojiQuery("");
                      setEmojiTab("retro");
                    }}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition"
                    style={{
                      background: !emojiQuery.trim() && emojiTab === "retro" ? "var(--accent-soft)" : "transparent",
                      color: !emojiQuery.trim() && emojiTab === "retro" ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    <RetroEmoticon id="smile" size={18} animated={false} />
                  </button>
                  <button
                    type="button"
                    title={t("recentUsedLabel")}
                    onClick={() => {
                      setEmojiQuery("");
                      setEmojiTab("recent");
                    }}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-sm transition"
                    style={{
                      background: !emojiQuery.trim() && emojiTab === "recent" ? "var(--accent-soft)" : "transparent",
                      color: !emojiQuery.trim() && emojiTab === "recent" ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    🕒
                  </button>
                  {EMOJI_CATEGORIES.map((cat) => {
                    const active = !emojiQuery.trim() && emojiTab === cat.id;
                    const catLabel = EMOJI_CAT_LABEL_KEYS[cat.id] ? t(EMOJI_CAT_LABEL_KEYS[cat.id]) : cat.label;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        title={catLabel}
                        onClick={() => {
                          setEmojiQuery("");
                          setEmojiTab(cat.id);
                        }}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-sm transition"
                        style={{
                          background: active ? "var(--accent-soft)" : "transparent",
                          color: active ? "var(--accent)" : "var(--text-secondary)",
                        }}
                      >
                        <EmojiGlyph emoji={cat.icon} size={17} animated={false} />
                      </button>
                    );
                  })}
                </div>

                {(() => {
                  const searching = Boolean(emojiQuery.trim());
                  const showRetroInSearch = searching && emojiStyle === "retro";
                  const retroGlyphSet = showRetroInSearch
                    ? new Set(visibleRetroEmoticons.map((r) => r.emoji))
                    : null;
                  const filteredUnicode = retroGlyphSet
                    ? visibleEmojis.filter((e) => !retroGlyphSet.has(e))
                    : visibleEmojis;
                  const showingRetroOnly = !searching && emojiTab === "retro";
                  const totalCount = showingRetroOnly
                    ? visibleRetroEmoticons.length
                    : (showRetroInSearch ? visibleRetroEmoticons.length : 0) + filteredUnicode.length;

                  return (
                    <>
                      <div
                        className="mb-1.5 flex items-center justify-between text-[11px] font-medium"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <span>
                          {searching
                            ? t("searchResultsCount", { count: totalCount })
                            : emojiTab === "retro"
                              ? t("emojiCatRetro")
                              : emojiTab === "recent"
                                ? t("recentUsedLabel")
                                : activeEmojiCategory
                                  ? EMOJI_CAT_LABEL_KEYS[activeEmojiCategory.id]
                                    ? t(EMOJI_CAT_LABEL_KEYS[activeEmojiCategory.id])
                                    : activeEmojiCategory.label
                                  : ""}
                        </span>
                      </div>

                      {totalCount === 0 ? (
                        <div
                          className="flex h-44 items-center justify-center text-center text-xs"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {searching ? t("noEmojiFound") : t("noRecentEmoji")}
                        </div>
                      ) : (
                        <>
                          <div className="grid max-h-56 grid-cols-8 gap-1 overflow-y-auto pr-1">
                            {(showingRetroOnly || showRetroInSearch) &&
                              visibleRetroEmoticons.map((item) => (
                                <button
                                  key={`retro-${item.id}`}
                                  type="button"
                                  title={`${item.label} (${item.primaryShortcut})`}
                                  onClick={() => insertEmojiAtCaret(item.emoji)}
                                  className="hover-menu flex h-8 w-8 items-center justify-center rounded-lg transition hover:scale-110"
                                >
                                  <RetroEmoticon id={item.id} size={23} />
                                </button>
                              ))}
                            {!showingRetroOnly &&
                              filteredUnicode.map((emoji) => (
                                <button
                                  key={emoji}
                                  type="button"
                                  onClick={() => insertEmojiAtCaret(emoji)}
                                  className="hover-menu flex h-8 w-8 items-center justify-center rounded-lg text-base transition hover:scale-110"
                                >
                                  <EmojiGlyph emoji={emoji} size={21} animated={false} />
                                </button>
                              ))}
                          </div>
                          {(showingRetroOnly || showRetroInSearch) && (
                            <div
                              className="mt-1.5 truncate border-t pt-1 text-[10.5px]"
                              style={{
                                borderColor: "var(--border-subtle)",
                                color: "var(--text-muted)",
                              }}
                            >
                              {t("retroShortcutHint")}
                            </div>
                          )}
                        </>
                      )}
                    </>
                  );
                })()}
              </>
            ) : pickerMode === "sticker" ? (
              <>
                <div
                  className="mb-2 flex items-center gap-1.5 rounded-xl px-2.5 py-1.5"
                  style={{ background: "var(--bg-input)", border: "1px solid var(--border-subtle)" }}
                >
                  <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                  <input
                    type="text"
                    value={stickerQuery}
                    onChange={(e) => setStickerQuery(e.target.value)}
                    placeholder={t("searchStickerPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                    style={{ color: "var(--text-primary)" }}
                  />
                  {stickerQuery && (
                    <button
                      type="button"
                      onClick={() => setStickerQuery("")}
                      className="rounded p-0.5 transition hover:opacity-80"
                      style={{ color: "var(--text-secondary)" }}
                      aria-label={t("clearStickerSearchLabel")}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <div className="mb-2 flex flex-wrap gap-1">
                  {STICKER_QUICK_TAGS.map((tag) => {
                    const active = stickerQuery.trim().toLowerCase() === tag.toLowerCase();
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setStickerQuery(active ? "" : tag)}
                        className="rounded-full px-2 py-0.5 text-[11px] font-medium transition"
                        style={{
                          background: active ? "var(--accent-soft)" : "var(--bg-hover)",
                          color: active ? "var(--accent)" : "var(--text-secondary)",
                        }}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>

                {!stickerQuery.trim() && activeStickerPackId === "default" && (
                  <div className="mb-2 flex gap-1 overflow-x-auto pb-0.5">
                    {STICKER_CATEGORY_TABS.map((cat) => {
                      const active = stickerCategory === cat;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setStickerCategory(cat)}
                          className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium transition"
                          style={{
                            background: active ? "var(--accent-soft)" : "transparent",
                            color: active ? "var(--accent)" : "var(--text-secondary)",
                          }}
                        >
                          {t(STICKER_CAT_LABEL_KEYS[cat])}
                        </button>
                      );
                    })}
                  </div>
                )}

                {!stickerQuery.trim() && activeInstalledPack && (
                  <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
                    <span className="truncate text-[11.5px] font-semibold">
                      {activeInstalledPack.category.name}
                    </span>
                    {onOpenStickerStore && (
                      <button
                        type="button"
                        onClick={() => {
                          closeEmojiPicker();
                          onOpenStickerStore(activeInstalledPack.category.id);
                        }}
                        className="shrink-0 text-[11px] font-medium hover:underline"
                        style={{ color: "var(--accent)" }}
                      >
                        {t("stickerViewPackMenu")}
                      </button>
                    )}
                  </div>
                )}

                {(stickerQuery.trim()
                  ? stickersSearching
                  : activeStickerPackId === "default" ? stickersLoading && stickers === null
                    : loadingStickerPack === activeStickerPackId && visibleStickers.length === 0) ? (
                  <div
                    className="flex h-48 items-center justify-center gap-2 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{stickerQuery.trim() ? t("searchingStickers") : t("loadingStickers")}</span>
                  </div>
                ) : visibleStickers.length === 0 ? (
                  <div
                    className="flex h-48 items-center justify-center text-center text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {stickerQuery.trim() ? t("noStickerFound") : t("noStickersAvailable")}
                  </div>
                ) : (
                  <div className="grid max-h-56 grid-cols-4 gap-2 overflow-y-auto pr-1">
                    {visibleStickers.map((s, idx) => (
                      <button
                        key={`${s.cate_id}-${s.id}`}
                        type="button"
                        onClick={() => {
                          setStickers((prev) => promoteRecentSticker(prev, s));
                          closeEmojiPicker();
                          void onSendSticker?.(s);
                        }}
                        className="hover-surface flex items-center justify-center rounded-xl p-1.5 transition hover:scale-105"
                      >
                        <AnimatedSticker
                          sticker={s}
                          priority={idx < STICKER_FIRST_VIEW}
                          size={56}
                          autoPlay={false}
                          maxLoops={3}
                          alt={`Sticker ${s.id}`}
                        />
                      </button>
                    ))}
                  </div>
                )}

                <div
                  data-testid="composer-sticker-pack-rail"
                  className="mt-2 flex items-center gap-1 border-t pt-2"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pb-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setStickerQuery("");
                        setActiveStickerPackId("default");
                      }}
                      title={t("stickerPackRailRecent")}
                      aria-label={t("stickerPackRailRecent")}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition"
                      style={{
                        background:
                          activeStickerPackId === "default" && !stickerQuery.trim()
                            ? "var(--accent-soft)"
                            : "transparent",
                        color:
                          activeStickerPackId === "default" && !stickerQuery.trim()
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                      }}
                    >
                      <Clock className="h-4 w-4" />
                    </button>
                    {installedStickerPacks.filter((p) => !stickerRules.packs.has(p.category.id)).map((pack) => {
                      const active =
                        !stickerQuery.trim() && activeStickerPackId === pack.category.id;
                      const iconSrc =
                        pack.category.icon_url ||
                        pack.category.icon_preview ||
                        pack.stickers.find(stickerRules.allows)?.url ||
                        "";
                      return (
                        <button
                          key={pack.category.id}
                          type="button"
                          onClick={() => {
                            setStickerQuery("");
                            setActiveStickerPackId(pack.category.id);
                          }}
                          title={pack.category.name}
                          aria-label={pack.category.name}
                          className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg p-1 transition"
                          style={{
                            background: active ? "var(--accent-soft)" : "transparent",
                            boxShadow: active ? "inset 0 0 0 1px var(--accent)" : undefined,
                          }}
                        >
                          {iconSrc ? (
                            <RelayImage
                              src={iconSrc}
                              alt={pack.category.name}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="h-6 w-6 object-contain"
                            />
                          ) : (
                            <Sparkles
                              className="h-3.5 w-3.5"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {onOpenStickerStore && (
                    <button
                      type="button"
                      data-testid="composer-open-sticker-store-btn"
                      onClick={() => {
                        closeEmojiPicker();
                        onOpenStickerStore(null);
                      }}
                      title={t("stickerStoreOpenBtnTitle")}
                      aria-label={t("stickerStoreOpenBtnTitle")}
                      className="hover-surface flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition"
                      style={{
                        background: "var(--bg-surface)",
                        color: "var(--accent)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="mb-2 flex items-center gap-1.5">
                  <div
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-xl px-2.5 py-1.5"
                    style={{ background: "var(--bg-input)", border: "1px solid var(--border-subtle)" }}
                  >
                    <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                    <input
                      type="text"
                      data-testid="composer-gif-search"
                      value={gifQuery}
                      onChange={(e) => setGifQuery(e.target.value)}
                      placeholder={t("searchGifPlaceholder")}
                      className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                      style={{ color: "var(--text-primary)" }}
                    />
                    {gifQuery && (
                      <button
                        type="button"
                        onClick={() => setGifQuery("")}
                        className="rounded p-0.5 transition hover:opacity-80"
                        style={{ color: "var(--text-secondary)" }}
                        aria-label={t("clearGifSearchLabel")}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                  {onSendAttachment && visibleGifs.length > 0 && (
                    <button
                      type="button"
                      data-testid="composer-upload-gif-btn"
                      onClick={() => gifFileInputRef.current?.click()}
                      title={t("uploadLocalGifTitle")}
                      className="hover-surface inline-flex shrink-0 items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--accent)",
                      }}
                    >
                      <Upload className="h-3 w-3" />
                      <span>{t("uploadLocalGifBtn")}</span>
                    </button>
                  )}
                </div>

                {Boolean(gifs && gifs.length > 0) && (
                  <div className="mb-2 flex flex-wrap gap-1">
                    {GIF_QUICK_TAGS.map((tag) => {
                      const active = gifQuery.trim().toLowerCase() === tag.toLowerCase();
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => setGifQuery(active ? "" : tag)}
                          className="rounded-full px-2 py-0.5 text-[11px] font-medium transition"
                          style={{
                            background: active ? "var(--accent-soft)" : "var(--bg-hover)",
                            color: active ? "var(--accent)" : "var(--text-secondary)",
                          }}
                        >
                          {tag}
                        </button>
                      );
                    })}
                  </div>
                )}

                {!gifQuery.trim() && Boolean(gifs && gifs.length > 0) && (
                  <div className="mb-2 flex gap-1 overflow-x-auto pb-0.5">
                    {GIF_CATEGORY_TABS.map((cat) => {
                      const active = gifCategory === cat;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setGifCategory(cat)}
                          className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium transition"
                          style={{
                            background: active ? "var(--accent-soft)" : "transparent",
                            color: active ? "var(--accent)" : "var(--text-secondary)",
                          }}
                        >
                          {t(GIF_CAT_LABEL_KEYS[cat])}
                        </button>
                      );
                    })}
                  </div>
                )}

                {(gifQuery.trim() ? gifsSearching : gifsLoading) ? (
                  <div
                    className="flex h-48 items-center justify-center gap-2 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{gifQuery.trim() ? t("searchingGifs") : t("loadingGifs")}</span>
                  </div>
                ) : visibleGifs.length === 0 ? (
                  <div
                    className="flex h-48 flex-col items-center justify-center gap-2.5 px-4 text-center text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <span>{gifQuery.trim() ? t("noGifFound") : t("noGifsAvailable")}</span>
                    {onSendAttachment && (
                      <button
                        type="button"
                        data-testid="composer-upload-gif-btn"
                        onClick={() => gifFileInputRef.current?.click()}
                        title={t("uploadLocalGifTitle")}
                        className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition hover:opacity-90"
                        style={{
                          background: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                      >
                        <Upload className="h-3.5 w-3.5" />
                        <span>{t("uploadLocalGifBtn")}</span>
                      </button>
                    )}
                    <div className="flex flex-wrap items-center justify-center gap-1.5">
                      <button
                        type="button"
                        data-testid="composer-gif-retry-btn"
                        onClick={handleRetryGifs}
                        className="hover-surface inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11.5px] font-medium transition"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>{t("retryShort")}</span>
                      </button>
                      {onSendSticker && (
                        <button
                          type="button"
                          data-testid="composer-gif-switch-stickers-btn"
                          onClick={() => {
                            const carried = gifQuery.trim();
                            if (carried) {
                              setStickerQuery(carried);
                            }
                            setPickerMode("sticker");
                          }}
                          className="hover-surface inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11.5px] font-medium transition"
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--accent)",
                          }}
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>
                            {lang === "en"
                              ? "Switch to Stickers"
                              : lang === "ko"
                                ? "스티커에서 찾기"
                                : "Tìm trong Nhãn dán"}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid="composer-gif-grid"
                    className="grid max-h-60 grid-cols-2 gap-1.5 overflow-y-auto pr-1"
                  >
                    {visibleGifs.map((g, idx) => {
                      const previewUrl = g.preview_url || g.url;
                      const isExternal = isExternalGifCdnUrl(previewUrl);
                      return (
                        <button
                          key={`${g.id}-${idx}`}
                          type="button"
                          title={g.title || "GIF"}
                          onClick={() => {
                            setGifs((prev) =>
                              prev
                                ? [
                                    { ...g, category: "Gần đây", source: "recent" },
                                    ...prev.filter((item) => item.url !== g.url),
                                  ]
                                : prev,
                            );
                            closeEmojiPicker();
                            void onSendGif?.(g);
                          }}
                          className="group/gif relative h-24 overflow-hidden rounded-xl transition hover:scale-[1.02] focus:outline-none"
                          style={{
                            background: "var(--bg-input)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          {isExternal ? (
                            <img
                              src={previewUrl}
                              alt={g.title || "GIF"}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <RelayImage
                              src={previewUrl}
                              alt={g.title || "GIF"}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          )}
                          <span className="pointer-events-none absolute bottom-1 right-1 rounded bg-black/65 px-1.5 py-0.5 text-[9.5px] font-bold tracking-wider text-white">
                            GIF
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {excelPasteBanner && !actionsMenuOpen && !pendingExcelPaste && (
          <div
            data-testid="excel-paste-default-banner"
            className="teza-anim-pop absolute bottom-full left-3 z-20 mb-2 flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs shadow-lg @[540px]:left-4"
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <Table2 className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
            <span>
              {t("excelPasteAppliedDefault", {
                mode: formatExcelPasteModeLabel(excelPasteBanner),
              })}
            </span>
            <button
              type="button"
              onClick={() => {
                setExcelPasteDefault("ask");
                setExcelPasteSaveChecked(false);
                saveExcelPasteDefault("ask");
                setExcelPasteBanner(null);
              }}
              className="rounded-md px-1.5 py-0.5 font-semibold transition hover:underline"
              style={{ color: "var(--accent)" }}
            >
              {t("excelPasteResetDefault")}
            </button>
            <button
              type="button"
              onClick={() => setExcelPasteBanner(null)}
              className="hover-menu rounded p-0.5 opacity-70 hover:opacity-100"
              aria-label={t("close")}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {((actionsMenuOpen && showPlusMenuButton) || (pendingExcelPaste && !isLocked)) &&
          (() => {
            const renderExcelPasteSection = (highlighted: boolean) => (
              <div
                data-testid="composer-excel-paste-section"
                className={`rounded-xl p-2 ${highlighted ? "" : "mt-1"}`}
                style={{
                  background: highlighted ? "var(--accent-soft)" : "var(--bg-surface)",
                  border: highlighted
                    ? "1px solid var(--accent)"
                    : "1px solid var(--border-subtle)",
                }}
              >
                <div className="mb-1.5 flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-semibold">
                    <Table2
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: "var(--accent)" }}
                    />
                    <span className="truncate">
                      {pendingExcelPaste && highlighted
                        ? t("excelPasteDetectedTitle", {
                            rows: pendingExcelPaste.table.rowCount,
                            cols: pendingExcelPaste.table.colCount,
                          })
                        : t("excelPasteMenuTitle")}
                    </span>
                  </div>
                  {highlighted && pendingExcelPaste ? (
                    <button
                      type="button"
                      onClick={() => setPendingExcelPaste(null)}
                      aria-label={t("close")}
                      className="hover-menu shrink-0 rounded-md p-0.5 opacity-75 transition hover:opacity-100"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    !highlighted &&
                    excelPasteDefault !== "ask" && (
                      <span
                        className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{
                          background: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                      >
                        {t("excelPasteDefaultBadge", {
                          mode: formatExcelPasteModeLabel(excelPasteDefault),
                        })}
                      </span>
                    )
                  )}
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      {
                        mode: "image" as const,
                        label: t("excelPasteModeImage"),
                        shortcut: "1",
                        icon: <ImageIcon className="h-3.5 w-3.5 shrink-0" />,
                      },
                      {
                        mode: "text" as const,
                        label: t("excelPasteModeText"),
                        shortcut: "2",
                        icon: <FileText className="h-3.5 w-3.5 shrink-0" />,
                      },
                      {
                        mode: "xml" as const,
                        label: t("excelPasteModeXml"),
                        shortcut: "3",
                        icon: <Table2 className="h-3.5 w-3.5 shrink-0" />,
                      },
                    ] as const
                  ).map((opt) => {
                    const isSaved = excelPasteDefault === opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        role="menuitem"
                        data-testid={`composer-excel-paste-${opt.mode}`}
                        onClick={() => void handleSelectExcelPasteMode(opt.mode)}
                        className="hover-menu flex flex-col items-center justify-center gap-1 rounded-lg px-1.5 py-2 text-[11.5px] font-semibold transition"
                        style={{
                          background: isSaved
                            ? "var(--accent-soft)"
                            : "var(--bg-panel-solid)",
                          border: isSaved
                            ? "1px solid var(--accent)"
                            : "1px solid var(--border-subtle)",
                          color: isSaved ? "var(--accent)" : "var(--text-primary)",
                        }}
                      >
                        <span style={{ color: "var(--accent)" }}>{opt.icon}</span>
                        <span className="truncate leading-tight">
                          {highlighted && pendingExcelPaste
                            ? `${opt.shortcut}. ${opt.label}`
                            : opt.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <label
                  className="mt-2 flex cursor-pointer items-center gap-1.5 text-[11px] select-none"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <input
                    type="checkbox"
                    data-testid="composer-excel-paste-save-default"
                    checked={excelPasteSaveChecked}
                    onChange={(e) => handleToggleExcelSaveDefault(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  <span className="truncate">{t("excelPasteSaveDefault")}</span>
                </label>
              </div>
            );

            return (
              <>
                {actionsMenuOpen && showPlusMenuButton && (
                  <div
                    ref={actionsMenuRef}
                    role="menu"
                    data-teza-floating-popup="true"
                    className={`teza-anim-pop absolute bottom-full z-30 mb-2 max-h-[min(420px,calc(100vh-140px))] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl p-1.5 shadow-2xl ${
                      toolbarWrapped ? "left-3" : "left-4"
                    }`}
                    style={{
                      background: "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {overflowUtilityItems.map((item) => {
                      const activeStyle = item.active
                        ? item.tone === "danger"
                          ? { background: "var(--danger-bg)", color: "var(--danger-text)" }
                          : item.tone === "warn"
                            ? {
                                background: "rgba(245, 158, 11, 0.16)",
                                color: "var(--status-warn-text)",
                              }
                            : { background: "var(--accent-soft)", color: "var(--accent)" }
                        : undefined;
                      const dotColor =
                        item.tone === "danger"
                          ? "var(--danger-text)"
                          : item.tone === "warn"
                            ? "var(--status-warn-text)"
                            : "var(--accent)";
                      return (
                        <button
                          key={item.key}
                          type="button"
                          role="menuitem"
                          disabled={item.disabled}
                          title={item.title ?? item.label}
                          data-testid={`composer-utility-${item.key}`}
                          onMouseDown={item.preserveSelection ? (e) => e.preventDefault() : undefined}
                          onClick={() => {
                            setPendingExcelPaste(null);
                            if (!item.keepMenuOpen) {
                              setActionsMenuOpen(false);
                            }
                            item.onClick();
                          }}
                          className="hover-menu flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45"
                          style={activeStyle}
                        >
                          {renderUtilityIcon(item.icon, "menu")}
                          <span className="min-w-0 flex-1 truncate">{item.label}</span>
                          {item.active && (
                            <span
                              aria-hidden="true"
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              style={{ background: dotColor }}
                            />
                          )}
                        </button>
                      );
                    })}
                    {onAddPendingAttachments &&
                      onSendAttachment &&
                      renderExcelPasteSection(false)}
                  </div>
                )}

                {pendingExcelPaste &&
                  !isLocked &&
                  typeof document !== "undefined" &&
                  createPortal(
                    <div
                      data-testid="composer-excel-paste-backdrop"
                      data-teza-floating-popup="true"
                      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
                      style={{ background: "rgba(0, 0, 0, 0.36)", backdropFilter: "blur(2px)" }}
                      onMouseDown={(e) => {
                        if (e.target === e.currentTarget) {
                          setPendingExcelPaste(null);
                        }
                      }}
                    >
                      <div
                        role="dialog"
                        aria-modal="true"
                        aria-label={t("excelPasteDetectedTitle", {
                          rows: pendingExcelPaste.table.rowCount,
                          cols: pendingExcelPaste.table.colCount,
                        })}
                        data-testid="composer-excel-paste-modal"
                        className="teza-anim-pop w-[min(360px,calc(100vw-32px))] rounded-2xl p-2 shadow-2xl"
                        style={{
                          background: "var(--bg-panel-solid)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                        onMouseDown={(e) => e.stopPropagation()}
                      >
                        {renderExcelPasteSection(true)}
                      </div>
                    </div>,
                    document.body,
                  )}
              </>
            );
          })()}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length > 0) {
              attachRawFiles(files);
            }
          }}
        />
        <input
          ref={gifFileInputRef}
          type="file"
          accept="image/gif,.gif"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) {
              handleSendLocalGifFile(file);
            }
          }}
        />
        <div
          className={
            toolbarWrapped
              ? "flex flex-nowrap items-center gap-1"
              : "flex shrink-0 flex-nowrap items-center gap-1"
          }
        >
          {hasAttachDropdown && !toolbarWrapped ? (
            <div className="relative">
              <button
                ref={attachButtonRef}
                type="button"
                data-testid="composer-attach-btn"
                aria-haspopup="menu"
                aria-expanded={attachMenuOpen}
                disabled={isLocked || voiceRecorderOpen}
                onClick={() => {
                  setActionsMenuOpen(false);
                  setScreenshotMenuOpen(false);
                  closeEmojiPicker();
                  setAttachMenuOpen((v) => !v);
                }}
                title={`${t("composerAttachMenuLabel")} / ${t("composerLanShareTitle")}`}
                aria-label={`${t("composerAttachMenuLabel")} / ${t("composerLanShareTitle")}`}
                className="hover-surface relative inline-flex items-center gap-0.5 rounded-lg px-2 py-2 transition disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  color: attachMenuOpen ? "var(--accent)" : "var(--text-secondary)",
                  background: attachMenuOpen ? "var(--accent-soft)" : undefined,
                }}
              >
                <Paperclip className="h-[19px] w-[19px]" />
                <ChevronDown
                  className={`h-3 w-3 opacity-75 transition-transform duration-150 ${
                    attachMenuOpen ? "rotate-180" : ""
                  }`}
                />
                {peerOnSameLan && (
                  <span
                    aria-hidden="true"
                    className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-emerald-400"
                  />
                )}
              </button>

              {attachMenuOpen && (
                <div
                  ref={attachMenuRef}
                  role="menu"
                  data-teza-floating-popup="true"
                  data-testid="composer-attach-menu"
                  className="teza-anim-pop absolute bottom-full left-0 z-30 mb-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl p-1.5 shadow-2xl"
                  style={{
                    background: "var(--bg-panel-solid)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="composer-attach-menu-zalo"
                    onClick={() => {
                      setAttachMenuOpen(false);
                      void handleAttachClick();
                    }}
                    className="hover-menu flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition"
                  >
                    <Paperclip className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="min-w-0 flex-1 truncate">{t("composerAttachMenuLabel")}</span>
                    <span
                      className="shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      ≤ {formatFileSizeLimit(effectiveLimits.max_bytes)}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="composer-attach-menu-lan"
                    onClick={() => {
                      setAttachMenuOpen(false);
                      onOpenLanShare?.();
                    }}
                    className="hover-menu flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition"
                  >
                    <Wifi className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="min-w-0 flex-1 truncate">{t("composerLanShareTitle")}</span>
                    {peerOnSameLan && (
                      <span
                        className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{
                          background: "rgba(16, 185, 129, 0.14)",
                          color: "var(--status-success-text, #34d399)",
                        }}
                      >
                        {t("lanSharePeerSameLanBadge")}
                      </span>
                    )}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              {hasAttachButton && (
                <button
                  type="button"
                  data-testid="composer-attach-btn"
                  disabled={isLocked || voiceRecorderOpen}
                  onClick={() => {
                    setActionsMenuOpen(false);
                    setAttachMenuOpen(false);
                    setScreenshotMenuOpen(false);
                    closeEmojiPicker();
                    void handleAttachClick();
                  }}
                  title={t("composerAttachTitleDynamic", {
                    limit: formatFileSizeLimit(effectiveLimits.max_bytes),
                  })}
                  aria-label={t("composerAttachMenuLabel")}
                  className="hover-surface rounded-lg p-2 transition disabled:cursor-not-allowed disabled:opacity-45"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Paperclip className="h-5 w-5" />
                </button>
              )}
              {hasLanShareButton && (
                <button
                  type="button"
                  data-testid="composer-lan-share-btn"
                  disabled={isLocked || voiceRecorderOpen}
                  onClick={() => {
                    setActionsMenuOpen(false);
                    setAttachMenuOpen(false);
                    setScreenshotMenuOpen(false);
                    closeEmojiPicker();
                    onOpenLanShare?.();
                  }}
                  title={
                    peerOnSameLan
                      ? `${t("composerLanShareTitle")} (${t("lanSharePeerSameLanBadge")})`
                      : t("composerLanShareTitle")
                  }
                  aria-label={t("composerLanShareTitle")}
                  className="hover-surface relative rounded-lg p-2 transition disabled:cursor-not-allowed disabled:opacity-45"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Wifi className="h-5 w-5" />
                  {peerOnSameLan && (
                    <span
                      aria-hidden="true"
                      className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-emerald-400"
                    />
                  )}
                </button>
              )}
            </>
          )}

          {onCaptureScreen && (
            <div className="relative">
              <button
                ref={screenshotButtonRef}
                type="button"
                data-testid="composer-screenshot-btn"
                aria-haspopup="menu"
                aria-expanded={screenshotMenuOpen}
                disabled={capturingScreen || sending || isLocked}
                onClick={() => {
                  setActionsMenuOpen(false);
                  setAttachMenuOpen(false);
                  closeEmojiPicker();
                  setScreenshotMenuOpen((v) => !v);
                }}
                title={t("composerScreenshotTitle")}
                aria-label={t("composerScreenshotTitle")}
                className="hover-surface inline-flex items-center gap-0.5 rounded-lg px-2 py-2 transition disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                  color: screenshotMenuOpen ? "var(--accent)" : "var(--text-secondary)",
                  background: screenshotMenuOpen ? "var(--accent-soft)" : undefined,
                }}
              >
                {capturingScreen ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <>
                    <Scissors className="h-[19px] w-[19px]" />
                    <ChevronDown
                      className={`h-3 w-3 opacity-75 transition-transform duration-150 ${
                        screenshotMenuOpen ? "rotate-180" : ""
                      }`}
                    />
                  </>
                )}
              </button>

              {screenshotMenuOpen && !capturingScreen && (
                <div
                  ref={screenshotMenuRef}
                  role="menu"
                  data-teza-floating-popup="true"
                  data-testid="composer-screenshot-menu"
                  className="teza-anim-pop absolute bottom-full left-0 z-30 mb-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl p-1.5 shadow-2xl"
                  style={{
                    background: "var(--bg-panel-solid)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="composer-screenshot-hide-window"
                    onClick={() => {
                      setScreenshotMenuOpen(false);
                      onCaptureScreen({ hideWindow: true });
                    }}
                    className="hover-menu flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition"
                  >
                    <EyeOff className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                    <span className="min-w-0 flex-1 truncate">
                      {t("screenshotMenuHideWindow")}
                    </span>
                    {captureHideHotkey && (
                      <kbd
                        className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-medium"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {captureHideHotkey}
                      </kbd>
                    )}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="composer-screenshot-include-window"
                    onClick={() => {
                      setScreenshotMenuOpen(false);
                      onCaptureScreen({ hideWindow: false });
                    }}
                    className="hover-menu flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition"
                  >
                    <Monitor className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                    <span className="min-w-0 flex-1 truncate">
                      {t("screenshotMenuIncludeWindow")}
                    </span>
                    {captureIncludeHotkey && (
                      <kbd
                        className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-medium"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {captureIncludeHotkey}
                      </kbd>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}

          {hasDraftTranslateButton && (
            <button
              type="button"
              data-testid="composer-draft-translate-btn"
              aria-pressed={draftTranslateOpen}
              disabled={isLocked || voiceRecorderOpen}
              onClick={handleToggleDraftTranslate}
              title={t("composerDraftTranslateTitle")}
              aria-label={t("composerDraftTranslateTitle")}
              className="hover-surface rounded-lg p-2 transition disabled:cursor-not-allowed disabled:opacity-45"
              style={{
                color: draftTranslateOpen ? "var(--accent)" : "var(--text-secondary)",
                background: draftTranslateOpen ? "var(--accent-soft)" : undefined,
              }}
            >
              <Languages className="h-5 w-5" />
            </button>
          )}

          {promotedUtilityItems.map((item) => {
            const activeColor =
              item.tone === "danger"
                ? "var(--danger-text)"
                : item.tone === "warn"
                  ? "var(--status-warn-text)"
                  : "var(--accent)";
            const activeBg =
              item.tone === "danger"
                ? "var(--danger-bg)"
                : item.tone === "warn"
                  ? "rgba(245, 158, 11, 0.16)"
                  : "var(--accent-soft)";
            return (
              <button
                key={item.key}
                ref={item.key === "quickMessages" ? quickMsgButtonRef : undefined}
                type="button"
                disabled={item.disabled}
                data-testid={item.dataTestId ?? `composer-utility-${item.key}`}
                aria-haspopup={item.ariaHasPopup}
                aria-expanded={item.ariaExpanded}
                onMouseDown={item.preserveSelection ? (e) => e.preventDefault() : undefined}
                onClick={() => {
                  setActionsMenuOpen(false);
                  setScreenshotMenuOpen(false);
                  closeEmojiPicker();
                  item.onClick();
                }}
                title={item.title ?? item.label}
                aria-label={item.label}
                className="hover-surface relative shrink-0 rounded-lg p-2 transition disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  color: item.active ? activeColor : "var(--text-secondary)",
                  background: item.active ? activeBg : undefined,
                }}
              >
                {renderUtilityIcon(item.icon, "toolbar")}
              </button>
            );
          })}

          {showSingleOverflowButton && (
            <button
              ref={overflowUtilityItems[0].key === "quickMessages" ? quickMsgButtonRef : undefined}
              type="button"
              disabled={overflowUtilityItems[0].disabled}
              data-testid={
                overflowUtilityItems[0].dataTestId ??
                `composer-utility-${overflowUtilityItems[0].key}`
              }
              aria-haspopup={overflowUtilityItems[0].ariaHasPopup}
              aria-expanded={overflowUtilityItems[0].ariaExpanded}
              onMouseDown={
                overflowUtilityItems[0].preserveSelection ? (e) => e.preventDefault() : undefined
              }
              onClick={() => {
                setActionsMenuOpen(false);
                setScreenshotMenuOpen(false);
                closeEmojiPicker();
                overflowUtilityItems[0].onClick();
              }}
              title={overflowUtilityItems[0].title ?? overflowUtilityItems[0].label}
              aria-label={overflowUtilityItems[0].label}
              className="hover-surface relative shrink-0 rounded-lg p-2 transition disabled:cursor-not-allowed disabled:opacity-45"
              style={{
                color: overflowUtilityItems[0].active ? "var(--accent)" : "var(--text-secondary)",
                background: overflowUtilityItems[0].active ? "var(--accent-soft)" : undefined,
              }}
            >
              {renderUtilityIcon(overflowUtilityItems[0].icon, "toolbar")}
            </button>
          )}

          {showPlusMenuButton && (
            <button
              ref={actionsButtonRef}
              type="button"
              data-testid="composer-utilities-btn"
              aria-haspopup="menu"
              aria-expanded={actionsMenuOpen}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                closeEmojiPicker();
                setScreenshotMenuOpen(false);
                setPendingExcelPaste(null);
                setActionsMenuOpen((v) => !v);
              }}
              title={utilitiesTooltip}
              aria-label={t("composerUtilitiesMenuTitle")}
              className="hover-surface relative shrink-0 rounded-lg p-2 transition"
              style={{
                color:
                  actionsMenuOpen || hasActiveOverflowIndicator
                    ? overflowHasUrgency && urgency === 2 && !actionsMenuOpen
                      ? "var(--danger-text)"
                      : overflowHasUrgency && urgency === 1 && !actionsMenuOpen
                        ? "var(--status-warn-text)"
                        : "var(--accent)"
                    : "var(--text-secondary)",
                background: actionsMenuOpen ? "var(--accent-soft)" : undefined,
              }}
            >
              <Plus
                className={`h-5 w-5 transition-transform duration-150 ${
                  actionsMenuOpen ? "rotate-45" : ""
                }`}
              />
              {hasActiveOverflowIndicator && !actionsMenuOpen && (
                <span
                  aria-hidden="true"
                  className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full"
                  style={{
                    background:
                      overflowHasUrgency && urgency === 2
                        ? "var(--danger-text)"
                        : overflowHasUrgency && urgency === 1
                          ? "var(--status-warn-text)"
                          : "var(--accent)",
                  }}
                />
              )}
            </button>
          )}
        </div>

        <div className="flex min-w-0 flex-1 items-end gap-1.5">
          <RichTextWysiwygEditor
            ref={textareaRef}
            dataTestId="composer-inline-editor"
            value={draft}
            styles={textStyles}
            typingFormat={pendingTypingFormat}
            disabled={isLocked}
            autoList
            liveMarkdown={rtfMdEnabled}
            ariaExpanded={mentionOpen || quickMsgOpen}
            ariaControls={
              mentionOpen
                ? mentionListboxId
                : quickMsgOpen
                  ? quickMsgListboxId
                  : undefined
            }
            ariaActiveDescendant={
              mentionOpen
                ? activeMentionOptionId
                : quickMsgOpen
                  ? activeQuickMsgOptionId
                  : undefined
            }
            placeholder={
              hasPendingAttachments
                ? t("composerCaptionPlaceholder")
                : placeholder || t("composerPlaceholder")
            }
            onRichChange={(nextText, nextStyles, nextSel, meta) => {
              commitRichEdit(nextText, nextStyles, nextSel, {
                forceUndoBarrier: meta?.forceUndoBarrier,
              });
            }}
            onSelectionChange={handleEditorSelectionChange}
            onPasteFiles={attachRawFiles}
                    onPasteExcelTable={handleExcelTablePaste}
            onContextFormatMenu={(pos, sel) => {
              setEditorContextMenu({ x: pos.x, y: pos.y, sel });
            }}
            onFocus={() => setTextareaFocused(true)}
            onBlur={(e) => {
              if (
                rtfMiniBarRef.current?.contains(e.relatedTarget as Node | null) ||
                editorContextMenuRef.current?.contains(e.relatedTarget as Node | null)
              ) {
                return;
              }
              setTextareaFocused(false);
              setRtfMiniColorOpen(false);
            }}
            onCompositionStateChange={(comp) => {
              isComposingRef.current = comp;
              setIsComposing(comp);
            }}
            onKeyDown={(e) => handleRichKeyDown(e, "inline")}
            className="min-h-[40px] max-h-[140px] min-w-0 flex-1 overflow-y-auto rounded-xl px-3.5 py-2 text-[15px] leading-6"
            style={
              {
                background: "var(--bg-surface)",
                color: "var(--text-primary)",
                "--teza-rt-pad-x": "14px",
                "--teza-rt-pad-y": "8px",
              } as React.CSSProperties
            }
          />

          <div className="flex shrink-0 flex-col justify-end self-stretch">
            <button
              ref={emojiButtonRef}
              type="button"
              onClick={() => {
                setActionsMenuOpen(false);
                setScreenshotMenuOpen(false);
                setPendingExcelPaste(null);
                if (emojiOpen) {
                  closeEmojiPicker();
                } else {
                  if (mentionMatch) {
                    setMentionDismissedAt(mentionMatch.start);
                  }
                  setEmojiOpen(true);
                }
              }}
              title={t("composerEmojiTitle")}
              className="hover-surface flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition"
              style={{ color: emojiOpen ? "var(--accent)" : "var(--text-secondary)" }}
            >
              <Smile className="h-5 w-5" />
            </button>
          </div>

          {showSendAction ? (
            <button
              key={`send:${threadKey}`}
              type="button"
              onClick={() => {
                closeEmojiPicker();
                void handleSubmit();
              }}
              disabled={sending || (!draft.trim() && !hasPendingAttachments)}
              title={t("composerSendTitle")}
              className="tf-btn flex h-9 w-9 shrink-0 items-center justify-center rounded-xl disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
            </button>
          ) : onBuzz ? (
            <button
              ref={buzzButtonRef}
              key={`buzz:${threadKey}`}
              type="button"
              data-testid="composer-buzz"
              aria-haspopup="dialog"
              aria-label={t("composerBuzzTitle")}
              disabled={buzzDisabled}
              onKeyDown={guardBuzzKey}
              onKeyUp={guardBuzzKey}
              onClick={(e) => {
                if (!threadKey || buzzDisabled || buzzRequest || !allowBuzzClick(e)) return;
                setActionsMenuOpen(false);
                closeEmojiPicker();
                setBuzzRequest({ threadKey, send: onBuzz });
              }}
              title={
                buzzCooldownSec > 0
                  ? t("composerBuzzCooldown", { secs: buzzCooldownSec })
                  : t("composerBuzzTitle")
              }
              className="hover-surface relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition disabled:cursor-not-allowed disabled:opacity-45"
              style={{
                color: buzzCooldownSec > 0 ? "var(--text-secondary)" : "var(--status-warn-text)",
              }}
            >
              <Zap className="h-5 w-5" />
              {buzzCooldownSec > 0 && (
                <span className="absolute -right-1 -top-1 rounded-full bg-amber-500/90 px-1 text-[10px] font-bold text-slate-950">
                  {buzzCooldownSec}
                </span>
              )}
            </button>
          ) : null}
        </div>
      </div>
      )}

      {showBuzzConfirmation && (
        <dialog
          ref={buzzDialogRef}
          data-testid="composer-buzz-confirm"
          data-teza-floating-popup="true"
          aria-labelledby={buzzTitleId}
          aria-describedby={buzzDescriptionId}
          className="fixed inset-0 m-auto w-[calc(100%-1.5rem)] max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel-solid)] p-0 text-[var(--text-primary)] shadow-2xl backdrop:bg-black/40 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-offset-2 [&_button:focus-visible]:outline-[var(--accent)]"
          onCancel={(e) => { e.preventDefault(); closeBuzzConfirm(); }}
          onClick={(e) => { if (e.target === e.currentTarget) closeBuzzConfirm(); }}
          onPaste={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && (e.code === "KeyL" || e.key.toLowerCase() === "l")) return;
            e.stopPropagation();
            guardBuzzKey(e);
          }}
          onKeyUp={guardBuzzKey}
        >
          <div className="p-5">
            <h2 id={buzzTitleId} className="flex items-center gap-2 text-base font-semibold">
              <Zap className="size-5 shrink-0 text-[var(--status-warn-text)]" />
              {t("composerBuzzConfirmTitle")}
            </h2>
            <p id={buzzDescriptionId} className="mt-2 text-sm text-[var(--text-secondary)]">
              {t("composerBuzzConfirmDescription")}
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2 text-sm font-semibold">
              <button
                ref={buzzCancelRef}
                type="button"
                className="hover-surface rounded-xl border border-[var(--border-subtle)] px-4 py-2"
                onClick={closeBuzzConfirm}
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                data-testid="composer-buzz-send"
                className="tf-btn rounded-xl px-4 py-2"
                onClick={(e) => {
                  const dialog = buzzDialogRef.current;
                  if (!dialog?.open || !allowBuzzClick(e)) return;
                  dialog.close();
                  setBuzzRequest(null);
                  textareaRef.current?.focus();
                  void buzzRequest.send();
                }}
              >
                {t("composerBuzzConfirmSend")}
              </button>
            </div>
          </div>
        </dialog>
      )}

      {editorContextMenu &&
        !isLocked &&
        typeof document !== "undefined" &&
        createPortal(
          (() => {
            const ctxSel = editorContextMenu.sel;
            const hasSel = ctxSel.end > ctxSel.start && draft.length > 0;
            const menuW = 248;
            const menuH = 380;
            const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, editorContextMenu.x));
            const top = Math.max(8, Math.min(window.innerHeight - menuH - 8, editorContextMenu.y));
            const ctxFmt = getEditorActiveFormatState(draft, textStyles, ctxSel.start, ctxSel.end);
            const effBold =
              !hasSel && pendingTypingFormat ? pendingTypingFormat.bold : ctxFmt.bold;
            const effItalic =
              !hasSel && pendingTypingFormat ? pendingTypingFormat.italic : ctxFmt.italic;
            const effUnderline =
              !hasSel && pendingTypingFormat ? pendingTypingFormat.underline : ctxFmt.underline;
            const effStrike =
              !hasSel && pendingTypingFormat ? pendingTypingFormat.strike : ctxFmt.strike;
            const effColor =
              !hasSel && pendingTypingFormat ? pendingTypingFormat.color : ctxFmt.color;
            return (
              <div
                ref={editorContextMenuRef}
                role="menu"
                data-testid="composer-rtf-context-menu"
                data-teza-floating-popup="true"
                onMouseDown={(e) => e.preventDefault()}
                className="teza-anim-pop fixed z-[70] w-[248px] rounded-2xl p-1.5 shadow-2xl"
                style={{
                  left: `${left}px`,
                  top: `${top}px`,
                  background: "var(--bg-panel-solid)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <div className="flex items-center gap-1 px-1 pb-1">
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!hasSel}
                    onClick={() => {
                      const slice = draftRef.current.slice(ctxSel.start, ctxSel.end);
                      if (slice) {
                        void navigator.clipboard?.writeText(slice).catch(() => {});
                        const nextText =
                          draftRef.current.slice(0, ctxSel.start) +
                          draftRef.current.slice(ctxSel.end);
                        const nextStyles = adjustStyleSpansForEdit(
                          draftRef.current,
                          nextText,
                          textStylesRef.current,
                        );
                        commitRichEdit(
                          nextText,
                          nextStyles,
                          { start: ctxSel.start, end: ctxSel.start },
                          { forceUndoBarrier: true },
                        );
                        refocusTextareaPreservingSelection({
                          start: ctxSel.start,
                          end: ctxSel.start,
                        });
                      }
                      setEditorContextMenu(null);
                    }}
                    className="hover-menu flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Scissors className="h-3.5 w-3.5" />
                    <span>{t("rtfContextCut")}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!hasSel}
                    onClick={() => {
                      const slice = draftRef.current.slice(ctxSel.start, ctxSel.end);
                      if (slice) {
                        void navigator.clipboard?.writeText(slice).catch(() => {});
                      }
                      setEditorContextMenu(null);
                      refocusTextareaPreservingSelection(ctxSel);
                    }}
                    className="hover-menu flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>{t("rtfContextCopy")}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setEditorContextMenu(null);
                      void navigator.clipboard
                        ?.readText()
                        .then((clip) => {
                          if (!clip) return;
                          const clean = clip.replace(/\r\n?/g, "\n");
                          const curText = draftRef.current;
                          const nextText =
                            curText.slice(0, ctxSel.start) + clean + curText.slice(ctxSel.end);
                          const nextStyles = adjustStyleSpansForEdit(
                            curText,
                            nextText,
                            textStylesRef.current,
                          );
                          const pos = ctxSel.start + clean.length;
                          commitRichEdit(
                            nextText,
                            nextStyles,
                            { start: pos, end: pos },
                            { forceUndoBarrier: true },
                          );
                          refocusTextareaPreservingSelection({ start: pos, end: pos });
                        })
                        .catch(() => {});
                    }}
                    className="hover-menu flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[12px] font-medium transition"
                  >
                    <span>{t("rtfContextPaste")}</span>
                  </button>
                </div>

                {draft.length > 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const all = { start: 0, end: draftRef.current.length };
                      setEditorContextMenu(null);
                      refocusTextareaPreservingSelection(all);
                    }}
                    className="hover-menu flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-[12.5px] font-medium transition"
                  >
                    <span>{t("rtfContextSelectAll")}</span>
                    <span className="text-[11px] opacity-60">Ctrl+A</span>
                  </button>
                )}

                <div className="my-1.5 h-px" style={{ background: "var(--border-subtle)" }} />

                <div
                  className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("rtfContextFormatHeading")}
                </div>

                <div className="grid grid-cols-4 gap-1 px-1 pb-1.5">
                  <button
                    type="button"
                    role="menuitem"
                    title={t("rtfBoldTitle")}
                    onClick={() => {
                      setEditorContextMenu(null);
                      applyInlineToggle("b", ctxSel);
                    }}
                    className="hover-menu flex h-8 items-center justify-center rounded-lg text-[13px] font-bold transition"
                    style={{
                      color: effBold ? "var(--accent)" : "var(--text-primary)",
                      background: effBold ? "var(--accent-soft)" : "var(--bg-surface)",
                    }}
                  >
                    B
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    title={t("rtfItalicTitle")}
                    onClick={() => {
                      setEditorContextMenu(null);
                      applyInlineToggle("i", ctxSel);
                    }}
                    className="hover-menu flex h-8 items-center justify-center rounded-lg text-[13px] italic font-semibold transition"
                    style={{
                      color: effItalic ? "var(--accent)" : "var(--text-primary)",
                      background: effItalic ? "var(--accent-soft)" : "var(--bg-surface)",
                    }}
                  >
                    I
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    title={t("rtfUnderlineTitle")}
                    onClick={() => {
                      setEditorContextMenu(null);
                      applyInlineToggle("u", ctxSel);
                    }}
                    className="hover-menu flex h-8 items-center justify-center rounded-lg text-[13px] font-semibold underline transition"
                    style={{
                      color: effUnderline ? "var(--accent)" : "var(--text-primary)",
                      background: effUnderline ? "var(--accent-soft)" : "var(--bg-surface)",
                    }}
                  >
                    U
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    title={t("rtfStrikeTitle")}
                    onClick={() => {
                      setEditorContextMenu(null);
                      applyInlineToggle("s", ctxSel);
                    }}
                    className="hover-menu flex h-8 items-center justify-center rounded-lg text-[13px] font-semibold line-through transition"
                    style={{
                      color: effStrike ? "var(--accent)" : "var(--text-primary)",
                      background: effStrike ? "var(--accent-soft)" : "var(--bg-surface)",
                    }}
                  >
                    S
                  </button>
                </div>

                <div className="flex items-center justify-between gap-1 px-2 py-1">
                  {RICH_TEXT_COLORS.map((swatch) => {
                    const selected = effColor === swatch.hex;
                    return (
                      <button
                        key={swatch.id}
                        type="button"
                        role="menuitem"
                        title={t(swatch.labelKey)}
                        onClick={() => {
                          setEditorContextMenu(null);
                          applyTextColor(selected ? null : swatch.hex, ctxSel);
                        }}
                        className="h-5 w-5 rounded-full transition hover:scale-110"
                        style={{
                          background: swatch.css,
                          boxShadow: selected
                            ? "0 0 0 2px var(--bg-panel-solid), 0 0 0 3.5px var(--accent)"
                            : undefined,
                        }}
                      />
                    );
                  })}
                  <button
                    type="button"
                    role="menuitem"
                    title={t("rtfColorReset")}
                    onClick={() => {
                      setEditorContextMenu(null);
                      applyTextColor(null, ctxSel);
                    }}
                    className="hover-menu flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold"
                    style={{
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    ×
                  </button>
                </div>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setEditorContextMenu(null);
                    applyListToggle("lst_1", ctxSel);
                  }}
                  className="hover-menu flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] font-medium transition"
                  style={
                    ctxFmt.listType === "lst_1"
                      ? { background: "var(--accent-soft)", color: "var(--accent)" }
                      : undefined
                  }
                >
                  <List className="h-4 w-4 shrink-0" />
                  <span className="flex-1">{t("rtfBulletListTitle")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setEditorContextMenu(null);
                    applyListToggle("lst_2", ctxSel);
                  }}
                  className="hover-menu flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] font-medium transition"
                  style={
                    ctxFmt.listType === "lst_2"
                      ? { background: "var(--accent-soft)", color: "var(--accent)" }
                      : undefined
                  }
                >
                  <ListOrdered className="h-4 w-4 shrink-0" />
                  <span className="flex-1">{t("rtfOrderedListTitle")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setEditorContextMenu(null);
                    applyClearFormatting(ctxSel);
                  }}
                  className="hover-menu flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] font-medium transition"
                >
                  <RemoveFormatting className="h-4 w-4 shrink-0" />
                  <span className="flex-1">{t("rtfClearFormatTitle")}</span>
                </button>

                {!rtfModalVisible && (
                  <>
                    <div className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setEditorContextMenu(null);
                        setActionsMenuOpen(false);
                        closeEmojiPicker();
                        setRtfBarOpen(true);
                      }}
                      className="hover-menu flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] font-medium transition"
                      style={{ color: "var(--accent)" }}
                    >
                      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-[11px] font-bold">
                        Aa
                      </span>
                      <span className="flex-1">{t("rtfContextOpenModal")}</span>
                    </button>
                  </>
                )}
              </div>
            );
          })(),
          document.body,
        )}
    </footer>
  );
}
