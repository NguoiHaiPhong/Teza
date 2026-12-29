import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BellOff,
  Cake,
  Check,
  CheckCheck,
  CheckSquare,
  EyeOff,
  Filter,
  Link2,
  Loader2,
  Lock,
  MessageSquareText,
  Pin,
  RefreshCw,
  Search,
  Tag,
  UserCheck,
  UserPlus,
  Users,
  UsersRound,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { createSearchQueue } from "../utils/searchQueue";
import { useI18n } from "../i18n";
import type {
  BuiltInRailFolderId,
  ChatFolderDto,
  FolderFilter,
  LocalMediaRelinkProgressDto,
  SearchPreview,
  PhoneSyncStatusDto,
  ThreadDto,
} from "../types";
import { formatDisplayNameWithOriginal } from "../utils/contactsHelpers";
import { resolveClearCategoryTarget } from "../utils/folderCategoryBar";
import { isThreadCurrentlyMuted } from "../utils/notifyPrefs";
import { summarizeThreadOutbox, type OutboxByThread } from "../utils/outboxState";
import { extractZaloGroupInviteLink } from "../utils/qrSvg";
import {
  shouldIncludeRecalledInSearch,
  type RecalledMessageDisplayMode,
} from "../utils/recalledDisplay";
import {
  buildHighlightedSearchSnippet,
  isImeComposingEvent,
} from "../utils/searchNormalize";
import { formatTezaAppPreview } from "../utils/tezaAppMessage";
import { sanitizeE2eePreviewText } from "../utils/e2eeDetect";
import {
  dismissBirthdayBannerForToday,
  isBirthdayBannerDismissedToday,
  type BirthdaySummary,
} from "../utils/birthdays";
import {
  formatThreadTime,
  looksLikePhoneQuery,
  type LayoutMode,
} from "../utils/threadState";
import {
  isThreadBatchSelectable,
  toggleThreadSelectionWithRange,
} from "../utils/threadBatchSelect";
import ConversationCategoryBar from "./ConversationCategoryBar";
import type { HiddenChatPinModalMode } from "./HiddenChatPinModal";
import { PhoneSyncSidebarPill } from "./PhoneSyncSidebarPill";
import { ThreadAvatar } from "./ThreadAvatar";

export interface ThreadSidebarProps {
  isPopoutMode: boolean;
  layout: { mode: LayoutMode; autoCompactDrawer: boolean };
  mobilePane: "list" | "chat";
  sidebarWidth: number;
  setSidebarWidth: Dispatch<SetStateAction<number>>;
  sidebarDragCleanupRef: MutableRefObject<(() => void) | null>;
  sidebarListRef: RefObject<HTMLDivElement | null>;
  aiBackgroundBanner: ReactNode;
  pinnedCallCard?: ReactNode;
  pinnedCallPartnerId?: string | null;
  isHiddenListVisible: boolean;
  folder: string;
  setFolder: Dispatch<SetStateAction<string>>;
  folderUnreadOnly: boolean;
  setFolderUnreadOnly: Dispatch<SetStateAction<boolean>>;
  canFilterCurrentFolderUnread: boolean;
  activeFolderUnreadCount: number;
  customFolders: ChatFolderDto[];
  threads: ThreadDto[];
  visibleThreads: ThreadDto[];
  archivedThreads: ThreadDto[];
  archivedUnread: number;
  hiddenThreads: ThreadDto[];
  hasHiddenPin: boolean;
  hiddenPinSearchMatched: boolean;
  hiddenBuiltInFolders: BuiltInRailFolderId[];
  lastBuiltInFolderRef: MutableRefObject<FolderFilter>;
  prevFolderKeyRef: MutableRefObject<string>;
  categoryDropdownOpen: boolean;
  setCategoryDropdownOpen: Dispatch<SetStateAction<boolean>>;
  renderFolderIcon: (iconId: string, className?: string) => ReactNode;
  handleRailFolderClick: (folderId: string) => void;
  setUnreadFilterPreservedId: Dispatch<SetStateAction<string | null>>;
  setEditingFolder: Dispatch<SetStateAction<ChatFolderDto | null>>;
  setFolderModalOpen: Dispatch<SetStateAction<boolean>>;
  setThreadMenu: Dispatch<SetStateAction<{ thread: ThreadDto; x: number; y: number } | null>>;
  setFolderMenu: Dispatch<SetStateAction<{ folder: ChatFolderDto; x: number; y: number } | null>>;
  filterText: string;
  setFilterText: Dispatch<SetStateAction<string>>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  recalledDisplayMode: RecalledMessageDisplayMode;
  onSelectSearchMessage: (msg: SearchPreview) => void;
  setQuickSearchOpen: Dispatch<SetStateAction<boolean>>;
  setFindUserInitialPhone: Dispatch<SetStateAction<string>>;
  setFindUserOpen: Dispatch<SetStateAction<boolean>>;
  setJoinGroupInitialLink: Dispatch<SetStateAction<string>>;
  setJoinGroupLinkOpen: Dispatch<SetStateAction<boolean>>;
  setCreateGroupOpen: Dispatch<SetStateAction<boolean>>;
  setFriendRequestsOpen: Dispatch<SetStateAction<boolean>>;
  pendingFriendRequestsCount: number;
  syncing: boolean;
  syncRemoteThreads: (force?: boolean) => Promise<void>;
  handleLockHiddenChatsAgain: () => void;
  setHiddenListUnlocked: Dispatch<SetStateAction<boolean>>;
  setHiddenPinModal: Dispatch<
    SetStateAction<{ mode: HiddenChatPinModalMode; targetThread?: ThreadDto | null } | null>
  >;
  aiChatOpen: boolean;
  contactsOpen: boolean;
  onToggleArchive?: (thread: ThreadDto, archived: boolean) => Promise<void> | void;
  onBatchToggleArchive?: (threadIds: string[], archived: boolean) => Promise<boolean> | boolean;
  batchSelectSeed?: { threadId: string; seq: number } | null;
  onBatchSelectModeChange?: (active: boolean) => void;
  selectedId: string | null;
  outboxByThread: OutboxByThread;
  draftsByThread: Record<string, string>;
  labelsByThreadId: Map<string, ChatFolderDto[]>;
  muteTickNow: number;
  threadRenderLimit: number;
  setThreadRenderLimit: Dispatch<SetStateAction<number>>;
  sidebarMutualGroups: Array<{ thread: ThreadDto; memberNames: string[] }>;
  formatTypingForThread: (thread: ThreadDto) => string | null;
  handleRequestOpenHiddenThread: (thread: ThreadDto) => void;
  selectAndRevealThread: (
    tid: string,
    opts?: { forceScroll?: boolean; listOverride?: ThreadDto[] },
  ) => void;
  setMobilePane: Dispatch<SetStateAction<"list" | "chat">>;
  setProfileUid: Dispatch<SetStateAction<string | null>>;
  phoneSyncStatus: PhoneSyncStatusDto | null;
  phoneRelinkProgress: LocalMediaRelinkProgressDto | null;
  phoneSyncSawActive: boolean;
  phoneSyncPillDismissedKey: string | null;
  setPhoneSyncPillDismissedKey: Dispatch<SetStateAction<string | null>>;
  setPhoneSyncPostLoginBanner: Dispatch<SetStateAction<boolean>>;
  setPhoneSyncModalOpen: Dispatch<SetStateAction<boolean>>;
  setPhoneSyncStatus: Dispatch<SetStateAction<PhoneSyncStatusDto | null>>;
  birthdaySummary?: BirthdaySummary | null;
  showBirthdayReminders?: boolean;
  onGreetBirthday?: (thread: ThreadDto, mode: "message" | "card") => void;
  onScheduleBirthday?: (thread: ThreadDto, nextDate: Date) => void;
  showError: (err: unknown) => void;
}

