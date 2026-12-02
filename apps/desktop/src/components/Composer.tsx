import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, BarChart3, CalendarClock, Clock, Contact, CornerUpLeft, FileText, Image as ImageIcon, Languages, Link2, Loader2, Mic, Paperclip, Pencil, Plus, Scissors, Search, Send, Smile, Sparkles, Upload, Users, X, Zap } from "lucide-react";
import { bridge, isTauri, MAX_ATTACHMENT_BYTES } from "../bridge";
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
  ShareFileLimitsDto,
  StickerItem,
  ThreadMemberDto,
  UploadProgressEntry,
} from "../types";
import { extFromMime, extractAttachmentsFromClipboard } from "../utils/clipboardParse";
import { shouldFocusComposerOnReply } from "../utils/downloadState";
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
import { isImeComposingEvent } from "../utils/searchNormalize";
import {
  convertRetroShortcutsToEmoji,
  RETRO_EMOTICONS,
  searchRetroEmoticons,
} from "../utils/retroEmoticons";
import {
  extractStickerSuggestQuery,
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
import { RelayImage } from "./RelayImage";
import { EmojiGlyph, RetroEmoticon } from "./RetroEmoticon";
import { ThreadAvatar } from "./ThreadAvatar";
import type { VoiceRecorderLabels, VoiceRecordingResult } from "./VoiceRecorderBar";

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
    // Ignore storage quota errors in restricted webviews.
  }
  return next;
}

