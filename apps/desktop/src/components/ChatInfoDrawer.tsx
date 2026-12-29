import {
  Suspense,
  lazy,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";
import { buildJumpHintFromMessage, type QuoteJumpHint } from "../utils/quoteJump";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Bell,
  BellOff,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  HardDrive,
  Image as ImageIcon,
  Info,
  Link2,
  Loader2,
  LogOut,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Play,
  RotateCcw,
  Search,
  Shield,
  ShieldMinus,
  ShieldPlus,
  SlidersHorizontal,
  Timer,
  Trash2,
  User,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type {
  AccountProfile,
  FriendOnlineStatusDto,
  LocalThreadStorageUsageDto,
  MediaStoreItemDto,
  MessageDto,
  MiniAppGroupBindingDto,
  MiniAppGroupDriverKind,
  MiniAppGroupOverviewDto,
  MiniAppManifestDto,
  ThreadDetailsDto,
  ThreadDto,
  ThreadMemberDto,
  UserProfileDto,
} from "../types";
import { copyTextReliable } from "../utils/clipboard";
import { formatDisplayNameWithOriginal, formatOnlinePresence } from "../utils/contactsHelpers";
import {
  clampDrawerWidth,
  DRAWER_DEFAULT_WIDTH,
  DRAWER_WIDTH_STORAGE_KEY,
  popDrawerFrame,
  pushDrawerFrame,
  type DrawerStackFrame,
} from "../utils/drawerStack";
import {
  canDemoteMember,
  canKickMember,
  canPromoteMember,
  computeGroupPermissions,
  validateGroupName,
} from "../utils/groupAdmin";
import { classifyDrawerFileAction, normalizeMediaRequestUrl } from "../utils/mediaCache";
import { isThreadCurrentlyMuted } from "../utils/notifyPrefs";
import {
  RECALLED_DISPLAY_MODES,
  type RecalledMessageDisplayMode,
} from "../utils/recalledDisplay";
import { scoreSearchMatch } from "../utils/searchNormalize";
import {
  extractFirstUrl,
  formatThreadTime,
  type LayoutMode,
} from "../utils/threadState";
import { formatTtlLabel, TTL_PRESETS } from "../utils/ttl";
import { formatMediaDuration } from "../utils/videoMeta";
import type { GroupAdminLabels, GroupAdminPanelProps } from "./GroupAdminPanel";
import { RelayImage } from "./RelayImage";
import { ThreadAvatar } from "./ThreadAvatar";
import type { UserProfileModalProps } from "./UserProfileModal";

const GroupAdminPanel = lazy(() =>
  import("./GroupAdminPanel").then((m) => ({ default: m.GroupAdminPanel })),
);
const GroupBoardPanel = lazy(() =>
  import("./GroupBoardPanel").then((m) => ({ default: m.GroupBoardPanel })),
);
const UserProfileModal = lazy(() =>
  import("./UserProfileModal").then((m) => ({ default: m.UserProfileModal })),
);

export interface DrawerMediaStoreTabEntry {
  items: MediaStoreItemDto[];
  hasMore: boolean;
  lastId: string | null;
  loading: boolean;
  fetched: boolean;
}

export interface ChatInfoDrawerProps {
  drawerOpen: boolean;
  activeThread: ThreadDto | null;
  aiChatOpen: boolean;
  drawerWidth: number;
  setDrawerWidth: Dispatch<SetStateAction<number>>;
  windowWidth: number;
  layout: { mode: LayoutMode; autoCompactDrawer: boolean };
  drawerDragCleanupRef: MutableRefObject<(() => void) | null>;
  setDrawerOpen: Dispatch<SetStateAction<boolean>>;
  activeDrawerFrame: DrawerStackFrame | null;
  setDrawerStack: Dispatch<SetStateAction<DrawerStackFrame[]>>;
  effectiveLocked: boolean;
  getTezaPeerStatus: (uid: string) => UserProfileModalProps["tezaStatus"];
  handleStartChatFromProfile: UserProfileModalProps["onStartChat"];
  handleOpenMutualGroup: NonNullable<UserProfileModalProps["onOpenGroup"]>;
  openLightboxForUrl: (
    url: string,
    title: string,
    opts?: { threadId?: string; msgId?: string },
  ) => void;
  openLightboxForVideo: (
    url: string,
    title: string,
    opts?: { threadId?: string; msgId?: string; initialTime?: number },
  ) => void;
  handleRelationshipChanged: () => void;
  handleSelfProfileUpdated: (updated: UserProfileDto) => void;
  handleAliasUpdatedExternal: (uid: string, nextAlias: string) => void;
  onlineByUid: Record<string, FriendOnlineStatusDto>;
  presenceTickNow?: number;
  myProfile: AccountProfile | null;
  aliasEditing: boolean;
  setAliasEditing: Dispatch<SetStateAction<boolean>>;
  aliasDraft: string;
  setAliasDraft: Dispatch<SetStateAction<string>>;
  aliasSaving: boolean;
  handleSaveAlias: () => Promise<void>;
  drawerIdCopied: boolean;
  setDrawerIdCopied: Dispatch<SetStateAction<boolean>>;
  drawerIdCopiedTimerRef: MutableRefObject<number | null>;
  activeThreadDetails: ThreadDetailsDto | null;
  detailsLoading: boolean;
  drawerMuteOpen: boolean;
  setDrawerMuteOpen: Dispatch<SetStateAction<boolean>>;
  handleToggleMute: (thread: ThreadDto, secs?: number) => Promise<void>;
  formatMuteUntil: (ts?: number) => string;
  handleTogglePin: (thread: ThreadDto) => Promise<void>;
  handleMarkRead: (thread: ThreadDto) => Promise<void>;
  handleMarkUnread: (thread: ThreadDto) => Promise<void>;
  handleToggleArchive: (thread: ThreadDto, archive: boolean) => Promise<void>;
  drawerTtlSectionRef: RefObject<HTMLDivElement | null>;
  threadTtlSavingId: string | null;
  handleSetThreadTtl: (threadId: string, ttlMs: number) => Promise<void>;
  recalledDisplayMode: RecalledMessageDisplayMode;
  recalledCountInActiveChat: number;
  handleRecalledDisplayModeChange: (mode: RecalledMessageDisplayMode) => void;
  activeThreadStorageUsage: LocalThreadStorageUsageDto | null;
  formatLocalBytes: (bytes: number) => string;
  threadCleanupOpen: boolean;
  setThreadCleanupOpen: Dispatch<SetStateAction<boolean>>;
  threadCleanupKinds: { photo: boolean; video: boolean; file: boolean; voice: boolean };
  setThreadCleanupKinds: Dispatch<
    SetStateAction<{ photo: boolean; video: boolean; file: boolean; voice: boolean }>
  >;
  threadCleanupDeleteMsgs: boolean;
  setThreadCleanupDeleteMsgs: Dispatch<SetStateAction<boolean>>;
  threadCleanupIncludePinned: boolean;
  setThreadCleanupIncludePinned: Dispatch<SetStateAction<boolean>>;
  threadCleanupBusy: boolean;
  handleRunThreadCleanup: () => Promise<void>;
  setMediaHubInitialThreadId: Dispatch<SetStateAction<string | null>>;
  setMediaHubOpen: Dispatch<SetStateAction<boolean>>;
  setPhoneSyncModalOpen: Dispatch<SetStateAction<boolean>>;
  detailsTab: "media" | "files" | "links";
  setDetailsTab: Dispatch<SetStateAction<"media" | "files" | "links">>;
  drawerMediaQuery: string;
  setDrawerMediaQuery: Dispatch<SetStateAction<string>>;
  drawerSenderFilter: string;
  setDrawerSenderFilter: Dispatch<SetStateAction<string>>;
  drawerSenderOptions: Array<{ id: string; name: string; count: number }>;
  drawerFileSubFilter: "all" | "doc" | "archive";
  setDrawerFileSubFilter: Dispatch<SetStateAction<"all" | "doc" | "archive">>;
  drawerMediaItems: MessageDto[];
  drawerFileItems: MessageDto[];
  drawerLinkItems: MessageDto[];
  drawerLimits: { media: number; files: number; links: number };
  setDrawerLimits: Dispatch<SetStateAction<{ media: number; files: number; links: number }>>;
  activeMediaStoreMediaEntry: DrawerMediaStoreTabEntry | undefined;
  activeMediaStoreFilesEntry: DrawerMediaStoreTabEntry | undefined;
  activeMediaStoreLinksEntry: DrawerMediaStoreTabEntry | undefined;
  currentMediaStoreEntry: DrawerMediaStoreTabEntry | undefined;
  handleLoadMoreMediaStore: () => void;
  refreshDrawerMedia: () => void;
  setDrawerContextMenu: Dispatch<
    SetStateAction<{
      x: number;
      y: number;
      item: MessageDto;
      tab: "media" | "files" | "links";
    } | null>
  >;
  jumpToActiveThreadMsg: (msgId: string, hint?: QuoteJumpHint) => void;
  handleOpenExternalUrl: (url: string) => void;
  handleSaveRemoteFile: (
    url: string,
    fileName: string,
    meta?: { threadId?: string; msgId?: string },
  ) => void;
  messages: MessageDto[];
  boardRefreshTick: number;
  canManageActivePolls: boolean;
  setCreateReminderOpen: Dispatch<SetStateAction<boolean>>;
  setCreatePollOpen: Dispatch<SetStateAction<boolean>>;
  pushDrawerProfile: (uid: string, initial?: UserProfileDto | null) => void;
  drawerMembersOpen: boolean;
  setDrawerMembersOpen: Dispatch<SetStateAction<boolean>>;
  drawerMemberQuery: string;
  setDrawerMemberQuery: Dispatch<SetStateAction<string>>;
  setAddMembersOpen: Dispatch<SetStateAction<boolean>>;
  deputyBusyUid: string | null;
  handleToggleGroupDeputy: (groupId: string, member: ThreadMemberDto, promote: boolean) => Promise<void>;
  kickTarget: { groupId: string; member: ThreadMemberDto } | null;
  setKickTarget: Dispatch<SetStateAction<{ groupId: string; member: ThreadMemberDto } | null>>;
  kickBusy: boolean;
  kickError: string | null;
  setKickError: Dispatch<SetStateAction<string | null>>;
  kickBlockRejoin: boolean;
  setKickBlockRejoin: Dispatch<SetStateAction<boolean>>;
  handleConfirmKickMember: () => Promise<void>;
  drawerSettingsOpen: boolean;
  setDrawerSettingsOpen: Dispatch<SetStateAction<boolean>>;
  handleRenameGroup: GroupAdminPanelProps["onRenameGroup"];
  handleChangeGroupAvatar: GroupAdminPanelProps["onChangeAvatar"];
  handleUpdateGroupSettings: GroupAdminPanelProps["onUpdateSettings"];
  handleLoadPendingMembers: GroupAdminPanelProps["onLoadPendingMembers"];
  handleReviewPendingMembers: GroupAdminPanelProps["onReviewPendingMembers"];
  handleGetGroupLinkDetail: GroupAdminPanelProps["onGetLinkDetail"];
  handleEnableGroupLink: GroupAdminPanelProps["onEnableLink"];
  handleDisableGroupLink: GroupAdminPanelProps["onDisableLink"];
  groupAdminLabels: Partial<GroupAdminLabels>;
  groupMiniAppOverview: MiniAppGroupOverviewDto | null;
  groupMiniAppsLoading: boolean;
  refreshGroupMiniApps: (groupId: string) => Promise<void>;
  openMiniAppWithPermissionCheck: (opts: {
    appId: string;
    mode?: "side-panel" | "full";
    groupId?: string | null;
    draftId?: string | null;
    sandboxPreview?: boolean;
    manifestHint?: MiniAppManifestDto;
    sha256Hint?: string;
  }) => Promise<void>;
  launchMiniAppSessionNow: (opts: {
    appId: string;
    mode?: "side-panel" | "full";
    groupId?: string | null;
    draftId?: string | null;
    sandboxPreview?: boolean;
  }) => Promise<void>;
  handleSetGroupMiniAppDriver: (
    groupId: string,
    driverKind: MiniAppGroupDriverKind,
    sharedFolderPath: string,
    hubUrl: string,
  ) => Promise<void>;
  handleSubmitGroupMiniAppLocal: (groupId: string) => Promise<void>;
  handleInstallGroupBuiltinMiniApp: (
    groupId: string,
    appId?: string,
  ) => Promise<MiniAppGroupBindingDto>;
  handleReviewGroupMiniApp: (
    groupId: string,
    appId: string,
    version: string,
    expectedSha256: string,
    approve: boolean,
    rejectReason?: string,
  ) => Promise<void>;
  handleRemoveGroupMiniApp: (groupId: string, appId: string, version: string) => Promise<void>;
  handleQuickBuildMiniAppWithAi: (
    groupId?: string,
    groupTitle?: string,
    customPrompt?: string,
  ) => void;
  handleForkMiniAppWithAi: (opts: {
    appId: string;
    name: string;
    groupId?: string;
    groupTitle?: string;
    version?: string;
  }) => Promise<void>;
  setMiniAppQuickBuilderCtx: Dispatch<
    SetStateAction<{ open: boolean; groupId: string | null; groupTitle: string | null }>
  >;
  handlePostHubChallengeToGroup: (groupId: string, challengeMessage: string) => Promise<void>;
  handleTransferGroupOwner: NonNullable<GroupAdminPanelProps["onTransferOwner"]>;
  handleDisperseGroup: NonNullable<GroupAdminPanelProps["onDisperseGroup"]>;
  handleLoadGroupBlockedMembers: NonNullable<GroupAdminPanelProps["onLoadBlockedMembers"]>;
  handleUnblockGroupMember: NonNullable<GroupAdminPanelProps["onUnblockGroupMember"]>;
  setDismissedPinBannerByThread: Dispatch<SetStateAction<Record<string, string[]>>>;
  handleOpenDeleteThreadDialog: (thread: ThreadDto) => void;
  handleOpenLeaveGroupDialog: (thread: ThreadDto) => void;
  showError: (err: unknown) => void;
}

function DrawerPhoto({ item, onRetry }: { item: MessageDto; onRetry: () => void }) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const src = item.attachment_url || item.thumb_url;
  if (!src || failed) {
    return (
      <span
        className="flex h-full w-full flex-col items-center justify-center gap-1 text-xs"
        title={t("mediaViewerImageLoadFailed")}
        onClick={(event) => {
          event.stopPropagation();
          setFailed(false);
          setRetry((n) => n + 1);
          onRetry();
        }}
      >
        <ImageIcon className="h-5 w-5" />{t("retryShort")}
      </span>
    );
  }
  return (
    <RelayImage
      src={src}
      thumbSrc={item.thumb_url}
      preferThumbOnly
      mediaKind={item.attachment_url ? "image" : "thumb"}
      threadId={item.thread_id}
      msgId={item.msg_id}
      alt={item.attachment_name || "Media"}
      referrerPolicy="no-referrer"
      className="h-full w-full object-cover"
      loading="lazy"
      retryKey={retry}
      onFallbackFail={() => setFailed(true)}
    />
  );
}