export function ThreadSidebar({
  isPopoutMode,
  layout,
  mobilePane,
  sidebarWidth,
  setSidebarWidth,
  sidebarDragCleanupRef,
  sidebarListRef,
  aiBackgroundBanner,
  pinnedCallCard,
  pinnedCallPartnerId,
  isHiddenListVisible,
  folder,
  setFolder,
  folderUnreadOnly,
  setFolderUnreadOnly,
  canFilterCurrentFolderUnread,
  activeFolderUnreadCount,
  customFolders,
  threads,
  visibleThreads,
  archivedThreads,
  archivedUnread,
  hiddenThreads,
  hasHiddenPin,
  hiddenPinSearchMatched,
  hiddenBuiltInFolders,
  lastBuiltInFolderRef,
  prevFolderKeyRef,
  categoryDropdownOpen,
  setCategoryDropdownOpen,
  renderFolderIcon,
  handleRailFolderClick,
  setUnreadFilterPreservedId,
  setEditingFolder,
  setFolderModalOpen,
  setThreadMenu,
  setFolderMenu,
  filterText,
  setFilterText,
  searchInputRef,
  recalledDisplayMode,
  onSelectSearchMessage,
  setQuickSearchOpen,
  setFindUserInitialPhone,
  setFindUserOpen,
  setJoinGroupInitialLink,
  setJoinGroupLinkOpen,
  setCreateGroupOpen,
  setFriendRequestsOpen,
  pendingFriendRequestsCount,
  syncing,
  syncRemoteThreads,
  handleLockHiddenChatsAgain,
  setHiddenListUnlocked,
  setHiddenPinModal,
  aiChatOpen,
  contactsOpen,
  onToggleArchive,
  onBatchToggleArchive,
  batchSelectSeed,
  onBatchSelectModeChange,
  selectedId,
  outboxByThread,
  draftsByThread,
  labelsByThreadId,
  muteTickNow,
  threadRenderLimit,
  setThreadRenderLimit,
  sidebarMutualGroups,
  formatTypingForThread,
  handleRequestOpenHiddenThread,
  selectAndRevealThread,
  setMobilePane,
  setProfileUid,
  phoneSyncStatus,
  phoneRelinkProgress,
  phoneSyncSawActive,
  phoneSyncPillDismissedKey,
  setPhoneSyncPillDismissedKey,
  setPhoneSyncPostLoginBanner,
  setPhoneSyncModalOpen,
  setPhoneSyncStatus,
  birthdaySummary,
  showBirthdayReminders = true,
  onGreetBirthday,
  onScheduleBirthday,
  showError,
}: ThreadSidebarProps) {
  const [birthdayDismissed, setBirthdayDismissed] = useState(() => isBirthdayBannerDismissedToday());
  const [birthdayExpanded, setBirthdayExpanded] = useState(false);
  useEffect(() => {
    const syncMidnight = () => {
      setBirthdayDismissed(isBirthdayBannerDismissedToday());
    };
    const timer = window.setInterval(syncMidnight, 60_000);
    window.addEventListener("focus", syncMidnight);
    document.addEventListener("visibilitychange", syncMidnight);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", syncMidnight);
      document.removeEventListener("visibilitychange", syncMidnight);
    };
  }, []);
  const { lang, t } = useI18n();
  const [sidebarMsgHits, setSidebarMsgHits] = useState<SearchPreview[]>([]);
  const [sidebarMsgHitsQuery, setSidebarMsgHitsQuery] = useState("");
  const [sidebarMsgSearching, setSidebarMsgSearching] = useState(false);
  const [sidebarThreadsExpanded, setSidebarThreadsExpanded] = useState(false);
  const [sidebarMessagesLimit, setSidebarMessagesLimit] = useState(12);
  const [activeSearchMsgKey, setActiveSearchMsgKey] = useState<string | null>(null);
  const [threadSelectMode, setThreadSelectMode] = useState(false);
  const [selectedThreadIds, setSelectedThreadIds] = useState<Set<string>>(() => new Set());
  const [batchArchiveBusy, setBatchArchiveBusy] = useState(false);
  const lastSelectAnchorRef = useRef<string | null>(null);
  const lastAppliedSeedSeqRef = useRef<number>(0);
  const msgSearchSeqRef = useRef(0);
  const [messageSearch] = useState(() => createSearchQueue());

  const trimmedFilter = filterText.trim();
  const isSidebarMessageSearchActive =
    trimmedFilter.length > 0 &&
    !isHiddenListVisible &&
    !hiddenPinSearchMatched &&
    layout.mode !== "compact";

  const hiddenThreadIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const th of threads) {
      if (th.is_hidden) set.add(th.id);
    }
    return set;
  }, [threads]);

  const threadByIdMap = useMemo(() => {
    const map = new Map<string, ThreadDto>();
    for (const th of threads) {
      map.set(th.id, th);
    }
    return map;
  }, [threads]);

  useEffect(() => {
    setSidebarThreadsExpanded(false);
    setSidebarMessagesLimit(12);
    setActiveSearchMsgKey(null);
  }, [trimmedFilter]);

  useEffect(() => {
    const seq = ++msgSearchSeqRef.current;
    if (!isSidebarMessageSearchActive) {
      setSidebarMsgHits([]);
      setSidebarMsgHitsQuery("");
      setSidebarMsgSearching(false);
      return;
    }
    let cancelled = false;
    setSidebarMsgSearching(true);
    const excludeRecalled = recalledDisplayMode !== "show";
    const cancelSearch = messageSearch.schedule(
      (signal) =>
        bridge
          .searchGlobal(trimmedFilter, { limit: 60, excludeRecalled, signal })
          .then((hits) => {
            if (cancelled || msgSearchSeqRef.current !== seq) return;
            setSidebarMsgHits(hits);
            setSidebarMsgHitsQuery(trimmedFilter);
            setSidebarMsgSearching(false);
          })
          .catch(() => {
            if (cancelled || msgSearchSeqRef.current !== seq) return;
            setSidebarMsgHits([]);
            setSidebarMsgHitsQuery(trimmedFilter);
            setSidebarMsgSearching(false);
          }),
      trimmedFilter,
    );
    return () => {
      cancelled = true;
      cancelSearch();
    };
  }, [isSidebarMessageSearchActive, trimmedFilter, recalledDisplayMode, messageSearch]);

  const freshSidebarMsgHits = useMemo(() => {
    if (!isSidebarMessageSearchActive || sidebarMsgHitsQuery !== trimmedFilter) {
      return [];
    }
    return sidebarMsgHits.filter(
      (hit) =>
        !hiddenThreadIdSet.has(hit.thread_id) &&
        shouldIncludeRecalledInSearch(hit, recalledDisplayMode),
    );
  }, [
    isSidebarMessageSearchActive,
    sidebarMsgHitsQuery,
    trimmedFilter,
    sidebarMsgHits,
    hiddenThreadIdSet,
    recalledDisplayMode,
  ]);

  const sidebarMsgResultsPending =
    isSidebarMessageSearchActive &&
    (sidebarMsgSearching || sidebarMsgHitsQuery !== trimmedFilter);

  const effectiveThreadLimit =
    isSidebarMessageSearchActive && !sidebarThreadsExpanded
      ? Math.min(8, threadRenderLimit)
      : threadRenderLimit;

  const pinnedCallMatchesVisible = useMemo(
    () =>
      Boolean(
        pinnedCallCard &&
          pinnedCallPartnerId &&
          visibleThreads.some((th) => th.id === pinnedCallPartnerId),
      ),
    [pinnedCallCard, pinnedCallPartnerId, visibleThreads],
  );

  const displayThreads = useMemo(() => {
    if (!pinnedCallCard || !pinnedCallPartnerId) return visibleThreads;
    return visibleThreads.filter((th) => th.id !== pinnedCallPartnerId);
  }, [pinnedCallCard, pinnedCallPartnerId, visibleThreads]);

  const inArchivedView = folder === "archived" && !isHiddenListVisible;
  const canUseBatchSelect = Boolean(
    onBatchToggleArchive && !isHiddenListVisible && layout.mode !== "compact",
  );

  const visibleSelectableThreadIds = useMemo(() => {
    if (!canUseBatchSelect) return [];
    const ids: string[] = [];
    for (const th of displayThreads) {
      const isLockedHiddenRow = Boolean(th.is_hidden && !isHiddenListVisible);
      if (isThreadBatchSelectable(th, isLockedHiddenRow, inArchivedView)) {
        ids.push(th.id);
      }
    }
    return ids;
  }, [canUseBatchSelect, displayThreads, isHiddenListVisible, inArchivedView]);

  const visibleSelectableIdSet = useMemo(
    () => new Set(visibleSelectableThreadIds),
    [visibleSelectableThreadIds],
  );

  const effectiveSelectedThreadIds = useMemo(() => {
    if (!threadSelectMode || selectedThreadIds.size === 0) return [];
    const valid: string[] = [];
    for (const id of selectedThreadIds) {
      if (visibleSelectableIdSet.has(id)) {
        valid.push(id);
      }
    }
    return valid;
  }, [threadSelectMode, selectedThreadIds, visibleSelectableIdSet]);

  const exitThreadSelectMode = () => {
    setThreadSelectMode(false);
    setSelectedThreadIds(new Set());
    lastSelectAnchorRef.current = null;
  };

  useEffect(() => {
    onBatchSelectModeChange?.(threadSelectMode);
  }, [threadSelectMode, onBatchSelectModeChange]);

  useEffect(() => {
    return () => {
      onBatchSelectModeChange?.(false);
    };
  }, [onBatchSelectModeChange]);

  useEffect(() => {
    exitThreadSelectMode();
  }, [folder, isHiddenListVisible, layout.mode]);

  useEffect(() => {
    if (!batchSelectSeed || batchSelectSeed.seq <= lastAppliedSeedSeqRef.current) return;
    if (!canUseBatchSelect) return;
    lastAppliedSeedSeqRef.current = batchSelectSeed.seq;
    setThreadSelectMode(true);
    setSelectedThreadIds(new Set([batchSelectSeed.threadId]));
    lastSelectAnchorRef.current = batchSelectSeed.threadId;
  }, [batchSelectSeed, canUseBatchSelect]);

  useEffect(() => {
    if (!threadSelectMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        exitThreadSelectMode();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [threadSelectMode]);

  const handleToggleThreadSelect = (threadId: string, shiftKey: boolean) => {
    const { nextIds, nextAnchor } = toggleThreadSelectionWithRange(
      selectedThreadIds,
      visibleSelectableThreadIds,
      threadId,
      lastSelectAnchorRef.current,
      shiftKey,
    );
    setSelectedThreadIds(nextIds);
    lastSelectAnchorRef.current = nextAnchor;
  };

  const handleExecuteBatchArchive = async () => {
    if (!onBatchToggleArchive || batchArchiveBusy || effectiveSelectedThreadIds.length === 0) {
      return;
    }
    setBatchArchiveBusy(true);
    try {
      const ok = await onBatchToggleArchive(effectiveSelectedThreadIds, !inArchivedView);
      if (ok) {
        exitThreadSelectMode();
      }
    } finally {
      setBatchArchiveBusy(false);
    }
  };

  const hasCollapsedSearchThreads =
    isSidebarMessageSearchActive &&
    !sidebarThreadsExpanded &&
    displayThreads.length > 8;

  return (
    <>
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
          <div data-tour="sidebar-tools" className="flex flex-col items-center gap-1.5 px-2 py-2.5">
            <button
              type="button"
              onClick={() => setQuickSearchOpen(true)}
              title={t("globalSearchTitle")}
              className="hover-menu flex h-9 w-9 items-center justify-center rounded-xl transition"
              style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
            >
              <Search className="h-4 w-4" />
            </button>
            {(archivedThreads.length > 0 || folder === "archived") && (
              <button
                type="button"
                data-testid="archived-chats-open-btn-compact"
                onClick={() => setFolder(folder === "archived" ? "priority" : "archived")}
                title={`${t("archiveRowTitle")} (${archivedThreads.length})`}
                aria-label={`${t("archiveRowTitle")} (${archivedThreads.length})`}
                className="hover-menu relative flex h-9 w-9 items-center justify-center rounded-xl transition"
                style={{
                  background: folder === "archived" ? "var(--accent-soft)" : "var(--bg-surface)",
                  color: folder === "archived" ? "var(--accent)" : "var(--text-secondary)",
                }}
              >
                <Archive className="h-4 w-4" />
                {folder !== "archived" && archivedUnread > 0 && (
                  <span
                    className="absolute right-1 top-1 min-w-[14px] rounded-full px-1 py-0.5 text-center text-[9px] font-bold leading-none"
                    style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                  >
                    {archivedUnread > 99 ? "99+" : archivedUnread}
                  </span>
                )}
              </button>
            )}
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
          <div data-tour="sidebar-tools" className="p-3 pb-2">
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
                {(archivedThreads.length > 0 || folder === "archived") && !isHiddenListVisible && (
                  <button
                    type="button"
                    data-testid="archived-chats-open-btn"
                    onClick={() => setFolder(folder === "archived" ? "priority" : "archived")}
                    title={`${t("archiveRowTitle")} (${archivedThreads.length})`}
                    aria-label={`${t("archiveRowTitle")} (${archivedThreads.length})`}
                    className="hover-menu relative shrink-0 rounded-lg p-1.5 transition"
                    style={{
                      background: folder === "archived" ? "var(--accent-soft)" : "var(--bg-surface)",
                      color: folder === "archived" ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    <Archive className="h-3.5 w-3.5" />
                    {folder !== "archived" && archivedUnread > 0 && (
                      <span
                        className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full"
                        style={{ background: "var(--accent)" }}
                      />
                    )}
                  </button>
                )}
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
                {canUseBatchSelect && (
                  <button
                    type="button"
                    data-testid="sidebar-batch-select-toggle"
                    onClick={() => {
                      if (threadSelectMode) {
                        exitThreadSelectMode();
                      } else {
                        setThreadSelectMode(true);
                        setSelectedThreadIds(new Set());
                        lastSelectAnchorRef.current = null;
                      }
                    }}
                    title={t("batchSelectThreadsTooltip")}
                    aria-label={t("batchSelectThreadsTooltip")}
                    className="hover-menu shrink-0 rounded-lg p-1.5 transition"
                    style={{
                      background: threadSelectMode ? "var(--accent-soft)" : "var(--bg-surface)",
                      color: threadSelectMode ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    <CheckSquare className="h-3.5 w-3.5" />
                  </button>
                )}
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
              {sidebarMsgSearching ? (
                <Loader2
                  className="h-4 w-4 shrink-0 animate-spin"
                  style={{ color: "var(--accent)" }}
                />
              ) : (
                <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
              )}
              <input
                ref={searchInputRef}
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
                    } else if (freshSidebarMsgHits.length > 0) {
                      e.preventDefault();
                      const firstHit = freshSidebarMsgHits[0];
                      setActiveSearchMsgKey(`${firstHit.thread_id}:${firstHit.msg_id}`);
                      onSelectSearchMessage(firstHit);
                      if (layout.mode === "single") setMobilePane("chat");
                    } else if (looksLikePhoneQuery(filterText)) {
                      e.preventDefault();
                      setFindUserInitialPhone(filterText.trim());
                      setFindUserOpen(true);
                    } else {
                      messageSearch.flush();
                    }
                  }
                }}
                placeholder={t("searchThreadPlaceholder")}
                className="composer-input-text w-full min-w-0 bg-transparent outline-none"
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
              displayThreads.length > threadRenderLimit &&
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
                  <div className="flex shrink-0 items-center gap-1">
                    {canUseBatchSelect && archivedThreads.length > 0 && (
                      <button
                        type="button"
                        data-testid="archive-banner-batch-select"
                        onClick={() => {
                          if (threadSelectMode) {
                            exitThreadSelectMode();
                          } else {
                            setThreadSelectMode(true);
                            setSelectedThreadIds(new Set());
                            lastSelectAnchorRef.current = null;
                          }
                        }}
                        title={t("batchSelectThreadsTooltip")}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium transition hover:opacity-85"
                        style={{
                          background: threadSelectMode ? "var(--accent)" : "var(--bg-panel-solid)",
                          color: threadSelectMode ? "var(--text-on-accent)" : "var(--text-primary)",
                        }}
                      >
                        <CheckSquare className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setFolder("priority")}
                      className="shrink-0 rounded-lg px-2 py-1 font-medium transition hover:opacity-85"
                      style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                    >
                      {t("back")}
                    </button>
                  </div>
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

          {showBirthdayReminders &&
            !birthdayDismissed &&
            birthdaySummary &&
            (birthdaySummary.today.length > 0 || birthdaySummary.upcoming.length > 0) &&
            !filterText.trim() &&
            layout.mode !== "compact" && (
              <div
                className="mb-1.5 rounded-xl px-2.5 py-2 text-xs"
                style={{
                  background: "var(--accent-soft)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setBirthdayExpanded((v) => !v)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <Cake className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                    <span className="truncate font-semibold" style={{ color: "var(--text-primary)" }}>
                      {birthdaySummary.today.length > 0
                        ? lang === "en"
                          ? `Birthday today: ${birthdaySummary.today.map((x) => x.thread.title).join(", ")}`
                          : lang === "ko"
                            ? `오늘 생일: ${birthdaySummary.today.map((x) => x.thread.title).join(", ")}`
                            : `Sinh nhật hôm nay: ${birthdaySummary.today.map((x) => x.thread.title).join(", ")}`
                        : lang === "en"
                          ? `${birthdaySummary.upcoming.length} upcoming birthday(s)`
                          : lang === "ko"
                            ? `다가오는 생일 ${birthdaySummary.upcoming.length}명`
                            : `${birthdaySummary.upcoming.length} sinh nhật sắp tới`}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      dismissBirthdayBannerForToday();
                      setBirthdayDismissed(true);
                    }}
                    className="rounded p-0.5 hover:bg-black/10"
                    title={t("close")}
                  >
                    <X className="h-3.5 w-3.5" style={{ color: "var(--text-secondary)" }} />
                  </button>
                </div>
                {birthdaySummary.today.length > 0 && (onGreetBirthday || onScheduleBirthday) && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {(birthdayExpanded ? birthdaySummary.today : birthdaySummary.today.slice(0, 2)).map((item) => {
                      const shortName = item.thread.title.trim().split(/\s+/).slice(-1)[0] || item.thread.title;
                      const showName = birthdaySummary.today.length > 1;
                      return (
                        <div key={item.thread.id} className="flex items-center gap-1">
                          {onGreetBirthday && (
                            <button
                              type="button"
                              onClick={() => onGreetBirthday(item.thread, "card")}
                              className="rounded-lg px-2 py-0.5 text-[11px] font-semibold"
                              style={{ background: "var(--accent)", color: "var(--text-on-accent-strong)" }}
                            >
                              {lang === "en"
                                ? showName ? `Card (${shortName})` : "Send card"
                                : lang === "ko"
                                  ? showName ? `카드 (${shortName})` : "카드 보내기"
                                  : `Gửi thiệp (${shortName})`}
                            </button>
                          )}
                          {onGreetBirthday && (
                            <button
                              type="button"
                              onClick={() => onGreetBirthday(item.thread, "message")}
                              className="rounded-lg px-2 py-0.5 text-[11px] font-medium"
                              style={{
                                background: "var(--bg-surface)",
                                color: "var(--accent)",
                                border: "1px solid var(--border-subtle)",
                              }}
                            >
                              {lang === "en"
                                ? showName ? `AI (${shortName})` : "AI wish"
                                : lang === "ko"
                                  ? showName ? `AI (${shortName})` : "AI 축하"
                                  : "Lời chúc AI"}
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {!birthdayExpanded && birthdaySummary.today.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setBirthdayExpanded(true)}
                        className="rounded-lg px-2 py-0.5 text-[11px] font-semibold hover:underline"
                        style={{ color: "var(--accent)" }}
                      >
                        +{birthdaySummary.today.length - 2}
                      </button>
                    )}
                  </div>
                )}
                {birthdayExpanded && birthdaySummary.upcoming.length > 0 && (
                  <div className="mt-2 space-y-1 border-t pt-1.5" style={{ borderColor: "var(--border-subtle)" }}>
                    {birthdaySummary.upcoming.slice(0, 5).map((item) => (
                      <div key={item.thread.id} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="min-w-0 flex-1 truncate">
                          {item.thread.title}{" "}
                          <span style={{ color: "var(--text-secondary)" }}>
                            ({String(item.day).padStart(2, "0")}/{String(item.month).padStart(2, "0")} ·{" "}
                            {lang === "en"
                              ? `in ${item.daysUntil}d`
                              : lang === "ko"
                                ? `${item.daysUntil}일 후`
                                : `còn ${item.daysUntil} ngày`}
                            )
                          </span>
                        </span>
                        {onScheduleBirthday && (
                          <button
                            type="button"
                            onClick={() => onScheduleBirthday(item.thread, item.nextDate)}
                            className="shrink-0 font-semibold hover:underline"
                            style={{ color: "var(--accent)" }}
                          >
                            {lang === "en" ? "Schedule 08:00" : lang === "ko" ? "08:00 예약" : "Hẹn 08:00"}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

          {threadSelectMode && canUseBatchSelect && (
            <div
              data-testid="sidebar-batch-archive-bar"
              className="sticky top-0 z-20 mb-2 rounded-xl px-2.5 py-2 text-xs shadow-sm"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 font-semibold" style={{ color: "var(--text-primary)" }}>
                  <CheckSquare className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                  <span className="truncate">
                    {t("batchSelectedThreadsCount", { count: effectiveSelectedThreadIds.length })}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {visibleSelectableThreadIds.length > 0 && (
                    <button
                      type="button"
                      data-testid="sidebar-batch-select-all"
                      disabled={batchArchiveBusy}
                      onClick={() => {
                        const allSelected =
                          effectiveSelectedThreadIds.length === visibleSelectableThreadIds.length;
                        if (allSelected) {
                          setSelectedThreadIds(new Set());
                          lastSelectAnchorRef.current = null;
                        } else {
                          setSelectedThreadIds(new Set(visibleSelectableThreadIds));
                          lastSelectAnchorRef.current =
                            visibleSelectableThreadIds[visibleSelectableThreadIds.length - 1] ?? null;
                        }
                      }}
                      className="rounded-md px-1.5 py-0.5 text-[11px] font-medium transition hover:opacity-85 disabled:opacity-50"
                      style={{ color: "var(--accent)" }}
                    >
                      {effectiveSelectedThreadIds.length === visibleSelectableThreadIds.length
                        ? t("batchClearSelection")
                        : t("batchSelectAllVisible")}
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="sidebar-batch-select-cancel"
                    disabled={batchArchiveBusy}
                    onClick={exitThreadSelectMode}
                    title={t("close")}
                    aria-label={t("close")}
                    className="hover-menu rounded-md p-1 transition disabled:opacity-50"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("batchArchiveHint")}
                </span>
                <button
                  type="button"
                  data-testid="sidebar-batch-archive-confirm"
                  disabled={batchArchiveBusy || effectiveSelectedThreadIds.length === 0}
                  onClick={() => void handleExecuteBatchArchive()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent)",
                  }}
                >
                  {batchArchiveBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : inArchivedView ? (
                    <ArchiveRestore className="h-3.5 w-3.5" />
                  ) : (
                    <Archive className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {t(inArchivedView ? "batchUnarchiveBtn" : "batchArchiveBtn", {
                      count: effectiveSelectedThreadIds.length,
                    })}
                  </span>
                </button>
              </div>
            </div>
          )}

          {pinnedCallCard && (
            <div
              className="sticky top-0 z-10 pb-1.5"
              style={{ background: "var(--bg-sidebar)" }}
            >
              {pinnedCallCard}
            </div>
          )}

          {displayThreads.length === 0 &&
          !pinnedCallMatchesVisible &&
          sidebarMutualGroups.length === 0 ? (
            isSidebarMessageSearchActive &&
            (sidebarMsgResultsPending || freshSidebarMsgHits.length > 0) ? null : folderUnreadOnly &&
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
                    : isSidebarMessageSearchActive
                      ? t("sidebarSearchEmptyAll")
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
            <>
              {isSidebarMessageSearchActive && displayThreads.length > 0 && (
                <div
                  className="mb-1 mt-0.5 flex items-center justify-between gap-2 px-2.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span>{t("sidebarSearchThreadsSection")}</span>
                  <span>{displayThreads.length}</span>
                </div>
              )}
              {displayThreads.slice(0, effectiveThreadLimit).map((thread) => {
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
                            ? ` — ${sanitizeE2eePreviewText(
                                formatTezaAppPreview(thread.last_preview),
                                t("e2eeUnsupportedNotice"),
                              )}`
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
                    className={`mb-1.5 flex w-full items-center justify-center rounded-xl py-2 transition ${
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
                            background: threadMuted
                              ? "var(--unread-muted-badge-bg)"
                              : "var(--unread-pill-bg)",
                            color: threadMuted
                              ? "var(--unread-muted-badge-text)"
                              : "var(--unread-pill-text)",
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
              const { primary: rowPrimaryTitle, secondary: rowOriginalTitle } =
                formatDisplayNameWithOriginal(
                  thread.title,
                  thread.alias,
                  thread.original_name,
                );
              const rowLabels = isLockedHiddenRow ? [] : (labelsByThreadId.get(thread.id) ?? []);
              const showMetaRow =
                !isLockedHiddenRow && (Boolean(rowOriginalTitle) || rowLabels.length > 0);
              const rowBatchSelectable =
                canUseBatchSelect &&
                isThreadBatchSelectable(thread, isLockedHiddenRow, inArchivedView);
              const rowBatchChecked =
                threadSelectMode && rowBatchSelectable && selectedThreadIds.has(thread.id);
              const handleRowClick = (e: React.MouseEvent) => {
                if (threadSelectMode && canUseBatchSelect) {
                  e.preventDefault();
                  e.stopPropagation();
                  if (rowBatchSelectable) {
                    handleToggleThreadSelect(thread.id, e.shiftKey);
                  }
                  return;
                }
                if ((e.ctrlKey || e.metaKey) && rowBatchSelectable) {
                  e.preventDefault();
                  e.stopPropagation();
                  setThreadSelectMode(true);
                  setSelectedThreadIds(new Set([thread.id]));
                  lastSelectAnchorRef.current = thread.id;
                  return;
                }
                openRowThread();
              };
              return (
                <div
                  key={thread.id}
                  data-thread-row={thread.id}
                  onClick={handleRowClick}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (isLockedHiddenRow) return;
                    setFolderMenu(null);
                    setThreadMenu({ thread, x: e.clientX, y: e.clientY });
                  }}
                  className={`thread-row-perf relative mb-1.5 flex w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 text-left transition-colors ${
                    active || rowBatchChecked ? "" : "hover-surface"
                  } ${threadSelectMode && !rowBatchSelectable ? "opacity-55" : ""}`}
                  style={{
                    paddingBlock: "var(--row-py)",
                    background: rowBatchChecked
                      ? "var(--accent-soft)"
                      : active
                        ? "var(--bg-active)"
                        : undefined,
                    boxShadow: rowBatchChecked
                      ? "inset 0 0 0 1px var(--accent)"
                      : undefined,
                    color:
                      active && !rowBatchChecked
                        ? "var(--text-on-active)"
                        : "var(--text-primary)",
                  }}
                >
                  {threadSelectMode && canUseBatchSelect && (
                    <span
                      aria-hidden="true"
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded border transition"
                      style={{
                        borderColor: rowBatchChecked
                          ? "var(--accent)"
                          : active
                            ? "rgba(255,255,255,0.55)"
                            : "var(--border-subtle)",
                        background: rowBatchChecked ? "var(--accent)" : "transparent",
                        color: rowBatchChecked ? "var(--text-on-accent)" : "transparent",
                      }}
                    >
                      {rowBatchChecked && <Check className="h-3 w-3 stroke-[3]" />}
                    </span>
                  )}
                  {thread.kind === "direct" && !isLockedHiddenRow ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        if (threadSelectMode || e.ctrlKey || e.metaKey) {
                          handleRowClick(e);
                          return;
                        }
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
                      handleRowClick(e);
                    }}
                    className="min-w-0 flex-1 text-left focus:outline-none"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`list-title-text truncate ${unread ? "font-bold" : "font-medium"}`}
                          title={rowPrimaryTitle || thread.title}
                          style={{
                            color: active
                              ? "var(--text-on-active)"
                              : unread
                                ? "var(--unread-title)"
                                : "var(--list-title)",
                          }}
                        >
                          {rowPrimaryTitle || thread.title}
                        </span>
                        {birthdaySummary?.birthdayTodayIds.has(thread.id) && (
                          <span
                            title={lang === "en" ? "Birthday today!" : lang === "ko" ? "오늘 생일!" : "Sinh nhật hôm nay!"}
                            className="inline-flex shrink-0 items-center"
                            style={{ color: active ? "#fef08a" : "#ec4899" }}
                          >
                            <Cake className="h-3.5 w-3.5" />
                          </span>
                        )}
                        {rowLabels.length > 0 && (
                          <span className="inline-flex shrink-0 items-center gap-1">
                            {rowLabels.slice(0, 3).map((lbl) => (
                              <span
                                key={lbl.id}
                                title={lbl.name}
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{
                                  background: active
                                    ? "rgba(255,255,255,0.85)"
                                    : lbl.color || "var(--accent)",
                                }}
                              />
                            ))}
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
                      </span>
                      <div
                        className={`flex shrink-0 items-center gap-1 text-xs ${unread && !active ? "font-semibold" : ""}`}
                        style={{
                          color: active
                            ? "var(--text-secondary-on-active)"
                            : unread && !threadMuted
                              ? "var(--accent)"
                              : "var(--text-secondary)",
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
                    {showMetaRow && (
                      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden">
                        {rowOriginalTitle && (
                          <span
                            title={rowOriginalTitle}
                            className="min-w-0 shrink truncate text-[10.5px] font-normal leading-tight"
                            style={{
                              color: active
                                ? "var(--text-secondary-on-active)"
                                : "var(--text-secondary)",
                            }}
                          >
                            ({rowOriginalTitle})
                          </span>
                        )}
                        {rowLabels.slice(0, 2).map((lbl) => (
                          <span
                            key={lbl.id}
                            title={lbl.name}
                            className={`inline-flex min-w-0 ${
                              rowOriginalTitle || rowLabels.length > 1
                                ? "max-w-[140px]"
                                : "max-w-full"
                            } items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none`}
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
                        {rowLabels.length > 2 && (
                          <span
                            title={rowLabels
                              .slice(2)
                              .map((l) => l.name)
                              .join(", ")}
                            className="inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none"
                            style={{
                              background: active
                                ? "rgba(255,255,255,0.2)"
                                : "var(--bg-surface)",
                              color: active
                                ? "var(--text-on-active)"
                                : "var(--text-secondary)",
                            }}
                          >
                            +{rowLabels.length - 2}
                          </span>
                        )}
                      </div>
                    )}
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      {(() => {
                        const typingLabel = isLockedHiddenRow ? "" : formatTypingForThread(thread);
                        return (
                          <span
                            className={`list-preview-text truncate ${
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
                              sanitizeE2eePreviewText(
                                formatTezaAppPreview(thread.last_preview),
                                t("e2eeUnsupportedNotice"),
                              ) || fallbackPreview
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
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-xs font-bold leading-none shadow-xs"
                            style={{
                              background: active
                                ? "rgba(255,255,255,0.24)"
                                : threadMuted
                                  ? "var(--unread-muted-badge-bg)"
                                  : "var(--unread-pill-bg)",
                              color: active
                                ? "var(--text-on-active)"
                                : threadMuted
                                  ? "var(--unread-muted-badge-text)"
                                  : "var(--unread-pill-text)",
                            }}
                          >
                            {thread.unread_count > 99 ? "99+" : thread.unread_count}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                  {folder === "archived" && thread.is_archived && onToggleArchive && !threadSelectMode && (
                    <button
                      type="button"
                      data-testid={`unarchive-row-${thread.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void onToggleArchive(thread, false);
                      }}
                      title={t("unarchiveThread")}
                      aria-label={t("unarchiveThread")}
                      className="hover-menu shrink-0 rounded-lg p-1.5 transition"
                      style={{
                        background: active ? "rgba(255,255,255,0.16)" : "var(--bg-surface)",
                        color: active ? "var(--text-on-active)" : "var(--accent)",
                      }}
                    >
                      <ArchiveRestore className="h-4 w-4" />
                    </button>
                  )}
                </div>
              );
            })}
            </>
          )}
          {hasCollapsedSearchThreads && layout.mode !== "compact" ? (
            <button
              type="button"
              onClick={() => setSidebarThreadsExpanded(true)}
              className="hover-surface mt-1 w-full rounded-xl py-2 text-center text-xs font-medium transition"
              style={{ color: "var(--accent)" }}
            >
              {t("sidebarSearchShowMoreThreads", { count: displayThreads.length - 8 })}
            </button>
          ) : displayThreads.length > threadRenderLimit && layout.mode !== "compact" ? (
            <button
              type="button"
              onClick={() => setThreadRenderLimit((prev) => prev + 100)}
              className="hover-surface mt-1 w-full rounded-xl py-2 text-center text-xs font-medium transition"
              style={{ color: "var(--accent)" }}
            >
              {t("loadMoreThreads", { count: displayThreads.length - threadRenderLimit })}
            </button>
          ) : null}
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
          {isSidebarMessageSearchActive &&
            (sidebarMsgResultsPending || freshSidebarMsgHits.length > 0) && (
              <div
                data-testid="sidebar-search-messages-section"
                className={
                  visibleThreads.length > 0 || sidebarMutualGroups.length > 0
                    ? "mt-2 pt-2"
                    : "mt-0.5"
                }
                style={
                  visibleThreads.length > 0 || sidebarMutualGroups.length > 0
                    ? { borderTop: "1px solid var(--border-subtle)" }
                    : undefined
                }
              >
                <div
                  className="mb-1 flex items-center justify-between gap-2 px-2.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span className="flex items-center gap-1.5">
                    <MessageSquareText className="h-3 w-3 shrink-0" />
                    <span>{t("sidebarSearchMessagesSection")}</span>
                  </span>
                  {sidebarMsgResultsPending ? (
                    <Loader2
                      className="h-3 w-3 animate-spin"
                      style={{ color: "var(--accent)" }}
                    />
                  ) : (
                    <span>{freshSidebarMsgHits.length}</span>
                  )}
                </div>
                {sidebarMsgResultsPending && freshSidebarMsgHits.length === 0 ? (
                  <div
                    className="flex items-center gap-2 px-3 py-3 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Loader2
                      className="h-3.5 w-3.5 shrink-0 animate-spin"
                      style={{ color: "var(--accent)" }}
                    />
                    <span>{t("sidebarSearchMessagesSearching")}</span>
                  </div>
                ) : (
                  <>
                    {freshSidebarMsgHits.slice(0, sidebarMessagesLimit).map((hit) => {
                      const hitKey = `${hit.thread_id}:${hit.msg_id}`;
                      const isHitActive =
                        !aiChatOpen &&
                        !contactsOpen &&
                        activeSearchMsgKey === hitKey &&
                        selectedId === hit.thread_id;
                      const th = threadByIdMap.get(hit.thread_id);
                      const { primary: threadPrimary } = formatDisplayNameWithOriginal(
                        th?.title || hit.thread_id,
                        th?.alias,
                        th?.original_name,
                      );
                      const displayTitle = threadPrimary || th?.title || hit.thread_id;
                      const previewText = formatTezaAppPreview(hit.text);
                      const snippet = buildHighlightedSearchSnippet(
                        previewText,
                        trimmedFilter,
                        88,
                      );
                      const showGroupSender =
                        th?.kind === "group" && Boolean(hit.sender_name?.trim());
                      return (
                        <button
                          key={`sidebar-msg-${hitKey}`}
                          type="button"
                          onClick={() => {
                            setActiveSearchMsgKey(hitKey);
                            onSelectSearchMessage(hit);
                            if (layout.mode === "single") setMobilePane("chat");
                          }}
                          className={`tf-row mb-0.5 flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                            isHitActive ? "" : "hover-surface"
                          }`}
                          style={{
                            background: isHitActive ? "var(--bg-active)" : undefined,
                            color: isHitActive ? "var(--text-on-active)" : "var(--text-primary)",
                          }}
                        >
                          <div className="mt-0.5 shrink-0">
                            <ThreadAvatar
                              avatar={th?.avatar ?? ""}
                              title={displayTitle}
                              kind={th?.kind ?? "direct"}
                              size="sm"
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-1.5">
                                <span
                                  className="truncate text-[13.5px] font-semibold"
                                  style={{
                                    color: isHitActive
                                      ? "var(--text-on-active)"
                                      : "var(--list-title)",
                                  }}
                                >
                                  {displayTitle}
                                </span>
                                {hit.is_recalled && (
                                  <span
                                    className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold"
                                    style={{
                                      background: isHitActive
                                        ? "rgba(255,255,255,0.22)"
                                        : "rgba(245, 158, 11, 0.16)",
                                      color: isHitActive
                                        ? "var(--text-on-active)"
                                        : "var(--status-warn-text)",
                                    }}
                                  >
                                    {t("recalledArchivedBadge")}
                                  </span>
                                )}
                              </span>
                              {hit.ts > 0 && (
                                <span
                                  className="shrink-0 text-[11px]"
                                  style={{
                                    color: isHitActive
                                      ? "var(--text-secondary-on-active)"
                                      : "var(--text-secondary)",
                                  }}
                                >
                                  {formatThreadTime(hit.ts, lang)}
                                </span>
                              )}
                            </div>
                            <div
                              className="mt-0.5 line-clamp-2 break-words text-[12.5px] leading-snug"
                              style={{
                                color: isHitActive
                                  ? "var(--text-secondary-on-active)"
                                  : "var(--text-secondary)",
                              }}
                            >
                              {showGroupSender && (
                                <span
                                  className="font-medium"
                                  style={{
                                    color: isHitActive
                                      ? "var(--text-on-active)"
                                      : "var(--text-primary)",
                                  }}
                                >
                                  {hit.sender_name}:{" "}
                                </span>
                              )}
                              {snippet ? (
                                <>
                                  {snippet.before}
                                  <mark
                                    className="rounded-xs px-0.5 font-semibold"
                                    style={{
                                      background: isHitActive
                                        ? "rgba(255, 255, 255, 0.25)"
                                        : "var(--accent-soft)",
                                      color: isHitActive
                                        ? "var(--text-on-active)"
                                        : "var(--accent)",
                                    }}
                                  >
                                    {snippet.match}
                                  </mark>
                                  {snippet.after}
                                </>
                              ) : (
                                previewText
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                    {freshSidebarMsgHits.length > sidebarMessagesLimit && (
                      <button
                        type="button"
                        onClick={() => setSidebarMessagesLimit((prev) => prev + 15)}
                        className="hover-surface mt-1 w-full rounded-xl py-2 text-center text-xs font-medium transition"
                        style={{ color: "var(--accent)" }}
                      >
                        {t("sidebarSearchShowMoreMessages", {
                          count: freshSidebarMsgHits.length - sidebarMessagesLimit,
                        })}
                      </button>
                    )}
                  </>
                )}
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
    </>
  );
}