export interface DraftTranslateConfig {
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
  onSendGif?: (gif: GifItem) => Promise<unknown>;
  onSendVoice?: (res: VoiceRecordingResult) => Promise<void>;
  onCancelReply: () => void;
  onSendText: (text: string, mentions?: OutgoingMention[], urgency?: number) => Promise<boolean | void>;
  onSendLink?: (
    text: string,
    preview: LinkPreviewDto,
    mentions?: OutgoingMention[],
    urgency?: number,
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
  onOpenPoll?: () => void;
  onOpenSchedule?: () => void;
  onCaptureScreen?: () => void;
  capturingScreen?: boolean;
  onEditPendingImage?: (attachmentId?: string) => void;
  draftTranslateConfig?: DraftTranslateConfig;
  onOpenTranslateSettings?: () => void;
  onOpenAiSettings?: () => void;
  buzzCooldownSec?: number;
  placeholder?: string;
  sendOnEnter?: boolean;
  stickerSuggestEnabled?: boolean;
  globalPasteFallback?: boolean;
  hasBlockingOverlay?: boolean;
  isLocked?: boolean;
  onError: (err: unknown) => void;
}

const EMPTY_ATTACHMENTS: PendingAttachment[] = [];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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
  onOpenPoll,
  onOpenSchedule,
  onCaptureScreen,
  capturingScreen = false,
  onEditPendingImage,
  draftTranslateConfig,
  onOpenTranslateSettings,
  onOpenAiSettings,
  buzzCooldownSec = 0,
  placeholder,
  sendOnEnter = true,
  stickerSuggestEnabled = true,
  globalPasteFallback = false,
  hasBlockingOverlay = false,
  isLocked = false,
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
  const lastHeightRef = useRef<number>(0);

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
      lastHeightRef.current = 0;
      if (textareaRef.current) {
        textareaRef.current.style.height = "";
      }
      const nextDraft = controlledDraft ?? "";
      restoredDraftSeedRef.current = nextDraft || null;
      setLocalDraft(nextDraft);
      setCursorPos(0);
      setEmojiOpen(false);
      emojiPinnedRef.current = false;
      setActionsMenuOpen(false);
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
        setMentionDismissedAt(null);
        setCompletedMentions([]);
      } else {
        if (!prevVal) {
          restoredDraftSeedRef.current = controlledDraft;
        }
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
  const { t } = useI18n();
  const { emojiStyle } = useEmojiStyle();
  const [sending, setSending] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<"emoji" | "sticker" | "gif">(() =>
    onSendSticker ? "sticker" : "emoji",
  );
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const emojiPinnedRef = useRef(false);
  const emojiHoverOpenTimerRef = useRef<number | null>(null);
  const emojiHoverCloseTimerRef = useRef<number | null>(null);
  const emojiHoverSuppressedUntilRef = useRef<number>(0);
  const buzzGuardUntilRef = useRef<number>(0);
  const actionsMenuRef = useRef<HTMLDivElement | null>(null);
  const actionsButtonRef = useRef<HTMLButtonElement | null>(null);

  const clearEmojiHoverTimers = () => {
    if (emojiHoverOpenTimerRef.current !== null) {
      window.clearTimeout(emojiHoverOpenTimerRef.current);
      emojiHoverOpenTimerRef.current = null;
    }
    if (emojiHoverCloseTimerRef.current !== null) {
      window.clearTimeout(emojiHoverCloseTimerRef.current);
      emojiHoverCloseTimerRef.current = null;
    }
  };

  const closeEmojiPicker = () => {
    clearEmojiHoverTimers();
    emojiPinnedRef.current = false;
    setEmojiOpen(false);
  };

  const scheduleEmojiHoverOpen = () => {
    if (isLocked) return;
    if (Date.now() < emojiHoverSuppressedUntilRef.current) return;
    if (emojiHoverCloseTimerRef.current !== null) {
      window.clearTimeout(emojiHoverCloseTimerRef.current);
      emojiHoverCloseTimerRef.current = null;
    }
    if (emojiOpen) return;
    if (emojiHoverOpenTimerRef.current !== null) return;
    emojiHoverOpenTimerRef.current = window.setTimeout(() => {
      emojiHoverOpenTimerRef.current = null;
      if (Date.now() < emojiHoverSuppressedUntilRef.current) return;
      setActionsMenuOpen(false);
      if (onSendSticker) {
        setPickerMode((prev) => prev || "sticker");
      }
      setEmojiOpen(true);
    }, 180);
  };

  const scheduleEmojiHoverClose = () => {
    if (emojiHoverOpenTimerRef.current !== null) {
      window.clearTimeout(emojiHoverOpenTimerRef.current);
      emojiHoverOpenTimerRef.current = null;
    }
    if (emojiPinnedRef.current) return;
    if (emojiHoverCloseTimerRef.current !== null) {
      window.clearTimeout(emojiHoverCloseTimerRef.current);
    }
    emojiHoverCloseTimerRef.current = window.setTimeout(() => {
      emojiHoverCloseTimerRef.current = null;
      if (!emojiPinnedRef.current) {
        setEmojiOpen(false);
      }
    }, 260);
  };

  const cancelEmojiHoverClose = () => {
    if (emojiHoverCloseTimerRef.current !== null) {
      window.clearTimeout(emojiHoverCloseTimerRef.current);
      emojiHoverCloseTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearEmojiHoverTimers();
    };
  }, []);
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
  const [searchedStickers, setSearchedStickers] = useState<StickerItem[] | null>(null);
  const [stickersSearching, setStickersSearching] = useState(false);
  const [gifs, setGifs] = useState<GifItem[] | null>(null);
  const [gifsLoading, setGifsLoading] = useState(false);
  const [gifQuery, setGifQuery] = useState("");
  const [gifCategory, setGifCategory] = useState<(typeof GIF_CATEGORY_TABS)[number]>("Tất cả");
  const [searchedGifs, setSearchedGifs] = useState<GifItem[] | null>(null);
  const [gifsSearching, setGifsSearching] = useState(false);
  const gifFileInputRef = useRef<HTMLInputElement | null>(null);
  const [suggestedStickers, setSuggestedStickers] = useState<StickerItem[]>([]);
  const [suggestedForQuery, setSuggestedForQuery] = useState<string | null>(null);
  const [suggestDismissedFor, setSuggestDismissedFor] = useState<string | null>(null);
  const suggestStripRef = useRef<HTMLDivElement | null>(null);
  const [cursorPos, setCursorPos] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);
  const [completedMentions, setCompletedMentions] = useState<CompletedMentionSpan[]>(() =>
    extractCompletedMentionSpans(controlledDraft ?? "", mentionMembers),
  );
  const completedMentionsRef = useRef<CompletedMentionSpan[]>(completedMentions);
  completedMentionsRef.current = completedMentions;
  const isComposingRef = useRef(false);
  const footerRef = useRef<HTMLElement | null>(null);
  const mentionListboxRef = useRef<HTMLDivElement | null>(null);
  const emojiPickerRef = useRef<HTMLDivElement | null>(null);
  const emojiButtonRef = useRef<HTMLButtonElement | null>(null);
  const mentionItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const prevReplyIdRef = useRef<string | null>(replyTo?.msg_id ?? null);
  const prevFocusSignalRef = useRef<number>(focusSignal);

  // Gói 3: Dynamic file upload limits & per-thread active uploads
  const effectiveLimits = useMemo(
    () => normalizeShareFileLimits(shareFileLimits),
    [shareFileLimits],
  );
  const rawFileLimits = useMemo<ShareFileLimitsDto>(() => {
    const maxMb = Math.min(effectiveLimits.max_size_mb, MAX_ATTACHMENT_BYTES / (1024 * 1024));
    return {
      ...effectiveLimits,
      max_size_mb: maxMb,
      max_bytes: maxMb * 1024 * 1024,
    };
  }, [effectiveLimits]);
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

  // Gói 4: Voice Recorder state & localized labels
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

  // Pre-Send Draft Translation state, localized labels & handlers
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
      hasDeeplKey: dtHasDeeplKey,
      aiEnabled: dtAiEnabled,
      relayEnabled: dtRelayEnabled,
    });
    return resolved === "ai" ? "ai" : "deepl";
  });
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
    emojiPinnedRef.current = false;
    setActionsMenuOpen(false);
  }, [isLocked, resetDraftTranslateState]);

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
        setDtError(err instanceof Error ? err.message : String(err));
        setDtTranslating(false);
      }
    },
    [isLocked, dtTargetLang, dtEngine, dtTone, dtHasDeeplKey, dtRelayEnabled, dtAiEnabled],
  );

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
        hasDeeplKey: dtHasDeeplKey,
        aiEnabled: dtAiEnabled,
        relayEnabled: dtRelayEnabled,
      });
      chosenEngine = resolved === "ai" ? "ai" : "deepl";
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
    dtHasDeeplKey,
    dtAiEnabled,
    dtRelayEnabled,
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
  ): Promise<void> => {
    if (!onSendAttachment || pendingAttachments.length === 0) return;
    if (submittingAttachmentsRef.current) return;
    submittingAttachmentsRef.current = true;
    buzzGuardUntilRef.current = Date.now() + 700;
    emojiHoverSuppressedUntilRef.current = Date.now() + 450;
    setSending(true);
    const cap = emojiStyle === "retro" ? convertRetroShortcutsToEmoji(rawCaption) : rawCaption;
    const batch = buildAttachmentSendBatch(pendingAttachments, cap);
    // Phase B2: assign shared `groupLayoutId` when >= 2 non-GIF photos are sent together.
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
          // Keep un-enqueued attachments intact if optimistic enqueue fails
        }
      }
      if (threadKeyRef.current === submitThreadKey) {
        if (enqueuedIndices.length === batch.length) {
          onClearPendingAttachments?.();
          setDraft("");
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
          if (enqueuedIndices[0] === 0) {
            setDraft("");
            setCursorPos(0);
            setMentionDismissedAt(null);
            setCompletedMentions([]);
            setDtUndoOriginalDraft(null);
            setDtUndoOriginalMentions([]);
            resetDraftTranslateState();
          }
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
    emojiHoverSuppressedUntilRef.current = Date.now() + 450;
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
      // Keep DraftTranslateBar open on failure so user can edit or retry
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
    const rafId = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el || el.disabled) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
      setCursorPos(len);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [replyTo?.msg_id, focusSignal]);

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
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !isImeComposingEvent(event)
      ) {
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
    if (!emojiOpen || pickerMode !== "sticker" || stickers !== null || !onSendSticker) return;
    let cancelled = false;
    setStickersLoading(true);
    void bridge
      .listStickers()
      .then((list) => {
        if (!cancelled) {
          setStickers(list);
          setStickersLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setStickers([]);
          setStickersLoading(false);
          onError(err);
        }
      });
    return () => {
      cancelled = true;
      setStickersLoading(false);
    };
  }, [emojiOpen, pickerMode, stickers, onSendSticker, onError]);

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
  }, [emojiOpen, pickerMode, gifs, onSendGif, onSendAttachment, onError]);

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
  }, [emojiOpen, pickerMode, gifQuery, onSendGif, onSendAttachment]);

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

  const visibleStickers = useMemo(() => {
    if (stickerQuery.trim()) return searchedStickers ?? [];
    if (!stickers) return [];
    if (stickerCategory === "Tất cả") return stickers;
    return stickers.filter((s) => (s.category ?? "Mặc định") === stickerCategory);
  }, [stickerQuery, searchedStickers, stickers, stickerCategory]);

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

  const insertEmojiAtCaret = (emoji: string) => {
    const input = textareaRef.current;
    const rawStart =
      input && typeof input.selectionStart === "number" ? input.selectionStart : Math.min(cursorPos, draft.length);
    const rawEnd = input && typeof input.selectionEnd === "number" ? input.selectionEnd : rawStart;
    const safeStart = Math.max(0, Math.min(rawStart, draft.length));
    const safeEnd = Math.max(safeStart, Math.min(rawEnd, draft.length));
    const nextText = `${draft.slice(0, safeStart)}${emoji}${draft.slice(safeEnd)}`;
    const nextCursor = safeStart + emoji.length;
    setDraft(nextText);
    setCursorPos(nextCursor);
    setRecentEmojis(saveRecentEmoji(emoji));
    requestAnimationFrame(() => {
      const el = textareaRef.current;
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
        enabled: stickerSuggestEnabled && Boolean(onSendSticker) && !draftTranslateOpen,
        hasPendingAttachment: hasPendingAttachments,
        mentionOpen,
        emojiOpen,
      }),
    [
      draft,
      stickerSuggestEnabled,
      onSendSticker,
      draftTranslateOpen,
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

  useEffect(() => {
    if (!activeSuggestQuery || activeSuggestQuery === suggestDismissedFor || !onSendSticker) {
      setSuggestedStickers([]);
      setSuggestedForQuery(null);
      return;
    }
    const cached = sharedStickerSuggestCache.get(activeSuggestQuery);
    if (cached !== undefined) {
      setSuggestedStickers(cached);
      setSuggestedForQuery(activeSuggestQuery);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void bridge
        .suggestStickers(activeSuggestQuery, STICKER_SUGGEST_LIMIT)
        .then((items) => {
          sharedStickerSuggestCache.set(activeSuggestQuery, items);
          if (!cancelled) {
            setSuggestedStickers(items);
            setSuggestedForQuery(activeSuggestQuery);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setSuggestedStickers([]);
            setSuggestedForQuery(null);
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
    return suggestedStickers;
  }, [
    draftTranslateOpen,
    activeSuggestQuery,
    suggestDismissedFor,
    suggestedForQuery,
    mentionOpen,
    emojiOpen,
    suggestedStickers,
  ]);

  const handleSendSuggestedSticker = (sticker: StickerItem) => {
    setStickers((prev) =>
      prev
        ? [
            { ...sticker, category: "Gần đây" },
            ...prev.filter((item) => !(item.id === sticker.id && item.cate_id === sticker.cate_id)),
          ]
        : prev,
    );
    setDraft("");
    setCursorPos(0);
    setMentionDismissedAt(null);
    setCompletedMentions([]);
    setSuggestedStickers([]);
    setSuggestedForQuery(null);
    setSuggestDismissedFor(null);
    void onSendSticker?.(sticker);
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
      if (textareaRef.current?.contains(target)) return;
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

  const syncCursorFromEl = (el: HTMLTextAreaElement) => {
    const pos = typeof el.selectionStart === "number" ? el.selectionStart : el.value.length;
    setCursorPos(pos);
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
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const syncTextareaHeight = (forceMeasure = false) => {
    const el = textareaRef.current;
    if (!el) return;
    const val = el.value;
    if (!val) {
      if (lastHeightRef.current !== 0 || el.style.height !== "") {
        el.style.height = "";
        lastHeightRef.current = 0;
      }
      return;
    }
    if (!forceMeasure && lastHeightRef.current === 0 && !val.includes("\n") && val.length < 28) {
      if (el.style.height !== "") {
        el.style.height = "";
      }
      return;
    }
    el.style.height = "auto";
    const nextH = Math.min(el.scrollHeight, 140);
    if (nextH !== lastHeightRef.current) {
      el.style.height = `${nextH}px`;
      lastHeightRef.current = nextH;
    } else if (lastHeightRef.current > 0) {
      el.style.height = `${lastHeightRef.current}px`;
    }
  };

  useLayoutEffect(() => {
    syncTextareaHeight();
  }, [draft, placeholder, pendingAttachments.length]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastWidth = el.clientWidth;
    const ro = new ResizeObserver(() => {
      const nextWidth = el.clientWidth;
      if (nextWidth === lastWidth) return;
      lastWidth = nextWidth;
      syncTextareaHeight(true);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

  // Reset per-message urgency & link preview when switching threads.
  useEffect(() => {
    setUrgency(0);
    setLinkPreview(null);
    setLinkPreviewLoading(false);
    setDismissedLinkUrl(null);
    lastFetchedLinkUrlRef.current = null;
    detectedLinkUrlRef.current = null;
  }, [threadKey]);

  // Phase B3: Debounced link preview parser when draft contains an http(s) URL.
  // Derive `detectedLinkUrl` first and key the effect on `detectedLinkUrl` (NOT raw `draft`
  // or `linkPreview`) so:
  //   1. Typing extra words after a URL never cancels an in-flight `parseLink` fetch or
  //      leaves `linkPreviewLoading` stuck `true`, and
  //   2. Server-normalized `res.href !== detected` or fetch errors never trigger polling loops.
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
      await sendPendingAttachmentsWithCaption(draft, submitThreadKey);
      return;
    }

    if (sending) return;
    if (!draft.trim()) return;
    buzzGuardUntilRef.current = Date.now() + 700;
    emojiHoverSuppressedUntilRef.current = Date.now() + 450;
    setSending(true);
    const rawText = draft;
    const activeUrgency = urgency;
    const activePreview = !replyTo ? linkPreview : null;
    const convertedText = emojiStyle === "retro" ? convertRetroShortcutsToEmoji(rawText) : rawText;
    const { text: finalText, mentions: outgoingMentions } = buildOutgoingMentions(
      convertedText,
      mentionMembers,
      completedMentions,
      { allowAll: mentionMembers.some(isMentionAllMember) },
    );
    setDraft("");
    setCursorPos(0);
    setMentionDismissedAt(null);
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
              finalText || convertedText,
              activePreview,
              outgoingMentions.length > 0 ? outgoingMentions : undefined,
              activeUrgency || undefined,
            )
          : await onSendText(
              finalText || convertedText,
              outgoingMentions.length > 0 ? outgoingMentions : undefined,
              activeUrgency || undefined,
            );
      if (ok === false && threadKeyRef.current === submitThreadKey) {
        setDraft((cur) => (cur ? cur : rawText));
        setUrgency(activeUrgency);
      }
    } catch {
      if (threadKeyRef.current === submitThreadKey) {
        setDraft((cur) => (cur ? cur : rawText));
        setUrgency(activeUrgency);
      }
    } finally {
      setSending(false);
    }
  };

  const utilityItems: Array<{
    key: "reminder" | "contactCard" | "poll" | "schedule";
    label: string;
    onClick: () => void;
    icon: "reminder" | "contactCard" | "poll" | "schedule";
  }> = [];
  if (onOpenReminder) {
    utilityItems.push({
      key: "reminder",
      label: t("composerReminderTitle"),
      onClick: onOpenReminder,
      icon: "reminder",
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
  const utilitiesTooltip =
    utilityItems.length > 0
      ? utilityItems.map((item) => item.label).join(" · ")
      : t("composerUtilitiesMenuTitle");
  const showSendAction = Boolean(draft.trim()) || hasPendingAttachments || sending;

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

      {replyTo && (
        <div
          className="flex items-center justify-between gap-2 px-4 py-2 text-[13px]"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <CornerUpLeft className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <div className="min-w-0 border-l-2 pl-2" style={{ borderColor: "var(--accent)" }}>
              <div className="font-semibold" style={{ color: "var(--accent)" }}>
                {t("replyingTo")} {replyTo.sender_name}
              </div>
              <div className="truncate" style={{ color: "var(--text-secondary)" }}>
                {replyTo.text}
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
      )}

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
            {singlePendingAttachment.kind === "raw" && singlePendingAttachment.previewUrl ? (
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
            {singlePendingAttachment.isImage && onEditPendingImage && (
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
                  {att.kind === "raw" && att.previewUrl ? (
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
                  {att.isImage && onEditPendingImage && (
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
              onOpenTranslateSettings || onOpenAiSettings
                ? (target) => {
                    if (target === "ai") {
                      onOpenAiSettings?.();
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
      <div className="relative flex flex-col gap-1.5 px-3 py-2.5 @[540px]:flex-row @[540px]:items-end @[540px]:gap-2 @[540px]:px-4 @[540px]:py-3">
        {visibleSuggestedStickers.length > 0 && (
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
                  <RelayImage
                    src={s.url}
                    alt={`Sticker ${s.id}`}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="h-12 w-12 object-contain"
                  />
                </button>
              ))}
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

        {mentionOpen && (
          <div
            ref={mentionListboxRef}
            data-teza-floating-popup="true"
            id={mentionListboxId}
            role="listbox"
            aria-label={t("mentionMembersHeader")}
            className="absolute bottom-full left-4 z-30 mb-2 max-h-60 w-72 max-w-[calc(100%-2rem)] overflow-y-auto rounded-2xl p-1.5 shadow-2xl"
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
                      textareaRef.current?.blur();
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
        )}

        {emojiOpen && (
          <div
            ref={emojiPickerRef}
            data-teza-floating-popup="true"
            onFocusCapture={() => {
              emojiPinnedRef.current = true;
              cancelEmojiHoverClose();
            }}
            className="pointer-events-none absolute bottom-[calc(100%-12px)] right-3 z-30 flex flex-col items-end @[540px]:right-4"
          >
            <div
              onMouseEnter={cancelEmojiHoverClose}
              onMouseLeave={scheduleEmojiHoverClose}
              className="pointer-events-auto w-[360px] max-w-[calc(100vw-1.5rem)] rounded-2xl p-3 shadow-2xl"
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

                {!stickerQuery.trim() && (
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

                {(stickerQuery.trim() ? stickersSearching : stickersLoading) ? (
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
                  <div className="grid max-h-60 grid-cols-4 gap-2 overflow-y-auto pr-1">
                    {visibleStickers.map((s, idx) => (
                      <button
                        key={`${s.cate_id}-${s.id}-${idx}`}
                        type="button"
                        onClick={() => {
                          setStickers((prev) =>
                            prev
                              ? [
                                  { ...s, category: "Gần đây" },
                                  ...prev.filter((item) => !(item.id === s.id && item.cate_id === s.cate_id)),
                                ]
                              : prev,
                          );
                          closeEmojiPicker();
                          void onSendSticker?.(s);
                        }}
                        className="hover-surface flex items-center justify-center rounded-xl p-1.5 transition hover:scale-105"
                      >
                        <RelayImage
                          src={s.url}
                          alt={`Sticker ${s.id}`}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="h-14 w-14 object-contain"
                        />
                      </button>
                    ))}
                  </div>
                )}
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
                  {onSendAttachment && (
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

                {!gifQuery.trim() && (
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
                        onClick={() => gifFileInputRef.current?.click()}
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
            {/* Transparent right-aligned hover bridge covering gap down to Smile button column */}
            <div
              aria-hidden="true"
              onMouseEnter={cancelEmojiHoverClose}
              onMouseLeave={scheduleEmojiHoverClose}
              className="pointer-events-auto h-12 w-24 @[540px]:h-5"
            />
          </div>
        )}

        {actionsMenuOpen && utilityItems.length > 1 && (
          <div
            ref={actionsMenuRef}
            role="menu"
            data-teza-floating-popup="true"
            className="teza-anim-pop absolute bottom-full left-3 z-30 mb-2 w-60 max-w-[calc(100vw-2rem)] rounded-2xl p-1.5 shadow-2xl @[540px]:left-4"
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {utilityItems.map((item) => (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                data-testid={`composer-utility-${item.key}`}
                onClick={() => {
                  setActionsMenuOpen(false);
                  item.onClick();
                }}
                className="hover-menu flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition"
              >
                {item.icon === "reminder" ? (
                  <CalendarClock className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                ) : item.icon === "contactCard" ? (
                  <Contact className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                ) : item.icon === "poll" ? (
                  <BarChart3 className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                ) : (
                  <Clock className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                )}
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </div>
        )}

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
        {/* Toolbar Group: sits on Row 1 ABOVE the input when composer < 540px, sits left on Row 1 when >= 540px */}
        <div className="flex flex-wrap items-center gap-1 @[540px]:shrink-0">
          {onSendAttachment && onAddPendingAttachments && (
            <button
              type="button"
              onClick={() => {
                setActionsMenuOpen(false);
                closeEmojiPicker();
                void handleAttachClick();
              }}
              title={t("composerAttachTitleDynamic", {
                limit: formatFileSizeLimit(effectiveLimits.max_bytes),
              })}
              className="hover-surface rounded-lg p-2 transition"
              style={{ color: "var(--text-secondary)" }}
            >
              <Paperclip className="h-5 w-5" />
            </button>
          )}

          {onCaptureScreen && (
            <button
              type="button"
              disabled={capturingScreen || sending}
              onClick={() => {
                setActionsMenuOpen(false);
                closeEmojiPicker();
                onCaptureScreen();
              }}
              title={t("composerScreenshotTitle")}
              className="hover-surface rounded-lg p-2 transition disabled:opacity-50"
              style={{ color: "var(--text-secondary)" }}
            >
              {capturingScreen ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Scissors className="h-5 w-5" />
              )}
            </button>
          )}

          {onSendVoice && !isLocked && (
            <button
              type="button"
              data-testid="composer-voice-btn"
              disabled={isLocked || sending || voiceRecorderOpen}
              onClick={() => {
                setActionsMenuOpen(false);
                closeEmojiPicker();
                resetDraftTranslateState();
                setVoiceRecorderOpen(true);
              }}
              title={t("composerVoiceRecordTitle")}
              aria-label={t("composerVoiceRecordTitle")}
              className="hover-surface rounded-lg p-2 transition disabled:cursor-not-allowed disabled:opacity-45"
              style={{ color: "var(--text-secondary)" }}
            >
              <Mic className="h-5 w-5" />
            </button>
          )}

          {draftTranslateConfig && (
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

          {!isLocked && (
            <button
              type="button"
              data-testid="composer-urgency-btn"
              onClick={() => setUrgency((prev) => ((prev + 1) % 3) as 0 | 1 | 2)}
              title={`${t("urgencyPickerTitle")}: ${
                urgency === 2
                  ? t("urgencyUrgent")
                  : urgency === 1
                    ? t("urgencyImportant")
                    : t("urgencyNormal")
              }`}
              aria-label={t("urgencyPickerTitle")}
              className="hover-surface inline-flex items-center gap-1 rounded-lg px-2 py-2 text-xs font-semibold transition"
              style={{
                color:
                  urgency === 2
                    ? "#ef4444"
                    : urgency === 1
                      ? "#d97706"
                      : "var(--text-secondary)",
                background:
                  urgency === 2
                    ? "rgba(239, 68, 68, 0.14)"
                    : urgency === 1
                      ? "rgba(245, 158, 11, 0.16)"
                      : undefined,
              }}
            >
              <AlertTriangle className="h-4 w-4" />
              {urgency > 0 && (
                <span className="hidden text-[11px] @[540px]:inline">
                  {urgency === 2 ? t("urgencyUrgent") : t("urgencyImportant")}
                </span>
              )}
            </button>
          )}

          {utilityItems.length === 1 && (
            <button
              type="button"
              onClick={() => {
                setActionsMenuOpen(false);
                closeEmojiPicker();
                utilityItems[0].onClick();
              }}
              title={utilityItems[0].label}
              className="hover-surface rounded-lg p-2 transition"
              style={{ color: "var(--text-secondary)" }}
            >
              {utilityItems[0].icon === "reminder" ? (
                <CalendarClock className="h-5 w-5" />
              ) : utilityItems[0].icon === "contactCard" ? (
                <Contact className="h-5 w-5" />
              ) : utilityItems[0].icon === "poll" ? (
                <BarChart3 className="h-5 w-5" />
              ) : (
                <Clock className="h-5 w-5" />
              )}
            </button>
          )}

          {utilityItems.length > 1 && (
            <button
              ref={actionsButtonRef}
              type="button"
              data-testid="composer-utilities-btn"
              aria-haspopup="menu"
              aria-expanded={actionsMenuOpen}
              onClick={() => {
                closeEmojiPicker();
                setActionsMenuOpen((v) => !v);
              }}
              title={utilitiesTooltip}
              className="hover-surface rounded-lg p-2 transition"
              style={{
                color: actionsMenuOpen ? "var(--accent)" : "var(--text-secondary)",
                background: actionsMenuOpen ? "var(--accent-soft)" : undefined,
              }}
            >
              <Plus
                className={`h-5 w-5 transition-transform duration-150 ${
                  actionsMenuOpen ? "rotate-45" : ""
                }`}
              />
            </button>
          )}
        </div>

        {/* Input Row: Textarea + Right-side Hover Sticker/Emoji button + Fixed Buzz/Send Slot */}
        <div className="flex min-w-0 flex-1 items-end gap-1.5">
          <textarea
            ref={textareaRef}
            rows={1}
            value={draft}
            role="combobox"
            aria-multiline="true"
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-expanded={mentionOpen}
            aria-controls={mentionOpen ? mentionListboxId : undefined}
            aria-activedescendant={activeMentionOptionId}
            onChange={(e) => {
              const val = e.target.value;
              setDraft(val);
              syncCursorFromEl(e.currentTarget);
              if (val.trim().length > 0 && onTypingActivity) {
                const now = Date.now();
                if (now - lastTypingSentRef.current >= 4000) {
                  lastTypingSentRef.current = now;
                  onTypingActivity();
                }
              }
            }}
            onFocus={(e) => {
              syncCursorFromEl(e.currentTarget);
            }}
            onClick={(e) => {
              syncCursorFromEl(e.currentTarget);
            }}
            onKeyUp={(e) => {
              syncCursorFromEl(e.currentTarget);
            }}
            onSelect={(e) => {
              syncCursorFromEl(e.currentTarget);
            }}
            onPaste={(e) => {
              const pastedFiles = extractAttachmentsFromClipboard(e.clipboardData);
              if (pastedFiles.length > 0) {
                e.preventDefault();
                attachRawFiles(pastedFiles);
              }
            }}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionUpdate={(e) => {
              isComposingRef.current = true;
              syncCursorFromEl(e.currentTarget);
            }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false;
              const val = e.currentTarget.value;
              if (val !== draftRef.current) {
                setDraft(val);
              }
              syncCursorFromEl(e.currentTarget);
            }}
            onKeyDown={(e) => {
              const isComposing =
                isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229;
              if (isComposing) {
                return;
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
              if (visibleSuggestedStickers.length > 0 && e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setSuggestDismissedFor(activeSuggestQuery);
                return;
              }
              if (draftTranslateOpen && e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                e.nativeEvent.stopPropagation();
                resetDraftTranslateState();
                return;
              }
              const shouldSubmit = sendOnEnter
                ? e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey
                : e.key === "Enter" && (e.ctrlKey || e.metaKey);
              if (shouldSubmit) {
                e.preventDefault();
                closeEmojiPicker();
                void handleSubmit();
              }
            }}
            placeholder={
              hasPendingAttachments
                ? t("composerCaptionPlaceholder")
                : placeholder || t("composerPlaceholder")
            }
            className="min-h-[40px] max-h-[140px] min-w-0 flex-1 resize-none overflow-y-auto rounded-xl px-3.5 py-2 text-[15px] leading-6 outline-none"
            style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
          />

          <div
            className="flex shrink-0 flex-col justify-end self-stretch"
            onMouseEnter={() => {
              if (emojiOpen) cancelEmojiHoverClose();
            }}
            onMouseLeave={scheduleEmojiHoverClose}
          >
            <button
              ref={emojiButtonRef}
              type="button"
              onMouseEnter={scheduleEmojiHoverOpen}
              onClick={() => {
                clearEmojiHoverTimers();
                setActionsMenuOpen(false);
                if (emojiOpen) {
                  closeEmojiPicker();
                } else {
                  emojiPinnedRef.current = true;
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
              type="button"
              disabled={sending || buzzCooldownSec > 0}
              onClick={() => {
                if (Date.now() < buzzGuardUntilRef.current) return;
                setActionsMenuOpen(false);
                closeEmojiPicker();
                void onBuzz();
              }}
              title={
                buzzCooldownSec > 0
                  ? t("composerBuzzCooldown", { secs: buzzCooldownSec })
                  : t("composerBuzzTitle")
              }
              className="hover-surface relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition disabled:cursor-not-allowed disabled:opacity-45"
              style={{ color: buzzCooldownSec > 0 ? "var(--text-secondary)" : "#f59e0b" }}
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
    </footer>
  );
}