export function ChatInfoDrawer({
  drawerOpen,
  activeThread,
  aiChatOpen,
  drawerWidth,
  setDrawerWidth,
  windowWidth,
  layout,
  drawerDragCleanupRef,
  setDrawerOpen,
  activeDrawerFrame,
  setDrawerStack,
  effectiveLocked,
  getTezaPeerStatus,
  handleStartChatFromProfile,
  handleOpenMutualGroup,
  openLightboxForUrl,
  openLightboxForVideo,
  handleRelationshipChanged,
  handleSelfProfileUpdated,
  handleAliasUpdatedExternal,
  onlineByUid,
  presenceTickNow,
  myProfile,
  aliasEditing,
  setAliasEditing,
  aliasDraft,
  setAliasDraft,
  aliasSaving,
  handleSaveAlias,
  drawerIdCopied,
  setDrawerIdCopied,
  drawerIdCopiedTimerRef,
  activeThreadDetails,
  detailsLoading,
  drawerMuteOpen,
  setDrawerMuteOpen,
  handleToggleMute,
  formatMuteUntil,
  handleTogglePin,
  handleMarkRead,
  handleMarkUnread,
  handleToggleArchive,
  drawerTtlSectionRef,
  threadTtlSavingId,
  handleSetThreadTtl,
  recalledDisplayMode,
  recalledCountInActiveChat,
  handleRecalledDisplayModeChange,
  activeThreadStorageUsage,
  formatLocalBytes,
  threadCleanupOpen,
  setThreadCleanupOpen,
  threadCleanupKinds,
  setThreadCleanupKinds,
  threadCleanupDeleteMsgs,
  setThreadCleanupDeleteMsgs,
  threadCleanupIncludePinned,
  setThreadCleanupIncludePinned,
  threadCleanupBusy,
  handleRunThreadCleanup,
  setMediaHubInitialThreadId,
  setMediaHubOpen,
  setPhoneSyncModalOpen,
  detailsTab,
  setDetailsTab,
  drawerMediaQuery,
  setDrawerMediaQuery,
  drawerSenderFilter,
  setDrawerSenderFilter,
  drawerSenderOptions,
  drawerFileSubFilter,
  setDrawerFileSubFilter,
  drawerMediaItems,
  drawerFileItems,
  drawerLinkItems,
  drawerLimits,
  setDrawerLimits,
  activeMediaStoreMediaEntry,
  activeMediaStoreFilesEntry,
  activeMediaStoreLinksEntry,
  currentMediaStoreEntry,
  handleLoadMoreMediaStore,
  refreshDrawerMedia,
  setDrawerContextMenu,
  jumpToActiveThreadMsg,
  handleOpenExternalUrl,
  handleSaveRemoteFile,
  messages,
  boardRefreshTick,
  canManageActivePolls,
  setCreateReminderOpen,
  setCreatePollOpen,
  pushDrawerProfile,
  drawerMembersOpen,
  setDrawerMembersOpen,
  drawerMemberQuery,
  setDrawerMemberQuery,
  setAddMembersOpen,
  deputyBusyUid,
  handleToggleGroupDeputy,
  kickTarget,
  setKickTarget,
  kickBusy,
  kickError,
  setKickError,
  kickBlockRejoin,
  setKickBlockRejoin,
  handleConfirmKickMember,
  drawerSettingsOpen,
  setDrawerSettingsOpen,
  handleRenameGroup,
  handleChangeGroupAvatar,
  handleUpdateGroupSettings,
  handleLoadPendingMembers,
  handleReviewPendingMembers,
  handleGetGroupLinkDetail,
  handleEnableGroupLink,
  handleDisableGroupLink,
  groupAdminLabels,
  groupMiniAppOverview,
  groupMiniAppsLoading,
  refreshGroupMiniApps,
  openMiniAppWithPermissionCheck,
  launchMiniAppSessionNow,
  handleSetGroupMiniAppDriver,
  handleSubmitGroupMiniAppLocal,
  handleInstallGroupBuiltinMiniApp,
  handleReviewGroupMiniApp,
  handleRemoveGroupMiniApp,
  handleQuickBuildMiniAppWithAi,
  handleForkMiniAppWithAi,
  setMiniAppQuickBuilderCtx,
  handlePostHubChallengeToGroup,
  handleTransferGroupOwner,
  handleDisperseGroup,
  handleLoadGroupBlockedMembers,
  handleUnblockGroupMember,
  setDismissedPinBannerByThread,
  handleOpenDeleteThreadDialog,
  handleOpenLeaveGroupDialog,
  showError,
}: ChatInfoDrawerProps) {
  const { lang, t } = useI18n();
  const [groupRenameOpen, setGroupRenameOpen] = useState(false);
  const [groupRenameDraft, setGroupRenameDraft] = useState("");
  const [groupRenameSaving, setGroupRenameSaving] = useState(false);
  const [groupRenameError, setGroupRenameError] = useState<string | null>(null);
  const [groupAvatarUploading, setGroupAvatarUploading] = useState(false);
  const quickGroupAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const quickGroupActionTidRef = useRef<string | null>(null);

  useEffect(() => {
    quickGroupActionTidRef.current = activeThread?.id ?? null;
    setGroupRenameOpen(false);
    setGroupRenameDraft(activeThread?.title ?? "");
    setGroupRenameSaving(false);
    setGroupRenameError(null);
    setGroupAvatarUploading(false);
  }, [activeThread?.id]);

  const headerGroupPerms =
    activeThread?.kind === "group" && activeThreadDetails
      ? computeGroupPermissions(
          myProfile?.uid?.trim() || "",
          activeThreadDetails.creator_id?.trim() || "",
          activeThreadDetails.admin_ids ?? [],
          activeThreadDetails.settings ?? null,
        )
      : null;
  const canQuickEditGroupInfo = Boolean(headerGroupPerms?.canEditInfo && !effectiveLocked);

  const handleSubmitQuickGroupRename = async () => {
    if (!activeThread || activeThread.kind !== "group" || !canQuickEditGroupInfo || groupRenameSaving) {
      return;
    }
    const validation = validateGroupName(groupRenameDraft, true);
    if (!validation.ok) {
      setGroupRenameError(
        validation.reason === "too_long"
          ? groupAdminLabels.renameTooLongError ?? t("groupAdminRenameTooLongError")
          : groupAdminLabels.renameEmptyError ?? t("groupAdminRenameEmptyError"),
      );
      return;
    }
    if (validation.value === activeThread.title.trim()) {
      setGroupRenameOpen(false);
      setGroupRenameError(null);
      return;
    }
    const targetTid = activeThread.id;
    setGroupRenameSaving(true);
    setGroupRenameError(null);
    try {
      await handleRenameGroup(targetTid, validation.value);
      if (quickGroupActionTidRef.current === targetTid) {
        setGroupRenameOpen(false);
        setGroupRenameError(null);
      }
    } catch (err) {
      if (quickGroupActionTidRef.current === targetTid) {
        const msg =
          err instanceof Error
            ? err.message
            : String(err).replace(/^Error:\s*/i, "").trim();
        setGroupRenameError(
          msg || groupAdminLabels.settingsSaveError || t("groupAdminSettingsSaveError"),
        );
      }
    } finally {
      if (quickGroupActionTidRef.current === targetTid) {
        setGroupRenameSaving(false);
      }
    }
  };

  const handleQuickGroupAvatarChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (!file || !activeThread || activeThread.kind !== "group" || !canQuickEditGroupInfo || groupAvatarUploading) {
      return;
    }
    const targetTid = activeThread.id;
    setGroupAvatarUploading(true);
    try {
      await handleChangeGroupAvatar(targetTid, file);
    } catch (err) {
      if (quickGroupActionTidRef.current === targetTid) {
        showError(err);
      }
    } finally {
      if (quickGroupActionTidRef.current === targetTid) {
        setGroupAvatarUploading(false);
      }
    }
  };

  return (
    <>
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
                onAliasUpdated={handleAliasUpdatedExternal}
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
              ) : activeThread.kind === "group" && canQuickEditGroupInfo ? (
                <div className="relative">
                  <button
                    type="button"
                    data-testid="drawer-header-group-avatar-btn"
                    disabled={groupAvatarUploading}
                    onClick={() => quickGroupAvatarInputRef.current?.click()}
                    title={groupAdminLabels.changeAvatarBtn}
                    aria-label={groupAdminLabels.changeAvatarBtn}
                    className="group relative rounded-full transition hover:opacity-90 disabled:opacity-60"
                  >
                    <ThreadAvatar
                      avatar={activeThread.avatar}
                      title={activeThread.title}
                      kind={activeThread.kind}
                      size="lg"
                    />
                    <span
                      className="absolute bottom-0 right-0 flex h-6 w-6 items-center justify-center rounded-full shadow-sm transition group-hover:scale-105"
                      style={{
                        background: "var(--bg-panel-solid)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {groupAvatarUploading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: "var(--accent)" }} />
                      ) : (
                        <Camera className="h-3.5 w-3.5" />
                      )}
                    </span>
                  </button>
                  <input
                    ref={quickGroupAvatarInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => void handleQuickGroupAvatarChange(e)}
                  />
                </div>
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
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Escape" && !aliasSaving) {
                        e.preventDefault();
                        setAliasEditing(false);
                      }
                    }}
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
              ) : groupRenameOpen && activeThread.kind === "group" && canQuickEditGroupInfo ? (
                <form
                  data-testid="drawer-header-group-rename-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSubmitQuickGroupRename();
                  }}
                  className="mt-2 flex w-full flex-col gap-1"
                >
                  <div className="flex w-full items-center gap-1.5">
                    <input
                      data-testid="drawer-header-group-rename-input"
                      value={groupRenameDraft}
                      onChange={(e) => {
                        setGroupRenameDraft(e.target.value);
                        if (groupRenameError) setGroupRenameError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === "Escape" && !groupRenameSaving) {
                          e.preventDefault();
                          setGroupRenameOpen(false);
                          setGroupRenameError(null);
                          setGroupRenameDraft(activeThread.title);
                        }
                      }}
                      maxLength={100}
                      placeholder={groupAdminLabels.renameInputPlaceholder}
                      aria-label={groupAdminLabels.renameInputAriaLabel}
                      disabled={groupRenameSaving}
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
                      data-testid="drawer-header-group-rename-save-btn"
                      disabled={groupRenameSaving}
                      title={groupAdminLabels.renameSaveBtn}
                      aria-label={groupAdminLabels.renameSaveBtn}
                      className="rounded-lg px-2 py-1 text-xs font-semibold transition hover:opacity-85 disabled:opacity-50"
                      style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                    >
                      {groupRenameSaving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={groupRenameSaving}
                      onClick={() => {
                        setGroupRenameOpen(false);
                        setGroupRenameError(null);
                        setGroupRenameDraft(activeThread.title);
                      }}
                      title={groupAdminLabels.renameCancelBtn}
                      aria-label={groupAdminLabels.renameCancelBtn}
                      className="rounded-lg p-1 text-xs transition hover:opacity-85"
                      style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {groupRenameError && (
                    <div
                      role="alert"
                      className="text-left text-[11px]"
                      style={{ color: "var(--danger-text)" }}
                    >
                      {groupRenameError}
                    </div>
                  )}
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
                        {activeThread.kind === "group" && canQuickEditGroupInfo && (
                          <button
                            type="button"
                            data-testid="drawer-header-group-rename-btn"
                            onClick={() => {
                              setGroupRenameDraft(activeThread.title);
                              setGroupRenameError(null);
                              setGroupRenameOpen(true);
                            }}
                            title={groupAdminLabels.renameGroupBtn}
                            aria-label={groupAdminLabels.renameGroupBtn}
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
                      presenceTickNow,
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
                {(activeThread.kind !== "cloud" || activeThread.is_archived) && (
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
                              jumpToActiveThreadMsg(item.msg_id, buildJumpHintFromMessage(item));
                            } else if (item.attachment_url || item.thumb_url) {
                              openLightboxForUrl(
                                (item.attachment_url || item.thumb_url)!,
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
                            <DrawerPhoto
                              key={JSON.stringify([item.thread_id, item.msg_id, item.attachment_url, item.thumb_url])}
                              item={item}
                              onRetry={refreshDrawerMedia}
                            />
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
                            jumpToActiveThreadMsg(item.msg_id, buildJumpHintFromMessage(item));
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
                          onClick={() => jumpToActiveThreadMsg(item.msg_id, buildJumpHintFromMessage(item))}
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
                (!currentMediaStoreEntry.fetched || currentMediaStoreEntry.loading || currentMediaStoreEntry.hasMore) && (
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
                      <span>{t(currentMediaStoreEntry.fetched ? "mediaStoreLoadMore" : "retryShort")}</span>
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
  );
}
