import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BarChart3,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  NotebookPen,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Repeat,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n, type UiLanguage } from "../i18n";
import type {
  BoardTopicItemDto,
  MessageDto,
  PollDto,
  ThreadKind,
  ThreadMemberDto,
} from "../types";
import { formatReminderCountdown, parsePollPayload } from "../utils/richMessage";
import { isImeComposingEvent } from "../utils/searchNormalize";

export interface GroupBoardPanelProps {
  threadId: string;
  threadKind: ThreadKind;
  isLocked?: boolean;
  currentUserId?: string;
  canCreateNote?: boolean;
  canCreatePoll?: boolean;
  members?: ThreadMemberDto[];
  threadMessages?: MessageDto[];
  refreshSignal?: number;
  defaultOpen?: boolean;
  onOpenCreateReminder?: () => void;
  onOpenCreatePoll?: () => void;
  onJumpToMsg?: (msgId: string) => void;
  onOpenProfile?: (uid: string) => void;
}

type BoardSubTab = "notes" | "reminders" | "polls";

interface BoardCopy {
  groupBoardTitle: string;
  oneOnOneRemindersTitle: string;
  tabNotes: string;
  tabReminders: string;
  tabPolls: string;
  refreshAria: string;
  loading: string;
  createNoteBtn: string;
  notePlaceholder: string;
  pinNoteLabel: string;
  saveBtn: string;
  cancelBtn: string;
  emptyNotes: string;
  createReminderBtn: string;
  emptyReminders: string;
  createPollBtn: string;
  emptyPolls: string;
  jumpToMessageBtn: string;
  editBtn: string;
  deleteBtn: string;
  confirmDeletePrompt: string;
  confirmDeleteBtn: string;
  pinnedBadge: string;
  pinItemBadge: string;
  loadMoreBtn: string;
  cannotEditPinnedMedia: string;
  pinnedPhotoFallback: string;
  pinnedVideoFallback: string;
  pinnedFileFallback: string;
  pinnedVoiceFallback: string;
  pinnedLinkFallback: string;
  pinnedMessageFallback: string;
  rsvpAcceptBtn: string;
  rsvpRejectBtn: string;
  rsvpAcceptedCount: (n: number) => string;
  rsvpRejectedCount: (n: number) => string;
  rsvpHideParticipants: string;
  rsvpShowParticipants: string;
  rsvpAcceptedHeading: string;
  rsvpRejectedHeading: string;
  rsvpNobodyYet: string;
  repeatOnce: string;
  repeatDaily: string;
  repeatWeekly: string;
  repeatMonthly: string;
  repeatYearly: string;
  pollClosed: string;
  pollVotesCount: (n: number) => string;
  youLabel: string;
  emptyTitleError: string;
  invalidTimeError: string;
  loadError: string;
  actionError: string;
}

const COPY_BY_LANG: Record<UiLanguage, BoardCopy> = {
  vi: {
    groupBoardTitle: "Bảng tin nhóm",
    oneOnOneRemindersTitle: "Nhắc hẹn (1-1)",
    tabNotes: "Ghi chú",
    tabReminders: "Nhắc hẹn",
    tabPolls: "Bình chọn",
    refreshAria: "Làm mới bảng tin",
    loading: "Đang tải bảng tin...",
    createNoteBtn: "Tạo ghi chú",
    notePlaceholder: "Nhập nội dung ghi chú...",
    pinNoteLabel: "Ghim lên đầu nhóm",
    saveBtn: "Lưu",
    cancelBtn: "Hủy",
    emptyNotes: "Chưa có ghi chú nào trong nhóm.",
    createReminderBtn: "Tạo nhắc hẹn",
    emptyReminders: "Chưa có nhắc hẹn nào.",
    createPollBtn: "Tạo bình chọn",
    emptyPolls: "Chưa có bình chọn nào trong cuộc trò chuyện.",
    jumpToMessageBtn: "Xem tin nhắn",
    editBtn: "Sửa",
    deleteBtn: "Xóa",
    confirmDeletePrompt: "Xóa mục này khỏi bảng tin?",
    confirmDeleteBtn: "Xóa",
    pinnedBadge: "Đã ghim",
    pinItemBadge: "Tin ghim",
    loadMoreBtn: "Tải thêm",
    cannotEditPinnedMedia: "Không thể sửa nội dung tin ghim không phải văn bản",
    pinnedPhotoFallback: "🖼️ Ảnh đã ghim",
    pinnedVideoFallback: "🎬 Video đã ghim",
    pinnedFileFallback: "📎 Tệp đã ghim",
    pinnedVoiceFallback: "🎤 Tin nhắn thoại đã ghim",
    pinnedLinkFallback: "🔗 Liên kết đã ghim",
    pinnedMessageFallback: "Tin nhắn đã ghim",
    rsvpAcceptBtn: "Tham gia",
    rsvpRejectBtn: "Từ chối",
    rsvpAcceptedCount: (n) => `${n} tham gia`,
    rsvpRejectedCount: (n) => `${n} từ chối`,
    rsvpHideParticipants: "Ẩn danh sách",
    rsvpShowParticipants: "Xem phản hồi",
    rsvpAcceptedHeading: "Tham gia",
    rsvpRejectedHeading: "Từ chối",
    rsvpNobodyYet: "Chưa có phản hồi nào.",
    repeatOnce: "Không lặp",
    repeatDaily: "Hằng ngày",
    repeatWeekly: "Hằng tuần",
    repeatMonthly: "Hằng tháng",
    repeatYearly: "Hằng năm",
    pollClosed: "Đã kết thúc",
    pollVotesCount: (n) => `${n} lượt chọn`,
    youLabel: "Bạn",
    emptyTitleError: "Vui lòng nhập nội dung.",
    invalidTimeError: "Thời gian nhắc hẹn không hợp lệ.",
    loadError: "Không thể tải bảng tin.",
    actionError: "Không thể thực hiện thao tác.",
  },
  en: {
    groupBoardTitle: "Group Board",
    oneOnOneRemindersTitle: "Reminders (1-1)",
    tabNotes: "Notes",
    tabReminders: "Reminders",
    tabPolls: "Polls",
    refreshAria: "Refresh board",
    loading: "Loading board...",
    createNoteBtn: "New note",
    notePlaceholder: "Write a group note...",
    pinNoteLabel: "Pin to top",
    saveBtn: "Save",
    cancelBtn: "Cancel",
    emptyNotes: "No notes in this group yet.",
    createReminderBtn: "New reminder",
    emptyReminders: "No reminders yet.",
    createPollBtn: "New poll",
    emptyPolls: "No polls found in this conversation.",
    jumpToMessageBtn: "Jump to message",
    editBtn: "Edit",
    deleteBtn: "Delete",
    confirmDeletePrompt: "Remove this item from board?",
    confirmDeleteBtn: "Delete",
    pinnedBadge: "Pinned",
    pinItemBadge: "Pinned msg",
    loadMoreBtn: "Load more",
    cannotEditPinnedMedia: "Pinned media items cannot be edited as text",
    pinnedPhotoFallback: "🖼️ Pinned photo",
    pinnedVideoFallback: "🎬 Pinned video",
    pinnedFileFallback: "📎 Pinned file",
    pinnedVoiceFallback: "🎤 Pinned voice message",
    pinnedLinkFallback: "🔗 Pinned link",
    pinnedMessageFallback: "Pinned message",
    rsvpAcceptBtn: "Join",
    rsvpRejectBtn: "Decline",
    rsvpAcceptedCount: (n) => `${n} going`,
    rsvpRejectedCount: (n) => `${n} declined`,
    rsvpHideParticipants: "Hide list",
    rsvpShowParticipants: "Responses",
    rsvpAcceptedHeading: "Going",
    rsvpRejectedHeading: "Declined",
    rsvpNobodyYet: "No responses yet.",
    repeatOnce: "Once",
    repeatDaily: "Daily",
    repeatWeekly: "Weekly",
    repeatMonthly: "Monthly",
    repeatYearly: "Yearly",
    pollClosed: "Closed",
    pollVotesCount: (n) => `${n} votes`,
    youLabel: "You",
    emptyTitleError: "Please enter content.",
    invalidTimeError: "Invalid reminder date/time.",
    loadError: "Failed to load board.",
    actionError: "Action failed.",
  },
  ko: {
    groupBoardTitle: "그룹 게시판",
    oneOnOneRemindersTitle: "알림 (1:1)",
    tabNotes: "메모",
    tabReminders: "알림",
    tabPolls: "투표",
    refreshAria: "게시판 새로고침",
    loading: "게시판 불러오는 중...",
    createNoteBtn: "메모 작성",
    notePlaceholder: "그룹 메모 내용을 입력하세요...",
    pinNoteLabel: "상단에 고정",
    saveBtn: "저장",
    cancelBtn: "취소",
    emptyNotes: "아직 그룹 메모가 없습니다.",
    createReminderBtn: "알림 만들기",
    emptyReminders: "등록된 알림이 없습니다.",
    createPollBtn: "투표 만들기",
    emptyPolls: "대화에서 투표를 찾을 수 없습니다.",
    jumpToMessageBtn: "메시지로 이동",
    editBtn: "수정",
    deleteBtn: "삭제",
    confirmDeletePrompt: "이 항목을 삭제할까요?",
    confirmDeleteBtn: "삭제",
    pinnedBadge: "고정됨",
    pinItemBadge: "고정 메시지",
    loadMoreBtn: "더 불러오기",
    cannotEditPinnedMedia: "텍스트가 아닌 고정 항목은 수정할 수 없습니다",
    pinnedPhotoFallback: "🖼️ 고정된 사진",
    pinnedVideoFallback: "🎬 고정된 동영상",
    pinnedFileFallback: "📎 고정된 파일",
    pinnedVoiceFallback: "🎤 고정된 음성 메시지",
    pinnedLinkFallback: "🔗 고정된 링크",
    pinnedMessageFallback: "고정된 메시지",
    rsvpAcceptBtn: "참석",
    rsvpRejectBtn: "불참",
    rsvpAcceptedCount: (n) => `참석 ${n}`,
    rsvpRejectedCount: (n) => `불참 ${n}`,
    rsvpHideParticipants: "목록 접기",
    rsvpShowParticipants: "응답 보기",
    rsvpAcceptedHeading: "참석",
    rsvpRejectedHeading: "불참",
    rsvpNobodyYet: "아직 응답이 없습니다.",
    repeatOnce: "반복 안 함",
    repeatDaily: "매일",
    repeatWeekly: "매주",
    repeatMonthly: "매월",
    repeatYearly: "매년",
    pollClosed: "종료됨",
    pollVotesCount: (n) => `${n}표`,
    youLabel: "나",
    emptyTitleError: "내용을 입력해 주세요.",
    invalidTimeError: "유효하지 않은 알림 시간입니다.",
    loadError: "게시판을 불러오지 못했습니다.",
    actionError: "작업을 완료하지 못했습니다.",
  },
};

