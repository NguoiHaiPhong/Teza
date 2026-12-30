import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCachedMediaProtocolToken } from "./utils/mediaProtocolToken.ts";
import { resolveLocalQuoteTarget, type QuoteJumpHint } from "./utils/quoteJump.ts";
import { typingEnabled } from "./utils/typingPrefs.ts";
import type { CoreDeltaEnvelope } from "./stores/chatStore";
import {
  detectPermissionEscalation,
  isStoreUpdateAvailable,
  normalizeStoreSourceUrl,
} from "./utils/miniAppBridge.ts";
import type {
  AccountProfile,
  AdbEnvStatusDto,
  AdbMediaSyncOptionsDto,
  AdbMediaSyncProgressDto,
  AdbScanOptionsDto,
  AdbScanSummaryDto,
  AdbToolsInstallProgressDto,
  AddGroupMembersResultDto,
  AiApprovalDecision,
  AiCliProbeDto,
  AiComposeDraftEvent,
  AiConfigDto,
  AiConfigUpdateDto,
  AiEmergencyStopResult,
  AiInstallAntigravityResponseDto,
  AiInstallZeroClawResponseDto,
  AiMcpStatusDto,
  AiOpenThreadEvent,
  AiStoredMessageDto,
  AiStreamDeltaEvent,
  AiSummaryDeltaEvent,
  AiSummaryDto,
  AiToolActivityEvent,
  AiToolApprovalRequest,
  AiToolApprovalResolvedEvent,
  AiToolAuditEntry,
  AntigravityInstallProgressDto,
  AntigravityProbeDto,
  ApiAuditLogDto,
  ApiClientDto,
  AppUpdateInfo,
  AttachmentMeta,
  FolderAttachmentResultDto,
  AutoStartStatusDto,
  BankAccountItemDto,
  BatchSaveFileItemInput,
  BatchSaveFilesResultDto,
  BlockedUserDto,
  ZInstantHydratedContentDto,
  BoardListDto,
  BoardTopicItemDto,
  BoardUpdatedEvent,
  CallAudioTestResultDto,
  CallCaptionLineDto,
  CallCaptionStateDto,
  CallCaptionTranslatedDto,
  CallCaptionUpdateDto,
  CallDevicesDto,
  CallRecordingEntryDto,
  CallRecordingPrefsDto,
  CallRecordingStateDto,
  CallStateDto,
  CachedVoiceTranscriptDto,
  SttConfigDto,
  SttConfigUpdateDto,
  SttDownloadProgressDto,
  SttStatusDto,
  SttStreamDoneDto,
  SttStreamUpdateDto,
  SttTranscribeResultDto,
  ChatFolderDto,
  ContactFriendDto,
  CreateApiClientInput,
  CreateGroupResultDto,
  CreateScheduledMessageInput,
  CreatedApiClientDto,
  ErrorLogConfigDto,
  ErrorLogEntryDto,
  DetectedZaloMediaDirDto,
  DraftTranslateTone,
  DraftTranslationResult,
  FolderFilter,
  FriendActionResultDto,
  FriendOnlineStatusDto,
  FriendRequestItemDto,
  FriendRequestsListDto,
  GDriveCloudItemDto,
  GDriveConfigDto,
  GDriveConfigPatch,
  GDrivePruneResultDto,
  GDriveStatusDto,
  GDriveStorageOverviewDto,
  GDriveThreadUsageDto,
  GifItem,
  KlipyBrowsePage,
  KlipyMediaItem,
  KlipyStatusDto,
  MediaLibraryStatsDto,
  SavedMediaItemDto,
  GroupActionResultDto,
  GroupBlockedMemberDto,
  GroupBlockedMembersListDto,
  GroupDeputyResultDto,
  GroupInvitationItemDto,
  GroupInvitesListDto,
  GroupLinkDetailDto,
  GroupLinkPreviewDto,
  GroupSettingsDto,
  KickGroupMembersResultDto,
  LeaveGroupResultDto,
  LinkPreviewDto,
  LocalApiConfigDto,
  LocalApiStatusDto,
  LocalHistoryExportResultDto,
  LocalHistoryImportResultDto,
  LocalMediaRelinkProgressDto,
  LocalThreadStorageUsageDto,
  MediaHubPageDto,
  MediaHubQueryDto,
  MediaHubSenderOptionDto,
  MediaMessagesEvictResultDto,
  MediaStorePageDto,
  MediaVaultConfigDto,
  MediaVaultStatsDto,
  ThreadMediaCleanupResultDto,
  MessageDto,
  NetworkHealthDto,
  SearchPreview,
  MessagesAroundResult,
  MiniAppChatPostSummaryEvent,
  MiniAppComposerInsertEvent,
  MiniAppCreateFromFilesInput,
  MiniAppForkDraftResultDto,
  MiniAppForkToDraftInput,
  MiniAppGroupBindingDto,
  MiniAppGroupDriverConfigDto,
  MiniAppGroupDriverKind,
  MiniAppGroupOverviewDto,
  MiniAppGroupUpdatedEvent,
  MiniAppHubChallengeDto,
  MiniAppHubStatusDto,
  MiniAppHubTokenStatusDto,
  MiniAppHubVerifyResultDto,
  MiniAppInstallDto,
  MiniAppJumpToMessageEvent,
  MiniAppManifestDto,
  MiniAppOpenSessionInput,
  CaptureHotkeysStatusDto,
  CaptureOcrMode,
  CaptureChatContext,
  CaptureOverlayCompletePayload,
  CaptureOverlayResultEvent,
  CaptureSavedFileDto,
  DesktopCaptureSessionDto,
  MiniAppPermissionDecision,
  LanCreateReceiveSessionInput,
  LanCreateSendSessionInput,
  LanDownloadProgressDto,
  LanShareSessionDto,
  LanShareStatusDto,
  LanTezaPeerDto,
  LocalOcrStatusDto,
  OcrResultDto,
  P2pCreateSendInput,
  P2pDownloadProgressDto,
  P2pSaveRelayConfigInput,
  P2pShareSessionDto,
  P2pStatusDto,
  TtsConfigDto,
  TtsConfigUpdateDto,
  TtsDownloadProgressDto,
  TtsServerTestResultDto,
  TtsStatusDto,
  TtsStreamEventDto,
  TtsVoiceInfoDto,
  PinnedCaptureDto,
  MiniAppPermissionDto,
  MiniAppPreviewDraftEvent,
  MiniAppRpcResponseDto,
  MiniAppSessionDto,
  MiniAppStoreCatalogDto,
  MiniAppStoreCatalogItemDto,
  MiniAppStoreInstallInput,
  MiniAppStoreInstallResultDto,
  MiniAppStoreSourceDto,
  MiniAppStoreSourceInput,
  MiniAppToastEvent,
  NotifyPopupStackState,
  NotifyToastPayload,
  OutgoingMention,
  PasscodeConfig,
  PendingGroupMemberDto,
  PendingGroupMembersResultDto,
  PendingReviewItemResultDto,
  PhoneSyncStartOptionsDto,
  PhoneSyncStatusDto,
  PhotoAlbumBundle,
  PhotoSyncCoverageDto,
  PollDto,
  PreloadConversResultDto,
  PresenceUpdatedEvent,
  QuickMessageItemDto,
  QuickMessageListDto,
  RecentMediaCacheStatusDto,
  RegionCaptureDto,
  RegionOverlayLabelsDto,
  RelayConfigSummary,
  RelayConfigUpdate,
  RelayTestResult,
  ReminderRsvpListDto,
  ReviewPendingMembersResultDto,
  SavedFileOpenResultDto,
  SavedFileResultDto,
  ScheduledMessageDto,
  ScreenCaptureDto,
  ShareFileLimitsDto,
  SocialWsEventDto,
  StickerCategoryDto,
  StickerItem,
  StickerPackDetailDto,
  StickerPersonalizedStateDto,
  StickerSuggestResult,
  TextStyleSpanDto,
  ThreadDetailsDto,
  ThreadDto,
  ThreadMemberDto,
  TranslateConfigSummary,
  TranslateConfigUpdate,
  TranslateProvider,
  TranslationResult,
  TypingEventDto,
  UpdateApiClientInput,
  UpdateScheduledMessageInput,
  UploadProgressPayload,
  UserProfileDto,
  WebAppAccountDto,
  WebAppAccountInput,
  ZaloPrivacySettingsDto,
  ZeroClawInstallProgressDto,
} from "./types";
import {
  DEFAULT_SHARE_FILE_LIMITS,
  normalizeShareFileLimits,
} from "./utils/uploadLimits.ts";
import {
  DEFAULT_AI_SYSTEM_PROMPT,
  DEFAULT_CLOUD_API_BASE_URL,
  DEFAULT_CLOUD_API_MODEL,
  DEFAULT_LOCAL_API_MIN_INTERVAL_MS,
  DEFAULT_LOCAL_API_PORT,
  DEFAULT_ZEROCLAW_MODEL,
  DEFAULT_ZEROCLAW_PATH,
  detectAiCloudProvider,
  getAiCloudProviderPreset,
  type AiCommandResultDto,
  type AiModelInfoDto,
  type AiSessionDto,
} from "./utils/automationHelpers.ts";

import {
  DEFAULT_ANTIGRAVITY_PATH,
  normalizeAntigravityEffort,
  stripAntigravityAuthMarker,
} from "./utils/antigravity.ts";

export type {
  AiBackendKind,
  AiConfigDto,
  AiConfigUpdateDto,
  AiInstallAntigravityResponseDto,
  AiInstallZeroClawResponseDto,
  AntigravityAuthMethodDto,
  AntigravityInstallProgressDto,
  AntigravityInstallResultDto,
  AntigravityModelOptionDto,
  AntigravityProbeDto,
} from "./types";

export type {
  AiCliProbeDto,
  AiCommandResultDto,
  AiModelInfoDto,
  AiSessionDto,
  AiStoredMessageDto,
  AiSummaryDto,
} from "./utils/automationHelpers.ts";
import { matchesContiguousSearchPhrase } from "./utils/searchNormalize.ts";
import { loadedThreadHits, type ThreadSearchHit, type ThreadSearchRequest } from "./utils/inChatSearch.ts";
import { validateZaloGroupInviteUrl } from "./utils/qrSvg.ts";
import { filterDemoWebAppAccounts, upsertDemoWebAppAccount } from "./utils/webappAccounts.ts";

function inferDownloadExtension(targetUrl: string): string | null {
  const dataMatch = targetUrl.match(/^data:([a-z0-9.+-]+)\/([a-z0-9.+-]+)(?:;|,)/i);
  if (dataMatch) {
    const type = dataMatch[1].toLowerCase();
    const sub = dataMatch[2].toLowerCase();
    if (sub === "jpeg" || sub === "jpg" || sub === "jfif") return "jpg";
    if (sub === "x-png" || sub === "apng") return "png";
    if (sub === "svg+xml") return "svg";
    if (sub === "mpeg") return type === "audio" ? "mp3" : "mpg";
    if (sub === "quicktime") return "mov";
    if (sub === "x-matroska") return "mkv";
    if (sub === "x-msvideo") return "avi";
    if (sub === "x-wav") return "wav";
    if (sub === "mp4") return type === "audio" ? "m4a" : "mp4";
    if (/^[a-z0-9]{2,8}$/.test(sub)) return sub;
  }
  try {
    let urlToInspect = targetUrl;
    if (/^(?:teza-media:\/\/|https?:\/\/teza-media\.localhost\/)/i.test(urlToInspect)) {
      const parsed = new URL(urlToInspect);
      const inner = parsed.searchParams.get("url");
      if (inner) urlToInspect = inner;
    }
    const parsed = new URL(urlToInspect);
    const decodedPath = decodeURIComponent(parsed.pathname || "");
    const extMatch = decodedPath.match(/\.([A-Za-z0-9]{2,8})$/);
    if (extMatch) {
      const ext = extMatch[1].toLowerCase();
      return ext === "jpeg" || ext === "jfif" ? "jpg" : ext;
    }
  } catch {
  }
  return null;
}

function slugifyAsciiPreserveCase(raw: string, maxLen = 40): string {
  const normalized = raw
    .replace(/[Đđ]/g, (c) => (c === "Đ" ? "D" : "d"))
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const slug = normalized
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (slug.length <= maxLen) return slug;
  const cut = slug.slice(0, maxLen);
  const lastSep = cut.lastIndexOf("_");
  return (lastSep >= maxLen / 2 ? cut.slice(0, lastSep) : cut).replace(/_+$/g, "");
}

function formatLocalFilenameTs(tsMs: number): string {
  const ms = tsMs > 0 && tsMs < 1_000_000_000_000 ? tsMs * 1000 : tsMs;
  const d = ms > 0 ? new Date(ms) : new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

const IMAGE_EXT_RE = /^(jpg|jpeg|jfif|png|gif|webp|bmp|tif|tiff|heic|heif|avif|jxl|ico)$/i;
const GENERIC_IMAGE_STEM_RE =
  /^(?:img|thumb|thumbnail|original|ori|hd|normal|preview|unnamed|noname|unknown|default|(?:image|photo|picture|pic|clipboard|clipboard[-_]image|pasted|pasted[-_]image|teza[-_]image|untitled|download|attachment|media|resolve|blob|hình ảnh|ảnh)(?:[ _-]\d{1,2}|\s*\(\d{1,3}\))?)$/i;

function ensureDownloadFileName(
  suggestedName: string,
  targetUrl: string,
  opts?: { threadId?: string; msgId?: string },
): string {
  const clean = (suggestedName || "").trim() || "download";
  const inferred = inferDownloadExtension(targetUrl);
  const extMatch = clean.match(/\.([A-Za-z0-9]{2,8})$/);
  const ext = (extMatch?.[1] || inferred || "").toLowerCase();
  if (IMAGE_EXT_RE.test(ext)) {
    const stem = extMatch ? clean.slice(0, -extMatch[0].length).trim() : "";
    const isSticker = /^sticker_\d+(_\d+)*$/i.test(stem);
    const isHash =
      /^[0-9a-f]{16,}$/i.test(stem) ||
      /^\d{13,}$/.test(stem) ||
      /^z\d{10,}_[0-9a-f]{8,}$/i.test(stem) ||
      /^[0-9a-f]{8}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{12}$/i.test(stem);
    const isMeaningful = Boolean(
      extMatch &&
        stem &&
        stem.length <= 80 &&
        !isSticker &&
        !isHash &&
        !GENERIC_IMAGE_STEM_RE.test(stem),
    );
    if (!isMeaningful && !isSticker) {
      const thread = opts?.threadId ? DEMO_THREADS.find((t) => t.id === opts.threadId) : undefined;
      const msg =
        opts?.threadId && opts?.msgId
          ? (DEMO_MESSAGES[opts.threadId] ?? []).find((m) => m.msg_id === opts.msgId)
          : undefined;
      const prefix =
        (thread?.title ? slugifyAsciiPreserveCase(thread.title, 40) : "") || "Teza";
      const tsStr = formatLocalFilenameTs(msg?.ts ?? Date.now());
      return `${prefix}_${tsStr}.${ext === "jpeg" || ext === "jfif" ? "jpg" : ext}`;
    }
  }
  if (extMatch) return clean;
  return inferred ? `${clean}.${inferred}` : clean;
}

let DEMO_AI_CONFIG: AiConfigDto = {
  enabled: false,
  backend: "zeroclaw",
  model: DEFAULT_ZEROCLAW_MODEL,
  api_base_url: DEFAULT_CLOUD_API_BASE_URL,
  has_api_key: false,
  api_key_preview: "",
  zeroclaw_path: DEFAULT_ZEROCLAW_PATH,
  zeroclaw_gateway_url: "",
  has_zeroclaw_token: false,
  zeroclaw_token_preview: "",
  zeroclaw_safe_tools: false,
  teza_access_level: "isolated",
  system_access_level: "safe",
  zeroclaw_allowed_roots: [],
  zeroclaw_allowed_thread_ids: [],
  allow_miniapp_builder: false,
  allow_auto_file_write: false,
  antigravity_path: DEFAULT_ANTIGRAVITY_PATH,
  antigravity_effort: "",
  system_prompt: DEFAULT_AI_SYSTEM_PROMPT,
  summary_language: "vi",
  max_summary_messages: 40,
};
const DEMO_AI_INIT_TS = Date.now();
let DEMO_AI_SESSIONS: AiSessionDto[] = [
  {
    id: "default",
    title: "Cuộc trò chuyện AI",
    created_ts: DEMO_AI_INIT_TS,
    updated_ts: DEMO_AI_INIT_TS,
    message_count: 0,
    last_preview: "",
  },
];
let DEMO_AI_MESSAGES: AiStoredMessageDto[] = [];
let DEMO_AI_PENDING_APPROVALS: AiToolApprovalRequest[] = [];
const DEMO_AI_TOOL_AUDIT_LOGS: AiToolAuditEntry[] = [];
const DEMO_AI_STREAM_LISTENERS = new Set<(ev: AiStreamDeltaEvent) => void>();
const DEMO_AI_SUMMARY_LISTENERS = new Set<(ev: AiSummaryDeltaEvent) => void>();
const DEMO_AI_TOOL_ACTIVITY_LISTENERS = new Set<(ev: AiToolActivityEvent) => void>();
const DEMO_AI_TOOL_APPROVAL_LISTENERS = new Set<(ev: AiToolApprovalRequest) => void>();
const DEMO_AI_TOOL_APPROVAL_RESOLVED_LISTENERS = new Set<
  (ev: AiToolApprovalResolvedEvent) => void
>();
const DEMO_AI_COMPOSE_DRAFT_LISTENERS = new Set<(ev: AiComposeDraftEvent) => void>();
const DEMO_AI_OPEN_THREAD_LISTENERS = new Set<(ev: AiOpenThreadEvent) => void>();

function normalizeDemoAiPreview(raw: string, maxLen = 96): string {
  const collapsed = (raw || "").replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

function deriveDemoAiSessionTitle(raw: string): string {
  const collapsed = (raw || "").replace(/\s+/g, " ").trim();
  if (!collapsed) return "Cuộc trò chuyện mới";
  return collapsed.length > 48 ? `${collapsed.slice(0, 47)}…` : collapsed;
}

function hydrateDemoAiSession(session: AiSessionDto): AiSessionDto {
  const msgs = DEMO_AI_MESSAGES.filter((m) => m.session_id === session.id);
  const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
  return {
    ...session,
    message_count: msgs.length,
    last_preview: lastMsg ? normalizeDemoAiPreview(lastMsg.content) : "",
  };
}

function touchDemoAiSessionOnMessage(msg: AiStoredMessageDto): void {
  const idx = DEMO_AI_SESSIONS.findIndex((s) => s.id === msg.session_id);
  if (idx < 0) {
    const created: AiSessionDto = {
      id: msg.session_id,
      title: msg.role === "user" ? deriveDemoAiSessionTitle(msg.content) : "Cuộc trò chuyện mới",
      created_ts: msg.ts,
      updated_ts: msg.ts,
      message_count: 1,
      last_preview: normalizeDemoAiPreview(msg.content),
    };
    DEMO_AI_SESSIONS = [created, ...DEMO_AI_SESSIONS];
    return;
  }
  const existing = DEMO_AI_SESSIONS[idx];
  const shouldAutoTitle =
    msg.role === "user" &&
    (!existing.title.trim() || existing.title.trim() === "Cuộc trò chuyện mới");
  const updated: AiSessionDto = {
    ...existing,
    title: shouldAutoTitle ? deriveDemoAiSessionTitle(msg.content) : existing.title,
    updated_ts: Math.max(existing.updated_ts, msg.ts),
  };
  DEMO_AI_SESSIONS = DEMO_AI_SESSIONS.map((s) =>
    s.id === msg.session_id ? hydrateDemoAiSession(updated) : s,
  );
}

let DEMO_SCHEDULES: ScheduledMessageDto[] = [];
const DEMO_SCHEDULE_LISTENERS = new Set<(ev: ScheduledMessageDto | null) => void>();

let DEMO_LOCAL_API_CONFIG: LocalApiConfigDto = {
  enabled: false,
  port: DEFAULT_LOCAL_API_PORT,
  min_send_interval_ms: DEFAULT_LOCAL_API_MIN_INTERVAL_MS,
};
let DEMO_API_CLIENTS: ApiClientDto[] = [];
let DEMO_API_AUDIT_LOGS: ApiAuditLogDto[] = [];
const DEMO_LOCAL_API_AUDIT_LISTENERS = new Set<(ev: ApiAuditLogDto) => void>();

const DEMO_MINIAPP_INIT_TS = Date.now();

const DEMO_BUILTIN_MINIAPP_MANIFESTS: MiniAppManifestDto[] = [
  {
    schemaVersion: 1,
    id: "vn.teza.thread-notes",
    name: "Ghi chú & Việc cần làm",
    version: "1.0.0",
    author: "Teza Official",
    description: "Ghi chú và theo dõi đầu việc riêng cho từng hội thoại, nhận nhanh tin nhắn từ menu chuột phải.",
    scope: "personal",
    placements: ["side-panel", "full"],
    entry: "index.html",
    icon: "icon.svg",
    permissions: [
      "theme:read",
      "storage:local",
      "thread:context",
      "messages:selection",
      "composer:insert",
      "ui:toast",
    ],
    networkAllowlist: [],
  },
  {
    schemaVersion: 1,
    id: "vn.teza.quick-quote",
    name: "Mẫu trả lời nhanh & Báo giá",
    version: "1.0.0",
    author: "Teza Official",
    description: "Quản lý câu trả lời mẫu và tính nhanh bảng báo giá (VAT, chiết khấu) để chèn 1 chạm vào ô soạn thảo.",
    scope: "personal",
    placements: ["side-panel", "full"],
    entry: "index.html",
    icon: "icon.svg",
    permissions: [
      "theme:read",
      "storage:local",
      "composer:insert",
      "ui:toast",
    ],
    networkAllowlist: [],
  },
  {
    schemaVersion: 1,
    id: "vn.teza.bill-split",
    name: "Chia tiền & Tính nhanh",
    version: "1.0.0",
    author: "Teza Official",
    description: "Chia đều hoặc chia theo tỉ lệ cho bữa trưa, nhóm bạn và chèn bảng kê rõ ràng vào khung chat.",
    scope: "personal",
    placements: ["side-panel", "full"],
    entry: "index.html",
    icon: "icon.svg",
    permissions: [
      "theme:read",
      "storage:local",
      "composer:insert",
      "ui:toast",
    ],
    networkAllowlist: [],
  },
  {
    schemaVersion: 1,
    id: "vn.teza.overtime-register",
    name: "Đăng ký tăng ca (Manpower Daily)",
    version: "2.2.0",
    author: "Teza Official",
    description:
      "Lưu sẵn Manpower chuẩn (N Working) & lý do OT gợi ý; điền xong bấm 1 nút Cập nhật để gửi duy nhất 1 tin đồng bộ nhóm, xuất đúng mẫu Excel Manpower control daily (.xlsx).",
    scope: "group",
    placements: ["side-panel", "full"],
    entry: "index.html",
    icon: "icon.svg",
    permissions: [
      "theme:read",
      "storage:local",
      "group:info",
      "group:db",
      "composer:insert",
      "chat:post_summary",
      "ui:export_csv",
      "ui:toast",
    ],
    networkAllowlist: [],
  },
  {
    schemaVersion: 1,
    id: "vn.teza.bulletin-board",
    name: "Bảng tin Ghim",
    version: "1.3.0",
    author: "Teza Official",
    description:
      "Bảng tin ghim không giới hạn (độc lập trần 3 ghim Zalo): hỗ trợ Ghim cá nhân riêng tư theo từng hội thoại (không cần duyệt, không gửi tin lên nhóm) và Bảng tin dùng chung cả nhóm kèm bình luận và nhảy về tin gốc.",
    scope: "both",
    placements: ["side-panel", "full"],
    entry: "index.html",
    icon: "icon.svg",
    permissions: [
      "theme:read",
      "storage:local",
      "thread:context",
      "messages:selection",
      "messages:read_recent",
      "group:info",
      "group:db",
      "composer:insert",
      "chat:post_summary",
      "ui:toast",
      "ui:export_csv",
    ],
    networkAllowlist: [],
  },
];

let DEMO_MINIAPP_INSTALLS: MiniAppInstallDto[] = DEMO_BUILTIN_MINIAPP_MANIFESTS.map((manifest, idx) => ({
  app_id: manifest.id,
  version: manifest.version,
  sha256: `${idx + 1}`.repeat(64).slice(0, 64),
  scope: manifest.scope,
  source: "builtin",
  manifest,
  enabled: true,
  installed_at: DEMO_MINIAPP_INIT_TS - (4 - idx) * 60_000,
  updated_at: DEMO_MINIAPP_INIT_TS - (4 - idx) * 60_000,
  is_builtin: true,
}));

const DEMO_MINIAPP_PERMISSIONS: MiniAppPermissionDto[] = [];
const DEMO_MINIAPP_LOCAL_KV = new Map<string, unknown>();
const DEMO_MINIAPP_GROUP_DB = new Map<string, Map<string, Record<string, unknown>>>();
const DEMO_MINIAPP_SESSIONS = new Map<string, MiniAppSessionDto>();
const DEMO_MINIAPP_GROUP_DRIVERS = new Map<string, MiniAppGroupDriverConfigDto>([
  [
    "grp-rust-vn",
    {
      group_id: "grp-rust-vn",
      driver_kind: "zalo_native",
      shared_folder_path: "",
      hub_url: "",
      updated_at: DEMO_MINIAPP_INIT_TS,
    },
  ],
]);
const DEMO_MINIAPP_GROUP_BINDINGS = new Map<string, MiniAppGroupBindingDto[]>([
  [
    "grp-rust-vn",
    [
      {
        group_id: "grp-rust-vn",
        app_id: "vn.teza.overtime-register",
        version: DEMO_BUILTIN_MINIAPP_MANIFESTS[3].version,
        sha256: DEMO_MINIAPP_INSTALLS[3].sha256,
        status: "approved",
        submitted_by: "me",
        submitted_by_name: "Bạn",
        approved_by: "me",
        reject_reason: "",
        manifest: DEMO_BUILTIN_MINIAPP_MANIFESTS[3],
        package_path: "",
        created_at: DEMO_MINIAPP_INIT_TS - 120_000,
        updated_at: DEMO_MINIAPP_INIT_TS - 120_000,
      },
    ],
  ],
]);
const DEMO_MINIAPP_PREVIEW_DRAFT_LISTENERS = new Set<(ev: MiniAppPreviewDraftEvent) => void>();
const DEMO_MINIAPP_COMPOSER_INSERT_LISTENERS = new Set<(ev: MiniAppComposerInsertEvent) => void>();
const DEMO_MINIAPP_POST_SUMMARY_LISTENERS = new Set<(ev: MiniAppChatPostSummaryEvent) => void>();
const DEMO_MINIAPP_TOAST_LISTENERS = new Set<(ev: MiniAppToastEvent) => void>();
const DEMO_MINIAPP_GROUP_UPDATED_LISTENERS = new Set<(ev: MiniAppGroupUpdatedEvent) => void>();

let DEMO_QUICK_MESSAGES_VERSION = 1;
let DEMO_QUICK_MESSAGES_NEXT_ID = 1003;
let DEMO_QUICK_MESSAGES: QuickMessageItemDto[] = [
  {
    id: 1001,
    keyword: "chao",
    title: "Xin chào! Mình có thể hỗ trợ gì cho bạn hôm nay?",
    msg_type: 0,
    created_time: DEMO_MINIAPP_INIT_TS - 86_400_000,
    last_modified: DEMO_MINIAPP_INIT_TS - 86_400_000,
    media_items: [],
  },
  {
    id: 1002,
    keyword: "camon",
    title: "Cảm ơn bạn rất nhiều! Mình đã nhận được thông tin và sẽ phản hồi sớm nhất.",
    msg_type: 0,
    created_time: DEMO_MINIAPP_INIT_TS - 43_200_000,
    last_modified: DEMO_MINIAPP_INIT_TS - 43_200_000,
    media_items: [],
  },
];

let DEMO_SELF_PROFILE: UserProfileDto = {
  uid: "me",
  display_name: "Bạn (Teza Demo)",
  account_name: "Bạn (Teza Demo)",
  avatar: "",
  cover: "",
  status: "Đang hoạt động trên Teza (Chế độ xem trước)",
  gender: 0,
  sdob: "15/08/1995",
  phone_number: "",
  is_friend: null,
  is_blocked: false,
  is_self: true,
  mutual_groups: [],
  local_message_count: 0,
  local_media_count: 0,
  last_interaction_ts: 0,
};

let DEMO_PRIVACY_SETTINGS: ZaloPrivacySettingsDto = {
  view_birthday: 1,
  show_online_status: 1,
  display_seen_status: 1,
  receive_message: 1,
  accept_stranger_call: 2,
  add_friend_via_phone: 1,
  add_friend_via_qr: 1,
  add_friend_via_group: 1,
  add_friend_via_contact: 1,
  display_on_recommend_friend: 1,
  setting_show_stranger_msg_directly: 1,
  raw: {
    view_birthday: 1,
    show_online_status: 1,
    display_seen_status: 1,
    receive_message: 1,
    accept_stranger_call: 2,
    add_friend_via_phone: 1,
    add_friend_via_qr: 1,
    add_friend_via_group: 1,
    add_friend_via_contact: 1,
    display_on_recommend_friend: 1,
    setting_show_stranger_msg_directly: 1,
  },
};

const DEMO_QUICK_MESSAGES_LISTENERS = new Set<(ev: QuickMessageListDto) => void>();
const DEMO_THREAD_TTL_LISTENERS = new Set<(ev: { thread_id: string; ttl_ms: number }) => void>();
const DEMO_MESSAGES_EXPIRED_LISTENERS = new Set<
  (ev: { thread_ids: string[]; deleted_count: number }) => void
>();
const DEMO_PROFILE_UPDATED_LISTENERS = new Set<(ev: UserProfileDto) => void>();
const DEMO_PRIVACY_SETTINGS_LISTENERS = new Set<(ev: ZaloPrivacySettingsDto) => void>();

function emitDemoQuickMessagesUpdated() {
  const snapshot: QuickMessageListDto = {
    version: DEMO_QUICK_MESSAGES_VERSION,
    items: DEMO_QUICK_MESSAGES.map((item) => ({
      ...item,
      media_items: item.media_items.map((m) => ({ ...m })),
    })),
  };
  for (const fn of DEMO_QUICK_MESSAGES_LISTENERS) {
    try {
      fn(snapshot);
    } catch {
    }
  }
}

function emitDemoThreadTtlUpdated(threadId: string, ttlMs: number) {
  for (const fn of DEMO_THREAD_TTL_LISTENERS) {
    try {
      fn({ thread_id: threadId, ttl_ms: ttlMs });
    } catch {
    }
  }
}

function emitDemoProfileUpdated(profile: UserProfileDto) {
  const snap = { ...profile };
  for (const fn of DEMO_PROFILE_UPDATED_LISTENERS) {
    try {
      fn(snap);
    } catch {
    }
  }
}

function emitDemoPrivacySettingsUpdated(settings: ZaloPrivacySettingsDto) {
  const snap = { ...settings, raw: { ...settings.raw } };
  for (const fn of DEMO_PRIVACY_SETTINGS_LISTENERS) {
    try {
      fn(snap);
    } catch {
    }
  }
}

function makeDemoStickerSvg(glyph: string, bg: string, scale = 1, rotDeg = 0): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" rx="24" fill="${bg}"/><g transform="translate(60 64) rotate(${rotDeg}) scale(${scale})"><text x="0" y="16" text-anchor="middle" font-size="56">${glyph}</text></g></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function makeDemoSpriteSvg(glyph: string, bg: string, frames = 4): string {
  const width = 120 * frames;
  const parts: string[] = [];
  for (let i = 0; i < frames; i += 1) {
    const x = i * 120;
    const rot = i % 2 === 0 ? -8 : 8;
    const sc = i % 2 === 0 ? 0.96 : 1.08;
    parts.push(
      `<g transform="translate(${x} 0)"><rect x="4" y="4" width="112" height="112" rx="22" fill="${bg}"/><g transform="translate(60 64) rotate(${rot}) scale(${sc})"><text x="0" y="16" text-anchor="middle" font-size="54">${glyph}</text></g></g>`,
    );
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="120" viewBox="0 0 ${width} 120">${parts.join("")}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

interface DemoStickerPackSeed {
  id: number;
  name: string;
  desc: string;
  bg: string;
  glyphs: string[];
  animated: boolean;
}

const DEMO_STICKER_PACK_SEEDS: DemoStickerPackSeed[] = [
  {
    id: 10101,
    name: "Mèo Mập Vui Nhộn",
    desc: "Bộ nhãn dán mèo động siêu dễ thương cho mọi cuộc trò chuyện",
    bg: "#1e293b",
    glyphs: ["😺", "😹", "😻", "😼", "😽", "🙀", "😿", "😾"],
    animated: true,
  },
  {
    id: 10102,
    name: "Cảm Xúc Công Sở",
    desc: "Deadline, cà phê sáng, chốt đơn và tăng ca cùng đồng nghiệp",
    bg: "#0f172a",
    glyphs: ["☕", "💻", "🔥", "✅", "🚀", "🎉", "🙏", "👍"],
    animated: true,
  },
  {
    id: 10103,
    name: "Tình Yêu Ngọt Ngào",
    desc: "Thả tim và gửi yêu thương mỗi ngày",
    bg: "#3b0764",
    glyphs: ["❤️", "🥰", "😘", "💐", "✨", "🥳", "🤗", "🫶"],
    animated: false,
  },
];

let DEMO_STICKER_VERSION = 1;
let DEMO_INSTALLED_STICKER_CATES: number[] = [10101, 10102];
const DEMO_STICKERS_SYNCED_LISTENERS = new Set<
  (ev: { version: number; sticker_cates: number[] }) => void
>();
const DEMO_BATCH_SAVE_PROGRESS_LISTENERS = new Set<
  (ev: { done: number; total: number; file_name: string }) => void
>();
const DEMO_HISTORY_IMPORTED_LISTENERS = new Set<
  (ev: { imported_threads: number; imported_messages: number }) => void
>();

function emitDemoHistoryImported(payload: {
  imported_threads: number;
  imported_messages: number;
}) {
  for (const fn of DEMO_HISTORY_IMPORTED_LISTENERS) {
    try {
      fn(payload);
    } catch {
    }
  }
}

function buildDemoStickerPackDetail(seed: DemoStickerPackSeed): StickerPackDetailDto {
  const icon = makeDemoStickerSvg(seed.glyphs[0] ?? "😀", seed.bg);
  const category: StickerCategoryDto = {
    id: seed.id,
    name: seed.name,
    desc: seed.desc,
    icon_url: icon,
    icon_preview: icon,
    total_stickers: seed.glyphs.length,
    status: 1,
    is_installed: DEMO_INSTALLED_STICKER_CATES.includes(seed.id),
  };
  const stickers: StickerItem[] = seed.glyphs.map((glyph, idx) => {
    const id = seed.id * 100 + idx + 1;
    const staticUrl = makeDemoStickerSvg(glyph, seed.bg);
    return {
      id,
      cate_id: seed.id,
      sticker_type: seed.animated ? 7 : 1,
      url: staticUrl,
      category: seed.name,
      ...(seed.animated
        ? {
            sticker_sprite_url: makeDemoSpriteSvg(glyph, seed.bg, 4),
            total_frames: 4,
            duration: 240,
            fkey: 0,
            ext: 0,
          }
        : {
            total_frames: 1,
            ext: 0,
          }),
    };
  });
  return { category, stickers };
}

function buildDemoStickerPersonalizedState(): StickerPersonalizedStateDto {
  const installed_packs = DEMO_INSTALLED_STICKER_CATES.map((cid) =>
    DEMO_STICKER_PACK_SEEDS.find((s) => s.id === cid),
  )
    .filter((s): s is DemoStickerPackSeed => Boolean(s))
    .map(buildDemoStickerPackDetail);
  return {
    version: DEMO_STICKER_VERSION,
    sticker_cates: [...DEMO_INSTALLED_STICKER_CATES],
    installed_packs,
  };
}

function emitDemoStickersSynced() {
  const payload = {
    version: DEMO_STICKER_VERSION,
    sticker_cates: [...DEMO_INSTALLED_STICKER_CATES],
  };
  for (const fn of DEMO_STICKERS_SYNCED_LISTENERS) {
    try {
      fn(payload);
    } catch {
    }
  }
}

let DEMO_MINIAPP_STORE_SOURCES: MiniAppStoreSourceDto[] = [
  {
    id: "teza-official",
    name: "Teza Official Store",
    url: "https://raw.githubusercontent.com/teza-app/miniapp-store/main/registry.json",
    public_key: "RWT1kTezaOfficialDemoPublicKeyPlaceholder0000000000000000",
    official: true,
    enabled: true,
  },
];

interface DemoStoreSeedEntry {
  source_id: string;
  category: "personal" | "group" | "hr" | "business" | "utility";
  sha256: string;
  download_url: string;
  signed: boolean;
  is_builtin: boolean;
  published_at: number;
  manifest: MiniAppManifestDto;
}

const DEMO_MINIAPP_STORE_SEEDS: DemoStoreSeedEntry[] = [
  {
    source_id: "teza-official",
    category: "personal",
    sha256: DEMO_MINIAPP_INSTALLS[0].sha256,
    download_url: "builtin://vn.teza.thread-notes",
    signed: true,
    is_builtin: true,
    published_at: DEMO_MINIAPP_INIT_TS - 86_400_000 * 10,
    manifest: DEMO_BUILTIN_MINIAPP_MANIFESTS[0],
  },
  {
    source_id: "teza-official",
    category: "business",
    sha256: DEMO_MINIAPP_INSTALLS[1].sha256,
    download_url: "builtin://vn.teza.quick-quote",
    signed: true,
    is_builtin: true,
    published_at: DEMO_MINIAPP_INIT_TS - 86_400_000 * 9,
    manifest: DEMO_BUILTIN_MINIAPP_MANIFESTS[1],
  },
  {
    source_id: "teza-official",
    category: "utility",
    sha256: DEMO_MINIAPP_INSTALLS[2].sha256,
    download_url: "builtin://vn.teza.bill-split",
    signed: true,
    is_builtin: true,
    published_at: DEMO_MINIAPP_INIT_TS - 86_400_000 * 8,
    manifest: DEMO_BUILTIN_MINIAPP_MANIFESTS[2],
  },
  {
    source_id: "teza-official",
    category: "hr",
    sha256: DEMO_MINIAPP_INSTALLS[3].sha256,
    download_url: "builtin://vn.teza.overtime-register",
    signed: true,
    is_builtin: true,
    published_at: DEMO_MINIAPP_INIT_TS - 86_400_000 * 7,
    manifest: DEMO_BUILTIN_MINIAPP_MANIFESTS[3],
  },
  {
    source_id: "teza-official",
    category: "group",
    sha256: DEMO_MINIAPP_INSTALLS[4].sha256,
    download_url: "builtin://vn.teza.bulletin-board",
    signed: true,
    is_builtin: true,
    published_at: DEMO_MINIAPP_INIT_TS - 86_400_000 * 6,
    manifest: DEMO_BUILTIN_MINIAPP_MANIFESTS[4],
  },
  {
    source_id: "teza-official",
    category: "group",
    sha256: "5".repeat(64),
    download_url: "https://releases.teza.app/store/vn.teza.lunch-order-1.0.0.teza-app",
    signed: true,
    is_builtin: false,
    published_at: DEMO_MINIAPP_INIT_TS - 86_400_000 * 3,
    manifest: {
      schemaVersion: 1,
      id: "vn.teza.lunch-order",
      name: "Đặt cơm trưa nhóm",
      version: "1.0.0",
      author: "Teza Official",
      description:
        "Tổng hợp suất ăn trưa theo từng thành viên, chốt đơn nhanh, xuất Excel và gửi tổng hợp vào nhóm.",
      scope: "group",
      placements: ["side-panel", "full"],
      entry: "index.html",
      icon: "icon.svg",
      permissions: [
        "theme:read",
        "group:info",
        "group:db",
        "chat:post_summary",
        "ui:export_csv",
        "ui:toast",
      ],
      networkAllowlist: [],
    },
  },
  {
    source_id: "teza-official",
    category: "business",
    sha256: "6".repeat(64),
    download_url: "https://releases.teza.app/store/vn.teza.crm-lookup-1.2.0.teza-app",
    signed: true,
    is_builtin: false,
    published_at: DEMO_MINIAPP_INIT_TS - 86_400_000,
    manifest: {
      schemaVersion: 1,
      id: "vn.teza.crm-lookup",
      name: "Tra cứu đơn hàng & CRM",
      version: "1.2.0",
      author: "Teza Enterprise",
      description:
        "Tra cứu nhanh thông tin đơn hàng từ cổng nội bộ và chèn trạng thái phản hồi vào ô soạn thảo.",
      scope: "both",
      placements: ["side-panel", "full"],
      entry: "index.html",
      icon: "icon.svg",
      permissions: [
        "theme:read",
        "storage:local",
        "thread:context",
        "composer:insert",
        "net:fetch",
        "ui:toast",
      ],
      networkAllowlist: ["https://crm.example.com"],
    },
  },
];

const DEMO_MINIAPP_HUB_TOKENS = new Map<string, string>();
const DEMO_MINIAPP_HUB_CHALLENGES = new Map<
  string,
  { code: string; expiresAt: number; verified: boolean; ownerUid: string }
>();

function computeDemoSha256Hex(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i += 1) {
    const c = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  const part = `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
  return part.repeat(4).slice(0, 64);
}

function buildDemoStoreCatalog(sourceId?: string | null): MiniAppStoreCatalogDto {
  const filterSourceId = (sourceId || "").trim();
  const activeSources = DEMO_MINIAPP_STORE_SOURCES.filter(
    (s) => s.enabled && (!filterSourceId || s.id === filterSourceId),
  );
  const sourceById = new Map(activeSources.map((s) => [s.id, s]));
  const items: MiniAppStoreCatalogItemDto[] = [];

  for (const seed of DEMO_MINIAPP_STORE_SEEDS) {
    const src = sourceById.get(seed.source_id);
    if (!src) continue;
    const installed = DEMO_MINIAPP_INSTALLS.find((inst) => inst.app_id === seed.manifest.id);
    const updateAvailable = installed
      ? isStoreUpdateAvailable(installed.version, seed.manifest.version)
      : false;
    const esc = installed
      ? detectPermissionEscalation(installed.manifest, seed.manifest)
      : {
          requiresReapproval: false,
          addedPermissions: [],
          addedSensitivePermissions: [],
          addedNetworkAllowlist: [],
        };
    items.push({
      source_id: src.id,
      source_name: src.name,
      official: src.official,
      app_id: seed.manifest.id,
      name: seed.manifest.name,
      version: seed.manifest.version,
      author: seed.manifest.author,
      description: seed.manifest.description,
      category: seed.category,
      scope: seed.manifest.scope,
      placements: [...seed.manifest.placements],
      permissions: [...seed.manifest.permissions],
      network_allowlist: [...seed.manifest.networkAllowlist],
      sha256: seed.sha256,
      download_url: seed.download_url,
      minisign_sig: seed.signed ? "untrusted comment: signed by teza demo" : null,
      signed: seed.signed,
      published_at: seed.published_at,
      installed_version: installed?.version ?? null,
      update_available: updateAvailable,
      requires_permission_reapproval: updateAvailable && esc.requiresReapproval,
      added_permissions: updateAvailable ? esc.addedPermissions : [],
      added_network_allowlist: updateAvailable ? esc.addedNetworkAllowlist : [],
      is_builtin: seed.is_builtin,
      manifest: {
        ...seed.manifest,
        placements: [...seed.manifest.placements],
        permissions: [...seed.manifest.permissions],
        networkAllowlist: [...seed.manifest.networkAllowlist],
      },
    });
  }

  return {
    sources: DEMO_MINIAPP_STORE_SOURCES.map((s) => ({ ...s })),
    items,
    fetched_at: Date.now(),
    errors: [],
  };
}

function generateDemoChannelToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(64, "a").slice(0, 64);
}

function emitDemoScheduleUpdated(item: ScheduledMessageDto | null) {
  for (const fn of DEMO_SCHEDULE_LISTENERS) {
    try {
      fn(item);
    } catch {
    }
  }
}

export const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
const RAW_IPC_SINGLE_SHOT_MAX_BYTES = 2 * 1024 * 1024;
const RAW_IPC_CHUNK_BYTES = 2 * 1024 * 1024;
const BASE64_CHUNK_SIZE = 0x8000;

function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_SIZE, bytes.byteLength));
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

export type AuthStatusResponse =
  | { status: "needs_qr" }
  | { status: "expired"; reason: string }
  | { status: "authenticated"; profile: AccountProfile };

export interface AppBootstrapSnapshotResponse {
  auth: AuthStatusResponse;
  threads: ThreadDto[];
  has_more_threads: boolean;
  selected_thread_id: string | null;
  initial_messages: MessageDto[];
  has_more_messages: boolean;
  folders: ChatFolderDto[];
  has_hidden_pin: boolean;
}

export interface QrStartResponse {
  token_id: string;
  qr_svg: string;
  qr_timeout: number;
}

export interface MessagesPage {
  messages: MessageDto[];
  has_more: boolean;
}

const DEMO_THREADS: ThreadDto[] = [
  {
    id: "cloud-me",
    title: "Saved Messages",
    avatar: "",
    kind: "cloud",
    last_preview: "Ghi chú cá nhân & file đã lưu",
    last_ts: Date.now() - 60_000,
    unread_count: 0,
    is_pinned: true,
    is_muted: false,
    last_read_in_ts: 0,
    peer_read_ts: 0,
    muted_until_ts: 0,
    is_archived: false,
  },
  {
    id: "grp-rust-vn",
    title: "Nhóm Kỹ thuật Desktop",
    avatar: "",
    kind: "group",
    last_preview: "An: Đã cập nhật bộ gõ tiếng Việt IME!",
    last_ts: Date.now() - 300_000,
    unread_count: 2,
    is_pinned: true,
    is_muted: false,
    last_read_in_ts: 0,
    peer_read_ts: 0,
    muted_until_ts: 0,
    is_archived: false,
  },
  {
    id: "dm-minh",
    title: "Trần Minh",
    avatar: "",
    kind: "direct",
    last_preview: "Chiều nay họp tổng kết dự án nhé!",
    last_ts: Date.now() - 1_200_000,
    unread_count: 1,
    is_pinned: false,
    is_muted: false,
    last_read_in_ts: 0,
    peer_read_ts: 0,
    muted_until_ts: 0,
    is_archived: false,
  },
];

const DEMO_FOLDERS: ChatFolderDto[] = [
  {
    id: "work-demo",
    name: "Công việc",
    icon: "briefcase",
    color: "#cfa13a",
    thread_ids: ["grp-rust-vn"],
    excluded_thread_ids: [],
    include_kinds: [],
    only_unread: false,
    exclude_muted: false,
    position: 1,
    remote_label_id: null,
  },
];

function makeDemoPhotoDataUrl(title: string, subtitle: string, bg1: string, bg2: string): string {
  if (!isTauri() && typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const gradient = ctx.createLinearGradient(0, 0, 640, 480);
      gradient.addColorStop(0, bg1);
      gradient.addColorStop(1, bg2);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 640, 480);
      for (const [x, y, r, opacity] of [[520, 110, 88, 0.14], [130, 390, 120, 0.09]]) {
        ctx.fillStyle = `rgba(255,255,255,${opacity})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, 2 * Math.PI);
        ctx.fill();
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "white";
      ctx.font = "700 42px Segoe UI, sans-serif";
      ctx.fillText(title, 320, 480 * 0.48);
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.font = "22px Segoe UI, sans-serif";
      ctx.fillText(subtitle, 320, 480 * 0.61);
      return canvas.toDataURL("image/png");
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs><rect width="640" height="480" fill="url(#g)"/><circle cx="520" cy="110" r="88" fill="rgba(255,255,255,0.14)"/><circle cx="130" cy="390" r="120" fill="rgba(255,255,255,0.09)"/><text x="50%" y="48%" dominant-baseline="middle" text-anchor="middle" fill="#ffffff" font-family="Segoe UI,sans-serif" font-size="42" font-weight="700">${title}</text><text x="50%" y="61%" dominant-baseline="middle" text-anchor="middle" fill="rgba(255,255,255,0.85)" font-family="Segoe UI,sans-serif" font-size="22">${subtitle}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const DEMO_VIDEO_MP4_DATA_URL =
  "data:video/mp4;base64," +
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAQibW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAA010cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAKAAAABaAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQAAAIAAABAAAAAALFbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAUABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACcG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAjBzdGJsAAAAwHN0c2QAAAAAAAAAAQAAALBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAKAAWgBIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANmF2Y0MBZAAK/+EAGWdkAAqs2UKN+TARAAADAAEAAAMAFA8SJZYBAAZo6+PLIsD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAEDwAAAAAAAAAGHN0dHMAAAAAAAAAAQAAABQAAAQAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAACoY3R0cwAAAAAAAAATAAAAAQAACAAAAAABAAAUAAAAAAEAAAgAAAAAAQAAAAAAAAABAAAEAAAAAAEAABQAAAAAAQAACAAAAAABAAAAAAAAAAEAAAQAAAAAAQAAFAAAAAABAAAIAAAAAAEAAAAAAAAAAQAABAAAAAABAAAUAAAAAAEAAAgAAAAAAQAAAAAAAAABAAAEAAAAAAEAABAAAAAAAgAABAAAAAAcc3RzYwAAAAAAAAABAAAAAQAAABQAAAABAAAAZHN0c3oAAAAAAAAAAAAAABQAAALqAAAAEAAAAA0AAAANAAAADQAAABYAAAAPAAAADQAAAA0AAAAWAAAADwAAAA0AAAANAAAAFgAAAA8AAAANAAAADQAAABUAAAAPAAAADQAAABRzdGNvAAAAAAAAAAEAAARSAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS43LjEwMAAAAAhmcmVlAAAEF21kYXQAAAKuBgX//6rcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMjA0IDM3MzY5N2IgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTEzIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MyBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTMgYl9weXJhbWlkPTIgYl9hZGFwdD0xIGJfYmlhcz0wIGRpcmVjdD0xIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdodHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49MTAgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAA0ZYiEABH//ufj/ApsJZHEwC2Pr31tdyoujXh1cYhTyC6u2OqN+Hdwy1OBQfXYESAAXsGvrwAAAAxBmiRsQR/+tSqAHjAAAAAJQZ5CeId/AGhBAAAACQGeYXRDfwCUgAAAAAkBnmNqQ38AlIEAAAASQZpoSahBaJlMCCP//rUqgB4xAAAAC0GehkURLDv/AGhBAAAACQGepXRDfwCUgQAAAAkBnqdqQ38AlIAAAAASQZqsSahBbJlMCCH//qpVADxgAAAAC0GeykUVLDv/AGhBAAAACQGe6XRDfwCUgAAAAAkBnutqQ38AlIAAAAASQZrwSahBbJlMCH///qmWAOaBAAAAC0GfDkUVLDv/AGhBAAAACQGfLXRDfwCUgQAAAAkBny9qQ38AlIAAAAARQZszSahBbJlMCG///qeEAccAAAALQZ9RRRUsN/8AlIEAAAAJAZ9yakN/AJSA";

const DEMO_ALBUM_BASE_TS = Date.now() - 180_000;

const DEMO_MESSAGES: Record<string, MessageDto[]> = {
  "grp-rust-vn": [
    {
      msg_id: "d1",
      thread_id: "grp-rust-vn",
      sender_id: "u2",
      sender_name: "An",
      text: "Giao diện 3 cột mới gọn hơn hẳn bản cũ.",
      msg_type: "chat.text",
      ts: Date.now() - 360_000,
      is_outgoing: false,
      is_recalled: false,
      is_pinned: true,
      quote: null,
      reactions: [{ emoji: "👍", count: 4, me: true }],
      attachment_url: null,
      attachment_name: null,
    },
    {
      msg_id: "d2",
      thread_id: "grp-rust-vn",
      sender_id: "me",
      sender_name: "Bạn",
      text: "Chuẩn luôn, bấm Ctrl+K tìm tin nhắn không dấu tức thì.",
      msg_type: "chat.text",
      ts: Date.now() - 240_000,
      is_outgoing: true,
      is_recalled: false,
      is_pinned: false,
      quote: {
        msg_id: "d1",
        sender_name: "An",
        snippet: "Giao diện 3 cột mới gọn hơn hẳn bản cũ.",
      },
      reactions: [],
      attachment_url: null,
      attachment_name: null,
    },
    {
      msg_id: "d3",
      thread_id: "grp-rust-vn",
      sender_id: "u2",
      sender_name: "An",
      text: "[Hình ảnh]",
      msg_type: "chat.photo",
      ts: DEMO_ALBUM_BASE_TS,
      is_outgoing: false,
      is_recalled: false,
      is_pinned: false,
      quote: null,
      reactions: [{ emoji: "❤️", count: 2, me: false }],
      attachment_url: makeDemoPhotoDataUrl("Teza UI v2", "Album 1 / 3 · Mosaic Hero", "#1e3a8a", "#0f766e"),
      attachment_name: "teza-mosaic-1.png",
    },
    {
      msg_id: "d4",
      thread_id: "grp-rust-vn",
      sender_id: "u2",
      sender_name: "An",
      text: "[Hình ảnh]",
      msg_type: "chat.photo",
      ts: DEMO_ALBUM_BASE_TS + 2_000,
      is_outgoing: false,
      is_recalled: false,
      is_pinned: false,
      quote: null,
      reactions: [],
      attachment_url: makeDemoPhotoDataUrl("Filmstrip", "Album 2 / 3 · Lightbox", "#7c2d12", "#d97706"),
      attachment_name: "teza-mosaic-2.png",
    },
    {
      msg_id: "d5",
      thread_id: "grp-rust-vn",
      sender_id: "u2",
      sender_name: "An",
      text: "[Hình ảnh]",
      msg_type: "chat.photo",
      ts: DEMO_ALBUM_BASE_TS + 4_000,
      is_outgoing: false,
      is_recalled: false,
      is_pinned: false,
      quote: null,
      reactions: [],
      attachment_url: makeDemoPhotoDataUrl("Drawer Stack", "Album 3 / 3 · Slide-in", "#4c1d95", "#be185d"),
      attachment_name: "teza-mosaic-3.png",
    },
    {
      msg_id: "d6",
      thread_id: "grp-rust-vn",
      sender_id: "me",
      sender_name: "Bạn",
      text: "[Video]",
      msg_type: "chat.video",
      ts: DEMO_ALBUM_BASE_TS + 20_000,
      is_outgoing: true,
      is_recalled: false,
      is_pinned: false,
      quote: null,
      reactions: [],
      attachment_url: DEMO_VIDEO_MP4_DATA_URL,
      attachment_name: "teza-pip-demo.mp4",
    },
  ],
};

let DEMO_WEBAPP_ACCOUNTS: WebAppAccountDto[] = [];

let DEMO_MEDIA_VAULT_CONFIG: MediaVaultConfigDto = {
  custom_vault_dir: null,
  active_vault_dir: "LocalAppData/Teza/media/demo",
  quota_mb: 4096,
  encrypt_at_rest: true,
  auto_cache_images: true,
  auto_cache_voice: true,
  auto_cache_video_files: false,
  auto_download_files: true,
  auto_download_max_mb: 20,
  auto_download_dir: null,
  active_auto_download_dir: "Downloads/Teza Received Files",
};

let DEMO_AUTOSTART_STATUS: AutoStartStatusDto = {
  enabled: true,
  start_minimized: false,
  supported: true,
  disabled_by_os: false,
  is_dev_build: false,
};

let DEMO_MEDIA_VAULT_STATS: MediaVaultStatsDto = {
  total_bytes: 0,
  object_count: 0,
  pinned_bytes: 0,
  pinned_count: 0,
  image_bytes: 0,
  video_bytes: 0,
  voice_bytes: 0,
  file_bytes: 0,
  thumb_bytes: 0,
  cloud_synced_count: 0,
  cloud_total_bytes: 0,
  protected_history_bytes: 0,
  evictable_bytes: 0,
};

let DEMO_TRANSLATE_CONFIG: TranslateConfigSummary = {
  provider: "ai",
  detect_mode: "api_cache",
  target_lang: "VI",
  has_deepl_key: false,
  deepl_preview: "",
};

let DEMO_GDRIVE_CONFIG: GDriveConfigDto = {
  client_id: "",
  has_client_secret: false,
  has_builtin_oauth: true,
  token_broker_url: "",
  has_builtin_token_broker: true,
  oauth_mode: "builtin_broker",
  sync_enabled: true,
  sync_media: true,
  sync_history: true,
  auto_sync_interval_secs: 300,
};

let DEMO_GDRIVE_STATUS: GDriveStatusDto = {
  relay_blocked: false,
  oauth_configured: true,
  connected: false,
  account_email: null,
  account_name: null,
  root_folder_id: null,
  vault_unlocked: false,
  has_remote_manifest: false,
  sync_enabled: true,
  sync_media: true,
  sync_history: true,
  syncing: false,
  phase: "idle",
  progress_done: 0,
  progress_total: 0,
  pending_media_count: 2,
  pending_media_bytes: 18_432_000,
  last_sync_ts: null,
  last_history_sync_ts: null,
  last_error: null,
};

const DEMO_GDRIVE_HISTORY_BYTES = 1_245_184;
const DEMO_GDRIVE_HISTORY_FILE_COUNT = 3;

let DEMO_GDRIVE_CLOUD_ITEMS: GDriveCloudItemDto[] = [
  {
    sha256: "demo-sha256-video-01",
    cloud_file_id: "gd-demo-file-01",
    kind: "video",
    mime: "video/mp4",
    size_bytes: 48_234_496,
    original_name: "sprint-demo-recording.mp4",
    thread_id: "grp-rust-vn",
    thread_name: "Nhóm Kỹ thuật Desktop",
    msg_id: "d-vid-1",
    cloud_synced_ts: Date.now() - 120 * 86_400_000,
    local_state: 0,
  },
  {
    sha256: "demo-sha256-file-02",
    cloud_file_id: "gd-demo-file-02",
    kind: "file",
    mime: "application/pdf",
    size_bytes: 14_680_064,
    original_name: "architecture-spec-v2.pdf",
    thread_id: "grp-rust-vn",
    thread_name: "Nhóm Kỹ thuật Desktop",
    msg_id: "d-file-2",
    cloud_synced_ts: Date.now() - 45 * 86_400_000,
    local_state: 1,
  },
  {
    sha256: "demo-sha256-image-03",
    cloud_file_id: "gd-demo-file-03",
    kind: "image",
    mime: "image/png",
    size_bytes: 4_194_304,
    original_name: "ui-wireframe-final.png",
    thread_id: "dm-minh",
    thread_name: "Trần Minh",
    msg_id: "d-img-3",
    cloud_synced_ts: Date.now() - 10 * 86_400_000,
    local_state: 1,
  },
  {
    sha256: "demo-sha256-voice-04",
    cloud_file_id: "gd-demo-file-04",
    kind: "voice",
    mime: "audio/ogg",
    size_bytes: 1_572_864,
    original_name: "voice-note-01.ogg",
    thread_id: "cloud-me",
    thread_name: "Saved Messages",
    msg_id: "d-voice-4",
    cloud_synced_ts: Date.now() - 200 * 86_400_000,
    local_state: 1,
  },
];

const DEMO_GDRIVE_LISTENERS = new Set<(status: GDriveStatusDto) => void>();

const DEMO_FRIENDS = new Set<string>(["dm-minh"]);
const DEMO_BLOCKED = new Set<string>();
let DEMO_FRIEND_REQUESTS_RECEIVED: FriendRequestItemDto[] = [
  {
    user_id: "u-linh",
    display_name: "Nguyễn Linh",
    account_name: "Nguyễn Linh",
    avatar: "",
    message: "Xin chào, kết bạn với mình nhé!",
    created_ts: Date.now() - 1_800_000,
    direction: "received",
    is_seen: false,
  },
];
let DEMO_FRIEND_REQUESTS_SENT: FriendRequestItemDto[] = [
  {
    user_id: "u-huy",
    display_name: "Phạm Huy",
    account_name: "Phạm Huy",
    avatar: "",
    message: "Chào bạn, mình kết bạn trên Teza nhé!",
    created_ts: Date.now() - 3_600_000,
    direction: "sent",
    is_seen: true,
  },
];
const DEMO_GROUP_MEMBERS: Record<
  string,
  { creator_id: string; admin_ids: string[]; members: ThreadMemberDto[] }
> = {
  "grp-rust-vn": {
    creator_id: "me",
    admin_ids: ["u2"],
    members: [
      { id: "me", name: "Bạn", avatar: "", role: "Trưởng nhóm" },
      { id: "u2", name: "An", avatar: "", role: "Phó nhóm" },
      { id: "dm-minh", name: "Trần Minh", avatar: "", role: "Thành viên" },
    ],
  },
};
const DEFAULT_DEMO_GROUP_SETTINGS: GroupSettingsDto = {
  block_name: false,
  sign_admin_msg: false,
  set_topic_only: false,
  enable_msg_history: true,
  join_appr: false,
  lock_create_post: false,
  lock_create_poll: false,
  lock_send_msg: false,
  lock_view_member: false,
};
const DEMO_GROUP_SETTINGS: Record<string, GroupSettingsDto> = {
  "grp-rust-vn": { ...DEFAULT_DEMO_GROUP_SETTINGS },
};
const DEMO_GROUP_PENDING: Record<string, PendingGroupMemberDto[]> = {
  "grp-rust-vn": [
    {
      uid: "u-pending-1",
      display_name: "Lê Quỳnh Anh",
      avatar: "",
    },
  ],
};
const DEMO_GROUP_LINKS: Record<string, GroupLinkDetailDto> = {
  "grp-rust-vn": {
    group_id: "grp-rust-vn",
    enabled: false,
    link: "",
    expiration_date: 0,
  },
};
const DEMO_SOCIAL_LISTENERS = new Set<(ev: SocialWsEventDto) => void>();
const DEMO_PRESENCE_LISTENERS = new Set<(ev: PresenceUpdatedEvent) => void>();
const DEMO_BOARD_LISTENERS = new Set<(ev: BoardUpdatedEvent) => void>();

function emitDemoBoardUpdated(ev: BoardUpdatedEvent) {
  for (const fn of DEMO_BOARD_LISTENERS) {
    try {
      fn(ev);
    } catch {
    }
  }
}

const DEMO_GROUP_BLOCKED: Record<string, GroupBlockedMemberDto[]> = {
  "grp-rust-vn": [
    {
      uid: "u-blocked-99",
      display_name: "Tài khoản Spam",
      avatar: "",
    },
  ],
};

const DEMO_BOARD_TOPICS: Record<string, BoardTopicItemDto[]> = {
  "grp-rust-vn": [
    {
      id: "demo-note-1",
      group_id: "grp-rust-vn",
      kind: "note",
      topic_type: 0,
      title: "Quy tắc nhóm: không spam link lạ, chia sẻ code dùng fenced block.",
      extra: "",
      emoji: "📌",
      color: 0,
      start_time: -1,
      duration: 0,
      repeat: 0,
      repeat_rule: "",
      is_pinned: true,
      creator_id: "me",
      editor_id: "me",
      create_time: Date.now() - 86_400_000,
      edit_time: Date.now() - 86_400_000,
      accept_members: [],
      reject_members: [],
      my_response: 0,
      is_one_on_one: false,
    },
    {
      id: "demo-rem-1",
      group_id: "grp-rust-vn",
      kind: "reminder",
      topic_type: 0,
      title: "Review PR Release Teza Phase 2",
      extra: "",
      emoji: "⏰",
      color: 0,
      start_time: Date.now() + 2 * 3_600_000,
      duration: 0,
      repeat: 0,
      repeat_rule: "",
      is_pinned: false,
      creator_id: "me",
      editor_id: "me",
      create_time: Date.now() - 3_600_000,
      edit_time: Date.now() - 3_600_000,
      accept_members: ["me", "u2"],
      reject_members: [],
      my_response: 1,
      is_one_on_one: false,
    },
  ],
  "dm-minh": [
    {
      id: "demo-rem-1on1-1",
      group_id: "dm-minh",
      kind: "reminder",
      topic_type: 0,
      title: "Gửi báo cáo tiến độ tuần",
      extra: "",
      emoji: "⏰",
      color: 0,
      start_time: Date.now() + 4 * 3_600_000,
      duration: 0,
      repeat: 2,
      repeat_rule: "",
      is_pinned: false,
      creator_id: "me",
      editor_id: "me",
      create_time: Date.now() - 1_800_000,
      edit_time: Date.now() - 1_800_000,
      accept_members: [],
      reject_members: [],
      my_response: 0,
      is_one_on_one: true,
    },
  ],
};

const DEMO_CONTACT_FRIENDS: ContactFriendDto[] = [
  {
    uid: "dm-minh",
    display_name: "Trần Minh",
    zalo_name: "Trần Minh",
    alias: "Anh Minh PM",
    avatar: "",
    phone: "0912345678",
    is_close_friend: true,
    is_blocked: false,
    is_online: true,
    last_online_ts: Date.now(),
    last_action_ts: Date.now() - 120_000,
  },
  {
    uid: "u2",
    display_name: "Nguyễn An",
    zalo_name: "Nguyễn An",
    alias: "",
    avatar: "",
    phone: "0987654321",
    is_close_friend: false,
    is_blocked: false,
    is_online: false,
    last_online_ts: Date.now() - 15 * 60_000,
    last_action_ts: Date.now() - 600_000,
  },
  {
    uid: "u-dao-nu",
    display_name: "Đào Nụ",
    zalo_name: "Đào Nụ",
    alias: "",
    avatar: "",
    phone: "",
    is_close_friend: true,
    is_blocked: false,
    is_online: false,
    last_online_ts: Date.now() - 2 * 3_600_000,
    last_action_ts: Date.now() - 7_200_000,
  },
  {
    uid: "u-kim",
    display_name: "김민수",
    zalo_name: "김민수",
    alias: "김민수 부장님",
    avatar: "",
    phone: "+821012345678",
    is_close_friend: false,
    is_blocked: false,
    is_online: true,
    last_online_ts: Date.now(),
    last_action_ts: Date.now() - 300_000,
  },
];

let DEMO_GROUP_INVITES: GroupInvitationItemDto[] = [
  {
    group_id: "grp-inv-design",
    name: "Thiết kế Sản phẩm Teza",
    avatar: "",
    creator_id: "u2",
    total_members: 18,
    inviter_id: "dm-minh",
    inviter_name: "Trần Minh",
    inviter_avatar: "",
    expired_ts: Date.now() + 7 * 86_400_000,
    invite_type: 0,
    is_pending_review: false,
  },
  {
    group_id: "grp-inv-ops",
    name: "Ban Điều Hành Dự Án",
    avatar: "",
    creator_id: "u-kim",
    total_members: 42,
    inviter_id: "u2",
    inviter_name: "Nguyễn An",
    inviter_avatar: "",
    expired_ts: Date.now() + 3 * 86_400_000,
    invite_type: 1,
    is_pending_review: true,
  },
];

const DEMO_BLOCKED_PROFILES: Record<string, BlockedUserDto> = {};

function emitDemoSocialEvent(ev: SocialWsEventDto): void {
  const snapshot: SocialWsEventDto = { ...ev };
  for (const listener of DEMO_SOCIAL_LISTENERS) {
    listener(snapshot);
  }
}

function emitDemoGDriveStatus(): GDriveStatusDto {
  const snapshot: GDriveStatusDto = { ...DEMO_GDRIVE_STATUS };
  for (const listener of DEMO_GDRIVE_LISTENERS) {
    listener(snapshot);
  }
  return snapshot;
}

function buildDemoGDriveOverview(limit = 50): GDriveStorageOverviewDto {
  let imagesBytes = 0;
  let videosBytes = 0;
  let voiceBytes = 0;
  let filesBytes = 0;
  const threadMap = new Map<string, GDriveThreadUsageDto>();

  for (const item of DEMO_GDRIVE_CLOUD_ITEMS) {
    if (item.kind === "image" || item.kind === "sticker") {
      imagesBytes += item.size_bytes;
    } else if (item.kind === "video") {
      videosBytes += item.size_bytes;
    } else if (item.kind === "voice" || item.kind === "audio") {
      voiceBytes += item.size_bytes;
    } else {
      filesBytes += item.size_bytes;
    }

    const tid = item.thread_id ?? "unknown";
    const existing = threadMap.get(tid);
    if (existing) {
      existing.total_bytes += item.size_bytes;
      existing.object_count += 1;
    } else {
      threadMap.set(tid, {
        thread_id: tid,
        thread_name: item.thread_name ?? tid,
        total_bytes: item.size_bytes,
        object_count: 1,
      });
    }
  }

  const mediaTotalBytes = imagesBytes + videosBytes + voiceBytes + filesBytes;
  const tezaTotalBytes = mediaTotalBytes + DEMO_GDRIVE_HISTORY_BYTES;
  const byThread = [...threadMap.values()].sort((a, b) => b.total_bytes - a.total_bytes);
  const largestItems = [...DEMO_GDRIVE_CLOUD_ITEMS]
    .sort((a, b) => b.size_bytes - a.size_bytes)
    .slice(0, Math.max(1, limit));

  return {
    quota: {
      drive_limit_bytes: 15 * 1024 * 1024 * 1024,
      drive_usage_bytes: 2_684_354_560 + tezaTotalBytes,
      drive_usage_in_drive_bytes: 2_516_582_400 + tezaTotalBytes,
      drive_usage_in_trash_bytes: 167_772_160,
    },
    teza_cloud_total_bytes: tezaTotalBytes,
    teza_cloud_object_count: DEMO_GDRIVE_CLOUD_ITEMS.length,
    images_bytes: imagesBytes,
    videos_bytes: videosBytes,
    voice_bytes: voiceBytes,
    files_bytes: filesBytes,
    history_bytes: DEMO_GDRIVE_HISTORY_BYTES,
    history_file_count: DEMO_GDRIVE_HISTORY_FILE_COUNT,
    by_thread: byThread,
    largest_items: largestItems,
  };
}

function touchDemoThread(threadId: string, preview: string, ts: number) {
  const thread = DEMO_THREADS.find((t) => t.id === threadId);
  if (thread) {
    thread.last_preview = preview.startsWith("Bạn:") ? preview : `Bạn: ${preview}`;
    thread.last_ts = Math.max(thread.last_ts, ts);
  }
}

const ZINSTANT_HYDRATE_CACHE = new Map<
  string,
  Promise<ZInstantHydratedContentDto | null>
>();

let captureWindowInstance: string | undefined;
function getCaptureWindowInstance(): string {
  return captureWindowInstance ??= crypto.randomUUID();
}

export const bridge = {
  async appBootstrapSnapshot(
    initialThreadsLimit = 60,
    initialMessagesLimit = 50,
  ): Promise<AppBootstrapSnapshotResponse> {
    if (!isTauri()) {
      return {
        auth: { status: "needs_qr" },
        threads: [],
        has_more_threads: false,
        selected_thread_id: null,
        initial_messages: [],
        has_more_messages: false,
        folders: [],
        has_hidden_pin: false,
      };
    }
    return invoke<AppBootstrapSnapshotResponse>("app_bootstrap_snapshot", {
      initialThreadsLimit,
      initialMessagesLimit,
    });
  },
  async authStatus(): Promise<AuthStatusResponse> {
    if (!isTauri()) return { status: "needs_qr" };
    return invoke<AuthStatusResponse>("auth_get_status");
  },
  async startQr(): Promise<QrStartResponse> {
    if (!isTauri()) {
      return { token_id: "preview", qr_svg: "", qr_timeout: 180 };
    }
    return invoke<QrStartResponse>("auth_start_qr");
  },
  async logout(): Promise<void> {
    if (!isTauri()) return;
    await emit("teza://signing-out").catch(() => undefined);
    await invoke<boolean>("presence_deactivate").catch(() => undefined);
    return invoke("auth_logout");
  },
  async listThreads(folder: FolderFilter): Promise<ThreadDto[]> {
    if (!isTauri()) {
      return DEMO_THREADS.filter((t) => {
        if (folder === "priority") return !t.is_archived && !t.is_hidden && !t.is_low_priority;
        if (folder === "low_priority") return !t.is_archived && !t.is_hidden && Boolean(t.is_low_priority);
        if (folder === "cloud") return t.kind === "cloud";
        return true;
      }).sort(
        (a, b) =>
          (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0) ||
          b.last_ts - a.last_ts ||
          a.id.localeCompare(b.id),
      );
    }
    return invoke<ThreadDto[]>("threads_list", { folder });
  },
  async syncThreads(folder: FolderFilter): Promise<ThreadDto[]> {
    if (!isTauri()) return this.listThreads(folder);
    return invoke<ThreadDto[]>("threads_sync", { folder });
  },
  async ensureDirectThread(threadId: string, title: string, avatar?: string): Promise<ThreadDto> {
    if (!isTauri()) {
      const cleanId = threadId.trim();
      const cleanTitle = title.trim() || cleanId;
      const cleanAvatar = (avatar ?? "").trim();
      const existing = DEMO_THREADS.find((t) => t.id === cleanId);
      if (existing) {
        if (cleanTitle && (!existing.title || existing.title === existing.id)) {
          existing.title = cleanTitle;
        }
        if (cleanAvatar && !existing.avatar) {
          existing.avatar = cleanAvatar;
        }
        return { ...existing };
      }
      const created: ThreadDto = {
        id: cleanId,
        title: cleanTitle,
        avatar: cleanAvatar,
        kind: "direct",
        last_preview: "",
        last_ts: 0,
        unread_count: 0,
        is_pinned: false,
        is_muted: false,
        last_read_in_ts: 0,
        peer_read_ts: 0,
        muted_until_ts: 0,
        is_archived: false,
      };
      DEMO_THREADS.unshift(created);
      return { ...created };
    }
    return invoke<ThreadDto>("thread_ensure_direct", {
      threadId,
      title,
      avatar: avatar ?? null,
    });
  },
  async setActiveThread(threadId: string | null): Promise<void> {
    if (!isTauri()) return;
    return invoke("thread_set_active", { threadId });
  },
  async markRead(threadId: string): Promise<void> {
    if (!isTauri()) {
      const thread = DEMO_THREADS.find((t) => t.id === threadId);
      if (thread) thread.unread_count = 0;
      return;
    }
    return invoke("thread_mark_read", { threadId });
  },
  async markUnread(threadId: string): Promise<void> {
    if (!isTauri()) {
      const thread = DEMO_THREADS.find((t) => t.id === threadId);
      if (thread) thread.unread_count = Math.max(1, thread.unread_count);
      return;
    }
    return invoke("thread_mark_unread", { threadId });
  },
  async togglePin(threadId: string, pinned: boolean): Promise<void> {
    if (!isTauri()) {
      const thread = DEMO_THREADS.find((t) => t.id === threadId);
      if (thread) thread.is_pinned = pinned;
      return;
    }
    return invoke("thread_toggle_pin", { threadId, pinned });
  },
  async toggleMute(threadId: string, muted: boolean, durationSecs?: number): Promise<number> {
    const until =
      muted && durationSecs && durationSecs > 0 ? Date.now() + durationSecs * 1000 : 0;
    if (!isTauri()) {
      const thread = DEMO_THREADS.find((t) => t.id === threadId);
      if (thread) {
        thread.is_muted = muted;
        thread.muted_until_ts = until;
      }
      return until;
    }
    return invoke<number>("thread_toggle_mute", {
      threadId,
      muted,
      durationSecs: durationSecs ?? null,
    });
  },
  async toggleArchive(threadId: string, archived: boolean): Promise<void> {
    if (!isTauri()) {
      const thread = DEMO_THREADS.find((t) => t.id === threadId);
      if (thread) {
        thread.is_archived = archived;
        thread.is_low_priority = false;
      }
      return;
    }
    return invoke("thread_toggle_archive", { threadId, archived });
  },
  async setThreadsArchivedBatch(threadIds: string[], archived: boolean): Promise<string[]> {
    if (!isTauri()) {
      const affected: string[] = [];
      const seen = new Set<string>();
      for (const id of threadIds) {
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const thread = DEMO_THREADS.find((t) => t.id === id);
        if (!thread) continue;
        if (archived && (thread.kind === "cloud" || thread.is_hidden)) continue;
        thread.is_archived = archived;
        thread.is_low_priority = false;
        affected.push(thread.id);
      }
      return affected;
    }
    return invoke<string[]>("threads_set_archived_batch", { threadIds, archived });
  },
  async toggleHidden(threadId: string, hidden: boolean): Promise<void> {
    if (!isTauri()) {
      if (hidden && !localStorage.getItem("teza.demo.hiddenPin")) {
        throw new Error("Chưa đặt mã PIN 4 số cho trò chuyện ẩn");
      }
      const thread = DEMO_THREADS.find((t) => t.id === threadId);
      if (thread) thread.is_hidden = hidden;
      return;
    }
    return invoke("thread_toggle_hidden", { threadId, hidden });
  },
  async toggleLowPriority(threadId: string, lowPriority: boolean): Promise<void> {
    if (!isTauri()) {
      const thread = DEMO_THREADS.find((t) => t.id === threadId);
      if (thread) {
        thread.is_low_priority = lowPriority;
        if (lowPriority) thread.is_archived = false;
      }
      return;
    }
    return invoke("thread_toggle_low_priority", { threadId, lowPriority });
  },
  async hasHiddenPin(): Promise<boolean> {
    if (!isTauri()) {
      return Boolean(localStorage.getItem("teza.demo.hiddenPin"));
    }
    return invoke<boolean>("hidden_pin_has");
  },
  async setHiddenPin(pin: string): Promise<void> {
    if (!/^\d{4}$/.test(pin)) {
      throw new Error("Mã PIN phải gồm đúng 4 chữ số");
    }
    if (!isTauri()) {
      localStorage.setItem("teza.demo.hiddenPin", pin);
      return;
    }
    return invoke("hidden_pin_set", { pin });
  },
  async verifyHiddenPin(pin: string): Promise<boolean> {
    if (!/^\d{4}$/.test(pin)) return false;
    if (!isTauri()) {
      return localStorage.getItem("teza.demo.hiddenPin") === pin;
    }
    return invoke<boolean>("hidden_pin_verify", { pin });
  },
  async changeHiddenPin(currentPin: string, newPin: string): Promise<boolean> {
    if (!/^\d{4}$/.test(newPin)) {
      throw new Error("Mã PIN phải gồm đúng 4 chữ số");
    }
    if (!isTauri()) {
      if (localStorage.getItem("teza.demo.hiddenPin") !== currentPin) return false;
      localStorage.setItem("teza.demo.hiddenPin", newPin);
      return true;
    }
    return invoke<boolean>("hidden_pin_change", { currentPin, newPin });
  },
  async resetHiddenPin(): Promise<string[]> {
    if (!isTauri()) {
      localStorage.removeItem("teza.demo.hiddenPin");
      const unhidden: string[] = [];
      for (const th of DEMO_THREADS) {
        if (th.is_hidden) {
          th.is_hidden = false;
          unhidden.push(th.id);
        }
      }
      return unhidden;
    }
    return invoke<string[]>("hidden_pin_reset");
  },
  async onHiddenPinChanged(cb: (hasPin: boolean) => void): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<boolean>("core://hidden-pin-changed", (event) => {
      cb(Boolean(event.payload));
    });
  },
  async onThreadsHidden(cb: (threadIds: string[]) => void): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<string[]>("core://threads-hidden", (event) => {
      cb(Array.isArray(event.payload) ? event.payload : []);
    });
  },
  async deleteThreadHistory(threadId: string): Promise<void> {
    if (!isTauri()) {
      const idx = DEMO_THREADS.findIndex((t) => t.id === threadId);
      if (idx >= 0) DEMO_THREADS.splice(idx, 1);
      delete DEMO_MESSAGES[threadId];
      for (const cf of DEMO_FOLDERS) {
        cf.thread_ids = cf.thread_ids.filter((id) => id !== threadId);
        cf.excluded_thread_ids = cf.excluded_thread_ids.filter((id) => id !== threadId);
      }
      return;
    }
    return invoke("thread_delete_history", { threadId });
  },
  async showNotifyPopup(payload: NotifyToastPayload): Promise<void> {
    if (!isTauri()) return;
    return invoke("notify_show_popup", { payload });
  },
  async getCurrentNotifyPopup(): Promise<NotifyToastPayload | null> {
    if (!isTauri()) return null;
    return invoke<NotifyToastPayload | null>("notify_get_current");
  },
  async getNotifyPopupStack(): Promise<NotifyPopupStackState> {
    if (!isTauri()) return { position: "bottom-right", theme: "zalo-light", items: [] };
    return invoke<NotifyPopupStackState>("notify_get_stack");
  },
  async dismissNotifyPopup(itemId?: string): Promise<void> {
    if (!isTauri()) return;
    return invoke("notify_dismiss", itemId ? { itemId } : {});
  },
  async dismissNotifyPopupThread(threadId: string): Promise<void> {
    if (!isTauri() || !threadId) return;
    return invoke("notify_dismiss_thread", { threadId });
  },
  async clickNotifyPopup(threadId: string, itemId?: string): Promise<void> {
    if (!isTauri()) return;
    return invoke("notify_click", itemId ? { threadId, itemId } : { threadId });
  },
  async setNotifyPopupHover(hovering: boolean): Promise<void> {
    if (!isTauri()) return;
    return invoke("notify_set_hover", { hovering });
  },
  async setNotifyPopupMaxVisible(maxVisible: number): Promise<void> {
    if (!isTauri()) return;
    return invoke("notify_set_max_visible", { maxVisible });
  },
  async buzzShakeScreen(): Promise<void> {
    if (!isTauri()) return;
    return invoke("buzz_shake_screen");
  },
  async getLanTezaPeers(): Promise<LanTezaPeerDto[]> {
    if (!isTauri()) return [];
    return invoke<LanTezaPeerDto[]>("teza_presence_get_peers");
  },
  async setTezaPresenceSharing(enabled: boolean): Promise<void> {
    if (!isTauri()) return;
    return invoke("teza_presence_set_sharing", { enabled });
  },
  async getThreadDetails(threadId: string): Promise<ThreadDetailsDto> {
    if (!isTauri()) {
      const msgs = DEMO_MESSAGES[threadId] ?? [];
      const group = DEMO_GROUP_MEMBERS[threadId];
      const groupSettings = group
        ? { ...(DEMO_GROUP_SETTINGS[threadId] ?? DEFAULT_DEMO_GROUP_SETTINGS) }
        : null;
      return {
        thread_id: threadId,
        total_members: group ? group.members.length : null,
        creator_id: group?.creator_id ?? "",
        admin_ids: group ? [...group.admin_ids] : [],
        settings: groupSettings,
        members: group ? group.members.map((m) => ({ ...m })) : [],
        media_items: msgs.filter(
          (m) =>
            !!m.attachment_url &&
            (m.msg_type.includes("photo") || m.msg_type.includes("video")),
        ),
        file_items: msgs.filter(
          (m) =>
            !!m.attachment_url &&
            !m.msg_type.includes("photo") &&
            !m.msg_type.includes("video"),
        ),
        link_items: msgs.filter((m) => /https?:\/\//i.test(m.text)),
      };
    }
    return invoke<ThreadDetailsDto>("thread_get_details", { threadId });
  },
  async listChatFolders(): Promise<ChatFolderDto[]> {
    if (!isTauri()) return [...DEMO_FOLDERS].sort((a, b) => a.position - b.position);
    return invoke<ChatFolderDto[]>("folders_list");
  },
  async saveChatFolder(folder: ChatFolderDto): Promise<ChatFolderDto[]> {
    if (!isTauri()) {
      const idx = DEMO_FOLDERS.findIndex((f) => f.id === folder.id);
      if (idx >= 0) DEMO_FOLDERS[idx] = folder;
      else DEMO_FOLDERS.push(folder);
      return [...DEMO_FOLDERS].sort((a, b) => a.position - b.position);
    }
    return invoke<ChatFolderDto[]>("folder_save", { folder });
  },
  async deleteChatFolder(folderId: string): Promise<ChatFolderDto[]> {
    if (!isTauri()) {
      const idx = DEMO_FOLDERS.findIndex((f) => f.id === folderId);
      if (idx >= 0) DEMO_FOLDERS.splice(idx, 1);
      return [...DEMO_FOLDERS].sort((a, b) => a.position - b.position);
    }
    return invoke<ChatFolderDto[]>("folder_delete", { folderId });
  },
  async reorderChatFolders(orderedIds: string[]): Promise<ChatFolderDto[]> {
    if (!isTauri()) {
      const posMap = new Map<string, number>();
      orderedIds.forEach((id, idx) => posMap.set(id, idx + 1));
      for (const f of DEMO_FOLDERS) {
        const nextPos = posMap.get(f.id);
        if (nextPos !== undefined) f.position = nextPos;
      }
      return [...DEMO_FOLDERS].sort((a, b) => a.position - b.position);
    }
    return invoke<ChatFolderDto[]>("folders_reorder", { orderedIds });
  },
  async syncRemoteLabelFolders(): Promise<ChatFolderDto[]> {
    if (!isTauri()) return [...DEMO_FOLDERS].sort((a, b) => a.position - b.position);
    return invoke<ChatFolderDto[]>("folders_sync_remote_labels");
  },
  async getUserProfile(userId: string): Promise<UserProfileDto> {
    if (!isTauri()) {
      if (userId === "cloud-me" || userId === "me") {
        return { ...DEMO_SELF_PROFILE, uid: userId, is_self: true };
      }
      const t = DEMO_THREADS.find((x) => x.id === userId);
      const groupMember = Object.values(DEMO_GROUP_MEMBERS)
        .flatMap((g) => g.members)
        .find((m) => m.id === userId);
      const req =
        DEMO_FRIEND_REQUESTS_RECEIVED.find((x) => x.user_id === userId) ??
        DEMO_FRIEND_REQUESTS_SENT.find((x) => x.user_id === userId);
      const name = t?.title ?? groupMember?.name ?? req?.display_name ?? `Người dùng ${userId}`;
      return {
        uid: userId,
        display_name: name,
        account_name: req?.account_name ?? name,
        avatar: t?.avatar ?? req?.avatar ?? "",
        cover: "",
        status: "Đang hoạt động trên Teza (Chế độ xem trước)",
        gender: null,
        sdob: "",
        phone_number: "",
        is_friend: DEMO_FRIENDS.has(userId),
        is_blocked: DEMO_BLOCKED.has(userId),
        is_self: userId === "cloud-me" || userId === "me",
        mutual_groups: DEMO_THREADS.filter((g) => g.kind === "group").map((g) => ({
          id: g.id,
          title: g.title,
          avatar: g.avatar,
          total_members: DEMO_GROUP_MEMBERS[g.id]?.members.length ?? 12,
        })),
        local_message_count: (DEMO_MESSAGES[userId] ?? []).length,
        local_media_count: 0,
        last_interaction_ts: t?.last_ts ?? 0,
      };
    }
    return invoke<UserProfileDto>("user_get_profile", { userId });
  },
  async findUserByPhone(phone: string, countryCode?: string): Promise<UserProfileDto> {
    if (!isTauri()) {
      const trimmed = phone.trim();
      const hasPlus = trimmed.startsWith("+");
      const cleaned = trimmed.replace(/[\s\-().\t+]/g, "");
      if (!/^\d{7,15}$/.test(cleaned)) {
        throw new Error("Invalid phone number");
      }
      const cc = (countryCode || "84").replace(/\D/g, "") || "84";
      let norm = cleaned;
      if (hasPlus) {
        if ((norm.startsWith("82") || norm.startsWith("84")) && norm[2] === "0") {
          norm = norm.slice(0, 2) + norm.slice(3);
        }
      } else if (norm.startsWith("0")) {
        norm = `${cc}${norm.slice(1)}`;
      } else if (!norm.startsWith(cc) && !norm.startsWith("84") && !norm.startsWith("82")) {
        norm = `${cc}${norm}`;
      }
      const uid = `phone-${norm}`;
      return {
        uid,
        display_name: `Contact +${norm}`,
        account_name: `Contact +${norm}`,
        avatar: "",
        cover: "",
        status: "Phone lookup (Preview mode)",
        gender: null,
        sdob: "",
        phone_number: `+${norm}`,
        is_friend: DEMO_FRIENDS.has(uid),
        is_blocked: DEMO_BLOCKED.has(uid),
        is_self: false,
        mutual_groups: [],
        local_message_count: 0,
        local_media_count: 0,
        last_interaction_ts: 0,
      };
    }
    const cleanCountry = countryCode?.trim();
    return invoke<UserProfileDto>("user_find_by_phone", {
      phone,
      ...(cleanCountry ? { countryCode: cleanCountry } : {}),
    });
  },
  async listPinnedMessages(threadId: string): Promise<MessageDto[]> {
    if (!isTauri()) {
      return (DEMO_MESSAGES[threadId] ?? []).filter((m) => m.is_pinned && !m.is_recalled);
    }
    return invoke<MessageDto[]>("messages_list_pinned", { threadId });
  },
  async loadMessages(
    threadId: string,
    beforeTs?: number,
    syncRemote = false,
    beforeMsgId?: string,
  ): Promise<MessagesPage> {
    if (!isTauri()) {
      return { messages: DEMO_MESSAGES[threadId] ?? [], has_more: false };
    }
    return invoke<MessagesPage>("messages_load", {
      threadId,
      beforeTs: beforeTs ?? null,
      beforeMsgId: beforeMsgId ?? null,
      limit: 50,
      syncRemote,
    });
  },
  async loadMessagesAround(threadId: string, targetTs: number): Promise<MessagesAroundResult> {
    if (!isTauri()) {
      const all = DEMO_MESSAGES[threadId] ?? [];
      const sorted = [...all].sort((a, b) => a.ts - b.ts);
      let idx = sorted.findIndex((m) => m.ts >= targetTs);
      if (idx < 0) idx = Math.max(0, sorted.length - 1);
      const start = Math.max(0, idx - 25);
      const end = Math.min(sorted.length, idx + 1001);
      return {
        messages: sorted.slice(start, end),
        has_more: start > 0,
        has_newer: end < sorted.length,
      };
    }
    const res = await invoke<
      | (MessagesAroundResult & { has_more?: boolean })
      | (MessagesPage & { has_newer?: boolean })
      | MessageDto[]
    >("messages_load_around", { threadId, targetTs });
    if (Array.isArray(res)) {
      return { messages: res, has_more: false, has_newer: false };
    }
    return {
      messages: Array.isArray(res.messages) ? res.messages : [],
      has_more: Boolean(res.has_more),
      has_newer: Boolean(res.has_newer),
    };
  },
  async getMessageById(
    threadId: string,
    msgId: string,
    hint?: QuoteJumpHint,
  ): Promise<MessageDto | null> {
    if (!isTauri()) {
      return resolveLocalQuoteTarget(DEMO_MESSAGES[threadId] ?? [], msgId, hint);
    }
    return invoke<MessageDto | null>("message_get_by_id", {
      threadId,
      msgId,
      cliMsgId: hint?.cliMsgId ?? null,
      thumbUrl: hint?.thumbUrl ?? null,
      beforeTs: hint?.replyTs ?? null,
      attachmentUrl: hint?.attachmentUrl ?? null,
      textHint: hint?.textHint ?? null,
      targetTs: hint?.targetTs ?? null,
    });
  },
  async sendText(
    threadId: string,
    text: string,
    mentions?: OutgoingMention[],
    urgency?: number,
    textStyles?: TextStyleSpanDto[],
  ): Promise<MessageDto> {
    const cleanTextStyles = textStyles && textStyles.length > 0 ? textStyles : null;
    if (!isTauri()) {
      const msg: MessageDto = {
        msg_id: `preview-${Date.now()}`,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text,
        msg_type: "chat.text",
        ts: Date.now(),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: null,
        attachment_name: null,
        text_styles: cleanTextStyles,
        urgency: urgency === 1 || urgency === 2 ? urgency : 0,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    return invoke<MessageDto>("message_send_text", {
      threadId,
      text,
      mentions: mentions && mentions.length > 0 ? mentions : null,
      urgency: urgency === 1 || urgency === 2 ? urgency : null,
      textStyles: cleanTextStyles,
    });
  },
  async sendQuote(
    threadId: string,
    text: string,
    quoted: MessageDto,
    mentions?: OutgoingMention[],
    urgency?: number,
    textStyles?: TextStyleSpanDto[],
  ): Promise<MessageDto> {
    const cleanTextStyles = textStyles && textStyles.length > 0 ? textStyles : null;
    if (!isTauri()) {
      const msg: MessageDto = {
        msg_id: `preview-${Date.now()}`,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text,
        msg_type: "chat.text",
        ts: Date.now(),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: {
          msg_id: quoted.msg_id,
          sender_name: quoted.sender_name,
          snippet: quoted.text,
        },
        reactions: [],
        attachment_url: null,
        attachment_name: null,
        text_styles: cleanTextStyles,
        urgency: urgency === 1 || urgency === 2 ? urgency : 0,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    const attUrl = quoted.attachment_url?.trim() || "";
    const attName = quoted.attachment_name?.trim() || "";
    const cleanAttName = attName && !attName.startsWith("teza-") ? attName : "";
    const mtLower = (quoted.msg_type || "").trim().toLowerCase();
    const isVisualQuote =
      mtLower.includes("photo") ||
      mtLower.includes("sticker") ||
      mtLower.includes("doodle") ||
      mtLower.includes("video") ||
      mtLower.includes("gif") ||
      mtLower === "2" ||
      mtLower === "32" ||
      mtLower === "4" ||
      mtLower === "36" ||
      mtLower === "5" ||
      mtLower === "37" ||
      mtLower === "18" ||
      mtLower === "44" ||
      mtLower === "7" ||
      mtLower === "49";
    let quotedAttachJson: string | null = null;
    if (attUrl || cleanAttName) {
      const attachObj: Record<string, string> = {};
      if (attUrl) {
        attachObj.href = attUrl;
        if (isVisualQuote) {
          attachObj.thumb = attUrl;
        }
      }
      if (cleanAttName) {
        attachObj.title = cleanAttName;
      }
      quotedAttachJson = JSON.stringify(attachObj);
    }
    return invoke<MessageDto>("message_send_quote", {
      threadId,
      text,
      quotedMsgId: quoted.msg_id,
      mentions: mentions && mentions.length > 0 ? mentions : null,
      quotedMsgType: quoted.msg_type?.trim() || null,
      quotedAttachJson,
      urgency: urgency === 1 || urgency === 2 ? urgency : null,
      textStyles: cleanTextStyles,
    });
  },
  async forwardMessage(
    sourceThreadId: string,
    sourceMsgId: string,
    targetThreadId: string,
    fallback?: {
      text?: string;
      msgType?: string;
      attachmentUrl?: string | null;
      attachmentName?: string | null;
    },
  ): Promise<MessageDto> {
    if (!isTauri()) {
      const sourceList = DEMO_MESSAGES[sourceThreadId] ?? [];
      const source =
        sourceList.find((m) => m.msg_id === sourceMsgId) ??
        Object.values(DEMO_MESSAGES)
          .flat()
          .find((m) => m.msg_id === sourceMsgId) ??
        null;
      const msgType = source?.msg_type || fallback?.msgType || "chat.text";
      const attachmentUrl = source?.attachment_url ?? fallback?.attachmentUrl ?? null;
      const attachmentName = source?.attachment_name ?? fallback?.attachmentName ?? null;
      const text = source?.text ?? fallback?.text ?? "";
      const now = Date.now();
      const msg: MessageDto = {
        msg_id: `preview-fwd-${now}-${Math.random().toString(36).slice(2, 7)}`,
        thread_id: targetThreadId,
        sender_id: "me",
        sender_name: "Bạn",
        text,
        msg_type: msgType,
        ts: now,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: attachmentUrl,
        attachment_name: attachmentName,
      };
      DEMO_MESSAGES[targetThreadId] = [...(DEMO_MESSAGES[targetThreadId] ?? []), msg];
      const preview =
        text.trim() ||
        (attachmentName ? `[Tập tin] ${attachmentName}` : "") ||
        (msgType.includes("sticker")
          ? "[Nhãn dán]"
          : msgType.includes("photo") || msgType.includes("gif")
            ? "[Hình ảnh]"
            : msgType.includes("video")
              ? "[Video]"
              : msgType.includes("voice")
                ? "[Tin nhắn thoại]"
                : "[Tập tin]");
      touchDemoThread(targetThreadId, preview, msg.ts);
      return msg;
    }
    return invoke<MessageDto>("message_forward", {
      sourceThreadId,
      sourceMsgId,
      targetThreadId,
      fallbackText: fallback?.text ?? null,
      fallbackMsgType: fallback?.msgType ?? null,
      fallbackAttachmentUrl: fallback?.attachmentUrl ?? null,
      fallbackAttachmentName: fallback?.attachmentName ?? null,
    });
  },
  async forwardMessageBatch(
    sourceThreadId: string,
    sourceMsgId: string,
    targetThreadIds: string[],
  ): Promise<MessageDto[]> {
    if (!isTauri()) {
      const out: MessageDto[] = [];
      for (const tid of targetThreadIds) {
        out.push(await this.forwardMessage(sourceThreadId, sourceMsgId, tid));
      }
      return out;
    }
    return invoke<MessageDto[]>("messages_forward_batch", {
      sourceThreadId,
      sourceMsgId,
      targetThreadIds,
    });
  },
  async tapReaction(threadId: string, msgId: string, emoji: string): Promise<MessageDto> {
    if (!isTauri()) {
      const list = DEMO_MESSAGES[threadId] ?? [];
      const target = list.find((m) => m.msg_id === msgId);
      if (!target) throw new Error("Message not found");
      const reactions = target.reactions.map((r) => ({ ...r }));
      const actors = (target.reaction_actors ?? []).map((a) => ({ ...a }));
      const myActor = actors.find((a) => a.me && a.emoji === emoji);
      const prevMine = myActor ? myActor.count : reactions.some((r) => r.emoji === emoji && r.me) ? 1 : 0;
      const nextMine = Math.min(99, prevMine + 1);
      const delta = nextMine - prevMine;
      if (delta > 0) {
        const clicked = reactions.find((r) => r.emoji === emoji);
        if (clicked) {
          clicked.count = Math.min(999, clicked.count + delta);
          clicked.me = true;
        } else {
          reactions.push({ emoji, count: delta, me: true });
        }
        if (myActor) {
          myActor.count = nextMine;
        } else {
          actors.push({ actor_id: "me", emoji, count: nextMine, me: true });
        }
      }
      target.reactions = reactions;
      target.reaction_actors = actors;
      return {
        ...target,
        reactions: [...target.reactions],
        reaction_actors: [...actors],
      };
    }
    return invoke<MessageDto>("message_tap_reaction", { threadId, msgId, emoji });
  },
  async removeReactions(threadId: string, msgId: string): Promise<MessageDto> {
    if (!isTauri()) {
      const list = DEMO_MESSAGES[threadId] ?? [];
      const target = list.find((m) => m.msg_id === msgId);
      if (!target) throw new Error("Message not found");
      const reactions = target.reactions.map((r) => ({ ...r }));
      const actors = (target.reaction_actors ?? []).map((a) => ({ ...a }));
      const myCounts = new Map<string, number>();
      for (const a of actors) {
        if (a.me) {
          myCounts.set(a.emoji, (myCounts.get(a.emoji) ?? 0) + a.count);
        }
      }
      const nextReactions = reactions
        .map((r) => {
          const sub = myCounts.get(r.emoji) ?? (r.me ? 1 : 0);
          return {
            emoji: r.emoji,
            count: Math.max(0, r.count - sub),
            me: false,
          };
        })
        .filter((r) => r.count > 0);
      const nextActors = actors.filter((a) => !a.me);
      target.reactions = nextReactions;
      target.reaction_actors = nextActors;
      return {
        ...target,
        reactions: [...nextReactions],
        reaction_actors: [...nextActors],
      };
    }
    return invoke<MessageDto>("message_remove_reactions", { threadId, msgId });
  },
  async reactMessage(threadId: string, msgId: string, emoji: string): Promise<MessageDto> {
    if (!isTauri()) {
      const list = DEMO_MESSAGES[threadId] ?? [];
      const target = list.find((m) => m.msg_id === msgId);
      if (!target) throw new Error("Message not found");
      const reactions = target.reactions.map((r) => ({ ...r }));
      const clicked = reactions.find((r) => r.emoji === emoji);
      if (clicked?.me) {
        clicked.me = false;
        clicked.count = Math.max(0, clicked.count - 1);
      } else {
        const prevMe = reactions.find((r) => r.me);
        if (prevMe) {
          prevMe.me = false;
          prevMe.count = Math.max(0, prevMe.count - 1);
        }
        if (clicked) {
          clicked.count += 1;
          clicked.me = true;
        } else {
          reactions.push({ emoji, count: 1, me: true });
        }
      }
      target.reactions = reactions.filter((r) => r.count > 0);
      return { ...target, reactions: [...target.reactions] };
    }
    return invoke<MessageDto>("message_react", { threadId, msgId, emoji });
  },
  async recallMessage(threadId: string, msgId: string): Promise<MessageDto> {
    if (!isTauri()) {
      const list = DEMO_MESSAGES[threadId] ?? [];
      const target = list.find((m) => m.msg_id === msgId);
      if (!target) throw new Error("Message not found");
      target.is_recalled = true;
      target.text = "[Tin nhắn đã thu hồi]";
      target.attachment_url = null;
      target.attachment_name = null;
      return { ...target };
    }
    return invoke<MessageDto>("message_recall", { threadId, msgId });
  },
  async deleteMessageLocal(threadId: string, msgId: string, onlyMe = true): Promise<void> {
    if (!isTauri()) {
      DEMO_MESSAGES[threadId] = (DEMO_MESSAGES[threadId] ?? []).filter((m) => m.msg_id !== msgId);
      return;
    }
    return invoke("message_delete_local", { threadId, msgId, onlyMe });
  },
  async pickAttachmentFile(): Promise<AttachmentMeta | null> {
    if (!isTauri()) return null;
    return invoke<AttachmentMeta | null>("pick_attachment_file");
  },
  async pickAttachmentFiles(): Promise<AttachmentMeta[]> {
    if (!isTauri()) return [];
    return invoke<AttachmentMeta[]>("pick_attachment_files");
  },
  async pickAttachmentFolder(): Promise<FolderAttachmentResultDto | null> {
    if (!isTauri()) return null;
    return invoke<FolderAttachmentResultDto | null>("pick_attachment_folder");
  },
  async inspectAttachmentPath(filePath: string): Promise<AttachmentMeta> {
    if (!isTauri()) {
      const name = filePath.split(/[\\/]/).pop() || "attachment.bin";
      return {
        path: filePath,
        file_name: name,
        size_bytes: 1,
        is_image: /\.(png|jpe?g|jfif|webp|gif|bmp)$/i.test(name),
      };
    }
    return invoke<AttachmentMeta>("inspect_attachment_path", { filePath });
  },
  async readAttachmentImageDataUrl(filePath: string): Promise<string> {
    const trimmed = filePath.trim();
    if (!isTauri()) {
      if (/^data:image\//i.test(trimmed) || /^blob:/i.test(trimmed)) {
        return trimmed;
      }
      throw new Error("Local file preview is only available in the desktop app.");
    }
    return invoke<string>("read_attachment_image_data_url", { filePath: trimmed });
  },
  async getAttachmentLimits(): Promise<ShareFileLimitsDto> {
    if (!isTauri()) {
      return {
        ...DEFAULT_SHARE_FILE_LIMITS,
        restricted_ext: [...DEFAULT_SHARE_FILE_LIMITS.restricted_ext],
      };
    }
    const raw = await invoke<ShareFileLimitsDto>("attachment_get_limits");
    return normalizeShareFileLimits(raw);
  },
  async cancelAttachmentUpload(uploadId: string): Promise<boolean> {
    if (!isTauri()) {
      return false;
    }
    return invoke<boolean>("attachment_cancel_upload", { uploadId });
  },
  async onUploadProgress(cb: (payload: UploadProgressPayload) => void): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<UploadProgressPayload>("core://upload-progress", (event) => {
      cb(event.payload);
    });
  },
  async sendAttachmentPath(
    threadId: string,
    filePath: string,
    caption: string,
    attempt = 0,
    uploadId?: string,
    clientId?: number | null,
    album?: PhotoAlbumBundle | null,
    expectedAccountEpoch?: number,
  ): Promise<MessageDto> {
    if (!isTauri()) {
      const fileName = filePath.split(/[\\/]/).pop() || "attachment.bin";
      const isImage = /\.(png|jpe?g|jfif|webp|gif|bmp)$/i.test(fileName);
      const msg: MessageDto = {
        msg_id: `preview-att-${Date.now()}`,
        cli_msg_id: clientId ? String(clientId) : null,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text: isImage
          ? caption.trim() || "[Hình ảnh]"
          : caption.trim()
            ? `[Tập tin] ${fileName}\n${caption.trim()}`
            : `[Tập tin] ${fileName}`,
        msg_type: isImage ? "chat.photo" : "chat.file",
        ts: Date.now(),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: null,
        attachment_name: fileName,
        group_layout_id: album?.group_layout_id ?? null,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    return invoke<MessageDto>("message_send_attachment_path", {
      threadId,
      filePath,
      caption,
      expectedAccountEpoch: expectedAccountEpoch ?? null,
      attempt,
      uploadId: uploadId ?? null,
      clientId: clientId ?? null,
      album: album ?? null,
    });
  },
  async sendVideo(
    threadId: string,
    filePath: string,
    caption: string,
    opts?: {
      durationMs?: number;
      width?: number;
      height?: number;
      thumbBase64?: string | null;
      uploadId?: string;
      clientId?: number | null;
    },
  ): Promise<MessageDto> {
    if (!isTauri()) {
      const fileName = filePath.split(/[\\/]/).pop() || "video.mp4";
      const msg: MessageDto = {
        msg_id: `preview-vid-${Date.now()}`,
        cli_msg_id: opts?.clientId ? String(opts.clientId) : null,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text: caption.trim() || "[Video]",
        msg_type: "chat.video.msg",
        ts: Date.now(),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: null,
        attachment_name: fileName,
        duration_ms: opts?.durationMs ?? null,
        thumb_url: opts?.thumbBase64 ?? null,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    return invoke<MessageDto>("message_send_video", {
      threadId,
      filePath,
      caption,
      durationMs: opts?.durationMs ?? null,
      width: opts?.width ?? null,
      height: opts?.height ?? null,
      thumbBase64: opts?.thumbBase64 ?? null,
      uploadId: opts?.uploadId ?? null,
      clientId: opts?.clientId ?? null,
    });
  },
  async sendVoiceMessage(
    threadId: string,
    audioBase64: string,
    mimeType: string,
    durationMs?: number,
  ): Promise<MessageDto> {
    if (!isTauri()) {
      const safeMime = (mimeType || "audio/mp4").split(";")[0].trim() || "audio/mp4";
      const msg: MessageDto = {
        msg_id: `preview-voice-${Date.now()}`,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text: "[Tin nhắn thoại]",
        msg_type: "chat.voice",
        ts: Date.now(),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: audioBase64 ? `data:${safeMime};base64,${audioBase64}` : null,
        attachment_name: "voice.m4a",
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    return invoke<MessageDto>("message_send_voice", {
      threadId,
      audioBase64,
      mimeType,
      durationMs: durationMs ?? null,
    });
  },
  async abortStagedRawUpload(stageId: string): Promise<void> {
    const clean = stageId.trim();
    if (!clean || !isTauri()) return;
    await invoke("raw_attachment_stage_abort", { uploadId: clean }).catch(() => undefined);
  },
  async sendRawAttachment(
    threadId: string,
    fileName: string,
    payload: Uint8Array | Blob,
    caption: string,
    previewUrl?: string | null,
    attempt = 0,
    uploadId?: string,
    clientId?: number | null,
    stagedUploadRef?: { stageId: string | null },
    album?: PhotoAlbumBundle | null,
    videoMeta?: {
      durationMs?: number;
      width?: number;
      height?: number;
      thumbBase64?: string | null;
    } | null,
  ): Promise<MessageDto> {
    const totalLength = payload instanceof Uint8Array ? payload.byteLength : payload.size;
    if (totalLength === 0) {
      throw new Error("Tệp đính kèm rỗng (0 byte)");
    }
    const isVideo = /\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(fileName.trim());
    if (!isTauri()) {
      const isImage = /\.(png|jpe?g|jfif|webp|gif|bmp)$/i.test(fileName);
      const msg: MessageDto = {
        msg_id: `preview-raw-${Date.now()}`,
        cli_msg_id: clientId ? String(clientId) : null,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text: isImage
          ? caption.trim() || "[Hình ảnh]"
          : isVideo
            ? caption.trim() || "[Video]"
            : caption.trim()
              ? `[Tập tin] ${fileName}\n${caption.trim()}`
              : `[Tập tin] ${fileName}`,
        msg_type: isImage ? "chat.photo" : isVideo ? "chat.video.msg" : "chat.file",
        ts: Date.now(),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: previewUrl ?? null,
        attachment_name: fileName,
        duration_ms: isVideo ? Math.max(1, videoMeta?.durationMs ?? 0) : null,
        thumb_url: isVideo ? (videoMeta?.thumbBase64 ?? null) : null,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    if (!album && !isVideo && totalLength <= RAW_IPC_SINGLE_SHOT_MAX_BYTES) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const smallBytes =
        payload instanceof Uint8Array
          ? payload
          : new Uint8Array(await payload.arrayBuffer());
      return invoke<MessageDto>("message_send_base64_attachment", {
        threadId,
        fileName,
        caption,
        dataBase64: uint8ArrayToBase64(smallBytes),
        attempt,
        uploadId: uploadId ?? null,
        clientId: clientId ?? null,
      });
    }

    let stageId = stagedUploadRef?.stageId?.trim() || "";
    if (!stageId) {
      stageId = await invoke<string>("raw_attachment_stage_begin", { fileName });
      try {
        for (let offset = 0; offset < totalLength; offset += RAW_IPC_CHUNK_BYTES) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          const end = Math.min(offset + RAW_IPC_CHUNK_BYTES, totalLength);
          const slice =
            payload instanceof Uint8Array
              ? payload.subarray(offset, end)
              : new Uint8Array(await payload.slice(offset, end).arrayBuffer());
          await invoke<number>("raw_attachment_stage_chunk", {
            uploadId: stageId,
            chunkBase64: uint8ArrayToBase64(slice),
          });
        }
      } catch (err) {
        void invoke("raw_attachment_stage_abort", { uploadId: stageId }).catch(() => undefined);
        if (stagedUploadRef) {
          stagedUploadRef.stageId = null;
        }
        throw err;
      }
      if (stagedUploadRef) {
        stagedUploadRef.stageId = stageId;
      }
    }

    try {
      const sent = await invoke<MessageDto>("raw_attachment_stage_send", {
        uploadId: stageId,
        threadId,
        caption,
        attempt,
        clientId: clientId ?? null,
        progressUploadId: uploadId ?? null,
        keepOnError: Boolean(stagedUploadRef),
        album: album ?? null,
        videoDurationMs: videoMeta?.durationMs && videoMeta.durationMs > 0 ? videoMeta.durationMs : null,
        videoWidth: videoMeta?.width && videoMeta.width > 0 ? videoMeta.width : null,
        videoHeight: videoMeta?.height && videoMeta.height > 0 ? videoMeta.height : null,
        videoThumbBase64: videoMeta?.thumbBase64 ?? null,
      });
      if (stagedUploadRef) {
        stagedUploadRef.stageId = null;
      }
      return sent;
    } catch (err) {
      if (!stagedUploadRef) {
        void invoke("raw_attachment_stage_abort", { uploadId: stageId }).catch(() => undefined);
      } else {
        const lower = String(err ?? "").toLowerCase();
        if (lower.includes("không tìm thấy") || lower.includes("not found")) {
          stagedUploadRef.stageId = null;
        }
      }
      throw err;
    }
  },
  async searchGlobal(
    query: string,
    opts?: { limit?: number; excludeRecalled?: boolean; signal?: AbortSignal },
  ): Promise<SearchPreview[]> {
    const excludeRecalled = Boolean(opts?.excludeRecalled);
    const limit = opts?.limit ?? 30;
    if (!isTauri()) {
      const q = query.trim();
      if (!q) return [];
      const hiddenIds = new Set(DEMO_THREADS.filter((t) => t.is_hidden).map((t) => t.id));
      return Object.values(DEMO_MESSAGES)
        .flat()
        .filter(
          (m) =>
            !hiddenIds.has(m.thread_id) &&
            (!excludeRecalled || !m.is_recalled) &&
            matchesContiguousSearchPhrase(`${m.text}\n${m.sender_name}`, q),
        )
        .slice(0, limit);
    }
    const signal = opts?.signal;
    if (signal?.aborted) return [];
    const requestId = crypto.randomUUID();
    const cancel = () => {
      void invoke("search_cancel", { requestId }).catch(() => undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const hits = await invoke<SearchPreview[]>("search_global", {
        request: { query, limit, excludeRecalled, requestId },
      });
      return signal?.aborted ? [] : hits;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  },
  async getTranslateConfig(): Promise<TranslateConfigSummary> {
    if (!isTauri()) {
      return { ...DEMO_TRANSLATE_CONFIG };
    }
    return invoke<TranslateConfigSummary>("translate_get_config");
  },
  async saveTranslateConfig(update: TranslateConfigUpdate): Promise<TranslateConfigSummary> {
    if (!isTauri()) {
      const clearKey = update.clear_deepl_key === true;
      const newKey = (update.deepl_key ?? "").trim();
      const hasKey = clearKey ? false : newKey ? true : DEMO_TRANSLATE_CONFIG.has_deepl_key;
      const preview = clearKey
        ? ""
        : newKey
          ? `${newKey.slice(0, 4)}****`
          : DEMO_TRANSLATE_CONFIG.deepl_preview;
      DEMO_TRANSLATE_CONFIG = {
        provider: update.provider ?? "ai",
        detect_mode: update.detect_mode ?? DEMO_TRANSLATE_CONFIG.detect_mode,
        target_lang: update.target_lang,
        has_deepl_key: hasKey,
        deepl_preview: preview,
      };
      return { ...DEMO_TRANSLATE_CONFIG };
    }
    return invoke<TranslateConfigSummary>("translate_save_config", { update });
  },
  async translateMessages(
    items: { msg_id: string; text: string }[],
    targetLang?: string,
    provider?: TranslateProvider,
    forceRefresh = false,
  ): Promise<TranslationResult[]> {
    if (!isTauri()) {
      return items.map((it) => ({
        msg_id: it.msg_id,
        translated_text: `[Bản dịch mẫu -> ${targetLang || "VI"}] ${it.text}`,
        detected_source_lang: "AUTO",
      }));
    }
    return invoke<TranslationResult[]>("translate_messages", {
      items,
      targetLang: targetLang ?? null,
      provider: provider ?? null,
      forceRefresh,
    });
  },
  async translateDraftText(
    text: string,
    targetLang: string,
    provider?: TranslateProvider,
  ): Promise<DraftTranslationResult> {
    if (!isTauri()) {
      const lang = (targetLang || DEMO_TRANSLATE_CONFIG.target_lang || "EN").trim().toUpperCase();
      return {
        translated_text: `[Demo -> ${lang}] ${text}`,
        detected_source_lang: "AUTO",
        provider: provider ?? DEMO_TRANSLATE_CONFIG.provider,
      };
    }
    return invoke<DraftTranslationResult>("translate_draft_text", {
      text,
      targetLang,
      provider: provider ?? null,
    });
  },
  async clearTranslateCache(msgIds?: string[], targetLang?: string): Promise<number> {
    if (!isTauri()) return 0;
    return invoke<number>("translate_clear_cache", {
      msgIds: msgIds ?? null,
      targetLang: targetLang ?? null,
    });
  },
  async saveRemoteFile(
    url: string,
    suggestedName: string,
    downloadId?: string,
    opts?: { threadId?: string; msgId?: string; previewOnly?: boolean },
  ): Promise<SavedFileResultDto | null> {
    const trimmed = url.trim();
    const targetUrl =
      /^data:/i.test(trimmed) || /^blob:/i.test(trimmed)
        ? trimmed
        : trimmed.replace(/\\\//g, "/").replace(/^\/\//, "https://");
    if (!isTauri()) {
      const a = document.createElement("a");
      a.href = targetUrl;
      a.download = ensureDownloadFileName(suggestedName, targetUrl, opts);
      a.target = "_blank";
      a.rel = "noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
      return null;
    }
    return invoke<SavedFileResultDto | null>("save_remote_file", {
      url: targetUrl,
      suggestedName,
      previewOnly: Boolean(opts?.previewOnly),
      downloadId: downloadId ?? null,
      ...(opts?.threadId ? { threadId: opts.threadId } : {}),
      ...(opts?.msgId ? { msgId: opts.msgId } : {}),
    });
  },
  async openSavedFile(path: string): Promise<void> {
    if (!isTauri()) return;
    return invoke("open_saved_file", { path });
  },
  async revealSavedFile(path: string): Promise<void> {
    if (!isTauri()) return;
    return invoke("reveal_saved_file", { path });
  },
  async openMessageSavedFile(threadId: string, msgId: string): Promise<SavedFileOpenResultDto> {
    if (!isTauri()) return { status: "missing", path: null };
    return invoke<SavedFileOpenResultDto>("open_message_saved_file", { threadId, msgId });
  },
  async revealMessageSavedFile(threadId: string, msgId: string): Promise<SavedFileOpenResultDto> {
    if (!isTauri()) return { status: "missing", path: null };
    return invoke<SavedFileOpenResultDto>("reveal_message_saved_file", { threadId, msgId });
  },
  async fetchImageDataUrl(url: string): Promise<string> {
    const trimmed = url.trim();
    if (
      !isTauri() ||
      /^data:(?:image|audio|video)\//i.test(trimmed) ||
      /^blob:/i.test(trimmed)
    ) {
      return trimmed;
    }
    const normalized = trimmed.replace(/\\\//g, "/").replace(/^\/\//, "https://");
    return invoke<string>("fetch_image_data_url", { url: normalized });
  },
  async fetchZInstantContent(
    dataUrl: string,
    checksum?: string,
    bundleData?: Record<string, unknown> | null,
  ): Promise<ZInstantHydratedContentDto | null> {
    const trimmed = (dataUrl || "").trim();
    if (!trimmed || !isTauri()) {
      return null;
    }
    const cacheKey = `${trimmed}|${checksum || ""}|${bundleData ? JSON.stringify(bundleData) : ""}`;
    const existing = ZINSTANT_HYDRATE_CACHE.get(cacheKey);
    if (existing) {
      return existing;
    }
    const pending = invoke<ZInstantHydratedContentDto>("fetch_zinstant_content", {
      dataUrl: trimmed,
      checksum: checksum || null,
      bundleData: bundleData ?? null,
    }).catch(() => {
      ZINSTANT_HYDRATE_CACHE.delete(cacheKey);
      return null;
    });
    if (ZINSTANT_HYDRATE_CACHE.size > 200) {
      const oldest = ZINSTANT_HYDRATE_CACHE.keys().next().value;
      if (oldest) ZINSTANT_HYDRATE_CACHE.delete(oldest);
    }
    ZINSTANT_HYDRATE_CACHE.set(cacheKey, pending);
    return pending;
  },
  async fetchXmlFileText(
    url: string,
    suggestedName?: string | null,
    threadId?: string | null,
    msgId?: string | null,
  ): Promise<string> {
    const trimmed = (url || "").trim();
    if (!trimmed) {
      throw new Error("Đường dẫn tệp XML trống");
    }
    if (!isTauri()) {
      const resp = await fetch(trimmed);
      if (!resp.ok) {
        throw new Error(`Không tải được tệp XML (HTTP ${resp.status})`);
      }
      return resp.text();
    }
    return invoke<string>("fetch_xml_file_text", {
      url: trimmed,
      suggestedName: suggestedName?.trim() || null,
      threadId: threadId?.trim() || null,
      msgId: msgId?.trim() || null,
    });
  },
  async togglePinMessage(
    threadId: string,
    msgId: string,
    pinned: boolean,
  ): Promise<MessageDto> {
    if (!isTauri()) {
      const list = DEMO_MESSAGES[threadId] ?? [];
      const target = list.find((m) => m.msg_id === msgId);
      if (!target) throw new Error("Message not found");
      target.is_pinned = pinned;
      return { ...target };
    }
    return invoke<MessageDto>("message_toggle_pin", { threadId, msgId, pinned });
  },
  async listStickers(): Promise<StickerItem[]> {
    if (!isTauri()) {
      const glyphs = ["😀", "🎉", "❤️", "👍", "🔥", "😂", "🥳", "✨", "🤩", "🙏", "☕", "🚀"];
      return glyphs.map((glyph, idx) => {
        const id = idx + 1;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" rx="24" fill="#1e293b"/><text x="60" y="76" text-anchor="middle" font-size="60">${glyph}</text></svg>`;
        return {
          id,
          cate_id: 0,
          sticker_type: 1,
          url: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`,
          category: "Mặc định",
        };
      });
    }
    return invoke<StickerItem[]>("stickers_list");
  },
  async searchStickers(keyword: string): Promise<StickerItem[]> {
    if (!isTauri()) {
      return this.listStickers();
    }
    return invoke<StickerItem[]>("stickers_search", { keyword });
  },
  async suggestStickers(keyword: string, limit = 32): Promise<StickerSuggestResult> {
    const trimmed = keyword.trim();
    if (!trimmed) {
      return { items: [], gifs: [], matched_keyword: null, source: "remote", degraded: false };
    }
    if (!isTauri()) {
      const all = await this.listStickers();
      return {
        items: all.slice(0, Math.max(1, Math.min(limit, 16))),
        gifs: [],
        matched_keyword: trimmed,
        source: "remote",
        degraded: false,
      };
    }
    const res = await invoke<StickerSuggestResult | StickerItem[]>("stickers_suggest", {
      keyword: trimmed,
      limit,
    });
    if (Array.isArray(res)) {
      return { items: res, gifs: [], matched_keyword: null, source: "remote", degraded: false };
    }
    return {
      items: Array.isArray(res?.items) ? res.items : [],
      gifs: Array.isArray(res?.gifs) ? res.gifs : [],
      matched_keyword: res?.matched_keyword ?? null,
      source: res?.source ?? "remote",
      degraded: Boolean(res?.degraded),
    };
  },
  async sendSticker(threadId: string, sticker: StickerItem): Promise<MessageDto> {
    if (!isTauri()) {
      const msg: MessageDto = {
        msg_id: `preview-stk-${Date.now()}`,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text: "[Nhãn dán]",
        msg_type: "chat.sticker",
        ts: Date.now(),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: sticker.url,
        attachment_name: `sticker_${sticker.cate_id}_${sticker.id}.png`,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, "[Nhãn dán]", msg.ts);
      return msg;
    }
    return invoke<MessageDto>("message_send_sticker", {
      threadId,
      stickerId: sticker.id,
      cateId: sticker.cate_id,
      stickerType: sticker.sticker_type,
    });
  },
  async listGifs(): Promise<GifItem[]> {
    if (!isTauri()) {
      const demoSeeds = [
        { id: "demo-gif-haha", title: "Haha cười vỡ bụng", label: "HAHA", bg: "#f59e0b", fg: "#1e1b4b", cat: "Gợi ý" },
        { id: "demo-gif-love", title: "Love thả tim yêu thương", label: "LOVE", bg: "#ec4899", fg: "#ffffff", cat: "Gợi ý" },
        { id: "demo-gif-ok", title: "OK chốt đơn chuẩn luôn", label: "OK!", bg: "#10b981", fg: "#052e16", cat: "Gợi ý" },
        { id: "demo-gif-hi", title: "Hi xin chào mọi người", label: "HI 👋", bg: "#38bdf8", fg: "#082f49", cat: "Gần đây" },
        { id: "demo-gif-thanks", title: "Thanks cảm ơn nhiều", label: "THANKS", bg: "#8b5cf6", fg: "#ffffff", cat: "Gợi ý" },
        { id: "demo-gif-cute", title: "Cute dễ thương quá", label: "CUTE", bg: "#fb7185", fg: "#ffffff", cat: "Gần đây" },
      ];
      return demoSeeds.map((item) => {
        const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='240' height='140' viewBox='0 0 240 140'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0%' stop-color='${item.bg}'/><stop offset='100%' stop-color='#0f172a'/></linearGradient></defs><rect width='240' height='140' rx='18' fill='url(#g)'/><text x='120' y='80' text-anchor='middle' font-size='28' font-weight='800' font-family='Segoe UI,Arial,sans-serif' fill='${item.fg}'>${item.label}</text></svg>`;
        const dataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
        return {
          id: item.id,
          url: dataUrl,
          preview_url: dataUrl,
          title: item.title,
          width: 240,
          height: 140,
          category: item.cat,
          source: "demo",
        };
      });
    }
    return invoke<GifItem[]>("gifs_list");
  },
  async searchGifs(keyword: string): Promise<GifItem[]> {
    const trimmed = keyword.trim();
    if (!isTauri()) {
      const all = await this.listGifs();
      if (!trimmed) return all;
      const q = trimmed.toLowerCase();
      return all.filter((g) => `${g.title ?? ""} ${g.id}`.toLowerCase().includes(q));
    }
    return invoke<GifItem[]>("gifs_search", { keyword: trimmed });
  },
  async sendGif(
    threadId: string,
    gif: GifItem,
    caption = "",
    attempt = 0,
    clientId?: number | null,
  ): Promise<MessageDto> {
    if (!isTauri()) {
      const msg: MessageDto = {
        msg_id: `preview-gif-${Date.now()}`,
        cli_msg_id: clientId ? String(clientId) : null,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text: caption.trim() || "[Ảnh GIF]",
        msg_type: "chat.gif",
        ts: Date.now(),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: gif.url,
        attachment_name: `${gif.id || "teza-gif"}.gif`,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    return invoke<MessageDto>("message_send_gif", {
      threadId,
      gifUrl: gif.url,
      title: gif.title ?? "",
      caption,
      attempt,
      clientId: clientId ?? null,
      width: gif.width ?? 0,
      height: gif.height ?? 0,
      previewUrl: gif.preview_url ?? "",
    });
  },
  async sendContactCard(
    threadId: string,
    contact: {
      userId: string;
      displayName?: string;
      avatar?: string;
      phoneNumber?: string;
    },
  ): Promise<MessageDto> {
    if (!isTauri()) {
      const cleanName = (contact.displayName || "").trim();
      const cleanPhone = (contact.phoneNumber || "").trim();
      const meta = JSON.stringify({
        userId: contact.userId.trim(),
        displayName: cleanName,
        avatar: (contact.avatar || "").trim(),
        phone: cleanPhone,
        qrCodeUrl: "",
      });
      const msg: MessageDto = {
        msg_id: `preview-card-${Date.now()}`,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text: cleanName ? `Danh thiếp: ${cleanName}` : "[Danh thiếp]",
        msg_type: "chat.card",
        ts: Date.now(),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: null,
        attachment_name: `teza-card:${meta}`,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    return invoke<MessageDto>("message_send_contact_card", {
      threadId,
      contactUserId: contact.userId,
      displayName: contact.displayName ?? null,
      avatar: contact.avatar ?? null,
      phoneNumber: contact.phoneNumber?.trim() || null,
    });
  },
  async getNetworkHealth(): Promise<NetworkHealthDto> {
    if (!isTauri()) {
      return {
        tier: "normal",
        is_slow: false,
        ewma_bytes_per_sec: null,
        recent_timeouts: 0,
        reason: null,
        updated_at_ms: 0,
      };
    }
    return invoke<NetworkHealthDto>("get_network_health");
  },
  async getRelayConfig(): Promise<RelayConfigSummary> {
    if (!isTauri()) {
      return {
        enabled: false,
        mode: "socks5",
        host: "10.7.12.233",
        port: 1088,
        username: "teza",
        has_password: false,
        password_preview: "",
        route_webview_media: true,
      };
    }
    return invoke<RelayConfigSummary>("relay_get_config");
  },
  async saveRelayConfig(update: RelayConfigUpdate): Promise<RelayConfigSummary> {
    if (!isTauri()) {
      return {
        enabled: update.enabled,
        mode: update.mode,
        host: update.host,
        port: update.port,
        username: update.username,
        has_password: !!update.password && !update.clear_password,
        password_preview: update.password && !update.clear_password ? "••••••••" : "",
        route_webview_media: update.route_webview_media ?? true,
      };
    }
    return invoke<RelayConfigSummary>("relay_save_config", { update });
  },
  async testRelayConnection(update?: RelayConfigUpdate): Promise<RelayTestResult> {
    if (!isTauri()) {
      return { latency_ms: 28 };
    }
    return invoke<RelayTestResult>("relay_test_connection", { update: update ?? null });
  },
  async checkAppUpdate(): Promise<AppUpdateInfo | null> {
    if (!isTauri()) return null;
    return invoke<AppUpdateInfo | null>("app_check_update");
  },
  async installAppUpdate(): Promise<void> {
    if (!isTauri()) return;
    return invoke("app_install_update");
  },
  async getLocalErrorLogConfig(): Promise<ErrorLogConfigDto> {
    if (!isTauri()) return { enabled: false };
    return invoke<ErrorLogConfigDto>("error_log_get_config");
  },
  async setLocalErrorLogConfig(enabled: boolean): Promise<ErrorLogConfigDto> {
    if (!isTauri()) return { enabled };
    return invoke<ErrorLogConfigDto>("error_log_set_config", { enabled });
  },
  async listLocalErrorLogs(): Promise<ErrorLogEntryDto[]> {
    if (!isTauri()) return [];
    return invoke<ErrorLogEntryDto[]>("error_log_list");
  },
  async recordFrontendError(input: {
    errorClass: "bug" | "protocol_drift" | "environment" | "storage_full";
    component: string;
    errorCode: string;
    message: string;
    location?: string | null;
  }): Promise<void> {
    if (!isTauri()) return;
    try {
      await invoke("error_log_record_frontend", {
        errorClass: input.errorClass,
        component: input.component,
        errorCode: input.errorCode,
        message: input.message,
        location: input.location ?? null,
      });
    } catch {
    }
  },
  async clearLocalErrorLogs(): Promise<void> {
    if (!isTauri()) return;
    return invoke("error_log_clear");
  },
  async buildLocalErrorReport(): Promise<string> {
    if (!isTauri()) return "Teza demo mode — no local diagnostic errors.";
    return invoke<string>("error_log_build_report");
  },
  async setCloseToTray(enabled: boolean): Promise<void> {
    if (!isTauri()) return;
    return invoke("app_set_close_to_tray", { enabled });
  },
  async getAutoStartConfig(): Promise<AutoStartStatusDto> {
    if (!isTauri()) {
      return { ...DEMO_AUTOSTART_STATUS };
    }
    return invoke<AutoStartStatusDto>("app_get_autostart_config");
  },
  async setAutoStartConfig(
    enabled: boolean,
    startMinimized: boolean,
  ): Promise<AutoStartStatusDto> {
    if (!isTauri()) {
      DEMO_AUTOSTART_STATUS = {
        ...DEMO_AUTOSTART_STATUS,
        enabled,
        start_minimized: startMinimized,
        disabled_by_os: false,
      };
      return { ...DEMO_AUTOSTART_STATUS };
    }
    return invoke<AutoStartStatusDto>("app_set_autostart_config", {
      enabled,
      startMinimized,
    });
  },
  async setUnreadBadge(
    windowUnread: number,
    totalUnread?: number | null,
    isLocked?: boolean,
  ): Promise<void> {
    if (!isTauri()) return;
    return invoke("app_set_unread_badge", {
      windowUnread: Math.max(0, Math.floor(windowUnread)),
      totalUnread:
        typeof totalUnread === "number" ? Math.max(0, Math.floor(totalUnread)) : null,
      isLocked: Boolean(isLocked),
    });
  },
  async appSetPasscodeLocked(locked: boolean): Promise<void> {
    if (!isTauri()) return;
    return invoke("app_set_passcode_locked", { locked });
  },
  async appGetPasscodeLocked(): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("app_get_passcode_locked");
  },
  async appGetPasscodeConfig(): Promise<PasscodeConfig | null> {
    if (!isTauri()) return null;
    return invoke<PasscodeConfig | null>("app_get_passcode_config");
  },
  async appSavePasscodeConfig(config: PasscodeConfig): Promise<void> {
    if (!isTauri()) return;
    return invoke("app_save_passcode_config", { config });
  },
  async getAppChangelog(): Promise<string> {
    if (!isTauri()) return "";
    return invoke<string>("app_get_changelog");
  },
  async openChatPopoutWindow(threadId: string, title?: string): Promise<string> {
    if (!isTauri()) {
      throw new Error("Tính năng mở cửa sổ chat riêng chỉ khả dụng trên ứng dụng Teza Desktop.");
    }
    return invoke<string>("open_chat_popout_window", {
      threadId,
      title: title?.trim() || null,
    });
  },
  async focusMainWindowThread(threadId: string): Promise<void> {
    if (!isTauri()) return;
    return invoke("focus_main_window_thread", { threadId });
  },
  async listOpenChatPopoutWindows(): Promise<string[]> {
    if (!isTauri()) return [];
    return invoke<string[]>("list_open_chat_popout_windows");
  },
  async mediaViewerOpen(
    items: Array<{
      url: string;
      title: string;
      kind?: "image" | "video";
      thumbUrl?: string;
      previewOnly?: boolean;
      threadId?: string;
      msgId?: string;
      initialTime?: number;
    }>,
    activeIndex: number,
  ): Promise<void> {
    if (!isTauri()) {
      throw new Error("Standalone media viewer is only available on Teza Desktop.");
    }
    return invoke("media_viewer_open", { items, activeIndex });
  },
  async mediaViewerGetState(): Promise<{
    items: Array<{
      url: string;
      title: string;
      kind?: "image" | "video";
      thumbUrl?: string;
      previewOnly?: boolean;
      threadId?: string;
      msgId?: string;
      initialTime?: number;
    }>;
    activeIndex: number;
    alwaysOnTop: boolean;
  } | null> {
    if (!isTauri()) return null;
    return invoke("media_viewer_get_state");
  },
  async mediaViewerHide(): Promise<void> {
    if (!isTauri()) return;
    return invoke("media_viewer_hide");
  },
  async mediaViewerSetAlwaysOnTop(enabled: boolean): Promise<boolean> {
    if (!isTauri()) return enabled;
    return invoke<boolean>("media_viewer_set_always_on_top", { enabled });
  },
  async mediaViewerSetTitle(title: string, index: number, total: number): Promise<void> {
    if (!isTauri()) return;
    return invoke("media_viewer_set_title", { title, index, total });
  },
  async mediaViewerJumpToMessage(threadId: string, msgId: string): Promise<void> {
    if (!isTauri()) return;
    return invoke("media_viewer_jump_to_message", { threadId, msgId });
  },
  async mediaViewerOpenVideoPip(payload: {
    url: string;
    title: string;
    threadId?: string;
    msgId?: string;
    initialTime?: number;
    autoPlay: boolean;
  }): Promise<void> {
    if (!isTauri()) return;
    return invoke("media_viewer_open_video_pip", { payload });
  },
  async onMediaViewerUpdate(
    cb: (state: {
      items: Array<{
        url: string;
        title: string;
        kind?: "image" | "video";
        thumbUrl?: string;
        previewOnly?: boolean;
        threadId?: string;
        msgId?: string;
        initialTime?: number;
      }>;
      activeIndex: number;
      alwaysOnTop: boolean;
    }) => void,
  ): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen("core://media-viewer-update", (event) => {
      cb(
        event.payload as {
          items: Array<{
            url: string;
            title: string;
            kind?: "image" | "video";
            thumbUrl?: string;
            previewOnly?: boolean;
            threadId?: string;
            msgId?: string;
            initialTime?: number;
          }>;
          activeIndex: number;
          alwaysOnTop: boolean;
        },
      );
    });
  },
  async onMediaViewerClear(cb: () => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen("core://media-viewer-clear", () => {
      cb();
    });
  },
  async onMediaViewerJump(
    cb: (payload: { threadId: string; msgId: string }) => void,
  ): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<{ threadId: string; msgId: string }>("core://media-viewer-jump", (event) => {
      cb(event.payload);
    });
  },
  async onMediaViewerPip(
    cb: (payload: {
      url: string;
      title: string;
      threadId?: string;
      msgId?: string;
      initialTime?: number;
      autoPlay: boolean;
    }) => void,
  ): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen("core://media-viewer-pip", (event) => {
      cb(
        event.payload as {
          url: string;
          title: string;
          threadId?: string;
          msgId?: string;
          initialTime?: number;
          autoPlay: boolean;
        },
      );
    });
  },
  async webappOpen(
    id: string,
    url: string,
    bounds: { x: number; y: number; width: number; height: number },
  ): Promise<void> {
    if (!isTauri()) return;
    return invoke("webapp_open", {
      id,
      url,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    });
  },
  async webappSetBounds(
    id: string,
    bounds: { x: number; y: number; width: number; height: number },
  ): Promise<void> {
    if (!isTauri()) return;
    return invoke("webapp_set_bounds", {
      id,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    });
  },
  async webappHideAll(): Promise<void> {
    if (!isTauri()) return;
    return invoke("webapp_hide_all");
  },
  async webappClose(id: string): Promise<void> {
    if (!isTauri()) return;
    return invoke("webapp_close", { id });
  },
  async webappNavigate(
    id: string,
    action: "back" | "forward" | "reload" | "home",
    url?: string,
  ): Promise<void> {
    if (!isTauri()) return;
    return invoke("webapp_navigate", {
      id,
      action,
      url: url ?? null,
    });
  },
  async listWebAppAccounts(appId?: string, origin?: string): Promise<WebAppAccountDto[]> {
    if (!isTauri()) {
      return filterDemoWebAppAccounts(DEMO_WEBAPP_ACCOUNTS, appId, origin);
    }
    return invoke<WebAppAccountDto[]>("webapp_accounts_list", {
      appId: appId ?? null,
      origin: origin ?? null,
    });
  },
  async saveWebAppAccount(input: WebAppAccountInput): Promise<WebAppAccountDto> {
    if (!isTauri()) {
      const { next, saved } = upsertDemoWebAppAccount(DEMO_WEBAPP_ACCOUNTS, input);
      DEMO_WEBAPP_ACCOUNTS = next;
      return saved;
    }
    return invoke<WebAppAccountDto>("webapp_accounts_save", { input });
  },
  async deleteWebAppAccount(id: string): Promise<void> {
    if (!isTauri()) {
      DEMO_WEBAPP_ACCOUNTS = DEMO_WEBAPP_ACCOUNTS.filter((acc) => acc.id !== id);
      return;
    }
    return invoke("webapp_accounts_delete", { id });
  },
  async fillWebAppAccount(
    appId: string,
    accountId: string,
    submit?: boolean,
  ): Promise<void> {
    if (!isTauri()) return;
    return invoke("webapp_account_fill", {
      appId,
      accountId,
      submit: submit ?? false,
    });
  },
  async openExternalUrl(url: string): Promise<void> {
    if (!isTauri()) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    return invoke("open_external_url", { url });
  },
  async addGroupMembers(
    threadId: string,
    memberIds: string[],
  ): Promise<AddGroupMembersResultDto> {
    if (!isTauri()) {
      return {
        added: memberIds,
        pending: [],
        failed: [],
        message: "",
      };
    }
    return invoke<AddGroupMembersResultDto>("group_add_members", {
      threadId,
      memberIds,
    });
  },
  async createReminder(
    threadId: string,
    title: string,
    startTimeMs: number,
    repeat: number,
  ): Promise<MessageDto> {
    if (!isTauri()) {
      const now = Date.now();
      const meta = JSON.stringify({
        title: title.trim(),
        startTime: startTimeMs,
        repeat,
        reminderId: `demo-rem-${now}`,
      });
      const msg: MessageDto = {
        msg_id: `demo-rem-${now}`,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text: `Nhắc hẹn: ${title.trim()}`,
        msg_type: "chat.reminder",
        ts: now,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: null,
        attachment_name: `teza-reminder:${meta}`,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      const remId = `demo-rem-${now}`;
      const thread = DEMO_THREADS.find((t) => t.id === threadId);
      const isOneOnOne = thread ? thread.kind !== "group" : false;
      const topicItem: BoardTopicItemDto = {
        id: remId,
        group_id: threadId,
        kind: "reminder",
        topic_type: 0,
        title: title.trim(),
        extra: "",
        emoji: "⏰",
        color: 0,
        start_time: startTimeMs,
        duration: 0,
        repeat,
        repeat_rule: "",
        is_pinned: false,
        creator_id: "me",
        editor_id: "me",
        create_time: now,
        edit_time: now,
        accept_members: isOneOnOne ? [] : ["me"],
        reject_members: [],
        my_response: isOneOnOne ? 0 : 1,
        is_one_on_one: isOneOnOne,
      };
      DEMO_BOARD_TOPICS[threadId] = [topicItem, ...(DEMO_BOARD_TOPICS[threadId] ?? [])];
      emitDemoBoardUpdated({
        thread_id: threadId,
        kind: "reminder",
        action: "create",
        topic_id: remId,
      });
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    return invoke<MessageDto>("reminder_create", {
      threadId,
      title,
      startTimeMs,
      repeat,
    });
  },
  async createPoll(
    threadId: string,
    question: string,
    options: string[],
    expiredTimeMs: number,
    allowMulti: boolean,
    allowAddOption: boolean,
    isAnonymous: boolean,
  ): Promise<MessageDto> {
    if (!isTauri()) {
      const now = Date.now();
      const dto: PollDto = {
        poll_id: now,
        question: question.trim(),
        options: options
          .map((o) => o.trim())
          .filter(Boolean)
          .map((content, idx) => ({
            id: idx + 1,
            content,
            votes: 0,
            voted: false,
          })),
        allow_multi: allowMulti,
        allow_add_option: allowAddOption,
        is_anonymous: isAnonymous,
        expired_time: expiredTimeMs,
        closed: false,
      };
      const msg: MessageDto = {
        msg_id: `demo-poll-${now}`,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text: `Bình chọn: ${dto.question}`,
        msg_type: "chat.poll",
        ts: now,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: null,
        attachment_name: `teza-poll:${JSON.stringify(dto)}`,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    return invoke<MessageDto>("poll_create", {
      threadId,
      question,
      options,
      expiredTimeMs,
      allowMulti,
      allowAddOption,
      isAnonymous,
    });
  },
  async getPollDetail(
    pollId: number,
    threadId?: string,
    msgId?: string,
  ): Promise<PollDto> {
    if (!isTauri()) {
      const list = threadId ? DEMO_MESSAGES[threadId] ?? [] : Object.values(DEMO_MESSAGES).flat();
      const found = list.find((m) => {
        if (msgId && m.msg_id === msgId) return true;
        const raw = m.attachment_name?.replace(/^teza-poll:/, "");
        if (!raw || !m.attachment_name?.startsWith("teza-poll:")) return false;
        try {
          return (JSON.parse(raw) as Partial<PollDto>).poll_id === pollId;
        } catch {
          return false;
        }
      });
      const raw = found?.attachment_name?.replace(/^teza-poll:/, "");
      if (raw) return JSON.parse(raw) as PollDto;
      throw new Error("Không tìm thấy bình chọn");
    }
    return invoke<PollDto>("poll_get_detail", {
      pollId,
      threadId: threadId ?? null,
      msgId: msgId ?? null,
    });
  },
  async votePoll(
    pollId: number,
    optionIds: number[],
    threadId?: string,
    msgId?: string,
  ): Promise<PollDto> {
    if (!isTauri()) {
      const list = threadId ? DEMO_MESSAGES[threadId] ?? [] : Object.values(DEMO_MESSAGES).flat();
      const found = list.find((m) => {
        if (msgId && m.msg_id === msgId) return true;
        const raw = m.attachment_name?.replace(/^teza-poll:/, "");
        if (!raw || !m.attachment_name?.startsWith("teza-poll:")) return false;
        try {
          return (JSON.parse(raw) as Partial<PollDto>).poll_id === pollId;
        } catch {
          return false;
        }
      });
      const raw = found?.attachment_name?.replace(/^teza-poll:/, "");
      if (!found || !raw) throw new Error("Không tìm thấy bình chọn");
      const poll = JSON.parse(raw) as PollDto;
      const picked = new Set(optionIds);
      const next: PollDto = {
        ...poll,
        options: poll.options.map((opt) => {
          const willVote = picked.has(opt.id);
          const delta = (willVote ? 1 : 0) - (opt.voted ? 1 : 0);
          return {
            ...opt,
            voted: willVote,
            votes: Math.max(0, opt.votes + delta),
          };
        }),
      };
      found.attachment_name = `teza-poll:${JSON.stringify(next)}`;
      return next;
    }
    return invoke<PollDto>("poll_vote", {
      pollId,
      optionIds,
      threadId: threadId ?? null,
      msgId: msgId ?? null,
    });
  },
  async addPollOptions(
    threadId: string,
    pollId: number,
    newOptions: string[],
    votedOptionIds: number[],
    msgId?: string,
  ): Promise<PollDto> {
    if (!isTauri()) {
      const list = DEMO_MESSAGES[threadId] ?? [];
      const found = list.find((m) => {
        if (msgId && m.msg_id === msgId) return true;
        if (!m.attachment_name?.startsWith("teza-poll:")) return false;
        try {
          return (JSON.parse(m.attachment_name.slice("teza-poll:".length)) as Partial<PollDto>).poll_id === pollId;
        } catch {
          return false;
        }
      });
      if (!found || !found.attachment_name?.startsWith("teza-poll:")) {
        throw new Error("Không tìm thấy bình chọn");
      }
      const poll = JSON.parse(found.attachment_name.slice("teza-poll:".length)) as PollDto;
      const cleaned = newOptions.map((o) => o.trim()).filter(Boolean);
      const maxId = poll.options.reduce((acc, o) => Math.max(acc, o.id), 0);
      const keepVoted = new Set(poll.allow_multi ? votedOptionIds : []);
      const existingUpdated = poll.options.map((opt) => {
        const willVote = keepVoted.has(opt.id);
        const delta = (willVote ? 1 : 0) - (opt.voted ? 1 : 0);
        return {
          ...opt,
          voted: willVote,
          votes: Math.max(0, opt.votes + delta),
        };
      });
      const appended = cleaned.map((content, idx) => ({
        id: maxId + idx + 1,
        content,
        votes: 1,
        voted: true,
      }));
      const next: PollDto = {
        ...poll,
        options: [...existingUpdated, ...appended],
      };
      found.attachment_name = `teza-poll:${JSON.stringify(next)}`;
      return next;
    }
    return invoke<PollDto>("poll_add_options", {
      threadId,
      pollId,
      newOptions,
      votedOptionIds,
      msgId: msgId ?? null,
    });
  },
  async lockPoll(threadId: string, pollId: number, msgId?: string): Promise<PollDto> {
    if (!isTauri()) {
      const list = DEMO_MESSAGES[threadId] ?? [];
      const found = list.find((m) => {
        if (msgId && m.msg_id === msgId) return true;
        if (!m.attachment_name?.startsWith("teza-poll:")) return false;
        try {
          return (JSON.parse(m.attachment_name.slice("teza-poll:".length)) as Partial<PollDto>).poll_id === pollId;
        } catch {
          return false;
        }
      });
      if (!found || !found.attachment_name?.startsWith("teza-poll:")) {
        throw new Error("Không tìm thấy bình chọn");
      }
      const poll = JSON.parse(found.attachment_name.slice("teza-poll:".length)) as PollDto;
      const next: PollDto = { ...poll, closed: true };
      found.attachment_name = `teza-poll:${JSON.stringify(next)}`;
      return next;
    }
    return invoke<PollDto>("poll_lock", {
      threadId,
      pollId,
      msgId: msgId ?? null,
    });
  },
  async captureScreen(opts?: {
    hideWindow?: boolean;
    monitorIndex?: number | null;
    captureAll?: boolean;
  }): Promise<ScreenCaptureDto> {
    if (!isTauri()) {
      throw new Error("Chức năng chụp ảnh màn hình chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<ScreenCaptureDto>("capture_screen", {
      hideWindow: opts?.hideWindow ?? true,
      monitorIndex: opts?.monitorIndex ?? null,
      captureAll: opts?.captureAll ?? false,
    });
  },
  async captureScreenRegion(opts?: {
    hideWindow?: boolean;
    labels?: RegionOverlayLabelsDto;
  }): Promise<RegionCaptureDto> {
    if (!isTauri()) {
      throw new Error("Chức năng chụp ảnh màn hình chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<RegionCaptureDto>("capture_screen_region", {
      hideWindow: opts?.hideWindow ?? true,
      labels: opts?.labels ?? null,
    });
  },
  async captureSetActiveChat(context: CaptureChatContext): Promise<void> {
    if (!isTauri()) return;
    await invoke("capture_set_active_chat", {
      context: { ...context, windowInstance: getCaptureWindowInstance() },
    });
  },
  async captureOverlayStart(
    opts: CaptureChatContext & { hideWindow: boolean },
  ): Promise<DesktopCaptureSessionDto | null> {
    if (!isTauri()) {
      throw new Error("Chức năng chụp ảnh màn hình chỉ khả dụng trên ứng dụng desktop");
    }
    const { hideWindow, ...context } = opts;
    return invoke<DesktopCaptureSessionDto | null>("capture_overlay_start", {
      hideWindow,
      context: { ...context, windowInstance: getCaptureWindowInstance() },
    });
  },
  async captureOverlayGetSession(): Promise<DesktopCaptureSessionDto | null> {
    if (!isTauri()) return null;
    return invoke<DesktopCaptureSessionDto | null>("capture_overlay_get_session");
  },
  async captureOverlayReady(sessionId: string): Promise<void> {
    if (!isTauri()) return;
    await invoke("capture_overlay_ready", { sessionId });
  },
  async captureOverlayComplete(payload: CaptureOverlayCompletePayload): Promise<void> {
    if (!isTauri()) return;
    await invoke("capture_overlay_complete", { payload });
  },
  async onCaptureOverlayResult(
    signal: AbortSignal,
    cb: (event: CaptureOverlayResultEvent) => void,
  ): Promise<void> {
    if (!isTauri() || signal.aborted) return;
    const owner = getCurrentWebviewWindow();
    type Notice = Pick<CaptureOverlayResultEvent, "session_id" | "target_window_label">;
    const unlisten = await owner.listen<Notice>("teza://capture-result", ({ payload }) => {
      if (signal.aborted || !payload?.session_id || payload.target_window_label !== owner.label) return;
      void invoke<CaptureOverlayResultEvent | null>("capture_overlay_claim_result", {
        sessionId: payload.session_id,
        windowInstance: getCaptureWindowInstance(),
      })
        .then((result) => {
          if (signal.aborted || result?.session_id !== payload.session_id) return;
          if (result.target_window_label === owner.label) cb(result);
        })
        .catch(() => undefined);
    });
    if (signal.aborted) unlisten();
    else signal.addEventListener("abort", unlisten, { once: true });
  },
  async captureSaveRgbaTemp(
    width: number,
    height: number,
    rgba: Uint8Array,
  ): Promise<CaptureSavedFileDto> {
    if (!isTauri()) {
      throw new Error("Chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CaptureSavedFileDto>("capture_save_rgba_temp", rgba, {
      headers: {
        "x-teza-width": String(width),
        "x-teza-height": String(height),
      },
    });
  },
  async captureSaveRgbaDialog(
    width: number,
    height: number,
    rgba: Uint8Array,
    fileName?: string,
  ): Promise<string | null> {
    if (!isTauri()) return null;
    return invoke<string | null>("capture_save_rgba_dialog", rgba, {
      headers: {
        "x-teza-width": String(width),
        "x-teza-height": String(height),
        ...(fileName ? { "x-teza-filename": fileName } : {}),
      },
    });
  },
  async captureCopyRgbaNative(width: number, height: number, rgba: Uint8Array): Promise<void> {
    if (!isTauri()) return;
    await invoke("clipboard_copy_rgba_image", rgba, {
      headers: {
        "x-width": String(width),
        "x-height": String(height),
      },
    });
  },
  async captureOcrRgba(
    width: number,
    height: number,
    rgba: Uint8Array,
    preferredLang?: string | null,
    mode?: CaptureOcrMode | "local_vi_installed_only",
  ): Promise<OcrResultDto> {
    if (!isTauri()) {
      throw new Error("Quét chữ OCR chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<OcrResultDto>("capture_ocr_rgba", rgba, {
      headers: {
        "x-teza-width": String(width),
        "x-teza-height": String(height),
        ...(preferredLang ? { "x-teza-ocr-lang": preferredLang } : {}),
        ...(mode ? { "x-teza-ocr-mode": mode } : {}),
      },
    });
  },
  async captureLocalOcrStatus(): Promise<LocalOcrStatusDto> {
    if (!isTauri()) {
      return {
        installed: false,
        downloading: false,
        total_bytes: 0,
        installed_bytes: 0,
        model_dir: "",
        version: "",
      };
    }
    return invoke<LocalOcrStatusDto>("capture_local_ocr_status");
  },
  async captureLocalOcrInstall(): Promise<LocalOcrStatusDto> {
    if (!isTauri()) {
      throw new Error("Tải model OCR cục bộ chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<LocalOcrStatusDto>("capture_local_ocr_install");
  },
  async captureLocalOcrDelete(): Promise<LocalOcrStatusDto> {
    if (!isTauri()) {
      return {
        installed: false,
        downloading: false,
        total_bytes: 0,
        installed_bytes: 0,
        model_dir: "",
        version: "",
      };
    }
    return invoke<LocalOcrStatusDto>("capture_local_ocr_delete");
  },
  async capturePinRgba(
    width: number,
    height: number,
    rgba: Uint8Array,
    opts?: { screenX?: number; screenY?: number; theme?: string },
  ): Promise<PinnedCaptureDto> {
    if (!isTauri()) {
      throw new Error("Ghim ảnh lên màn hình chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<PinnedCaptureDto>("capture_pin_rgba", rgba, {
      headers: {
        "x-teza-width": String(width),
        "x-teza-height": String(height),
        "x-teza-pin-x": String(Math.round(opts?.screenX ?? 120)),
        "x-teza-pin-y": String(Math.round(opts?.screenY ?? 120)),
        "x-teza-theme": opts?.theme || "zalo-light",
      },
    });
  },
  async capturePinGetMeta(pinId: string): Promise<PinnedCaptureDto | null> {
    if (!isTauri()) return null;
    return invoke<PinnedCaptureDto | null>("capture_pin_get_meta", { pinId });
  },
  async capturePinClose(pinId: string): Promise<void> {
    if (!isTauri()) return;
    await invoke("capture_pin_close", { pinId });
  },
  async capturePinResize(width: number, height: number): Promise<void> {
    if (!isTauri()) return;
    await invoke("capture_pin_resize", {
      width: Math.round(width),
      height: Math.round(height),
    });
  },
  async capturePinForward(width: number, height: number, rgba: Uint8Array): Promise<void> {
    if (!isTauri()) return;
    await invoke("capture_pin_forward", rgba, {
      headers: {
        "x-teza-width": String(width),
        "x-teza-height": String(height),
      },
    });
  },
  async captureGetHotkeys(): Promise<CaptureHotkeysStatusDto> {
    if (!isTauri()) {
      return {
        hide_hotkey: "Ctrl+Shift+S",
        include_hotkey: "Ctrl+Alt+D",
        hide_registered: true,
        include_registered: true,
        hide_conflict: false,
        include_conflict: false,
        default_hide_hotkey: "Ctrl+Shift+S",
        default_include_hotkey: "Ctrl+Alt+D",
      };
    }
    return invoke<CaptureHotkeysStatusDto>("capture_get_hotkeys");
  },
  async captureSetHotkeys(
    hideHotkey: string,
    includeHotkey: string,
  ): Promise<CaptureHotkeysStatusDto> {
    if (!isTauri()) {
      return {
        hide_hotkey: hideHotkey,
        include_hotkey: includeHotkey,
        hide_registered: Boolean(hideHotkey),
        include_registered: Boolean(includeHotkey),
        hide_conflict: false,
        include_conflict: false,
        default_hide_hotkey: "Ctrl+Shift+S",
        default_include_hotkey: "Ctrl+Alt+D",
      };
    }
    return invoke<CaptureHotkeysStatusDto>("capture_set_hotkeys", {
      hideHotkey,
      includeHotkey,
    });
  },
  async onCaptureHotkeysUpdated(
    cb: (status: CaptureHotkeysStatusDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CaptureHotkeysStatusDto>("teza://capture-hotkeys-updated", (event) => {
      cb(event.payload);
    });
  },
  async callGetState(): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_get_state");
  },
  async callListDevices(): Promise<CallDevicesDto> {
    if (!isTauri()) {
      return {
        inputs: [{ name: "Default Microphone", is_default: true, is_virtual: false }],
        outputs: [{ name: "Default Speakers", is_default: true, is_virtual: false }],
        selected_input: null,
        selected_output: null,
      };
    }
    return invoke<CallDevicesDto>("call_list_devices");
  },
  async callSetDevices(
    inputDevice: string | null,
    outputDevice: string | null,
  ): Promise<CallDevicesDto> {
    if (!isTauri()) {
      return {
        inputs: [{ name: "Default Microphone", is_default: true, is_virtual: false }],
        outputs: [{ name: "Default Speakers", is_default: true, is_virtual: false }],
        selected_input: inputDevice?.trim() || null,
        selected_output: outputDevice?.trim() || null,
      };
    }
    return invoke<CallDevicesDto>("call_set_devices", {
      inputDevice: inputDevice ?? null,
      outputDevice: outputDevice ?? null,
    });
  },
  async callReconnectAudio(): Promise<CallDevicesDto> {
    if (!isTauri()) {
      return {
        inputs: [{ name: "Default Microphone", is_default: true, is_virtual: false }],
        outputs: [{ name: "Default Speakers", is_default: true, is_virtual: false }],
        selected_input: null,
        selected_output: null,
      };
    }
    return invoke<CallDevicesDto>("call_reconnect_audio");
  },
  async callTestAudio(): Promise<CallAudioTestResultDto> {
    if (!isTauri()) {
      throw new Error("Kiểm tra âm thanh chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CallAudioTestResultDto>("call_test_audio");
  },
  async callStartVoice(partnerId: string, partnerName?: string): Promise<CallStateDto> {
    if (!isTauri()) {
      throw new Error("Tính năng gọi thoại chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CallStateDto>("call_start_voice", {
      partnerId,
      partnerName: partnerName ?? null,
    });
  },
  async callStartVideo(partnerId: string, partnerName?: string): Promise<CallStateDto> {
    if (!isTauri()) {
      throw new Error("Tính năng gọi video chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CallStateDto>("call_start_video", {
      partnerId,
      partnerName: partnerName ?? null,
    });
  },
  async callAnswer(callId?: number): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_answer", { callId: callId ?? null });
  },
  async callDecline(callId?: number): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_decline", { callId: callId ?? null });
  },
  async callHangup(): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_hangup");
  },
  async callSetMute(muted: boolean): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_set_mute", { muted });
  },
  async callSetCamera(enabled: boolean): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_set_camera", { enabled });
  },
  async callPushVideoFrame(callId: number, dataB64: string): Promise<boolean> {
    if (!isTauri()) {
      return false;
    }
    return invoke<boolean>("call_push_video_frame", { callId, dataB64 });
  },
  async callRequestVideoKeyframe(callId?: number): Promise<boolean> {
    if (!isTauri()) {
      return false;
    }
    return invoke<boolean>("call_request_video_keyframe", {
      callId: callId ?? null,
    });
  },
  async callRecordingGetState(): Promise<CallRecordingStateDto> {
    if (!isTauri()) {
      return {
        active: false,
        call_id: null,
        started_at_ms: 0,
        elapsed_ms: 0,
        auto_record: false,
      };
    }
    return invoke<CallRecordingStateDto>("call_recording_get_state");
  },
  async callRecordingStart(): Promise<CallRecordingStateDto> {
    if (!isTauri()) {
      throw new Error("Tính năng ghi âm cuộc gọi chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CallRecordingStateDto>("call_recording_start");
  },
  async callRecordingStop(): Promise<CallRecordingEntryDto | null> {
    if (!isTauri()) return null;
    return invoke<CallRecordingEntryDto | null>("call_recording_stop");
  },
  async callRecordingGetPrefs(): Promise<CallRecordingPrefsDto> {
    if (!isTauri()) return { auto_record: false };
    return invoke<CallRecordingPrefsDto>("call_recording_get_prefs");
  },
  async callRecordingSetPrefs(autoRecord: boolean): Promise<CallRecordingPrefsDto> {
    if (!isTauri()) return { auto_record: autoRecord };
    return invoke<CallRecordingPrefsDto>("call_recording_set_prefs", { autoRecord });
  },
  async callRecordingsList(): Promise<CallRecordingEntryDto[]> {
    if (!isTauri()) return [];
    return invoke<CallRecordingEntryDto[]>("call_recordings_list");
  },
  async callRecordingDelete(id: string): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("call_recording_delete", { id });
  },
  async callRecordingReadAudio(id: string): Promise<string> {
    if (!isTauri()) throw new Error("Chỉ hỗ trợ trên ứng dụng desktop");
    return invoke<string>("call_recording_read_audio", { id });
  },
  async callRecordingOpenFolder(id?: string): Promise<void> {
    if (!isTauri()) return;
    await invoke<void>("call_recording_open_folder", { id: id ?? null });
  },
  async callRecordingTranscribe(id: string, language?: string): Promise<CallRecordingEntryDto> {
    if (!isTauri()) throw new Error("Chỉ hỗ trợ trên ứng dụng desktop");
    return invoke<CallRecordingEntryDto>("call_recording_transcribe", {
      id,
      language: language ?? null,
    });
  },
  async callRecordingSummarize(id: string): Promise<CallRecordingEntryDto> {
    if (!isTauri()) throw new Error("Chỉ hỗ trợ trên ứng dụng desktop");
    return invoke<CallRecordingEntryDto>("call_recording_summarize", { id });
  },
  async onCallRecordingState(cb: (ev: CallRecordingStateDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CallRecordingStateDto>("core://call-recording-state", (e) => cb(e.payload));
  },
  async onCallRecordingSaved(cb: (ev: CallRecordingEntryDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CallRecordingEntryDto>("core://call-recording-saved", (e) => cb(e.payload));
  },
  async callCaptionGetState(): Promise<CallCaptionStateDto> {
    if (!isTauri()) {
      return {
        active: false,
        call_id: null,
        mode: "both",
        language: "vi",
        translate_enabled: false,
        translate_target: "vi",
        error: null,
      };
    }
    return invoke<CallCaptionStateDto>("call_caption_get_state");
  },
  async callCaptionStart(update?: CallCaptionUpdateDto): Promise<CallCaptionStateDto> {
    if (!isTauri()) {
      throw new Error("Phụ đề trực tiếp chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CallCaptionStateDto>("call_caption_start", { update: update ?? null });
  },
  async callCaptionStop(): Promise<CallCaptionStateDto> {
    if (!isTauri()) return this.callCaptionGetState();
    return invoke<CallCaptionStateDto>("call_caption_stop");
  },
  async callCaptionUpdate(update: CallCaptionUpdateDto): Promise<CallCaptionStateDto> {
    if (!isTauri()) return this.callCaptionGetState();
    return invoke<CallCaptionStateDto>("call_caption_update", { update });
  },
  async callCaptionSummarize(partnerName: string, transcript: string): Promise<string> {
    if (!isTauri()) throw new Error("Chỉ hỗ trợ trên ứng dụng desktop");
    return invoke<string>("call_caption_summarize", { partnerName, transcript });
  },
  async onCallCaptionState(cb: (ev: CallCaptionStateDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CallCaptionStateDto>("core://call-caption-state", (e) => cb(e.payload));
  },
  async onCallCaptionLine(cb: (ev: CallCaptionLineDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CallCaptionLineDto>("core://call-caption-line", (e) => cb(e.payload));
  },
  async onCallCaptionTranslated(cb: (ev: CallCaptionTranslatedDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CallCaptionTranslatedDto>("core://call-caption-translated", (e) =>
      cb(e.payload),
    );
  },
  async mediaGetProtocolToken(): Promise<string> {
    if (!isTauri()) return "";
    return invoke<string>("media_get_protocol_token");
  },
  async mediaGetConfig(): Promise<MediaVaultConfigDto> {
    if (!isTauri()) {
      return { ...DEMO_MEDIA_VAULT_CONFIG };
    }
    return invoke<MediaVaultConfigDto>("media_get_config");
  },
  async mediaSaveConfig(config: MediaVaultConfigDto): Promise<MediaVaultConfigDto> {
    if (!isTauri()) {
      const customDir = config.custom_vault_dir?.trim() || null;
      const customAutoDlDir = config.auto_download_dir?.trim() || null;
      DEMO_MEDIA_VAULT_CONFIG = {
        ...config,
        custom_vault_dir: customDir,
        active_vault_dir: customDir ?? "LocalAppData/Teza/media/demo",
        auto_download_dir: customAutoDlDir,
        active_auto_download_dir: customAutoDlDir ?? "Downloads/Teza Received Files",
      };
      return { ...DEMO_MEDIA_VAULT_CONFIG };
    }
    return invoke<MediaVaultConfigDto>("media_save_config", { config });
  },
  async mediaGetStats(): Promise<MediaVaultStatsDto> {
    if (!isTauri()) {
      return { ...DEMO_MEDIA_VAULT_STATS };
    }
    return invoke<MediaVaultStatsDto>("media_get_stats");
  },
  async mediaClearCache(includePinned?: boolean): Promise<MediaVaultStatsDto> {
    if (!isTauri()) {
      if (includePinned) {
        DEMO_MEDIA_VAULT_STATS = {
          total_bytes: 0,
          object_count: 0,
          pinned_bytes: 0,
          pinned_count: 0,
          image_bytes: 0,
          video_bytes: 0,
          voice_bytes: 0,
          file_bytes: 0,
          thumb_bytes: 0,
          cloud_synced_count: 0,
          cloud_total_bytes: 0,
        };
      } else {
        DEMO_MEDIA_VAULT_STATS = {
          ...DEMO_MEDIA_VAULT_STATS,
          total_bytes: DEMO_MEDIA_VAULT_STATS.pinned_bytes,
          object_count: DEMO_MEDIA_VAULT_STATS.pinned_count,
          image_bytes: 0,
          video_bytes: 0,
          voice_bytes: 0,
          file_bytes: 0,
          thumb_bytes: 0,
        };
      }
      return { ...DEMO_MEDIA_VAULT_STATS };
    }
    return invoke<MediaVaultStatsDto>("media_clear_cache", {
      includePinned: includePinned ?? false,
    });
  },
  async mediaPickVaultDir(): Promise<string | null> {
    if (!isTauri()) return null;
    return invoke<string | null>("media_pick_vault_dir");
  },
  async mediaSetPin(sha256: string, pinned: boolean): Promise<void> {
    if (!isTauri()) return;
    return invoke<void>("media_set_pin", { sha256, pinned });
  },
  async mediaOpenVaultDir(): Promise<void> {
    if (!isTauri()) return;
    return invoke<void>("media_open_vault_dir");
  },
  async mediaPickAutoDownloadDir(): Promise<string | null> {
    if (!isTauri()) return null;
    return invoke<string | null>("media_pick_auto_download_dir");
  },
  async mediaOpenAutoDownloadDir(): Promise<void> {
    if (!isTauri()) return;
    return invoke<void>("media_open_auto_download_dir");
  },
  async mediaListStorageByThread(limit?: number): Promise<LocalThreadStorageUsageDto[]> {
    if (!isTauri()) {
      return [];
    }
    return invoke<LocalThreadStorageUsageDto[]>("media_list_storage_by_thread", {
      limit: limit ?? 50,
    });
  },
  async mediaGetThreadStorageUsage(threadId: string): Promise<LocalThreadStorageUsageDto> {
    if (!isTauri()) {
      return {
        thread_id: threadId,
        thread_title: threadId,
        thread_avatar: "",
        thread_kind: "direct",
        total_bytes: 0,
        object_count: 0,
        image_bytes: 0,
        video_bytes: 0,
        voice_bytes: 0,
        file_bytes: 0,
        pinned_bytes: 0,
      };
    }
    return invoke<LocalThreadStorageUsageDto>("media_get_thread_storage_usage", {
      threadId,
    });
  },
  async mediaClearThreadLocal(
    threadId: string,
    options?: {
      kinds?: string[] | null;
      includePinned?: boolean;
      deleteMessages?: boolean;
    },
  ): Promise<ThreadMediaCleanupResultDto> {
    if (!isTauri()) {
      return {
        thread_id: threadId,
        freed_bytes: 0,
        removed_objects: 0,
        removed_messages: 0,
        skipped_shared: 0,
        skipped_pinned: 0,
      };
    }
    return invoke<ThreadMediaCleanupResultDto>("media_clear_thread_local", {
      threadId,
      kinds: options?.kinds ?? null,
      includePinned: options?.includePinned ?? false,
      deleteMessages: options?.deleteMessages ?? false,
    });
  },
  async mediaEvictMessagesLocal(
    items: [string, string][],
    includePinned?: boolean,
  ): Promise<MediaMessagesEvictResultDto> {
    if (!isTauri()) {
      return {
        freed_bytes: 0,
        removed_objects: 0,
        skipped_shared: 0,
        skipped_pinned: 0,
      };
    }
    return invoke<MediaMessagesEvictResultDto>("media_evict_messages_local", {
      items,
      includePinned: includePinned ?? false,
    });
  },
  async mediaHubQuery(filter: MediaHubQueryDto): Promise<MediaHubPageDto> {
    if (!isTauri()) {
      return {
        items: [],
        has_more: false,
        next_before_ts: null,
        next_before_msg_id: null,
        total_local_bytes_in_page: 0,
      };
    }
    return invoke<MediaHubPageDto>("media_hub_query", { filter });
  },
  async mediaHubListSenders(
    threadId?: string | null,
    category?: string | null,
  ): Promise<MediaHubSenderOptionDto[]> {
    if (!isTauri()) {
      return [];
    }
    return invoke<MediaHubSenderOptionDto[]>("media_hub_list_senders", {
      threadId: threadId ?? null,
      category: category ?? null,
    });
  },
  async gdriveGetConfig(): Promise<GDriveConfigDto> {
    if (!isTauri()) {
      return { ...DEMO_GDRIVE_CONFIG };
    }
    return invoke<GDriveConfigDto>("gdrive_get_config");
  },
  async gdriveSaveConfig(patch: GDriveConfigPatch): Promise<GDriveConfigDto> {
    if (!isTauri()) {
      if (patch.resetCustomOAuth) {
        DEMO_GDRIVE_CONFIG.client_id = "";
        DEMO_GDRIVE_CONFIG.has_client_secret = false;
        DEMO_GDRIVE_CONFIG.token_broker_url = "";
      } else {
        if (patch.clientId !== undefined && patch.clientId !== null) {
          DEMO_GDRIVE_CONFIG.client_id = patch.clientId.trim();
        }
        if (patch.clientSecret !== undefined && patch.clientSecret !== null) {
          DEMO_GDRIVE_CONFIG.has_client_secret = patch.clientSecret.trim().length > 0;
        }
        if (patch.tokenBrokerUrl !== undefined && patch.tokenBrokerUrl !== null) {
          DEMO_GDRIVE_CONFIG.token_broker_url = patch.tokenBrokerUrl.trim().replace(/\/+$/, "");
        }
      }
      if (typeof patch.syncEnabled === "boolean") {
        DEMO_GDRIVE_CONFIG.sync_enabled = patch.syncEnabled;
      }
      if (typeof patch.syncMedia === "boolean") {
        DEMO_GDRIVE_CONFIG.sync_media = patch.syncMedia;
      }
      if (typeof patch.syncHistory === "boolean") {
        DEMO_GDRIVE_CONFIG.sync_history = patch.syncHistory;
      }
      DEMO_GDRIVE_CONFIG.oauth_mode = DEMO_GDRIVE_CONFIG.client_id
        ? DEMO_GDRIVE_CONFIG.token_broker_url
          ? "custom_broker"
          : "custom_direct"
        : DEMO_GDRIVE_CONFIG.has_builtin_oauth
          ? DEMO_GDRIVE_CONFIG.has_builtin_token_broker
            ? "builtin_broker"
            : "builtin_direct"
          : "unconfigured";
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        oauth_configured:
          DEMO_GDRIVE_CONFIG.has_builtin_oauth || DEMO_GDRIVE_CONFIG.client_id.length > 0,
        sync_enabled: DEMO_GDRIVE_CONFIG.sync_enabled,
        sync_media: DEMO_GDRIVE_CONFIG.sync_media,
        sync_history: DEMO_GDRIVE_CONFIG.sync_history,
      };
      emitDemoGDriveStatus();
      return { ...DEMO_GDRIVE_CONFIG };
    }
    return invoke<GDriveConfigDto>("gdrive_save_config", {
      clientId: patch.clientId ?? null,
      clientSecret: patch.clientSecret ?? null,
      tokenBrokerUrl: patch.tokenBrokerUrl ?? null,
      resetCustomOauth: patch.resetCustomOAuth ?? null,
      syncEnabled: patch.syncEnabled ?? null,
      syncMedia: patch.syncMedia ?? null,
      syncHistory: patch.syncHistory ?? null,
    });
  },
  async gdriveGetStatus(): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      return { ...DEMO_GDRIVE_STATUS };
    }
    return invoke<GDriveStatusDto>("gdrive_get_status");
  },
  async gdriveConnectStart(): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        connected: true,
        account_email: "demo@teza.app",
        account_name: "Teza Preview",
        root_folder_id: "demo-teza-vault-root",
        phase: "idle",
        last_error: null,
      };
      return emitDemoGDriveStatus();
    }
    return invoke<GDriveStatusDto>("gdrive_connect_start");
  },
  async gdriveConnectCancel(): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        phase: "idle",
        last_error: null,
      };
      return emitDemoGDriveStatus();
    }
    return invoke<GDriveStatusDto>("gdrive_connect_cancel");
  },
  async gdriveDisconnect(): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        connected: false,
        account_email: null,
        account_name: null,
        root_folder_id: null,
        vault_unlocked: false,
        syncing: false,
        phase: "idle",
        progress_done: 0,
        progress_total: 0,
        last_error: null,
      };
      return emitDemoGDriveStatus();
    }
    return invoke<GDriveStatusDto>("gdrive_disconnect");
  },
  async gdriveUnlockVault(passphrase: string): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      if (passphrase.trim().length < 8) {
        throw new Error("Passphrase must be at least 8 characters long.");
      }
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        vault_unlocked: true,
        has_remote_manifest: true,
        phase: "idle",
        last_error: null,
      };
      return emitDemoGDriveStatus();
    }
    return invoke<GDriveStatusDto>("gdrive_unlock_vault", { passphrase });
  },
  async gdriveLockVault(): Promise<void> {
    if (!isTauri()) {
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        vault_unlocked: false,
        last_error: null,
      };
      emitDemoGDriveStatus();
      return;
    }
    await invoke<void>("gdrive_lock_vault");
  },
  async gdriveSyncNow(): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      const now = Date.now();
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        syncing: false,
        phase: "idle",
        progress_done: 0,
        progress_total: 0,
        pending_media_count: 0,
        pending_media_bytes: 0,
        last_sync_ts: now,
        last_history_sync_ts: DEMO_GDRIVE_CONFIG.sync_history
          ? now
          : DEMO_GDRIVE_STATUS.last_history_sync_ts,
        last_error: null,
      };
      return emitDemoGDriveStatus();
    }
    return invoke<GDriveStatusDto>("gdrive_sync_now");
  },
  async gdriveGetStorageOverview(limit?: number): Promise<GDriveStorageOverviewDto> {
    if (!isTauri()) {
      return buildDemoGDriveOverview(limit ?? 50);
    }
    return invoke<GDriveStorageOverviewDto>("gdrive_get_storage_overview", {
      limit: limit ?? 50,
    });
  },
  async gdriveDeleteCloudItems(sha256s: string[]): Promise<GDrivePruneResultDto> {
    if (!isTauri()) {
      const targets = new Set(sha256s);
      let deletedCount = 0;
      let freedBytes = 0;
      const remaining: GDriveCloudItemDto[] = [];
      for (const item of DEMO_GDRIVE_CLOUD_ITEMS) {
        if (targets.has(item.sha256)) {
          deletedCount += 1;
          freedBytes += item.size_bytes;
        } else {
          remaining.push(item);
        }
      }
      DEMO_GDRIVE_CLOUD_ITEMS = remaining;
      emitDemoGDriveStatus();
      return {
        deleted_count: deletedCount,
        freed_bytes: freedBytes,
        failed_count: 0,
      };
    }
    return invoke<GDrivePruneResultDto>("gdrive_delete_cloud_items", { sha256s });
  },
  async gdriveDeleteCloudByThread(threadId: string): Promise<GDrivePruneResultDto> {
    if (!isTauri()) {
      let deletedCount = 0;
      let freedBytes = 0;
      const remaining: GDriveCloudItemDto[] = [];
      for (const item of DEMO_GDRIVE_CLOUD_ITEMS) {
        if (item.thread_id === threadId) {
          deletedCount += 1;
          freedBytes += item.size_bytes;
        } else {
          remaining.push(item);
        }
      }
      DEMO_GDRIVE_CLOUD_ITEMS = remaining;
      emitDemoGDriveStatus();
      return {
        deleted_count: deletedCount,
        freed_bytes: freedBytes,
        failed_count: 0,
      };
    }
    return invoke<GDrivePruneResultDto>("gdrive_delete_cloud_by_thread", { threadId });
  },
  async gdrivePruneCloudOlderThan(olderThanDays: number): Promise<GDrivePruneResultDto> {
    if (!isTauri()) {
      const cutoff = Date.now() - Math.max(0, olderThanDays) * 86_400_000;
      let deletedCount = 0;
      let freedBytes = 0;
      const remaining: GDriveCloudItemDto[] = [];
      for (const item of DEMO_GDRIVE_CLOUD_ITEMS) {
        if (item.cloud_synced_ts < cutoff) {
          deletedCount += 1;
          freedBytes += item.size_bytes;
        } else {
          remaining.push(item);
        }
      }
      DEMO_GDRIVE_CLOUD_ITEMS = remaining;
      emitDemoGDriveStatus();
      return {
        deleted_count: deletedCount,
        freed_bytes: freedBytes,
        failed_count: 0,
      };
    }
    return invoke<GDrivePruneResultDto>("gdrive_prune_cloud_older_than", { olderThanDays });
  },
  async onGDriveSyncStatus(handler: (status: GDriveStatusDto) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_GDRIVE_LISTENERS.add(handler);
      return () => {
        DEMO_GDRIVE_LISTENERS.delete(handler);
      };
    }
    return listen<GDriveStatusDto>("core://gdrive-sync-status", (event) => {
      handler(event.payload);
    });
  },
  async friendRemove(userId: string): Promise<FriendActionResultDto> {
    if (!isTauri()) {
      DEMO_FRIENDS.delete(userId);
      emitDemoSocialEvent({
        kind: "friend_removed",
        thread_id: userId,
        user_id: userId,
        self_removed: false,
      });
      return {
        ok: true,
        user_id: userId,
        action: "remove",
        already_friends: false,
        auto_accepted: false,
        message: "",
      };
    }
    return invoke<FriendActionResultDto>("friend_remove", { userId });
  },
  async friendSendRequest(
    userId: string,
    message?: string | null,
  ): Promise<FriendActionResultDto> {
    if (!isTauri()) {
      if (DEMO_FRIENDS.has(userId)) {
        return {
          ok: true,
          user_id: userId,
          action: "send_request",
          already_friends: true,
          auto_accepted: false,
          message: "",
        };
      }
      const incomingIdx = DEMO_FRIEND_REQUESTS_RECEIVED.findIndex((r) => r.user_id === userId);
      if (incomingIdx >= 0) {
        const [incoming] = DEMO_FRIEND_REQUESTS_RECEIVED.splice(incomingIdx, 1);
        DEMO_FRIENDS.add(userId);
        if (!DEMO_THREADS.some((t) => t.id === userId)) {
          DEMO_THREADS.push({
            id: userId,
            title: incoming.display_name,
            avatar: incoming.avatar,
            kind: "direct",
            last_preview: "Hai bạn đã trở thành bạn bè",
            last_ts: Date.now(),
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
          });
        }
        emitDemoSocialEvent({
          kind: "friend_added",
          thread_id: userId,
          user_id: userId,
          self_removed: false,
        });
        return {
          ok: true,
          user_id: userId,
          action: "send_request",
          already_friends: false,
          auto_accepted: true,
          message: "",
        };
      }
      const existingSent = DEMO_FRIEND_REQUESTS_SENT.find((r) => r.user_id === userId);
      const greeting = message?.trim() ?? "";
      if (existingSent) {
        existingSent.message = greeting || existingSent.message;
        existingSent.created_ts = Date.now();
      } else {
        const thread = DEMO_THREADS.find((t) => t.id === userId);
        const name = thread?.title ?? `Người dùng ${userId}`;
        DEMO_FRIEND_REQUESTS_SENT = [
          {
            user_id: userId,
            display_name: name,
            account_name: name,
            avatar: thread?.avatar ?? "",
            message: greeting,
            created_ts: Date.now(),
            direction: "sent",
            is_seen: false,
          },
          ...DEMO_FRIEND_REQUESTS_SENT,
        ];
      }
      emitDemoSocialEvent({
        kind: "friend_request_sent",
        thread_id: userId,
        user_id: userId,
        self_removed: false,
      });
      return {
        ok: true,
        user_id: userId,
        action: "send_request",
        already_friends: false,
        auto_accepted: false,
        message: "",
      };
    }
    return invoke<FriendActionResultDto>("friend_send_request", {
      userId,
      message: message ?? null,
    });
  },
  async friendAcceptRequest(userId: string): Promise<FriendActionResultDto> {
    if (!isTauri()) {
      const incomingIdx = DEMO_FRIEND_REQUESTS_RECEIVED.findIndex((r) => r.user_id === userId);
      const incoming =
        incomingIdx >= 0 ? DEMO_FRIEND_REQUESTS_RECEIVED.splice(incomingIdx, 1)[0] : null;
      DEMO_FRIEND_REQUESTS_SENT = DEMO_FRIEND_REQUESTS_SENT.filter((r) => r.user_id !== userId);
      DEMO_FRIENDS.add(userId);
      if (!DEMO_THREADS.some((t) => t.id === userId)) {
        DEMO_THREADS.push({
          id: userId,
          title: incoming?.display_name ?? `Người dùng ${userId}`,
          avatar: incoming?.avatar ?? "",
          kind: "direct",
          last_preview: "Hai bạn đã trở thành bạn bè",
          last_ts: Date.now(),
          unread_count: 0,
          is_pinned: false,
          is_muted: false,
          last_read_in_ts: 0,
          peer_read_ts: 0,
          muted_until_ts: 0,
          is_archived: false,
        });
      }
      emitDemoSocialEvent({
        kind: "friend_added",
        thread_id: userId,
        user_id: userId,
        self_removed: false,
      });
      return {
        ok: true,
        user_id: userId,
        action: "accept",
        already_friends: false,
        auto_accepted: false,
        message: "",
      };
    }
    return invoke<FriendActionResultDto>("friend_accept_request", { userId });
  },
  async friendRejectRequest(userId: string): Promise<FriendActionResultDto> {
    if (!isTauri()) {
      DEMO_FRIEND_REQUESTS_RECEIVED = DEMO_FRIEND_REQUESTS_RECEIVED.filter(
        (r) => r.user_id !== userId,
      );
      emitDemoSocialEvent({
        kind: "friend_request_rejected",
        thread_id: userId,
        user_id: userId,
        self_removed: false,
      });
      return {
        ok: true,
        user_id: userId,
        action: "reject",
        already_friends: false,
        auto_accepted: false,
        message: "",
      };
    }
    return invoke<FriendActionResultDto>("friend_reject_request", { userId });
  },
  async friendUndoRequest(userId: string): Promise<FriendActionResultDto> {
    if (!isTauri()) {
      DEMO_FRIEND_REQUESTS_SENT = DEMO_FRIEND_REQUESTS_SENT.filter((r) => r.user_id !== userId);
      emitDemoSocialEvent({
        kind: "friend_request_undone",
        thread_id: userId,
        user_id: userId,
        self_removed: false,
      });
      return {
        ok: true,
        user_id: userId,
        action: "undo",
        already_friends: false,
        auto_accepted: false,
        message: "",
      };
    }
    return invoke<FriendActionResultDto>("friend_undo_request", { userId });
  },
  async friendListRequests(): Promise<FriendRequestsListDto> {
    if (!isTauri()) {
      return {
        received: DEMO_FRIEND_REQUESTS_RECEIVED.map((item) => ({ ...item })),
        sent: DEMO_FRIEND_REQUESTS_SENT.map((item) => ({ ...item })),
      };
    }
    return invoke<FriendRequestsListDto>("friend_list_requests");
  },
  async friendBlockUser(userId: string): Promise<FriendActionResultDto> {
    if (!isTauri()) {
      DEMO_BLOCKED.add(userId);
      emitDemoSocialEvent({
        kind: "user_blocked",
        thread_id: userId,
        user_id: userId,
        self_removed: false,
      });
      return {
        ok: true,
        user_id: userId,
        action: "block",
        already_friends: false,
        auto_accepted: false,
        message: "",
      };
    }
    return invoke<FriendActionResultDto>("friend_block_user", { userId });
  },
  async friendUnblockUser(userId: string): Promise<FriendActionResultDto> {
    if (!isTauri()) {
      DEMO_BLOCKED.delete(userId);
      emitDemoSocialEvent({
        kind: "user_unblocked",
        thread_id: userId,
        user_id: userId,
        self_removed: false,
      });
      return {
        ok: true,
        user_id: userId,
        action: "unblock",
        already_friends: false,
        auto_accepted: false,
        message: "",
      };
    }
    return invoke<FriendActionResultDto>("friend_unblock_user", { userId });
  },
  async groupLeave(groupId: string, silent?: boolean): Promise<LeaveGroupResultDto> {
    if (!isTauri()) {
      const idx = DEMO_THREADS.findIndex((t) => t.id === groupId);
      if (idx >= 0) DEMO_THREADS.splice(idx, 1);
      delete DEMO_GROUP_MEMBERS[groupId];
      delete DEMO_GROUP_SETTINGS[groupId];
      delete DEMO_GROUP_PENDING[groupId];
      delete DEMO_GROUP_LINKS[groupId];
      emitDemoSocialEvent({
        kind: "group_left",
        thread_id: groupId,
        user_id: null,
        self_removed: true,
      });
      return {
        group_id: groupId,
        left: true,
        member_error: [],
        message: "",
      };
    }
    return invoke<LeaveGroupResultDto>("group_leave", {
      groupId,
      silent: Boolean(silent),
    });
  },
  async groupKickMembers(
    groupId: string,
    memberIds: string[],
  ): Promise<KickGroupMembersResultDto> {
    if (!isTauri()) {
      const group = DEMO_GROUP_MEMBERS[groupId];
      const removed: string[] = [];
      const failed: string[] = [];
      if (group) {
        for (const uid of new Set(memberIds)) {
          if (uid === "me" || !group.members.some((m) => m.id === uid)) {
            failed.push(uid);
          } else {
            removed.push(uid);
          }
        }
        const removedSet = new Set(removed);
        group.members = group.members.filter((m) => !removedSet.has(m.id));
        group.admin_ids = group.admin_ids.filter((id) => !removedSet.has(id));
      } else {
        removed.push(...new Set(memberIds));
      }
      if (removed.length > 0) {
        emitDemoSocialEvent({
          kind: "group_member_removed",
          thread_id: groupId,
          user_id: removed[0],
          self_removed: false,
        });
      }
      return {
        group_id: groupId,
        removed,
        failed,
        message: "",
      };
    }
    return invoke<KickGroupMembersResultDto>("group_kick_members", {
      groupId,
      memberIds,
    });
  },
  async groupCreate(payload: {
    name?: string | null;
    memberIds: string[];
    avatarBase64?: string | null;
  }): Promise<CreateGroupResultDto> {
    const cleanName = payload.name?.trim() || null;
    const cleanAvatar = payload.avatarBase64?.trim() || null;
    if (!isTauri()) {
      const uniqueMembers: string[] = [];
      const seen = new Set<string>(["me"]);
      for (const rawId of payload.memberIds) {
        const cleanId = rawId.trim();
        if (!cleanId || seen.has(cleanId)) continue;
        seen.add(cleanId);
        uniqueMembers.push(cleanId);
      }
      if (uniqueMembers.length < 2) {
        throw new Error("Cần chọn ít nhất 2 thành viên để tạo nhóm");
      }
      if (cleanName && cleanName.length > 100) {
        throw new Error("Tên nhóm tối đa 100 ký tự");
      }
      const now = Date.now();
      const groupId = `grp-demo-${now}`;
      const memberDtos: ThreadMemberDto[] = [
        { id: "me", name: "Bạn", avatar: "", role: "Trưởng nhóm" },
        ...uniqueMembers.map((uid) => {
          const directThread = DEMO_THREADS.find((t) => t.id === uid);
          const knownMember = Object.values(DEMO_GROUP_MEMBERS)
            .flatMap((g) => g.members)
            .find((m) => m.id === uid);
          return {
            id: uid,
            name: directThread?.title || knownMember?.name || `Người dùng ${uid}`,
            avatar: directThread?.avatar || knownMember?.avatar || "",
            role: "Thành viên",
          };
        }),
      ];
      const derivedTitle =
        cleanName ||
        memberDtos
          .slice(1, 4)
          .map((m) => m.name)
          .join(", ") ||
        `Nhóm ${groupId}`;
      const avatarDataUrl = cleanAvatar
        ? cleanAvatar.startsWith("data:")
          ? cleanAvatar
          : `data:image/png;base64,${cleanAvatar}`
        : "";
      DEMO_THREADS.unshift({
        id: groupId,
        title: derivedTitle,
        avatar: avatarDataUrl,
        kind: "group",
        last_preview: "",
        last_ts: now,
        unread_count: 0,
        is_pinned: false,
        is_muted: false,
        last_read_in_ts: 0,
        peer_read_ts: 0,
        muted_until_ts: 0,
        is_archived: false,
      });
      DEMO_GROUP_MEMBERS[groupId] = {
        creator_id: "me",
        admin_ids: [],
        members: memberDtos,
      };
      DEMO_GROUP_SETTINGS[groupId] = { ...DEFAULT_DEMO_GROUP_SETTINGS };
      DEMO_GROUP_PENDING[groupId] = [];
      DEMO_GROUP_LINKS[groupId] = {
        group_id: groupId,
        enabled: false,
        link: "",
        expiration_date: 0,
      };
      return {
        group_id: groupId,
        group_type: 1,
        success_members: uniqueMembers,
        error_members: [],
        avatar_updated: Boolean(cleanAvatar),
        avatar_warning: null,
        message: "",
      };
    }
    return invoke<CreateGroupResultDto>("group_create", {
      name: cleanName,
      memberIds: payload.memberIds,
      avatarBase64: cleanAvatar,
    });
  },
  async groupRename(groupId: string, name: string): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      const cleanName = name.trim();
      if (!cleanName) throw new Error("Tên nhóm không được để trống");
      if (cleanName.length > 100) throw new Error("Tên nhóm tối đa 100 ký tự");
      const thread = DEMO_THREADS.find((t) => t.id === groupId);
      if (thread) {
        thread.title = cleanName;
      }
      return {
        ok: true,
        group_id: groupId,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_rename", { groupId, name });
  },
  async groupChangeAvatar(groupId: string, avatarBase64: string): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      const clean = avatarBase64.trim();
      if (!clean) throw new Error("Dữ liệu ảnh đại diện nhóm trống");
      const thread = DEMO_THREADS.find((t) => t.id === groupId);
      if (thread) {
        thread.avatar = clean.startsWith("data:") ? clean : `data:image/png;base64,${clean}`;
      }
      return {
        ok: true,
        group_id: groupId,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_change_avatar", { groupId, avatarBase64 });
  },
  async groupAddDeputy(groupId: string, memberIds: string[]): Promise<GroupDeputyResultDto> {
    if (!isTauri()) {
      const group = DEMO_GROUP_MEMBERS[groupId];
      const updated: string[] = [];
      if (group) {
        for (const rawId of new Set(memberIds)) {
          const uid = rawId.trim();
          if (!uid || uid === group.creator_id) continue;
          if (!group.admin_ids.includes(uid)) {
            group.admin_ids.push(uid);
          }
          const member = group.members.find((m) => m.id === uid);
          if (member) member.role = "Phó nhóm";
          updated.push(uid);
        }
      } else {
        updated.push(...new Set(memberIds.map((id) => id.trim()).filter(Boolean)));
      }
      return {
        ok: true,
        group_id: groupId,
        member_ids: updated,
        message: "",
      };
    }
    return invoke<GroupDeputyResultDto>("group_add_deputy", { groupId, memberIds });
  },
  async groupRemoveDeputy(groupId: string, memberIds: string[]): Promise<GroupDeputyResultDto> {
    if (!isTauri()) {
      const group = DEMO_GROUP_MEMBERS[groupId];
      const removedSet = new Set(memberIds.map((id) => id.trim()).filter(Boolean));
      if (group) {
        group.admin_ids = group.admin_ids.filter((id) => !removedSet.has(id));
        for (const member of group.members) {
          if (removedSet.has(member.id) && member.id !== group.creator_id) {
            member.role = "Thành viên";
          }
        }
      }
      return {
        ok: true,
        group_id: groupId,
        member_ids: [...removedSet],
        message: "",
      };
    }
    return invoke<GroupDeputyResultDto>("group_remove_deputy", { groupId, memberIds });
  },
  async groupUpdateSettings(
    groupId: string,
    settings: GroupSettingsDto,
  ): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      DEMO_GROUP_SETTINGS[groupId] = { ...settings };
      return {
        ok: true,
        group_id: groupId,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_update_settings", { groupId, settings });
  },
  async groupListPendingMembers(groupId: string): Promise<PendingGroupMembersResultDto> {
    if (!isTauri()) {
      return {
        group_id: groupId,
        time: Date.now(),
        users: (DEMO_GROUP_PENDING[groupId] ?? []).map((u) => ({ ...u })),
      };
    }
    return invoke<PendingGroupMembersResultDto>("group_list_pending_members", { groupId });
  },
  async groupReviewPendingMembers(
    groupId: string,
    memberIds: string[],
    approve: boolean,
  ): Promise<ReviewPendingMembersResultDto> {
    if (!isTauri()) {
      const pendingList = DEMO_GROUP_PENDING[groupId] ?? [];
      const remaining = [...pendingList];
      const items: PendingReviewItemResultDto[] = [];
      for (const rawId of new Set(memberIds)) {
        const uid = rawId.trim();
        if (!uid) continue;
        const idx = remaining.findIndex((u) => u.uid === uid);
        if (idx < 0) {
          items.push({
            uid,
            status: 170,
            ok: false,
            message: "Yêu cầu không còn trong danh sách chờ duyệt.",
          });
          continue;
        }
        const [user] = remaining.splice(idx, 1);
        if (approve) {
          const group = DEMO_GROUP_MEMBERS[groupId];
          if (group && !group.members.some((m) => m.id === user.uid)) {
            group.members.push({
              id: user.uid,
              name: user.display_name || user.uid,
              avatar: user.avatar || "",
              role: "Thành viên",
            });
          }
        }
        items.push({
          uid,
          status: 0,
          ok: true,
          message: "",
        });
      }
      DEMO_GROUP_PENDING[groupId] = remaining;
      return {
        group_id: groupId,
        approved: approve,
        items,
        message: "",
      };
    }
    return invoke<ReviewPendingMembersResultDto>("group_review_pending_members", {
      groupId,
      memberIds,
      approve,
    });
  },
  async groupGetLinkDetail(groupId: string): Promise<GroupLinkDetailDto> {
    if (!isTauri()) {
      const existing = DEMO_GROUP_LINKS[groupId];
      if (existing) {
        return { ...existing };
      }
      return {
        group_id: groupId,
        enabled: false,
        link: "",
        expiration_date: 0,
      };
    }
    return invoke<GroupLinkDetailDto>("group_get_link_detail", { groupId });
  },
  async groupEnableLink(groupId: string): Promise<GroupLinkDetailDto> {
    if (!isTauri()) {
      const token = `${Math.random().toString(36).slice(2, 6)}${Date.now().toString(36).slice(-4)}`;
      const next: GroupLinkDetailDto = {
        group_id: groupId,
        enabled: true,
        link: `https://zalo.me/g/teza${token}`,
        expiration_date: 0,
      };
      DEMO_GROUP_LINKS[groupId] = next;
      return { ...next };
    }
    return invoke<GroupLinkDetailDto>("group_enable_link", { groupId });
  },
  async groupDisableLink(groupId: string): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      DEMO_GROUP_LINKS[groupId] = {
        group_id: groupId,
        enabled: false,
        link: "",
        expiration_date: 0,
      };
      return {
        ok: true,
        group_id: groupId,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_disable_link", { groupId });
  },
  async onSocialEvent(handler: (ev: SocialWsEventDto) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_SOCIAL_LISTENERS.add(handler);
      return () => {
        DEMO_SOCIAL_LISTENERS.delete(handler);
      };
    }
    return listen<SocialWsEventDto>("core://social-event", (event) => {
      handler(event.payload);
    });
  },
  async contactsListFriends(): Promise<ContactFriendDto[]> {
    if (!isTauri()) {
      return DEMO_CONTACT_FRIENDS.map((f) => ({
        ...f,
        is_blocked: DEMO_BLOCKED.has(f.uid) || f.is_blocked,
      }));
    }
    return invoke<ContactFriendDto[]>("contacts_list_friends");
  },
  async contactsGetOnlineStatuses(): Promise<FriendOnlineStatusDto[]> {
    if (!isTauri()) {
      return DEMO_CONTACT_FRIENDS.map((f) => ({
        uid: f.uid,
        is_online: f.is_online,
        last_online_ts: f.last_online_ts,
        status: f.is_online ? "online" : "offline",
      }));
    }
    return invoke<FriendOnlineStatusDto[]>("contacts_get_online_statuses");
  },
  async presencePingActive(expectedUid?: string): Promise<boolean> {
    if (!isTauri()) {
      return true;
    }
    return invoke<boolean>("presence_ping_active", { expectedUid });
  },
  async presenceDeactivate(expectedUid?: string): Promise<boolean> {
    if (!isTauri()) {
      return true;
    }
    return invoke<boolean>("presence_deactivate", { expectedUid });
  },
  async groupInvitesList(
    page?: number,
    lastGroupId?: string | null,
  ): Promise<GroupInvitesListDto> {
    if (!isTauri()) {
      const list = DEMO_GROUP_INVITES.map((inv) => ({ ...inv }));
      const pageIdx = page ?? 0;
      const items = pageIdx > 0 ? [] : list;
      return {
        invitations: items,
        has_more: false,
        total: list.length,
        last_group_id: items.length > 0 ? items[items.length - 1].group_id : null,
      };
    }
    return invoke<GroupInvitesListDto>("group_invites_list", {
      page: page ?? 0,
      lastGroupId: lastGroupId ?? null,
    });
  },
  async groupInviteAccept(groupId: string): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      const idx = DEMO_GROUP_INVITES.findIndex((inv) => inv.group_id === groupId);
      const invite = idx >= 0 ? DEMO_GROUP_INVITES.splice(idx, 1)[0] : null;
      if (invite && !DEMO_THREADS.some((t) => t.id === invite.group_id)) {
        DEMO_THREADS.unshift({
          id: invite.group_id,
          title: invite.name,
          original_name: invite.name,
          alias: "",
          avatar: invite.avatar,
          kind: "group",
          last_preview: "Bạn đã tham gia nhóm",
          last_ts: Date.now(),
          unread_count: 0,
          is_pinned: false,
          is_muted: false,
          last_read_in_ts: 0,
          peer_read_ts: 0,
          muted_until_ts: 0,
          is_archived: false,
        });
      }
      emitDemoSocialEvent({
        kind: "group_invite_updated",
        thread_id: groupId,
        user_id: null,
        self_removed: false,
      });
      return {
        ok: true,
        group_id: groupId,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_invite_accept", { groupId });
  },
  async groupInviteReject(
    groupIds: string[],
    block?: boolean,
  ): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      const rejectSet = new Set(groupIds.map((id) => id.trim()).filter(Boolean));
      DEMO_GROUP_INVITES = DEMO_GROUP_INVITES.filter((inv) => !rejectSet.has(inv.group_id));
      emitDemoSocialEvent({
        kind: "group_invite_updated",
        thread_id: groupIds[0] ?? null,
        user_id: null,
        self_removed: false,
      });
      return {
        ok: true,
        group_id: groupIds[0] ?? "",
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_invite_reject", {
      groupIds,
      block: Boolean(block),
    });
  },
  async friendListBlocked(): Promise<BlockedUserDto[]> {
    if (!isTauri()) {
      const result: BlockedUserDto[] = [];
      for (const uid of DEMO_BLOCKED) {
        const saved = DEMO_BLOCKED_PROFILES[uid];
        const friend = DEMO_CONTACT_FRIENDS.find((f) => f.uid === uid);
        const thread = DEMO_THREADS.find((t) => t.id === uid);
        result.push({
          uid,
          display_name:
            saved?.display_name ||
            friend?.display_name ||
            thread?.title ||
            `Người dùng ${uid}`,
          avatar: saved?.avatar || friend?.avatar || thread?.avatar || "",
        });
      }
      return result;
    }
    return invoke<BlockedUserDto[]>("friend_list_blocked");
  },
  async groupsFindByMemberUids(memberUids: string[]): Promise<Record<string, string[]>> {
    if (!isTauri()) {
      const wanted = new Set(memberUids.map((uid) => uid.trim()).filter(Boolean));
      const out: Record<string, string[]> = {};
      if (wanted.size === 0) return out;
      for (const [groupId, meta] of Object.entries(DEMO_GROUP_MEMBERS)) {
        for (const m of meta.members) {
          if (wanted.has(m.id)) {
            if (!out[m.id]) out[m.id] = [];
            if (!out[m.id].includes(groupId)) out[m.id].push(groupId);
          }
        }
      }
      return out;
    }
    return invoke<Record<string, string[]>>("groups_find_by_member_uids", { memberUids });
  },
  async onPresenceUpdated(cb: (ev: PresenceUpdatedEvent) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_PRESENCE_LISTENERS.add(cb);
      return () => {
        DEMO_PRESENCE_LISTENERS.delete(cb);
      };
    }
    return listen<PresenceUpdatedEvent>("core://presence-updated", (event) => {
      cb(event.payload);
    });
  },

  async groupChangeOwner(groupId: string, newOwnerId: string): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      const cleanNewOwner = newOwnerId.trim();
      const meta = DEMO_GROUP_MEMBERS[groupId];
      if (meta && cleanNewOwner) {
        meta.creator_id = cleanNewOwner;
        meta.admin_ids = meta.admin_ids.filter((id) => id !== cleanNewOwner);
        meta.members = meta.members.map((m) => ({
          ...m,
          role:
            m.id === cleanNewOwner
              ? "Trưởng nhóm"
              : meta.admin_ids.includes(m.id)
                ? "Phó nhóm"
                : "Thành viên",
        }));
      }
      emitDemoSocialEvent({
        kind: "group_owner_changed",
        thread_id: groupId,
        user_id: cleanNewOwner || null,
        self_removed: false,
      });
      return {
        ok: true,
        group_id: groupId,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_change_owner", { groupId, newOwnerId });
  },
  async groupDisperse(groupId: string): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      const idx = DEMO_THREADS.findIndex((t) => t.id === groupId);
      if (idx >= 0) DEMO_THREADS.splice(idx, 1);
      delete DEMO_GROUP_MEMBERS[groupId];
      delete DEMO_GROUP_SETTINGS[groupId];
      delete DEMO_GROUP_PENDING[groupId];
      delete DEMO_GROUP_LINKS[groupId];
      delete DEMO_GROUP_BLOCKED[groupId];
      delete DEMO_BOARD_TOPICS[groupId];
      emitDemoSocialEvent({
        kind: "group_dispersed",
        thread_id: groupId,
        user_id: null,
        self_removed: true,
      });
      return {
        ok: true,
        group_id: groupId,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_disperse", { groupId });
  },
  async groupBlockedMembersList(
    groupId: string,
    page?: number,
  ): Promise<GroupBlockedMembersListDto> {
    const pageNum = page ?? 1;
    if (!isTauri()) {
      const all = DEMO_GROUP_BLOCKED[groupId] ?? [];
      const pageSize = 50;
      const start = Math.max(0, (pageNum - 1) * pageSize);
      const slice = all.slice(start, start + pageSize).map((m) => ({ ...m }));
      return {
        members: slice,
        has_more: start + pageSize < all.length,
      };
    }
    return invoke<GroupBlockedMembersListDto>("group_blocked_members_list", {
      groupId,
      page: pageNum,
    });
  },
  async groupBlockedMembersAdd(
    groupId: string,
    memberIds: string[],
  ): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      const list = DEMO_GROUP_BLOCKED[groupId] ?? [];
      const existingUids = new Set(list.map((m) => m.uid));
      const allKnownMembers = Object.values(DEMO_GROUP_MEMBERS).flatMap((g) => g.members);
      for (const rawId of memberIds) {
        const uid = rawId.trim();
        if (!uid || existingUids.has(uid)) continue;
        existingUids.add(uid);
        const known = allKnownMembers.find((m) => m.id === uid);
        const friend = DEMO_CONTACT_FRIENDS.find((f) => f.uid === uid);
        list.push({
          uid,
          display_name: known?.name || friend?.display_name || `Người dùng ${uid}`,
          avatar: known?.avatar || friend?.avatar || "",
        });
      }
      DEMO_GROUP_BLOCKED[groupId] = list;
      return {
        ok: true,
        group_id: groupId,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_blocked_members_add", { groupId, memberIds });
  },
  async groupBlockedMembersRemove(
    groupId: string,
    memberIds: string[],
  ): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      const removeSet = new Set(memberIds.map((id) => id.trim()).filter(Boolean));
      DEMO_GROUP_BLOCKED[groupId] = (DEMO_GROUP_BLOCKED[groupId] ?? []).filter(
        (m) => !removeSet.has(m.uid),
      );
      return {
        ok: true,
        group_id: groupId,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_blocked_members_remove", { groupId, memberIds });
  },
  async groupLinkPreview(link: string): Promise<GroupLinkPreviewDto> {
    const cleanLink = link.trim();
    if (!isTauri()) {
      if (!validateZaloGroupInviteUrl(cleanLink)) {
        throw new Error("Link nhóm Zalo không hợp lệ hoặc đã hết hạn (mã 227).");
      }
      const matchedEntry = Object.values(DEMO_GROUP_LINKS).find(
        (d) => d.enabled && d.link.toLowerCase() === cleanLink.toLowerCase(),
      );
      if (matchedEntry) {
        const thread = DEMO_THREADS.find((t) => t.id === matchedEntry.group_id);
        const meta = DEMO_GROUP_MEMBERS[matchedEntry.group_id];
        return {
          group_id: matchedEntry.group_id,
          name: thread?.title || "Nhóm Teza Demo",
          avatar: thread?.avatar || "",
          desc: "Nhóm thảo luận nội bộ trên Teza.",
          creator_id: meta?.creator_id || "me",
          total_members: meta?.members.length ?? 3,
          has_more_members: false,
          is_member: Boolean(thread),
          link: cleanLink,
        };
      }
      const slug = cleanLink.split("/g/")[1]?.split(/[?#]/)[0] || "demo";
      return {
        group_id: `grp-link-${slug}`,
        name: `Cộng đồng Teza (${slug.slice(0, 8)})`,
        avatar: "",
        desc: "Nhóm chia sẻ kinh nghiệm & hỗ trợ người dùng Teza.",
        creator_id: "u2",
        total_members: 28,
        has_more_members: true,
        is_member: DEMO_THREADS.some((t) => t.id === `grp-link-${slug}`),
        link: cleanLink,
      };
    }
    return invoke<GroupLinkPreviewDto>("group_link_preview", { link: cleanLink });
  },
  async groupLinkJoin(link: string): Promise<GroupActionResultDto> {
    const cleanLink = link.trim();
    if (!isTauri()) {
      const preview = await bridge.groupLinkPreview(cleanLink);
      if (preview.is_member) {
        return {
          ok: true,
          group_id: preview.group_id,
          message: "Bạn đã ở trong nhóm này (178).",
        };
      }
      DEMO_THREADS.unshift({
        id: preview.group_id,
        title: preview.name,
        original_name: preview.name,
        alias: "",
        avatar: preview.avatar,
        kind: "group",
        last_preview: "Bạn đã tham gia nhóm qua link mời",
        last_ts: Date.now(),
        unread_count: 0,
        is_pinned: false,
        is_muted: false,
        last_read_in_ts: 0,
        peer_read_ts: 0,
        muted_until_ts: 0,
        is_archived: false,
      });
      return {
        ok: true,
        group_id: preview.group_id,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("group_link_join", { link: cleanLink });
  },
  async boardList(input: {
    threadId: string;
    isGroup: boolean;
    boardType?: number;
    page?: number;
    lastId?: string;
    lastType?: number;
  }): Promise<BoardListDto> {
    if (!isTauri()) {
      const all = (DEMO_BOARD_TOPICS[input.threadId] ?? []).filter((item) =>
        input.isGroup ? !item.is_one_on_one : item.is_one_on_one || item.kind === "reminder",
      );
      const filtered =
        input.boardType === 2
          ? all.filter((i) => i.kind === "poll")
          : input.boardType === 3
            ? all.filter((i) => i.kind === "pin" || i.is_pinned)
            : all;
      const items = filtered.map((item) => ({
        ...item,
        accept_members: [...item.accept_members],
        reject_members: [...item.reject_members],
      }));
      const last = items[items.length - 1];
      return {
        items,
        has_more: false,
        last_id: last?.id ?? "",
        last_type: last?.topic_type ?? 0,
      };
    }
    return invoke<BoardListDto>("board_list", input);
  },
  async boardCreateNote(
    groupId: string,
    title: string,
    pin?: boolean,
  ): Promise<BoardTopicItemDto> {
    if (!isTauri()) {
      const now = Date.now();
      const item: BoardTopicItemDto = {
        id: `demo-note-${now}`,
        group_id: groupId,
        kind: "note",
        topic_type: 0,
        title: title.trim(),
        extra: "",
        emoji: pin ? "📌" : "📝",
        color: 0,
        start_time: -1,
        duration: 0,
        repeat: 0,
        repeat_rule: "",
        is_pinned: Boolean(pin),
        creator_id: "me",
        editor_id: "me",
        create_time: now,
        edit_time: now,
        accept_members: [],
        reject_members: [],
        my_response: 0,
        is_one_on_one: false,
      };
      DEMO_BOARD_TOPICS[groupId] = [item, ...(DEMO_BOARD_TOPICS[groupId] ?? [])];
      emitDemoBoardUpdated({
        thread_id: groupId,
        kind: "note",
        action: "create",
        topic_id: item.id,
      });
      return { ...item };
    }
    return invoke<BoardTopicItemDto>("board_create_note", {
      groupId,
      title,
      pin: Boolean(pin),
    });
  },
  async boardUpdateNote(
    groupId: string,
    topicId: string,
    title: string,
    pin?: boolean,
  ): Promise<BoardTopicItemDto> {
    if (!isTauri()) {
      const list = DEMO_BOARD_TOPICS[groupId] ?? [];
      const now = Date.now();
      let updated: BoardTopicItemDto | null = null;
      DEMO_BOARD_TOPICS[groupId] = list.map((item) => {
        if (item.id !== topicId) return item;
        updated = {
          ...item,
          title: title.trim(),
          is_pinned: pin !== undefined ? Boolean(pin) : item.is_pinned,
          editor_id: "me",
          edit_time: now,
        };
        return updated;
      });
      if (!updated) {
        throw new Error(`Không tìm thấy ghi chú ${topicId}`);
      }
      emitDemoBoardUpdated({
        thread_id: groupId,
        kind: "note",
        action: "update",
        topic_id: topicId,
      });
      return { ...(updated as BoardTopicItemDto) };
    }
    return invoke<BoardTopicItemDto>("board_update_note", {
      groupId,
      topicId,
      title,
      pin: Boolean(pin),
    });
  },
  async boardRemoveTopic(
    threadId: string,
    isGroup: boolean,
    topicId: string,
  ): Promise<GroupActionResultDto> {
    if (!isTauri()) {
      DEMO_BOARD_TOPICS[threadId] = (DEMO_BOARD_TOPICS[threadId] ?? []).filter(
        (item) => item.id !== topicId,
      );
      emitDemoBoardUpdated({
        thread_id: threadId,
        kind: "topic",
        action: "remove",
        topic_id: topicId,
      });
      return {
        ok: true,
        group_id: threadId,
        message: "",
      };
    }
    return invoke<GroupActionResultDto>("board_remove_topic", {
      threadId,
      isGroup,
      topicId,
    });
  },
  async boardUpdateReminder(input: {
    threadId: string;
    isGroup: boolean;
    topicId: string;
    title: string;
    startTime: number;
    repeat?: number;
    emoji?: string;
    pin?: boolean;
  }): Promise<BoardTopicItemDto> {
    if (!isTauri()) {
      const list = DEMO_BOARD_TOPICS[input.threadId] ?? [];
      const now = Date.now();
      let updated: BoardTopicItemDto | null = null;
      DEMO_BOARD_TOPICS[input.threadId] = list.map((item) => {
        if (item.id !== input.topicId) return item;
        updated = {
          ...item,
          title: input.title.trim(),
          start_time: input.startTime,
          repeat: input.repeat ?? item.repeat,
          emoji: input.emoji ?? item.emoji,
          is_pinned: input.pin !== undefined ? Boolean(input.pin) : item.is_pinned,
          editor_id: "me",
          edit_time: now,
        };
        return updated;
      });
      if (!updated) {
        throw new Error(`Không tìm thấy nhắc hẹn ${input.topicId}`);
      }
      emitDemoBoardUpdated({
        thread_id: input.threadId,
        kind: "reminder",
        action: "update",
        topic_id: input.topicId,
      });
      return { ...(updated as BoardTopicItemDto) };
    }
    return invoke<BoardTopicItemDto>("board_update_reminder", input);
  },
  async boardGetReminderDetail(eventId: string): Promise<BoardTopicItemDto> {
    if (!isTauri()) {
      for (const items of Object.values(DEMO_BOARD_TOPICS)) {
        const found = items.find((i) => i.id === eventId);
        if (found) {
          return {
            ...found,
            accept_members: [...found.accept_members],
            reject_members: [...found.reject_members],
          };
        }
      }
      throw new Error(`Không tìm thấy nhắc hẹn ${eventId}`);
    }
    return invoke<BoardTopicItemDto>("board_get_reminder_detail", { eventId });
  },
  async boardReminderRsvp(
    groupId: string,
    eventId: string,
    accept: boolean,
  ): Promise<ReminderRsvpListDto> {
    if (!isTauri()) {
      let acceptMembers: string[] = [];
      let rejectMembers: string[] = [];
      const list = DEMO_BOARD_TOPICS[groupId] ?? [];
      let matched = false;
      DEMO_BOARD_TOPICS[groupId] = list.map((item) => {
        if (item.id !== eventId) return item;
        matched = true;
        const nextAccept = item.accept_members.filter((u) => u !== "me");
        const nextReject = item.reject_members.filter((u) => u !== "me");
        if (accept) {
          nextAccept.push("me");
        } else {
          nextReject.push("me");
        }
        acceptMembers = [...nextAccept];
        rejectMembers = [...nextReject];
        return {
          ...item,
          accept_members: nextAccept,
          reject_members: nextReject,
          my_response: accept ? 1 : 2,
        };
      });
      if (!matched) {
        if (accept) acceptMembers = ["me"];
        else rejectMembers = ["me"];
      }
      emitDemoBoardUpdated({
        thread_id: groupId,
        kind: "reminder",
        action: accept ? "accept_remind" : "reject_remind",
        topic_id: eventId,
      });
      return {
        event_id: eventId,
        accept_members: acceptMembers,
        reject_members: rejectMembers,
      };
    }
    return invoke<ReminderRsvpListDto>("board_reminder_rsvp", {
      groupId,
      eventId,
      accept,
    });
  },
  async boardReminderRsvpList(eventId: string): Promise<ReminderRsvpListDto> {
    if (!isTauri()) {
      for (const items of Object.values(DEMO_BOARD_TOPICS)) {
        const found = items.find((i) => i.id === eventId);
        if (found) {
          return {
            event_id: eventId,
            accept_members: [...found.accept_members],
            reject_members: [...found.reject_members],
          };
        }
      }
      return {
        event_id: eventId,
        accept_members: [],
        reject_members: [],
      };
    }
    return invoke<ReminderRsvpListDto>("board_reminder_rsvp_list", { eventId });
  },
  async onBoardUpdated(cb: (ev: BoardUpdatedEvent) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_BOARD_LISTENERS.add(cb);
      return () => {
        DEMO_BOARD_LISTENERS.delete(cb);
      };
    }
    return listen<BoardUpdatedEvent>("core://board-updated", (event) => {
      cb(event.payload);
    });
  },

  async aiGetConfig(): Promise<AiConfigDto> {
    if (!isTauri()) {
      return {
        ...DEMO_AI_CONFIG,
        zeroclaw_allowed_roots: [...(DEMO_AI_CONFIG.zeroclaw_allowed_roots ?? [])],
        zeroclaw_allowed_thread_ids: [...(DEMO_AI_CONFIG.zeroclaw_allowed_thread_ids ?? [])],
      };
    }
    return invoke<AiConfigDto>("ai_get_config");
  },
  async aiUpdateConfig(update: AiConfigUpdateDto): Promise<AiConfigDto> {
    if (!isTauri()) {
      const next: AiConfigDto = {
        ...DEMO_AI_CONFIG,
        zeroclaw_allowed_roots: [...(DEMO_AI_CONFIG.zeroclaw_allowed_roots ?? [])],
        zeroclaw_allowed_thread_ids: [...(DEMO_AI_CONFIG.zeroclaw_allowed_thread_ids ?? [])],
      };
      const prevBackend = DEMO_AI_CONFIG.backend;
      if (typeof update.enabled === "boolean") next.enabled = update.enabled;
      if (
        update.backend === "cloud_api" ||
        update.backend === "zeroclaw" ||
        update.backend === "antigravity"
      ) {
        next.backend = update.backend;
      }
      if (typeof update.api_base_url === "string") {
        next.api_base_url = update.api_base_url.trim() || DEFAULT_CLOUD_API_BASE_URL;
      }
      if (update.clear_api_key) {
        next.has_api_key = false;
        next.api_key_preview = "";
      } else if (typeof update.api_key === "string" && update.api_key.trim()) {
        const cleanKey = update.api_key.trim();
        next.has_api_key = true;
        next.api_key_preview =
          cleanKey.length > 8 ? `${cleanKey.slice(0, 4)}...${cleanKey.slice(-4)}` : "••••";
      }
      if (typeof update.model === "string") {
        const cleanModel = update.model.trim();
        next.model =
          next.backend === "antigravity"
            ? cleanModel === DEFAULT_ZEROCLAW_MODEL
              ? ""
              : cleanModel
            : cleanModel ||
              (next.backend === "cloud_api" ? DEFAULT_CLOUD_API_MODEL : DEFAULT_ZEROCLAW_MODEL);
      } else if (next.backend === "cloud_api" && next.model === DEFAULT_ZEROCLAW_MODEL) {
        next.model = DEFAULT_CLOUD_API_MODEL;
      } else if (
        next.backend === "antigravity" &&
        (prevBackend !== "antigravity" || next.model === DEFAULT_ZEROCLAW_MODEL)
      ) {
        next.model = "";
      }
      if (typeof update.zeroclaw_path === "string") {
        next.zeroclaw_path = update.zeroclaw_path.trim() || DEFAULT_ZEROCLAW_PATH;
      }
      if (typeof update.antigravity_path === "string") {
        next.antigravity_path = update.antigravity_path.trim() || DEFAULT_ANTIGRAVITY_PATH;
      }
      if (typeof update.antigravity_effort === "string") {
        next.antigravity_effort = normalizeAntigravityEffort(update.antigravity_effort);
      }
      if (typeof update.zeroclaw_gateway_url === "string") {
        next.zeroclaw_gateway_url = update.zeroclaw_gateway_url.trim();
      }
      if (typeof update.zeroclaw_safe_tools === "boolean") {
        next.zeroclaw_safe_tools = update.zeroclaw_safe_tools;
      }
      if (
        update.teza_access_level === "isolated" ||
        update.teza_access_level === "read_only" ||
        update.teza_access_level === "supervised" ||
        update.teza_access_level === "autonomous"
      ) {
        next.teza_access_level = update.teza_access_level;
      }
      if (
        update.system_access_level === "safe" ||
        update.system_access_level === "supervised" ||
        update.system_access_level === "full"
      ) {
        next.system_access_level = update.system_access_level;
      }
      if (Array.isArray(update.zeroclaw_allowed_roots)) {
        const seenRoots = new Set<string>();
        const cleanedRoots: string[] = [];
        for (const raw of update.zeroclaw_allowed_roots) {
          if (cleanedRoots.length >= 32) break;
          if (typeof raw !== "string") continue;
          const clean = raw.trim().replace(/^"(.*)"$/, "$1").trim();
          if (!clean || clean.length > 512) continue;
          const key = clean.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
          if (seenRoots.has(key)) continue;
          seenRoots.add(key);
          cleanedRoots.push(clean);
        }
        next.zeroclaw_allowed_roots = cleanedRoots;
      }
      if (Array.isArray(update.zeroclaw_allowed_thread_ids)) {
        const seenIds = new Set<string>();
        const cleanedIds: string[] = [];
        for (const raw of update.zeroclaw_allowed_thread_ids) {
          if (cleanedIds.length >= 200) break;
          if (typeof raw !== "string") continue;
          const clean = raw.trim();
          if (!clean || seenIds.has(clean)) continue;
          seenIds.add(clean);
          cleanedIds.push(clean);
        }
        next.zeroclaw_allowed_thread_ids = cleanedIds;
      }
      if (typeof update.obsidian_vault_path === "string") {
        next.obsidian_vault_path = update.obsidian_vault_path
          .trim()
          .replace(/^"(.*)"$/, "$1")
          .trim();
      }
      if (typeof update.allow_miniapp_builder === "boolean") {
        next.allow_miniapp_builder = update.allow_miniapp_builder;
      }
      if (typeof update.allow_auto_file_write === "boolean") {
        next.allow_auto_file_write = update.allow_auto_file_write;
      }
      if (typeof update.system_prompt === "string") {
        next.system_prompt = update.system_prompt;
      }
      if (typeof update.summary_language === "string") {
        next.summary_language = update.summary_language;
      }
      if (typeof update.max_summary_messages === "number") {
        next.max_summary_messages = update.max_summary_messages;
      }
      if (update.clear_zeroclaw_token) {
        next.has_zeroclaw_token = false;
        next.zeroclaw_token_preview = "";
      } else if (typeof update.zeroclaw_token === "string" && update.zeroclaw_token.trim()) {
        const cleanTok = update.zeroclaw_token.trim();
        next.has_zeroclaw_token = true;
        next.zeroclaw_token_preview =
          cleanTok.length > 8 ? `${cleanTok.slice(0, 4)}••••${cleanTok.slice(-4)}` : "••••";
      }
      DEMO_AI_CONFIG = next;
      return {
        ...next,
        zeroclaw_allowed_roots: [...(next.zeroclaw_allowed_roots ?? [])],
        zeroclaw_allowed_thread_ids: [...(next.zeroclaw_allowed_thread_ids ?? [])],
      };
    }
    return invoke<AiConfigDto>("ai_update_config", {
      update: {
        ...update,
        clear_api_key: Boolean(update.clear_api_key),
        clear_zeroclaw_token: Boolean(update.clear_zeroclaw_token),
      },
    });
  },
  async aiListModels(baseUrl?: string, apiKey?: string): Promise<AiModelInfoDto[]> {
    if (!isTauri()) {
      const targetUrl = baseUrl?.trim() || DEMO_AI_CONFIG.api_base_url;
      const preset = getAiCloudProviderPreset(detectAiCloudProvider(targetUrl));
      return (preset?.recommendedModels ?? []).map((m) => ({
        id: m.id,
        is_free: Boolean(m.isFree),
        owned_by: preset?.name ?? null,
      }));
    }
    return invoke<AiModelInfoDto[]>("ai_list_models", {
      baseUrl: baseUrl?.trim() ? baseUrl.trim() : null,
      apiKey: apiKey?.trim() ? apiKey.trim() : null,
    });
  },
  async aiProbeCli(cliPath?: string, gatewayUrl?: string): Promise<AiCliProbeDto> {
    if (!isTauri()) {
      return {
        available: false,
        resolved_path: null,
        version: null,
        mode: gatewayUrl?.trim() ? "gateway" : "cli",
        error: "ZeroClaw chỉ chạy trên ứng dụng Teza cài đặt cho máy tính.",
      };
    }
    return invoke<AiCliProbeDto>("ai_probe_cli", {
      cliPath: cliPath ?? null,
      gatewayUrl: gatewayUrl ?? null,
    });
  },
  async aiInstallZeroClaw(): Promise<AiInstallZeroClawResponseDto> {
    if (!isTauri()) {
      throw new Error("Tải và cài đặt ZeroClaw chỉ hỗ trợ trên ứng dụng máy tính.");
    }
    return invoke<AiInstallZeroClawResponseDto>("ai_install_zeroclaw");
  },
  async onZeroClawInstallProgress(
    handler: (ev: ZeroClawInstallProgressDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<ZeroClawInstallProgressDto>("core://zeroclaw-install-progress", (event) => {
      handler(event.payload);
    });
  },
  async aiProbeAntigravity(cliPath?: string): Promise<AntigravityProbeDto> {
    if (!isTauri()) {
      return {
        available: false,
        supports_acp: false,
        needs_update: false,
        authenticated: false,
        version: null,
        resolved_path: cliPath?.trim() || null,
        tier_name: null,
        auth_methods: [
          {
            id: "oauth-personal",
            name: "Google Account",
            description: "Sign in with your Google account",
          },
        ],
        models: [],
        effort_levels: [],
        current_model: null,
        current_effort: null,
        error: "Antigravity CLI (agy acp) chỉ chạy trên ứng dụng Teza cài đặt cho máy tính.",
      };
    }
    return invoke<AntigravityProbeDto>("ai_probe_antigravity", {
      cliPath: cliPath ?? null,
    });
  },
  async aiInstallAntigravity(): Promise<AiInstallAntigravityResponseDto> {
    if (!isTauri()) {
      throw new Error("Tải và cài đặt Antigravity CLI chỉ hỗ trợ trên ứng dụng máy tính.");
    }
    return invoke<AiInstallAntigravityResponseDto>("ai_install_antigravity");
  },
  async aiAntigravityLogin(methodId?: string): Promise<AntigravityProbeDto> {
    if (!isTauri()) {
      throw new Error("Đăng nhập Antigravity CLI bằng Google chỉ hỗ trợ trên ứng dụng máy tính.");
    }
    return invoke<AntigravityProbeDto>("ai_antigravity_login", {
      methodId: methodId ?? null,
    });
  },
  async aiListAntigravityModels(): Promise<AntigravityProbeDto> {
    if (!isTauri()) {
      return this.aiProbeAntigravity(DEMO_AI_CONFIG.antigravity_path);
    }
    return invoke<AntigravityProbeDto>("ai_list_antigravity_models");
  },
  async onAntigravityInstallProgress(
    handler: (ev: AntigravityInstallProgressDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<AntigravityInstallProgressDto>("core://antigravity-install-progress", (event) => {
      handler(event.payload);
    });
  },
  async aiListSessions(limit?: number): Promise<AiSessionDto[]> {
    if (!isTauri()) {
      const knownIds = new Set(DEMO_AI_SESSIONS.map((s) => s.id));
      for (const msg of DEMO_AI_MESSAGES) {
        if (!knownIds.has(msg.session_id)) {
          knownIds.add(msg.session_id);
          touchDemoAiSessionOnMessage(msg);
        }
      }
      const hydrated = DEMO_AI_SESSIONS.map((s) => hydrateDemoAiSession(s)).sort(
        (a, b) => b.updated_ts - a.updated_ts || b.id.localeCompare(a.id),
      );
      return limit && limit > 0 ? hydrated.slice(0, limit) : hydrated;
    }
    return invoke<AiSessionDto[]>("ai_list_sessions", {
      limit: limit ?? null,
    });
  },
  async aiCreateSession(title?: string): Promise<AiSessionDto> {
    if (!isTauri()) {
      const now = Date.now();
      const cleanTitle = (title ?? "").trim().slice(0, 120) || "Cuộc trò chuyện mới";
      const created: AiSessionDto = {
        id: `ai-${now}-${Math.random().toString(36).slice(2, 6)}`,
        title: cleanTitle,
        created_ts: now,
        updated_ts: now,
        message_count: 0,
        last_preview: "",
      };
      DEMO_AI_SESSIONS = [created, ...DEMO_AI_SESSIONS];
      return { ...created };
    }
    return invoke<AiSessionDto>("ai_create_session", {
      title: title ?? null,
    });
  },
  async aiRenameSession(sessionId: string, title: string): Promise<AiSessionDto> {
    if (!isTauri()) {
      const sid = (sessionId || "").trim();
      const cleanTitle = (title || "").trim().slice(0, 120);
      if (!sid) {
        throw new Error("Mã cuộc trò chuyện AI không hợp lệ.");
      }
      if (!cleanTitle) {
        throw new Error("Tiêu đề cuộc trò chuyện AI không được để trống.");
      }
      const existing = DEMO_AI_SESSIONS.find((s) => s.id === sid);
      if (!existing) {
        throw new Error("Không tìm thấy cuộc trò chuyện AI.");
      }
      const updated: AiSessionDto = {
        ...existing,
        title: cleanTitle,
      };
      DEMO_AI_SESSIONS = DEMO_AI_SESSIONS.map((s) => (s.id === sid ? updated : s));
      return hydrateDemoAiSession(updated);
    }
    return invoke<AiSessionDto>("ai_rename_session", {
      sessionId,
      title,
    });
  },
  async aiDeleteSession(sessionId: string): Promise<number> {
    if (!isTauri()) {
      const sid = (sessionId || "").trim();
      const before = DEMO_AI_MESSAGES.length;
      DEMO_AI_MESSAGES = DEMO_AI_MESSAGES.filter((m) => m.session_id !== sid);
      DEMO_AI_SESSIONS = DEMO_AI_SESSIONS.filter((s) => s.id !== sid);
      return before - DEMO_AI_MESSAGES.length;
    }
    return invoke<number>("ai_delete_session", {
      sessionId,
    });
  },
  async aiListMessages(sessionId?: string, limit?: number): Promise<AiStoredMessageDto[]> {
    if (!isTauri()) {
      const sid = sessionId || "default";
      const list = DEMO_AI_MESSAGES.filter((m) => m.session_id === sid);
      return (limit ? list.slice(-limit) : list).map((m) => ({ ...m }));
    }
    return invoke<AiStoredMessageDto[]>("ai_list_messages", {
      sessionId: sessionId ?? null,
      limit: limit ?? null,
    });
  },
  async aiClearMessages(sessionId?: string): Promise<number> {
    if (!isTauri()) {
      const sid = sessionId || "default";
      const before = DEMO_AI_MESSAGES.length;
      DEMO_AI_MESSAGES = DEMO_AI_MESSAGES.filter((m) => m.session_id !== sid);
      DEMO_AI_SESSIONS = DEMO_AI_SESSIONS.map((s) =>
        s.id === sid ? { ...s, message_count: 0, last_preview: "" } : s,
      );
      return before - DEMO_AI_MESSAGES.length;
    }
    return invoke<number>("ai_clear_messages", {
      sessionId: sessionId ?? null,
    });
  },
  async aiChatSend(prompt: string, sessionId?: string): Promise<AiStoredMessageDto> {
    if (!isTauri()) {
      if (!DEMO_AI_CONFIG.enabled) {
        throw new Error("Trợ lý AI đang tắt. Hãy bật trong Cài đặt → Trợ lý AI.");
      }
      const sid = sessionId || "default";
      const now = Date.now();
      const userMsg: AiStoredMessageDto = {
        id: `demo-ai-u-${now}`,
        session_id: sid,
        role: "user",
        content: prompt,
        model: DEMO_AI_CONFIG.model,
        backend: DEMO_AI_CONFIG.backend,
        ts: now,
      };
      DEMO_AI_MESSAGES = [...DEMO_AI_MESSAGES, userMsg];
      touchDemoAiSessionOnMessage(userMsg);
      const backendNote =
        DEMO_AI_CONFIG.backend === "antigravity"
          ? "Antigravity CLI (agy acp)"
          : DEMO_AI_CONFIG.backend === "cloud_api"
            ? "khóa API đã cấu hình"
            : "ZeroClaw";
      const replyText = `[Chế độ demo] Đã nhận câu hỏi: "${prompt.trim().slice(0, 140)}".\n\n- Đây là phản hồi mô phỏng cục bộ khi chạy ngoài Tauri.\n- Khi chạy trên ứng dụng máy tính, Trợ lý AI sẽ xử lý trực tiếp bằng **${backendNote}**.`;
      for (const fn of DEMO_AI_STREAM_LISTENERS) {
        try {
          fn({ session_id: sid, delta: replyText });
        } catch {
        }
      }
      const modelMsg: AiStoredMessageDto = {
        id: `demo-ai-m-${now + 1}`,
        session_id: sid,
        role: "model",
        content: replyText,
        model: DEMO_AI_CONFIG.model,
        backend: DEMO_AI_CONFIG.backend,
        ts: now + 1,
      };
      DEMO_AI_MESSAGES = [...DEMO_AI_MESSAGES, modelMsg];
      touchDemoAiSessionOnMessage(modelMsg);
      return { ...modelMsg };
    }
    return invoke<AiStoredMessageDto>("ai_chat_send", {
      prompt,
      sessionId: sessionId ?? null,
    });
  },
  async aiChatCancel(sessionId?: string): Promise<boolean> {
    if (!isTauri()) {
      return false;
    }
    return invoke<boolean>("ai_chat_cancel", {
      sessionId: sessionId ?? null,
    });
  },
  async aiRunZeroClawCommand(
    command: string,
    sessionId?: string,
  ): Promise<AiCommandResultDto> {
    if (!isTauri()) {
      const norm = (command || "").trim().toLowerCase();
      const sid = (sessionId || "default").trim() || "default";
      switch (norm) {
        case "memory":
        case "memory_list":
        case "memory_stats": {
          const msgCount = DEMO_AI_MESSAGES.filter((m) => m.session_id === sid).length;
          return {
            command: norm,
            title: "Trí nhớ ZeroClaw",
            output: `Chế độ xem trước — phiên "${sid}" hiện có ${msgCount} tin nhắn cục bộ. Trí nhớ ZeroClaw thật chỉ hoạt động trên ứng dụng Teza máy tính.`,
            ok: true,
          };
        }
        case "memory_clear":
          return {
            command: "memory_clear",
            title: "Xóa trí nhớ ZeroClaw",
            output: `Đã xóa trí nhớ mô phỏng của phiên "${sid}" (chế độ xem trước).`,
            ok: true,
          };
        case "skills":
        case "skills_list":
          return {
            command: "skills",
            title: "Kỹ năng ZeroClaw",
            output:
              "Chưa có kỹ năng nào được cài trong chế độ xem trước. Mở Teza trên máy tính để xem danh sách kỹ năng ZeroClaw.",
            ok: true,
          };
        case "status":
          return {
            command: "status",
            title: "Trạng thái ZeroClaw",
            output: `Chế độ xem trước (ngoài Tauri) — công cụ an toàn: ${DEMO_AI_CONFIG.zeroclaw_safe_tools ? "Đang bật" : "Đang tắt"}.`,
            ok: true,
          };
        default:
          throw new Error(`Lệnh ZeroClaw không được hỗ trợ: ${command}`);
      }
    }
    return invoke<AiCommandResultDto>("ai_run_zeroclaw_command", {
      command,
      sessionId: sessionId ?? null,
    });
  },
  async aiSummarizeUnread(threadId: string): Promise<AiSummaryDto> {
    if (!isTauri()) {
      if (!DEMO_AI_CONFIG.enabled) {
        throw new Error("Trợ lý AI đang tắt. Hãy bật trong Cài đặt → Trợ lý AI.");
      }
      const list = (DEMO_MESSAGES[threadId] ?? []).slice(-DEMO_AI_CONFIG.max_summary_messages);
      const summaryText =
        list.length > 0
          ? `Tóm tắt nhanh ${list.length} tin nhắn gần đây trong hội thoại (chế độ demo).`
          : "Không có tin nhắn chưa đọc nào cần tóm tắt.";
      for (const fn of DEMO_AI_SUMMARY_LISTENERS) {
        try {
          fn({ thread_id: threadId, delta: summaryText });
        } catch {
        }
      }
      return {
        summary: summaryText,
        bullet_points: list
          .slice(-3)
          .map((m) => `${m.sender_name}: ${(m.text || m.attachment_name || "").slice(0, 80)}`),
        action_items: list.length > 0 ? ["Xem lại tin nhắn mới nhất và phản hồi khi thuận tiện."] : [],
        message_count: list.length,
        backend: DEMO_AI_CONFIG.backend,
        model: DEMO_AI_CONFIG.model,
      };
    }
    try {
      return await invoke<AiSummaryDto>("ai_summarize_unread", { threadId });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const clean = stripAntigravityAuthMarker(raw);
      throw new Error(clean || raw);
    }
  },
  async aiTranslateText(
    text: string,
    targetLang: string,
    tone?: DraftTranslateTone,
  ): Promise<string> {
    if (!isTauri()) {
      return `[AI Demo${tone === "polite" ? " (Polite)" : ""} -> ${targetLang}] ${text}`;
    }
    try {
      return await invoke<string>("ai_translate_text", {
        text,
        targetLang,
        tone: tone ?? null,
      });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const clean = stripAntigravityAuthMarker(raw);
      throw new Error(clean || raw);
    }
  },
  async cancelMemeRequest(requestId: string): Promise<void> {
    if (!isTauri()) return;
    await Promise.allSettled([
      invoke("ai_cancel_meme_request", { requestId }),
      emit("teza://meme-cancel", requestId),
    ]);
  },
  async aiGenerateMemeImage(params: import("./utils/memeStudio").MemeImageCommand): Promise<ArrayBuffer> {
    if (!isTauri()) throw new Error("MEME_IMAGE_UNAVAILABLE");
    if (!params.memeRequestId || params.expectedBackend !== "antigravity" || typeof params.expectedModel !== "string" ||
      !(params.mode === "create" && params.memePhoto === undefined || params.mode === "edit" && params.memePhoto?.consent === true)) {
      throw new Error("MEME_IMAGE_INPUT");
    }
    const { instruction, mode, expectedBackend, expectedModel, memeRequestId, memePhoto, aspectRatio, stylePreset, purpose } = params;
    return invoke<ArrayBuffer>("ai_generate_meme_image", {
      instruction, mode, expectedBackend, expectedModel, memeRequestId,
      aspectRatio: aspectRatio ?? null,
      stylePreset: stylePreset ?? null,
      purpose: purpose ?? null,
      ...(memePhoto && { memePhoto: {
        width: memePhoto.width, height: memePhoto.height, rgbaBase64: memePhoto.rgbaBase64, consent: true,
      } }),
    });
  },
  async aiComposeStyledMessage(params: {
    instruction: string;
    memeRequestId?: string;
    preset?: string;
    recipientName?: string;
    tone?: string;
    lang?: string;
    expectedBackend?: "cloud_api" | "antigravity";
    expectedApiBaseUrl?: string;
    expectedModel?: string;
    memePhoto?: { width: number; height: number; rgbaBase64: string; consent: true };
  }): Promise<import("./utils/automationHelpers").AiComposedMessageDto> {
    if (!isTauri()) {
      const { demoComposedMessage } = await import("./utils/aiComposeDemo.ts");
      return demoComposedMessage(params);
    }
    if (params.preset === "meme") {
      const validProvider = params.expectedBackend === "antigravity"
        ? typeof params.expectedModel === "string" && params.expectedApiBaseUrl === undefined
        : params.expectedBackend === "cloud_api" && !!params.expectedApiBaseUrl && !!params.expectedModel;
      if (!validProvider || !params.memeRequestId || (params.memePhoto && params.memePhoto.consent !== true)) {
        throw new Error("meme-unavailable");
      }
    }
    try {
      return await invoke<import("./utils/automationHelpers").AiComposedMessageDto>(
        "ai_compose_styled_message",
        {
          instruction: params.instruction,
          preset: params.preset ?? "custom",
          recipientName: params.preset === "meme" ? "" : params.recipientName ?? "",
          tone: params.tone ?? "warm",
          lang: params.lang ?? "vi",
          ...(params.preset === "meme" && {
            memeRequestId: params.memeRequestId,
            expectedBackend: params.expectedBackend,
            ...(params.expectedBackend === "cloud_api" && { expectedApiBaseUrl: params.expectedApiBaseUrl }),
            expectedModel: params.expectedModel,
            memePhoto: params.memePhoto && {
              width: params.memePhoto.width,
              height: params.memePhoto.height,
              rgbaBase64: params.memePhoto.rgbaBase64,
              consent: params.memePhoto.consent,
            },
          }),
        },
      );
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      throw new Error(stripAntigravityAuthMarker(raw) || raw);
    }
  },
  async aiGenerateCardDesign(params: {
    instruction: string;
    preset?: string;
    recipientName?: string;
    tone?: string;
    lang?: string;
  }): Promise<import("./utils/automationHelpers").AiCardDesignDto> {
    if (!isTauri()) {
      const { demoCardDesign } = await import("./utils/aiComposeDemo.ts");
      return demoCardDesign(params);
    }
    try {
      return await invoke<import("./utils/automationHelpers").AiCardDesignDto>(
        "ai_generate_card_design",
        {
          instruction: params.instruction,
          preset: params.preset ?? "custom",
          recipientName: params.recipientName ?? "",
          tone: params.tone ?? "warm",
          lang: params.lang ?? "vi",
        },
      );
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      throw new Error(stripAntigravityAuthMarker(raw) || raw);
    }
  },
  async birthdayListNotes(): Promise<import("./types").ContactBirthdayNoteDto[]> {
    if (!isTauri()) return [];
    return invoke<import("./types").ContactBirthdayNoteDto[]>("birthday_list_notes");
  },
  async birthdaySetNote(
    threadId: string,
    birthdayMd: string,
    note = "",
  ): Promise<import("./types").ContactBirthdayNoteDto | null> {
    if (!isTauri()) {
      if (!birthdayMd.trim()) return null;
      return { thread_id: threadId, birthday_md: birthdayMd, note, updated_ts: Date.now() };
    }
    return invoke<import("./types").ContactBirthdayNoteDto | null>("birthday_set_note", {
      threadId,
      birthdayMd,
      note,
    });
  },
  async scheduleCreateBatch(
    input: import("./utils/automationHelpers").CreateBatchScheduledMessageInput,
  ): Promise<ScheduledMessageDto[]> {
    if (!isTauri()) {
      const now = Date.now();
      const batchId = `batch-${now}`;
      const created = input.targets.map((target, idx) => {
        const dto: ScheduledMessageDto = {
          id: `demo-sched-${now}-${idx}`,
          thread_id: target.thread_id,
          thread_title: target.thread_title,
          thread_kind: target.thread_kind,
          task_kind: "message",
          text: input.text.replace(/\{(?:tên|ten|name)\}/gi, target.thread_title),
          text_styles: input.text_styles ?? [],
          batch_id: batchId,
          batch_label: input.batch_label,
          attachment_path: input.attachment_path ?? "",
          snapshot_attachment: Boolean(input.snapshot_attachment),
          attachment_source_name: input.attachment_source_name ?? "",
          send_at_ts: input.send_at_ts + idx * 4000,
          recurrence: input.recurrence,
          misfire_policy: input.misfire_policy,
          misfire_grace_secs: input.misfire_grace_secs ?? 600,
          status: "pending",
          retry_count: 0,
          last_error: "",
          last_result: "",
          created_at: now,
          updated_at: now,
          sent_at_ts: 0,
        };
        return dto;
      });
      DEMO_SCHEDULES = [...created, ...DEMO_SCHEDULES];
      emitDemoScheduleUpdated(created[0] ?? null);
      return created;
    }
    return invoke<ScheduledMessageDto[]>("schedule_create_batch", { input });
  },
  async scheduleCancelBatch(batchId: string): Promise<number> {
    if (!isTauri()) {
      let n = 0;
      DEMO_SCHEDULES = DEMO_SCHEDULES.map((s) => {
        if (s.batch_id === batchId && s.status === "pending") {
          n += 1;
          return { ...s, status: "cancelled", updated_at: Date.now() };
        }
        return s;
      });
      emitDemoScheduleUpdated(null);
      return n;
    }
    return invoke<number>("schedule_cancel_batch", { batchId });
  },
  async scheduleDeleteBatch(batchId: string): Promise<number> {
    if (!isTauri()) {
      const before = DEMO_SCHEDULES.length;
      DEMO_SCHEDULES = DEMO_SCHEDULES.filter((s) => s.batch_id !== batchId);
      emitDemoScheduleUpdated(null);
      return before - DEMO_SCHEDULES.length;
    }
    return invoke<number>("schedule_delete_batch", { batchId });
  },
  async scheduleSaveGeneratedMedia(
    fileName: string,
    base64Data: string,
  ): Promise<{ path: string; name: string; size: number }> {
    if (!isTauri()) {
      return { path: `demo://generated/${fileName}`, name: fileName, size: base64Data.length };
    }
    return invoke<{ path: string; name: string; size: number }>("schedule_save_generated_media", {
      fileName,
      base64Data,
    });
  },
  async onAiStreamDelta(handler: (ev: AiStreamDeltaEvent) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_AI_STREAM_LISTENERS.add(handler);
      return () => {
        DEMO_AI_STREAM_LISTENERS.delete(handler);
      };
    }
    return listen<AiStreamDeltaEvent>("core://ai-stream-delta", (event) => {
      handler(event.payload);
    });
  },
  async onAiSummaryDelta(handler: (ev: AiSummaryDeltaEvent) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_AI_SUMMARY_LISTENERS.add(handler);
      return () => {
        DEMO_AI_SUMMARY_LISTENERS.delete(handler);
      };
    }
    return listen<AiSummaryDeltaEvent>("core://ai-summary-delta", (event) => {
      handler(event.payload);
    });
  },
  async aiResolveToolApproval(
    approvalId: string,
    decision: AiApprovalDecision,
  ): Promise<boolean> {
    if (!isTauri()) {
      const idx = DEMO_AI_PENDING_APPROVALS.findIndex((a) => a.approval_id === approvalId);
      if (idx < 0) return false;
      const [removed] = DEMO_AI_PENDING_APPROVALS.splice(idx, 1);
      for (const fn of DEMO_AI_TOOL_APPROVAL_RESOLVED_LISTENERS) {
        try {
          fn({ approval_id: approvalId, session_id: removed.session_id, decision });
        } catch {
        }
      }
      return true;
    }
    return invoke<boolean>("ai_resolve_tool_approval", { approvalId, decision });
  },
  async aiEmergencyStop(): Promise<AiEmergencyStopResult> {
    if (!isTauri()) {
      const cleared = DEMO_AI_PENDING_APPROVALS;
      DEMO_AI_PENDING_APPROVALS = [];
      for (const req of cleared) {
        for (const fn of DEMO_AI_TOOL_APPROVAL_RESOLVED_LISTENERS) {
          try {
            fn({
              approval_id: req.approval_id,
              session_id: req.session_id,
              decision: "cancelled",
            });
          } catch {
          }
        }
      }
      return {
        cancelled_approvals: cleared.length,
        killed_processes: 0,
      };
    }
    return invoke<AiEmergencyStopResult>("ai_emergency_stop");
  },
  async aiListToolAuditLogs(limit?: number): Promise<AiToolAuditEntry[]> {
    if (!isTauri()) {
      return (limit && limit > 0
        ? DEMO_AI_TOOL_AUDIT_LOGS.slice(0, limit)
        : DEMO_AI_TOOL_AUDIT_LOGS
      ).map((row) => ({ ...row }));
    }
    return invoke<AiToolAuditEntry[]>("ai_list_tool_audit_logs", {
      limit: limit ?? null,
    });
  },
  async aiMcpStatus(): Promise<AiMcpStatusDto> {
    if (!isTauri()) {
      const tezaLevel = DEMO_AI_CONFIG.teza_access_level ?? "isolated";
      const sysLevel = DEMO_AI_CONFIG.system_access_level ?? "safe";
      const tezaCount =
        tezaLevel === "read_only" ? 10 : tezaLevel === "supervised" || tezaLevel === "autonomous" ? 21 : 0;
      const sysCount = sysLevel === "supervised" || sysLevel === "full" ? 6 : 0;
      const obsidianCount = (DEMO_AI_CONFIG.obsidian_vault_path ?? "").trim() ? 4 : 0;
      const miniAppCount = DEMO_AI_CONFIG.allow_miniapp_builder ? 8 : 0;
      const totalTools = tezaCount + sysCount + obsidianCount + miniAppCount;
      const running = Boolean(
        DEMO_AI_CONFIG.enabled &&
          (DEMO_AI_CONFIG.backend === "zeroclaw" || DEMO_AI_CONFIG.backend === "antigravity") &&
          totalTools > 0,
      );
      return {
        running,
        exposed_tools_count: running ? totalTools : 0,
        pending_approvals_count: DEMO_AI_PENDING_APPROVALS.length,
        active_powershell_count: 0,
        workspace_dir: "LocalAppData/Teza/ai_workspace",
        forbidden_paths: [
          "C:\\Windows",
          "C:\\Windows\\System32",
          "C:\\Program Files",
          "~/.ssh",
          "~/.gnupg",
          "~/.aws",
          "Teza DB & DPAPI keys",
        ],
      };
    }
    return invoke<AiMcpStatusDto>("ai_mcp_status");
  },
  async aiPickAllowedRootDir(title?: string): Promise<string | null> {
    if (!isTauri()) {
      return null;
    }
    return invoke<string | null>("ai_pick_allowed_root_dir", { title: title ?? null });
  },
  async onAiToolActivity(handler: (ev: AiToolActivityEvent) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_AI_TOOL_ACTIVITY_LISTENERS.add(handler);
      return () => {
        DEMO_AI_TOOL_ACTIVITY_LISTENERS.delete(handler);
      };
    }
    return listen<AiToolActivityEvent>("core://ai-tool-activity", (event) => {
      handler(event.payload);
    });
  },
  async onAiToolApproval(handler: (ev: AiToolApprovalRequest) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_AI_TOOL_APPROVAL_LISTENERS.add(handler);
      return () => {
        DEMO_AI_TOOL_APPROVAL_LISTENERS.delete(handler);
      };
    }
    return listen<AiToolApprovalRequest>("core://ai-tool-approval", (event) => {
      handler(event.payload);
    });
  },
  async onAiToolApprovalResolved(
    handler: (ev: AiToolApprovalResolvedEvent) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_AI_TOOL_APPROVAL_RESOLVED_LISTENERS.add(handler);
      return () => {
        DEMO_AI_TOOL_APPROVAL_RESOLVED_LISTENERS.delete(handler);
      };
    }
    return listen<AiToolApprovalResolvedEvent>("core://ai-tool-approval-resolved", (event) => {
      handler(event.payload);
    });
  },
  async onAiComposeDraft(handler: (ev: AiComposeDraftEvent) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_AI_COMPOSE_DRAFT_LISTENERS.add(handler);
      return () => {
        DEMO_AI_COMPOSE_DRAFT_LISTENERS.delete(handler);
      };
    }
    return listen<AiComposeDraftEvent>("core://ai-compose-draft", (event) => {
      handler(event.payload);
    });
  },
  async onAiOpenThread(handler: (ev: AiOpenThreadEvent) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_AI_OPEN_THREAD_LISTENERS.add(handler);
      return () => {
        DEMO_AI_OPEN_THREAD_LISTENERS.delete(handler);
      };
    }
    return listen<AiOpenThreadEvent>("core://ai-open-thread", (event) => {
      handler(event.payload);
    });
  },

  async scheduleList(statusFilter?: string, limit?: number): Promise<ScheduledMessageDto[]> {
    if (!isTauri()) {
      let items = DEMO_SCHEDULES;
      if (statusFilter && statusFilter !== "all") {
        const wanted = new Set(statusFilter.split(",").map((s) => s.trim()));
        items = items.filter((it) => wanted.has(it.status));
      }
      return (limit ? items.slice(0, limit) : items).map((it) => ({ ...it }));
    }
    return invoke<ScheduledMessageDto[]>("schedule_list", {
      statusFilter: statusFilter ?? null,
      limit: limit ?? null,
    });
  },
  async scheduleCreate(input: CreateScheduledMessageInput): Promise<ScheduledMessageDto> {
    const payload = {
      thread_id: input.thread_id,
      thread_title: input.thread_title,
      thread_kind: input.thread_kind,
      task_kind: input.task_kind ?? "message",
      text: input.text,
      attachment_path: input.attachment_path ?? "",
      snapshot_attachment: Boolean(input.snapshot_attachment),
      attachment_source_name: input.attachment_source_name ?? "",
      send_at_ts: input.send_at_ts,
      recurrence: input.recurrence,
      misfire_policy: input.misfire_policy,
      misfire_grace_secs: input.misfire_grace_secs ?? 600,
    };
    if (!isTauri()) {
      const now = Date.now();
      const created: ScheduledMessageDto = {
        id: `demo-sched-${now}-${Math.random().toString(36).slice(2, 6)}`,
        thread_id: payload.thread_id,
        thread_title: payload.thread_title || payload.thread_id || "Tác vụ AI",
        thread_kind: payload.thread_kind,
        task_kind: payload.task_kind,
        text: payload.text,
        attachment_path: payload.attachment_path,
        snapshot_attachment: payload.snapshot_attachment,
        attachment_source_name: payload.attachment_source_name,
        send_at_ts: payload.send_at_ts,
        recurrence: payload.recurrence,
        misfire_policy: payload.misfire_policy,
        misfire_grace_secs: payload.misfire_grace_secs,
        status: "pending",
        retry_count: 0,
        last_error: "",
        last_result: "",
        created_at: now,
        updated_at: now,
        sent_at_ts: 0,
      };
      DEMO_SCHEDULES = [created, ...DEMO_SCHEDULES];
      emitDemoScheduleUpdated(created);
      return { ...created };
    }
    return invoke<ScheduledMessageDto>("schedule_create", { input: payload });
  },
  async scheduleUpdate(
    id: string,
    input: UpdateScheduledMessageInput,
  ): Promise<ScheduledMessageDto | null> {
    if (!isTauri()) {
      const idx = DEMO_SCHEDULES.findIndex((s) => s.id === id);
      if (idx < 0) return null;
      const updated: ScheduledMessageDto = {
        ...DEMO_SCHEDULES[idx],
        ...(input.thread_title !== undefined ? { thread_title: input.thread_title } : {}),
        ...(input.thread_kind !== undefined ? { thread_kind: input.thread_kind } : {}),
        ...(input.task_kind !== undefined ? { task_kind: input.task_kind } : {}),
        ...(input.text !== undefined ? { text: input.text } : {}),
        ...(input.text_styles !== undefined ? { text_styles: input.text_styles } : {}),
        ...(input.attachment_path !== undefined ? { attachment_path: input.attachment_path } : {}),
        ...(input.snapshot_attachment !== undefined
          ? { snapshot_attachment: input.snapshot_attachment }
          : {}),
        ...(input.attachment_source_name !== undefined
          ? { attachment_source_name: input.attachment_source_name }
          : {}),
        ...(input.send_at_ts !== undefined ? { send_at_ts: input.send_at_ts } : {}),
        ...(input.recurrence !== undefined ? { recurrence: input.recurrence } : {}),
        ...(input.misfire_policy !== undefined ? { misfire_policy: input.misfire_policy } : {}),
        ...(input.misfire_grace_secs !== undefined
          ? { misfire_grace_secs: input.misfire_grace_secs }
          : {}),
        updated_at: Date.now(),
      };
      DEMO_SCHEDULES = DEMO_SCHEDULES.map((s) => (s.id === id ? updated : s));
      emitDemoScheduleUpdated(updated);
      return { ...updated };
    }
    return invoke<ScheduledMessageDto | null>("schedule_update", { id, input });
  },
  async scheduleCancel(id: string): Promise<boolean> {
    if (!isTauri()) {
      const target = DEMO_SCHEDULES.find((s) => s.id === id);
      if (!target) return false;
      const updated: ScheduledMessageDto = {
        ...target,
        status: "cancelled",
        updated_at: Date.now(),
      };
      DEMO_SCHEDULES = DEMO_SCHEDULES.map((s) => (s.id === id ? updated : s));
      emitDemoScheduleUpdated(updated);
      return true;
    }
    return invoke<boolean>("schedule_cancel", { id });
  },
  async scheduleDelete(id: string): Promise<boolean> {
    if (!isTauri()) {
      const before = DEMO_SCHEDULES.length;
      DEMO_SCHEDULES = DEMO_SCHEDULES.filter((s) => s.id !== id);
      if (DEMO_SCHEDULES.length !== before) {
        emitDemoScheduleUpdated(null);
        return true;
      }
      return false;
    }
    return invoke<boolean>("schedule_delete", { id });
  },
  async scheduleSendNow(id: string): Promise<ScheduledMessageDto | null> {
    if (!isTauri()) {
      const target = DEMO_SCHEDULES.find((s) => s.id === id);
      if (!target) return null;
      const now = Date.now();
      const updated: ScheduledMessageDto = {
        ...target,
        status: "sent",
        sent_at_ts: now,
        updated_at: now,
      };
      DEMO_SCHEDULES = DEMO_SCHEDULES.map((s) => (s.id === id ? updated : s));
      emitDemoScheduleUpdated(updated);
      return { ...updated };
    }
    return invoke<ScheduledMessageDto | null>("schedule_send_now", { id });
  },
  async onScheduleUpdated(
    handler: (ev: ScheduledMessageDto | null) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_SCHEDULE_LISTENERS.add(handler);
      return () => {
        DEMO_SCHEDULE_LISTENERS.delete(handler);
      };
    }
    return listen<ScheduledMessageDto | null>("core://schedule-updated", (event) => {
      handler(event.payload);
    });
  },

  async localApiGetConfig(): Promise<LocalApiConfigDto> {
    if (!isTauri()) {
      return { ...DEMO_LOCAL_API_CONFIG };
    }
    return invoke<LocalApiConfigDto>("local_api_get_config");
  },
  async localApiGetStatus(): Promise<LocalApiStatusDto> {
    if (!isTauri()) {
      return {
        enabled: DEMO_LOCAL_API_CONFIG.enabled,
        running: DEMO_LOCAL_API_CONFIG.enabled,
        bind_addr: `127.0.0.1:${DEMO_LOCAL_API_CONFIG.port}`,
        port: DEMO_LOCAL_API_CONFIG.port,
        active_clients: DEMO_API_CLIENTS.filter((c) => c.enabled).length,
      };
    }
    return invoke<LocalApiStatusDto>("local_api_get_status");
  },
  async localApiUpdateConfig(config: LocalApiConfigDto): Promise<LocalApiStatusDto> {
    if (!isTauri()) {
      DEMO_LOCAL_API_CONFIG = { ...config };
      return this.localApiGetStatus();
    }
    return invoke<LocalApiStatusDto>("local_api_update_config", { config });
  },
  async localApiKillSwitch(): Promise<LocalApiStatusDto> {
    if (!isTauri()) {
      DEMO_LOCAL_API_CONFIG = { ...DEMO_LOCAL_API_CONFIG, enabled: false };
      return this.localApiGetStatus();
    }
    return invoke<LocalApiStatusDto>("local_api_kill_switch");
  },
  async localApiListClients(): Promise<ApiClientDto[]> {
    if (!isTauri()) {
      return DEMO_API_CLIENTS.map((c) => ({ ...c }));
    }
    return invoke<ApiClientDto[]>("local_api_list_clients");
  },
  async localApiCreateClient(input: CreateApiClientInput): Promise<CreatedApiClientDto> {
    if (!isTauri()) {
      const now = Date.now();
      const rawToken = `teza_demo_${Math.random().toString(36).slice(2)}${now.toString(36)}`;
      const client: ApiClientDto = {
        id: `demo-client-${now}`,
        name: input.name,
        token_prefix: rawToken.slice(0, 12),
        scopes: [...input.scopes],
        allowed_thread_ids: [...input.allowed_thread_ids],
        allowed_attachment_roots: [...(input.allowed_attachment_roots ?? [])],
        rate_limit_per_min: input.rate_limit_per_min,
        enabled: true,
        created_at: now,
        last_used_at: 0,
      };
      DEMO_API_CLIENTS = [client, ...DEMO_API_CLIENTS];
      return { client: { ...client }, raw_token: rawToken };
    }
    return invoke<CreatedApiClientDto>("local_api_create_client", {
      name: input.name,
      scopes: input.scopes,
      allowedThreadIds: input.allowed_thread_ids,
      allowedAttachmentRoots: input.allowed_attachment_roots ?? [],
      rateLimitPerMin: input.rate_limit_per_min,
    });
  },
  async localApiUpdateClient(
    id: string,
    input: UpdateApiClientInput,
  ): Promise<ApiClientDto | null> {
    if (!isTauri()) {
      const idx = DEMO_API_CLIENTS.findIndex((c) => c.id === id);
      if (idx < 0) return null;
      const updated: ApiClientDto = {
        ...DEMO_API_CLIENTS[idx],
        ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
        ...(input.scopes !== undefined ? { scopes: [...input.scopes] } : {}),
        ...(input.allowed_thread_ids !== undefined
          ? { allowed_thread_ids: [...input.allowed_thread_ids] }
          : {}),
        ...(input.allowed_attachment_roots !== undefined
          ? { allowed_attachment_roots: [...input.allowed_attachment_roots] }
          : {}),
        ...(typeof input.rate_limit_per_min === "number"
          ? { rate_limit_per_min: input.rate_limit_per_min }
          : {}),
      };
      DEMO_API_CLIENTS = DEMO_API_CLIENTS.map((c) => (c.id === id ? updated : c));
      return { ...updated };
    }
    return invoke<ApiClientDto | null>("local_api_update_client", {
      id,
      enabled: input.enabled ?? null,
      scopes: input.scopes ?? null,
      allowedThreadIds: input.allowed_thread_ids ?? null,
      allowedAttachmentRoots: input.allowed_attachment_roots ?? null,
      rateLimitPerMin: input.rate_limit_per_min ?? null,
    });
  },
  async localApiDeleteClient(id: string): Promise<boolean> {
    if (!isTauri()) {
      const before = DEMO_API_CLIENTS.length;
      DEMO_API_CLIENTS = DEMO_API_CLIENTS.filter((c) => c.id !== id);
      return DEMO_API_CLIENTS.length !== before;
    }
    return invoke<boolean>("local_api_delete_client", { id });
  },
  async localApiListAuditLogs(limit?: number): Promise<ApiAuditLogDto[]> {
    if (!isTauri()) {
      return (limit ? DEMO_API_AUDIT_LOGS.slice(0, limit) : DEMO_API_AUDIT_LOGS).map((row) => ({
        ...row,
      }));
    }
    return invoke<ApiAuditLogDto[]>("local_api_list_audit_logs", {
      limit: limit ?? null,
    });
  },
  async localApiClearAuditLogs(): Promise<number> {
    if (!isTauri()) {
      const count = DEMO_API_AUDIT_LOGS.length;
      DEMO_API_AUDIT_LOGS = [];
      return count;
    }
    return invoke<number>("local_api_clear_audit_logs");
  },
  async onLocalApiAudit(handler: (ev: ApiAuditLogDto) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_LOCAL_API_AUDIT_LISTENERS.add(handler);
      return () => {
        DEMO_LOCAL_API_AUDIT_LISTENERS.delete(handler);
      };
    }
    return listen<ApiAuditLogDto>("core://local-api-audit", (event) => {
      handler(event.payload);
    });
  },
  async getKeepRecalledMessages(): Promise<boolean> {
    if (!isTauri()) {
      try {
        const raw = window.localStorage.getItem("teza.keep_recalled_messages");
        if (raw === "0" || raw === "false") return false;
      } catch {
      }
      return true;
    }
    return invoke<boolean>("app_get_keep_recalled_messages");
  },
  async setKeepRecalledMessages(enabled: boolean): Promise<boolean> {
    if (!isTauri()) {
      try {
        window.localStorage.setItem("teza.keep_recalled_messages", enabled ? "1" : "0");
      } catch {
      }
      return enabled;
    }
    return invoke<boolean>("app_set_keep_recalled_messages", { enabled });
  },
  async onCoreDelta(handler: (envelope: CoreDeltaEnvelope) => void): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<CoreDeltaEnvelope>("core://delta", (event) => {
      handler(event.payload);
    });
  },
  async setContactAlias(userId: string, alias: string): Promise<void> {
    if (!isTauri()) {
      const cleanAlias = alias.trim();
      const t = DEMO_THREADS.find((item) => item.id === userId);
      if (t) {
        if (!t.original_name?.trim() && t.title.trim()) {
          t.original_name = t.title.trim();
        }
        t.alias = cleanAlias;
        t.title = cleanAlias || t.original_name || t.title;
      }
      const friend = DEMO_CONTACT_FRIENDS.find((item) => item.uid === userId);
      if (friend) {
        friend.alias = cleanAlias;
      }
      return;
    }
    return invoke("contact_set_alias", { userId, alias });
  },
  async parseLink(url: string): Promise<LinkPreviewDto> {
    if (!isTauri()) {
      const parsed = new URL(url);
      return {
        href: url,
        src: parsed.hostname,
        title: parsed.hostname,
        desc: url,
        thumb: "",
        media_json: "{}",
        link_type: 0,
      };
    }
    return invoke<LinkPreviewDto>("link_parse", { url });
  },
  async sendLinkMessage(
    threadId: string,
    text: string,
    preview: LinkPreviewDto,
    mentions?: OutgoingMention[],
    urgency?: number,
    textStyles?: TextStyleSpanDto[],
  ): Promise<MessageDto> {
    const cleanTextStyles = textStyles && textStyles.length > 0 ? textStyles : null;
    if (!isTauri()) {
      const trimmedText = text.trim();
      const displayText = trimmedText || preview.href;
      const leadTrim = text.length - text.trimStart().length;
      const demoStyles =
        trimmedText && displayText === trimmedText && cleanTextStyles
          ? cleanTextStyles
              .map((sp) => {
                const start = Math.max(0, Math.min(trimmedText.length, sp.start - leadTrim));
                const end = Math.max(start, Math.min(trimmedText.length, sp.start - leadTrim + sp.len));
                return end > start ? { start, len: end - start, st: sp.st } : null;
              })
              .filter((sp): sp is TextStyleSpanDto => sp !== null)
          : [];
      const msg: MessageDto = {
        msg_id: `preview-link-${Date.now()}`,
        thread_id: threadId,
        sender_id: "me",
        sender_name: "Bạn",
        text: displayText,
        msg_type: "chat.link",
        ts: Date.now(),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: null,
        reactions: [],
        attachment_url: preview.href,
        attachment_name: preview.title || preview.href,
        thumb_url: preview.thumb || null,
        text_styles: demoStyles.length > 0 ? demoStyles : null,
        urgency: urgency === 1 || urgency === 2 ? urgency : 0,
      };
      DEMO_MESSAGES[threadId] = [...(DEMO_MESSAGES[threadId] ?? []), msg];
      touchDemoThread(threadId, msg.text, msg.ts);
      return msg;
    }
    return invoke<MessageDto>("message_send_link", {
      threadId,
      text,
      preview,
      mentions: mentions && mentions.length > 0 ? mentions : null,
      urgency: urgency === 1 || urgency === 2 ? urgency : null,
      textStyles: cleanTextStyles,
    });
  },
  async sendTyping(threadId: string): Promise<void> {
    if (!isTauri() || !typingEnabled("send")) return;
    await invoke("typing_send", { threadId }).catch(() => undefined);
  },
  async onTyping(handler: (ev: TypingEventDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<TypingEventDto>("core://typing", (event) => {
      handler(event.payload);
    });
  },
  async onLabelsUpdated(handler: () => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen("core://labels-updated", () => {
      handler();
    });
  },
  async searchThreadMessages(request: ThreadSearchRequest): Promise<ThreadSearchHit[]> {
    if (!isTauri()) return loadedThreadHits(DEMO_MESSAGES[request.threadId] ?? [], request);
    return invoke<ThreadSearchHit[]>("messages_search_thread", { ...request });
  },
  async fetchMediaStore(
    threadId: string,
    mediaType: "media" | "file" | "link",
    limit = 50,
    lastId?: string | null,
  ): Promise<MediaStorePageDto> {
    if (!isTauri()) {
      return { items: [], has_more: false, last_id: null };
    }
    return invoke<MediaStorePageDto>("thread_fetch_media_store", {
      threadId,
      mediaType,
      limit,
      lastId: lastId ?? null,
    });
  },

  async miniappListInstalled(): Promise<MiniAppInstallDto[]> {
    if (!isTauri()) {
      return DEMO_MINIAPP_INSTALLS.map((item) => ({
        ...item,
        manifest: {
          ...item.manifest,
          placements: [...item.manifest.placements],
          permissions: [...item.manifest.permissions],
          networkAllowlist: [...item.manifest.networkAllowlist],
        },
      }));
    }
    return invoke<MiniAppInstallDto[]>("miniapp_list_installed");
  },
  async miniappInstallLocal(path?: string | null): Promise<MiniAppInstallDto | null> {
    if (!isTauri()) {
      const now = Date.now();
      const rawName = (path || "").trim().split(/[\\/]/).pop() || `custom-app-${now.toString(36)}`;
      const slug = rawName.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "") || "custom-app";
      const appId = slug.includes(".") ? slug.slice(0, 63) : `local.demo.${slug.slice(0, 48)}`;
      const manifest: MiniAppManifestDto = {
        schemaVersion: 1,
        id: appId,
        name: rawName.replace(/\.(teza-app|zip)$/i, "") || "Local Mini App",
        version: "1.0.0",
        author: "Local Package",
        description: "Mini App cài đặt cục bộ (chế độ xem trước trình duyệt).",
        scope: "personal",
        placements: ["side-panel", "full"],
        entry: "index.html",
        icon: "icon.svg",
        permissions: ["theme:read", "storage:local", "composer:insert", "ui:toast"],
        networkAllowlist: [],
      };
      const installed: MiniAppInstallDto = {
        app_id: appId,
        version: manifest.version,
        sha256: generateDemoChannelToken(),
        scope: manifest.scope,
        source: "local",
        manifest,
        enabled: true,
        installed_at: now,
        updated_at: now,
        is_builtin: false,
      };
      DEMO_MINIAPP_INSTALLS = [
        installed,
        ...DEMO_MINIAPP_INSTALLS.filter((item) => item.app_id !== appId),
      ];
      return installed;
    }
    return invoke<MiniAppInstallDto | null>("miniapp_install_local", {
      path: path ?? null,
    });
  },
  async miniappUninstall(appId: string): Promise<boolean> {
    if (!isTauri()) {
      const target = DEMO_MINIAPP_INSTALLS.find((item) => item.app_id === appId);
      if (!target || target.is_builtin || target.source === "builtin") return false;
      DEMO_MINIAPP_INSTALLS = DEMO_MINIAPP_INSTALLS.filter((item) => item.app_id !== appId);
      return true;
    }
    return invoke<boolean>("miniapp_uninstall", { appId });
  },
  async miniappSetEnabled(appId: string, enabled: boolean): Promise<MiniAppInstallDto | null> {
    if (!isTauri()) {
      let updated: MiniAppInstallDto | null = null;
      DEMO_MINIAPP_INSTALLS = DEMO_MINIAPP_INSTALLS.map((item) => {
        if (item.app_id !== appId) return item;
        updated = { ...item, enabled, updated_at: Date.now() };
        return updated;
      });
      return updated;
    }
    return invoke<MiniAppInstallDto | null>("miniapp_set_enabled", { appId, enabled });
  },
  async miniappListPermissions(
    appId: string,
    threadId?: string | null,
  ): Promise<MiniAppPermissionDto[]> {
    if (!isTauri()) {
      const tid = (threadId ?? "").trim();
      return DEMO_MINIAPP_PERMISSIONS.filter(
        (p) => p.app_id === appId && (!tid || p.thread_id === "" || p.thread_id === tid),
      ).map((p) => ({ ...p }));
    }
    return invoke<MiniAppPermissionDto[]>("miniapp_list_permissions", {
      appId,
      threadId: threadId ?? null,
    });
  },
  async miniappSetPermission(
    appId: string,
    permission: string,
    decision: MiniAppPermissionDecision,
    threadId?: string | null,
  ): Promise<MiniAppPermissionDto> {
    if (!isTauri()) {
      const tid = (threadId ?? "").trim();
      const now = Date.now();
      const idx = DEMO_MINIAPP_PERMISSIONS.findIndex(
        (p) => p.app_id === appId && p.thread_id === tid && p.permission === permission,
      );
      const record: MiniAppPermissionDto = {
        app_id: appId,
        thread_id: tid,
        permission,
        decision,
        updated_at: now,
      };
      if (idx >= 0) DEMO_MINIAPP_PERMISSIONS[idx] = record;
      else DEMO_MINIAPP_PERMISSIONS.push(record);
      return { ...record };
    }
    return invoke<MiniAppPermissionDto>("miniapp_set_permission", {
      appId,
      permission,
      decision,
      threadId: threadId ?? null,
    });
  },
  async miniappOpenSession(input: MiniAppOpenSessionInput): Promise<MiniAppSessionDto> {
    if (!isTauri()) {
      const matched =
        DEMO_MINIAPP_INSTALLS.find((item) => item.app_id === input.appId)?.manifest ??
        Array.from(DEMO_MINIAPP_GROUP_BINDINGS.values())
          .flat()
          .find((b) => b.app_id === input.appId)?.manifest ?? {
          schemaVersion: 1,
          id: input.appId,
          name: input.draftId ? `Sandbox Draft (${input.draftId})` : input.appId,
          version: "0.1.0-draft",
          author: "AI Builder",
          description: "Bản xem trước Mini App trong chế độ Sandbox.",
          scope: input.groupId ? "group" : "personal",
          placements: ["side-panel", "full"],
          entry: "index.html",
          permissions: ["theme:read", "storage:local", "composer:insert", "ui:toast"],
          networkAllowlist: [],
        };
      const session: MiniAppSessionDto = {
        session_id: `demo-ma-sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        app_id: matched.id,
        entry_url: `demo://miniapp/${encodeURIComponent(matched.id)}`,
        channel_token: generateDemoChannelToken(),
        is_sandbox_preview: Boolean(input.sandboxPreview || input.draftId),
        draft_id: input.draftId ?? null,
        thread_id: input.threadId ?? null,
        group_id: input.groupId ?? null,
        manifest: matched,
      };
      DEMO_MINIAPP_SESSIONS.set(session.session_id, session);
      return session;
    }
    return invoke<MiniAppSessionDto>("miniapp_open_session", {
      appId: input.appId,
      threadId: input.threadId ?? null,
      groupId: input.groupId ?? null,
      draftId: input.draftId ?? null,
      sandboxPreview: Boolean(input.sandboxPreview),
    });
  },
  async miniappCloseSession(sessionId: string): Promise<boolean> {
    if (!isTauri()) {
      return DEMO_MINIAPP_SESSIONS.delete(sessionId);
    }
    return invoke<boolean>("miniapp_close_session", { sessionId });
  },
  async miniappRpc(
    sessionId: string,
    method: string,
    params?: Record<string, unknown>,
    channelToken?: string,
    activeThreadId?: string | null,
  ): Promise<MiniAppRpcResponseDto> {
    if (!isTauri()) {
      const session = DEMO_MINIAPP_SESSIONS.get(sessionId);
      if (!session) {
        return { ok: false, error: { code: "INVALID_SESSION", message: "Mini App session closed." } };
      }
      const p = params ?? {};
      const resolvedDemoTid =
        session.group_id ||
        (activeThreadId !== undefined
          ? (activeThreadId || "").trim()
          : session.thread_id || DEMO_THREADS[0]?.id || "");
      switch (method) {
        case "theme.get":
        case "theme:get":
          return { ok: true, result: { mode: "dark" } };
        case "context.getActiveThread":
        case "context:getActiveThread": {
          if (!resolvedDemoTid) {
            return { ok: true, result: null };
          }
          const th = DEMO_THREADS.find((item) => item.id === resolvedDemoTid);
          return {
            ok: true,
            result: th
              ? {
                  threadId: th.id,
                  name: th.title,
                  isGroup: th.kind === "group",
                  title: th.title,
                  kind: th.kind,
                }
              : {
                  threadId: resolvedDemoTid,
                  name: resolvedDemoTid,
                  isGroup: false,
                  title: resolvedDemoTid,
                  kind: "direct",
                },
          };
        }
        case "local.get":
        case "local:get": {
          const key = String(p.key ?? "");
          const scopeThread = p.perThread ? resolvedDemoTid : "";
          const storageKey = `${session.app_id}::${scopeThread}::${key}`;
          return { ok: true, result: DEMO_MINIAPP_LOCAL_KV.get(storageKey) ?? null };
        }
        case "local.set":
        case "local:set": {
          const key = String(p.key ?? "");
          const scopeThread = p.perThread ? resolvedDemoTid : "";
          const storageKey = `${session.app_id}::${scopeThread}::${key}`;
          DEMO_MINIAPP_LOCAL_KV.set(storageKey, p.value ?? null);
          return { ok: true, result: true };
        }
        case "local.delete":
        case "local:delete": {
          const key = String(p.key ?? "");
          const scopeThread = p.perThread ? resolvedDemoTid : "";
          const storageKey = `${session.app_id}::${scopeThread}::${key}`;
          return { ok: true, result: DEMO_MINIAPP_LOCAL_KV.delete(storageKey) };
        }
        case "local.list":
        case "local:list": {
          const prefix = String(p.prefix ?? "");
          const scopeThread = p.perThread ? resolvedDemoTid : "";
          const fullPrefix = `${session.app_id}::${scopeThread}::${prefix}`;
          const out: Array<{ key: string; value: unknown }> = [];
          const basePrefix = `${session.app_id}::${scopeThread}::`;
          for (const [k, v] of DEMO_MINIAPP_LOCAL_KV.entries()) {
            if (k.startsWith(fullPrefix)) {
              out.push({ key: k.slice(basePrefix.length), value: v });
            }
          }
          return { ok: true, result: out };
        }
        case "composer.insertText":
        case "composer:insertText":
        case "composer:insert": {
          const text = typeof p.text === "string" ? p.text : "";
          const mode = p.mode === "replace" ? "replace" : "append";
          const ev: MiniAppComposerInsertEvent = {
            app_id: session.app_id,
            thread_id: resolvedDemoTid || null,
            text,
            mode,
          };
          for (const fn of DEMO_MINIAPP_COMPOSER_INSERT_LISTENERS) fn(ev);
          return { ok: true, result: true };
        }
        case "messages.getRecent":
        case "messages:getRecent": {
          const tid = resolvedDemoTid || DEMO_THREADS[0]?.id || "";
          const limit = Math.min(50, Math.max(1, Number(p.limit ?? 20) || 20));
          const list = (DEMO_MESSAGES[tid] ?? []).slice(-limit).map((m) => ({
            msg_id: m.msg_id,
            sender_id: m.sender_id,
            sender_name: m.sender_name,
            text: m.text,
            ts: m.ts,
            is_outgoing: m.is_outgoing,
          }));
          return { ok: true, result: list };
        }
        case "chat.postSummary":
        case "chat:postSummary":
        case "chat:post_summary": {
          const text = typeof p.text === "string" ? p.text : "";
          const ev: MiniAppChatPostSummaryEvent = {
            request_id: `demo-post-${Date.now()}`,
            app_id: session.app_id,
            app_name: session.manifest.name,
            thread_id: session.thread_id || session.group_id || "grp-rust-vn",
            text,
          };
          for (const fn of DEMO_MINIAPP_POST_SUMMARY_LISTENERS) fn(ev);
          return { ok: true, result: { pendingConfirmation: true } };
        }
        case "chat.postImage":
        case "chat:postImage":
        case "chat:post_image": {
          const imageDataUrl =
            typeof p.imageDataUrl === "string"
              ? p.imageDataUrl.trim()
              : typeof p.dataUrl === "string"
                ? p.dataUrl.trim()
                : "";
          if (!/^data:image\/png;base64,/i.test(imageDataUrl)) {
            return {
              ok: false,
              error: {
                code: "INVALID_IMAGE",
                message: "Chỉ hỗ trợ dữ liệu ảnh định dạng PNG (data:image/png;base64,...).",
              },
            };
          }
          const caption =
            typeof p.caption === "string"
              ? p.caption
              : typeof p.text === "string"
                ? p.text
                : "";
          const filename =
            typeof p.filename === "string" && p.filename.trim()
              ? p.filename.trim()
              : "report.png";
          const ev: MiniAppChatPostSummaryEvent = {
            request_id: `demo-post-img-${Date.now()}`,
            app_id: session.app_id,
            app_name: session.manifest.name,
            thread_id: session.thread_id || session.group_id || "grp-rust-vn",
            text: caption,
            image_data_url: imageDataUrl,
            image_filename: filename,
          };
          for (const fn of DEMO_MINIAPP_POST_SUMMARY_LISTENERS) fn(ev);
          return { ok: true, result: { pendingConfirmation: true } };
        }
        case "group.getInfo":
        case "group:getInfo": {
          const gid = session.group_id || resolvedDemoTid || "";
          const th = gid ? DEMO_THREADS.find((item) => item.id === gid) : undefined;
          if (!gid || (!session.group_id && th?.kind !== "group")) {
            return {
              ok: false,
              error: { code: "NO_GROUP_CONTEXT", message: "Hội thoại hiện tại không phải là nhóm Zalo." },
            };
          }
          const meta = DEMO_GROUP_MEMBERS[gid];
          const approved =
            Boolean(session.group_id && session.group_id === gid) ||
            (DEMO_MINIAPP_GROUP_BINDINGS.get(gid) ?? []).some(
              (b) => b.app_id === session.app_id && b.status === "approved",
            );
          const driverKind =
            DEMO_MINIAPP_GROUP_DRIVERS.get(gid)?.driver_kind ?? "zalo_native";
          return {
            ok: true,
            result: {
              groupId: gid,
              name: th?.title || gid,
              myUid: "me",
              myName: "Bạn",
              myRole: meta?.creator_id === "me" ? "owner" : meta?.admin_ids.includes("me") ? "admin" : "member",
              groupAppApproved: approved,
              groupDbDriver: driverKind,
              members: (meta?.members ?? []).map((m) => ({ id: m.id, name: m.name, role: m.role })),
            },
          };
        }
        case "groupDb.put":
        case "groupDb:put": {
          const gid = session.group_id || resolvedDemoTid || "";
          const th = gid ? DEMO_THREADS.find((item) => item.id === gid) : undefined;
          if (!gid || (!session.group_id && th?.kind !== "group")) {
            return { ok: false, error: { code: "NO_GROUP_CONTEXT", message: "Không có ngữ cảnh nhóm." } };
          }
          const approved =
            Boolean(session.group_id && session.group_id === gid) ||
            (DEMO_MINIAPP_GROUP_BINDINGS.get(gid) ?? []).some(
              (b) => b.app_id === session.app_id && b.status === "approved",
            );
          if (!approved) {
            return {
              ok: false,
              error: { code: "GROUP_APP_NOT_APPROVED", message: "Mini App chưa được Trưởng/Phó nhóm duyệt." },
            };
          }
          const collection = String(p.collection ?? "default");
          const recordId = String(p.recordId ?? `rec-${Date.now()}`);
          const bucketKey = `${gid}::${session.app_id}::${collection}`;
          let bucket = DEMO_MINIAPP_GROUP_DB.get(bucketKey);
          if (!bucket) {
            bucket = new Map();
            DEMO_MINIAPP_GROUP_DB.set(bucketKey, bucket);
          }
          const rec = {
            ...(typeof p.payload === "object" && p.payload !== null ? (p.payload as Record<string, unknown>) : {}),
            _id: recordId,
            _updatedAt: Date.now(),
          };
          bucket.set(recordId, rec);
          return { ok: true, result: rec };
        }
        case "groupDb.get":
        case "groupDb:get": {
          const gid = session.group_id || resolvedDemoTid || "";
          const th = gid ? DEMO_THREADS.find((item) => item.id === gid) : undefined;
          if (!gid || (!session.group_id && th?.kind !== "group")) {
            return { ok: false, error: { code: "NO_GROUP_CONTEXT", message: "Không có ngữ cảnh nhóm." } };
          }
          const approved =
            Boolean(session.group_id && session.group_id === gid) ||
            (DEMO_MINIAPP_GROUP_BINDINGS.get(gid) ?? []).some(
              (b) => b.app_id === session.app_id && b.status === "approved",
            );
          if (!approved) {
            return {
              ok: false,
              error: { code: "GROUP_APP_NOT_APPROVED", message: "Mini App chưa được Trưởng/Phó nhóm duyệt." },
            };
          }
          const collection = String(p.collection ?? "default");
          const recordId = String(p.recordId ?? "");
          const bucket = DEMO_MINIAPP_GROUP_DB.get(`${gid}::${session.app_id}::${collection}`);
          return { ok: true, result: bucket?.get(recordId) ?? null };
        }
        case "groupDb.list":
        case "groupDb:list": {
          const gid = session.group_id || resolvedDemoTid || "";
          const th = gid ? DEMO_THREADS.find((item) => item.id === gid) : undefined;
          if (!gid || (!session.group_id && th?.kind !== "group")) {
            return { ok: false, error: { code: "NO_GROUP_CONTEXT", message: "Không có ngữ cảnh nhóm." } };
          }
          const approved =
            Boolean(session.group_id && session.group_id === gid) ||
            (DEMO_MINIAPP_GROUP_BINDINGS.get(gid) ?? []).some(
              (b) => b.app_id === session.app_id && b.status === "approved",
            );
          if (!approved) {
            return {
              ok: false,
              error: { code: "GROUP_APP_NOT_APPROVED", message: "Mini App chưa được Trưởng/Phó nhóm duyệt." },
            };
          }
          const collection = String(p.collection ?? "default");
          const bucket = DEMO_MINIAPP_GROUP_DB.get(`${gid}::${session.app_id}::${collection}`);
          return { ok: true, result: bucket ? Array.from(bucket.values()) : [] };
        }
        case "groupDb.delete":
        case "groupDb:delete": {
          const gid = session.group_id || resolvedDemoTid || "";
          const th = gid ? DEMO_THREADS.find((item) => item.id === gid) : undefined;
          if (!gid || (!session.group_id && th?.kind !== "group")) {
            return { ok: false, error: { code: "NO_GROUP_CONTEXT", message: "Không có ngữ cảnh nhóm." } };
          }
          const approved =
            Boolean(session.group_id && session.group_id === gid) ||
            (DEMO_MINIAPP_GROUP_BINDINGS.get(gid) ?? []).some(
              (b) => b.app_id === session.app_id && b.status === "approved",
            );
          if (!approved) {
            return {
              ok: false,
              error: { code: "GROUP_APP_NOT_APPROVED", message: "Mini App chưa được Trưởng/Phó nhóm duyệt." },
            };
          }
          const collection = String(p.collection ?? "default");
          const recordId = String(p.recordId ?? "");
          const bucket = DEMO_MINIAPP_GROUP_DB.get(`${gid}::${session.app_id}::${collection}`);
          return { ok: true, result: Boolean(bucket?.delete(recordId)) };
        }
        case "ui.toast":
        case "ui:toast": {
          const message = typeof p.message === "string" ? p.message : "";
          const tone =
            p.tone === "success" || p.tone === "warn" || p.tone === "error" ? p.tone : "info";
          for (const fn of DEMO_MINIAPP_TOAST_LISTENERS) {
            fn({ app_id: session.app_id, message, tone });
          }
          return { ok: true, result: true };
        }
        case "ui.exportCsv":
        case "ui:exportCsv":
        case "ui:export_csv":
          return {
            ok: true,
            result: {
              downloadClientCsv: true,
              filename: typeof p.filename === "string" ? p.filename : "export.csv",
              headers: Array.isArray(p.headers) ? p.headers : [],
              rows: Array.isArray(p.rows) ? p.rows : [],
            },
          };
        case "ui.exportXlsx":
        case "ui:exportXlsx":
        case "ui:export_xlsx":
          return {
            ok: true,
            result: {
              saved: false,
              cancelled: false,
              demoMode: true,
              fileName: typeof p.filename === "string" ? p.filename : "teza-export.xlsx",
            },
          };
        case "ui.copyImage":
        case "ui:copyImage":
        case "ui:copy_image":
          return {
            ok: true,
            result: {
              copied: false,
              demoMode: true,
            },
          };
        case "ui.exportImage":
        case "ui:exportImage":
        case "ui:export_image":
          return {
            ok: true,
            result: {
              saved: false,
              cancelled: false,
              demoMode: true,
              fileName: typeof p.filename === "string" ? p.filename : "teza-export.png",
            },
          };
        default:
          return {
            ok: false,
            error: { code: "UNSUPPORTED_METHOD", message: `Unsupported RPC method: ${method}` },
          };
      }
    }
    return invoke<MiniAppRpcResponseDto>("miniapp_rpc", {
      sessionId,
      method,
      params: params ?? {},
      channelToken: channelToken ?? "",
      activeThreadId: activeThreadId !== undefined ? activeThreadId : null,
    });
  },
  async miniappExportSkillMd(targetPath?: string | null): Promise<SavedFileResultDto | null> {
    if (!isTauri()) {
      const content = [
        "---",
        "name: teza-miniapp-builder",
        "description: Build sandboxed offline Teza Mini Apps using window.Teza SDK and teza-ui.css.",
        "---",
        "",
        "# Teza Mini App Builder Skill",
        "",
        "Always call `miniapp_get_sdk_spec` before writing or editing a Mini App draft.",
        "Use `teza-app://_sdk/teza-ui.css` for offline styling and avoid external CDN scripts.",
      ].join("\n");
      if (typeof document !== "undefined") {
        const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "SKILL.md";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      return {
        path: targetPath || "teza-miniapp-builder/SKILL.md",
        file_name: "SKILL.md",
        can_open_directly: false,
      };
    }
    return invoke<SavedFileResultDto | null>("miniapp_export_skill_md", {
      targetPath: targetPath ?? null,
    });
  },
  async miniappGroupList(groupId: string): Promise<MiniAppGroupOverviewDto> {
    if (!isTauri()) {
      const driver: MiniAppGroupDriverConfigDto = DEMO_MINIAPP_GROUP_DRIVERS.get(groupId) ?? {
        group_id: groupId,
        driver_kind: "zalo_native",
        shared_folder_path: "",
        hub_url: "",
        updated_at: DEMO_MINIAPP_INIT_TS,
      };
      const bindings = (DEMO_MINIAPP_GROUP_BINDINGS.get(groupId) ?? []).map((b) => ({
        ...b,
        manifest: {
          ...b.manifest,
          placements: [...b.manifest.placements],
          permissions: [...b.manifest.permissions],
          networkAllowlist: [...b.manifest.networkAllowlist],
        },
      }));
      return { group_id: groupId, driver: { ...driver }, bindings };
    }
    return invoke<MiniAppGroupOverviewDto>("miniapp_group_list", { groupId });
  },
  async miniappGroupSetDriver(
    groupId: string,
    driverKind: MiniAppGroupDriverKind,
    sharedFolderPath = "",
    hubUrl = "",
  ): Promise<MiniAppGroupDriverConfigDto> {
    if (!isTauri()) {
      const next: MiniAppGroupDriverConfigDto = {
        group_id: groupId,
        driver_kind: driverKind,
        shared_folder_path: sharedFolderPath.trim(),
        hub_url: hubUrl.trim(),
        updated_at: Date.now(),
      };
      DEMO_MINIAPP_GROUP_DRIVERS.set(groupId, next);
      return { ...next };
    }
    return invoke<MiniAppGroupDriverConfigDto>("miniapp_group_set_driver", {
      groupId,
      driverKind,
      sharedFolderPath,
      hubUrl,
    });
  },
  async miniappGroupSubmitLocal(
    groupId: string,
    path?: string | null,
  ): Promise<MiniAppGroupBindingDto | null> {
    if (!isTauri()) {
      const now = Date.now();
      const rawName = (path || "").trim().split(/[\\/]/).pop() || `group-app-${now.toString(36)}`;
      const slug = rawName.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "") || "group-app";
      const appId = slug.includes(".") ? slug.slice(0, 63) : `group.demo.${slug.slice(0, 48)}`;
      const meta = DEMO_GROUP_MEMBERS[groupId];
      const isAdmin = Boolean(meta && (meta.creator_id === "me" || meta.admin_ids.includes("me")));
      const manifest: MiniAppManifestDto = {
        schemaVersion: 1,
        id: appId,
        name: rawName.replace(/\.(teza-app|zip)$/i, "") || "Group Mini App",
        version: "1.0.0",
        author: "Group Submission",
        description: "Mini App nhóm nộp từ máy (chế độ xem trước).",
        scope: "group",
        placements: ["side-panel", "full"],
        entry: "index.html",
        permissions: ["theme:read", "group:info", "group:db", "ui:export_csv"],
        networkAllowlist: [],
      };
      const binding: MiniAppGroupBindingDto = {
        group_id: groupId,
        app_id: appId,
        version: manifest.version,
        sha256: generateDemoChannelToken(),
        status: isAdmin ? "approved" : "pending",
        submitted_by: "me",
        submitted_by_name: "Bạn",
        approved_by: isAdmin ? "me" : "",
        reject_reason: "",
        manifest,
        package_path: path ?? "",
        created_at: now,
        updated_at: now,
      };
      const existing = DEMO_MINIAPP_GROUP_BINDINGS.get(groupId) ?? [];
      DEMO_MINIAPP_GROUP_BINDINGS.set(groupId, [
        binding,
        ...existing.filter((b) => !(b.app_id === binding.app_id && b.version === binding.version)),
      ]);
      return { ...binding };
    }
    return invoke<MiniAppGroupBindingDto | null>("miniapp_group_submit_local", {
      groupId,
      path: path ?? null,
    });
  },
  async miniappGroupInstallBuiltin(
    groupId: string,
    appId: string,
  ): Promise<MiniAppGroupBindingDto> {
    if (!isTauri()) {
      const now = Date.now();
      const builtin =
        DEMO_MINIAPP_INSTALLS.find((item) => item.app_id === appId) ?? DEMO_MINIAPP_INSTALLS[3];
      const binding: MiniAppGroupBindingDto = {
        group_id: groupId,
        app_id: builtin.app_id,
        version: builtin.version,
        sha256: builtin.sha256,
        status: "approved",
        submitted_by: "me",
        submitted_by_name: "Bạn",
        approved_by: "me",
        reject_reason: "",
        manifest: builtin.manifest,
        package_path: "",
        created_at: now,
        updated_at: now,
      };
      const existing = DEMO_MINIAPP_GROUP_BINDINGS.get(groupId) ?? [];
      DEMO_MINIAPP_GROUP_BINDINGS.set(groupId, [
        binding,
        ...existing.filter((b) => !(b.app_id === binding.app_id && b.version === binding.version)),
      ]);
      return { ...binding };
    }
    return invoke<MiniAppGroupBindingDto>("miniapp_group_install_builtin", { groupId, appId });
  },
  async miniappGroupReview(
    groupId: string,
    appId: string,
    version: string,
    expectedSha256: string,
    approve: boolean,
    rejectReason = "",
  ): Promise<MiniAppGroupBindingDto> {
    const cleanExpectedSha = expectedSha256.trim().toLowerCase();
    if (!isTauri()) {
      const list = DEMO_MINIAPP_GROUP_BINDINGS.get(groupId) ?? [];
      const idx = list.findIndex((b) => b.app_id === appId && b.version === version);
      if (idx < 0) {
        throw new Error(`Mini App binding not found: ${appId}@${version}`);
      }
      if (approve) {
        const actualSha = list[idx].sha256.trim().toLowerCase();
        if (!cleanExpectedSha || actualSha !== cleanExpectedSha) {
          throw new Error(
            `SHA-256 mismatch for ${appId}@${version}: package changed after inspection.`,
          );
        }
      }
      const next: MiniAppGroupBindingDto = {
        ...list[idx],
        status: approve ? "approved" : "rejected",
        approved_by: approve ? "me" : "",
        reject_reason: approve ? "" : rejectReason.trim(),
        updated_at: Date.now(),
      };
      const updated = list.map((b, i) => (i === idx ? next : b));
      DEMO_MINIAPP_GROUP_BINDINGS.set(groupId, updated);
      return { ...next };
    }
    return invoke<MiniAppGroupBindingDto>("miniapp_group_review", {
      groupId,
      appId,
      version,
      expectedSha256: cleanExpectedSha,
      approve,
      rejectReason,
    });
  },
  async miniappGroupRemove(
    groupId: string,
    appId: string,
    version?: string | null,
  ): Promise<boolean> {
    if (!isTauri()) {
      const list = DEMO_MINIAPP_GROUP_BINDINGS.get(groupId) ?? [];
      const next = list.filter((b) =>
        version ? !(b.app_id === appId && b.version === version) : b.app_id !== appId,
      );
      DEMO_MINIAPP_GROUP_BINDINGS.set(groupId, next);
      return next.length !== list.length;
    }
    return invoke<boolean>("miniapp_group_remove", {
      groupId,
      appId,
      version: version ?? null,
    });
  },
  async onMiniAppPreviewDraft(
    handler: (ev: MiniAppPreviewDraftEvent) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_MINIAPP_PREVIEW_DRAFT_LISTENERS.add(handler);
      return () => {
        DEMO_MINIAPP_PREVIEW_DRAFT_LISTENERS.delete(handler);
      };
    }
    return listen<MiniAppPreviewDraftEvent>("miniapp://preview-draft", (event) => {
      handler(event.payload);
    });
  },
  async onMiniAppComposerInsert(
    handler: (ev: MiniAppComposerInsertEvent) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_MINIAPP_COMPOSER_INSERT_LISTENERS.add(handler);
      return () => {
        DEMO_MINIAPP_COMPOSER_INSERT_LISTENERS.delete(handler);
      };
    }
    return listen<MiniAppComposerInsertEvent>("miniapp://composer-insert", (event) => {
      handler(event.payload);
    });
  },
  async onMiniAppJumpToMessage(
    handler: (ev: MiniAppJumpToMessageEvent) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<MiniAppJumpToMessageEvent>("miniapp://jump-to-message", (event) => {
      handler(event.payload);
    });
  },
  async onMiniAppChatPostSummaryRequest(
    handler: (ev: MiniAppChatPostSummaryEvent) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_MINIAPP_POST_SUMMARY_LISTENERS.add(handler);
      return () => {
        DEMO_MINIAPP_POST_SUMMARY_LISTENERS.delete(handler);
      };
    }
    return listen<MiniAppChatPostSummaryEvent>("miniapp://chat-post-summary-request", (event) => {
      handler(event.payload);
    });
  },
  async onMiniAppToast(handler: (ev: MiniAppToastEvent) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_MINIAPP_TOAST_LISTENERS.add(handler);
      return () => {
        DEMO_MINIAPP_TOAST_LISTENERS.delete(handler);
      };
    }
    return listen<MiniAppToastEvent>("miniapp://toast", (event) => {
      handler(event.payload);
    });
  },
  async onMiniAppGroupUpdated(
    handler: (ev: MiniAppGroupUpdatedEvent) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_MINIAPP_GROUP_UPDATED_LISTENERS.add(handler);
      return () => {
        DEMO_MINIAPP_GROUP_UPDATED_LISTENERS.delete(handler);
      };
    }
    return listen<MiniAppGroupUpdatedEvent>("miniapp://group-updated", (event) => {
      handler(event.payload);
    });
  },
  async miniappStoreListSources(): Promise<MiniAppStoreSourceDto[]> {
    if (!isTauri()) {
      return DEMO_MINIAPP_STORE_SOURCES.map((s) => ({ ...s }));
    }
    return invoke<MiniAppStoreSourceDto[]>("miniapp_store_list_sources");
  },
  async miniappStoreSaveSources(
    sources: MiniAppStoreSourceInput[],
  ): Promise<MiniAppStoreSourceDto[]> {
    const normalizedPayload = sources.map((src, idx) => {
      const cleanUrl = (src.url || "").trim();
      const cleanName = (src.name || "").trim() || `Store ${idx + 1}`;
      const cleanId =
        (src.id || "").trim() ||
        `custom-${cleanName
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "") || idx + 1}-${Date.now().toString(36)}`;
      return {
        id: cleanId,
        name: cleanName,
        url: cleanUrl,
        public_key: (src.public_key || "").trim(),
        official: Boolean(src.official),
        enabled: src.enabled ?? true,
      };
    });
    if (!isTauri()) {
      for (const item of normalizedPayload) {
        if (!normalizeStoreSourceUrl(item.url)) {
          throw new Error(`Invalid Store URL: ${item.url}`);
        }
      }
      DEMO_MINIAPP_STORE_SOURCES = normalizedPayload;
      return DEMO_MINIAPP_STORE_SOURCES.map((s) => ({ ...s }));
    }
    return invoke<MiniAppStoreSourceDto[]>("miniapp_store_save_sources", {
      sources: normalizedPayload,
    });
  },
  async miniappStoreFetchCatalog(sourceId?: string | null): Promise<MiniAppStoreCatalogDto> {
    if (!isTauri()) {
      return buildDemoStoreCatalog(sourceId);
    }
    return invoke<MiniAppStoreCatalogDto>("miniapp_store_fetch_catalog", {
      sourceId: sourceId ?? null,
    });
  },
  async miniappStoreInstall(
    input: MiniAppStoreInstallInput,
  ): Promise<MiniAppStoreInstallResultDto> {
    if (!isTauri()) {
      const catalog = buildDemoStoreCatalog(input.sourceId);
      const item = catalog.items.find(
        (entry) => entry.app_id === input.appId && entry.version === input.version,
      );
      if (!item) {
        throw new Error(`Store app not found: ${input.appId}@${input.version}`);
      }
      if (item.requires_permission_reapproval && input.approvePermissionEscalation !== true) {
        throw new Error(
          `Permission escalation requires explicit re-approval for ${item.app_id}@${item.version}`,
        );
      }

      const now = Date.now();
      const targetGroupId = (input.targetGroupId || "").trim();
      let installedPersonal: MiniAppInstallDto | null = null;
      let groupBinding: MiniAppGroupBindingDto | null = null;

      if (!targetGroupId) {
        const install: MiniAppInstallDto = {
          app_id: item.app_id,
          version: item.version,
          sha256: item.sha256,
          scope: item.scope,
          source: item.is_builtin ? "builtin" : "store",
          manifest: {
            ...item.manifest,
            placements: [...item.manifest.placements],
            permissions: [...item.manifest.permissions],
            networkAllowlist: [...item.manifest.networkAllowlist],
          },
          enabled: true,
          installed_at: now,
          updated_at: now,
          is_builtin: item.is_builtin,
        };
        DEMO_MINIAPP_INSTALLS = [
          install,
          ...DEMO_MINIAPP_INSTALLS.filter((m) => m.app_id !== install.app_id),
        ];
        installedPersonal = { ...install };
      } else {
        const meta = DEMO_GROUP_MEMBERS[targetGroupId];
        const isAdmin = Boolean(meta && (meta.creator_id === "me" || meta.admin_ids.includes("me")));
        groupBinding = {
          group_id: targetGroupId,
          app_id: item.app_id,
          version: item.version,
          sha256: item.sha256,
          status: isAdmin ? "approved" : "pending",
          submitted_by: "me",
          submitted_by_name: "Bạn",
          approved_by: isAdmin ? "me" : "",
          reject_reason: "",
          manifest: {
            ...item.manifest,
            placements: [...item.manifest.placements],
            permissions: [...item.manifest.permissions],
            networkAllowlist: [...item.manifest.networkAllowlist],
          },
          package_path: "",
          created_at: now,
          updated_at: now,
        };
        const existing = DEMO_MINIAPP_GROUP_BINDINGS.get(targetGroupId) ?? [];
        DEMO_MINIAPP_GROUP_BINDINGS.set(targetGroupId, [
          groupBinding,
          ...existing.filter(
            (b) => !(b.app_id === groupBinding!.app_id && b.version === groupBinding!.version),
          ),
        ]);
      }

      return {
        app_id: item.app_id,
        version: item.version,
        sha256: item.sha256,
        scope: item.scope,
        installed_personal: installedPersonal,
        group_binding: groupBinding,
      };
    }
    return invoke<MiniAppStoreInstallResultDto>("miniapp_store_install", {
      sourceId: input.sourceId,
      appId: input.appId,
      version: input.version,
      targetGroupId: input.targetGroupId ?? null,
      approvePermissionEscalation: input.approvePermissionEscalation ?? null,
    });
  },
  async miniappHubSaveToken(input: {
    hubUrl: string;
    token: string;
  }): Promise<MiniAppHubTokenStatusDto> {
    const cleanUrl = input.hubUrl.trim().replace(/\/+$/, "");
    const cleanToken = input.token.trim();
    if (!isTauri()) {
      if (!normalizeStoreSourceUrl(cleanUrl)) {
        throw new Error("Invalid Hub URL");
      }
      if (!cleanToken) {
        DEMO_MINIAPP_HUB_TOKENS.delete(cleanUrl);
      } else {
        DEMO_MINIAPP_HUB_TOKENS.set(cleanUrl, cleanToken);
      }
      return {
        hub_url: cleanUrl,
        has_token: DEMO_MINIAPP_HUB_TOKENS.has(cleanUrl),
      };
    }
    return invoke<MiniAppHubTokenStatusDto>("miniapp_hub_save_token", {
      hubUrl: cleanUrl,
      token: cleanToken,
    });
  },
  async miniappHubStatus(input: { hubUrl: string }): Promise<MiniAppHubStatusDto> {
    const cleanUrl = input.hubUrl.trim().replace(/\/+$/, "");
    if (!isTauri()) {
      const valid = Boolean(normalizeStoreSourceUrl(cleanUrl));
      const hasToken = DEMO_MINIAPP_HUB_TOKENS.has(cleanUrl);
      if (!valid) {
        return {
          hub_url: cleanUrl,
          has_token: false,
          reachable: false,
          auth_mode: "unknown",
          e2ee_required: false,
          error: "Invalid Hub URL",
        };
      }
      return {
        hub_url: cleanUrl,
        has_token: hasToken,
        reachable: true,
        auth_mode: hasToken ? "bearer_token" : "challenge_response",
        e2ee_required: false,
        error: null,
      };
    }
    return invoke<MiniAppHubStatusDto>("miniapp_hub_status", { hubUrl: cleanUrl });
  },
  async miniappHubStartChallenge(input: {
    hubUrl: string;
    groupId: string;
  }): Promise<MiniAppHubChallengeDto> {
    const cleanUrl = input.hubUrl.trim().replace(/\/+$/, "");
    if (!isTauri()) {
      if (!normalizeStoreSourceUrl(cleanUrl)) {
        throw new Error("Invalid Hub URL");
      }
      const code = `TEZA-VERIFY-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      const expiresAt = Date.now() + 10 * 60_000;
      DEMO_MINIAPP_HUB_CHALLENGES.set(`${cleanUrl}::${input.groupId}`, {
        code,
        expiresAt,
        verified: false,
        ownerUid: "me",
      });
      return {
        group_id: input.groupId,
        challenge_code: code,
        expires_at: expiresAt,
      };
    }
    return invoke<MiniAppHubChallengeDto>("miniapp_hub_start_challenge", {
      hubUrl: cleanUrl,
      groupId: input.groupId,
    });
  },
  async miniappHubVerifyChallenge(input: {
    hubUrl: string;
    groupId: string;
    challengeCode: string;
  }): Promise<MiniAppHubVerifyResultDto> {
    const cleanUrl = input.hubUrl.trim().replace(/\/+$/, "");
    const cleanCode = input.challengeCode.trim();
    if (!isTauri()) {
      const entry = DEMO_MINIAPP_HUB_CHALLENGES.get(`${cleanUrl}::${input.groupId}`);
      if (!entry || entry.code !== cleanCode || Date.now() > entry.expiresAt) {
        return {
          group_id: input.groupId,
          verified: false,
          verified_owner_uid: null,
        };
      }
      entry.verified = true;
      return {
        group_id: input.groupId,
        verified: true,
        verified_owner_uid: entry.ownerUid,
      };
    }
    return invoke<MiniAppHubVerifyResultDto>("miniapp_hub_verify_challenge", {
      hubUrl: cleanUrl,
      groupId: input.groupId,
      challengeCode: cleanCode,
    });
  },
  async miniappCreateFromFiles(
    input: MiniAppCreateFromFilesInput,
  ): Promise<MiniAppStoreInstallResultDto> {
    if (!isTauri()) {
      const rawManifest = input.files["manifest.json"];
      if (!rawManifest) {
        throw new Error("Missing manifest.json in generated files.");
      }
      const manifest = JSON.parse(rawManifest) as MiniAppManifestDto;
      const now = Date.now();
      const sha256 = computeDemoSha256Hex(
        Object.keys(input.files)
          .sort()
          .map((k) => `${k}:${input.files[k]}`)
          .join("\n"),
      );
      const targetGroupId = (input.targetGroupId || "").trim();
      let installedPersonal: MiniAppInstallDto | null = null;
      let groupBinding: MiniAppGroupBindingDto | null = null;

      if (!targetGroupId) {
        const install: MiniAppInstallDto = {
          app_id: manifest.id,
          version: manifest.version,
          sha256,
          scope: manifest.scope,
          source: "local",
          manifest,
          enabled: true,
          installed_at: now,
          updated_at: now,
          is_builtin: false,
        };
        DEMO_MINIAPP_INSTALLS = [
          install,
          ...DEMO_MINIAPP_INSTALLS.filter((m) => m.app_id !== install.app_id),
        ];
        installedPersonal = { ...install };
      } else {
        const meta = DEMO_GROUP_MEMBERS[targetGroupId];
        const isAdmin = Boolean(meta && (meta.creator_id === "me" || meta.admin_ids.includes("me")));
        groupBinding = {
          group_id: targetGroupId,
          app_id: manifest.id,
          version: manifest.version,
          sha256,
          status: isAdmin ? "approved" : "pending",
          submitted_by: "me",
          submitted_by_name: "Bạn",
          approved_by: isAdmin ? "me" : "",
          reject_reason: "",
          manifest,
          package_path: "",
          created_at: now,
          updated_at: now,
        };
        const existing = DEMO_MINIAPP_GROUP_BINDINGS.get(targetGroupId) ?? [];
        DEMO_MINIAPP_GROUP_BINDINGS.set(targetGroupId, [
          groupBinding,
          ...existing.filter(
            (b) => !(b.app_id === groupBinding!.app_id && b.version === groupBinding!.version),
          ),
        ]);
      }

      return {
        app_id: manifest.id,
        version: manifest.version,
        sha256,
        scope: manifest.scope,
        installed_personal: installedPersonal,
        group_binding: groupBinding,
      };
    }
    return invoke<MiniAppStoreInstallResultDto>("miniapp_create_from_files", {
      files: input.files,
      targetGroupId: input.targetGroupId ?? null,
    });
  },
  async miniappForkToDraft(
    input: MiniAppForkToDraftInput,
  ): Promise<MiniAppForkDraftResultDto> {
    if (!isTauri()) {
      const cleanId = input.source_app_id.trim();
      const tail = (cleanId.split(".").pop() || "miniapp").replace(/[^a-z0-9_-]/gi, "-").toLowerCase();
      const draftId = input.draft_id?.trim() || `${tail}-edit`;
      const isBuiltin = DEMO_MINIAPP_INSTALLS.some((m) => m.app_id === cleanId && m.is_builtin);
      const manifestId =
        input.new_app_id?.trim() ||
        (isBuiltin
          ? cleanId.startsWith("vn.teza.")
            ? `vn.custom.${cleanId.slice("vn.teza.".length)}`
            : `${cleanId}-custom`
          : cleanId);
      const matched = DEMO_MINIAPP_INSTALLS.find((m) => m.app_id === cleanId);
      const baseName = matched?.manifest.name || cleanId;
      return {
        draftId,
        sourceAppId: cleanId,
        sourceVersion: input.version?.trim() || matched?.version || "1.0.0",
        sourceKind: isBuiltin ? "builtin" : input.group_id ? "group_binding" : "installed",
        manifestId,
        manifestName:
          input.new_name?.trim() || (manifestId !== cleanId ? `${baseName} (Tùy chỉnh)` : baseName),
        manifestVersion: input.new_version?.trim() || (manifestId !== cleanId ? "1.0.0" : "1.0.1"),
        manifestIdRewritten: manifestId !== cleanId,
        fileCount: 4,
        totalBytes: 2048,
        files: ["manifest.json", "icon.svg", "index.html", "app.js"],
      };
    }
    return invoke<MiniAppForkDraftResultDto>("miniapp_fork_to_draft", {
      input,
    });
  },

  async pickImageFile(title?: string): Promise<string | null> {
    if (!isTauri()) {
      return new Promise<string | null>((resolve) => {
        if (typeof document === "undefined") {
          resolve(null);
          return;
        }
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/png,image/jpeg,image/webp";
        let settled = false;
        const finish = (val: string | null) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        input.onchange = () => {
          const file = input.files?.[0];
          if (!file) {
            finish(null);
            return;
          }
          const reader = new FileReader();
          reader.onload = () => {
            finish(typeof reader.result === "string" ? reader.result : null);
          };
          reader.onerror = () => finish(null);
          reader.readAsDataURL(file);
        };
        input.oncancel = () => finish(null);
        input.click();
      });
    }
    return invoke<string | null>("pick_image_file", { title: title ?? null });
  },

  async quickMessagesList(forceRefresh?: boolean): Promise<QuickMessageListDto> {
    if (!isTauri()) {
      return {
        version: DEMO_QUICK_MESSAGES_VERSION,
        items: DEMO_QUICK_MESSAGES.map((item) => ({
          ...item,
          media_items: item.media_items.map((m) => ({ ...m })),
        })),
      };
    }
    return invoke<QuickMessageListDto>("quick_messages_list", {
      forceRefresh: forceRefresh ?? false,
    });
  },

  async quickMessageCreate(
    keyword: string,
    title: string,
    imagePath?: string | null,
  ): Promise<QuickMessageItemDto> {
    if (!isTauri()) {
      const cleanKw = keyword.trim().replace(/^\/+/, "");
      const cleanTitle = title.trim();
      if (!cleanKw || cleanKw.length > 20) {
        throw new Error("Từ khóa phải từ 1 đến 20 ký tự.");
      }
      if (DEMO_QUICK_MESSAGES.length >= 50) {
        throw new Error("Đã đạt giới hạn tối đa 50 tin nhắn nhanh.");
      }
      if (
        DEMO_QUICK_MESSAGES.some(
          (item) => item.keyword.toLowerCase() === cleanKw.toLowerCase(),
        )
      ) {
        throw new Error("Từ khóa đã tồn tại (mã lỗi 820).");
      }
      const now = Date.now();
      const hasMedia = Boolean(imagePath && imagePath.trim());
      const created: QuickMessageItemDto = {
        id: DEMO_QUICK_MESSAGES_NEXT_ID++,
        keyword: cleanKw,
        title: cleanTitle,
        msg_type: hasMedia ? 1 : 0,
        created_time: now,
        last_modified: now,
        media_items: hasMedia
          ? [
              {
                type: 1,
                photo_id: now,
                title: cleanTitle,
                preview_thumb: imagePath!,
                raw_url: imagePath!,
                thumb_url: imagePath!,
                normal_url: imagePath!,
                hd_url: imagePath!,
              },
            ]
          : [],
      };
      DEMO_QUICK_MESSAGES = [created, ...DEMO_QUICK_MESSAGES];
      DEMO_QUICK_MESSAGES_VERSION += 1;
      emitDemoQuickMessagesUpdated();
      return { ...created, media_items: created.media_items.map((m) => ({ ...m })) };
    }
    return invoke<QuickMessageItemDto>("quick_message_create", {
      keyword,
      title,
      imagePath: imagePath ?? null,
    });
  },

  async quickMessageUpdate(
    itemId: number,
    keyword: string,
    title: string,
    imagePath?: string | null,
    keepExistingMedia?: boolean,
  ): Promise<QuickMessageItemDto> {
    if (!isTauri()) {
      const idx = DEMO_QUICK_MESSAGES.findIndex((item) => item.id === itemId);
      if (idx < 0) {
        throw new Error(`Không tìm thấy tin nhắn nhanh #${itemId}`);
      }
      const cleanKw = keyword.trim().replace(/^\/+/, "");
      const cleanTitle = title.trim();
      if (!cleanKw || cleanKw.length > 20) {
        throw new Error("Từ khóa phải từ 1 đến 20 ký tự.");
      }
      if (
        DEMO_QUICK_MESSAGES.some(
          (item) =>
            item.id !== itemId && item.keyword.toLowerCase() === cleanKw.toLowerCase(),
        )
      ) {
        throw new Error("Từ khóa đã tồn tại (mã lỗi 820).");
      }
      const existing = DEMO_QUICK_MESSAGES[idx];
      const now = Date.now();
      let mediaItems = existing.media_items;
      if (imagePath && imagePath.trim()) {
        mediaItems = [
          {
            type: 1,
            photo_id: now,
            title: cleanTitle,
            preview_thumb: imagePath,
            raw_url: imagePath,
            thumb_url: imagePath,
            normal_url: imagePath,
            hd_url: imagePath,
          },
        ];
      } else if (!keepExistingMedia) {
        mediaItems = [];
      }
      const updated: QuickMessageItemDto = {
        ...existing,
        keyword: cleanKw,
        title: cleanTitle,
        msg_type: mediaItems.length > 0 ? 1 : 0,
        last_modified: now,
        media_items: mediaItems,
      };
      DEMO_QUICK_MESSAGES = DEMO_QUICK_MESSAGES.map((item, i) => (i === idx ? updated : item));
      DEMO_QUICK_MESSAGES_VERSION += 1;
      emitDemoQuickMessagesUpdated();
      return { ...updated, media_items: updated.media_items.map((m) => ({ ...m })) };
    }
    return invoke<QuickMessageItemDto>("quick_message_update", {
      itemId,
      keyword,
      title,
      imagePath: imagePath ?? null,
      keepExistingMedia: keepExistingMedia ?? false,
    });
  },

  async quickMessageDelete(itemIds: number[]): Promise<QuickMessageListDto> {
    if (!isTauri()) {
      const idSet = new Set(itemIds);
      DEMO_QUICK_MESSAGES = DEMO_QUICK_MESSAGES.filter((item) => !idSet.has(item.id));
      DEMO_QUICK_MESSAGES_VERSION += 1;
      emitDemoQuickMessagesUpdated();
      return {
        version: DEMO_QUICK_MESSAGES_VERSION,
        items: DEMO_QUICK_MESSAGES.map((item) => ({
          ...item,
          media_items: item.media_items.map((m) => ({ ...m })),
        })),
      };
    }
    return invoke<QuickMessageListDto>("quick_message_delete", { itemIds });
  },

  async autodeleteGetConvers(forceRefresh?: boolean): Promise<Record<string, number>> {
    if (!isTauri()) {
      const out: Record<string, number> = {};
      for (const th of DEMO_THREADS) {
        if ((th.ttl_ms ?? 0) > 0) {
          out[th.id] = th.ttl_ms!;
        }
      }
      return out;
    }
    return invoke<Record<string, number>>("autodelete_get_convers", {
      forceRefresh: forceRefresh ?? false,
    });
  },

  async threadSetTtl(threadId: string, ttlMs: number): Promise<ThreadDto> {
    if (!isTauri()) {
      const idx = DEMO_THREADS.findIndex((t) => t.id === threadId);
      if (idx < 0) {
        throw new Error(`Không tìm thấy hội thoại ${threadId}`);
      }
      const next: ThreadDto = { ...DEMO_THREADS[idx], ttl_ms: ttlMs };
      DEMO_THREADS[idx] = next;
      emitDemoThreadTtlUpdated(threadId, ttlMs);
      return { ...next };
    }
    return invoke<ThreadDto>("thread_set_ttl", { threadId, ttlMs });
  },

  async profileUpdate(name: string, gender: 0 | 1, dob: string): Promise<UserProfileDto> {
    if (!isTauri()) {
      const cleanName = name.trim();
      if (!cleanName) throw new Error("Tên hiển thị không được để trống.");
      const m = dob.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const sdob = m ? `${m[3]}/${m[2]}/${m[1]}` : dob.trim();
      DEMO_SELF_PROFILE = {
        ...DEMO_SELF_PROFILE,
        display_name: cleanName,
        account_name: cleanName,
        gender,
        sdob,
      };
      emitDemoProfileUpdated(DEMO_SELF_PROFILE);
      return { ...DEMO_SELF_PROFILE };
    }
    return invoke<UserProfileDto>("profile_update", { name, gender, dob });
  },

  async profileUpdateStatus(status: string): Promise<UserProfileDto> {
    if (!isTauri()) {
      DEMO_SELF_PROFILE = {
        ...DEMO_SELF_PROFILE,
        status: status.trim(),
      };
      emitDemoProfileUpdated(DEMO_SELF_PROFILE);
      return { ...DEMO_SELF_PROFILE };
    }
    return invoke<UserProfileDto>("profile_update_status", { status });
  },

  async profileUploadAvatar(imagePath: string): Promise<UserProfileDto> {
    if (!isTauri()) {
      DEMO_SELF_PROFILE = {
        ...DEMO_SELF_PROFILE,
        avatar: imagePath,
      };
      emitDemoProfileUpdated(DEMO_SELF_PROFILE);
      return { ...DEMO_SELF_PROFILE };
    }
    return invoke<UserProfileDto>("profile_upload_avatar", { imagePath });
  },

  async privacySettingsGet(): Promise<ZaloPrivacySettingsDto> {
    if (!isTauri()) {
      return { ...DEMO_PRIVACY_SETTINGS, raw: { ...DEMO_PRIVACY_SETTINGS.raw } };
    }
    return invoke<ZaloPrivacySettingsDto>("privacy_settings_get");
  },

  async privacySettingsUpdate(key: string, value: number): Promise<ZaloPrivacySettingsDto> {
    if (!isTauri()) {
      const nextRaw = { ...DEMO_PRIVACY_SETTINGS.raw, [key]: value };
      DEMO_PRIVACY_SETTINGS = {
        ...DEMO_PRIVACY_SETTINGS,
        [key]: value,
        raw: nextRaw,
      } as ZaloPrivacySettingsDto;
      emitDemoPrivacySettingsUpdated(DEMO_PRIVACY_SETTINGS);
      return { ...DEMO_PRIVACY_SETTINGS, raw: { ...DEMO_PRIVACY_SETTINGS.raw } };
    }
    return invoke<ZaloPrivacySettingsDto>("privacy_settings_update", { key, value });
  },

  async onQuickMessagesUpdated(
    cb: (data: QuickMessageListDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_QUICK_MESSAGES_LISTENERS.add(cb);
      return () => {
        DEMO_QUICK_MESSAGES_LISTENERS.delete(cb);
      };
    }
    return listen<QuickMessageListDto>("core://quick-messages-updated", (event) => {
      cb(event.payload);
    });
  },

  async onThreadTtlUpdated(
    cb: (data: { thread_id: string; ttl_ms: number }) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_THREAD_TTL_LISTENERS.add(cb);
      return () => {
        DEMO_THREAD_TTL_LISTENERS.delete(cb);
      };
    }
    return listen<{ thread_id: string; ttl_ms: number }>("core://thread-ttl-updated", (event) => {
      cb(event.payload);
    });
  },

  async onMessagesExpired(
    cb: (data: { thread_ids: string[]; deleted_count: number }) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_MESSAGES_EXPIRED_LISTENERS.add(cb);
      return () => {
        DEMO_MESSAGES_EXPIRED_LISTENERS.delete(cb);
      };
    }
    return listen<{ thread_ids: string[]; deleted_count: number }>(
      "core://messages-expired",
      (event) => {
        cb(event.payload);
      },
    );
  },

  async onProfileUpdated(cb: (data: UserProfileDto) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_PROFILE_UPDATED_LISTENERS.add(cb);
      return () => {
        DEMO_PROFILE_UPDATED_LISTENERS.delete(cb);
      };
    }
    return listen<UserProfileDto>("core://profile-updated", (event) => {
      cb(event.payload);
    });
  },

  async onPrivacySettingsUpdated(
    cb: (data: ZaloPrivacySettingsDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_PRIVACY_SETTINGS_LISTENERS.add(cb);
      return () => {
        DEMO_PRIVACY_SETTINGS_LISTENERS.delete(cb);
      };
    }
    return listen<ZaloPrivacySettingsDto>("core://privacy-settings-updated", (event) => {
      cb(event.payload);
    });
  },

  async stickerStoreList(forceRefresh?: boolean): Promise<StickerCategoryDto[]> {
    if (!isTauri()) {
      return DEMO_STICKER_PACK_SEEDS.map((seed) => buildDemoStickerPackDetail(seed).category);
    }
    return invoke<StickerCategoryDto[]>("sticker_store_list", {
      forceRefresh: forceRefresh ?? false,
    });
  },

  async stickerCategoryDetail(cateId: number): Promise<StickerPackDetailDto> {
    if (!isTauri()) {
      const seed =
        DEMO_STICKER_PACK_SEEDS.find((s) => s.id === cateId) ?? DEMO_STICKER_PACK_SEEDS[0];
      return buildDemoStickerPackDetail(seed);
    }
    return invoke<StickerPackDetailDto>("sticker_category_detail", { cateId });
  },

  async stickerDetailGet(stickerId: number): Promise<StickerItem> {
    if (!isTauri()) {
      for (const seed of DEMO_STICKER_PACK_SEEDS) {
        const pack = buildDemoStickerPackDetail(seed);
        const found = pack.stickers.find((s) => s.id === stickerId);
        if (found) return found;
      }
      const fallbackList = await this.listStickers();
      const found = fallbackList.find((s) => s.id === stickerId);
      if (found) return found;
      return {
        id: stickerId,
        cate_id: 0,
        sticker_type: 1,
        url: makeDemoStickerSvg("😀", "#1e293b"),
        total_frames: 1,
        ext: 0,
      };
    }
    return invoke<StickerItem>("sticker_detail_get", { stickerId });
  },

  async refreshStickerLibrary(accountUid: string, blockedStickers: string[], blockedPacks: number[], pickerOpened: boolean): Promise<void> {
    if (!isTauri() || !accountUid) return;
    return invoke<void>("sticker_library_refresh", { accountUid, blockedStickers, blockedPacks, pickerOpened });
  },

  async onStickerLibraryUpdated(cb: () => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen("core://sticker-library-updated", cb);
  },

  async stickerPersonalizedList(forceRefresh = false, localOnly = true): Promise<StickerPersonalizedStateDto> {
    if (!isTauri()) {
      return buildDemoStickerPersonalizedState();
    }
    return invoke<StickerPersonalizedStateDto>("sticker_personalized_list", {
      forceRefresh,
      localOnly,
    });
  },

  async stickerPersonalizedUpdate(
    stickerCates: number[],
  ): Promise<StickerPersonalizedStateDto> {
    if (!isTauri()) {
      const seen = new Set<number>();
      DEMO_INSTALLED_STICKER_CATES = stickerCates.filter((id) => {
        if (!Number.isFinite(id) || id <= 0 || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      DEMO_STICKER_VERSION += 1;
      emitDemoStickersSynced();
      return buildDemoStickerPersonalizedState();
    }
    return invoke<StickerPersonalizedStateDto>("sticker_personalized_update", { stickerCates });
  },

  async onStickersSynced(
    cb: (data: { version: number; sticker_cates: number[] }) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_STICKERS_SYNCED_LISTENERS.add(cb);
      return () => {
        DEMO_STICKERS_SYNCED_LISTENERS.delete(cb);
      };
    }
    return listen<{ version: number; sticker_cates: number[] }>(
      "core://stickers-synced",
      (event) => {
        cb(event.payload);
      },
    );
  },

  async saveRemoteFilesBatch(
    items: BatchSaveFileItemInput[],
  ): Promise<BatchSaveFilesResultDto> {
    const normalizedItems: BatchSaveFileItemInput[] = items
      .map((item) => {
        const trimmed = (item.url || "").trim();
        const targetUrl =
          /^data:/i.test(trimmed) || /^blob:/i.test(trimmed)
            ? trimmed
            : trimmed.replace(/\\\//g, "/").replace(/^\/\//, "https://");
        return {
          url: targetUrl,
          file_name: (item.file_name || "").trim() || "download",
          msg_id: item.msg_id ?? null,
        };
      })
      .filter((item) => item.url.length > 0);

    if (!isTauri()) {
      const savedPaths: string[] = [];
      for (let i = 0; i < normalizedItems.length; i += 1) {
        const item = normalizedItems[i];
        const fileName = ensureDownloadFileName(item.file_name, item.url, {
          msgId: item.msg_id ?? undefined,
        });
        savedPaths.push(fileName);
        for (const fn of DEMO_BATCH_SAVE_PROGRESS_LISTENERS) {
          try {
            fn({ done: i + 1, total: normalizedItems.length, file_name: fileName });
          } catch {
          }
        }
      }
      return {
        cancelled: false,
        directory: normalizedItems.length > 0 ? "Downloads" : null,
        saved_count: savedPaths.length,
        failed_count: 0,
        saved_paths: savedPaths,
        errors: [],
      };
    }
    return invoke<BatchSaveFilesResultDto>("save_remote_files_batch", {
      items: normalizedItems,
    });
  },

  async onBatchSaveProgress(
    cb: (data: { done: number; total: number; file_name: string }) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_BATCH_SAVE_PROGRESS_LISTENERS.add(cb);
      return () => {
        DEMO_BATCH_SAVE_PROGRESS_LISTENERS.delete(cb);
      };
    }
    return listen<{ done: number; total: number; file_name: string }>(
      "core://batch-save-progress",
      (event) => {
        cb(event.payload);
      },
    );
  },

  async notifyDismiss(itemId?: string): Promise<void> {
    return this.dismissNotifyPopup(itemId);
  },

  async historyPreloadConvers(): Promise<PreloadConversResultDto> {
    if (!isTauri()) {
      return {
        updated_threads: 0,
        inserted_messages: 0,
        updated_seen_threads: 0,
      };
    }
    return invoke<PreloadConversResultDto>("history_preload_convers");
  },

  async historyExportLocalEncrypted(
    passphrase: string,
    threadId?: string | null,
  ): Promise<LocalHistoryExportResultDto> {
    if (!isTauri()) {
      if (!passphrase || Array.from(passphrase).length < 8) {
        throw new Error("Mật khẩu mã hóa phải có ít nhất 8 ký tự.");
      }
      const cleanTid = threadId && threadId.trim() ? threadId.trim() : null;
      const scopedThreads = cleanTid
        ? DEMO_THREADS.filter((th) => th.id === cleanTid)
        : DEMO_THREADS;
      let msgCount = 0;
      for (const th of scopedThreads) {
        msgCount += (DEMO_MESSAGES[th.id] ?? []).length;
      }
      return {
        cancelled: false,
        path: cleanTid ? `teza-history-${cleanTid}.tezabak` : "teza-history-backup.tezabak",
        thread_count: scopedThreads.length,
        message_count: msgCount,
        bytes_written: Math.max(512, scopedThreads.length * 256 + msgCount * 192),
      };
    }
    return invoke<LocalHistoryExportResultDto>("history_export_local_encrypted", {
      passphrase,
      threadId: threadId ?? null,
    });
  },

  async historyImportLocalEncrypted(passphrase: string): Promise<LocalHistoryImportResultDto> {
    if (!isTauri()) {
      if (!passphrase || Array.from(passphrase).length < 8) {
        throw new Error("Mật khẩu giải mã phải có ít nhất 8 ký tự.");
      }
      const result: LocalHistoryImportResultDto = {
        cancelled: false,
        path: "teza-history-backup.tezabak",
        imported_threads: Math.min(2, DEMO_THREADS.length),
        imported_messages: 6,
        skipped_messages: 2,
      };
      emitDemoHistoryImported({
        imported_threads: result.imported_threads,
        imported_messages: result.imported_messages,
      });
      return result;
    }
    return invoke<LocalHistoryImportResultDto>("history_import_local_encrypted", { passphrase });
  },

  async onHistoryImported(
    cb: (data: { imported_threads: number; imported_messages: number }) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      DEMO_HISTORY_IMPORTED_LISTENERS.add(cb);
      return () => {
        DEMO_HISTORY_IMPORTED_LISTENERS.delete(cb);
      };
    }
    return listen<{ imported_threads: number; imported_messages: number }>(
      "core://history-imported",
      (event) => {
        cb(event.payload);
      },
    );
  },

  async phoneSyncGetStatus(): Promise<PhoneSyncStatusDto> {
    if (!isTauri()) {
      return {
        active: false,
        phase: "idle",
        conversations_total: 0,
        conversations_done: 0,
        messages_imported: 0,
        messages_skipped: 0,
        batches_done: 0,
        error_message: null,
        has_temp_key: false,
        last_sync_ts: null,
        started_at_ms: null,
        elapsed_ms: null,
      };
    }
    return invoke<PhoneSyncStatusDto>("phone_sync_get_status");
  },

  async phoneSyncStart(options?: PhoneSyncStartOptionsDto): Promise<PhoneSyncStatusDto> {
    if (!isTauri()) {
      return {
        active: false,
        phase: "done",
        conversations_total: DEMO_THREADS.length,
        conversations_done: DEMO_THREADS.length,
        messages_imported: 0,
        messages_skipped: 0,
        batches_done: 1,
        error_message: null,
        has_temp_key: false,
        last_sync_ts: Date.now(),
        started_at_ms: Date.now(),
        elapsed_ms: 120,
      };
    }
    return invoke<PhoneSyncStatusDto>("phone_sync_start", { options: options ?? null });
  },

  async phoneSyncCancel(): Promise<PhoneSyncStatusDto> {
    if (!isTauri()) {
      return {
        active: false,
        phase: "cancelled",
        conversations_total: 0,
        conversations_done: 0,
        messages_imported: 0,
        messages_skipped: 0,
        batches_done: 0,
        error_message: null,
        has_temp_key: false,
        last_sync_ts: null,
        started_at_ms: null,
        elapsed_ms: null,
      };
    }
    return invoke<PhoneSyncStatusDto>("phone_sync_cancel");
  },

  async onPhoneSyncStatus(cb: (status: PhoneSyncStatusDto) => void): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<PhoneSyncStatusDto>("core://phone-sync-status", (event) => {
      cb(event.payload);
    });
  },

  async phoneSyncDetectMediaDirs(): Promise<DetectedZaloMediaDirDto[]> {
    if (!isTauri()) {
      return [];
    }
    return invoke<DetectedZaloMediaDirDto[]>("phone_sync_detect_media_dirs");
  },

  async phoneSyncPickMediaDir(): Promise<string | null> {
    if (!isTauri()) {
      return null;
    }
    return invoke<string | null>("phone_sync_pick_media_dir");
  },

  async phoneSyncRelinkLocalMedia(dirs: string[]): Promise<LocalMediaRelinkProgressDto> {
    if (!isTauri()) {
      return {
        phase: "done",
        scanned_files: 0,
        checked_messages: 0,
        total_messages: 0,
        already_cached: 0,
        relinked: 0,
        skipped_unmatched: 0,
        errors: 0,
        done: true,
      };
    }
    return invoke<LocalMediaRelinkProgressDto>("phone_sync_relink_local_media", { dirs });
  },

  async onPhoneRelinkProgress(
    cb: (progress: LocalMediaRelinkProgressDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<LocalMediaRelinkProgressDto>("core://phone-relink-progress", (event) => {
      cb(event.payload);
    });
  },

  async phoneSyncCancelRelink(): Promise<boolean> {
    if (!isTauri()) {
      return false;
    }
    return invoke<boolean>("phone_sync_cancel_relink");
  },

  async phoneSyncGetPhotoCoverage(): Promise<PhotoSyncCoverageDto> {
    if (!isTauri()) {
      return {
        total_photos: 0,
        cached_local_photos: 0,
        recent_uncached_photos: 0,
        older_uncached_photos: 0,
        cloud_backed_photos: 0,
        vault_used_bytes: 0,
        vault_quota_mb: 4096,
        quota_near_limit: false,
        gdrive_connected: false,
        total_media: 0,
        cached_local_media: 0,
        cached_local_files: 0,
        cached_local_videos: 0,
        cached_local_voices: 0,
        recent_uncached_media: 0,
        recent_uncached_files: 0,
        recent_uncached_videos: 0,
        recent_uncached_voices: 0,
        cloud_alive_uncached_media: 0,
        older_expired_uncached_media: 0,
        cloud_backed_media: 0,
        protected_history_bytes: 0,
        evictable_cache_bytes: 0,
      };
    }
    return invoke<PhotoSyncCoverageDto>("phone_sync_get_photo_coverage");
  },

  async phoneSyncRecentMediaCacheStatus(): Promise<RecentMediaCacheStatusDto> {
    if (!isTauri()) {
      return {
        active: false,
        phase: "idle",
        total: 0,
        processed: 0,
        cached: 0,
        expired: 0,
        failed: 0,
        skipped_too_large: 0,
        paused_quota: false,
        error_message: null,
      };
    }
    return invoke<RecentMediaCacheStatusDto>("phone_sync_recent_media_cache_status");
  },

  async phoneSyncStartRecentMediaCache(): Promise<RecentMediaCacheStatusDto> {
    if (!isTauri()) {
      return {
        active: false,
        phase: "done",
        total: 0,
        processed: 0,
        cached: 0,
        expired: 0,
        failed: 0,
        skipped_too_large: 0,
        paused_quota: false,
        error_message: null,
      };
    }
    return invoke<RecentMediaCacheStatusDto>("phone_sync_start_recent_media_cache");
  },

  async phoneSyncCancelRecentMediaCache(): Promise<RecentMediaCacheStatusDto> {
    if (!isTauri()) {
      return {
        active: false,
        phase: "cancelled",
        total: 0,
        processed: 0,
        cached: 0,
        expired: 0,
        failed: 0,
        skipped_too_large: 0,
        paused_quota: false,
        error_message: null,
      };
    }
    return invoke<RecentMediaCacheStatusDto>("phone_sync_cancel_recent_media_cache");
  },

  async onRecentMediaCacheStatus(
    cb: (status: RecentMediaCacheStatusDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<RecentMediaCacheStatusDto>("core://recent-media-cache-status", (event) => {
      cb(event.payload);
    });
  },

  async phoneSyncAdbEnvStatus(): Promise<AdbEnvStatusDto> {
    if (!isTauri()) {
      return {
        adb_available: false,
        adb_path: null,
        server_running: false,
        devices: [],
        error_message: null,
      };
    }
    return invoke<AdbEnvStatusDto>("phone_sync_adb_env_status");
  },

  async phoneSyncAdbInstallTools(): Promise<AdbEnvStatusDto> {
    if (!isTauri()) {
      return {
        adb_available: false,
        adb_path: null,
        server_running: false,
        devices: [],
        error_message: null,
      };
    }
    return invoke<AdbEnvStatusDto>("phone_sync_adb_install_tools");
  },

  async phoneSyncAdbScan(options: AdbScanOptionsDto): Promise<AdbScanSummaryDto> {
    if (!isTauri()) {
      return {
        serial: options.serial,
        remote_total_files: 0,
        remote_photos: 0,
        remote_videos: 0,
        remote_files: 0,
        remote_cache_files: 0,
        matched_photos: 0,
        matched_thumbnails: 0,
        missing_photos: 0,
        matched_videos: 0,
        matched_files: 0,
        matched_total: 0,
        already_cached: 0,
        estimated_vault_mb: 0,
        top_threads: [],
      };
    }
    return invoke<AdbScanSummaryDto>("phone_sync_adb_scan", { options });
  },

  async phoneSyncAdbStatus(): Promise<AdbMediaSyncProgressDto> {
    if (!isTauri()) {
      return {
        active: false,
        phase: "idle",
        serial: "",
        total_matched: 0,
        processed: 0,
        imported: 0,
        already_cached: 0,
        failed: 0,
        bytes_transferred: 0,
        sync_to_gdrive: false,
        done: false,
        cancelled: false,
        error_message: null,
      };
    }
    return invoke<AdbMediaSyncProgressDto>("phone_sync_adb_status");
  },

  async phoneSyncAdbStart(options: AdbMediaSyncOptionsDto): Promise<AdbMediaSyncProgressDto> {
    if (!isTauri()) {
      return {
        active: false,
        phase: "done",
        serial: options.serial,
        total_matched: 0,
        processed: 0,
        imported: 0,
        already_cached: 0,
        failed: 0,
        bytes_transferred: 0,
        sync_to_gdrive: Boolean(options.sync_to_gdrive),
        done: true,
        cancelled: false,
        error_message: null,
      };
    }
    return invoke<AdbMediaSyncProgressDto>("phone_sync_adb_start", { options });
  },

  async phoneSyncAdbCancel(): Promise<AdbMediaSyncProgressDto> {
    if (!isTauri()) {
      return {
        active: false,
        phase: "cancelled",
        serial: "",
        total_matched: 0,
        processed: 0,
        imported: 0,
        already_cached: 0,
        failed: 0,
        bytes_transferred: 0,
        sync_to_gdrive: false,
        done: true,
        cancelled: true,
        error_message: null,
      };
    }
    return invoke<AdbMediaSyncProgressDto>("phone_sync_adb_cancel");
  },

  async onPhoneAdbProgress(
    cb: (progress: AdbMediaSyncProgressDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<AdbMediaSyncProgressDto>("core://phone-adb-progress", (event) => {
      cb(event.payload);
    });
  },

  async onPhoneAdbToolsProgress(
    cb: (progress: AdbToolsInstallProgressDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) {
      return () => {};
    }
    return listen<AdbToolsInstallProgressDto>("core://phone-adb-tools-progress", (event) => {
      cb(event.payload);
    });
  },

  async listBankAccounts(): Promise<BankAccountItemDto[]> {
    if (!isTauri()) {
      try {
        const raw = localStorage.getItem("teza.demo.bankAccounts.v1");
        if (!raw) return [];
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? (parsed as BankAccountItemDto[]) : [];
      } catch {
        return [];
      }
    }
    return invoke<BankAccountItemDto[]>("bank_accounts_list");
  },

  async saveBankAccounts(items: BankAccountItemDto[]): Promise<BankAccountItemDto[]> {
    if (!isTauri()) {
      try {
        localStorage.setItem("teza.demo.bankAccounts.v1", JSON.stringify(items));
      } catch {
      }
      return items;
    }
    return invoke<BankAccountItemDto[]>("bank_accounts_save", { items });
  },

  async lanShareGetStatus(): Promise<LanShareStatusDto> {
    if (!isTauri()) {
      return { running: false, port: null, interfaces: [], sessions: [] };
    }
    return invoke<LanShareStatusDto>("lan_share_get_status");
  },

  async lanSharePickFiles(): Promise<string[]> {
    if (!isTauri()) return [];
    return invoke<string[]>("lan_share_pick_files");
  },

  async lanSharePickFolder(title?: string): Promise<string | null> {
    if (!isTauri()) return null;
    return invoke<string | null>("lan_share_pick_folder", { title: title ?? null });
  },

  async lanShareCreateSend(input: LanCreateSendSessionInput): Promise<LanShareSessionDto> {
    return invoke<LanShareSessionDto>("lan_share_create_send", { input });
  },

  async lanShareCreateReceive(input: LanCreateReceiveSessionInput): Promise<LanShareSessionDto> {
    return invoke<LanShareSessionDto>("lan_share_create_receive", { input });
  },

  async lanShareUpdateIp(sessionId: string, ip: string): Promise<LanShareStatusDto> {
    if (!isTauri()) {
      return { running: false, port: null, interfaces: [], sessions: [] };
    }
    return invoke<LanShareStatusDto>("lan_share_update_ip", { sessionId, ip });
  },

  async lanShareStopSession(sessionId: string): Promise<LanShareStatusDto> {
    if (!isTauri()) {
      return { running: false, port: null, interfaces: [], sessions: [] };
    }
    return invoke<LanShareStatusDto>("lan_share_stop_session", { sessionId });
  },

  async lanShareStopAll(): Promise<LanShareStatusDto> {
    if (!isTauri()) {
      return { running: false, port: null, interfaces: [], sessions: [] };
    }
    return invoke<LanShareStatusDto>("lan_share_stop_all");
  },

  async lanShareDownloadFromUrl(
    downloadId: string,
    url: string,
    pin?: string | null,
  ): Promise<LanDownloadProgressDto> {
    return invoke<LanDownloadProgressDto>("lan_share_download_from_url", {
      downloadId,
      url,
      pin: pin ?? null,
    });
  },

  async lanShareCancelDownload(downloadId: string): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("lan_share_cancel_download", { downloadId });
  },

  async onLanShareUpdated(cb: (status: LanShareStatusDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<LanShareStatusDto>("core://lan-share-updated", (event) => {
      cb(event.payload);
    });
  },

  async onLanDownloadProgress(
    cb: (progress: LanDownloadProgressDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<LanDownloadProgressDto>("core://lan-download-progress", (event) => {
      cb(event.payload);
    });
  },

  async p2pGetStatus(): Promise<P2pStatusDto> {
    if (!isTauri()) {
      return {
        relay: {
          relay_url: "https://relay.longvu.xyz/",
          pipe_host: "relay.longvu.xyz",
          pipe_port: 443,
          prefer_pipe_relay: true,
          has_pipe_token: false,
          pipe_token_source: "none",
        },
        sessions: [],
      };
    }
    return invoke<P2pStatusDto>("p2p_get_status");
  },

  async p2pSaveRelayConfig(input: P2pSaveRelayConfigInput): Promise<P2pStatusDto> {
    return invoke<P2pStatusDto>("p2p_save_relay_config", { input });
  },

  async p2pCreateSend(input: P2pCreateSendInput): Promise<P2pShareSessionDto> {
    return invoke<P2pShareSessionDto>("p2p_create_send", { input });
  },

  async p2pStopSession(sessionId: string): Promise<P2pStatusDto> {
    return invoke<P2pStatusDto>("p2p_stop_session", { sessionId });
  },

  async p2pStopAll(): Promise<P2pStatusDto> {
    return invoke<P2pStatusDto>("p2p_stop_all");
  },

  async p2pDownloadFromTicket(
    downloadId: string,
    ticket: string,
    pin?: string | null,
  ): Promise<P2pDownloadProgressDto> {
    return invoke<P2pDownloadProgressDto>("p2p_download_from_ticket", {
      downloadId,
      ticket,
      pin: pin ?? null,
    });
  },

  async p2pCancelDownload(downloadId: string): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("p2p_cancel_download", { downloadId });
  },

  async onP2pShareUpdated(cb: (status: P2pStatusDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<P2pStatusDto>("core://p2p-share-updated", (event) => {
      cb(event.payload);
    });
  },

  async onP2pDownloadProgress(
    cb: (progress: P2pDownloadProgressDto) => void,
  ): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<P2pDownloadProgressDto>("core://p2p-download-progress", (event) => {
      cb(event.payload);
    });
  },

  buildMediaLibraryUrl(id: string, tokenOverride?: string): string {
    const token = (tokenOverride ?? getCachedMediaProtocolToken() ?? "").trim();
    if (!token) return "";
    const host =
      typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent)
        ? "http://teza-media.localhost"
        : "teza-media://localhost";
    return `${host}/library?id=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`;
  },

  async mediaLibraryList(opts?: {
    kind?: string;
    pinnedOnly?: boolean;
    query?: string;
    limit?: number;
  }): Promise<SavedMediaItemDto[]> {
    if (!isTauri()) return [];
    return invoke<SavedMediaItemDto[]>("media_library_list", {
      kind: opts?.kind ?? null,
      pinnedOnly: opts?.pinnedOnly ?? false,
      query: opts?.query ?? "",
      limit: opts?.limit ?? 200,
    });
  },

  async mediaLibraryStats(): Promise<MediaLibraryStatsDto | null> {
    if (!isTauri()) return null;
    return invoke<MediaLibraryStatsDto>("media_library_stats");
  },

  async mediaLibrarySaveFromUrl(input: {
    url: string;
    kind?: string;
    title?: string;
    tags?: string;
    source?: string;
    pinned?: boolean;
    width?: number;
    height?: number;
  }): Promise<SavedMediaItemDto> {
    return invoke<SavedMediaItemDto>("media_library_save_from_url", {
      url: input.url,
      kind: input.kind ?? "gif",
      title: input.title ?? "",
      tags: input.tags ?? "",
      source: input.source ?? "klipy",
      pinned: input.pinned ?? false,
      width: input.width ?? 0,
      height: input.height ?? 0,
    });
  },

  async mediaLibrarySaveFromBytes(input: {
    base64Data: string;
    kind?: string;
    title?: string;
    tags?: string;
    source?: string;
    pinned?: boolean;
    width?: number;
    height?: number;
  }): Promise<SavedMediaItemDto> {
    return invoke<SavedMediaItemDto>("media_library_save_from_bytes", {
      base64Data: input.base64Data,
      kind: input.kind ?? "meme",
      title: input.title ?? "",
      tags: input.tags ?? "",
      source: input.source ?? "upload",
      pinned: input.pinned ?? false,
      width: input.width ?? 0,
      height: input.height ?? 0,
    });
  },

  async mediaLibraryTogglePin(id: string, pinned: boolean): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("media_library_toggle_pin", { id, pinned });
  },

  async mediaLibraryUpdateMeta(id: string, title: string, tags: string): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("media_library_update_meta", { id, title, tags });
  },

  async mediaLibraryDelete(id: string): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("media_library_delete", { id });
  },

  async mediaLibraryClearUnpinned(): Promise<number> {
    if (!isTauri()) return 0;
    return invoke<number>("media_library_clear_unpinned");
  },

  async mediaLibraryOpenFolder(): Promise<void> {
    if (!isTauri()) return;
    await invoke<void>("media_library_open_folder");
  },

  async mediaLibrarySendItem(
    threadId: string,
    id: string,
    caption = "",
  ): Promise<MessageDto> {
    return invoke<MessageDto>("media_library_send_item", {
      threadId,
      id,
      caption,
    });
  },

  async klipyGetStatus(): Promise<KlipyStatusDto> {
    if (!isTauri()) {
      return { configured: false, has_custom_key: false, source: "none" };
    }
    return invoke<KlipyStatusDto>("klipy_get_status");
  },

  async klipySetApiKey(apiKey: string): Promise<KlipyStatusDto> {
    return invoke<KlipyStatusDto>("klipy_set_api_key", { apiKey });
  },

  async klipyBrowse(opts: {
    kind?: "gif" | "meme" | "sticker" | "clip";
    query?: string;
    locale?: string;
    page?: number;
    perPage?: number;
  }): Promise<KlipyMediaItem[]> {
    if (!isTauri()) return [];
    return invoke<KlipyMediaItem[]>("klipy_browse", {
      kind: opts.kind ?? "gif",
      query: opts.query ?? "",
      locale: opts.locale ?? "vn",
      page: opts.page ?? 1,
      perPage: opts.perPage ?? 24,
    });
  },

  async klipyBrowsePage(opts: {
    kind?: "gif" | "meme" | "sticker" | "clip";
    query?: string;
    locale?: string;
    page?: number;
    perPage?: number;
  }): Promise<KlipyBrowsePage> {
    const page = Math.max(1, opts.page ?? 1);
    const perPage = opts.perPage ?? 24;
    if (!isTauri()) {
      return { items: [], page, per_page: perPage, has_next: false };
    }
    return invoke<KlipyBrowsePage>("klipy_browse_page", {
      kind: opts.kind ?? "gif",
      query: opts.query ?? "",
      locale: opts.locale ?? "vn",
      page,
      perPage,
    });
  },

  async onMediaLibraryUpdated(cb: () => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen("core://media-library-updated", () => cb());
  },

  async ttsGetConfig(): Promise<TtsConfigDto> {
    if (!isTauri()) {
      return {
        source: "system",
        auto_prefetch: true,
        prefetch_opted_out: false,
        local_dir: "",
        server_url: "",
        has_server_api_key: false,
        voice: "hai_dang",
        speed: 1.0,
        prosody: "auto",
        volume: 0.95,
        fallback_to_system: true,
        notify_read_enabled: false,
        notify_read_scope: "mentions_and_urgent",
        notify_read_folder_ids: [],
        notify_read_max_chars: 150,
        ai_auto_read_replies: false,
        ai_allow_speak_tool: true,
      };
    }
    return invoke<TtsConfigDto>("tts_get_config");
  },

  async ttsUpdateConfig(update: TtsConfigUpdateDto): Promise<TtsConfigDto> {
    if (!isTauri()) {
      return {
        ...(await this.ttsGetConfig()),
        ...update,
        has_server_api_key: Boolean(update.server_api_key),
      };
    }
    return invoke<TtsConfigDto>("tts_update_config", { update });
  },

  async ttsGetStatus(): Promise<TtsStatusDto> {
    if (!isTauri()) {
      return {
        managed_installed: false,
        managed_dir: "",
        managed_bytes: 0,
        total_pack_bytes: 171_003_073,
        partial_bytes: 0,
        downloading: false,
        download_throttled: false,
        local_dir_ready: false,
        local_dir_error: null,
        effective_engine: "system",
        worker_running: false,
        metered_network: false,
        disk_free_bytes: null,
        last_error: null,
      };
    }
    return invoke<TtsStatusDto>("tts_get_status");
  },

  async ttsListVoices(): Promise<TtsVoiceInfoDto[]> {
    if (!isTauri()) {
      return [
        {
          id: "hai_dang",
          name: "Hải Đăng",
          gender: "male",
          region: "Bắc",
          style: "tu_nhien",
          featured: 1,
          description: "Nam · Bắc · Tự nhiên",
        },
        {
          id: "mai_anh",
          name: "Mai Anh",
          gender: "female",
          region: "Bắc",
          style: "tin_tuc",
          featured: 2,
          description: "Nữ · Bắc · Tin tức",
        },
      ];
    }
    return invoke<TtsVoiceInfoDto[]>("tts_list_voices");
  },

  async ttsDownloadRuntime(priority = true): Promise<TtsStatusDto> {
    if (!isTauri()) return this.ttsGetStatus();
    return invoke<TtsStatusDto>("tts_download_runtime", { priority });
  },

  async ttsCancelDownload(): Promise<void> {
    if (!isTauri()) return;
    await invoke<void>("tts_cancel_download");
  },

  async ttsDeleteRuntime(): Promise<TtsStatusDto> {
    if (!isTauri()) return this.ttsGetStatus();
    return invoke<TtsStatusDto>("tts_delete_runtime");
  },

  async ttsPickLocalDir(): Promise<string | null> {
    if (!isTauri()) return null;
    return invoke<string | null>("tts_pick_local_dir");
  },

  async ttsTestServer(url: string, apiKey?: string): Promise<TtsServerTestResultDto> {
    if (!isTauri()) {
      return { ok: false, message: "Chỉ hỗ trợ trên ứng dụng Teza Desktop.", voices_count: null, latency_ms: 0 };
    }
    return invoke<TtsServerTestResultDto>("tts_test_server", {
      url,
      apiKey: apiKey?.trim() || null,
    });
  },

  async ttsSpeakStream(params: {
    requestId: string;
    text: string;
    voice?: string;
    speed?: number;
  }): Promise<string> {
    if (!isTauri()) return "system";
    return invoke<string>("tts_speak_stream", {
      requestId: params.requestId,
      text: params.text,
      voice: params.voice ?? null,
      speed: params.speed ?? null,
    });
  },

  async ttsCancelSpeak(requestId?: string): Promise<void> {
    if (!isTauri()) return;
    await invoke<void>("tts_cancel_speak", { requestId: requestId ?? null });
  },

  async onTtsDownloadProgress(cb: (ev: TtsDownloadProgressDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<TtsDownloadProgressDto>("teza://tts-download-progress", (e) => cb(e.payload));
  },

  async onTtsStream(cb: (ev: TtsStreamEventDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<TtsStreamEventDto>("teza://tts-stream", (e) => cb(e.payload));
  },

  async onTtsAiSpeak(
    cb: (ev: { text: string; voice?: string | null; speed?: number | null }) => void,
  ): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<{ text: string; voice?: string | null; speed?: number | null }>(
      "teza://tts-ai-speak",
      (e) => cb(e.payload),
    );
  },

  async sttGetConfig(): Promise<SttConfigDto> {
    if (!isTauri()) {
      return {
        language: "vi",
        local_dir: "",
        low_cpu: false,
        beam: 4,
        auto_prefetch: true,
        prefetch_opted_out: false,
      };
    }
    return invoke<SttConfigDto>("stt_get_config");
  },

  async sttUpdateConfig(update: SttConfigUpdateDto): Promise<SttConfigDto> {
    if (!isTauri()) {
      return { ...(await this.sttGetConfig()), ...update };
    }
    return invoke<SttConfigDto>("stt_update_config", { update });
  },

  async sttGetStatus(): Promise<SttStatusDto> {
    if (!isTauri()) {
      return {
        ready: false,
        worker_installed: false,
        worker_path: null,
        vad_installed: false,
        para_installed: false,
        managed_dir: "",
        managed_bytes: 0,
        downloading: false,
        worker_running: false,
        loaded_language: null,
        active_language: "vi",
        languages: [
          {
            id: "vi",
            label: "Tiếng Việt",
            model_file: "vi.tzf.gz",
            est_bytes: 36_800_000,
            installed: false,
            disk_bytes: 0,
          },
          {
            id: "en",
            label: "English",
            model_file: "en-es-it-pt.tzf.gz",
            est_bytes: 32_200_000,
            installed: false,
            disk_bytes: 0,
          },
          {
            id: "ko",
            label: "한국어 (Tiếng Hàn)",
            model_file: "ko.tzf.gz",
            est_bytes: 31_500_000,
            installed: false,
            disk_bytes: 0,
          },
        ],
        last_error: null,
      };
    }
    return invoke<SttStatusDto>("stt_get_status");
  },

  async sttDownloadPack(language?: string): Promise<SttStatusDto> {
    if (!isTauri()) throw new Error("Chỉ hỗ trợ trên ứng dụng desktop");
    return invoke<SttStatusDto>("stt_download_pack", { language: language ?? null });
  },

  async sttCancelDownload(): Promise<void> {
    if (!isTauri()) return;
    await invoke<void>("stt_cancel_download");
  },

  async sttDeleteRuntime(): Promise<SttStatusDto> {
    if (!isTauri()) return this.sttGetStatus();
    return invoke<SttStatusDto>("stt_delete_runtime");
  },

  async sttDeleteLanguagePack(language: string): Promise<SttStatusDto> {
    if (!isTauri()) return this.sttGetStatus();
    return invoke<SttStatusDto>("stt_delete_language_pack", { language });
  },

  async sttPickLocalDir(): Promise<string | null> {
    if (!isTauri()) return null;
    return invoke<string | null>("stt_pick_local_dir");
  },

  async sttStreamStart(language?: string): Promise<string> {
    if (!isTauri()) throw new Error("Nhận dạng giọng nói chỉ khả dụng trên ứng dụng desktop");
    return invoke<string>("stt_stream_start", { language: language ?? null });
  },

  async sttStreamPush(
    sessionId: string,
    pcmI16B64: string,
    sampleRate = 16000,
  ): Promise<SttStreamUpdateDto> {
    if (!isTauri()) {
      return { session_id: sessionId, committed: "", partial: "", full_text: "", changed: false };
    }
    return invoke<SttStreamUpdateDto>("stt_stream_push", {
      sessionId,
      pcmI16B64,
      sampleRate,
    });
  },

  async sttStreamFinish(sessionId: string): Promise<SttStreamDoneDto> {
    if (!isTauri()) return { session_id: sessionId, text: "" };
    return invoke<SttStreamDoneDto>("stt_stream_finish", { sessionId });
  },

  async sttStreamCancel(sessionId: string): Promise<void> {
    if (!isTauri()) return;
    await invoke<void>("stt_stream_cancel", { sessionId });
  },

  async sttTranscribePcm(params: {
    pcmI16B64: string;
    sampleRate?: number;
    language?: string;
    threadId?: string;
    msgId?: string;
  }): Promise<SttTranscribeResultDto> {
    if (!isTauri()) throw new Error("Nhận dạng giọng nói chỉ khả dụng trên ứng dụng desktop");
    return invoke<SttTranscribeResultDto>("stt_transcribe_pcm", {
      pcmI16B64: params.pcmI16B64,
      sampleRate: params.sampleRate ?? 16000,
      language: params.language ?? null,
      threadId: params.threadId ?? null,
      msgId: params.msgId ?? null,
    });
  },

  async sttGetCachedVoiceTranscript(
    threadId: string,
    msgId: string,
  ): Promise<CachedVoiceTranscriptDto | null> {
    if (!isTauri()) return null;
    return invoke<CachedVoiceTranscriptDto | null>("stt_get_cached_voice_transcript", {
      threadId,
      msgId,
    });
  },

  async onSttDownloadProgress(cb: (ev: SttDownloadProgressDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<SttDownloadProgressDto>("teza://stt-download-progress", (e) => cb(e.payload));
  },
};
