import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowDownCircle,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpCircle,
  AtSign,
  Bell,
  BellOff,
  Blocks,
  BookUser,
  Bookmark,
  Briefcase,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Cloud,
  Copy,
  CornerUpLeft,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Filter,
  Flame,
  Folder,
  FolderPlus,
  Forward,
  HardDrive,
  Heart,
  Image as ImageIcon,
  Info,
  Languages,
  Link2,
  Loader2,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  MessagesSquare,
  Pencil,
  Phone,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Shield,
  ShieldMinus,
  ShieldPlus,
  SlidersHorizontal,
  Sparkles,
  Star,
  Tag,
  Timer,
  Trash2,
  UploadCloud,
  User,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  UsersRound,
  Video,
  X,
  Zap,
} from "lucide-react";
import { bridge, isTauri } from "./bridge";
import {
  BUZZ_COOLDOWN_MS,
  BUZZ_TEXT,
  type BuzzStreakMap,
  computeBuzzCooldownSec,
  evaluateIncomingBuzzEffect,
  isBuzzMessage,
  playBuzzSound,
  pruneExpiredBuzzCooldowns,
  recordIncomingBuzz,
  resetBuzzStreak,
} from "./utils/buzz";
import {
  type CliWatermarkTracker,
  loadKnownTezaPeers,
  loadTezaPresenceShareEnabled,
  mergeLanPeersIntoPassive,
  observeMessagesForTezaPeers,
  type PassiveTezaPeerRecord,
  resolveTezaPeerStatus,
  saveKnownTezaPeers,
  saveTezaPresenceShareEnabled,
} from "./utils/tezaPresence";
import {
  buildTezaLocalAttachmentUrl,
  classifyDrawerFileAction,
  fetchCachedMediaDataUrl,
  invalidateCachedMediaUrl,
  isDataImageUrl,
  isDataUrl,
  normalizeMediaRequestUrl,
  setRelayMediaRouting,
} from "./utils/mediaCache";
import { extFromMime } from "./utils/clipboardParse";
import { buildOptimisticQuoteRef } from "./utils/quoteDisplay";
import { getQuickMessageImageUrl } from "./utils/quickMessages";
import { formatTtlLabel, TTL_PRESETS } from "./utils/ttl";
import { playMessageSound, showDesktopNotification } from "./utils/notify";
import {
  isExplicitPointerClick,
  isPrimaryMouseDown,
} from "./components/notifyPopupInteraction";
import {
  addBlockedStickerRule,
  buildBlockedStickerRuleFromMessage,
  isStickerMsgType,
  loadBlockedStickersConfig,
  matchBlockedStickerRule,
  removeBlockedStickerRule,
  saveBlockedStickersConfig,
  setBlockedStickerDisplayMode,
  type BlockedStickerDisplayMode,
  type BlockedStickerKind,
  type BlockedStickersConfig,
} from "./utils/blockedStickers";
import {
  RECALLED_DISPLAY_MODES,
  RECALLED_DISPLAY_MODE_KEY,
  countHiddenRecalledMessages,
  countRecalledMessages,
  loadRecalledDisplayMode,
  normalizeRecalledDisplayMode,
  saveRecalledDisplayMode,
  shouldIncludeRecalledInSearch,
  shouldIncludeRecalledInTimeline,
  type RecalledMessageDisplayMode,
} from "./utils/recalledDisplay";
import {
  getAiBackendBadgeLabel,
  type AiCommandResultDto,
  type AiSessionDto,
} from "./utils/automationHelpers";
import { stripAntigravityAuthMarker } from "./utils/antigravity";
import {
  formatTranslateProviderLabel,
  splitNewestFirstTranslateWaves,
} from "./utils/translateBatch";
import {
  computeTotalUnreadBadge,
  formatNotificationContent,
  isMessageRecentForNotification,
  isThreadCurrentlyMuted,
  loadNotifyPrefs,
  saveNotifyPrefs,
  shouldNotifyMessage,
} from "./utils/notifyPrefs";
import {
  applyOpenThreadSearchState,
  applyOptimisticReaction,
  applyPollUpdateToMessages,
  applyThreadReadSync,
  bumpThreadList,
  compareThreads,
  computeLayoutMode,
  computeThreadRenderLimitForTarget,
  countFolderUnread,
  compareMessages,
  dayKey,
  dedupeOptimisticPollMessages,
  extractFirstUrl,
  filterThreadsByFolder,
  findFirstUnreadMsgId,
  formatDayLabel,
  formatThreadTime,
  getDisplayBodyText,
  isValidHiddenPin,
  looksLikePhoneQuery,
  normalizeReactionEmoji,
  normalizeReactions,
  reconcileUpdatedMessage,
  shouldAutoMarkReadOnFocus,
  upsertMsg,
} from "./utils/threadState";
import {
  compareThreadSearchRank,
  isImeComposingEvent,
  matchesSearchQuery,
  normalizeSearchEpochMs,
  scoreSearchMatch,
} from "./utils/searchNormalize";
import { resolveClearCategoryTarget } from "./utils/folderCategoryBar";
import ConversationCategoryBar from "./components/ConversationCategoryBar";
import {
  buildThreadSearchHaystack,
  formatDisplayNameWithOriginal,
  formatOnlinePresence,
} from "./utils/contactsHelpers";
import { copyTextReliable, extractCleanSelectionText } from "./utils/clipboard";
import {
  canDemoteMember,
  canKickMember,
  canPromoteMember,
  computeGroupPermissions,
  fileToBase64Payload,
  normalizeGroupMemberUid,
} from "./utils/groupAdmin";
import type {
  CreateGroupCandidate,
  CreateGroupLabels,
  CreateGroupSubmitResult,
} from "./components/CreateGroupModal";
import type { GroupAdminLabels, GroupAdminSettings } from "./components/GroupAdminPanel";
import { extractZaloGroupInviteLink, validateZaloGroupInviteUrl } from "./utils/qrSvg";
import {
  playCallCueTone,
  startIncomingRingtone,
} from "./utils/callRingtone";
import {
  canStartVoiceCall,
  classifyCallEndReason,
  formatCallDuration,
  isCameraFailureStatus,
  shouldCaptureLocalVideo,
  shouldShowVideoOverlay,
} from "./utils/callState";
import {
  LocalCameraEncoder,
  RemoteH264Renderer,
  listBrowserCameras,
  type CameraDeviceInfo,
  type LocalCameraStatus,
} from "./utils/videoCallMedia";
import {
  classifySkipTranslation,
  isEffectivelySameText,
  isSameLangCode,
  normalizeLangBase,
} from "./utils/translateFilter";
import {
  AiSummaryBanner,
  AiSummaryHeaderButton,
  AiUnreadSummaryButton,
} from "./components/AiSummarySlot";
import { Composer } from "./components/Composer";
import type { LightboxItem } from "./components/MediaLightbox";
import type { FloatingMediaVideoState } from "./components/MediaVideoPip";
import type { ContactCardCandidate } from "./components/SendContactCardModal";
import { MessageBubble, type MessageTranslationState } from "./components/MessageBubble";
import { PhotoAlbumBubble } from "./components/PhotoAlbumBubble";
import {
  PasscodeLockScreen,
  type PasscodeActiveCallBanner,
} from "./components/PasscodeLockScreen";
import { QrLoginModal } from "./components/QrLoginModal";
import { RelayImage } from "./components/RelayImage";
import type { DensityMode, FontSizeScale, SettingsTab } from "./components/SettingsModal";
import { ThreadAvatar } from "./components/ThreadAvatar";
import { UpdateBanner } from "./components/UpdateBanner";
import type { UpdateInstallProgress } from "./components/UpdateModal";
import {
  FloatingDatePill,
  type FloatingDatePillHandle,
} from "./components/FloatingDatePill";
import {
  HiddenChatPinModal,
  type HiddenChatPinModalMode,
} from "./components/HiddenChatPinModal";
import {
  VirtualizedTimelineRows,
  type TimelineEntryMeta,
  type VirtualizedTimelineHandle,
} from "./components/VirtualizedTimelineRows";
import { groupTimelineEntries } from "./utils/albumLayout";
import {
  collectRecallableMessages,
  computeShiftClickSelection,
  getEntrySelectableMsgIds,
} from "./utils/dragMessageSelect";
import { useTimelineDragSelect } from "./hooks/useTimelineDragSelect";
import {
  formatPopoutWindowTitle,
  mergeSingleThreadDraft,
} from "./utils/popoutWindow";
import {
  computeAnchorScrollDelta,
  estimateTimelineEntryHeight,
  getTimelineEntryKey,
} from "./utils/virtualTimeline";
import { aiStreamStore } from "./stores/aiStreamStore";
import {
  chatStore,
  useChatMessages,
  useChatSelectedId,
  useChatThreads,
} from "./stores/chatStore";
import {
  clampDrawerWidth,
  DRAWER_DEFAULT_WIDTH,
  DRAWER_WIDTH_STORAGE_KEY,
  popDrawerFrame,
  pushDrawerFrame,
  topDrawerFrame,
  type DrawerStackFrame,
} from "./utils/drawerStack";
import { useI18n, type TranslationKey } from "./i18n";
import {
  formatUpdateVersionTag,
  isUpdateBannerVisible,
  loadDismissedUpdateVersion,
  normalizeUpdateVersion,
  saveDismissedUpdateVersion,
} from "./utils/updateBanner";
import {
  DEFAULT_PASSCODE_CONFIG,
  loadPasscodeConfig,
  savePasscodeConfig,
  verifyPasscode,
} from "./utils/passcode";
import {
  applyDownloadProgress,
  type DownloadProgressItem,
} from "./utils/downloadState";
import {
  ATTACHMENT_AUTO_RETRY_MAX,
  MAX_STAGED_ATTACHMENTS,
  appendStagedAttachments,
  collectAllOutboxEntries,
  collectRevocableAttachmentUrls,
  diffRevocableAttachmentUrls,
  findOutboxEntry,
  generateStableClientId,
  getOutboxMessages,
  isDuplicateClientIdError,
  isRetryableAttachmentError,
  isRetryableAttachmentSendError,
  isRevocableBlobUrl,
  markOutboxFailed,
  mergeOutboxIntoMessages,
  reconcileOutboxWithIncomingMessage,
  removeOutboxEntriesForThread,
  removeOutboxEntry,
  removeStagedAttachmentAt,
  runAttachmentSendWithAutoRetry,
  shouldRegenerateAttachmentClientIdOnRetry,
  summarizeThreadOutbox,
  updateOutboxRetryState,
  upsertOutboxEntry,
  type OutboxByThread,
} from "./utils/outboxState";
import {
  decodeBase64DataUrl,
  normalizePhotoBytesForUpload,
} from "./utils/imageNormalize";
import {
  DEFAULT_SHARE_FILE_LIMITS,
  normalizeShareFileLimits,
  isTerminalUploadStage,
  removeUploadProgress,
  upsertUploadProgress,
} from "./utils/uploadLimits";
import {
  applyFolderUnreadFilter,
  countUnreadThreadsInFolder,
  resolveAppRailFolderClick,
  supportsFolderKeyUnreadFilter,
} from "./utils/folderUnreadFilter";
import { buildScreenshotFileName } from "./utils/screenshotEditor";
import {
  DEFAULT_CAPTURE_HIDE_HOTKEY,
  DEFAULT_CAPTURE_INCLUDE_HOTKEY,
  matchesCaptureHotkeyEvent,
} from "./utils/captureHotkeys";
import {
  extractVideoMetaFromFile,
  extractVideoMetaFromUrl,
  formatMediaDuration,
  isVideoFileName,
  type ExtractedVideoMeta,
} from "./utils/videoMeta";
import type { VoiceRecordingResult } from "./components/VoiceRecorderBar";
import { buildComposerMentionMembers, isPlaceholderMemberName } from "./utils/mentions";
import {
  extractAvailableMessageDays,
  findMessageForLocalDate,
  findUnreadMentionMessageIds,
  formatCornerBadgeCount,
  formatLocalInputDate,
  messageMentionsCurrentUser,
  parseLocalDateToStartMs,
} from "./utils/chatNavigation";
import { parsePollPayload } from "./utils/richMessage";
import {
  loadWebAppsConfig,
  saveWebAppsConfig,
  type WebAppItem,
  type WebAppsConfig,
} from "./utils/webApps";
import { collectDownloadableBatchItems } from "./utils/batchSelect";
import type {
  AccountProfile,
  AiApprovalDecision,
  AiConfigDto,
  AiConfigUpdateDto,
  AiStoredMessageDto,
  AiToolApprovalRequest,
  AntigravityInstallProgressDto,
  ZeroClawInstallProgressDto,
  AppUpdateInfo,
  BatchSaveFileItemInput,
  BuiltInRailFolderId,
  CallDevicesDto,
  CallEventEnvelopeDto,
  CallSnapshotDto,
  CallStateDto,
  CallTelemetryDto,
  CallVideoFrameDto,
  CallVideoKeyframeRequestDto,
  ChatFolderDto,
  ConnectionStatus,
  DownloadProgressDto,
  MessageSavedPathEventDto,
  FolderFilter,
  FriendOnlineStatusDto,
  LinkPreviewDto,
  LocalThreadStorageUsageDto,
  MediaHubItemDto,
  MediaStoreItemDto,
  MessageDto,
  MiniAppChatPostSummaryEvent,
  MiniAppGroupDriverKind,
  MiniAppGroupOverviewDto,
  MiniAppInstallDto,
  MiniAppManifestDto,
  MiniAppPermissionDecision,
  MiniAppPermissionDto,
  MiniAppSessionDto,
  MiniAppStoreCatalogItemDto,
  MiniAppStoreInstallResultDto,
  MonitorInfoDto,
  NotificationPrefs,
  NotifyToastPayload,
  LanTezaPeerDto,
  OutgoingMention,
  PasscodeConfig,
  PendingAttachment,
  PhotoAlbumBundle,
  QuickMessageItemDto,
  RailDisplayMode,
  RelayConfigSummary,
  SavedFileResultDto,
  ScheduledMessageDto,
  ShareFileLimitsDto,
  GifItem,
  StickerItem,
  LocalMediaRelinkProgressDto,
  PhoneSyncStatusDto,
  TextStyleSpanDto,
  ThemeMode,
  ThreadDetailsDto,
  ThreadDto,
  ThreadMemberDto,
  TranslateConfigSummary,
  TypingEventDto,
  UploadProgressEntry,
  UserProfileDto,
} from "./types";

const AI_AUTO_PROBE_COMPLETED_KEY = "teza.aiAutoProbeCompleted";

function getDraftsStorageKey(uid?: string | null): string {
  const clean = (uid ?? "").trim();
  return clean ? `litechat.drafts.${clean}` : "litechat.drafts";
}

function isUploadCancelledError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  return raw.toLowerCase().includes("đã hủy tải tệp lên");
}

function isRestrictedExtensionError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const lower = raw.toLowerCase();
  return (
    lower.includes("không hỗ trợ gửi trực tiếp") ||
    lower.includes("không được hỗ trợ gửi trực tiếp") ||
    lower.includes("định dạng .")
  );
}

function hasCompletedAiAutoProbe(): boolean {
  try {
    return localStorage.getItem(AI_AUTO_PROBE_COMPLETED_KEY) === "1";
  } catch {
    return false;
  }
}

function markAiAutoProbeCompleted(): void {
  try {
    localStorage.setItem(AI_AUTO_PROBE_COMPLETED_KEY, "1");
  } catch {
    // Ignore storage quota errors
  }
}

const ActiveCallBar = lazy(() =>
  import("./components/ActiveCallBar").then((m) => ({ default: m.ActiveCallBar })),
);
const AddGroupMembersModal = lazy(() =>
  import("./components/AddGroupMembersModal").then((m) => ({ default: m.AddGroupMembersModal })),
);
const AiChatPanel = lazy(() => import("./components/AiChatPanel"));
const CreateGroupModal = lazy(() =>
  import("./components/CreateGroupModal").then((m) => ({ default: m.CreateGroupModal })),
);
const CreatePollModal = lazy(() =>
  import("./components/CreatePollModal").then((m) => ({ default: m.CreatePollModal })),
);
const GroupAdminPanel = lazy(() =>
  import("./components/GroupAdminPanel").then((m) => ({ default: m.GroupAdminPanel })),
);
const GroupBoardPanel = lazy(() =>
  import("./components/GroupBoardPanel").then((m) => ({ default: m.GroupBoardPanel })),
);
const JoinGroupByLinkModal = lazy(() =>
  import("./components/JoinGroupByLinkModal").then((m) => ({ default: m.JoinGroupByLinkModal })),
);
const CreateReminderModal = lazy(() =>
  import("./components/CreateReminderModal").then((m) => ({ default: m.CreateReminderModal })),
);
const SendContactCardModal = lazy(() =>
  import("./components/SendContactCardModal").then((m) => ({
    default: m.SendContactCardModal,
  })),
);
const DownloadOverlay = lazy(() =>
  import("./components/DownloadOverlay").then((m) => ({ default: m.DownloadOverlay })),
);
const FindUserModal = lazy(() =>
  import("./components/FindUserModal").then((m) => ({ default: m.FindUserModal })),
);
const FolderEditorModal = lazy(() =>
  import("./components/FolderEditorModal").then((m) => ({ default: m.FolderEditorModal })),
);
import type { ForwardCaptureAttachment } from "./components/ForwardModal";
const ForwardModal = lazy(() =>
  import("./components/ForwardModal").then((m) => ({ default: m.ForwardModal })),
);
const FriendRequestsModal = lazy(() => import("./components/FriendRequestsModal"));
const ContactsView = lazy(() => import("./components/ContactsView"));
const IncomingCallModal = lazy(() =>
  import("./components/IncomingCallModal").then((m) => ({ default: m.IncomingCallModal })),
);
const MediaLightbox = lazy(() =>
  import("./components/MediaLightbox").then((m) => ({ default: m.MediaLightbox })),
);
const MediaHubModal = lazy(() => import("./components/MediaHubModal"));
const PhoneSyncModal = lazy(() => import("./components/PhoneSyncModal"));
import { PhoneSyncSidebarPill } from "./components/PhoneSyncSidebarPill";
import { TezaPresenceProvider } from "./contexts/TezaPresenceContext";
const MediaVideoPip = lazy(() =>
  import("./components/MediaVideoPip").then((m) => ({ default: m.MediaVideoPip })),
);
const NavDrawer = lazy(() =>
  import("./components/NavDrawer").then((m) => ({ default: m.NavDrawer })),
);
const QuickMessagesModal = lazy(() =>
  import("./components/QuickMessagesModal").then((m) => ({ default: m.QuickMessagesModal })),
);
const QuickSearchModal = lazy(() =>
  import("./components/QuickSearchModal").then((m) => ({ default: m.QuickSearchModal })),
);
const ReplyThreadPanel = lazy(() =>
  import("./components/ReplyThreadPanel").then((m) => ({ default: m.ReplyThreadPanel })),
);
const ScheduledMessagesModal = lazy(() => import("./components/ScheduledMessagesModal"));
const ScreenshotEditorModal = lazy(() =>
  import("./components/ScreenshotEditorModal").then((m) => ({ default: m.ScreenshotEditorModal })),
);
const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal })),
);
const StickerStoreModal = lazy(() =>
  import("./components/StickerStoreModal").then((m) => ({ default: m.StickerStoreModal })),
);
const LocalHistoryBackupModal = lazy(() =>
  import("./components/LocalHistoryBackupModal").then((m) => ({
    default: m.LocalHistoryBackupModal,
  })),
);
import { DirectHistoryRestoreBanner } from "./components/DirectHistoryRestoreBanner";
import type { LocalHistoryBackupTab } from "./components/LocalHistoryBackupModal";
import { shouldShowDirectHistoryRestoreBanner } from "./utils/historyRestore";
const TranslateSettingsModal = lazy(() =>
  import("./components/TranslateSettingsModal").then((m) => ({
    default: m.TranslateSettingsModal,
  })),
);
const UpdateModal = lazy(() =>
  import("./components/UpdateModal").then((m) => ({ default: m.UpdateModal })),
);
const UserProfileModal = lazy(() =>
  import("./components/UserProfileModal").then((m) => ({ default: m.UserProfileModal })),
);
const VideoCallOverlay = lazy(() =>
  import("./components/VideoCallOverlay").then((m) => ({ default: m.VideoCallOverlay })),
);
import {
  getMissingSensitivePermissions,
  isMiniAppPermissionDeclared,
  mergeComposerInsertText,
  partitionGroupBindings,
  sanitizePngFilename,
  shouldCloseMiniAppSessionOnThreadChange,
} from "./utils/miniAppBridge";
import { formatTezaAppPreview, parseTezaAppMessage } from "./utils/tezaAppMessage";
import type { MiniAppForwardedEvent, MiniAppGroupDbPushEvent } from "./components/MiniAppFrame";
const MiniAppSidePanel = lazy(() =>
  import("./components/MiniAppSidePanel").then((m) => ({ default: m.MiniAppSidePanel })),
);
const MiniAppPermissionModal = lazy(() =>
  import("./components/MiniAppPermissionModal").then((m) => ({
    default: m.MiniAppPermissionModal,
  })),
);
const MiniAppPostSummaryModal = lazy(() =>
  import("./components/MiniAppPermissionModal").then((m) => ({
    default: m.MiniAppPostSummaryModal,
  })),
);
const MiniAppQuickBuilderModal = lazy(() =>
  import("./components/MiniAppQuickBuilderModal").then((m) => ({
    default: m.MiniAppQuickBuilderModal,
  })),
);
const WebAppHub = lazy(() =>
  import("./components/WebAppHub").then((m) => ({ default: m.WebAppHub })),
);
const WebAppWorkspace = lazy(() =>
  import("./components/WebAppWorkspace").then((m) => ({ default: m.WebAppWorkspace })),
);

const FOLDER_ICON_MAP: Record<string, typeof Folder> = {
  folder: Folder,
  briefcase: Briefcase,
  star: Star,
  heart: Heart,
  users: Users,
  user: User,
  tag: Tag,
  bookmark: Bookmark,
  flame: Flame,
  shield: Shield,
};

function renderFolderIcon(iconId: string, className = "h-5 w-5") {
  const Icon = FOLDER_ICON_MAP[iconId] ?? Folder;
  return <Icon className={className} />;
}

const TRANSLATE_LANG_OPTIONS = [
  { code: "VI", label: "Tiếng Việt (VI)" },
  { code: "EN", label: "English (EN)" },
  { code: "JA", label: "日本語 (JA)" },
  { code: "KO", label: "한국어 (KO)" },
  { code: "ZH", label: "中文 (ZH)" },
  { code: "FR", label: "Français (FR)" },
  { code: "DE", label: "Deutsch (DE)" },
  { code: "RU", label: "Русский (RU)" },
  { code: "TH", label: "ภาษาไทย (TH)" },
  { code: "ID", label: "Bahasa Indonesia (ID)" },
];

const FOLDERS: { id: FolderFilter; labelKey: TranslationKey; icon: typeof MessageSquare }[] = [
  { id: "priority", labelKey: "folderPriority", icon: Star },
  { id: "low_priority", labelKey: "folderLowPriority", icon: ArrowDownCircle },
  { id: "all", labelKey: "folderAll", icon: MessagesSquare },
  { id: "cloud", labelKey: "folderCloud", icon: Bookmark },
];

const DEFAULT_CALL_STATE: CallStateDto = {
  available: false,
  unavailable_reason: null,
  phase: "idle",
  active: null,
};

export interface AppProps {
  popoutThreadId?: string | null;
  popoutTitleHint?: string;
}

export default function App({
  popoutThreadId = null,
  popoutTitleHint = "",
}: AppProps = {}) {
  const isPopoutMode = Boolean(popoutThreadId);
  const [popoutAlwaysOnTop, setPopoutAlwaysOnTop] = useState(false);
  const { lang, translateCode, t } = useI18n();
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem("litechat.theme");
    return saved === "night-blue" ||
      saved === "dark" ||
      saved === "light" ||
      saved === "zalo-light" ||
      saved === "triforce"
      ? saved
      : "zalo-light";
  });
  const [authChecking, setAuthChecking] = useState(true);
  const [authed, setAuthed] = useState(false);
  const [qrSvg, setQrSvg] = useState("");
  const [qrStatus, setQrStatus] = useState(() => t("qrStatusInit"));
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrTimeoutSec, setQrTimeoutSec] = useState<number | null>(null);
  const [qrIssuedAtMs, setQrIssuedAtMs] = useState<number | null>(null);
  const [qrRefreshing, setQrRefreshing] = useState(false);
  const [connStatus, setConnStatus] = useState<ConnectionStatus>("connecting");
  const [syncing, setSyncing] = useState(false);
  const [toastError, setToastError] = useState<string | null>(null);

  const [folder, setFolder] = useState<string>("priority");
  const [folderUnreadOnly, setFolderUnreadOnly] = useState<boolean>(false);
  const folderUnreadOnlyRef = useRef<boolean>(false);
  folderUnreadOnlyRef.current = folderUnreadOnly;
  const [unreadFilterPreservedId, setUnreadFilterPreservedId] = useState<string | null>(null);
  const [deleteForEveryoneTarget, setDeleteForEveryoneTarget] = useState<{
    threadId: string;
    msg: MessageDto;
  } | null>(null);
  const [deleteForEveryoneBusy, setDeleteForEveryoneBusy] = useState(false);
  const [customFolders, setCustomFolders] = useState<ChatFolderDto[]>([]);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<ChatFolderDto | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ folder: ChatFolderDto; x: number; y: number } | null>(
    null,
  );
  const [categoryDropdownOpen, setCategoryDropdownOpen] = useState(false);
  const lastBuiltInFolderRef = useRef<FolderFilter>("priority");
  const [hasHiddenPin, setHasHiddenPin] = useState(false);
  const [hiddenPinSearchMatched, setHiddenPinSearchMatched] = useState(false);
  const [hiddenListUnlocked, setHiddenListUnlocked] = useState(false);
  const [hiddenPinModal, setHiddenPinModal] = useState<{
    mode: HiddenChatPinModalMode;
    targetThread?: ThreadDto | null;
  } | null>(null);
  const threads = useChatThreads();
  const setThreads = chatStore.setThreads;
  const [filterText, setFilterText] = useState("");
  const selectedId = useChatSelectedId();
  const setSelectedId = chatStore.setSelectedId;
  const messages = useChatMessages();
  const setMessages = chatStore.setMessages;
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [hasNewerHistory, setHasNewerHistory] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadingOlderRef = useRef(false);
  const [replyTo, setReplyTo] = useState<MessageDto | null>(null);
  const [replyFocusSeq, setReplyFocusSeq] = useState(0);
  const [activeDownloads, setActiveDownloads] = useState<DownloadProgressItem[]>([]);
  const [completedDownload, setCompletedDownload] = useState<SavedFileResultDto | null>(null);
  const [activeThreadRootId, setActiveThreadRootId] = useState<string | null>(null);
  const [localThreadLinks, setLocalThreadLinks] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem("litechat.threadLinks");
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [outboxByThread, setOutboxByThread] = useState<OutboxByThread>({});
  const [shareFileLimits, setShareFileLimits] = useState<ShareFileLimitsDto>(
    DEFAULT_SHARE_FILE_LIMITS,
  );
  const [activeUploads, setActiveUploads] = useState<UploadProgressEntry[]>([]);
  const cancelledUploadIdsRef = useRef<Set<string>>(new Set());
  const uploadSeqRef = useRef(0);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [lightboxState, setLightboxState] = useState<{
    items: LightboxItem[];
    index: number;
  } | null>(null);
  const [floatingMediaVideo, setFloatingMediaVideo] = useState<FloatingMediaVideoState | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerStack, setDrawerStack] = useState<DrawerStackFrame[]>([]);
  const activeDrawerFrame = topDrawerFrame(drawerStack);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [threadDetails, setThreadDetails] = useState<ThreadDetailsDto | null>(null);
  const [groupMembersCache, setGroupMembersCache] = useState<Record<string, ThreadMemberDto[]>>(
    {},
  );
  const detailsFetchKeyRef = useRef<string | null>(null);
  const detailsInFlightRef = useRef<string | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsTab, setDetailsTab] = useState<"media" | "files" | "links">("media");
  const [drawerLimits, setDrawerLimits] = useState({ media: 18, files: 20, links: 25 });
  const [drawerMemberQuery, setDrawerMemberQuery] = useState("");
  const [drawerMediaQuery, setDrawerMediaQuery] = useState("");
  const [drawerSenderFilter, setDrawerSenderFilter] = useState("");
  const [drawerFileSubFilter, setDrawerFileSubFilter] = useState<"all" | "doc" | "archive">("all");
  const [drawerContextMenu, setDrawerContextMenu] = useState<{
    x: number;
    y: number;
    item: MessageDto;
    tab: "media" | "files" | "links";
  } | null>(null);
  const [activeThreadStorageUsage, setActiveThreadStorageUsage] =
    useState<LocalThreadStorageUsageDto | null>(null);
  const [threadCleanupOpen, setThreadCleanupOpen] = useState(false);
  const [threadCleanupDeleteMsgs, setThreadCleanupDeleteMsgs] = useState(false);
  const [threadCleanupIncludePinned, setThreadCleanupIncludePinned] = useState(false);
  const [threadCleanupKinds, setThreadCleanupKinds] = useState({
    photo: true,
    video: true,
    file: true,
    voice: true,
  });
  const [threadCleanupBusy, setThreadCleanupBusy] = useState(false);
  const [mediaHubOpen, setMediaHubOpen] = useState(false);
  const [mediaHubInitialThreadId, setMediaHubInitialThreadId] = useState<string | null>(null);
  const [phoneSyncModalOpen, setPhoneSyncModalOpen] = useState(false);
  const [phoneSyncPostLoginBanner, setPhoneSyncPostLoginBanner] = useState(false);
  const [phoneSyncStatus, setPhoneSyncStatus] = useState<PhoneSyncStatusDto | null>(null);
  const [phoneRelinkProgress, setPhoneRelinkProgress] = useState<LocalMediaRelinkProgressDto | null>(
    null,
  );
  const [phoneSyncSawActive, setPhoneSyncSawActive] = useState(false);
  const [phoneSyncPillDismissedKey, setPhoneSyncPillDismissedKey] = useState<string | null>(null);
  const phoneSyncTempKeyPromptedUidRef = useRef<string | null>(null);
  const [aliasEditing, setAliasEditing] = useState(false);
  const [aliasDraft, setAliasDraft] = useState("");
  const [aliasSaving, setAliasSaving] = useState(false);
  const [serverMediaStoreCache, setServerMediaStoreCache] = useState<
    Record<
      string,
      Partial<
        Record<
          "media" | "files" | "links",
          {
            items: MediaStoreItemDto[];
            hasMore: boolean;
            lastId: string | null;
            loading: boolean;
            fetched: boolean;
          }
        >
      >
    >
  >({});
  const serverMediaStoreCacheRef = useRef(serverMediaStoreCache);
  serverMediaStoreCacheRef.current = serverMediaStoreCache;
  const [serverMediaStoreRefreshTick, setServerMediaStoreRefreshTick] = useState(0);
  const [typingByThread, setTypingByThread] = useState<
    Record<string, Array<{ senderId: string; ts: number }>>
  >({});
  const [threadMenu, setThreadMenu] = useState<{ thread: ThreadDto; x: number; y: number } | null>(
    null,
  );
  const [threadMenuTop, setThreadMenuTop] = useState<number | null>(null);
  const [folderMenuConfirmDelete, setFolderMenuConfirmDelete] = useState(false);
  const [myProfile, setMyProfile] = useState<AccountProfile | null>(null);
  const [profileUid, setProfileUid] = useState<string | null>(null);
  const [profileInitial, setProfileInitial] = useState<UserProfileDto | null>(null);
  const [findUserOpen, setFindUserOpen] = useState(false);
  const [findUserInitialPhone, setFindUserInitialPhone] = useState("");
  const [friendRequestsOpen, setFriendRequestsOpen] = useState(false);
  const [pendingFriendRequestsCount, setPendingFriendRequestsCount] = useState(0);
  const [pendingGroupInvitesCount, setPendingGroupInvitesCount] = useState(0);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [onlineByUid, setOnlineByUid] = useState<Record<string, FriendOnlineStatusDto>>({});
  const [sidebarMutualGroupsByUid, setSidebarMutualGroupsByUid] = useState<
    Record<string, string[]>
  >({});
  const [sidebarMutualEpoch, setSidebarMutualEpoch] = useState(0);
  const [socialNotice, setSocialNotice] = useState<{
    text: string;
    tone: "info" | "success" | "warn" | "error";
    action?: { label: string; onClick: () => void };
  } | null>(null);
  const [leaveGroupTarget, setLeaveGroupTarget] = useState<ThreadDto | null>(null);
  const [leaveGroupSilent, setLeaveGroupSilent] = useState(false);
  const [leaveGroupBusy, setLeaveGroupBusy] = useState(false);
  const [leaveGroupError, setLeaveGroupError] = useState<string | null>(null);
  const [deleteThreadTarget, setDeleteThreadTarget] = useState<ThreadDto | null>(null);
  const [deleteThreadBusy, setDeleteThreadBusy] = useState(false);
  const [deleteThreadError, setDeleteThreadError] = useState<string | null>(null);
  const [kickTarget, setKickTarget] = useState<{
    groupId: string;
    member: ThreadMemberDto;
  } | null>(null);
  const [kickBusy, setKickBusy] = useState(false);
  const [kickError, setKickError] = useState<string | null>(null);
  const [kickBlockRejoin, setKickBlockRejoin] = useState(false);
  const [deputyBusyUid, setDeputyBusyUid] = useState<string | null>(null);
  const deputyBusyRef = useRef<string | null>(null);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [joinGroupLinkOpen, setJoinGroupLinkOpen] = useState(false);
  const [joinGroupInitialLink, setJoinGroupInitialLink] = useState("");
  const [boardRefreshTick, setBoardRefreshTick] = useState(0);
  const [addMembersOpen, setAddMembersOpen] = useState(false);
  const [createReminderOpen, setCreateReminderOpen] = useState(false);
  const [sendContactCardOpen, setSendContactCardOpen] = useState(false);
  const [createPollOpen, setCreatePollOpen] = useState(false);
  const [capturingScreen, setCapturingScreen] = useState(false);
  const [captureHotkeys, setCaptureHotkeys] = useState<{
    hide_hotkey: string;
    include_hotkey: string;
  }>({
    hide_hotkey: DEFAULT_CAPTURE_HIDE_HOTKEY,
    include_hotkey: DEFAULT_CAPTURE_INCLUDE_HOTKEY,
  });
  const captureHotkeysRef = useRef(captureHotkeys);
  captureHotkeysRef.current = captureHotkeys;
  const [hideWindowOnCapture, setHideWindowOnCapture] = useState(
    () => localStorage.getItem("teza.screenshotHideWindow") !== "0",
  );
  const [screenshotEditor, setScreenshotEditor] = useState<{
    sourceUrl: string;
    revokeUrl?: string;
    initialMode: "crop" | "annotate";
    editingAttachmentId?: string | null;
    monitors: MonitorInfoDto[];
    activeMonitorIndex: number | null;
    canRecapture: boolean;
  } | null>(null);
  const [forwardMessages, setForwardMessages] = useState<MessageDto[]>([]);
  const [forwardCaptureAttachment, setForwardCaptureAttachment] =
    useState<ForwardCaptureAttachment | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedMsgIds, setSelectedMsgIds] = useState<Set<string>>(() => new Set());
  const [bulkRecalling, setBulkRecalling] = useState(false);
  const lastSelectAnchorMsgIdRef = useRef<string | null>(null);
  const orderedSelectableMsgIdsRef = useRef<string[]>([]);
  const [pinnedMessages, setPinnedMessages] = useState<MessageDto[]>([]);
  const [pinnedIdx, setPinnedIdx] = useState(0);
  const [pinnedListOpen, setPinnedListOpen] = useState(false);
  const [dismissedPinBannerByThread, setDismissedPinBannerByThread] = useState<
    Record<string, string[]>
  >({});
  const [confirmUnpinId, setConfirmUnpinId] = useState<string | null>(null);
  const [pinnedFilterQuery, setPinnedFilterQuery] = useState("");
  const [detailsRefreshTick, setDetailsRefreshTick] = useState(0);
  const [windowWidth, setWindowWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  const [mobilePane, setMobilePane] = useState<"list" | "chat">(() =>
    isPopoutMode ? "chat" : "list",
  );
  const [threadRenderLimit, setThreadRenderLimit] = useState(100);
  const [translateCfg, setTranslateCfg] = useState<TranslateConfigSummary | null>(null);
  const [translateModalOpen, setTranslateModalOpen] = useState(false);
  const [translationsByMsg, setTranslationsByMsg] = useState<
    Record<string, MessageTranslationState>
  >({});
  const [threadAutoTranslate, setThreadAutoTranslate] = useState<Record<string, string>>({});
  const [threadTranslating, setThreadTranslating] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [unreadBelow, setUnreadBelow] = useState(0);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [datePickerValue, setDatePickerValue] = useState("");
  const [dateJumpBusy, setDateJumpBusy] = useState(false);
  const [liveUnreadMentionIds, setLiveUnreadMentionIds] = useState<Set<string>>(() => new Set());
  const [visitedMentionIds, setVisitedMentionIds] = useState<Set<string>>(() => new Set());
  const [dragHover, setDragHover] = useState(false);
  const [fontSize, setFontSize] = useState<FontSizeScale>(() => {
    const raw = localStorage.getItem("litechat.fontSize");
    return raw === "sm" || raw === "lg" ? raw : "md";
  });
  const [density, setDensity] = useState<DensityMode>(() =>
    localStorage.getItem("litechat.density") === "compact" ? "compact" : "comfortable",
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("notifications");
  const [dismissedRestoreBannerIds, setDismissedRestoreBannerIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [gdriveRestoreBusy, setGdriveRestoreBusy] = useState(false);
  const [localBackupModalState, setLocalBackupModalState] = useState<{
    open: boolean;
    tab: LocalHistoryBackupTab;
  }>({ open: false, tab: "export" });
  const [navDrawerOpen, setNavDrawerOpen] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiConfigDto | null>(null);
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [showTezaAiCard, setShowTezaAiCard] = useState<boolean>(
    () => localStorage.getItem("teza.showAiCard") !== "0",
  );
  const [aiMessages, setAiMessages] = useState<AiStoredMessageDto[]>([]);
  const [aiSessions, setAiSessions] = useState<AiSessionDto[]>([]);
  const [activeAiSessionId, setActiveAiSessionId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem("teza.aiActiveSessionId");
      return saved && saved.trim() ? saved.trim() : "default";
    } catch {
      return "default";
    }
  });
  const [aiIsStreaming, setAiIsStreaming] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [pendingAiApprovals, setPendingAiApprovals] = useState<AiToolApprovalRequest[]>([]);
  const [aiEmergencyStopping, setAiEmergencyStopping] = useState(false);
  const [aiDraftBySession, setAiDraftBySession] = useState<Record<string, string>>({});
  const [aiUnreadCompletedCount, setAiUnreadCompletedCount] = useState(0);
  const [aiBackgroundNotice, setAiBackgroundNotice] = useState<{
    tone: "done" | "error";
    preview: string;
    sessionId?: string;
  } | null>(null);
  const [quickApprovalBusyId, setQuickApprovalBusyId] = useState<string | null>(null);
  const [quickApprovalNow, setQuickApprovalNow] = useState<number>(() => Date.now());
  const [activeAttachmentUploadIds, setActiveAttachmentUploadIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [schedules, setSchedules] = useState<ScheduledMessageDto[]>([]);
  const [schedulesLoading, setSchedulesLoading] = useState(false);
  const [scheduledModalOpen, setScheduledModalOpen] = useState(false);
  const [scheduledInitialThreadId, setScheduledInitialThreadId] = useState<string | null>(null);
  const [scheduleAlertNotice, setScheduleAlertNotice] = useState<{
    text: string;
    tone: "warn" | "error";
  } | null>(null);
  const [muteTickNow, setMuteTickNow] = useState(() => Date.now());
  const aiIsStreamingRef = useRef(false);
  const aiSendSeqRef = useRef(0);
  const activeAiSessionIdRef = useRef(activeAiSessionId);
  activeAiSessionIdRef.current = activeAiSessionId;
  const aiSessionsRef = useRef<AiSessionDto[]>(aiSessions);
  aiSessionsRef.current = aiSessions;
  const aiCancelRequestedRef = useRef(false);
  const [notifyPrefs, setNotifyPrefs] = useState<NotificationPrefs>(() => loadNotifyPrefs());
  const [blockedStickersCfg, setBlockedStickersCfg] = useState<BlockedStickersConfig>(() =>
    loadBlockedStickersConfig(),
  );
  const [recalledDisplayMode, setRecalledDisplayMode] = useState<RecalledMessageDisplayMode>(() =>
    loadRecalledDisplayMode(),
  );
  const [sendOnEnter, setSendOnEnter] = useState<boolean>(
    () => localStorage.getItem("teza.sendOnEnter") !== "0",
  );
  const [stickerSuggestEnabled, setStickerSuggestEnabled] = useState<boolean>(
    () => localStorage.getItem("teza.stickerSuggestEnabled") !== "0",
  );
  const [webNotifyToast, setWebNotifyToast] = useState<NotifyToastPayload | null>(null);
  const [webToastHovered, setWebToastHovered] = useState(false);
  const [drawerMuteOpen, setDrawerMuteOpen] = useState(false);
  const [hiddenBuiltInFolders, setHiddenBuiltInFolders] = useState<BuiltInRailFolderId[]>(() => {
    try {
      const raw = localStorage.getItem("litechat.hiddenBuiltInFolders");
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (x): x is BuiltInRailFolderId =>
          x === "low_priority" || x === "all" || x === "cloud",
      );
    } catch {
      return [];
    }
  });
  const [passcodeCfg, setPasscodeCfg] = useState<PasscodeConfig>(() => loadPasscodeConfig());
  const [isLocked, setIsLocked] = useState<boolean>(() =>
    isPopoutMode ? false : loadPasscodeConfig().enabled,
  );
  const [threadMenuFoldersExpanded, setThreadMenuFoldersExpanded] = useState(false);
  const [threadMenuTtlExpanded, setThreadMenuTtlExpanded] = useState(false);
  const [quickMessages, setQuickMessages] = useState<QuickMessageItemDto[]>([]);
  const [quickMessagesLoading, setQuickMessagesLoading] = useState(false);
  const [quickMessagesModalOpen, setQuickMessagesModalOpen] = useState(false);
  const [stickerStoreOpen, setStickerStoreOpen] = useState(false);
  const [stickerStoreInitialCateId, setStickerStoreInitialCateId] = useState<number | null>(null);
  const [batchDownloadProgress, setBatchDownloadProgress] = useState<{
    done: number;
    total: number;
    file_name: string;
  } | null>(null);
  const [savingToCloud, setSavingToCloud] = useState(false);
  const [threadTtlSavingId, setThreadTtlSavingId] = useState<string | null>(null);
  const drawerTtlSectionRef = useRef<HTMLDivElement | null>(null);
  const [railDisplayMode, setRailDisplayMode] = useState<RailDisplayMode>(() => {
    const raw = localStorage.getItem("teza.railDisplayMode");
    return raw === "icon-only" || raw === "text-only" ? raw : "icon-text";
  });
  const [webAppsCfg, setWebAppsCfg] = useState<WebAppsConfig>(() => loadWebAppsConfig());
  const [activeWebAppId, setActiveWebAppId] = useState<string | null>(null);
  const [lastOpenedWebAppId, setLastOpenedWebAppId] = useState<string | null>(null);
  const [webAppHubOpen, setWebAppHubOpen] = useState<boolean>(false);

  // Teza Mini Apps state (Phase 1 + Phase 2)
  const [miniApps, setMiniApps] = useState<MiniAppInstallDto[]>([]);
  const [miniAppsLoading, setMiniAppsLoading] = useState<boolean>(false);
  const [miniAppSidePanelOpen, setMiniAppSidePanelOpen] = useState<boolean>(false);
  const [miniAppFullMode, setMiniAppFullMode] = useState<boolean>(false);
  const [activeMiniAppSession, setActiveMiniAppSession] = useState<MiniAppSessionDto | null>(null);
  const [miniAppSessionLoading, setMiniAppSessionLoading] = useState<boolean>(false);
  const [miniAppSessionError, setMiniAppSessionError] = useState<string | null>(null);
  const [activeMiniAppPermissions, setActiveMiniAppPermissions] = useState<MiniAppPermissionDto[]>(
    [],
  );
  const [groupMiniAppOverview, setGroupMiniAppOverview] =
    useState<MiniAppGroupOverviewDto | null>(null);
  const [groupMiniAppsLoading, setGroupMiniAppsLoading] = useState<boolean>(false);
  const [forwardedToMiniApp, setForwardedToMiniApp] = useState<MiniAppForwardedEvent | null>(null);
  const forwardedMiniAppSeqRef = useRef(0);
  const [groupDbUpdateForMiniApp, setGroupDbUpdateForMiniApp] =
    useState<MiniAppGroupDbPushEvent | null>(null);
  const groupDbUpdateSeqRef = useRef(0);
  const [miniAppQuickBuilderCtx, setMiniAppQuickBuilderCtx] = useState<{
    open: boolean;
    groupId: string | null;
    groupTitle: string | null;
  }>({ open: false, groupId: null, groupTitle: null });
  const activeMiniAppSessionRef = useRef<MiniAppSessionDto | null>(null);
  activeMiniAppSessionRef.current = activeMiniAppSession;
  const miniAppsRef = useRef<MiniAppInstallDto[]>([]);
  miniAppsRef.current = miniApps;
  const groupMiniAppOverviewRef = useRef<MiniAppGroupOverviewDto | null>(null);
  groupMiniAppOverviewRef.current = groupMiniAppOverview;
  const [miniAppPermModal, setMiniAppPermModal] = useState<{
    manifest: MiniAppManifestDto;
    requestedPermissions: string[];
    sha256?: string;
    threadId?: string | null;
    threadTitle?: string | null;
    onResolved?: (allowed: boolean) => void;
  } | null>(null);
  const [miniAppPermModalBusy, setMiniAppPermModalBusy] = useState(false);
  const [miniAppPostSummaryReq, setMiniAppPostSummaryReq] =
    useState<MiniAppChatPostSummaryEvent | null>(null);
  const [miniAppPostSummarySending, setMiniAppPostSummarySending] = useState(false);
  const [pendingAiMiniAppBuild, setPendingAiMiniAppBuild] = useState<{
    groupId?: string;
    groupTitle?: string;
    customPrompt?: string;
  } | null>(null);
  const [enablingMiniAppBuilder, setEnablingMiniAppBuilder] = useState(false);
  const [closeToTray, setCloseToTray] = useState<boolean>(
    () => localStorage.getItem("litechat.closeToTray") !== "0",
  );
  const [inChatSearchOpen, setInChatSearchOpen] = useState(false);
  const [inChatSearchQuery, setInChatSearchQuery] = useState("");
  const [inChatSearchSender, setInChatSearchSender] = useState("");
  const [inChatSearchFromDate, setInChatSearchFromDate] = useState("");
  const [inChatSearchToDate, setInChatSearchToDate] = useState("");
  const [inChatSearchUrgentOnly, setInChatSearchUrgentOnly] = useState(false);
  const [inChatDeepResults, setInChatDeepResults] = useState<MessageDto[] | null>(null);
  const [inChatSearchBusy, setInChatSearchBusy] = useState(false);
  const [inChatMatchIdx, setInChatMatchIdx] = useState(0);
  const [unreadDividerCount, setUnreadDividerCount] = useState(0);
  const [unreadWatermarkTs, setUnreadWatermarkTs] = useState(0);
  const [draftsByThread, setDraftsByThread] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem("litechat.drafts");
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [buzzShaking, setBuzzShaking] = useState(false);
  const [buzzToast, setBuzzToast] = useState<{
    threadId: string;
    threadTitle: string;
    senderName: string;
    streak: number;
    nonce: number;
  } | null>(null);
  const [buzzToastHovered, setBuzzToastHovered] = useState(false);
  const [buzzCooldownUntil, setBuzzCooldownUntil] = useState<Record<string, number>>({});
  const buzzSendingThreadRef = useRef<Set<string>>(new Set());
  const [buzzNow, setBuzzNow] = useState(() => Date.now());
  const [shareTezaPresence, setShareTezaPresence] = useState<boolean>(() =>
    loadTezaPresenceShareEnabled(),
  );
  const [lanTezaPeersByUid, setLanTezaPeersByUid] = useState<Record<string, LanTezaPeerDto>>({});
  const [passiveTezaPeersByUid, setPassiveTezaPeersByUid] = useState<
    Record<string, PassiveTezaPeerRecord>
  >({});
  const passiveTezaPeersRef = useRef<Record<string, PassiveTezaPeerRecord>>({});
  passiveTezaPeersRef.current = passiveTezaPeersByUid;
  const cliWatermarkTrackerRef = useRef<CliWatermarkTracker>(new Map());
  const [appVersion, setAppVersion] = useState("0.6.1");
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(() =>
    loadDismissedUpdateVersion(),
  );
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [lastUpdateCheckAt, setLastUpdateCheckAt] = useState<number | null>(null);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateInstallProgress, setUpdateInstallProgress] = useState<UpdateInstallProgress | null>(
    null,
  );
  const [updateInstallError, setUpdateInstallError] = useState<string | null>(null);
  const [relayCfg, setRelayCfg] = useState<RelayConfigSummary | null>(null);
  const [relayCfgLoaded, setRelayCfgLoaded] = useState(false);
  const [focusRelaySettings, setFocusRelaySettings] = useState(false);
  const [callState, setCallState] = useState<CallStateDto>(DEFAULT_CALL_STATE);
  const [callTelemetry, setCallTelemetry] = useState<CallTelemetryDto | null>(null);
  const [callDevices, setCallDevices] = useState<CallDevicesDto | null>(null);
  const [callDevicesLoading, setCallDevicesLoading] = useState(false);
  const [callActionBusy, setCallActionBusy] = useState(false);
  const [callHangupBusy, setCallHangupBusy] = useState(false);
  const [activeCallDevicesOpen, setActiveCallDevicesOpen] = useState(false);
  const [callNotice, setCallNotice] = useState<{
    text: string;
    tone: "info" | "warn" | "error";
  } | null>(null);
  const [videoOverlayMode, setVideoOverlayMode] = useState<"expanded" | "floating" | "minimized">(
    "expanded",
  );
  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [localCameraStatus, setLocalCameraStatus] = useState<LocalCameraStatus>("idle");
  const [localCameraError, setLocalCameraError] = useState<string | null>(null);
  const [cameraDevices, setCameraDevices] = useState<CameraDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(
    () => localStorage.getItem("teza.callCameraId") || null,
  );
  const [hasRemoteVideoFrame, setHasRemoteVideoFrame] = useState(false);
  const [remoteVideoDims, setRemoteVideoDims] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem("litechat.sidebarWidth"));
    return Number.isFinite(raw) && raw >= 240 && raw <= 440 ? raw : 308;
  });
  const [drawerWidth, setDrawerWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem(DRAWER_WIDTH_STORAGE_KEY));
    return Number.isFinite(raw) && raw > 0
      ? clampDrawerWidth(raw, window.innerWidth, false)
      : DRAWER_DEFAULT_WIDTH;
  });
  const [drawerMembersOpen, setDrawerMembersOpen] = useState(false);
  const [drawerSettingsOpen, setDrawerSettingsOpen] = useState(false);
  const [drawerIdCopied, setDrawerIdCopied] = useState(false);

  const selectedIdRef = useRef<string | null>(null);
  const messagesRef = useRef<MessageDto[]>(messages);
  const pollRefreshTimersRef = useRef<Map<number, number>>(new Map());
  const folderRef = useRef<string>(folder);
  const filterTextRef = useRef<string>(filterText);
  const threadsRef = useRef<ThreadDto[]>(threads);
  const visibleThreadsRef = useRef<ThreadDto[]>([]);
  const sidebarListRef = useRef<HTMLDivElement | null>(null);
  const pendingSidebarScrollIdRef = useRef<string | null>(null);
  const reactionSeqCounterRef = useRef(0);
  const reactionSeqByMsgRef = useRef<Map<string, number>>(new Map());
  const notifyPrefsRef = useRef<NotificationPrefs>(notifyPrefs);
  const blockedStickersCfgRef = useRef<BlockedStickersConfig>(blockedStickersCfg);
  const recalledDisplayModeRef = useRef<RecalledMessageDisplayMode>(recalledDisplayMode);
  const serverClockOffsetMsRef = useRef<number>(0);
  const themeRef = useRef<ThemeMode>(theme);
  const tRef = useRef(t);
  const myProfileRef = useRef<AccountProfile | null>(myProfile);
  const webToastTimerRef = useRef<number | null>(null);
  const downloadSeqRef = useRef(0);
  const handledDoneDownloadIdsRef = useRef<Set<string>>(new Set());
  const toastErrorTimerRef = useRef<number | null>(null);
  const callNoticeTimerRef = useRef<number | null>(null);
  const socialNoticeTimerRef = useRef<number | null>(null);
  const scheduleAlertTimerRef = useRef<number | null>(null);
  const scheduleRefreshSeqRef = useRef(0);
  const appShellRef = useRef<HTMLDivElement | null>(null);
  const pendingOpenThreadIdRef = useRef<string | null>(null);
  const hasNewerHistoryRef = useRef(false);
  const loadingLatestHistoryRef = useRef(false);
  const qrRefreshingRef = useRef(false);
  const updateInstallingRef = useRef(false);
  const quickSearchOpenRef = useRef(false);
  const olderScrollAnchorRef = useRef<{
    threadId: string;
    msgId: string;
    prevOffsetTop: number;
    prevEntryOffset?: number;
  } | null>(null);
  const virtualTimelineRef = useRef<VirtualizedTimelineHandle | null>(null);
  const floatingDatePillRef = useRef<FloatingDatePillHandle | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const showScrollDownRef = useRef(false);
  showScrollDownRef.current = showScrollDown;
  const pinnedBarRef = useRef<HTMLDivElement | null>(null);
  const threadMenuRef = useRef<HTMLDivElement | null>(null);
  const folderMenuRef = useRef<HTMLDivElement | null>(null);
  const pendingFriendRequestsCountRef = useRef<number>(pendingFriendRequestsCount);
  const silentSyncInFlightRef = useRef<boolean>(false);
  const threadsListTimerRef = useRef<number | null>(null);
  const threadsListInFlightRef = useRef<boolean>(false);
  const threadsListQueuedRef = useRef<boolean>(false);
  const threadsListGenRef = useRef<number>(0);
  const recentlyLeftGroupIdsRef = useRef<Set<string>>(new Set());
  const recentlyLeftTimersRef = useRef<Map<string, number>>(new Map());
  const activeCallRef = useRef<CallSnapshotDto | null>(null);
  const remoteVideoRendererRef = useRef<RemoteH264Renderer | null>(null);
  const remoteCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const localCameraEncoderRef = useRef<LocalCameraEncoder | null>(null);
  const selectedCameraIdRef = useRef<string | null>(selectedCameraId);
  const cameraStartSeqRef = useRef(0);
  const encoderRunningCallIdRef = useRef<number | null>(null);
  const encoderRunningDeviceIdRef = useRef<string | null>(null);
  const lastVideoCallIdRef = useRef<number | null>(null);
  const lastPliRequestAtRef = useRef<number>(0);
  const inFlightVideoPushesRef = useRef(0);
  const groupMembersCacheRef = useRef<Record<string, ThreadMemberDto[]>>(groupMembersCache);
  const pendingAttachmentsRef = useRef<PendingAttachment[]>(pendingAttachments);
  const outboxByThreadRef = useRef<OutboxByThread>(outboxByThread);
  const reconciledOutboxIdsRef = useRef<Set<string>>(new Set());
  const reconciledOutboxTimersRef = useRef<Map<string, number>>(new Map());
  const persistLocalThreadLinkRef = useRef<
    (msgId: string, rootMsgId: string, replaceTempId?: string) => void
  >(() => undefined);
  const outboxSeqRef = useRef(0);
  const lastOptimisticTsRef = useRef(0);
  const aiChatOpenRef = useRef(aiChatOpen);
  const contactsOpenRef = useRef(contactsOpen);
  const sidebarMutualCacheRef = useRef<Map<string, Record<string, string[]>>>(new Map());
  const drawerOpenRef = useRef(drawerOpen);
  const aiConfigRef = useRef<AiConfigDto | null>(aiConfig);
  const aiEmergencyStoppingRef = useRef(false);
  const effectiveLockedRef = useRef(false);
  const openThreadByIdRef = useRef<(tid: string) => void>(() => undefined);
  const aiAutoProbeDoneRef = useRef(false);
  const aiMsgFetchSeqRef = useRef(0);
  const aiSessionsReqSeqRef = useRef(0);
  const attachmentUploadQueueRef = useRef<Map<string, Promise<void>>>(new Map());
  const textSendQueueRef = useRef<Map<string, Promise<void>>>(new Map());
  const activeAttachmentUploadIdsRef = useRef<Set<string>>(new Set());
  const draftsPersistTimerRef = useRef<number | null>(null);
  const draftsSnapshotRef = useRef<Record<string, string>>(draftsByThread);
  const prevMessageMentionCandidatesRef = useRef<Array<{ id: string; name: string }>>([]);
  const replyGraphRef = useRef<{
    byId: Map<string, MessageDto>;
    resolveRoot: (msgId: string) => string;
    repliesByRoot: Record<string, MessageDto[]>;
  } | null>(null);
  const hasActiveWebAppRef = useRef<boolean>(false);
  const webAppHubOpenRef = useRef<boolean>(false);
  const chatPaneVisibleRef = useRef<boolean>(true);
  const hasBlockingOverlayRef = useRef<boolean>(false);
  const buzzStreaksRef = useRef<BuzzStreakMap>(new Map());
  const buzzShakeTimerRef = useRef<number | null>(null);
  const buzzToastTimerRef = useRef<number | null>(null);
  const jumpHighlightTimerRef = useRef<number | null>(null);
  const jumpRetryTimerRef = useRef<number | null>(null);
  const jumpSeqRef = useRef<number>(0);
  const sidebarDragCleanupRef = useRef<(() => void) | null>(null);
  const drawerDragCleanupRef = useRef<(() => void) | null>(null);
  const drawerIdCopiedTimerRef = useRef<number | null>(null);
  const activeThreadRootIdRef = useRef<string | null>(activeThreadRootId);
  const inChatSearchInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesContentRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef<boolean>(false);
  const initialScrollReadyRef = useRef<boolean>(true);
  const lastProgrammaticScrollAtRef = useRef<number>(0);
  const restoringChatStageScrollRef = useRef<boolean>(false);
  const chatStageVisibleRef = useRef<boolean>(false);
  const savedThreadScrollRef = useRef<
    Map<string, { atBottom: boolean; distFromBottom: number }>
  >(new Map());
  const pendingJumpRef = useRef<{ threadId: string; msgId: string; ts?: number } | null>(null);
  const bootedRef = useRef(false);
  const bootstrappedAuthRef = useRef(false);
  const bootstrappedMoreThreadsRef = useRef(false);
  const bootstrappedMessagesRef = useRef<{
    threadId: string;
    messages: MessageDto[];
    hasMore: boolean;
  } | null>(null);
  const translationsRef = useRef(translationsByMsg);
  const translateCfgRef = useRef<TranslateConfigSummary | null>(translateCfg);
  const threadAutoTranslateRef = useRef<Record<string, string>>(threadAutoTranslate);
  const translationCacheRef = useRef<Map<string, MessageTranslationState>>(new Map());
  const inFlightTranslateRef = useRef<Set<string>>(new Set());
  const prevConnStatusRef = useRef<ConnectionStatus>(connStatus);
  const lastOlderCursorRef = useRef<string | null>(null);
  const pinnedMsgIdsRef = useRef<Set<string>>(new Set());
  const pendingMarkReadRef = useRef<string | null>(null);
  const isLockedRef = useRef<boolean>(isLocked);
  const passcodeEnabledRef = useRef<boolean>(passcodeCfg.enabled);
  const customFoldersRef = useRef<ChatFolderDto[]>(customFolders);
  const hiddenBuiltInFoldersRef = useRef<BuiltInRailFolderId[]>(hiddenBuiltInFolders);
  const lastActivityAtRef = useRef<number>(Date.now());
  const authedRef = useRef<boolean>(authed);
  const capturingScreenRef = useRef<boolean>(capturingScreen);
  const screenshotEditorRef = useRef(screenshotEditor);
  const handleCaptureScreenRef = useRef<(opts?: { hideWindow?: boolean }) => void>(() => {});
  const handleSendAttachmentRef = useRef<
    (
      att: PendingAttachment,
      caption: string,
      opts?: {
        threadId?: string;
        rootMsgId?: string;
        clientId?: number;
        normalizedBytes?: Uint8Array;
        normalizedFileName?: string;
        album?: PhotoAlbumBundle | null;
      },
    ) => Promise<MessageDto | false>
  >(async () => false);
  const handleSendGifRef = useRef<
    (
      gif: GifItem,
      opts?: { threadId?: string; rootMsgId?: string; clientId?: number },
    ) => Promise<MessageDto | false>
  >(async () => false);
  const progressiveEscStateRef = useRef({
    hasOverlay: false,
    hasMenu: false,
    hasDrawerStack: false,
    hasCompactDrawer: false,
    inChatSearch: false,
    hasThreadPanel: false,
    hasReply: false,
  });

  selectedIdRef.current = selectedId;
  messagesRef.current = messages;
  folderRef.current = folder;
  if (
    folder === "priority" ||
    folder === "low_priority" ||
    folder === "all" ||
    folder === "cloud"
  ) {
    lastBuiltInFolderRef.current = folder;
  }
  filterTextRef.current = filterText;
  threadsRef.current = threads;
  notifyPrefsRef.current = notifyPrefs;
  blockedStickersCfgRef.current = blockedStickersCfg;
  recalledDisplayModeRef.current = recalledDisplayMode;
  themeRef.current = theme;
  tRef.current = t;
  myProfileRef.current = myProfile;
  pendingFriendRequestsCountRef.current = pendingFriendRequestsCount;
  activeThreadRootIdRef.current = activeThreadRootId;
  translationsRef.current = translationsByMsg;
  translateCfgRef.current = translateCfg;
  threadAutoTranslateRef.current = threadAutoTranslate;
  pinnedMsgIdsRef.current = new Set(pinnedMessages.map((p) => p.msg_id));
  isLockedRef.current = isLocked;
  passcodeEnabledRef.current = passcodeCfg.enabled;
  customFoldersRef.current = customFolders;
  hiddenBuiltInFoldersRef.current = hiddenBuiltInFolders;
  authedRef.current = authed;
  capturingScreenRef.current = capturingScreen;
  screenshotEditorRef.current = screenshotEditor;
  activeCallRef.current = callState.active;
  selectedCameraIdRef.current = selectedCameraId;
  groupMembersCacheRef.current = groupMembersCache;
  pendingAttachmentsRef.current = pendingAttachments;
  aiChatOpenRef.current = aiChatOpen;
  contactsOpenRef.current = contactsOpen;
  drawerOpenRef.current = drawerOpen;
  aiConfigRef.current = aiConfig;
  hasNewerHistoryRef.current = hasNewerHistory;
  updateInstallingRef.current = updateInstalling;
  quickSearchOpenRef.current = quickSearchOpen;
  webAppHubOpenRef.current = Boolean(
    webAppHubOpen || contactsOpen || (miniAppSidePanelOpen && miniAppFullMode),
  );
  const effectiveLocked = Boolean(authed && isLocked);
  effectiveLockedRef.current = effectiveLocked;
  const hasActiveVideoCall = Boolean(
    authed &&
      !isLocked &&
      callState.active &&
      callState.active.call_type === "DirectVideo" &&
      callState.phase !== "idle" &&
      callState.phase !== "incoming_ringing",
  );
  const showVideoOverlay = Boolean(
    authed &&
      !isLocked &&
      shouldShowVideoOverlay(callState.active, videoOverlayMode === "minimized"),
  );
  const [mainRtfModalOpen, setMainRtfModalOpen] = useState(false);
  const [threadRtfModalOpen, setThreadRtfModalOpen] = useState(false);
  const rtfComposerModalOpen = mainRtfModalOpen || threadRtfModalOpen;
  const hasBlockingOverlay = Boolean(
    effectiveLocked ||
      rtfComposerModalOpen ||
      Boolean(miniAppPermModal) ||
      Boolean(miniAppPostSummaryReq) ||
      Boolean(pendingAiMiniAppBuild) ||
      miniAppQuickBuilderCtx.open ||
      settingsOpen ||
      mediaHubOpen ||
      phoneSyncModalOpen ||
      localBackupModalState.open ||
      navDrawerOpen ||
      folderModalOpen ||
      quickMessagesModalOpen ||
      stickerStoreOpen ||
      quickSearchOpen ||
      findUserOpen ||
      friendRequestsOpen ||
      Boolean(leaveGroupTarget) ||
      Boolean(deleteThreadTarget) ||
      Boolean(deleteForEveryoneTarget) ||
      Boolean(hiddenPinModal) ||
      createGroupOpen ||
      joinGroupLinkOpen ||
      addMembersOpen ||
      createReminderOpen ||
      sendContactCardOpen ||
      createPollOpen ||
      scheduledModalOpen ||
      screenshotEditor ||
      profileUid ||
      lightboxState ||
      forwardMessages.length > 0 ||
    Boolean(forwardCaptureAttachment) ||
      updateModalOpen ||
      translateModalOpen ||
      Boolean(completedDownload) ||
      (showVideoOverlay && videoOverlayMode === "expanded") ||
      activeCallDevicesOpen ||
      callState.phase === "incoming_ringing",
  );
  hasBlockingOverlayRef.current = hasBlockingOverlay;
  progressiveEscStateRef.current = {
    hasOverlay: Boolean(hasBlockingOverlay || selectMode),
    hasMenu: Boolean(
      threadMenu ||
        folderMenu ||
        categoryDropdownOpen ||
        drawerMuteOpen ||
        pinnedListOpen ||
        drawerContextMenu,
    ),
    hasDrawerStack: Boolean(drawerOpen && !aiChatOpen && drawerStack.length > 0),
    hasCompactDrawer: false,
    inChatSearch: inChatSearchOpen,
    hasThreadPanel: Boolean(activeThreadRootId),
    hasReply: Boolean(replyTo),
  };

  useEffect(() => {
    setDrawerLimits({ media: 18, files: 20, links: 25 });
    setDrawerMemberQuery("");
    setDrawerStack([]);
  }, [selectedId]);

  useEffect(() => {
    if (!drawerOpen || aiChatOpen) {
      setDrawerStack([]);
      setDrawerContextMenu(null);
    }
  }, [drawerOpen, aiChatOpen]);

  useEffect(() => {
    setFolderMenuConfirmDelete(false);
  }, [folderMenu]);

  useLayoutEffect(() => {
    if (!threadMenu) {
      setThreadMenuTop(null);
      return;
    }
    const el = threadMenuRef.current;
    const vh = window.innerHeight;
    if (!el) {
      setThreadMenuTop(Math.max(8, Math.min(threadMenu.y, vh - 220)));
      return;
    }
    const menuH = Math.min(el.scrollHeight || el.getBoundingClientRect().height || 260, vh - 16);
    const fitsBelow = threadMenu.y + menuH <= vh - 8;
    const top = fitsBelow
      ? Math.max(8, threadMenu.y)
      : Math.max(8, Math.min(threadMenu.y - menuH, vh - menuH - 8));
    setThreadMenuTop(top);
  }, [threadMenu, threadMenuFoldersExpanded, threadMenuTtlExpanded]);

  useEffect(() => {
    if (aiChatOpen || pendingAiApprovals.length === 0) return;
    setQuickApprovalNow(Date.now());
    const id = window.setInterval(() => setQuickApprovalNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [aiChatOpen, pendingAiApprovals.length]);

  useEffect(() => {
    if (!isTauri()) return;
    const onDocClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const target = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(target instanceof HTMLAnchorElement)) return;
      const href = target.getAttribute("href")?.trim() || "";
      if (!/^https?:\/\//i.test(href)) return;
      if (target.hasAttribute("download")) return;
      e.preventDefault();
      void bridge.openExternalUrl(href).catch(() => undefined);
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);

  const nextOptimisticTs = useCallback((targetThreadId?: string) => {
    const offset = Number.isFinite(serverClockOffsetMsRef.current)
      ? serverClockOffsetMsRef.current
      : 0;
    const estimatedNow = Date.now() + offset;
    let floor = estimatedNow;
    const prevOpt = lastOptimisticTsRef.current;
    if (prevOpt >= estimatedNow && prevOpt <= estimatedNow + 5_000) {
      floor = Math.max(floor, prevOpt + 1);
    }
    if (
      targetThreadId &&
      targetThreadId === selectedIdRef.current &&
      messagesRef.current.length > 0
    ) {
      const lastVisibleTs = messagesRef.current[messagesRef.current.length - 1]?.ts ?? 0;
      if (lastVisibleTs >= floor && lastVisibleTs <= estimatedNow + 5_000) {
        floor = lastVisibleTs + 1;
      }
    }
    lastOptimisticTsRef.current = floor;
    return floor;
  }, []);

  const commitOutbox = useCallback((next: OutboxByThread) => {
    outboxByThreadRef.current = next;
    setOutboxByThread(next);
  }, []);

  const markOutboxReconciled = useCallback((tempId: string) => {
    reconciledOutboxIdsRef.current.add(tempId);
    const prevTimer = reconciledOutboxTimersRef.current.get(tempId);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    const timerId = window.setTimeout(() => {
      reconciledOutboxIdsRef.current.delete(tempId);
      reconciledOutboxTimersRef.current.delete(tempId);
    }, 120_000);
    reconciledOutboxTimersRef.current.set(tempId, timerId);
  }, []);

  const clearReconciledOutboxTracking = useCallback(() => {
    for (const timerId of reconciledOutboxTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    reconciledOutboxTimersRef.current.clear();
    reconciledOutboxIdsRef.current.clear();
  }, []);

  const replacePendingAttachments = useCallback((next: PendingAttachment[]) => {
    const prev = pendingAttachmentsRef.current;
    for (const url of diffRevocableAttachmentUrls(prev, next)) {
      URL.revokeObjectURL(url);
    }
    pendingAttachmentsRef.current = next;
    setPendingAttachments(next);
  }, []);

  const removePendingAttachment = useCallback((index: number) => {
    const res = removeStagedAttachmentAt(pendingAttachmentsRef.current, index);
    for (const url of res.revokedUrls) {
      URL.revokeObjectURL(url);
    }
    if (res.next !== pendingAttachmentsRef.current) {
      pendingAttachmentsRef.current = res.next;
      setPendingAttachments(res.next);
    }
  }, []);

  const clearPendingAttachments = useCallback(() => {
    replacePendingAttachments([]);
  }, [replacePendingAttachments]);

  const leaveWebApps = useCallback(() => {
    setActiveWebAppId(null);
    setWebAppHubOpen(false);
    setMiniAppFullMode(false);
    if (!selectedIdRef.current) {
      setMobilePane("list");
    }
    void bridge.webappHideAll();
  }, []);

  const layout = useMemo(
    () => computeLayoutMode(windowWidth, false),
    [windowWidth],
  );
  progressiveEscStateRef.current.hasCompactDrawer = Boolean(drawerOpen && layout.autoCompactDrawer);
  const chatPaneVisible = isPopoutMode || !(layout.mode === "single" && mobilePane === "list");
  chatPaneVisibleRef.current = chatPaneVisible;
  const prevAutoCompactDrawerRef = useRef(layout.autoCompactDrawer);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!prevAutoCompactDrawerRef.current && layout.autoCompactDrawer) {
      setDrawerOpen(false);
    }
    prevAutoCompactDrawerRef.current = layout.autoCompactDrawer;
  }, [layout.autoCompactDrawer]);

  const refreshPinnedMessages = useCallback(async (tid: string) => {
    try {
      const list = await bridge.listPinnedMessages(tid);
      if (selectedIdRef.current === tid) {
        setPinnedMessages(list);
        if (list.length === 0) {
          setPinnedListOpen(false);
        }
      }
    } catch {
      // Ignore transient pin sync failures
    }
  }, []);

  useLayoutEffect(() => {
    const el = appShellRef.current as (HTMLDivElement & { inert: boolean }) | null;
    if (!el) return;
    el.inert = effectiveLocked;
    if (effectiveLocked) {
      el.setAttribute("inert", "");
      const active = document.activeElement;
      if (active instanceof HTMLElement && el.contains(active)) {
        active.blur();
      }
    } else {
      el.removeAttribute("inert");
    }
  }, [effectiveLocked]);

  useEffect(() => {
    if (isPopoutMode) return;
    void bridge.appSetPasscodeLocked(effectiveLocked).catch(() => undefined);
    if (effectiveLocked) {
      window.dispatchEvent(new CustomEvent("teza:passcode-locked"));
    }
  }, [effectiveLocked, isPopoutMode]);

  useEffect(() => {
    if (!isPopoutMode) return;
    void bridge
      .appGetPasscodeLocked()
      .then((locked) => {
        if (locked && isTauri()) {
          void getCurrentWindow().close().catch(() => undefined);
        }
      })
      .catch(() => undefined);
    const onStorage = (e: StorageEvent) => {
      if (e.key === "litechat.theme") {
        const next = e.newValue;
        if (
          next === "night-blue" ||
          next === "dark" ||
          next === "light" ||
          next === "zalo-light" ||
          next === "triforce"
        ) {
          setTheme(next);
        }
      } else if (e.key === "litechat.fontSize") {
        const next = e.newValue;
        if (next === "sm" || next === "md" || next === "lg") {
          setFontSize(next);
        }
      } else if (e.key === "litechat.density") {
        const next = e.newValue;
        if (next === "compact" || next === "comfortable") {
          setDensity(next);
        }
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [isPopoutMode]);

  useEffect(() => {
    if (!selectMode) {
      lastSelectAnchorMsgIdRef.current = null;
    }
  }, [selectMode]);

  const hasTimedMute = useMemo(
    () => threads.some((th) => th.is_muted && (th.muted_until_ts ?? 0) > muteTickNow),
    [threads, muteTickNow],
  );

  useEffect(() => {
    if (!hasTimedMute) return;
    const timer = window.setInterval(() => {
      setMuteTickNow(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [hasTimedMute]);

  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("litechat.theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute("data-font-size", fontSize);
    localStorage.setItem("litechat.fontSize", fontSize);
  }, [fontSize]);

  useEffect(() => {
    document.documentElement.setAttribute("data-density", density);
    localStorage.setItem("litechat.density", density);
  }, [density]);

  useEffect(() => {
    saveNotifyPrefs(notifyPrefs);
  }, [notifyPrefs]);

  useEffect(() => {
    saveBlockedStickersConfig(blockedStickersCfg);
  }, [blockedStickersCfg]);

  const handleRecalledDisplayModeChange = useCallback((nextMode: RecalledMessageDisplayMode) => {
    const normalized = normalizeRecalledDisplayMode(nextMode);
    recalledDisplayModeRef.current = normalized;
    setRecalledDisplayMode(normalized);
    saveRecalledDisplayMode(normalized);
  }, []);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === RECALLED_DISPLAY_MODE_KEY) {
        const synced = normalizeRecalledDisplayMode(e.newValue);
        recalledDisplayModeRef.current = synced;
        setRecalledDisplayMode(synced);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    localStorage.setItem("teza.sendOnEnter", sendOnEnter ? "1" : "0");
  }, [sendOnEnter]);

  useEffect(() => {
    localStorage.setItem("teza.stickerSuggestEnabled", stickerSuggestEnabled ? "1" : "0");
  }, [stickerSuggestEnabled]);

  useEffect(() => {
    if (isPopoutMode) return;
    localStorage.setItem("litechat.closeToTray", closeToTray ? "1" : "0");
    void bridge.setCloseToTray(closeToTray);
  }, [closeToTray, isPopoutMode]);

  useEffect(() => {
    const popThread = isPopoutMode ? threads.find((th) => th.id === popoutThreadId) : null;
    const totalUnread = authed ? computeTotalUnreadBadge(threads, notifyPrefs) : 0;
    const windowUnread = !authed
      ? 0
      : isPopoutMode
        ? Math.max(0, popThread?.unread_count ?? 0)
        : totalUnread;
    const title = isPopoutMode
      ? formatPopoutWindowTitle(
          popThread?.title || popoutTitleHint || "Teza",
          popThread?.unread_count ?? 0,
        )
      : totalUnread > 0
        ? `(${totalUnread}) Teza`
        : "Teza";
    document.title = title;
    if (isTauri()) {
      void getCurrentWindow()
        .setTitle(title)
        .catch(() => undefined);
      void bridge
        .setUnreadBadge(windowUnread, isPopoutMode ? null : totalUnread, effectiveLocked)
        .catch(() => undefined);
    }
  }, [
    authed,
    effectiveLocked,
    threads,
    notifyPrefs,
    muteTickNow,
    isPopoutMode,
    popoutThreadId,
    popoutTitleHint,
  ]);

  const flushDraftsToStorage = useCallback(() => {
    if (draftsPersistTimerRef.current !== null) {
      window.clearTimeout(draftsPersistTimerRef.current);
      draftsPersistTimerRef.current = null;
    }
    try {
      const uid = myProfileRef.current?.uid;
      const key = getDraftsStorageKey(uid);
      if (isPopoutMode && popoutThreadId) {
        const merged = mergeSingleThreadDraft(
          localStorage.getItem(key),
          popoutThreadId,
          draftsSnapshotRef.current[popoutThreadId] ?? "",
        );
        localStorage.setItem(key, merged);
        return;
      }
      const entries = Object.entries(draftsSnapshotRef.current).slice(-80);
      localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // Ignore storage quota errors
    }
  }, [isPopoutMode, popoutThreadId]);

  const loadedDraftsUidRef = useRef<string | null>(null);
  useEffect(() => {
    const uid = myProfile?.uid?.trim() || "";
    if (!uid || loadedDraftsUidRef.current === uid) return;
    loadedDraftsUidRef.current = uid;
    try {
      const scopedKey = getDraftsStorageKey(uid);
      const raw = localStorage.getItem(scopedKey);
      if (raw !== null) {
        const parsed = JSON.parse(raw) as Record<string, string>;
        if (parsed && typeof parsed === "object") {
          draftsSnapshotRef.current = parsed;
          setDraftsByThread(parsed);
          return;
        }
      }
      // First login after upgrade: migrate legacy unscoped drafts once and clear legacy key
      const legacy = localStorage.getItem("litechat.drafts");
      if (legacy) {
        const parsed = JSON.parse(legacy) as Record<string, string>;
        if (parsed && typeof parsed === "object") {
          draftsSnapshotRef.current = parsed;
          setDraftsByThread(parsed);
          localStorage.setItem(scopedKey, legacy);
          localStorage.removeItem("litechat.drafts");
          return;
        }
      }
    } catch {
      // Ignore malformed storage
    }
    draftsSnapshotRef.current = {};
    setDraftsByThread({});
  }, [myProfile?.uid]);

  const prevFolderKeyRef = useRef(folder);
  useEffect(() => {
    if (prevFolderKeyRef.current !== folder) {
      prevFolderKeyRef.current = folder;
      setFolderUnreadOnly(false);
      setUnreadFilterPreservedId(null);
    } else if (!supportsFolderKeyUnreadFilter(folder)) {
      setFolderUnreadOnly(false);
      setUnreadFilterPreservedId(null);
    }
  }, [folder]);

  useEffect(() => {
    if (!folderUnreadOnly) {
      setUnreadFilterPreservedId(null);
    }
  }, [folderUnreadOnly]);

  useEffect(() => {
    if (filterText.trim().length > 0 && folderUnreadOnly) {
      setFolderUnreadOnly(false);
      setUnreadFilterPreservedId(null);
    }
  }, [filterText, folderUnreadOnly]);

  const hasActiveTypers = Object.keys(typingByThread).length > 0;
  useEffect(() => {
    if (!hasActiveTypers) return;
    const timer = window.setInterval(() => {
      const cutoff = Date.now() - 10_000;
      setTypingByThread((prev) => {
        let changed = false;
        const next: Record<string, Array<{ senderId: string; ts: number }>> = {};
        for (const [tid, list] of Object.entries(prev)) {
          const kept = list.filter((e) => e.ts >= cutoff);
          if (kept.length !== list.length) changed = true;
          if (kept.length > 0) next[tid] = kept;
        }
        return changed ? next : prev;
      });
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [hasActiveTypers]);

  useEffect(() => {
    window.addEventListener("beforeunload", flushDraftsToStorage);
    return () => {
      window.removeEventListener("beforeunload", flushDraftsToStorage);
      flushDraftsToStorage();
    };
  }, [flushDraftsToStorage]);

  const setDraftForThread = useCallback(
    (tid: string, val: string) => {
      setDraftsByThread((prev) => {
        const cur = prev[tid] ?? "";
        if (cur === val) return prev;
        const next = { ...prev };
        if (!val) {
          delete next[tid];
        } else {
          next[tid] = val;
        }
        draftsSnapshotRef.current = next;
        if (draftsPersistTimerRef.current !== null) {
          window.clearTimeout(draftsPersistTimerRef.current);
        }
        draftsPersistTimerRef.current = window.setTimeout(() => {
          draftsPersistTimerRef.current = null;
          flushDraftsToStorage();
        }, 1000);
        return next;
      });
    },
    [flushDraftsToStorage],
  );

  const applyRelaySummary = useCallback((cfg: RelayConfigSummary) => {
    setRelayCfg(cfg);
    setRelayMediaRouting(Boolean(cfg.enabled && cfg.route_webview_media));
  }, []);

  useEffect(() => {
    void bridge
      .getRelayConfig()
      .then(applyRelaySummary)
      .catch(() => undefined)
      .finally(() => setRelayCfgLoaded(true));
  }, [applyRelaySummary]);

  const checkForUpdates = useCallback(async (silent = false) => {
    if (!isTauri()) {
      if (!silent) {
        setUpdateError(tRef.current("updateDesktopOnlyError"));
      }
      return;
    }
    setCheckingUpdate(true);
    if (!silent) setUpdateError(null);
    try {
      const update = await bridge.checkAppUpdate();
      setAvailableUpdate(update);
      setLastUpdateCheckAt(Date.now());
    } catch (err) {
      if (!silent) setUpdateError(String(err));
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  const handleStartAppUpdateInstall = useCallback(async () => {
    if (!availableUpdate || updateInstallingRef.current) return;
    updateInstallingRef.current = true;
    setUpdateInstalling(true);
    setUpdateInstallError(null);
    let downloaded = 0;
    let total: number | null = null;
    setUpdateInstallProgress({
      downloadedBytes: 0,
      totalBytes: null,
      stageText: tRef.current("updateDownloading"),
      percent: null,
    });
    let unlisten: UnlistenFn | null = null;
    try {
      if (isTauri()) {
        unlisten = await listen<{ event: string; total?: number | null; chunk?: number }>(
          "core://update-progress",
          (ev) => {
            const p = ev.payload;
            if (p.event === "started") {
              total = p.total ?? null;
              setUpdateInstallProgress({
                downloadedBytes: downloaded,
                totalBytes: total,
                stageText: tRef.current("updateDownloadingPkg"),
                percent: total && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null,
              });
            } else if (p.event === "progress" && p.chunk) {
              downloaded += p.chunk;
              setUpdateInstallProgress({
                downloadedBytes: downloaded,
                totalBytes: total,
                stageText: tRef.current("updateDownloadingPkg"),
                percent: total && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null,
              });
            } else if (p.event === "finished") {
              setUpdateInstallProgress({
                downloadedBytes: downloaded,
                totalBytes: total,
                stageText: tRef.current("updateFinishingRestart"),
                percent: 100,
              });
            }
          },
        );
      }
      await bridge.installAppUpdate();
      await relaunch();
    } catch (err) {
      setUpdateInstallError(String(err));
      updateInstallingRef.current = false;
      setUpdateInstalling(false);
    } finally {
      unlisten?.();
    }
  }, [availableUpdate]);

  useEffect(() => {
    if (!isTauri() || isPopoutMode) return;
    void getVersion()
      .then(setAppVersion)
      .catch(() => undefined);
    const timer = window.setTimeout(() => {
      void checkForUpdates(true);
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [checkForUpdates, isPopoutMode]);

  const availableUpdateVersion = useMemo(
    () => normalizeUpdateVersion(availableUpdate?.version),
    [availableUpdate],
  );
  const availableUpdateTag = useMemo(
    () => formatUpdateVersionTag(availableUpdateVersion),
    [availableUpdateVersion],
  );
  const showUpdateBanner = useMemo(
    () => isUpdateBannerVisible(availableUpdate, dismissedUpdateVersion),
    [availableUpdate, dismissedUpdateVersion],
  );
  const handleDismissUpdateBanner = useCallback(() => {
    if (!availableUpdate) return;
    const saved = saveDismissedUpdateVersion(availableUpdate.version);
    setDismissedUpdateVersion(saved);
  }, [availableUpdate]);

  const activeBuzzUntil = selectedId ? buzzCooldownUntil[selectedId] ?? 0 : 0;
  const buzzCooldownSec = computeBuzzCooldownSec(activeBuzzUntil, buzzNow);

  useEffect(() => {
    if (activeBuzzUntil <= 0) return;
    const syncNow = () => {
      const now = Date.now();
      setBuzzNow(now);
      if (now >= activeBuzzUntil) {
        setBuzzCooldownUntil((prev) => pruneExpiredBuzzCooldowns(prev, now));
        return true;
      }
      return false;
    };
    if (syncNow()) return;

    const remainingMs = Math.max(0, activeBuzzUntil - Date.now());
    const intervalId = window.setInterval(() => {
      if (syncNow()) {
        window.clearInterval(intervalId);
      }
    }, 250);
    const exactExpiryId = window.setTimeout(() => {
      window.clearInterval(intervalId);
      syncNow();
    }, remainingMs + 25);
    const onResume = () => {
      if (syncNow()) {
        window.clearInterval(intervalId);
      }
    };
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      window.clearInterval(intervalId);
      window.clearTimeout(exactExpiryId);
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [selectedId, activeBuzzUntil]);

  useEffect(() => {
    saveTezaPresenceShareEnabled(shareTezaPresence);
    if (isTauri()) {
      void bridge.setTezaPresenceSharing(shareTezaPresence).catch(() => undefined);
    }
  }, [shareTezaPresence]);

  const applyLanPeersList = useCallback((list: readonly LanTezaPeerDto[]) => {
    const ownUid = myProfileRef.current?.uid?.trim() || "";
    const nextLan: Record<string, LanTezaPeerDto> = {};
    for (const peer of list) {
      const uid = (peer.uid || "").trim();
      if (!uid || uid === ownUid) continue;
      nextLan[uid] = peer;
    }
    setLanTezaPeersByUid(nextLan);
    if (ownUid && list.length > 0) {
      const merged = mergeLanPeersIntoPassive(list, ownUid, passiveTezaPeersRef.current);
      if (merged.changed) {
        passiveTezaPeersRef.current = merged.peers;
        setPassiveTezaPeersByUid(merged.peers);
        saveKnownTezaPeers(ownUid, merged.peers);
      }
    }
  }, []);

  const observeIncomingTezaMessages = useCallback((batch: readonly MessageDto[]) => {
    const ownUid = myProfileRef.current?.uid?.trim() || "";
    if (!ownUid || batch.length === 0) return;
    const res = observeMessagesForTezaPeers(
      batch,
      ownUid,
      passiveTezaPeersRef.current,
      cliWatermarkTrackerRef.current,
    );
    if (res.changed) {
      passiveTezaPeersRef.current = res.peers;
      setPassiveTezaPeersByUid(res.peers);
      saveKnownTezaPeers(ownUid, res.peers);
    }
  }, []);

  const myAccountUid = myProfile?.uid?.trim() || "";
  useEffect(() => {
    cliWatermarkTrackerRef.current.clear();
    if (!myAccountUid) {
      passiveTezaPeersRef.current = {};
      setPassiveTezaPeersByUid({});
      return;
    }
    const loaded = loadKnownTezaPeers(myAccountUid);
    passiveTezaPeersRef.current = loaded;
    setPassiveTezaPeersByUid(loaded);
    if (isTauri()) {
      void bridge
        .getLanTezaPeers()
        .then((peers) => applyLanPeersList(peers))
        .catch(() => undefined);
    }
  }, [myAccountUid, applyLanPeersList]);

  useEffect(() => {
    if (messages.length === 0) return;
    observeIncomingTezaMessages(messages);
  }, [messages, observeIncomingTezaMessages]);

  const getTezaPeerStatus = useCallback(
    (uid?: string | null) =>
      resolveTezaPeerStatus(uid, lanTezaPeersByUid, passiveTezaPeersByUid),
    [lanTezaPeersByUid, passiveTezaPeersByUid],
  );

  const handleToggleShareTezaPresence = useCallback((enabled: boolean) => {
    setShareTezaPresence(enabled);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      const keyLower = e.key.toLowerCase();
      const isCodeOrKey = (code: string, key: string) => e.code === code || keyLower === key;
      const isHideScreenshotShortcut = matchesCaptureHotkeyEvent(
        e,
        captureHotkeysRef.current.hide_hotkey,
      );
      const isIncludeScreenshotShortcut = matchesCaptureHotkeyEvent(
        e,
        captureHotkeysRef.current.include_hotkey,
      );
      if (isHideScreenshotShortcut || isIncludeScreenshotShortcut) {
        if (!capturingScreenRef.current && !screenshotEditorRef.current) {
          e.preventDefault();
          handleCaptureScreenRef.current({ hideWindow: isHideScreenshotShortcut });
        }
        return;
      }
      if (isLockedRef.current) return;
      if ((e.ctrlKey || e.metaKey) && isCodeOrKey("KeyL", "l")) {
        if (passcodeEnabledRef.current) {
          e.preventDefault();
          setIsLocked(true);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && isCodeOrKey("KeyK", "k")) {
        if (hasBlockingOverlayRef.current && !quickSearchOpenRef.current) return;
        e.preventDefault();
        setQuickSearchOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && isCodeOrKey("KeyF", "f")) {
        if (hasBlockingOverlayRef.current) return;
        if (
          selectedIdRef.current &&
          !activeThreadRootIdRef.current &&
          !hasActiveWebAppRef.current &&
          !webAppHubOpenRef.current &&
          !aiChatOpenRef.current
        ) {
          e.preventDefault();
          setInChatSearchOpen(true);
          setTimeout(() => inChatSearchInputRef.current?.focus(), 20);
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key >= "1" &&
        e.key <= "9"
      ) {
        if (hasBlockingOverlayRef.current) return;
        const railIds: string[] = [
          ...FOLDERS.filter(
            (item) => item.id === "priority" || !hiddenBuiltInFoldersRef.current.includes(item.id),
          ).map((item) => item.id),
          ...customFoldersRef.current.map((cf) => `custom:${cf.id}`),
        ];
        const targetFolder = railIds[Number(e.key) - 1];
        if (targetFolder) {
          e.preventDefault();
          leaveWebApps();
          setContactsOpen(false);
          setFolder(targetFolder);
        }
      } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (hasBlockingOverlayRef.current || aiChatOpenRef.current || contactsOpenRef.current) return;
        const list = visibleThreadsRef.current;
        if (list.length === 0) return;
        e.preventDefault();
        const curIdx = list.findIndex((t) => t.id === selectedIdRef.current);
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const nextIdx =
          curIdx < 0 ? 0 : (curIdx + delta + list.length) % list.length;
        setSelectedId(list[nextIdx].id);
      } else if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        const esc = progressiveEscStateRef.current;
        if (esc.hasOverlay) {
          return;
        }
        if (document.querySelector("[data-teza-floating-popup]")) {
          return;
        }
        if (esc.hasMenu) {
          e.preventDefault();
          setThreadMenu(null);
          setFolderMenu(null);
          setCategoryDropdownOpen(false);
          setDrawerMuteOpen(false);
          setPinnedListOpen(false);
          setDrawerContextMenu(null);
        } else if (esc.inChatSearch) {
          e.preventDefault();
          setInChatSearchOpen(false);
          setInChatSearchQuery("");
        } else if (esc.hasDrawerStack) {
          e.preventDefault();
          setDrawerStack((prev) => popDrawerFrame(prev));
        } else if (esc.hasCompactDrawer) {
          e.preventDefault();
          setDrawerOpen(false);
        } else if (esc.hasThreadPanel) {
          e.preventDefault();
          setActiveThreadRootId(null);
        } else if (esc.hasReply) {
          e.preventDefault();
          setReplyTo(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [leaveWebApps]);

  const isInActiveCall = callState.phase !== "idle";
  useEffect(() => {
    if (
      isPopoutMode ||
      !authed ||
      !passcodeCfg.enabled ||
      passcodeCfg.autoLockMinutes <= 0 ||
      isLocked ||
      isInActiveCall
    ) {
      return;
    }
    lastActivityAtRef.current = Date.now();
    const markActivity = () => {
      lastActivityAtRef.current = Date.now();
    };
    const events: (keyof WindowEventMap)[] = [
      "mousemove",
      "mousedown",
      "pointermove",
      "pointerdown",
      "keydown",
      "wheel",
      "touchstart",
      "focus",
    ];
    for (const evName of events) {
      window.addEventListener(evName, markActivity, { passive: true });
    }
    const thresholdMs = passcodeCfg.autoLockMinutes * 60_000;
    const timer = window.setInterval(() => {
      if (hasActiveWebAppRef.current && document.visibilityState === "visible") {
        if (isTauri()) {
          void getCurrentWindow()
            .isFocused()
            .then((focused) => {
              if (focused) {
                lastActivityAtRef.current = Date.now();
              } else if (Date.now() - lastActivityAtRef.current >= thresholdMs) {
                setIsLocked(true);
              }
            })
            .catch(() => {
              if (document.hasFocus()) {
                lastActivityAtRef.current = Date.now();
              } else if (Date.now() - lastActivityAtRef.current >= thresholdMs) {
                setIsLocked(true);
              }
            });
          return;
        }
        if (document.hasFocus()) {
          lastActivityAtRef.current = Date.now();
          return;
        }
      }
      if (Date.now() - lastActivityAtRef.current >= thresholdMs) {
        setIsLocked(true);
      }
    }, 15_000);
    return () => {
      for (const evName of events) {
        window.removeEventListener(evName, markActivity);
      }
      window.clearInterval(timer);
    };
  }, [authed, passcodeCfg.enabled, passcodeCfg.autoLockMinutes, isLocked, isInActiveCall]);

  useEffect(() => {
    if (!selectMode || forwardMessages.length > 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || hasBlockingOverlayRef.current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        lastSelectAnchorMsgIdRef.current = null;
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "c"
      ) {
        const active = document.activeElement as HTMLElement | null;
        if (
          active &&
          (active.tagName === "INPUT" ||
            active.tagName === "TEXTAREA" ||
            active.isContentEditable)
        ) {
          return;
        }
        const nativeSelection = window.getSelection()?.toString() ?? "";
        if (nativeSelection.length > 0) return;
        e.preventDefault();
        handleCopySelectedMessagesRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectMode, forwardMessages.length]);

  useEffect(() => {
    setThreadRenderLimit(
      computeThreadRenderLimitForTarget(
        visibleThreadsRef.current,
        pendingSidebarScrollIdRef.current ?? selectedIdRef.current,
        100,
      ),
    );
  }, [folder, filterText]);

  const dismissToastError = useCallback(() => {
    if (toastErrorTimerRef.current !== null) {
      window.clearTimeout(toastErrorTimerRef.current);
      toastErrorTimerRef.current = null;
    }
    setToastError(null);
  }, []);

  const showError = useCallback((err: unknown) => {
    setToastError(String(err));
    if (toastErrorTimerRef.current !== null) {
      window.clearTimeout(toastErrorTimerRef.current);
    }
    toastErrorTimerRef.current = window.setTimeout(() => {
      toastErrorTimerRef.current = null;
      setToastError(null);
    }, 5000);
  }, []);

  const addPendingAttachments = useCallback(
    (incoming: PendingAttachment[]): boolean => {
      const res = appendStagedAttachments(
        pendingAttachmentsRef.current,
        incoming,
        MAX_STAGED_ATTACHMENTS,
      );
      for (const url of res.rejectedUrls) {
        URL.revokeObjectURL(url);
      }
      if (res.overflowCount > 0) {
        showError(tRef.current("composerAttachmentsMaxLimit", { max: MAX_STAGED_ATTACHMENTS }));
      }
      if (res.next !== pendingAttachmentsRef.current) {
        pendingAttachmentsRef.current = res.next;
        setPendingAttachments(res.next);
      }
      return res.addedCount > 0;
    },
    [showError],
  );

  const dismissScheduleAlert = useCallback(() => {
    if (scheduleAlertTimerRef.current !== null) {
      window.clearTimeout(scheduleAlertTimerRef.current);
      scheduleAlertTimerRef.current = null;
    }
    setScheduleAlertNotice(null);
  }, []);

  const showScheduleAlert = useCallback((text: string, tone: "warn" | "error" = "warn") => {
    setScheduleAlertNotice({ text, tone });
    if (scheduleAlertTimerRef.current !== null) {
      window.clearTimeout(scheduleAlertTimerRef.current);
    }
    scheduleAlertTimerRef.current = window.setTimeout(() => {
      scheduleAlertTimerRef.current = null;
      setScheduleAlertNotice(null);
    }, 9000);
  }, []);

  const dismissCallNotice = useCallback(() => {
    if (callNoticeTimerRef.current !== null) {
      window.clearTimeout(callNoticeTimerRef.current);
      callNoticeTimerRef.current = null;
    }
    setCallNotice(null);
  }, []);

  const showCallNotice = useCallback((text: string, tone: "info" | "warn" | "error" = "info") => {
    setCallNotice({ text, tone });
    if (callNoticeTimerRef.current !== null) {
      window.clearTimeout(callNoticeTimerRef.current);
    }
    callNoticeTimerRef.current = window.setTimeout(() => {
      callNoticeTimerRef.current = null;
      setCallNotice(null);
    }, 4500);
  }, []);

  const dismissSocialNotice = useCallback(() => {
    if (socialNoticeTimerRef.current !== null) {
      window.clearTimeout(socialNoticeTimerRef.current);
      socialNoticeTimerRef.current = null;
    }
    setSocialNotice(null);
  }, []);

  const showSocialNotice = useCallback(
    (
      text: string,
      tone: "info" | "success" | "warn" | "error" = "info",
      action?: { label: string; onClick: () => void },
    ) => {
      setSocialNotice({ text, tone, action });
      if (socialNoticeTimerRef.current !== null) {
        window.clearTimeout(socialNoticeTimerRef.current);
      }
      socialNoticeTimerRef.current = window.setTimeout(() => {
        socialNoticeTimerRef.current = null;
        setSocialNotice(null);
      }, action ? 6000 : 4500);
    },
    [],
  );

  const dismissBuzzToast = useCallback(() => {
    if (buzzToastTimerRef.current !== null) {
      window.clearTimeout(buzzToastTimerRef.current);
      buzzToastTimerRef.current = null;
    }
    setBuzzToastHovered(false);
    setBuzzToast(null);
  }, []);

  const dismissWebNotifyToast = useCallback(() => {
    if (webToastTimerRef.current !== null) {
      window.clearTimeout(webToastTimerRef.current);
      webToastTimerRef.current = null;
    }
    setWebToastHovered(false);
    setWebNotifyToast(null);
  }, []);

  const refreshCallDevices = useCallback(() => {
    setCallDevicesLoading(true);
    void bridge
      .callListDevices()
      .then(setCallDevices)
      .catch(() => undefined)
      .finally(() => setCallDevicesLoading(false));
  }, []);

  const refreshCameraDevices = useCallback(() => {
    void listBrowserCameras()
      .then(setCameraDevices)
      .catch(() => undefined);
  }, []);

  const handleSelectCameraDevice = useCallback((deviceId: string | null) => {
    const clean = deviceId?.trim() || null;
    setSelectedCameraId(clean);
    if (clean) {
      localStorage.setItem("teza.callCameraId", clean);
    } else {
      localStorage.removeItem("teza.callCameraId");
    }
  }, []);

  const ensureRemoteVideoRenderer = useCallback(() => {
    if (!remoteVideoRendererRef.current) {
      remoteVideoRendererRef.current = new RemoteH264Renderer({
        onFirstFrame: () => {
          setHasRemoteVideoFrame(true);
        },
        onDimensions: (width, height) => {
          setRemoteVideoDims((prev) =>
            prev && prev.width === width && prev.height === height ? prev : { width, height },
          );
        },
        onKeyframeNeeded: () => {
          const cur = activeCallRef.current;
          if (
            !cur ||
            cur.call_type !== "DirectVideo" ||
            cur.phase !== "connected" ||
            !cur.peer_cam_enabled
          ) {
            return;
          }
          const now = Date.now();
          if (now - lastPliRequestAtRef.current < 800) {
            return;
          }
          lastPliRequestAtRef.current = now;
          void bridge.callRequestVideoKeyframe(cur.call_id).catch(() => undefined);
        },
        onError: (err) => {
          console.debug("[video-ui] remote renderer:", err);
        },
      });
      if (remoteCanvasRef.current) {
        remoteVideoRendererRef.current.attachCanvas(remoteCanvasRef.current);
      }
    }
    return remoteVideoRendererRef.current;
  }, []);

  const handleRemoteCanvasChange = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      remoteCanvasRef.current = canvas;
      if (canvas) {
        ensureRemoteVideoRenderer().attachCanvas(canvas);
      } else {
        remoteVideoRendererRef.current?.attachCanvas(null);
      }
    },
    [ensureRemoteVideoRenderer],
  );

  const stopLocalCameraEncoder = useCallback((destroy = false) => {
    cameraStartSeqRef.current += 1;
    encoderRunningCallIdRef.current = null;
    encoderRunningDeviceIdRef.current = null;
    const enc = localCameraEncoderRef.current;
    if (enc) {
      if (destroy) {
        enc.destroy();
        localCameraEncoderRef.current = null;
      } else {
        enc.stop();
      }
    }
    setLocalVideoStream(null);
  }, []);

  const startLocalCameraForCall = useCallback(
    async (callId: number, deviceId: string | null) => {
      const seq = ++cameraStartSeqRef.current;
      if (localCameraEncoderRef.current) {
        localCameraEncoderRef.current.destroy();
        localCameraEncoderRef.current = null;
      }
      encoderRunningCallIdRef.current = callId;
      encoderRunningDeviceIdRef.current = deviceId;
      setLocalCameraError(null);
      setLocalCameraStatus("starting");

      const encoder = new LocalCameraEncoder({
        onEncodedAu: (dataB64, isKeyFrame) => {
          const cur = activeCallRef.current;
          if (
            !cur ||
            cur.call_type !== "DirectVideo" ||
            cur.phase !== "connected" ||
            cur.call_id !== callId ||
            !cur.cam_enabled
          ) {
            return;
          }
          if (
            (!isKeyFrame && inFlightVideoPushesRef.current >= 2) ||
            inFlightVideoPushesRef.current >= 4
          ) {
            localCameraEncoderRef.current?.requestKeyframe();
            return;
          }
          inFlightVideoPushesRef.current += 1;
          void bridge
            .callPushVideoFrame(callId, dataB64)
            .catch(() => undefined)
            .finally(() => {
              inFlightVideoPushesRef.current = Math.max(0, inFlightVideoPushesRef.current - 1);
            });
        },
        onStatusChange: (status, detail) => {
          if (cameraStartSeqRef.current !== seq) return;
          setLocalCameraStatus(status);
          setLocalCameraError(detail ?? null);
          if (startResolved && (status === "error" || status === "unavailable")) {
            encoder.destroy();
            if (localCameraEncoderRef.current === encoder) {
              localCameraEncoderRef.current = null;
            }
            setLocalVideoStream(null);
            showCallNotice(
              tRef.current(
                status === "error"
                  ? "callVideoCameraErrorNotice"
                  : "callVideoCameraUnavailableNotice",
              ),
              "warn",
            );
            const cur = activeCallRef.current;
            if (
              cur &&
              cur.call_type === "DirectVideo" &&
              cur.call_id === callId &&
              cur.cam_enabled
            ) {
              void bridge
                .callSetCamera(false)
                .then(setCallState)
                .catch(() => undefined)
                .finally(() => {
                  if (
                    cameraStartSeqRef.current === seq &&
                    encoderRunningCallIdRef.current === callId
                  ) {
                    encoderRunningCallIdRef.current = null;
                    encoderRunningDeviceIdRef.current = null;
                  }
                });
            } else if (cameraStartSeqRef.current === seq) {
              encoderRunningCallIdRef.current = null;
              encoderRunningDeviceIdRef.current = null;
            }
          }
        },
        onStreamChange: (stream) => {
          if (cameraStartSeqRef.current !== seq) {
            if (stream) {
              stream.getTracks().forEach((tr) => tr.stop());
            }
            return;
          }
          setLocalVideoStream(stream);
        },
      });
      localCameraEncoderRef.current = encoder;

      let startResolved = false;
      let status = await encoder.start(deviceId);
      if (cameraStartSeqRef.current !== seq) {
        encoder.destroy();
        if (localCameraEncoderRef.current === encoder) {
          localCameraEncoderRef.current = null;
        }
        return status;
      }

      if (deviceId && (status === "error" || status === "unavailable")) {
        // Saved camera device may have been unplugged; fall back to default camera once
        localStorage.removeItem("teza.callCameraId");
        setSelectedCameraId(null);
        encoderRunningDeviceIdRef.current = null;
        status = await encoder.start(null);
        if (cameraStartSeqRef.current !== seq) {
          encoder.destroy();
          if (localCameraEncoderRef.current === encoder) {
            localCameraEncoderRef.current = null;
          }
          return status;
        }
      }
      startResolved = true;

      void listBrowserCameras()
        .then(setCameraDevices)
        .catch(() => undefined);

      if (isCameraFailureStatus(status)) {
        encoder.destroy();
        if (localCameraEncoderRef.current === encoder) {
          localCameraEncoderRef.current = null;
        }
        setLocalVideoStream(null);
        setLocalCameraStatus(status);

        const noticeKey: TranslationKey =
          status === "denied"
            ? "callVideoCameraDeniedNotice"
            : status === "unsupported"
              ? "callVideoCameraUnsupportedNotice"
              : status === "error"
                ? "callVideoCameraErrorNotice"
                : "callVideoCameraUnavailableNotice";
        showCallNotice(tRef.current(noticeKey), "warn");

        const cur = activeCallRef.current;
        if (
          cur &&
          cur.call_type === "DirectVideo" &&
          cur.call_id === callId &&
          cur.cam_enabled
        ) {
          void bridge
            .callSetCamera(false)
            .then(setCallState)
            .catch(() => undefined)
            .finally(() => {
              if (
                cameraStartSeqRef.current === seq &&
                encoderRunningCallIdRef.current === callId
              ) {
                encoderRunningCallIdRef.current = null;
                encoderRunningDeviceIdRef.current = null;
              }
            });
        } else if (cameraStartSeqRef.current === seq) {
          encoderRunningCallIdRef.current = null;
          encoderRunningDeviceIdRef.current = null;
        }
      }
      return status;
    },
    [showCallNotice],
  );

  const handleSelectCallDevices = useCallback(
    async (input: string | null, output: string | null): Promise<boolean> => {
      setCallDevicesLoading(true);
      try {
        const next = await bridge.callSetDevices(input, output);
        setCallDevices(next);
        return true;
      } catch (err) {
        showError(err);
        return false;
      } finally {
        setCallDevicesLoading(false);
      }
    },
    [showError],
  );

  const handleStartVoiceCall = useCallback(
    async (partnerId: string, partnerName?: string) => {
      if (callActionBusy) return;
      setCallActionBusy(true);
      setCallNotice(null);
      try {
        const next = await bridge.callStartVoice(partnerId, partnerName);
        setCallState(next);
      } catch (err) {
        showError(err);
      } finally {
        setCallActionBusy(false);
      }
    },
    [callActionBusy, showError],
  );

  const handleStartVideoCall = useCallback(
    async (partnerId: string, partnerName?: string) => {
      if (callActionBusy) return;
      setCallActionBusy(true);
      setCallNotice(null);
      setVideoOverlayMode("expanded");
      try {
        const next = await bridge.callStartVideo(partnerId, partnerName);
        setCallState(next);
      } catch (err) {
        showError(err);
      } finally {
        setCallActionBusy(false);
      }
    },
    [callActionBusy, showError],
  );

  const handleAnswerCall = useCallback(
    async (callId: number) => {
      if (callActionBusy) return;
      setCallActionBusy(true);
      setVideoOverlayMode("expanded");
      try {
        const next = await bridge.callAnswer(callId);
        setCallState(next);
      } catch (err) {
        showError(err);
      } finally {
        setCallActionBusy(false);
      }
    },
    [callActionBusy, showError],
  );

  const handleDeclineCall = useCallback(
    async (callId: number) => {
      if (callActionBusy) return;
      setCallActionBusy(true);
      try {
        const next = await bridge.callDecline(callId);
        setCallState(next);
        if (next.phase === "idle") {
          setCallTelemetry(null);
          stopLocalCameraEncoder(true);
          remoteVideoRendererRef.current?.reset();
        }
      } catch (err) {
        showError(err);
      } finally {
        setCallActionBusy(false);
      }
    },
    [callActionBusy, showError, stopLocalCameraEncoder],
  );

  const handleHangupCall = useCallback(async () => {
    if (callHangupBusy) return;
    setCallHangupBusy(true);
    stopLocalCameraEncoder(true);
    try {
      const next = await bridge.callHangup();
      setCallState(next);
      if (next.phase === "idle") {
        setCallTelemetry(null);
        remoteVideoRendererRef.current?.reset();
      }
    } catch (err) {
      showError(err);
    } finally {
      setCallHangupBusy(false);
    }
  }, [callHangupBusy, showError, stopLocalCameraEncoder]);

  const handleToggleCallMute = useCallback(
    async (nextMuted: boolean) => {
      if (callActionBusy) return;
      setCallActionBusy(true);
      try {
        const next = await bridge.callSetMute(nextMuted);
        setCallState(next);
      } catch (err) {
        showError(err);
      } finally {
        setCallActionBusy(false);
      }
    },
    [callActionBusy, showError],
  );

  const handleToggleCallCamera = useCallback(
    async (nextEnabled: boolean) => {
      if (callActionBusy) return;
      setCallActionBusy(true);
      try {
        const next = await bridge.callSetCamera(nextEnabled);
        if (!nextEnabled && (!next.active || !next.active.cam_enabled)) {
          stopLocalCameraEncoder(true);
          setLocalCameraStatus("off");
          setLocalCameraError(null);
        }
        setCallState(next);
        if (
          nextEnabled &&
          next.active &&
          shouldCaptureLocalVideo(next.active) &&
          encoderRunningCallIdRef.current !== next.active.call_id
        ) {
          void startLocalCameraForCall(next.active.call_id, selectedCameraIdRef.current);
        }
      } catch (err) {
        showError(err);
      } finally {
        setCallActionBusy(false);
      }
    },
    [callActionBusy, showError, startLocalCameraForCall, stopLocalCameraEncoder],
  );

  const snapScrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    lastProgrammaticScrollAtRef.current = performance.now();
    const totalH = virtualTimelineRef.current?.snapToBottom(el.clientHeight || 720) ?? 0;
    el.scrollTop = Math.max(el.scrollHeight, totalH);
    if (selectedIdRef.current) {
      savedThreadScrollRef.current.set(selectedIdRef.current, {
        atBottom: true,
        distFromBottom: 0,
      });
    }
  }, []);

  const scrollVirtualToMsgId = useCallback(
    (targetId: string, align: "start" | "center" | "end" = "center"): boolean => {
      const el = scrollContainerRef.current;
      if (!el) return false;
      const targetTop = virtualTimelineRef.current?.scrollToMsgId(
        targetId,
        el.clientHeight || 720,
        align,
      );
      if (targetTop === null || targetTop === undefined) return false;
      stickToBottomRef.current = false;
      const contentTop = messagesContentRef.current?.offsetTop ?? 0;
      lastProgrammaticScrollAtRef.current = performance.now();
      el.scrollTop = contentTop + targetTop;
      return true;
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (toastErrorTimerRef.current !== null) {
        window.clearTimeout(toastErrorTimerRef.current);
        toastErrorTimerRef.current = null;
      }
      if (callNoticeTimerRef.current !== null) {
        window.clearTimeout(callNoticeTimerRef.current);
        callNoticeTimerRef.current = null;
      }
      if (socialNoticeTimerRef.current !== null) {
        window.clearTimeout(socialNoticeTimerRef.current);
        socialNoticeTimerRef.current = null;
      }
      for (const timerId of recentlyLeftTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      recentlyLeftTimersRef.current.clear();
      recentlyLeftGroupIdsRef.current.clear();
      for (const timerId of pollRefreshTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      pollRefreshTimersRef.current.clear();
      if (webToastTimerRef.current !== null) {
        window.clearTimeout(webToastTimerRef.current);
        webToastTimerRef.current = null;
      }
      if (buzzToastTimerRef.current !== null) {
        window.clearTimeout(buzzToastTimerRef.current);
        buzzToastTimerRef.current = null;
      }
      if (buzzShakeTimerRef.current !== null) {
        window.clearTimeout(buzzShakeTimerRef.current);
        buzzShakeTimerRef.current = null;
      }
      if (jumpHighlightTimerRef.current !== null) {
        window.clearTimeout(jumpHighlightTimerRef.current);
        jumpHighlightTimerRef.current = null;
      }
      if (jumpRetryTimerRef.current !== null) {
        window.clearTimeout(jumpRetryTimerRef.current);
        jumpRetryTimerRef.current = null;
      }
      if (threadsListTimerRef.current !== null) {
        window.clearTimeout(threadsListTimerRef.current);
        threadsListTimerRef.current = null;
      }
      if (scheduleAlertTimerRef.current !== null) {
        window.clearTimeout(scheduleAlertTimerRef.current);
        scheduleAlertTimerRef.current = null;
      }
      sidebarDragCleanupRef.current?.();
      sidebarDragCleanupRef.current = null;
      drawerDragCleanupRef.current?.();
      drawerDragCleanupRef.current = null;
      if (drawerIdCopiedTimerRef.current !== null) {
        window.clearTimeout(drawerIdCopiedTimerRef.current);
        drawerIdCopiedTimerRef.current = null;
      }
      localCameraEncoderRef.current?.destroy();
      localCameraEncoderRef.current = null;
      remoteVideoRendererRef.current?.destroy();
      remoteVideoRendererRef.current = null;
    };
  }, []);

  const refreshQr = useCallback(async () => {
    if (qrRefreshingRef.current) return;
    qrRefreshingRef.current = true;
    setQrRefreshing(true);
    setQrError(null);
    setQrStatus(tRef.current("qrStatusLoading"));
    try {
      const res = await bridge.startQr();
      setQrSvg(res.qr_svg);
      setQrTimeoutSec(res.qr_timeout > 0 ? res.qr_timeout : 180);
      setQrIssuedAtMs(Date.now());
      setQrStatus(tRef.current("qrStatusScanPrompt"));
    } catch (err) {
      setQrError(String(err));
      setQrStatus(tRef.current("qrStatusConnectFailed"));
    } finally {
      qrRefreshingRef.current = false;
      setQrRefreshing(false);
    }
  }, []);

  const resetSessionUi = useCallback(() => {
    setMyProfile(null);
    setProfileUid(null);
    setFriendRequestsOpen(false);
    setPendingFriendRequestsCount(0);
    setPendingGroupInvitesCount(0);
    setContactsOpen(false);
    setOnlineByUid({});
    setSidebarMutualGroupsByUid({});
    sidebarMutualCacheRef.current.clear();
    setSocialNotice(null);
    setDismissedRestoreBannerIds(new Set());
    setGdriveRestoreBusy(false);
    setLocalBackupModalState({ open: false, tab: "export" });
    setPhoneSyncModalOpen(false);
    setPhoneSyncPostLoginBanner(false);
    setPhoneSyncStatus(null);
    setPhoneRelinkProgress(null);
    setPhoneSyncSawActive(false);
    setPhoneSyncPillDismissedKey(null);
    phoneSyncTempKeyPromptedUidRef.current = null;
    setPendingAiMiniAppBuild(null);
    setEnablingMiniAppBuilder(false);
    setLeaveGroupTarget(null);
    setLeaveGroupSilent(false);
    setLeaveGroupBusy(false);
    setLeaveGroupError(null);
    setDeleteThreadTarget(null);
    setDeleteThreadBusy(false);
    setDeleteForEveryoneTarget(null);
    setDeleteForEveryoneBusy(false);
    setUnreadFilterPreservedId(null);
    setDeleteThreadError(null);
    setKickTarget(null);
    setKickBusy(false);
    setKickError(null);
    setKickBlockRejoin(false);
    deputyBusyRef.current = null;
    setDeputyBusyUid(null);
    setCreateGroupOpen(false);
    setJoinGroupLinkOpen(false);
    setJoinGroupInitialLink("");
    for (const timerId of recentlyLeftTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    recentlyLeftTimersRef.current.clear();
    recentlyLeftGroupIdsRef.current.clear();
    setForwardMessages([]);
    setForwardCaptureAttachment(null);
    setSelectMode(false);
    setSelectedMsgIds(new Set());
    setPinnedIdx(0);
    setThreadRenderLimit(100);
    setTranslationsByMsg({});
    translationCacheRef.current.clear();
    stickToBottomRef.current = false;
    setThreadAutoTranslate({});
    setThreads([]);
    setCustomFolders([]);
    setFolder("priority");
    setFolderUnreadOnly(false);
    setTypingByThread({});
    setInChatSearchOpen(false);
    setInChatSearchQuery("");
    setInChatSearchSender("");
    setInChatSearchFromDate("");
    setInChatSearchToDate("");
    setInChatSearchUrgentOnly(false);
    setInChatDeepResults(null);
    setAliasEditing(false);
    setAliasDraft("");
    setDrawerMediaQuery("");
    setDrawerSenderFilter("");
    setDrawerFileSubFilter("all");
    setDrawerContextMenu(null);
    setActiveThreadStorageUsage(null);
    setThreadCleanupOpen(false);
    setMediaHubOpen(false);
    setServerMediaStoreCache({});
    setDismissedPinBannerByThread({});
    setConfirmUnpinId(null);
    setPinnedFilterQuery("");
    loadedDraftsUidRef.current = null;
    draftsSnapshotRef.current = {};
    setDraftsByThread({});
    setHasHiddenPin(false);
    setHiddenPinSearchMatched(false);
    setHiddenListUnlocked(false);
    setHiddenPinModal(null);
    setMessages([]);
    setSelectedId(null);
    setReplyTo(null);
    setActiveThreadRootId(null);
    replacePendingAttachments([]);
    for (const entry of collectAllOutboxEntries(outboxByThreadRef.current)) {
      if (isRevocableBlobUrl(entry.attachment?.ownedPreviewUrl)) {
        URL.revokeObjectURL(entry.attachment.ownedPreviewUrl);
      }
    }
    clearReconciledOutboxTracking();
    commitOutbox({});
    setThreadDetails(null);
    setGroupMembersCache({});
    detailsFetchKeyRef.current = null;
    detailsInFlightRef.current = null;
    setThreadMenu(null);
    setThreadMenuFoldersExpanded(false);
    setThreadMenuTtlExpanded(false);
    setQuickMessages([]);
    setQuickMessagesLoading(false);
    setQuickMessagesModalOpen(false);
    setStickerStoreOpen(false);
    setStickerStoreInitialCateId(null);
    setBatchDownloadProgress(null);
    setSavingToCloud(false);
    setThreadTtlSavingId(null);
    setShowScrollDown(false);
    setUnreadBelow(0);
    setActiveDownloads([]);
    setCompletedDownload(null);
    setCallState(DEFAULT_CALL_STATE);
    setCallTelemetry(null);
    setCallActionBusy(false);
    setCallHangupBusy(false);
    setActiveCallDevicesOpen(false);
    setCallNotice(null);
    stopLocalCameraEncoder(true);
    remoteVideoRendererRef.current?.reset();
    lastVideoCallIdRef.current = null;
    lastPliRequestAtRef.current = 0;
    setVideoOverlayMode("expanded");
    for (const timerId of pollRefreshTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    pollRefreshTimersRef.current.clear();
    setLocalCameraStatus("idle");
    setLocalCameraError(null);
    setHasRemoteVideoFrame(false);
    setRemoteVideoDims(null);
    setIsLocked(false);
    setLastOpenedWebAppId(null);
    aiAutoProbeDoneRef.current = false;
    aiCancelRequestedRef.current = false;
    aiSendSeqRef.current += 1;
    aiIsStreamingRef.current = false;
    aiMsgFetchSeqRef.current += 1;
    aiSessionsReqSeqRef.current += 1;
    buzzSendingThreadRef.current.clear();
    setBuzzCooldownUntil({});
    const prevMiniApp = activeMiniAppSessionRef.current;
    if (prevMiniApp) {
      void bridge.miniappCloseSession(prevMiniApp.session_id).catch(() => undefined);
    }
    setActiveMiniAppSession(null);
    setMiniAppSessionError(null);
    setMiniAppFullMode(false);
    setMiniAppSidePanelOpen(false);
    setForwardedToMiniApp(null);
    activeAttachmentUploadIdsRef.current.clear();
    setActiveAttachmentUploadIds(new Set());
    setShareFileLimits(DEFAULT_SHARE_FILE_LIMITS);
    setActiveUploads([]);
    cancelledUploadIdsRef.current.clear();
    setAiChatOpen(false);
    setAiMessages([]);
    setAiSessions([]);
    activeAiSessionIdRef.current = "default";
    setActiveAiSessionId("default");
    try {
      localStorage.removeItem("teza.aiActiveSessionId");
    } catch {
      // Ignore storage errors
    }
    aiStreamStore.reset();
    setAiIsStreaming(false);
    setAiError(null);
    setPendingAiApprovals([]);
    aiEmergencyStoppingRef.current = false;
    setAiEmergencyStopping(false);
    setAiDraftBySession({});
    setAiUnreadCompletedCount(0);
    setAiBackgroundNotice(null);
    setQuickApprovalBusyId(null);
    setSchedules([]);
    setScheduledModalOpen(false);
    setScheduledInitialThreadId(null);
    setScheduleAlertNotice(null);
    setHasNewerHistory(false);
    pendingOpenThreadIdRef.current = null;
    leaveWebApps();
  }, [stopLocalCameraEncoder, replacePendingAttachments, commitOutbox, leaveWebApps]);

  const pendingSchedulesCount = useMemo(
    () => schedules.filter((s) => s.status === "pending" || s.status === "sending").length,
    [schedules],
  );

  const attentionScheduleCount = useMemo(
    () => schedules.filter((s) => s.status === "missed" || s.status === "failed").length,
    [schedules],
  );

  const refreshSchedules = useCallback(async () => {
    const seq = ++scheduleRefreshSeqRef.current;
    setSchedulesLoading(true);
    try {
      const list = await bridge.scheduleList("all", 200);
      if (seq === scheduleRefreshSeqRef.current) {
        setSchedules(list);
      }
    } catch {
      // Ignore transient refresh failures
    } finally {
      if (seq === scheduleRefreshSeqRef.current) {
        setSchedulesLoading(false);
      }
    }
  }, []);

  const handleToggleShowTezaAiCard = useCallback((show: boolean) => {
    setShowTezaAiCard(show);
    try {
      localStorage.setItem("teza.showAiCard", show ? "1" : "0");
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const selectActiveAiSessionId = useCallback((sessionId: string) => {
    const nextId = (sessionId || "").trim() || "default";
    activeAiSessionIdRef.current = nextId;
    setActiveAiSessionId(nextId);
    try {
      localStorage.setItem("teza.aiActiveSessionId", nextId);
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const handleOpenAiChat = useCallback(
    (targetSessionId?: string | unknown) => {
      const sid = typeof targetSessionId === "string" ? targetSessionId.trim() : "";
      if (sid && sid !== activeAiSessionIdRef.current) {
        selectActiveAiSessionId(sid);
      }
      leaveWebApps();
      setContactsOpen(false);
      setActiveThreadRootId(null);
      setDrawerOpen(false);
      setAiChatOpen(true);
      setAiUnreadCompletedCount(0);
      setAiBackgroundNotice(null);
      setMobilePane("chat");
    },
    [leaveWebApps, selectActiveAiSessionId],
  );

  const handleOpenContacts = useCallback(() => {
    leaveWebApps();
    setAiChatOpen(false);
    setActiveThreadRootId(null);
    setDrawerOpen(false);
    setContactsOpen(true);
    setMobilePane("chat");
  }, [leaveWebApps]);

  useEffect(() => {
    if (!aiBackgroundNotice) return;
    const timer = window.setTimeout(() => {
      setAiBackgroundNotice(null);
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [aiBackgroundNotice]);

  const handleAiQuickSwitchConfig = useCallback(async (update: AiConfigUpdateDto) => {
    const saved = await bridge.aiUpdateConfig(update);
    aiAutoProbeDoneRef.current = true;
    markAiAutoProbeCompleted();
    aiConfigRef.current = saved;
    setAiConfig(saved);
    return saved;
  }, []);

  const handleAiListModels = useCallback((baseUrl?: string, apiKey?: string) => {
    return bridge.aiListModels(baseUrl, apiKey);
  }, []);

  const handleAiInstallZeroClaw = useCallback(async () => {
    const res = await bridge.aiInstallZeroClaw();
    aiConfigRef.current = res.config;
    setAiConfig(res.config);
    return res;
  }, []);

  const handleSubscribeZeroClawProgress = useCallback(
    (handler: (ev: ZeroClawInstallProgressDto) => void) => {
      return bridge.onZeroClawInstallProgress(handler);
    },
    [],
  );

  const handleProbeAntigravity = useCallback((cliPath?: string) => {
    return bridge.aiProbeAntigravity(cliPath);
  }, []);

  const handleInstallAntigravity = useCallback(async () => {
    const res = await bridge.aiInstallAntigravity();
    aiConfigRef.current = res.config;
    setAiConfig(res.config);
    return res;
  }, []);

  const handleAntigravityLogin = useCallback((methodId?: string) => {
    return bridge.aiAntigravityLogin(methodId);
  }, []);

  const handleSubscribeAntigravityProgress = useCallback(
    (handler: (ev: AntigravityInstallProgressDto) => void) => {
      return bridge.onAntigravityInstallProgress(handler);
    },
    [],
  );

  const refreshAiSessions = useCallback(async (): Promise<AiSessionDto[]> => {
    const seq = ++aiSessionsReqSeqRef.current;
    const list = await bridge.aiListSessions(100);
    if (seq === aiSessionsReqSeqRef.current) {
      aiSessionsRef.current = list;
      setAiSessions(list);
    }
    return list;
  }, []);

  const clearAiToolActivitiesForSession = useCallback((sessionId: string) => {
    const sid = (sessionId || "").trim() || "default";
    aiStreamStore.clearToolActivities(sid);
  }, []);

  const handleAiSend = useCallback(
    async (rawPrompt: string) => {
      const trimmed = rawPrompt.trim();
      if (!trimmed || aiIsStreamingRef.current || aiEmergencyStoppingRef.current) return;
      const turnSeq = ++aiSendSeqRef.current;
      aiIsStreamingRef.current = true;
      const targetSid = activeAiSessionIdRef.current || "default";
      const activeCfg = aiConfigRef.current;
      const tempUserId = `tmp-ai-user-${Date.now()}`;
      const optimisticUser: AiStoredMessageDto = {
        id: tempUserId,
        session_id: targetSid,
        role: "user",
        content: trimmed,
        model: activeCfg?.model || "",
        backend: activeCfg?.backend || "zeroclaw",
        ts: Date.now(),
      };
      aiCancelRequestedRef.current = false;
      aiMsgFetchSeqRef.current += 1;
      clearAiToolActivitiesForSession(targetSid);
      setAiError(null);
      aiStreamStore.setStreamingText("");
      setAiIsStreaming(true);
      setAiMessages((prev) => [...prev, optimisticUser]);
      try {
        const reply = await bridge.aiChatSend(trimmed, targetSid);
        if (aiSendSeqRef.current !== turnSeq) return;
        const msgReqSeq = ++aiMsgFetchSeqRef.current;
        try {
          const synced = await bridge.aiListMessages(targetSid, 100);
          if (
            aiSendSeqRef.current === turnSeq &&
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === targetSid
          ) {
            setAiMessages(synced);
          }
        } catch {
          if (
            aiSendSeqRef.current === turnSeq &&
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === targetSid
          ) {
            setAiMessages((prev) => [...prev, reply]);
          }
        }
        if (aiSendSeqRef.current !== turnSeq) return;
        void refreshAiSessions().catch(() => undefined);
        aiStreamStore.setStreamingText("");
        const isAiHidden =
          !aiChatOpenRef.current || hasActiveWebAppRef.current || webAppHubOpenRef.current;
        if (isAiHidden) {
          const singleLine = (reply.content || "").replace(/\s+/g, " ").trim();
          const preview =
            singleLine.length > 96 ? `${singleLine.slice(0, 93)}...` : singleLine;
          setAiUnreadCompletedCount((c) => c + 1);
          setAiBackgroundNotice({
            tone: "done",
            preview,
            sessionId: targetSid,
          });
        }
      } catch (err) {
        if (aiSendSeqRef.current !== turnSeq) return;
        const errMsg = err instanceof Error ? err.message : String(err);
        if (activeAiSessionIdRef.current === targetSid && !aiCancelRequestedRef.current) {
          setAiError(errMsg);
        }
        const isAiHidden =
          !aiChatOpenRef.current || hasActiveWebAppRef.current || webAppHubOpenRef.current;
        if (isAiHidden && !aiCancelRequestedRef.current) {
          const cleanErrPreview = stripAntigravityAuthMarker(errMsg) || errMsg;
          setAiUnreadCompletedCount((c) => c + 1);
          setAiBackgroundNotice({
            tone: "error",
            preview:
              cleanErrPreview.length > 100
                ? `${cleanErrPreview.slice(0, 97)}...`
                : cleanErrPreview,
            sessionId: targetSid,
          });
        }
        aiStreamStore.setStreamingText("");
        const msgReqSeq = ++aiMsgFetchSeqRef.current;
        try {
          const synced = await bridge.aiListMessages(targetSid, 100);
          if (
            aiSendSeqRef.current === turnSeq &&
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === targetSid
          ) {
            setAiMessages(synced);
          }
        } catch {
          if (
            aiSendSeqRef.current === turnSeq &&
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === targetSid
          ) {
            setAiMessages((prev) => prev.filter((m) => m.id !== tempUserId));
          }
        }
        if (aiSendSeqRef.current !== turnSeq) return;
        void refreshAiSessions().catch(() => undefined);
      } finally {
        if (aiSendSeqRef.current === turnSeq) {
          aiCancelRequestedRef.current = false;
          aiIsStreamingRef.current = false;
          setAiIsStreaming(false);
        }
      }
    },
    [refreshAiSessions, clearAiToolActivitiesForSession],
  );

  const handleAiSelectSession = useCallback(
    async (sessionId: string) => {
      const targetSid = (sessionId || "").trim() || "default";
      if (aiIsStreamingRef.current) return;
      if (targetSid === activeAiSessionIdRef.current) return;
      const prevSid = activeAiSessionIdRef.current;
      clearAiToolActivitiesForSession(prevSid);
      clearAiToolActivitiesForSession(targetSid);
      selectActiveAiSessionId(targetSid);
      setAiError(null);
      aiStreamStore.setStreamingText("");
      setAiMessages([]);
      const msgReqSeq = ++aiMsgFetchSeqRef.current;
      try {
        const list = await bridge.aiListMessages(targetSid, 100);
        if (
          msgReqSeq === aiMsgFetchSeqRef.current &&
          activeAiSessionIdRef.current === targetSid
        ) {
          setAiMessages(list);
        }
      } catch (err) {
        if (
          msgReqSeq === aiMsgFetchSeqRef.current &&
          activeAiSessionIdRef.current === targetSid
        ) {
          setAiError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [selectActiveAiSessionId, clearAiToolActivitiesForSession],
  );

  const handleAiCreateSession = useCallback(async () => {
    if (aiIsStreamingRef.current) return;
    try {
      const created = await bridge.aiCreateSession();
      aiSessionsReqSeqRef.current += 1;
      aiMsgFetchSeqRef.current += 1;
      clearAiToolActivitiesForSession(activeAiSessionIdRef.current);
      selectActiveAiSessionId(created.id);
      setAiMessages([]);
      aiStreamStore.setStreamingText("");
      setAiError(null);
      try {
        await refreshAiSessions();
      } catch {
        const nextList = [created, ...aiSessionsRef.current.filter((s) => s.id !== created.id)];
        aiSessionsRef.current = nextList;
        setAiSessions(nextList);
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }, [selectActiveAiSessionId, refreshAiSessions, clearAiToolActivitiesForSession]);

  const handleAiRenameSession = useCallback(
    async (sessionId: string, title: string) => {
      const updated = await bridge.aiRenameSession(sessionId, title);
      try {
        await refreshAiSessions();
      } catch {
        setAiSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }
    },
    [refreshAiSessions],
  );

  const handleAiDeleteSession = useCallback(
    async (sessionId: string) => {
      if (aiIsStreamingRef.current && sessionId === activeAiSessionIdRef.current) return;
      await bridge.aiDeleteSession(sessionId);
      clearAiToolActivitiesForSession(sessionId);
      setAiDraftBySession((prev) => {
        if (!(sessionId in prev)) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
      let remaining: AiSessionDto[];
      try {
        remaining = await refreshAiSessions();
      } catch {
        remaining = aiSessionsRef.current.filter((s) => s.id !== sessionId);
        aiSessionsRef.current = remaining;
        setAiSessions(remaining);
      }
      if (activeAiSessionIdRef.current === sessionId) {
        const nextSid = remaining[0]?.id || "default";
        clearAiToolActivitiesForSession(nextSid);
        selectActiveAiSessionId(nextSid);
        setAiError(null);
        aiStreamStore.setStreamingText("");
        const msgReqSeq = ++aiMsgFetchSeqRef.current;
        try {
          const list = await bridge.aiListMessages(nextSid, 100);
          if (
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === nextSid
          ) {
            setAiMessages(list);
          }
        } catch {
          if (
            msgReqSeq === aiMsgFetchSeqRef.current &&
            activeAiSessionIdRef.current === nextSid
          ) {
            setAiMessages([]);
          }
        }
      }
    },
    [refreshAiSessions, selectActiveAiSessionId, clearAiToolActivitiesForSession],
  );

  const handleAiClearHistory = useCallback(async () => {
    const targetSid = activeAiSessionIdRef.current || "default";
    aiMsgFetchSeqRef.current += 1;
    try {
      await bridge.aiClearMessages(targetSid);
      aiMsgFetchSeqRef.current += 1;
      clearAiToolActivitiesForSession(targetSid);
      if (activeAiSessionIdRef.current === targetSid) {
        aiSendSeqRef.current += 1;
        aiIsStreamingRef.current = false;
        setAiIsStreaming(false);
        setAiMessages([]);
        aiStreamStore.setStreamingText("");
        setAiError(null);
      }
      void refreshAiSessions().catch(() => undefined);
    } catch (err) {
      if (activeAiSessionIdRef.current === targetSid) {
        setAiError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [refreshAiSessions, clearAiToolActivitiesForSession]);

  const handleAiCancelStream = useCallback(() => {
    if (!aiIsStreamingRef.current) return;
    aiCancelRequestedRef.current = true;
    void bridge.aiChatCancel(activeAiSessionIdRef.current || "default").catch(() => undefined);
  }, []);

  const handleResolveAiApproval = useCallback(
    async (approvalId: string, decision: AiApprovalDecision) => {
      if (!approvalId) return;
      try {
        const resolved = await bridge.aiResolveToolApproval(approvalId, decision);
        setPendingAiApprovals((prev) => prev.filter((item) => item.approval_id !== approvalId));
        if (!resolved) {
          showSocialNotice(tRef.current("aiApprovalAlreadyExpired"), "warn");
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showError(tRef.current("aiApprovalResolveFailed", { error: msg }));
        throw err;
      }
    },
    [showError, showSocialNotice],
  );

  const handleAiEmergencyStop = useCallback(async () => {
    if (aiEmergencyStoppingRef.current) return;
    aiEmergencyStoppingRef.current = true;
    setAiEmergencyStopping(true);
    aiCancelRequestedRef.current = true;
    aiSendSeqRef.current += 1;
    aiIsStreamingRef.current = false;
    setAiIsStreaming(false);
    try {
      const res = await bridge.aiEmergencyStop();
      setPendingAiApprovals([]);
      aiStreamStore.clearAllToolActivities();
      aiStreamStore.setStreamingText("");
      aiIsStreamingRef.current = false;
      setAiIsStreaming(false);
      setAiError(null);
      showSocialNotice(
        tRef.current("aiEstopDoneToast", {
          approvals: res?.cancelled_approvals ?? 0,
          processes: res?.killed_processes ?? 0,
        }),
        "warn",
      );
    } catch (err) {
      showError(err);
    } finally {
      aiEmergencyStoppingRef.current = false;
      setAiEmergencyStopping(false);
    }
  }, [showError, showSocialNotice]);

  const handleAiRunZeroClawCommand = useCallback(
    async (command: "memory" | "memory_clear" | "skills" | "status"): Promise<AiCommandResultDto> => {
      const targetSid = activeAiSessionIdRef.current || "default";
      const result = await bridge.aiRunZeroClawCommand(command, targetSid);
      if (command === "memory_clear") {
        void refreshAiSessions().catch(() => undefined);
      }
      return result;
    },
    [refreshAiSessions],
  );

  const handleSummarizeUnread = useCallback(async (threadId: string) => {
    if (!threadId) return;
    aiStreamStore.setSummary(threadId, {
      loading: true,
      streamingText: "",
      result: null,
      error: null,
    });
    try {
      const summary = await bridge.aiSummarizeUnread(threadId);
      aiStreamStore.setSummary(threadId, {
        loading: false,
        streamingText: "",
        result: summary,
        error: null,
      });
    } catch (err) {
      const rawErr = err instanceof Error ? err.message : String(err);
      const cleanErr = stripAntigravityAuthMarker(rawErr) || rawErr;
      aiStreamStore.setSummary(threadId, {
        loading: false,
        streamingText: "",
        result: null,
        error: cleanErr,
      });
    }
  }, []);

  const handleDismissSummary = useCallback((threadId: string) => {
    aiStreamStore.deleteSummary(threadId);
  }, []);

  const refreshShareFileLimits = useCallback(() => {
    void bridge
      .getAttachmentLimits()
      .then((limits) => setShareFileLimits(normalizeShareFileLimits(limits)))
      .catch(() => undefined);
  }, []);

  const handleCancelUpload = useCallback((uploadId: string) => {
    if (!uploadId) return;
    cancelledUploadIdsRef.current.add(uploadId);
    setActiveUploads((prev) => removeUploadProgress(prev, uploadId));
    void bridge.cancelAttachmentUpload(uploadId).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!authed) {
      setActiveUploads([]);
      return;
    }
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void bridge
      .onUploadProgress((payload) => {
        if (cancelled) return;
        if (isTerminalUploadStage(payload.stage)) {
          cancelledUploadIdsRef.current.delete(payload.upload_id);
          setActiveUploads((prev) => removeUploadProgress(prev, payload.upload_id));
          return;
        }
        if (cancelledUploadIdsRef.current.has(payload.upload_id)) return;
        setActiveUploads((prev) => upsertUploadProgress(prev, payload));
      })
      .then((fn) => {
        if (cancelled) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [authed]);

  useEffect(() => {
    if (!authed) return;
    refreshShareFileLimits();
    void bridge
      .getTranslateConfig()
      .then(setTranslateCfg)
      .catch(() => undefined);
    void bridge
      .aiGetConfig()
      .then(setAiConfig)
      .catch(() => undefined);
    void refreshSchedules();
    void bridge
      .callGetState()
      .then(setCallState)
      .catch(() => undefined);
    refreshCallDevices();
  }, [authed, refreshCallDevices, refreshSchedules, refreshShareFileLimits]);

  useEffect(() => {
    if (!authed || !relayCfgLoaded || !aiConfig || aiAutoProbeDoneRef.current) return;
    if (hasCompletedAiAutoProbe()) {
      aiAutoProbeDoneRef.current = true;
      return;
    }
    if (aiConfig.enabled || aiConfig.has_api_key) {
      aiAutoProbeDoneRef.current = true;
      markAiAutoProbeCompleted();
      return;
    }
    if (relayCfg?.enabled) return;
    aiAutoProbeDoneRef.current = true;
    markAiAutoProbeCompleted();
    let cancelled = false;
    void bridge
      .aiProbeCli()
      .then(async (probe) => {
        if (cancelled || !probe.available) return;
        const latest = aiConfigRef.current;
        if (latest?.enabled || latest?.has_api_key) return;
        const updated = await bridge.aiUpdateConfig({
          enabled: true,
          backend: "zeroclaw",
        });
        if (!cancelled) {
          aiConfigRef.current = updated;
          setAiConfig(updated);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authed, relayCfgLoaded, aiConfig, relayCfg?.enabled]);

  useEffect(() => {
    if (!authed || !aiChatOpen) return;
    let cancelled = false;
    void bridge
      .aiGetConfig()
      .then((cfg) => {
        if (!cancelled) {
          aiConfigRef.current = cfg;
          setAiConfig(cfg);
        }
      })
      .catch(() => undefined);

    const requestedSid = activeAiSessionIdRef.current || "default";
    const sessionsReqSeq = ++aiSessionsReqSeqRef.current;
    void (async () => {
      let targetSid = requestedSid;
      try {
        const sessions = await bridge.aiListSessions(100);
        if (cancelled || sessionsReqSeq !== aiSessionsReqSeqRef.current) return;
        aiSessionsRef.current = sessions;
        setAiSessions(sessions);
        const exists = sessions.some((s) => s.id === targetSid);
        if (!exists && sessions.length > 0 && targetSid !== "default") {
          targetSid = sessions[0].id || "default";
          selectActiveAiSessionId(targetSid);
        }
      } catch {
        // Keep current targetSid if listing sessions fails transiently
      }
      if (cancelled || sessionsReqSeq !== aiSessionsReqSeqRef.current) return;
      const msgReqSeq = ++aiMsgFetchSeqRef.current;
      try {
        const list = await bridge.aiListMessages(targetSid, 100);
        if (
          !cancelled &&
          msgReqSeq === aiMsgFetchSeqRef.current &&
          activeAiSessionIdRef.current === targetSid
        ) {
          setAiMessages((prev) => {
            if (!aiIsStreamingRef.current) return list;
            const optimistic = prev.filter(
              (m) =>
                m.id.startsWith("tmp-ai-user-") &&
                m.session_id === targetSid &&
                !list.some(
                  (saved) => saved.role === "user" && saved.content.trim() === m.content.trim(),
                ),
            );
            return optimistic.length > 0 ? [...list, ...optimistic] : list;
          });
        }
      } catch {
        // Ignore transient message fetch failure
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authed, aiChatOpen, selectActiveAiSessionId]);

  useEffect(() => {
    if (!authed) return;
    let disposed = false;
    const unsubs: (() => void)[] = [];

    const register = (promise: Promise<() => void>) => {
      void promise
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unsubs.push(fn);
          }
        })
        .catch(() => undefined);
    };

    register(
      bridge.onAiStreamDelta((ev) => {
        if (disposed) return;
        const sid = ev.session_id || "default";
        if (sid !== activeAiSessionIdRef.current || !aiIsStreamingRef.current) return;
        if (ev.delta) {
          aiStreamStore.appendStreamDelta(ev.delta);
        }
      }),
    );

    register(
      bridge.onAiSummaryDelta((ev) => {
        if (disposed || !ev.thread_id || !ev.delta) return;
        const cur = aiStreamStore.getSummary(ev.thread_id);
        if (!cur || !cur.loading) return;
        aiStreamStore.appendSummaryDelta(ev.thread_id, ev.delta);
      }),
    );

    register(
      bridge.onAiToolActivity((ev) => {
        if (disposed || !ev || !ev.tool_call_id) return;
        const sid = (ev.session_id || "").trim() || activeAiSessionIdRef.current || "default";
        aiStreamStore.pushToolActivity(sid, { ...ev, session_id: sid });
      }),
    );

    register(
      bridge.onAiToolApproval((ev) => {
        if (disposed || !ev || !ev.approval_id) return;
        setPendingAiApprovals((prev) => {
          const idx = prev.findIndex((item) => item.approval_id === ev.approval_id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = ev;
            return next;
          }
          return [...prev, ev];
        });
      }),
    );

    register(
      bridge.onAiToolApprovalResolved((ev) => {
        if (disposed || !ev || !ev.approval_id) return;
        setPendingAiApprovals((prev) => {
          if (!prev.some((item) => item.approval_id === ev.approval_id)) return prev;
          return prev.filter((item) => item.approval_id !== ev.approval_id);
        });
      }),
    );

    register(
      bridge.onAiComposeDraft((ev) => {
        if (disposed || isPopoutMode || !ev || !ev.thread_id) return;
        const tid = ev.thread_id.trim();
        if (!tid) return;
        setDraftForThread(tid, typeof ev.text === "string" ? ev.text : "");
        if (!effectiveLockedRef.current) {
          if (ev.open_thread) {
            openThreadByIdRef.current(tid);
          }
          const targetThread = threadsRef.current.find((th) => th.id === tid);
          showSocialNotice(
            tRef.current("aiComposeDraftToast", { title: targetThread?.title || tid }),
            "info",
          );
        }
      }),
    );

    register(
      bridge.onAiOpenThread((ev) => {
        if (disposed || isPopoutMode || !ev || !ev.thread_id) return;
        const tid = ev.thread_id.trim();
        if (!tid || effectiveLockedRef.current) return;
        openThreadByIdRef.current(tid);
      }),
    );

    register(
      bridge.onMiniAppPreviewDraft((ev) => {
        if (disposed || isPopoutMode || !ev || !ev.draft_id || effectiveLockedRef.current) return;
        const targetTid = (ev.thread_id || selectedIdRef.current || "").trim() || null;
        setActiveWebAppId(null);
        setWebAppHubOpen(false);
        setAiChatOpen(false);
        setContactsOpen(false);
        setMiniAppFullMode(false);
        setMiniAppSidePanelOpen(true);
        setMiniAppSessionLoading(true);
        setMiniAppSessionError(null);
        const prevSession = activeMiniAppSessionRef.current;
        if (prevSession) {
          void bridge.miniappCloseSession(prevSession.session_id).catch(() => undefined);
        }
        void bridge
          .miniappOpenSession({
            appId: ev.app_id || `draft:${ev.draft_id}`,
            draftId: ev.draft_id,
            threadId: targetTid,
            groupId: ev.group_id ?? null,
            sandboxPreview: true,
          })
          .then((session) => {
            if (disposed) return;
            setActiveMiniAppSession(session);
            setMiniAppSessionLoading(false);
            showSocialNotice(
              tRef.current("miniAppPreviewDraftToast", {
                name: ev.name || session.manifest.name || ev.draft_id,
              }),
              "info",
            );
          })
          .catch((err) => {
            if (disposed) return;
            setMiniAppSessionLoading(false);
            setMiniAppSessionError(err instanceof Error ? err.message : String(err));
          });
      }),
    );

    register(
      bridge.onMiniAppComposerInsert((ev) => {
        if (disposed || !ev || typeof ev.text !== "string") return;
        const tid = (ev.thread_id || selectedIdRef.current || "").trim();
        if (!tid) return;
        if (isPopoutMode && tid !== popoutThreadId) return;
        const currentDraft = draftsSnapshotRef.current[tid] ?? "";
        const merged = mergeComposerInsertText(
          currentDraft,
          ev.text,
          ev.mode === "replace" ? "replace" : "append",
        );
        setDraftForThread(tid, merged);
        setReplyFocusSeq((n) => n + 1);
        if (!effectiveLockedRef.current) {
          showSocialNotice(tRef.current("miniAppComposerInsertedToast"), "info");
        }
      }),
    );

    register(
      bridge.onMiniAppJumpToMessage((ev) => {
        if (disposed || !ev || !ev.msg_id || effectiveLockedRef.current) return;
        const tid = (ev.thread_id || selectedIdRef.current || "").trim();
        if (!tid) return;
        if (isPopoutMode && tid !== popoutThreadId) return;
        handleJumpToPipMessageRef.current(tid, ev.msg_id);
      }),
    );

    register(
      bridge.onMiniAppChatPostSummaryRequest((ev) => {
        if (
          disposed ||
          isPopoutMode ||
          !ev ||
          (!ev.text && !ev.image_data_url) ||
          effectiveLockedRef.current
        ) {
          return;
        }
        setMiniAppPostSummaryReq(ev);
      }),
    );

    register(
      bridge.onMiniAppToast((ev) => {
        if (disposed || isPopoutMode || !ev || !ev.message || effectiveLockedRef.current) return;
        if (ev.tone === "error") {
          showError(ev.message);
        } else {
          showSocialNotice(ev.message, ev.tone === "warn" ? "warn" : "info");
        }
      }),
    );

    register(
      bridge.onMiniAppGroupUpdated((ev) => {
        if (disposed || !ev || !ev.group_id) return;
        if (ev.group_id === selectedIdRef.current) {
          void refreshGroupMiniApps(ev.group_id);
        }
        groupDbUpdateSeqRef.current += 1;
        setGroupDbUpdateForMiniApp({
          seq: groupDbUpdateSeqRef.current,
          event: ev,
        });
      }),
    );

    register(
      bridge.onScheduleUpdated((ev) => {
        if (disposed) return;
        void refreshSchedules();
        if (ev && (ev.status === "missed" || ev.status === "failed")) {
          const targetTitle = ev.thread_title || ev.thread_id;
          const text =
            ev.status === "missed"
              ? tRef.current("schedMissedToast", { title: targetTitle })
              : tRef.current("schedFailedToast", {
                  title: targetTitle,
                  error: ev.last_error || tRef.current("schedFailedGenericReason"),
                });
          showScheduleAlert(text, ev.status === "failed" ? "error" : "warn");
        }
      }),
    );

    return () => {
      disposed = true;
      for (const fn of unsubs) {
        try {
          fn();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [authed, refreshSchedules, setDraftForThread, showScheduleAlert, showSocialNotice]);

  useEffect(() => {
    if (isPopoutMode || !authed || isLocked || callState.phase !== "incoming_ringing") return;
    return startIncomingRingtone(notifyPrefs.sound);
  }, [authed, isLocked, callState.phase, notifyPrefs.sound]);

  const activeVideoCallId =
    callState.active?.call_type === "DirectVideo" && callState.phase !== "idle"
      ? callState.active.call_id
      : null;

  useEffect(() => {
    if (activeVideoCallId === lastVideoCallIdRef.current) return;
    lastVideoCallIdRef.current = activeVideoCallId;
    lastPliRequestAtRef.current = 0;
    remoteVideoRendererRef.current?.reset();
    setHasRemoteVideoFrame(false);
    setRemoteVideoDims(null);
    setVideoOverlayMode("expanded");
    if (activeVideoCallId === null) {
      stopLocalCameraEncoder(true);
      setLocalCameraStatus("idle");
      setLocalCameraError(null);
    } else {
      refreshCameraDevices();
    }
  }, [activeVideoCallId, refreshCameraDevices, stopLocalCameraEncoder]);

  useEffect(() => {
    const active = callState.active;
    if (active?.call_type === "DirectVideo" && !active.peer_cam_enabled) {
      setHasRemoteVideoFrame(false);
      remoteVideoRendererRef.current?.reset();
    }
  }, [callState.active?.call_id, callState.active?.call_type, callState.active?.peer_cam_enabled]);

  useEffect(() => {
    const active = callState.active;
    if (shouldCaptureLocalVideo(active, effectiveLocked) && active) {
      if (
        encoderRunningCallIdRef.current !== active.call_id ||
        encoderRunningDeviceIdRef.current !== selectedCameraId
      ) {
        void startLocalCameraForCall(active.call_id, selectedCameraId);
      }
      return;
    }

    if (localCameraEncoderRef.current || encoderRunningCallIdRef.current !== null) {
      stopLocalCameraEncoder(true);
      if (active?.call_type === "DirectVideo" && (!active.cam_enabled || effectiveLocked)) {
        setLocalCameraStatus((prev) => (isCameraFailureStatus(prev) ? prev : "off"));
      }
    }
  }, [
    callState.active?.call_id,
    callState.active?.call_type,
    callState.active?.phase,
    callState.active?.cam_enabled,
    effectiveLocked,
    selectedCameraId,
    startLocalCameraForCall,
    stopLocalCameraEncoder,
  ]);

  const isTranslatableText = useCallback((m: MessageDto) => {
    if (m.is_recalled) return false;
    return getDisplayBodyText(m).trim().length > 0;
  }, []);

  const translateBatchMessages = useCallback(
    async (
      targetMsgs: MessageDto[],
      targetLang: string,
      singleMode = false,
      forceRefresh = false,
    ) => {
      const candidates = targetMsgs.filter((m) => {
        if (!isTranslatableText(m)) return false;
        if (!forceRefresh) {
          const cur = translationsRef.current[m.msg_id];
          if (
            !singleMode &&
            cur &&
            cur.targetLang === targetLang &&
            (cur.text || cur.loading || cur.skipped)
          ) {
            return false;
          }
        }
        return !inFlightTranslateRef.current.has(`${m.msg_id}:${targetLang}`);
      });
      if (candidates.length === 0) return;

      const detectMode = translateCfgRef.current?.detect_mode ?? "api_cache";
      const immediateUpdates: Record<string, MessageTranslationState> = {};
      const toFetch: { msg: MessageDto; text: string }[] = [];

      for (const m of candidates) {
        const text = getDisplayBodyText(m);
        const cacheKey = `${m.msg_id}:${targetLang}`;
        if (!forceRefresh) {
          const cached = translationCacheRef.current.get(cacheKey);
          if (cached) {
            immediateUpdates[m.msg_id] =
              singleMode && cached.skipped && cached.src
                ? { ...cached, note: t("alreadyInTargetLang", { lang: targetLang }) }
                : cached;
            continue;
          }
        }

        const skipReason = classifySkipTranslation(text, targetLang);
        if (!forceRefresh && skipReason === "non_linguistic") {
          const baseEntry: MessageTranslationState = {
            targetLang,
            loading: false,
            skipped: true,
          };
          translationCacheRef.current.set(cacheKey, baseEntry);
          immediateUpdates[m.msg_id] = baseEntry;
          continue;
        }
        if (
          !forceRefresh &&
          skipReason === "same_language" &&
          detectMode === "local_smart_skip"
        ) {
          const baseEntry: MessageTranslationState = {
            targetLang,
            loading: false,
            skipped: true,
            src: normalizeLangBase(targetLang),
          };
          translationCacheRef.current.set(cacheKey, baseEntry);
          immediateUpdates[m.msg_id] = singleMode
            ? { ...baseEntry, note: t("alreadyInTargetLang", { lang: targetLang }) }
            : baseEntry;
          continue;
        }

        toFetch.push({ msg: m, text });
      }

      if (Object.keys(immediateUpdates).length > 0) {
        setTranslationsByMsg((prev) => ({ ...prev, ...immediateUpdates }));
      }
      if (toFetch.length === 0) return;

      const activeProvider = translateCfgRef.current?.provider ?? "deepl";
      const waves = splitNewestFirstTranslateWaves(toFetch, activeProvider);
      const originThreadId = selectedIdRef.current;
      const pendingSet = new Set(toFetch.map(({ msg: m }) => m.msg_id));

      for (const { msg: m } of toFetch) {
        inFlightTranslateRef.current.add(`${m.msg_id}:${targetLang}`);
      }
      setTranslationsByMsg((prev) => {
        const next = { ...prev };
        for (const { msg: m } of toFetch) {
          next[m.msg_id] = { targetLang, loading: true };
        }
        return next;
      });
      if (!singleMode) setThreadTranslating(true);

      try {
        for (let waveIdx = 0; waveIdx < waves.length; waveIdx += 1) {
          const wave = waves[waveIdx];
          if (
            waveIdx > 0 &&
            !singleMode &&
            originThreadId &&
            (selectedIdRef.current !== originThreadId ||
              threadAutoTranslateRef.current[originThreadId] !== targetLang)
          ) {
            break;
          }
          const results = await bridge.translateMessages(
            wave.map(({ msg: m, text }) => ({ msg_id: m.msg_id, text })),
            targetLang,
            undefined,
            forceRefresh,
          );
          const byId = new Map(results.map((r) => [r.msg_id, r]));
          const fetchedEntries: Record<string, MessageTranslationState> = {};
          const missingIds: string[] = [];
          for (const { msg: m, text } of wave) {
            pendingSet.delete(m.msg_id);
            inFlightTranslateRef.current.delete(`${m.msg_id}:${targetLang}`);
            const hit = byId.get(m.msg_id);
            const cacheKey = `${m.msg_id}:${targetLang}`;
            if (!hit) {
              missingIds.push(m.msg_id);
              continue;
            }
            const isSkipped =
              Boolean(hit.skipped) ||
              isSameLangCode(hit.detected_source_lang, targetLang) ||
              isEffectivelySameText(text, hit.translated_text);
            if (isSkipped) {
              const baseEntry: MessageTranslationState = {
                targetLang,
                loading: false,
                skipped: true,
                src: hit.detected_source_lang,
              };
              translationCacheRef.current.set(cacheKey, baseEntry);
              fetchedEntries[m.msg_id] = singleMode
                ? { ...baseEntry, note: t("alreadyInTargetLang", { lang: targetLang }) }
                : baseEntry;
            } else {
              const entry: MessageTranslationState = {
                text: hit.translated_text,
                src: hit.detected_source_lang,
                targetLang,
                loading: false,
              };
              translationCacheRef.current.set(cacheKey, entry);
              fetchedEntries[m.msg_id] = entry;
            }
          }
          setTranslationsByMsg((prev) => {
            const next = { ...prev, ...fetchedEntries };
            for (const mid of missingIds) {
              delete next[mid];
            }
            return next;
          });
        }
      } catch (err) {
        const msg = String(err);
        setTranslationsByMsg((prev) => {
          const next = { ...prev };
          for (const mid of pendingSet) {
            if (singleMode) {
              next[mid] = { targetLang, loading: false, error: msg };
            } else {
              delete next[mid];
            }
          }
          return next;
        });
        showError(msg);
      } finally {
        if (pendingSet.size > 0) {
          setTranslationsByMsg((prev) => {
            const next = { ...prev };
            for (const mid of pendingSet) {
              if (next[mid]?.loading) {
                delete next[mid];
              }
            }
            return next;
          });
        }
        for (const { msg: m } of toFetch) {
          inFlightTranslateRef.current.delete(`${m.msg_id}:${targetLang}`);
        }
        if (!singleMode) setThreadTranslating(false);
      }
    },
    [isTranslatableText, showError, t],
  );

  const handleTranslateSingle = useCallback(
    (msg: MessageDto) => {
      const targetLang =
        (selectedIdRef.current && threadAutoTranslate[selectedIdRef.current]) ||
        translateCode;
      void translateBatchMessages([msg], targetLang, true);
    },
    [threadAutoTranslate, translateCode, translateBatchMessages],
  );

  const handleToggleThreadTranslate = useCallback(() => {
    if (!selectedId) return;
    const current = threadAutoTranslate[selectedId];
    if (current) {
      setThreadAutoTranslate((prev) => {
        const next = { ...prev };
        delete next[selectedId];
        return next;
      });
      setTranslationsByMsg((prev) => {
        const next = { ...prev };
        for (const m of messages) {
          delete next[m.msg_id];
        }
        return next;
      });
    } else {
      setThreadAutoTranslate((prev) => ({ ...prev, [selectedId]: translateCode }));
    }
  }, [selectedId, threadAutoTranslate, translateCode, messages]);

  const scheduleRefreshLocalThreads = useCallback((immediate = false) => {
    const run = () => {
      if (threadsListInFlightRef.current) {
        threadsListQueuedRef.current = true;
        return;
      }
      threadsListInFlightRef.current = true;
      threadsListQueuedRef.current = false;
      const gen = ++threadsListGenRef.current;
      void bridge
        .listThreads("all")
        .then((list) => {
          if (gen === threadsListGenRef.current) {
            setThreads(list);
            if (!selectedIdRef.current && list.length > 0) {
              const firstVisible =
                list.find((t) => !t.is_hidden && !t.is_archived && !t.is_low_priority) ??
                list.find((t) => !t.is_hidden && !t.is_archived) ??
                list.find((t) => !t.is_hidden);
              if (firstVisible) {
                setSelectedId(firstVisible.id);
              }
            }
          }
        })
        .catch(() => undefined)
        .finally(() => {
          threadsListInFlightRef.current = false;
          if (threadsListQueuedRef.current) {
            threadsListQueuedRef.current = false;
            scheduleRefreshLocalThreads(false);
          }
        });
    };
    if (immediate) {
      if (threadsListTimerRef.current !== null) {
        window.clearTimeout(threadsListTimerRef.current);
        threadsListTimerRef.current = null;
      }
      run();
      return;
    }
    if (threadsListTimerRef.current !== null) return;
    threadsListTimerRef.current = window.setTimeout(() => {
      threadsListTimerRef.current = null;
      run();
    }, 80);
  }, []);

  const healSelectedThreadIfBehindPreview = useCallback((list: ThreadDto[]) => {
    const curTid = selectedIdRef.current;
    if (!curTid || hasNewerHistoryRef.current) return;
    const synced = list.find((item) => item.id === curTid);
    if (!synced || synced.last_ts <= 0) return;
    const newestLoadedTs = messagesRef.current.reduce(
      (best, m) => (m.thread_id === curTid && m.ts > best ? m.ts : best),
      0,
    );
    if (synced.last_ts <= newestLoadedTs) return;
    void bridge
      .loadMessages(curTid, undefined, true)
      .then((page) => {
        if (selectedIdRef.current !== curTid || hasNewerHistoryRef.current) return;
        const cleanMessages = dedupeOptimisticPollMessages(page.messages);
        if (cleanMessages.length > 0) {
          setMessages((prevMsgs) => {
            let next = prevMsgs;
            for (const m of cleanMessages) {
              next = upsertMsg(next, m, serverClockOffsetMsRef.current);
            }
            return mergeOutboxIntoMessages(
              curTid,
              next,
              outboxByThreadRef.current,
              serverClockOffsetMsRef.current,
            );
          });
        }
        if (page.has_more) {
          setHasMoreHistory((prev) => prev || page.has_more);
        }
      })
      .catch(() => undefined);
  }, []);

  const syncRemoteThreads = useCallback(async (notify = false) => {
    setSyncing(true);
    if (notify) {
      showSocialNotice(tRef.current("syncThreadsStartedToast"), "info");
    }
    try {
      const prevThreads = threadsRef.current;
      const list = await bridge.syncThreads("all");
      sidebarMutualCacheRef.current.clear();
      setSidebarMutualEpoch((n) => n + 1);
      threadsListGenRef.current += 1;
      setThreads(list);
      void bridge
        .autodeleteGetConvers(true)
        .then((ttlMap) => {
          if (!authedRef.current || !ttlMap) return;
          setThreads((prev) => {
            let changed = false;
            const next = prev.map((th) => {
              const nextTtl = ttlMap[th.id] ?? 0;
              if ((th.ttl_ms ?? 0) === nextTtl) return th;
              changed = true;
              return { ...th, ttl_ms: nextTtl };
            });
            return changed ? next : prev;
          });
        })
        .catch(() => undefined);
      void bridge
        .hasHiddenPin()
        .then(setHasHiddenPin)
        .catch(() => undefined);
      void bridge
        .syncRemoteLabelFolders()
        .then((updated) => {
          if (authedRef.current) setCustomFolders(updated);
        })
        .catch(() => undefined);
      const curTid = selectedIdRef.current;
      if (curTid) {
        const wasVisible = prevThreads.some((t) => t.id === curTid && !t.is_hidden);
        const nowHidden = list.some((t) => t.id === curTid && Boolean(t.is_hidden));
        if (wasVisible && nowHidden) {
          setSelectedId(null);
          setActiveThreadRootId(null);
          setMobilePane("list");
        }
      }
      if (curTid && pendingMarkReadRef.current === curTid) {
        const synced = list.find((t) => t.id === curTid);
        if (synced && synced.unread_count === 0) {
          pendingMarkReadRef.current = null;
          setUnreadDividerCount(0);
          setUnreadBelow(0);
        }
      }
      healSelectedThreadIfBehindPreview(list);
      if (!selectedIdRef.current && list.length > 0) {
        const firstVisible =
          list.find((t) => !t.is_hidden && !t.is_archived && !t.is_low_priority) ??
          list.find((t) => !t.is_hidden && !t.is_archived) ??
          list.find((t) => !t.is_hidden);
        if (firstVisible) {
          setSelectedId(firstVisible.id);
        }
      }
      if (notify) {
        showSocialNotice(tRef.current("syncThreadsDoneToast", { count: list.length }), "success");
      }
    } catch (err) {
      showError(err);
    } finally {
      setSyncing(false);
    }
  }, [healSelectedThreadIfBehindPreview, showError, showSocialNotice]);

  const refreshThreadsSilently = useCallback(async () => {
    if (silentSyncInFlightRef.current) return;
    silentSyncInFlightRef.current = true;
    try {
      const prevThreads = threadsRef.current;
      const list = await bridge.syncThreads("all");
      sidebarMutualCacheRef.current.clear();
      setSidebarMutualEpoch((n) => n + 1);
      threadsListGenRef.current += 1;
      setThreads(list);
      void bridge
        .autodeleteGetConvers(true)
        .then((ttlMap) => {
          if (!authedRef.current || !ttlMap) return;
          setThreads((prev) => {
            let changed = false;
            const next = prev.map((th) => {
              const nextTtl = ttlMap[th.id] ?? 0;
              if ((th.ttl_ms ?? 0) === nextTtl) return th;
              changed = true;
              return { ...th, ttl_ms: nextTtl };
            });
            return changed ? next : prev;
          });
        })
        .catch(() => undefined);
      void bridge
        .hasHiddenPin()
        .then(setHasHiddenPin)
        .catch(() => undefined);
      void bridge
        .syncRemoteLabelFolders()
        .then((updated) => {
          if (authedRef.current) setCustomFolders(updated);
        })
        .catch(() => undefined);
      const curTid = selectedIdRef.current;
      if (curTid) {
        const wasVisible = prevThreads.some((t) => t.id === curTid && !t.is_hidden);
        const nowHidden = list.some((t) => t.id === curTid && Boolean(t.is_hidden));
        if (wasVisible && nowHidden) {
          setSelectedId(null);
          setActiveThreadRootId(null);
          setMobilePane("list");
        }
      }
      if (curTid && pendingMarkReadRef.current === curTid) {
        const synced = list.find((item) => item.id === curTid);
        if (synced && synced.unread_count === 0) {
          pendingMarkReadRef.current = null;
          setUnreadDividerCount(0);
          setUnreadBelow(0);
        }
      }
      healSelectedThreadIfBehindPreview(list);
    } catch {
      // Best-effort silent refresh
    } finally {
      silentSyncInFlightRef.current = false;
    }
  }, [healSelectedThreadIfBehindPreview]);

  const refreshFriendRequestsCount = useCallback(async () => {
    try {
      const res = await bridge.friendListRequests();
      setPendingFriendRequestsCount(Array.isArray(res.received) ? res.received.length : 0);
    } catch {
      // Best-effort badge refresh
    }
  }, []);

  const refreshGroupInvitesCount = useCallback(async () => {
    try {
      const res = await bridge.groupInvitesList(0, null);
      const count = Math.max(
        typeof res.total === "number" && Number.isFinite(res.total) ? res.total : 0,
        Array.isArray(res.invitations) ? res.invitations.length : 0,
      );
      setPendingGroupInvitesCount(count);
    } catch {
      // Best-effort badge refresh
    }
  }, []);

  const refreshOnlineStatuses = useCallback(async () => {
    try {
      const list = await bridge.contactsGetOnlineStatuses();
      if (!Array.isArray(list)) return;
      setOnlineByUid((prev) => {
        const next = { ...prev };
        for (const item of list) {
          if (item?.uid) next[item.uid] = item;
        }
        return next;
      });
    } catch {
      // Best-effort presence refresh
    }
  }, []);

  const handleRelationshipChanged = useCallback(() => {
    void refreshFriendRequestsCount();
    void refreshThreadsSilently();
  }, [refreshFriendRequestsCount, refreshThreadsSilently]);

  const removeGroupThreadLocally = useCallback((groupId: string) => {
    threadsRef.current = threadsRef.current.filter((item) => item.id !== groupId);
    setThreads((prev) => prev.filter((item) => item.id !== groupId));
    setGroupMembersCache((prev) => {
      if (!(groupId in prev)) return prev;
      const next = { ...prev };
      delete next[groupId];
      return next;
    });
    setCustomFolders((prev) =>
      prev.map((cf) => {
        const inInc = cf.thread_ids.includes(groupId);
        const inExc = (cf.excluded_thread_ids ?? []).includes(groupId);
        if (!inInc && !inExc) return cf;
        return {
          ...cf,
          thread_ids: inInc ? cf.thread_ids.filter((id) => id !== groupId) : cf.thread_ids,
          excluded_thread_ids: inExc
            ? (cf.excluded_thread_ids ?? []).filter((id) => id !== groupId)
            : cf.excluded_thread_ids,
        };
      }),
    );
    setKickTarget((prev) => (prev?.groupId === groupId ? null : prev));
    setLeaveGroupTarget((prev) => (prev?.id === groupId ? null : prev));
    setDeleteThreadTarget((prev) => (prev?.id === groupId ? null : prev));
    setDeleteForEveryoneTarget((prev) => (prev?.threadId === groupId ? null : prev));
    aiStreamStore.deleteSummary(groupId);
    setThreadAutoTranslate((prev) => {
      if (!(groupId in prev)) return prev;
      const next = { ...prev };
      delete next[groupId];
      return next;
    });
    setBuzzToast((prev) => (prev?.threadId === groupId ? null : prev));
    setDraftsByThread((prev) => {
      const threadPrefix = `${groupId}:thread:`;
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (k === groupId || k.startsWith(threadPrefix)) {
          changed = true;
        } else {
          next[k] = v;
        }
      }
      if (changed) {
        draftsSnapshotRef.current = next;
        flushDraftsToStorage();
      }
      return changed ? next : prev;
    });
    const clearedOutbox = removeOutboxEntriesForThread(outboxByThreadRef.current, groupId);
    if (clearedOutbox.removed.length > 0) {
      for (const entry of clearedOutbox.removed) {
        if (isRevocableBlobUrl(entry.attachment?.ownedPreviewUrl)) {
          URL.revokeObjectURL(entry.attachment.ownedPreviewUrl);
        }
      }
      commitOutbox(clearedOutbox.next);
    }
    if (selectedIdRef.current === groupId) {
      selectedIdRef.current = null;
      if (pendingMarkReadRef.current === groupId) {
        pendingMarkReadRef.current = null;
      }
      detailsFetchKeyRef.current = null;
      detailsInFlightRef.current = null;
      setSelectedId(null);
      setMessages([]);
      replacePendingAttachments([]);
      setThreadDetails(null);
      setDrawerOpen(false);
      setAddMembersOpen(false);
      setCreatePollOpen(false);
      setCreateReminderOpen(false);
      setSendContactCardOpen(false);
      setActiveThreadRootId(null);
      setReplyTo(null);
      setPinnedMessages([]);
      setPinnedListOpen(false);
      setLightboxState(null);
      setSelectMode(false);
      setSelectedMsgIds(new Set());
      setForwardMessages([]);
      setForwardCaptureAttachment(null);
      setInChatSearchOpen(false);
      setInChatSearchQuery("");
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      setUnreadBelow(0);
      setHasMoreHistory(false);
      setHasNewerHistory(false);
      setMobilePane(isPopoutMode ? "chat" : "list");
      if (!isPopoutMode) void bridge.setActiveThread(null);
    }
  }, [commitOutbox, replacePendingAttachments, flushDraftsToStorage, isPopoutMode]);

  const removeThreadLocallyRef = useRef(removeGroupThreadLocally);
  removeThreadLocallyRef.current = removeGroupThreadLocally;

  const markRecentlyLeftGroup = useCallback((groupId: string) => {
    recentlyLeftGroupIdsRef.current.add(groupId);
    const prevTimer = recentlyLeftTimersRef.current.get(groupId);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    const timerId = window.setTimeout(() => {
      recentlyLeftTimersRef.current.delete(groupId);
      recentlyLeftGroupIdsRef.current.delete(groupId);
    }, 10_000);
    recentlyLeftTimersRef.current.set(groupId, timerId);
  }, []);

  const unmarkRecentlyLeftGroup = useCallback((groupId: string) => {
    recentlyLeftGroupIdsRef.current.delete(groupId);
    const prevTimer = recentlyLeftTimersRef.current.get(groupId);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
      recentlyLeftTimersRef.current.delete(groupId);
    }
  }, []);

  const handleOpenLeaveGroupDialog = useCallback((target: ThreadDto) => {
    setLeaveGroupSilent(false);
    setLeaveGroupError(null);
    setLeaveGroupBusy(false);
    setLeaveGroupTarget(target);
  }, []);

  const handleConfirmLeaveGroup = useCallback(async () => {
    if (!leaveGroupTarget || leaveGroupBusy) return;
    const target = leaveGroupTarget;
    const silent = leaveGroupSilent;
    setLeaveGroupBusy(true);
    setLeaveGroupError(null);
    markRecentlyLeftGroup(target.id);
    try {
      const res = await bridge.groupLeave(target.id, silent);
      if (res.left) {
        removeGroupThreadLocally(target.id);
        setLeaveGroupTarget(null);
        setLeaveGroupSilent(false);
        setLeaveGroupError(null);
        showSocialNotice(tRef.current("groupLeftSuccess", { name: target.title }), "success");
      } else {
        unmarkRecentlyLeftGroup(target.id);
        setLeaveGroupError(res.message?.trim() || tRef.current("groupLeaveBtn"));
      }
    } catch (err) {
      unmarkRecentlyLeftGroup(target.id);
      const clean = String(err).replace(/^Error:\s*/i, "").trim();
      setLeaveGroupError(clean || String(err));
    } finally {
      setLeaveGroupBusy(false);
    }
  }, [
    leaveGroupTarget,
    leaveGroupSilent,
    leaveGroupBusy,
    markRecentlyLeftGroup,
    unmarkRecentlyLeftGroup,
    removeGroupThreadLocally,
    showSocialNotice,
  ]);

  const handleOpenDeleteThreadDialog = useCallback((target: ThreadDto) => {
    setDeleteThreadError(null);
    setDeleteThreadBusy(false);
    setDeleteThreadTarget(target);
  }, []);

  const handleConfirmDeleteThreadHistory = useCallback(async () => {
    if (!deleteThreadTarget || deleteThreadBusy) return;
    const target = deleteThreadTarget;
    setDeleteThreadBusy(true);
    setDeleteThreadError(null);
    try {
      await bridge.deleteThreadHistory(target.id);
      removeGroupThreadLocally(target.id);
      setDeleteThreadTarget(null);
      setDeleteThreadError(null);
      showSocialNotice(tRef.current("deleteThreadSuccessToast", { name: target.title }), "success");
    } catch (err) {
      const clean = String(err).replace(/^Error:\s*/i, "").trim();
      setDeleteThreadError(clean || String(err));
    } finally {
      setDeleteThreadBusy(false);
    }
  }, [deleteThreadTarget, deleteThreadBusy, removeGroupThreadLocally, showSocialNotice]);

  const handleConfirmKickMember = useCallback(async () => {
    if (!kickTarget || kickBusy) return;
    const { groupId, member } = kickTarget;
    const shouldBlockRejoin = kickBlockRejoin;
    setKickBusy(true);
    setKickError(null);
    try {
      const res = await bridge.groupKickMembers(groupId, [member.id]);
      const removedOk =
        res.removed.includes(member.id) ||
        (res.removed.length > 0 && !res.failed.includes(member.id));
      if (removedOk) {
        let blockWarn: string | null = null;
        if (shouldBlockRejoin) {
          try {
            const blockRes = await bridge.groupBlockedMembersAdd(groupId, [member.id]);
            if (blockRes && blockRes.ok === false) {
              blockWarn = blockRes.message?.trim() || "Không thể chặn tham gia lại";
            }
          } catch (blockErr) {
            blockWarn = String(blockErr).replace(/^Error:\s*/i, "").trim() || "Không thể chặn tham gia lại";
          }
        }
        setGroupMembersCache((prev) => {
          if (!(groupId in prev)) return prev;
          const next = { ...prev };
          delete next[groupId];
          return next;
        });
        setThreadDetails((prev) => {
          if (!prev || prev.thread_id !== groupId) return prev;
          const nextMembers = prev.members.filter((m) => m.id !== member.id);
          return {
            ...prev,
            members: nextMembers,
            total_members:
              typeof prev.total_members === "number"
                ? Math.max(nextMembers.length, prev.total_members - 1)
                : prev.total_members,
            admin_ids: (prev.admin_ids ?? []).filter((id) => id !== member.id),
          };
        });
        setDetailsRefreshTick((n) => n + 1);
        setKickTarget(null);
        setKickBlockRejoin(false);
        setKickError(null);
        if (blockWarn) {
          showSocialNotice(
            `${tRef.current("groupKickSuccess", { name: member.name })} (${blockWarn})`,
            "warn",
          );
        } else {
          showSocialNotice(tRef.current("groupKickSuccess", { name: member.name }), "success");
        }
      } else {
        const msg = res.message?.trim() || tRef.current("groupKickFailed");
        setKickError(msg);
        showSocialNotice(msg, "error");
      }
    } catch (err) {
      const clean = String(err).replace(/^Error:\s*/i, "").trim() || tRef.current("groupKickFailed");
      setKickError(clean);
      showSocialNotice(clean, "error");
    } finally {
      setKickBusy(false);
    }
  }, [kickTarget, kickBusy, kickBlockRejoin, showSocialNotice]);

  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    void bridge
      .appBootstrapSnapshot(60, 50)
      .then((snap) => {
        if (snap.auth.status === "authenticated") {
          bootstrappedAuthRef.current = true;
          bootstrappedMoreThreadsRef.current = Boolean(snap.has_more_threads);
          setMyProfile(snap.auth.profile);
          threadsRef.current = snap.threads;
          setThreads(snap.threads);
          setCustomFolders(snap.folders);
          setHasHiddenPin(Boolean(snap.has_hidden_pin));
          if (isPopoutMode && popoutThreadId) {
            if (snap.selected_thread_id === popoutThreadId) {
              bootstrappedMessagesRef.current = {
                threadId: popoutThreadId,
                messages: snap.initial_messages,
                hasMore: Boolean(snap.has_more_messages),
              };
            }
            setSelectedId(popoutThreadId);
            setAuthed(true);
            if (!snap.threads.some((th) => th.id === popoutThreadId)) {
              void bridge
                .listThreads("all")
                .then((allList) => {
                  const found = allList.find((th) => th.id === popoutThreadId);
                  if (found) {
                    setThreads((prev) =>
                      prev.some((th) => th.id === found.id) ? prev : [...prev, found],
                    );
                  }
                })
                .catch(() => undefined);
            }
          } else {
            if (!selectedIdRef.current && snap.selected_thread_id) {
              bootstrappedMessagesRef.current = {
                threadId: snap.selected_thread_id,
                messages: snap.initial_messages,
                hasMore: Boolean(snap.has_more_messages),
              };
              setSelectedId(snap.selected_thread_id);
            }
            setAuthed(true);
            void syncRemoteThreads();
          }
        } else {
          if (isPopoutMode) {
            if (isTauri()) {
              void getCurrentWindow().close().catch(() => undefined);
            }
            return;
          }
          if (snap.auth.status === "expired") {
            setQrError(snap.auth.reason);
          }
          void refreshQr();
        }
      })
      .catch((err) => {
        if (isPopoutMode) {
          showError(err);
          return;
        }
        setQrError(String(err));
        void refreshQr();
      })
      .finally(() => {
        setAuthChecking(false);
      });
  }, [refreshQr, syncRemoteThreads, isPopoutMode, popoutThreadId, showError]);

  const completeMarkReadForThread = useCallback(
    (tid: string) => {
      if (pendingMarkReadRef.current === tid) {
        pendingMarkReadRef.current = null;
      }
      threadsRef.current = applyThreadReadSync(threadsRef.current, tid, false);
      void bridge.markRead(tid);
      if (
        !isPopoutMode &&
        tid === selectedIdRef.current &&
        authedRef.current &&
        !isLockedRef.current &&
        !hasActiveWebAppRef.current &&
        !webAppHubOpenRef.current &&
        !aiChatOpenRef.current &&
        chatPaneVisibleRef.current
      ) {
        void bridge.setActiveThread(tid);
      }
      setThreads((prev) => applyThreadReadSync(prev, tid, false));
    },
    [isPopoutMode],
  );

  const tryAutoMarkReadActiveThread = useCallback(() => {
    const tid = selectedIdRef.current;
    if (!tid || aiChatOpenRef.current) return;
    const activeThreadUnread =
      threadsRef.current.find((t) => t.id === tid)?.unread_count ?? 0;
    const el = scrollContainerRef.current;
    const isMountedVisible = Boolean(el && el.clientHeight > 0);
    const isScrollable = isMountedVisible
      ? el!.scrollHeight > el!.clientHeight + 1
      : undefined;
    const distFromBottom = isMountedVisible
      ? Math.max(0, el!.scrollHeight - el!.scrollTop - el!.clientHeight)
      : null;
    if (
      shouldAutoMarkReadOnFocus({
        authed: authedRef.current,
        isLocked: isLockedRef.current,
        hasActiveWebApp: hasActiveWebAppRef.current,
        webAppHubOpen: webAppHubOpenRef.current,
        windowFocused: document.hasFocus(),
        visibilityState: document.visibilityState,
        selectedId: tid,
        pendingMarkReadId: pendingMarkReadRef.current,
        activeThreadUnread,
        distFromBottom,
        isScrollable,
        chatPaneVisible: chatPaneVisibleRef.current && !aiChatOpenRef.current,
        initialScrollReady: initialScrollReadyRef.current,
      })
    ) {
      completeMarkReadForThread(tid);
    }
  }, [completeMarkReadForThread]);

  useEffect(() => {
    let rafId = 0;
    let lastWakeCatchupAt = Date.now();
    const triggerWakeCatchup = (force: boolean) => {
      if (!authedRef.current || isLockedRef.current) return;
      const now = Date.now();
      if (!force && now - lastWakeCatchupAt < 60_000) return;
      lastWakeCatchupAt = now;
      if (!isPopoutMode) {
        void syncRemoteThreads();
      }
      const curTid = selectedIdRef.current;
      if (curTid && !hasNewerHistoryRef.current) {
        void bridge
          .loadMessages(curTid, undefined, true)
          .then((page) => {
            if (selectedIdRef.current !== curTid || hasNewerHistoryRef.current) return;
            setMessages((prevMsgs) => {
              let next = prevMsgs;
              for (const m of page.messages) {
                next = upsertMsg(next, m);
              }
              return mergeOutboxIntoMessages(curTid, next, outboxByThreadRef.current);
            });
          })
          .catch(() => undefined);
      }
    };
    const onFocusOrVisibility = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      const el = scrollContainerRef.current;
      if (document.visibilityState === "visible") {
        triggerWakeCatchup(false);
      }
      if (
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        (!el || el.clientHeight === 0)
      ) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          tryAutoMarkReadActiveThread();
        });
        return;
      }
      tryAutoMarkReadActiveThread();
    };
    const onOnline = () => {
      triggerWakeCatchup(true);
    };
    window.addEventListener("focus", onFocusOrVisibility);
    document.addEventListener("visibilitychange", onFocusOrVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener("focus", onFocusOrVisibility);
      document.removeEventListener("visibilitychange", onFocusOrVisibility);
      window.removeEventListener("online", onOnline);
    };
  }, [tryAutoMarkReadActiveThread, syncRemoteThreads]);

  const selectAndRevealThread = useCallback(
    (tid: string, opts?: { forceScroll?: boolean; listOverride?: ThreadDto[] }) => {
      const sourceThreads = opts?.listOverride ?? threadsRef.current;
      const next = applyOpenThreadSearchState(
        {
          filterText: filterTextRef.current,
          selectedId: selectedIdRef.current,
          folder: folderRef.current,
        },
        tid,
        sourceThreads,
        customFoldersRef.current,
      );
      if (next.clearedSearch) {
        filterTextRef.current = "";
        setFilterText("");
      }
      if (next.folder !== folderRef.current) {
        folderRef.current = next.folder;
        setFolder(next.folder);
        setUnreadFilterPreservedId(null);
      } else if (folderUnreadOnlyRef.current) {
        // Preserve a thread selected while unread-only filtering is active so marking it
        // read does not abruptly remove it from the sidebar.
        setUnreadFilterPreservedId(tid);
      }
      if (opts?.forceScroll || next.shouldScrollSidebar) {
        pendingSidebarScrollIdRef.current = tid;
      } else {
        pendingSidebarScrollIdRef.current = null;
      }
      setAiChatOpen(false);
      setContactsOpen(false);
      setSelectedId(tid);
      setReplyFocusSeq((n) => n + 1);
    },
    [],
  );

  const openThreadById = useCallback(
    (tid: string) => {
      if (isPopoutMode && popoutThreadId && tid !== popoutThreadId) {
        void bridge.focusMainWindowThread(tid).catch(showError);
        return;
      }
      leaveWebApps();
      selectAndRevealThread(tid, { forceScroll: true });
      setActiveThreadRootId(null);
      setMobilePane("chat");
    },
    [isPopoutMode, popoutThreadId, showError, leaveWebApps, selectAndRevealThread],
  );
  openThreadByIdRef.current = openThreadById;

  useEffect(() => {
    if (!authed || isLocked) return;
    const queued = pendingOpenThreadIdRef.current;
    if (queued) {
      pendingOpenThreadIdRef.current = null;
      openThreadById(queued);
    }
  }, [authed, isLocked, openThreadById]);

  const reloadLatestMessages = useCallback(
    async (tid: string) => {
      if (!tid || loadingLatestHistoryRef.current) return;
      loadingLatestHistoryRef.current = true;
      try {
        const page = await bridge.loadMessages(tid, undefined, false);
        if (selectedIdRef.current !== tid) return;
        setMessages(
          mergeOutboxIntoMessages(
            tid,
            dedupeOptimisticPollMessages(page.messages),
            outboxByThreadRef.current,
          ),
        );
        setHasMoreHistory(page.has_more);
        setHasNewerHistory(false);
        setUnreadBelow(0);
        setShowScrollDown(false);
        stickToBottomRef.current = true;
        window.requestAnimationFrame(() => {
          if (selectedIdRef.current === tid) {
            snapScrollToBottom();
          }
        });
        completeMarkReadForThread(tid);
      } catch (err) {
        showError(err);
      } finally {
        loadingLatestHistoryRef.current = false;
      }
    },
    [completeMarkReadForThread, showError, snapScrollToBottom],
  );

  const handleRestoreHistoryFromGoogleDrive = useCallback(async () => {
    if (gdriveRestoreBusy) return;
    setGdriveRestoreBusy(true);
    try {
      const status = await bridge.gdriveGetStatus();
      if (status.relay_blocked || relayCfg?.enabled) {
        showSocialNotice(tRef.current("historyRestoreGDriveRelayBlockedToast"), "warn");
        setFocusRelaySettings(false);
        setSettingsInitialTab("storage");
        setSettingsOpen(true);
        return;
      }
      if (status.connected && status.vault_unlocked) {
        showSocialNotice(tRef.current("historyRestoreGDriveStartedToast"), "info");
        if (!status.syncing) {
          const syncStatus = await bridge.gdriveSyncNow();
          if (syncStatus.last_error) {
            showError(syncStatus.last_error);
          } else if (!syncStatus.syncing) {
            showSocialNotice(tRef.current("historyRestoreGDriveDoneToast"), "success");
          }
        }
        scheduleRefreshLocalThreads(true);
        const curTid = selectedIdRef.current;
        if (curTid) {
          void reloadLatestMessages(curTid);
        }
        return;
      }
      showSocialNotice(tRef.current("historyRestoreGDriveSetupToast"), "info");
      setFocusRelaySettings(false);
      setSettingsInitialTab("storage");
      setSettingsOpen(true);
    } catch (err) {
      showError(err);
    } finally {
      setGdriveRestoreBusy(false);
    }
  }, [
    gdriveRestoreBusy,
    relayCfg?.enabled,
    reloadLatestMessages,
    scheduleRefreshLocalThreads,
    showError,
    showSocialNotice,
  ]);

  const triggerNotifyPopup = useCallback((payload: NotifyToastPayload) => {
    if (isTauri()) {
      if (payload.is_buzz || notifyPrefsRef.current.useCustomPopup) {
        void bridge.showNotifyPopup(payload).catch(() => undefined);
      } else {
        void showDesktopNotification(payload.title, payload.body);
      }
      return;
    }
    setWebToastHovered(false);
    setWebNotifyToast(payload);
    if (webToastTimerRef.current !== null) {
      window.clearTimeout(webToastTimerRef.current);
    }
    webToastTimerRef.current = window.setTimeout(() => {
      webToastTimerRef.current = null;
      setWebToastHovered(false);
      setWebNotifyToast(null);
    }, Math.max(2500, Math.min(15000, payload.duration_ms)));
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    const unlisteners: UnlistenFn[] = [];
    let cancelled = false;

    const setupListeners = async () => {
      const fns = await Promise.all([
        listen<string | null>("core://qr-scanned", (ev) => {
          setQrStatus(
            ev.payload
              ? tRef.current("qrStatusScannedUser", { user: ev.payload })
              : tRef.current("qrStatusScannedGeneric"),
          );
        }),
        listen<string>("core://auth-stage", (ev) => {
          setQrStatus(ev.payload);
        }),
        listen<AccountProfile>("core://auth-authenticated", (ev) => {
          setMyProfile(ev.payload);
          setAuthed(true);
          setQrError(null);
          refreshShareFileLimits();
          void syncRemoteThreads();
        }),
        listen<string>("core://auth-error", (ev) => {
          setQrError(ev.payload);
          setQrStatus(tRef.current("qrStatusAuthFailed"));
        }),
        listen<string>("core://auth-expired", (ev) => {
          if (isPopoutMode) {
            if (isTauri()) {
              void getCurrentWindow().close().catch(() => undefined);
            }
            return;
          }
          setAuthed(false);
          resetSessionUi();
          setConnStatus("reconnecting");
          setQrError(ev.payload);
          void refreshQr();
        }),
        listen<ConnectionStatus>("core://connection-status", (ev) => {
          const prev = prevConnStatusRef.current;
          prevConnStatusRef.current = ev.payload;
          setConnStatus(ev.payload);
          if (prev !== "connected" && ev.payload === "connected") {
            const curTid = selectedIdRef.current;
            if (curTid) {
              const curThread = threadsRef.current.find((t) => t.id === curTid);
              if (
                curThread?.kind === "group" &&
                (groupMembersCacheRef.current[curTid]?.length ?? 0) === 0
              ) {
                setDetailsRefreshTick((n) => n + 1);
              }
            }
          }
          if (
            (prev === "reconnecting" || (prev === "connecting" && threadsRef.current.length > 0)) &&
            ev.payload === "connected"
          ) {
            void syncRemoteThreads();
            const curTid = selectedIdRef.current;
            if (curTid && !hasNewerHistoryRef.current) {
              void bridge
                .loadMessages(curTid, undefined, true)
                .then((page) => {
                  if (selectedIdRef.current !== curTid || hasNewerHistoryRef.current) return;
                  setMessages((prevMsgs) => {
                    let next = prevMsgs;
                    for (const m of page.messages) {
                      next = upsertMsg(next, m);
                    }
                    return mergeOutboxIntoMessages(curTid, next, outboxByThreadRef.current);
                  });
                })
                .catch(() => undefined);
            }
          }
        }),
        listen<number>("core://server-clock-offset", (ev) => {
          const nextOffset = ev.payload;
          if (typeof nextOffset === "number" && Number.isFinite(nextOffset)) {
            const prevOffset = serverClockOffsetMsRef.current;
            serverClockOffsetMsRef.current = nextOffset;
            if (prevOffset - nextOffset > 2_000) {
              lastOptimisticTsRef.current = 0;
            }
          }
        }),
        listen<MessageDto>("core://message-new", (ev) => {
          const msg = ev.payload;
          if (!msg.is_outgoing && msg.sender_id) {
            observeIncomingTezaMessages([msg]);
            setTypingByThread((prev) => {
              const list = prev[msg.thread_id];
              if (!list || list.length === 0) return prev;
              const kept = list.filter((e) => e.senderId !== msg.sender_id);
              if (kept.length === list.length) return prev;
              const next = { ...prev };
              if (kept.length === 0) delete next[msg.thread_id];
              else next[msg.thread_id] = kept;
              return next;
            });
          }
          if (msg.is_live === true && msg.ts > 1_000_000_000_000) {
            const sampleOffset = msg.ts - Date.now();
            const curOffset = serverClockOffsetMsRef.current;
            if (curOffset === 0 || Math.abs(sampleOffset - curOffset) <= 5_000) {
              serverClockOffsetMsRef.current = sampleOffset;
            }
          }
          let reconciledTempId: string | null = null;
          const alreadyInActiveMessages =
            msg.thread_id === selectedIdRef.current &&
            messagesRef.current.some((m) => m.msg_id === msg.msg_id);
          if (msg.is_outgoing && !alreadyInActiveMessages) {
            const threadOutbox = outboxByThreadRef.current[msg.thread_id];
            if (threadOutbox && threadOutbox.length > 0) {
              const rec = reconcileOutboxWithIncomingMessage(
                threadOutbox,
                msg,
                serverClockOffsetMsRef.current,
              );
              if (rec.matchedEntry) {
                reconciledTempId = rec.matchedEntry.msg.msg_id;
                markOutboxReconciled(reconciledTempId);
                const nextOutbox: OutboxByThread = { ...outboxByThreadRef.current };
                if (rec.entries.length === 0) {
                  delete nextOutbox[msg.thread_id];
                } else {
                  nextOutbox[msg.thread_id] = rec.entries;
                }
                commitOutbox(nextOutbox);
                const rootId =
                  rec.matchedEntry.attachment?.rootMsgId ?? rec.matchedEntry.gif?.rootMsgId;
                if (rootId) {
                  persistLocalThreadLinkRef.current(msg.msg_id, rootId, reconciledTempId);
                }
                const ownedUrl = rec.matchedEntry.attachment?.ownedPreviewUrl;
                if (isRevocableBlobUrl(ownedUrl) && msg.attachment_url !== ownedUrl) {
                  window.setTimeout(() => URL.revokeObjectURL(ownedUrl), 800);
                }
              }
            }
          }
          const matchedThread = threadsRef.current.find((t) => t.id === msg.thread_id);
          const hasThread = Boolean(matchedThread);
          const isActiveThread = msg.thread_id === selectedIdRef.current;
          const chatVisible =
            !isLockedRef.current &&
            !hasActiveWebAppRef.current &&
            !webAppHubOpenRef.current &&
            !aiChatOpenRef.current &&
            chatPaneVisibleRef.current;
          const el = isActiveThread && chatVisible ? scrollContainerRef.current : null;
          const nearBottom =
            isActiveThread &&
            chatVisible &&
            Boolean(el) &&
            (stickToBottomRef.current ||
              el!.scrollHeight - el!.scrollTop - el!.clientHeight < 140);
          const wasPendingMarkRead = pendingMarkReadRef.current === msg.thread_id;
          const isBlockedSticker =
            matchBlockedStickerRule(msg, blockedStickersCfgRef.current.rules) !== null;
          const readingLive =
            !msg.is_outgoing &&
            nearBottom &&
            document.hasFocus() &&
            document.visibilityState === "visible" &&
            !wasPendingMarkRead;
          const alreadyReadByWatermark =
            msg.is_live === false &&
            (matchedThread?.last_read_in_ts ?? 0) > 0 &&
            msg.ts <= (matchedThread?.last_read_in_ts ?? 0);
          const duplicateInActive =
            isActiveThread && messagesRef.current.some((m) => m.msg_id === msg.msg_id);
          const incUnread =
            !msg.is_outgoing &&
            !readingLive &&
            !isBlockedSticker &&
            !msg.suppress_unread &&
            !alreadyReadByWatermark &&
            !duplicateInActive;
          if (!isBlockedSticker || !hasThread) {
            setThreads((prev) => bumpThreadList(prev, msg, incUnread));
          }
          if (!hasThread) {
            scheduleRefreshLocalThreads();
          }
          if (isActiveThread) {
            if (hasNewerHistoryRef.current) {
              if (msg.attachment_url) {
                setDetailsRefreshTick((n) => n + 1);
              }
              if (msg.is_outgoing) {
                void reloadLatestMessages(msg.thread_id);
              } else if (!isBlockedSticker && !msg.suppress_unread) {
                pendingMarkReadRef.current = msg.thread_id;
                if (!isPopoutMode) void bridge.setActiveThread(null);
                setUnreadBelow((n) => n + 1);
                setShowScrollDown(true);
              }
            } else {
              setMessages((prev) =>
                mergeOutboxIntoMessages(
                  msg.thread_id,
                  upsertMsg(
                    reconciledTempId ? prev.filter((m) => m.msg_id !== reconciledTempId) : prev,
                    msg,
                    serverClockOffsetMsRef.current,
                  ),
                  outboxByThreadRef.current,
                  serverClockOffsetMsRef.current,
                ),
              );
              if (msg.attachment_url) {
                setDetailsRefreshTick((n) => n + 1);
              }
              if (!msg.is_outgoing) {
                if (readingLive) {
                  completeMarkReadForThread(msg.thread_id);
                } else if (!isBlockedSticker && !msg.suppress_unread) {
                  pendingMarkReadRef.current = msg.thread_id;
                  if (!isPopoutMode) void bridge.setActiveThread(null);
                }
              } else if (wasPendingMarkRead) {
                pendingMarkReadRef.current = null;
                if (!isPopoutMode && authedRef.current && chatVisible) {
                  void bridge.setActiveThread(msg.thread_id);
                }
              }
              if (msg.is_outgoing) {
                stickToBottomRef.current = true;
                setUnreadDividerCount(0);
                setUnreadBelow(0);
                setLiveUnreadMentionIds((prev) => (prev.size > 0 ? new Set() : prev));
              }
              if (
                (nearBottom &&
                  !wasPendingMarkRead &&
                  !(isBlockedSticker && blockedStickersCfgRef.current.mode === "hide")) ||
                msg.is_outgoing
              ) {
                setTimeout(() => {
                  lastProgrammaticScrollAtRef.current = performance.now();
                  bottomRef.current?.scrollIntoView({
                    behavior: document.visibilityState === "visible" ? "smooth" : "auto",
                  });
                }, 40);
              } else if (!msg.is_outgoing && !isBlockedSticker && !msg.suppress_unread) {
                setUnreadBelow((n) => n + 1);
                setShowScrollDown(true);
                if (
                  messageMentionsCurrentUser(msg, {
                    myUid: myProfileRef.current?.uid,
                    myName: myProfileRef.current?.display_name,
                  })
                ) {
                  setLiveUnreadMentionIds((prev) => {
                    if (prev.has(msg.msg_id)) return prev;
                    const next = new Set(prev);
                    next.add(msg.msg_id);
                    return next;
                  });
                }
              }
            }
          }
          const isRecent = isMessageRecentForNotification(
            msg,
            Date.now(),
            serverClockOffsetMsRef.current,
          );
          const prefs = notifyPrefsRef.current;
          if (!isBuzzMessage(msg)) {
            resetBuzzStreak(buzzStreaksRef.current, msg.thread_id);
          }
          if (!msg.is_outgoing && isBuzzMessage(msg) && prefs.buzz && !matchedThread?.is_hidden) {
            if (isPopoutMode) {
              if (isRecent && msg.thread_id === popoutThreadId) {
                if (buzzShakeTimerRef.current !== null) {
                  window.clearTimeout(buzzShakeTimerRef.current);
                  buzzShakeTimerRef.current = null;
                }
                setBuzzShaking(false);
                window.requestAnimationFrame(() => setBuzzShaking(true));
                buzzShakeTimerRef.current = window.setTimeout(() => {
                  buzzShakeTimerRef.current = null;
                  setBuzzShaking(false);
                }, 1200);
              }
            } else if (isRecent) {
              const streak = recordIncomingBuzz(
                buzzStreaksRef.current,
                msg.thread_id,
                msg.msg_id,
                Date.now(),
              );
              if (!streak.isDuplicate) {
                const locked = isLockedRef.current;
                const desktopTauri = isTauri();
                const runBuzzAlert = (isWindowActive: boolean) => {
                  const decision = evaluateIncomingBuzzEffect({
                    msg,
                    isRecent,
                    buzzEnabled: prefs.buzz,
                    isHiddenThread: Boolean(matchedThread?.is_hidden),
                    isLocked: locked,
                    isWindowActive,
                    streakShouldShakeScreen: streak.shouldShakeScreen,
                    isDesktopTauri: desktopTauri,
                  });
                  if (!decision.shouldTrigger) return;
                  if (decision.shouldPlaySound) {
                    playBuzzSound(decision.intenseSound);
                  }
                  const senderName = msg.sender_name || matchedThread?.title || "Liên hệ";
                  if (decision.shouldShowPopup) {
                    triggerNotifyPopup({
                      thread_id: decision.anonymizePopup ? "" : msg.thread_id,
                      title: decision.anonymizePopup
                        ? "Teza"
                        : matchedThread?.title || msg.sender_name || "Teza",
                      body: decision.anonymizePopup
                        ? streak.count >= 2
                          ? `⚡ BUZZ! (×${streak.count})`
                          : "⚡ BUZZ!"
                        : `${tRef.current("buzzSentByUser", { name: senderName })}${
                            streak.count >= 2 ? ` (×${streak.count})` : ""
                          }`,
                      avatar: decision.anonymizePopup ? "" : matchedThread?.avatar || "",
                      theme: themeRef.current,
                      position: prefs.position,
                      duration_ms: prefs.durationSec * 1000,
                      is_buzz: true,
                      buzz_streak: streak.count,
                      full_screen_buzz: decision.shouldShakeFullScreen,
                    });
                  }
                  if (decision.shouldShowInAppToast) {
                    setBuzzToastHovered(false);
                    setBuzzToast({
                      threadId: msg.thread_id,
                      threadTitle: matchedThread?.title || msg.sender_name || msg.thread_id,
                      senderName,
                      streak: streak.count,
                      nonce: Date.now(),
                    });
                    if (buzzToastTimerRef.current !== null) {
                      window.clearTimeout(buzzToastTimerRef.current);
                    }
                    buzzToastTimerRef.current = window.setTimeout(() => {
                      buzzToastTimerRef.current = null;
                      setBuzzToastHovered(false);
                      setBuzzToast(null);
                    }, 5000);
                  }
                  if (buzzShakeTimerRef.current !== null) {
                    window.clearTimeout(buzzShakeTimerRef.current);
                    buzzShakeTimerRef.current = null;
                  }
                  if (decision.shouldShakeFullScreen) {
                    setBuzzShaking(false);
                    if (locked || !isWindowActive) {
                      void bridge.buzzShakeScreen().catch(() => undefined);
                    } else {
                      buzzShakeTimerRef.current = window.setTimeout(() => {
                        buzzShakeTimerRef.current = null;
                        void bridge.buzzShakeScreen().catch(() => undefined);
                      }, 60);
                    }
                  } else if (decision.shouldShakeWindow) {
                    setBuzzShaking(false);
                    window.requestAnimationFrame(() => setBuzzShaking(true));
                    buzzShakeTimerRef.current = window.setTimeout(() => {
                      buzzShakeTimerRef.current = null;
                      setBuzzShaking(false);
                    }, 1200);
                  }
                  if (desktopTauri) {
                    void getCurrentWindow()
                      .requestUserAttention(2)
                      .catch(() => undefined);
                  }
                };

                if (locked || document.visibilityState !== "visible") {
                  runBuzzAlert(false);
                } else if (desktopTauri) {
                  void getCurrentWindow()
                    .isFocused()
                    .then((focused) =>
                      runBuzzAlert(Boolean(focused) && document.visibilityState === "visible"),
                    )
                    .catch(() =>
                      runBuzzAlert(document.hasFocus() && document.visibilityState === "visible"),
                    );
                } else {
                  runBuzzAlert(document.hasFocus());
                }
              }
            }
          } else if (isRecent && !isPopoutMode) {
            const { showPopup, playSound } = shouldNotifyMessage({
              msg,
              thread: matchedThread,
              isActiveThread: !aiChatOpenRef.current && msg.thread_id === selectedIdRef.current,
              windowFocused: document.hasFocus() && document.visibilityState === "visible",
              prefs,
              myUid: myProfileRef.current?.uid ?? "",
              myName: myProfileRef.current?.display_name ?? "",
              blockedStickerRules: blockedStickersCfgRef.current.rules,
            });
            const locked = isLockedRef.current;
            if (playSound && !locked) {
              playMessageSound();
            }
            if (showPopup) {
              const { title, body } = formatNotificationContent({
                msg,
                thread: matchedThread,
                previewMode: locked ? "hidden" : prefs.previewMode,
              });
              triggerNotifyPopup({
                thread_id: locked ? "" : msg.thread_id,
                title,
                body,
                avatar: locked ? "" : matchedThread?.avatar || "",
                theme: themeRef.current,
                position: prefs.position,
                duration_ms: prefs.durationSec * 1000,
              });
            }
          }
        }),
        listen<MessageDto>("core://message-updated", (ev) => {
          const msg = ev.payload;
          const updatedPoll = parsePollPayload(msg);
          if (updatedPoll && updatedPoll.poll_id > 0 && updatedPoll.options.length > 0) {
            const pendingTimer = pollRefreshTimersRef.current.get(updatedPoll.poll_id);
            if (pendingTimer !== undefined) {
              window.clearTimeout(pendingTimer);
              pollRefreshTimersRef.current.delete(updatedPoll.poll_id);
            }
          }
          if (msg.thread_id === selectedIdRef.current) {
            setMessages((prev) => reconcileUpdatedMessage(prev, msg));
            if (msg.is_pinned || pinnedMsgIdsRef.current.has(msg.msg_id)) {
              void refreshPinnedMessages(msg.thread_id);
            }
          }
        }),
        listen<{ thread_id?: string; poll_id?: number | null }>("core://poll-updated", (ev) => {
          const pid = ev.payload?.poll_id;
          const tid = ev.payload?.thread_id;
          if (!pid || pid <= 0) return;
          const curSelectedId = selectedIdRef.current;
          if (!curSelectedId) return;
          if (tid && tid !== curSelectedId) return;
          const matched = messagesRef.current.find((m) => parsePollPayload(m)?.poll_id === pid);
          const targetThreadId = matched?.thread_id || tid || curSelectedId;
          if (targetThreadId !== curSelectedId) return;
          if (!matched && !tid) return;
          const existingTimer = pollRefreshTimersRef.current.get(pid);
          if (existingTimer !== undefined) {
            window.clearTimeout(existingTimer);
          }
          const timerId = window.setTimeout(() => {
            pollRefreshTimersRef.current.delete(pid);
            if (selectedIdRef.current !== targetThreadId) return;
            const curMsg = messagesRef.current.find((m) => parsePollPayload(m)?.poll_id === pid);
            void bridge
              .getPollDetail(pid, targetThreadId, curMsg?.msg_id)
              .then((updated) => {
                if (selectedIdRef.current !== targetThreadId) return;
                setMessages((prev) =>
                  applyPollUpdateToMessages(prev, pid, updated, curMsg?.msg_id),
                );
              })
              .catch(() => undefined);
          }, 250);
          pollRefreshTimersRef.current.set(pid, timerId);
        }),
        listen<MessageDto | { thread_id?: string; msg_id?: string }>(
          "core://message-recalled",
          (ev) => {
            const payload = ev.payload;
            const tid = payload?.thread_id;
            const mid = payload?.msg_id;
            if (!tid || !mid) return;
            if (tid === selectedIdRef.current) {
              if ("ts" in payload && typeof payload.ts === "number") {
                setMessages((prev) =>
                  reconcileUpdatedMessage(prev, {
                    ...(payload as MessageDto),
                    is_recalled: true,
                  }),
                );
              } else {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.msg_id === mid
                      ? {
                          ...m,
                          is_recalled: true,
                          text: "[Tin nhắn đã thu hồi]",
                          attachment_url: null,
                          attachment_name: null,
                        }
                      : m,
                  ),
                );
              }
              if (pinnedMsgIdsRef.current.has(mid)) {
                void refreshPinnedMessages(tid);
              }
            }
          },
        ),
        listen<{ thread_id: string; msg_id: string }>("core://message-deleted", (ev) => {
          if (ev.payload.thread_id === selectedIdRef.current) {
            setMessages((prev) => prev.filter((m) => m.msg_id !== ev.payload.msg_id));
            if (pinnedMsgIdsRef.current.has(ev.payload.msg_id)) {
              void refreshPinnedMessages(ev.payload.thread_id);
            }
          }
        }),
        listen("core://threads-updated", () => {
          scheduleRefreshLocalThreads();
        }),
        bridge.onTyping((ev: TypingEventDto) => {
          if (!ev?.thread_id || !ev.sender_id) return;
          if (ev.sender_id === myProfileRef.current?.uid) return;
          const nowTs = Date.now();
          setTypingByThread((prev) => {
            const cur = prev[ev.thread_id] ?? [];
            const filtered = cur.filter(
              (entry) => entry.senderId !== ev.sender_id && nowTs - entry.ts < 10_000,
            );
            return {
              ...prev,
              [ev.thread_id]: [...filtered, { senderId: ev.sender_id, ts: nowTs }],
            };
          });
        }),
        bridge.onLabelsUpdated(() => {
          if (!authedRef.current) return;
          void bridge
            .syncRemoteLabelFolders()
            .then((updated) => setCustomFolders(updated))
            .catch(() => undefined);
        }),
        bridge.onBoardUpdated((ev) => {
          const curTid = selectedIdRef.current;
          if (!curTid) return;
          const evTid = (ev?.thread_id || "").trim();
          const curClean = curTid.startsWith("group_")
            ? curTid.slice(6)
            : curTid.startsWith("g")
              ? curTid.slice(1)
              : curTid;
          const evClean = evTid.startsWith("group_")
            ? evTid.slice(6)
            : evTid.startsWith("g")
              ? evTid.slice(1)
              : evTid;
          if (!evTid || evTid === curTid || (curClean && evClean === curClean)) {
            void refreshPinnedMessages(curTid);
          }
        }),
        bridge.onCoreDelta((envelope) => {
          const report = chatStore.applyCoreDelta(envelope);
          if (!report.accepted) return;
          threadsRef.current = chatStore.getThreads();
          for (const op of envelope.ops) {
            if (op.op === "message_upsert" && op.thread_id === selectedIdRef.current) {
              const parsedApp = parseTezaAppMessage(op.message?.text);
              if (parsedApp && parsedApp.kind === "event") {
                groupDbUpdateSeqRef.current += 1;
                setGroupDbUpdateForMiniApp({
                  seq: groupDbUpdateSeqRef.current,
                  event: {
                    group_id: op.thread_id,
                    event: "group_db_updated",
                    app_id: parsedApp.appId,
                    collection: parsedApp.collection,
                    record_id: parsedApp.recordId,
                    op: parsedApp.op,
                    updated_at: parsedApp.tsMs || op.message.ts || Date.now(),
                  },
                });
              }
            }
          }
          for (const deletedId of report.deletedThreadIds) {
            removeThreadLocallyRef.current(deletedId);
          }
          if (report.invalidatedThreads && authedRef.current) {
            scheduleRefreshLocalThreads();
          }
        }),
        listen<{ thread_id: string }>("core://thread-deleted", (ev) => {
          if (ev.payload?.thread_id) {
            removeThreadLocallyRef.current(ev.payload.thread_id);
          }
        }),
        listen<{ thread_id: string; is_unread: boolean }>("core://thread-read-synced", (ev) => {
          const { thread_id, is_unread } = ev.payload;
          threadsRef.current = applyThreadReadSync(threadsRef.current, thread_id, is_unread);
          setThreads((prev) => applyThreadReadSync(prev, thread_id, is_unread));
          if (thread_id === selectedIdRef.current) {
            if (!is_unread) {
              setUnreadDividerCount(0);
              setUnreadBelow(0);
              if (pendingMarkReadRef.current === thread_id) {
                pendingMarkReadRef.current = null;
              }
              const el = scrollContainerRef.current;
              const nearBottomOrFlat =
                Boolean(el && el.clientHeight > 0) &&
                (el!.scrollHeight <= el!.clientHeight + 1 ||
                  el!.scrollHeight - el!.scrollTop - el!.clientHeight < 90);
              if (
                !isPopoutMode &&
                authedRef.current &&
                !isLockedRef.current &&
                !hasActiveWebAppRef.current &&
                !webAppHubOpenRef.current &&
                !aiChatOpenRef.current &&
                chatPaneVisibleRef.current &&
                nearBottomOrFlat
              ) {
                void bridge.setActiveThread(thread_id);
              }
            } else if (!isPopoutMode) {
              void bridge.setActiveThread(null);
            }
          }
        }),
        listen<{ thread_id: string; peer_read_ts: number }>("core://thread-receipt", (ev) => {
          const { thread_id, peer_read_ts } = ev.payload;
          setThreads((prev) =>
            prev.map((t) =>
              t.id === thread_id
                ? { ...t, peer_read_ts: Math.max(t.peer_read_ts ?? 0, peer_read_ts) }
                : t,
            ),
          );
        }),
        listen<{ thread_id: string; messages: MessageDto[]; has_more?: boolean }>(
          "core://thread-messages-synced",
          (ev) => {
            if (ev.payload.thread_id !== selectedIdRef.current) return;
            if (hasNewerHistoryRef.current) {
              const newest = ev.payload.messages.reduce<MessageDto | null>(
                (best, m) => (!best || m.ts > best.ts ? m : best),
                null,
              );
              if (newest) {
                setThreads((prev) => bumpThreadList(prev, newest, false));
              }
              return;
            }
            const el = scrollContainerRef.current;
            const shouldStick =
              stickToBottomRef.current ||
              !el ||
              el.scrollHeight - el.scrollTop - el.clientHeight < 180;
            if (shouldStick) {
              stickToBottomRef.current = true;
            }
            setMessages((prev) => {
              let next = prev;
              for (const m of ev.payload.messages) {
                next = upsertMsg(next, m, serverClockOffsetMsRef.current);
              }
              return mergeOutboxIntoMessages(
                ev.payload.thread_id,
                next,
                outboxByThreadRef.current,
                serverClockOffsetMsRef.current,
              );
            });
            if (typeof ev.payload.has_more === "boolean") {
              setHasMoreHistory((prev) => prev || Boolean(ev.payload.has_more));
            }
            const newest = ev.payload.messages.reduce<MessageDto | null>(
              (best, m) => (!best || m.ts > best.ts ? m : best),
              null,
            );
            if (newest) {
              setThreads((prev) => bumpThreadList(prev, newest, false));
            }
            if (shouldStick) {
              window.requestAnimationFrame(() => {
                if (stickToBottomRef.current && selectedIdRef.current === ev.payload.thread_id) {
                  snapScrollToBottom();
                }
              });
              if (
                pendingMarkReadRef.current !== ev.payload.thread_id &&
                document.hasFocus() &&
                document.visibilityState === "visible" &&
                !isLockedRef.current &&
                !hasActiveWebAppRef.current &&
                !webAppHubOpenRef.current &&
                !aiChatOpenRef.current &&
                chatPaneVisibleRef.current
              ) {
                completeMarkReadForThread(ev.payload.thread_id);
              }
            }
          },
        ),
        listen<RelayConfigSummary>("core://relay-updated", (ev) => {
          applyRelaySummary(ev.payload);
        }),
        listen<CallStateDto>("core://call-availability", (ev) => {
          setCallState(ev.payload);
          if (ev.payload.phase !== "connected") {
            setCallTelemetry(null);
          }
        }),
        listen<CallEventEnvelopeDto>("core://call-event", (ev) => {
          const { event, state } = ev.payload;
          setCallState(state);
          if (state.phase !== "connected") {
            setCallTelemetry(null);
          }
          if (event.type === "connected") {
            playCallCueTone("connect", notifyPrefsRef.current.sound);
          } else if (event.type === "media_warning") {
            showCallNotice(event.message, "warn");
          } else if (event.type === "signaling_warning") {
            showCallNotice(event.message, "error");
          } else if (event.type === "call_ended") {
            setCallTelemetry(null);
            stopLocalCameraEncoder(true);
            remoteVideoRendererRef.current?.reset();
            playCallCueTone("end", notifyPrefsRef.current.sound);
            const classified = classifyCallEndReason(event.reason);
            if (!classified.isSilent) {
              if (classified.kind === "answered_on_other_device") {
                showCallNotice(tRef.current("callAnsweredElsewhereNotice"), "info");
              } else if (classified.kind === "ended_on_other_device") {
                showCallNotice(tRef.current("callEndedElsewhereNotice"), "info");
              } else if (classified.kind === "remote_cancelled") {
                showCallNotice(tRef.current("callRemoteCancelledNotice"), "info");
              } else if (classified.kind === "ring_timeout") {
                showCallNotice(tRef.current("callRingTimeoutNotice"), "warn");
              } else if (classified.kind === "remote_rejected") {
                showCallNotice(
                  classified.detailMessage || tRef.current("callEndedNotice"),
                  "warn",
                );
              } else if (classified.kind === "error") {
                showCallNotice(
                  classified.detailMessage || tRef.current("callEndedNotice"),
                  "error",
                );
              } else if (event.duration_secs > 0) {
                showCallNotice(
                  tRef.current("callEndedDurationNotice", {
                    duration: formatCallDuration(event.duration_secs),
                  }),
                  "info",
                );
              } else if (classified.kind === "remote_ended") {
                showCallNotice(tRef.current("callEndedNotice"), "info");
              }
            }
          }
        }),
        listen<CallTelemetryDto>("core://call-telemetry", (ev) => {
          const cur = activeCallRef.current;
          if (!cur || cur.phase !== "connected" || ev.payload.call_id !== cur.call_id) {
            return;
          }
          setCallTelemetry(ev.payload);
        }),
        listen<CallVideoFrameDto>("core://call-video-frame", (ev) => {
          const payload = ev.payload;
          const cur = activeCallRef.current;
          if (
            !cur ||
            cur.call_type !== "DirectVideo" ||
            cur.call_id !== payload.call_id ||
            !cur.peer_cam_enabled
          ) {
            return;
          }
          ensureRemoteVideoRenderer().pushFrame({
            timestamp: payload.timestamp,
            is_keyframe: payload.is_keyframe,
            just_synced: payload.just_synced,
            data_b64: payload.data_b64,
          });
        }),
        listen<CallVideoKeyframeRequestDto>("core://call-video-keyframe-request", (ev) => {
          const cur = activeCallRef.current;
          if (!cur || cur.call_type !== "DirectVideo" || cur.call_id !== ev.payload.call_id) {
            return;
          }
          localCameraEncoderRef.current?.requestKeyframe();
        }),
        listen<string>("core://open-thread", (ev) => {
          if (isPopoutMode || !ev.payload) return;
          if (isLockedRef.current) {
            pendingOpenThreadIdRef.current = ev.payload;
            return;
          }
          openThreadById(ev.payload);
        }),
        listen<DownloadProgressDto>("core://download-progress", (ev) => {
          const p = ev.payload;
          setActiveDownloads((prev) => applyDownloadProgress(prev, p));
          if (p.stage === "done" && p.saved_path && !handledDoneDownloadIdsRef.current.has(p.id)) {
            if (handledDoneDownloadIdsRef.current.size > 200) {
              handledDoneDownloadIdsRef.current.clear();
            }
            handledDoneDownloadIdsRef.current.add(p.id);
            setCompletedDownload({
              path: p.saved_path,
              file_name: p.file_name,
              can_open_directly: p.can_open_directly,
            });
          }
        }),
        listen<LanTezaPeerDto[]>("core://teza-lan-peers", (ev) => {
          applyLanPeersList(ev.payload ?? []);
        }),
        listen<MessageSavedPathEventDto>("core://message-saved-path", (ev) => {
          const payload = ev.payload;
          if (!payload?.thread_id || !payload?.msg_id || !payload?.saved_path) return;
          if (selectedIdRef.current !== payload.thread_id) return;
          setMessages((prev) => {
            let changed = false;
            const next = prev.map((m) => {
              if (m.msg_id === payload.msg_id && m.saved_path !== payload.saved_path) {
                changed = true;
                return { ...m, saved_path: payload.saved_path };
              }
              return m;
            });
            return changed ? next : prev;
          });
        }),
      ]);

      if (cancelled) {
        fns.forEach((fn) => fn());
      } else {
        unlisteners.push(...fns);
      }
    };

    void setupListeners();
    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [
    syncRemoteThreads,
    scheduleRefreshLocalThreads,
    refreshQr,
    applyRelaySummary,
    refreshPinnedMessages,
    completeMarkReadForThread,
    openThreadById,
    triggerNotifyPopup,
    snapScrollToBottom,
    showCallNotice,
    ensureRemoteVideoRenderer,
    stopLocalCameraEncoder,
    reloadLatestMessages,
    applyLanPeersList,
    observeIncomingTezaMessages,
  ]);

  useEffect(() => {
    if (!authed) {
      bootstrappedAuthRef.current = false;
      bootstrappedMoreThreadsRef.current = false;
      bootstrappedMessagesRef.current = null;
      return;
    }
    const initGen = ++threadsListGenRef.current;
    if (bootstrappedAuthRef.current) {
      bootstrappedAuthRef.current = false;
      const needsRemainingThreads = bootstrappedMoreThreadsRef.current;
      bootstrappedMoreThreadsRef.current = false;
      const timer = window.setTimeout(() => {
        if (needsRemainingThreads && initGen === threadsListGenRef.current) {
          void bridge
            .listThreads("all")
            .then((list) => {
              if (initGen !== threadsListGenRef.current) return;
              setThreads(list);
            })
            .catch(() => undefined);
        }
        void bridge
          .syncRemoteLabelFolders()
          .then((updated) => {
            if (authedRef.current) setCustomFolders(updated);
          })
          .catch(() => undefined);
        void refreshFriendRequestsCount();
      }, 260);
      return () => {
        window.clearTimeout(timer);
      };
    }
    void bridge.listThreads("all").then((list) => {
      if (initGen !== threadsListGenRef.current) return;
      setThreads(list);
      if (!selectedIdRef.current && list.length > 0) {
        const firstVisible =
          list.find((t) => !t.is_hidden && !t.is_archived && !t.is_low_priority) ??
          list.find((t) => !t.is_hidden && !t.is_archived) ??
          list.find((t) => !t.is_hidden);
        if (firstVisible) {
          setSelectedId(firstVisible.id);
        }
      }
    });
    void bridge
      .listChatFolders()
      .then(setCustomFolders)
      .catch(() => undefined);
    void bridge
      .syncRemoteLabelFolders()
      .then((updated) => {
        if (authedRef.current) setCustomFolders(updated);
      })
      .catch(() => undefined);
    void bridge
      .hasHiddenPin()
      .then(setHasHiddenPin)
      .catch(() => undefined);
    void refreshFriendRequestsCount();
  }, [authed, refreshFriendRequestsCount]);

  const refreshQuickMessages = useCallback(async (force = false) => {
    if (!authedRef.current) return;
    setQuickMessagesLoading(true);
    try {
      const res = await bridge.quickMessagesList(force);
      if (!authedRef.current) return;
      setQuickMessages(res.items ?? []);
    } catch {
      // Non-blocking best-effort quick messages hydration
    } finally {
      setQuickMessagesLoading(false);
    }
  }, []);

  const hydrateThreadTtls = useCallback(async (force = false) => {
    if (!authedRef.current) return;
    try {
      const ttlMap = await bridge.autodeleteGetConvers(force);
      if (!authedRef.current || !ttlMap) return;
      setThreads((prev) => {
        let changed = false;
        const next = prev.map((th) => {
          const nextTtl = ttlMap[th.id] ?? 0;
          if ((th.ttl_ms ?? 0) === nextTtl) return th;
          changed = true;
          return { ...th, ttl_ms: nextTtl };
        });
        return changed ? next : prev;
      });
    } catch {
      // Non-blocking best-effort TTL hydration
    }
  }, [setThreads]);

  const handleSetThreadTtl = useCallback(
    async (threadId: string, ttlMs: number) => {
      if (!authedRef.current || !threadId) return;
      setThreadTtlSavingId(threadId);
      try {
        const updated = await bridge.threadSetTtl(threadId, ttlMs);
        const appliedTtl = updated?.ttl_ms ?? ttlMs;
        if (!chatStore.patchThread(threadId, { ttl_ms: appliedTtl })) {
          setThreads((prev) =>
            prev.map((th) => (th.id === threadId ? { ...th, ttl_ms: appliedTtl } : th)),
          );
        }
        showSocialNotice(
          appliedTtl > 0
            ? tRef.current("ttlUpdatedToast", {
                duration: formatTtlLabel(appliedTtl, lang),
              })
            : tRef.current("ttlDisabledToast"),
          "success",
        );
      } catch (err) {
        showError(err);
      } finally {
        setThreadTtlSavingId((cur) => (cur === threadId ? null : cur));
      }
    },
    [lang, setThreads, showError, showSocialNotice],
  );

  const handleSelfProfileUpdated = useCallback((updated: UserProfileDto) => {
    if (!updated) return;
    setMyProfile((prev) => {
      if (!prev) {
        return {
          uid: updated.uid,
          display_name: updated.display_name || updated.account_name || updated.uid,
          avatar: updated.avatar || "",
        };
      }
      if (!updated.is_self && prev.uid !== updated.uid) return prev;
      return {
        ...prev,
        display_name: updated.display_name || prev.display_name,
        avatar: updated.avatar || prev.avatar,
      };
    });
  }, []);

  const handleJumpToDrawerTtl = useCallback(() => {
    setDrawerStack([]);
    setDrawerSettingsOpen(true);
    setDrawerOpen(true);
    window.setTimeout(() => {
      const target = drawerTtlSectionRef.current;
      if (!target) return;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.remove("teza-setting-highlight");
      void target.offsetWidth;
      target.classList.add("teza-setting-highlight");
      window.setTimeout(() => {
        target.classList.remove("teza-setting-highlight");
      }, 1800);
    }, 120);
  }, []);

  const handleInsertQuickMessageFromModal = useCallback(
    (item: QuickMessageItemDto) => {
      const targetTid = selectedIdRef.current;
      if (!targetTid) return;
      if (item.title) {
        const cur = draftsSnapshotRef.current[targetTid] ?? "";
        const merged = mergeComposerInsertText(cur, item.title, "append");
        setDraftForThread(targetTid, merged);
      }
      const mediaUrl = getQuickMessageImageUrl(item);
      if (mediaUrl) {
        void (async () => {
          try {
            const dataUrl = isDataUrl(mediaUrl)
              ? mediaUrl
              : await fetchCachedMediaDataUrl(mediaUrl);
            if (selectedIdRef.current !== targetTid) return;
            const res = await fetch(dataUrl);
            if (selectedIdRef.current !== targetTid) return;
            const blob = await res.blob();
            if (selectedIdRef.current !== targetTid) return;
            const mime = blob.type && blob.type.startsWith("image/") ? blob.type : "image/jpeg";
            const ext = extFromMime(mime) || "jpg";
            const safeBase =
              item.keyword.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32) || "quick_message";
            const file = new File([blob], `qm_${safeBase}.${ext}`, { type: mime });
            const previewUrl = URL.createObjectURL(file);
            if (selectedIdRef.current !== targetTid) {
              URL.revokeObjectURL(previewUrl);
              return;
            }
            addPendingAttachments([
              {
                id: `qm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                kind: "raw",
                file,
                fileName: file.name,
                sizeBytes: file.size,
                isImage: true,
                previewUrl,
              },
            ]);
          } catch (err) {
            if (selectedIdRef.current !== targetTid) return;
            showError(err);
          }
        })();
      }
    },
    [addPendingAttachments, setDraftForThread, showError],
  );

  useEffect(() => {
    if (!authed) return;
    const timer = window.setTimeout(() => {
      void refreshGroupInvitesCount();
      void refreshOnlineStatuses();
      void refreshQuickMessages(false);
      void hydrateThreadTtls(false);
    }, 350);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    authed,
    refreshGroupInvitesCount,
    refreshOnlineStatuses,
    refreshQuickMessages,
    hydrateThreadTtls,
  ]);

  useEffect(() => {
    const q = filterText.trim();
    if (!authed || !hasHiddenPin || !isValidHiddenPin(q)) {
      setHiddenPinSearchMatched(false);
      return;
    }
    let cancelled = false;
    void bridge
      .verifyHiddenPin(q)
      .then((matched) => {
        if (!cancelled) setHiddenPinSearchMatched(matched);
      })
      .catch(() => {
        if (!cancelled) setHiddenPinSearchMatched(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authed, hasHiddenPin, filterText]);

  useEffect(() => {
    if (!effectiveLocked) return;
    setHiddenPinSearchMatched(false);
    setHiddenListUnlocked(false);
    const curId = selectedIdRef.current;
    if (curId) {
      const cur = threadsRef.current.find((t) => t.id === curId);
      if (cur?.is_hidden) {
        setSelectedId(null);
      }
    }
  }, [effectiveLocked]);

  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    let unlistenPin: (() => void) | null = null;
    let unlistenHidden: (() => void) | null = null;
    void bridge
      .onHiddenPinChanged((nextHasPin) => {
        if (cancelled) return;
        setHasHiddenPin(nextHasPin);
        if (!nextHasPin) {
          setHiddenPinSearchMatched(false);
          setHiddenListUnlocked(false);
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenPin = fn;
        }
      });
    void bridge
      .onThreadsHidden((hiddenIds) => {
        if (cancelled || hiddenIds.length === 0) return;
        const hiddenSet = new Set(hiddenIds);
        setThreads((prev) =>
          prev.map((t) => (hiddenSet.has(t.id) ? { ...t, is_hidden: true } : t)),
        );
        const curTid = selectedIdRef.current;
        if (curTid && hiddenSet.has(curTid)) {
          setSelectedId(null);
          setActiveThreadRootId(null);
          setMobilePane("list");
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenHidden = fn;
        }
      });
    return () => {
      cancelled = true;
      unlistenPin?.();
      unlistenHidden?.();
    };
  }, [authed]);

  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void bridge
      .onSocialEvent((ev) => {
        if (cancelled) return;
        if (
          (ev.kind === "group_left" ||
            ev.kind === "group_member_removed" ||
            ev.kind === "group_dispersed") &&
          (ev.self_removed || ev.kind === "group_dispersed") &&
          ev.thread_id
        ) {
          const gid = ev.thread_id;
          const groupTitle =
            threadsRef.current.find((item) => item.id === gid)?.title || gid;
          removeGroupThreadLocally(gid);
          if (
            !(
              (ev.kind === "group_left" || ev.kind === "group_dispersed") &&
              recentlyLeftGroupIdsRef.current.has(gid)
            )
          ) {
            if (ev.kind === "group_left") {
              showSocialNotice(
                tRef.current("groupLeftSuccess", { name: groupTitle }),
                "info",
              );
            } else {
              showSocialNotice(
                tRef.current("groupRemovedSelfNotice", { name: groupTitle }),
                "warn",
              );
            }
          }
          return;
        }

        if (
          ev.kind === "group_updated" ||
          ev.kind === "group_member_removed" ||
          ev.kind === "group_member_joined" ||
          ev.kind === "group_admin_changed" ||
          ev.kind === "group_owner_changed" ||
          ev.kind === "group_block_member" ||
          ev.kind === "group_member_blocked" ||
          ev.kind === "group_member_unblocked"
        ) {
          if (ev.thread_id) {
            const gid = ev.thread_id;
            setGroupMembersCache((prev) => {
              if (!(gid in prev)) return prev;
              const next = { ...prev };
              delete next[gid];
              return next;
            });
            if (gid === selectedIdRef.current) {
              setDetailsRefreshTick((n) => n + 1);
            }
            sidebarMutualCacheRef.current.clear();
            setSidebarMutualEpoch((n) => n + 1);
            if (
              ev.kind === "group_updated" ||
              (ev.kind === "group_member_joined" &&
                !threadsRef.current.some((item) => item.id === gid))
            ) {
              void refreshThreadsSilently();
            }
          }
          return;
        }

        if (ev.kind === "group_invite_updated") {
          void refreshGroupInvitesCount();
          return;
        }

        if (ev.kind.startsWith("friend_") || ev.kind.startsWith("user_")) {
          void refreshFriendRequestsCount();
          if (ev.kind === "friend_added") {
            void refreshThreadsSilently();
          }
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [
    authed,
    removeGroupThreadLocally,
    refreshFriendRequestsCount,
    refreshGroupInvitesCount,
    refreshThreadsSilently,
    showSocialNotice,
  ]);

  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void bridge
      .onPresenceUpdated((ev) => {
        if (cancelled || !ev?.uid) return;
        setOnlineByUid((prev) => ({
          ...prev,
          [ev.uid]: {
            uid: ev.uid,
            is_online: Boolean(ev.is_online),
            last_online_ts: Number(ev.last_online_ts) || prev[ev.uid]?.last_online_ts || 0,
            status: ev.is_online ? "online" : "offline",
          },
        }));
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [authed]);

  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    let unlistenQuickMessages: (() => void) | null = null;
    let unlistenThreadTtl: (() => void) | null = null;
    let unlistenMessagesExpired: (() => void) | null = null;
    let unlistenProfileUpdated: (() => void) | null = null;
    let unlistenHistoryImported: (() => void) | null = null;

    void bridge
      .onQuickMessagesUpdated((data) => {
        if (cancelled) return;
        setQuickMessages(data?.items ?? []);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenQuickMessages = fn;
        }
      })
      .catch(() => undefined);

    void bridge
      .onThreadTtlUpdated((ev) => {
        if (cancelled || !ev?.thread_id) return;
        const nextTtl = Number(ev.ttl_ms) || 0;
        if (!chatStore.patchThread(ev.thread_id, { ttl_ms: nextTtl })) {
          setThreads((prev) =>
            prev.map((th) => (th.id === ev.thread_id ? { ...th, ttl_ms: nextTtl } : th)),
          );
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenThreadTtl = fn;
        }
      })
      .catch(() => undefined);

    void bridge
      .onMessagesExpired((ev) => {
        if (cancelled || !ev || ev.deleted_count <= 0) return;
        const affected = ev.thread_ids ?? [];
        const curTid = selectedIdRef.current;
        if (curTid && affected.includes(curTid)) {
          void bridge
            .loadMessages(curTid, undefined, false)
            .then((page) => {
              if (cancelled || selectedIdRef.current !== curTid) return;
              setMessages(
                mergeOutboxIntoMessages(
                  curTid,
                  dedupeOptimisticPollMessages(page.messages),
                  outboxByThreadRef.current,
                ),
              );
              setHasMoreHistory(page.has_more);
            })
            .catch(() => undefined);
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenMessagesExpired = fn;
        }
      })
      .catch(() => undefined);

    void bridge
      .onProfileUpdated((updated) => {
        if (cancelled || !updated) return;
        handleSelfProfileUpdated(updated);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenProfileUpdated = fn;
        }
      })
      .catch(() => undefined);

    void bridge
      .onHistoryImported((ev) => {
        if (cancelled || !ev) return;
        scheduleRefreshLocalThreads(true);
        const curTid = selectedIdRef.current;
        if (curTid) {
          void bridge
            .loadMessages(curTid, undefined, false)
            .then((page) => {
              if (cancelled || selectedIdRef.current !== curTid) return;
              setMessages(
                mergeOutboxIntoMessages(
                  curTid,
                  dedupeOptimisticPollMessages(page.messages),
                  outboxByThreadRef.current,
                ),
              );
              setHasMoreHistory(page.has_more);
              setHasNewerHistory(false);
            })
            .catch(() => undefined);
        }
        if (ev.imported_messages > 0 || ev.imported_threads > 0) {
          showSocialNotice(
            tRef.current("localBackupImportedToast", {
              messages: ev.imported_messages,
              threads: ev.imported_threads,
            }),
            "success",
          );
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenHistoryImported = fn;
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unlistenQuickMessages?.();
      unlistenThreadTtl?.();
      unlistenMessagesExpired?.();
      unlistenProfileUpdated?.();
      unlistenHistoryImported?.();
    };
  }, [
    authed,
    handleSelfProfileUpdated,
    scheduleRefreshLocalThreads,
    setMessages,
    setThreads,
    showSocialNotice,
  ]);

  useEffect(() => {
    if (!leaveGroupTarget || effectiveLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e) || e.defaultPrevented) return;
      if (e.key === "Escape" && !leaveGroupBusy) {
        e.preventDefault();
        e.stopPropagation();
        setLeaveGroupTarget(null);
        setLeaveGroupError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [leaveGroupTarget, leaveGroupBusy, effectiveLocked]);

  useEffect(() => {
    if (!deleteThreadTarget || effectiveLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e) || e.defaultPrevented) return;
      if (e.key === "Escape" && !deleteThreadBusy) {
        e.preventDefault();
        e.stopPropagation();
        setDeleteThreadTarget(null);
        setDeleteThreadError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [deleteThreadTarget, deleteThreadBusy, effectiveLocked]);

  useEffect(() => {
    if (!deleteForEveryoneTarget || effectiveLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e) || e.defaultPrevented) return;
      if (e.key === "Escape" && !deleteForEveryoneBusy) {
        e.preventDefault();
        e.stopPropagation();
        setDeleteForEveryoneTarget(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [deleteForEveryoneTarget, deleteForEveryoneBusy, effectiveLocked]);

  useEffect(() => {
    setKickTarget(null);
    setKickError(null);
    setKickBlockRejoin(false);
  }, [selectedId, drawerOpen]);

  useEffect(() => {
    setDrawerMembersOpen(false);
    setDrawerSettingsOpen(false);
    setDrawerIdCopied(false);
    if (drawerIdCopiedTimerRef.current !== null) {
      window.clearTimeout(drawerIdCopiedTimerRef.current);
      drawerIdCopiedTimerRef.current = null;
    }
  }, [selectedId]);

  useEffect(() => {
    if (!folderMenu) return;
    const close = () => setFolderMenu(null);
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && folderMenuRef.current?.contains(target)) return;
      setFolderMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [folderMenu]);

  const activeThreadKind = useMemo(
    () => threads.find((t) => t.id === selectedId)?.kind ?? null,
    [threads, selectedId],
  );

  useEffect(() => {
    if (
      !authed ||
      !selectedId ||
      activeThreadKind === null ||
      (!drawerOpen && activeThreadKind !== "group")
    ) {
      return;
    }
    const fetchKey = `${selectedId}:${detailsRefreshTick}`;
    if (detailsFetchKeyRef.current === fetchKey || detailsInFlightRef.current === fetchKey) {
      return;
    }
    let cancelled = false;
    detailsInFlightRef.current = fetchKey;
    setDetailsLoading(true);
    void bridge
      .getThreadDetails(selectedId)
      .then((res) => {
        if (detailsInFlightRef.current === fetchKey) {
          detailsInFlightRef.current = null;
        }
        if (cancelled) return;
        if (res.members.length > 0) {
          setGroupMembersCache((prev) => ({ ...prev, [res.thread_id]: res.members }));
        }
        if (activeThreadKind !== null && (activeThreadKind !== "group" || res.members.length > 0)) {
          detailsFetchKeyRef.current = fetchKey;
        }
        setThreadDetails((prev) => {
          if (
            res.members.length === 0 &&
            prev?.thread_id === res.thread_id &&
            prev.members.length > 0
          ) {
            return {
              ...res,
              members: prev.members,
              settings: res.settings ?? prev.settings ?? null,
            };
          }
          return res;
        });
      })
      .catch(() => {
        if (detailsInFlightRef.current === fetchKey) {
          detailsInFlightRef.current = null;
        }
        if (!cancelled) {
          setThreadDetails((prev) => (prev?.thread_id === selectedId ? prev : null));
        }
      })
      .finally(() => {
        if (!cancelled) setDetailsLoading(false);
      });
    return () => {
      cancelled = true;
      if (detailsInFlightRef.current === fetchKey) {
        detailsInFlightRef.current = null;
      }
    };
  }, [authed, drawerOpen, selectedId, activeThreadKind, detailsRefreshTick]);

  useEffect(() => {
    setThreadMenuFoldersExpanded(false);
    setThreadMenuTtlExpanded(false);
    if (!threadMenu) return;
    const close = () => setThreadMenu(null);
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && threadMenuRef.current?.contains(target)) return;
      setThreadMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [threadMenu]);

  useEffect(() => {
    if (!pinnedListOpen) {
      setConfirmUnpinId(null);
      setPinnedFilterQuery("");
      return;
    }
    if (effectiveLocked) return;
    const onPointerDown = (e: Event) => {
      const target = e.target as Node | null;
      if (target && pinnedBarRef.current?.contains(target)) return;
      setPinnedListOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e) || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPinnedListOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [pinnedListOpen, effectiveLocked]);

  const jumpToMsg = useCallback(
    async (msgId: string) => {
      const seq = ++jumpSeqRef.current;
      if (jumpRetryTimerRef.current !== null) {
        window.clearTimeout(jumpRetryTimerRef.current);
        jumpRetryTimerRef.current = null;
      }
      const triggerHighlight = (targetId: string) => {
        setHighlightedId(targetId);
        if (jumpHighlightTimerRef.current !== null) {
          window.clearTimeout(jumpHighlightTimerRef.current);
        }
        jumpHighlightTimerRef.current = window.setTimeout(() => {
          jumpHighlightTimerRef.current = null;
          setHighlightedId(null);
        }, 1800);
      };
      const highlightEl = (targetId: string) => {
        const el = document.getElementById(`msg-${targetId}`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          triggerHighlight(targetId);
          return true;
        }
        if (scrollVirtualToMsgId(targetId, "center")) {
          triggerHighlight(targetId);
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              document
                .getElementById(`msg-${targetId}`)
                ?.scrollIntoView({ behavior: "auto", block: "center" });
            });
          });
          return true;
        }
        return false;
      };
      if (highlightEl(msgId)) return;
      if (recalledDisplayModeRef.current === "hide") {
        const localRecalled = messagesRef.current.find(
          (m) => m.msg_id === msgId && m.is_recalled,
        );
        if (localRecalled) {
          showSocialNotice(tRef.current("recalledHiddenJumpNotice"), "info", {
            label: tRef.current("recalledShowAgainBtn"),
            onClick: () => {
              handleRecalledDisplayModeChange("show");
              window.setTimeout(() => void jumpToMsg(msgId), 60);
            },
          });
          return;
        }
      }
      const tid = selectedIdRef.current;
      if (!tid) return;
      try {
        const found = await bridge.getMessageById(tid, msgId);
        if (jumpSeqRef.current !== seq || selectedIdRef.current !== tid) return;
        if (found) {
          if (found.is_recalled && recalledDisplayModeRef.current === "hide") {
            showSocialNotice(tRef.current("recalledHiddenJumpNotice"), "info", {
              label: tRef.current("recalledShowAgainBtn"),
              onClick: () => {
                handleRecalledDisplayModeChange("show");
                window.setTimeout(() => void jumpToMsg(msgId), 60);
              },
            });
            return;
          }
          const around = await bridge.loadMessagesAround(tid, found.ts);
          if (jumpSeqRef.current !== seq || selectedIdRef.current !== tid) return;
          setMessages(
            mergeOutboxIntoMessages(
              tid,
              dedupeOptimisticPollMessages(around.messages),
              outboxByThreadRef.current,
            ),
          );
          setHasMoreHistory(Boolean(around.has_more));
          setHasNewerHistory(Boolean(around.has_newer));
          if (around.has_newer) {
            setShowScrollDown(true);
          }
          if (jumpRetryTimerRef.current !== null) {
            window.clearTimeout(jumpRetryTimerRef.current);
          }
          jumpRetryTimerRef.current = window.setTimeout(() => {
            jumpRetryTimerRef.current = null;
            if (jumpSeqRef.current !== seq || selectedIdRef.current !== tid) return;
            highlightEl(msgId);
          }, 60);
        } else {
          showError(tRef.current("jumpToMsgNotFound"));
        }
      } catch (err) {
        if (jumpSeqRef.current !== seq || selectedIdRef.current !== tid) return;
        showError(err);
      }
    },
    [showError, showSocialNotice, handleRecalledDisplayModeChange, scrollVirtualToMsgId],
  );

  useEffect(() => {
    if (!authed || !isTauri()) return;
    let active = true;
    let unlisten: UnlistenFn | undefined;
    void getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (!active) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragHover(true);
          return;
        }
        if (payload.type === "leave") {
          setDragHover(false);
          return;
        }
        if (payload.type !== "drop") return;
        setDragHover(false);
        const paths = payload.paths ?? [];
        if (paths.length === 0) return;
        const dropThreadId = selectedIdRef.current;
        if (!dropThreadId || isLockedRef.current || aiChatOpenRef.current) return;
        const staged: PendingAttachment[] = [];
        let firstErr: unknown = null;
        for (const p of paths) {
          try {
            const meta = await bridge.inspectAttachmentPath(p);
            if (!active || selectedIdRef.current !== dropThreadId) return;
            staged.push({
              id: `path-${Date.now()}-${++outboxSeqRef.current}`,
              kind: "path",
              path: meta.path,
              fileName: meta.file_name,
              sizeBytes: meta.size_bytes,
              isImage: meta.is_image,
            });
          } catch (err) {
            if (firstErr === null) {
              firstErr = err;
            }
          }
        }
        if (!active || selectedIdRef.current !== dropThreadId) return;
        if (staged.length > 0) {
          addPendingAttachments(staged);
        }
        if (firstErr !== null) {
          showError(firstErr);
        }
      })
      .then((fn) => {
        if (!active) {
          fn();
          return;
        }
        unlisten = fn;
      });
    return () => {
      active = false;
      setDragHover(false);
      unlisten?.();
    };
  }, [authed, showError, addPendingAttachments]);

  useEffect(() => {
    if (!authed || !selectedId) return;
    let cancelled = false;
    jumpSeqRef.current += 1;
    if (jumpRetryTimerRef.current !== null) {
      window.clearTimeout(jumpRetryTimerRef.current);
      jumpRetryTimerRef.current = null;
    }
    initialScrollReadyRef.current = false;
    stickToBottomRef.current = false;
    savedThreadScrollRef.current.delete(selectedId);
    let raf1 = 0;
    let raf2 = 0;
    const timers: number[] = [];
    let detachUserWatch: (() => void) | null = null;

    const current = threadsRef.current.find((t) => t.id === selectedId);
    const initUnread = current?.unread_count ?? 0;
    const initWatermark = current?.last_read_in_ts ?? 0;
    setUnreadDividerCount(initUnread);
    setUnreadWatermarkTs(initWatermark);
    const chatObscured = Boolean(
      isLockedRef.current ||
        hasActiveWebAppRef.current ||
        webAppHubOpenRef.current ||
        aiChatOpenRef.current ||
        !chatPaneVisibleRef.current,
    );
    if (initUnread === 0 && !chatObscured) {
      pendingMarkReadRef.current = null;
      completeMarkReadForThread(selectedId);
    } else if (initUnread === 0) {
      pendingMarkReadRef.current = null;
      if (!isPopoutMode) void bridge.setActiveThread(null);
    } else {
      pendingMarkReadRef.current = selectedId;
      if (!isPopoutMode) void bridge.setActiveThread(null);
    }
    setInChatSearchOpen(false);
    setInChatSearchQuery("");
    setInChatMatchIdx(0);
    setSelectMode(false);
    setSelectedMsgIds(new Set());
    setPinnedMessages([]);
    setPinnedIdx(0);
    setPinnedListOpen(false);
    lastOlderCursorRef.current = null;
    setReplyTo(null);
    setActiveThreadRootId(null);
    replacePendingAttachments([]);
    detailsFetchKeyRef.current = null;
    detailsInFlightRef.current = null;
    setThreadDetails(null);
    const bootHit =
      bootstrappedMessagesRef.current?.threadId === selectedId
        ? bootstrappedMessagesRef.current
        : null;
    if (bootHit) {
      bootstrappedMessagesRef.current = null;
    }
    const useBootMessages = Boolean(bootHit && bootHit.messages.length > 0);
    if (!useBootMessages) {
      setMessages([]);
      setHasMoreHistory(false);
      setHasNewerHistory(false);
      setLoadingMessages(true);
    } else {
      setHasNewerHistory(false);
      setLoadingMessages(false);
      // Kick off a quiet background remote history sync after first paint.
      const bootTid = selectedId;
      timers.push(
        window.setTimeout(() => {
          if (!cancelled && selectedIdRef.current === bootTid) {
            void bridge
              .loadMessages(bootTid, undefined, true)
              .then((page) => {
                if (
                  cancelled ||
                  selectedIdRef.current !== bootTid ||
                  hasNewerHistoryRef.current
                ) {
                  return;
                }
                const cleanMessages = dedupeOptimisticPollMessages(page.messages);
                if (cleanMessages.length > 0) {
                  setMessages((prevMsgs) => {
                    let next = prevMsgs;
                    for (const m of cleanMessages) {
                      next = upsertMsg(next, m, serverClockOffsetMsRef.current);
                    }
                    return mergeOutboxIntoMessages(
                      bootTid,
                      next,
                      outboxByThreadRef.current,
                      serverClockOffsetMsRef.current,
                    );
                  });
                }
                if (page.has_more) {
                  setHasMoreHistory((prev) => prev || page.has_more);
                }
              })
              .catch(() => undefined);
          }
        }, 350),
      );
    }
    loadingOlderRef.current = false;
    setLoadingOlder(false);
    setShowScrollDown(false);
    setUnreadBelow(0);
    floatingDatePillRef.current?.clear();
    setDatePickerOpen(false);
    setLiveUnreadMentionIds(new Set());
    setVisitedMentionIds(new Set());
    void refreshPinnedMessages(selectedId);
    const initialLoadPromise = useBootMessages
      ? Promise.resolve({
          messages: bootHit!.messages,
          has_more: bootHit!.hasMore,
        })
      : bridge.loadMessages(selectedId, undefined, true);
    void initialLoadPromise
      .then(async (page) => {
        if (cancelled) return;
        const pending = pendingJumpRef.current;
        if (pending && pending.threadId === selectedId) {
          pendingJumpRef.current = null;
          stickToBottomRef.current = false;
          if (!page.messages.some((m) => m.msg_id === pending.msgId)) {
            let targetTs = pending.ts;
            if (targetTs === undefined) {
              const found = await bridge
                .getMessageById(selectedId, pending.msgId)
                .catch(() => null);
              if (cancelled) return;
              if (found) {
                targetTs = found.ts;
              }
            }
            if (targetTs !== undefined) {
              const around = await bridge.loadMessagesAround(selectedId, targetTs);
              if (cancelled) return;
              setMessages(
                mergeOutboxIntoMessages(
                  selectedId,
                  dedupeOptimisticPollMessages(around.messages),
                  outboxByThreadRef.current,
                ),
              );
              setHasMoreHistory(Boolean(around.has_more));
              setHasNewerHistory(Boolean(around.has_newer));
              if (around.has_newer) {
                setShowScrollDown(true);
              }
            } else {
              setMessages(
                mergeOutboxIntoMessages(
                  selectedId,
                  dedupeOptimisticPollMessages(page.messages),
                  outboxByThreadRef.current,
                ),
              );
              setHasMoreHistory(page.has_more);
              setHasNewerHistory(false);
            }
          } else {
            setMessages(
              mergeOutboxIntoMessages(
                selectedId,
                dedupeOptimisticPollMessages(page.messages),
                outboxByThreadRef.current,
              ),
            );
            setHasMoreHistory(page.has_more);
            setHasNewerHistory(false);
          }
          timers.push(
            window.setTimeout(() => {
              if (cancelled) return;
              void jumpToMsg(pending.msgId);
              initialScrollReadyRef.current = true;
            }, 60),
          );
        } else {
          const cleanMessages = dedupeOptimisticPollMessages(page.messages);
          if (useBootMessages) {
            setMessages((prevMsgs) => {
              let next = prevMsgs.filter((m) => m.thread_id === selectedId);
              for (const m of cleanMessages) {
                next = upsertMsg(next, m, serverClockOffsetMsRef.current);
              }
              return mergeOutboxIntoMessages(
                selectedId,
                next,
                outboxByThreadRef.current,
                serverClockOffsetMsRef.current,
              );
            });
          } else {
            setMessages(
              mergeOutboxIntoMessages(selectedId, cleanMessages, outboxByThreadRef.current),
            );
          }
          setHasMoreHistory(page.has_more);
          const hideBlockedStickers =
            blockedStickersCfgRef.current.mode === "hide" &&
            blockedStickersCfgRef.current.rules.length > 0;
          const visibleForUnread =
            hideBlockedStickers || recalledDisplayModeRef.current === "hide"
              ? cleanMessages.filter((m) => {
                  if (!shouldIncludeRecalledInTimeline(m, recalledDisplayModeRef.current)) {
                    return false;
                  }
                  if (!hideBlockedStickers) return true;
                  return (
                    m.is_outgoing ||
                    m.is_recalled ||
                    matchBlockedStickerRule(m, blockedStickersCfgRef.current.rules) === null
                  );
                })
              : cleanMessages;
          const targetUnreadId = findFirstUnreadMsgId(visibleForUnread, initWatermark, initUnread);
          if (targetUnreadId) {
            stickToBottomRef.current = false;
            raf1 = window.requestAnimationFrame(() => {
              if (cancelled) return;
              raf2 = window.requestAnimationFrame(() => {
                if (cancelled) return;
                lastProgrammaticScrollAtRef.current = performance.now();
                const unreadEl = document.getElementById("unread-divider");
                if (unreadEl) {
                  unreadEl.scrollIntoView({ block: "start" });
                } else if (scrollVirtualToMsgId(targetUnreadId, "start")) {
                  window.requestAnimationFrame(() => {
                    if (!cancelled) {
                      document
                        .getElementById("unread-divider")
                        ?.scrollIntoView({ block: "start" });
                    }
                  });
                }
                const el = scrollContainerRef.current;
                initialScrollReadyRef.current = true;
                if (!el || el.scrollHeight - el.scrollTop - el.clientHeight < 90) {
                  stickToBottomRef.current = true;
                  tryAutoMarkReadActiveThread();
                } else {
                  setShowScrollDown(true);
                  setUnreadBelow(initUnread);
                }

                let userInteracted = false;
                const markUserInteracted = () => {
                  userInteracted = true;
                };
                if (el) {
                  el.addEventListener("wheel", markUserInteracted, { passive: true });
                  el.addEventListener("pointerdown", markUserInteracted, { passive: true });
                  detachUserWatch = () => {
                    el.removeEventListener("wheel", markUserInteracted);
                    el.removeEventListener("pointerdown", markUserInteracted);
                  };
                }
                timers.push(
                  window.setTimeout(() => {
                    detachUserWatch?.();
                    detachUserWatch = null;
                    if (cancelled || userInteracted || stickToBottomRef.current) return;
                    const divider = document.getElementById("unread-divider");
                    if (divider) {
                      lastProgrammaticScrollAtRef.current = performance.now();
                      divider.scrollIntoView({ block: "start" });
                    }
                  }, 150),
                );
              });
            });
          } else {
            stickToBottomRef.current = true;
            raf1 = window.requestAnimationFrame(() => {
              if (cancelled) return;
              raf2 = window.requestAnimationFrame(() => {
                if (cancelled) return;
                if (stickToBottomRef.current) {
                  snapScrollToBottom();
                }
                initialScrollReadyRef.current = true;
                if (pendingMarkReadRef.current === selectedId) {
                  tryAutoMarkReadActiveThread();
                }
              });
            });
            timers.push(
              window.setTimeout(() => {
                if (cancelled) return;
                initialScrollReadyRef.current = true;
                if (stickToBottomRef.current) {
                  snapScrollToBottom();
                }
              }, 120),
            );
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMessages(getOutboxMessages(outboxByThreadRef.current, selectedId));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingMessages(false);
      });
    return () => {
      cancelled = true;
      if (jumpRetryTimerRef.current !== null) {
        window.clearTimeout(jumpRetryTimerRef.current);
        jumpRetryTimerRef.current = null;
      }
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      for (const id of timers) window.clearTimeout(id);
      detachUserWatch?.();
      detachUserWatch = null;
    };
  }, [
    authed,
    selectedId,
    jumpToMsg,
    refreshPinnedMessages,
    completeMarkReadForThread,
    tryAutoMarkReadActiveThread,
    snapScrollToBottom,
    replacePendingAttachments,
  ]);

  const activeThreadLang = selectedId ? threadAutoTranslate[selectedId] : undefined;
  const prevTranslateCodeRef = useRef(translateCode);
  useEffect(() => {
    const prevCode = prevTranslateCodeRef.current;
    if (prevCode === translateCode) return;
    prevTranslateCodeRef.current = translateCode;
    setThreadAutoTranslate((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [tid, target] of Object.entries(prev)) {
        if (target === prevCode) {
          next[tid] = translateCode;
          changed = true;
        } else {
          next[tid] = target;
        }
      }
      return changed ? next : prev;
    });
    setTranslationsByMsg((prev) => {
      if (Object.keys(prev).length === 0) return prev;
      const next: typeof prev = {};
      for (const [mid, item] of Object.entries(prev)) {
        if (item.targetLang !== prevCode) {
          next[mid] = item;
        }
      }
      return next;
    });
  }, [translateCode]);
  useEffect(() => {
    if (!authed || !selectedId || !activeThreadLang || messages.length === 0) return;
    void translateBatchMessages(messages, activeThreadLang);
  }, [authed, selectedId, activeThreadLang, messages, translateBatchMessages]);

  useLayoutEffect(() => {
    const pending = olderScrollAnchorRef.current;
    if (!pending) return;
    olderScrollAnchorRef.current = null;
    if (pending.threadId !== selectedId) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const contentTop = messagesContentRef.current?.offsetTop ?? 0;
    const anchorEl = document.getElementById(`msg-${pending.msgId}`);
    if (anchorEl) {
      const containerRect = container.getBoundingClientRect();
      const nextOffsetTop = anchorEl.getBoundingClientRect().top - containerRect.top;
      const delta = nextOffsetTop - pending.prevOffsetTop;
      if (Math.abs(delta) > 0.5) {
        lastProgrammaticScrollAtRef.current = performance.now();
        container.scrollTop += delta;
      }
      virtualTimelineRef.current?.commitScrollAnchor(
        Math.max(0, container.scrollTop - contentTop),
        container.clientHeight || 720,
      );
      return;
    }
    const nextEntryOffset = virtualTimelineRef.current?.getEntryOffsetByMsgId(pending.msgId);
    if (
      nextEntryOffset !== null &&
      nextEntryOffset !== undefined &&
      pending.prevEntryOffset !== undefined
    ) {
      const delta = computeAnchorScrollDelta(pending.prevEntryOffset, nextEntryOffset);
      if (Math.abs(delta) > 0.5) {
        lastProgrammaticScrollAtRef.current = performance.now();
        container.scrollTop += delta;
      }
    }
    virtualTimelineRef.current?.commitScrollAnchor(
      Math.max(0, container.scrollTop - contentTop),
      container.clientHeight || 720,
    );
  }, [messages, selectedId]);

  const loadOlderMessages = useCallback(async () => {
    if (!selectedId || loadingOlderRef.current || !hasMoreHistory || messages.length === 0) return;
    loadingOlderRef.current = true;
    stickToBottomRef.current = false;
    const oldest = messages[0];
    const existingIds = new Set(messages.map((m) => m.msg_id));
    const prevCursor = lastOlderCursorRef.current;
    lastOlderCursorRef.current = oldest.msg_id;

    // Only flip React `loadingOlder` state if the load takes > 120ms (remote fetch);
    // local SQLite WAL page loads finish in < 5ms and avoid an unnecessary App re-render.
    const spinnerTimer = window.setTimeout(() => {
      if (loadingOlderRef.current) {
        setLoadingOlder(true);
      }
    }, 120);
    try {
      const page = await bridge.loadMessages(selectedId, oldest.ts, false, oldest.msg_id);
      if (selectedIdRef.current !== selectedId) return;
      const hasFresh = page.messages.some((m) => !existingIds.has(m.msg_id));
      if (hasFresh) {
        const container = scrollContainerRef.current;
        if (container) {
          const containerRect = container.getBoundingClientRect();
          const msgNodes = container.querySelectorAll<HTMLElement>("[id^='msg-']");
          let anchor: {
            threadId: string;
            msgId: string;
            prevOffsetTop: number;
            prevEntryOffset?: number;
          } | null = null;
          for (const node of msgNodes) {
            const rect = node.getBoundingClientRect();
            if (rect.bottom > containerRect.top + 1) {
              const mid = node.id.slice(4);
              const entryOff = virtualTimelineRef.current?.getEntryOffsetByMsgId(mid);
              anchor = {
                threadId: selectedId,
                msgId: mid,
                prevOffsetTop: rect.top - containerRect.top,
                prevEntryOffset: entryOff ?? undefined,
              };
              break;
            }
          }
          olderScrollAnchorRef.current = anchor;
          if (anchor && anchor.prevEntryOffset !== undefined) {
            virtualTimelineRef.current?.preparePrependAnchor(anchor.msgId, anchor.prevEntryOffset);
          }
        }
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.msg_id));
          const fresh = page.messages.filter((m) => !seen.has(m.msg_id));
          return fresh.length > 0
            ? dedupeOptimisticPollMessages([...fresh, ...prev].sort(compareMessages))
            : prev;
        });
        setHasMoreHistory(page.has_more);
      } else {
        setHasMoreHistory(page.has_more && prevCursor !== oldest.msg_id);
      }
    } catch (err) {
      showError(err);
    } finally {
      window.clearTimeout(spinnerTimer);
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [selectedId, hasMoreHistory, messages, showError]);

  const handleSelectSearchResult = useCallback(
    async (hit: MessageDto) => {
      leaveWebApps();
      setMobilePane("chat");
      if (hit.thread_id === selectedId) {
        selectAndRevealThread(hit.thread_id, { forceScroll: true });
        if (messages.some((m) => m.msg_id === hit.msg_id)) {
          setTimeout(() => jumpToMsg(hit.msg_id), 40);
        } else {
          try {
            const around = await bridge.loadMessagesAround(hit.thread_id, hit.ts);
            if (selectedIdRef.current !== hit.thread_id) return;
            setMessages(
              mergeOutboxIntoMessages(
                hit.thread_id,
                dedupeOptimisticPollMessages(around.messages),
                outboxByThreadRef.current,
              ),
            );
            setHasMoreHistory(Boolean(around.has_more));
            setHasNewerHistory(Boolean(around.has_newer));
            if (around.has_newer) {
              setShowScrollDown(true);
            }
            setTimeout(() => jumpToMsg(hit.msg_id), 60);
          } catch (err) {
            showError(err);
          }
        }
      } else {
        pendingJumpRef.current = { threadId: hit.thread_id, msgId: hit.msg_id, ts: hit.ts };
        selectAndRevealThread(hit.thread_id, { forceScroll: true });
      }
    },
    [selectedId, messages, jumpToMsg, showError, leaveWebApps, selectAndRevealThread],
  );

  const hiddenThreads = useMemo(
    () => threads.filter((t) => Boolean(t.is_hidden)).sort(compareThreads),
    [threads],
  );

  const nonHiddenThreads = useMemo(
    () => threads.filter((t) => !t.is_hidden),
    [threads],
  );

  const canFilterCurrentFolderUnread = useMemo(
    () => supportsFolderKeyUnreadFilter(folder),
    [folder],
  );

  const folderBaseThreads = useMemo(
    () => filterThreadsByFolder(nonHiddenThreads, folder, customFolders, muteTickNow),
    [nonHiddenThreads, folder, customFolders, muteTickNow],
  );

  const activeFolderUnreadCount = useMemo(
    () => countUnreadThreadsInFolder(folderBaseThreads),
    [folderBaseThreads],
  );

  const labelsByThreadId = useMemo(() => {
    const map = new Map<string, ChatFolderDto[]>();
    for (const cf of customFolders) {
      if (!cf.remote_label_id) continue;
      for (const rawTid of cf.thread_ids) {
        const keys = rawTid.startsWith("g")
          ? [rawTid, rawTid.slice(1)]
          : [rawTid, `g${rawTid}`];
        for (const k of keys) {
          const arr = map.get(k);
          if (arr) {
            if (!arr.some((x) => x.id === cf.id)) arr.push(cf);
          } else {
            map.set(k, [cf]);
          }
        }
      }
    }
    return map;
  }, [customFolders]);

  const isHiddenListVisible =
    hiddenListUnlocked || (hiddenPinSearchMatched && isValidHiddenPin(filterText.trim()));

  const visibleThreads = useMemo(() => {
    const q = filterText.trim();
    if (hiddenPinSearchMatched && isValidHiddenPin(q)) {
      return hiddenThreads;
    }
    if (hiddenListUnlocked) {
      if (!q) return hiddenThreads;
      const scoredHidden: Array<{ t: ThreadDto; score: number; titleMatched: boolean }> = [];
      for (const t of hiddenThreads) {
        const haystack = buildThreadSearchHaystack(t);
        const titleScore = Math.max(
          scoreSearchMatch(t.title || "", q),
          t.alias ? scoreSearchMatch(t.alias, q) : 0,
          t.original_name ? scoreSearchMatch(t.original_name, q) : 0,
          scoreSearchMatch(haystack, q),
        );
        const previewScore =
          titleScore === 0 ? scoreSearchMatch(t.last_preview || "", q) * 0.5 : 0;
        const sc = Math.max(titleScore, previewScore);
        if (sc > 0) scoredHidden.push({ t, score: sc, titleMatched: titleScore > 0 });
      }
      scoredHidden.sort((a, b) =>
        compareThreadSearchRank(
          {
            id: a.t.id,
            score: a.score,
            titleMatched: a.titleMatched,
            lastTs: a.t.last_ts,
            isHidden: false,
            isPinned: a.t.is_pinned,
          },
          {
            id: b.t.id,
            score: b.score,
            titleMatched: b.titleMatched,
            lastTs: b.t.last_ts,
            isHidden: false,
            isPinned: b.t.is_pinned,
          },
        ),
      );
      return scoredHidden.map((item) => item.t);
    }
    if (q) {
      // Cross-folder %% substring search across ALL threads (including locked hidden threads
      // matched strictly on title/alias/original_name/id so hidden message previews never leak before PIN unlock).
      const scored: Array<{ t: ThreadDto; score: number; titleMatched: boolean }> = [];
      for (const t of threads) {
        const haystack = buildThreadSearchHaystack(t);
        const titleScore = Math.max(
          scoreSearchMatch(t.title || "", q),
          t.alias ? scoreSearchMatch(t.alias, q) : 0,
          t.original_name ? scoreSearchMatch(t.original_name, q) : 0,
          scoreSearchMatch(haystack, q),
        );
        const previewScore =
          !t.is_hidden && titleScore === 0 ? scoreSearchMatch(t.last_preview || "", q) * 0.5 : 0;
        const best = Math.max(titleScore, previewScore);
        if (best > 0) {
          scored.push({ t, score: best, titleMatched: titleScore > 0 });
        }
      }
      scored.sort((a, b) =>
        compareThreadSearchRank(
          {
            id: a.t.id,
            score: a.score,
            titleMatched: a.titleMatched,
            lastTs: a.t.last_ts,
            isHidden: a.t.is_hidden,
            isPinned: a.t.is_pinned,
          },
          {
            id: b.t.id,
            score: b.score,
            titleMatched: b.titleMatched,
            lastTs: b.t.last_ts,
            isHidden: b.t.is_hidden,
            isPinned: b.t.is_pinned,
          },
        ),
      );
      return scored.map((item) => item.t);
    }
    const sorted = [...folderBaseThreads].sort(compareThreads);
    if (folderUnreadOnly && canFilterCurrentFolderUnread) {
      return applyFolderUnreadFilter(sorted, true, unreadFilterPreservedId);
    }
    return sorted;
  }, [
    threads,
    folderBaseThreads,
    hiddenThreads,
    hiddenPinSearchMatched,
    hiddenListUnlocked,
    filterText,
    folderUnreadOnly,
    canFilterCurrentFolderUnread,
    unreadFilterPreservedId,
  ]);
  visibleThreadsRef.current = visibleThreads;

  const sidebarTrimmedQuery = filterText.trim();
  const sidebarMatchedDirectContacts = useMemo(() => {
    if (!sidebarTrimmedQuery || isHiddenListVisible) return [];
    return visibleThreads
      .filter((t) => t.kind === "direct" && !t.is_hidden)
      .slice(0, 10);
  }, [sidebarTrimmedQuery, isHiddenListVisible, visibleThreads]);

  const sidebarMatchedDirectUidsKey = useMemo(
    () => sidebarMatchedDirectContacts.map((t) => t.id).join(","),
    [sidebarMatchedDirectContacts],
  );

  useEffect(() => {
    if (!authed || !sidebarTrimmedQuery || isHiddenListVisible || !sidebarMatchedDirectUidsKey) {
      setSidebarMutualGroupsByUid({});
      return;
    }
    const cacheKey = `${sidebarTrimmedQuery.toLowerCase()}::${sidebarMatchedDirectUidsKey}`;
    const cached = sidebarMutualCacheRef.current.get(cacheKey);
    if (cached) {
      setSidebarMutualGroupsByUid(cached);
      return;
    }
    let cancelled = false;
    const uids = sidebarMatchedDirectUidsKey.split(",").filter(Boolean);
    const timer = window.setTimeout(() => {
      void bridge
        .groupsFindByMemberUids(uids)
        .then((res) => {
          if (cancelled) return;
          const safeMap = res && typeof res === "object" ? res : {};
          if (sidebarMutualCacheRef.current.size >= 60) {
            const oldestKey = sidebarMutualCacheRef.current.keys().next().value;
            if (oldestKey !== undefined) sidebarMutualCacheRef.current.delete(oldestKey);
          }
          sidebarMutualCacheRef.current.set(cacheKey, safeMap);
          setSidebarMutualGroupsByUid(safeMap);
        })
        .catch(() => {
          if (!cancelled) setSidebarMutualGroupsByUid({});
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    authed,
    sidebarTrimmedQuery,
    isHiddenListVisible,
    sidebarMatchedDirectUidsKey,
    sidebarMutualEpoch,
  ]);

  const sidebarMutualGroups = useMemo(() => {
    if (!sidebarTrimmedQuery || isHiddenListVisible || sidebarMatchedDirectContacts.length === 0) {
      return [];
    }
    const directMatchedIds = new Set(visibleThreads.map((t) => t.id));
    const groupLookup = new Map<string, ThreadDto>();
    for (const t of threads) {
      if (t.kind !== "group" || t.is_hidden) continue;
      groupLookup.set(t.id, t);
      const stripped = t.id.startsWith("g") ? t.id.slice(1) : t.id;
      if (!groupLookup.has(stripped)) groupLookup.set(stripped, t);
      const prefixed = t.id.startsWith("g") ? t.id : `g${t.id}`;
      if (!groupLookup.has(prefixed)) groupLookup.set(prefixed, t);
    }

    const memberNameByUid = new Map<string, string>();
    for (const contact of sidebarMatchedDirectContacts) {
      const { primary } = formatDisplayNameWithOriginal(
        contact.title,
        contact.alias,
        contact.original_name,
      );
      memberNameByUid.set(contact.id, primary || contact.title || contact.id);
    }

    const byGroupId = new Map<string, { thread: ThreadDto; memberNames: string[] }>();
    for (const [uid, groupIds] of Object.entries(sidebarMutualGroupsByUid)) {
      const memberName = memberNameByUid.get(uid);
      if (!memberName || !Array.isArray(groupIds)) continue;
      for (const rawGid of groupIds) {
        const groupThread = groupLookup.get(rawGid);
        if (!groupThread || groupThread.is_hidden || directMatchedIds.has(groupThread.id)) {
          continue;
        }
        const existing = byGroupId.get(groupThread.id);
        if (existing) {
          if (!existing.memberNames.includes(memberName)) {
            existing.memberNames.push(memberName);
          }
        } else {
          byGroupId.set(groupThread.id, {
            thread: groupThread,
            memberNames: [memberName],
          });
        }
      }
    }

    return Array.from(byGroupId.values())
      .sort(
        (a, b) =>
          normalizeSearchEpochMs(b.thread.last_ts) - normalizeSearchEpochMs(a.thread.last_ts) ||
          b.memberNames.length - a.memberNames.length ||
          compareThreads(a.thread, b.thread),
      )
      .slice(0, 15);
  }, [
    sidebarTrimmedQuery,
    isHiddenListVisible,
    sidebarMatchedDirectContacts,
    visibleThreads,
    threads,
    sidebarMutualGroupsByUid,
  ]);

  useEffect(() => {
    const targetId = pendingSidebarScrollIdRef.current;
    if (!targetId || targetId !== selectedId) return;
    const idx = visibleThreads.findIndex((item) => item.id === targetId);
    if (idx < 0) return;
    if (idx >= threadRenderLimit) {
      setThreadRenderLimit((prev) =>
        computeThreadRenderLimitForTarget(visibleThreads, targetId, prev),
      );
      return;
    }
    const container = sidebarListRef.current;
    if (!container) return;
    const rows = container.querySelectorAll<HTMLElement>("[data-thread-row]");
    for (const row of rows) {
      if (row.dataset.threadRow === targetId) {
        pendingSidebarScrollIdRef.current = null;
        row.scrollIntoView({ block: "nearest" });
        break;
      }
    }
  }, [selectedId, visibleThreads, threadRenderLimit]);

  const activeThread = useMemo(() => {
    const found = threads.find((t) => t.id === selectedId);
    if (found) return found;
    if (isPopoutMode && popoutThreadId && selectedId === popoutThreadId) {
      const fallback: ThreadDto = {
        id: popoutThreadId,
        kind: popoutThreadId === "cloud-me" ? "cloud" : "direct",
        title: popoutTitleHint || popoutThreadId,
        avatar: "",
        last_preview: "",
        last_ts: 0,
        unread_count: 0,
        is_pinned: false,
        is_muted: false,
        is_archived: false,
        is_hidden: false,
        is_low_priority: false,
      };
      return fallback;
    }
    return null;
  }, [threads, selectedId, isPopoutMode, popoutThreadId, popoutTitleHint]);

  const handleOpenChatPopout = useCallback(
    (target: { id: string; title?: string }) => {
      if (!target.id) return;
      void bridge.openChatPopoutWindow(target.id, target.title).catch(showError);
    },
    [showError],
  );

  const handleTogglePopoutAlwaysOnTop = useCallback(() => {
    if (!isTauri()) return;
    const next = !popoutAlwaysOnTop;
    void getCurrentWindow()
      .setAlwaysOnTop(next)
      .then(() => setPopoutAlwaysOnTop(next))
      .catch(showError);
  }, [popoutAlwaysOnTop, showError]);

  const handleFocusPopoutInMain = useCallback(() => {
    const tid = activeThread?.id || popoutThreadId;
    if (!tid) return;
    void bridge.focusMainWindowThread(tid).catch(showError);
  }, [activeThread?.id, popoutThreadId, showError]);
  const showDirectHistoryRestoreBanner = useMemo(
    () =>
      shouldShowDirectHistoryRestoreBanner({
        threadKind: activeThread?.kind,
        hasMoreMessages: hasMoreHistory || hasNewerHistory,
        isLoadingMessages: loadingMessages,
        messageCount: messages.length,
        dismissedThreadIds: dismissedRestoreBannerIds,
        threadId: selectedId,
      }),
    [
      activeThread?.kind,
      hasMoreHistory,
      hasNewerHistory,
      loadingMessages,
      messages.length,
      dismissedRestoreBannerIds,
      selectedId,
    ],
  );
  const hasActiveThread = Boolean(activeThread);
  const activeCallCheck = useMemo(
    () =>
      canStartVoiceCall({
        threadKind: activeThread?.kind ?? null,
        threadId: activeThread?.id ?? "",
        myUid: myProfile?.uid ?? "",
        relayEnabled: Boolean(relayCfg?.enabled),
        callPhase: callState.phase,
        authed,
      }),
    [
      activeThread?.kind,
      activeThread?.id,
      myProfile?.uid,
      relayCfg?.enabled,
      callState.phase,
      authed,
    ],
  );

  const hasInChatSearchCriteria =
    inChatSearchQuery.trim().length > 0 ||
    Boolean(inChatSearchSender) ||
    Boolean(inChatSearchFromDate) ||
    Boolean(inChatSearchToDate) ||
    inChatSearchUrgentOnly;

  useEffect(() => {
    setAliasEditing(false);
    setAliasDraft("");
    setDrawerMediaQuery("");
    setDrawerSenderFilter("");
    setDrawerFileSubFilter("all");
    setDrawerContextMenu(null);
    setThreadCleanupOpen(false);
    setInChatSearchSender("");
    setInChatSearchFromDate("");
    setInChatSearchToDate("");
    setInChatSearchUrgentOnly(false);
    setInChatDeepResults(null);
  }, [selectedId]);

  useEffect(() => {
    if (!inChatSearchOpen || !selectedId || !hasInChatSearchCriteria) {
      setInChatDeepResults(null);
      setInChatSearchBusy(false);
      return;
    }
    let cancelled = false;
    setInChatSearchBusy(true);
    const timer = window.setTimeout(() => {
      const fromTs = inChatSearchFromDate
        ? parseLocalDateToStartMs(inChatSearchFromDate)
        : null;
      const toStart = inChatSearchToDate
        ? parseLocalDateToStartMs(inChatSearchToDate)
        : null;
      const toTs = toStart !== null ? toStart + 86_400_000 - 1 : null;
      void bridge
        .searchThreadMessages(selectedId, inChatSearchQuery.trim(), {
          senderId: inChatSearchSender || null,
          fromTs,
          toTs,
          minUrgency: inChatSearchUrgentOnly ? 1 : null,
          limit: 120,
        })
        .then((rows) => {
          if (cancelled) return;
          const sorted = [...rows].sort((a, b) => a.ts - b.ts);
          setInChatDeepResults(sorted);
        })
        .catch(() => {
          if (!cancelled) setInChatDeepResults(null);
        })
        .finally(() => {
          if (!cancelled) setInChatSearchBusy(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    inChatSearchOpen,
    selectedId,
    hasInChatSearchCriteria,
    inChatSearchQuery,
    inChatSearchSender,
    inChatSearchFromDate,
    inChatSearchToDate,
    inChatSearchUrgentOnly,
  ]);

  const inChatMatches = useMemo(() => {
    if (!inChatSearchOpen || !hasInChatSearchCriteria) return [];
    if (inChatDeepResults !== null) {
      return inChatDeepResults
        .filter((m) => shouldIncludeRecalledInSearch(m, recalledDisplayMode))
        .map((m) => m.msg_id);
    }
    const q = inChatSearchQuery.trim();
    const fromTs = inChatSearchFromDate
      ? parseLocalDateToStartMs(inChatSearchFromDate)
      : null;
    const toStart = inChatSearchToDate
      ? parseLocalDateToStartMs(inChatSearchToDate)
      : null;
    const toTs = toStart !== null ? toStart + 86_400_000 - 1 : null;
    return messages
      .filter((m) => {
        if (!shouldIncludeRecalledInSearch(m, recalledDisplayMode)) return false;
        if (inChatSearchSender && m.sender_id !== inChatSearchSender) return false;
        if (fromTs !== null && m.ts < fromTs) return false;
        if (toTs !== null && m.ts > toTs) return false;
        if (inChatSearchUrgentOnly && (m.urgency ?? 0) < 1) return false;
        if (!q) return true;
        let extra = "";
        if (m.attachment_name) {
          if (m.attachment_name.startsWith("teza-poll:")) {
            const poll = parsePollPayload(m);
            extra = poll
              ? `${poll.question} ${poll.options.map((o) => o.content).join(" ")}`
              : "";
          } else if (
            !m.attachment_name.startsWith("teza-reminder:") &&
            !m.attachment_name.startsWith("teza-call:")
          ) {
            extra = m.attachment_name;
          }
        }
        return matchesSearchQuery(`${m.text}\n${m.sender_name}\n${extra}`, q);
      })
      .map((m) => m.msg_id);
  }, [
    inChatSearchOpen,
    hasInChatSearchCriteria,
    inChatDeepResults,
    inChatSearchQuery,
    inChatSearchSender,
    inChatSearchFromDate,
    inChatSearchToDate,
    inChatSearchUrgentOnly,
    messages,
    recalledDisplayMode,
  ]);

  const inChatActiveMatchId =
    inChatMatches.length > 0
      ? inChatMatches[Math.min(inChatMatchIdx, inChatMatches.length - 1)]
      : null;

  useEffect(() => {
    if (inChatMatches.length === 0) {
      setInChatMatchIdx(0);
    } else if (inChatMatchIdx >= inChatMatches.length) {
      setInChatMatchIdx(inChatMatches.length - 1);
    }
  }, [inChatMatches, inChatMatchIdx]);

  const lastDeepJumpMatchRef = useRef<string | null>(null);
  useEffect(() => {
    if (!inChatActiveMatchId) {
      lastDeepJumpMatchRef.current = null;
      return;
    }
    const el = document.getElementById(`msg-${inChatActiveMatchId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    } else if (scrollVirtualToMsgId(inChatActiveMatchId, "center")) {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          document
            .getElementById(`msg-${inChatActiveMatchId}`)
            ?.scrollIntoView({ behavior: "auto", block: "center" });
        });
      });
    } else if (lastDeepJumpMatchRef.current !== inChatActiveMatchId) {
      lastDeepJumpMatchRef.current = inChatActiveMatchId;
      void jumpToMsg(inChatActiveMatchId);
    }
  }, [inChatActiveMatchId, scrollVirtualToMsgId, jumpToMsg]);

  const visibleMessages = useMemo(() => {
    const hideBlocked =
      blockedStickersCfg.mode === "hide" && blockedStickersCfg.rules.length > 0;
    if (!hideBlocked && recalledDisplayMode !== "hide") {
      return messages;
    }
    return messages.filter((m) => {
      if (!shouldIncludeRecalledInTimeline(m, recalledDisplayMode)) return false;
      if (!hideBlocked) return true;
      return (
        m.is_outgoing ||
        m.is_recalled ||
        matchBlockedStickerRule(m, blockedStickersCfg.rules) === null
      );
    });
  }, [messages, blockedStickersCfg.mode, blockedStickersCfg.rules, recalledDisplayMode]);

  const recalledCountInActiveChat = useMemo(
    () => countRecalledMessages(messages),
    [messages],
  );
  const hiddenRecalledCountInActiveChat = useMemo(
    () => countHiddenRecalledMessages(messages, recalledDisplayMode),
    [messages, recalledDisplayMode],
  );

  const firstUnreadMsgId = useMemo(
    () => findFirstUnreadMsgId(visibleMessages, unreadWatermarkTs, unreadDividerCount),
    [visibleMessages, unreadWatermarkTs, unreadDividerCount],
  );

  const availableMessageDays = useMemo(
    () => extractAvailableMessageDays(visibleMessages),
    [visibleMessages],
  );

  const unreadMentionIds = useMemo(
    () =>
      findUnreadMentionMessageIds(visibleMessages, {
        myUid: myProfile?.uid,
        myName: myProfile?.display_name,
        threadKind: activeThread?.kind,
        unreadWatermarkTs,
        unreadCount: unreadDividerCount,
        extraUnreadIds: liveUnreadMentionIds,
        visitedIds: visitedMentionIds,
      }),
    [
      visibleMessages,
      myProfile?.uid,
      myProfile?.display_name,
      activeThread?.kind,
      unreadWatermarkTs,
      unreadDividerCount,
      liveUnreadMentionIds,
      visitedMentionIds,
    ],
  );

  const updateFloatingDateFromScroll = useCallback((el: HTMLDivElement) => {
    const contentTopOffset = messagesContentRef.current?.offsetTop ?? 0;
    const relScrollTop = Math.max(0, el.scrollTop - contentTopOffset + 16);
    const picked = virtualTimelineRef.current?.getFirstVisibleMeta(relScrollTop);
    let key = picked?.dayKeyStr ?? "";
    let ts = picked?.firstMsgTs ?? 0;

    if (!key || ts <= 0) {
      const content = messagesContentRef.current;
      if (!content) return;
      const anchors = content.querySelectorAll<HTMLElement>("[data-date-anchor]");
      if (anchors.length === 0) {
        floatingDatePillRef.current?.update("", 0, false);
        return;
      }
      const containerTop = el.getBoundingClientRect().top;
      let activeAnchor: HTMLElement | null = null;
      for (const node of anchors) {
        if (node.getBoundingClientRect().top <= containerTop + 16) {
          activeAnchor = node;
        } else {
          break;
        }
      }
      const fallback = activeAnchor ?? anchors[0];
      key = fallback.dataset.dateAnchor || "";
      ts = Number(fallback.dataset.dateTs || "0");
    }

    const scrolledEnough = el.scrollHeight - el.clientHeight > 120;
    floatingDatePillRef.current?.update(key, ts, scrolledEnough);
  }, []);

  const openDatePickerForTs = useCallback(
    (ts?: number) => {
      const refTs =
        ts ||
        floatingDatePillRef.current?.getCurrentTs() ||
        availableMessageDays[availableMessageDays.length - 1]?.ts ||
        Date.now();
      setDatePickerValue(formatLocalInputDate(refTs));
      setDatePickerOpen((prev) => !prev);
    },
    [availableMessageDays],
  );

  const handleCloseDatePicker = useCallback(() => {
    setDatePickerOpen(false);
  }, []);

  const handleJumpToDate = useCallback(
    async (yyyyMmDd: string) => {
      if (!selectedId || !yyyyMmDd.trim() || dateJumpBusy) return;
      const inLoaded = findMessageForLocalDate(visibleMessages, yyyyMmDd, false);
      if (inLoaded) {
        setDatePickerOpen(false);
        floatingDatePillRef.current?.hide();
        void jumpToMsg(inLoaded.msg_id);
        return;
      }
      const startMs = parseLocalDateToStartMs(yyyyMmDd);
      if (startMs === null) return;
      setDateJumpBusy(true);
      try {
        const around = await bridge.loadMessagesAround(selectedId, startMs + 12 * 3600 * 1000);
        if (selectedIdRef.current !== selectedId) return;
        const cleanLoaded = dedupeOptimisticPollMessages(around.messages);
        if (cleanLoaded.length === 0) {
          showError(t("jumpToDateNotFound"));
          return;
        }
        stickToBottomRef.current = false;
        setMessages(
          mergeOutboxIntoMessages(selectedId, cleanLoaded, outboxByThreadRef.current),
        );
        setHasMoreHistory(Boolean(around.has_more));
        setHasNewerHistory(Boolean(around.has_newer));
        if (around.has_newer) setShowScrollDown(true);
        const target = findMessageForLocalDate(cleanLoaded, yyyyMmDd, true) ?? cleanLoaded[0];
        setDatePickerOpen(false);
        floatingDatePillRef.current?.hide();
        if (target) {
          window.setTimeout(() => void jumpToMsg(target.msg_id), 60);
        }
      } catch (err) {
        showError(err);
      } finally {
        setDateJumpBusy(false);
      }
    },
    [selectedId, dateJumpBusy, visibleMessages, jumpToMsg, showError, t],
  );

  const handleJumpToNextUnreadMention = useCallback(() => {
    const nextId = unreadMentionIds[0];
    if (!nextId) return;
    setVisitedMentionIds((prev) => {
      if (prev.has(nextId)) return prev;
      const next = new Set(prev);
      next.add(nextId);
      return next;
    });
    void jumpToMsg(nextId);
  }, [unreadMentionIds, jumpToMsg]);

  useEffect(() => {
    if (!datePickerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDatePickerOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [datePickerOpen]);

  const archivedThreads = useMemo(
    () => threads.filter((t) => Boolean(t.is_archived) && !t.is_hidden).sort(compareThreads),
    [threads],
  );

  const archivedUnread = useMemo(
    () =>
      archivedThreads.reduce(
        (acc, t) => acc + (isThreadCurrentlyMuted(t, muteTickNow) ? 0 : t.unread_count),
        0,
      ),
    [archivedThreads, muteTickNow],
  );

  const visibleBuiltInFolders = useMemo(
    () => FOLDERS.filter((item) => item.id === "priority" || !hiddenBuiltInFolders.includes(item.id)),
    [hiddenBuiltInFolders],
  );

  const handleToggleBuiltInFolder = useCallback(
    (id: BuiltInRailFolderId) => {
      setHiddenBuiltInFolders((prev) => {
        const exists = prev.includes(id);
        const next = exists ? prev.filter((x) => x !== id) : [...prev, id];
        try {
          localStorage.setItem("litechat.hiddenBuiltInFolders", JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
        return next;
      });
      if (folderRef.current === id) {
        setFolder("priority");
      }
    },
    [],
  );

  const handleUpdatePasscode = useCallback((next: PasscodeConfig) => {
    savePasscodeConfig(next);
    setPasscodeCfg(next);
    if (!next.enabled) {
      setIsLocked(false);
    }
  }, []);

  const embeddedWebApps = useMemo(
    () => webAppsCfg.items.filter((x) => x.openMode === "embedded"),
    [webAppsCfg.items],
  );

  const activeWebApp = useMemo(
    () =>
      webAppsCfg.enabled && activeWebAppId
        ? webAppsCfg.items.find(
            (x) => x.id === activeWebAppId && x.openMode === "embedded",
          ) ?? null
        : null,
    [webAppsCfg, activeWebAppId],
  );
  hasActiveWebAppRef.current = Boolean(activeWebApp);

  const webAppHubVisible = Boolean(webAppHubOpen);
  const miniAppFullVisible = Boolean(miniAppSidePanelOpen && miniAppFullMode);

  const handleRailFolderClick = useCallback(
    (targetFolderKey: string) => {
      const overlayOpen = Boolean(
        activeWebApp || webAppHubVisible || miniAppFullVisible || aiChatOpen || contactsOpen,
      );
      const res = resolveAppRailFolderClick({
        targetFolderKey,
        currentFolderKey: folder,
        overlayOpen,
        currentUnreadOnly: folderUnreadOnly,
      });
      leaveWebApps();
      if (aiChatOpen) setAiChatOpen(false);
      if (contactsOpen) setContactsOpen(false);
      prevFolderKeyRef.current = res.nextFolderKey;
      setFolder(res.nextFolderKey);
      setFolderUnreadOnly(res.nextUnreadOnly);
      setUnreadFilterPreservedId(null);
      if (res.shouldScrollToTop) {
        sidebarListRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      }
    },
    [
      activeWebApp,
      webAppHubVisible,
      miniAppFullVisible,
      aiChatOpen,
      contactsOpen,
      folder,
      folderUnreadOnly,
      leaveWebApps,
    ],
  );

  const chatStageVisible = Boolean(
    authed &&
      selectedId &&
      hasActiveThread &&
      !aiChatOpen &&
      !contactsOpen &&
      !activeWebApp &&
      !webAppHubOpen &&
      !miniAppFullVisible &&
      chatPaneVisible,
  );
  chatStageVisibleRef.current = chatStageVisible;

  useEffect(() => {
    if (!chatStageVisible) return;
    const contentEl = messagesContentRef.current;
    if (!contentEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        snapScrollToBottom();
      }
    });
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [chatStageVisible, selectedId, snapScrollToBottom]);

  const prevChatStageVisibleRef = useRef(chatStageVisible);
  useLayoutEffect(() => {
    const wasVisible = prevChatStageVisibleRef.current;
    prevChatStageVisibleRef.current = chatStageVisible;
    if (wasVisible || !chatStageVisible || !selectedId) return;

    restoringChatStageScrollRef.current = true;
    const targetTid = selectedId;
    const applyRestore = () => {
      if (!chatStageVisibleRef.current || selectedIdRef.current !== targetTid) return;
      const el = scrollContainerRef.current;
      if (!el) return;
      const saved = savedThreadScrollRef.current.get(targetTid);
      if (stickToBottomRef.current || !saved || saved.atBottom) {
        stickToBottomRef.current = true;
        snapScrollToBottom();
        setShowScrollDown(false);
        setUnreadBelow(0);
      } else {
        lastProgrammaticScrollAtRef.current = performance.now();
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - saved.distFromBottom);
        const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        setShowScrollDown(distFromBottom > 220 || hasNewerHistoryRef.current);
      }
    };

    applyRestore();
    let raf1 = 0;
    let raf2 = 0;
    const settleTimer = window.setTimeout(() => {
      applyRestore();
      restoringChatStageScrollRef.current = false;
    }, 120);
    raf1 = window.requestAnimationFrame(() => {
      applyRestore();
      raf2 = window.requestAnimationFrame(() => {
        applyRestore();
      });
    });
    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      window.clearTimeout(settleTimer);
      restoringChatStageScrollRef.current = false;
    };
  }, [chatStageVisible, selectedId, snapScrollToBottom]);

  const phoneSyncLockedRef = useRef(effectiveLocked);
  phoneSyncLockedRef.current = effectiveLocked;

  useEffect(() => {
    if (!authed) return;
    let active = true;
    let unlistenSync: (() => void) | null = null;
    let unlistenRelink: (() => void) | null = null;

    const applyStatus = (st: PhoneSyncStatusDto) => {
      if (!active) return;
      setPhoneSyncStatus(st);
      if (st.active) {
        setPhoneSyncSawActive(true);
        setPhoneSyncPillDismissedKey(null);
      } else if (
        st.has_temp_key &&
        phoneSyncTempKeyPromptedUidRef.current !== "prompted" &&
        !phoneSyncLockedRef.current
      ) {
        phoneSyncTempKeyPromptedUidRef.current = "prompted";
        setPhoneSyncPostLoginBanner(true);
        setPhoneSyncModalOpen(true);
      }
    };

    void bridge
      .phoneSyncGetStatus()
      .then((st) => applyStatus(st))
      .catch(() => {});

    void bridge
      .onPhoneSyncStatus((st) => applyStatus(st))
      .then((unsub) => {
        if (active) {
          unlistenSync = unsub;
        } else {
          unsub();
        }
      })
      .catch(() => {});

    void bridge
      .onPhoneRelinkProgress((prog) => {
        if (active) {
          setPhoneRelinkProgress(prog);
        }
      })
      .then((unsub) => {
        if (active) {
          unlistenRelink = unsub;
        } else {
          unsub();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unlistenSync?.();
      unlistenRelink?.();
    };
  }, [authed]);

  const webappSuspended = Boolean(
    effectiveLocked ||
      rtfComposerModalOpen ||
      navDrawerOpen ||
      Boolean(miniAppPermModal) ||
      Boolean(miniAppPostSummaryReq) ||
      Boolean(pendingAiMiniAppBuild) ||
      miniAppQuickBuilderCtx.open ||
      settingsOpen ||
      mediaHubOpen ||
      phoneSyncModalOpen ||
      folderModalOpen ||
      quickMessagesModalOpen ||
      stickerStoreOpen ||
      quickSearchOpen ||
      findUserOpen ||
      friendRequestsOpen ||
      Boolean(leaveGroupTarget) ||
      Boolean(deleteThreadTarget) ||
      Boolean(deleteForEveryoneTarget) ||
      translateModalOpen ||
      updateModalOpen ||
      profileUid ||
      threadMenu ||
      folderMenu ||
      lightboxState ||
      forwardMessages.length > 0 ||
    Boolean(forwardCaptureAttachment) ||
      createGroupOpen ||
      joinGroupLinkOpen ||
      addMembersOpen ||
      createReminderOpen ||
      sendContactCardOpen ||
      createPollOpen ||
      scheduledModalOpen ||
      screenshotEditor ||
      Boolean(completedDownload) ||
      activeDownloads.length > 0 ||
      showVideoOverlay ||
      activeCallDevicesOpen ||
      callState.phase === "incoming_ringing",
  );

  useEffect(() => {
    if (
      layout.mode === "single" &&
      mobilePane === "chat" &&
      !activeThread &&
      !aiChatOpen &&
      !activeWebApp &&
      !webAppHubOpen &&
      !miniAppFullVisible
    ) {
      setMobilePane("list");
    }
  }, [
    layout.mode,
    mobilePane,
    activeThread,
    aiChatOpen,
    activeWebApp,
    webAppHubOpen,
    miniAppFullVisible,
  ]);

  useEffect(() => {
    if (!activeWebApp) {
      void bridge.webappHideAll();
    }
  }, [activeWebApp]);

  const prevChatObscuredRef = useRef<boolean>(
    Boolean(
      isLocked ||
        activeWebApp ||
        webAppHubOpen ||
        miniAppFullVisible ||
        aiChatOpen ||
        !chatPaneVisible,
    ),
  );
  useEffect(() => {
    const obscured = Boolean(
      isLocked ||
        activeWebApp ||
        webAppHubOpen ||
        miniAppFullVisible ||
        aiChatOpen ||
        !chatPaneVisible,
    );
    const wasObscured = prevChatObscuredRef.current;
    prevChatObscuredRef.current = obscured;

    if (!authed || !selectedId || obscured) {
      if (!isPopoutMode) void bridge.setActiveThread(null);
      return;
    }

    if (!wasObscured) return;

    const activeThreadUnread =
      threadsRef.current.find((t) => t.id === selectedId)?.unread_count ?? 0;
    if (pendingMarkReadRef.current !== selectedId && activeThreadUnread === 0) {
      if (!isPopoutMode) void bridge.setActiveThread(selectedId);
      return;
    }

    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        tryAutoMarkReadActiveThread();
      });
    });
    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [
    authed,
    selectedId,
    isLocked,
    activeWebApp,
    webAppHubOpen,
    miniAppFullVisible,
    aiChatOpen,
    chatPaneVisible,
    tryAutoMarkReadActiveThread,
  ]);

  const handleWebAppsCfgChange = useCallback(
    (next: WebAppsConfig) => {
      const prevMap = new Map(webAppsCfg.items.map((x) => [x.id, x]));
      const nextMap = new Map(next.items.map((x) => [x.id, x]));
      const removedIds: string[] = [];
      for (const [id, prevItem] of prevMap) {
        const nextItem = nextMap.get(id);
        if (!nextItem) {
          removedIds.push(id);
          void bridge.webappClose(id);
        } else if (nextItem.url !== prevItem.url || nextItem.openMode !== prevItem.openMode) {
          void bridge.webappClose(id);
        }
      }
      if (removedIds.length > 0) {
        for (const removedId of removedIds) {
          void bridge
            .listWebAppAccounts(removedId)
            .then((accounts) =>
              Promise.allSettled(
                accounts.map((acc) => bridge.deleteWebAppAccount(acc.id)),
              ),
            )
            .catch(() => undefined);
        }
      }
      const nextActiveItem = activeWebAppId ? nextMap.get(activeWebAppId) : undefined;
      if (!next.enabled) {
        setActiveWebAppId(null);
        setLastOpenedWebAppId(null);
        void bridge.webappHideAll();
      } else {
        if (
          activeWebAppId &&
          (!nextActiveItem || nextActiveItem.openMode !== "embedded")
        ) {
          setActiveWebAppId(null);
          void bridge.webappHideAll();
        }
        setLastOpenedWebAppId((prev) => {
          if (!prev) return null;
          const nextLastItem = nextMap.get(prev);
          const prevLastItem = prevMap.get(prev);
          if (
            !nextLastItem ||
            nextLastItem.openMode !== "embedded" ||
            (prevLastItem && nextLastItem.url !== prevLastItem.url)
          ) {
            return null;
          }
          return prev;
        });
      }
      saveWebAppsConfig(next);
      setWebAppsCfg(next);
    },
    [webAppsCfg, activeWebAppId],
  );

  const handleActivateWebApp = useCallback(
    (item: WebAppItem) => {
      if (item.openMode === "external") {
        void bridge.openExternalUrl(item.url).catch(showError);
        return;
      }
      setAiChatOpen(false);
      setContactsOpen(false);
      setWebAppHubOpen(false);
      setMiniAppFullMode(false);
      setActiveWebAppId(item.id);
      setLastOpenedWebAppId(item.id);
      if (layout.mode === "single") setMobilePane("chat");
    },
    [layout.mode, showError],
  );

  // ==================== Teza Mini Apps Loaders & Handlers ====================

  const refreshMiniApps = useCallback(async () => {
    setMiniAppsLoading(true);
    try {
      const list = await bridge.miniappListInstalled();
      setMiniApps(Array.isArray(list) ? list : []);
    } catch (err) {
      showError(err);
    } finally {
      setMiniAppsLoading(false);
    }
  }, [showError]);

  const refreshGroupMiniApps = useCallback(async (groupId: string) => {
    const gid = groupId.trim();
    if (!gid) {
      setGroupMiniAppOverview(null);
      return;
    }
    setGroupMiniAppsLoading(true);
    try {
      const overview = await bridge.miniappGroupList(gid);
      if (selectedIdRef.current === gid) {
        setGroupMiniAppOverview(overview);
      }
    } catch {
      if (selectedIdRef.current === gid) {
        setGroupMiniAppOverview(null);
      }
    } finally {
      setGroupMiniAppsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authed) return;
    void refreshMiniApps();
  }, [authed, refreshMiniApps]);

  useEffect(() => {
    if (!authed || !activeThread || activeThread.kind !== "group") {
      setGroupMiniAppOverview(null);
      return;
    }
    void refreshGroupMiniApps(activeThread.id);
  }, [authed, activeThread?.id, activeThread?.kind, refreshGroupMiniApps]);

  const activeGroupApprovedMiniApps = useMemo(() => {
    if (!activeThread || activeThread.kind !== "group") return [];
    if (!groupMiniAppOverview || groupMiniAppOverview.group_id !== activeThread.id) return [];
    return partitionGroupBindings(groupMiniAppOverview.bindings).active;
  }, [activeThread, groupMiniAppOverview]);

  const loadPermissionsForActiveSession = useCallback(
    async (appId: string, threadId?: string | null) => {
      try {
        const list = await bridge.miniappListPermissions(appId, threadId ?? null);
        setActiveMiniAppPermissions(Array.isArray(list) ? list : []);
      } catch {
        setActiveMiniAppPermissions([]);
      }
    },
    [],
  );

  const launchMiniAppSessionNow = useCallback(
    async (opts: {
      appId: string;
      mode?: "side-panel" | "full";
      groupId?: string | null;
      draftId?: string | null;
      sandboxPreview?: boolean;
    }) => {
      const targetTid = selectedIdRef.current || null;
      const openFull = opts.mode === "full";
      setActiveWebAppId(null);
      setWebAppHubOpen(false);
      setAiChatOpen(false);
      setContactsOpen(false);
      setMiniAppSidePanelOpen(true);
      setMiniAppFullMode(openFull);
      if (!openFull && layout.autoCompactDrawer) {
        setDrawerOpen(false);
      }
      setMiniAppSessionLoading(true);
      setMiniAppSessionError(null);

      const prev = activeMiniAppSessionRef.current;
      if (prev) {
        void bridge.miniappCloseSession(prev.session_id).catch(() => undefined);
      }
      try {
        const session = await bridge.miniappOpenSession({
          appId: opts.appId,
          threadId: targetTid,
          groupId: opts.groupId ?? null,
          draftId: opts.draftId ?? null,
          sandboxPreview: Boolean(opts.sandboxPreview),
        });
        setActiveMiniAppSession(session);
        void loadPermissionsForActiveSession(session.app_id, targetTid);
      } catch (err) {
        setActiveMiniAppSession(null);
        setMiniAppSessionError(err instanceof Error ? err.message : String(err));
      } finally {
        setMiniAppSessionLoading(false);
      }
    },
    [layout.autoCompactDrawer, loadPermissionsForActiveSession],
  );

  const openMiniAppWithPermissionCheck = useCallback(
    async (opts: {
      appId: string;
      mode?: "side-panel" | "full";
      groupId?: string | null;
      draftId?: string | null;
      sandboxPreview?: boolean;
      manifestHint?: MiniAppManifestDto;
      sha256Hint?: string;
    }) => {
      const targetTid = selectedIdRef.current || null;
      const installed = miniAppsRef.current.find((a) => a.app_id === opts.appId);
      const groupBinding = groupMiniAppOverviewRef.current?.bindings.find(
        (b) => b.app_id === opts.appId,
      );
      const manifest = opts.manifestHint ?? groupBinding?.manifest ?? installed?.manifest;
      const sha256 = opts.sha256Hint ?? groupBinding?.sha256 ?? installed?.sha256;

      if (manifest && !opts.sandboxPreview) {
        try {
          const existing = await bridge.miniappListPermissions(manifest.id, targetTid);
          const missing = getMissingSensitivePermissions(manifest, existing, targetTid);
          if (missing.length > 0) {
            const targetThread = targetTid
              ? threadsRef.current.find((th) => th.id === targetTid)
              : null;
            setMiniAppPermModal({
              manifest,
              requestedPermissions: missing,
              sha256,
              threadId: targetTid,
              threadTitle: targetThread?.title ?? null,
              onResolved: (allowed) => {
                if (allowed) {
                  void launchMiniAppSessionNow(opts);
                } else {
                  setForwardedToMiniApp((prev) =>
                    prev && prev.targetAppId === opts.appId ? null : prev,
                  );
                }
              },
            });
            return;
          }
        } catch {
          // Proceed to launch and let Rust Permission Gate enforce strictly
        }
      }

      await launchMiniAppSessionNow(opts);
    },
    [launchMiniAppSessionNow],
  );

  const handleCloseMiniAppSidePanel = useCallback(() => {
    const prev = activeMiniAppSessionRef.current;
    if (prev) {
      void bridge.miniappCloseSession(prev.session_id).catch(() => undefined);
    }
    setActiveMiniAppSession(null);
    setMiniAppSessionError(null);
    setMiniAppFullMode(false);
    setMiniAppSidePanelOpen(false);
    setForwardedToMiniApp(null);
  }, []);

  useEffect(() => {
    if (!miniAppSidePanelOpen || miniAppFullMode || !layout.autoCompactDrawer || effectiveLocked) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isImeComposingEvent(e)) return;
      if (hasBlockingOverlayRef.current || document.querySelector("[data-teza-floating-popup]")) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      handleCloseMiniAppSidePanel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    miniAppSidePanelOpen,
    miniAppFullMode,
    layout.autoCompactDrawer,
    effectiveLocked,
    handleCloseMiniAppSidePanel,
  ]);

  const handleForwardedMiniAppConsumed = useCallback((seq: number) => {
    setForwardedToMiniApp((prev) => (prev && prev.seq === seq ? null : prev));
  }, []);

  // Strictly isolate group-scoped Mini Apps to the group they belong to:
  // switching to another group or a 1-1 chat automatically closes the previous group's session.
  // For personal Mini Apps that remain open across thread switches, refresh per-thread permissions.
  useEffect(() => {
    if (shouldCloseMiniAppSessionOnThreadChange(activeMiniAppSessionRef.current, activeThread)) {
      handleCloseMiniAppSidePanel();
      return;
    }
    const cur = activeMiniAppSessionRef.current;
    if (cur && activeThread?.id) {
      void loadPermissionsForActiveSession(cur.app_id, activeThread.id);
    }
  }, [
    activeThread?.id,
    activeThread?.kind,
    handleCloseMiniAppSidePanel,
    loadPermissionsForActiveSession,
  ]);

  const handleReloadMiniAppSession = useCallback(() => {
    const cur = activeMiniAppSessionRef.current;
    if (!cur) return;
    void launchMiniAppSessionNow({
      appId: cur.app_id,
      mode: miniAppFullMode ? "full" : "side-panel",
      groupId: cur.group_id ?? null,
      draftId: cur.draft_id ?? null,
      sandboxPreview: cur.is_sandbox_preview,
    });
  }, [launchMiniAppSessionNow, miniAppFullMode]);

  const handleSetMiniAppPermission = useCallback(
    async (
      appId: string,
      permission: string,
      decision: MiniAppPermissionDecision,
      threadId?: string | null,
    ) => {
      try {
        await bridge.miniappSetPermission(appId, permission, decision, threadId ?? null);
        await loadPermissionsForActiveSession(appId, selectedIdRef.current);
      } catch (err) {
        showError(err);
      }
    },
    [loadPermissionsForActiveSession, showError],
  );

  const handleMiniAppPermissionRequired = useCallback((permission: string) => {
    const cur = activeMiniAppSessionRef.current;
    if (!cur) return;
    const tid = selectedIdRef.current || null;
    const targetThread = tid ? threadsRef.current.find((th) => th.id === tid) : null;
    setMiniAppPermModal({
      manifest: cur.manifest,
      requestedPermissions: [permission],
      threadId: tid,
      threadTitle: targetThread?.title ?? null,
    });
  }, []);

  const handleResolveMiniAppPermModal = useCallback(
    async (decision: MiniAppPermissionDecision, scopeThread: boolean) => {
      if (!miniAppPermModal || miniAppPermModalBusy) return;
      setMiniAppPermModalBusy(true);
      const currentModal = miniAppPermModal;
      try {
        const tid = scopeThread ? currentModal.threadId ?? null : null;
        for (const perm of currentModal.requestedPermissions) {
          await bridge.miniappSetPermission(currentModal.manifest.id, perm, decision, tid);
        }
        if (activeMiniAppSessionRef.current?.app_id === currentModal.manifest.id) {
          await loadPermissionsForActiveSession(
            currentModal.manifest.id,
            selectedIdRef.current,
          );
        }
        setMiniAppPermModal(null);
        currentModal.onResolved?.(decision === "allow");
      } catch (err) {
        showError(err);
      } finally {
        setMiniAppPermModalBusy(false);
      }
    },
    [miniAppPermModal, miniAppPermModalBusy, loadPermissionsForActiveSession, showError],
  );

  const handleForwardMessageToMiniApp = useCallback(
    (msg: MessageDto) => {
      const curSession = activeMiniAppSessionRef.current;
      const activeAcceptsForward = Boolean(
        miniAppSidePanelOpen &&
          curSession &&
          isMiniAppPermissionDeclared(curSession.manifest, "messages:selection"),
      );

      let targetAppId: string | null = activeAcceptsForward ? curSession?.app_id ?? null : null;
      let targetGroupId: string | null = activeAcceptsForward ? curSession?.group_id ?? null : null;
      if (!targetAppId) {
        const preferred =
          miniAppsRef.current.find(
            (a) =>
              a.enabled &&
              a.app_id === "vn.teza.thread-notes" &&
              isMiniAppPermissionDeclared(a.manifest, "messages:selection"),
          ) ??
          miniAppsRef.current.find(
            (a) =>
              a.enabled &&
              a.scope !== "group" &&
              isMiniAppPermissionDeclared(a.manifest, "messages:selection"),
          ) ??
          miniAppsRef.current.find(
            (a) => a.enabled && isMiniAppPermissionDeclared(a.manifest, "messages:selection"),
          );
        if (!preferred) {
          showSocialNotice(tRef.current("miniAppNoForwardTargetNotice"), "warn");
          return;
        }
        targetAppId = preferred.app_id;
        targetGroupId = null;
        void openMiniAppWithPermissionCheck({
          appId: preferred.app_id,
          mode: "side-panel",
          manifestHint: preferred.manifest,
          sha256Hint: preferred.sha256,
        });
      }

      const seq = ++forwardedMiniAppSeqRef.current;
      setForwardedToMiniApp({
        seq,
        targetAppId,
        targetGroupId,
        message: {
          msg_id: msg.msg_id,
          thread_id: msg.thread_id,
          sender_id: msg.sender_id,
          sender_name: msg.sender_name,
          text: msg.text,
          ts: msg.ts,
          msg_type: msg.msg_type,
          attachment_name: msg.attachment_name,
        },
      });
      showSocialNotice(tRef.current("miniAppMessageForwardedToast"), "info");
    },
    [miniAppSidePanelOpen, openMiniAppWithPermissionCheck, showSocialNotice],
  );

  const handlePinMessageToBulletinBoard = useCallback(
    (msg: MessageDto) => {
      const targetAppId = "vn.teza.bulletin-board";
      const curSession = activeMiniAppSessionRef.current;
      const normalizeGroupId = (raw?: string | null): string => {
        const s = (raw || "").trim();
        if (!s) return "";
        if (s.startsWith("group_")) return s.slice(6);
        if (/^g\d+$/i.test(s)) return s.slice(1);
        return s;
      };
      const targetThread =
        threadsRef.current.find((th) => th.id === msg.thread_id) ??
        (selectedIdRef.current
          ? threadsRef.current.find((th) => th.id === selectedIdRef.current)
          : null);
      const approvedGroupBinding =
        targetThread?.kind === "group"
          ? groupMiniAppOverviewRef.current?.bindings.find(
              (b) => b.app_id === targetAppId && b.status === "approved",
            )
          : undefined;
      const curGroupNorm = normalizeGroupId(curSession?.group_id);
      const msgThreadNorm = normalizeGroupId(msg.thread_id);
      const sameBulletinContext =
        targetThread?.kind === "group" && approvedGroupBinding
          ? Boolean(curGroupNorm && msgThreadNorm && curGroupNorm === msgThreadNorm)
          : !curGroupNorm ||
            (targetThread?.kind === "group" &&
              Boolean(msgThreadNorm) &&
              curGroupNorm === msgThreadNorm);
      const alreadyOpenBulletin = Boolean(
        miniAppSidePanelOpen &&
          curSession &&
          curSession.app_id === targetAppId &&
          sameBulletinContext,
      );

      let targetGroupId: string | null = alreadyOpenBulletin ? curSession?.group_id ?? null : null;
      if (!alreadyOpenBulletin) {
        const installed = miniAppsRef.current.find((a) => a.app_id === targetAppId);
        targetGroupId = approvedGroupBinding ? targetThread?.id ?? null : null;
        void openMiniAppWithPermissionCheck({
          appId: targetAppId,
          mode: "side-panel",
          groupId: targetGroupId,
          manifestHint: approvedGroupBinding?.manifest ?? installed?.manifest,
          sha256Hint: approvedGroupBinding?.sha256 ?? installed?.sha256,
        });
      }

      const seq = ++forwardedMiniAppSeqRef.current;
      setForwardedToMiniApp({
        seq,
        targetAppId,
        targetGroupId,
        message: {
          msg_id: msg.msg_id,
          thread_id: msg.thread_id,
          sender_id: msg.sender_id,
          sender_name: msg.sender_name,
          text: msg.text,
          ts: msg.ts,
          // Context-menu "Ghim vào Bảng tin Teza" ALWAYS defaults to a private personal pin
          // so it never silently broadcasts to the group even if the side panel was open on the group tab.
          msg_type: "teza_bulletin_pin_personal",
          attachment_name: msg.attachment_name,
        },
      });
    },
    [miniAppSidePanelOpen, openMiniAppWithPermissionCheck],
  );

  const handleOpenMiniAppFromCard = useCallback(
    (req: {
      appId: string;
      threadId: string;
      focusRecordId?: string;
      openComments?: boolean;
    }) => {
      const targetThread =
        threadsRef.current.find((th) => th.id === req.threadId) ??
        (selectedIdRef.current
          ? threadsRef.current.find((th) => th.id === selectedIdRef.current)
          : null);
      const groupId = targetThread?.kind === "group" ? targetThread.id : null;
      const curSession = activeMiniAppSessionRef.current;
      const alreadyOpenSameApp = Boolean(
        miniAppSidePanelOpen &&
          curSession &&
          curSession.app_id === req.appId &&
          (curSession.group_id ?? null) === groupId,
      );

      if (!alreadyOpenSameApp) {
        const installed = miniAppsRef.current.find((a) => a.app_id === req.appId);
        const groupBinding = groupMiniAppOverviewRef.current?.bindings.find(
          (b) => b.app_id === req.appId,
        );
        void openMiniAppWithPermissionCheck({
          appId: req.appId,
          mode: "side-panel",
          groupId,
          manifestHint: groupBinding?.manifest ?? installed?.manifest,
          sha256Hint: groupBinding?.sha256 ?? installed?.sha256,
        });
      }

      if (req.focusRecordId) {
        const seq = ++forwardedMiniAppSeqRef.current;
        setForwardedToMiniApp({
          seq,
          targetAppId: req.appId,
          targetGroupId: groupId,
          message: {
            msg_id: req.focusRecordId,
            thread_id: req.threadId,
            sender_id: "",
            sender_name: "",
            text: req.openComments ? "comments" : "post",
            ts: Date.now(),
            msg_type: "teza_bulletin_open",
            attachment_name: null,
          },
        });
      }
    },
    [miniAppSidePanelOpen, openMiniAppWithPermissionCheck],
  );

  const handleInstallLocalMiniApp = useCallback(async () => {
    try {
      const installed = await bridge.miniappInstallLocal(null);
      if (!installed) return;
      await refreshMiniApps();
      showSocialNotice(
        tRef.current("miniAppInstalledToast", { name: installed.manifest.name }),
        "info",
      );
    } catch (err) {
      showError(err);
    }
  }, [refreshMiniApps, showError, showSocialNotice]);

  const handleExportSkillMd = useCallback(async () => {
    try {
      const saved = await bridge.miniappExportSkillMd(null);
      if (!saved) return;
      showSocialNotice(
        tRef.current("miniAppSkillExportedToast", { path: saved.path || saved.file_name }),
        "info",
      );
    } catch (err) {
      showError(err);
    }
  }, [showError, showSocialNotice]);

  const handleToggleMiniAppEnabled = useCallback(
    async (appId: string, enabled: boolean) => {
      try {
        await bridge.miniappSetEnabled(appId, enabled);
        await refreshMiniApps();
        if (!enabled && activeMiniAppSessionRef.current?.app_id === appId) {
          handleCloseMiniAppSidePanel();
        }
      } catch (err) {
        showError(err);
      }
    },
    [handleCloseMiniAppSidePanel, refreshMiniApps, showError],
  );

  const handleUninstallMiniApp = useCallback(
    async (appId: string) => {
      try {
        const removed = await bridge.miniappUninstall(appId);
        if (removed) {
          if (activeMiniAppSessionRef.current?.app_id === appId) {
            handleCloseMiniAppSidePanel();
          }
          await refreshMiniApps();
        }
      } catch (err) {
        showError(err);
      }
    },
    [handleCloseMiniAppSidePanel, refreshMiniApps, showError],
  );

  const handleSetGroupMiniAppDriver = useCallback(
    async (
      groupId: string,
      driverKind: MiniAppGroupDriverKind,
      sharedFolderPath: string,
      hubUrl: string,
    ) => {
      await bridge.miniappGroupSetDriver(groupId, driverKind, sharedFolderPath, hubUrl);
      await refreshGroupMiniApps(groupId);
    },
    [refreshGroupMiniApps],
  );

  const handleSubmitGroupMiniAppLocal = useCallback(
    async (groupId: string) => {
      const binding = await bridge.miniappGroupSubmitLocal(groupId, null);
      if (binding) {
        await refreshGroupMiniApps(groupId);
      }
    },
    [refreshGroupMiniApps],
  );

  const handleInstallGroupBuiltinMiniApp = useCallback(
    async (groupId: string, appId = "vn.teza.overtime-register") => {
      const binding = await bridge.miniappGroupInstallBuiltin(groupId, appId);
      await refreshGroupMiniApps(groupId);
      return binding;
    },
    [refreshGroupMiniApps],
  );

  const handleActivateGroupBuiltinFromHub = useCallback(
    async (groupId: string, appId: string) => {
      try {
        const binding = await handleInstallGroupBuiltinMiniApp(groupId, appId);
        const targetGroup = threadsRef.current.find((th) => th.id === groupId);
        const appName =
          binding.manifest?.name ||
          miniAppsRef.current.find((m) => m.app_id === appId)?.manifest.name ||
          appId;
        if (binding.status === "approved") {
          setSelectedId(groupId);
          setWebAppHubOpen(false);
          setActiveWebAppId(null);
          showSocialNotice(
            tRef.current("miniAppGroupActivatedToast", {
              name: appName,
              group: targetGroup?.title || groupId,
            }),
            "info",
          );
          await openMiniAppWithPermissionCheck({
            appId: binding.app_id,
            mode: "side-panel",
            groupId: binding.group_id,
            manifestHint: binding.manifest,
            sha256Hint: binding.sha256,
          });
        } else {
          showSocialNotice(
            tRef.current("miniAppGroupPendingSubmittedNotice", { name: appName }),
            "info",
          );
        }
      } catch (err) {
        showError(err);
      }
    },
    [handleInstallGroupBuiltinMiniApp, openMiniAppWithPermissionCheck, showError, showSocialNotice],
  );

  const handleReviewGroupMiniApp = useCallback(
    async (
      groupId: string,
      appId: string,
      version: string,
      expectedSha256: string,
      approve: boolean,
      rejectReason?: string,
    ) => {
      await bridge.miniappGroupReview(
        groupId,
        appId,
        version,
        expectedSha256,
        approve,
        rejectReason ?? "",
      );
      await refreshGroupMiniApps(groupId);
    },
    [refreshGroupMiniApps],
  );

  const handleRemoveGroupMiniApp = useCallback(
    async (groupId: string, appId: string, version: string) => {
      await bridge.miniappGroupRemove(groupId, appId, version);
      if (
        activeMiniAppSessionRef.current?.app_id === appId &&
        activeMiniAppSessionRef.current?.group_id === groupId
      ) {
        handleCloseMiniAppSidePanel();
      }
      await refreshGroupMiniApps(groupId);
    },
    [handleCloseMiniAppSidePanel, refreshGroupMiniApps],
  );

  const openAiMiniAppBuildChat = useCallback(
    (groupId?: string, groupTitle?: string, customPrompt?: string) => {
      const prompt =
        customPrompt ??
        (groupId
          ? tRef.current("miniAppAiQuickPromptGroup", {
              group: groupTitle || groupId,
              groupId,
            })
          : tRef.current("miniAppAiQuickPromptPersonal"));
      const sid = activeAiSessionIdRef.current || "default";
      setAiDraftBySession((prev) => ({
        ...prev,
        [sid]: prompt,
      }));
      leaveWebApps();
      setAiChatOpen(true);
      if (layout.mode === "single") setMobilePane("chat");
    },
    [layout.mode, leaveWebApps],
  );

  const handleQuickBuildMiniAppWithAi = useCallback(
    (groupId?: string, groupTitle?: string, customPrompt?: string) => {
      if (!aiConfigRef.current?.allow_miniapp_builder) {
        setPendingAiMiniAppBuild({ groupId, groupTitle, customPrompt });
        return;
      }
      openAiMiniAppBuildChat(groupId, groupTitle, customPrompt);
    },
    [openAiMiniAppBuildChat],
  );

  const handleForkMiniAppWithAi = useCallback(
    async (opts: {
      appId: string;
      name: string;
      groupId?: string;
      groupTitle?: string;
      version?: string;
    }) => {
      try {
        const forked = await bridge.miniappForkToDraft({
          source_app_id: opts.appId,
          group_id: opts.groupId ?? null,
          version: opts.version ?? null,
        });
        showSocialNotice(
          tRef.current("miniAppForkedToDraftToast", {
            draftId: forked.draftId,
            name: opts.name || forked.manifestName,
          }),
          "success",
        );
        const filesSummary = forked.files.join(", ");
        const prompt = opts.groupId
          ? tRef.current("miniAppAiEditPromptGroup", {
              name: opts.name || forked.manifestName,
              sourceAppId: forked.sourceAppId,
              draftId: forked.draftId,
              manifestId: forked.manifestId,
              version: forked.manifestVersion,
              files: filesSummary,
              group: opts.groupTitle || opts.groupId,
              groupId: opts.groupId,
            })
          : tRef.current("miniAppAiEditPromptPersonal", {
              name: opts.name || forked.manifestName,
              sourceAppId: forked.sourceAppId,
              draftId: forked.draftId,
              manifestId: forked.manifestId,
              version: forked.manifestVersion,
              files: filesSummary,
            });
        handleQuickBuildMiniAppWithAi(opts.groupId, opts.groupTitle, prompt);
      } catch (err) {
        showError(err);
      }
    },
    [handleQuickBuildMiniAppWithAi, showError, showSocialNotice],
  );

  const handleConfirmEnableAiMiniAppBuilder = useCallback(async () => {
    if (!pendingAiMiniAppBuild || enablingMiniAppBuilder) return;
    const target = pendingAiMiniAppBuild;
    setEnablingMiniAppBuilder(true);
    try {
      await handleAiQuickSwitchConfig({ allow_miniapp_builder: true });
      setPendingAiMiniAppBuild(null);
      showSocialNotice(tRef.current("miniAppAiBuilderEnabledToast"), "success");
      openAiMiniAppBuildChat(target.groupId, target.groupTitle, target.customPrompt);
    } catch (err) {
      showError(err);
    } finally {
      setEnablingMiniAppBuilder(false);
    }
  }, [
    enablingMiniAppBuilder,
    handleAiQuickSwitchConfig,
    openAiMiniAppBuildChat,
    pendingAiMiniAppBuild,
    showError,
    showSocialNotice,
  ]);

  useEffect(() => {
    if (!pendingAiMiniAppBuild) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !enablingMiniAppBuilder) {
        e.preventDefault();
        setPendingAiMiniAppBuild(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingAiMiniAppBuild, enablingMiniAppBuilder]);

  const miniAppGroupTargets = useMemo(() => {
    const myUid = myProfile?.uid?.trim() || "";
    return threads
      .filter((th) => th.kind === "group")
      .map((th) => {
        let isAdmin: boolean | null = null;
        if (threadDetails && threadDetails.thread_id === th.id) {
          const perms = computeGroupPermissions(
            myUid,
            threadDetails.creator_id?.trim() || "",
            threadDetails.admin_ids ?? [],
            threadDetails.settings ?? null,
          );
          isAdmin = perms.isLeaderOrDeputy;
        }
        return {
          id: th.id,
          title: th.title || th.id,
          isAdmin,
        };
      });
  }, [threads, threadDetails, myProfile?.uid]);

  const handleProbeGroupAdminRole = useCallback(
    async (groupId: string): Promise<boolean | null> => {
      try {
        const details = await bridge.getThreadDetails(groupId);
        if (!details) return null;
        const myUid = myProfile?.uid?.trim() || "";
        const perms = computeGroupPermissions(
          myUid,
          details.creator_id?.trim() || "",
          details.admin_ids ?? [],
          details.settings ?? null,
        );
        return perms.isLeaderOrDeputy;
      } catch {
        return null;
      }
    },
    [myProfile?.uid],
  );

  const handleStoreAppInstalled = useCallback(
    async (
      result: MiniAppStoreInstallResultDto,
      item: MiniAppStoreCatalogItemDto,
      targetGroupId: string | null,
    ) => {
      await refreshMiniApps();
      if (targetGroupId) {
        if (selectedIdRef.current === targetGroupId) {
          await refreshGroupMiniApps(targetGroupId);
        }
        const isPending = result.group_binding?.status === "pending";
        showSocialNotice(
          isPending
            ? tRef.current("groupMiniAppSubmittedPendingNotice")
            : tRef.current("groupMiniAppActivatedNotice"),
          isPending ? "warn" : "info",
        );
      } else {
        showSocialNotice(
          tRef.current("miniAppInstalledToast", { name: item.name }),
          "info",
        );
      }
    },
    [refreshGroupMiniApps, refreshMiniApps, showSocialNotice],
  );

  const handleQuickBuilderCreated = useCallback(
    async (
      result: MiniAppStoreInstallResultDto,
      meta: { title: string; targetGroupId: string | null },
    ) => {
      await refreshMiniApps();
      if (meta.targetGroupId) {
        if (selectedIdRef.current === meta.targetGroupId) {
          await refreshGroupMiniApps(meta.targetGroupId);
        }
        const isPending = result.group_binding?.status === "pending";
        showSocialNotice(
          isPending
            ? tRef.current("groupMiniAppSubmittedPendingNotice")
            : tRef.current("miniAppBuilderCreatedGroupToast", { name: meta.title }),
          isPending ? "warn" : "info",
        );
      } else {
        showSocialNotice(
          tRef.current("miniAppBuilderCreatedPersonalToast", { name: meta.title }),
          "info",
        );
      }
    },
    [refreshGroupMiniApps, refreshMiniApps, showSocialNotice],
  );

  const handlePostHubChallengeToGroup = useCallback(
    async (groupId: string, challengeMessage: string) => {
      await bridge.sendText(groupId, challengeMessage);
    },
    [],
  );

  const handleConfirmPostSummarySend = useCallback(
    async (finalText: string) => {
      if (!miniAppPostSummaryReq || miniAppPostSummarySending) return;
      const targetTid = miniAppPostSummaryReq.thread_id || selectedIdRef.current;
      if (!targetTid) return;
      setMiniAppPostSummarySending(true);
      try {
        if (miniAppPostSummaryReq.image_data_url) {
          const decoded = decodeBase64DataUrl(miniAppPostSummaryReq.image_data_url);
          if (!decoded || decoded.bytes.byteLength === 0) {
            throw new Error(tRef.current("miniAppPostImageInvalidError"));
          }
          const safeName = sanitizePngFilename(miniAppPostSummaryReq.image_filename);
          let activeClientId = generateStableClientId(
            Date.now() + serverClockOffsetMsRef.current,
          );
          const stagedUploadRef: { stageId: string | null } = { stageId: null };
          try {
            await runAttachmentSendWithAutoRetry(
              (attempt) =>
                bridge.sendRawAttachment(
                  targetTid,
                  safeName,
                  decoded.bytes,
                  finalText,
                  miniAppPostSummaryReq.image_data_url,
                  attempt,
                  undefined,
                  activeClientId,
                  stagedUploadRef,
                ),
              {
                maxRetries: ATTACHMENT_AUTO_RETRY_MAX,
                isRetryable: (err) => isRetryableAttachmentSendError(err),
                onBeforeRetry: (_retryNum, _retryMax, err) => {
                  if (shouldRegenerateAttachmentClientIdOnRetry(err)) {
                    activeClientId = generateStableClientId(
                      Date.now() + serverClockOffsetMsRef.current,
                    );
                  }
                },
              },
            );
          } finally {
            if (stagedUploadRef.stageId) {
              void bridge.abortStagedRawUpload(stagedUploadRef.stageId);
            }
          }
          setMiniAppPostSummaryReq(null);
          showSocialNotice(tRef.current("miniAppPostImageSentToast"), "info");
        } else {
          await bridge.sendText(targetTid, finalText);
          setMiniAppPostSummaryReq(null);
          showSocialNotice(tRef.current("miniAppPostSummarySentToast"), "info");
        }
      } catch (err) {
        showError(err);
      } finally {
        setMiniAppPostSummarySending(false);
      }
    },
    [miniAppPostSummaryReq, miniAppPostSummarySending, showError, showSocialNotice],
  );

  const handleInsertPostSummaryToComposer = useCallback(
    (finalText: string) => {
      if (!miniAppPostSummaryReq) return;
      const targetTid = miniAppPostSummaryReq.thread_id || selectedIdRef.current;
      if (targetTid) {
        const cur = draftsSnapshotRef.current[targetTid] ?? "";
        setDraftForThread(targetTid, mergeComposerInsertText(cur, finalText, "append"));
        setReplyFocusSeq((n) => n + 1);
      }
      setMiniAppPostSummaryReq(null);
      showSocialNotice(tRef.current("miniAppComposerInsertedToast"), "info");
    },
    [miniAppPostSummaryReq, setDraftForThread, showSocialNotice],
  );

  const handleToggleArchive = async (target: ThreadDto, archived: boolean, silent = false) => {
    try {
      await bridge.toggleArchive(target.id, archived);
      setThreads((prev) =>
        prev.map((t) => (t.id === target.id ? { ...t, is_archived: archived } : t)),
      );
      if (!archived && folderRef.current === "archived") {
        const remaining = threadsRef.current.filter(
          (t) => t.id !== target.id && Boolean(t.is_archived) && !t.is_hidden,
        ).length;
        if (remaining === 0) {
          setFolder("priority");
        }
      }
      if (!silent) {
        showSocialNotice(
          tRef.current(archived ? "archiveSuccessToast" : "unarchiveSuccessToast", {
            name: target.title,
          }),
          "info",
          {
            label: tRef.current("undoBtn"),
            onClick: () => void handleToggleArchive(target, !archived, true),
          },
        );
      }
    } catch (err) {
      showError(err);
    }
  };

  const handleToggleLowPriority = async (
    target: ThreadDto,
    lowPriority: boolean,
    silent = false,
  ) => {
    try {
      await bridge.toggleLowPriority(target.id, lowPriority);
      setThreads((prev) =>
        prev.map((t) => (t.id === target.id ? { ...t, is_low_priority: lowPriority } : t)),
      );
      if (!silent) {
        showSocialNotice(
          tRef.current(
            lowPriority ? "movedToLowPriorityToast" : "movedToPriorityToast",
            { name: target.title },
          ),
          "info",
          {
            label: tRef.current("undoBtn"),
            onClick: () => void handleToggleLowPriority(target, !lowPriority, true),
          },
        );
      }
    } catch (err) {
      showError(err);
    }
  };

  const handleToggleHidden = async (target: ThreadDto, hidden: boolean) => {
    try {
      await bridge.toggleHidden(target.id, hidden);
      setThreads((prev) =>
        prev.map((t) => (t.id === target.id ? { ...t, is_hidden: hidden } : t)),
      );
      if (hidden && selectedIdRef.current === target.id) {
        setSelectedId(null);
        setActiveThreadRootId(null);
        setMobilePane("list");
      }
      const notice = hidden
        ? lang === "en"
          ? `Hidden "${target.title}". Reopen via search (name or 4-digit PIN) or the Hidden Chats lock button.`
          : lang === "ko"
            ? `"${target.title}" 대화를 숨겼습니다. 검색창(이름 또는 4자리 PIN)이나 잠금 버튼으로 다시 열 수 있습니다.`
            : `Đã ẩn "${target.title}". Mở lại bằng cách gõ tên/mã PIN 4 số vào ô tìm kiếm hoặc nhấn nút khóa Trò chuyện ẩn.`
        : tRef.current("threadUnhiddenToast", { name: target.title });
      showSocialNotice(notice, "info");
    } catch (err) {
      showError(err);
    }
  };

  const handleRequestHideThread = (target: ThreadDto) => {
    if (target.is_hidden) {
      void handleToggleHidden(target, false);
      return;
    }
    if (!hasHiddenPin) {
      setHiddenPinModal({ mode: "setup", targetThread: target });
      return;
    }
    void handleToggleHidden(target, true);
  };

  const handleRequestOpenHiddenThread = (target: ThreadDto) => {
    if (isHiddenListVisible || !hasHiddenPin) {
      selectAndRevealThread(target.id);
      if (layout.mode === "single") setMobilePane("chat");
      return;
    }
    setHiddenPinModal({ mode: "unlock", targetThread: target });
  };

  const handleLockHiddenChatsAgain = () => {
    setHiddenListUnlocked(false);
    setHiddenPinSearchMatched(false);
    if (isValidHiddenPin(filterText.trim())) {
      setFilterText("");
    }
    const curTid = selectedIdRef.current;
    if (curTid && threadsRef.current.some((t) => t.id === curTid && t.is_hidden)) {
      setSelectedId(null);
      setActiveThreadRootId(null);
      setMobilePane("list");
    }
  };

  const handleSubmitSetupHiddenPin = async (pin: string) => {
    await bridge.setHiddenPin(pin);
    setHasHiddenPin(true);
    const pendingThread = hiddenPinModal?.targetThread;
    if (pendingThread) {
      await handleToggleHidden(pendingThread, true);
    } else {
      showSocialNotice(tRef.current("hiddenPinSavedToast"), "success");
    }
  };

  const handleSubmitChangeHiddenPin = async (currentPin: string, newPin: string) => {
    const ok = await bridge.changeHiddenPin(currentPin, newPin);
    if (ok) {
      setHasHiddenPin(true);
      showSocialNotice(tRef.current("hiddenPinChangedToast"), "success");
    }
    return ok;
  };

  const handleSubmitUnlockHiddenPin = async (pin: string) => {
    const ok = await bridge.verifyHiddenPin(pin);
    if (!ok) return false;
    const pendingThread = hiddenPinModal?.targetThread;
    if (pendingThread) {
      setFilterText("");
      selectAndRevealThread(pendingThread.id);
      if (layout.mode === "single") setMobilePane("chat");
    } else {
      setHiddenListUnlocked(true);
      setFilterText("");
    }
    return true;
  };

  const handleResetHiddenPin = async () => {
    try {
      const unhiddenIds = await bridge.resetHiddenPin();
      setHasHiddenPin(false);
      setHiddenPinSearchMatched(false);
      setHiddenListUnlocked(false);
      if (unhiddenIds.length > 0) {
        const unhiddenSet = new Set(unhiddenIds);
        setThreads((prev) =>
          prev.map((t) => (unhiddenSet.has(t.id) ? { ...t, is_hidden: false } : t)),
        );
      }
      showSocialNotice(tRef.current("hiddenPinResetToast"), "info");
    } catch (err) {
      showError(err);
    }
  };

  const handleTogglePin = async (target: ThreadDto) => {
    const nextPinned = !target.is_pinned;
    try {
      await bridge.togglePin(target.id, nextPinned);
      setThreads((prev) =>
        prev.map((t) => (t.id === target.id ? { ...t, is_pinned: nextPinned } : t)).sort(compareThreads),
      );
    } catch (err) {
      showError(err);
    }
  };

  const handleToggleMute = async (target: ThreadDto, durationSecs?: number) => {
    const nextMuted = durationSecs !== undefined ? true : !isThreadCurrentlyMuted(target);
    try {
      const untilTs = await bridge.toggleMute(target.id, nextMuted, durationSecs);
      setThreads((prev) =>
        prev.map((t) =>
          t.id === target.id
            ? { ...t, is_muted: nextMuted, muted_until_ts: nextMuted ? untilTs : 0 }
            : t,
        ),
      );
      setDrawerMuteOpen(false);
    } catch (err) {
      showError(err);
    }
  };

  const formatMuteUntil = (ts?: number): string => {
    if (!ts || ts <= Date.now()) return "";
    return new Date(ts).toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const handleMarkRead = useCallback(
    async (target: ThreadDto) => {
      try {
        await bridge.markRead(target.id);
        if (pendingMarkReadRef.current === target.id) {
          pendingMarkReadRef.current = null;
        }
        if (selectedIdRef.current === target.id) {
          setUnreadDividerCount(0);
          setUnreadBelow(0);
          if (
            !isPopoutMode &&
            authedRef.current &&
            !isLockedRef.current &&
            !hasActiveWebAppRef.current &&
            !webAppHubOpenRef.current &&
            !aiChatOpenRef.current &&
            chatPaneVisibleRef.current
          ) {
            void bridge.setActiveThread(target.id);
          }
        }
        threadsRef.current = applyThreadReadSync(threadsRef.current, target.id, false);
        setThreads((prev) => applyThreadReadSync(prev, target.id, false));
      } catch (err) {
        showError(err);
      }
    },
    [showError, scrollVirtualToMsgId],
  );

  const handleMarkUnread = async (target: ThreadDto) => {
    try {
      await bridge.markUnread(target.id);
      if (selectedIdRef.current === target.id) {
        pendingMarkReadRef.current = target.id;
      }
      setThreads((prev) =>
        prev
          .map((t) =>
            t.id === target.id
              ? {
                  ...t,
                  unread_count: Math.max(1, t.unread_count),
                  last_read_in_ts:
                    t.last_read_in_ts && t.last_ts
                      ? Math.min(t.last_read_in_ts, t.last_ts - 1)
                      : t.last_read_in_ts,
                }
              : t,
          )
          .sort(compareThreads),
      );
    } catch (err) {
      showError(err);
    }
  };

  const handleMarkFolderRead = useCallback(
    async (selection: string) => {
      const targets = filterThreadsByFolder(threadsRef.current, selection, customFolders).filter(
        (t) => t.unread_count > 0,
      );
      if (targets.length === 0) return;
      try {
        await Promise.all(targets.map((t) => bridge.markRead(t.id)));
        const ids = new Set(targets.map((t) => t.id));
        const curTid = selectedIdRef.current;
        if (curTid && ids.has(curTid)) {
          if (pendingMarkReadRef.current === curTid) {
            pendingMarkReadRef.current = null;
          }
          setUnreadDividerCount(0);
          setUnreadBelow(0);
          if (
            !isPopoutMode &&
            authedRef.current &&
            !isLockedRef.current &&
            !hasActiveWebAppRef.current &&
            !webAppHubOpenRef.current &&
            !aiChatOpenRef.current &&
            chatPaneVisibleRef.current
          ) {
            void bridge.setActiveThread(curTid);
          }
        }
        const applyAll = (list: ThreadDto[]) =>
          list.map((t) =>
            ids.has(t.id)
              ? {
                  ...t,
                  unread_count: 0,
                  last_read_in_ts: Math.max(t.last_read_in_ts ?? 0, t.last_ts),
                }
              : t,
          );
        threadsRef.current = applyAll(threadsRef.current);
        setThreads(applyAll);
      } catch (err) {
        showError(err);
      }
    },
    [customFolders, showError],
  );

  const handleToggleThreadInFolder = useCallback(
    async (targetFolder: ChatFolderDto, threadId: string) => {
      const exists = targetFolder.thread_ids.includes(threadId);
      const nextFolder: ChatFolderDto = {
        ...targetFolder,
        thread_ids: exists
          ? targetFolder.thread_ids.filter((id) => id !== threadId)
          : [...targetFolder.thread_ids, threadId],
      };
      try {
        const list = await bridge.saveChatFolder(nextFolder);
        setCustomFolders(list);
      } catch (err) {
        showError(err);
      }
    },
    [showError, scrollVirtualToMsgId],
  );

  const handleReplyMessage = useCallback((target: MessageDto) => {
    setReplyTo(target);
    setReplyFocusSeq((n) => n + 1);
  }, []);

  const handleJumpToMsgVoid = useCallback(
    (msgId: string) => {
      void jumpToMsg(msgId);
    },
    [jumpToMsg],
  );

  const pushDrawerProfile = useCallback(
    (userId: string, initialProfile?: UserProfileDto | null) => {
      setDrawerOpen(true);
      setDrawerStack((prev) =>
        pushDrawerFrame(prev, {
          kind: "profile",
          userId,
          initialProfile: initialProfile ?? null,
        }),
      );
    },
    [],
  );

  const handleOpenProfileModal = useCallback(
    (uid: string) => {
      if (drawerOpenRef.current && !aiChatOpenRef.current) {
        pushDrawerProfile(uid);
        return;
      }
      setProfileUid(uid);
    },
    [pushDrawerProfile],
  );

  const handleLookupContactCardPhone = useCallback((phone: string) => {
    const clean = phone.trim();
    if (!clean) return;
    setFindUserInitialPhone(clean);
    setFindUserOpen(true);
  }, []);

  const contactCardCandidates = useMemo<ContactCardCandidate[]>(() => {
    const out: ContactCardCandidate[] = [];
    const seen = new Set<string>();
    if (myProfile?.uid) {
      const myUid = myProfile.uid.trim();
      if (myUid && myUid !== "cloud-me") {
        seen.add(myUid);
        out.push({
          userId: myUid,
          displayName: myProfile.display_name || myUid,
          avatar: myProfile.avatar || "",
          isSelf: true,
        });
      }
    }
    for (const th of threads) {
      if (th.kind !== "direct") continue;
      const uid = th.id.trim();
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      out.push({
        userId: uid,
        displayName: th.title || uid,
        avatar: th.avatar || "",
      });
    }
    for (const members of Object.values(groupMembersCache)) {
      for (const mem of members) {
        const uid = mem.id.trim();
        if (!uid || seen.has(uid)) continue;
        seen.add(uid);
        out.push({
          userId: uid,
          displayName: mem.name || uid,
          avatar: mem.avatar || "",
        });
      }
    }
    return out;
  }, [myProfile, threads, groupMembersCache]);

  const handleForwardSingle = useCallback((target: MessageDto) => {
    setForwardMessages([target]);
  }, []);

  const handleHideTranslation = useCallback((msgId: string) => {
    setTranslationsByMsg((prev) => {
      const next = { ...prev };
      delete next[msgId];
      return next;
    });
  }, []);

  const removeLocalThreadLink = useCallback((msgId: string) => {
    setLocalThreadLinks((prev) => {
      if (!(msgId in prev)) return prev;
      const next = { ...prev };
      delete next[msgId];
      try {
        localStorage.setItem("litechat.threadLinks", JSON.stringify(next));
      } catch {
        // Ignore quota limits
      }
      return next;
    });
  }, []);

  const sendTextInternal = useCallback(
    async (
      targetThreadId: string,
      text: string,
      quoteTarget: MessageDto | null,
      mentions?: OutgoingMention[],
      urgency?: number,
      textStyles?: TextStyleSpanDto[],
    ): Promise<boolean> => {
      const normalizedUrgency = urgency === 1 || urgency === 2 ? urgency : 0;
      const cleanTextStyles = textStyles && textStyles.length > 0 ? textStyles : undefined;
      const tempId = `opt-${Date.now()}-${++outboxSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
      const quoteSnap = quoteTarget ? buildOptimisticQuoteRef(quoteTarget, lang) : null;
      const optimistic: MessageDto = {
        msg_id: tempId,
        thread_id: targetThreadId,
        sender_id: myProfile?.uid || "me",
        sender_name: "Bạn",
        text,
        msg_type: "chat.text",
        ts: nextOptimisticTs(targetThreadId),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: quoteSnap,
        reactions: [],
        attachment_url: null,
        attachment_name: null,
        text_styles: cleanTextStyles ?? null,
        send_status: "sending",
        urgency: normalizedUrgency,
      };
      commitOutbox(
        upsertOutboxEntry(outboxByThreadRef.current, {
          msg: optimistic,
          quoteTarget,
          mentions,
          urgency: normalizedUrgency,
          textStyles: cleanTextStyles,
        }),
      );
      if (selectedIdRef.current === targetThreadId) {
        setMessages((prev) => upsertMsg(prev, optimistic, serverClockOffsetMsRef.current));
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 30);
      }
      // Serialize text/quote sends per thread (FIFO) so rapid consecutive messages over
      // higher-latency relay tunnels never overtake each other and arrive out of order.
      const prevSendChain = textSendQueueRef.current.get(targetThreadId) ?? Promise.resolve();
      const sendTask = prevSendChain
        .catch(() => undefined)
        .then(async () => {
          try {
            const msg = quoteTarget
              ? await bridge.sendQuote(
                  targetThreadId,
                  text,
                  quoteTarget,
                  mentions,
                  normalizedUrgency || undefined,
                  cleanTextStyles,
                )
              : await bridge.sendText(
                  targetThreadId,
                  text,
                  mentions,
                  normalizedUrgency || undefined,
                  cleanTextStyles,
                );
            if (!authedRef.current) return;
            commitOutbox(removeOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId).next);
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                mergeOutboxIntoMessages(
                  targetThreadId,
                  upsertMsg(
                    prev.filter((m) => m.msg_id !== tempId),
                    msg,
                    serverClockOffsetMsRef.current,
                  ),
                  outboxByThreadRef.current,
                  serverClockOffsetMsRef.current,
                ),
              );
              if (extractFirstUrl(msg.text)) {
                setDetailsRefreshTick((n) => n + 1);
              }
              setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
            }
            setThreads((prev) => bumpThreadList(prev, msg, false));
          } catch (err) {
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) => prev.filter((m) => m.msg_id !== tempId));
              }
              return;
            }
            const errMsg = String(err);
            const { next, updated } = markOutboxFailed(
              outboxByThreadRef.current,
              targetThreadId,
              tempId,
              errMsg,
            );
            if (!updated) {
              return;
            }
            commitOutbox(next);
            const failedMsg = updated.msg;
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                prev.some((m) => m.msg_id === tempId)
                  ? prev.map((m) => (m.msg_id === tempId ? failedMsg : m))
                  : upsertMsg(prev, failedMsg, serverClockOffsetMsRef.current),
              );
              showError(err);
            } else {
              const targetTitle = threadsRef.current.find((th) => th.id === targetThreadId)?.title;
              showError(
                targetTitle
                  ? tRef.current("sendFailedInThreadToast", { title: targetTitle, error: errMsg })
                  : err,
              );
            }
          }
        });
      textSendQueueRef.current.set(targetThreadId, sendTask);
      void sendTask.finally(() => {
        if (textSendQueueRef.current.get(targetThreadId) === sendTask) {
          textSendQueueRef.current.delete(targetThreadId);
        }
      });
      return true;
    },
    [commitOutbox, lang, myProfile?.uid, nextOptimisticTs, showError],
  );

  const handleSendText = async (
    text: string,
    mentions?: OutgoingMention[],
    urgency?: number,
    textStyles?: TextStyleSpanDto[],
  ): Promise<boolean> => {
    if (!selectedId) return false;
    const q = replyTo;
    setReplyTo(null);
    setUnreadDividerCount(0);
    setUnreadWatermarkTs(0);
    completeMarkReadForThread(selectedId);
    return await sendTextInternal(selectedId, text, q, mentions, urgency, textStyles);
  };

  const handleSendLink = useCallback(
    async (
      text: string,
      preview: LinkPreviewDto,
      mentions?: OutgoingMention[],
      urgency?: number,
      textStyles?: TextStyleSpanDto[],
    ): Promise<boolean> => {
      const targetThreadId = selectedIdRef.current;
      if (!targetThreadId) return false;
      setReplyTo(null);
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);
      try {
        const msg = await bridge.sendLinkMessage(
          targetThreadId,
          text,
          preview,
          mentions,
          urgency,
          textStyles,
        );
        if (!authedRef.current) return false;
        if (selectedIdRef.current === targetThreadId) {
          setMessages((prev) => upsertMsg(prev, msg));
          setDetailsRefreshTick((n) => n + 1);
          setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
        }
        setThreads((prev) => bumpThreadList(prev, msg, false));
        return true;
      } catch (err) {
        showError(err);
        return false;
      }
    },
    [completeMarkReadForThread, showError],
  );

  const handleSendThreadReply = useCallback(
    async (
      text: string,
      quoteTarget: MessageDto | null,
      mentions?: OutgoingMention[],
      urgency?: number,
      textStyles?: TextStyleSpanDto[],
    ): Promise<boolean> => {
      if (!selectedId) return false;
      return await sendTextInternal(selectedId, text, quoteTarget, mentions, urgency, textStyles);
    },
    [selectedId, sendTextInternal],
  );

  const handleDiscardFailedMessage = useCallback(
    (msgId: string) => {
      if (activeAttachmentUploadIdsRef.current.has(msgId)) {
        return;
      }
      const { next, removed } = removeOutboxEntry(outboxByThreadRef.current, msgId);
      commitOutbox(next);
      if (isRevocableBlobUrl(removed?.attachment?.ownedPreviewUrl)) {
        URL.revokeObjectURL(removed.attachment.ownedPreviewUrl);
      }
      removeLocalThreadLink(msgId);
      setMessages((prev) => prev.filter((m) => m.msg_id !== msgId));
    },
    [commitOutbox, removeLocalThreadLink],
  );

  const handleRetryFailedMessage = useCallback(
    (failedMsg: MessageDto) => {
      if (activeAttachmentUploadIdsRef.current.has(failedMsg.msg_id)) {
        return;
      }
      const { next, removed } = removeOutboxEntry(
        outboxByThreadRef.current,
        failedMsg.msg_id,
        failedMsg.thread_id,
      );
      if (!removed) {
        return;
      }
      commitOutbox(next);
      removeLocalThreadLink(failedMsg.msg_id);
      setMessages((prev) => prev.filter((m) => m.msg_id !== failedMsg.msg_id));

      const retryClientId = (
        removed.attachment
          ? shouldRegenerateAttachmentClientIdOnRetry(failedMsg.send_error, { manual: true })
          : isDuplicateClientIdError(failedMsg.send_error)
      )
        ? generateStableClientId(Date.now() + serverClockOffsetMsRef.current)
        : removed.clientId;

      if (removed.attachment) {
        const savedAtt = removed.attachment;
        void handleSendAttachmentRef.current(savedAtt.att, savedAtt.caption, {
          threadId: failedMsg.thread_id,
          rootMsgId: savedAtt.rootMsgId,
          clientId: retryClientId,
          normalizedBytes: savedAtt.normalizedBytes,
          normalizedFileName: savedAtt.normalizedFileName,
          album: savedAtt.album ?? null,
        });
        if (isRevocableBlobUrl(savedAtt.ownedPreviewUrl)) {
          URL.revokeObjectURL(savedAtt.ownedPreviewUrl);
        }
        return;
      }

      if (removed.gif) {
        const savedGif = removed.gif;
        void handleSendGifRef.current(savedGif.item, {
          threadId: failedMsg.thread_id,
          rootMsgId: savedGif.rootMsgId,
          clientId: retryClientId,
        });
        return;
      }

      const quoteTarget =
        removed.quoteTarget ??
        (failedMsg.quote
          ? messagesRef.current.find((m) => m.msg_id === failedMsg.quote?.msg_id) ?? {
              ...failedMsg,
              msg_id: failedMsg.quote.msg_id,
              sender_name: failedMsg.quote.sender_name,
              text: failedMsg.quote.snippet,
            }
          : null);
      void sendTextInternal(
        failedMsg.thread_id,
        failedMsg.text,
        quoteTarget,
        removed.mentions,
        removed.urgency ?? failedMsg.urgency,
        removed.textStyles ?? failedMsg.text_styles ?? undefined,
      );
    },
    [commitOutbox, removeLocalThreadLink, sendTextInternal],
  );

  const avatarByUserId = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of threads) {
      if (t.kind === "direct" && t.avatar) {
        map.set(t.id, t.avatar);
      }
    }
    const cachedMembers = selectedId ? groupMembersCache[selectedId] : undefined;
    if (cachedMembers) {
      for (const mem of cachedMembers) {
        if (mem.id && mem.avatar) {
          map.set(mem.id, mem.avatar);
        }
      }
    }
    if (selectedId && threadDetails?.thread_id === selectedId && threadDetails.members) {
      for (const mem of threadDetails.members) {
        if (mem.id && mem.avatar) {
          map.set(mem.id, mem.avatar);
        }
      }
    }
    return map;
  }, [threads, selectedId, groupMembersCache, threadDetails]);

  const handleSaveRemoteFile = useCallback(
    (url: string, suggestedName: string, opts?: { threadId?: string; msgId?: string }) => {
      const downloadId = `dl-${Date.now()}-${++downloadSeqRef.current}`;
      if (isTauri()) {
        setActiveDownloads((prev) =>
          applyDownloadProgress(prev, {
            id: downloadId,
            file_name: suggestedName.trim() || "download",
            stage: "downloading",
            downloaded_bytes: 0,
            total_bytes: null,
            saved_path: null,
            can_open_directly: false,
            error: null,
          }),
        );
      }
      void bridge
        .saveRemoteFile(url, suggestedName, downloadId, opts)
        .then((res) => {
          setActiveDownloads((prev) => prev.filter((item) => item.id !== downloadId));
          if (res && !handledDoneDownloadIdsRef.current.has(downloadId)) {
            if (handledDoneDownloadIdsRef.current.size > 200) {
              handledDoneDownloadIdsRef.current.clear();
            }
            handledDoneDownloadIdsRef.current.add(downloadId);
            setCompletedDownload(res);
          }
          if (res?.path && opts?.msgId) {
            const savedPath = res.path;
            const targetMsgId = opts.msgId;
            setMessages((prev) =>
              prev.map((m) => (m.msg_id === targetMsgId ? { ...m, saved_path: savedPath } : m)),
            );
          }
        })
        .catch((err) => {
          setActiveDownloads((prev) => prev.filter((item) => item.id !== downloadId));
          showError(err);
        });
    },
    [showError],
  );

  const handleOpenSavedMessageFile = useCallback(
    (msg: MessageDto) => {
      void bridge
        .openMessageSavedFile(msg.thread_id, msg.msg_id)
        .then((res) => {
          if (res.status === "missing") {
            setMessages((prev) =>
              prev.map((m) => (m.msg_id === msg.msg_id ? { ...m, saved_path: null } : m)),
            );
            const url = normalizeMediaRequestUrl(msg.attachment_url);
            if (url) {
              handleSaveRemoteFile(url, msg.attachment_name || "download", {
                threadId: msg.thread_id,
                msgId: msg.msg_id,
              });
            }
          } else if (res.status === "revealed_unsafe") {
            showSocialNotice(tRef.current("savedFileExecutableRevealedNotice"), "info");
          }
        })
        .catch(showError);
    },
    [handleSaveRemoteFile, showError, showSocialNotice],
  );

  const handleRevealSavedMessageFile = useCallback(
    (msg: MessageDto) => {
      void bridge
        .revealMessageSavedFile(msg.thread_id, msg.msg_id)
        .then((res) => {
          if (res.status === "missing") {
            setMessages((prev) =>
              prev.map((m) => (m.msg_id === msg.msg_id ? { ...m, saved_path: null } : m)),
            );
            const url = normalizeMediaRequestUrl(msg.attachment_url);
            if (url) {
              handleSaveRemoteFile(url, msg.attachment_name || "download", {
                threadId: msg.thread_id,
                msgId: msg.msg_id,
              });
            }
          }
        })
        .catch(showError);
    },
    [handleSaveRemoteFile, showError],
  );

  const handleOpenGroupInviteLink = useCallback((url: string) => {
    const clean = validateZaloGroupInviteUrl(url);
    if (!clean) return;
    setJoinGroupInitialLink(clean);
    setJoinGroupLinkOpen(true);
  }, []);

  const handleOpenExternalUrl = useCallback(
    (url: string) => {
      const inviteLink = validateZaloGroupInviteUrl(url);
      if (inviteLink) {
        setJoinGroupInitialLink(inviteLink);
        setJoinGroupLinkOpen(true);
        return;
      }
      void bridge.openExternalUrl(url).catch(showError);
    },
    [showError],
  );

  const buildThreadLightboxGallery = useCallback((): LightboxItem[] => {
    const blockedRules = blockedStickersCfgRef.current.rules;
    const out: LightboxItem[] = [];
    for (const m of messagesRef.current) {
      if (m.is_recalled) continue;
      const norm = normalizeMediaRequestUrl(m.attachment_url);
      if (!norm) continue;
      if (isStickerMsgType(m.msg_type) || matchBlockedStickerRule(m, blockedRules) !== null) {
        continue;
      }
      const msgTypeLower = m.msg_type.toLowerCase();
      if (msgTypeLower.includes("voice") || m.msg_type === "3" || m.msg_type === "31") continue;
      const isVid =
        msgTypeLower.includes("video") ||
        m.msg_type === "18" ||
        m.msg_type === "44" ||
        /^data:video\//i.test(norm);
      const thumbUrl = normalizeMediaRequestUrl(m.thumb_url) || m.thumb_url || undefined;
      if (isVid) {
        const videoItem: LightboxItem & { thumbUrl?: string } = {
          url: norm,
          title: m.attachment_name || "Video",
          kind: "video",
          threadId: m.thread_id,
          msgId: m.msg_id,
          thumbUrl,
        };
        out.push(videoItem);
        continue;
      }
      if (
        msgTypeLower.includes("photo") ||
        msgTypeLower.includes("gif") ||
        msgTypeLower.includes("doodle") ||
        m.msg_type === "2" ||
        m.msg_type === "5" ||
        m.msg_type === "7" ||
        m.msg_type === "11" ||
        m.msg_type === "32" ||
        m.msg_type === "37" ||
        m.msg_type === "49" ||
        isDataImageUrl(norm) ||
        /\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(norm)
      ) {
        const imageItem: LightboxItem & { thumbUrl?: string } = {
          url: norm,
          title: m.attachment_name || "Hình ảnh",
          kind: "image",
          threadId: m.thread_id,
          msgId: m.msg_id,
          thumbUrl,
        };
        out.push(imageItem);
      }
    }
    return out;
  }, []);

  const openLightboxForUrl = useCallback(
    (url: string, title: string, opts?: { threadId?: string; msgId?: string }) => {
      const targetUrl = normalizeMediaRequestUrl(url) || url;
      const gallery = buildThreadLightboxGallery();
      const foundIdx = opts?.msgId
        ? gallery.findIndex((item) => item.msgId === opts.msgId)
        : gallery.findIndex((item) => item.url === targetUrl);
      const resolvedIdx =
        foundIdx >= 0 ? foundIdx : gallery.findIndex((item) => item.url === targetUrl);
      if (resolvedIdx >= 0) {
        setLightboxState({ items: gallery, index: resolvedIdx });
      } else {
        setLightboxState({
          items: [
            {
              url: targetUrl,
              title,
              kind: "image",
              threadId: opts?.threadId,
              msgId: opts?.msgId,
            },
          ],
          index: 0,
        });
      }
    },
    [buildThreadLightboxGallery],
  );

  const openLightboxForVideo = useCallback(
    (
      url: string,
      title: string,
      opts?: { threadId?: string; msgId?: string; initialTime?: number },
    ) => {
      const targetUrl = normalizeMediaRequestUrl(url) || url;
      const gallery = buildThreadLightboxGallery();
      const foundIdx = opts?.msgId
        ? gallery.findIndex((item) => item.msgId === opts.msgId)
        : gallery.findIndex((item) => item.url === targetUrl);
      const resolvedIdx =
        foundIdx >= 0 ? foundIdx : gallery.findIndex((item) => item.url === targetUrl);
      if (resolvedIdx >= 0) {
        const itemsWithSeek =
          typeof opts?.initialTime === "number" && opts.initialTime > 0
            ? gallery.map((item, idx) =>
                idx === resolvedIdx ? { ...item, initialTime: opts.initialTime } : item,
              )
            : gallery;
        setLightboxState({ items: itemsWithSeek, index: resolvedIdx });
      } else {
        setLightboxState({
          items: [
            {
              url: targetUrl,
              title,
              kind: "video",
              threadId: opts?.threadId,
              msgId: opts?.msgId,
              initialTime: opts?.initialTime,
            },
          ],
          index: 0,
        });
      }
    },
    [buildThreadLightboxGallery],
  );

  const handleOpenMediaVideoPip = useCallback(
    (opts: {
      url: string;
      title: string;
      threadId?: string;
      msgId?: string;
      initialTime?: number;
      autoPlay?: boolean;
    }) => {
      const threadTitle = opts.threadId
        ? threadsRef.current.find((th) => th.id === opts.threadId)?.title
        : undefined;
      setLightboxState(null);
      setFloatingMediaVideo({
        url: normalizeMediaRequestUrl(opts.url) || opts.url,
        title: opts.title,
        threadId: opts.threadId,
        threadTitle,
        msgId: opts.msgId,
        initialTime: opts.initialTime,
        autoPlay: opts.autoPlay ?? true,
      });
    },
    [],
  );

  const jumpToActiveThreadMsg = useCallback(
    (msgId: string) => {
      if (!msgId) return;
      const hadBlockingPane = Boolean(
        activeThreadRootIdRef.current !== null ||
          aiChatOpenRef.current ||
          webAppHubOpenRef.current ||
          hasActiveWebAppRef.current,
      );
      setActiveThreadRootId(null);
      setAiChatOpen(false);
      setActiveWebAppId(null);
      setWebAppHubOpen(false);
      setMiniAppFullMode(false);
      if (hasActiveWebAppRef.current || webAppHubOpenRef.current) {
        void bridge.webappHideAll();
      }
      setMobilePane("chat");
      if (hadBlockingPane) {
        if (jumpRetryTimerRef.current !== null) {
          window.clearTimeout(jumpRetryTimerRef.current);
        }
        const expectedTid = selectedIdRef.current;
        jumpRetryTimerRef.current = window.setTimeout(() => {
          jumpRetryTimerRef.current = null;
          if (selectedIdRef.current !== expectedTid) return;
          void jumpToMsg(msgId);
        }, 60);
      } else {
        void jumpToMsg(msgId);
      }
    },
    [jumpToMsg],
  );

  const handleJumpToPipMessage = useCallback(
    (threadId: string, msgId: string) => {
      if (!threadId || !msgId) return;
      if (selectedIdRef.current !== threadId) {
        leaveWebApps();
        setAiChatOpen(false);
        setActiveThreadRootId(null);
        setContactsOpen(false);
        setMobilePane("chat");
        pendingJumpRef.current = { threadId, msgId };
        selectAndRevealThread(threadId, { forceScroll: true });
      } else {
        setContactsOpen(false);
        jumpToActiveThreadMsg(msgId);
      }
    },
    [jumpToActiveThreadMsg, leaveWebApps, selectAndRevealThread],
  );
  const handleJumpToPipMessageRef = useRef(handleJumpToPipMessage);
  handleJumpToPipMessageRef.current = handleJumpToPipMessage;

  const handleReactMessage = useCallback(
    (target: MessageDto, emoji: string) => {
      const threadId = target.thread_id || selectedIdRef.current;
      const canonicalEmoji = normalizeReactionEmoji(emoji);
      if (!threadId || !canonicalEmoji || target.is_recalled || target.send_status) return;

      const msgKey = `${threadId}:${target.msg_id}`;
      const seq = ++reactionSeqCounterRef.current;
      reactionSeqByMsgRef.current.set(msgKey, seq);
      const prevReactions = normalizeReactions(target.reactions);

      setMessages((list) =>
        list.map((m) =>
          m.msg_id === target.msg_id
            ? { ...m, reactions: applyOptimisticReaction(m.reactions, canonicalEmoji) }
            : m,
        ),
      );

      void bridge
        .reactMessage(threadId, target.msg_id, canonicalEmoji)
        .then((updated) => {
          if (reactionSeqByMsgRef.current.get(msgKey) !== seq) return;
          reactionSeqByMsgRef.current.delete(msgKey);
          if (selectedIdRef.current === updated.thread_id) {
            setMessages((list) => reconcileUpdatedMessage(list, updated));
          }
        })
        .catch((err) => {
          if (reactionSeqByMsgRef.current.get(msgKey) === seq) {
            reactionSeqByMsgRef.current.delete(msgKey);
            if (selectedIdRef.current === threadId) {
              setMessages((list) =>
                list.map((m) =>
                  m.msg_id === target.msg_id ? { ...m, reactions: prevReactions } : m,
                ),
              );
            }
          }
          showError(err);
        });
    },
    [showError],
  );

  const handleTapReaction = useCallback(
    (target: MessageDto, emoji: string) => {
      const threadId = target.thread_id || selectedIdRef.current;
      const canonicalEmoji = normalizeReactionEmoji(emoji);
      if (!threadId || !canonicalEmoji || target.is_recalled || target.send_status) return;
      void bridge
        .tapReaction(threadId, target.msg_id, canonicalEmoji)
        .then((updated) => {
          if (selectedIdRef.current === updated.thread_id) {
            setMessages((list) => reconcileUpdatedMessage(list, updated));
          }
        })
        .catch(showError);
    },
    [showError],
  );

  const handleRecallMessage = useCallback(
    (target: MessageDto) => {
      const targetTid = target.thread_id || selectedIdRef.current;
      if (!targetTid) return;
      void bridge
        .recallMessage(targetTid, target.msg_id)
        .then((updated) => {
          if (selectedIdRef.current !== targetTid) return;
          setMessages((list) => upsertMsg(list, updated));
          if (target.attachment_url) {
            setDetailsRefreshTick((n) => n + 1);
          }
          if (pinnedMsgIdsRef.current.has(updated.msg_id)) {
            void refreshPinnedMessages(targetTid);
          }
        })
        .catch(showError);
    },
    [showError, refreshPinnedMessages],
  );

  const handleDeleteLocalMessage = useCallback(
    async (target: MessageDto): Promise<void> => {
      const targetTid = target.thread_id || selectedIdRef.current;
      if (!targetTid) return;
      try {
        await bridge.deleteMessageLocal(targetTid, target.msg_id);
        invalidateCachedMediaUrl(target.attachment_url);
        invalidateCachedMediaUrl(target.thumb_url);
        if (selectedIdRef.current !== targetTid) return;
        setMessages((list) => list.filter((x) => x.msg_id !== target.msg_id));
        setDetailsRefreshTick((n) => n + 1);
        if (pinnedMsgIdsRef.current.has(target.msg_id)) {
          void refreshPinnedMessages(targetTid);
        }
      } catch (err) {
        showError(err);
      }
    },
    [showError, refreshPinnedMessages],
  );

  const handleDeleteForEveryone = useCallback(
    (target: MessageDto) => {
      if (!selectedId) return;
      setDeleteForEveryoneTarget({ threadId: selectedId, msg: target });
    },
    [selectedId],
  );

  const handleConfirmDeleteForEveryone = useCallback(async () => {
    const pending = deleteForEveryoneTarget;
    if (!pending || deleteForEveryoneBusy) return;
    setDeleteForEveryoneBusy(true);
    try {
      await bridge.deleteMessageLocal(pending.threadId, pending.msg.msg_id, false);
      if (selectedIdRef.current === pending.threadId) {
        setMessages((list) => list.filter((x) => x.msg_id !== pending.msg.msg_id));
        setDetailsRefreshTick((n) => n + 1);
        if (pinnedMsgIdsRef.current.has(pending.msg.msg_id)) {
          void refreshPinnedMessages(pending.threadId);
        }
      }
      setDeleteForEveryoneTarget(null);
    } catch (err) {
      showError(err);
    } finally {
      setDeleteForEveryoneBusy(false);
    }
  }, [deleteForEveryoneTarget, deleteForEveryoneBusy, showError, refreshPinnedMessages]);

  const handleTogglePinMessage = useCallback(
    (target: MessageDto) => {
      const targetTid = target.thread_id || selectedIdRef.current;
      if (!targetTid) return;
      void bridge
        .togglePinMessage(targetTid, target.msg_id, !target.is_pinned)
        .then((updated) => {
          if (updated.is_pinned) {
            setDismissedPinBannerByThread((prev) => {
              if (!prev[targetTid]) return prev;
              const next = { ...prev };
              delete next[targetTid];
              return next;
            });
          }
          if (selectedIdRef.current === targetTid) {
            setMessages((list) => upsertMsg(list, updated));
            void refreshPinnedMessages(targetTid);
          }
        })
        .catch(showError);
    },
    [showError, refreshPinnedMessages],
  );

  const handleBlockSticker = useCallback(
    (target: MessageDto, opts: { kind: BlockedStickerKind; global: boolean }) => {
      const threadTitle = threadsRef.current.find((th) => th.id === target.thread_id)?.title;
      const input = buildBlockedStickerRuleFromMessage(target, {
        kind: opts.kind,
        global: opts.global,
        threadTitle,
      });
      if (!input) return;
      setBlockedStickersCfg((prev) => {
        const next = addBlockedStickerRule(prev, input);
        if (next !== prev) {
          saveBlockedStickersConfig(next);
        }
        return next;
      });
    },
    [],
  );

  const handleUnblockSticker = useCallback((ruleId: string) => {
    setBlockedStickersCfg((prev) => {
      const next = removeBlockedStickerRule(prev, ruleId);
      if (next !== prev) {
        saveBlockedStickersConfig(next);
      }
      return next;
    });
  }, []);

  const handleBlockedStickerModeChange = useCallback((mode: BlockedStickerDisplayMode) => {
    setBlockedStickersCfg((prev) => {
      const next = setBlockedStickerDisplayMode(prev, mode);
      if (next !== prev) {
        saveBlockedStickersConfig(next);
      }
      return next;
    });
  }, []);

  const handleClearBlockedStickers = useCallback(() => {
    setBlockedStickersCfg((prev) => {
      if (prev.rules.length === 0) return prev;
      const next: BlockedStickersConfig = { ...prev, rules: [] };
      saveBlockedStickersConfig(next);
      return next;
    });
  }, []);

  const openDirectChatThread = useCallback(
    (rawUid: string, rawTitle: string, rawAvatar: string) => {
      const uid = rawUid.trim();
      if (!uid) return;
      const title = rawTitle.trim() || uid;
      const avatar = rawAvatar.trim();
      const existing = threadsRef.current.find((t) => t.id === uid);
      const fallbackEntry: ThreadDto = existing
        ? {
            ...existing,
            title: existing.title && existing.title !== existing.id ? existing.title : title,
            avatar: existing.avatar || avatar,
          }
        : {
            id: uid,
            title,
            avatar,
            kind: "direct",
            last_preview: "",
            last_ts: 0,
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
          };
      const nextList = existing
        ? threadsRef.current.map((t) => (t.id === uid ? fallbackEntry : t))
        : [fallbackEntry, ...threadsRef.current].sort(compareThreads);
      threadsRef.current = nextList;
      setThreads((prev) => {
        const idx = prev.findIndex((t) => t.id === uid);
        if (idx >= 0) {
          const cur = prev[idx];
          const nextTitle = cur.title && cur.title !== cur.id ? cur.title : title;
          const nextAvatar = cur.avatar || avatar;
          if (nextTitle === cur.title && nextAvatar === cur.avatar) return prev;
          return prev.map((t, i) =>
            i === idx ? { ...t, title: nextTitle, avatar: nextAvatar } : t,
          );
        }
        return [fallbackEntry, ...prev].sort(compareThreads);
      });
      selectAndRevealThread(uid, { forceScroll: true, listOverride: nextList });
      setMobilePane("chat");
      void bridge
        .ensureDirectThread(uid, title, avatar)
        .then((ensured) => {
          setThreads((prev) => {
            const idx = prev.findIndex((t) => t.id === ensured.id);
            if (idx >= 0) {
              const cur = prev[idx];
              const merged: ThreadDto =
                cur.last_ts > ensured.last_ts
                  ? {
                      ...ensured,
                      last_ts: cur.last_ts,
                      last_preview: cur.last_preview || ensured.last_preview,
                      unread_count: cur.unread_count,
                    }
                  : ensured;
              return prev.map((t, i) => (i === idx ? merged : t)).sort(compareThreads);
            }
            return [ensured, ...prev].sort(compareThreads);
          });
        })
        .catch(showError);
    },
    [selectAndRevealThread, showError],
  );

  const handleStartChatFromProfile = useCallback(
    (profile: UserProfileDto) => {
      leaveWebApps();
      setFindUserInitialPhone("");
      openDirectChatThread(profile.uid, profile.display_name || profile.uid, profile.avatar || "");
    },
    [leaveWebApps, openDirectChatThread],
  );

  const handleStartChatFromFriendRequest = useCallback(
    (uid: string, name: string, avatar: string) => {
      setFriendRequestsOpen(false);
      leaveWebApps();
      openDirectChatThread(uid, name || uid, avatar || "");
    },
    [leaveWebApps, openDirectChatThread],
  );

  const handleOpenContactCardChat = useCallback(
    (contact: { userId: string; displayName: string; avatar?: string }) => {
      const uid = contact.userId.trim();
      if (!uid) return;
      leaveWebApps();
      openDirectChatThread(uid, contact.displayName || uid, contact.avatar || "");
    },
    [leaveWebApps, openDirectChatThread],
  );

  const handleSendSticker = useCallback(
    async (sticker: StickerItem) => {
      const targetTid = selectedIdRef.current;
      if (!targetTid) return;
      setReplyTo(null);
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetTid);
      try {
        const sent = await bridge.sendSticker(targetTid, sticker);
        setThreads((prev) => bumpThreadList(prev, sent, false));
        if (selectedIdRef.current === targetTid) {
          setMessages((prev) => upsertMsg(prev, sent));
          setTimeout(() => {
            if (selectedIdRef.current === targetTid) {
              bottomRef.current?.scrollIntoView({ behavior: "smooth" });
            }
          }, 40);
        }
      } catch (err) {
        showError(err);
      }
    },
    [showError, completeMarkReadForThread],
  );

  const handleSendThreadSticker = useCallback(
    async (sticker: StickerItem, targetMsgId: string) => {
      const targetTid = selectedIdRef.current;
      if (!targetTid) return;
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetTid);
      try {
        const sent = await bridge.sendSticker(targetTid, sticker);
        if (targetMsgId && sent.msg_id) {
          setLocalThreadLinks((prev) => {
            const next = { ...prev, [sent.msg_id]: targetMsgId };
            try {
              localStorage.setItem("litechat.threadLinks", JSON.stringify(next));
            } catch {
              // ignore storage quota errors
            }
            return next;
          });
        }
        setThreads((prev) => bumpThreadList(prev, sent, false));
        if (selectedIdRef.current === targetTid) {
          setMessages((prev) => upsertMsg(prev, sent));
          setTimeout(() => {
            if (selectedIdRef.current === targetTid) {
              bottomRef.current?.scrollIntoView({ behavior: "smooth" });
            }
          }, 40);
        }
      } catch (err) {
        showError(err);
      }
    },
    [showError, completeMarkReadForThread],
  );

  const handleToggleSelectMsg = useCallback((msgId: string, shiftKey = false) => {
    setSelectedMsgIds((prev) => {
      if (shiftKey && lastSelectAnchorMsgIdRef.current) {
        return computeShiftClickSelection({
          currentSelection: prev,
          anchorMsgId: lastSelectAnchorMsgIdRef.current,
          targetMsgId: msgId,
          orderedSelectableMsgIds: orderedSelectableMsgIdsRef.current,
        });
      }
      const next = new Set(prev);
      if (next.has(msgId)) next.delete(msgId);
      else next.add(msgId);
      return next;
    });
    lastSelectAnchorMsgIdRef.current = msgId;
  }, []);

  const handleStartSelect = useCallback((msgId: string) => {
    setSelectMode(true);
    setSelectedMsgIds(new Set([msgId]));
    lastSelectAnchorMsgIdRef.current = msgId;
  }, []);

  const handleCopySelectedMessages = useCallback(() => {
    const copyableList = messagesRef.current.filter(
      (x) => selectedMsgIds.has(x.msg_id) && !x.is_recalled,
    );
    const lines = copyableList
      .map((x) => getDisplayBodyText(x).trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) return;
    void copyTextReliable(lines.join("\n"))
      .then(() => {
        showSocialNotice(
          lang === "en"
            ? `Copied ${lines.length} message${lines.length > 1 ? "s" : ""}`
            : lang === "ko"
              ? `메시지 ${lines.length}개를 복사했습니다`
              : `Đã sao chép ${lines.length} tin nhắn`,
          "success",
        );
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        lastSelectAnchorMsgIdRef.current = null;
      })
      .catch(showError);
  }, [lang, selectedMsgIds, showError, showSocialNotice]);

  const handleCopySelectedMessagesRef = useRef(handleCopySelectedMessages);
  handleCopySelectedMessagesRef.current = handleCopySelectedMessages;

  const handleBulkDeleteSelected = useCallback(async () => {
    const targetTid = selectedIdRef.current;
    const ids = Array.from(selectedMsgIds);
    if (!targetTid || ids.length === 0) return;
    try {
      for (const id of ids) {
        await bridge.deleteMessageLocal(targetTid, id);
      }
      if (selectedIdRef.current === targetTid) {
        const deletedSet = new Set(ids);
        setMessages((prev) => prev.filter((m) => !deletedSet.has(m.msg_id)));
        setDetailsRefreshTick((n) => n + 1);
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        if (ids.some((id) => pinnedMsgIdsRef.current.has(id))) {
          void refreshPinnedMessages(targetTid);
        }
      }
    } catch (err) {
      showError(err);
    }
  }, [selectedMsgIds, showError, refreshPinnedMessages]);

  const handleBulkRecallSelected = useCallback(
    async (targets: MessageDto[]) => {
      const targetTid = selectedIdRef.current;
      if (!targetTid || targets.length === 0 || bulkRecalling) return;
      setBulkRecalling(true);
      try {
        let recalledCount = 0;
        let touchedAttachment = false;
        let touchedPin = false;
        let lastErr: unknown = null;
        for (const target of targets) {
          const msgTid = target.thread_id || targetTid;
          try {
            const updated = await bridge.recallMessage(msgTid, target.msg_id);
            recalledCount += 1;
            if (target.attachment_url) touchedAttachment = true;
            if (pinnedMsgIdsRef.current.has(updated.msg_id)) touchedPin = true;
            if (selectedIdRef.current === msgTid) {
              setMessages((list) => upsertMsg(list, updated));
            }
          } catch (err) {
            lastErr = err;
          }
        }
        if (selectedIdRef.current === targetTid) {
          if (touchedAttachment) setDetailsRefreshTick((n) => n + 1);
          if (touchedPin) void refreshPinnedMessages(targetTid);
        }
        if (recalledCount === 0) {
          if (lastErr) showError(lastErr);
          return;
        }
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        if (recalledCount === targets.length) {
          showSocialNotice(
            tRef.current("bulkRecallSuccessToast", { count: recalledCount }),
            "success",
          );
        } else {
          showSocialNotice(
            tRef.current("bulkRecallPartialToast", {
              done: recalledCount,
              total: targets.length,
            }),
            "warn",
          );
          if (lastErr) showError(lastErr);
        }
      } finally {
        setBulkRecalling(false);
      }
    },
    [bulkRecalling, refreshPinnedMessages, showError, showSocialNotice],
  );

  const handleOpenStickerStore = useCallback((cateId?: number | null) => {
    setStickerStoreInitialCateId(cateId && cateId > 0 ? cateId : null);
    setStickerStoreOpen(true);
  }, []);

  const handleOpenStickerPack = useCallback((cateId: number) => {
    if (cateId > 0) {
      setStickerStoreInitialCateId(cateId);
      setStickerStoreOpen(true);
    }
  }, []);

  const handleBatchDownloadSelected = useCallback(
    async (items: BatchSaveFileItemInput[]) => {
      if (items.length === 0 || batchDownloadProgress !== null) return;
      setBatchDownloadProgress({ done: 0, total: items.length, file_name: items[0]?.file_name ?? "" });
      let unlisten: (() => void) | undefined;
      try {
        unlisten = await bridge
          .onBatchSaveProgress((ev) => {
            setBatchDownloadProgress(ev);
          })
          .catch(() => undefined);
        const result = await bridge.saveRemoteFilesBatch(items);
        if (result.cancelled) {
          return;
        }
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        const revealTarget = result.saved_paths[result.saved_paths.length - 1] || "";
        const openFolderAction =
          result.saved_count > 0 && revealTarget
            ? {
                label: tRef.current("batchDownloadOpenFolderBtn"),
                onClick: () => {
                  void bridge.revealSavedFile(revealTarget).catch(showError);
                },
              }
            : undefined;
        if (result.saved_count > 0 && result.failed_count === 0) {
          showSocialNotice(
            tRef.current("batchDownloadSuccessToast", { saved: result.saved_count }),
            "success",
            openFolderAction,
          );
        } else if (result.saved_count > 0) {
          showSocialNotice(
            tRef.current("batchDownloadPartialToast", {
              saved: result.saved_count,
              failed: result.failed_count,
            }),
            "warn",
            openFolderAction,
          );
        } else {
          showSocialNotice(
            tRef.current("batchDownloadFailedToast", {
              failed: Math.max(1, result.failed_count),
            }),
            "error",
          );
        }
      } catch (err) {
        showError(err);
      } finally {
        unlisten?.();
        setBatchDownloadProgress(null);
      }
    },
    [batchDownloadProgress, showError, showSocialNotice],
  );

  const handleSaveSelectedToCloud = useCallback(
    async (msgs: MessageDto[]) => {
      if (msgs.length === 0 || savingToCloud) return;
      const cloudThread = threads.find((th) => th.kind === "cloud");
      if (!cloudThread) {
        showSocialNotice(tRef.current("saveToCloudNotFoundError"), "error");
        return;
      }
      setSavingToCloud(true);
      try {
        let savedCount = 0;
        let lastErr: unknown = null;
        for (const msg of msgs) {
          if (msg.is_recalled || msg.send_status) continue;
          const srcTid = msg.thread_id || selectedIdRef.current || selectedId || "";
          try {
            const sent = await bridge.forwardMessage(srcTid, msg.msg_id, cloudThread.id, {
              text: msg.text,
              msgType: msg.msg_type,
              attachmentUrl: msg.attachment_url,
              attachmentName: msg.attachment_name,
            });
            savedCount += 1;
            setThreads((prev) => bumpThreadList(prev, sent, false));
          } catch (err) {
            lastErr = err;
          }
        }
        if (savedCount === 0) {
          throw lastErr ?? new Error(tRef.current("saveToCloudNotFoundError"));
        }
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        showSocialNotice(
          tRef.current("saveToCloudSuccessToast", { count: savedCount }),
          "success",
        );
        if (lastErr && savedCount < msgs.length) {
          showError(lastErr);
        }
      } catch (err) {
        showError(err);
      } finally {
        setSavingToCloud(false);
      }
    },
    [savingToCloud, threads, selectedId, showError, showSocialNotice],
  );

  const handleVotePoll = useCallback(
    async (msg: MessageDto, optionIds: number[]): Promise<boolean | string> => {
      const poll = parsePollPayload(msg);
      if (!poll || poll.poll_id <= 0) return false;
      try {
        const updated = await bridge.votePoll(
          poll.poll_id,
          optionIds,
          msg.thread_id,
          msg.msg_id,
        );
        setMessages((prev) => applyPollUpdateToMessages(prev, poll.poll_id, updated, msg.msg_id));
        return true;
      } catch (err) {
        showError(err);
        return err instanceof Error ? err.message : String(err);
      }
    },
    [showError],
  );

  const handleAddPollOption = useCallback(
    async (
      msg: MessageDto,
      optionText: string,
      votedOptionIds: number[],
    ): Promise<boolean | string> => {
      const poll = parsePollPayload(msg);
      const trimmed = optionText.trim();
      if (!poll || poll.poll_id <= 0 || !trimmed) return false;
      try {
        const updated = await bridge.addPollOptions(
          msg.thread_id,
          poll.poll_id,
          [trimmed],
          votedOptionIds,
          msg.msg_id,
        );
        setMessages((prev) => applyPollUpdateToMessages(prev, poll.poll_id, updated, msg.msg_id));
        return true;
      } catch (err) {
        showError(err);
        return err instanceof Error ? err.message : String(err);
      }
    },
    [showError],
  );

  const handleLockPoll = useCallback(
    async (msg: MessageDto): Promise<boolean | string> => {
      const poll = parsePollPayload(msg);
      if (!poll || poll.poll_id <= 0) return false;
      try {
        const updated = await bridge.lockPoll(msg.thread_id, poll.poll_id, msg.msg_id);
        setMessages((prev) =>
          applyPollUpdateToMessages(prev, poll.poll_id, { ...updated, closed: true }, msg.msg_id),
        );
        return true;
      } catch (err) {
        showError(err);
        return err instanceof Error ? err.message : String(err);
      }
    },
    [showError],
  );

  const handleRefreshPoll = useCallback(
    async (msg: MessageDto, silent = false): Promise<boolean | string> => {
      const poll = parsePollPayload(msg);
      if (!poll || poll.poll_id <= 0) return false;
      try {
        const updated = await bridge.getPollDetail(poll.poll_id, msg.thread_id, msg.msg_id);
        setMessages((prev) => applyPollUpdateToMessages(prev, poll.poll_id, updated, msg.msg_id));
        return true;
      } catch (err) {
        if (!silent) {
          showError(err);
        }
        return err instanceof Error ? err.message : String(err);
      }
    },
    [showError],
  );

  const directDirectory = useMemo(() => {
    const map = new Map<string, { name: string; avatar: string }>();
    for (const th of threads) {
      if (th.kind === "direct" && th.id) {
        map.set(th.id, { name: th.title, avatar: th.avatar });
      }
    }
    return map;
  }, [threads]);

  const activeThreadDetails = useMemo(
    () =>
      activeThread && threadDetails?.thread_id === activeThread.id ? threadDetails : null,
    [activeThread, threadDetails],
  );

  useEffect(() => {
    const supportsServerMediaStore =
      activeThread && (activeThread.kind === "group" || activeThread.kind === "cloud");
    if (!drawerOpen || !authed || !supportsServerMediaStore) {
      return;
    }
    const tid = activeThread.id;
    const tab = detailsTab;
    const existing = serverMediaStoreCacheRef.current[tid]?.[tab];
    if (existing?.fetched) {
      return;
    }
    const apiType = tab === "files" ? "file" : tab === "links" ? "link" : "media";
    let cancelled = false;
    setServerMediaStoreCache((prev) => {
      const prevThread = prev[tid] ?? {};
      const prevTab = prevThread[tab];
      return {
        ...prev,
        [tid]: {
          ...prevThread,
          [tab]: {
            items: prevTab?.items ?? [],
            hasMore: prevTab?.hasMore ?? false,
            lastId: prevTab?.lastId ?? null,
            loading: true,
            fetched: prevTab?.fetched ?? false,
          },
        },
      };
    });
    void bridge
      .fetchMediaStore(tid, apiType, 50, null)
      .then((page) => {
        if (cancelled) return;
        setServerMediaStoreCache((prev) => {
          const next = { ...prev };
          const keys = Object.keys(next);
          if (!next[tid] && keys.length >= 24) {
            delete next[keys[0]];
          }
          next[tid] = {
            ...(next[tid] ?? {}),
            [tab]: {
              items: page.items ?? [],
              hasMore: Boolean(page.has_more && page.last_id),
              lastId: page.last_id ?? null,
              loading: false,
              fetched: true,
            },
          };
          return next;
        });
      })
      .catch(() => {
        if (!cancelled) {
          setServerMediaStoreCache((prev) => {
            const prevThread = prev[tid];
            const prevTab = prevThread?.[tab];
            if (!prevTab) return prev;
            return {
              ...prev,
              [tid]: {
                ...prevThread,
                [tab]: { ...prevTab, loading: false, fetched: true },
              },
            };
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    drawerOpen,
    authed,
    activeThread?.id,
    activeThread?.kind,
    detailsTab,
    serverMediaStoreRefreshTick,
  ]);

  const handleLoadMoreMediaStore = useCallback(() => {
    if (!activeThread) return;
    const tid = activeThread.id;
    const tab = detailsTab;
    const cur = serverMediaStoreCacheRef.current[tid]?.[tab];
    if (!cur || cur.loading || !cur.hasMore || !cur.lastId) {
      return;
    }
    const apiType = tab === "files" ? "file" : tab === "links" ? "link" : "media";
    const cursor = cur.lastId;
    setServerMediaStoreCache((prev) => {
      const prevThread = prev[tid];
      const prevTab = prevThread?.[tab];
      if (!prevTab) return prev;
      return {
        ...prev,
        [tid]: {
          ...prevThread,
          [tab]: { ...prevTab, loading: true },
        },
      };
    });
    void bridge
      .fetchMediaStore(tid, apiType, 50, cursor)
      .then((page) => {
        setServerMediaStoreCache((prev) => {
          const prevThread = prev[tid];
          const prevTab = prevThread?.[tab];
          if (!prevTab) return prev;
          const seen = new Set(prevTab.items.map((x) => x.global_msg_id || x.id || x.src_url));
          const appended = (page.items ?? []).filter((x) => {
            const k = x.global_msg_id || x.id || x.src_url;
            if (!k || seen.has(k)) return false;
            seen.add(k);
            return true;
          });
          return {
            ...prev,
            [tid]: {
              ...prevThread,
              [tab]: {
                ...prevTab,
                items: [...prevTab.items, ...appended],
                hasMore: Boolean(page.has_more && page.last_id && page.last_id !== cursor),
                lastId: page.last_id ?? null,
                loading: false,
                fetched: true,
              },
            },
          };
        });
      })
      .catch(() => {
        setServerMediaStoreCache((prev) => {
          const prevThread = prev[tid];
          const prevTab = prevThread?.[tab];
          if (!prevTab) return prev;
          return {
            ...prev,
            [tid]: {
              ...prevThread,
              [tab]: { ...prevTab, loading: false },
            },
          };
        });
      });
  }, [activeThread, detailsTab]);

  const formatLocalBytes = useCallback((bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }, []);

  const refreshActiveThreadStorageUsage = useCallback(
    async (tid?: string | null) => {
      const targetId = (tid ?? activeThread?.id ?? "").trim();
      if (!targetId) {
        setActiveThreadStorageUsage(null);
        return;
      }
      try {
        const usage = await bridge.mediaGetThreadStorageUsage(targetId);
        if (selectedIdRef.current === targetId) {
          setActiveThreadStorageUsage(usage);
        }
      } catch {
        // Non-fatal storage badge load
      }
    },
    [activeThread?.id],
  );

  useEffect(() => {
    if (!drawerOpen || !activeThread?.id) return;
    void refreshActiveThreadStorageUsage(activeThread.id);
  }, [drawerOpen, activeThread?.id, refreshActiveThreadStorageUsage]);

  useEffect(() => {
    if (!drawerContextMenu) return;
    const dismiss = () => setDrawerContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !isImeComposingEvent(e)) {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }
    };
    window.addEventListener("click", dismiss);
    window.addEventListener("contextmenu", dismiss);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", dismiss);
      window.removeEventListener("contextmenu", dismiss);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [drawerContextMenu]);

  const handleEvictDrawerItemLocal = useCallback(
    async (item: MessageDto) => {
      const tid = item.thread_id || selectedIdRef.current || "";
      if (!tid || !item.msg_id) return;
      try {
        const res = await bridge.mediaEvictMessagesLocal([[tid, item.msg_id]], false);
        if (res.removed_objects > 0) {
          invalidateCachedMediaUrl(item.attachment_url);
          invalidateCachedMediaUrl(item.thumb_url);
          showSocialNotice(
            t("drawerEvictDoneToast", { size: formatLocalBytes(res.freed_bytes) }),
            "success",
          );
        } else if (res.skipped_pinned > 0) {
          showSocialNotice(t("drawerEvictSkippedPinnedToast"), "info");
        } else if (res.skipped_shared > 0) {
          showSocialNotice(t("drawerEvictSkippedSharedToast"), "info");
        } else {
          showSocialNotice(t("drawerEvictNoneLocalToast"), "info");
        }
        void refreshActiveThreadStorageUsage(tid);
      } catch (err) {
        showError(err);
      }
    },
    [formatLocalBytes, refreshActiveThreadStorageUsage, showError, showSocialNotice, t],
  );

  const handleRunThreadCleanup = useCallback(async () => {
    const tid = activeThread?.id;
    if (!tid || threadCleanupBusy) return;
    const kinds: string[] = [];
    if (threadCleanupKinds.photo) kinds.push("photo");
    if (threadCleanupKinds.video) kinds.push("video");
    if (threadCleanupKinds.file) kinds.push("file");
    if (threadCleanupKinds.voice) kinds.push("voice");
    if (kinds.length === 0) return;

    const knownMediaUrls = new Set<string>();
    const collectUrl = (raw?: string | null) => {
      if (raw && raw.trim()) knownMediaUrls.add(raw);
    };
    for (const m of messagesRef.current) {
      if (m.thread_id === tid) {
        collectUrl(m.attachment_url);
        collectUrl(m.thumb_url);
      }
    }
    if (activeThreadDetails && activeThreadDetails.thread_id === tid) {
      for (const it of [
        ...activeThreadDetails.media_items,
        ...activeThreadDetails.file_items,
        ...activeThreadDetails.link_items,
      ]) {
        collectUrl(it.attachment_url);
        collectUrl(it.thumb_url);
      }
    }
    const cachedTabsForThread = serverMediaStoreCacheRef.current[tid];
    if (cachedTabsForThread) {
      for (const tabEntry of Object.values(cachedTabsForThread)) {
        if (!tabEntry) continue;
        for (const s of tabEntry.items) {
          collectUrl(s.src_url);
          collectUrl(s.thumb_url);
        }
      }
    }

    setThreadCleanupBusy(true);
    try {
      const res = await bridge.mediaClearThreadLocal(tid, {
        kinds: kinds.length === 4 ? null : kinds,
        includePinned: threadCleanupIncludePinned,
        deleteMessages: threadCleanupDeleteMsgs,
      });
      setThreadCleanupOpen(false);
      if (res.removed_objects > 0 || res.removed_messages > 0) {
        for (const u of knownMediaUrls) {
          invalidateCachedMediaUrl(u);
        }
      }
      if (res.removed_messages > 0) {
        showSocialNotice(
          t("threadCleanupDoneWithMsgsToast", {
            msgs: res.removed_messages,
            count: res.removed_objects,
            size: formatLocalBytes(res.freed_bytes),
          }),
          "success",
        );
        scheduleRefreshLocalThreads(true);
        // Reload current thread messages, pinned banner, drawer details & media store after deleting media messages
        if (selectedIdRef.current === tid) {
          void bridge
            .loadMessages(tid, undefined, false)
            .then((page) => {
              if (selectedIdRef.current !== tid) return;
              setMessages(
                mergeOutboxIntoMessages(
                  tid,
                  dedupeOptimisticPollMessages(page.messages),
                  outboxByThreadRef.current,
                ),
              );
              setHasMoreHistory(Boolean(page.has_more));
              setHasNewerHistory(false);
            })
            .catch(() => {});
          void bridge
            .getThreadDetails(tid)
            .then((det) => {
              if (selectedIdRef.current === tid) setThreadDetails(det);
            })
            .catch(() => {});
          void refreshPinnedMessages(tid);
          setServerMediaStoreCache((prev) => {
            if (!prev[tid]) return prev;
            const next = { ...prev };
            delete next[tid];
            return next;
          });
          setServerMediaStoreRefreshTick((n) => n + 1);
        }
      } else {
        showSocialNotice(
          t("threadCleanupDoneToast", {
            count: res.removed_objects,
            size: formatLocalBytes(res.freed_bytes),
          }),
          "success",
        );
      }
      void refreshActiveThreadStorageUsage(tid);
    } catch (err) {
      showError(err);
    } finally {
      setThreadCleanupBusy(false);
    }
  }, [
    activeThread?.id,
    activeThreadDetails,
    formatLocalBytes,
    refreshActiveThreadStorageUsage,
    refreshPinnedMessages,
    scheduleRefreshLocalThreads,
    showError,
    showSocialNotice,
    t,
    threadCleanupBusy,
    threadCleanupDeleteMsgs,
    threadCleanupIncludePinned,
    threadCleanupKinds,
  ]);

  const activeMediaStoreByTab = activeThread ? serverMediaStoreCache[activeThread.id] : undefined;
  const activeMediaStoreMediaEntry = activeMediaStoreByTab?.media;
  const activeMediaStoreFilesEntry = activeMediaStoreByTab?.files;
  const activeMediaStoreLinksEntry = activeMediaStoreByTab?.links;
  const currentMediaStoreEntry = activeMediaStoreByTab?.[detailsTab];

  const drawerSenderNameMap = useMemo(() => {
    const map = new Map<string, string>();
    const put = (rawId: string | undefined | null, rawName: string | undefined | null) => {
      const sid = (rawId || "").trim();
      const nm = (rawName || "").trim();
      if (!sid || !nm) return;
      const existing = map.get(sid);
      if (!existing || (existing === sid && nm !== sid)) {
        map.set(sid, nm);
      }
    };
    if (myProfile?.uid) {
      put(myProfile.uid, myProfile.display_name);
    }
    if (activeThread && activeThread.kind === "direct") {
      put(activeThread.id, activeThread.title);
    }
    for (const m of activeThreadDetails?.members ?? []) {
      put(m.id, m.name);
    }
    if (activeThread?.kind === "group") {
      for (const m of groupMembersCache[activeThread.id] ?? []) {
        put(m.id, m.name);
      }
    }
    for (const [uid, info] of directDirectory.entries()) {
      put(uid, info.name);
    }
    for (const m of messages) {
      put(m.sender_id, m.sender_name);
    }
    for (const item of activeThreadDetails?.media_items ?? []) {
      put(item.sender_id, item.sender_name);
    }
    for (const item of activeThreadDetails?.file_items ?? []) {
      put(item.sender_id, item.sender_name);
    }
    for (const item of activeThreadDetails?.link_items ?? []) {
      put(item.sender_id, item.sender_name);
    }
    return map;
  }, [
    activeThread,
    activeThreadDetails?.members,
    activeThreadDetails?.media_items,
    activeThreadDetails?.file_items,
    activeThreadDetails?.link_items,
    groupMembersCache,
    directDirectory,
    myProfile,
    messages,
  ]);

  const drawerAllMediaItems = useMemo(() => {
    const local = activeThreadDetails?.media_items ?? [];
    const srv = activeMediaStoreMediaEntry?.items ?? [];
    const seen = new Set<string>();
    const out: MessageDto[] = [];
    for (const item of local) {
      const k = item.msg_id || item.attachment_url || "";
      if (k) seen.add(k);
      out.push(item);
    }
    for (const s of srv) {
      const msgKey = s.global_msg_id || s.id;
      const k = msgKey || s.src_url || "";
      if (!k || seen.has(k) || !s.src_url) continue;
      seen.add(k);
      const ownerId = (s.owner_id || "").trim();
      out.push({
        msg_id: msgKey || `srv-media-${s.ts}-${out.length}`,
        thread_id: activeThread?.id ?? "",
        sender_id: ownerId,
        sender_name: ownerId ? drawerSenderNameMap.get(ownerId) || "" : "",
        text: s.title || s.file_name || "",
        msg_type:
          s.sub_type === 2 || s.media_type.toLowerCase() === "video"
            ? "chat.video"
            : "chat.photo",
        ts: s.ts,
        is_outgoing: Boolean(ownerId && myProfile?.uid && ownerId === myProfile.uid),
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: s.src_url,
        attachment_name: s.file_name || s.title || null,
        thumb_url: s.thumb_url || null,
        duration_ms: s.duration_ms || null,
      });
    }
    return out;
  }, [
    activeThread?.id,
    activeThreadDetails?.media_items,
    activeMediaStoreMediaEntry?.items,
    drawerSenderNameMap,
    myProfile?.uid,
  ]);

  const drawerAllFileItems = useMemo(() => {
    const local = activeThreadDetails?.file_items ?? [];
    const srv = activeMediaStoreFilesEntry?.items ?? [];
    const seen = new Set<string>();
    const out: MessageDto[] = [];
    for (const item of local) {
      const k = item.msg_id || item.attachment_url || "";
      if (k) seen.add(k);
      out.push(item);
    }
    for (const s of srv) {
      const msgKey = s.global_msg_id || s.id;
      const k = msgKey || s.src_url || "";
      if (!k || seen.has(k) || !s.src_url) continue;
      seen.add(k);
      const ownerId = (s.owner_id || "").trim();
      out.push({
        msg_id: msgKey || `srv-file-${s.ts}-${out.length}`,
        thread_id: activeThread?.id ?? "",
        sender_id: ownerId,
        sender_name: ownerId ? drawerSenderNameMap.get(ownerId) || "" : "",
        text: s.file_name || s.title || s.src_url,
        msg_type: "share.file",
        ts: s.ts,
        is_outgoing: Boolean(ownerId && myProfile?.uid && ownerId === myProfile.uid),
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: s.src_url,
        attachment_name: s.file_name || s.title || null,
      });
    }
    return out;
  }, [
    activeThread?.id,
    activeThreadDetails?.file_items,
    activeMediaStoreFilesEntry?.items,
    drawerSenderNameMap,
    myProfile?.uid,
  ]);

  const drawerAllLinkItems = useMemo(() => {
    const local = activeThreadDetails?.link_items ?? [];
    const srv = activeMediaStoreLinksEntry?.items ?? [];
    const seen = new Set<string>();
    const out: MessageDto[] = [];
    for (const item of local) {
      const k = item.msg_id || item.attachment_url || item.text || "";
      if (k) seen.add(k);
      out.push(item);
    }
    for (const s of srv) {
      const msgKey = s.global_msg_id || s.id;
      const k = msgKey || s.src_url || "";
      if (!k || seen.has(k) || !s.src_url) continue;
      seen.add(k);
      const ownerId = (s.owner_id || "").trim();
      out.push({
        msg_id: msgKey || `srv-link-${s.ts}-${out.length}`,
        thread_id: activeThread?.id ?? "",
        sender_id: ownerId,
        sender_name: ownerId ? drawerSenderNameMap.get(ownerId) || "" : "",
        text: s.src_url,
        msg_type: "chat.link",
        ts: s.ts,
        is_outgoing: Boolean(ownerId && myProfile?.uid && ownerId === myProfile.uid),
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: s.src_url,
        attachment_name: s.title || s.file_name || s.src_url,
        thumb_url: s.thumb_url || null,
      });
    }
    return out;
  }, [
    activeThread?.id,
    activeThreadDetails?.link_items,
    activeMediaStoreLinksEntry?.items,
    drawerSenderNameMap,
    myProfile?.uid,
  ]);

  const drawerSenderOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    const sources: MessageDto[] = [
      ...drawerAllMediaItems,
      ...drawerAllFileItems,
      ...drawerAllLinkItems,
    ];
    for (const item of sources) {
      const sid = (item.sender_id || "").trim();
      if (!sid) continue;
      const resolvedName =
        (item.sender_name || "").trim() || drawerSenderNameMap.get(sid) || sid;
      const prev = map.get(sid);
      if (prev) {
        prev.count += 1;
        if (prev.name === sid && resolvedName !== sid) prev.name = resolvedName;
      } else {
        map.set(sid, { id: sid, name: resolvedName, count: 1 });
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    );
  }, [drawerAllMediaItems, drawerAllFileItems, drawerAllLinkItems, drawerSenderNameMap]);

  const drawerMediaItems = useMemo(() => {
    const q = drawerMediaQuery.trim();
    const sender = drawerSenderFilter.trim();
    return drawerAllMediaItems.filter((item) => {
      if (sender && (item.sender_id || "").trim() !== sender) return false;
      if (q && !matchesSearchQuery(`${item.attachment_name || ""}\n${item.text || ""}`, q)) {
        return false;
      }
      return true;
    });
  }, [drawerAllMediaItems, drawerMediaQuery, drawerSenderFilter]);

  const drawerFileItems = useMemo(() => {
    const q = drawerMediaQuery.trim();
    const sender = drawerSenderFilter.trim();
    return drawerAllFileItems.filter((item) => {
      if (sender && (item.sender_id || "").trim() !== sender) return false;
      if (drawerFileSubFilter !== "all") {
        const ext = (item.attachment_name || item.text || "")
          .trim()
          .split(".")
          .pop()
          ?.toLowerCase() ?? "";
        if (
          drawerFileSubFilter === "doc" &&
          ![
            "pdf",
            "doc",
            "docx",
            "docm",
            "xls",
            "xlsx",
            "xlsm",
            "xlsb",
            "csv",
            "ppt",
            "pptx",
            "txt",
            "rtf",
            "md",
          ].includes(ext)
        ) {
          return false;
        }
        if (
          drawerFileSubFilter === "archive" &&
          !["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "zst"].includes(ext)
        ) {
          return false;
        }
      }
      if (q && !matchesSearchQuery(`${item.attachment_name || ""}\n${item.text || ""}`, q)) {
        return false;
      }
      return true;
    });
  }, [drawerAllFileItems, drawerMediaQuery, drawerSenderFilter, drawerFileSubFilter]);

  const drawerLinkItems = useMemo(() => {
    const q = drawerMediaQuery.trim();
    const sender = drawerSenderFilter.trim();
    return drawerAllLinkItems.filter((item) => {
      if (sender && (item.sender_id || "").trim() !== sender) return false;
      if (
        q &&
        !matchesSearchQuery(
          `${item.attachment_name || ""}\n${item.text || ""}\n${item.attachment_url || ""}`,
          q,
        )
      ) {
        return false;
      }
      return true;
    });
  }, [drawerAllLinkItems, drawerMediaQuery, drawerSenderFilter]);

  const formatTypingForThread = useCallback(
    (thread: ThreadDto): string | null => {
      const typers = typingByThread[thread.id];
      if (!typers || typers.length === 0) return null;
      if (thread.kind === "direct") {
        return t("typingDirect");
      }
      if (typers.length === 1) {
        const sid = typers[0].senderId;
        const memberName =
          groupMembersCache[thread.id]?.find((m) => m.id === sid)?.name ||
          (activeThreadDetails?.thread_id === thread.id
            ? activeThreadDetails.members.find((m) => m.id === sid)?.name
            : undefined) ||
          threads.find((th) => th.id === sid)?.title ||
          "";
        return memberName ? t("typingSingle", { name: memberName }) : t("typingDirect");
      }
      return t("typingMany", { count: typers.length });
    },
    [typingByThread, groupMembersCache, activeThreadDetails, threads, t],
  );

  const handleSaveAlias = useCallback(async () => {
    if (!activeThread || activeThread.kind !== "direct" || aliasSaving) return;
    const nextAlias = aliasDraft.trim();
    setAliasSaving(true);
    try {
      await bridge.setContactAlias(activeThread.id, nextAlias);
      setAliasEditing(false);
      scheduleRefreshLocalThreads();
      showSocialNotice(
        nextAlias ? tRef.current("contactAliasSaved") : tRef.current("contactAliasCleared"),
        "success",
      );
    } catch (err) {
      showError(err);
    } finally {
      setAliasSaving(false);
    }
  }, [activeThread, aliasDraft, aliasSaving, scheduleRefreshLocalThreads, showSocialNotice, showError]);

  const inChatSenderOptions = useMemo(() => {
    if (!activeThread) return [];
    const map = new Map<string, string>();
    if (myProfile?.uid) {
      map.set(myProfile.uid, myProfile.display_name || "Bạn");
    }
    if (activeThread.kind === "direct") {
      map.set(activeThread.id, activeThread.title);
    } else if (activeThread.kind === "group") {
      const members = activeThreadDetails?.members ?? groupMembersCache[activeThread.id] ?? [];
      for (const m of members) {
        if (m.id) map.set(m.id, m.name || m.id);
      }
    }
    for (const m of messages) {
      if (m.sender_id && !map.has(m.sender_id)) {
        map.set(m.sender_id, m.sender_name || m.sender_id);
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [activeThread, myProfile, activeThreadDetails?.members, groupMembersCache, messages]);

  const activeMentionMembers = useMemo<ThreadMemberDto[]>(() => {
    if (!activeThread || activeThread.kind !== "group") return [];
    if (activeThreadDetails && activeThreadDetails.members.length > 0) {
      return activeThreadDetails.members;
    }
    return groupMembersCache[activeThread.id] ?? [];
  }, [activeThread, activeThreadDetails, groupMembersCache]);

  const canManageActivePolls = useMemo(() => {
    if (!activeThread || activeThread.kind !== "group" || !myProfile?.uid) return false;
    const uid = myProfile.uid;
    if (activeThreadDetails?.creator_id && activeThreadDetails.creator_id === uid) return true;
    if (activeThreadDetails?.admin_ids?.includes(uid)) return true;
    const meMember = activeMentionMembers.find((m) => m.id === uid);
    const role = (meMember?.role || "").toLowerCase();
    return role === "creator" || role === "owner" || role === "admin" || role === "deputy";
  }, [activeThread, activeThreadDetails, activeMentionMembers, myProfile?.uid]);

  const composerMentionMembers = useMemo<ThreadMemberDto[]>(
    () =>
      buildComposerMentionMembers({
        thread: activeThread,
        groupMembers: activeMentionMembers,
        messages,
        selfUid: myProfile?.uid,
        directDirectory,
        mentionAllRole: lang === "vi" ? "Mọi người" : lang === "ko" ? "모두" : "Everyone",
      }),
    [activeThread, activeMentionMembers, messages, myProfile?.uid, directDirectory, lang],
  );

  const messageMentionCandidates = useMemo(() => {
    const byId = new Map<string, { id: string; name: string }>();
    const add = (id: string | undefined, name: string | undefined) => {
      const uid = (id || "").trim();
      if (!uid) return;
      let nm = (name || "").normalize("NFC").trim();
      const dirEntry = directDirectory.get(uid);
      if (
        isPlaceholderMemberName(nm) &&
        dirEntry?.name &&
        !isPlaceholderMemberName(dirEntry.name)
      ) {
        nm = dirEntry.name.normalize("NFC").trim();
      }
      if (!nm || isPlaceholderMemberName(nm)) return;
      const existing = byId.get(uid);
      if (!existing || nm.length > existing.name.length) {
        byId.set(uid, { id: uid, name: nm });
      }
    };
    for (const m of activeMentionMembers) {
      add(m.id, m.name);
    }
    for (const msg of messages) {
      add(msg.sender_id, msg.sender_name);
    }
    if (myProfile) {
      add(myProfile.uid, myProfile.display_name);
    }
    if (activeThread && activeThread.kind === "direct") {
      add(activeThread.id, activeThread.title);
    }
    const nextList = Array.from(byId.values());
    const prevList = prevMessageMentionCandidatesRef.current;
    if (
      prevList.length === nextList.length &&
      prevList.every((item, idx) => item.id === nextList[idx].id && item.name === nextList[idx].name)
    ) {
      return prevList;
    }
    prevMessageMentionCandidatesRef.current = nextList;
    return nextList;
  }, [activeMentionMembers, messages, myProfile, activeThread, directDirectory]);

  const activePinnedIdx =
    pinnedMessages.length > 0 ? pinnedIdx % pinnedMessages.length : 0;
  const currentPinned =
    pinnedMessages.length > 0 ? pinnedMessages[activePinnedIdx] : null;
  const isPinBannerDismissed = useMemo(() => {
    if (!activeThread || pinnedMessages.length === 0) return false;
    const dismissedIds = dismissedPinBannerByThread[activeThread.id];
    if (!dismissedIds || dismissedIds.length === 0) return false;
    const dismissedSet = new Set(dismissedIds);
    // Automatically restore banner if any new pinned message arrived since dismissal
    return pinnedMessages.every((pm) => dismissedSet.has(pm.msg_id));
  }, [activeThread, pinnedMessages, dismissedPinBannerByThread]);

  const replyGraph = useMemo(() => {
    const byId = new Map<string, MessageDto>();
    for (const m of messages) {
      byId.set(m.msg_id, m);
    }
    const resolveRoot = (msgId: string): string => {
      let cur = msgId;
      const visited = new Set<string>([cur]);
      while (true) {
        const node = byId.get(cur);
        const parentId = node?.quote?.msg_id || localThreadLinks[cur];
        if (!parentId || !byId.has(parentId) || visited.has(parentId)) {
          return cur;
        }
        visited.add(parentId);
        cur = parentId;
      }
    };
    const repliesByRoot: Record<string, MessageDto[]> = {};
    for (const m of messages) {
      const parentId = m.quote?.msg_id || localThreadLinks[m.msg_id];
      if (!parentId) continue;
      const rootId = byId.has(parentId) ? resolveRoot(parentId) : parentId;
      if (!repliesByRoot[rootId]) repliesByRoot[rootId] = [];
      repliesByRoot[rootId].push(m);
    }
    return { byId, resolveRoot, repliesByRoot };
  }, [messages, localThreadLinks]);

  const timelineEntries = useMemo(() => {
    const replyCountByMsg: Record<string, number> = {};
    for (const [rootId, replies] of Object.entries(replyGraph.repliesByRoot)) {
      if (replies.length > 0) replyCountByMsg[rootId] = replies.length;
    }
    return groupTimelineEntries(visibleMessages, {
      firstUnreadMsgId,
      unreadDividerCount,
      replyCountByMsg,
      dayKeyFn: dayKey,
    });
  }, [visibleMessages, firstUnreadMsgId, unreadDividerCount, replyGraph.repliesByRoot]);

  const activeThreadKindForLayout = activeThread?.kind ?? "direct";
  const { timelineMeta, timelineKeys, timelineEstimates, msgIdToEntryIndex } = useMemo(() => {
    const meta: TimelineEntryMeta[] = new Array(timelineEntries.length);
    const keys: string[] = new Array(timelineEntries.length);
    const estimates: number[] = new Array(timelineEntries.length);
    const idMap = new Map<string, number>();

    for (let i = 0; i < timelineEntries.length; i++) {
      const entry = timelineEntries[i];
      const firstMsg = entry.kind === "album" ? entry.messages[0] : entry.msg;
      const lastMsg =
        entry.kind === "album" ? entry.messages[entry.messages.length - 1] : entry.msg;
      const firstIdx = entry.kind === "album" ? entry.firstIndex : entry.index;
      const lastIdx = entry.kind === "album" ? entry.lastIndex : entry.index;
      const prev = firstIdx > 0 ? visibleMessages[firstIdx - 1] : null;
      const next = lastIdx < visibleMessages.length - 1 ? visibleMessages[lastIdx + 1] : null;
      const dayKeyStr = dayKey(firstMsg.ts);
      const showDate = !prev || dayKey(prev.ts) !== dayKeyStr;
      const showUnread = firstUnreadMsgId === firstMsg.msg_id && unreadDividerCount > 0;
      const groupedWithPrev =
        !!prev &&
        !showDate &&
        !showUnread &&
        prev.sender_id === firstMsg.sender_id &&
        prev.is_outgoing === firstMsg.is_outgoing &&
        firstMsg.ts - prev.ts < 300_000;
      const nextShowDate = !next || dayKey(lastMsg.ts) !== dayKey(next.ts);
      const nextShowUnread = Boolean(
        next && firstUnreadMsgId === next.msg_id && unreadDividerCount > 0,
      );
      const groupedWithNext =
        !!next &&
        !nextShowDate &&
        !nextShowUnread &&
        next.sender_id === lastMsg.sender_id &&
        next.is_outgoing === lastMsg.is_outgoing &&
        next.ts - lastMsg.ts < 300_000;
      const key = getTimelineEntryKey(entry);
      const est = estimateTimelineEntryHeight(entry, {
        showDate,
        showUnread,
        isGroupIncoming:
          activeThreadKindForLayout === "group" && !firstMsg.is_outgoing && !groupedWithPrev,
      });

      meta[i] = {
        entry,
        key,
        firstMsg,
        lastMsg,
        firstIdx,
        lastIdx,
        showDate,
        showUnread,
        groupedWithPrev,
        groupedWithNext,
        dayKeyStr,
        firstMsgTs: firstMsg.ts,
      };
      keys[i] = key;
      estimates[i] = est;

      if (entry.kind === "album") {
        for (const m of entry.messages) {
          idMap.set(m.msg_id, i);
        }
      } else {
        idMap.set(entry.msg.msg_id, i);
      }
    }
    return {
      timelineMeta: meta,
      timelineKeys: keys,
      timelineEstimates: estimates,
      msgIdToEntryIndex: idMap,
    };
  }, [
    timelineEntries,
    visibleMessages,
    firstUnreadMsgId,
    unreadDividerCount,
    activeThreadKindForLayout,
  ]);

  const { entrySelectableIds, orderedSelectableMsgIds } = useMemo(() => {
    const byEntry: string[][] = new Array(timelineMeta.length);
    const flat: string[] = [];
    for (let i = 0; i < timelineMeta.length; i++) {
      const ids = getEntrySelectableMsgIds(timelineMeta[i].entry, {
        blockedStickerRules: blockedStickersCfg.rules,
        blockedStickerMode: blockedStickersCfg.mode,
      });
      byEntry[i] = ids;
      for (const id of ids) {
        flat.push(id);
      }
    }
    return { entrySelectableIds: byEntry, orderedSelectableMsgIds: flat };
  }, [timelineMeta, blockedStickersCfg.rules, blockedStickersCfg.mode]);
  orderedSelectableMsgIdsRef.current = orderedSelectableMsgIds;

  const { handleTimelineMouseDown, handleTimelineClickCapture } = useTimelineDragSelect({
    enabled: Boolean(authed && !effectiveLocked && activeThread && !hasBlockingOverlay),
    selectMode,
    selectedMsgIds,
    scrollContainerRef,
    messagesContentRef,
    virtualTimelineRef,
    stickToBottomRef,
    entrySelectableIds,
    msgIdToEntryIndex,
    onSetSelectMode: setSelectMode,
    onSetSelectedMsgIds: setSelectedMsgIds,
    onUpdateLastAnchor: (msgId) => {
      lastSelectAnchorMsgIdRef.current = msgId;
    },
  });

  // Track viewport height of scrollContainerRef cleanly across window/drawer resizes.
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    virtualTimelineRef.current?.handleViewportResize(el.clientHeight || 720);
    const ro = new ResizeObserver(() => {
      virtualTimelineRef.current?.handleViewportResize(el.clientHeight || 720);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [selectedId, chatStageVisible]);

  const activeThreadRootMsg = useMemo(() => {
    if (!activeThreadRootId) return null;
    const hit = replyGraph.byId.get(activeThreadRootId);
    if (hit) return hit;
    const childList = replyGraph.repliesByRoot[activeThreadRootId];
    const firstQuote = childList?.[0]?.quote;
    if (!firstQuote) return null;
    return {
      msg_id: activeThreadRootId,
      thread_id: selectedId ?? "",
      sender_id: "",
      sender_name: firstQuote.sender_name || "Tin nhắn gốc",
      text: firstQuote.snippet,
      msg_type: "chat.text",
      ts: childList[0].ts,
      is_outgoing: false,
      is_recalled: false,
      is_pinned: false,
      quote: null,
      reactions: [],
      attachment_url: null,
      attachment_name: null,
    } satisfies MessageDto;
  }, [activeThreadRootId, replyGraph, selectedId]);

  replyGraphRef.current = replyGraph;

  const handleOpenReplyThread = useCallback((target: MessageDto) => {
    const graph = replyGraphRef.current;
    if (!graph) {
      setActiveThreadRootId(target.msg_id);
      return;
    }
    const hasOwnReplies = (graph.repliesByRoot[target.msg_id]?.length ?? 0) > 0;
    const rootId =
      hasOwnReplies || !target.quote?.msg_id
        ? target.msg_id
        : graph.byId.has(target.quote.msg_id)
          ? graph.resolveRoot(target.quote.msg_id)
          : target.quote.msg_id;
    setActiveThreadRootId(rootId);
  }, []);

  const persistLocalThreadLink = useCallback((msgId: string, rootMsgId: string, replaceTempId?: string) => {
    setLocalThreadLinks((prev) => {
      const nextMap: Record<string, string> = { ...prev };
      if (replaceTempId && replaceTempId !== msgId) {
        delete nextMap[replaceTempId];
      }
      nextMap[msgId] = rootMsgId;
      const entries = Object.entries(nextMap).slice(-500);
      const next = Object.fromEntries(entries);
      try {
        localStorage.setItem("litechat.threadLinks", JSON.stringify(next));
      } catch {
        // Ignore quota limits
      }
      return next;
    });
  }, []);

  persistLocalThreadLinkRef.current = persistLocalThreadLink;

  const handleSendAttachment = useCallback(
    async (
      att: PendingAttachment,
      caption: string,
      opts?: {
        threadId?: string;
        rootMsgId?: string;
        clientId?: number;
        normalizedBytes?: Uint8Array;
        normalizedFileName?: string;
        album?: PhotoAlbumBundle | null;
      },
    ): Promise<MessageDto | false> => {
      const targetThreadId = opts?.threadId || selectedIdRef.current;
      if (!targetThreadId) return false;
      const cleanCaption = caption.trim();
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);

      const clientId =
        opts?.clientId ?? generateStableClientId(Date.now() + serverClockOffsetMsRef.current);
      const tempId = `opt-att-${Date.now()}-${++outboxSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
      const initialFileName = opts?.normalizedFileName || att.fileName;
      const isVideoAtt = !att.isImage && isVideoFileName(initialFileName);
      const ownedPreviewUrl =
        att.kind === "raw" && att.isImage ? URL.createObjectURL(att.file) : null;
      const optimistic: MessageDto = {
        msg_id: tempId,
        cli_msg_id: String(clientId),
        thread_id: targetThreadId,
        sender_id: myProfileRef.current?.uid || "me",
        sender_name: "Bạn",
        text: att.isImage
          ? cleanCaption || "[Hình ảnh]"
          : isVideoAtt
            ? cleanCaption || `[Video] ${initialFileName}`
            : cleanCaption
              ? `[Tập tin] ${initialFileName}\n${cleanCaption}`
              : `[Tập tin] ${initialFileName}`,
        msg_type: att.isImage ? "chat.photo" : isVideoAtt ? "chat.video" : "chat.file",
        ts: nextOptimisticTs(targetThreadId),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: ownedPreviewUrl,
        attachment_name: initialFileName,
        send_status: "sending",
        group_layout_id: opts?.album?.group_layout_id ?? null,
      };

      commitOutbox(
        upsertOutboxEntry(outboxByThreadRef.current, {
          msg: optimistic,
          clientId,
          attachment: {
            att,
            caption,
            ownedPreviewUrl,
            rootMsgId: opts?.rootMsgId,
            normalizedBytes: opts?.normalizedBytes,
            normalizedFileName: opts?.normalizedFileName,
            album: opts?.album ?? null,
          },
        }),
      );

      if (opts?.rootMsgId) {
        persistLocalThreadLink(tempId, opts.rootMsgId);
      }
      if (selectedIdRef.current === targetThreadId) {
        setMessages((prev) => upsertMsg(prev, optimistic));
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 24);
      }
      setThreads((prev) => bumpThreadList(prev, optimistic, false));

      const prevQueue = attachmentUploadQueueRef.current.get(targetThreadId) ?? Promise.resolve();
      const uploadTask = prevQueue
        .catch(() => undefined)
        .then(async () => {
          // Yield a paint tick so the cleared composer and optimistic photo render immediately.
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          if (
            !authedRef.current ||
            reconciledOutboxIdsRef.current.has(tempId) ||
            !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
          ) {
            return;
          }
          const uploadId = `up-${Date.now()}-${++uploadSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
          const stagedUploadRef: { stageId: string | null } = { stageId: null };
          let uploadSucceeded = false;
          activeAttachmentUploadIdsRef.current.add(tempId);
          setActiveAttachmentUploadIds((prev) => {
            const next = new Set(prev);
            next.add(tempId);
            return next;
          });
          try {
            let activeClientId = clientId;
            let cachedRawBytes: Uint8Array | null = opts?.normalizedBytes ?? null;
            let effectiveFileName = opts?.normalizedFileName || att.fileName;
            let extractedVideoMeta: ExtractedVideoMeta | null = null;
            if (isVideoAtt) {
              try {
                if (att.kind === "raw") {
                  extractedVideoMeta = await extractVideoMetaFromFile(att.file);
                } else if (att.kind === "path") {
                  const localUrl = await buildTezaLocalAttachmentUrl(att.path);
                  if (localUrl) {
                    extractedVideoMeta = await extractVideoMetaFromUrl(localUrl);
                  }
                }
              } catch {
                extractedVideoMeta = null;
              }
              if (
                !authedRef.current ||
                reconciledOutboxIdsRef.current.has(tempId) ||
                !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
              ) {
                return;
              }
            }
            if (att.kind === "raw" && !cachedRawBytes) {
              if (
                att.isImage &&
                !att.skipNormalize &&
                att.sizeBytes > 0 &&
                att.sizeBytes <= 25 * 1024 * 1024
              ) {
                const rawBytes = new Uint8Array(await att.file.arrayBuffer());
                const prepared = await normalizePhotoBytesForUpload(
                  rawBytes,
                  att.fileName,
                  att.file.type,
                );
                cachedRawBytes = prepared.bytes;
                effectiveFileName = prepared.fileName;
              } else {
                // Stream large non-image files, huge images, and already-optimized screenshots
                // directly without re-decoding in WebView.
                effectiveFileName = att.fileName;
              }
              if (
                !authedRef.current ||
                reconciledOutboxIdsRef.current.has(tempId) ||
                !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
              ) {
                return;
              }
              // Cache prepared bytes & filename on the outbox entry so manual retry skips re-encoding.
              const curEntry = findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId);
              if (curEntry?.attachment && cachedRawBytes) {
                commitOutbox(
                  upsertOutboxEntry(outboxByThreadRef.current, {
                    ...curEntry,
                    msg: {
                      ...curEntry.msg,
                      attachment_name: effectiveFileName,
                    },
                    attachment: {
                      ...curEntry.attachment,
                      normalizedBytes: cachedRawBytes,
                      normalizedFileName: effectiveFileName,
                    },
                  }),
                );
              }
            } else if (
              att.kind === "path" &&
              att.isImage &&
              !att.skipNormalize &&
              !cachedRawBytes &&
              !/\.gif$/i.test(att.fileName) &&
              att.sizeBytes > 0 &&
              att.sizeBytes <= 25 * 1024 * 1024
            ) {
              // Prepare oversized (>5 MiB / >2560px) or non-JPEG/PNG (.webp/.bmp/.jfif) photos
              // selected from file picker / OS drag-drop via Canvas HD normalization; compliant
              // JPEG/PNG files return `normalized: false` and keep streaming directly from disk.
              try {
                const dataUrl = await bridge.readAttachmentImageDataUrl(att.path);
                const decoded = decodeBase64DataUrl(dataUrl);
                if (decoded && decoded.bytes.byteLength > 0) {
                  const prepared = await normalizePhotoBytesForUpload(
                    decoded.bytes,
                    att.fileName,
                    decoded.mimeType,
                  );
                  if (prepared.normalized) {
                    cachedRawBytes = prepared.bytes;
                    effectiveFileName = prepared.fileName;
                    const curEntry = findOutboxEntry(
                      outboxByThreadRef.current,
                      tempId,
                      targetThreadId,
                    );
                    if (curEntry?.attachment) {
                      commitOutbox(
                        upsertOutboxEntry(outboxByThreadRef.current, {
                          ...curEntry,
                          msg: {
                            ...curEntry.msg,
                            attachment_name: effectiveFileName,
                          },
                          attachment: {
                            ...curEntry.attachment,
                            normalizedBytes: cachedRawBytes,
                            normalizedFileName: effectiveFileName,
                          },
                        }),
                      );
                    }
                  }
                }
              } catch {
                // Best-effort: fall back to direct path upload if preview decode fails.
              }
              if (
                !authedRef.current ||
                reconciledOutboxIdsRef.current.has(tempId) ||
                !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
              ) {
                return;
              }
            }
            const msg = await runAttachmentSendWithAutoRetry(
              async (attempt) => {
                if (att.kind === "path" && !cachedRawBytes) {
                  if (isVideoAtt) {
                    return bridge.sendVideo(targetThreadId, att.path, caption, {
                      durationMs:
                        extractedVideoMeta && extractedVideoMeta.durationMs > 0
                          ? extractedVideoMeta.durationMs
                          : undefined,
                      width:
                        extractedVideoMeta && extractedVideoMeta.width > 0
                          ? extractedVideoMeta.width
                          : undefined,
                      height:
                        extractedVideoMeta && extractedVideoMeta.height > 0
                          ? extractedVideoMeta.height
                          : undefined,
                      thumbBase64: extractedVideoMeta?.thumbBase64 ?? null,
                      uploadId,
                      clientId: activeClientId,
                    });
                  }
                  return bridge.sendAttachmentPath(
                    targetThreadId,
                    att.path,
                    caption,
                    attempt,
                    uploadId,
                    activeClientId,
                    opts?.album ?? null,
                  );
                }
                return bridge.sendRawAttachment(
                  targetThreadId,
                  effectiveFileName,
                  cachedRawBytes ?? (att.kind === "raw" ? att.file : new Uint8Array(0)),
                  caption,
                  ownedPreviewUrl,
                  attempt,
                  uploadId,
                  activeClientId,
                  stagedUploadRef,
                  opts?.album ?? null,
                  isVideoAtt ? extractedVideoMeta : null,
                );
              },
              {
                maxRetries: ATTACHMENT_AUTO_RETRY_MAX,
                isRetryable: (err) =>
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  !cancelledUploadIdsRef.current.has(uploadId) &&
                  !isUploadCancelledError(err) &&
                  !isRestrictedExtensionError(err) &&
                  isRetryableAttachmentSendError(err),
                shouldContinue: () =>
                  authedRef.current &&
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  !cancelledUploadIdsRef.current.has(uploadId) &&
                  Boolean(findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)),
                onBeforeRetry: (retryNumber, retryMax, err) => {
                  if (shouldRegenerateAttachmentClientIdOnRetry(err)) {
                    activeClientId = generateStableClientId(
                      Date.now() + serverClockOffsetMsRef.current,
                    );
                    const curEntry = findOutboxEntry(
                      outboxByThreadRef.current,
                      tempId,
                      targetThreadId,
                    );
                    if (curEntry) {
                      commitOutbox(
                        upsertOutboxEntry(outboxByThreadRef.current, {
                          ...curEntry,
                          clientId: activeClientId,
                          msg: {
                            ...curEntry.msg,
                            cli_msg_id: String(activeClientId),
                          },
                        }),
                      );
                    }
                  }
                  const { next, updated } = updateOutboxRetryState(
                    outboxByThreadRef.current,
                    targetThreadId,
                    tempId,
                    retryNumber,
                    retryMax,
                  );
                  if (!updated) return;
                  commitOutbox(next);
                  if (selectedIdRef.current === targetThreadId) {
                    const retryMsg = updated.msg;
                    setMessages((prev) =>
                      prev.some((m) => m.msg_id === tempId)
                        ? prev.map((m) => (m.msg_id === tempId ? retryMsg : m))
                        : upsertMsg(prev, retryMsg),
                    );
                  }
                },
              },
            );
            uploadSucceeded = true;
            if (!authedRef.current) return;
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) =>
                  mergeOutboxIntoMessages(
                    targetThreadId,
                    upsertMsg(
                      prev.filter((m) => m.msg_id !== tempId),
                      msg,
                    ),
                    outboxByThreadRef.current,
                  ),
                );
              }
              if (ownedPreviewUrl && msg.attachment_url !== ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
            const removedRes = removeOutboxEntry(
              outboxByThreadRef.current,
              tempId,
              targetThreadId,
            );
            commitOutbox(removedRes.next);
            if (!removedRes.removed) {
              if (ownedPreviewUrl && msg.attachment_url !== ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
            if (opts?.rootMsgId) {
              persistLocalThreadLink(msg.msg_id, opts.rootMsgId, tempId);
            }
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                mergeOutboxIntoMessages(
                  targetThreadId,
                  upsertMsg(
                    prev.filter((m) => m.msg_id !== tempId),
                    msg,
                  ),
                  outboxByThreadRef.current,
                ),
              );
              setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
            }
            setThreads((prev) => bumpThreadList(prev, msg, false));
            setDetailsRefreshTick((n) => n + 1);
            if (ownedPreviewUrl && msg.attachment_url !== ownedPreviewUrl) {
              window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
            }
          } catch (err) {
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) => prev.filter((m) => m.msg_id !== tempId));
              }
              if (ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
            const wasCancelled =
              cancelledUploadIdsRef.current.has(uploadId) ||
              isUploadCancelledError(err);
            if (wasCancelled) {
              const removedRes = removeOutboxEntry(
                outboxByThreadRef.current,
                tempId,
                targetThreadId,
              );
              commitOutbox(removedRes.next);
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) => prev.filter((m) => m.msg_id !== tempId));
              }
              if (ownedPreviewUrl) {
                window.setTimeout(() => URL.revokeObjectURL(ownedPreviewUrl), 800);
              }
              return;
            }
            const errMsg = String(err);
            const { next, updated } = markOutboxFailed(
              outboxByThreadRef.current,
              targetThreadId,
              tempId,
              errMsg,
            );
            if (!updated) {
              return;
            }
            commitOutbox(next);
            const failedMsg = updated.msg;
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                prev.some((m) => m.msg_id === tempId)
                  ? prev.map((m) => (m.msg_id === tempId ? failedMsg : m))
                  : upsertMsg(prev, failedMsg),
              );
              showError(err);
            } else {
              const targetTitle = threadsRef.current.find((th) => th.id === targetThreadId)?.title;
              showError(
                targetTitle
                  ? tRef.current("sendFailedInThreadToast", { title: targetTitle, error: errMsg })
                  : err,
              );
            }
          } finally {
            if (!uploadSucceeded && stagedUploadRef.stageId) {
              const sid = stagedUploadRef.stageId;
              stagedUploadRef.stageId = null;
              void bridge.abortStagedRawUpload(sid);
            }
            cancelledUploadIdsRef.current.delete(uploadId);
            setActiveUploads((prev) => removeUploadProgress(prev, uploadId));
            activeAttachmentUploadIdsRef.current.delete(tempId);
            setActiveAttachmentUploadIds((prev) => {
              if (!prev.has(tempId)) return prev;
              const next = new Set(prev);
              next.delete(tempId);
              return next;
            });
          }
        })
        .finally(() => {
          if (attachmentUploadQueueRef.current.get(targetThreadId) === uploadTask) {
            attachmentUploadQueueRef.current.delete(targetThreadId);
          }
        });
      attachmentUploadQueueRef.current.set(targetThreadId, uploadTask);

      return optimistic;
    },
    [commitOutbox, completeMarkReadForThread, nextOptimisticTs, persistLocalThreadLink, showError],
  );

  handleSendAttachmentRef.current = handleSendAttachment;

  const handleSendVoice = useCallback(
    async (res: VoiceRecordingResult) => {
      const targetThreadId = selectedIdRef.current;
      if (!targetThreadId) {
        throw new Error("Thiếu mã hội thoại");
      }
      setReplyTo(null);
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);
      const sent = await bridge.sendVoiceMessage(
        targetThreadId,
        res.audioBase64,
        res.mimeType,
        res.durationMs,
      );
      if (selectedIdRef.current === targetThreadId) {
        setMessages((prev) => upsertMsg(prev, sent));
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
      }
      setThreads((prev) => bumpThreadList(prev, sent, false));
      setDetailsRefreshTick((n) => n + 1);
    },
    [completeMarkReadForThread],
  );

  const draftTranslateConfig = useMemo(
    () => ({
      hasDeeplKey: Boolean(translateCfg?.has_deepl_key),
      aiEnabled: Boolean(aiConfig?.enabled),
      relayEnabled: Boolean(relayCfg?.enabled),
      defaultTargetLang: lang === "en" ? "VI" : "EN",
    }),
    [translateCfg?.has_deepl_key, aiConfig?.enabled, relayCfg?.enabled, lang],
  );

  const handleSendGif = useCallback(
    async (
      gif: GifItem,
      opts?: { threadId?: string; rootMsgId?: string; clientId?: number },
    ): Promise<MessageDto | false> => {
      const targetThreadId = opts?.threadId || selectedIdRef.current;
      if (!targetThreadId) return false;
      setReplyTo(null);
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      completeMarkReadForThread(targetThreadId);

      const clientId =
        opts?.clientId ?? generateStableClientId(Date.now() + serverClockOffsetMsRef.current);
      const tempId = `opt-gif-${Date.now()}-${++outboxSeqRef.current}-${Math.random().toString(36).slice(2, 6)}`;
      const optimistic: MessageDto = {
        msg_id: tempId,
        cli_msg_id: String(clientId),
        thread_id: targetThreadId,
        sender_id: myProfileRef.current?.uid || "me",
        sender_name: "Bạn",
        text: "[Ảnh GIF]",
        msg_type: "chat.gif",
        ts: nextOptimisticTs(targetThreadId),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: gif.preview_url || gif.url,
        attachment_name: `${gif.id || "teza-gif"}.gif`,
        send_status: "sending",
      };

      commitOutbox(
        upsertOutboxEntry(outboxByThreadRef.current, {
          msg: optimistic,
          clientId,
          gif: {
            item: gif,
            rootMsgId: opts?.rootMsgId,
          },
        }),
      );
      if (opts?.rootMsgId) {
        persistLocalThreadLink(tempId, opts.rootMsgId);
      }
      if (selectedIdRef.current === targetThreadId) {
        setMessages((prev) => upsertMsg(prev, optimistic));
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 24);
      }
      setThreads((prev) => bumpThreadList(prev, optimistic, false));

      const prevQueue = attachmentUploadQueueRef.current.get(targetThreadId) ?? Promise.resolve();
      const uploadTask = prevQueue
        .catch(() => undefined)
        .then(async () => {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          if (
            !authedRef.current ||
            reconciledOutboxIdsRef.current.has(tempId) ||
            !findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)
          ) {
            return;
          }
          activeAttachmentUploadIdsRef.current.add(tempId);
          setActiveAttachmentUploadIds((prev) => {
            const next = new Set(prev);
            next.add(tempId);
            return next;
          });
          try {
            let activeClientId = clientId;
            const msg = await runAttachmentSendWithAutoRetry(
              async (attempt) => bridge.sendGif(targetThreadId, gif, "", attempt, activeClientId),
              {
                maxRetries: ATTACHMENT_AUTO_RETRY_MAX,
                isRetryable: (err) =>
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  isRetryableAttachmentError(err),
                shouldContinue: () =>
                  authedRef.current &&
                  !reconciledOutboxIdsRef.current.has(tempId) &&
                  Boolean(findOutboxEntry(outboxByThreadRef.current, tempId, targetThreadId)),
                onBeforeRetry: (retryNumber, retryMax, err) => {
                  if (shouldRegenerateAttachmentClientIdOnRetry(err)) {
                    activeClientId = generateStableClientId(
                      Date.now() + serverClockOffsetMsRef.current,
                    );
                    const curEntry = findOutboxEntry(
                      outboxByThreadRef.current,
                      tempId,
                      targetThreadId,
                    );
                    if (curEntry) {
                      commitOutbox(
                        upsertOutboxEntry(outboxByThreadRef.current, {
                          ...curEntry,
                          clientId: activeClientId,
                          msg: {
                            ...curEntry.msg,
                            cli_msg_id: String(activeClientId),
                          },
                        }),
                      );
                    }
                  }
                  const { next, updated } = updateOutboxRetryState(
                    outboxByThreadRef.current,
                    targetThreadId,
                    tempId,
                    retryNumber,
                    retryMax,
                  );
                  if (!updated) return;
                  commitOutbox(next);
                  if (selectedIdRef.current === targetThreadId) {
                    const retryMsg = updated.msg;
                    setMessages((prev) =>
                      prev.some((m) => m.msg_id === tempId)
                        ? prev.map((m) => (m.msg_id === tempId ? retryMsg : m))
                        : upsertMsg(prev, retryMsg),
                    );
                  }
                },
              },
            );
            if (!authedRef.current) return;
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) =>
                  mergeOutboxIntoMessages(
                    targetThreadId,
                    upsertMsg(
                      prev.filter((m) => m.msg_id !== tempId),
                      msg,
                    ),
                    outboxByThreadRef.current,
                  ),
                );
              }
              return;
            }
            const removedRes = removeOutboxEntry(
              outboxByThreadRef.current,
              tempId,
              targetThreadId,
            );
            commitOutbox(removedRes.next);
            if (!removedRes.removed) return;
            if (opts?.rootMsgId) {
              persistLocalThreadLink(msg.msg_id, opts.rootMsgId, tempId);
            }
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                mergeOutboxIntoMessages(
                  targetThreadId,
                  upsertMsg(
                    prev.filter((m) => m.msg_id !== tempId),
                    msg,
                  ),
                  outboxByThreadRef.current,
                ),
              );
              setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
            }
            setThreads((prev) => bumpThreadList(prev, msg, false));
            setDetailsRefreshTick((n) => n + 1);
          } catch (err) {
            if (reconciledOutboxIdsRef.current.has(tempId)) {
              if (selectedIdRef.current === targetThreadId) {
                setMessages((prev) => prev.filter((m) => m.msg_id !== tempId));
              }
              return;
            }
            const errMsg = String(err);
            const { next, updated } = markOutboxFailed(
              outboxByThreadRef.current,
              targetThreadId,
              tempId,
              errMsg,
            );
            if (!updated) return;
            commitOutbox(next);
            const failedMsg = updated.msg;
            if (selectedIdRef.current === targetThreadId) {
              setMessages((prev) =>
                prev.some((m) => m.msg_id === tempId)
                  ? prev.map((m) => (m.msg_id === tempId ? failedMsg : m))
                  : upsertMsg(prev, failedMsg),
              );
              showError(err);
            } else {
              const targetTitle = threadsRef.current.find((th) => th.id === targetThreadId)?.title;
              showError(
                targetTitle
                  ? tRef.current("sendFailedInThreadToast", { title: targetTitle, error: errMsg })
                  : err,
              );
            }
          } finally {
            activeAttachmentUploadIdsRef.current.delete(tempId);
            setActiveAttachmentUploadIds((prev) => {
              if (!prev.has(tempId)) return prev;
              const next = new Set(prev);
              next.delete(tempId);
              return next;
            });
          }
        })
        .finally(() => {
          if (attachmentUploadQueueRef.current.get(targetThreadId) === uploadTask) {
            attachmentUploadQueueRef.current.delete(targetThreadId);
          }
        });
      attachmentUploadQueueRef.current.set(targetThreadId, uploadTask);
      return optimistic;
    },
    [commitOutbox, completeMarkReadForThread, nextOptimisticTs, persistLocalThreadLink, showError],
  );

  handleSendGifRef.current = handleSendGif;

  const closeScreenshotEditor = useCallback(() => {
    setScreenshotEditor((prev) => {
      if (prev?.revokeUrl) {
        URL.revokeObjectURL(prev.revokeUrl);
      }
      return null;
    });
  }, []);

  const handleCaptureScreen = async (opts?: {
    hideWindow?: boolean;
    monitorIndex?: number | null;
    captureAll?: boolean;
  }) => {
    const capturedTid = selectedIdRef.current;
    if (!authedRef.current || !capturedTid || capturingScreenRef.current) {
      return;
    }
    capturingScreenRef.current = true;
    setCapturingScreen(true);
    try {
      const cap = await bridge.captureScreen({
        hideWindow: opts?.hideWindow ?? hideWindowOnCapture,
        monitorIndex: opts?.monitorIndex ?? null,
        captureAll: opts?.captureAll ?? false,
      });
      if (!authedRef.current || selectedIdRef.current !== capturedTid) {
        return;
      }
      setScreenshotEditor((prev) => {
        if (prev?.revokeUrl) {
          URL.revokeObjectURL(prev.revokeUrl);
        }
        return {
          sourceUrl: cap.data_url,
          initialMode: "crop",
          editingAttachmentId: null,
          monitors: cap.monitors,
          activeMonitorIndex: opts?.captureAll ? null : cap.active_monitor_index,
          canRecapture: true,
        };
      });
    } catch (err) {
      if (selectedIdRef.current === capturedTid) {
        showError(t("screenshotCaptureError", { err: String(err) }));
      }
    } finally {
      capturingScreenRef.current = false;
      setCapturingScreen(false);
    }
  };

  const handleCaptureScreenRegion = async (opts?: { hideWindow?: boolean }) => {
    if (capturingScreenRef.current) {
      return;
    }
    const hideWin = opts?.hideWindow ?? hideWindowOnCapture;
    if (opts?.hideWindow !== undefined) {
      setHideWindowOnCapture(hideWin);
      try {
        localStorage.setItem("teza.screenshotHideWindow", hideWin ? "1" : "0");
      } catch {
        // Ignore storage quota errors
      }
    }
    const canSendToChat =
      authedRef.current &&
      !effectiveLockedRef.current &&
      Boolean(selectedIdRef.current) &&
      chatPaneVisibleRef.current &&
      !aiChatOpenRef.current &&
      !contactsOpenRef.current &&
      !hasActiveWebAppRef.current &&
      !webAppHubOpenRef.current;

    capturingScreenRef.current = true;
    setCapturingScreen(true);
    try {
      await bridge.captureOverlayStart({
        hideWindow: hideWin,
        threadId: canSendToChat ? selectedIdRef.current : null,
        theme: themeRef.current,
      });
    } catch (err) {
      showError(t("screenshotCaptureError", { err: String(err) }));
    } finally {
      capturingScreenRef.current = false;
      setCapturingScreen(false);
    }
  };

  const handleEditPendingImage = useCallback(
    async (attachmentId?: string) => {
      const list = pendingAttachmentsRef.current;
      const target = attachmentId
        ? list.find((a) => a.id === attachmentId && a.isImage)
        : list.length === 1 && list[0].isImage
          ? list[0]
          : list.find((a) => a.isImage);
      if (!target) return;

      let sourceUrl = "";
      let revokeUrl: string | undefined;
      if (target.kind === "raw") {
        const existingPreview = target.previewUrl;
        const objectUrl = existingPreview ? undefined : URL.createObjectURL(target.file);
        sourceUrl = existingPreview ?? objectUrl ?? "";
        revokeUrl = objectUrl;
      } else {
        try {
          sourceUrl = await bridge.readAttachmentImageDataUrl(target.path);
        } catch (err) {
          showError(err);
          return;
        }
      }
      if (!sourceUrl) return;
      setScreenshotEditor((prev) => {
        if (prev?.revokeUrl) {
          URL.revokeObjectURL(prev.revokeUrl);
        }
        return {
          sourceUrl,
          revokeUrl,
          initialMode: "annotate",
          editingAttachmentId: target.id ?? null,
          monitors: [],
          activeMonitorIndex: null,
          canRecapture: false,
        };
      });
    },
    [showError],
  );

  const handleOpenMutualGroup = useCallback(
    (group: { id: string; title: string; avatar: string }) => {
      const cleanId = group.id.trim();
      if (!cleanId) return;
      leaveWebApps();
      const existing = threadsRef.current.find((th) => th.id === cleanId);
      if (existing) {
        selectAndRevealThread(cleanId, { forceScroll: true });
        setMobilePane("chat");
        return;
      }
      const mutualMeta = profileInitial?.mutual_groups?.find((g) => g.id === cleanId);
      const stub: ThreadDto = {
        id: cleanId,
        title: group.title.trim() || mutualMeta?.title?.trim() || cleanId,
        avatar: group.avatar.trim() || mutualMeta?.avatar?.trim() || "",
        kind: "group",
        last_preview: "",
        last_ts: 0,
        unread_count: 0,
        is_pinned: false,
        is_muted: false,
      };
      const nextList = [stub, ...threadsRef.current].sort(compareThreads);
      threadsRef.current = nextList;
      setThreads((prev) =>
        prev.some((th) => th.id === cleanId) ? prev : [stub, ...prev].sort(compareThreads),
      );
      selectAndRevealThread(cleanId, { forceScroll: true, listOverride: nextList });
      setMobilePane("chat");
      void bridge
        .listThreads("all")
        .then((fresh) => {
          if (fresh.length > 0) {
            setThreads((prev) => {
              const hasGroup = fresh.some((th) => th.id === cleanId);
              if (hasGroup) return fresh;
              const existingStub = prev.find((th) => th.id === cleanId);
              return existingStub ? [existingStub, ...fresh].sort(compareThreads) : fresh;
            });
          }
        })
        .catch(() => undefined);
    },
    [leaveWebApps, profileInitial, selectAndRevealThread],
  );

  const createGroupCandidates = useMemo<CreateGroupCandidate[]>(() => {
    const selfUid = normalizeGroupMemberUid(myProfile?.uid);
    const seen = new Set<string>();
    const list: CreateGroupCandidate[] = [];
    for (const th of nonHiddenThreads) {
      if (th.kind !== "direct") continue;
      const cleanId = normalizeGroupMemberUid(th.id);
      if (!cleanId || (selfUid && cleanId === selfUid) || seen.has(cleanId)) continue;
      seen.add(cleanId);
      list.push({
        id: cleanId,
        title: th.title || cleanId,
        avatar: th.avatar || "",
      });
    }
    return list;
  }, [nonHiddenThreads, myProfile?.uid]);

  const createGroupLabels = useMemo<CreateGroupLabels>(
    () => ({
      title: t("createGroupTitle"),
      closeAria: t("createGroupCloseAria"),
      avatarPickerAria: t("createGroupAvatarPickerAria"),
      avatarChangeTitle: t("createGroupAvatarChangeTitle"),
      avatarRemoveAria: t("createGroupAvatarRemoveAria"),
      avatarPreviewAlt: t("createGroupAvatarPreviewAlt"),
      avatarErrorEmpty: t("createGroupAvatarErrorEmpty"),
      avatarErrorTooLarge: t("createGroupAvatarErrorTooLarge"),
      avatarErrorUnsupported: t("createGroupAvatarErrorUnsupported"),
      groupNameLabel: t("createGroupNameLabel"),
      groupNamePlaceholder: t("createGroupNamePlaceholder"),
      groupNameTooLongError: t("createGroupNameTooLongError"),
      defaultGroupTitle: t("createGroupDefaultTitle"),
      selectedCounter: t("createGroupSelectedCounter"),
      selectedEmptyHint: t("createGroupSelectedEmptyHint"),
      removeMemberAria: t("createGroupRemoveMemberAria"),
      searchPlaceholder: t("createGroupSearchPlaceholder"),
      clearSearchAria: t("createGroupClearSearchAria"),
      togglePhoneLookupBtn: t("createGroupTogglePhoneLookupBtn"),
      countryCodeAria: t("createGroupCountryCodeAria"),
      countryOverrideTitle: t("createGroupCountryOverrideTitle"),
      phonePlaceholder: t("createGroupPhonePlaceholder"),
      findPhoneBtn: t("createGroupFindPhoneBtn"),
      phoneCannotAddSelf: t("createGroupPhoneCannotAddSelf"),
      phoneAlreadyPicked: t("createGroupPhoneAlreadyPicked"),
      quickPhoneHint: t("createGroupQuickPhoneHint"),
      noCandidatesFound: t("createGroupNoCandidatesFound"),
      noCandidatesAvailable: t("createGroupNoCandidatesAvailable"),
      cancelBtn: t("createGroupCancelBtn"),
      closeBtn: t("createGroupCloseBtn"),
      createBtn: t("createGroupCreateBtn"),
      creatingBtn: t("createGroupCreatingBtn"),
      createdWithAvatarWarning: t("createGroupCreatedWithAvatarWarning"),
      createdSuccessNotice: t("createGroupCreatedSuccessNotice"),
    }),
    [t],
  );

  const groupAdminLabels = useMemo<GroupAdminLabels>(
    () => ({
      panelAriaLabel: t("groupAdminPanelAria"),
      renameGroupBtn: t("groupAdminRenameBtn"),
      changeAvatarBtn: t("groupAdminChangeAvatarBtn"),
      avatarInputAriaLabel: t("groupAdminAvatarInputAria"),
      renameInputPlaceholder: t("groupAdminRenamePlaceholder"),
      renameInputAriaLabel: t("groupAdminRenameInputAria"),
      renameSaveBtn: t("groupAdminRenameSaveBtn"),
      renameCancelBtn: t("groupAdminRenameCancelBtn"),
      renameEmptyError: t("groupAdminRenameEmptyError"),
      renameTooLongError: t("groupAdminRenameTooLongError"),
      renameSuccess: t("groupAdminRenameSuccess"),
      avatarUploading: t("groupAdminAvatarUploading"),
      avatarSuccess: t("groupAdminAvatarSuccess"),
      avatarEmptyError: t("groupAdminAvatarEmptyError"),
      avatarTooLargeError: t("groupAdminAvatarTooLargeError"),
      avatarUnsupportedTypeError: t("groupAdminAvatarUnsupportedTypeError"),
      settingsSectionTitle: t("groupAdminSettingsTitle"),
      settingsUnavailableHint: t("groupAdminSettingsUnavailableHint"),
      settingJoinAppr: t("groupAdminSettingJoinAppr"),
      settingLockSendMsg: t("groupAdminSettingLockSendMsg"),
      settingBlockName: t("groupAdminSettingBlockName"),
      settingEnableMsgHistory: t("groupAdminSettingEnableMsgHistory"),
      settingSignAdminMsg: t("groupAdminSettingSignAdminMsg"),
      settingLockCreatePoll: t("groupAdminSettingLockCreatePoll"),
      settingLockCreatePost: t("groupAdminSettingLockCreatePost"),
      settingSetTopicOnly: t("groupAdminSettingSetTopicOnly"),
      settingsSaveError: t("groupAdminSettingsSaveError"),
      noPermissionError: t("groupAdminNoPermissionError"),
      pendingSectionTitle: t("groupAdminPendingTitle"),
      pendingRefreshAriaLabel: t("groupAdminPendingRefreshAria"),
      pendingLoading: t("groupAdminPendingLoading"),
      pendingEmpty: t("groupAdminPendingEmpty"),
      pendingApproveAllBtn: t("groupAdminPendingApproveAllBtn"),
      pendingRejectAllBtn: t("groupAdminPendingRejectAllBtn"),
      pendingApproveBtn: t("groupAdminPendingApproveBtn"),
      pendingRejectBtn: t("groupAdminPendingRejectBtn"),
      pendingApproveUserAriaLabel: t("groupAdminPendingApproveUserAria"),
      pendingRejectUserAriaLabel: t("groupAdminPendingRejectUserAria"),
      pendingApprovedSummary: t("groupAdminPendingApprovedSummary"),
      pendingRejectedSummary: t("groupAdminPendingRejectedSummary"),
      pendingAlreadyHandledSummary: t("groupAdminPendingAlreadyHandledSummary"),
      pendingFailedSummary: t("groupAdminPendingFailedSummary"),
      pendingLoadError: t("groupAdminPendingLoadError"),
      linkSectionTitle: t("groupAdminLinkTitle"),
      linkRefreshAriaLabel: t("groupAdminLinkRefreshAria"),
      linkLoading: t("groupAdminLinkLoading"),
      linkDisabledStatus: t("groupAdminLinkDisabledStatus"),
      linkEnableBtn: t("groupAdminLinkEnableBtn"),
      linkCopyBtn: t("groupAdminLinkCopyBtn"),
      linkCopiedBtn: t("groupAdminLinkCopiedBtn"),
      linkRenewBtn: t("groupAdminLinkRenewBtn"),
      linkDisableBtn: t("groupAdminLinkDisableBtn"),
      linkUrlAriaLabel: t("groupAdminLinkUrlAria"),
      linkCopyError: t("groupAdminLinkCopyError"),
      linkLoadError: t("groupAdminLinkLoadError"),
      linkEnabledNotice: t("groupAdminLinkEnabledNotice"),
      linkRenewedNotice: t("groupAdminLinkRenewedNotice"),
      linkDisabledNotice: t("groupAdminLinkDisabledNotice"),
    }),
    [t],
  );

  const handleGroupCreated = useCallback(
    (result: CreateGroupSubmitResult, fallbackTitle: string) => {
      const gid = result.group_id.trim();
      const displayTitle = fallbackTitle.trim() || tRef.current("createGroupDefaultTitle");
      if (gid) {
        leaveWebApps();
        const existing = threadsRef.current.find((th) => th.id === gid);
        let nextList = threadsRef.current;
        if (!existing) {
          const stub: ThreadDto = {
            id: gid,
            title: displayTitle,
            avatar: "",
            kind: "group",
            last_preview: "",
            last_ts: Date.now(),
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
          };
          nextList = [stub, ...threadsRef.current].sort(compareThreads);
          threadsRef.current = nextList;
          setThreads((prev) =>
            prev.some((th) => th.id === gid) ? prev : [stub, ...prev].sort(compareThreads),
          );
        }
        selectAndRevealThread(gid, { forceScroll: true, listOverride: nextList });
        setMobilePane("chat");
        setDetailsRefreshTick((n) => n + 1);
        scheduleRefreshLocalThreads(true);
      }
      const warning = result.avatar_warning?.trim();
      if (warning) {
        showSocialNotice(
          tRef.current("groupCreatedAvatarWarn", { name: displayTitle, warning }),
          "warn",
        );
      } else {
        showSocialNotice(
          tRef.current("groupCreatedSuccess", { name: displayTitle }),
          "success",
        );
      }
    },
    [leaveWebApps, selectAndRevealThread, scheduleRefreshLocalThreads, showSocialNotice],
  );

  const handleToggleGroupDeputy = useCallback(
    async (groupId: string, member: ThreadMemberDto, promote: boolean) => {
      if (deputyBusyRef.current) return;
      deputyBusyRef.current = member.id;
      setDeputyBusyUid(member.id);
      try {
        const res = promote
          ? await bridge.groupAddDeputy(groupId, [member.id])
          : await bridge.groupRemoveDeputy(groupId, [member.id]);
        if (!res.ok) {
          showSocialNotice(
            res.message?.trim() || tRef.current("groupDeputyActionFailed"),
            "error",
          );
          return;
        }
        const normTarget = normalizeGroupMemberUid(member.id);
        setGroupMembersCache((prev) => {
          if (!(groupId in prev)) return prev;
          const next = { ...prev };
          delete next[groupId];
          return next;
        });
        setThreadDetails((prev) => {
          if (!prev || prev.thread_id !== groupId) return prev;
          const prevAdmins = prev.admin_ids ?? [];
          const nextAdmins = promote
            ? prevAdmins.some((id) => normalizeGroupMemberUid(id) === normTarget)
              ? prevAdmins
              : [...prevAdmins, member.id]
            : prevAdmins.filter((id) => normalizeGroupMemberUid(id) !== normTarget);
          const nextMembers = prev.members.map((m) =>
            normalizeGroupMemberUid(m.id) === normTarget
              ? { ...m, role: promote ? "Phó nhóm" : "Thành viên" }
              : m,
          );
          return {
            ...prev,
            admin_ids: nextAdmins,
            members: nextMembers,
          };
        });
        setDetailsRefreshTick((n) => n + 1);
        showSocialNotice(
          tRef.current(
            promote ? "groupPromoteDeputySuccess" : "groupDemoteDeputySuccess",
            { name: member.name },
          ),
          "success",
        );
      } catch (err) {
        const clean =
          String(err).replace(/^Error:\s*/i, "").trim() ||
          tRef.current("groupDeputyActionFailed");
        showSocialNotice(clean, "error");
      } finally {
        deputyBusyRef.current = null;
        setDeputyBusyUid(null);
      }
    },
    [showSocialNotice],
  );

  const handleRenameGroup = useCallback(
    async (groupId: string, nextName: string) => {
      const res = await bridge.groupRename(groupId, nextName);
      if (!res.ok) {
        throw new Error(res.message?.trim() || tRef.current("groupAdminSettingsSaveError"));
      }
      const cleanName = nextName.trim();
      threadsRef.current = threadsRef.current.map((th) =>
        th.id === groupId ? { ...th, title: cleanName } : th,
      );
      setThreads((prev) =>
        prev.map((th) => (th.id === groupId ? { ...th, title: cleanName } : th)),
      );
      setDetailsRefreshTick((n) => n + 1);
      scheduleRefreshLocalThreads(true);
      showSocialNotice(tRef.current("groupRenamedSuccess", { name: cleanName }), "success");
    },
    [scheduleRefreshLocalThreads, showSocialNotice],
  );

  const handleChangeGroupAvatar = useCallback(
    async (groupId: string, file: File) => {
      const avatarBase64 = await fileToBase64Payload(file);
      if (!avatarBase64) {
        throw new Error(tRef.current("groupAdminAvatarEmptyError"));
      }
      const res = await bridge.groupChangeAvatar(groupId, avatarBase64);
      if (!res.ok) {
        throw new Error(res.message?.trim() || tRef.current("groupAdminSettingsSaveError"));
      }
      setDetailsRefreshTick((n) => n + 1);
      scheduleRefreshLocalThreads(true);
      showSocialNotice(tRef.current("groupAvatarUpdatedSuccess"), "success");
    },
    [scheduleRefreshLocalThreads, showSocialNotice],
  );

  const handleUpdateGroupSettings = useCallback(
    async (groupId: string, next: GroupAdminSettings) => {
      const res = await bridge.groupUpdateSettings(groupId, next);
      if (!res.ok) {
        throw new Error(res.message?.trim() || tRef.current("groupAdminSettingsSaveError"));
      }
      setThreadDetails((prev) =>
        prev && prev.thread_id === groupId ? { ...prev, settings: { ...next } } : prev,
      );
    },
    [],
  );

  const handleLoadPendingMembers = useCallback(
    (groupId: string) => bridge.groupListPendingMembers(groupId),
    [],
  );

  const handleReviewPendingMembers = useCallback(
    async (groupId: string, memberIds: string[], approve: boolean) => {
      const res = await bridge.groupReviewPendingMembers(groupId, memberIds, approve);
      const anyApproved =
        approve && res.items.some((item) => Boolean(item.ok) || item.status === 0);
      if (anyApproved) {
        setGroupMembersCache((prev) => {
          if (!(groupId in prev)) return prev;
          const next = { ...prev };
          delete next[groupId];
          return next;
        });
        setDetailsRefreshTick((n) => n + 1);
      }
      return res;
    },
    [],
  );

  const handleGetGroupLinkDetail = useCallback(
    (groupId: string) => bridge.groupGetLinkDetail(groupId),
    [],
  );

  const handleEnableGroupLink = useCallback(
    (groupId: string) => bridge.groupEnableLink(groupId),
    [],
  );

  const handleDisableGroupLink = useCallback(async (groupId: string) => {
    const res = await bridge.groupDisableLink(groupId);
    if (!res.ok) {
      throw new Error(res.message?.trim() || tRef.current("groupAdminLinkLoadError"));
    }
  }, []);

  const handleTransferGroupOwner = useCallback(
    async (groupId: string, newOwnerId: string) => {
      const res = await bridge.groupChangeOwner(groupId, newOwnerId);
      if (res && res.ok === false) {
        throw new Error(res.message?.trim() || "Không thể chuyển quyền trưởng nhóm");
      }
      setThreadDetails((prev) => {
        if (!prev || prev.thread_id !== groupId) return prev;
        return {
          ...prev,
          creator_id: newOwnerId,
          admin_ids: (prev.admin_ids ?? []).filter((id) => id !== newOwnerId),
        };
      });
      setDetailsRefreshTick((n) => n + 1);
      showSocialNotice(
        lang === "en"
          ? "Transferred group ownership."
          : lang === "ko"
            ? "그룹장 권한을 양도했습니다."
            : "Đã chuyển quyền trưởng nhóm.",
        "success",
      );
    },
    [lang, showSocialNotice],
  );

  const handleDisperseGroup = useCallback(
    async (groupId: string) => {
      const targetTitle =
        threadsRef.current.find((item) => item.id === groupId)?.title || groupId;
      markRecentlyLeftGroup(groupId);
      try {
        const res = await bridge.groupDisperse(groupId);
        if (res && res.ok === false) {
          unmarkRecentlyLeftGroup(groupId);
          throw new Error(res.message?.trim() || "Không thể giải tán nhóm");
        }
        removeGroupThreadLocally(groupId);
        showSocialNotice(
          lang === "en"
            ? `Dispersed group "${targetTitle}".`
            : lang === "ko"
              ? `"${targetTitle}" 그룹을 해산했습니다.`
              : `Đã giải tán nhóm "${targetTitle}".`,
          "success",
        );
      } catch (err) {
        unmarkRecentlyLeftGroup(groupId);
        throw err;
      }
    },
    [lang, markRecentlyLeftGroup, unmarkRecentlyLeftGroup, removeGroupThreadLocally, showSocialNotice],
  );

  const handleLoadGroupBlockedMembers = useCallback(
    (groupId: string, page?: number) => bridge.groupBlockedMembersList(groupId, page),
    [],
  );

  const handleUnblockGroupMember = useCallback(async (groupId: string, memberIds: string[]) => {
    const res = await bridge.groupBlockedMembersRemove(groupId, memberIds);
    if (res && res.ok === false) {
      throw new Error(res.message?.trim() || "Không thể bỏ chặn thành viên");
    }
  }, []);

  const handleReminderRsvp = useCallback(
    async (msg: MessageDto, eventId: string, accept: boolean) => {
      const rsvpList = await bridge.boardReminderRsvp(msg.thread_id, eventId, accept);
      setBoardRefreshTick((n) => n + 1);
      return rsvpList;
    },
    [],
  );

  handleCaptureScreenRef.current = (opts) => {
    void handleCaptureScreenRegion(opts);
  };

  // Keep Rust's global screenshot hotkey controller aware of which window/chat can receive captures
  useEffect(() => {
    if (!isTauri()) return;
    const syncActiveCaptureChat = () => {
      const canSend =
        authed &&
        !effectiveLocked &&
        Boolean(selectedId) &&
        chatPaneVisible &&
        !aiChatOpen &&
        !contactsOpen &&
        !activeWebApp &&
        !webAppHubOpen;
      void bridge
        .captureSetActiveChat({
          threadId: canSend ? selectedId : null,
          threadTitle: canSend ? (activeThread?.title ?? "") : "",
          theme,
          authed: authed && !effectiveLocked,
        })
        .catch(() => undefined);
    };
    syncActiveCaptureChat();
    window.addEventListener("focus", syncActiveCaptureChat);
    return () => {
      window.removeEventListener("focus", syncActiveCaptureChat);
    };
  }, [
    authed,
    effectiveLocked,
    selectedId,
    activeThread?.title,
    chatPaneVisible,
    aiChatOpen,
    contactsOpen,
    activeWebApp,
    webAppHubOpen,
    theme,
  ]);

  // Receive finalized actions from the Zalo-PC-style fullscreen capture overlay
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    void bridge
      .onCaptureOverlayResult((ev) => {
        if (disposed || !ev) return;
        capturingScreenRef.current = false;
        setCapturingScreen(false);

        if (ev.action === "cancel") return;
        if (ev.action === "copy") {
          showSocialNotice(tRef.current("screenshotCopiedNotice"), "info");
          return;
        }
        if (ev.action === "save") {
          showSocialNotice(tRef.current("screenshotSavedNotice"), "success");
          return;
        }
        if (ev.action === "pin") {
          showSocialNotice(tRef.current("capturePinnedNotice"), "info");
          return;
        }

        if (!authedRef.current || effectiveLockedRef.current) return;

        if (ev.action === "forward" && ev.file_path) {
          const filePath = ev.file_path;
          void buildTezaLocalAttachmentUrl(filePath)
            .catch(() => null)
            .then((previewUrl) => {
              if (disposed || !authedRef.current || effectiveLockedRef.current) return;
              const attachment: PendingAttachment = {
                id: `path-${Date.now()}-${++outboxSeqRef.current}`,
                kind: "path",
                path: filePath,
                fileName: ev.file_name || buildScreenshotFileName(new Date(), "jpg"),
                sizeBytes: ev.size_bytes ?? 0,
                isImage: true,
                previewUrl,
                skipNormalize: true,
              };
              setForwardMessages([]);
              setForwardCaptureAttachment({
                attachment,
                width: ev.width,
                height: ev.height,
              });
            });
          return;
        }

        const targetTid = ev.target_thread_id || selectedIdRef.current;
        if (!targetTid) return;

        if (ev.action === "ocr_insert") {
          const text = (ev.ocr_text ?? "").trim();
          if (!text) return;
          const draftKey =
            selectedIdRef.current === targetTid && activeThreadRootIdRef.current
              ? `${targetTid}:thread:${activeThreadRootIdRef.current}`
              : targetTid;
          const cur = draftsSnapshotRef.current[draftKey] ?? "";
          setDraftForThread(draftKey, mergeComposerInsertText(cur, text, "append"));
          setReplyFocusSeq((n) => n + 1);
          showSocialNotice(tRef.current("miniAppComposerInsertedToast"), "info");
          return;
        }

        if ((ev.action === "attach" || ev.action === "send") && ev.file_path) {
          const filePath = ev.file_path;
          void buildTezaLocalAttachmentUrl(filePath)
            .catch(() => null)
            .then(async (previewUrl) => {
              if (disposed || !authedRef.current || effectiveLockedRef.current) return;
              const attachment: PendingAttachment = {
                id: `path-${Date.now()}-${++outboxSeqRef.current}`,
                kind: "path",
                path: filePath,
                fileName: ev.file_name || buildScreenshotFileName(new Date(), "jpg"),
                sizeBytes: ev.size_bytes ?? 0,
                isImage: true,
                previewUrl,
                skipNormalize: true,
              };
              if (ev.action === "attach") {
                if (selectedIdRef.current !== targetTid) return;
                addPendingAttachments([attachment]);
                setReplyFocusSeq((n) => n + 1);
                return;
              }
              const rootMsgId =
                selectedIdRef.current === targetTid
                  ? (activeThreadRootIdRef.current ?? undefined)
                  : undefined;
              await handleSendAttachmentRef.current(attachment, ev.caption ?? "", {
                threadId: targetTid,
                rootMsgId,
              });
            });
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenFn = fn;
        }
      });

    return () => {
      disposed = true;
      unlistenFn?.();
    };
  }, [addPendingAttachments, setDraftForThread, showSocialNotice]);

  // Keep local capture shortcut labels & in-app fallback synced with Settings changes
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    void bridge
      .captureGetHotkeys()
      .then((st) => {
        if (!disposed) {
          setCaptureHotkeys({
            hide_hotkey: st.hide_hotkey,
            include_hotkey: st.include_hotkey,
          });
        }
      })
      .catch(() => undefined);
    void bridge
      .onCaptureHotkeysUpdated((st) => {
        if (!disposed) {
          setCaptureHotkeys({
            hide_hotkey: st.hide_hotkey,
            include_hotkey: st.include_hotkey,
          });
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenFn = fn;
        }
      });
    return () => {
      disposed = true;
      unlistenFn?.();
    };
  }, []);

  useEffect(() => {
    return () => {
      for (const url of collectRevocableAttachmentUrls(pendingAttachmentsRef.current)) {
        URL.revokeObjectURL(url);
      }
      if (screenshotEditorRef.current?.revokeUrl) {
        URL.revokeObjectURL(screenshotEditorRef.current.revokeUrl);
      }
      for (const entry of collectAllOutboxEntries(outboxByThreadRef.current)) {
        if (isRevocableBlobUrl(entry.attachment?.ownedPreviewUrl)) {
          URL.revokeObjectURL(entry.attachment.ownedPreviewUrl);
        }
      }
      clearReconciledOutboxTracking();
      outboxByThreadRef.current = {};
    };
  }, []);

  const handleSendThreadAttachment = useCallback(
    async (
      att: PendingAttachment,
      caption: string,
      rootMsgId: string,
      album?: PhotoAlbumBundle | null,
    ): Promise<boolean> => {
      const sent = await handleSendAttachment(att, caption, { rootMsgId, album });
      return Boolean(sent);
    },
    [handleSendAttachment],
  );

  const handleSendBuzz = async () => {
    const targetTid = selectedIdRef.current;
    if (!targetTid) return;
    if (buzzSendingThreadRef.current.has(targetTid)) return;
    const now = Date.now();
    const prevUntil = buzzCooldownUntil[targetTid] ?? 0;
    if (prevUntil > now) {
      showError(
        `Vui lòng chờ ${Math.ceil((prevUntil - now) / 1000)} giây trước khi gửi BUZZ tiếp.`,
      );
      return;
    }
    const optimisticUntil = now + BUZZ_COOLDOWN_MS;
    buzzSendingThreadRef.current.add(targetTid);
    setBuzzCooldownUntil((prev) => ({ ...prev, [targetTid]: optimisticUntil }));
    setBuzzNow(now);
    try {
      const msg = await bridge.sendText(targetTid, BUZZ_TEXT);
      const sentAt = Date.now();
      setBuzzCooldownUntil((prev) => ({ ...prev, [targetTid]: sentAt + BUZZ_COOLDOWN_MS }));
      setBuzzNow(sentAt);
      setThreads((prev) => bumpThreadList(prev, msg, false));
      if (selectedIdRef.current === targetTid) {
        setMessages((prev) => upsertMsg(prev, msg));
        setTimeout(() => {
          if (selectedIdRef.current === targetTid) {
            bottomRef.current?.scrollIntoView({ behavior: "smooth" });
          }
        }, 40);
      }
    } catch (err) {
      setBuzzCooldownUntil((prev) => {
        if (prev[targetTid] !== optimisticUntil) return prev;
        if (prevUntil > 0) {
          return { ...prev, [targetTid]: prevUntil };
        }
        const next = { ...prev };
        delete next[targetTid];
        return next;
      });
      setBuzzNow(Date.now());
      showError(err);
    } finally {
      buzzSendingThreadRef.current.delete(targetTid);
    }
  };

  const cycleTheme = () => {
    setTheme((prev) =>
      prev === "triforce"
        ? "night-blue"
        : prev === "night-blue"
          ? "dark"
          : prev === "dark"
            ? "light"
            : prev === "light"
              ? "zalo-light"
              : "triforce",
    );
  };

  const webAppStageFallback = (
    <div
      className="relative z-10 flex min-w-0 flex-1 items-center justify-center"
      style={{ background: "var(--bg-stage)", color: "var(--text-secondary)" }}
    >
      <RefreshCw className="h-5 w-5 animate-spin opacity-60" />
    </div>
  );

  const passcodeActiveCallBanner = useMemo<PasscodeActiveCallBanner | null>(() => {
    const active = callState.active;
    if (!effectiveLocked || !active || callState.phase === "idle") return null;
    return {
      peerName: active.partner_name || active.partner_id,
      isVideo: active.call_type === "DirectVideo",
      muted: active.mic_muted,
      onToggleMute: () => void handleToggleCallMute(!active.mic_muted),
      onHangup: () => void handleHangupCall(),
    };
  }, [effectiveLocked, callState.active, callState.phase, handleToggleCallMute, handleHangupCall]);

  const aiBackgroundBanner = useMemo(() => {
    if (aiChatOpen || isLocked) return null;
    if (pendingAiApprovals.length > 0) {
      const req = pendingAiApprovals[0];
      const busy = quickApprovalBusyId === req.approval_id;
      const isHighRisk =
        req.risk === "high" ||
        req.tool_name === "win_run_powershell" ||
        req.tool_name === "win_write_file";
      const createdMs = req.created_ts > 1e12 ? req.created_ts : req.created_ts * 1000;
      const remSec =
        req.created_ts > 0 && req.timeout_secs > 0
          ? Math.max(0, Math.ceil((createdMs + req.timeout_secs * 1000 - quickApprovalNow) / 1000))
          : null;
      return (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
          style={{
            background: isHighRisk ? "var(--danger-bg)" : "rgba(245, 158, 11, 0.14)",
            borderBottom: isHighRisk
              ? "1px solid rgba(239, 68, 68, 0.42)"
              : "1px solid rgba(245, 158, 11, 0.35)",
            color: "var(--text-primary)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Shield
              className="h-4 w-4 shrink-0"
              style={{ color: isHighRisk ? "var(--danger-text)" : "var(--status-warn-text)" }}
            />
            <div className="min-w-0 flex-1">
              <span
                className="font-semibold"
                style={{ color: isHighRisk ? "var(--danger-text)" : undefined }}
              >
                {isHighRisk ? t("aiBgHighRiskNotice") : t("aiBgApprovalBannerPrefix")}
                {pendingAiApprovals.length > 1 ? ` (+${pendingAiApprovals.length - 1})` : ""}:{" "}
              </span>
              <span className="truncate font-medium">{req.title || req.tool_name}</span>
              {req.summary && <span className="ml-1.5 opacity-80">— {req.summary}</span>}
              {remSec !== null && (
                <span className="ml-1.5 font-mono text-[11px] opacity-75">({remSec}s)</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!isHighRisk && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (busy) return;
                  setQuickApprovalBusyId(req.approval_id);
                  void handleResolveAiApproval(req.approval_id, "allow_once").finally(() => {
                    setQuickApprovalBusyId((cur) => (cur === req.approval_id ? null : cur));
                  });
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11.5px] font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-55"
              >
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                <span>{t("aiApprovalAllowOnce")}</span>
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (busy) return;
                setQuickApprovalBusyId(req.approval_id);
                void handleResolveAiApproval(req.approval_id, "deny").finally(() => {
                  setQuickApprovalBusyId((cur) => (cur === req.approval_id ? null : cur));
                });
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-90 disabled:opacity-55"
              style={{
                background: "var(--danger-bg)",
                color: "var(--danger-text)",
                border: "1px solid rgba(239, 68, 68, 0.35)",
              }}
            >
              <X className="h-3 w-3" />
              <span>{t("aiApprovalDeny")}</span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenAiChat(req.session_id)}
              className={
                isHighRisk
                  ? "tf-btn rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                  : "hover-menu rounded-lg px-2 py-1 text-[11.5px] font-medium"
              }
              style={
                isHighRisk
                  ? undefined
                  : {
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--accent)",
                    }
              }
            >
              {isHighRisk ? t("aiBgInspectAndApproveBtn") : t("aiBgOpenAiBtn")}
            </button>
          </div>
        </div>
      );
    }
    if (aiBackgroundNotice) {
      return (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
          style={{
            background:
              aiBackgroundNotice.tone === "done"
                ? "rgba(16, 185, 129, 0.12)"
                : "var(--danger-bg)",
            borderBottom:
              aiBackgroundNotice.tone === "done"
                ? "1px solid rgba(16, 185, 129, 0.32)"
                : "1px solid rgba(239, 68, 68, 0.32)",
            color: "var(--text-primary)",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {aiBackgroundNotice.tone === "done" ? (
              <Sparkles className="h-4 w-4 shrink-0" style={{ color: "var(--status-success-text)" }} />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" style={{ color: "var(--danger-text)" }} />
            )}
            <div className="min-w-0 flex-1 truncate">
              <span className="font-semibold">
                {aiBackgroundNotice.tone === "done"
                  ? t("aiBgCompletedTitle")
                  : t("aiBgErrorTitle")}
              </span>
              {aiBackgroundNotice.preview && (
                <span className="ml-1.5 opacity-80">· {aiBackgroundNotice.preview}</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleOpenAiChat(aiBackgroundNotice.sessionId)}
              className="tf-btn rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
            >
              {t("aiBgViewNowBtn")}
            </button>
            <button
              type="button"
              onClick={() => setAiBackgroundNotice(null)}
              className="hover-menu rounded-lg p-1"
              style={{ color: "var(--text-secondary)" }}
              title={t("close")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      );
    }
    return null;
  }, [
    aiChatOpen,
    isLocked,
    pendingAiApprovals,
    quickApprovalBusyId,
    quickApprovalNow,
    handleResolveAiApproval,
    handleOpenAiChat,
    aiBackgroundNotice,
    t,
  ]);

  const webAppInlineTopActive = Boolean(activeWebApp && !webappSuspended);

  const webAppTopSlot = useMemo(() => {
    if (!webAppInlineTopActive) return null;
    const showInlineCallBar = Boolean(
      authed &&
        !isLocked &&
        callState.active &&
        callState.phase !== "idle" &&
        callState.phase !== "incoming_ringing" &&
        !(showVideoOverlay && videoOverlayMode !== "minimized"),
    );
    const hasInlineToast = Boolean(
      aiBackgroundBanner ||
        toastError ||
        (callNotice && !isLocked) ||
        (socialNotice && !isLocked) ||
        (scheduleAlertNotice && !isLocked),
    );
    if (!showInlineCallBar && !hasInlineToast) return null;
    return (
      <div
        className="flex shrink-0 flex-col gap-1.5 px-3 py-1.5"
        style={{
          background: "var(--bg-stage)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        {aiBackgroundBanner && <div className="-mx-3 -mt-1.5">{aiBackgroundBanner}</div>}
        {showInlineCallBar && callState.active && (
          <Suspense fallback={null}>
            <ActiveCallBar
              inline
              active={callState.active}
              telemetry={callTelemetry}
              devices={callDevices}
              devicesLoading={callDevicesLoading}
              busy={callActionBusy}
              hangupBusy={callHangupBusy}
              localCameraStatus={localCameraStatus}
              onToggleMute={(nextMuted) => void handleToggleCallMute(nextMuted)}
              onToggleCamera={(nextEnabled) => void handleToggleCallCamera(nextEnabled)}
              onExpandVideo={() => {
                setVideoOverlayMode("floating");
                remoteVideoRendererRef.current?.repaintCachedFrame();
                remoteVideoRendererRef.current?.requestKeyframe();
              }}
              onHangup={() => void handleHangupCall()}
              onSelectThread={(partnerId) => openThreadById(partnerId)}
              onRefreshDevices={refreshCallDevices}
              onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
              onDevicesPopoverChange={setActiveCallDevicesOpen}
            />
          </Suspense>
        )}
        {toastError && (
          <div
            role="alert"
            onClick={dismissToastError}
            title={t("notifyCloseTitle")}
            className="flex cursor-pointer items-center gap-2 rounded-xl bg-rose-600/95 px-3 py-1.5 text-xs text-white shadow transition hover:bg-rose-600"
          >
            <span className="min-w-0 flex-1 break-words">{toastError}</span>
            <X className="h-3.5 w-3.5 shrink-0 opacity-85" />
          </div>
        )}
        {callNotice && !isLocked && (
          <button
            type="button"
            onClick={dismissCallNotice}
            title={t("notifyCloseTitle")}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-1.5 text-left text-xs font-medium shadow transition hover:opacity-90"
            style={{
              background:
                callNotice.tone === "error"
                  ? "var(--danger-bg)"
                  : callNotice.tone === "warn"
                    ? "rgba(245, 158, 11, 0.16)"
                    : "var(--bg-panel-solid)",
              border:
                callNotice.tone === "warn"
                  ? "1px solid rgba(245, 158, 11, 0.45)"
                  : "1px solid var(--border-subtle)",
              color:
                callNotice.tone === "error"
                  ? "var(--danger-text)"
                  : callNotice.tone === "warn"
                    ? "var(--status-warn-text)"
                    : "var(--text-primary)",
            }}
          >
            {callState.active?.call_type === "DirectVideo" ? (
              <Video className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <Phone className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="min-w-0 flex-1 truncate">{callNotice.text}</span>
            <X className="h-3.5 w-3.5 shrink-0 opacity-70" />
          </button>
        )}
        {socialNotice && !isLocked && (
          <button
            type="button"
            onClick={dismissSocialNotice}
            title={t("notifyCloseTitle")}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-1.5 text-left text-xs font-medium shadow transition hover:opacity-90"
            style={{
              background:
                socialNotice.tone === "error" ? "var(--danger-bg)" : "var(--bg-panel-solid)",
              border:
                socialNotice.tone === "error"
                  ? "1px solid rgba(244, 63, 94, 0.45)"
                  : socialNotice.tone === "warn"
                    ? "1px solid rgba(245, 158, 11, 0.5)"
                    : socialNotice.tone === "success"
                      ? "1px solid rgba(16, 185, 129, 0.5)"
                      : "1px solid var(--border-subtle)",
              color: socialNotice.tone === "error" ? "var(--danger-text)" : "var(--text-primary)",
            }}
          >
            <UserCheck className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{socialNotice.text}</span>
            <X className="h-3.5 w-3.5 shrink-0 opacity-70" />
          </button>
        )}
        {scheduleAlertNotice && !isLocked && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-medium shadow"
            style={{
              background:
                scheduleAlertNotice.tone === "error"
                  ? "var(--danger-bg)"
                  : "rgba(245, 158, 11, 0.16)",
              border:
                scheduleAlertNotice.tone === "error"
                  ? "1px solid rgba(244, 63, 94, 0.45)"
                  : "1px solid rgba(245, 158, 11, 0.45)",
              color:
                scheduleAlertNotice.tone === "error"
                  ? "var(--danger-text)"
                  : "var(--status-warn-text)",
            }}
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{scheduleAlertNotice.text}</span>
            <button
              type="button"
              onClick={() => {
                dismissScheduleAlert();
                setScheduledInitialThreadId(null);
                setScheduledModalOpen(true);
              }}
              className="shrink-0 rounded-lg px-2 py-0.5 text-[11px] font-semibold underline-offset-2 hover:underline"
              style={{ background: "rgba(0,0,0,0.18)" }}
            >
              {t("schedReviewAttentionBtn")}
            </button>
            <button
              type="button"
              onClick={dismissScheduleAlert}
              className="shrink-0 rounded-md p-0.5 opacity-80 hover:opacity-100"
              title={t("notifyCloseTitle")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    );
  }, [
    webAppInlineTopActive,
    authed,
    isLocked,
    callState.active,
    callState.phase,
    showVideoOverlay,
    videoOverlayMode,
    callTelemetry,
    callDevices,
    callDevicesLoading,
    callActionBusy,
    callHangupBusy,
    localCameraStatus,
    handleToggleCallMute,
    handleToggleCallCamera,
    handleHangupCall,
    openThreadById,
    refreshCallDevices,
    handleSelectCallDevices,
    toastError,
    dismissToastError,
    callNotice,
    dismissCallNotice,
    socialNotice,
    dismissSocialNotice,
    scheduleAlertNotice,
    dismissScheduleAlert,
    aiBackgroundBanner,
    t,
  ]);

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
        <div id="unread-divider" data-no-copy="true" className="my-2 flex select-none items-center gap-3">
          <div className="h-px flex-1" style={{ background: "var(--accent)", opacity: 0.35 }} />
          <span
            className="rounded-full px-3 py-0.5 text-xs font-semibold"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            {t("unreadDivider", { count: unreadDividerCount })}
          </span>
          {aiConfig?.enabled && !relayCfg?.enabled && (
            <AiUnreadSummaryButton
              threadId={activeThread.id}
              onSummarize={(tid) => void handleSummarizeUnread(tid)}
            />
          )}
          <div className="h-px flex-1" style={{ background: "var(--accent)", opacity: 0.35 }} />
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
              selectMode={selectMode}
              selectedMsgIds={selectedMsgIds}
              timeUndoMsgSecs={shareFileLimits.time_undomsg_secs}
              onToggleSelect={handleToggleSelectMsg}
              onStartSelect={handleStartSelect}
              onTogglePin={handleTogglePinMessage}
              onReply={handleReplyMessage}
              onReact={handleReactMessage}
              onRecall={handleRecallMessage}
              onDeleteLocal={handleDeleteLocalMessage}
              onOpenImage={openLightboxForUrl}
              onOpenProfile={handleOpenProfileModal}
              onForward={handleForwardSingle}
              onSaveFile={handleSaveRemoteFile}
              onCopyError={showError}
            />
          </>
        );
      }

      const m = entry.msg;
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
            translation={translationsByMsg[m.msg_id]}
            replaceWithTranslation={Boolean(activeThreadLang)}
            replyCount={replyGraph.repliesByRoot[m.msg_id]?.length ?? 0}
            quotedMessage={m.quote?.msg_id ? replyGraph.byId.get(m.quote.msg_id) ?? null : null}
            highlightQuery={inChatSearchOpen ? inChatSearchQuery : ""}
            selectMode={selectMode}
            selected={selectedMsgIds.has(m.msg_id)}
            onToggleSelect={handleToggleSelectMsg}
            onStartSelect={handleStartSelect}
            onTogglePin={handleTogglePinMessage}
            onReply={handleReplyMessage}
            onReact={handleReactMessage}
            onTapReaction={handleTapReaction}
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
            onTranslate={handleTranslateSingle}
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
      handleRecallMessage,
      handleDeleteLocalMessage,
      handleDeleteForEveryone,
      shareFileLimits.time_undomsg_secs,
      openLightboxForUrl,
      handleOpenProfileModal,
      handleForwardSingle,
      handleOpenMiniAppFromCard,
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
      connStatus,
      handleStartVoiceCall,
      activeCallCheck.disabledReason,
      blockedStickersCfg.rules,
      blockedStickersCfg.mode,
      recalledDisplayMode,
      handleBlockSticker,
      handleUnblockSticker,
    ],
  );

  const utilityModals = (
    <>
      {findUserOpen && (
        <Suspense fallback={null}>
          <FindUserModal
            open={findUserOpen}
            isLocked={effectiveLocked}
            initialPhone={findUserInitialPhone}
            threads={threads}
            onClose={() => {
              setFindUserOpen(false);
              setFindUserInitialPhone("");
            }}
            onOpenProfile={(profile) => {
              setProfileInitial(profile);
              setProfileUid(profile.uid);
            }}
            onStartChat={handleStartChatFromProfile}
            onSelectThread={(thread) => {
              selectAndRevealThread(thread.id);
              if (layout.mode === "single") setMobilePane("chat");
            }}
            onRequestUnlockHiddenThread={handleRequestOpenHiddenThread}
            onRelationshipChanged={handleRelationshipChanged}
          />
        </Suspense>
      )}

      {authed && friendRequestsOpen && (
        <Suspense fallback={null}>
          <FriendRequestsModal
            open={friendRequestsOpen}
            isLocked={effectiveLocked}
            onClose={() => setFriendRequestsOpen(false)}
            onOpenProfile={(uid) => {
              setProfileInitial(null);
              setProfileUid(uid);
            }}
            onStartChat={handleStartChatFromFriendRequest}
            onChanged={(receivedCount) => {
              const prevCount = pendingFriendRequestsCountRef.current;
              setPendingFriendRequestsCount(receivedCount);
              if (receivedCount < prevCount) {
                void refreshThreadsSilently();
              }
            }}
          />
        </Suspense>
      )}

      {authed && createGroupOpen && (
        <Suspense fallback={null}>
          <CreateGroupModal
            open={createGroupOpen}
            isLocked={effectiveLocked}
            myUid={myProfile?.uid}
            candidates={createGroupCandidates}
            defaultCountryCode={lang === "ko" ? "82" : "84"}
            onFindUserByPhone={(phone, countryCode) => bridge.findUserByPhone(phone, countryCode)}
            onCreateGroup={(payload) => bridge.groupCreate(payload)}
            onCreated={handleGroupCreated}
            onClose={() => setCreateGroupOpen(false)}
            labels={createGroupLabels}
          />
        </Suspense>
      )}

      {folderModalOpen && (
        <Suspense fallback={null}>
          <FolderEditorModal
            open={folderModalOpen}
            isLocked={effectiveLocked}
            folders={customFolders}
            threads={nonHiddenThreads}
            initialEditingFolder={editingFolder}
            onClose={() => {
              setFolderModalOpen(false);
              setEditingFolder(null);
            }}
            onSaveFolder={async (targetFolder) => {
              const updated = await bridge.saveChatFolder(targetFolder);
              setCustomFolders(updated);
            }}
            onDeleteFolder={async (folderId) => {
              const updated = await bridge.deleteChatFolder(folderId);
              setCustomFolders(updated);
              if (folder === `custom:${folderId}`) {
                setFolder("priority");
              }
            }}
            onReorderFolders={async (orderedIds) => {
              const updated = await bridge.reorderChatFolders(orderedIds);
              setCustomFolders(updated);
            }}
            onSyncRemoteLabels={async () => {
              const updated = await bridge.syncRemoteLabelFolders();
              setCustomFolders(updated);
              return updated.filter((f) => Boolean(f.remote_label_id)).length;
            }}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            authed={authed}
            isLocked={effectiveLocked}
            initialTab={settingsInitialTab}
            myProfile={myProfile}
            connStatus={connStatus}
            initialPhoneSyncStatus={phoneSyncStatus}
            initialPhoneRelinkProgress={phoneRelinkProgress}
            onOpenMyProfile={() => {
              if (myProfile?.uid) setProfileUid(myProfile.uid);
            }}
            onLogout={() => {
              void bridge
                .logout()
                .then(() => {
                  setAuthed(false);
                  resetSessionUi();
                  void refreshQr();
                })
                .catch(showError);
            }}
            theme={theme}
            onThemeChange={setTheme}
            fontSize={fontSize}
            onFontSizeChange={setFontSize}
            density={density}
            onDensityChange={setDensity}
            sendOnEnter={sendOnEnter}
            onSendOnEnterChange={setSendOnEnter}
            stickerSuggestEnabled={stickerSuggestEnabled}
            onStickerSuggestEnabledChange={setStickerSuggestEnabled}
            notifyPrefs={notifyPrefs}
            onNotifyPrefsChange={setNotifyPrefs}
            onTestSound={() => playMessageSound(true)}
            onTestNotification={() => {
              const sampleThread =
                nonHiddenThreads.find((t) => t.id === selectedId) ??
                nonHiddenThreads.find((t) => t.kind !== "cloud") ??
                nonHiddenThreads[0];
              const sampleMsg: MessageDto = {
                msg_id: `preview-${Date.now()}`,
                thread_id: sampleThread?.id || "cloud-me",
                sender_id: sampleThread?.id || "u-demo",
                sender_name: sampleThread?.title || "Teza",
                text: t("notifySampleText"),
                msg_type: "chat.text",
                ts: Date.now(),
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: null,
                reactions: [],
                attachment_url: null,
                attachment_name: null,
              };
              const { title, body } = formatNotificationContent({
                msg: sampleMsg,
                thread: sampleThread,
                previewMode: notifyPrefs.previewMode,
              });
              triggerNotifyPopup({
                thread_id: sampleMsg.thread_id,
                title,
                body,
                avatar: sampleThread?.avatar || "",
                theme,
                position: notifyPrefs.position,
                duration_ms: notifyPrefs.durationSec * 1000,
              });
            }}
            closeToTray={closeToTray}
            onCloseToTrayChange={setCloseToTray}
            customFoldersCount={customFolders.length}
            hiddenBuiltInFolders={hiddenBuiltInFolders}
            onToggleBuiltInFolder={handleToggleBuiltInFolder}
            railDisplayMode={railDisplayMode}
            onRailDisplayModeChange={(mode) => {
              setRailDisplayMode(mode);
              localStorage.setItem("teza.railDisplayMode", mode);
            }}
            onOpenFoldersModal={() => {
              setEditingFolder(null);
              setFolderModalOpen(true);
            }}
            quickMessagesCount={quickMessages.length}
            onOpenQuickMessages={() => setQuickMessagesModalOpen(true)}
            webAppsCfg={webAppsCfg}
            onWebAppsCfgChange={handleWebAppsCfgChange}
            onOpenWebApp={handleActivateWebApp}
            passcodeCfg={passcodeCfg}
            onUpdatePasscode={handleUpdatePasscode}
            onLockNow={() => {
              if (passcodeCfg.enabled) setIsLocked(true);
            }}
            hasHiddenPin={hasHiddenPin}
            hiddenThreadsCount={hiddenThreads.length}
            onOpenHiddenChats={() => {
              if (hasHiddenPin) {
                setHiddenPinModal({ mode: "unlock", targetThread: null });
              } else {
                setHiddenListUnlocked(true);
              }
            }}
            onOpenSetupHiddenPin={() => setHiddenPinModal({ mode: "setup", targetThread: null })}
            onOpenChangeHiddenPin={() => setHiddenPinModal({ mode: "change" })}
            onResetHiddenPin={handleResetHiddenPin}
            translateCfg={translateCfg}
            onOpenTranslateModal={() => setTranslateModalOpen(true)}
            threads={nonHiddenThreads}
            aiConfig={aiConfig}
            onAiConfigChange={(cfg) => {
              aiConfigRef.current = cfg;
              setAiConfig(cfg);
            }}
            onOpenAiChat={handleOpenAiChat}
            onProbeAntigravity={handleProbeAntigravity}
            onInstallAntigravity={handleInstallAntigravity}
            onAntigravityLogin={handleAntigravityLogin}
            onSubscribeAntigravityInstallProgress={handleSubscribeAntigravityProgress}
            emergencyStopping={aiEmergencyStopping}
            onEmergencyStop={handleAiEmergencyStop}
            blockedStickersConfig={blockedStickersCfg}
            onBlockedStickerModeChange={handleBlockedStickerModeChange}
            onUnblockStickerRule={handleUnblockSticker}
            onClearBlockedStickers={handleClearBlockedStickers}
            recalledDisplayMode={recalledDisplayMode}
            onRecalledDisplayModeChange={handleRecalledDisplayModeChange}
            showTezaAiCard={showTezaAiCard}
            onToggleShowTezaAiCard={handleToggleShowTezaAiCard}
            relayCfg={relayCfg}
            onRelaySaved={(cfg) => {
              applyRelaySummary(cfg);
              if (!authed) {
                void refreshQr();
              }
            }}
            focusRelay={focusRelaySettings}
            callDevices={callDevices}
            callDevicesLoading={callDevicesLoading}
            onRefreshCallDevices={refreshCallDevices}
            onSelectCallDevices={handleSelectCallDevices}
            appVersion={appVersion}
            availableUpdate={availableUpdate}
            onOpenUpdateModal={() => setUpdateModalOpen(true)}
            onOpenLocalHistoryBackup={(tab) => setLocalBackupModalState({ open: true, tab })}
            onOpenMediaHub={(tid) => {
              setMediaHubInitialThreadId(tid ?? null);
              setMediaHubOpen(true);
            }}
            shareTezaPresence={shareTezaPresence}
            onToggleShareTezaPresence={handleToggleShareTezaPresence}
            onClose={() => {
              setSettingsOpen(false);
              setFocusRelaySettings(false);
            }}
          />
        </Suspense>
      )}

      {localBackupModalState.open && (
        <Suspense fallback={null}>
          <LocalHistoryBackupModal
            open={localBackupModalState.open}
            isLocked={effectiveLocked}
            initialTab={localBackupModalState.tab}
            activeThread={
              activeThread ? { id: activeThread.id, title: activeThread.title } : null
            }
            onClose={() => setLocalBackupModalState((prev) => ({ ...prev, open: false }))}
          />
        </Suspense>
      )}

      {updateModalOpen && (
        <Suspense fallback={null}>
          <UpdateModal
            open={updateModalOpen}
            isLocked={effectiveLocked}
            currentVersion={appVersion}
            availableUpdate={availableUpdate}
            checking={checkingUpdate}
            errorText={updateError}
            lastCheckedAt={lastUpdateCheckAt}
            installing={updateInstalling}
            progress={updateInstallProgress}
            error={updateInstallError}
            onInstall={handleStartAppUpdateInstall}
            onCheckNow={() => checkForUpdates(false)}
            onClose={() => {
              if (!updateInstallingRef.current) {
                setUpdateModalOpen(false);
              }
            }}
          />
        </Suspense>
      )}

      {translateModalOpen && (
        <Suspense fallback={null}>
          <TranslateSettingsModal
            open={translateModalOpen}
            isLocked={effectiveLocked}
            config={translateCfg}
            aiConfig={aiConfig}
            relayEnabled={Boolean(relayCfg?.enabled)}
            onOpenAiSettings={() => {
              setTranslateModalOpen(false);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onClose={() => setTranslateModalOpen(false)}
            onSaved={(cfg) => {
              const prevCfg = translateCfgRef.current;
              setTranslateCfg(cfg);
              translateCfgRef.current = cfg;
              const providerChanged = Boolean(prevCfg && prevCfg.provider !== cfg.provider);
              const modeChanged = Boolean(prevCfg && prevCfg.detect_mode !== cfg.detect_mode);
              const langChanged = Boolean(prevCfg && prevCfg.target_lang !== cfg.target_lang);
              if (providerChanged || modeChanged || langChanged) {
                translationCacheRef.current.clear();
                translationsRef.current = {};
                setTranslationsByMsg({});
              }
              if (selectedId && threadAutoTranslate[selectedId]) {
                const nextLang = cfg.target_lang || translateCode;
                setThreadAutoTranslate((prev) => ({
                  ...prev,
                  [selectedId]: nextLang,
                }));
                if ((providerChanged || modeChanged) && !langChanged) {
                  void translateBatchMessages(messages, nextLang, false, providerChanged);
                }
              }
            }}
            onCacheCleared={() => {
              translationCacheRef.current.clear();
              translationsRef.current = {};
              setTranslationsByMsg({});
              if (selectedId && threadAutoTranslate[selectedId]) {
                void translateBatchMessages(messages, threadAutoTranslate[selectedId], false, false);
              }
            }}
          />
        </Suspense>
      )}
      {authed && scheduledModalOpen && (
        <Suspense fallback={null}>
          <ScheduledMessagesModal
            open={scheduledModalOpen}
            isLocked={effectiveLocked}
            threads={nonHiddenThreads}
            schedules={schedules}
            loading={schedulesLoading}
            initialThreadId={scheduledInitialThreadId}
            onClose={() => setScheduledModalOpen(false)}
            onRefresh={refreshSchedules}
            onCreate={async (input) => {
              const created = await bridge.scheduleCreate(input);
              await refreshSchedules();
              return created;
            }}
            onUpdate={async (id, input) => {
              const updated = await bridge.scheduleUpdate(id, input);
              await refreshSchedules();
              return updated;
            }}
            onCancel={async (id) => {
              const ok = await bridge.scheduleCancel(id);
              await refreshSchedules();
              return ok;
            }}
            onDelete={async (id) => {
              const ok = await bridge.scheduleDelete(id);
              await refreshSchedules();
              return ok;
            }}
            onSendNow={async (id) => {
              const updated = await bridge.scheduleSendNow(id);
              await refreshSchedules();
              return updated;
            }}
          />
        </Suspense>
      )}
      <HiddenChatPinModal
        open={Boolean(hiddenPinModal)}
        mode={hiddenPinModal?.mode ?? "setup"}
        targetThread={hiddenPinModal?.targetThread ?? null}
        onClose={() => setHiddenPinModal(null)}
        onSubmitSetup={handleSubmitSetupHiddenPin}
        onSubmitChange={handleSubmitChangeHiddenPin}
        onSubmitUnlock={handleSubmitUnlockHiddenPin}
      />
    </>
  );

  if (authChecking) {
    return (
      <div
        className="relative z-10 flex h-full w-full flex-col items-center justify-center gap-3 text-sm"
        style={{ background: "var(--bg-stage)", color: "var(--text-secondary)" }}
      >
        <RefreshCw className="h-6 w-6 animate-spin" style={{ color: "var(--accent)" }} />
        <span>{t("authCheckingSession")}</span>
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="relative z-10 flex h-full w-full flex-col">
        {showUpdateBanner && availableUpdate && (
          <UpdateBanner
            availableUpdate={availableUpdate}
            onOpenUpdateModal={() => setUpdateModalOpen(true)}
            onDismiss={handleDismissUpdateBanner}
          />
        )}
        <div className="min-h-0 flex-1">
          <QrLoginModal
            qrSvg={qrSvg}
            statusText={qrStatus}
            errorText={qrError}
            qrTimeoutSec={qrTimeoutSec}
            qrIssuedAtMs={qrIssuedAtMs}
            refreshing={qrRefreshing}
            relayCfg={relayCfg}
            onOpenRelaySettings={() => {
              setFocusRelaySettings(true);
              setSettingsOpen(true);
            }}
            onRefresh={() => void refreshQr()}
            onEnterDemo={() => setAuthed(true)}
          />
        </div>
        {utilityModals}
      </div>
    );
  }

  return (
    <TezaPresenceProvider getPeerStatus={getTezaPeerStatus}>
    <div className={`relative flex h-full w-full overflow-hidden ${buzzShaking ? "buzz-shaking" : ""}`}>
      <div ref={appShellRef} className="relative flex h-full w-full min-w-0 flex-1 overflow-hidden">
      <Suspense fallback={null}>
        <NavDrawer
          open={navDrawerOpen}
          isLocked={effectiveLocked}
          onClose={() => setNavDrawerOpen(false)}
          myProfile={myProfile}
          connStatus={connStatus}
          theme={theme}
          appVersion={appVersion}
          availableUpdate={availableUpdate}
          archivedCount={archivedThreads.length}
          hasPasscode={passcodeCfg.enabled}
          aiEnabled={Boolean(aiConfig?.enabled)}
          pendingSchedulesCount={pendingSchedulesCount}
          attentionScheduleCount={attentionScheduleCount}
          onOpenMyProfile={() => {
            if (myProfile?.uid) setProfileUid(myProfile.uid);
          }}
          onOpenSavedMessages={() => {
            const cloudId = threads.find((t) => t.kind === "cloud")?.id || "cloud-me";
            openThreadById(cloudId);
          }}
          onOpenMediaHub={() => {
            setMediaHubInitialThreadId(null);
            setMediaHubOpen(true);
          }}
          onOpenContacts={handleOpenContacts}
          onOpenAiChat={handleOpenAiChat}
          onOpenScheduledMessages={() => {
            setScheduledInitialThreadId(selectedId);
            setScheduledModalOpen(true);
          }}
          onOpenArchived={() => {
            leaveWebApps();
            setContactsOpen(false);
            setFolder("archived");
          }}
          onOpenFindUser={() => {
            setFindUserInitialPhone("");
            setFindUserOpen(true);
          }}
          onOpenFriendRequests={() => setFriendRequestsOpen(true)}
          pendingFriendRequestsCount={pendingFriendRequestsCount}
          pendingGroupInvitesCount={pendingGroupInvitesCount}
          onOpenFolders={() => {
            setEditingFolder(null);
            setFolderModalOpen(true);
          }}
          syncing={syncing}
          onSyncThreads={() => void syncRemoteThreads(true)}
          onOpenPhoneSync={() => {
            setPhoneSyncPostLoginBanner(false);
            setPhoneSyncModalOpen(true);
          }}
          phoneSyncActive={Boolean(
            phoneSyncStatus?.active || (phoneRelinkProgress && !phoneRelinkProgress.done),
          )}
          phoneSyncHasFastKey={Boolean(phoneSyncStatus?.has_temp_key && !phoneSyncStatus?.active)}
          onLockApp={() => {
            if (passcodeCfg.enabled) setIsLocked(true);
          }}
          onOpenSettings={(tab) => {
            setSettingsInitialTab(tab || "notifications");
            setSettingsOpen(true);
          }}
          onCycleTheme={cycleTheme}
          onOpenUpdateModal={() => setUpdateModalOpen(true)}
          onLogout={() => {
            void bridge
              .logout()
              .then(() => {
                setAuthed(false);
                resetSessionUi();
                void refreshQr();
              })
              .catch(showError);
          }}
        />
      </Suspense>
      {/* Column 1: Folder Rail */}
      {!isPopoutMode && (
      <aside
        className={`tf-rail relative z-10 shrink-0 flex-col overflow-hidden ${
          layout.mode === "single"
            ? mobilePane === "chat" && !contactsOpen
              ? "hidden"
              : railDisplayMode === "icon-only"
                ? "flex w-[52px]"
                : railDisplayMode === "text-only"
                  ? "flex w-[96px]"
                  : "flex w-[64px]"
            : railDisplayMode === "icon-only"
              ? "flex w-[56px]"
              : railDisplayMode === "text-only"
                ? "flex w-[104px]"
                : "flex w-[78px]"
        }`}
        style={{ borderRight: "1px solid var(--border-subtle)" }}
      >
        <div className="flex w-full shrink-0 flex-col items-center px-1.5 pb-1 pt-2.5">
          <button
            type="button"
            onClick={() => setNavDrawerOpen(true)}
            title={
              attentionScheduleCount > 0
                ? `${t("menuMainSettings")} · ${t("navSchedulesAttentionTitle", { count: attentionScheduleCount })}`
                : t("menuMainSettings")
            }
            className="tf-rail-btn relative flex w-full items-center justify-center rounded-xl py-2"
            style={{ color: "var(--rail-text)" }}
          >
            <Menu className="h-5 w-5" />
            {attentionScheduleCount > 0 ? (
              <span className="absolute right-3 top-1.5 h-2 w-2 rounded-full bg-amber-400" />
            ) : (
              availableUpdate && (
                <span className="absolute right-3 top-1.5 h-2 w-2 rounded-full bg-emerald-400" />
              )
            )}
          </button>
          <div className="mt-1.5 h-px w-8" style={{ background: "var(--border-subtle)" }} />
        </div>

        <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto px-1.5 py-1.5">
          {visibleBuiltInFolders.map((item) => {
            const Icon = item.icon;
            const active =
              !activeWebApp &&
              !webAppHubVisible &&
              !miniAppFullVisible &&
              !contactsOpen &&
              !aiChatOpen &&
              folder === item.id;
            const folderDisplayedInSidebar =
              !activeWebApp &&
              !webAppHubVisible &&
              !miniAppFullVisible &&
              !contactsOpen &&
              !aiChatOpen &&
              folder === item.id;
            const supportsUnread = supportsFolderKeyUnreadFilter(item.id);
            const unreadFilterActive = folderDisplayedInSidebar && folderUnreadOnly && supportsUnread;
            const badge =
              item.id === "all"
                ? 0
                : countFolderUnread(threads, item.id, customFolders, muteTickNow);
            const itemLabel = t(item.labelKey);
            const itemTitle =
              active && supportsUnread
                ? unreadFilterActive
                  ? t("railUnreadHintActive", { label: itemLabel })
                  : t("railUnreadHintClickToFilter", { label: itemLabel })
                : itemLabel;
            const isTextOnly = railDisplayMode === "text-only";
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`rail-folder-${item.id}`}
                onClick={() => {
                  setCategoryDropdownOpen(false);
                  handleRailFolderClick(item.id);
                }}
                title={itemTitle}
                className={`tf-rail-btn ${active ? "tf-rail-btn-active" : ""} relative flex w-full shrink-0 rounded-xl ${
                  railDisplayMode === "icon-only"
                    ? "flex-col items-center justify-center py-2.5"
                    : isTextOnly
                      ? "flex-row items-center justify-between gap-1 py-2 pl-3 pr-2 text-left text-[12px] font-medium"
                      : "flex-col items-center justify-center gap-1 py-2 text-xs font-medium"
                }`}
                style={{
                  background: active ? "var(--rail-active-bg)" : undefined,
                  color: active ? "var(--rail-text-active)" : "var(--rail-text)",
                  boxShadow: unreadFilterActive ? "inset 0 0 0 1.5px var(--accent)" : undefined,
                }}
              >
                {!isTextOnly && <Icon className="h-5 w-5 shrink-0" />}
                {railDisplayMode !== "icon-only" && (
                  <span
                    className={
                      isTextOnly
                        ? "min-w-0 flex-1 truncate text-left leading-tight"
                        : "line-clamp-2 max-w-full px-0.5 text-center text-[11px] leading-[1.15]"
                    }
                  >
                    {itemLabel}
                  </span>
                )}
                {unreadFilterActive && (
                  <span
                    aria-hidden="true"
                    className={
                      isTextOnly
                        ? "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full"
                        : "absolute bottom-1 right-1 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full"
                    }
                    style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                  >
                    <Filter className="h-2 w-2" />
                  </span>
                )}
                {badge > 0 && (
                  <span
                    className={
                      isTextOnly
                        ? "shrink-0 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none"
                        : "absolute right-1 top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                    }
                    style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                  >
                    {badge > 99 ? "99+" : badge}
                  </span>
                )}
              </button>
            );
          })}

          <div className="my-1 h-px w-8 shrink-0" style={{ background: "var(--border-subtle)" }} />
          {(() => {
            const active = contactsOpen && !activeWebApp && !webAppHubOpen && !miniAppFullVisible;
            const contactsBadge = pendingFriendRequestsCount + pendingGroupInvitesCount;
            const contactsLabel =
              lang === "en" ? "Contacts" : lang === "ko" ? "연락처" : "Danh bạ";
            const isTextOnly = railDisplayMode === "text-only";
            return (
              <button
                type="button"
                data-testid="rail-contacts-btn"
                title={contactsLabel}
                onClick={handleOpenContacts}
                className={`tf-rail-btn ${active ? "tf-rail-btn-active" : ""} relative flex w-full shrink-0 rounded-xl ${
                  railDisplayMode === "icon-only"
                    ? "flex-col items-center justify-center py-2.5"
                    : isTextOnly
                      ? "flex-row items-center justify-between gap-1 py-2 pl-3 pr-2 text-left text-[12px] font-medium"
                      : "flex-col items-center justify-center gap-1 py-2 text-xs font-medium"
                }`}
                style={{
                  background: active ? "var(--rail-active-bg)" : undefined,
                  color: active ? "var(--rail-text-active)" : "var(--rail-text)",
                }}
              >
                {!isTextOnly && <BookUser className="h-5 w-5 shrink-0" />}
                {railDisplayMode !== "icon-only" && (
                  <span
                    className={
                      isTextOnly
                        ? "min-w-0 flex-1 truncate text-left leading-tight"
                        : "max-w-full truncate px-0.5"
                    }
                  >
                    {contactsLabel}
                  </span>
                )}
                {contactsBadge > 0 && (
                  <span
                    className={
                      isTextOnly
                        ? "shrink-0 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none"
                        : "absolute right-1 top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                    }
                    style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                  >
                    {contactsBadge > 99 ? "99+" : contactsBadge}
                  </span>
                )}
              </button>
            );
          })()}

          {(showTezaAiCard ||
            pendingAiApprovals.length > 0 ||
            aiIsStreaming ||
            aiUnreadCompletedCount > 0) && (
            <>
              <div className="my-1 h-px w-8 shrink-0" style={{ background: "var(--border-subtle)" }} />
              {(() => {
                const active = aiChatOpen && !activeWebApp && !webAppHubOpen && !contactsOpen;
                const isTextOnly = railDisplayMode === "text-only";
                const pendingCount = pendingAiApprovals.length;
                const bgStreaming = aiIsStreaming && !active;
                const bgUnread = !active ? aiUnreadCompletedCount : 0;
                return (
                  <button
                    type="button"
                    title={
                      pendingCount > 0
                        ? t("aiRailPendingApprovalTooltip", { count: pendingCount })
                        : bgStreaming
                          ? t("aiRailBackgroundRunningTooltip")
                          : bgUnread > 0
                            ? t("aiRailBackgroundDoneTooltip", { count: bgUnread })
                            : "Teza AI"
                    }
                    onClick={handleOpenAiChat}
                    className={`tf-rail-btn ${active ? "tf-rail-btn-active" : ""} relative flex w-full shrink-0 rounded-xl ${
                      railDisplayMode === "icon-only"
                        ? "flex-col items-center justify-center py-2.5"
                        : isTextOnly
                          ? "flex-row items-center justify-between gap-1 py-2 pl-3 pr-2 text-left text-[12px] font-medium"
                          : "flex-col items-center justify-center gap-1 py-2 text-xs font-medium"
                    }`}
                    style={{
                      background: active ? "var(--rail-active-bg)" : undefined,
                      color: active ? "var(--rail-text-active)" : "var(--rail-text)",
                    }}
                  >
                    {!isTextOnly &&
                      (bgStreaming && pendingCount === 0 ? (
                        <Loader2
                          className="h-5 w-5 shrink-0 animate-spin"
                          style={{ color: "var(--accent)" }}
                        />
                      ) : (
                        <Sparkles
                          className="h-5 w-5 shrink-0"
                          style={{ color: active ? "var(--rail-text-active)" : "var(--accent)" }}
                        />
                      ))}
                    {railDisplayMode !== "icon-only" && (
                      <span
                        className={
                          isTextOnly
                            ? "min-w-0 flex-1 truncate text-left leading-tight"
                            : "max-w-full truncate px-0.5"
                        }
                      >
                        Teza AI
                      </span>
                    )}
                    {pendingCount > 0 ? (
                      <span
                        aria-label={t("aiRailPendingApprovalTooltip", { count: pendingCount })}
                        className={
                          isTextOnly
                            ? "animate-pulse shrink-0 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none"
                            : "animate-pulse absolute right-1 top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none shadow-sm"
                        }
                        style={{
                          background: "#f59e0b",
                          color: "#1c1917",
                          boxShadow: "0 0 0 2px var(--bg-rail, rgba(245,158,11,0.35))",
                        }}
                      >
                        {pendingCount > 9 ? "9+" : pendingCount}
                      </span>
                    ) : bgStreaming ? (
                      <span
                        aria-label={t("aiRailBackgroundRunningTooltip")}
                        className={
                          isTextOnly
                            ? "inline-flex shrink-0 items-center justify-center rounded-full p-0.5"
                            : "absolute right-1.5 top-1.5 h-2.5 w-2.5 animate-pulse rounded-full shadow-sm"
                        }
                        style={{
                          background: "var(--accent)",
                          color: "var(--text-on-accent)",
                          boxShadow: "0 0 0 2px var(--bg-rail, rgba(56,189,248,0.35))",
                        }}
                      >
                        {isTextOnly && <Loader2 className="h-3 w-3 animate-spin" />}
                      </span>
                    ) : bgUnread > 0 ? (
                      <span
                        aria-label={t("aiRailBackgroundDoneTooltip", { count: bgUnread })}
                        className={
                          isTextOnly
                            ? "shrink-0 min-w-[18px] rounded-full bg-emerald-500 px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-white"
                            : "absolute right-1 top-1 min-w-[16px] rounded-full bg-emerald-500 px-1 py-0.5 text-center text-[10px] font-bold leading-none text-white shadow-sm"
                        }
                      >
                        {bgUnread > 9 ? "9+" : bgUnread}
                      </span>
                    ) : null}
                  </button>
                );
              })()}
            </>
          )}

          <div className="my-1 h-px w-8 shrink-0" style={{ background: "var(--border-subtle)" }} />
          {(() => {
            const active = webAppHubOpen || Boolean(activeWebApp) || miniAppFullVisible;
            const enabledMiniAppsCount = miniApps.filter((m) => m.enabled).length;
            const totalApps = enabledMiniAppsCount + (webAppsCfg.enabled ? webAppsCfg.items.length : 0);
            const isTextOnly = railDisplayMode === "text-only";
            return (
              <button
                type="button"
                data-testid="rail-miniapps-btn"
                title={t("miniAppsHubTitle")}
                onClick={() => {
                  if (activeWebApp) {
                    void bridge.webappHideAll();
                  }
                  setAiChatOpen(false);
                  setContactsOpen(false);
                  setActiveWebAppId(null);
                  setMiniAppFullMode(false);
                  setWebAppHubOpen(true);
                  if (layout.mode === "single") setMobilePane("chat");
                }}
                className={`tf-rail-btn ${active ? "tf-rail-btn-active" : ""} relative flex w-full shrink-0 rounded-xl ${
                  railDisplayMode === "icon-only"
                    ? "flex-col items-center justify-center py-2.5"
                    : isTextOnly
                      ? "flex-row items-center justify-between gap-1 py-2 pl-3 pr-2 text-left text-[12px] font-medium"
                      : "flex-col items-center justify-center gap-1 py-2 text-xs font-medium"
                }`}
                style={{
                  background: active ? "var(--rail-active-bg)" : undefined,
                  color: active ? "var(--rail-text-active)" : "var(--rail-text)",
                }}
              >
                {!isTextOnly && <Blocks className="h-5 w-5 shrink-0" />}
                {railDisplayMode !== "icon-only" && (
                  <span
                    className={
                      isTextOnly
                        ? "min-w-0 flex-1 truncate text-left leading-tight"
                        : "max-w-full truncate px-0.5"
                    }
                  >
                    {t("webappMenuLabel")}
                  </span>
                )}
                {totalApps > 0 && (
                  <span
                    className={
                      isTextOnly
                        ? "shrink-0 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none"
                        : "absolute right-1 top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                    }
                    style={{
                      background: active ? "var(--accent)" : "var(--rail-badge-bg)",
                      color: active ? "var(--text-on-accent)" : "var(--rail-badge-text)",
                    }}
                  >
                    {totalApps}
                  </span>
                )}
              </button>
            );
          })()}
        </div>

        <div
          className="flex w-full shrink-0 flex-col items-center gap-1.5 px-1.5 py-2.5"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          {passcodeCfg.enabled && (
            <button
              type="button"
              onClick={() => setIsLocked(true)}
              title={t("lockAppShortcut")}
              className="tf-rail-btn flex w-full items-center justify-center rounded-lg py-2"
              style={{ color: "var(--rail-text)" }}
            >
              <Lock className="h-5 w-5" />
            </button>
          )}
          {availableUpdate && availableUpdateVersion && (
            <button
              type="button"
              onClick={() => setUpdateModalOpen(true)}
              title={t("railUpdateTooltip", { version: availableUpdateVersion })}
              aria-label={t("railUpdateTooltip", { version: availableUpdateVersion })}
              className={`tf-rail-btn relative flex w-full shrink-0 rounded-xl ${
                railDisplayMode === "icon-only"
                  ? "flex-col items-center justify-center py-2"
                  : railDisplayMode === "text-only"
                    ? "flex-col items-start justify-center gap-0.5 px-2 py-1.5 text-left"
                    : "flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-center"
              }`}
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
                border: "1px solid var(--accent)",
              }}
            >
              {railDisplayMode !== "text-only" && (
                <>
                  <ArrowDownToLine className="h-4 w-4 shrink-0" />
                  <span
                    className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-emerald-500"
                    aria-hidden="true"
                  />
                </>
              )}
              {railDisplayMode === "text-only" && (
                <span className="flex w-full items-center justify-between gap-1 text-[11.5px] font-semibold leading-tight">
                  <span className="min-w-0 truncate">{t("railUpdateLabel")}</span>
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500"
                    aria-hidden="true"
                  />
                </span>
              )}
              {railDisplayMode === "icon-text" && (
                <span className="max-w-full truncate text-[10.5px] font-semibold leading-tight">
                  {t("railUpdateLabel")}
                </span>
              )}
              {railDisplayMode !== "icon-only" && availableUpdateTag && (
                <span className="max-w-full truncate font-mono text-[9.5px] font-semibold leading-none opacity-85">
                  {availableUpdateTag}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setSettingsInitialTab("notifications");
              setSettingsOpen(true);
            }}
            title={t("settingsTeza")}
            className="tf-rail-btn relative flex w-full items-center justify-center rounded-lg py-2"
            style={{ color: "var(--rail-text)" }}
          >
            <Settings className="h-5 w-5" />
          </button>
        </div>
      </aside>
      )}

      {!isPopoutMode && activeWebApp ? (
        <Suspense fallback={webAppStageFallback}>
          <WebAppWorkspace
            app={activeWebApp}
            suspended={webappSuspended}
            topSlot={webAppTopSlot}
            allEmbeddedApps={embeddedWebApps}
            onSelectApp={handleActivateWebApp}
            onBackToHub={() => {
              void bridge.webappHideAll();
              setActiveWebAppId(null);
              setWebAppHubOpen(true);
            }}
            onCloseToChat={leaveWebApps}
            onOpenExternal={(url) => void bridge.openExternalUrl(url).catch(showError)}
            onError={showError}
          />
        </Suspense>
      ) : miniAppFullVisible ? (
        <Suspense fallback={webAppStageFallback}>
          <MiniAppSidePanel
            open
            fullMode
            isLocked={effectiveLocked}
            theme={theme}
            activeThread={
              activeThread
                ? {
                    threadId: activeThread.id,
                    title: activeThread.title,
                    kind: activeThread.kind,
                  }
                : null
            }
            personalApps={miniApps}
            groupActiveApps={activeGroupApprovedMiniApps}
            session={activeMiniAppSession}
            loading={miniAppSessionLoading}
            error={miniAppSessionError}
            permissions={activeMiniAppPermissions}
            forwardedEvent={forwardedToMiniApp}
            groupDbEvent={groupDbUpdateForMiniApp}
            onSelectApp={(appId, opts) =>
              void openMiniAppWithPermissionCheck({
                appId,
                mode: "full",
                groupId: opts?.groupId ?? null,
              })
            }
            onReloadSession={handleReloadMiniAppSession}
            onToggleFullMode={() => setMiniAppFullMode(false)}
            onOpenHub={() => {
              setMiniAppFullMode(false);
              setWebAppHubOpen(true);
            }}
            onClose={handleCloseMiniAppSidePanel}
            onForwardedConsumed={handleForwardedMiniAppConsumed}
            onSetPermission={handleSetMiniAppPermission}
            onPermissionRequired={handleMiniAppPermissionRequired}
            onRpcError={showError}
          />
        </Suspense>
      ) : webAppHubOpen ? (
        <Suspense fallback={webAppStageFallback}>
          <WebAppHub
            config={webAppsCfg}
            lastActiveId={lastOpenedWebAppId}
            topSlot={aiBackgroundBanner}
            miniApps={miniApps}
            miniAppsLoading={miniAppsLoading}
            activeMiniAppId={activeMiniAppSession?.app_id ?? null}
            activeGroupId={activeThread?.kind === "group" ? activeThread.id : null}
            activeGroupTitle={activeThread?.kind === "group" ? activeThread.title : null}
            activeGroupApprovedAppIds={activeGroupApprovedMiniApps.map((b) => b.app_id)}
            groupTargets={miniAppGroupTargets}
            canBuildWithAi={Boolean(aiConfig?.enabled)}
            onChangeConfig={handleWebAppsCfgChange}
            onLaunch={handleActivateWebApp}
            onOpenExternal={(url) => void bridge.openExternalUrl(url).catch(showError)}
            onRefreshMiniApps={() => void refreshMiniApps()}
            onLaunchMiniApp={(appId, mode) =>
              void openMiniAppWithPermissionCheck({
                appId,
                mode,
                groupId:
                  activeThread?.kind === "group" &&
                  miniApps.find((m) => m.app_id === appId)?.scope === "group"
                    ? activeThread.id
                    : null,
              })
            }
            onActivateGroupBuiltinMiniApp={handleActivateGroupBuiltinFromHub}
            onToggleMiniAppEnabled={handleToggleMiniAppEnabled}
            onUninstallMiniApp={handleUninstallMiniApp}
            onInstallLocalMiniApp={handleInstallLocalMiniApp}
            onExportSkillMd={handleExportSkillMd}
            onInspectMiniAppPermissions={(manifest, sha256) =>
              setMiniAppPermModal({
                manifest,
                requestedPermissions: manifest.permissions,
                sha256,
                threadId: selectedIdRef.current || null,
                threadTitle: activeThread?.title ?? null,
              })
            }
            onProbeGroupAdminRole={handleProbeGroupAdminRole}
            onStoreAppInstalled={handleStoreAppInstalled}
            onBuildMiniAppWithAi={() => handleQuickBuildMiniAppWithAi()}
            onForkMiniAppWithAi={(app) =>
              handleForkMiniAppWithAi({
                appId: app.app_id,
                name: app.manifest.name,
                version: app.version,
                groupId:
                  activeThread?.kind === "group" && app.scope === "group"
                    ? activeThread.id
                    : undefined,
                groupTitle:
                  activeThread?.kind === "group" && app.scope === "group"
                    ? activeThread.title
                    : undefined,
              })
            }
            onOpenQuickBuilder={() =>
              setMiniAppQuickBuilderCtx({
                open: true,
                groupId: activeThread?.kind === "group" ? activeThread.id : null,
                groupTitle: activeThread?.kind === "group" ? activeThread.title : null,
              })
            }
            onCloseToChat={() => {
              setWebAppHubOpen(false);
              if (!selectedIdRef.current) {
                setMobilePane("list");
              }
            }}
          />
        </Suspense>
      ) : contactsOpen ? (
        <Suspense fallback={webAppStageFallback}>
          <ContactsView
            threads={threads}
            onlineByUid={onlineByUid}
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
      ) : (
        <>
      {/* Column 2: Resizable / Auto-Collapsing Thread List */}
      {!isPopoutMode && (
      <section
        className={`relative z-10 shrink-0 flex-col ${
          layout.mode === "single"
            ? mobilePane === "chat"
              ? "hidden"
              : "flex min-w-0 flex-1"
            : "flex"
        }`}
        style={{
          width:
            layout.mode === "single"
              ? undefined
              : layout.mode === "compact"
                ? "72px"
                : `${sidebarWidth}px`,
          background: "var(--bg-sidebar)",
          borderRight: layout.mode === "single" ? undefined : "1px solid var(--border-subtle)",
        }}
      >
        {layout.mode === "single" && mobilePane === "list" && aiBackgroundBanner}
        {layout.mode === "compact" ? (
          <div className="flex flex-col items-center gap-1.5 px-2 py-2.5">
            <button
              type="button"
              onClick={() => setQuickSearchOpen(true)}
              title={t("globalSearchTitle")}
              className="hover-menu flex h-9 w-9 items-center justify-center rounded-xl transition"
              style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
            >
              <Search className="h-4 w-4" />
            </button>
            {!isHiddenListVisible && folder !== "archived" && (
              <ConversationCategoryBar
                compact
                folder={folder}
                folderUnreadOnly={folderUnreadOnly}
                canFilterCurrentFolderUnread={canFilterCurrentFolderUnread}
                activeFolderUnreadCount={activeFolderUnreadCount}
                customFolders={customFolders}
                threads={threads}
                muteTickNow={muteTickNow}
                dropdownOpen={categoryDropdownOpen}
                onDropdownOpenChange={setCategoryDropdownOpen}
                renderFolderIcon={renderFolderIcon}
                onSelectFolder={handleRailFolderClick}
                onClearCategory={() => {
                  const target = resolveClearCategoryTarget(
                    lastBuiltInFolderRef.current,
                    hiddenBuiltInFolders,
                  );
                  prevFolderKeyRef.current = target;
                  setFolder(target);
                  setFolderUnreadOnly(false);
                  setUnreadFilterPreservedId(null);
                  sidebarListRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onToggleUnreadOnly={() => {
                  setFolderUnreadOnly((prev) => !prev);
                  setUnreadFilterPreservedId(null);
                  sidebarListRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onOpenFolderManager={(cf) => {
                  setEditingFolder(cf ?? null);
                  setFolderModalOpen(true);
                }}
                onOpenFolderContextMenu={(cf, x, y) => {
                  setThreadMenu(null);
                  setFolderMenu({ folder: cf, x, y });
                }}
              />
            )}
            <button
              type="button"
              onClick={() => {
                setFindUserInitialPhone("");
                setFindUserOpen(true);
              }}
              title={t("findFriendByPhoneTitle")}
              className="hover-menu flex h-9 w-9 items-center justify-center rounded-xl transition"
              style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
            >
              <UserPlus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setCreateGroupOpen(true)}
              title={t("createGroupBtnTitle")}
              aria-label={t("createGroupBtnTitle")}
              className="hover-menu flex h-9 w-9 items-center justify-center rounded-xl transition"
              style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
            >
              <UsersRound className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setFriendRequestsOpen(true)}
              title={t("friendRequestsMenu")}
              className="hover-menu relative flex h-9 w-9 items-center justify-center rounded-xl transition"
              style={{
                background: "var(--bg-surface)",
                color: pendingFriendRequestsCount > 0 ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <UserCheck className="h-4 w-4" />
              {pendingFriendRequestsCount > 0 && (
                <span
                  className="absolute -right-1 -top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                  style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                >
                  {pendingFriendRequestsCount > 99 ? "99+" : pendingFriendRequestsCount}
                </span>
              )}
            </button>
          </div>
        ) : (
          <div className="p-3 pb-2">
            <div className="mb-2 flex items-center justify-between gap-1">
              <span
                className="min-w-0 truncate pl-1 text-[12px] font-semibold tracking-wide"
                style={{ color: "var(--text-secondary)" }}
              >
                {isHiddenListVisible
                  ? t("hiddenBadge")
                  : folder === "cloud"
                    ? t("folderCloud")
                    : t("railMessagesLabel")}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                {hiddenThreads.length > 0 && (
                  <button
                    type="button"
                    data-testid="hidden-chats-open-btn"
                    onClick={() => {
                      if (isHiddenListVisible) {
                        handleLockHiddenChatsAgain();
                      } else if (hasHiddenPin) {
                        setHiddenPinModal({ mode: "unlock", targetThread: null });
                      } else {
                        setHiddenListUnlocked(true);
                      }
                    }}
                    title={
                      isHiddenListVisible
                        ? t("hideHiddenChatsAgain")
                        : lang === "en"
                          ? `Hidden conversations (${hiddenThreads.length})`
                          : lang === "ko"
                            ? `숨긴 대화 (${hiddenThreads.length})`
                            : `Trò chuyện ẩn (${hiddenThreads.length})`
                    }
                    aria-label={
                      isHiddenListVisible
                        ? t("hideHiddenChatsAgain")
                        : lang === "en"
                          ? `Hidden conversations (${hiddenThreads.length})`
                          : lang === "ko"
                            ? `숨긴 대화 (${hiddenThreads.length})`
                            : `Trò chuyện ẩn (${hiddenThreads.length})`
                    }
                    className="hover-menu relative shrink-0 rounded-lg p-1.5 transition"
                    style={{
                      background: isHiddenListVisible ? "var(--accent-soft)" : "var(--bg-surface)",
                      color: isHiddenListVisible ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    <Lock className="h-3.5 w-3.5" />
                    {!isHiddenListVisible && hiddenThreads.some((ht) => ht.unread_count > 0) && (
                      <span
                        className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full"
                        style={{ background: "var(--accent)" }}
                      />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setFindUserInitialPhone(looksLikePhoneQuery(filterText) ? filterText.trim() : "");
                    setFindUserOpen(true);
                  }}
                  title={t("findFriendByPhoneTitle")}
                  aria-label={t("findFriendByPhoneTitle")}
                  className="hover-menu shrink-0 rounded-lg p-1.5 transition"
                  style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setCreateGroupOpen(true)}
                  title={t("createGroupBtnTitle")}
                  aria-label={t("createGroupBtnTitle")}
                  className="hover-menu shrink-0 rounded-lg p-1.5 transition"
                  style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                >
                  <UsersRound className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="sidebar-join-group-link-btn"
                  onClick={() => {
                    const found = extractZaloGroupInviteLink(filterText);
                    setJoinGroupInitialLink(found ?? "");
                    setJoinGroupLinkOpen(true);
                  }}
                  title={
                    lang === "en"
                      ? "Join group via invite link"
                      : lang === "ko"
                        ? "초대 링크로 그룹 참여"
                        : "Tham gia nhóm bằng link mời"
                  }
                  aria-label={
                    lang === "en"
                      ? "Join group via invite link"
                      : lang === "ko"
                        ? "초대 링크로 그룹 참여"
                        : "Tham gia nhóm bằng link mời"
                  }
                  className="hover-menu shrink-0 rounded-lg p-1.5 transition"
                  style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                >
                  <Link2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setFriendRequestsOpen(true)}
                  title={t("friendRequestsMenu")}
                  aria-label={t("friendRequestsMenu")}
                  className="hover-menu relative shrink-0 rounded-lg p-1.5 transition"
                  style={{
                    background: "var(--bg-surface)",
                    color: pendingFriendRequestsCount > 0 ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  <UserCheck className="h-3.5 w-3.5" />
                  {pendingFriendRequestsCount > 0 && (
                    <span
                      className="absolute -right-1 -top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                      style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                    >
                      {pendingFriendRequestsCount > 99 ? "99+" : pendingFriendRequestsCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => void syncRemoteThreads(true)}
                  title={t("syncThreadsTitle")}
                  aria-label={t("syncThreadsTitle")}
                  className="hover-menu shrink-0 rounded-lg p-1.5 transition disabled:opacity-55"
                  style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                </button>
              </div>
            </div>
            <div
              className="flex w-full min-w-0 items-center gap-2 rounded-full px-3 py-1.5"
              style={{ background: "var(--bg-surface)" }}
            >
              <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
              <input
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e)) return;
                  if (e.key === "Escape" && filterText.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    setFilterText("");
                  } else if (e.key === "Enter" && filterText.trim()) {
                    if (visibleThreads.length > 0) {
                      e.preventDefault();
                      const firstThread = visibleThreads[0];
                      if (firstThread.is_hidden && !isHiddenListVisible) {
                        handleRequestOpenHiddenThread(firstThread);
                      } else {
                        selectAndRevealThread(firstThread.id);
                        if (layout.mode === "single") setMobilePane("chat");
                      }
                    } else if (sidebarMutualGroups.length > 0) {
                      e.preventDefault();
                      selectAndRevealThread(sidebarMutualGroups[0].thread.id);
                      if (layout.mode === "single") setMobilePane("chat");
                    } else if (looksLikePhoneQuery(filterText)) {
                      e.preventDefault();
                      setFindUserInitialPhone(filterText.trim());
                      setFindUserOpen(true);
                    }
                  }
                }}
                placeholder={t("searchThreadPlaceholder")}
                className="w-full min-w-0 bg-transparent text-[15px] outline-none"
              />
              {filterText.length > 0 && (
                <button
                  type="button"
                  onClick={() => setFilterText("")}
                  title={t("clearSearchTitle")}
                  aria-label={t("clearSearchTitle")}
                  className="hover-menu shrink-0 rounded-full p-0.5 transition"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {looksLikePhoneQuery(filterText) && (
              <button
                type="button"
                onClick={() => {
                  setFindUserInitialPhone(filterText.trim());
                  setFindUserOpen(true);
                }}
                className="hover-menu mt-2 flex w-full items-center gap-2 rounded-xl px-3 py-1.5 text-left text-xs font-medium transition"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <UserPlus className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {t("findFriendByPhonePrompt", { query: filterText.trim() })}
                </span>
              </button>
            )}
            {!isHiddenListVisible && folder !== "archived" && (
              <ConversationCategoryBar
                folder={folder}
                folderUnreadOnly={folderUnreadOnly}
                canFilterCurrentFolderUnread={canFilterCurrentFolderUnread}
                activeFolderUnreadCount={activeFolderUnreadCount}
                customFolders={customFolders}
                threads={threads}
                muteTickNow={muteTickNow}
                dropdownOpen={categoryDropdownOpen}
                onDropdownOpenChange={setCategoryDropdownOpen}
                renderFolderIcon={renderFolderIcon}
                onSelectFolder={handleRailFolderClick}
                onClearCategory={() => {
                  const target = resolveClearCategoryTarget(
                    lastBuiltInFolderRef.current,
                    hiddenBuiltInFolders,
                  );
                  prevFolderKeyRef.current = target;
                  setFolder(target);
                  setFolderUnreadOnly(false);
                  setUnreadFilterPreservedId(null);
                  sidebarListRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onToggleUnreadOnly={() => {
                  setFolderUnreadOnly((prev) => !prev);
                  setUnreadFilterPreservedId(null);
                  sidebarListRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onOpenFolderManager={(cf) => {
                  setEditingFolder(cf ?? null);
                  setFolderModalOpen(true);
                }}
                onOpenFolderContextMenu={(cf, x, y) => {
                  setThreadMenu(null);
                  setFolderMenu({ folder: cf, x, y });
                }}
              />
            )}
          </div>
        )}

        <div
          ref={sidebarListRef}
          className={`flex-1 overflow-y-auto pb-2 ${layout.mode === "compact" ? "px-1.5" : "px-2"}`}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (
              visibleThreads.length > threadRenderLimit &&
              el.scrollHeight - el.scrollTop - el.clientHeight < 240
            ) {
              setThreadRenderLimit((prev) => prev + 100);
            }
          }}
        >
          {isHiddenListVisible && (
            <div
              data-testid="hidden-chats-banner"
              className="mb-2 flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
              style={{
                background: "var(--accent-soft)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {layout.mode === "compact" ? (
                <button
                  type="button"
                  onClick={handleLockHiddenChatsAgain}
                  title={t("hideHiddenChatsAgain")}
                  className="flex w-full items-center justify-center py-0.5"
                  style={{ color: "var(--accent)" }}
                >
                  <Lock className="h-4 w-4" />
                </button>
              ) : (
                <>
                  <div className="flex min-w-0 items-center gap-2 font-semibold" style={{ color: "var(--accent)" }}>
                    <Lock className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {t("hiddenChatsBannerTitle", { count: hiddenThreads.length })}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleLockHiddenChatsAgain}
                    className="shrink-0 rounded-lg px-2 py-1 font-medium transition hover:opacity-85"
                    style={{ background: "var(--bg-panel-solid)", color: "var(--text-primary)" }}
                  >
                    {t("hideHiddenChatsAgain")}
                  </button>
                </>
              )}
            </div>
          )}

          {folder === "archived" && !isHiddenListVisible && (
            <div
              className="mb-2 flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {layout.mode === "compact" ? (
                <button
                  type="button"
                  onClick={() => setFolder("priority")}
                  title={t("backToPriorityThreads")}
                  className="flex w-full items-center justify-center py-0.5"
                  style={{ color: "var(--accent)" }}
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
              ) : (
                <>
                  <div className="flex min-w-0 items-center gap-2 font-medium">
                    <Archive className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="truncate">
                      {t("archiveBannerTitle", { count: archivedThreads.length })}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFolder("priority")}
                    className="shrink-0 rounded-lg px-2 py-1 font-medium transition hover:opacity-85"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    {t("back")}
                  </button>
                </>
              )}
            </div>
          )}

          {folderUnreadOnly &&
            canFilterCurrentFolderUnread &&
            !filterText.trim() &&
            !hiddenPinSearchMatched && (
              <div
                data-testid="unread-filter-banner"
                className="mb-2 flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
                style={{
                  background: "var(--accent-soft)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                {layout.mode === "compact" ? (
                  <button
                    type="button"
                    onClick={() => setFolderUnreadOnly(false)}
                    title={t("unreadFilterShowAll")}
                    className="flex w-full items-center justify-center py-0.5"
                    style={{ color: "var(--accent)" }}
                  >
                    <Filter className="h-4 w-4" />
                  </button>
                ) : (
                  <>
                    <div
                      className="flex min-w-0 items-center gap-1.5 font-semibold"
                      style={{ color: "var(--accent)" }}
                    >
                      <Filter className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        {t("unreadFilterBanner", { count: activeFolderUnreadCount })}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setFolderUnreadOnly(false)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 font-medium transition hover:opacity-85"
                      style={{ background: "var(--bg-panel-solid)", color: "var(--text-primary)" }}
                    >
                      <span>{t("unreadFilterShowAll")}</span>
                      <X className="h-3 w-3" />
                    </button>
                  </>
                )}
              </div>
            )}

          {(showTezaAiCard ||
            pendingAiApprovals.length > 0 ||
            aiIsStreaming ||
            aiUnreadCompletedCount > 0) &&
            (folder === "priority" || folder === "all") &&
            !filterText.trim() &&
            (!folderUnreadOnly ||
              pendingAiApprovals.length > 0 ||
              aiUnreadCompletedCount > 0) && (
            layout.mode === "compact" ? (
              <button
                type="button"
                onClick={handleOpenAiChat}
                title={
                  pendingAiApprovals.length > 0
                    ? t("aiRailPendingApprovalTooltip", { count: pendingAiApprovals.length })
                    : aiIsStreaming && !aiChatOpen
                      ? t("aiRailBackgroundRunningTooltip")
                      : aiUnreadCompletedCount > 0 && !aiChatOpen
                        ? t("aiRailBackgroundDoneTooltip", { count: aiUnreadCompletedCount })
                        : `Teza AI${
                            aiConfig?.enabled
                              ? ` · ${
                                  aiConfig.backend === "antigravity"
                                    ? t("aiAgyBackendShortLabel")
                                    : getAiBackendBadgeLabel({
                                        backend: aiConfig.backend,
                                        api_base_url: aiConfig.api_base_url,
                                      })
                                }`
                              : ""
                          }`
                }
                className={`relative mb-1.5 flex w-full items-center justify-center rounded-xl py-2 transition ${
                  aiChatOpen ? "" : "hover-surface"
                }`}
                style={{
                  background: aiChatOpen ? "var(--bg-active)" : undefined,
                  color: aiChatOpen ? "var(--text-on-active)" : "var(--accent)",
                }}
              >
                <div
                  className="relative flex h-10 w-10 items-center justify-center rounded-full"
                  style={{
                    background: aiChatOpen ? "rgba(255,255,255,0.18)" : "var(--accent-soft)",
                    color: aiChatOpen ? "var(--text-on-active)" : "var(--accent)",
                  }}
                >
                  {aiIsStreaming && !aiChatOpen && pendingAiApprovals.length === 0 ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <Sparkles className="h-5 w-5" />
                  )}
                  {pendingAiApprovals.length > 0 ? (
                    <span
                      className="animate-pulse absolute -right-1 -top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                      style={{ background: "#f59e0b", color: "#1c1917" }}
                    >
                      {pendingAiApprovals.length > 9 ? "9+" : pendingAiApprovals.length}
                    </span>
                  ) : aiUnreadCompletedCount > 0 && !aiChatOpen ? (
                    <span className="absolute -right-1 -top-1 min-w-[16px] rounded-full bg-emerald-500 px-1 py-0.5 text-center text-[10px] font-bold leading-none text-white">
                      {aiUnreadCompletedCount > 9 ? "9+" : aiUnreadCompletedCount}
                    </span>
                  ) : null}
                </div>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleOpenAiChat}
                className={`tf-row mb-1 flex w-full items-center gap-3 rounded-xl px-2.5 text-left transition ${
                  aiChatOpen ? "" : "hover-surface"
                }`}
                style={{
                  paddingBlock: "var(--row-py)",
                  background: aiChatOpen ? "var(--bg-active)" : undefined,
                  color: aiChatOpen ? "var(--text-on-active)" : "var(--text-primary)",
                }}
              >
                <div
                  className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
                  style={{
                    background: aiChatOpen ? "rgba(255,255,255,0.18)" : "var(--accent-soft)",
                    color: aiChatOpen ? "var(--text-on-active)" : "var(--accent)",
                  }}
                >
                  {aiIsStreaming && !aiChatOpen && pendingAiApprovals.length === 0 ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <Sparkles className="h-5 w-5" />
                  )}
                  {pendingAiApprovals.length > 0 ? (
                    <span
                      className="animate-pulse absolute -right-1 -top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                      style={{ background: "#f59e0b", color: "#1c1917" }}
                    >
                      {pendingAiApprovals.length > 9 ? "9+" : pendingAiApprovals.length}
                    </span>
                  ) : aiUnreadCompletedCount > 0 && !aiChatOpen ? (
                    <span className="absolute -right-1 -top-1 min-w-[16px] rounded-full bg-emerald-500 px-1 py-0.5 text-center text-[10px] font-bold leading-none text-white">
                      {aiUnreadCompletedCount > 9 ? "9+" : aiUnreadCompletedCount}
                    </span>
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="list-title-text truncate font-semibold"
                      style={{
                        color: aiChatOpen ? "var(--text-on-active)" : "var(--list-title)",
                      }}
                    >
                      Teza AI
                    </span>
                    <span
                      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                        pendingAiApprovals.length > 0 || (aiIsStreaming && !aiChatOpen)
                          ? "animate-pulse"
                          : ""
                      }`}
                      style={
                        pendingAiApprovals.length > 0
                          ? { background: "#f59e0b", color: "#1c1917" }
                          : aiIsStreaming && !aiChatOpen
                            ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                            : aiUnreadCompletedCount > 0 && !aiChatOpen
                              ? { background: "#10b981", color: "#ffffff" }
                              : {
                                  background: aiChatOpen ? "rgba(255,255,255,0.2)" : "var(--accent-soft)",
                                  color: aiChatOpen ? "var(--text-on-active)" : "var(--accent)",
                                }
                      }
                    >
                      {pendingAiApprovals.length > 0
                        ? t("aiMcpPendingApprovalsBadge", { count: pendingAiApprovals.length })
                        : aiIsStreaming && !aiChatOpen
                          ? t("aiBackgroundRunningShort")
                          : aiUnreadCompletedCount > 0 && !aiChatOpen
                            ? t("aiBackgroundDoneShort")
                            : aiConfig?.enabled
                              ? aiConfig.backend === "antigravity"
                                ? t("aiAgyBackendShortLabel")
                                : getAiBackendBadgeLabel({
                                    backend: aiConfig.backend,
                                    api_base_url: aiConfig.api_base_url,
                                  })
                              : "AI"}
                    </span>
                  </div>
                  <div
                    className="mt-0.5 truncate text-[12.5px]"
                    style={{
                      color: aiChatOpen
                        ? "var(--text-secondary-on-active)"
                        : "var(--text-secondary)",
                    }}
                  >
                    {aiIsStreaming && !aiChatOpen
                      ? t("aiRailBackgroundRunningTooltip")
                      : aiUnreadCompletedCount > 0 && !aiChatOpen
                        ? t("aiRailBackgroundDoneTooltip", { count: aiUnreadCompletedCount })
                        : aiConfig?.enabled
                          ? aiConfig.model && aiConfig.model !== "default"
                            ? aiConfig.model.includes("/")
                              ? aiConfig.model.slice(aiConfig.model.lastIndexOf("/") + 1)
                              : aiConfig.model
                            : t("navAiAssistantMenu")
                          : "Antigravity · ZeroClaw · Groq · Grok"}
                  </div>
                </div>
              </button>
            )
          )}

          {(folder === "priority" || folder === "all") &&
            !filterText.trim() &&
            !folderUnreadOnly &&
            archivedThreads.length > 0 && (
            layout.mode === "compact" ? (
              <button
                type="button"
                onClick={() => setFolder("archived")}
                title={`${t("archiveRowTitle")} (${archivedThreads.length})`}
                className="hover-surface relative mb-1.5 flex w-full items-center justify-center rounded-xl py-2.5 transition"
                style={{ color: "var(--text-secondary)" }}
              >
                <Archive className="h-5 w-5" />
                {archivedUnread > 0 && (
                  <span
                    className="absolute right-2 top-1 min-w-[16px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none"
                    style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                  >
                    {archivedUnread > 99 ? "99+" : archivedUnread}
                  </span>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setFolder("archived")}
                className="hover-surface mb-1 flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition"
              >
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
                  style={{
                    background: "var(--bg-surface)",
                    color: "var(--accent)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <Archive className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[14.5px] font-semibold">
                      {t("archiveRowTitle")}
                    </span>
                    <span className="shrink-0 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {archivedThreads.length}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <span
                      className="truncate text-[12.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {archivedThreads
                        .slice(0, 3)
                        .map((t) => t.title)
                        .join(", ")}
                    </span>
                    {archivedUnread > 0 && (
                      <span
                        className="shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-bold leading-none"
                        style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                      >
                        {archivedUnread > 99 ? "99+" : archivedUnread}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            )
          )}

          {visibleThreads.length === 0 && sidebarMutualGroups.length === 0 ? (
            folderUnreadOnly &&
            canFilterCurrentFolderUnread &&
            !filterText.trim() &&
            !hiddenPinSearchMatched &&
            layout.mode !== "compact" ? (
              <div
                data-testid="unread-filter-empty"
                className="flex flex-col items-center gap-2 px-4 py-12 text-center"
              >
                <div
                  className="flex h-10 w-10 items-center justify-center rounded-full"
                  style={{ background: "var(--bg-surface)", color: "var(--accent)" }}
                >
                  <CheckCheck className="h-5 w-5" />
                </div>
                <div className="text-[13.5px] font-semibold" style={{ color: "var(--text-primary)" }}>
                  {t("unreadFilterEmptyTitle")}
                </div>
                <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {t("unreadFilterEmptyDesc")}
                </div>
                <button
                  type="button"
                  onClick={() => setFolderUnreadOnly(false)}
                  className="mt-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:opacity-85"
                  style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                >
                  {t("unreadFilterShowAll")}
                </button>
              </div>
            ) : (
              <div className="px-4 py-12 text-center text-[13px]" style={{ color: "var(--text-secondary)" }}>
                {layout.mode === "compact"
                  ? t("emptyCompact")
                  : isHiddenListVisible
                    ? t("emptyHiddenThreads")
                    : filterText.trim()
                      ? t("emptySearch")
                      : folder === "archived"
                        ? t("emptyArchived")
                        : folder === "low_priority"
                          ? t("emptyLowPriority")
                          : t("emptyThreads")}
              </div>
            )
          ) : (
            visibleThreads.slice(0, threadRenderLimit).map((thread) => {
              const isLockedHiddenRow = Boolean(thread.is_hidden && !isHiddenListVisible);
              const active = !aiChatOpen && !isLockedHiddenRow && thread.id === selectedId;
              const unread = !isLockedHiddenRow && thread.unread_count > 0;
              const threadMuted = isThreadCurrentlyMuted(thread, muteTickNow);
              const draftText = isLockedHiddenRow ? "" : draftsByThread[thread.id]?.trim() || "";
              const outboxSummary = summarizeThreadOutbox(outboxByThread, thread.id);
              const hasFailedOutbox = !isLockedHiddenRow && outboxSummary.failedCount > 0;
              const hasSendingOutbox = !isLockedHiddenRow && outboxSummary.sendingCount > 0;
              const failedPreviewText =
                outboxSummary.latestFailed?.text ||
                outboxSummary.latestFailed?.attachment_name ||
                "";
              const lockedHiddenPreview =
                lang === "en"
                  ? "Hidden chat — enter PIN to unlock"
                  : lang === "ko"
                    ? "숨긴 대화 — PIN 입력 후 열기"
                    : "Trò chuyện ẩn — Nhập mã PIN để mở";
              const fallbackPreview =
                thread.kind === "group"
                  ? t("fallbackGroupPreview")
                  : thread.kind === "cloud"
                    ? t("fallbackCloudPreview")
                    : t("fallbackDirectPreview");
              const openRowThread = () => {
                if (isLockedHiddenRow) {
                  handleRequestOpenHiddenThread(thread);
                  return;
                }
                selectAndRevealThread(thread.id);
                if (layout.mode === "single") setMobilePane("chat");
              };
              if (layout.mode === "compact") {
                return (
                  <button
                    key={thread.id}
                    data-thread-row={thread.id}
                    type="button"
                    title={`${thread.title}${
                      isLockedHiddenRow
                        ? ` — ${lockedHiddenPreview}`
                        : hasFailedOutbox
                          ? ` — ${t("sendFailedPrefix")} ${failedPreviewText}`
                          : thread.last_preview
                            ? ` — ${formatTezaAppPreview(thread.last_preview)}`
                            : ""
                    }`}
                    onClick={openRowThread}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (isLockedHiddenRow) return;
                      setFolderMenu(null);
                      setThreadMenu({ thread, x: e.clientX, y: e.clientY });
                    }}
                    className={`mb-1 flex w-full items-center justify-center rounded-xl py-2 transition ${
                      active ? "" : "hover-surface"
                    }`}
                    style={{
                      background: active ? "var(--bg-active)" : undefined,
                      color: active ? "var(--text-on-active)" : "var(--text-primary)",
                    }}
                  >
                    <div className="relative shrink-0">
                      <ThreadAvatar
                        avatar={thread.avatar}
                        title={thread.title}
                        kind={thread.kind}
                        size="md"
                        userId={!isLockedHiddenRow ? thread.id : undefined}
                      />
                      {hasFailedOutbox && (
                        <span
                          title={t("threadFailedMessagesTooltip", { count: outboxSummary.failedCount })}
                          className="absolute -left-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-none text-white shadow"
                        >
                          !
                        </span>
                      )}
                      {unread && (
                        <span
                          className="absolute -right-1 -top-1 min-w-[18px] rounded-full px-1 py-0.5 text-center text-[10px] font-bold leading-none shadow"
                          style={{
                            background: threadMuted ? "var(--chip-bg)" : "var(--accent)",
                            color: threadMuted ? "var(--text-secondary)" : "var(--text-on-accent)",
                          }}
                        >
                          {thread.unread_count > 99 ? "99+" : thread.unread_count}
                        </span>
                      )}
                      {thread.is_pinned && !isLockedHiddenRow && (
                        <span
                          className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full shadow"
                          style={{
                            background: "var(--bg-sidebar)",
                            color: "var(--accent)",
                          }}
                        >
                          <Pin className="h-2.5 w-2.5" />
                        </span>
                      )}
                    </div>
                  </button>
                );
              }
              return (
                <div
                  key={thread.id}
                  data-thread-row={thread.id}
                  onClick={openRowThread}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (isLockedHiddenRow) return;
                    setFolderMenu(null);
                    setThreadMenu({ thread, x: e.clientX, y: e.clientY });
                  }}
                  className={`tf-row thread-row-perf mb-0.5 flex w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 text-left ${
                    active ? "" : "hover-surface"
                  }`}
                  style={{
                    paddingBlock: "var(--row-py)",
                    background: active ? "var(--bg-active)" : undefined,
                    color: active ? "var(--text-on-active)" : "var(--text-primary)",
                  }}
                >
                  {thread.kind === "direct" && !isLockedHiddenRow ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setProfileUid(thread.id);
                      }}
                      title={t("lookupProfile")}
                      className="shrink-0 rounded-full transition hover:opacity-85"
                    >
                      <ThreadAvatar
                        avatar={thread.avatar}
                        title={thread.title}
                        kind={thread.kind}
                        size="md"
                        userId={thread.id}
                      />
                    </button>
                  ) : (
                    <ThreadAvatar avatar={thread.avatar} title={thread.title} kind={thread.kind} size="md" />
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openRowThread();
                    }}
                    className="min-w-0 flex-1 text-left focus:outline-none"
                  >
                    <div className="flex items-center justify-between gap-2">
                      {(() => {
                        const { primary: rowPrimaryTitle, secondary: rowOriginalTitle } =
                          formatDisplayNameWithOriginal(
                            thread.title,
                            thread.alias,
                            thread.original_name,
                          );
                        return (
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`list-title-text truncate ${unread ? "font-bold" : "font-semibold"}`}
                              style={{
                                color: active
                                  ? "var(--text-on-active)"
                                  : unread
                                    ? "var(--text-primary)"
                                    : "var(--list-title)",
                              }}
                            >
                              {rowPrimaryTitle || thread.title}
                            </span>
                            {rowOriginalTitle && (
                              <span
                                className="truncate text-[11.5px] font-normal"
                                style={{
                                  color: active
                                    ? "var(--text-secondary-on-active)"
                                    : "var(--text-secondary)",
                                }}
                              >
                                ({rowOriginalTitle})
                              </span>
                            )}
                            {thread.is_hidden && (
                          <span
                            className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold"
                            style={{
                              background: active ? "rgba(255,255,255,0.2)" : "var(--accent-soft)",
                              color: active ? "var(--text-on-active)" : "var(--accent)",
                            }}
                          >
                            {isLockedHiddenRow ? (
                              <Lock className="h-2.5 w-2.5" />
                            ) : (
                              <EyeOff className="h-2.5 w-2.5" />
                            )}
                            {t("hiddenBadge")}
                          </span>
                        )}
                        {thread.is_low_priority && !thread.is_hidden && folder === "all" && (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold"
                            style={{
                              background: active ? "rgba(255,255,255,0.2)" : "var(--bg-surface)",
                              color: active ? "var(--text-on-active)" : "var(--text-secondary)",
                            }}
                          >
                            {t("lowPriorityBadge")}
                          </span>
                        )}
                        {thread.is_archived && folder !== "archived" && (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold"
                            style={{
                              background: active ? "rgba(255,255,255,0.2)" : "var(--bg-surface)",
                              color: active ? "var(--text-on-active)" : "var(--text-secondary)",
                            }}
                          >
                            {t("archivedBadge")}
                          </span>
                        )}
                        {(labelsByThreadId.get(thread.id) ?? []).slice(0, 2).map((lbl) => (
                          <span
                            key={lbl.id}
                            title={lbl.name}
                            className="inline-flex max-w-[78px] shrink-0 items-center gap-0.5 truncate rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold"
                            style={{
                              background: active
                                ? "rgba(255,255,255,0.2)"
                                : lbl.color
                                  ? `${lbl.color}22`
                                  : "var(--accent-soft)",
                              color: active
                                ? "var(--text-on-active)"
                                : lbl.color || "var(--accent)",
                            }}
                          >
                            <Tag className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">{lbl.name}</span>
                          </span>
                        ))}
                          </span>
                        );
                      })()}
                      <div
                        className="flex shrink-0 items-center gap-1 text-xs"
                        style={{
                          color: active ? "var(--text-secondary-on-active)" : "var(--text-secondary)",
                        }}
                      >
                        {threadMuted && <BellOff className="h-3 w-3 opacity-75" />}
                        {thread.is_pinned && <Pin className="h-3 w-3 opacity-80" />}
                        {hasSendingOutbox && !hasFailedOutbox && (
                          <span title={t("sendingStatus")} className="inline-flex items-center">
                            <Loader2 className="h-3 w-3 animate-spin opacity-80" />
                          </span>
                        )}
                        {thread.last_ts > 0 &&
                          thread.last_preview.startsWith("Bạn:") &&
                          !unread &&
                          !hasFailedOutbox &&
                          !hasSendingOutbox && (
                            thread.kind === "cloud" || (thread.peer_read_ts ?? 0) >= thread.last_ts ? (
                              <span title={t("youSeenStatus")} className="inline-flex items-center">
                                <CheckCheck
                                  className="h-3.5 w-3.5"
                                  style={{ color: active ? "var(--text-on-active)" : "var(--accent)" }}
                                />
                              </span>
                            ) : (
                              <span title={t("youSentStatus")} className="inline-flex items-center">
                                <Check className="h-3 w-3 opacity-80" />
                              </span>
                            )
                          )}
                        {!isLockedHiddenRow && thread.last_ts > 0 && (
                          <span>{formatThreadTime(thread.last_ts, lang)}</span>
                        )}
                      </div>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      {(() => {
                        const typingLabel = isLockedHiddenRow ? "" : formatTypingForThread(thread);
                        return (
                          <span
                            className={`truncate text-[13.5px] ${
                              isLockedHiddenRow
                                ? "italic"
                                : typingLabel
                                  ? "font-medium italic"
                                  : unread
                                    ? "font-medium"
                                    : ""
                            }`}
                            style={{
                              color: typingLabel
                                ? active
                                  ? "var(--text-on-active)"
                                  : "var(--accent)"
                                : active
                                  ? "var(--text-secondary-on-active)"
                                  : unread
                                    ? "var(--text-primary)"
                                    : "var(--text-secondary)",
                            }}
                          >
                            {isLockedHiddenRow ? (
                              lockedHiddenPreview
                            ) : typingLabel ? (
                              typingLabel
                            ) : hasFailedOutbox ? (
                              <>
                                <span
                                  style={{
                                    color: active ? "var(--text-on-active)" : "var(--danger-text)",
                                    fontWeight: 600,
                                  }}
                                >
                                  {t("sendFailedPrefix")}{" "}
                                </span>
                                {failedPreviewText || formatTezaAppPreview(thread.last_preview) || fallbackPreview}
                              </>
                            ) : draftText && !active ? (
                              <>
                                <span style={{ color: "var(--danger-text)", fontWeight: 600 }}>
                                  {t("draftPrefix")}{" "}
                                </span>
                                {draftText}
                              </>
                            ) : (
                              formatTezaAppPreview(thread.last_preview) || fallbackPreview
                            )}
                          </span>
                        );
                      })()}
                      <div className="flex shrink-0 items-center gap-1">
                        {hasFailedOutbox && (
                          <span
                            title={t("threadFailedMessagesTooltip", { count: outboxSummary.failedCount })}
                            className="inline-flex items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[11px] font-bold text-white"
                          >
                            <AlertCircle className="h-3 w-3" />
                            {outboxSummary.failedCount > 1 && <span>{outboxSummary.failedCount}</span>}
                          </span>
                        )}
                        {unread && (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-xs font-bold"
                            style={{
                              background: active
                                ? "rgba(255,255,255,0.2)"
                                : threadMuted
                                  ? "var(--chip-bg)"
                                  : "var(--accent)",
                              color: active
                                ? "var(--text-on-active)"
                                : threadMuted
                                  ? "var(--text-secondary)"
                                  : "var(--text-on-accent)",
                            }}
                          >
                            {thread.unread_count > 99 ? "99+" : thread.unread_count}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </div>
              );
            })
          )}
          {visibleThreads.length > threadRenderLimit && layout.mode !== "compact" && (
            <button
              type="button"
              onClick={() => setThreadRenderLimit((prev) => prev + 100)}
              className="hover-surface mt-1 w-full rounded-xl py-2 text-center text-xs font-medium transition"
              style={{ color: "var(--accent)" }}
            >
              {t("loadMoreThreads", { count: visibleThreads.length - threadRenderLimit })}
            </button>
          )}
          {sidebarMutualGroups.length > 0 && layout.mode !== "compact" && (
            <div className="mt-2 pt-2" style={{ borderTop: "1px solid var(--border-subtle)" }}>
              <div
                className="mb-1 flex items-center gap-1.5 px-2.5 text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                <Users className="h-3 w-3 shrink-0" />
                <span>
                  {lang === "en" ? "Mutual groups" : lang === "ko" ? "공통 그룹" : "Nhóm chung"}
                </span>
              </div>
              {sidebarMutualGroups.map((entry) => {
                const group = entry.thread;
                const active = !aiChatOpen && !contactsOpen && group.id === selectedId;
                const { primary: groupPrimary, secondary: groupSecondary } =
                  formatDisplayNameWithOriginal(group.title, group.alias, group.original_name);
                const memberText = entry.memberNames.slice(0, 3).join(", ");
                return (
                  <button
                    key={`sidebar-mutual-${group.id}`}
                    type="button"
                    onClick={() => {
                      selectAndRevealThread(group.id);
                      if (layout.mode === "single") setMobilePane("chat");
                    }}
                    className={`tf-row mb-0.5 flex w-full items-center gap-3 rounded-xl px-2.5 text-left transition ${
                      active ? "" : "hover-surface"
                    }`}
                    style={{
                      paddingBlock: "var(--row-py)",
                      background: active ? "var(--bg-active)" : undefined,
                      color: active ? "var(--text-on-active)" : "var(--text-primary)",
                    }}
                  >
                    <ThreadAvatar
                      avatar={group.avatar}
                      title={groupPrimary || group.title}
                      kind="group"
                      size="md"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="list-title-text truncate font-semibold"
                          style={{
                            color: active ? "var(--text-on-active)" : "var(--list-title)",
                          }}
                        >
                          {groupPrimary || group.title}
                        </span>
                        {groupSecondary && (
                          <span
                            className="truncate text-[11.5px] font-normal"
                            style={{
                              color: active
                                ? "var(--text-secondary-on-active)"
                                : "var(--text-secondary)",
                            }}
                          >
                            ({groupSecondary})
                          </span>
                        )}
                        <span
                          className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold"
                          style={{
                            background: active ? "rgba(255,255,255,0.2)" : "var(--accent-soft)",
                            color: active ? "var(--text-on-active)" : "var(--accent)",
                          }}
                        >
                          {lang === "en" ? "Mutual" : lang === "ko" ? "공통" : "Nhóm chung"}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 truncate text-[12.5px]"
                        style={{
                          color: active
                            ? "var(--text-secondary-on-active)"
                            : "var(--text-secondary)",
                        }}
                      >
                        {lang === "en"
                          ? `With ${memberText}`
                          : lang === "ko"
                            ? `${memberText} 참여`
                            : `Có ${memberText}`}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <PhoneSyncSidebarPill
          syncStatus={phoneSyncStatus}
          relinkProgress={phoneRelinkProgress}
          sawActiveSync={phoneSyncSawActive}
          dismissedKey={phoneSyncPillDismissedKey}
          onDismiss={(key) => setPhoneSyncPillDismissedKey(key)}
          onOpenModal={() => {
            setPhoneSyncPostLoginBanner(false);
            setPhoneSyncModalOpen(true);
          }}
          onCancelSync={() => {
            void bridge
              .phoneSyncCancel()
              .then((st) => setPhoneSyncStatus(st))
              .catch(showError);
          }}
        />
      </section>
      )}

      {!isPopoutMode && layout.mode === "full" && (
        <div
          role="separator"
          aria-orientation="vertical"
          title={t("resizeThreadsTitle")}
          onPointerDown={(e) => {
            e.preventDefault();
            sidebarDragCleanupRef.current?.();
            const startX = e.clientX;
            const startW = sidebarWidth;
            const onMove = (ev: PointerEvent) => {
              const rawW = startW + (ev.clientX - startX);
              const next = Math.min(440, Math.max(240, rawW));
              setSidebarWidth(next);
            };
            const cleanup = () => {
              window.removeEventListener("pointermove", onMove);
              window.removeEventListener("pointerup", onUp);
              window.removeEventListener("pointercancel", onCancel);
              if (sidebarDragCleanupRef.current === cleanup) {
                sidebarDragCleanupRef.current = null;
              }
            };
            const onUp = (ev: PointerEvent) => {
              const rawW = startW + (ev.clientX - startX);
              const finalW = Math.min(440, Math.max(240, rawW));
              setSidebarWidth(finalW);
              localStorage.setItem("litechat.sidebarWidth", String(finalW));
              cleanup();
            };
            const onCancel = () => {
              cleanup();
            };
            sidebarDragCleanupRef.current = cleanup;
            window.addEventListener("pointermove", onMove);
            window.addEventListener("pointerup", onUp);
            window.addEventListener("pointercancel", onCancel);
          }}
          className="relative z-20 w-1.5 shrink-0 cursor-col-resize transition-colors hover:bg-sky-500/35"
          style={{ background: "var(--bg-sidebar)", borderRight: "1px solid var(--border-subtle)" }}
        />
      )}

      {/* Column 3: Chat Stage */}
      <main
        className={`@container relative z-10 min-w-0 flex-1 flex-col ${
          !isPopoutMode && layout.mode === "single" && mobilePane === "list" ? "hidden" : "flex"
        }`}
      >
        {buzzToast && (
          <div
            className="absolute left-1/2 top-16 z-40 -translate-x-1/2"
            onMouseEnter={() => setBuzzToastHovered(true)}
            onMouseLeave={() => setBuzzToastHovered(false)}
          >
            <div
              key={buzzToast.nonce}
              className={`${
                buzzToastHovered ? "" : "buzz-shaking"
              } flex items-center gap-1 rounded-full bg-amber-500 pl-4 pr-2 py-1.5 text-[13px] font-bold text-slate-950 shadow-2xl transition`}
            >
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => {
                  if (isPrimaryMouseDown(e)) e.preventDefault();
                }}
                onClick={(e) => {
                  if (!isExplicitPointerClick(e)) return;
                  const targetThreadId = buzzToast.threadId;
                  dismissBuzzToast();
                  selectAndRevealThread(targetThreadId, { forceScroll: true });
                  setMobilePane("chat");
                  setActiveThreadRootId(null);
                }}
                className="flex items-center gap-2 py-0.5 text-left transition hover:opacity-85"
              >
                <Zap className="h-4 w-4 shrink-0 fill-slate-950" />
                <span>
                  {t("buzzSentByUser", { name: buzzToast.senderName })}
                  {buzzToast.streak >= 2 ? ` (×${buzzToast.streak})` : ""} ({buzzToast.threadTitle})
                </span>
              </button>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => {
                  if (!isPrimaryMouseDown(e)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  dismissBuzzToast();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!isExplicitPointerClick(e)) return;
                  dismissBuzzToast();
                }}
                title={t("notifyCloseTitle")}
                aria-label={t("notifyCloseTitle")}
                className="ml-1 inline-flex shrink-0 items-center justify-center rounded-full p-1 text-slate-950/80 transition hover:bg-slate-950/15 hover:text-slate-950"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {dragHover && activeThread && !aiChatOpen && (
          <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-sky-400 bg-sky-950/75 text-white backdrop-blur-xs">
            <UploadCloud className="h-10 w-10 text-sky-300" />
            <div className="text-sm font-semibold">{t("dropFilesToAttachOverlay")}</div>
            <div className="text-xs text-sky-200/80">{t("dropFilesToAttachHint")}</div>
          </div>
        )}

        {isTauri() && connStatus === "reconnecting" && (
          <div
            className="flex shrink-0 items-center justify-center gap-2 bg-amber-500/20 px-3 py-1 text-xs font-medium"
            style={{ color: "var(--status-warn-text)" }}
          >
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            <span>{t("reconnectingServerBanner")}</span>
          </div>
        )}

        {showUpdateBanner && availableUpdate && (
          <UpdateBanner
            availableUpdate={availableUpdate}
            onOpenUpdateModal={() => setUpdateModalOpen(true)}
            onDismiss={handleDismissUpdateBanner}
          />
        )}

        {aiBackgroundBanner}

        {aiChatOpen ? (
          <Suspense
            fallback={
              <div
                className="flex flex-1 items-center justify-center gap-2 text-sm"
                style={{ color: "var(--text-secondary)" }}
              >
                <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                <span>{t("loadingPanelLabel")}</span>
              </div>
            }
          >
            <AiChatPanel
              config={aiConfig}
              relayEnabled={Boolean(relayCfg?.enabled)}
              messages={aiMessages}
              sessions={aiSessions}
              activeSessionId={activeAiSessionId}
              isStreaming={aiIsStreaming}
              error={aiError}
              tezaAccessLevel={aiConfig?.teza_access_level}
              systemAccessLevel={aiConfig?.system_access_level}
              pendingApprovals={pendingAiApprovals}
              emergencyStopping={aiEmergencyStopping}
              draft={aiDraftBySession[activeAiSessionId] ?? ""}
              onDraftChange={(val) =>
                setAiDraftBySession((prev) => ({
                  ...prev,
                  [activeAiSessionId]: val,
                }))
              }
              onSend={(prompt) => void handleAiSend(prompt)}
              onCancelStream={handleAiCancelStream}
              onClearHistory={() => void handleAiClearHistory()}
              onSelectSession={(sessionId) => void handleAiSelectSession(sessionId)}
              onCreateSession={handleAiCreateSession}
              onRenameSession={handleAiRenameSession}
              onDeleteSession={handleAiDeleteSession}
              onRunCommand={handleAiRunZeroClawCommand}
              onOpenSettings={() => {
                setSettingsInitialTab("ai");
                setSettingsOpen(true);
              }}
              onClose={() => {
                setAiChatOpen(false);
                if (layout.mode === "single") setMobilePane("list");
              }}
              onQuickSwitchConfig={handleAiQuickSwitchConfig}
              onListModels={handleAiListModels}
              onInstallZeroClaw={handleAiInstallZeroClaw}
              onSubscribeInstallProgress={handleSubscribeZeroClawProgress}
              onProbeAntigravity={handleProbeAntigravity}
              onInstallAntigravity={handleInstallAntigravity}
              onAntigravityLogin={handleAntigravityLogin}
              onSubscribeAntigravityInstallProgress={handleSubscribeAntigravityProgress}
              onClearError={() => setAiError(null)}
              onResolveApproval={handleResolveAiApproval}
              onEmergencyStop={handleAiEmergencyStop}
            />
          </Suspense>
        ) : activeThread ? (
          activeThreadRootMsg ? (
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
              pendingAttachments={pendingAttachments}
              onAddPendingAttachments={addPendingAttachments}
              onRemovePendingAttachment={removePendingAttachment}
              onClearPendingAttachments={clearPendingAttachments}
              onCaptureScreen={(opts) => void handleCaptureScreenRegion(opts)}
              capturingScreen={capturingScreen}
              captureHideHotkey={captureHotkeys.hide_hotkey}
              captureIncludeHotkey={captureHotkeys.include_hotkey}
              onEditPendingImage={(attId) => void handleEditPendingImage(attId)}
              shareFileLimits={shareFileLimits}
              activeUploads={activeUploads}
              onCancelUpload={handleCancelUpload}
              draftTranslateConfig={draftTranslateConfig}
              onOpenTranslateSettings={() => setTranslateModalOpen(true)}
              onOpenAiSettings={() => {
                setSettingsInitialTab("ai");
                setSettingsOpen(true);
              }}
              translationsByMsg={translationsByMsg}
              replaceWithTranslation={Boolean(activeThreadLang)}
              drawerOpen={drawerOpen}
              onToggleDrawer={() => setDrawerOpen((v) => !v)}
              onClose={() => setActiveThreadRootId(null)}
              onJumpToMsgInMainChat={(msgId) => {
                setActiveThreadRootId(null);
                setTimeout(() => void jumpToMsg(msgId), 60);
              }}
              onSendThreadReply={handleSendThreadReply}
              onSendThreadAttachment={handleSendThreadAttachment}
              onSendVoice={handleSendVoice}
              quickMessages={quickMessages}
              onSendLink={handleSendLink}
              onBuzz={activeThread.kind === "cloud" ? undefined : handleSendBuzz}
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
              onTranslate={handleTranslateSingle}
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
              onTogglePin={handleTogglePinMessage}
              blockedStickerRules={blockedStickersCfg.rules}
              blockedStickerMode={blockedStickersCfg.mode}
              recalledDisplayMode={recalledDisplayMode}
              onBlockSticker={handleBlockSticker}
              onRtfExpandedChange={setThreadRtfModalOpen}
              onUnblockSticker={handleUnblockSticker}
              onOpenStickerPack={handleOpenStickerPack}
              onOpenStickerStore={handleOpenStickerStore}
              onError={showError}
            />
            </Suspense>
          ) : (
            <>
              <header
              className="@container flex h-14 shrink-0 items-center justify-between gap-2 px-4"
              style={{
                background: "var(--bg-sidebar)",
                borderBottom: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                {!isPopoutMode && layout.mode === "single" && (
                  <button
                    type="button"
                    onClick={() => setMobilePane("list")}
                    title={t("backToConversationList")}
                    className="hover-menu -ml-1.5 shrink-0 rounded-lg p-1.5 transition"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                )}
                {(() => {
                  const activePresence =
                    activeThread.kind === "direct" ? onlineByUid[activeThread.id] : undefined;
                  const activeIsOnline = Boolean(activePresence?.is_online);
                  const activePresenceLabel = activePresence
                    ? formatOnlinePresence(
                        activePresence.is_online,
                        activePresence.last_online_ts,
                        lang,
                      )
                    : "";
                  const { primary: headerPrimaryTitle, secondary: headerOriginalTitle } =
                    formatDisplayNameWithOriginal(
                      activeThread.title,
                      activeThread.alias,
                      activeThread.original_name,
                    );
                  const activeTypingLabel = formatTypingForThread(activeThread);

                  return (
                    <>
                      {activeThread.kind === "direct" ? (
                        <button
                          type="button"
                          onClick={() => setProfileUid(activeThread.id)}
                          title={t("lookupProfile")}
                          className="relative shrink-0 rounded-full transition hover:opacity-85"
                        >
                          <ThreadAvatar
                            avatar={activeThread.avatar}
                            title={headerPrimaryTitle || activeThread.title}
                            kind={activeThread.kind}
                            size="sm"
                            userId={activeThread.id}
                          />
                          {activeIsOnline && (
                            <span
                              title={activePresenceLabel}
                              className="absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2"
                              style={{ ["--tw-ring-color" as string]: "var(--bg-sidebar)" }}
                            />
                          )}
                        </button>
                      ) : (
                        <ThreadAvatar
                          avatar={activeThread.avatar}
                          title={headerPrimaryTitle || activeThread.title}
                          kind={activeThread.kind}
                          size="sm"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <h2 className="min-w-0 truncate text-[16px] font-semibold">
                            {headerPrimaryTitle || activeThread.title}
                          </h2>
                          {headerOriginalTitle && (
                            <span
                              className="truncate text-[12.5px] font-normal"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              ({headerOriginalTitle})
                            </span>
                          )}
                          {activeThread.is_hidden && (
                            <button
                              type="button"
                              onClick={() => void handleToggleHidden(activeThread, false)}
                              title={t("unhideThread")}
                              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-85"
                              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                            >
                              <EyeOff className="h-3 w-3" />
                              <span>{t("hiddenBadge")}</span>
                            </button>
                          )}
                          {activeThread.kind !== "cloud" && (activeThread.ttl_ms ?? 0) > 0 && (
                            <button
                              type="button"
                              data-testid="chat-header-ttl-badge"
                              onClick={handleJumpToDrawerTtl}
                              title={t("ttlHeaderBadgeTitle", {
                                duration: formatTtlLabel(activeThread.ttl_ms!, lang),
                              })}
                              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-85"
                              style={{
                                background: "var(--accent-soft)",
                                color: "var(--accent)",
                              }}
                            >
                              <Timer className="h-3 w-3 shrink-0" />
                              <span>{formatTtlLabel(activeThread.ttl_ms!, lang, true)}</span>
                            </button>
                          )}
                        </div>
                        <p
                          className={`flex items-center gap-1.5 text-[13px] ${activeTypingLabel ? "font-medium italic" : ""}`}
                          style={{
                            color: activeTypingLabel
                              ? "var(--accent)"
                              : activeThread.kind === "direct" && activeIsOnline
                                ? "var(--status-success-text)"
                                : "var(--text-secondary)",
                          }}
                        >
                          {activeTypingLabel ? (
                            activeTypingLabel
                          ) : activeThread.kind === "group" ? (
                            (() => {
                              const members =
                                activeThreadDetails?.members ??
                                groupMembersCache[activeThread.id] ??
                                [];
                              const cnt = activeThreadDetails?.total_members || members.length || 0;
                              let tezaPeerCnt = 0;
                              let tezaLanCnt = 0;
                              for (const m of members) {
                                const st = getTezaPeerStatus(m.id);
                                if (st) {
                                  tezaPeerCnt += 1;
                                  if (st.mode === "lan_online") tezaLanCnt += 1;
                                }
                              }
                              return (
                                <>
                                  <span>
                                    {cnt > 0
                                      ? t("groupMembersLine", { count: cnt })
                                      : t("groupChatLabel")}
                                  </span>
                                  {tezaPeerCnt > 0 && (
                                    <span
                                      className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-[1px] text-[10.5px] font-semibold"
                                      style={
                                        tezaLanCnt > 0
                                          ? {
                                              background: "rgba(16, 185, 129, 0.14)",
                                              color: "var(--status-success-text)",
                                            }
                                          : {
                                              background: "rgba(14, 165, 233, 0.14)",
                                              color: "var(--status-info-text)",
                                            }
                                      }
                                    >
                                      <span
                                        className={`inline-block h-1.5 w-1.5 rounded-full ${
                                          tezaLanCnt > 0 ? "bg-emerald-500" : "bg-sky-500"
                                        }`}
                                      />
                                      <span>{t("tezaMembersSummary", { count: tezaPeerCnt })}</span>
                                    </span>
                                  )}
                                </>
                              );
                            })()
                          ) : activeThread.kind === "cloud" ? (
                            t("myCloudShort")
                          ) : activePresenceLabel ? (
                            <>
                              {activeIsOnline && (
                                <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                              )}
                              <span className="truncate">{activePresenceLabel}</span>
                            </>
                          ) : (
                            t("directChatLabel")
                          )}
                        </p>
                      </div>
                    </>
                  );
                })()}
              </div>
              <div className="flex shrink-0 items-center gap-1 @[640px]:gap-1.5">
                {pinnedMessages.length > 0 && isPinBannerDismissed && (
                  <button
                    type="button"
                    data-testid="restore-pinned-banner-btn"
                    onClick={() => {
                      const tid = activeThread.id;
                      setDismissedPinBannerByThread((prev) => {
                        if (!prev[tid]) return prev;
                        const next = { ...prev };
                        delete next[tid];
                        return next;
                      });
                    }}
                    title={
                      lang === "en"
                        ? `Show pinned messages (${pinnedMessages.length})`
                        : lang === "ko"
                          ? `고정 메시지 표시 (${pinnedMessages.length})`
                          : `Hiện tin đã ghim (${pinnedMessages.length})`
                    }
                    aria-label={
                      lang === "en"
                        ? `Show pinned messages (${pinnedMessages.length})`
                        : lang === "ko"
                          ? `고정 메시지 표시 (${pinnedMessages.length})`
                          : `Hiện tin đã ghim (${pinnedMessages.length})`
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold transition hover:opacity-85"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    <Pin className="h-3.5 w-3.5 shrink-0 rotate-45" />
                    <span className="tabular-nums">{pinnedMessages.length}</span>
                  </button>
                )}
                {activeThread.kind === "direct" &&
                  activeThread.id !== "cloud-me" &&
                  activeThread.id !== myProfile?.uid && (
                    <>
                      <button
                        type="button"
                        disabled={!activeCallCheck.allowed || callActionBusy}
                        onClick={() => void handleStartVoiceCall(activeThread.id, activeThread.title)}
                        title={
                          activeCallCheck.disabledReason === "relay_enabled"
                            ? t("callDisabledRelayTooltip")
                            : activeCallCheck.disabledReason === "busy"
                              ? t("callAlreadyActiveTooltip")
                              : t("callVoiceTitle")
                        }
                        className="shrink-0 rounded-lg p-2 transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
                        style={{
                          color: activeCallCheck.allowed
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                          background: activeCallCheck.allowed
                            ? "var(--accent-soft)"
                            : "transparent",
                        }}
                      >
                        <Phone className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={!activeCallCheck.allowed || callActionBusy}
                        onClick={() => void handleStartVideoCall(activeThread.id, activeThread.title)}
                        title={
                          activeCallCheck.disabledReason === "relay_enabled"
                            ? t("callDisabledRelayTooltip")
                            : activeCallCheck.disabledReason === "busy"
                              ? t("callAlreadyActiveTooltip")
                              : t("callVideoTitle")
                        }
                        aria-label={t("callVideoTitle")}
                        className="shrink-0 rounded-lg p-2 transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
                        style={{
                          color: activeCallCheck.allowed
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                          background: activeCallCheck.allowed
                            ? "var(--accent-soft)"
                            : "transparent",
                        }}
                      >
                        <Video className="h-4 w-4" />
                      </button>
                    </>
                  )}
                {activeThread.kind === "group" &&
                  activeGroupApprovedMiniApps.slice(0, 2).map((binding) => {
                    const isActivePill =
                      miniAppSidePanelOpen &&
                      activeMiniAppSession?.app_id === binding.app_id &&
                      activeMiniAppSession?.group_id === binding.group_id;
                    return (
                      <button
                        key={`hdr-ma-${binding.app_id}-${binding.version}`}
                        type="button"
                        data-testid={`chat-header-group-miniapp-${binding.app_id}`}
                        onClick={() => {
                          if (isActivePill) {
                            handleCloseMiniAppSidePanel();
                          } else {
                            void openMiniAppWithPermissionCheck({
                              appId: binding.app_id,
                              mode: "side-panel",
                              groupId: binding.group_id,
                              manifestHint: binding.manifest,
                              sha256Hint: binding.sha256,
                            });
                          }
                        }}
                        title={binding.manifest.name}
                        className="hidden shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-85 @[760px]:inline-flex"
                        style={{
                          background: isActivePill ? "var(--accent)" : "var(--accent-soft)",
                          color: isActivePill ? "var(--text-on-accent)" : "var(--accent)",
                        }}
                      >
                        <Blocks className="h-3 w-3 shrink-0" />
                        <span className="max-w-[120px] truncate">{binding.manifest.name}</span>
                      </button>
                    );
                  })}
                <button
                  type="button"
                  data-testid="chat-header-miniapps-toggle"
                  onClick={() => {
                    if (miniAppSidePanelOpen && !miniAppFullMode) {
                      handleCloseMiniAppSidePanel();
                    } else {
                      setMiniAppFullMode(false);
                      if (layout.autoCompactDrawer) setDrawerOpen(false);
                      const curSess = activeMiniAppSessionRef.current;
                      const staleGroupSession = shouldCloseMiniAppSessionOnThreadChange(
                        curSess,
                        activeThread,
                      );
                      if (staleGroupSession && curSess) {
                        void bridge.miniappCloseSession(curSess.session_id).catch(() => undefined);
                        setActiveMiniAppSession(null);
                      }
                      if (!curSess || staleGroupSession) {
                        const groupFirst = activeGroupApprovedMiniApps[0];
                        if (groupFirst) {
                          void openMiniAppWithPermissionCheck({
                            appId: groupFirst.app_id,
                            mode: "side-panel",
                            groupId: groupFirst.group_id,
                            manifestHint: groupFirst.manifest,
                            sha256Hint: groupFirst.sha256,
                          });
                        } else {
                          setMiniAppSidePanelOpen(true);
                        }
                      } else {
                        setMiniAppSidePanelOpen(true);
                      }
                    }
                  }}
                  title={t("miniAppSidePanelToggleTitle")}
                  aria-label={t("miniAppSidePanelToggleTitle")}
                  className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
                  style={{
                    color:
                      miniAppSidePanelOpen && !miniAppFullMode
                        ? "var(--accent)"
                        : "var(--text-secondary)",
                    background:
                      miniAppSidePanelOpen && !miniAppFullMode
                        ? "var(--accent-soft)"
                        : "transparent",
                  }}
                >
                  <Blocks className="h-4 w-4" />
                </button>
                {aiConfig?.enabled && !relayCfg?.enabled && (
                  <AiSummaryHeaderButton
                    threadId={activeThread.id}
                    unreadDividerCount={unreadDividerCount}
                    onSummarize={(tid) => void handleSummarizeUnread(tid)}
                  />
                )}
                <button
                  onClick={handleToggleThreadTranslate}
                  title={
                    activeThreadLang
                      ? t("autoTranslateOn", { lang: activeThreadLang })
                      : t("autoTranslateOff", { lang: translateCode })
                  }
                  className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
                  style={{
                    color: activeThreadLang ? "var(--accent)" : "var(--text-secondary)",
                    background: activeThreadLang ? "var(--accent-soft)" : "transparent",
                  }}
                >
                  <Languages className="h-4 w-4" />
                </button>
                <button
                  onClick={() => {
                    setInChatSearchOpen((v) => {
                      const next = !v;
                      if (next) setTimeout(() => inChatSearchInputRef.current?.focus(), 20);
                      return next;
                    });
                  }}
                  title={t("searchInChatTitle")}
                  className="shrink-0 rounded-lg p-2 hover:opacity-80"
                  style={{
                    color: inChatSearchOpen ? "var(--accent)" : "var(--text-secondary)",
                    background: inChatSearchOpen ? "var(--accent-soft)" : "transparent",
                  }}
                >
                  <Search className="h-4 w-4" />
                </button>
                {isPopoutMode ? (
                  <>
                    <button
                      type="button"
                      data-testid="popout-always-on-top-btn"
                      onClick={handleTogglePopoutAlwaysOnTop}
                      title={
                        popoutAlwaysOnTop
                          ? t("popoutUnpinOnTopTitle")
                          : t("popoutPinOnTopTitle")
                      }
                      aria-label={
                        popoutAlwaysOnTop
                          ? t("popoutUnpinOnTopTitle")
                          : t("popoutPinOnTopTitle")
                      }
                      aria-pressed={popoutAlwaysOnTop}
                      className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
                      style={{
                        color: popoutAlwaysOnTop ? "var(--accent)" : "var(--text-secondary)",
                        background: popoutAlwaysOnTop ? "var(--accent-soft)" : "transparent",
                      }}
                    >
                      {popoutAlwaysOnTop ? (
                        <PinOff className="h-4 w-4" />
                      ) : (
                        <Pin className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid="popout-open-in-main-btn"
                      onClick={handleFocusPopoutInMain}
                      title={t("popoutOpenInMainTitle")}
                      aria-label={t("popoutOpenInMainTitle")}
                      className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <MessageSquare className="h-4 w-4" />
                    </button>
                  </>
                ) : (
                  isTauri() && (
                    <button
                      type="button"
                      data-testid="chat-header-popout-btn"
                      onClick={() => handleOpenChatPopout(activeThread)}
                      title={t("openInNewWindowTitle")}
                      aria-label={t("openInNewWindowTitle")}
                      className="shrink-0 rounded-lg p-2 transition hover:opacity-80"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <ExternalLink className="h-4 w-4" />
                    </button>
                  )
                )}
                <button
                  onClick={() => {
                    if (activeThreadRootId) {
                      setActiveThreadRootId(null);
                      setDrawerOpen(true);
                    } else {
                      setDrawerOpen((v) => !v);
                    }
                  }}
                  title={t("threadInfoTitle")}
                  className="shrink-0 rounded-lg p-2 hover:opacity-80"
                  style={{
                    color: drawerOpen && !activeThreadRootId ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  <Info className="h-4 w-4" />
                </button>
              </div>
            </header>

            {currentPinned && !isPinBannerDismissed && (
              <div
                ref={pinnedBarRef}
                className="relative shrink-0 text-[13px]"
                style={{
                  background: "var(--bg-surface)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center justify-between gap-2 px-4 py-2">
                  <button
                    type="button"
                    onClick={() => void jumpToMsg(currentPinned.msg_id)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left transition hover:opacity-85"
                  >
                    <Pin
                      className="h-4 w-4 shrink-0 rotate-45"
                      style={{ color: "var(--accent)" }}
                    />
                    <div
                      className="min-w-0 flex-1 border-l-2 pl-2"
                      style={{ borderColor: "var(--accent)" }}
                    >
                      <div
                        className="flex items-center gap-1.5 text-xs font-semibold"
                        style={{ color: "var(--accent)" }}
                      >
                        <span>{t("pinnedBadgeTitle")}</span>
                        {pinnedMessages.length > 1 && (
                          <span className="tabular-nums">
                            ({activePinnedIdx + 1}/{pinnedMessages.length})
                          </span>
                        )}
                      </div>
                      <div className="truncate" style={{ color: "var(--text-primary)" }}>
                        {currentPinned.sender_name ? `${currentPinned.sender_name}: ` : ""}
                        {formatTezaAppPreview(currentPinned.text) ||
                          currentPinned.attachment_name ||
                          t("attachmentFallbackLabel")}
                      </div>
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {pinnedMessages.length > 1 && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            setPinnedIdx(
                              (i) => (i - 1 + pinnedMessages.length) % pinnedMessages.length,
                            )
                          }
                          title={
                            lang === "en"
                              ? "Previous pinned message"
                              : lang === "ko"
                                ? "이전 고정 메시지"
                                : "Tin ghim trước"
                          }
                          aria-label={
                            lang === "en"
                              ? "Previous pinned message"
                              : lang === "ko"
                                ? "이전 고정 메시지"
                                : "Tin ghim trước"
                          }
                          className="hover-menu rounded-lg p-1.5"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <ChevronUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPinnedIdx((i) => (i + 1) % pinnedMessages.length)}
                          title={t("pinnedNextTitle")}
                          aria-label={t("pinnedNextTitle")}
                          className="hover-menu rounded-lg p-1.5"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <ChevronDown className="h-4 w-4" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setPinnedListOpen((v) => !v)}
                      title={
                        pinnedListOpen
                          ? t("close")
                          : `${t("folderAll")} (${pinnedMessages.length})`
                      }
                      className="hover-menu rounded-lg px-2 py-1 text-xs font-medium"
                      style={{ color: "var(--accent)" }}
                    >
                      {pinnedListOpen ? t("close") : `${t("folderAll")} (${pinnedMessages.length})`}
                    </button>
                    <button
                      type="button"
                      data-testid="dismiss-pinned-banner-btn"
                      onClick={() => {
                        setPinnedListOpen(false);
                        setDismissedPinBannerByThread((prev) => ({
                          ...prev,
                          [activeThread.id]: pinnedMessages.map((pm) => pm.msg_id),
                        }));
                      }}
                      title={
                        lang === "en"
                          ? "Hide pinned banner"
                          : lang === "ko"
                            ? "고정 배너 숨기기"
                            : "Ẩn thanh tin ghim"
                      }
                      aria-label={
                        lang === "en"
                          ? "Hide pinned banner"
                          : lang === "ko"
                            ? "고정 배너 숨기기"
                            : "Ẩn thanh tin ghim"
                      }
                      className="hover-menu rounded-lg p-1.5"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {pinnedListOpen && (
                  <div
                    data-teza-floating-popup="true"
                    className="absolute inset-x-0 top-full z-30 flex max-h-[min(420px,60vh)] flex-col overflow-hidden shadow-2xl"
                    style={{
                      background: "var(--bg-panel-solid)",
                      borderBottom: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="shrink-0 space-y-2 px-3 pt-2 pb-1.5">
                      <div
                        className="flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <span>{t("pinnedListHeader", { count: pinnedMessages.length })}</span>
                        <span className="tabular-nums opacity-75">
                          {activePinnedIdx + 1}/{pinnedMessages.length}
                        </span>
                      </div>
                      {pinnedMessages.length > 5 && (
                        <div
                          className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs"
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <Search
                            className="h-3.5 w-3.5 shrink-0"
                            style={{ color: "var(--text-secondary)" }}
                          />
                          <input
                            value={pinnedFilterQuery}
                            onChange={(e) => setPinnedFilterQuery(e.target.value)}
                            placeholder={
                              lang === "en"
                                ? "Filter pinned messages..."
                                : lang === "ko"
                                  ? "고정 메시지 필터..."
                                  : "Lọc nhanh tin đã ghim..."
                            }
                            className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                          />
                          {pinnedFilterQuery && (
                            <button
                              type="button"
                              onClick={() => setPinnedFilterQuery("")}
                              title={t("clearSearchTitle")}
                              className="hover-menu rounded p-0.5"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-2.5">
                      {(() => {
                        const fq = pinnedFilterQuery.trim();
                        const indexed = pinnedMessages.map((pm, origIdx) => ({ pm, origIdx }));
                        const filteredPins = fq
                          ? indexed.filter(({ pm }) =>
                              matchesSearchQuery(
                                `${pm.sender_name || ""}\n${formatTezaAppPreview(pm.text) || ""}\n${pm.attachment_name || ""}`,
                                fq,
                              ),
                            )
                          : indexed;
                        if (filteredPins.length === 0) {
                          return (
                            <div
                              className="py-4 text-center text-xs"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {t("emptySearch")}
                            </div>
                          );
                        }
                        return filteredPins.map(({ pm, origIdx }) => {
                          const isCurrentPin = origIdx === activePinnedIdx;
                          const isConfirmingUnpin = confirmUnpinId === pm.msg_id;
                          return (
                            <div
                              key={pm.msg_id}
                              className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 transition"
                              style={{
                                background: isCurrentPin
                                  ? "var(--accent-soft)"
                                  : "var(--bg-surface)",
                                border: isCurrentPin
                                  ? "1px solid var(--accent)"
                                  : "1px solid transparent",
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setPinnedIdx(origIdx);
                                  setPinnedListOpen(false);
                                  void jumpToMsg(pm.msg_id);
                                }}
                                className="min-w-0 flex-1 text-left transition hover:opacity-85"
                              >
                                <div
                                  className="flex items-center gap-1.5 truncate text-xs font-semibold"
                                  style={{ color: "var(--accent)" }}
                                >
                                  <span className="shrink-0 tabular-nums opacity-80">
                                    #{origIdx + 1}
                                  </span>
                                  <span className="truncate">
                                    {pm.sender_name || t("msgFallbackLabel")} ·{" "}
                                    {pm.ts > 0 ? formatThreadTime(pm.ts, lang) : ""}
                                  </span>
                                </div>
                                <div
                                  className="truncate text-[13px]"
                                  style={{ color: "var(--text-primary)" }}
                                >
                                  {formatTezaAppPreview(pm.text) ||
                                    pm.attachment_name ||
                                    t("attachmentFallbackLabel")}
                                </div>
                              </button>
                              {isConfirmingUnpin ? (
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmUnpinId(null);
                                      handleTogglePinMessage(pm);
                                    }}
                                    className="rounded-lg px-2 py-1 text-[11px] font-semibold transition hover:opacity-90"
                                    style={{
                                      background: "var(--danger-bg)",
                                      color: "var(--danger-text)",
                                    }}
                                  >
                                    {lang === "en"
                                      ? "Confirm"
                                      : lang === "ko"
                                        ? "확인"
                                        : "Xác nhận"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmUnpinId(null)}
                                    className="hover-menu rounded-lg px-1.5 py-1 text-[11px] font-medium"
                                    style={{ color: "var(--text-secondary)" }}
                                  >
                                    {t("cancel")}
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmUnpinId(pm.msg_id)}
                                  title={t("unpinThisMsg")}
                                  className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium transition"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  <PinOff className="h-3.5 w-3.5 shrink-0" />
                                  <span>
                                    {lang === "en"
                                      ? "Unpin"
                                      : lang === "ko"
                                        ? "고정 해제"
                                        : "Bỏ ghim"}
                                  </span>
                                </button>
                              )}
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>
                )}
              </div>
            )}

            {inChatSearchOpen && (
              <div
                className="flex shrink-0 flex-col gap-1.5 px-4 py-2 text-[13.5px]"
                style={{
                  background: "var(--bg-surface)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-2">
                  <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                  <input
                    ref={inChatSearchInputRef}
                    value={inChatSearchQuery}
                    onChange={(e) => {
                      setInChatSearchQuery(e.target.value);
                      setInChatMatchIdx(0);
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingEvent(e)) return;
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setInChatSearchOpen(false);
                        setInChatSearchQuery("");
                      } else if (e.key === "Enter" && inChatMatches.length > 0) {
                        e.preventDefault();
                        setInChatMatchIdx((i) =>
                          e.shiftKey
                            ? (i - 1 + inChatMatches.length) % inChatMatches.length
                            : (i + 1) % inChatMatches.length,
                        );
                      }
                    }}
                    placeholder={t("searchInChatPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-[14px] outline-none"
                  />
                  {inChatSearchBusy && (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin opacity-70" />
                  )}
                  {hasInChatSearchCriteria && (
                    <span className="shrink-0 text-xs font-mono" style={{ color: "var(--text-secondary)" }}>
                      {inChatMatches.length > 0
                        ? `${Math.min(inChatMatchIdx, inChatMatches.length - 1) + 1}/${inChatMatches.length}`
                        : "0/0"}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={inChatMatches.length === 0}
                    onClick={() =>
                      setInChatMatchIdx(
                        (i) => (i - 1 + inChatMatches.length) % inChatMatches.length,
                      )
                    }
                    title="Kết quả trước"
                    className="hover-menu rounded p-1 disabled:opacity-35"
                  >
                    <ChevronUp className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={inChatMatches.length === 0}
                    onClick={() =>
                      setInChatMatchIdx((i) => (i + 1) % inChatMatches.length)
                    }
                    title="Kết quả sau"
                    className="hover-menu rounded p-1 disabled:opacity-35"
                  >
                    <ChevronDown className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setInChatSearchOpen(false)}
                    title="Đóng tìm kiếm (Esc)"
                    className="hover-menu rounded p-1"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <select
                    value={inChatSearchSender}
                    onChange={(e) => {
                      setInChatSearchSender(e.target.value);
                      setInChatMatchIdx(0);
                    }}
                    className="max-w-[160px] rounded-md px-2 py-1 text-xs outline-none"
                    style={{
                      background: "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="">{t("searchFilterAllSenders")}</option>
                    {inChatSenderOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    value={inChatSearchFromDate}
                    onChange={(e) => {
                      setInChatSearchFromDate(e.target.value);
                      setInChatMatchIdx(0);
                    }}
                    title={t("searchFilterFromDate")}
                    aria-label={t("searchFilterFromDate")}
                    className="rounded-md px-1.5 py-0.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <span className="opacity-50">–</span>
                  <input
                    type="date"
                    value={inChatSearchToDate}
                    onChange={(e) => {
                      setInChatSearchToDate(e.target.value);
                      setInChatMatchIdx(0);
                    }}
                    title={t("searchFilterToDate")}
                    aria-label={t("searchFilterToDate")}
                    className="rounded-md px-1.5 py-0.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setInChatSearchUrgentOnly((v) => !v);
                      setInChatMatchIdx(0);
                    }}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition"
                    style={{
                      background: inChatSearchUrgentOnly
                        ? "rgba(239,68,68,0.16)"
                        : "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: inChatSearchUrgentOnly ? "#ef4444" : "var(--text-secondary)",
                    }}
                  >
                    <AlertCircle className="h-3 w-3" />
                    <span>{t("searchFilterUrgentOnly")}</span>
                  </button>
                  {(inChatSearchSender ||
                    inChatSearchFromDate ||
                    inChatSearchToDate ||
                    inChatSearchUrgentOnly) && (
                    <button
                      type="button"
                      onClick={() => {
                        setInChatSearchSender("");
                        setInChatSearchFromDate("");
                        setInChatSearchToDate("");
                        setInChatSearchUrgentOnly(false);
                        setInChatMatchIdx(0);
                      }}
                      className="rounded-md px-2 py-1 text-xs font-medium hover:underline"
                      style={{ color: "var(--accent)" }}
                    >
                      {t("searchFilterClear")}
                    </button>
                  )}
                </div>
              </div>
            )}

            {activeThreadLang && (
              <div
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2 text-[13px]"
                style={{
                  background: "var(--bg-surface)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-2">
                  <Languages className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  <span className="font-medium">
                    {t("translatingThreadTo")}
                  </span>
                  <select
                    value={activeThreadLang}
                    onChange={(e) => {
                      const nextLang = e.target.value;
                      setThreadAutoTranslate((prev) => ({
                        ...prev,
                        [activeThread.id]: nextLang,
                      }));
                    }}
                    className="rounded-lg px-2 py-0.5 text-[13px] font-semibold outline-none"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {TRANSLATE_LANG_OPTIONS.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {threadTranslating && (
                    <span className="flex items-center gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      {t("translatingBatch")}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={threadTranslating || messages.length === 0}
                    onClick={() => {
                      if (!activeThreadLang) return;
                      void translateBatchMessages(messages, activeThreadLang, false, true);
                    }}
                    className="hover-menu flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition disabled:opacity-50"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${threadTranslating ? "animate-spin" : ""}`} />
                    {t("retranslateAll")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTranslateModalOpen(true)}
                    className="hover-menu flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Settings className="h-3.5 w-3.5" />
                    {formatTranslateProviderLabel(translateCfg?.provider, aiConfig)}
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleThreadTranslate}
                    className="hover-menu rounded-lg px-2.5 py-1 text-xs font-semibold transition"
                    style={{ color: "var(--accent)" }}
                  >
                    {t("stopTranslatingBtn")}
                  </button>
                </div>
              </div>
            )}

            <AiSummaryBanner
              threadId={activeThread.id}
              onSummarize={(tid) => void handleSummarizeUnread(tid)}
              onDismiss={handleDismissSummary}
              onOpenAiSettings={() => {
                setSettingsInitialTab("ai");
                setSettingsOpen(true);
              }}
            />

            <div className="relative flex min-h-0 flex-1 flex-col">
              <FloatingDatePill
                ref={floatingDatePillRef}
                datePickerOpen={datePickerOpen}
                datePickerValue={datePickerValue}
                dateJumpBusy={dateJumpBusy}
                availableMessageDays={availableMessageDays}
                onToggleDatePicker={openDatePickerForTs}
                onCloseDatePicker={handleCloseDatePicker}
                onDatePickerValueChange={setDatePickerValue}
                onSubmitDateJump={handleJumpToDate}
                onJumpToRecentDay={handleJumpToMsgVoid}
              />

              <div
                ref={scrollContainerRef}
                style={{ overflowAnchor: "none" }}
                onMouseDown={handleTimelineMouseDown}
                onClickCapture={handleTimelineClickCapture}
                onWheel={(e) => {
                  if (e.deltaY < 0) stickToBottomRef.current = false;
                }}
                onPointerDown={(e) => {
                  if (e.target === e.currentTarget) {
                    stickToBottomRef.current = false;
                  }
                }}
                onScroll={() => {
                  if (restoringChatStageScrollRef.current) return;
                  if (scrollRafRef.current !== null) return;
                  scrollRafRef.current = window.requestAnimationFrame(() => {
                    scrollRafRef.current = null;
                    const el = scrollContainerRef.current;
                    if (!el || restoringChatStageScrollRef.current) return;
                    const contentTopOffset = messagesContentRef.current?.offsetTop ?? 0;
                    const relScrollTop = Math.max(0, el.scrollTop - contentTopOffset);
                    virtualTimelineRef.current?.handleScroll(relScrollTop, el.clientHeight || 720);
                    updateFloatingDateFromScroll(el);
                    if (
                      initialScrollReadyRef.current &&
                      el.scrollTop < 480 &&
                      hasMoreHistory &&
                      !loadingOlderRef.current
                    ) {
                      void loadOlderMessages();
                    }
                    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
                    if (hasNewerHistoryRef.current && distFromBottom < 40 && selectedId) {
                      void reloadLatestMessages(selectedId);
                      return;
                    }
                    if (performance.now() - lastProgrammaticScrollAtRef.current > 120) {
                      if (distFromBottom > 120) {
                        stickToBottomRef.current = false;
                      } else if (distFromBottom < 40) {
                        stickToBottomRef.current = true;
                      }
                      if (initialScrollReadyRef.current && selectedId && chatStageVisibleRef.current) {
                        savedThreadScrollRef.current.set(selectedId, {
                          atBottom: stickToBottomRef.current,
                          distFromBottom: Math.max(0, distFromBottom),
                        });
                      }
                    }
                    const farUp = distFromBottom > 220 || hasNewerHistoryRef.current;
                    if (farUp !== showScrollDownRef.current) {
                      setShowScrollDown(farUp);
                    }
                    if (!farUp) {
                      setUnreadBelow((prev) => (prev > 0 ? 0 : prev));
                      setLiveUnreadMentionIds((prev) => (prev.size > 0 ? new Set() : prev));
                    }
                    if (distFromBottom < 90 && selectedId && !hasNewerHistoryRef.current) {
                      tryAutoMarkReadActiveThread();
                    }
                  });
                }}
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
                className={`relative flex-1 overflow-y-auto px-5 py-2.5 ${
                  selectMode ? "teza-select-mode" : ""
                }`}
              >
              {loadingMessages && messages.length === 0 && (
                <div className="flex h-full items-center justify-center gap-2 text-[14px]" style={{ color: "var(--text-secondary)" }}>
                  <RefreshCw className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                  <span>{t("loadingMessages")}</span>
                </div>
              )}
              {showDirectHistoryRestoreBanner && selectedId && (
                <DirectHistoryRestoreBanner
                  gdriveBusy={gdriveRestoreBusy}
                  onRestoreGoogleDrive={() => void handleRestoreHistoryFromGoogleDrive()}
                  onImportLocalBackup={() =>
                    setLocalBackupModalState({ open: true, tab: "import" })
                  }
                  onDismiss={() => {
                    const tid = selectedId;
                    setDismissedRestoreBannerIds((prev) => {
                      const next = new Set(prev);
                      next.add(tid);
                      return next;
                    });
                  }}
                />
              )}
              {!loadingMessages && messages.length === 0 && (
                <div
                  className={`flex items-center justify-center text-[14px] ${
                    showDirectHistoryRestoreBanner ? "py-10" : "h-full"
                  }`}
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("noMessagesYet")}
                </div>
              )}
              {!loadingMessages &&
                messages.length > 0 &&
                visibleMessages.length === 0 &&
                hiddenRecalledCountInActiveChat > 0 && (
                  <div className="flex h-full flex-col items-center justify-center gap-2.5 text-center text-[13.5px]">
                    <span style={{ color: "var(--text-secondary)" }}>
                      {t("recalledHiddenEmptyNotice", {
                        count: hiddenRecalledCountInActiveChat,
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRecalledDisplayModeChange("show")}
                      className="rounded-full px-3.5 py-1 text-xs font-semibold transition hover:opacity-85"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                      }}
                    >
                      {t("recalledShowAgainBtn")}
                    </button>
                  </div>
                )}
              {hasMoreHistory && (
                <div className="mb-3 flex justify-center">
                  <button
                    type="button"
                    disabled={loadingOlder}
                    onClick={() => void loadOlderMessages()}
                    className="rounded-full px-3.5 py-1 text-[13px] font-medium shadow-xs transition hover:opacity-85 disabled:opacity-60"
                    style={{ background: "var(--pill-bg)", color: "var(--pill-text)" }}
                  >
                    {loadingOlder ? t("loadingOlderMessages") : t("loadOlderMessages")}
                  </button>
                </div>
              )}
              <VirtualizedTimelineRows
                ref={virtualTimelineRef}
                threadId={selectedId}
                timelineMeta={timelineMeta}
                timelineKeys={timelineKeys}
                timelineEstimates={timelineEstimates}
                msgIdToEntryIndex={msgIdToEntryIndex}
                scrollContainerRef={scrollContainerRef}
                messagesContentRef={messagesContentRef}
                bottomRef={bottomRef}
                stickToBottomRef={stickToBottomRef}
                lastProgrammaticScrollAtRef={lastProgrammaticScrollAtRef}
                renderEntry={renderTimelineEntry}
              />
              </div>

              {(unreadMentionIds.length > 0 || showScrollDown || hasNewerHistory) && (
                <div className="pointer-events-none absolute bottom-3.5 right-5 z-20 flex flex-col items-end gap-2.5">
                  {unreadMentionIds.length > 0 && (
                    <button
                      type="button"
                      onClick={handleJumpToNextUnreadMention}
                      title={t("unreadMentionsCornerTitle", { count: unreadMentionIds.length })}
                      aria-label={t("unreadMentionsCornerTitle", {
                        count: unreadMentionIds.length,
                      })}
                      className="teza-anim-float-in pointer-events-auto relative flex h-10 w-10 items-center justify-center rounded-full shadow-lg transition hover:-translate-y-0.5 hover:opacity-95"
                      style={{
                        background: "var(--bg-panel-solid)",
                        color: "var(--accent)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <AtSign className="h-4 w-4" />
                      <span
                        className="absolute -right-1 -top-1.5 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none shadow-sm"
                        style={{
                          background: "var(--accent)",
                          color: "var(--text-on-accent)",
                        }}
                      >
                        {formatCornerBadgeCount(unreadMentionIds.length)}
                      </span>
                    </button>
                  )}

                  {(showScrollDown || hasNewerHistory) && (
                    <button
                      type="button"
                      onClick={() => {
                        if (hasNewerHistory && selectedId) {
                          void reloadLatestMessages(selectedId);
                          return;
                        }
                        stickToBottomRef.current = true;
                        bottomRef.current?.scrollIntoView({ behavior: "smooth" });
                        setUnreadBelow(0);
                        setShowScrollDown(false);
                        setLiveUnreadMentionIds((prev) => (prev.size > 0 ? new Set() : prev));
                        if (selectedId) completeMarkReadForThread(selectedId);
                      }}
                      title={t("scrollToBottomTitle")}
                      aria-label={t("scrollToBottomTitle")}
                      className="teza-anim-float-in pointer-events-auto relative flex h-10 w-10 items-center justify-center rounded-full shadow-lg transition hover:-translate-y-0.5 hover:opacity-95"
                      style={{
                        background: "var(--bg-panel-solid)",
                        color: "var(--text-primary)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <ChevronDown className="h-5 w-5" style={{ color: "var(--accent)" }} />
                      {unreadBelow > 0 && (
                        <span
                          className="absolute -right-1 -top-1.5 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold leading-none shadow-sm"
                          style={{
                            background: "var(--accent)",
                            color: "var(--text-on-accent)",
                          }}
                        >
                          {formatCornerBadgeCount(unreadBelow)}
                        </span>
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>

            {selectMode ? (
              <footer
                className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-3"
                style={{
                  background: "var(--bg-sidebar)",
                  borderTop: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex min-w-0 flex-col">
                  <div className="text-[14px] font-medium">
                    {t("selectedMessagesCount", { count: selectedMsgIds.size })}
                  </div>
                  <div className="hidden text-[11px] @[540px]:block" style={{ color: "var(--text-secondary)" }}>
                    {t("selectModeDragHint")}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(() => {
                    const copyableList = messages.filter(
                      (x) => selectedMsgIds.has(x.msg_id) && !x.is_recalled,
                    );
                    const forwardableList = copyableList.filter((x) => !x.send_status);
                    const recallableList = collectRecallableMessages(
                      forwardableList,
                      activeThread.kind,
                      shareFileLimits.time_undomsg_secs,
                    );
                    const downloadableItems = collectDownloadableBatchItems(copyableList);
                    const batchBusy = batchDownloadProgress !== null;
                    return (
                      <>
                        <button
                          type="button"
                          data-testid="select-mode-download-btn"
                          disabled={downloadableItems.length === 0 || batchBusy}
                          onClick={() => void handleBatchDownloadSelected(downloadableItems)}
                          className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                          style={{
                            background: "var(--bg-surface)",
                            color: "var(--text-primary)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          {batchBusy ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" />
                              <span>
                                {t("batchDownloadingProgress", {
                                  done: batchDownloadProgress.done,
                                  total: batchDownloadProgress.total,
                                })}
                              </span>
                            </>
                          ) : (
                            <>
                              <Download className="h-4 w-4" />
                              <span>
                                {t("batchDownloadSelectedBtn", {
                                  count: downloadableItems.length,
                                })}
                              </span>
                            </>
                          )}
                        </button>
                        {activeThread.kind !== "cloud" && (
                          <button
                            type="button"
                            data-testid="select-mode-save-cloud-btn"
                            disabled={forwardableList.length === 0 || savingToCloud}
                            onClick={() => void handleSaveSelectedToCloud(forwardableList)}
                            className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--accent)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            {savingToCloud ? (
                              <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>{t("savingToCloudBtn")}</span>
                              </>
                            ) : (
                              <>
                                <Cloud className="h-4 w-4" />
                                <span>{t("saveToCloudSelectedBtn")}</span>
                              </>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid="select-mode-copy-btn"
                          disabled={copyableList.length === 0}
                          onClick={handleCopySelectedMessages}
                          className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                          style={{
                            background: "var(--bg-surface)",
                            color: "var(--text-primary)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <Copy className="h-4 w-4" />
                          <span>{lang === "en" ? "Copy" : lang === "ko" ? "복사" : "Sao chép"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={forwardableList.length === 0}
                          onClick={() => {
                            if (forwardableList.length > 0) setForwardMessages(forwardableList);
                          }}
                          className="tf-btn flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <Forward className="h-4 w-4" />
                          <span>{t("forwardSelected")}</span>
                        </button>
                        {activeThread.kind !== "cloud" && recallableList.length > 0 && (
                          <button
                            type="button"
                            data-testid="select-mode-recall-btn"
                            disabled={bulkRecalling}
                            onClick={() => void handleBulkRecallSelected(recallableList)}
                            className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--status-warn-text)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            {bulkRecalling ? (
                              <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>{t("recallingSelectedBtn")}</span>
                              </>
                            ) : (
                              <>
                                <RotateCcw className="h-4 w-4" />
                                <span>{t("recallSelectedBtn", { count: recallableList.length })}</span>
                              </>
                            )}
                          </button>
                        )}
                      </>
                    );
                  })()}
                  <button
                    type="button"
                    disabled={selectedMsgIds.size === 0}
                    onClick={() => void handleBulkDeleteSelected()}
                    className="flex items-center gap-1.5 rounded-xl bg-rose-600/90 px-3.5 py-2 text-[13.5px] font-semibold text-white transition hover:bg-rose-600 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Trash2 className="h-4 w-4" />
                    <span>{t("deleteLocalSelected")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectMode(false);
                      setSelectedMsgIds(new Set());
                    }}
                    className="hover-surface rounded-xl px-3 py-2 text-[13.5px] font-medium transition"
                    style={{
                      background: "var(--bg-surface)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {t("cancel")}
                  </button>
                </div>
              </footer>
            ) : (
              <Composer
                threadKey={activeThread.id}
                replyTo={replyTo}
                focusSignal={replyFocusSeq}
                draft={draftsByThread[activeThread.id] ?? ""}
                onDraftChange={(val, tid) => setDraftForThread(tid ?? activeThread.id, val)}
                pendingAttachments={pendingAttachments}
                onAddPendingAttachments={addPendingAttachments}
                onRemovePendingAttachment={removePendingAttachment}
                onClearPendingAttachments={clearPendingAttachments}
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
                  handleSendAttachment(att, caption, { album })
                }
                onTypingActivity={
                  activeThread.kind !== "cloud"
                    ? () => void bridge.sendTyping(activeThread.id)
                    : undefined
                }
                onBuzz={activeThread.kind === "cloud" ? undefined : handleSendBuzz}
                onOpenReminder={
                  activeThread.kind !== "cloud" ? () => setCreateReminderOpen(true) : undefined
                }
                onOpenContactCard={
                  activeThread.kind !== "cloud" ? () => setSendContactCardOpen(true) : undefined
                }
                onOpenPoll={
                  activeThread.kind === "group" || /^g\d+/i.test(activeThread.id)
                    ? () => setCreatePollOpen(true)
                    : undefined
                }
                onOpenSchedule={() => {
                  setScheduledInitialThreadId(activeThread.id);
                  setScheduledModalOpen(true);
                }}
                quickMessages={quickMessages}
                onOpenQuickMessagesModal={() => setQuickMessagesModalOpen(true)}
                draftTranslateConfig={draftTranslateConfig}
                onOpenTranslateSettings={() => setTranslateModalOpen(true)}
                onOpenAiSettings={() => {
                  setSettingsInitialTab("ai");
                  setSettingsOpen(true);
                }}
                buzzCooldownSec={buzzCooldownSec}
                sendOnEnter={sendOnEnter}
                stickerSuggestEnabled={stickerSuggestEnabled}
                hasBlockingOverlay={hasBlockingOverlay}
                isLocked={effectiveLocked}
                onRtfExpandedChange={setMainRtfModalOpen}
                globalPasteFallback={!activeThreadRootId && !effectiveLocked && !hasBlockingOverlay}
                onCaptureScreen={(opts) => void handleCaptureScreenRegion(opts)}
                capturingScreen={capturingScreen}
                captureHideHotkey={captureHotkeys.hide_hotkey}
                captureIncludeHotkey={captureHotkeys.include_hotkey}
                onEditPendingImage={(attId) => void handleEditPendingImage(attId)}
                onError={showError}
              />
            )}
          </>
          )
        ) : (
          <div
            className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-sm"
            style={{ color: "var(--text-secondary)" }}
          >
            <span>{t("selectConversationPrompt")}</span>
            {layout.mode === "single" && (
              <button
                type="button"
                onClick={() => setMobilePane("list")}
                className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{t("backToConversationList")}</span>
              </button>
            )}
          </div>
        )}
      </main>

      {/* Mini App Side Panel beside the chat view (overlay drawer on narrow windows < 1160px) */}
      {miniAppSidePanelOpen && !miniAppFullMode && !aiChatOpen && (() => {
        const panelNode = (
          <Suspense fallback={null}>
            <MiniAppSidePanel
              open
              fullMode={false}
              isLocked={effectiveLocked}
              theme={theme}
              activeThread={
                activeThread
                  ? {
                      threadId: activeThread.id,
                      title: activeThread.title,
                      kind: activeThread.kind,
                    }
                  : null
              }
              personalApps={miniApps}
              groupActiveApps={activeGroupApprovedMiniApps}
              session={activeMiniAppSession}
              loading={miniAppSessionLoading}
              error={miniAppSessionError}
              permissions={activeMiniAppPermissions}
              forwardedEvent={forwardedToMiniApp}
              groupDbEvent={groupDbUpdateForMiniApp}
              onSelectApp={(appId, opts) =>
                void openMiniAppWithPermissionCheck({
                  appId,
                  mode: "side-panel",
                  groupId: opts?.groupId ?? null,
                })
              }
              onReloadSession={handleReloadMiniAppSession}
              onToggleFullMode={() => setMiniAppFullMode(true)}
              onOpenHub={() => {
                setMiniAppFullMode(false);
                setWebAppHubOpen(true);
              }}
              onClose={handleCloseMiniAppSidePanel}
              onForwardedConsumed={handleForwardedMiniAppConsumed}
              onSetPermission={handleSetMiniAppPermission}
              onPermissionRequired={handleMiniAppPermissionRequired}
              onRpcError={showError}
            />
          </Suspense>
        );
        if (layout.autoCompactDrawer) {
          return (
            <>
              <div
                className="fixed inset-0 z-30 bg-black/40"
                onClick={handleCloseMiniAppSidePanel}
              />
              <div className="miniapp-compact-overlay teza-anim-slide-right fixed inset-y-0 right-0 z-40 flex w-[min(420px,100vw)] overflow-hidden shadow-2xl">
                {panelNode}
              </div>
            </>
          );
        }
        return panelNode;
      })()}

      {/* Right Info Drawer */}
      {drawerOpen && activeThread && !aiChatOpen && (() => {
        const effectiveDrawerWidth = clampDrawerWidth(
          drawerWidth,
          windowWidth,
          layout.autoCompactDrawer,
        );
        const startDrawerResize = (e: React.PointerEvent) => {
          e.preventDefault();
          drawerDragCleanupRef.current?.();
          const startX = e.clientX;
          const startW = effectiveDrawerWidth;
          const isCompact = layout.autoCompactDrawer;
          const prevUserSelect = document.body.style.userSelect;
          const prevCursor = document.body.style.cursor;
          document.body.style.userSelect = "none";
          document.body.style.cursor = "col-resize";
          const onMove = (ev: PointerEvent) => {
            const rawW = startW + (startX - ev.clientX);
            const next = clampDrawerWidth(rawW, window.innerWidth, isCompact);
            setDrawerWidth(next);
          };
          const cleanup = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onCancel);
            document.body.style.userSelect = prevUserSelect;
            document.body.style.cursor = prevCursor;
            if (drawerDragCleanupRef.current === cleanup) {
              drawerDragCleanupRef.current = null;
            }
          };
          const onUp = (ev: PointerEvent) => {
            const rawW = startW + (startX - ev.clientX);
            const finalW = clampDrawerWidth(rawW, window.innerWidth, isCompact);
            setDrawerWidth(finalW);
            localStorage.setItem(DRAWER_WIDTH_STORAGE_KEY, String(finalW));
            cleanup();
          };
          const onCancel = () => {
            cleanup();
          };
          drawerDragCleanupRef.current = cleanup;
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
          window.addEventListener("pointercancel", onCancel);
        };
        const resetDrawerWidth = () => {
          setDrawerWidth(DRAWER_DEFAULT_WIDTH);
          localStorage.setItem(DRAWER_WIDTH_STORAGE_KEY, String(DRAWER_DEFAULT_WIDTH));
        };
        const handleCopyDrawerId = () => {
          void copyTextReliable(activeThread.id)
            .then(() => {
              setDrawerIdCopied(true);
              if (drawerIdCopiedTimerRef.current !== null) {
                window.clearTimeout(drawerIdCopiedTimerRef.current);
              }
              drawerIdCopiedTimerRef.current = window.setTimeout(() => {
                drawerIdCopiedTimerRef.current = null;
                setDrawerIdCopied(false);
              }, 1600);
            })
            .catch(showError);
        };
        const membersSectionExpanded =
          drawerMembersOpen || Boolean(kickTarget && kickTarget.groupId === activeThread.id);
        const pendingMiniAppsCount =
          groupMiniAppOverview?.group_id === activeThread.id
            ? (groupMiniAppOverview.bindings ?? []).filter(
                (b) => b.status !== "approved" && b.status !== "rejected" && b.status !== "revoked",
              ).length
            : 0;
        return (
        <>
          {layout.autoCompactDrawer && (
            <div
              className="fixed inset-0 z-20 bg-black/40"
              onClick={() => setDrawerOpen(false)}
            />
          )}
          {!layout.autoCompactDrawer && (
            <div
              role="separator"
              aria-orientation="vertical"
              data-testid="right-drawer-resize-handle"
              title={t("resizeDrawerTitle")}
              onPointerDown={startDrawerResize}
              onDoubleClick={resetDrawerWidth}
              className="relative z-20 w-1.5 shrink-0 cursor-col-resize transition-colors hover:bg-sky-500/35"
              style={{
                background: "var(--bg-panel-solid)",
                borderLeft: "1px solid var(--border-subtle)",
              }}
            />
          )}
          <aside
            data-testid="right-info-drawer"
            className={
              layout.autoCompactDrawer
                ? `teza-anim-slide-right fixed inset-y-0 right-0 z-30 flex max-w-[90vw] shrink-0 flex-col overflow-hidden shadow-2xl ${activeDrawerFrame ? "p-4" : ""}`
                : `static z-10 flex shrink-0 flex-col overflow-hidden ${activeDrawerFrame ? "p-4" : ""}`
            }
            style={{
              width: `${effectiveDrawerWidth}px`,
              background: "var(--bg-panel-solid)",
              ...(layout.autoCompactDrawer
                ? { borderLeft: "1px solid var(--border-subtle)" }
                : undefined),
            }}
          >
            {layout.autoCompactDrawer && (
              <div
                role="separator"
                aria-orientation="vertical"
                data-testid="right-drawer-resize-handle"
                title={t("resizeDrawerTitle")}
                onPointerDown={startDrawerResize}
                onDoubleClick={resetDrawerWidth}
                className="absolute inset-y-0 left-0 z-40 w-1.5 cursor-col-resize transition-colors hover:bg-sky-500/35"
              />
            )}
          {activeDrawerFrame?.kind === "profile" ? (
            <Suspense
              fallback={
                <div
                  className="flex flex-1 items-center justify-center text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                </div>
              }
            >
              <UserProfileModal
                variant="drawer"
                userId={activeDrawerFrame.userId}
                isLocked={effectiveLocked}
                initialProfile={activeDrawerFrame.initialProfile ?? null}
                tezaStatus={getTezaPeerStatus(activeDrawerFrame.userId)}
                onClose={() => setDrawerStack((prev) => popDrawerFrame(prev))}
                onCloseDrawer={() => setDrawerOpen(false)}
                onOpenMutualGroups={(uid, displayName, groups) =>
                  setDrawerStack((prev) =>
                    pushDrawerFrame(prev, {
                      kind: "mutual_groups",
                      userId: uid,
                      displayName,
                      groups,
                    }),
                  )
                }
                onOpenImage={openLightboxForUrl}
                onOpenGroup={handleOpenMutualGroup}
                onStartChat={handleStartChatFromProfile}
                onRelationshipChanged={handleRelationshipChanged}
                onProfileUpdated={handleSelfProfileUpdated}
              />
            </Suspense>
          ) : activeDrawerFrame?.kind === "mutual_groups" ? (
            <div
              data-testid="drawer-mutual-groups-view"
              className="teza-anim-slide-right flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <div
                className="mb-3 flex shrink-0 items-center justify-between gap-2 pb-2.5"
                style={{ borderBottom: "1px solid var(--border-subtle)" }}
              >
                <button
                  type="button"
                  data-testid="drawer-stack-back-btn"
                  onClick={() => setDrawerStack((prev) => popDrawerFrame(prev))}
                  className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold transition"
                  style={{ color: "var(--text-primary)" }}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>{t("drawerBackBtn")}</span>
                </button>
                <span
                  className="truncate text-[12px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("drawerMutualGroupsHeader", {
                    count: activeDrawerFrame.groups.length,
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="hover-menu rounded-lg p-1"
                  style={{ color: "var(--text-secondary)" }}
                  title={t("close")}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mb-2 flex items-center gap-1.5 px-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                <Users className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate font-medium">{activeDrawerFrame.displayName}</span>
              </div>
              <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                {activeDrawerFrame.groups.length === 0 ? (
                  <div className="py-6 text-center text-xs opacity-65">{t("noMutualGroups")}</div>
                ) : (
                  activeDrawerFrame.groups.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => {
                        handleOpenMutualGroup({ id: g.id, title: g.title, avatar: g.avatar });
                        setDrawerStack([]);
                      }}
                      className="hover-menu flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition"
                      style={{ background: "var(--bg-surface)" }}
                    >
                      <ThreadAvatar avatar={g.avatar} title={g.title} kind="group" size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium">{g.title}</div>
                        {g.total_members !== null && (
                          <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                            {t("groupMembersCount", { count: g.total_members })}
                          </div>
                        )}
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : (
            <>
          <div
            className="flex shrink-0 items-center justify-between px-4 py-2.5"
            style={{ borderBottom: "1px solid var(--border-subtle)" }}
          >
            <h3
              className="text-[12.5px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("drawerTitle")}
            </h3>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="hover-menu rounded-lg p-1"
              style={{ color: "var(--text-secondary)" }}
              title={t("close")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5">
            {/* 1. Identity & Quick Actions */}
            <div className="flex flex-col items-center text-center">
              {activeThread.kind === "direct" ? (
                <button
                  type="button"
                  onClick={() => pushDrawerProfile(activeThread.id)}
                  title={t("lookupProfile")}
                  className="rounded-full transition hover:opacity-85"
                >
                  <ThreadAvatar
                    avatar={activeThread.avatar}
                    title={activeThread.title}
                    kind={activeThread.kind}
                    size="lg"
                    userId={activeThread.id}
                  />
                </button>
              ) : (
                <ThreadAvatar
                  avatar={activeThread.avatar}
                  title={activeThread.title}
                  kind={activeThread.kind}
                  size="lg"
                />
              )}
              {aliasEditing && activeThread.kind === "direct" ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSaveAlias();
                  }}
                  className="mt-2 flex w-full items-center gap-1.5"
                >
                  <input
                    value={aliasDraft}
                    onChange={(e) => setAliasDraft(e.target.value)}
                    placeholder={t("contactAliasPlaceholder")}
                    disabled={aliasSaving}
                    autoFocus
                    className="min-w-0 flex-1 rounded-lg px-2.5 py-1 text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <button
                    type="submit"
                    disabled={aliasSaving}
                    className="rounded-lg px-2 py-1 text-xs font-semibold transition hover:opacity-85 disabled:opacity-50"
                    style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                  >
                    {aliasSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    disabled={aliasSaving}
                    onClick={() => setAliasEditing(false)}
                    className="rounded-lg p-1 text-xs transition hover:opacity-85"
                    style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </form>
              ) : (
                (() => {
                  const { primary: drawerPrimaryTitle, secondary: drawerOriginalTitle } =
                    formatDisplayNameWithOriginal(
                      activeThread.title,
                      activeThread.alias,
                      activeThread.original_name,
                    );
                  return (
                    <div className="mt-2 flex flex-col items-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <div className="text-[15.5px] font-semibold leading-snug">
                          {drawerPrimaryTitle || activeThread.title}
                        </div>
                        {activeThread.kind === "direct" && (
                          <button
                            type="button"
                            onClick={() => {
                              setAliasDraft(activeThread.alias || activeThread.title);
                              setAliasEditing(true);
                            }}
                            title={t("contactAliasEditBtn")}
                            aria-label={t("contactAliasEditBtn")}
                            className="hover-menu rounded-md p-1 transition"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      {drawerOriginalTitle && (
                        <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          ({drawerOriginalTitle})
                        </div>
                      )}
                    </div>
                  );
                })()
              )}
              {(() => {
                const drawerPresence =
                  activeThread.kind === "direct" ? onlineByUid[activeThread.id] : undefined;
                const drawerPresenceLabel = drawerPresence
                  ? formatOnlinePresence(
                      drawerPresence.is_online,
                      drawerPresence.last_online_ts,
                      lang,
                    )
                  : "";
                return (
                  <div
                    className="mt-0.5 flex items-center justify-center gap-1.5 text-[12.5px]"
                    style={{
                      color:
                        activeThread.kind === "direct" && drawerPresence?.is_online
                          ? "var(--status-success-text)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {activeThread.kind === "group" ? (
                      activeThreadDetails?.total_members ? (
                        t("groupMembersLine", { count: activeThreadDetails.total_members })
                      ) : (
                        t("groupChatLabel")
                      )
                    ) : activeThread.kind === "cloud" ? (
                      t("myCloudShort")
                    ) : drawerPresenceLabel ? (
                      <>
                        {drawerPresence?.is_online && (
                          <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                        )}
                        <span>{drawerPresenceLabel}</span>
                      </>
                    ) : (
                      t("directChatLabel")
                    )}
                  </div>
                );
              })()}
              <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyDrawerId}
                  title={t("drawerCopyIdTitle")}
                  className="hover-menu inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition"
                  style={{
                    background: "var(--bg-surface)",
                    color: drawerIdCopied ? "var(--status-success-text)" : "var(--text-secondary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <span className="truncate font-mono">
                    {drawerIdCopied ? t("drawerIdCopied") : `ID: ${activeThread.id}`}
                  </span>
                  {drawerIdCopied ? (
                    <Check className="h-3 w-3 shrink-0" />
                  ) : (
                    <Copy className="h-3 w-3 shrink-0 opacity-70" />
                  )}
                </button>
                {activeThread.kind === "direct" && (
                  <button
                    type="button"
                    onClick={() => pushDrawerProfile(activeThread.id)}
                    className="hover-menu inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    <User className="h-3 w-3 shrink-0" />
                    <span>{t("lookupProfile")}</span>
                  </button>
                )}
              </div>

              <div
                className={`mt-3 grid w-full ${activeThread.kind === "cloud" ? "grid-cols-2" : "grid-cols-4"} gap-1.5 text-xs`}
              >
                <button
                  type="button"
                  onClick={() => void handleTogglePin(activeThread)}
                  className="hover-surface flex flex-col items-center gap-1 rounded-xl py-2 transition"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: activeThread.is_pinned ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  {activeThread.is_pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
                  <span className="truncate text-[11px]">
                    {activeThread.is_pinned ? t("unpinShort") : t("pinShort")}
                  </span>
                </button>
                {activeThread.kind !== "cloud" && (
                  <button
                    type="button"
                    onClick={() => {
                      if (isThreadCurrentlyMuted(activeThread)) {
                        void handleToggleMute(activeThread);
                      } else {
                        setDrawerMuteOpen((v) => !v);
                      }
                    }}
                    className="hover-surface flex flex-col items-center gap-1 rounded-xl py-2 transition"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: isThreadCurrentlyMuted(activeThread)
                        ? "var(--status-warn-text)"
                        : "var(--text-secondary)",
                    }}
                  >
                    {isThreadCurrentlyMuted(activeThread) ? (
                      <Bell className="h-4 w-4" />
                    ) : (
                      <BellOff className="h-4 w-4" />
                    )}
                    <span className="truncate text-[11px]">
                      {isThreadCurrentlyMuted(activeThread)
                        ? formatMuteUntil(activeThread.muted_until_ts)
                          ? t("unmuteUntilShort", {
                              time: formatMuteUntil(activeThread.muted_until_ts) ?? "",
                            })
                          : t("unmuteShort")
                        : t("muteShort")}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void (activeThread.unread_count > 0
                      ? handleMarkRead(activeThread)
                      : handleMarkUnread(activeThread))
                  }
                  className="hover-surface flex flex-col items-center gap-1 rounded-xl py-2 transition"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: activeThread.unread_count > 0 ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  {activeThread.unread_count > 0 ? (
                    <>
                      <CheckCheck className="h-4 w-4" />
                      <span className="truncate text-[11px]">{t("readShort")}</span>
                    </>
                  ) : (
                    <>
                      <MessageSquare className="h-4 w-4" />
                      <span className="truncate text-[11px]">{t("unreadShort")}</span>
                    </>
                  )}
                </button>
                {activeThread.kind !== "cloud" && (
                  <button
                    type="button"
                    onClick={() => void handleToggleArchive(activeThread, !activeThread.is_archived)}
                    className="hover-surface flex flex-col items-center gap-1 rounded-xl py-2 transition"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: activeThread.is_archived ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    {activeThread.is_archived ? (
                      <>
                        <ArchiveRestore className="h-4 w-4" />
                        <span className="truncate text-[11px]">{t("unarchiveShort")}</span>
                      </>
                    ) : (
                      <>
                        <Archive className="h-4 w-4" />
                        <span className="truncate text-[11px]">{t("archiveShort")}</span>
                      </>
                    )}
                  </button>
                )}
              </div>

              {activeThread.kind !== "cloud" && drawerMuteOpen && !isThreadCurrentlyMuted(activeThread) && (
                <div
                  className="mt-2 w-full rounded-xl p-2 text-left"
                  style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}
                >
                  <div className="mb-1.5 text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                    {t("muteDurationTitle")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: t("mute1h"), secs: 3600 },
                      { label: t("mute4h"), secs: 14400 },
                      { label: t("mute8h"), secs: 28800 },
                      { label: t("mute24h"), secs: 86400 },
                      { label: t("muteForever"), secs: undefined },
                    ].map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => void handleToggleMute(activeThread, opt.secs)}
                        className="hover-menu rounded-lg px-2 py-1 text-[11.5px] font-medium transition"
                        style={{
                          background: "var(--bg-sidebar)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* 2. Media · Files · Links (Priority #1 — Open by default) */}
            <section
              data-testid="drawer-media-section"
              className="rounded-xl p-3"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <ImageIcon className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                  <span className="truncate text-[12.5px] font-semibold">
                    {t("drawerMediaSectionTitle")}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMediaHubInitialThreadId(activeThread.id);
                      setMediaHubOpen(true);
                    }}
                    title={t("mediaHubTitle")}
                    className="hover-menu rounded-md px-1.5 py-0.5 text-[11px] font-medium transition"
                    style={{ color: "var(--accent)" }}
                  >
                    {t("drawerOpenMediaHubBtn")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setThreadCleanupOpen((v) => !v)}
                    title={t("drawerThreadCleanupBtn")}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold transition hover:opacity-90"
                    style={{
                      background: threadCleanupOpen ? "var(--danger-bg)" : "transparent",
                      color: "var(--danger-text)",
                    }}
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>{t("drawerThreadCleanupBtn")}</span>
                  </button>
                </div>
              </div>

              {(threadCleanupOpen ||
                (activeThreadStorageUsage && activeThreadStorageUsage.total_bytes > 0)) && (
                <div
                  className="mb-2 rounded-lg px-2.5 py-1.5 text-[11px]"
                  style={{
                    background: "var(--bg-panel-solid)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <div className="flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
                    <HardDrive className="h-3 w-3 shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="truncate">
                      {activeThreadStorageUsage && activeThreadStorageUsage.total_bytes > 0
                        ? t("drawerThreadStorageSummary", {
                            size: formatLocalBytes(activeThreadStorageUsage.total_bytes),
                            count: activeThreadStorageUsage.object_count,
                          })
                        : t("drawerThreadStorageEmpty")}
                    </span>
                  </div>

                  {threadCleanupOpen && (
                    <div
                      className="mt-2 space-y-2 border-t pt-2 text-xs"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      <div className="space-y-1.5">
                        <label className="flex cursor-pointer items-start gap-2">
                          <input
                            type="radio"
                            name="teza-thread-cleanup-mode"
                            checked={!threadCleanupDeleteMsgs}
                            onChange={() => setThreadCleanupDeleteMsgs(false)}
                            className="mt-0.5 accent-[var(--accent)]"
                          />
                          <div>
                            <div className="text-[11.5px] font-semibold">
                              {t("threadCleanupModeCacheOnly")}
                            </div>
                            <div className="text-[10.5px] opacity-75">
                              {t("threadCleanupModeCacheOnlyDesc")}
                            </div>
                          </div>
                        </label>
                        <label className="flex cursor-pointer items-start gap-2">
                          <input
                            type="radio"
                            name="teza-thread-cleanup-mode"
                            checked={threadCleanupDeleteMsgs}
                            onChange={() => setThreadCleanupDeleteMsgs(true)}
                            className="mt-0.5 accent-[var(--accent)]"
                          />
                          <div>
                            <div className="text-[11.5px] font-semibold" style={{ color: "var(--danger-text)" }}>
                              {t("threadCleanupModeDeleteMsgs")}
                            </div>
                            <div className="text-[10.5px] opacity-75">
                              {t("threadCleanupModeDeleteMsgsDesc")}
                            </div>
                          </div>
                        </label>
                      </div>

                      <div className="space-y-1">
                        <div className="text-[10.5px] font-semibold opacity-75">
                          {t("threadCleanupKindsLabel")}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            [
                              ["photo", "threadCleanupKindPhoto"],
                              ["video", "threadCleanupKindVideo"],
                              ["file", "threadCleanupKindFile"],
                              ["voice", "threadCleanupKindVoice"],
                            ] as const
                          ).map(([k, labelKey]) => (
                            <label
                              key={k}
                              className="flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px]"
                              style={{ background: "var(--bg-surface)" }}
                            >
                              <input
                                type="checkbox"
                                checked={threadCleanupKinds[k]}
                                onChange={(e) =>
                                  setThreadCleanupKinds((prev) => ({ ...prev, [k]: e.target.checked }))
                                }
                                className="h-3 w-3 accent-[var(--accent)]"
                              />
                              <span>{t(labelKey)}</span>
                            </label>
                          ))}
                        </div>
                      </div>

                      <label className="flex cursor-pointer items-center gap-1.5 text-[11px]">
                        <input
                          type="checkbox"
                          checked={threadCleanupIncludePinned}
                          onChange={(e) => setThreadCleanupIncludePinned(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[var(--accent)]"
                        />
                        <span>{t("threadCleanupIncludePinned")}</span>
                      </label>

                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        <button
                          type="button"
                          disabled={threadCleanupBusy}
                          onClick={() => setThreadCleanupOpen(false)}
                          className="hover-menu rounded-lg px-2.5 py-1 text-[11px] font-medium"
                        >
                          {t("cancel")}
                        </button>
                        <button
                          type="button"
                          disabled={
                            threadCleanupBusy ||
                            (!threadCleanupKinds.photo &&
                              !threadCleanupKinds.video &&
                              !threadCleanupKinds.file &&
                              !threadCleanupKinds.voice)
                          }
                          onClick={() => void handleRunThreadCleanup()}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition hover:opacity-90 disabled:opacity-45"
                          style={{
                            background: "var(--danger-bg)",
                            color: "var(--danger-text)",
                          }}
                        >
                          {threadCleanupBusy ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Trash2 className="h-3 w-3" />
                          )}
                          <span>
                            {threadCleanupBusy
                              ? t("threadCleanupRunningBtn")
                              : t("threadCleanupConfirmBtn")}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {(() => {
                const supportsServerStore =
                  activeThread.kind === "group" || activeThread.kind === "cloud";
                const showMediaCount =
                  (!supportsServerStore && (!detailsLoading || Boolean(activeThreadDetails))) ||
                  Boolean(activeMediaStoreMediaEntry?.fetched) ||
                  drawerMediaItems.length > 0;
                const showFilesCount =
                  (!supportsServerStore && (!detailsLoading || Boolean(activeThreadDetails))) ||
                  Boolean(activeMediaStoreFilesEntry?.fetched) ||
                  drawerFileItems.length > 0;
                const showLinksCount =
                  (!supportsServerStore && (!detailsLoading || Boolean(activeThreadDetails))) ||
                  Boolean(activeMediaStoreLinksEntry?.fetched) ||
                  drawerLinkItems.length > 0;
                const mediaTabLabel = showMediaCount
                  ? t("tabMedia", { count: drawerMediaItems.length })
                  : lang === "en"
                    ? "Media"
                    : lang === "ko"
                      ? "사진"
                      : "Ảnh";
                const filesTabLabel = showFilesCount
                  ? t("tabFiles", { count: drawerFileItems.length })
                  : lang === "en"
                    ? "Files"
                    : lang === "ko"
                      ? "파일"
                      : "Tệp";
                const linksTabLabel = showLinksCount
                  ? t("tabLinks", { count: drawerLinkItems.length })
                  : lang === "en"
                    ? "Links"
                    : lang === "ko"
                      ? "링크"
                      : "Link";
                return (
                  <div
                    className="mb-2 flex gap-1 rounded-lg p-0.5"
                    style={{ background: "var(--bg-sidebar)" }}
                  >
                    <button
                      type="button"
                      onClick={() => setDetailsTab("media")}
                      className="flex flex-1 items-center justify-center gap-1 rounded-md py-1 text-[11.5px] font-medium transition"
                      style={{
                        background: detailsTab === "media" ? "var(--bg-panel-solid)" : "transparent",
                        color: detailsTab === "media" ? "var(--accent)" : "var(--text-secondary)",
                        boxShadow: detailsTab === "media" ? "0 1px 2px rgba(0,0,0,0.08)" : undefined,
                      }}
                    >
                      <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{mediaTabLabel}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailsTab("files")}
                      className="flex flex-1 items-center justify-center gap-1 rounded-md py-1 text-[11.5px] font-medium transition"
                      style={{
                        background: detailsTab === "files" ? "var(--bg-panel-solid)" : "transparent",
                        color: detailsTab === "files" ? "var(--accent)" : "var(--text-secondary)",
                        boxShadow: detailsTab === "files" ? "0 1px 2px rgba(0,0,0,0.08)" : undefined,
                      }}
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{filesTabLabel}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailsTab("links")}
                      className="flex flex-1 items-center justify-center gap-1 rounded-md py-1 text-[11.5px] font-medium transition"
                      style={{
                        background: detailsTab === "links" ? "var(--bg-panel-solid)" : "transparent",
                        color: detailsTab === "links" ? "var(--accent)" : "var(--text-secondary)",
                        boxShadow: detailsTab === "links" ? "0 1px 2px rgba(0,0,0,0.08)" : undefined,
                      }}
                    >
                      <Link2 className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{linksTabLabel}</span>
                    </button>
                  </div>
                );
              })()}

              <div className="mb-2 space-y-1.5">
                <div
                  className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs"
                  style={{
                    background: "var(--bg-panel-solid)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <Search className="h-3.5 w-3.5 shrink-0 opacity-60" />
                  <input
                    value={drawerMediaQuery}
                    onChange={(e) => setDrawerMediaQuery(e.target.value)}
                    placeholder={t("mediaStoreSearchPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                  />
                  {drawerMediaQuery && (
                    <button
                      type="button"
                      onClick={() => setDrawerMediaQuery("")}
                      className="rounded p-0.5 opacity-60 hover:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {drawerSenderOptions.length > 1 && (
                  <select
                    value={drawerSenderFilter}
                    onChange={(e) => setDrawerSenderFilter(e.target.value)}
                    className="w-full rounded-lg px-2 py-1 text-[11.5px] outline-none"
                    style={{
                      background: "var(--bg-panel-solid)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <option value="">{t("drawerSenderFilterAll")}</option>
                    {drawerSenderOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.name} ({opt.count})
                      </option>
                    ))}
                  </select>
                )}

                {detailsTab === "files" && (
                  <div className="flex items-center gap-1">
                    {(
                      [
                        ["all", "drawerFileFilterAll"],
                        ["doc", "drawerFileFilterDoc"],
                        ["archive", "drawerFileFilterArchive"],
                      ] as const
                    ).map(([id, labelKey]) => {
                      const active = drawerFileSubFilter === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setDrawerFileSubFilter(id)}
                          className="rounded-md px-2 py-0.5 text-[11px] font-medium transition"
                          style={{
                            background: active ? "var(--accent-soft)" : "var(--bg-panel-solid)",
                            color: active ? "var(--accent)" : "var(--text-secondary)",
                          }}
                        >
                          {t(labelKey)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {detailsTab === "media" ? (
                drawerMediaItems.length > 0 ? (
                  <div>
                  <div
                    className="grid gap-1.5"
                    style={{ gridTemplateColumns: "repeat(auto-fill, minmax(82px, 1fr))" }}
                  >
                    {drawerMediaItems.slice(0, drawerLimits.media).map((item) => {
                      const tLower = item.msg_type.toLowerCase();
                      const isVid =
                        tLower.includes("video") ||
                        tLower === "18" ||
                        tLower === "44" ||
                        /\.(mp4|mov|webm)(\?|$)/i.test(item.attachment_url || "");
                      const durLabel = isVid ? formatMediaDuration(item.duration_ms) : "";
                      return (
                        <button
                          key={item.msg_id}
                          type="button"
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setDrawerContextMenu({
                              x: Math.max(8, Math.min(e.clientX, window.innerWidth - 232)),
                              y: Math.max(8, Math.min(e.clientY, window.innerHeight - 230)),
                              item,
                              tab: "media",
                            });
                          }}
                          onClick={() => {
                            if (isVid && item.attachment_url) {
                              openLightboxForVideo(
                                item.attachment_url,
                                item.attachment_name || t("videoBadgeLabel"),
                                { threadId: item.thread_id, msgId: item.msg_id },
                              );
                            } else if (isVid) {
                              jumpToActiveThreadMsg(item.msg_id);
                            } else if (item.attachment_url) {
                              openLightboxForUrl(
                                item.attachment_url,
                                item.attachment_name || "Hình ảnh",
                                { threadId: item.thread_id, msgId: item.msg_id },
                              );
                            }
                          }}
                          title={isVid ? `Video: ${item.attachment_name || "Xem video"}` : item.attachment_name || "Hình ảnh"}
                          className="relative aspect-square overflow-hidden rounded-lg bg-black/25"
                        >
                          {isVid ? (
                            <div className="relative flex h-full w-full flex-col items-center justify-center gap-1 bg-slate-900/80 p-1 text-white">
                              {item.thumb_url && (
                                <RelayImage
                                  src={item.thumb_url}
                                  threadId={item.thread_id}
                                  msgId={item.msg_id}
                                  alt={item.attachment_name || "Video"}
                                  referrerPolicy="no-referrer"
                                  className="absolute inset-0 h-full w-full object-cover opacity-80"
                                  loading="lazy"
                                />
                              )}
                              <span className="relative z-10 flex h-8 w-8 items-center justify-center rounded-full bg-black/50">
                                <Play className="h-4 w-4 fill-white" />
                              </span>
                              {durLabel ? (
                                <span className="absolute bottom-1 right-1 z-10 rounded bg-black/70 px-1 py-0.5 text-[9.5px] font-semibold">
                                  {durLabel}
                                </span>
                              ) : (
                                <span className="relative z-10 max-w-full truncate text-[10px] opacity-85">
                                  {item.attachment_name || "Video"}
                                </span>
                              )}
                            </div>
                          ) : (
                            item.attachment_url && (
                              <RelayImage
                                src={item.attachment_url}
                                threadId={item.thread_id}
                                msgId={item.msg_id}
                                alt={item.attachment_name || "Media"}
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                                loading="lazy"
                              />
                            )
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {drawerMediaItems.length > drawerLimits.media && (
                    <button
                      type="button"
                      onClick={() =>
                        setDrawerLimits((p) => ({ ...p, media: p.media + 24 }))
                      }
                      className="hover-surface mt-2 w-full rounded-lg py-1.5 text-center text-xs font-medium transition"
                      style={{ color: "var(--accent)", background: "var(--bg-panel-solid)" }}
                    >
                      {t("drawerShowMoreBtn", {
                        count: drawerMediaItems.length - drawerLimits.media,
                      })}
                    </button>
                  )}
                  </div>
                ) : !currentMediaStoreEntry?.loading ? (
                  <div className="py-4 text-center text-xs opacity-60">
                    {drawerMediaQuery.trim() ? t("mediaStoreEmpty") : t("noMediaYet")}
                  </div>
                ) : null
              ) : detailsTab === "files" ? (
                drawerFileItems.length > 0 ? (
                <div className="space-y-1.5">
                  {drawerFileItems.slice(0, drawerLimits.files).map((item) => {
                    const drawerAction = classifyDrawerFileAction(item);
                    const normalizedUrl = normalizeMediaRequestUrl(item.attachment_url);
                    return (
                      <button
                        key={item.msg_id}
                        type="button"
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDrawerContextMenu({
                            x: Math.max(8, Math.min(e.clientX, window.innerWidth - 232)),
                            y: Math.max(8, Math.min(e.clientY, window.innerHeight - 230)),
                            item,
                            tab: "files",
                          });
                        }}
                        onClick={() => {
                          if (drawerAction === "open_external" && normalizedUrl) {
                            handleOpenExternalUrl(normalizedUrl);
                          } else if (drawerAction === "save_file" && normalizedUrl) {
                            handleSaveRemoteFile(
                              normalizedUrl,
                              item.attachment_name || "attachment",
                              { threadId: item.thread_id, msgId: item.msg_id },
                            );
                          } else {
                            jumpToActiveThreadMsg(item.msg_id);
                          }
                        }}
                        title={
                          drawerAction === "open_external"
                            ? t("openExternalBrowser")
                            : t("clickToDownloadFile")
                        }
                        className="hover-menu flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition"
                        style={{ background: "var(--bg-panel-solid)" }}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          {drawerAction === "open_external" ? (
                            <ExternalLink className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                          ) : (
                            <FileText className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                          )}
                          <span className="truncate">{item.attachment_name || item.text}</span>
                        </div>
                        {drawerAction === "open_external" ? (
                          <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-75" style={{ color: "var(--accent)" }} />
                        ) : (
                          <Download className="h-3.5 w-3.5 shrink-0 opacity-75" style={{ color: "var(--accent)" }} />
                        )}
                      </button>
                    );
                  })}
                  {drawerFileItems.length > drawerLimits.files && (
                    <button
                      type="button"
                      onClick={() =>
                        setDrawerLimits((p) => ({ ...p, files: p.files + 20 }))
                      }
                      className="hover-surface mt-1 w-full rounded-lg py-1.5 text-center text-xs font-medium transition"
                      style={{ color: "var(--accent)", background: "var(--bg-panel-solid)" }}
                    >
                      {t("drawerShowMoreBtn", {
                        count: drawerFileItems.length - drawerLimits.files,
                      })}
                    </button>
                  )}
                </div>
                ) : !currentMediaStoreEntry?.loading ? (
                  <div className="py-4 text-center text-xs opacity-60">
                    {drawerMediaQuery.trim() ? t("mediaStoreEmpty") : t("noFilesYet")}
                  </div>
                ) : null
              ) : drawerLinkItems.length > 0 ? (
                <div className="space-y-1.5">
                  {drawerLinkItems.slice(0, drawerLimits.links).map((item) => {
                    const url =
                      extractFirstUrl(item.text) ||
                      extractFirstUrl(item.attachment_url || "") ||
                      extractFirstUrl(item.attachment_name || "");
                    return (
                      <div
                        key={item.msg_id}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDrawerContextMenu({
                            x: Math.max(8, Math.min(e.clientX, window.innerWidth - 232)),
                            y: Math.max(8, Math.min(e.clientY, window.innerHeight - 230)),
                            item,
                            tab: "links",
                          });
                        }}
                        className="flex items-start justify-between gap-1.5 rounded-lg px-2 py-1.5 text-xs"
                        style={{ background: "var(--bg-panel-solid)" }}
                      >
                        <button
                          type="button"
                          onClick={() => jumpToActiveThreadMsg(item.msg_id)}
                          title={t("jumpToMsgTitle")}
                          className="min-w-0 flex-1 text-left transition hover:opacity-85"
                        >
                          <div className="truncate font-medium" style={{ color: "var(--accent)" }}>
                            {item.attachment_name || url || item.text}
                          </div>
                          <div className="truncate text-[11px] opacity-75">
                            {item.sender_name || t("msgFallbackLabel")} · {formatThreadTime(item.ts, lang)}
                          </div>
                        </button>
                        {url && (
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => {
                              e.preventDefault();
                              handleOpenExternalUrl(url);
                            }}
                            title={url}
                            className="hover-menu shrink-0 rounded p-1"
                            style={{ color: "var(--accent)" }}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    );
                  })}
                  {drawerLinkItems.length > drawerLimits.links && (
                    <button
                      type="button"
                      onClick={() =>
                        setDrawerLimits((p) => ({ ...p, links: p.links + 25 }))
                      }
                      className="hover-surface mt-1 w-full rounded-lg py-1.5 text-center text-xs font-medium transition"
                      style={{ color: "var(--accent)", background: "var(--bg-panel-solid)" }}
                    >
                      {t("drawerShowMoreBtn", {
                        count: drawerLinkItems.length - drawerLimits.links,
                      })}
                    </button>
                  )}
                </div>
              ) : !currentMediaStoreEntry?.loading ? (
                <div className="py-4 text-center text-xs opacity-60">
                  {drawerMediaQuery.trim() ? t("mediaStoreEmpty") : t("noLinksYet")}
                </div>
              ) : null}

              {(activeThread.kind === "group" || activeThread.kind === "cloud") &&
                currentMediaStoreEntry &&
                (currentMediaStoreEntry.loading || currentMediaStoreEntry.hasMore) && (
                  <button
                    type="button"
                    disabled={currentMediaStoreEntry.loading}
                    onClick={handleLoadMoreMediaStore}
                    className="hover-surface mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-center text-xs font-medium transition disabled:opacity-60"
                    style={{ color: "var(--accent)", background: "var(--bg-panel-solid)" }}
                  >
                    {currentMediaStoreEntry.loading ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>{t("mediaStoreLoading")}</span>
                      </>
                    ) : (
                      <span>{t("mediaStoreLoadMore")}</span>
                    )}
                  </button>
                )}

              {(activeThread.kind === "direct" ||
                (activeThread.kind === "cloud" &&
                  Boolean(currentMediaStoreEntry?.fetched) &&
                  !currentMediaStoreEntry?.loading &&
                  (currentMediaStoreEntry?.items.length ?? 0) === 0)) && (
                <div
                  className="mt-2.5 flex items-start gap-2 rounded-lg px-2.5 py-2 text-[11px] leading-relaxed"
                  style={{
                    background: "var(--bg-panel-solid)",
                    color: "var(--text-secondary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-80" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p>
                      {lang === "en"
                        ? "Media, files, and links reflect locally synced history. Scroll up in chat or use Phone Sync to load older messages."
                        : lang === "ko"
                          ? "사진, 파일 및 링크는 로컬에 동기화된 대화 기록을 기준으로 표시됩니다. 이전 메시지를 불러오려면 채팅에서 위로 스크롤하거나 휴대폰 동기화를 사용하세요."
                          : "Ảnh, tệp và liên kết hiển thị theo lịch sử đã đồng bộ trên máy này. Kéo lên trong cuộc trò chuyện hoặc dùng Đồng bộ điện thoại để tải thêm tin cũ."}
                    </p>
                    <button
                      type="button"
                      onClick={() => setPhoneSyncModalOpen(true)}
                      className="font-medium hover:underline"
                      style={{ color: "var(--accent)" }}
                    >
                      {lang === "en"
                        ? "Open Phone Sync"
                        : lang === "ko"
                          ? "휴대폰 동기화 열기"
                          : "Mở Đồng bộ từ điện thoại"}
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* 3. Group Board / Reminders (Collapsed by default) */}
            {(activeThread.kind === "group" || activeThread.kind === "direct") && (
              <Suspense fallback={null}>
                <GroupBoardPanel
                  threadId={activeThread.id}
                  threadKind={activeThread.kind}
                  isLocked={effectiveLocked}
                  currentUserId={myProfile?.uid ?? ""}
                  canCreateNote={
                    activeThread.kind === "group"
                      ? !activeThreadDetails?.settings?.lock_create_post || canManageActivePolls
                      : false
                  }
                  canCreatePoll={
                    activeThread.kind === "group"
                      ? !activeThreadDetails?.settings?.lock_create_poll || canManageActivePolls
                      : false
                  }
                  members={activeThreadDetails?.members ?? []}
                  threadMessages={messages}
                  refreshSignal={boardRefreshTick}
                  defaultOpen={false}
                  onOpenCreateReminder={() => setCreateReminderOpen(true)}
                  onOpenCreatePoll={
                    activeThread.kind === "group" ? () => setCreatePollOpen(true) : undefined
                  }
                  onJumpToMsg={(msgId) => {
                    const tid = activeThread.id;
                    setDismissedPinBannerByThread((prev) => {
                      if (!prev[tid]) return prev;
                      const next = { ...prev };
                      delete next[tid];
                      return next;
                    });
                    jumpToActiveThreadMsg(msgId);
                  }}
                  onOpenProfile={(uid) => pushDrawerProfile(uid)}
                />
              </Suspense>
            )}

            {/* 4. Group Members Accordion (Collapsed by default) */}
            {activeThread.kind === "group" && (
              <section
                data-testid="drawer-members-section"
                className="overflow-hidden rounded-xl"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-1 px-2.5 py-2">
                  <button
                    type="button"
                    data-testid="drawer-members-toggle"
                    aria-expanded={membersSectionExpanded}
                    onClick={() => setDrawerMembersOpen((v) => !v)}
                    className="hover-menu -my-1 -ml-1 flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg px-1 py-1 text-left transition"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Users className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                      <span className="truncate text-[12.5px] font-semibold">
                        {t("membersTitle", {
                          count:
                            activeThreadDetails?.total_members ??
                            activeThreadDetails?.members.length ??
                            "...",
                        })}
                      </span>
                      {(() => {
                        let tezaCnt = 0;
                        let tezaLanCnt = 0;
                        for (const m of activeThreadDetails?.members ?? []) {
                          const st = getTezaPeerStatus(m.id);
                          if (st) {
                            tezaCnt += 1;
                            if (st.mode === "lan_online") tezaLanCnt += 1;
                          }
                        }
                        if (tezaCnt <= 0) return null;
                        return (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-semibold"
                            style={
                              tezaLanCnt > 0
                                ? {
                                    background: "rgba(16, 185, 129, 0.14)",
                                    color: "var(--status-success-text)",
                                  }
                                : {
                                    background: "rgba(14, 165, 233, 0.14)",
                                    color: "var(--status-info-text)",
                                  }
                            }
                          >
                            {t("tezaMembersSummary", { count: tezaCnt })}
                          </span>
                        );
                      })()}
                    </span>
                    {membersSectionExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddMembersOpen(true)}
                    title={t("addGroupMembersTitle")}
                    className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    <UserPlus className="h-3 w-3" />
                    <span>{t("add")}</span>
                  </button>
                </div>

                {membersSectionExpanded && (
                  <div
                    className="border-t px-2.5 py-2.5"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    {kickTarget && kickTarget.groupId === activeThread.id && (
                      <div
                        className="mb-2 rounded-xl p-2.5 text-xs"
                        style={{
                          background: "var(--danger-bg)",
                          border: "1px solid rgba(244, 63, 94, 0.35)",
                        }}
                      >
                        <div className="font-medium leading-snug" style={{ color: "var(--danger-text)" }}>
                          {t("groupKickConfirmDesc", { name: kickTarget.member.name })}
                        </div>
                        <label
                          className="mt-2 flex cursor-pointer items-center gap-2 text-[11.5px] select-none"
                          style={{ color: "var(--text-primary)" }}
                        >
                          <input
                            type="checkbox"
                            data-testid="kick-block-rejoin-checkbox"
                            checked={kickBlockRejoin}
                            disabled={kickBusy}
                            onChange={(e) => setKickBlockRejoin(e.target.checked)}
                            className="h-3.5 w-3.5 rounded accent-rose-600"
                          />
                          <span>
                            {lang === "en"
                              ? "Block from rejoining group"
                              : lang === "ko"
                                ? "그룹 재참여 차단"
                                : "Chặn tham gia lại nhóm"}
                          </span>
                        </label>
                        {kickError && (
                          <div
                            className="mt-1.5 text-[11px] leading-snug"
                            style={{ color: "var(--danger-text)" }}
                          >
                            {kickError}
                          </div>
                        )}
                        <div className="mt-2 flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={kickBusy}
                            onClick={() => {
                              setKickTarget(null);
                              setKickBlockRejoin(false);
                              setKickError(null);
                            }}
                            className="hover-menu rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition disabled:opacity-50"
                            style={{ background: "var(--bg-panel-solid)", color: "var(--text-primary)" }}
                          >
                            {t("socialCancelBtn")}
                          </button>
                          <button
                            type="button"
                            disabled={kickBusy}
                            onClick={() => void handleConfirmKickMember()}
                            className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11.5px] font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
                          >
                            {t("socialConfirmActionBtn")}
                          </button>
                        </div>
                      </div>
                    )}
                    {detailsLoading && !activeThreadDetails ? (
                      <div className="text-[12.5px] opacity-60">{t("loadingMembers")}</div>
                    ) : activeThreadDetails && activeThreadDetails.members.length > 0 ? (
                      (() => {
                        const myUid = myProfile?.uid?.trim() || "";
                        const groupCreatorId = activeThreadDetails.creator_id?.trim() || "";
                        const groupAdminIds = activeThreadDetails.admin_ids ?? [];
                        const groupPerms = computeGroupPermissions(
                          myUid,
                          groupCreatorId,
                          groupAdminIds,
                          activeThreadDetails.settings ?? null,
                        );
                        const mq = drawerMemberQuery.trim();
                        const shownMembers = mq
                          ? activeThreadDetails.members
                              .map((mem) => ({
                                mem,
                                score: scoreSearchMatch(`${mem.name}\n${mem.id}`, mq),
                              }))
                              .filter((x) => x.score > 0)
                              .sort((a, b) => b.score - a.score)
                              .map((x) => x.mem)
                          : activeThreadDetails.members;
                        return (
                          <div>
                            {activeThreadDetails.members.length > 4 && (
                              <div
                                className="mb-2 flex items-center gap-1.5 rounded-lg px-2 py-1"
                                style={{
                                  background: "var(--bg-panel-solid)",
                                  border: "1px solid var(--border-subtle)",
                                }}
                              >
                                <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
                                <input
                                  value={drawerMemberQuery}
                                  onChange={(e) => setDrawerMemberQuery(e.target.value)}
                                  placeholder={t("drawerSearchMembersPlaceholder")}
                                  className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                                />
                                {drawerMemberQuery && (
                                  <button
                                    type="button"
                                    onClick={() => setDrawerMemberQuery("")}
                                    title={t("clearSearchTitle")}
                                    className="rounded p-0.5 opacity-70 hover:opacity-100"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            )}
                            <div className="max-h-64 space-y-1 overflow-y-auto">
                              {shownMembers.map((mem) => {
                                const canPromote = canPromoteMember(
                                  groupPerms,
                                  mem.id,
                                  myUid,
                                  groupCreatorId,
                                  groupAdminIds,
                                );
                                const canDemote = canDemoteMember(
                                  groupPerms,
                                  mem.id,
                                  myUid,
                                  groupCreatorId,
                                  groupAdminIds,
                                );
                                const canKick = canKickMember(
                                  groupPerms,
                                  mem.id,
                                  myUid,
                                  groupCreatorId,
                                  groupAdminIds,
                                );
                                const isRowDeputyBusy = deputyBusyUid === mem.id;
                                return (
                                  <div
                                    key={mem.id}
                                    className="hover-menu flex w-full items-center gap-1 rounded-lg px-1.5 py-1 transition"
                                  >
                                    <button
                                      type="button"
                                      data-testid={`drawer-member-${mem.id}`}
                                      onClick={() => pushDrawerProfile(mem.id)}
                                      title={t("lookupProfile")}
                                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                    >
                                      <ThreadAvatar
                                        avatar={mem.avatar}
                                        title={mem.name}
                                        kind="direct"
                                        size="sm"
                                        userId={mem.id}
                                      />
                                      <div className="min-w-0 flex-1">
                                        <div className="truncate text-[13px] font-medium">
                                          {mem.name}
                                        </div>
                                        {mem.role && mem.role !== "Thành viên" && (
                                          <div className="text-[11.5px]" style={{ color: "var(--accent)" }}>
                                            {mem.role}
                                          </div>
                                        )}
                                      </div>
                                    </button>
                                    {canPromote && (
                                      <button
                                        type="button"
                                        disabled={Boolean(deputyBusyUid) || kickBusy || effectiveLocked}
                                        onClick={() => void handleToggleGroupDeputy(activeThread.id, mem, true)}
                                        title={t("groupPromoteDeputyTitle")}
                                        aria-label={t("groupPromoteDeputyTitle")}
                                        className="hover-menu shrink-0 rounded-md p-1.5 transition disabled:opacity-50"
                                        style={{ color: "var(--accent)" }}
                                      >
                                        {isRowDeputyBusy ? (
                                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                          <ShieldPlus className="h-3.5 w-3.5" />
                                        )}
                                      </button>
                                    )}
                                    {canDemote && (
                                      <button
                                        type="button"
                                        disabled={Boolean(deputyBusyUid) || kickBusy || effectiveLocked}
                                        onClick={() => void handleToggleGroupDeputy(activeThread.id, mem, false)}
                                        title={t("groupDemoteDeputyTitle")}
                                        aria-label={t("groupDemoteDeputyTitle")}
                                        className="hover-menu shrink-0 rounded-md p-1.5 transition disabled:opacity-50"
                                        style={{ color: "var(--text-secondary)" }}
                                      >
                                        {isRowDeputyBusy ? (
                                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                          <ShieldMinus className="h-3.5 w-3.5" />
                                        )}
                                      </button>
                                    )}
                                    {canKick && (
                                      <button
                                        type="button"
                                        disabled={kickBusy || isRowDeputyBusy || effectiveLocked}
                                        onClick={() => {
                                          setKickError(null);
                                          setKickBlockRejoin(false);
                                          setKickTarget({ groupId: activeThread.id, member: mem });
                                        }}
                                        title={t("groupKickMemberTitle")}
                                        aria-label={t("groupKickMemberTitle")}
                                        className="shrink-0 rounded-md p-1.5 text-rose-500 transition hover:bg-rose-500/15 disabled:opacity-50"
                                      >
                                        <UserMinus className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })()
                    ) : (
                      <div className="text-[12.5px] opacity-60">{t("noMembersList")}</div>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* 5. Settings & Group Admin Accordion (TTL + GroupAdminPanel + Mini Apps) */}
            {activeThread.kind !== "cloud" && (
              <section
                data-testid="drawer-settings-section"
                className="overflow-hidden rounded-xl"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <button
                  type="button"
                  data-testid="drawer-settings-toggle"
                  aria-expanded={drawerSettingsOpen}
                  onClick={() => setDrawerSettingsOpen((v) => !v)}
                  className="hover-menu flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <SlidersHorizontal
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: "var(--accent)" }}
                    />
                    <span className="truncate text-[12.5px] font-semibold">
                      {activeThread.kind === "group"
                        ? t("drawerSettingsAdminTitle")
                        : t("drawerSettingsDirectTitle")}
                    </span>
                    {(activeThread.ttl_ms ?? 0) > 0 && (
                      <span
                        className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none"
                        style={{
                          background: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                      >
                        <Timer className="h-2.5 w-2.5" />
                        <span>{formatTtlLabel(activeThread.ttl_ms ?? 0, lang)}</span>
                      </span>
                    )}
                    {pendingMiniAppsCount > 0 && (
                      <span
                        className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none"
                        style={{
                          background: "rgba(245, 158, 11, 0.22)",
                          color: "var(--status-warn-text)",
                        }}
                      >
                        {pendingMiniAppsCount}
                      </span>
                    )}
                  </span>
                  {drawerSettingsOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
                  )}
                </button>

                {drawerSettingsOpen && (
                  <div
                    className="space-y-3 border-t p-2.5"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <div
                      ref={drawerTtlSectionRef}
                      data-testid="drawer-ttl-section"
                      className="rounded-xl p-2.5 transition"
                      style={{
                        background: "var(--bg-panel-solid)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold">
                          <Timer
                            className="h-3.5 w-3.5 shrink-0"
                            style={{
                              color:
                                (activeThread.ttl_ms ?? 0) > 0
                                  ? "var(--accent)"
                                  : "var(--text-secondary)",
                            }}
                          />
                          <span className="truncate">{t("ttlSectionTitle")}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {threadTtlSavingId === activeThread.id && (
                            <Loader2
                              className="h-3.5 w-3.5 animate-spin"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                          <select
                            data-testid="drawer-ttl-select"
                            aria-label={t("ttlSectionTitle")}
                            value={activeThread.ttl_ms ?? 0}
                            disabled={threadTtlSavingId === activeThread.id || effectiveLocked}
                            onChange={(e) => {
                              const nextMs = Number(e.target.value) || 0;
                              void handleSetThreadTtl(activeThread.id, nextMs);
                            }}
                            className="rounded-lg px-2 py-1 text-xs font-medium outline-none disabled:opacity-50"
                            style={{
                              background: "var(--bg-surface)",
                              border: "1px solid var(--border-subtle)",
                              color:
                                (activeThread.ttl_ms ?? 0) > 0
                                  ? "var(--accent)"
                                  : "var(--text-primary)",
                            }}
                          >
                            {TTL_PRESETS.map((preset) => (
                              <option key={preset} value={preset}>
                                {preset === 0 ? t("ttlOff") : formatTtlLabel(preset, lang)}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <p
                        className="mt-1.5 text-[11px] leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("ttlSectionDesc")}
                      </p>
                    </div>

                    <div
                      data-testid="drawer-recalled-display-section"
                      className="rounded-xl p-2.5 transition"
                      style={{
                        background: "var(--bg-panel-solid)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold">
                          <RotateCcw
                            className="h-3.5 w-3.5 shrink-0"
                            style={{
                              color:
                                recalledDisplayMode !== "show"
                                  ? "var(--accent)"
                                  : "var(--text-secondary)",
                            }}
                          />
                          <span className="truncate">{t("recalledDisplayModeTitle")}</span>
                        </div>
                        {recalledCountInActiveChat > 0 && (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {t("recalledCountInChatBadge", {
                              count: recalledCountInActiveChat,
                            })}
                          </span>
                        )}
                      </div>
                      <div className="mt-2 grid grid-cols-3 gap-1">
                        {RECALLED_DISPLAY_MODES.map((modeOpt) => {
                          const active = recalledDisplayMode === modeOpt;
                          const label =
                            modeOpt === "show"
                              ? t("recalledDisplayModeShow")
                              : modeOpt === "mask"
                                ? t("recalledDisplayModeMask")
                                : t("recalledDisplayModeHide");
                          return (
                            <button
                              key={modeOpt}
                              type="button"
                              disabled={effectiveLocked}
                              onClick={() => handleRecalledDisplayModeChange(modeOpt)}
                              className="rounded-lg px-1.5 py-1 text-[11px] font-semibold transition disabled:opacity-50"
                              style={{
                                background: active ? "var(--accent)" : "var(--bg-surface)",
                                color: active
                                  ? "var(--text-on-accent)"
                                  : "var(--text-primary)",
                                border: `1px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                              }}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                      <p
                        className="mt-1.5 text-[11px] leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {recalledDisplayMode === "show"
                          ? t("recalledDisplayModeShowDesc")
                          : recalledDisplayMode === "mask"
                            ? t("recalledDisplayModeMaskDesc")
                            : t("recalledDisplayModeHideDesc")}
                      </p>
                    </div>

                    {activeThread.kind === "group" && activeThreadDetails && (() => {
                      const drawerPerms = computeGroupPermissions(
                        myProfile?.uid?.trim() || "",
                        activeThreadDetails.creator_id?.trim() || "",
                        activeThreadDetails.admin_ids ?? [],
                        activeThreadDetails.settings ?? null,
                      );
                      return (
                        <Suspense fallback={null}>
                          <GroupAdminPanel
                            groupId={activeThread.id}
                            groupTitle={activeThread.title}
                            isLocked={effectiveLocked}
                            canEditInfo={drawerPerms.canEditInfo}
                            isLeaderOrDeputy={drawerPerms.isLeaderOrDeputy}
                            settings={activeThreadDetails.settings ?? null}
                            onRenameGroup={handleRenameGroup}
                            onChangeAvatar={handleChangeGroupAvatar}
                            onUpdateSettings={handleUpdateGroupSettings}
                            onLoadPendingMembers={handleLoadPendingMembers}
                            onReviewPendingMembers={handleReviewPendingMembers}
                            onGetLinkDetail={handleGetGroupLinkDetail}
                            onEnableLink={handleEnableGroupLink}
                            onDisableLink={handleDisableGroupLink}
                            onCopyLink={copyTextReliable}
                            labels={groupAdminLabels}
                            miniAppOverview={
                              groupMiniAppOverview?.group_id === activeThread.id
                                ? groupMiniAppOverview
                                : null
                            }
                            miniAppsLoading={groupMiniAppsLoading}
                            onRefreshMiniApps={refreshGroupMiniApps}
                            onOpenGroupMiniApp={(gid, binding) =>
                              void openMiniAppWithPermissionCheck({
                                appId: binding.app_id,
                                mode: "side-panel",
                                groupId: gid,
                                manifestHint: binding.manifest,
                                sha256Hint: binding.sha256,
                              })
                            }
                            onPreviewGroupMiniApp={(gid, binding) =>
                              void launchMiniAppSessionNow({
                                appId: binding.app_id,
                                mode: "side-panel",
                                groupId: gid,
                                sandboxPreview: true,
                              })
                            }
                            onSetMiniAppDriver={handleSetGroupMiniAppDriver}
                            onPickSharedFolder={() =>
                              bridge.aiPickAllowedRootDir(t("groupMiniAppPickSharedFolderTitle"))
                            }
                            onSubmitGroupMiniAppLocal={handleSubmitGroupMiniAppLocal}
                            onInstallBuiltinOvertime={(gid) =>
                              handleInstallGroupBuiltinMiniApp(gid, "vn.teza.overtime-register")
                            }
                            onInstallBuiltinBulletin={(gid) =>
                              handleInstallGroupBuiltinMiniApp(gid, "vn.teza.bulletin-board")
                            }
                            onReviewGroupMiniApp={handleReviewGroupMiniApp}
                            onRemoveGroupMiniApp={handleRemoveGroupMiniApp}
                            onQuickBuildMiniAppWithAi={(gid, title) =>
                              handleQuickBuildMiniAppWithAi(gid, title)
                            }
                            onForkGroupMiniAppWithAi={(gid, title, binding) =>
                              handleForkMiniAppWithAi({
                                appId: binding.app_id,
                                name: binding.manifest.name,
                                groupId: gid,
                                groupTitle: title,
                                version: binding.version,
                              })
                            }
                            onQuickBuildMiniAppFromTemplate={(gid, title) =>
                              setMiniAppQuickBuilderCtx({
                                open: true,
                                groupId: gid,
                                groupTitle: title,
                              })
                            }
                            onPostHubChallengeToGroup={handlePostHubChallengeToGroup}
                            isCreator={drawerPerms.isCreator}
                            currentUserId={myProfile?.uid ?? ""}
                            members={activeThreadDetails.members}
                            onTransferOwner={handleTransferGroupOwner}
                            onDisperseGroup={handleDisperseGroup}
                            onLoadBlockedMembers={handleLoadGroupBlockedMembers}
                            onUnblockGroupMember={handleUnblockGroupMember}
                          />
                        </Suspense>
                      );
                    })()}
                  </div>
                )}
              </section>
            )}

            {/* 6. Destructive & Relationship Actions (Scrolled to bottom — never steals viewport height) */}
            {activeThread.kind !== "cloud" && (
              <div
                className="space-y-2 pt-3"
                style={{ borderTop: "1px solid var(--border-subtle)" }}
              >
                {activeThread.kind === "direct" && (
                  <button
                    type="button"
                    onClick={() => pushDrawerProfile(activeThread.id)}
                    className="hover-menu flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition"
                    style={{
                      background: "var(--bg-surface)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <Shield className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="truncate">{t("dmManageRelationshipBtn")}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleOpenDeleteThreadDialog(activeThread)}
                  className="flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition hover:opacity-90"
                  style={{
                    background: "var(--danger-bg)",
                    color: "var(--danger-text)",
                    border: "1px solid rgba(244, 63, 94, 0.3)",
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{t("deleteThreadHistoryMenu")}</span>
                </button>
                {activeThread.kind === "group" && (
                  <button
                    type="button"
                    onClick={() => handleOpenLeaveGroupDialog(activeThread)}
                    className="flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition hover:opacity-90"
                    style={{
                      background: "var(--danger-bg)",
                      color: "var(--danger-text)",
                      border: "1px solid rgba(244, 63, 94, 0.3)",
                    }}
                  >
                    <LogOut className="h-3.5 w-3.5 shrink-0" />
                    <span>{t("groupLeaveBtn")}</span>
                  </button>
                )}
              </div>
            )}
          </div>
            </>
          )}
        </aside>
        </>
        );
      })()}
        </>
      )}

      {threadMenu && (() => {
        const clampedTop =
          threadMenuTop !== null
            ? threadMenuTop
            : Math.max(8, Math.min(threadMenu.y, window.innerHeight - 260));
        const clampedMaxHeight = Math.max(160, window.innerHeight - clampedTop - 8);
        return (
        <div
          ref={threadMenuRef}
          className="teza-anim-pop fixed z-50 w-56 overflow-y-auto rounded-xl py-1 shadow-2xl"
          style={{
            left: Math.max(8, Math.min(threadMenu.x, window.innerWidth - 232)),
            top: clampedTop,
            maxHeight: clampedMaxHeight,
            background: "var(--bg-panel-solid)",
            border: "1px solid var(--border-subtle)",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {isTauri() && (
            <>
              <button
                type="button"
                data-testid="thread-menu-open-popout-btn"
                onClick={() => {
                  const target = threadMenu.thread;
                  setThreadMenu(null);
                  handleOpenChatPopout(target);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
              >
                <ExternalLink className="h-3.5 w-3.5" /> {t("openInNewWindow")}
              </button>
              <div className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />
            </>
          )}
          <button
            type="button"
            onClick={() => {
              void handleTogglePin(threadMenu.thread);
              setThreadMenu(null);
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
          >
            {threadMenu.thread.is_pinned ? (
              <>
                <PinOff className="h-3.5 w-3.5" /> {t("unpinThread")}
              </>
            ) : (
              <>
                <Pin className="h-3.5 w-3.5" /> {t("pinThread")}
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              void (threadMenu.thread.unread_count > 0
                ? handleMarkRead(threadMenu.thread)
                : handleMarkUnread(threadMenu.thread));
              setThreadMenu(null);
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
          >
            {threadMenu.thread.unread_count > 0 ? (
              <>
                <CheckCheck className="h-3.5 w-3.5" /> {t("markAsRead")}
              </>
            ) : (
              <>
                <MessageSquare className="h-3.5 w-3.5" /> {t("markAsUnread")}
              </>
            )}
          </button>
          {threadMenu.thread.kind !== "cloud" && (
            <>
              {isThreadCurrentlyMuted(threadMenu.thread, muteTickNow) ? (
                <button
                  type="button"
                  onClick={() => {
                    void handleToggleMute(threadMenu.thread);
                    setThreadMenu(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                >
                  <Bell className="h-3.5 w-3.5" />
                  <span>
                    {formatMuteUntil(threadMenu.thread.muted_until_ts)
                      ? t("unmuteUntil", { time: formatMuteUntil(threadMenu.thread.muted_until_ts) ?? "" })
                      : t("unmuteThread")}
                  </span>
                </button>
              ) : (
                <div className="px-3 py-1.5">
                  <div
                    className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <BellOff className="h-3.5 w-3.5" />
                    <span>{t("muteTitle")}</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {[
                      { label: "1h", secs: 3600 },
                      { label: "4h", secs: 14400 },
                      { label: "8h", secs: 28800 },
                      { label: "24h", secs: 86400 },
                      { label: t("muteForever"), secs: undefined },
                    ].map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => {
                          void handleToggleMute(threadMenu.thread, opt.secs);
                          setThreadMenu(null);
                        }}
                        className="hover-menu rounded-md px-2 py-1 text-[11px] font-medium transition"
                        style={{
                          background: "var(--bg-surface)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />
              {!threadMenu.thread.is_archived && !threadMenu.thread.is_hidden && (
                <button
                  type="button"
                  onClick={() => {
                    void handleToggleLowPriority(
                      threadMenu.thread,
                      !threadMenu.thread.is_low_priority,
                    );
                    setThreadMenu(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                >
                  {threadMenu.thread.is_low_priority ? (
                    <>
                      <ArrowUpCircle className="h-3.5 w-3.5" /> {t("moveToPriorityThread")}
                    </>
                  ) : (
                    <>
                      <ArrowDownCircle className="h-3.5 w-3.5" /> {t("moveToLowPriorityThread")}
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const target = threadMenu.thread;
                  setThreadMenu(null);
                  handleRequestHideThread(target);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
              >
                {threadMenu.thread.is_hidden ? (
                  <>
                    <Eye className="h-3.5 w-3.5" /> {t("unhideThread")}
                  </>
                ) : (
                  <>
                    <EyeOff className="h-3.5 w-3.5" /> {t("hideThread")}
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleToggleArchive(threadMenu.thread, !threadMenu.thread.is_archived);
                  setThreadMenu(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
              >
                {threadMenu.thread.is_archived ? (
                  <>
                    <ArchiveRestore className="h-3.5 w-3.5" /> {t("unarchiveThread")}
                  </>
                ) : (
                  <>
                    <Archive className="h-3.5 w-3.5" /> {t("archiveThread")}
                  </>
                )}
              </button>
            </>
          )}
          {threadMenu.thread.kind !== "cloud" && (
            <div>
              <button
                type="button"
                data-testid="thread-menu-ttl-toggle"
                onClick={(e) => {
                  e.stopPropagation();
                  setThreadMenuTtlExpanded((v) => !v);
                }}
                className="hover-menu flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13.5px]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Timer
                    className="h-3.5 w-3.5 shrink-0"
                    style={{
                      color:
                        (threadMenu.thread.ttl_ms ?? 0) > 0
                          ? "var(--accent)"
                          : undefined,
                    }}
                  />
                  <span className="truncate">{t("ttlContextMenuLabel")}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <span
                    className="rounded px-1.5 py-0.5 text-[10.5px] font-semibold"
                    style={{
                      background:
                        (threadMenu.thread.ttl_ms ?? 0) > 0
                          ? "var(--accent-soft)"
                          : "var(--bg-surface)",
                      color:
                        (threadMenu.thread.ttl_ms ?? 0) > 0
                          ? "var(--accent)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {formatTtlLabel(threadMenu.thread.ttl_ms ?? 0, lang, true)}
                  </span>
                  {threadMenuTtlExpanded ? (
                    <ChevronUp className="h-3.5 w-3.5 opacity-70" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                  )}
                </span>
              </button>
              {threadMenuTtlExpanded && (
                <div className="flex flex-wrap gap-1 px-3 pb-2 pt-0.5">
                  {TTL_PRESETS.map((preset) => {
                    const currentTtl = threadMenu.thread.ttl_ms ?? 0;
                    const isSelected = currentTtl === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        data-testid={`thread-menu-ttl-${preset}`}
                        disabled={threadTtlSavingId === threadMenu.thread.id}
                        onClick={() => {
                          const targetId = threadMenu.thread.id;
                          setThreadMenu(null);
                          void handleSetThreadTtl(targetId, preset);
                        }}
                        className="hover-menu inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition disabled:opacity-50"
                        style={{
                          background: isSelected ? "var(--accent)" : "var(--bg-surface)",
                          color: isSelected ? "var(--text-on-accent)" : "var(--text-primary)",
                        }}
                      >
                        {isSelected && <Check className="h-3 w-3 shrink-0" />}
                        <span>{formatTtlLabel(preset, lang, true)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          <div className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />
          {customFolders.length > 3 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setThreadMenuFoldersExpanded((v) => !v);
              }}
              className="hover-menu flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[13px]"
              style={{ color: "var(--text-secondary)" }}
            >
              <span>{t("addToFolderCount", { count: customFolders.length })}</span>
              {threadMenuFoldersExpanded ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              )}
            </button>
          )}
          {(customFolders.length <= 3 || threadMenuFoldersExpanded) &&
            customFolders.map((cf) => {
              const added = cf.thread_ids.includes(threadMenu.thread.id);
              return (
                <button
                  key={cf.id}
                  type="button"
                  onClick={() => {
                    void handleToggleThreadInFolder(cf, threadMenu.thread.id);
                    setThreadMenu(null);
                  }}
                  className="hover-menu flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[13px]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {renderFolderIcon(cf.icon, "h-3.5 w-3.5 shrink-0")}
                    <span className="truncate">{cf.name}</span>
                  </span>
                  {added && <Check className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />}
                </button>
              );
            })}
          <button
            type="button"
            onClick={() => {
              setEditingFolder(null);
              setFolderModalOpen(true);
              setThreadMenu(null);
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13px]"
            style={{ color: "var(--accent)" }}
          >
            <FolderPlus className="h-3.5 w-3.5" /> {t("manageFoldersEllipsis")}
          </button>
          {threadMenu.thread.kind !== "cloud" && (
            <>
              <div className="my-1 h-px" style={{ background: "var(--border-subtle)" }} />
              <button
                type="button"
                onClick={() => {
                  const target = threadMenu.thread;
                  setThreadMenu(null);
                  handleOpenDeleteThreadDialog(target);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                style={{ color: "var(--danger-text)" }}
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" /> {t("deleteThreadHistoryMenu")}
              </button>
              {threadMenu.thread.kind === "group" && (
                <button
                  type="button"
                  onClick={() => {
                    const target = threadMenu.thread;
                    setThreadMenu(null);
                    handleOpenLeaveGroupDialog(target);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
                  style={{ color: "var(--danger-text)" }}
                >
                  <LogOut className="h-3.5 w-3.5 shrink-0" /> {t("groupLeaveBtn")}
                </button>
              )}
            </>
          )}
        </div>
        );
      })()}

      {folderMenu && (
        <div
          ref={folderMenuRef}
          className="teza-anim-pop fixed z-50 w-52 overflow-y-auto rounded-xl py-1 shadow-2xl"
          style={{
            left: Math.max(8, Math.min(folderMenu.x, window.innerWidth - 220)),
            top: Math.max(8, Math.min(folderMenu.y, window.innerHeight - 150)),
            maxHeight: Math.max(120, window.innerHeight - 16),
            background: "var(--bg-panel-solid)",
            border: "1px solid var(--border-subtle)",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              void handleMarkFolderRead(`custom:${folderMenu.folder.id}`);
              setFolderMenu(null);
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
          >
            <CheckCheck className="h-3.5 w-3.5" /> {t("markFolderAllRead")}
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingFolder(folderMenu.folder);
              setFolderModalOpen(true);
              setFolderMenu(null);
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
          >
            <FolderPlus className="h-3.5 w-3.5" /> {t("editFolder")}
          </button>
          {folderMenuConfirmDelete ? (
            <div className="flex items-center justify-between gap-1.5 px-3 py-1.5">
              <button
                type="button"
                onClick={() => {
                  const fid = folderMenu.folder.id;
                  setFolderMenu(null);
                  setFolderMenuConfirmDelete(false);
                  void bridge.deleteChatFolder(fid).then((list) => {
                    setCustomFolders(list);
                    if (folder === `custom:${fid}`) setFolder("priority");
                  });
                }}
                className="flex-1 rounded-lg bg-rose-600 px-2.5 py-1 text-center text-xs font-semibold text-white transition hover:bg-rose-500"
              >
                {t("deleteFolder")}?
              </button>
              <button
                type="button"
                onClick={() => setFolderMenuConfirmDelete(false)}
                className="hover-menu rounded-lg px-2 py-1 text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("cancel")}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setFolderMenuConfirmDelete(true)}
              className="hover-menu flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px]"
              style={{ color: "var(--danger-text)" }}
            >
              <Trash2 className="h-3.5 w-3.5" /> {t("deleteFolder")}
            </button>
          )}
        </div>
      )}

      {utilityModals}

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
              setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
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

      {activeThread && sendContactCardOpen && (
        <Suspense fallback={null}>
          <SendContactCardModal
            open={sendContactCardOpen}
            isLocked={effectiveLocked}
            threadTitle={activeThread.title}
            candidates={contactCardCandidates}
            onClose={() => setSendContactCardOpen(false)}
            onSubmit={async (contact, phoneNumber) => {
              const msg = await bridge.sendContactCard(activeThread.id, {
                userId: contact.userId,
                displayName: contact.displayName,
                avatar: contact.avatar,
                phoneNumber,
              });
              setMessages((prev) => upsertMsg(prev, msg));
              setThreads((prev) => bumpThreadList(prev, msg, false));
              setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
            }}
          />
        </Suspense>
      )}

      {activeThread && activeThread.kind === "group" && createPollOpen && (
        <Suspense fallback={null}>
          <CreatePollModal
            open={createPollOpen}
            isLocked={effectiveLocked}
            groupTitle={activeThread.title}
            onClose={() => setCreatePollOpen(false)}
            onSubmit={async (payload) => {
              const msg = await bridge.createPoll(
                activeThread.id,
                payload.question,
                payload.options,
                payload.expiredTimeMs,
                payload.allowMulti,
                payload.allowAddOption,
                payload.isAnonymous,
              );
              setMessages((prev) => upsertMsg(prev, msg));
              setThreads((prev) => bumpThreadList(prev, msg, false));
              setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
            }}
          />
        </Suspense>
      )}

      {(forwardMessages.length > 0 || forwardCaptureAttachment !== null) && (
        <Suspense fallback={null}>
          <ForwardModal
            messages={forwardMessages}
            captureAttachment={forwardCaptureAttachment}
            threads={nonHiddenThreads}
            isLocked={effectiveLocked}
            onClose={() => {
              setForwardMessages([]);
              setForwardCaptureAttachment(null);
            }}
            onSendAttachmentTo={async (targetThreadIds, attachment, caption) => {
              try {
                let sentCount = 0;
                let lastErr: unknown = null;
                for (const targetThreadId of targetThreadIds) {
                  try {
                    const sent = await handleSendAttachmentRef.current(attachment, caption, {
                      threadId: targetThreadId,
                    });
                    if (sent) {
                      sentCount += 1;
                    }
                  } catch (err) {
                    lastErr = err;
                  }
                }
                if (sentCount === 0) {
                  throw lastErr ?? new Error("Gửi ảnh chụp màn hình thất bại");
                }
                showSocialNotice(
                  tRef.current("forwardSuccessToast", { count: sentCount }),
                  "success",
                );
                if (lastErr && sentCount < targetThreadIds.length) {
                  showError(lastErr);
                }
                return true;
              } catch (err) {
                showError(err);
                return false;
              }
            }}
            onForwardTo={async (targetThreadIds, msgs) => {
              try {
                let forwardedCount = 0;
                const succeededTargets = new Set<string>();
                let refreshedActive = false;
                let lastForwardErr: unknown = null;
                if (targetThreadIds.length > 1) {
                  for (const msg of msgs) {
                    if (msg.is_recalled) continue;
                    const srcTid = msg.thread_id || selectedIdRef.current || selectedId || "";
                    const batchSucceededTids = new Set<string>();
                    try {
                      const batchSent = await bridge.forwardMessageBatch(
                        srcTid,
                        msg.msg_id,
                        targetThreadIds,
                      );
                      for (const sent of batchSent) {
                        batchSucceededTids.add(sent.thread_id);
                        succeededTargets.add(sent.thread_id);
                        forwardedCount += 1;
                        setThreads((prev) => bumpThreadList(prev, sent, false));
                        if (sent.thread_id === selectedIdRef.current) {
                          setMessages((prev) => upsertMsg(prev, sent));
                          refreshedActive = true;
                        }
                      }
                    } catch (err) {
                      lastForwardErr = err;
                    }
                    // Fall back ONLY for targets missing from `batchSent` (never silently drop partial failures).
                    const missingTargets = targetThreadIds.filter(
                      (tid) => !batchSucceededTids.has(tid),
                    );
                    for (const targetThreadId of missingTargets) {
                      try {
                        const sent = await bridge.forwardMessage(srcTid, msg.msg_id, targetThreadId, {
                          text: msg.text,
                          msgType: msg.msg_type,
                          attachmentUrl: msg.attachment_url,
                          attachmentName: msg.attachment_name,
                        });
                        succeededTargets.add(targetThreadId);
                        forwardedCount += 1;
                        setThreads((prev) => bumpThreadList(prev, sent, false));
                        if (targetThreadId === selectedIdRef.current) {
                          setMessages((prev) => upsertMsg(prev, sent));
                          refreshedActive = true;
                        }
                      } catch (err) {
                        lastForwardErr = err;
                      }
                    }
                  }
                } else {
                  for (const targetThreadId of targetThreadIds) {
                    let forwardedAnyForTarget = false;
                    for (const msg of msgs) {
                      if (msg.is_recalled) continue;
                      const sent = await bridge.forwardMessage(
                        msg.thread_id || selectedIdRef.current || selectedId || "",
                        msg.msg_id,
                        targetThreadId,
                        {
                          text: msg.text,
                          msgType: msg.msg_type,
                          attachmentUrl: msg.attachment_url,
                          attachmentName: msg.attachment_name,
                        },
                      );
                      forwardedAnyForTarget = true;
                      succeededTargets.add(targetThreadId);
                      forwardedCount += 1;
                      setThreads((prev) => bumpThreadList(prev, sent, false));
                      if (targetThreadId === selectedIdRef.current) {
                        setMessages((prev) => upsertMsg(prev, sent));
                      }
                    }
                    if (forwardedAnyForTarget && targetThreadId === selectedIdRef.current) {
                      refreshedActive = true;
                    }
                  }
                }
                if (forwardedCount === 0) {
                  throw lastForwardErr ?? new Error("Chuyển tiếp tin nhắn thất bại");
                }
                if (refreshedActive) {
                  setDetailsRefreshTick((n) => n + 1);
                  setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 40);
                }
                setSelectMode(false);
                setSelectedMsgIds(new Set());
                showSocialNotice(
                  tRef.current("forwardSuccessToast", {
                    count: Math.max(1, succeededTargets.size),
                  }),
                  "success",
                );
                if (lastForwardErr && succeededTargets.size < targetThreadIds.length) {
                  showError(lastForwardErr);
                }
                return true;
              } catch (err) {
                showError(err);
                return false;
              }
            }}
          />
        </Suspense>
      )}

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
          />
        </Suspense>
      )}

      {drawerContextMenu && (
        <div
          data-teza-floating-popup="true"
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-[70] w-56 rounded-xl py-1 shadow-2xl"
          style={{
            left: `${drawerContextMenu.x}px`,
            top: `${drawerContextMenu.y}px`,
            background: "var(--bg-panel-solid)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <button
            type="button"
            onClick={() => {
              const target = drawerContextMenu.item;
              setDrawerContextMenu(null);
              jumpToActiveThreadMsg(target.msg_id);
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
          >
            <CornerUpLeft className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>{t("drawerCtxJumpToMsg")}</span>
          </button>

          {drawerContextMenu.tab === "links" ? (
            (() => {
              const it = drawerContextMenu.item;
              const url =
                extractFirstUrl(it.text) ||
                extractFirstUrl(it.attachment_url || "") ||
                extractFirstUrl(it.attachment_name || "");
              return url ? (
                <button
                  type="button"
                  onClick={() => {
                    setDrawerContextMenu(null);
                    handleOpenExternalUrl(url);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>{t("drawerCtxOpenLink")}</span>
                </button>
              ) : null;
            })()
          ) : (
            (() => {
              const it = drawerContextMenu.item;
              const normalizedUrl = normalizeMediaRequestUrl(it.attachment_url);
              const isExt =
                drawerContextMenu.tab === "files" &&
                classifyDrawerFileAction(it) === "open_external";
              if (!normalizedUrl) return null;
              return (
                <button
                  type="button"
                  onClick={() => {
                    setDrawerContextMenu(null);
                    if (isExt) {
                      handleOpenExternalUrl(normalizedUrl);
                    } else {
                      handleSaveRemoteFile(
                        normalizedUrl,
                        it.attachment_name || "attachment",
                        { threadId: it.thread_id, msgId: it.msg_id },
                      );
                    }
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
                >
                  {isExt ? (
                    <ExternalLink className="h-3.5 w-3.5" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>{isExt ? t("drawerCtxOpenLink") : t("drawerCtxSaveFile")}</span>
                </button>
              );
            })()
          )}

          <button
            type="button"
            onClick={() => {
              const target = drawerContextMenu.item;
              setDrawerContextMenu(null);
              setForwardMessages([target]);
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
          >
            <Forward className="h-3.5 w-3.5" />
            <span>{t("drawerCtxForward")}</span>
          </button>

          {drawerContextMenu.tab !== "links" && (
            <button
              type="button"
              onClick={() => {
                const target = drawerContextMenu.item;
                setDrawerContextMenu(null);
                void handleEvictDrawerItemLocal(target);
              }}
              className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
            >
              <HardDrive className="h-3.5 w-3.5 text-amber-400" />
              <span>{t("drawerCtxEvictLocal")}</span>
            </button>
          )}

          <div
            className="my-1 border-t"
            style={{ borderColor: "var(--border-subtle)" }}
          />
          <button
            type="button"
            onClick={() => {
              const target = drawerContextMenu.item;
              setDrawerContextMenu(null);
              void (async () => {
                await handleDeleteLocalMessage(target);
                await refreshActiveThreadStorageUsage(target.thread_id);
              })();
            }}
            className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
            style={{ color: "var(--danger-text)" }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t("drawerCtxDeleteForMe")}</span>
          </button>
        </div>
      )}

      {mediaHubOpen && (
        <Suspense fallback={null}>
          <MediaHubModal
            open={mediaHubOpen}
            isLocked={effectiveLocked}
            initialThreadId={mediaHubInitialThreadId}
            threads={threads}
            onClose={() => setMediaHubOpen(false)}
            onJumpToMessage={(tid, mid) => {
              setContactsOpen(false);
              handleJumpToPipMessage(tid, mid);
            }}
            onOpenLightbox={(item: MediaHubItemDto, allVisual: MediaHubItemDto[]) => {
              const gallery: LightboxItem[] = allVisual
                .filter((it) => Boolean(it.attachment_url))
                .map((it): LightboxItem & { thumbUrl?: string } => ({
                  url: normalizeMediaRequestUrl(it.attachment_url) || it.attachment_url || "",
                  title: it.attachment_name || it.thread_title || "Media",
                  kind: it.category === "video" ? "video" : "image",
                  threadId: it.thread_id,
                  msgId: it.msg_id,
                  thumbUrl: normalizeMediaRequestUrl(it.thumb_url) || it.thumb_url || undefined,
                }));
              const idx = gallery.findIndex(
                (g) => g.msgId === item.msg_id && g.threadId === item.thread_id,
              );
              if (idx >= 0) {
                setLightboxState({ items: gallery, index: idx });
              } else if (item.attachment_url) {
                const singleItem: LightboxItem & { thumbUrl?: string } = {
                  url: normalizeMediaRequestUrl(item.attachment_url) || item.attachment_url,
                  title: item.attachment_name || item.thread_title || "Media",
                  kind: item.category === "video" ? "video" : "image",
                  threadId: item.thread_id,
                  msgId: item.msg_id,
                  thumbUrl: normalizeMediaRequestUrl(item.thumb_url) || item.thumb_url || undefined,
                };
                setLightboxState({
                  items: [singleItem],
                  index: 0,
                });
              }
            }}
            onSaveFile={(url, fileName, ref) => handleSaveRemoteFile(url, fileName, ref)}
            onOpenExternalUrl={(url) => handleOpenExternalUrl(url)}
            onNotify={(msg) => showSocialNotice(msg, "info")}
            onStorageChanged={() => {
              for (const m of messagesRef.current) {
                invalidateCachedMediaUrl(m.attachment_url);
                invalidateCachedMediaUrl(m.thumb_url);
              }
              if (threadDetails) {
                for (const it of [
                  ...threadDetails.media_items,
                  ...threadDetails.file_items,
                  ...threadDetails.link_items,
                ]) {
                  invalidateCachedMediaUrl(it.attachment_url);
                  invalidateCachedMediaUrl(it.thumb_url);
                }
              }
              for (const threadTabs of Object.values(serverMediaStoreCacheRef.current)) {
                for (const entry of Object.values(threadTabs)) {
                  if (!entry) continue;
                  for (const s of entry.items) {
                    invalidateCachedMediaUrl(s.src_url);
                    invalidateCachedMediaUrl(s.thumb_url);
                  }
                }
              }
              if (activeThread?.id) void refreshActiveThreadStorageUsage(activeThread.id);
            }}
          />
        </Suspense>
      )}

      {phoneSyncModalOpen && (
        <Suspense fallback={null}>
          <PhoneSyncModal
            open={phoneSyncModalOpen}
            isLocked={effectiveLocked}
            connStatus={connStatus}
            postLoginPrompt={phoneSyncPostLoginBanner}
            initialSyncStatus={phoneSyncStatus}
            initialRelinkProgress={phoneRelinkProgress}
            onClose={() => {
              setPhoneSyncModalOpen(false);
              setPhoneSyncPostLoginBanner(false);
            }}
            onStorageStatsChanged={() => {
              if (activeThread?.id) void refreshActiveThreadStorageUsage(activeThread.id);
            }}
          />
        </Suspense>
      )}

      {lightboxState && (
        <Suspense fallback={null}>
          <MediaLightbox
            items={lightboxState.items}
            activeIndex={lightboxState.index}
            isLocked={effectiveLocked}
            onIndexChange={(idx) =>
              setLightboxState((prev) => (prev ? { ...prev, index: idx } : null))
            }
            onClose={() => setLightboxState(null)}
            onNotify={showError}
            onJumpToMessage={(item) => {
              if (!item.msgId) return;
              setMediaHubOpen(false);
              setContactsOpen(false);
              handleJumpToPipMessage(item.threadId || selectedIdRef.current || "", item.msgId);
            }}
            onOpenVideoPip={(item, currentTime, autoPlay) =>
              handleOpenMediaVideoPip({
                url: item.url,
                title: item.title,
                threadId: item.threadId,
                msgId: item.msgId,
                initialTime: currentTime,
                autoPlay,
              })
            }
          />
        </Suspense>
      )}

      {floatingMediaVideo && (
        <Suspense fallback={null}>
          <MediaVideoPip
            video={floatingMediaVideo}
            isLocked={effectiveLocked}
            onClose={() => setFloatingMediaVideo(null)}
            onExpandToLightbox={(video, currentTime) => {
              setFloatingMediaVideo(null);
              openLightboxForVideo(video.url, video.title, {
                threadId: video.threadId,
                msgId: video.msgId,
                initialTime: currentTime,
              });
            }}
            onJumpToMessage={handleJumpToPipMessage}
          />
        </Suspense>
      )}

      {leaveGroupTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => {
            if (!leaveGroupBusy) {
              setLeaveGroupTarget(null);
              setLeaveGroupError(null);
            }
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl p-5 shadow-2xl"
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 font-semibold">
                <LogOut className="h-4 w-4 shrink-0 text-rose-500" />
                <span className="truncate text-[15px]">{t("groupLeaveConfirmTitle")}</span>
              </div>
              <button
                type="button"
                disabled={leaveGroupBusy}
                onClick={() => {
                  setLeaveGroupTarget(null);
                  setLeaveGroupError(null);
                }}
                className="hover-menu rounded-lg p-1 transition disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
                title={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-3 text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("groupLeaveConfirmDesc", { name: leaveGroupTarget.title })}
            </p>

            <label
              className="mt-3.5 flex cursor-pointer items-start gap-2.5 rounded-xl p-3 text-left transition"
              style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}
            >
              <input
                type="checkbox"
                checked={leaveGroupSilent}
                disabled={leaveGroupBusy}
                onChange={(e) => setLeaveGroupSilent(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-rose-500"
              />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium">{t("groupLeaveSilentLabel")}</span>
                <span
                  className="mt-0.5 block text-[11.5px] leading-snug"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("groupLeaveSilentHint")}
                </span>
              </span>
            </label>

            {leaveGroupError && (
              <div
                role="alert"
                className="mt-3 rounded-xl px-3 py-2 text-xs leading-snug"
                style={{
                  background: "var(--danger-bg)",
                  color: "var(--danger-text)",
                  border: "1px solid rgba(244, 63, 94, 0.35)",
                }}
              >
                {leaveGroupError}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={leaveGroupBusy}
                onClick={() => {
                  setLeaveGroupTarget(null);
                  setLeaveGroupError(null);
                }}
                className="hover-menu rounded-xl px-4 py-2 text-xs font-medium transition disabled:opacity-50"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("socialCancelBtn")}
              </button>
              <button
                type="button"
                disabled={leaveGroupBusy}
                onClick={() => void handleConfirmLeaveGroup()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {leaveGroupBusy ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LogOut className="h-3.5 w-3.5" />
                )}
                <span>{t("groupLeaveBtn")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteForEveryoneTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => {
            if (!deleteForEveryoneBusy) {
              setDeleteForEveryoneTarget(null);
            }
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl p-5 shadow-2xl"
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 font-semibold">
                <Trash2 className="h-4 w-4 shrink-0 text-rose-500" />
                <span className="truncate text-[15px]">{t("deleteForEveryone")}</span>
              </div>
              <button
                type="button"
                disabled={deleteForEveryoneBusy}
                onClick={() => setDeleteForEveryoneTarget(null)}
                className="hover-menu rounded-lg p-1 transition disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
                title={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-3 text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("deleteForEveryoneConfirm")}
            </p>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleteForEveryoneBusy}
                onClick={() => setDeleteForEveryoneTarget(null)}
                className="hover-menu rounded-xl px-4 py-2 text-xs font-medium transition disabled:opacity-50"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("socialCancelBtn")}
              </button>
              <button
                type="button"
                disabled={deleteForEveryoneBusy}
                onClick={() => void handleConfirmDeleteForEveryone()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {deleteForEveryoneBusy ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>
                  {deleteForEveryoneBusy ? t("deleteThreadDeletingBtn") : t("deleteForEveryone")}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteThreadTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => {
            if (!deleteThreadBusy) {
              setDeleteThreadTarget(null);
              setDeleteThreadError(null);
            }
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl p-5 shadow-2xl"
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 font-semibold">
                <Trash2 className="h-4 w-4 shrink-0 text-rose-500" />
                <span className="truncate text-[15px]">{t("deleteThreadConfirmTitle")}</span>
              </div>
              <button
                type="button"
                disabled={deleteThreadBusy}
                onClick={() => {
                  setDeleteThreadTarget(null);
                  setDeleteThreadError(null);
                }}
                className="hover-menu rounded-lg p-1 transition disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
                title={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-3 text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("deleteThreadConfirmDesc", { title: deleteThreadTarget.title })}
            </p>

            {deleteThreadError && (
              <div
                role="alert"
                className="mt-3 rounded-xl px-3 py-2 text-xs leading-snug"
                style={{
                  background: "var(--danger-bg)",
                  color: "var(--danger-text)",
                  border: "1px solid rgba(244, 63, 94, 0.35)",
                }}
              >
                {deleteThreadError}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleteThreadBusy}
                onClick={() => {
                  setDeleteThreadTarget(null);
                  setDeleteThreadError(null);
                }}
                className="hover-menu rounded-xl px-4 py-2 text-xs font-medium transition disabled:opacity-50"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("socialCancelBtn")}
              </button>
              <button
                type="button"
                disabled={deleteThreadBusy}
                onClick={() => void handleConfirmDeleteThreadHistory()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {deleteThreadBusy ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>
                  {deleteThreadBusy ? t("deleteThreadDeletingBtn") : t("deleteThreadConfirmBtn")}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {screenshotEditor && (
        <Suspense fallback={null}>
          <ScreenshotEditorModal
            open
            isLocked={effectiveLocked}
            sourceUrl={screenshotEditor.sourceUrl}
            initialMode={screenshotEditor.initialMode}
            monitors={screenshotEditor.monitors}
            activeMonitorIndex={screenshotEditor.activeMonitorIndex}
            hideWindowOnCapture={hideWindowOnCapture}
            capturing={capturingScreen}
            canRecapture={screenshotEditor.canRecapture}
            onToggleHideWindow={(val) => {
              setHideWindowOnCapture(val);
              try {
                localStorage.setItem("teza.screenshotHideWindow", val ? "1" : "0");
              } catch {
                // Ignore storage quota errors
              }
            }}
            onRecapture={(opts) => {
              void handleCaptureScreen({
                monitorIndex: opts.monitorIndex,
                captureAll: opts.captureAll,
              });
            }}
            onRecaptureRegion={() => {
              void handleCaptureScreenRegion({ hideWindow: hideWindowOnCapture });
            }}
            onClose={closeScreenshotEditor}
            onAttach={(att, cap) => {
              const editId = screenshotEditor.editingAttachmentId;
              const isEditingExisting =
                screenshotEditor.initialMode === "annotate" && !screenshotEditor.canRecapture;
              const withId: PendingAttachment = {
                ...att,
                id:
                  isEditingExisting && editId
                    ? editId
                    : att.id ?? `raw-${Date.now()}-${++outboxSeqRef.current}`,
              };
              if (isEditingExisting) {
                const cur = pendingAttachmentsRef.current;
                const matchIdx = editId ? cur.findIndex((item) => item.id === editId) : -1;
                if (matchIdx >= 0) {
                  replacePendingAttachments(cur.map((item, i) => (i === matchIdx ? withId : item)));
                } else if (!editId) {
                  replacePendingAttachments([withId]);
                } else {
                  const added = addPendingAttachments([withId]);
                  if (!added) return false;
                }
              } else {
                const added = addPendingAttachments([withId]);
                if (!added) return false;
              }
              const draftKey =
                selectedId && activeThreadRootIdRef.current
                  ? `${selectedId}:thread:${activeThreadRootIdRef.current}`
                  : selectedId;
              if (draftKey && cap.trim()) {
                const existing = draftsSnapshotRef.current[draftKey] ?? "";
                const nextDraft = existing.trim() ? `${existing}\n${cap}` : cap;
                setDraftForThread(draftKey, nextDraft);
              }
              return true;
            }}
            onSend={async (att, cap) => {
              const sent = await handleSendAttachment(att, cap, {
                rootMsgId: activeThreadRootIdRef.current ?? undefined,
              });
              const isEditingExisting =
                screenshotEditor.initialMode === "annotate" && !screenshotEditor.canRecapture;
              if (sent && isEditingExisting) {
                const editId = screenshotEditor.editingAttachmentId;
                if (editId) {
                  const idx = pendingAttachmentsRef.current.findIndex((item) => item.id === editId);
                  if (idx >= 0) {
                    removePendingAttachment(idx);
                  }
                } else {
                  clearPendingAttachments();
                }
              }
              return sent;
            }}
            onError={showError}
          />
        </Suspense>
      )}

      {!effectiveLocked && (activeDownloads.length > 0 || completedDownload !== null) && (
        <Suspense fallback={null}>
          <DownloadOverlay
            isLocked={effectiveLocked}
            activeDownloads={activeDownloads}
            completedDownload={completedDownload}
            onDismissCompleted={() => setCompletedDownload(null)}
            onOpenFile={(path) => bridge.openSavedFile(path)}
            onRevealFile={(path) => bridge.revealSavedFile(path)}
            onError={showError}
          />
        </Suspense>
      )}

      {webNotifyToast && !isLocked && (
        <div
          role="button"
          tabIndex={-1}
          onMouseEnter={() => setWebToastHovered(true)}
          onMouseLeave={() => setWebToastHovered(false)}
          onMouseDown={(e) => {
            if (isPrimaryMouseDown(e)) e.preventDefault();
          }}
          onClick={(e) => {
            if (!isExplicitPointerClick(e)) return;
            const targetId = webNotifyToast.thread_id;
            dismissWebNotifyToast();
            openThreadById(targetId);
          }}
          className={`fixed z-[75] flex w-[320px] max-w-[calc(100vw-2rem)] cursor-pointer select-none items-center gap-2.5 overflow-hidden rounded-xl px-3 py-2 shadow-2xl transition hover:brightness-105 ${
            webNotifyToast.is_buzz && !webToastHovered ? "notify-buzz-shaking" : ""
          } ${
            webNotifyToast.position === "top-left"
              ? "left-4 top-4"
              : webNotifyToast.position === "top-right"
                ? "right-4 top-4"
                : webNotifyToast.position === "bottom-left"
                  ? "bottom-4 left-4"
                  : "bottom-4 right-4"
          }`}
          style={{
            background: "var(--bg-panel-solid)",
            border: webNotifyToast.is_buzz
              ? "1px solid rgba(245, 158, 11, 0.55)"
              : "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <span
            aria-hidden="true"
            className="absolute inset-y-0 left-0 w-[3px]"
            style={{
              background: webNotifyToast.is_buzz ? "var(--status-warn-text)" : "var(--accent)",
            }}
          />
          <div className="shrink-0 pl-0.5">
            <ThreadAvatar
              avatar={webNotifyToast.avatar}
              title={webNotifyToast.title}
              kind="direct"
              size="sm"
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1.5">
              <div className="min-w-0 truncate text-[13px] font-semibold leading-tight">
                {webNotifyToast.title}
              </div>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => {
                  if (!isPrimaryMouseDown(e)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  dismissWebNotifyToast();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!isExplicitPointerClick(e)) return;
                  dismissWebNotifyToast();
                }}
                onKeyDown={(e) => e.stopPropagation()}
                className="hover-menu -mr-1 shrink-0 rounded-md p-0.5 transition"
                style={{ color: "var(--text-secondary)" }}
                title={t("notifyCloseTitle")}
                aria-label={t("notifyCloseTitle")}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div
              className="mt-0.5 line-clamp-2 break-words text-[12px] leading-[1.35]"
              style={{ color: "var(--text-secondary)" }}
            >
              {webNotifyToast.body}
            </div>
            <div
              className="mt-0.5 truncate text-[10.5px] font-medium leading-tight"
              style={{ color: "var(--accent)" }}
            >
              {t("notifyClickHint")}
            </div>
          </div>
        </div>
      )}

      {hasActiveVideoCall && callState.active && (
        <Suspense fallback={null}>
          <VideoCallOverlay
            active={callState.active}
            telemetry={callTelemetry}
            devices={callDevices}
            devicesLoading={callDevicesLoading}
            cameraDevices={cameraDevices}
            selectedCameraId={selectedCameraId}
            localStream={localVideoStream}
            localCameraStatus={localCameraStatus}
            localCameraError={localCameraError}
            hasRemoteVideoFrame={hasRemoteVideoFrame}
            remoteVideoDims={remoteVideoDims}
            busy={callActionBusy}
            hangupBusy={callHangupBusy}
            minimized={videoOverlayMode === "minimized"}
            viewMode={videoOverlayMode === "minimized" ? "floating" : videoOverlayMode}
            onViewModeChange={(mode) => setVideoOverlayMode(mode)}
            onCollapseToBar={() => setVideoOverlayMode("minimized")}
            onRemoteCanvasChange={handleRemoteCanvasChange}
            onToggleMute={(nextMuted) => void handleToggleCallMute(nextMuted)}
            onToggleCamera={(nextEnabled) => void handleToggleCallCamera(nextEnabled)}
            onHangup={() => void handleHangupCall()}
            onMinimize={() => setVideoOverlayMode("floating")}
            onSelectThread={(partnerId) => openThreadById(partnerId)}
            onRefreshDevices={refreshCallDevices}
            onRefreshCameras={refreshCameraDevices}
            onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
            onSelectCamera={handleSelectCameraDevice}
          />
        </Suspense>
      )}

      {authed &&
        !isLocked &&
        !webAppInlineTopActive &&
        callState.active &&
        callState.phase !== "idle" &&
        callState.phase !== "incoming_ringing" &&
        !(showVideoOverlay && videoOverlayMode !== "minimized") && (
          <Suspense fallback={null}>
            <ActiveCallBar
              active={callState.active}
              telemetry={callTelemetry}
              devices={callDevices}
              devicesLoading={callDevicesLoading}
              busy={callActionBusy}
              hangupBusy={callHangupBusy}
              localCameraStatus={localCameraStatus}
              onToggleMute={(nextMuted) => void handleToggleCallMute(nextMuted)}
              onToggleCamera={(nextEnabled) => void handleToggleCallCamera(nextEnabled)}
              onExpandVideo={() => {
                setVideoOverlayMode("floating");
                remoteVideoRendererRef.current?.repaintCachedFrame();
                remoteVideoRendererRef.current?.requestKeyframe();
              }}
              onHangup={() => void handleHangupCall()}
              onSelectThread={(partnerId) => openThreadById(partnerId)}
              onRefreshDevices={refreshCallDevices}
              onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
              onDevicesPopoverChange={setActiveCallDevicesOpen}
            />
          </Suspense>
        )}

      {authed &&
        !isPopoutMode &&
        !isLocked &&
        callState.phase === "incoming_ringing" &&
        callState.active && (
          <Suspense fallback={null}>
            <IncomingCallModal
              active={callState.active}
              devices={callDevices}
              devicesLoading={callDevicesLoading}
              busy={callActionBusy}
              onAnswer={(cid) => void handleAnswerCall(cid)}
              onDecline={(cid) => void handleDeclineCall(cid)}
              onRefreshDevices={refreshCallDevices}
              onSelectDevices={(inp, out) => void handleSelectCallDevices(inp, out)}
            />
          </Suspense>
        )}

      {callNotice && !isLocked && !webAppInlineTopActive && (
        <div className="fixed right-4 top-20 z-[80] max-w-sm">
          <button
            type="button"
            onClick={dismissCallNotice}
            title={t("notifyCloseTitle")}
            className="flex items-center gap-2 rounded-xl px-3.5 py-2 text-left text-xs font-medium shadow-2xl transition hover:opacity-90"
            style={{
              background:
                callNotice.tone === "error"
                  ? "var(--danger-bg)"
                  : callNotice.tone === "warn"
                    ? "rgba(245, 158, 11, 0.16)"
                    : "var(--bg-panel-solid)",
              border:
                callNotice.tone === "warn"
                  ? "1px solid rgba(245, 158, 11, 0.45)"
                  : "1px solid var(--border-subtle)",
              color:
                callNotice.tone === "error"
                  ? "var(--danger-text)"
                  : callNotice.tone === "warn"
                    ? "var(--status-warn-text)"
                    : "var(--text-primary)",
            }}
          >
            {callState.active?.call_type === "DirectVideo" ? (
              <Video className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <Phone className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="min-w-0 flex-1">{callNotice.text}</span>
            <X className="h-3.5 w-3.5 shrink-0 opacity-70" />
          </button>
        </div>
      )}

      {socialNotice && !isLocked && !webAppInlineTopActive && (
        <div
          className={`fixed right-4 z-[85] max-w-sm ${callNotice ? "top-32" : "top-20"}`}
        >
          <div
            className="flex items-center gap-2 rounded-xl px-3.5 py-2 text-left text-xs font-medium shadow-2xl"
            style={{
              background:
                socialNotice.tone === "error"
                  ? "var(--danger-bg)"
                  : "var(--bg-panel-solid)",
              border:
                socialNotice.tone === "error"
                  ? "1px solid rgba(244, 63, 94, 0.45)"
                  : socialNotice.tone === "warn"
                    ? "1px solid rgba(245, 158, 11, 0.5)"
                    : socialNotice.tone === "success"
                      ? "1px solid rgba(16, 185, 129, 0.5)"
                      : "1px solid var(--border-subtle)",
              color:
                socialNotice.tone === "error"
                  ? "var(--danger-text)"
                  : "var(--text-primary)",
            }}
          >
            <UserCheck
              className="h-3.5 w-3.5 shrink-0"
              style={{
                color:
                  socialNotice.tone === "error"
                    ? "var(--danger-text)"
                    : socialNotice.tone === "warn"
                      ? "var(--status-warn-text)"
                      : socialNotice.tone === "success"
                        ? "var(--status-success-text)"
                        : "var(--accent)",
              }}
            />
            <span className="min-w-0 flex-1">{socialNotice.text}</span>
            {socialNotice.action && (
              <button
                type="button"
                onClick={() => {
                  const act = socialNotice.action;
                  dismissSocialNotice();
                  act?.onClick();
                }}
                className="shrink-0 rounded-lg px-2 py-0.5 text-[11px] font-semibold transition hover:opacity-85"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                {socialNotice.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={dismissSocialNotice}
              title={t("notifyCloseTitle")}
              aria-label={t("notifyCloseTitle")}
              className="hover-menu shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {scheduleAlertNotice && !isLocked && !webAppInlineTopActive && (
        <div
          role="alert"
          className="fixed bottom-4 right-4 z-[86] flex max-w-md items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-medium shadow-2xl"
          style={{
            background:
              scheduleAlertNotice.tone === "error"
                ? "var(--danger-bg)"
                : "var(--bg-panel-solid)",
            border:
              scheduleAlertNotice.tone === "error"
                ? "1px solid rgba(244, 63, 94, 0.5)"
                : "1px solid rgba(245, 158, 11, 0.55)",
            color:
              scheduleAlertNotice.tone === "error"
                ? "var(--danger-text)"
                : "var(--text-primary)",
          }}
        >
          <Clock
            className="h-4 w-4 shrink-0"
            style={{
              color:
                scheduleAlertNotice.tone === "error"
                  ? "var(--danger-text)"
                  : "var(--status-warn-text)",
            }}
          />
          <span className="min-w-0 flex-1 break-words">{scheduleAlertNotice.text}</span>
          <button
            type="button"
            onClick={() => {
              dismissScheduleAlert();
              setScheduledInitialThreadId(null);
              setScheduledModalOpen(true);
            }}
            className="tf-btn shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
          >
            {t("schedReviewAttentionBtn")}
          </button>
          <button
            type="button"
            onClick={dismissScheduleAlert}
            title={t("notifyCloseTitle")}
            aria-label={t("notifyCloseTitle")}
            className="hover-menu shrink-0 rounded-md p-0.5 opacity-75 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {toastError && !webAppInlineTopActive && (
        <div
          role="alert"
          onClick={dismissToastError}
          title={t("notifyCloseTitle")}
          className="fixed right-4 top-16 z-[90] flex max-w-md cursor-pointer items-center gap-2 rounded-xl bg-rose-600/95 px-3.5 py-2 text-xs text-white shadow-2xl transition hover:bg-rose-600"
        >
          <span className="min-w-0 flex-1 break-words">{toastError}</span>
          <button
            type="button"
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              dismissToastError();
            }}
            onClick={(e) => {
              e.stopPropagation();
              dismissToastError();
            }}
            title={t("notifyCloseTitle")}
            aria-label={t("notifyCloseTitle")}
            className="shrink-0 rounded-md p-0.5 text-white/85 transition hover:bg-white/15 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      </div>

      <Suspense fallback={null}>
        <MiniAppPermissionModal
          open={Boolean(miniAppPermModal)}
          manifest={miniAppPermModal?.manifest ?? null}
          requestedPermissions={miniAppPermModal?.requestedPermissions ?? []}
          sha256={miniAppPermModal?.sha256}
          threadTitle={miniAppPermModal?.threadTitle ?? null}
          busy={miniAppPermModalBusy}
          onAllowGlobal={() => void handleResolveMiniAppPermModal("allow", false)}
          onAllowForThread={
            miniAppPermModal?.threadId
              ? () => void handleResolveMiniAppPermModal("allow", true)
              : undefined
          }
          onDeny={() => void handleResolveMiniAppPermModal("deny", false)}
        />
        <MiniAppPostSummaryModal
          request={miniAppPostSummaryReq}
          targetThreadTitle={
            (miniAppPostSummaryReq
              ? threads.find((th) => th.id === miniAppPostSummaryReq.thread_id)?.title
              : null) ||
            activeThread?.title ||
            miniAppPostSummaryReq?.thread_id ||
            ""
          }
          sending={miniAppPostSummarySending}
          onConfirmSend={(finalText) => void handleConfirmPostSummarySend(finalText)}
          onInsertToComposer={handleInsertPostSummaryToComposer}
          onCancel={() => setMiniAppPostSummaryReq(null)}
        />
        <MiniAppQuickBuilderModal
          open={miniAppQuickBuilderCtx.open}
          initialGroupId={miniAppQuickBuilderCtx.groupId}
          initialGroupTitle={miniAppQuickBuilderCtx.groupTitle}
          groupOptions={miniAppGroupTargets}
          onClose={() =>
            setMiniAppQuickBuilderCtx((prev) => ({ ...prev, open: false }))
          }
          onCreated={handleQuickBuilderCreated}
        />
      </Suspense>

      {pendingAiMiniAppBuild && !effectiveLocked && (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="miniapp-ai-builder-enable-title"
          onClick={() => {
            if (!enablingMiniAppBuilder) setPendingAiMiniAppBuild(null);
          }}
        >
          <div
            className="w-full max-w-md space-y-4 rounded-2xl p-5 shadow-2xl"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  <Sparkles className="h-4.5 w-4.5" />
                </span>
                <h3 id="miniapp-ai-builder-enable-title" className="text-sm font-semibold">
                  {t("miniAppAiBuilderEnableModalTitle")}
                </h3>
              </div>
              <button
                type="button"
                disabled={enablingMiniAppBuilder}
                onClick={() => setPendingAiMiniAppBuild(null)}
                className="hover-menu rounded-lg p-1 text-xs disabled:opacity-50"
                style={{ color: "var(--text-secondary)" }}
                aria-label={t("close")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("miniAppAiBuilderEnableModalDesc")}
            </p>
            <div
              className="flex items-start gap-2 rounded-xl px-3 py-2 text-[11.5px] leading-relaxed"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t("aiMiniAppBuilderSafetyNote")}</span>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={enablingMiniAppBuilder}
                onClick={() => setPendingAiMiniAppBuild(null)}
                className="hover-menu rounded-xl px-3.5 py-2 text-xs font-medium disabled:opacity-50"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                disabled={enablingMiniAppBuilder}
                onClick={() => void handleConfirmEnableAiMiniAppBuilder()}
                className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition hover:opacity-90 disabled:opacity-60"
                style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
              >
                {enablingMiniAppBuilder ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{t("miniAppAiBuilderEnableModalEnabling")}</span>
                  </>
                ) : (
                  <>
                    <Blocks className="h-3.5 w-3.5" />
                    <span>{t("miniAppAiBuilderEnableModalConfirm")}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <PasscodeLockScreen
        open={effectiveLocked}
        myName={myProfile?.display_name}
        activeCallBanner={passcodeActiveCallBanner}
        onLockoutChange={setPasscodeCfg}
        onUnlock={async (pin) => {
          const ok = await verifyPasscode(pin, passcodeCfg);
          if (ok) {
            lastActivityAtRef.current = Date.now();
            setIsLocked(false);
          }
          return ok;
        }}
        onLogout={() => {
          void bridge
            .logout()
            .then(() => {
              savePasscodeConfig(DEFAULT_PASSCODE_CONFIG);
              setPasscodeCfg(DEFAULT_PASSCODE_CONFIG);
              setAuthed(false);
              resetSessionUi();
              void refreshQr();
            })
            .catch(showError);
        }}
      />
    </div>
    </TezaPresenceProvider>
  );
}