function cleanErrText(err: unknown, fallback: string): string {
  const s = String(err).replace(/^Error:\s*/i, "").trim();
  return s || fallback;
}

function toDatetimeLocalValue(ms: number): string {
  const safeMs = ms > 0 ? (ms < 1e12 ? ms * 1000 : ms) : Date.now() + 30 * 60_000;
  const d = new Date(safeMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function normalizeTsMs(ts: number): number {
  if (!ts || ts <= 0) return 0;
  return ts < 1e12 ? ts * 1000 : ts;
}

function normalizeUid(uid: string | undefined | null): string {
  if (!uid) return "";
  const trimmed = uid.trim();
  const match = /^(\d+)_\d+$/.exec(trimmed);
  return match ? match[1] : trimmed;
}

const PHOTO_EMOJI_SET = new Set(["🌄", "🖼️", "🖼", "📷", "📸", "🌅"]);
const VIDEO_EMOJI_SET = new Set(["🎬", "🎥", "📹", "🎞️", "🎞"]);
const FILE_EMOJI_SET = new Set(["📎", "📄", "📁", "🗂️", "🗂"]);
const VOICE_EMOJI_SET = new Set(["🎤", "🎙️", "🎙", "🔊", "🎵"]);
const LINK_EMOJI_SET = new Set(["🔗", "🌐"]);

function formatBoardNoteDisplay(
  note: BoardTopicItemDto,
  copy: BoardCopy,
): { text: string; isFallback: boolean } {
  const rawTitle = (note.title || "").trim();
  const emoji = (note.emoji || "").trim();
  if (rawTitle) {
    if (emoji && !rawTitle.startsWith(emoji)) {
      return { text: `${emoji} ${rawTitle}`, isFallback: false };
    }
    return { text: rawTitle, isFallback: false };
  }

  const rawExtra = (note.extra || "").trim();
  let parsedExtra: Record<string, unknown> | null = null;
  if (rawExtra.startsWith("{") && rawExtra.endsWith("}")) {
    try {
      const obj = JSON.parse(rawExtra) as unknown;
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsedExtra = obj as Record<string, unknown>;
      }
    } catch {
      parsedExtra = null;
    }
  }

  if (parsedExtra) {
    for (const key of ["title", "msg", "text", "content", "caption"]) {
      const val = parsedExtra[key];
      if (typeof val === "string" && val.trim()) {
        const clean = val.trim();
        return {
          text: emoji && !clean.startsWith(emoji) ? `${emoji} ${clean}` : clean,
          isFallback: false,
        };
      }
    }
  }

  const extraLower = rawExtra.toLowerCase();
  if (
    PHOTO_EMOJI_SET.has(emoji) ||
    (!extraLower.includes("video") &&
      (extraLower.includes("photo") ||
        extraLower.includes("image") ||
        extraLower.includes("oriurl") ||
        extraLower.includes("hdurl")))
  ) {
    return { text: copy.pinnedPhotoFallback, isFallback: true };
  }
  if (VIDEO_EMOJI_SET.has(emoji) || extraLower.includes("video")) {
    return { text: copy.pinnedVideoFallback, isFallback: true };
  }
  if (FILE_EMOJI_SET.has(emoji) || extraLower.includes("file")) {
    const fileName =
      typeof parsedExtra?.fileName === "string"
        ? parsedExtra.fileName.trim()
        : typeof parsedExtra?.filename === "string"
          ? parsedExtra.filename.trim()
          : "";
    return {
      text: fileName ? `📎 ${fileName}` : copy.pinnedFileFallback,
      isFallback: true,
    };
  }
  if (VOICE_EMOJI_SET.has(emoji) || extraLower.includes("voice") || extraLower.includes("audio")) {
    return { text: copy.pinnedVoiceFallback, isFallback: true };
  }
  if (
    LINK_EMOJI_SET.has(emoji) ||
    extraLower.includes("href") ||
    extraLower.includes("http://") ||
    extraLower.includes("https://")
  ) {
    return { text: copy.pinnedLinkFallback, isFallback: true };
  }
  return {
    text: emoji ? `${emoji} ${copy.pinnedMessageFallback}` : copy.pinnedMessageFallback,
    isFallback: true,
  };
}

interface MergedPollRow {
  key: string;
  pollId: number;
  question: string;
  closed: boolean;
  totalVotes: number | null;
  msgId: string | null;
  createTime: number;
}

export function GroupBoardPanel({
  threadId,
  threadKind,
  isLocked = false,
  currentUserId = "",
  canCreateNote = true,
  canCreatePoll = true,
  members = [],
  threadMessages = [],
  refreshSignal = 0,
  defaultOpen = false,
  onOpenCreateReminder,
  onOpenCreatePoll,
  onJumpToMsg,
  onOpenProfile,
}: GroupBoardPanelProps) {
  const { lang } = useI18n();
  const copy = COPY_BY_LANG[lang] ?? COPY_BY_LANG.vi;
  const locale = lang === "en" ? "en-US" : lang === "ko" ? "ko-KR" : "vi-VN";
  const isGroup = threadKind === "group";

  const [sectionOpen, setSectionOpen] = useState(defaultOpen);
  const [subTab, setSubTab] = useState<BoardSubTab>(() => (isGroup ? "notes" : "reminders"));
  const [items, setItems] = useState<BoardTopicItemDto[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [lastId, setLastId] = useState("");
  const [lastType, setLastType] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Create Note state
  const [createNoteOpen, setCreateNoteOpen] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState("");
  const [newNotePin, setNewNotePin] = useState(false);
  const [savingNewNote, setSavingNewNote] = useState(false);

  // Edit Note state
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editNoteTitle, setEditNoteTitle] = useState("");
  const [editNotePin, setEditNotePin] = useState(false);
  const [savingEditNote, setSavingEditNote] = useState(false);

  // Edit Reminder state
  const [editingRemId, setEditingRemId] = useState<string | null>(null);
  const [editRemTitle, setEditRemTitle] = useState("");
  const [editRemTimeStr, setEditRemTimeStr] = useState("");
  const [editRemRepeat, setEditRemRepeat] = useState<number>(0);
  const [savingEditRem, setSavingEditRem] = useState(false);

  // Delete confirmation state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // RSVP state
  const [rsvpBusyId, setRsvpBusyId] = useState<string | null>(null);
  const [expandedRsvpId, setExpandedRsvpId] = useState<string | null>(null);
  const [rsvpLoadingId, setRsvpLoadingId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const activeThreadRef = useRef(threadId);
  activeThreadRef.current = threadId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const memberNameByUid = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members) {
      const uid = normalizeUid(m.id);
      if (uid && m.name?.trim()) {
        map.set(uid, m.name.trim());
      }
      if (m.id && m.name?.trim()) {
        map.set(m.id, m.name.trim());
      }
    }
    return map;
  }, [members]);

  const cleanMeUid = normalizeUid(currentUserId);

  const resolveMemberLabel = useCallback(
    (uid: string): string => {
      const clean = normalizeUid(uid);
      if (clean && cleanMeUid && clean === cleanMeUid) {
        return copy.youLabel;
      }
      return memberNameByUid.get(clean) || memberNameByUid.get(uid) || uid;
    },
    [cleanMeUid, copy.youLabel, memberNameByUid],
  );

  const loadBoard = useCallback(async () => {
    if (!threadId || threadKind === "cloud") return;
    const targetTid = threadId;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    try {
      const res = await bridge.boardList({
        threadId: targetTid,
        isGroup: threadKind === "group",
        boardType: 0,
        page: 1,
      });
      if (!mountedRef.current || seq !== loadSeqRef.current || activeThreadRef.current !== targetTid) {
        return;
      }
      setItems(Array.isArray(res?.items) ? res.items : []);
      setPage(1);
      setHasMore(Boolean(res?.has_more));
      setLastId(typeof res?.last_id === "string" ? res.last_id : "");
      setLastType(typeof res?.last_type === "number" ? res.last_type : 0);
      setLoaded(true);
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current || activeThreadRef.current !== targetTid) {
        return;
      }
      setError(cleanErrText(err, copy.loadError));
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current && activeThreadRef.current === targetTid) {
        setLoading(false);
      }
    }
  }, [threadId, threadKind, copy.loadError]);

  const loadMoreBoard = useCallback(async () => {
    if (!threadId || threadKind === "cloud" || loading || loadingMore || !hasMore) return;
    const targetTid = threadId;
    const seq = loadSeqRef.current;
    const nextPage = page + 1;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await bridge.boardList({
        threadId: targetTid,
        isGroup: threadKind === "group",
        boardType: 0,
        page: nextPage,
        ...(lastId ? { lastId, lastType } : {}),
      });
      if (!mountedRef.current || seq !== loadSeqRef.current || activeThreadRef.current !== targetTid) {
        return;
      }
      const incoming = Array.isArray(res?.items) ? res.items : [];
      setItems((prev) => {
        const seen = new Set(prev.map((it) => it.id));
        const extra = incoming.filter((it) => !seen.has(it.id));
        return extra.length > 0 ? [...prev, ...extra] : prev;
      });
      setPage(nextPage);
      setHasMore(Boolean(res?.has_more) && incoming.length > 0);
      setLastId(typeof res?.last_id === "string" ? res.last_id : "");
      setLastType(typeof res?.last_type === "number" ? res.last_type : 0);
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current || activeThreadRef.current !== targetTid) {
        return;
      }
      setError(cleanErrText(err, copy.loadError));
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current && activeThreadRef.current === targetTid) {
        setLoadingMore(false);
      }
    }
  }, [threadId, threadKind, loading, loadingMore, hasMore, page, lastId, lastType, copy.loadError]);

  // Reset & reload whenever thread changes
  useEffect(() => {
    loadSeqRef.current += 1;
    setSubTab(threadKind === "group" ? "notes" : "reminders");
    setItems([]);
    setPage(1);
    setHasMore(false);
    setLastId("");
    setLastType(0);
    setLoadingMore(false);
    setLoaded(false);
    setError(null);
    setCreateNoteOpen(false);
    setNewNoteTitle("");
    setNewNotePin(false);
    setEditingNoteId(null);
    setEditingRemId(null);
    setConfirmDeleteId(null);
    setExpandedRsvpId(null);
    if (sectionOpen && threadId && threadKind !== "cloud") {
      void loadBoard();
    } else {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, threadKind]);

  // Reload when external refreshSignal bumps (e.g. after CreateReminderModal submits)
  useEffect(() => {
    if (refreshSignal > 0 && sectionOpen && threadKind !== "cloud") {
      void loadBoard();
    }
  }, [refreshSignal, sectionOpen, threadKind, loadBoard]);

  // Subscribe to live core://board-updated events
  useEffect(() => {
    if (!threadId || threadKind === "cloud") return;
    let active = true;
    let unsub: (() => void) | null = null;
    void bridge
      .onBoardUpdated((ev) => {
        if (!active) return;
        const evTid = (ev?.thread_id || "").trim();
        if (!evTid || evTid === activeThreadRef.current) {
          void loadBoard();
        }
      })
      .then((fn) => {
        if (!active) fn();
        else unsub = fn;
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsub?.();
    };
  }, [threadId, threadKind, loadBoard]);

  const notes = useMemo(() => {
    return items
      .filter((item) => item.kind === "note" || item.kind === "pin")
      .sort((a, b) => {
        const aPinned = a.is_pinned || a.kind === "pin";
        const bPinned = b.is_pinned || b.kind === "pin";
        if (aPinned !== bPinned) return aPinned ? -1 : 1;
        return (b.edit_time || b.create_time || 0) - (a.edit_time || a.create_time || 0);
      });
  }, [items]);

  const reminders = useMemo(() => {
    return items
      .filter((item) => item.kind === "reminder")
      .sort((a, b) => {
        const ta = normalizeTsMs(a.start_time);
        const tb = normalizeTsMs(b.start_time);
        const aUpcoming = ta >= nowMs - 60_000;
        const bUpcoming = tb >= nowMs - 60_000;
        if (aUpcoming !== bUpcoming) return aUpcoming ? -1 : 1;
        return aUpcoming ? ta - tb : tb - ta;
      });
  }, [items, nowMs]);

  useEffect(() => {
    if (!sectionOpen || reminders.length === 0) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [sectionOpen, reminders.length]);

  const mergedPolls = useMemo<MergedPollRow[]>(() => {
    const byId = new Map<number, MergedPollRow>();
    const extras: MergedPollRow[] = [];

    for (let i = threadMessages.length - 1; i >= 0; i -= 1) {
      const msg = threadMessages[i];
      if (msg.is_recalled) continue;
      const poll: PollDto | null = parsePollPayload(msg);
      if (!poll) continue;
      const totalVotes = poll.options.reduce((sum, o) => sum + (o.votes || 0), 0);
      const closed = Boolean(
        poll.closed || (poll.expired_time > 0 && poll.expired_time < Date.now()),
      );
      const row: MergedPollRow = {
        key: poll.poll_id > 0 ? `poll-${poll.poll_id}` : `msg-${msg.msg_id}`,
        pollId: poll.poll_id,
        question: poll.question,
        closed,
        totalVotes: poll.options.length > 0 ? totalVotes : null,
        msgId: msg.msg_id,
        createTime: msg.ts,
      };
      if (poll.poll_id > 0) {
        if (!byId.has(poll.poll_id)) {
          byId.set(poll.poll_id, row);
        }
      } else {
        extras.push(row);
      }
    }

    for (const item of items) {
      if (item.kind !== "poll") continue;
      const numericId = Number.parseInt(item.id.replace(/\D+/g, ""), 10);
      const pollId = Number.isFinite(numericId) ? numericId : 0;
      if (pollId > 0 && byId.has(pollId)) continue;
      const row: MergedPollRow = {
        key: `board-poll-${item.id}`,
        pollId,
        question: item.title || copy.tabPolls,
        closed: false,
        totalVotes: null,
        msgId: null,
        createTime: normalizeTsMs(item.create_time),
      };
      if (pollId > 0) {
        byId.set(pollId, row);
      } else {
        extras.push(row);
      }
    }

    return [...byId.values(), ...extras].sort((a, b) => b.createTime - a.createTime);
  }, [threadMessages, items, copy.tabPolls]);

  if (threadKind === "cloud") {
    return null;
  }

  const handleToggleOpen = () => {
    const next = !sectionOpen;
    setSectionOpen(next);
    if (next && !loaded && !loading) {
      void loadBoard();
    }
  };

  const handleCreateNote = async () => {
    if (isLocked || savingNewNote) return;
    const clean = newNoteTitle.trim();
    if (!clean) {
      setError(copy.emptyTitleError);
      return;
    }
    const targetTid = threadId;
    setSavingNewNote(true);
    setError(null);
    try {
      const created = await bridge.boardCreateNote(targetTid, clean, newNotePin);
      if (!mountedRef.current || activeThreadRef.current !== targetTid) return;
      setItems((prev) => [created, ...prev.filter((i) => i.id !== created.id)]);
      setNewNoteTitle("");
      setNewNotePin(false);
      setCreateNoteOpen(false);
    } catch (err) {
      if (!mountedRef.current || activeThreadRef.current !== targetTid) return;
      setError(cleanErrText(err, copy.actionError));
    } finally {
      if (mountedRef.current) setSavingNewNote(false);
    }
  };

  const handleSaveEditNote = async (topicId: string) => {
    if (isLocked || savingEditNote) return;
    const clean = editNoteTitle.trim();
    if (!clean) {
      setError(copy.emptyTitleError);
      return;
    }
    const targetTid = threadId;
    setSavingEditNote(true);
    setError(null);
    try {
      const updated = await bridge.boardUpdateNote(targetTid, topicId, clean, editNotePin);
      if (!mountedRef.current || activeThreadRef.current !== targetTid) return;
      setItems((prev) => prev.map((i) => (i.id === topicId ? updated : i)));
      setEditingNoteId(null);
    } catch (err) {
      if (!mountedRef.current || activeThreadRef.current !== targetTid) return;
      setError(cleanErrText(err, copy.actionError));
    } finally {
      if (mountedRef.current) setSavingEditNote(false);
    }
  };

  const handleSaveEditReminder = async (item: BoardTopicItemDto) => {
    if (isLocked || savingEditRem) return;
    const clean = editRemTitle.trim();
    if (!clean) {
      setError(copy.emptyTitleError);
      return;
    }
    const parsedMs = new Date(editRemTimeStr).getTime();
    if (!Number.isFinite(parsedMs) || parsedMs <= 0) {
      setError(copy.invalidTimeError);
      return;
    }
    const targetTid = threadId;
    setSavingEditRem(true);
    setError(null);
    try {
      const updated = await bridge.boardUpdateReminder({
        threadId: targetTid,
        isGroup,
        topicId: item.id,
        title: clean,
        startTime: parsedMs,
        repeat: editRemRepeat,
        emoji: item.emoji || "⏰",
        pin: item.is_pinned,
      });
      if (!mountedRef.current || activeThreadRef.current !== targetTid) return;
      setItems((prev) => prev.map((i) => (i.id === item.id ? updated : i)));
      setEditingRemId(null);
    } catch (err) {
      if (!mountedRef.current || activeThreadRef.current !== targetTid) return;
      setError(cleanErrText(err, copy.actionError));
    } finally {
      if (mountedRef.current) setSavingEditRem(false);
    }
  };

  const handleConfirmDelete = async (topicId: string) => {
    if (isLocked || deletingId) return;
    const targetTid = threadId;
    setDeletingId(topicId);
    setError(null);
    try {
      const res = await bridge.boardRemoveTopic(targetTid, isGroup, topicId);
      if (!mountedRef.current || activeThreadRef.current !== targetTid) return;
      if (res && typeof res === "object" && "ok" in res && res.ok === false) {
        setError(res.message?.trim() || copy.actionError);
        return;
      }
      setItems((prev) => prev.filter((i) => i.id !== topicId));
      setConfirmDeleteId(null);
    } catch (err) {
      if (!mountedRef.current || activeThreadRef.current !== targetTid) return;
      setError(cleanErrText(err, copy.actionError));
    } finally {
      if (mountedRef.current) setDeletingId(null);
    }
  };

  const handleRsvp = async (item: BoardTopicItemDto, accept: boolean) => {
    if (!isGroup || isLocked || rsvpBusyId) return;
    const targetTid = threadId;
    setRsvpBusyId(item.id);
    setError(null);
    try {
      const rsvpList = await bridge.boardReminderRsvp(targetTid, item.id, accept);
      if (!mountedRef.current || activeThreadRef.current !== targetTid) return;
      const meKey = cleanMeUid || "me";
      setItems((prev) =>
        prev.map((entry) => {
          if (entry.id !== item.id) return entry;
          const nextAccept = Array.isArray(rsvpList?.accept_members)
            ? rsvpList.accept_members
            : accept
              ? [...entry.accept_members.filter((u) => normalizeUid(u) !== meKey), meKey]
              : entry.accept_members.filter((u) => normalizeUid(u) !== meKey);
          const nextReject = Array.isArray(rsvpList?.reject_members)
            ? rsvpList.reject_members
            : !accept
              ? [...entry.reject_members.filter((u) => normalizeUid(u) !== meKey), meKey]
              : entry.reject_members.filter((u) => normalizeUid(u) !== meKey);
          return {
            ...entry,
            accept_members: nextAccept,
            reject_members: nextReject,
            my_response: accept ? 1 : 2,
          };
        }),
      );
    } catch (err) {
      if (!mountedRef.current || activeThreadRef.current !== targetTid) return;
      setError(cleanErrText(err, copy.actionError));
    } finally {
      if (mountedRef.current) setRsvpBusyId(null);
    }
  };

  const handleToggleRsvpParticipants = async (item: BoardTopicItemDto) => {
    if (expandedRsvpId === item.id) {
      setExpandedRsvpId(null);
      return;
    }
    setExpandedRsvpId(item.id);
    if (!isGroup) return;
    setRsvpLoadingId(item.id);
    try {
      const rsvpList = await bridge.boardReminderRsvpList(item.id);
      if (mountedRef.current && activeThreadRef.current === threadId && rsvpList) {
        setItems((prev) =>
          prev.map((entry) =>
            entry.id === item.id
              ? {
                  ...entry,
                  accept_members: Array.isArray(rsvpList.accept_members)
                    ? rsvpList.accept_members
                    : entry.accept_members,
                  reject_members: Array.isArray(rsvpList.reject_members)
                    ? rsvpList.reject_members
                    : entry.reject_members,
                }
              : entry,
          ),
        );
      }
    } catch {
      // Fall back to already-loaded members on item
    } finally {
      if (mountedRef.current) setRsvpLoadingId(null);
    }
  };

  const repeatLabel = (rep: number) => {
    if (rep === 1) return copy.repeatDaily;
    if (rep === 2) return copy.repeatWeekly;
    if (rep === 3) return copy.repeatMonthly;
    if (rep === 4) return copy.repeatYearly;
    return copy.repeatOnce;
  };

  const renderReminderList = () => (
    <div className="space-y-2">
      {onOpenCreateReminder && (
        <button
          type="button"
          data-testid="board-create-reminder-btn"
          disabled={isLocked}
          onClick={onOpenCreateReminder}
          className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold transition disabled:opacity-50"
          style={{
            background: "var(--accent-soft)",
            color: "var(--accent)",
          }}
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{copy.createReminderBtn}</span>
        </button>
      )}

      {loading && !loaded ? (
        <div
          className="flex items-center justify-center gap-1.5 py-4 text-[11.5px]"
          style={{ color: "var(--text-secondary)" }}
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>{copy.loading}</span>
        </div>
      ) : reminders.length === 0 ? (
        <div
          className="py-3 text-center text-[11.5px]"
          style={{ color: "var(--text-secondary)" }}
        >
          {copy.emptyReminders}
        </div>
      ) : (
        <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
          {reminders.map((rem) => {
            const startMs = normalizeTsMs(rem.start_time);
            const isEditing = editingRemId === rem.id;
            const isConfirmingDel = confirmDeleteId === rem.id;
            const isDeleting = deletingId === rem.id;
            const isRsvpBusy = rsvpBusyId === rem.id;
            const isParticipantsOpen = expandedRsvpId === rem.id;

            const acceptSet = new Set(rem.accept_members.map(normalizeUid));
            const rejectSet = new Set(rem.reject_members.map(normalizeUid));
            const myAccepted =
              rem.my_response === 1 || (Boolean(cleanMeUid) && acceptSet.has(cleanMeUid));
            const myRejected =
              rem.my_response === 2 || (Boolean(cleanMeUid) && rejectSet.has(cleanMeUid));

            if (isEditing) {
              return (
                <div
                  key={rem.id}
                  className="space-y-2 rounded-lg p-2"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--accent)",
                  }}
                >
                  <input
                    type="text"
                    value={editRemTitle}
                    disabled={savingEditRem}
                    onChange={(e) => setEditRemTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingEvent(e)) return;
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setEditingRemId(null);
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        void handleSaveEditReminder(rem);
                      }
                    }}
                    className="w-full rounded-lg px-2 py-1 text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  />
                  <input
                    type="datetime-local"
                    value={editRemTimeStr}
                    disabled={savingEditRem}
                    onChange={(e) => setEditRemTimeStr(e.target.value)}
                    className="w-full rounded-lg px-2 py-1 text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  />
                  <div className="flex flex-wrap gap-1">
                    {[0, 1, 2, 3, 4].map((val) => (
                      <button
                        key={val}
                        type="button"
                        disabled={savingEditRem}
                        onClick={() => setEditRemRepeat(val)}
                        className="rounded-md px-2 py-1 text-[10.5px] font-medium"
                        style={{
                          background: editRemRepeat === val ? "var(--accent)" : "var(--bg-surface)",
                          color:
                            editRemRepeat === val
                              ? "var(--text-on-accent)"
                              : "var(--text-secondary)",
                        }}
                      >
                        {repeatLabel(val)}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={savingEditRem}
                      onClick={() => setEditingRemId(null)}
                      className="hover-menu rounded-lg px-2 py-1 text-[11px]"
                      style={{ background: "var(--bg-surface)" }}
                    >
                      {copy.cancelBtn}
                    </button>
                    <button
                      type="button"
                      disabled={savingEditRem || !editRemTitle.trim()}
                      onClick={() => void handleSaveEditReminder(rem)}
                      className="tf-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                    >
                      {savingEditRem && <Loader2 className="h-3 w-3 animate-spin" />}
                      <span>{copy.saveBtn}</span>
                    </button>
                  </div>
                </div>
              );
            }

            const isRemAuthor = Boolean(
              cleanMeUid && rem.creator_id && normalizeUid(rem.creator_id) === cleanMeUid,
            );
            const canModifyRem = !isGroup || canCreateNote || isRemAuthor;

            return (
              <div
                key={rem.id}
                data-testid={`board-reminder-${rem.id}`}
                className="space-y-1.5 rounded-lg p-2"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="break-words text-[12.5px] font-semibold leading-snug">
                      {rem.title}
                    </div>
                    <div
                      className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {startMs > 0 && (
                        <span>
                          {new Date(startMs).toLocaleString(locale, {
                            hour: "2-digit",
                            minute: "2-digit",
                            day: "2-digit",
                            month: "2-digit",
                            year: "numeric",
                          })}
                        </span>
                      )}
                      {rem.repeat > 0 && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px]"
                          style={{ background: "var(--bg-surface)" }}
                        >
                          <Repeat className="h-2.5 w-2.5" />
                          {repeatLabel(rem.repeat)}
                        </span>
                      )}
                    </div>
                    {startMs > 0 && (
                      <span
                        className="mt-1 inline-block rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{
                          background: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                      >
                        {formatReminderCountdown(startMs, nowMs, lang)}
                      </span>
                    )}
                  </div>

                  {canModifyRem && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        disabled={isLocked}
                        title={copy.editBtn}
                        aria-label={copy.editBtn}
                        onClick={() => {
                          setConfirmDeleteId(null);
                          setEditingRemId(rem.id);
                          setEditRemTitle(rem.title);
                          setEditRemTimeStr(toDatetimeLocalValue(rem.start_time));
                          setEditRemRepeat(rem.repeat || 0);
                        }}
                        className="hover-menu rounded p-1 transition disabled:opacity-40"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={isLocked || isDeleting}
                        title={copy.deleteBtn}
                        aria-label={copy.deleteBtn}
                        onClick={() =>
                          setConfirmDeleteId(isConfirmingDel ? null : rem.id)
                        }
                        className="hover-menu rounded p-1 transition disabled:opacity-40"
                        style={{ color: "var(--danger-text)" }}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>

                {isConfirmingDel && (
                  <div
                    className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[11px]"
                    style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                  >
                    <span>{copy.confirmDeletePrompt}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded px-1.5 py-0.5 text-[10.5px]"
                        style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        {copy.cancelBtn}
                      </button>
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => void handleConfirmDelete(rem.id)}
                        className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-0.5 text-[10.5px] font-semibold text-white disabled:opacity-50"
                      >
                        {isDeleting && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                        <span>{copy.confirmDeleteBtn}</span>
                      </button>
                    </div>
                  </div>
                )}

                {isGroup && (
                  <div
                    className="space-y-1.5 border-t pt-1.5"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`board-rsvp-accept-${rem.id}`}
                        disabled={isLocked || isRsvpBusy}
                        onClick={() => void handleRsvp(rem, true)}
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition disabled:opacity-50"
                        style={
                          myAccepted
                            ? {
                                background: "var(--accent)",
                                color: "var(--text-on-accent)",
                              }
                            : {
                                background: "var(--bg-surface)",
                                color: "var(--text-primary)",
                                border: "1px solid var(--border-subtle)",
                              }
                        }
                      >
                        {isRsvpBusy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Check className="h-3 w-3" />
                        )}
                        <span>{copy.rsvpAcceptBtn}</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`board-rsvp-reject-${rem.id}`}
                        disabled={isLocked || isRsvpBusy}
                        onClick={() => void handleRsvp(rem, false)}
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition disabled:opacity-50"
                        style={
                          myRejected
                            ? {
                                background: "var(--danger-bg)",
                                color: "var(--danger-text)",
                                border: "1px solid rgba(244, 63, 94, 0.45)",
                              }
                            : {
                                background: "var(--bg-surface)",
                                color: "var(--text-secondary)",
                                border: "1px solid var(--border-subtle)",
                              }
                        }
                      >
                        <X className="h-3 w-3" />
                        <span>{copy.rsvpRejectBtn}</span>
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <div
                        className="flex flex-wrap items-center gap-2"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <span style={{ color: "var(--status-success-text)" }}>
                          {copy.rsvpAcceptedCount(rem.accept_members.length)}
                        </span>
                        <span>·</span>
                        <span>{copy.rsvpRejectedCount(rem.reject_members.length)}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleToggleRsvpParticipants(rem)}
                        className="inline-flex items-center gap-0.5 font-medium hover:underline"
                        style={{ color: "var(--accent)" }}
                      >
                        <Users className="h-3 w-3" />
                        <span>
                          {isParticipantsOpen
                            ? copy.rsvpHideParticipants
                            : copy.rsvpShowParticipants}
                        </span>
                      </button>
                    </div>

                    {isParticipantsOpen && (
                      <div
                        className="space-y-1.5 rounded-lg p-2 text-[11px]"
                        style={{ background: "var(--bg-surface)" }}
                      >
                        {rsvpLoadingId === rem.id ? (
                          <div
                            className="flex items-center gap-1.5"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <Loader2 className="h-3 w-3 animate-spin" />
                            <span>{copy.loading}</span>
                          </div>
                        ) : rem.accept_members.length === 0 && rem.reject_members.length === 0 ? (
                          <div style={{ color: "var(--text-secondary)" }}>{copy.rsvpNobodyYet}</div>
                        ) : (
                          <>
                            {rem.accept_members.length > 0 && (
                              <div>
                                <div
                                  className="mb-1 text-[10px] font-semibold uppercase"
                                  style={{ color: "var(--status-success-text)" }}
                                >
                                  {copy.rsvpAcceptedHeading} ({rem.accept_members.length})
                                </div>
                                <div className="flex flex-wrap gap-1">
                                  {rem.accept_members.map((uid) => (
                                    <button
                                      key={`acc-${uid}`}
                                      type="button"
                                      disabled={!onOpenProfile}
                                      onClick={() => onOpenProfile?.(normalizeUid(uid))}
                                      className="max-w-[130px] truncate rounded-full px-2 py-0.5 text-[10.5px] hover:underline disabled:no-underline"
                                      style={{
                                        background: "var(--bg-sidebar)",
                                        color: "var(--text-primary)",
                                      }}
                                    >
                                      {resolveMemberLabel(uid)}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                            {rem.reject_members.length > 0 && (
                              <div>
                                <div
                                  className="mb-1 text-[10px] font-semibold uppercase"
                                  style={{ color: "var(--danger-text)" }}
                                >
                                  {copy.rsvpRejectedHeading} ({rem.reject_members.length})
                                </div>
                                <div className="flex flex-wrap gap-1">
                                  {rem.reject_members.map((uid) => (
                                    <button
                                      key={`rej-${uid}`}
                                      type="button"
                                      disabled={!onOpenProfile}
                                      onClick={() => onOpenProfile?.(normalizeUid(uid))}
                                      className="max-w-[130px] truncate rounded-full px-2 py-0.5 text-[10.5px] hover:underline disabled:no-underline"
                                      style={{
                                        background: "var(--bg-sidebar)",
                                        color: "var(--text-secondary)",
                                      }}
                                    >
                                      {resolveMemberLabel(uid)}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <section
      data-testid="group-board-panel"
      className="overflow-hidden rounded-xl"
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      {/* Header */}
      <div className="flex items-center gap-1 px-2.5 py-2">
        <button
          type="button"
          data-testid="group-board-toggle"
          aria-expanded={sectionOpen}
          onClick={handleToggleOpen}
          className="hover-menu -my-1 -ml-1 flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-lg px-1 py-1 text-left transition"
        >
          <span className="flex min-w-0 items-center gap-2">
            {isGroup ? (
              <NotebookPen className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
            ) : (
              <CalendarClock className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
            )}
            <span
              className="truncate text-[12.5px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              {isGroup ? copy.groupBoardTitle : copy.oneOnOneRemindersTitle}
            </span>
            {loaded && (
              <span
                className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none"
                style={{
                  background: "var(--bg-sidebar)",
                  color: "var(--text-secondary)",
                }}
              >
                {isGroup
                  ? notes.length + reminders.length + mergedPolls.length
                  : reminders.length}
              </span>
            )}
          </span>
          {sectionOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
          )}
        </button>

        <button
          type="button"
          data-testid="group-board-refresh-btn"
          aria-label={copy.refreshAria}
          title={copy.refreshAria}
          disabled={loading}
          onClick={() => {
            if (!sectionOpen) setSectionOpen(true);
            void loadBoard();
          }}
          className="hover-menu shrink-0 rounded-lg p-1 transition disabled:opacity-45"
          style={{ color: "var(--text-secondary)" }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {sectionOpen && (
        <div
          className="space-y-2.5 border-t px-2.5 py-2.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {error && (
            <div
              role="alert"
              className="flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11px] leading-snug"
              style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{error}</span>
            </div>
          )}

          {isGroup ? (
            <>
              {/* 3 Group Board Sub-Tabs */}
              <div
                role="tablist"
                className="grid grid-cols-3 gap-1 rounded-lg p-0.5"
                style={{ background: "var(--bg-sidebar)" }}
              >
                {(
                  [
                    { id: "notes", label: copy.tabNotes, count: notes.length, icon: NotebookPen },
                    {
                      id: "reminders",
                      label: copy.tabReminders,
                      count: reminders.length,
                      icon: CalendarClock,
                    },
                    {
                      id: "polls",
                      label: copy.tabPolls,
                      count: mergedPolls.length,
                      icon: BarChart3,
                    },
                  ] as const
                ).map((tab) => {
                  const active = subTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`group-board-tab-${tab.id}`}
                      onClick={() => setSubTab(tab.id)}
                      className="flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-semibold transition"
                      style={{
                        background: active ? "var(--accent)" : "transparent",
                        color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                      }}
                    >
                      <span className="truncate">{tab.label}</span>
                      {tab.count > 0 && (
                        <span className="text-[10px] opacity-85">({tab.count})</span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* SUB-TAB 1: NOTES */}
              {subTab === "notes" && (
                <div className="space-y-2">
                  {canCreateNote && !createNoteOpen && (
                    <button
                      type="button"
                      data-testid="board-create-note-btn"
                      disabled={isLocked}
                      onClick={() => {
                        setError(null);
                        setCreateNoteOpen(true);
                      }}
                      className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold transition disabled:opacity-50"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{copy.createNoteBtn}</span>
                    </button>
                  )}

                  {createNoteOpen && (
                    <div
                      className="space-y-2 rounded-lg p-2"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <textarea
                        rows={3}
                        autoFocus
                        data-testid="board-new-note-input"
                        value={newNoteTitle}
                        disabled={savingNewNote}
                        onChange={(e) => setNewNoteTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (isImeComposingEvent(e)) return;
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setCreateNoteOpen(false);
                          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                            e.preventDefault();
                            void handleCreateNote();
                          }
                        }}
                        placeholder={copy.notePlaceholder}
                        className="w-full resize-none rounded-lg px-2 py-1.5 text-xs outline-none"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      />
                      <label
                        className="flex cursor-pointer items-center gap-1.5 text-[11px] select-none"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <input
                          type="checkbox"
                          checked={newNotePin}
                          disabled={savingNewNote}
                          onChange={(e) => setNewNotePin(e.target.checked)}
                          className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                        />
                        <span>{copy.pinNoteLabel}</span>
                      </label>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={savingNewNote}
                          onClick={() => {
                            setCreateNoteOpen(false);
                            setNewNoteTitle("");
                            setNewNotePin(false);
                          }}
                          className="hover-menu rounded-lg px-2 py-1 text-[11px]"
                          style={{ background: "var(--bg-surface)" }}
                        >
                          {copy.cancelBtn}
                        </button>
                        <button
                          type="button"
                          data-testid="board-new-note-save"
                          disabled={savingNewNote || !newNoteTitle.trim()}
                          onClick={() => void handleCreateNote()}
                          className="tf-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                        >
                          {savingNewNote && <Loader2 className="h-3 w-3 animate-spin" />}
                          <span>{copy.saveBtn}</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {loading && !loaded ? (
                    <div
                      className="flex items-center justify-center gap-1.5 py-4 text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{copy.loading}</span>
                    </div>
                  ) : notes.length === 0 ? (
                    <div
                      className="py-3 text-center text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {copy.emptyNotes}
                    </div>
                  ) : (
                    <div className="max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
                      {notes.map((note) => {
                        const isEditing = editingNoteId === note.id;
                        const isConfirmingDel = confirmDeleteId === note.id;
                        const isDeleting = deletingId === note.id;
                        const noteTs = normalizeTsMs(note.edit_time || note.create_time);
                        const creatorName = note.creator_id
                          ? resolveMemberLabel(note.creator_id)
                          : "";

                        if (isEditing) {
                          return (
                            <div
                              key={note.id}
                              className="space-y-2 rounded-lg p-2"
                              style={{
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--accent)",
                              }}
                            >
                              <textarea
                                rows={3}
                                autoFocus
                                value={editNoteTitle}
                                disabled={savingEditNote}
                                onChange={(e) => setEditNoteTitle(e.target.value)}
                                onKeyDown={(e) => {
                                  if (isImeComposingEvent(e)) return;
                                  if (e.key === "Escape") {
                                    e.preventDefault();
                                    setEditingNoteId(null);
                                  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                                    e.preventDefault();
                                    void handleSaveEditNote(note.id);
                                  }
                                }}
                                className="w-full resize-none rounded-lg px-2 py-1.5 text-xs outline-none"
                                style={{
                                  background: "var(--bg-surface)",
                                  border: "1px solid var(--border-subtle)",
                                }}
                              />
                              <label
                                className="flex cursor-pointer items-center gap-1.5 text-[11px] select-none"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                <input
                                  type="checkbox"
                                  checked={editNotePin}
                                  disabled={savingEditNote}
                                  onChange={(e) => setEditNotePin(e.target.checked)}
                                  className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                                />
                                <span>{copy.pinNoteLabel}</span>
                              </label>
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  disabled={savingEditNote}
                                  onClick={() => setEditingNoteId(null)}
                                  className="hover-menu rounded-lg px-2 py-1 text-[11px]"
                                  style={{ background: "var(--bg-surface)" }}
                                >
                                  {copy.cancelBtn}
                                </button>
                                <button
                                  type="button"
                                  disabled={savingEditNote || !editNoteTitle.trim()}
                                  onClick={() => void handleSaveEditNote(note.id)}
                                  className="tf-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                                >
                                  {savingEditNote && <Loader2 className="h-3 w-3 animate-spin" />}
                                  <span>{copy.saveBtn}</span>
                                </button>
                              </div>
                            </div>
                          );
                        }

                        const isPinItem = note.kind === "pin";
                        const displayNote = formatBoardNoteDisplay(note, copy);
                        const isNoteAuthor = Boolean(
                          cleanMeUid &&
                            note.creator_id &&
                            normalizeUid(note.creator_id) === cleanMeUid,
                        );
                        const canModifyNote = canCreateNote || isNoteAuthor;
                        const isEditableNote = !isPinItem && Boolean((note.title || "").trim());

                        return (
                          <div
                            key={note.id}
                            data-testid={`board-note-${note.id}`}
                            className="space-y-1.5 rounded-lg p-2"
                            style={{
                              background: "var(--bg-sidebar)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                {(isPinItem || note.is_pinned) && (
                                  <span
                                    className="mb-1 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold"
                                    style={{
                                      background: "var(--accent-soft)",
                                      color: "var(--accent)",
                                    }}
                                  >
                                    <Pin className="h-2.5 w-2.5" />
                                    <span>{isPinItem ? copy.pinItemBadge : copy.pinnedBadge}</span>
                                  </span>
                                )}
                                <p
                                  className={`whitespace-pre-wrap break-words text-[12px] leading-relaxed ${
                                    displayNote.isFallback ? "italic" : ""
                                  }`}
                                  style={
                                    displayNote.isFallback
                                      ? { color: "var(--text-secondary)" }
                                      : undefined
                                  }
                                >
                                  {displayNote.text}
                                </p>
                                {(creatorName || noteTs > 0) && (
                                  <div
                                    className="mt-1 flex flex-wrap items-center gap-1 text-[10.5px]"
                                    style={{ color: "var(--text-secondary)" }}
                                  >
                                    {creatorName && <span>{creatorName}</span>}
                                    {creatorName && noteTs > 0 && <span>·</span>}
                                    {noteTs > 0 && (
                                      <span>
                                        {new Date(noteTs).toLocaleDateString(locale, {
                                          day: "2-digit",
                                          month: "2-digit",
                                          year: "numeric",
                                        })}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>

                              {canModifyNote && (
                                <div className="flex shrink-0 items-center gap-0.5">
                                  <button
                                    type="button"
                                    disabled={isLocked || !isEditableNote}
                                    title={
                                      isEditableNote ? copy.editBtn : copy.cannotEditPinnedMedia
                                    }
                                    aria-label={copy.editBtn}
                                    onClick={() => {
                                      if (!isEditableNote) return;
                                      setConfirmDeleteId(null);
                                      setEditingNoteId(note.id);
                                      setEditNoteTitle(note.title);
                                      setEditNotePin(note.is_pinned);
                                    }}
                                    className="hover-menu rounded p-1 transition disabled:opacity-40"
                                    style={{ color: "var(--text-secondary)" }}
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isLocked || isDeleting}
                                    title={copy.deleteBtn}
                                    aria-label={copy.deleteBtn}
                                    onClick={() =>
                                      setConfirmDeleteId(isConfirmingDel ? null : note.id)
                                    }
                                    className="hover-menu rounded p-1 transition disabled:opacity-40"
                                    style={{ color: "var(--danger-text)" }}
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              )}
                            </div>

                            {isConfirmingDel && (
                              <div
                                className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[11px]"
                                style={{
                                  background: "var(--danger-bg)",
                                  color: "var(--danger-text)",
                                }}
                              >
                                <span>{copy.confirmDeletePrompt}</span>
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="rounded px-1.5 py-0.5 text-[10.5px]"
                                    style={{
                                      background: "var(--bg-surface)",
                                      color: "var(--text-primary)",
                                    }}
                                  >
                                    {copy.cancelBtn}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => void handleConfirmDelete(note.id)}
                                    className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-0.5 text-[10.5px] font-semibold text-white disabled:opacity-50"
                                  >
                                    {isDeleting && (
                                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                    )}
                                    <span>{copy.confirmDeleteBtn}</span>
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* SUB-TAB 2: REMINDERS */}
              {subTab === "reminders" && renderReminderList()}

              {/* SUB-TAB 3: POLLS */}
              {subTab === "polls" && (
                <div className="space-y-2">
                  {canCreatePoll && onOpenCreatePoll && (
                    <button
                      type="button"
                      data-testid="board-create-poll-btn"
                      disabled={isLocked}
                      onClick={onOpenCreatePoll}
                      className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold transition disabled:opacity-50"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{copy.createPollBtn}</span>
                    </button>
                  )}

                  {mergedPolls.length === 0 ? (
                    <div
                      className="py-3 text-center text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {copy.emptyPolls}
                    </div>
                  ) : (
                    <div className="max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
                      {mergedPolls.map((poll) => (
                        <div
                          key={poll.key}
                          className="flex items-start justify-between gap-2 rounded-lg p-2"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="line-clamp-2 text-[12px] font-semibold leading-snug">
                              {poll.question}
                            </div>
                            <div
                              className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {poll.totalVotes !== null && (
                                <span>{copy.pollVotesCount(poll.totalVotes)}</span>
                              )}
                              {poll.closed && (
                                <span style={{ color: "var(--danger-text)" }}>
                                  {copy.pollClosed}
                                </span>
                              )}
                            </div>
                          </div>
                          {poll.msgId && onJumpToMsg && (
                            <button
                              type="button"
                              onClick={() => onJumpToMsg(poll.msgId!)}
                              title={copy.jumpToMessageBtn}
                              className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-semibold"
                              style={{
                                background: "var(--bg-surface)",
                                color: "var(--accent)",
                              }}
                            >
                              <ExternalLink className="h-3 w-3" />
                              <span>{copy.jumpToMessageBtn}</span>
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            /* 1-1 Direct Chat Reminders */
            renderReminderList()
          )}

          {loaded && hasMore && (
            <button
              type="button"
              data-testid="board-load-more-btn"
              disabled={loading || loadingMore}
              onClick={() => void loadMoreBoard()}
              className="hover-menu flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition disabled:opacity-50"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--accent)",
              }}
            >
              {loadingMore && <Loader2 className="h-3 w-3 animate-spin" />}
              <span>{copy.loadMoreBtn}</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export default GroupBoardPanel;
