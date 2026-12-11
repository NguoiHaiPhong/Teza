import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownAZ,
  ArrowUpZA,
  Ban,
  Check,
  Clock,
  ExternalLink,
  Inbox,
  Link2,
  Loader2,
  MessageSquare,
  Pin,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Star,
  Undo2,
  User,
  UserCheck,
  UserPlus,
  Users,
  VolumeX,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n, type UiLanguage } from "../i18n";
import { formatTezaAppPreview } from "../utils/tezaAppMessage";
import type {
  BlockedUserDto,
  ContactFriendDto,
  FriendOnlineStatusDto,
  FriendRequestItemDto,
  GroupInvitationItemDto,
  ThreadDto,
} from "../types";
import {
  filterAndSortGroups,
  formatDisplayNameWithOriginal,
  formatOnlinePresence,
  groupFriendsAlphabetically,
} from "../utils/contactsHelpers";
import { isImeComposingEvent, matchesSearchQuery } from "../utils/searchNormalize";
import { formatThreadTime } from "../utils/threadState";
import { ThreadAvatar } from "./ThreadAvatar";

export interface ContactsViewProps {
  threads: ThreadDto[];
  onlineByUid: Record<string, FriendOnlineStatusDto>;
  pendingFriendRequestsCount: number;
  onOpenChatWithUser: (uid: string, name: string, avatar: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenProfile: (uid: string) => void;
  onOpenFriendRequests: () => void;
  onOpenFindUser: () => void;
  onOpenCreateGroup: () => void;
  onOpenJoinGroupByLink?: () => void;
  onRefreshThreads: () => Promise<void> | void;
  /** Called with the latest count of pending group invitations whenever loaded or updated. */
  onInvitesCountChanged?: (count: number) => void;
}

type ContactsSubTab = "friends" | "groups" | "friend_requests" | "group_invites" | "blocked";
type GroupSortBy = "recent" | "name_asc" | "name_desc";
type FriendRequestsSubTab = "received" | "sent";

interface BannerNotice {
  tone: "success" | "error";
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}

interface ContactsCopy {
  contactsTitle: string;
  addFriendTitle: string;
  createGroupTitle: string;
  joinGroupByLinkBtn: string;
  tabFriends: string;
  tabGroups: string;
  tabFriendRequests: string;
  tabGroupInvites: string;
  tabBlocked: string;
  searchFriendsPlaceholder: string;
  searchGroupsPlaceholder: string;
  searchBlockedPlaceholder: string;
  sortAscLabel: string;
  sortDescLabel: string;
  sortRecentLabel: string;
  closeFriendsOnly: string;
  refresh: string;
  retry: string;
  loading: string;
  friendsCount: (count: number) => string;
  onlineCount: (count: number) => string;
  groupsCount: (count: number) => string;
  blockedCount: (count: number) => string;
  invitesCount: (count: number) => string;
  emptyFriends: string;
  emptyFriendsSearch: string;
  emptyCloseFriends: string;
  emptyGroups: string;
  emptyGroupsSearch: string;
  emptyGroupInvites: string;
  emptyBlocked: string;
  emptyBlockedSearch: string;
  openModalView: string;
  messageAction: string;
  profileAction: string;
  openGroupAction: string;
  joinGroupBtn: string;
  declineInviteBtn: string;
  blockGroupInviteLabel: string;
  pendingReviewBadge: string;
  pendingReviewTooltip: string;
  invitedBy: (name: string) => string;
  membersCount: (count: number) => string;
  loadMore: string;
  unblockBtn: string;
  unblockSuccess: (name: string) => string;
  inviteAcceptedSuccess: (name: string) => string;
  inviteRejectedSuccess: (name: string, blocked: boolean) => string;
  friendAcceptedSuccess: (name: string) => string;
  friendRejectedSuccess: string;
  friendUndoneSuccess: string;
  closeFriendTag: string;
  clearSearch: string;
}

const COPY_BY_LANG: Record<UiLanguage, ContactsCopy> = {
  vi: {
    contactsTitle: "Danh bạ",
    addFriendTitle: "Thêm bạn mới",
    createGroupTitle: "Tạo nhóm mới",
    joinGroupByLinkBtn: "Tham gia bằng link",
    tabFriends: "Danh sách bạn bè",
    tabGroups: "Nhóm & Cộng đồng",
    tabFriendRequests: "Lời mời kết bạn",
    tabGroupInvites: "Lời mời vào nhóm",
    tabBlocked: "Danh sách đã chặn",
    searchFriendsPlaceholder: "Tìm bạn bè theo tên, biệt danh, SĐT...",
    searchGroupsPlaceholder: "Tìm nhóm & cộng đồng...",
    searchBlockedPlaceholder: "Tìm trong danh sách đã chặn...",
    sortAscLabel: "Tên (A–Z)",
    sortDescLabel: "Tên (Z–A)",
    sortRecentLabel: "Hoạt động gần đây",
    closeFriendsOnly: "Bạn thân",
    refresh: "Làm mới",
    retry: "Thử lại",
    loading: "Đang tải...",
    friendsCount: (n) => `${n} bạn bè`,
    onlineCount: (n) => `${n} đang hoạt động`,
    groupsCount: (n) => `${n} nhóm`,
    blockedCount: (n) => `${n} tài khoản đã chặn`,
    invitesCount: (n) => `${n} lời mời vào nhóm`,
    emptyFriends: "Chưa có bạn bè nào trong danh bạ.",
    emptyFriendsSearch: "Không tìm thấy bạn bè phù hợp.",
    emptyCloseFriends: "Chưa có bạn thân nào được đánh dấu.",
    emptyGroups: "Bạn chưa tham gia nhóm nào.",
    emptyGroupsSearch: "Không tìm thấy nhóm phù hợp.",
    emptyGroupInvites: "Không có lời mời vào nhóm nào đang chờ.",
    emptyBlocked: "Danh sách chặn đang trống.",
    emptyBlockedSearch: "Không tìm thấy người dùng phù hợp trong danh sách chặn.",
    openModalView: "Mở hộp thoại",
    messageAction: "Nhắn tin",
    profileAction: "Hồ sơ",
    openGroupAction: "Mở nhóm",
    joinGroupBtn: "Tham gia",
    declineInviteBtn: "Từ chối",
    blockGroupInviteLabel: "Chặn lời mời từ nhóm này",
    pendingReviewBadge: "Chờ duyệt",
    pendingReviewTooltip: "Yêu cầu tham gia đang chờ trưởng/phó nhóm phê duyệt",
    invitedBy: (name) => `Được mời bởi ${name}`,
    membersCount: (n) => `${n} thành viên`,
    loadMore: "Tải thêm",
    unblockBtn: "Bỏ chặn",
    unblockSuccess: (name) => `Đã bỏ chặn ${name}.`,
    inviteAcceptedSuccess: (name) => `Đã tham gia nhóm "${name}".`,
    inviteRejectedSuccess: (name, blocked) =>
      blocked
        ? `Đã từ chối và chặn lời mời từ nhóm "${name}".`
        : `Đã từ chối lời mời vào nhóm "${name}".`,
    friendAcceptedSuccess: (name) => `Đã đồng ý kết bạn với ${name}.`,
    friendRejectedSuccess: "Đã từ chối lời mời kết bạn.",
    friendUndoneSuccess: "Đã thu hồi lời mời kết bạn.",
    closeFriendTag: "Bạn thân",
    clearSearch: "Xóa tìm kiếm",
  },
  en: {
    contactsTitle: "Contacts",
    addFriendTitle: "Add friend",
    createGroupTitle: "Create group",
    joinGroupByLinkBtn: "Join by link",
    tabFriends: "Friends",
    tabGroups: "Groups & Communities",
    tabFriendRequests: "Friend Requests",
    tabGroupInvites: "Group Invitations",
    tabBlocked: "Blocked Users",
    searchFriendsPlaceholder: "Search friends by name, alias, phone...",
    searchGroupsPlaceholder: "Search groups & communities...",
    searchBlockedPlaceholder: "Filter blocked users...",
    sortAscLabel: "Name (A–Z)",
    sortDescLabel: "Name (Z–A)",
    sortRecentLabel: "Recent activity",
    closeFriendsOnly: "Close friends",
    refresh: "Refresh",
    retry: "Retry",
    loading: "Loading...",
    friendsCount: (n) => `${n} friends`,
    onlineCount: (n) => `${n} online`,
    groupsCount: (n) => `${n} groups`,
    blockedCount: (n) => `${n} blocked`,
    invitesCount: (n) => `${n} group invitations`,
    emptyFriends: "No friends in your contact list yet.",
    emptyFriendsSearch: "No matching friends found.",
    emptyCloseFriends: "No close friends marked yet.",
    emptyGroups: "You haven't joined any groups yet.",
    emptyGroupsSearch: "No matching groups found.",
    emptyGroupInvites: "No pending group invitations.",
    emptyBlocked: "No blocked users.",
    emptyBlockedSearch: "No matching blocked users.",
    openModalView: "Open modal",
    messageAction: "Message",
    profileAction: "Profile",
    openGroupAction: "Open group",
    joinGroupBtn: "Join",
    declineInviteBtn: "Decline",
    blockGroupInviteLabel: "Block invites from this group",
    pendingReviewBadge: "Pending approval",
    pendingReviewTooltip: "Membership request is pending group admin approval",
    invitedBy: (name) => `Invited by ${name}`,
    membersCount: (n) => `${n} members`,
    loadMore: "Load more",
    unblockBtn: "Unblock",
    unblockSuccess: (name) => `Unblocked ${name}.`,
    inviteAcceptedSuccess: (name) => `Joined group "${name}".`,
    inviteRejectedSuccess: (name, blocked) =>
      blocked
        ? `Declined and blocked invites from "${name}".`
        : `Declined invitation to "${name}".`,
    friendAcceptedSuccess: (name) => `Accepted friend request from ${name}.`,
    friendRejectedSuccess: "Declined friend request.",
    friendUndoneSuccess: "Cancelled sent friend request.",
    closeFriendTag: "Close friend",
    clearSearch: "Clear search",
  },
  ko: {
    contactsTitle: "연락처",
    addFriendTitle: "친구 추가",
    createGroupTitle: "새 그룹 만들기",
    joinGroupByLinkBtn: "링크로 참여",
    tabFriends: "친구 목록",
    tabGroups: "그룹 및 커뮤니티",
    tabFriendRequests: "친구 요청",
    tabGroupInvites: "그룹 초대",
    tabBlocked: "차단 목록",
    searchFriendsPlaceholder: "이름, 별명, 전화번호로 친구 검색...",
    searchGroupsPlaceholder: "그룹 및 커뮤니티 검색...",
    searchBlockedPlaceholder: "차단된 사용자 검색...",
    sortAscLabel: "이름 (A–Z)",
    sortDescLabel: "이름 (Z–A)",
    sortRecentLabel: "최근 활동순",
    closeFriendsOnly: "친한 친구",
    refresh: "새로고침",
    retry: "다시 시도",
    loading: "불러오는 중...",
    friendsCount: (n) => `친구 ${n}명`,
    onlineCount: (n) => `온라인 ${n}명`,
    groupsCount: (n) => `그룹 ${n}개`,
    blockedCount: (n) => `차단 ${n}명`,
    invitesCount: (n) => `그룹 초대 ${n}건`,
    emptyFriends: "연락처에 등록된 친구가 없습니다.",
    emptyFriendsSearch: "일치하는 친구를 찾을 수 없습니다.",
    emptyCloseFriends: "지정된 친한 친구가 없습니다.",
    emptyGroups: "참여 중인 그룹이 없습니다.",
    emptyGroupsSearch: "일치하는 그룹을 찾을 수 없습니다.",
    emptyGroupInvites: "대기 중인 그룹 초대가 없습니다.",
    emptyBlocked: "차단된 사용자가 없습니다.",
    emptyBlockedSearch: "일치하는 차단 사용자가 없습니다.",
    openModalView: "팝업으로 열기",
    messageAction: "메시지",
    profileAction: "프로필",
    openGroupAction: "그룹 열기",
    joinGroupBtn: "참여",
    declineInviteBtn: "거절",
    blockGroupInviteLabel: "이 그룹의 초대 차단",
    pendingReviewBadge: "승인 대기",
    pendingReviewTooltip: "그룹 관리자 승인을 기다리는 중입니다",
    invitedBy: (name) => `${name}님이 초대함`,
    membersCount: (n) => `멤버 ${n}명`,
    loadMore: "더 보기",
    unblockBtn: "차단 해제",
    unblockSuccess: (name) => `${name}님의 차단을 해제했습니다.`,
    inviteAcceptedSuccess: (name) => `"${name}" 그룹에 참여했습니다.`,
    inviteRejectedSuccess: (name, blocked) =>
      blocked
        ? `"${name}" 그룹 초대를 거절하고 차단했습니다.`
        : `"${name}" 그룹 초대를 거절했습니다.`,
    friendAcceptedSuccess: (name) => `${name}님의 친구 요청을 수락했습니다.`,
    friendRejectedSuccess: "친구 요청을 거절했습니다.",
    friendUndoneSuccess: "보낸 친구 요청을 취소했습니다.",
    closeFriendTag: "친한 친구",
    clearSearch: "검색 지우기",
  },
};

function cleanError(err: unknown): string {
  return String(err ?? "").replace(/^Error:\s*/i, "").trim() || String(err ?? "").trim() || "Unknown error";
}

export function ContactsView({
  threads,
  onlineByUid,
  pendingFriendRequestsCount,
  onOpenChatWithUser,
  onOpenThread,
  onOpenProfile,
  onOpenFriendRequests,
  onOpenFindUser,
  onOpenCreateGroup,
  onOpenJoinGroupByLink,
  onRefreshThreads,
  onInvitesCountChanged,
}: ContactsViewProps) {
  const { lang, t } = useI18n();
  const copy = COPY_BY_LANG[lang] ?? COPY_BY_LANG.vi;

  const [activeTab, setActiveTab] = useState<ContactsSubTab>("friends");
  const [notice, setNotice] = useState<BannerNotice | null>(null);

  // Friends tab state
  const [friends, setFriends] = useState<ContactFriendDto[]>([]);
  const [friendsLoaded, setFriendsLoaded] = useState(false);
  const [friendsLoading, setFriendsLoading] = useState(false);
  const [friendsError, setFriendsError] = useState<string | null>(null);
  const [friendQuery, setFriendQuery] = useState("");
  const [friendSortOrder, setFriendSortOrder] = useState<"asc" | "desc">("asc");
  const [onlyCloseFriends, setOnlyCloseFriends] = useState(false);
  const [wsPresenceByUid, setWsPresenceByUid] = useState<
    Record<string, { is_online: boolean; last_online_ts: number }>
  >({});

  // Groups tab state
  const [groupQuery, setGroupQuery] = useState("");
  const [groupSortBy, setGroupSortBy] = useState<GroupSortBy>("recent");
  const [groupsRefreshing, setGroupsRefreshing] = useState(false);

  // Friend requests tab state
  const [reqSubTab, setReqSubTab] = useState<FriendRequestsSubTab>("received");
  const [receivedRequests, setReceivedRequests] = useState<FriendRequestItemDto[]>([]);
  const [sentRequests, setSentRequests] = useState<FriendRequestItemDto[]>([]);
  const [requestsLoaded, setRequestsLoaded] = useState(false);
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [requestsError, setRequestsError] = useState<string | null>(null);
  const [busyRequestKey, setBusyRequestKey] = useState<string | null>(null);

  // Group invites tab state
  const [groupInvites, setGroupInvites] = useState<GroupInvitationItemDto[]>([]);
  const [groupInvitesTotal, setGroupInvitesTotal] = useState(0);
  const [groupInvitesHasMore, setGroupInvitesHasMore] = useState(false);
  const [groupInvitesLastId, setGroupInvitesLastId] = useState<string | null>(null);
  const [groupInvitesPage, setGroupInvitesPage] = useState(0);
  const [groupInvitesLoaded, setGroupInvitesLoaded] = useState(false);
  const [groupInvitesLoading, setGroupInvitesLoading] = useState(false);
  const [groupInvitesLoadingMore, setGroupInvitesLoadingMore] = useState(false);
  const [groupInvitesError, setGroupInvitesError] = useState<string | null>(null);
  const [busyInviteAction, setBusyInviteAction] = useState<{
    groupId: string;
    kind: "accept" | "reject";
  } | null>(null);
  const [blockOnRejectByGroup, setBlockOnRejectByGroup] = useState<Record<string, boolean>>({});

  // Blocked users tab state
  const [blockedUsers, setBlockedUsers] = useState<BlockedUserDto[]>([]);
  const [blockedLoaded, setBlockedLoaded] = useState(false);
  const [blockedLoading, setBlockedLoading] = useState(false);
  const [blockedError, setBlockedError] = useState<string | null>(null);
  const [blockedQuery, setBlockedQuery] = useState("");
  const [unblockingUid, setUnblockingUid] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const friendsSeqRef = useRef(0);
  const requestsSeqRef = useRef(0);
  const invitesSeqRef = useRef(0);
  const blockedSeqRef = useRef(0);
  const requestsLoadedRef = useRef(false);
  requestsLoadedRef.current = requestsLoaded;
  const blockedLoadedRef = useRef(false);
  blockedLoadedRef.current = blockedLoaded;
  const groupInvitesRef = useRef<GroupInvitationItemDto[]>([]);
  groupInvitesRef.current = groupInvites;
  const prevOnlineByUidRef = useRef<Record<string, FriendOnlineStatusDto>>(onlineByUid);
  const onInvitesCountChangedRef = useRef(onInvitesCountChanged);
  onInvitesCountChangedRef.current = onInvitesCountChanged;
  const onRefreshThreadsRef = useRef(onRefreshThreads);
  onRefreshThreadsRef.current = onRefreshThreads;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reconcile prop onlineByUid updates: if a specific uid changed in onlineByUid,
  // clear any older local WS override for that uid so fresh prop data takes precedence.
  useEffect(() => {
    const prevMap = prevOnlineByUidRef.current;
    prevOnlineByUidRef.current = onlineByUid;
    const changedUids: string[] = [];
    for (const [uid, nextVal] of Object.entries(onlineByUid)) {
      const prevVal = prevMap[uid];
      if (
        !prevVal ||
        prevVal.is_online !== nextVal.is_online ||
        prevVal.last_online_ts !== nextVal.last_online_ts
      ) {
        changedUids.push(uid);
      }
    }
    if (changedUids.length === 0) return;
    setWsPresenceByUid((prev) => {
      let mutated = false;
      const next = { ...prev };
      for (const uid of changedUids) {
        if (uid in next) {
          delete next[uid];
          mutated = true;
        }
      }
      return mutated ? next : prev;
    });
  }, [onlineByUid]);

  const loadFriends = useCallback(async () => {
    const seq = ++friendsSeqRef.current;
    setFriendsLoading(true);
    setFriendsError(null);
    try {
      const list = await bridge.contactsListFriends();
      if (!mountedRef.current || seq !== friendsSeqRef.current) return;
      setFriends(Array.isArray(list) ? list : []);
      setFriendsLoaded(true);
    } catch (err) {
      if (!mountedRef.current || seq !== friendsSeqRef.current) return;
      setFriendsError(cleanError(err));
    } finally {
      if (mountedRef.current && seq === friendsSeqRef.current) {
        setFriendsLoading(false);
      }
    }
  }, []);

  const loadFriendRequests = useCallback(async () => {
    const seq = ++requestsSeqRef.current;
    setRequestsLoading(true);
    setRequestsError(null);
    try {
      const res = await bridge.friendListRequests();
      if (!mountedRef.current || seq !== requestsSeqRef.current) return;
      setReceivedRequests(Array.isArray(res.received) ? res.received : []);
      setSentRequests(Array.isArray(res.sent) ? res.sent : []);
      setRequestsLoaded(true);
    } catch (err) {
      if (!mountedRef.current || seq !== requestsSeqRef.current) return;
      setRequestsError(cleanError(err));
    } finally {
      if (mountedRef.current && seq === requestsSeqRef.current) {
        setRequestsLoading(false);
      }
    }
  }, []);

  const loadGroupInvites = useCallback(async (append = false, page = 0, lastId: string | null = null) => {
    const seq = ++invitesSeqRef.current;
    if (append) {
      setGroupInvitesLoadingMore(true);
    } else {
      setGroupInvitesLoading(true);
      setGroupInvitesError(null);
    }
    try {
      const res = await bridge.groupInvitesList(page, lastId);
      if (!mountedRef.current || seq !== invitesSeqRef.current) return;
      const incoming = Array.isArray(res.invitations) ? res.invitations : [];
      let merged: GroupInvitationItemDto[];
      if (!append) {
        merged = incoming;
      } else {
        const prev = groupInvitesRef.current;
        const seen = new Set(prev.map((item) => item.group_id));
        merged = [...prev];
        for (const inv of incoming) {
          if (!seen.has(inv.group_id)) {
            seen.add(inv.group_id);
            merged.push(inv);
          }
        }
      }
      groupInvitesRef.current = merged;
      setGroupInvites(merged);
      const apiTotal =
        typeof res.total === "number" && Number.isFinite(res.total) ? res.total : 0;
      const nextTotal = Math.max(apiTotal, merged.length);
      setGroupInvitesTotal((prev) => {
        const finalTotal = append ? Math.max(prev, nextTotal) : nextTotal;
        onInvitesCountChangedRef.current?.(finalTotal);
        return finalTotal;
      });
      setGroupInvitesHasMore(Boolean(res.has_more));
      setGroupInvitesLastId(
        res.last_group_id ?? (incoming.length > 0 ? incoming[incoming.length - 1].group_id : null),
      );
      setGroupInvitesPage(page);
      setGroupInvitesLoaded(true);
    } catch (err) {
      if (!mountedRef.current || seq !== invitesSeqRef.current) return;
      setGroupInvitesError(cleanError(err));
    } finally {
      if (mountedRef.current && seq === invitesSeqRef.current) {
        setGroupInvitesLoading(false);
        setGroupInvitesLoadingMore(false);
      }
    }
  }, []);

  const loadBlockedUsers = useCallback(async () => {
    const seq = ++blockedSeqRef.current;
    setBlockedLoading(true);
    setBlockedError(null);
    try {
      const list = await bridge.friendListBlocked();
      if (!mountedRef.current || seq !== blockedSeqRef.current) return;
      setBlockedUsers(Array.isArray(list) ? list : []);
      setBlockedLoaded(true);
    } catch (err) {
      if (!mountedRef.current || seq !== blockedSeqRef.current) return;
      setBlockedError(cleanError(err));
    } finally {
      if (mountedRef.current && seq === blockedSeqRef.current) {
        setBlockedLoading(false);
      }
    }
  }, []);

  // Initial load for friends & group invites (populates contacts and invites badge)
  useEffect(() => {
    void loadFriends();
    void loadGroupInvites(false, 0, null);
  }, [loadFriends, loadGroupInvites]);

  // Lazy load friend requests & blocked list on first visit to those tabs
  useEffect(() => {
    if (activeTab === "friend_requests" && !requestsLoaded && !requestsLoading && !requestsError) {
      void loadFriendRequests();
    } else if (activeTab === "blocked" && !blockedLoaded && !blockedLoading && !blockedError) {
      void loadBlockedUsers();
    }
  }, [
    activeTab,
    requestsLoaded,
    requestsLoading,
    requestsError,
    loadFriendRequests,
    blockedLoaded,
    blockedLoading,
    blockedError,
    loadBlockedUsers,
  ]);

  // Subscribe to realtime presence and social events (stable subscription without tab-switch churn)
  useEffect(() => {
    let unlistenPresence: (() => void) | null = null;
    let unlistenSocial: (() => void) | null = null;
    let active = true;

    void bridge
      .onPresenceUpdated((ev) => {
        if (!active || !ev?.uid) return;
        setWsPresenceByUid((prev) => ({
          ...prev,
          [ev.uid]: {
            is_online: Boolean(ev.is_online),
            last_online_ts: Number(ev.last_online_ts) || 0,
          },
        }));
      })
      .then((unsub) => {
        if (!active) unsub();
        else unlistenPresence = unsub;
      })
      .catch(() => undefined);

    void bridge
      .onSocialEvent((ev) => {
        if (!active || !ev?.kind) return;
        const kind = ev.kind;
        if (kind === "group_invite_updated") {
          void loadGroupInvites(false, 0, null);
        } else if (
          kind === "friend_added" ||
          kind === "friend_removed" ||
          kind === "friend_request_received" ||
          kind === "friend_request_sent" ||
          kind === "friend_request_rejected" ||
          kind === "friend_request_undone"
        ) {
          void loadFriends();
          if (requestsLoadedRef.current) {
            void loadFriendRequests();
          }
        } else if (kind === "user_blocked" || kind === "user_unblocked") {
          void loadFriends();
          if (blockedLoadedRef.current) {
            void loadBlockedUsers();
          }
        }
      })
      .then((unsub) => {
        if (!active) unsub();
        else unlistenSocial = unsub;
      })
      .catch(() => undefined);

    return () => {
      active = false;
      unlistenPresence?.();
      unlistenSocial?.();
    };
  }, [loadFriends, loadFriendRequests, loadGroupInvites, loadBlockedUsers]);

  // Merge live presence onto friend records (falling back to last_action_ts when last_online_ts is 0)
  const mergedFriends = useMemo(() => {
    return friends.map((friend) => {
      const live = wsPresenceByUid[friend.uid] ?? onlineByUid[friend.uid];
      const baseLastTs = friend.last_online_ts || friend.last_action_ts || 0;
      if (!live) {
        return baseLastTs !== friend.last_online_ts
          ? { ...friend, last_online_ts: baseLastTs }
          : friend;
      }
      return {
        ...friend,
        is_online: live.is_online,
        last_online_ts: live.last_online_ts || baseLastTs,
      };
    });
  }, [friends, wsPresenceByUid, onlineByUid]);

  const onlineFriendsCount = useMemo(
    () => mergedFriends.filter((f) => f.is_online).length,
    [mergedFriends],
  );

  const groupedFriends = useMemo(
    () => groupFriendsAlphabetically(mergedFriends, friendSortOrder, friendQuery, onlyCloseFriends),
    [mergedFriends, friendSortOrder, friendQuery, onlyCloseFriends],
  );

  const visibleFriendsTotal = useMemo(
    () => groupedFriends.reduce((sum, section) => sum + section.items.length, 0),
    [groupedFriends],
  );

  const allNonHiddenGroupCount = useMemo(
    () => threads.filter((th) => th.kind === "group" && !th.is_hidden).length,
    [threads],
  );

  const filteredGroups = useMemo(
    () => filterAndSortGroups(threads, groupQuery, groupSortBy),
    [threads, groupQuery, groupSortBy],
  );

  const filteredBlockedUsers = useMemo(() => {
    const q = blockedQuery.trim();
    if (!q) return blockedUsers;
    return blockedUsers.filter((u) =>
      matchesSearchQuery(`${u.display_name || ""}\n${u.uid}`, q),
    );
  }, [blockedUsers, blockedQuery]);

  const displayedFriendReqBadge = requestsLoaded
    ? receivedRequests.length
    : pendingFriendRequestsCount;

  const handleRefreshGroups = async () => {
    setGroupsRefreshing(true);
    try {
      await onRefreshThreadsRef.current();
    } finally {
      if (mountedRef.current) {
        setGroupsRefreshing(false);
      }
    }
  };

  // Friend request inline handlers
  const handleAcceptFriendRequest = async (item: FriendRequestItemDto) => {
    if (busyRequestKey) return;
    const name = item.display_name?.trim() || item.account_name?.trim() || item.user_id;
    setBusyRequestKey(`accept:${item.user_id}`);
    setNotice(null);
    try {
      const res = await bridge.friendAcceptRequest(item.user_id);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setNotice({ tone: "error", text: res.message || t("friendRequestAcceptBtn") });
        return;
      }
      setReceivedRequests((prev) => prev.filter((r) => r.user_id !== item.user_id));
      setSentRequests((prev) => prev.filter((r) => r.user_id !== item.user_id));
      setNotice({
        tone: "success",
        text: copy.friendAcceptedSuccess(name),
        actionLabel: copy.messageAction,
        onAction: () => onOpenChatWithUser(item.user_id, name, item.avatar || ""),
      });
      void loadFriends();
      void onRefreshThreadsRef.current();
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ tone: "error", text: cleanError(err) });
    } finally {
      if (mountedRef.current) setBusyRequestKey(null);
    }
  };

  const handleRejectFriendRequest = async (item: FriendRequestItemDto) => {
    if (busyRequestKey) return;
    setBusyRequestKey(`reject:${item.user_id}`);
    setNotice(null);
    try {
      const res = await bridge.friendRejectRequest(item.user_id);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setNotice({ tone: "error", text: res.message || t("friendRequestRejectBtn") });
        return;
      }
      setReceivedRequests((prev) => prev.filter((r) => r.user_id !== item.user_id));
      setNotice({ tone: "success", text: copy.friendRejectedSuccess });
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ tone: "error", text: cleanError(err) });
    } finally {
      if (mountedRef.current) setBusyRequestKey(null);
    }
  };

  const handleUndoFriendRequest = async (item: FriendRequestItemDto) => {
    if (busyRequestKey) return;
    setBusyRequestKey(`undo:${item.user_id}`);
    setNotice(null);
    try {
      const res = await bridge.friendUndoRequest(item.user_id);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setNotice({ tone: "error", text: res.message || t("friendRequestUndoBtn") });
        return;
      }
      setSentRequests((prev) => prev.filter((r) => r.user_id !== item.user_id));
      setNotice({ tone: "success", text: copy.friendUndoneSuccess });
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ tone: "error", text: cleanError(err) });
    } finally {
      if (mountedRef.current) setBusyRequestKey(null);
    }
  };

  // Group invite handlers
  const handleAcceptGroupInvite = async (invite: GroupInvitationItemDto) => {
    if (busyInviteAction || invite.is_pending_review) return;
    setBusyInviteAction({ groupId: invite.group_id, kind: "accept" });
    setNotice(null);
    try {
      const res = await bridge.groupInviteAccept(invite.group_id);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setNotice({ tone: "error", text: res.message || copy.joinGroupBtn });
        return;
      }
      setGroupInvites((prev) => {
        const next = prev.filter((item) => item.group_id !== invite.group_id);
        groupInvitesRef.current = next;
        return next;
      });
      setGroupInvitesTotal((prev) => {
        const next = Math.max(0, prev - 1);
        onInvitesCountChangedRef.current?.(next);
        return next;
      });
      const groupName = invite.name || invite.group_id;
      setNotice({
        tone: "success",
        text: copy.inviteAcceptedSuccess(groupName),
        actionLabel: copy.openGroupAction,
        onAction: () => onOpenThread(invite.group_id),
      });
      void onRefreshThreadsRef.current();
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ tone: "error", text: cleanError(err) });
    } finally {
      if (mountedRef.current) setBusyInviteAction(null);
    }
  };

  const handleRejectGroupInvite = async (invite: GroupInvitationItemDto) => {
    if (busyInviteAction) return;
    const block = Boolean(blockOnRejectByGroup[invite.group_id]);
    setBusyInviteAction({ groupId: invite.group_id, kind: "reject" });
    setNotice(null);
    try {
      const res = await bridge.groupInviteReject([invite.group_id], block);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setNotice({ tone: "error", text: res.message || copy.declineInviteBtn });
        return;
      }
      setGroupInvites((prev) => {
        const next = prev.filter((item) => item.group_id !== invite.group_id);
        groupInvitesRef.current = next;
        return next;
      });
      setGroupInvitesTotal((prev) => {
        const next = Math.max(0, prev - 1);
        onInvitesCountChangedRef.current?.(next);
        return next;
      });
      setBlockOnRejectByGroup((prev) => {
        const next = { ...prev };
        delete next[invite.group_id];
        return next;
      });
      setNotice({
        tone: "success",
        text: copy.inviteRejectedSuccess(invite.name || invite.group_id, block),
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ tone: "error", text: cleanError(err) });
    } finally {
      if (mountedRef.current) setBusyInviteAction(null);
    }
  };

  // Blocked users handler
  const handleUnblockUser = async (user: BlockedUserDto) => {
    if (unblockingUid) return;
    setUnblockingUid(user.uid);
    setNotice(null);
    try {
      const res = await bridge.friendUnblockUser(user.uid);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setNotice({ tone: "error", text: res.message || copy.unblockBtn });
        return;
      }
      setBlockedUsers((prev) => prev.filter((item) => item.uid !== user.uid));
      setFriends((prev) =>
        prev.map((f) => (f.uid === user.uid ? { ...f, is_blocked: false } : f)),
      );
      setNotice({
        tone: "success",
        text: copy.unblockSuccess(user.display_name?.trim() || user.uid),
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ tone: "error", text: cleanError(err) });
    } finally {
      if (mountedRef.current) setUnblockingUid(null);
    }
  };

  const navItems: Array<{
    id: ContactsSubTab;
    label: string;
    icon: typeof Users;
    badge?: number;
    subtleCount?: number;
  }> = [
    {
      id: "friends",
      label: copy.tabFriends,
      icon: Users,
      subtleCount: friendsLoaded ? mergedFriends.length : undefined,
    },
    {
      id: "groups",
      label: copy.tabGroups,
      icon: MessageSquare,
      subtleCount: allNonHiddenGroupCount,
    },
    {
      id: "friend_requests",
      label: copy.tabFriendRequests,
      icon: UserCheck,
      badge: displayedFriendReqBadge > 0 ? displayedFriendReqBadge : undefined,
    },
    {
      id: "group_invites",
      label: copy.tabGroupInvites,
      icon: Inbox,
      badge: groupInvitesTotal > 0 ? groupInvitesTotal : undefined,
    },
    {
      id: "blocked",
      label: copy.tabBlocked,
      icon: Ban,
      subtleCount: blockedLoaded ? blockedUsers.length : undefined,
    },
  ];

  const activeNavMeta = navItems.find((item) => item.id === activeTab) ?? navItems[0];
  const ActiveTabIcon = activeNavMeta.icon;

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden md:flex-row"
      style={{
        background: "var(--bg-panel-solid)",
        color: "var(--text-primary)",
      }}
    >
      {/* Desktop Inner Left Menu */}
      <aside
        className="hidden w-64 shrink-0 flex-col md:flex lg:w-72"
        style={{
          background: "var(--bg-sidebar)",
          borderRight: "1px solid var(--border-subtle)",
        }}
      >
        <div
          className="flex h-14 shrink-0 items-center justify-between px-4"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <h1 className="truncate text-[16px] font-bold tracking-tight">{copy.contactsTitle}</h1>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onOpenFindUser}
              title={copy.addFriendTitle}
              aria-label={copy.addFriendTitle}
              className="hover-menu flex h-8 w-8 items-center justify-center rounded-lg transition"
              style={{ color: "var(--text-secondary)" }}
            >
              <UserPlus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onOpenCreateGroup}
              title={copy.createGroupTitle}
              aria-label={copy.createGroupTitle}
              className="hover-menu flex h-8 w-8 items-center justify-center rounded-lg transition"
              style={{ color: "var(--text-secondary)" }}
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto p-2.5" aria-label={copy.contactsTitle}>
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setNotice(null);
                }}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13.5px] font-medium transition"
                style={{
                  background: isActive ? "var(--accent-soft)" : "transparent",
                  color: isActive ? "var(--accent)" : "var(--text-primary)",
                  border: isActive
                    ? "1px solid var(--border-subtle)"
                    : "1px solid transparent",
                }}
              >
                <Icon
                  className="h-4 w-4 shrink-0"
                  style={{ color: isActive ? "var(--accent)" : "var(--text-secondary)" }}
                />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.badge !== undefined && (
                  <span
                    className="shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none"
                    style={{
                      background: "var(--accent)",
                      color: "var(--text-on-accent)",
                    }}
                  >
                    {item.badge > 99 ? "99+" : item.badge}
                  </span>
                )}
                {item.badge === undefined && item.subtleCount !== undefined && (
                  <span
                    className="shrink-0 text-[11.5px] font-medium tabular-nums"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {item.subtleCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Compact Top Bar for Narrow Viewports */}
      <div
        className="flex shrink-0 flex-col md:hidden"
        style={{
          background: "var(--bg-sidebar)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex items-center justify-between px-3.5 py-2.5">
          <h1 className="text-[15px] font-bold">{copy.contactsTitle}</h1>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onOpenFindUser}
              title={copy.addFriendTitle}
              className="hover-menu flex h-8 w-8 items-center justify-center rounded-lg"
              style={{ color: "var(--text-secondary)" }}
            >
              <UserPlus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onOpenCreateGroup}
              title={copy.createGroupTitle}
              className="hover-menu flex h-8 w-8 items-center justify-center rounded-lg"
              style={{ color: "var(--text-secondary)" }}
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="scrollbar-none flex items-center gap-1.5 overflow-x-auto px-3 pb-2.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setNotice(null);
                }}
                className="flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition"
                style={{
                  background: isActive ? "var(--accent-soft)" : "var(--bg-surface)",
                  color: isActive ? "var(--accent)" : "var(--text-secondary)",
                  border: isActive
                    ? "1px solid var(--accent)"
                    : "1px solid var(--border-subtle)",
                }}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
                {item.badge !== undefined && (
                  <span
                    className="rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none"
                    style={{
                      background: "var(--accent)",
                      color: "var(--text-on-accent)",
                    }}
                  >
                    {item.badge > 99 ? "99+" : item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Content Workspace */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Content Header */}
        <header
          className="flex h-14 shrink-0 items-center justify-between gap-3 px-5"
          style={{
            background: "var(--bg-panel-solid)",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <ActiveTabIcon className="h-4.5 w-4.5 shrink-0" style={{ color: "var(--accent)" }} />
            <h2 className="truncate text-[15px] font-semibold">{activeNavMeta.label}</h2>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {activeTab === "friends" && (
              <button
                type="button"
                disabled={friendsLoading}
                onClick={() => void loadFriends()}
                className="hover-menu flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${friendsLoading ? "animate-spin" : ""}`} />
                <span className="hidden sm:inline">{copy.refresh}</span>
              </button>
            )}
            {activeTab === "groups" && (
              <>
                {onOpenJoinGroupByLink && (
                  <button
                    type="button"
                    data-testid="contacts-join-group-link-btn"
                    onClick={onOpenJoinGroupByLink}
                    title={copy.joinGroupByLinkBtn}
                    className="hover-menu flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--accent)",
                    }}
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{copy.joinGroupByLinkBtn}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenCreateGroup}
                  className="tf-btn flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{copy.createGroupTitle}</span>
                </button>
                <button
                  type="button"
                  disabled={groupsRefreshing}
                  onClick={() => void handleRefreshGroups()}
                  className="hover-menu flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${groupsRefreshing ? "animate-spin" : ""}`} />
                  <span className="hidden sm:inline">{copy.refresh}</span>
                </button>
              </>
            )}
            {activeTab === "friend_requests" && (
              <>
                <button
                  type="button"
                  onClick={onOpenFriendRequests}
                  className="hover-menu flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{copy.openModalView}</span>
                </button>
                <button
                  type="button"
                  disabled={requestsLoading}
                  onClick={() => void loadFriendRequests()}
                  className="hover-menu flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${requestsLoading ? "animate-spin" : ""}`} />
                  <span className="hidden sm:inline">{copy.refresh}</span>
                </button>
              </>
            )}
            {activeTab === "group_invites" && (
              <button
                type="button"
                disabled={groupInvitesLoading}
                onClick={() => void loadGroupInvites(false, 0, null)}
                className="hover-menu flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${groupInvitesLoading ? "animate-spin" : ""}`} />
                <span className="hidden sm:inline">{copy.refresh}</span>
              </button>
            )}
            {activeTab === "blocked" && (
              <button
                type="button"
                disabled={blockedLoading}
                onClick={() => void loadBlockedUsers()}
                className="hover-menu flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${blockedLoading ? "animate-spin" : ""}`} />
                <span className="hidden sm:inline">{copy.refresh}</span>
              </button>
            )}
          </div>
        </header>

        {/* Action Feedback Banner */}
        {notice && (
          <div className="shrink-0 px-5 pt-3">
            <div
              role={notice.tone === "error" ? "alert" : "status"}
              className="flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-xs font-medium"
              style={
                notice.tone === "error"
                  ? { background: "var(--danger-bg)", color: "var(--danger-text)" }
                  : {
                      background: "rgba(34, 197, 94, 0.14)",
                      color: "var(--status-success-text)",
                      border: "1px solid rgba(34, 197, 94, 0.25)",
                    }
              }
            >
              <span className="min-w-0 flex-1 wrap-anywhere">{notice.text}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {notice.actionLabel && notice.onAction && (
                  <button
                    type="button"
                    onClick={notice.onAction}
                    className="tf-btn rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                  >
                    {notice.actionLabel}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  title={t("close")}
                  className="rounded p-0.5 opacity-75 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 1: FRIENDS LIST (A-Z) ==================== */}
        {activeTab === "friends" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Toolbar */}
            <div
              className="flex shrink-0 flex-wrap items-center gap-2 px-5 py-3"
              style={{ borderBottom: "1px solid var(--border-subtle)" }}
            >
              <div
                className="flex min-w-[200px] flex-1 items-center gap-2 rounded-xl px-3 py-1.5"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                <input
                  type="text"
                  value={friendQuery}
                  onChange={(e) => setFriendQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingEvent(e)) return;
                    if (e.key === "Escape" && friendQuery) {
                      e.preventDefault();
                      setFriendQuery("");
                    }
                  }}
                  placeholder={copy.searchFriendsPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:opacity-65"
                  style={{ color: "var(--text-primary)" }}
                />
                {friendQuery && (
                  <button
                    type="button"
                    onClick={() => setFriendQuery("")}
                    title={copy.clearSearch}
                    className="rounded p-0.5 opacity-70 hover:opacity-100"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() =>
                  setFriendSortOrder((prev) => (prev === "asc" ? "desc" : "asc"))
                }
                className="hover-menu flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {friendSortOrder === "asc" ? (
                  <ArrowDownAZ className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                ) : (
                  <ArrowUpZA className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                )}
                <span>{friendSortOrder === "asc" ? copy.sortAscLabel : copy.sortDescLabel}</span>
              </button>

              <button
                type="button"
                onClick={() => setOnlyCloseFriends((prev) => !prev)}
                className="flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition"
                style={{
                  background: onlyCloseFriends ? "var(--accent-soft)" : "var(--bg-surface)",
                  color: onlyCloseFriends ? "var(--accent)" : "var(--text-secondary)",
                  border: onlyCloseFriends
                    ? "1px solid var(--accent)"
                    : "1px solid var(--border-subtle)",
                }}
              >
                <Star className={`h-3.5 w-3.5 ${onlyCloseFriends ? "fill-current" : ""}`} />
                <span>{copy.closeFriendsOnly}</span>
              </button>
            </div>

            {/* Summary sub-bar */}
            <div
              className="flex shrink-0 items-center justify-between px-5 py-2 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              <span>
                {copy.friendsCount(visibleFriendsTotal)}
                {friendsLoaded && !friendQuery && !onlyCloseFriends && onlineFriendsCount > 0
                  ? ` · ${copy.onlineCount(onlineFriendsCount)}`
                  : ""}
              </span>
            </div>

            {/* Friends List */}
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              {friendsLoading && !friendsLoaded ? (
                <div
                  className="flex items-center justify-center gap-2 py-16 text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                  <span>{copy.loading}</span>
                </div>
              ) : friendsError && friends.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
                  <ShieldAlert className="h-8 w-8" style={{ color: "var(--danger-text)" }} />
                  <p className="max-w-md text-xs" style={{ color: "var(--danger-text)" }}>
                    {friendsError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadFriends()}
                    className="tf-btn rounded-xl px-4 py-1.5 text-xs font-semibold"
                  >
                    {copy.retry}
                  </button>
                </div>
              ) : groupedFriends.length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center gap-2.5 py-16 text-center text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Users className="h-9 w-9 opacity-35" />
                  <p>
                    {friendQuery.trim()
                      ? copy.emptyFriendsSearch
                      : onlyCloseFriends
                        ? copy.emptyCloseFriends
                        : copy.emptyFriends}
                  </p>
                  {!friendQuery.trim() && !onlyCloseFriends && (
                    <button
                      type="button"
                      onClick={onOpenFindUser}
                      className="tf-btn mt-1 flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      <span>{copy.addFriendTitle}</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {groupedFriends.map((section) => (
                    <section key={section.letter}>
                      <div
                        className="sticky top-0 z-10 mb-1.5 flex items-center gap-2 py-1 text-xs font-bold uppercase tracking-wider backdrop-blur-xs"
                        style={{
                          background: "var(--bg-panel-solid)",
                          color: "var(--accent)",
                        }}
                      >
                        <span>{section.letter}</span>
                        <span
                          className="text-[11px] font-normal"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          ({section.items.length})
                        </span>
                      </div>

                      <div
                        className="divide-y overflow-hidden rounded-2xl"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        {section.items.map((friend) => {
                          const original = friend.display_name || friend.zalo_name || "";
                          const { primary, secondary } = formatDisplayNameWithOriginal(
                            original || friend.uid,
                            friend.alias,
                            original,
                          );
                          const displayName = primary || friend.uid;
                          const presenceText = formatOnlinePresence(
                            friend.is_online,
                            friend.last_online_ts || friend.last_action_ts,
                            lang,
                          );

                          return (
                            <div
                              key={friend.uid}
                              role="button"
                              tabIndex={0}
                              onClick={() =>
                                onOpenChatWithUser(friend.uid, displayName, friend.avatar || "")
                              }
                              onKeyDown={(e) => {
                                if (isImeComposingEvent(e)) return;
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  onOpenChatWithUser(friend.uid, displayName, friend.avatar || "");
                                }
                              }}
                              className="hover-menu group flex cursor-pointer items-center gap-3 px-3.5 py-2.5 transition"
                              style={{ borderColor: "var(--border-subtle)" }}
                            >
                              <div className="relative shrink-0">
                                <ThreadAvatar
                                  avatar={friend.avatar || ""}
                                  title={displayName}
                                  kind="direct"
                                  size="md"
                                  userId={friend.uid}
                                />
                                {friend.is_online && (
                                  <span
                                    title={presenceText}
                                    className="absolute right-0 bottom-0 h-3 w-3 rounded-full bg-emerald-500 ring-2"
                                    style={{ ["--tw-ring-color" as string]: "var(--bg-surface)" }}
                                  />
                                )}
                              </div>

                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-[14px] font-semibold">
                                    {displayName}
                                  </span>
                                  {friend.is_close_friend && (
                                    <Star
                                      aria-label={copy.closeFriendTag}
                                      className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400"
                                    />
                                  )}
                                  {secondary && (
                                    <span
                                      className="truncate text-xs font-normal"
                                      style={{ color: "var(--text-secondary)" }}
                                    >
                                      ({secondary})
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 flex items-center gap-2 text-xs">
                                  {presenceText && (
                                    <span
                                      className="truncate"
                                      style={{
                                        color: friend.is_online
                                          ? "var(--status-success-text)"
                                          : "var(--text-secondary)",
                                      }}
                                    >
                                      {presenceText}
                                    </span>
                                  )}
                                  {presenceText && friend.phone && (
                                    <span style={{ color: "var(--text-secondary)" }}>·</span>
                                  )}
                                  {friend.phone && (
                                    <span
                                      className="truncate tabular-nums"
                                      style={{ color: "var(--text-secondary)" }}
                                    >
                                      {friend.phone}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  title={t("viewProfileBtn")}
                                  aria-label={t("viewProfileBtn")}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenProfile(friend.uid);
                                  }}
                                  className="hover-menu flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                                  style={{
                                    background: "var(--bg-sidebar)",
                                    border: "1px solid var(--border-subtle)",
                                    color: "var(--text-secondary)",
                                  }}
                                >
                                  <User className="h-3.5 w-3.5" />
                                  <span className="hidden lg:inline">{copy.profileAction}</span>
                                </button>
                                <button
                                  type="button"
                                  title={t("startChatBtn")}
                                  aria-label={t("startChatBtn")}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenChatWithUser(
                                      friend.uid,
                                      displayName,
                                      friend.avatar || "",
                                    );
                                  }}
                                  className="tf-btn flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                                >
                                  <MessageSquare className="h-3.5 w-3.5" />
                                  <span className="hidden sm:inline">{copy.messageAction}</span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== TAB 2: GROUPS & COMMUNITIES ==================== */}
        {activeTab === "groups" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Toolbar */}
            <div
              className="flex shrink-0 flex-wrap items-center gap-2 px-5 py-3"
              style={{ borderBottom: "1px solid var(--border-subtle)" }}
            >
              <div
                className="flex min-w-[200px] flex-1 items-center gap-2 rounded-xl px-3 py-1.5"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                <input
                  type="text"
                  value={groupQuery}
                  onChange={(e) => setGroupQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingEvent(e)) return;
                    if (e.key === "Escape" && groupQuery) {
                      e.preventDefault();
                      setGroupQuery("");
                    }
                  }}
                  placeholder={copy.searchGroupsPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:opacity-65"
                  style={{ color: "var(--text-primary)" }}
                />
                {groupQuery && (
                  <button
                    type="button"
                    onClick={() => setGroupQuery("")}
                    title={copy.clearSearch}
                    className="rounded p-0.5 opacity-70 hover:opacity-100"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div
                className="flex items-center rounded-xl p-0.5"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                {(
                  [
                    { id: "recent", label: copy.sortRecentLabel },
                    { id: "name_asc", label: copy.sortAscLabel },
                    { id: "name_desc", label: copy.sortDescLabel },
                  ] as const
                ).map((opt) => {
                  const active = groupSortBy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setGroupSortBy(opt.id)}
                      className="rounded-lg px-2.5 py-1 text-xs font-medium transition"
                      style={{
                        background: active ? "var(--accent-soft)" : "transparent",
                        color: active ? "var(--accent)" : "var(--text-secondary)",
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              className="flex shrink-0 items-center justify-between px-5 py-2 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              <span>{copy.groupsCount(filteredGroups.length)}</span>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              {filteredGroups.length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center gap-2.5 py-16 text-center text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Users className="h-9 w-9 opacity-35" />
                  <p>{groupQuery.trim() ? copy.emptyGroupsSearch : copy.emptyGroups}</p>
                  {!groupQuery.trim() && (
                    <button
                      type="button"
                      onClick={onOpenCreateGroup}
                      className="tf-btn mt-1 flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{copy.createGroupTitle}</span>
                    </button>
                  )}
                </div>
              ) : (
                <div
                  className="divide-y overflow-hidden rounded-2xl"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {filteredGroups.map((group) => {
                    const { primary, secondary } = formatDisplayNameWithOriginal(
                      group.title || group.id,
                      group.alias,
                      group.original_name,
                    );
                    const timeLabel = group.last_ts > 0 ? formatThreadTime(group.last_ts, lang) : "";
                    return (
                      <button
                        key={group.id}
                        type="button"
                        onClick={() => onOpenThread(group.id)}
                        className="hover-menu flex w-full items-center gap-3 px-3.5 py-3 text-left transition"
                        style={{ borderColor: "var(--border-subtle)" }}
                      >
                        <ThreadAvatar
                          avatar={group.avatar || ""}
                          title={primary || group.id}
                          kind="group"
                          size="md"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[14px] font-semibold">
                              {primary || group.id}
                            </span>
                            {secondary && (
                              <span
                                className="truncate text-xs font-normal"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                ({secondary})
                              </span>
                            )}
                            {group.is_pinned && (
                              <Pin
                                className="h-3 w-3 shrink-0"
                                style={{ color: "var(--accent)" }}
                              />
                            )}
                            {group.is_muted && (
                              <VolumeX
                                className="h-3 w-3 shrink-0"
                                style={{ color: "var(--text-secondary)" }}
                              />
                            )}
                          </div>
                          {group.last_preview && (
                            <p
                              className="mt-0.5 truncate text-xs"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {formatTezaAppPreview(group.last_preview)}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          {timeLabel && (
                            <span
                              className="text-[11px] tabular-nums"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {timeLabel}
                            </span>
                          )}
                          {group.unread_count > 0 && (
                            <span
                              className="rounded-full px-1.5 py-0.5 text-[10.5px] font-bold leading-none"
                              style={{
                                background: "var(--accent)",
                                color: "var(--text-on-accent)",
                              }}
                            >
                              {group.unread_count > 99 ? "99+" : group.unread_count}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== TAB 3: FRIEND REQUESTS ==================== */}
        {activeTab === "friend_requests" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div
              className="grid shrink-0 grid-cols-2 gap-2 px-5 py-3"
              style={{ borderBottom: "1px solid var(--border-subtle)" }}
            >
              <button
                type="button"
                onClick={() => setReqSubTab("received")}
                className="flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-[13px] font-semibold transition"
                style={{
                  background: reqSubTab === "received" ? "var(--accent-soft)" : "var(--bg-surface)",
                  color: reqSubTab === "received" ? "var(--accent)" : "var(--text-secondary)",
                  border:
                    reqSubTab === "received"
                      ? "1px solid var(--accent)"
                      : "1px solid var(--border-subtle)",
                }}
              >
                <span>{t("friendRequestsReceivedTab")}</span>
                <span
                  className="rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none"
                  style={{
                    background: reqSubTab === "received" ? "var(--accent)" : "var(--bg-hover)",
                    color:
                      reqSubTab === "received"
                        ? "var(--text-on-accent)"
                        : "var(--text-secondary)",
                  }}
                >
                  {displayedFriendReqBadge}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setReqSubTab("sent")}
                className="flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-[13px] font-semibold transition"
                style={{
                  background: reqSubTab === "sent" ? "var(--accent-soft)" : "var(--bg-surface)",
                  color: reqSubTab === "sent" ? "var(--accent)" : "var(--text-secondary)",
                  border:
                    reqSubTab === "sent"
                      ? "1px solid var(--accent)"
                      : "1px solid var(--border-subtle)",
                }}
              >
                <span>{t("friendRequestsSentTab")}</span>
                <span
                  className="rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none"
                  style={{
                    background: reqSubTab === "sent" ? "var(--accent)" : "var(--bg-hover)",
                    color:
                      reqSubTab === "sent" ? "var(--text-on-accent)" : "var(--text-secondary)",
                  }}
                >
                  {sentRequests.length}
                </span>
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              {requestsLoading && !requestsLoaded ? (
                <div
                  className="flex items-center justify-center gap-2 py-16 text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                  <span>{copy.loading}</span>
                </div>
              ) : requestsError && receivedRequests.length === 0 && sentRequests.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
                  <ShieldAlert className="h-8 w-8" style={{ color: "var(--danger-text)" }} />
                  <p className="max-w-md text-xs" style={{ color: "var(--danger-text)" }}>
                    {requestsError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadFriendRequests()}
                    className="tf-btn rounded-xl px-4 py-1.5 text-xs font-semibold"
                  >
                    {copy.retry}
                  </button>
                </div>
              ) : (reqSubTab === "received" ? receivedRequests : sentRequests).length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center gap-2.5 py-16 text-center text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <UserPlus className="h-9 w-9 opacity-35" />
                  <p>
                    {reqSubTab === "received"
                      ? t("friendRequestsEmptyReceived")
                      : t("friendRequestsEmptySent")}
                  </p>
                  <button
                    type="button"
                    onClick={onOpenFindUser}
                    className="tf-btn mt-1 flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    <span>{copy.addFriendTitle}</span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {(reqSubTab === "received" ? receivedRequests : sentRequests).map((item) => {
                    const name =
                      item.display_name?.trim() || item.account_name?.trim() || item.user_id;
                    const timeText =
                      item.created_ts > 0 ? formatThreadTime(item.created_ts, lang) : "";
                    const anyBusy = Boolean(busyRequestKey);
                    const isAccepting = busyRequestKey === `accept:${item.user_id}`;
                    const isRejecting = busyRequestKey === `reject:${item.user_id}`;
                    const isUndoing = busyRequestKey === `undo:${item.user_id}`;

                    return (
                      <div
                        key={`${reqSubTab}-${item.user_id}`}
                        className="flex flex-col justify-between rounded-2xl p-4"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-start gap-3">
                          <button
                            type="button"
                            onClick={() => onOpenProfile(item.user_id)}
                            title={t("viewProfileBtn")}
                            className="shrink-0 rounded-full transition hover:opacity-90"
                          >
                            <ThreadAvatar
                              avatar={item.avatar || ""}
                              title={name}
                              kind="direct"
                              size="md"
                            />
                          </button>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => onOpenProfile(item.user_id)}
                                className="min-w-0 truncate text-left text-[14px] font-semibold hover:underline"
                              >
                                {name}
                              </button>
                              {timeText && (
                                <span
                                  className="shrink-0 text-[11px]"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  {timeText}
                                </span>
                              )}
                            </div>

                            {item.message?.trim() && (
                              <p
                                className="selectable-text wrap-anywhere mt-1.5 rounded-xl px-2.5 py-1.5 text-xs"
                                style={{
                                  background: "var(--bg-sidebar)",
                                  color: "var(--text-secondary)",
                                }}
                              >
                                {item.message.trim()}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          {reqSubTab === "received" ? (
                            <>
                              <button
                                type="button"
                                disabled={anyBusy}
                                onClick={() => void handleAcceptFriendRequest(item)}
                                className="tf-btn flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                              >
                                {isAccepting ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Check className="h-3.5 w-3.5" />
                                )}
                                <span>{t("friendRequestAcceptBtn")}</span>
                              </button>
                              <button
                                type="button"
                                disabled={anyBusy}
                                onClick={() => void handleRejectFriendRequest(item)}
                                className="hover-menu flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition disabled:opacity-50"
                                style={{
                                  background: "var(--bg-sidebar)",
                                  border: "1px solid var(--border-subtle)",
                                  color: "var(--danger-text)",
                                }}
                              >
                                {isRejecting ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <X className="h-3.5 w-3.5" />
                                )}
                                <span>{t("friendRequestRejectBtn")}</span>
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={anyBusy}
                              onClick={() => void handleUndoFriendRequest(item)}
                              className="hover-menu flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition disabled:opacity-50"
                              style={{
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--border-subtle)",
                                color: "var(--text-primary)",
                              }}
                            >
                              {isUndoing ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Undo2 className="h-3.5 w-3.5" />
                              )}
                              <span>{t("friendRequestUndoBtn")}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => onOpenChatWithUser(item.user_id, name, item.avatar || "")}
                            className="hover-menu ml-auto flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium transition"
                            style={{
                              background: "var(--bg-sidebar)",
                              border: "1px solid var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            <span>{copy.messageAction}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== TAB 4: GROUP INVITATIONS ==================== */}
        {activeTab === "group_invites" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div
              className="flex shrink-0 items-center justify-between px-5 py-2.5 text-xs"
              style={{
                borderBottom: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <span>{copy.invitesCount(groupInvitesTotal)}</span>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              {groupInvitesLoading && !groupInvitesLoaded ? (
                <div
                  className="flex items-center justify-center gap-2 py-16 text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                  <span>{copy.loading}</span>
                </div>
              ) : groupInvitesError && groupInvites.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
                  <ShieldAlert className="h-8 w-8" style={{ color: "var(--danger-text)" }} />
                  <p className="max-w-md text-xs" style={{ color: "var(--danger-text)" }}>
                    {groupInvitesError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadGroupInvites(false, 0, null)}
                    className="tf-btn rounded-xl px-4 py-1.5 text-xs font-semibold"
                  >
                    {copy.retry}
                  </button>
                </div>
              ) : groupInvites.length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center gap-2.5 py-16 text-center text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Inbox className="h-9 w-9 opacity-35" />
                  <p>{copy.emptyGroupInvites}</p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {groupInvites.map((invite) => {
                      const groupName = invite.name?.trim() || invite.group_id;
                      const isAccepting =
                        busyInviteAction?.groupId === invite.group_id &&
                        busyInviteAction.kind === "accept";
                      const isRejecting =
                        busyInviteAction?.groupId === invite.group_id &&
                        busyInviteAction.kind === "reject";
                      const anyBusy = Boolean(busyInviteAction);
                      const blockChecked = Boolean(blockOnRejectByGroup[invite.group_id]);

                      return (
                        <div
                          key={invite.group_id}
                          className="flex flex-col justify-between rounded-2xl p-4"
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <div className="flex items-start gap-3">
                            <ThreadAvatar
                              avatar={invite.avatar || ""}
                              title={groupName}
                              kind="group"
                              size="md"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="min-w-0 truncate text-[14.5px] font-semibold">
                                  {groupName}
                                </h3>
                                {invite.is_pending_review && (
                                  <span
                                    title={copy.pendingReviewTooltip}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                                    style={{
                                      background: "rgba(251, 191, 36, 0.16)",
                                      color: "var(--status-warn-text)",
                                    }}
                                  >
                                    <Clock className="h-3 w-3" />
                                    <span>{copy.pendingReviewBadge}</span>
                                  </span>
                                )}
                              </div>

                              <div
                                className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {invite.total_members > 0 && (
                                  <span>{copy.membersCount(invite.total_members)}</span>
                                )}
                                {invite.inviter_name?.trim() && (
                                  <>
                                    {invite.total_members > 0 && <span>·</span>}
                                    {invite.inviter_id ? (
                                      <button
                                        type="button"
                                        onClick={() => onOpenProfile(invite.inviter_id)}
                                        className="truncate hover:underline"
                                        style={{ color: "var(--text-secondary)" }}
                                      >
                                        {copy.invitedBy(invite.inviter_name.trim())}
                                      </button>
                                    ) : (
                                      <span className="truncate">
                                        {copy.invitedBy(invite.inviter_name.trim())}
                                      </span>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div
                            className="mt-3.5 space-y-2.5 pt-3"
                            style={{ borderTop: "1px solid var(--border-subtle)" }}
                          >
                            <label
                              className="flex cursor-pointer items-center gap-2 text-xs select-none"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <input
                                type="checkbox"
                                checked={blockChecked}
                                disabled={anyBusy}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setBlockOnRejectByGroup((prev) => ({
                                    ...prev,
                                    [invite.group_id]: checked,
                                  }));
                                }}
                                className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                              />
                              <span>{copy.blockGroupInviteLabel}</span>
                            </label>

                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={anyBusy || invite.is_pending_review}
                                title={
                                  invite.is_pending_review
                                    ? copy.pendingReviewTooltip
                                    : copy.joinGroupBtn
                                }
                                onClick={() => void handleAcceptGroupInvite(invite)}
                                className="tf-btn flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                {isAccepting ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Check className="h-3.5 w-3.5" />
                                )}
                                <span>{copy.joinGroupBtn}</span>
                              </button>

                              <button
                                type="button"
                                disabled={anyBusy}
                                onClick={() => void handleRejectGroupInvite(invite)}
                                className="hover-menu flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
                                style={{
                                  background: "var(--bg-sidebar)",
                                  border: "1px solid var(--border-subtle)",
                                  color: "var(--danger-text)",
                                }}
                              >
                                {isRejecting ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <X className="h-3.5 w-3.5" />
                                )}
                                <span>{copy.declineInviteBtn}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {groupInvitesHasMore && (
                    <div className="flex justify-center pt-1">
                      <button
                        type="button"
                        disabled={groupInvitesLoadingMore}
                        onClick={() =>
                          void loadGroupInvites(true, groupInvitesPage + 1, groupInvitesLastId)
                        }
                        className="hover-menu flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition disabled:opacity-50"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {groupInvitesLoadingMore && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        )}
                        <span>{copy.loadMore}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== TAB 5: BLOCKED USERS ==================== */}
        {activeTab === "blocked" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {blockedUsers.length > 0 && (
              <div
                className="flex shrink-0 items-center gap-2 px-5 py-3"
                style={{ borderBottom: "1px solid var(--border-subtle)" }}
              >
                <div
                  className="flex flex-1 items-center gap-2 rounded-xl px-3 py-1.5"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <Search
                    className="h-4 w-4 shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  />
                  <input
                    type="text"
                    value={blockedQuery}
                    onChange={(e) => setBlockedQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingEvent(e)) return;
                      if (e.key === "Escape" && blockedQuery) {
                        e.preventDefault();
                        setBlockedQuery("");
                      }
                    }}
                    placeholder={copy.searchBlockedPlaceholder}
                    className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:opacity-65"
                    style={{ color: "var(--text-primary)" }}
                  />
                  {blockedQuery && (
                    <button
                      type="button"
                      onClick={() => setBlockedQuery("")}
                      title={copy.clearSearch}
                      className="rounded p-0.5 opacity-70 hover:opacity-100"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div
              className="flex shrink-0 items-center justify-between px-5 py-2 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              <span>{copy.blockedCount(filteredBlockedUsers.length)}</span>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              {blockedLoading && !blockedLoaded ? (
                <div
                  className="flex items-center justify-center gap-2 py-16 text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                  <span>{copy.loading}</span>
                </div>
              ) : blockedError && blockedUsers.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
                  <ShieldAlert className="h-8 w-8" style={{ color: "var(--danger-text)" }} />
                  <p className="max-w-md text-xs" style={{ color: "var(--danger-text)" }}>
                    {blockedError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadBlockedUsers()}
                    className="tf-btn rounded-xl px-4 py-1.5 text-xs font-semibold"
                  >
                    {copy.retry}
                  </button>
                </div>
              ) : filteredBlockedUsers.length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center gap-2.5 py-16 text-center text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Ban className="h-9 w-9 opacity-35" />
                  <p>{blockedQuery.trim() ? copy.emptyBlockedSearch : copy.emptyBlocked}</p>
                </div>
              ) : (
                <div
                  className="divide-y overflow-hidden rounded-2xl"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {filteredBlockedUsers.map((user) => {
                    const name = user.display_name?.trim() || user.uid;
                    const isUnblocking = unblockingUid === user.uid;
                    return (
                      <div
                        key={user.uid}
                        className="flex items-center gap-3 px-3.5 py-2.5"
                        style={{ borderColor: "var(--border-subtle)" }}
                      >
                        <button
                          type="button"
                          onClick={() => onOpenProfile(user.uid)}
                          className="shrink-0 rounded-full transition hover:opacity-90"
                          title={t("viewProfileBtn")}
                        >
                          <ThreadAvatar
                            avatar={user.avatar || ""}
                            title={name}
                            kind="direct"
                            size="md"
                          />
                        </button>

                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => onOpenProfile(user.uid)}
                            className="block max-w-full truncate text-left text-[14px] font-semibold hover:underline"
                          >
                            {name}
                          </button>
                          {name !== user.uid && (
                            <p
                              className="truncate text-[11.5px] tabular-nums"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {user.uid}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={Boolean(unblockingUid)}
                          onClick={() => void handleUnblockUser(user)}
                          className="hover-menu flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        >
                          {isUnblocking ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Undo2 className="h-3.5 w-3.5" />
                          )}
                          <span>{copy.unblockBtn}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default ContactsView;
